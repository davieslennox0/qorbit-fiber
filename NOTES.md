# Implementation notes / deviations from the original spec

These are real things discovered while building against the actual `nervosnetwork/fiber`
(tag `v0.10.1`) RPC docs, `@ckb-ccc/core`, and the live testnet — not assumptions. Recorded
per the "never invent Fiber RPC fields" rule: when something didn't match a naive reading of
the brief, this is where the difference is noted.

## fnn (Fiber Network Node)

- **Key file format**: `ckb/key` must be plain 64-char lowercase hex with **no `0x` prefix**.
  A prefixed key fails with `key file appears to be plaintext but has an unsupported 0x
  prefix`. On first successful run, fnn encrypts the file in place using
  `FIBER_SECRET_KEY_PASSWORD`.
- **pm2 startup race**: launching fnn under pm2 on its very first run (before the key has
  gone through its plaintext → encrypted transition) reliably fails with the same "0x
  prefix" error in an internal retry loop, even though the exact same binary/args/key run
  standalone succeeds immediately. Root cause wasn't pinned at the Rust level; the working
  fix is to run each node once manually/standalone until the key file is confirmed encrypted
  (`wc -c ckb/key` goes from 64 to ~77 bytes), *then* hand it to pm2.
- **PeerId for `connect_peer`**: the multiaddr's `/p2p/<...>` segment needs the tentacle/
  libp2p PeerId (base58, "Qm..." prefix) derived from the node's pubkey — *not* the raw
  secp256k1 hex pubkey `node_info` returns. Derivation (confirmed against
  `nervosnetwork/tentacle` tag `0.7.7`, `secio/src/peer_id.rs`): multihash =
  `[0x12, 0x20] ++ sha256(raw_pubkey_bytes)`, then base58 (Bitcoin alphabet, no checksum).
  Implemented in `backend/src/services/fiber.js` (`peerIdFromPubkey`).
- **fnn has no generic "send CKB" RPC.** Its wallet only supports Fiber channel funding/
  closing (`open_channel`, `shutdown_channel`) — there's no way to move its on-chain
  balance to an arbitrary address without closing a channel. Merkle-root anchoring therefore
  uses a separate, dedicated CKB wallet (`ANCHOR_PRIVATE_KEY` in `.env`), funded independently
  via faucet, not the provider's Fiber wallet.
- **Channel liquidity is directional.** A channel funded entirely by the provider gives the
  provider 100% local balance and the counterparty 0% — the agent can't pay anyone
  through a channel it didn't help fund. A second, agent-funded channel was opened
  specifically to give the agent real outbound capacity; this is the channel actually used
  for payment-flow testing. The spec's Phase 1 only described opening one channel.

## Signing

- Two distinct signing schemes live in `pq-signing.js`: `hashPayload`/`signPayload` (JSON-
  canonicalized, used for receipts and generic payloads) and `hashRawString`/`signRawString`
  (raw string concatenation, used for per-request signing per the spec's literal
  `sha256(method+path+body+ts)` requirement). Using JSON.stringify for the request-signing
  path would have added quoting artifacts the client never signed over.
- **Invoice binding excludes the timestamp.** Binding a minted invoice to the full signed
  string (including `ts`) breaks on a legitimate retry, since each request — including
  the paid retry — is freshly signed with a new timestamp for replay protection. The
  binding key is `sha256(agentId:method:path:bodyStr)` (no `ts`); the full string (with `ts`)
  is still used for per-request signature/replay verification.

## Backend

- `express.json()`'s `verify` callback (used to capture `req.rawBody` for signature
  verification) only fires when a body is actually parsed. For a bodyless GET, the fallback
  must be the literal empty string `''`, not `JSON.stringify(req.body || '')` (which produces
  `"{}"`, since express defaults `req.body` to `{}`).

## Project layout

- `scripts/` and `sdk/` sit at the repo root with no root-level `node_modules` in the spec's
  original layout. `scripts/addresses.js` needs `@ckb-ccc/core`, which only existed under
  `backend/node_modules`. Fixed by giving the project root its own `package.json`
  (`type: module`) and installing `@ckb-ccc/core` there too.
- `ecosystem.config.js` had to be renamed to `ecosystem.config.cjs` — the root
  `package.json`'s `"type": "module"` makes pm2's CommonJS `require()`-based config loading
  fail otherwise.

## Pay-on-proof (hold invoices)

- `new_invoice`'s default `hash_algorithm` is `ckb_hash` (CKB's own hash), **not** `sha256`.
  A payment hash computed client-side with `sha256` (as everything else in this project
  does) must pass `hash_algorithm: 'sha256'` explicitly to `new_invoice`, or `settle_invoice`
  fails with `Hash mismatch`. Confirmed empirically via `scripts/hold-invoice-test.js`.
- `cancel_invoice`'s doc comment says it "only" works while an invoice is `Open`. Empirically
  (same test script) it also works on a `Received` (held, HTLC-locked) invoice: it
  transitions to `Cancelled` and the payer's `send_payment` resolves to `Failed` within
  seconds — not the 16-hour minimum `final_expiry_delta` a natural timeout would need.
  This is what makes pay-on-proof practical: reject is fast, not a multi-hour wait.

## Deployment

- `qorbitpay.xyz` was already live, serving an unrelated project (a Nimiq Pay Mini App /
  BNB Chain tokenized stocks site, from `/var/www/qorbitpay`) — confirmed with the
  project owner before replacing that Caddy block. The prior config is backed up at
  `/etc/caddy/Caddyfile.bak-qorbit-fiber-cutover-20261216-205732`; those files remain on disk
  untouched.
- **Caddy directive order gotcha**: Caddy's default Caddyfile directive order runs
  `try_files` *before* `reverse_proxy`, regardless of the order they're written in the file.
  A naive `reverse_proxy /api/* ...` followed by `root` / `try_files` / `file_server` for the
  SPA fallback gets silently swallowed — `try_files` rewrites `/api/*` to `/index.html`
  before `reverse_proxy`'s matcher ever sees the original path. Fixed by wrapping everything
  in a `route { }` block, which forces literal top-to-bottom execution.
