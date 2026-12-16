# Qorbit Fiber

Post-quantum pay-per-call for AI agents on Nervos Fiber (CKB testnet, mainnet-ready).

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

## Repo layout

- `backend/` — Express API, x402-over-Fiber middleware, ML-DSA-44 signing, Fiber RPC
  client, Merkle anchoring service.
- `sdk/` — `QorbitFiber` client: handles the 402 → pay → retry → verify
  loop for an agent.
- `scripts/` — `demo-agent.js` (20 real paid calls), `addresses.js`, `open-channel.js`.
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

## API

- `GET /api/health`, `/api/stats`, `/api/receipts`, `/api/receipts/:id/verify`,
  `/api/anchors`, `/.well-known/agent.json` — free.
- `GET /api/paid/price/:symbol` (~1 CKB), `POST /api/paid/summarize` (~2 CKB) — paid,
  require the x402-over-Fiber flow above.

## Testnet only

Everything here runs on CKB testnet (Pudge) with faucet CKB. No real money is involved
anywhere in this project.
