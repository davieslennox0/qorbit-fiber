# Qorbit Fiber — CKBoost "Show Me the Use Case" submission

**Live demo:** https://qorbitpay.xyz
**Repo:** https://github.com/davieslennox0/qorbit-fiber
**Network:** CKB testnet (Pudge) only — zero real money anywhere in this project.

## The use case

AI agents increasingly call paid APIs — price feeds, inference, summarization —
machine to machine, with no human in the loop to click "approve." That needs a payment
rail that's instant, cheap per call, and doesn't trust either side. Nervos Fiber (a
Lightning-style payment channel network on CKB) is a natural fit: off-chain, sub-second
settlement, on-chain-anchored security.

Qorbit Fiber wires that up end to end: an agent signs every request with a post-quantum
signature, pays a real Fiber invoice when challenged with `402 Payment Required`, and gets
back a post-quantum-signed receipt. Batches of receipts are Merkle-anchored to CKB testnet
so the whole payment history is independently auditable, not just a log entry on the
provider's server.

One line: **one command's worth of protocol to charge AI agents per call over Fiber — with
pay-on-proof refunds and post-quantum receipts.**

Why Fiber specifically, not just "a payment rail": payment, escrow, and refund collapse
into *one* off-chain HTLC. No escrow smart contract, no per-call gas, and refund-on-timeout
is a protocol primitive, not a trust assumption the provider has to honor. That's the
pay-on-proof feature below, and it's the part of this submission we think is genuinely
novel rather than a restatement of "x402 but on Fiber."

## What's actually real (not simulated)

- Two real `fnn` (Fiber Network Node) processes on CKB testnet, funded via faucet,
  connected to the public testnet gossip network and to each other.
- A real payment channel, funded from the agent's own testnet balance, with real spendable
  liquidity on the agent's side.
- `scripts/demo-agent.js` makes 20 real paid API calls — each one a real `402` →
  real Fiber invoice → real off-chain payment → real signed receipt. No on-chain
  transaction per call (that's the point of a payment channel).
- Real CKB testnet transactions anchoring Merkle roots of batched receipts — visible on
  the Pudge explorer via the "Verify a receipt" tool on the live site.
- Every request and receipt is signed with real ML-DSA-44 (ml_dsa44 from
  `@noble/post-quantum`), verified independently, including tamper-detection.
- **Pay-on-proof via real Fiber hold invoices**: `scripts/demo-proof.js` makes 10 real
  calls against two demo endpoints (one always-good, one ~50% bad). 8 settled (800,000,000
  shannons actually paid, confirmed via each call's own signed receipt), 2 were correctly
  refunded at 0 cost to the agent when the response failed verification — escrow
  without a contract, confirmed live, not simulated.

## What's roadmap, stated honestly

- **SPHINCS+ settlement address** (the stretch goal): not live. It depends on
  `cryptape/quantum-resistant-lock-script`'s testnet deployment, which wasn't confirmed
  during the build window. Rather than fake a lock script or guess a code hash, this is
  left as roadmap — see the Security model table on the site and in `README.md`.
- **Fiber channels are secp256k1**, not post-quantum — that's a fact about the Fiber
  protocol itself today, not something this project overclaims past. The post-quantum
  surface here is identity, request signing, receipts, and anchoring — everything this
  project actually controls.

## Prior art / inspiration

API monetization and pay-on-proof agent escrow concepts from Crypto World's Fair (Tempo
track), rebuilt natively on Fiber payment channels rather than an account-based rail.

## Architecture

See `README.md` for the full request-flow diagram and repo layout. In short: Express +
x402-over-Fiber middleware on the backend, a small SDK that handles the pay-and-retry loop
for agents, and a dashboard frontend showing the live payment feed, how-it-works, the
security model, and a receipt-verification tool backed by real Merkle proofs.

## Scope note

An earlier draft of this add-on also specified a `qorbit-fiber wrap` / `wrap-mcp` CLI for
monetizing any existing HTTP API or MCP server in one command. The `wrap` half is built
and confirmed live (`cli/`, reusing the same middleware as the rest of this project — see
README.md's "Wrap any API in one command"). `wrap-mcp` (the same idea for a stdio MCP
server), the example apps, and publishing the CLI to npm are deliberately left out — each
is a separate, product-sized piece of work on its own, and depth on pay-on-proof and a
working `wrap` (both confirmed live end to end) was a better use of the time than breadth
across all of it.

## Build notes

Every Fiber RPC call and CKB code path was checked against the actual `nervosnetwork/fiber`
RPC docs (tag `v0.10.1`) and `@ckb-ccc/core`'s real API — nothing was invented. Several
real gaps between a naive reading of the brief and how Fiber/fnn/CKB actually behave are
documented in `NOTES.md` (key file format, PeerId derivation for `connect_peer`, channel
liquidity direction, invoice-binding replay-protection design, a Caddy directive-ordering
bug that silently broke the API proxy, and more).
