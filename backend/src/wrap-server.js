// Generic x402-over-Fiber gateway: wraps any existing HTTP API with payment gating, without
// touching the target's own code. Every request must carry a signed ML-DSA-44 identity
// (same X-Agent-* headers the rest of this project uses) and pay a Fiber invoice before it's
// proxied through to `targetUrl`. This is the engine behind `qorbit-fiber wrap` (cli/).
import express from 'express';
import { requireFiberPayment } from './middleware/x402.js';
import { FiberClient } from './services/fiber.js';
import { getPqKeypair, toBase64 } from './middleware/pq-signing.js';

function startWrapServer({ targetUrl, priceShannons, port, fiberRpcUrl, pqSeed, description }) {
  const fiberClient = new FiberClient(fiberRpcUrl);
  const providerIdPromise = fiberClient.nodeInfo().then((i) => i.pubkey);
  const providerPqPubKey = toBase64(getPqKeypair(pqSeed).publicKey);

  const app = express();
  app.use(express.json({
    verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); },
  }));

  // Required by the QorbitFiber SDK's call() to verify the receipt signature attached below.
  app.get('/.well-known/agent.json', async (req, res) => {
    res.json({
      name: `qorbit-fiber wrap: ${targetUrl}`,
      fiberPubkey: await providerIdPromise,
      pqAlgorithm: 'ML-DSA-44',
      pqPublicKey: providerPqPubKey,
      endpoints: [{ path: '/*', method: '*', priceShannons: priceShannons.toString(), description, scheme: 'fiber-invoice' }],
      paymentScheme: 'fiber-invoice',
    });
  });

  app.use(
    requireFiberPayment({
      fiberClient,
      priceShannons: BigInt(priceShannons),
      description: description || `paid access to ${targetUrl}`,
      pqSeed,
      providerIdPromise,
    }),
  );

  // Payment verified - proxy through to the wrapped target, unmodified.
  app.use(async (req, res) => {
    const upstreamUrl = new URL(req.originalUrl, targetUrl);
    try {
      const upstreamRes = await fetch(upstreamUrl, {
        method: req.method,
        headers: { 'content-type': req.headers['content-type'] || 'application/json' },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : (req.rawBody || undefined),
      });
      const text = await upstreamRes.text();
      res.status(upstreamRes.status);
      // res.json below (installed by requireFiberPayment) only fires through res.json(),
      // so route the upstream body through it to get the receipt headers attached.
      let body;
      try { body = JSON.parse(text); } catch { body = { raw: text }; }
      res.json(body);
    } catch (err) {
      res.status(502).json({ error: `upstream request failed: ${err.message}` });
    }
  });

  return new Promise((resolve) => {
    const server = app.listen(port, () => resolve({ server, providerIdPromise }));
  });
}

export { startWrapServer };
