// Pay-on-proof: escrow without a contract - it's the HTLC. The agent locks funds in a
// Fiber hold invoice (payment_hash supplied by the agent, preimage known only to the
// agent), the provider delivers the response while the HTLC is held (not yet claimable),
// the agent verifies the response, then either reveals the preimage (settle_invoice -> the
// provider gets paid) or asks the provider to reject (cancel_invoice -> funds return to the
// agent). Both resolve in seconds, not the 16h minimum a natural HTLC timeout would need -
// see NOTES.md for how that was confirmed.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { verifyAgentSignature, appendReceipt } from './x402.js';
import { signReceipt } from './pq-signing.js';

const PROOF_LOG_PATH = path.join(process.cwd(), 'data', 'proof.jsonl');
const AWAIT_RECEIVED_TRIES = 15;
const AWAIT_RECEIVED_INTERVAL_MS = 2000;
const AUTO_EXPIRE_MS = 60_000;

// payment_hash -> { agentId, requestHash, amountShannons, description, status, createdAt, deliveredAt }
const proofState = new Map();

function appendProofLog(record) {
  fs.mkdirSync(path.dirname(PROOF_LOG_PATH), { recursive: true });
  fs.appendFileSync(PROOF_LOG_PATH, JSON.stringify(record) + '\n');
}

function sha256Hex(bufOrHex) {
  const buf = Buffer.isBuffer(bufOrHex) ? bufOrHex : Buffer.from(String(bufOrHex).replace(/^0x/, ''), 'hex');
  return '0x' + crypto.createHash('sha256').update(buf).digest('hex');
}

let sweepStarted = false;
function startExpirySweep(fiberClient) {
  if (sweepStarted) return;
  sweepStarted = true;
  setInterval(() => {
    const now = Date.now();
    for (const [hash, rec] of proofState) {
      if (rec.status === 'delivered' && now - rec.deliveredAt > AUTO_EXPIRE_MS) {
        rec.status = 'expiring';
        fiberClient
          .cancelInvoice(hash)
          .then(() => {
            rec.status = 'refunded';
            const receipt = finalizeReceipt({ pqSeed: rec.pqSeed }, rec, hash, { refunded: true, reason: 'expired (no settle/reject within 60s)' });
            if (rec.onReceipt) rec.onReceipt(receipt);
            proofState.delete(hash);
          })
          .catch(() => {
            rec.status = 'delivered'; // cancel failed, leave it for the agent/provider to resolve manually
          });
      }
    }
  }, 10_000).unref?.();
}

function finalizeReceipt({ pqSeed }, rec, paymentHash, { refunded, reason }) {
  const receiptPayload = {
    receiptId: crypto.randomUUID(),
    agentId: rec.agentId,
    requestHash: rec.requestHash,
    paymentHash,
    amountShannons: refunded ? '0' : rec.amountShannons.toString(),
    status: refunded ? 'refunded' : 'settled',
    reason: refunded ? (reason || null) : undefined,
    timestamp: Date.now(),
  };
  const signed = signReceipt(receiptPayload, pqSeed);
  const storedReceipt = { ...receiptPayload, signature: signed.signature, publicKey: signed.publicKey, algorithm: signed.algorithm };
  appendProofLog({
    agentId: rec.agentId,
    requestHash: rec.requestHash,
    amountShannons: rec.amountShannons.toString(),
    description: rec.description,
    paymentHash,
    status: receiptPayload.status,
    createdAt: rec.createdAt,
    deliveredAt: rec.deliveredAt,
    finalizedAt: Date.now(),
  });
  appendReceipt(storedReceipt);
  return storedReceipt;
}

