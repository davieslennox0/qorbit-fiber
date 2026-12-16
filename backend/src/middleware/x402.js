// HTTP 402 Payment Required middleware, settling over a Fiber testnet invoice instead of an
// on-chain x402 "exact" EIP-3009 transfer. Flow per request to a gated route:
//   1. verify the caller's ML-DSA-44 request signature (X-Agent-*) - reject before any
//      payment logic runs.
//   2. no X-Payment-Hash header -> mint a Fiber invoice, return 402 with the invoice.
//   3. X-Payment-Hash header present -> check it's Paid and bound to this exact agent+request,
//      single-use, then call the handler.
//   4. after the handler responds -> sign and attach a receipt, append it to receipts.jsonl.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { verifyRawString, signReceipt } from './pq-signing.js';

const X402_VERSION = 1;
const MAX_CLOCK_SKEW_MS = 60_000;
const RECEIPTS_PATH = path.join(process.cwd(), 'data', 'receipts.jsonl');

class X402PaymentError extends Error {}

// payment_hash -> { agentId, agentPubKey, requestHash, amountShannons, description, used }
const pendingInvoices = new Map();

function requestHashFor(method, pathStr, body, ts) {
  return `${method}:${pathStr}:${body}:${ts}`;
}

function verifyAgentSignature(req) {
  const agentId = req.headers['x-agent-id'];
  const pubKey = req.headers['x-agent-pubkey'];
  const sig = req.headers['x-agent-sig'];
  const ts = req.headers['x-agent-ts'];
  if (!agentId || !pubKey || !sig || !ts) {
    throw new X402PaymentError('missing X-Agent-Id / X-Agent-PubKey / X-Agent-Sig / X-Agent-Ts');
  }
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > MAX_CLOCK_SKEW_MS) {
    throw new X402PaymentError('X-Agent-Ts is missing or too far from server time');
  }
  const bodyStr = req.rawBody != null ? req.rawBody : '';
  const signed = requestHashFor(req.method, req.originalUrl, bodyStr, ts);
  let ok;
  try {
    ok = verifyRawString(signed, sig, pubKey);
  } catch {
    ok = false;
  }
  if (!ok) throw new X402PaymentError('invalid X-Agent-Sig');
  // The invoice-binding key deliberately excludes the timestamp: it identifies "this agent
  // calling this resource with this body" across the initial 402 and the paid retry, which
  // necessarily carry different timestamps (each request is individually replay-protected
  // by its own X-Agent-Ts/X-Agent-Sig).
  const bindingKey = crypto.createHash('sha256').update(`${agentId}:${req.method}:${req.originalUrl}:${bodyStr}`).digest('hex');
  return { agentId, pubKey, requestHash: bindingKey };
}

function appendReceipt(receipt) {
  fs.mkdirSync(path.dirname(RECEIPTS_PATH), { recursive: true });
  fs.appendFileSync(RECEIPTS_PATH, JSON.stringify(receipt) + '\n');
}

/// Express middleware factory. `fiberClient` is the provider's FiberClient instance;
/// `priceShannons` is the amount required per call; `description` is the invoice memo.
function requireFiberPayment({ fiberClient, priceShannons, description, pqSeed, providerIdPromise, onReceipt }) {
  return async (req, res, next) => {
    let agent;
    try {
      agent = verifyAgentSignature(req);
    } catch (err) {
      return res.status(401).json({ error: err.message });
    }

    const paymentHash = req.headers['x-payment-hash'];

    if (!paymentHash) {
      try {
        const invoice = await fiberClient.newInvoice({
          amountShannons: priceShannons,
          description,
          currency: 'Fibt',
        });
        const hash = invoice.invoice.data.payment_hash;
        pendingInvoices.set(hash, {
          agentId: agent.agentId,
          agentPubKey: agent.pubKey,
          requestHash: agent.requestHash,
          amountShannons: priceShannons,
          description,
          used: false,
        });
        return res.status(402).json({
          x402Version: X402_VERSION,
          accepts: [
            {
              scheme: 'fiber-invoice',
              network: 'ckb-testnet',
              maxAmountRequired: priceShannons.toString(),
              asset: 'CKB',
              payTo: await providerIdPromise,
              resource: req.originalUrl,
              description,
              maxTimeoutSeconds: 300,
              extra: {
                invoiceAddress: invoice.invoice_address,
                paymentHash: hash,
              },
            },
          ],
        });
      } catch (err) {
        return res.status(502).json({ error: `failed to create invoice: ${err.message}` });
      }
    }

    const pending = pendingInvoices.get(paymentHash);
    if (!pending) {
      return res.status(402).json({ error: 'unknown payment hash, request a new invoice' });
    }
    if (pending.used) {
      return res.status(402).json({ error: 'payment hash already used' });
    }
    if (pending.agentId !== agent.agentId || pending.requestHash !== agent.requestHash) {
      return res.status(402).json({ error: 'payment hash is not bound to this agent/request' });
    }

    let invoiceStatus;
    try {
      invoiceStatus = await fiberClient.getInvoice(paymentHash);
    } catch (err) {
      return res.status(502).json({ error: `failed to check invoice: ${err.message}` });
    }
    if (invoiceStatus.status !== 'Paid') {
      return res.status(402).json({ error: `invoice not paid yet (status: ${invoiceStatus.status})` });
    }

    pending.used = true;
    pendingInvoices.delete(paymentHash);

    const originalJson = res.json.bind(res);
    res.json = (body) => {
      const receiptPayload = {
        receiptId: crypto.randomUUID(),
        agentId: agent.agentId,
        requestHash: agent.requestHash,
        paymentHash,
        amountShannons: priceShannons.toString(),
        timestamp: Date.now(),
      };
      const signed = signReceipt(receiptPayload, pqSeed);
      res.setHeader('X-Receipt', Buffer.from(JSON.stringify(receiptPayload)).toString('base64'));
      res.setHeader('X-Receipt-Sig', signed.signature);
      res.setHeader('X-PQ-Algorithm', signed.algorithm);
      const storedReceipt = { ...receiptPayload, signature: signed.signature, publicKey: signed.publicKey, algorithm: signed.algorithm };
      appendReceipt(storedReceipt);
      if (onReceipt) onReceipt(storedReceipt);
      return originalJson(body);
    };

    next();
  };
}

export { requireFiberPayment, verifyAgentSignature, requestHashFor, X402PaymentError, pendingInvoices, appendReceipt, RECEIPTS_PATH };
