import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { FiberClient } from './services/fiber.js';
import { requireFiberPayment } from './middleware/x402.js';
import { requireFiberProof, settleProof, rejectProof } from './middleware/proof.js';
import { getPqKeypair, verifyPqSignature, toBase64 } from './middleware/pq-signing.js';
import { AnchorService, readAnchors } from './services/anchor.js';

const PORT = process.env.PORT || 3101;
const NETWORK = process.env.NETWORK || 'testnet';
const PQ_SEED = process.env.PQ_SEED;
const RECEIPTS_PATH = path.join(process.cwd(), 'data', 'receipts.jsonl');

const provider = new FiberClient(process.env.PROVIDER_FIBER_RPC || 'http://127.0.0.1:8227');
const providerIdPromise = provider.nodeInfo().then((i) => i.pubkey);
const providerKeypair = getPqKeypair(PQ_SEED);
const providerPqPubKey = toBase64(providerKeypair.publicKey);
const anchorService = new AnchorService({ anchorPrivateKey: process.env.ANCHOR_PRIVATE_KEY, network: NETWORK });

const app = express();
app.use(express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
}));

function readReceipts() {
  if (!fs.existsSync(RECEIPTS_PATH)) return [];
  return fs
    .readFileSync(RECEIPTS_PATH, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

// --- free routes ---

app.get('/api/health', async (req, res) => {
  const providerPubkey = await providerIdPromise;
  res.json({ ok: true, network: NETWORK, provider: providerPubkey, timestamp: Date.now() });
});

app.get('/api/stats', (req, res) => {
  const receipts = readReceipts();
  const totalShannons = receipts.reduce((sum, r) => sum + BigInt(r.amountShannons || 0), 0n);
  res.json({
    callCount: receipts.length,
    totalShannons: totalShannons.toString(),
    totalCkb: (totalShannons / 100_000_000n).toString(),
  });
});

app.get('/api/receipts', (req, res) => {
  const receipts = readReceipts().slice(-50).reverse();
  res.json({ receipts });
});

app.get('/api/receipts/:id/verify', (req, res) => {
  const receipts = readReceipts();
  const receipt = receipts.find((r) => r.receiptId === req.params.id);
  if (!receipt) return res.status(404).json({ error: 'receipt not found' });
  const { signature, publicKey, algorithm, ...payload } = receipt;
  const valid = verifyPqSignature(payload, signature, publicKey);
  const anchorProof = anchorService.proofFor(req.params.id, receipts);
  res.json({ valid, algorithm, receipt, anchorProof });
});

app.get('/api/anchors', (req, res) => {
  res.json({ anchors: readAnchors() });
});

app.get('/.well-known/agent.json', async (req, res) => {
  const providerPubkey = await providerIdPromise;
  res.json({
    name: 'Qorbit Fiber demo provider',
    network: NETWORK,
    fiberPubkey: providerPubkey,
    pqAlgorithm: 'ML-DSA-44',
    pqPublicKey: providerPqPubKey,
    endpoints: [
      { path: '/api/paid/price/:symbol', method: 'GET', priceShannons: '100000000', description: 'deterministic mock price lookup', scheme: 'fiber-invoice' },
      { path: '/api/paid/summarize', method: 'POST', priceShannons: '200000000', description: 'extractive text summary', scheme: 'fiber-invoice' },
      { path: '/api/paid/quote/:symbol', method: 'GET', priceShannons: '100000000', description: 'pay-on-proof quote lookup', scheme: 'fiber-hold-invoice' },
      { path: '/api/paid/flaky', method: 'GET', priceShannons: '100000000', description: 'pay-on-proof demo endpoint, ~50% bad responses', scheme: 'fiber-hold-invoice' },
    ],
    paymentScheme: 'fiber-invoice',
    proofPaymentScheme: 'fiber-hold-invoice',
  });
});

// --- paid routes ---

const PRICE_PRICE_SHANNONS = 100_000_000n; // ~1 CKB
const SUMMARIZE_PRICE_SHANNONS = 200_000_000n; // ~2 CKB

app.get(
  '/api/paid/price/:symbol',
  requireFiberPayment({
    fiberClient: provider,
    priceShannons: PRICE_PRICE_SHANNONS,
    description: 'price lookup',
    pqSeed: PQ_SEED,
    providerIdPromise,
    onReceipt: (r) => anchorService.recordReceipt(r),
  }),
  (req, res) => {
    const symbol = req.params.symbol.toUpperCase();
    // Dependency-free deterministic mock price: hash(symbol + current hour) -> price in a
    // plausible range. No external API, no LLM - this is a demo endpoint for the payment flow.
    const hour = Math.floor(Date.now() / 3_600_000);
    const h = crypto.createHash('sha256').update(`${symbol}:${hour}`).digest();
    const base = h.readUInt32BE(0) % 100_000;
    const price = (base / 100).toFixed(2);
    res.json({ symbol, price, currency: 'USD', asOf: hour * 3_600_000 });
  },
);

app.post(
  '/api/paid/summarize',
  requireFiberPayment({
    fiberClient: provider,
    priceShannons: SUMMARIZE_PRICE_SHANNONS,
    description: 'text summary',
    pqSeed: PQ_SEED,
    providerIdPromise,
    onReceipt: (r) => anchorService.recordReceipt(r),
  }),
  (req, res) => {
    const text = String(req.body?.text || '');
    const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
    const summary = sentences.slice(0, 2).join(' ') || text.slice(0, 200);
    res.json({ summary, sentenceCount: sentences.length });
  },
);

// --- pay-on-proof demo routes ---
// Escrow without a contract: the agent locks a Fiber hold invoice, the provider delivers
// the response while the HTLC is held (not yet claimable), the agent verifies it, then
// settles (reveal preimage, provider gets paid) or rejects (provider cancels, agent is
// refunded) - both resolve in seconds. See NOTES.md.

const QUOTE_PRICE_SHANNONS = 100_000_000n; // ~1 CKB

app.get(
  '/api/paid/quote/:symbol',
  requireFiberProof({
    fiberClient: provider,
    priceShannons: QUOTE_PRICE_SHANNONS,
    description: 'pay-on-proof quote lookup',
    pqSeed: PQ_SEED,
    providerIdPromise,
  }),
  (req, res) => {
    const symbol = req.params.symbol.toUpperCase();
    const hour = Math.floor(Date.now() / 3_600_000);
    const h = crypto.createHash('sha256').update(`${symbol}:${hour}`).digest();
    const base = h.readUInt32BE(0) % 100_000;
    res.json({ symbol, price: (base / 100).toFixed(2), currency: 'USD', asOf: hour * 3_600_000 });
  },
);

app.get(
  '/api/paid/flaky',
  requireFiberProof({
    fiberClient: provider,
    priceShannons: QUOTE_PRICE_SHANNONS,
    description: 'pay-on-proof flaky demo endpoint',
    pqSeed: PQ_SEED,
    providerIdPromise,
  }),
  (req, res) => {
    // Deterministic toggle (?fail=1) for demo purposes, otherwise genuinely random ~50%,
    // so the SDK's verify() has something real to reject.
    const fails = req.query.fail === '1' || (req.query.fail !== '0' && Math.random() < 0.5);
    if (fails) return res.json({ data: null, ok: false });
    res.json({ data: 'a real, well-formed response', ok: true });
  },
);

app.post('/api/proof/settle', async (req, res) => {
  const { paymentHash, preimage } = req.body || {};
  if (!paymentHash || !preimage) return res.status(400).json({ error: 'missing paymentHash or preimage' });
  try {
    const receipt = await settleProof(provider, paymentHash, preimage);
    res.json({ status: 'settled', receipt });
  } catch (err) {
    res.status(409).json({ error: err.message });
  }
});

app.post('/api/proof/reject', async (req, res) => {
  const { paymentHash, reason } = req.body || {};
  if (!paymentHash) return res.status(400).json({ error: 'missing paymentHash' });
  try {
    const receipt = await rejectProof(provider, paymentHash, reason);
    res.json({ status: 'refunded', receipt });
  } catch (err) {
    res.status(409).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`qorbit-fiber backend listening on :${PORT} (network=${NETWORK})`);
});