/// Express middleware factory for a pay-on-proof gated route. The agent must send
/// X-Pay-Mode: proof and X-Proof-Hash: <sha256 of a secret only it knows>.
function requireFiberProof({ fiberClient, priceShannons, description, pqSeed, providerIdPromise, onReceipt }) {
  startExpirySweep(fiberClient);

  return async (req, res, next) => {
    let agent;
    try {
      agent = verifyAgentSignature(req);
    } catch (err) {
      return res.status(401).json({ error: err.message });
    }

    const hash = req.headers['x-proof-hash'];
    if (!hash) return res.status(400).json({ error: 'missing X-Proof-Hash' });

    let rec = proofState.get(hash);

    if (!rec) {
      try {
        const invoice = await fiberClient.newInvoice({
          amountShannons: priceShannons,
          description,
          currency: 'Fibt',
          paymentHash: hash,
          hashAlgorithm: 'sha256',
        });
        rec = {
          agentId: agent.agentId,
          requestHash: agent.requestHash,
          amountShannons: priceShannons,
          description,
          status: 'awaiting-payment',
          createdAt: Date.now(),
          pqSeed,
          onReceipt,
        };
        proofState.set(hash, rec);
        return res.status(402).json({
          x402Version: 1,
          accepts: [
            {
              scheme: 'fiber-hold-invoice',
              network: 'ckb-testnet',
              maxAmountRequired: priceShannons.toString(),
              asset: 'CKB',
              payTo: await providerIdPromise,
              resource: req.originalUrl,
              description,
              maxTimeoutSeconds: 120,
              extra: { invoiceAddress: invoice.invoice_address, paymentHash: hash },
            },
          ],
        });
      } catch (err) {
        return res.status(502).json({ error: `failed to create hold invoice: ${err.message}` });
      }
    }

    if (rec.agentId !== agent.agentId || rec.requestHash !== agent.requestHash) {
      return res.status(402).json({ error: 'proof hash is not bound to this agent/request' });
    }

    if (rec.status === 'awaiting-payment') {
      let received = false;
      for (let i = 0; i < AWAIT_RECEIVED_TRIES; i++) {
        let invoice;
        try {
          invoice = await fiberClient.getInvoice(hash);
        } catch (err) {
          return res.status(502).json({ error: `failed to check invoice: ${err.message}` });
        }
        if (invoice.status === 'Received') {
          received = true;
          break;
        }
        if (invoice.status === 'Cancelled' || invoice.status === 'Expired') {
          proofState.delete(hash);
          return res.status(410).json({ error: `invoice ${invoice.status.toLowerCase()}` });
        }
        await new Promise((r) => setTimeout(r, AWAIT_RECEIVED_INTERVAL_MS));
      }
      if (!received) return res.status(402).json({ error: 'invoice not received yet, retry' });

      rec.status = 'delivered';
      rec.deliveredAt = Date.now();

      const originalJson = res.json.bind(res);
      res.json = (body) => {
        const receiptPayload = {
          receiptId: crypto.randomUUID(),
          agentId: agent.agentId,
          requestHash: agent.requestHash,
          paymentHash: hash,
          amountShannons: '0',
          status: 'delivered-pending-proof',
          timestamp: Date.now(),
        };
        const signed = signReceipt(receiptPayload, pqSeed);
        res.setHeader('X-Receipt', Buffer.from(JSON.stringify(receiptPayload)).toString('base64'));
        res.setHeader('X-Receipt-Sig', signed.signature);
        res.setHeader('X-PQ-Algorithm', signed.algorithm);
        return originalJson(body);
      };
      return next();
    }

    return res.status(409).json({ error: `proof hash already finalized or in progress (${rec.status})` });
  };
}

async function settleProof(fiberClient, paymentHash, preimage) {
  const rec = proofState.get(paymentHash);
  if (!rec) throw new Error('unknown payment hash');
  if (rec.status !== 'delivered') throw new Error(`cannot settle from status ${rec.status}`);
  if (sha256Hex(preimage) !== paymentHash) throw new Error('preimage does not match payment hash');

  await fiberClient.settleInvoice(paymentHash, preimage);
  rec.status = 'settled';
  const receipt = finalizeReceipt({ pqSeed: rec.pqSeed }, rec, paymentHash, { refunded: false });
  if (rec.onReceipt) rec.onReceipt(receipt);
  proofState.delete(paymentHash);
  return receipt;
}

async function rejectProof(fiberClient, paymentHash, reason) {
  const rec = proofState.get(paymentHash);
  if (!rec) throw new Error('unknown payment hash');
  if (rec.status !== 'delivered') throw new Error(`cannot reject from status ${rec.status}`);

  await fiberClient.cancelInvoice(paymentHash);
  rec.status = 'refunded';
  const receipt = finalizeReceipt({ pqSeed: rec.pqSeed }, rec, paymentHash, { refunded: true, reason });
  if (rec.onReceipt) rec.onReceipt(receipt);
  proofState.delete(paymentHash);
  return receipt;
}

export { requireFiberProof, settleProof, rejectProof, proofState, sha256Hex };
