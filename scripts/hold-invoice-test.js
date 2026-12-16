// A0 feasibility gate for Part A (pay-on-proof via Fiber hold invoices). Tests both the
// settle path and the reject/cancel path against the real RPC, empirically - see NOTES.md
// for what this found.
import crypto from 'crypto';
import { FiberClient } from '../backend/src/services/fiber.js';

const provider = new FiberClient(process.env.PROVIDER_FIBER_RPC || 'http://127.0.0.1:8227');
const agent = new FiberClient(process.env.AGENT_FIBER_RPC || 'http://127.0.0.1:8237');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForInvoiceStatus(client, paymentHash, status, tries = 15) {
  for (let i = 0; i < tries; i++) {
    const inv = await client.getInvoice(paymentHash);
    if (inv.status === status) return inv;
    await sleep(2000);
  }
  throw new Error(`invoice never reached status ${status}`);
}

async function waitForPaymentStatus(client, paymentHash, statuses, tries = 15) {
  for (let i = 0; i < tries; i++) {
    const p = await client.getPayment(paymentHash);
    if (statuses.includes(p.status)) return p;
    await sleep(2000);
  }
  throw new Error(`payment never reached ${statuses.join('/')}`);
}

async function testSettle() {
  console.log('--- settle path ---');
  const preimage = '0x' + crypto.randomBytes(32).toString('hex');
  const paymentHash = '0x' + crypto.createHash('sha256').update(Buffer.from(preimage.slice(2), 'hex')).digest('hex');
  console.log('preimage', preimage, 'hash', paymentHash);

  const { invoice_address } = await provider.newInvoice({
    amountShannons: 1_000_000n,
    description: 'hold-invoice-test settle',
    hashAlgorithm: 'sha256',
    paymentHash,
  });
  console.log('provider minted hold invoice');

  const sendPromise = agent.sendPayment({ invoice: invoice_address });
  sendPromise.catch(() => {}); // payment stays Inflight until settled; avoid unhandled rejection noise
  await waitForInvoiceStatus(provider, paymentHash, 'Received');
  console.log('provider sees invoice status: Received (HTLC held, not settled)');

  await provider.settleInvoice(paymentHash, preimage);
  console.log('provider settled with preimage');

  const payment = await waitForPaymentStatus(agent, paymentHash, ['Success']);
  console.log('agent sees payment status:', payment.status);
  const invoice = await provider.getInvoice(paymentHash);
  console.log('provider sees invoice status:', invoice.status);
}

async function testReject() {
  console.log('\n--- reject path (empirical: does cancel_invoice work on a Received invoice?) ---');
  const preimage = '0x' + crypto.randomBytes(32).toString('hex');
  const paymentHash = '0x' + crypto.createHash('sha256').update(Buffer.from(preimage.slice(2), 'hex')).digest('hex');

  const { invoice_address } = await provider.newInvoice({
    amountShannons: 1_000_000n,
    description: 'hold-invoice-test reject',
    hashAlgorithm: 'sha256',
    paymentHash,
  });

  const sendPromise = agent.sendPayment({ invoice: invoice_address });
  sendPromise.catch(() => {});
  await waitForInvoiceStatus(provider, paymentHash, 'Received');
  console.log('provider sees invoice status: Received');

  try {
    const result = await provider.cancelInvoice(paymentHash);
    console.log('cancel_invoice on a Received invoice SUCCEEDED:', JSON.stringify(result.status));
  } catch (e) {
    console.log('cancel_invoice on a Received invoice FAILED as the docs predicted:', e.message);
  }

  const invoice = await provider.getInvoice(paymentHash);
  console.log('provider sees invoice status after cancel attempt:', invoice.status);

  try {
    const payment = await waitForPaymentStatus(agent, paymentHash, ['Failed', 'Success'], 5);
    console.log('agent sees payment status:', payment.status);
  } catch {
    console.log('agent payment still Inflight after cancel attempt (no quick resolution)');
  }
}

async function main() {
  await testSettle();
  await testReject();
  process.exit(0);
}

main().catch((e) => {
  console.error('hold-invoice-test failed:', e);
  process.exit(1);
});
