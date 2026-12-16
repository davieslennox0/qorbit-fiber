import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { FiberClient } from './services/fiber.js';
import { requireFiberPayment } from './middleware/x402.js';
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
      { path: '/api/paid/price/:symbol', method: 'GET', priceShannons: '100000000', description: 'deterministic mock price lookup' },
      { path: '/api/paid/summarize', method: 'POST', priceShannons: '200000000', description: 'extractive text summary' },
    ],
    paymentScheme: 'fiber-invoice',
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

app.listen(PORT, () => {
  console.log(`qorbit-fiber backend listening on :${PORT} (network=${NETWORK})`);
});
