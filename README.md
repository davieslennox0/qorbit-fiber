# Qorbit Fiber

One command's worth of protocol to charge AI agents per call over Nervos Fiber — with
pay-on-proof refunds and post-quantum receipts.

Built for the CKBoost **"Show Me the Use Case"** hackathon.

Live demo: https://qorbitpay.xyz (CKB testnet only — zero real money)

## What this is

An AI agent calls a paid API. The API replies `402 Payment Required` with a real Nervos
Fiber invoice. The agent's own Fiber node pays it — instantly, off-chain, over an
existing payment channel. The agent retries the request with proof of payment and gets back
its data plus a signed receipt. Every signed request and receipt uses **ML-DSA-44**
(post-quantum). Receipts are periodically batched into a Merkle tree, and the root is
anchored to a real cell on CKB testnet, so a third party can verify "this batch of payments
happened" without trusting either side.

## Post-quantum scope (stated plainly)

| Layer | Mechanism | Post-quantum |
|---|---|---|
| Agent / provider identity | ML-DSA-44 (FIPS 204) | yes |
| Payment receipts | ML-DSA-44 signature over each receipt | yes |
| Batch integrity | SHA-256 Merkle tree, root anchored on-chain | yes |
| Fiber payment channels | secp256k1 (CKB / Nervos Fiber protocol) | **no** |
| Settlement address (stretch) | SPHINCS+ — roadmap, not yet live | **no** |

Fiber channels themselves run on secp256k1, same as the rest of CKB today — that's a
protocol-level fact, not something this project changes. What *is* post-quantum here is
everything this project controls: agent/provider identity, every signed request, every
receipt, and the Merkle anchoring. SPHINCS+ settlement is listed as roadmap because it
depends on `cryptape/quantum-resistant-lock-script`'s testnet deployment, which wasn't
confirmed live during the hackathon window — see below.

## Architecture

```
agent                          provider
  |  1. sign request (ML-DSA-44)   |
  |-------------------------------->|
  |  2. 402 + real Fiber invoice   |
  |<--------------------------------|
  |  3. pay invoice over Fiber     |
  |-------- (off-chain) ---------->|  (agent's fnn node -> provider's fnn node)
  |  4. retry w/ X-Payment-Hash    |
  |-------------------------------->|
  |  5. 200 + data + signed receipt|
  |<--------------------------------|
                                     |
                           every 25 receipts / 10 min:
                           Merkle root -> CKB testnet cell
```

Two `fnn` (Fiber Network Node) processes run side by side — one for the provider, one
for a demo agent — connected by a real payment channel funded on CKB testnet (Pudge).

### Pay-on-proof (escrow without a contract — it's the HTLC)

Alongside the plain invoice flow above, gated routes can opt into **pay-on-proof**: the
agent locks funds in a Fiber *hold invoice* (a payment hash it generates itself, with the
preimage known only to it) before the provider can claim anything. The provider delivers
the response while the HTLC is still held, the agent verifies it, then either:

- **settles** — reveals the preimage, the provider's `settle_invoice` call claims the funds, or
- **rejects** — the provider's `cancel_invoice` call fails the HTLC back to the agent, who pays nothing.

Both resolve in seconds. This is why Fiber is a better fit than an account-based payment
rail here: payment, escrow, and refund are all the *same* off-chain HTLC — no escrow smart
contract, no per-call gas, and refund-on-timeout is a protocol primitive instead of a
trust assumption. See `backend/src/middleware/proof.js`, the SDK's `callProof()`, and
`scripts/demo-proof.js` (confirmed live: 8 settled, 2 correctly refunded for 0 cost, across
10 real calls — see NOTES.md for what had to be verified empirically to make this work).

## Repo layout

- `backend/` — Express API, x402-over-Fiber middleware, ML-DSA-44 signing, Fiber RPC
  client, Merkle anchoring service.
- `sdk/` — `QorbitFiber` client: handles the 402 → pay → retry → verify
  loop for an agent.
- `scripts/` — `demo-agent.js` (20 real paid calls), `demo-proof.js` (10 pay-on-proof
  calls), `hold-invoice-test.js` (the feasibility check behind pay-on-proof),
  `addresses.js`, `open-channel.js`.
- `fiber/{provider,agent}/` — per-node fnn config/data dirs (gitignored).
- `frontend/` — the dashboard served at qorbitpay.xyz: live feed, security model,
  integration snippets, receipt verification tool.
- `NOTES.md` — real deviations found while building against the actual Fiber RPC docs
  and `@ckb-ccc/core`, instead of assumptions.
- `SUBMISSION.md` — hackathon submission write-up.

## Running it locally

Requires two funded CKB testnet wallets (via https://faucet.nervos.org/) — one for
each `fnn` node — plus a small amount for the dedicated anchor wallet.

```bash
# 1. fnn nodes (first run each standalone once, see NOTES.md, then under pm2)
~/fnn-release/fnn -c fiber/provider/config.yml -d fiber/provider
~/fnn-release/fnn -c fiber/agent/config.yml -d fiber/agent

# 2. backend
cd backend && npm install && node src/server.js

# 3. demo agent (20 real paid calls over Fiber)
cd .. && node scripts/demo-agent.js

# 4. frontend
cd frontend && npm install && npm run build
```

Set `NETWORK=testnet|mainnet` in `.env` as a single switch — this project only ever
runs against testnet; mainnet is never actually exercised.

## Wrap any API in one command

`cli/` is a small, separate package (`qorbit-fiber`) that puts x402-over-Fiber payment
gating in front of an existing HTTP API without touching that API's own code:

```bash
node cli/bin/qorbit-fiber.js wrap http://127.0.0.1:4100 \
  --price 50000000 --port 4102 \
  --fiber-rpc http://127.0.0.1:8227 --pq-seed "$PQ_SEED"
```

Confirmed live against a toy API: every request needs a signed agent identity and a paid
Fiber invoice, then the real response is proxied through with a signed receipt attached —
same mechanics as the rest of this project, reused rather than reimplemented
(`backend/src/wrap-server.js`). `qorbit-fiber init` scaffolds a `qorbit.config.json` so the
flags above can live in a file instead. Not published to npm — `npx qorbit-fiber wrap`
is the intended end state, but publishing a package is a separate, deliberate step this
submission didn't take. `wrap-mcp` (wrapping a stdio MCP server the same way) is listed in
Roadmap, not built.

## API

- `GET /api/health`, `/api/stats`, `/api/receipts`, `/api/receipts/:id/verify`,
  `/api/anchors`, `/.well-known/agent.json` — free.
- `GET /api/paid/price/:symbol` (~1 CKB), `POST /api/paid/summarize` (~2 CKB) — paid,
  require the x402-over-Fiber flow above.
- `GET /api/paid/quote/:symbol`, `GET /api/paid/flaky` (~1 CKB each) — pay-on-proof demo
  endpoints; `POST /api/proof/settle`, `POST /api/proof/reject` resolve them.

## Testnet only

Everything here runs on CKB testnet (Pudge) with faucet CKB. No real money is involved
anywhere in this project.
