// JSON-RPC 2.0 client for a Fiber Network Node (fnn), per the RPC methods documented in
// nervosnetwork/fiber's crates/fiber-lib/src/rpc/README.md (v0.10.1). All param/return
// shapes below are taken directly from that doc - not invented.
import { sha256 } from '@noble/hashes/sha2.js';
import bs58pkg from 'bs58';

const bs58 = bs58pkg.default || bs58pkg;

// Derives a tentacle/libp2p PeerId (base58 multihash) from a node's secp256k1 identity
// pubkey, per nervosnetwork/tentacle (tag 0.7.7) secio/src/peer_id.rs: PeerId::from_seed
// sha256-hashes the raw pubkey bytes directly (no protobuf wrapping) and prefixes with the
// multihash header [sha256 code 0x12, length 0x20]. Needed because /p2p/<...> multiaddr
// segments (connect_peer's `address` param) use this PeerId, not the raw hex pubkey.
function peerIdFromPubkey(hexPubkey) {
  const pub = Buffer.from(hexPubkey, 'hex');
  const digest = sha256(pub);
  const multihash = Buffer.concat([Buffer.from([0x12, 0x20]), digest]);
  return bs58.encode(multihash);
}

function hexU64(n) {
  return '0x' + BigInt(n).toString(16);
}

function hexU128(n) {
  return '0x' + BigInt(n).toString(16);
}

function fromHex(h) {
  return BigInt(h);
}

class FiberClient {
  constructor(rpcUrl) {
    this.rpcUrl = rpcUrl;
    this._id = 0;
  }

  async call(method, params) {
    const id = ++this._id;
    const res = await fetch(this.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: [params ?? {}] }),
    });
    const body = await res.json();
    if (body.error) {
      throw new Error(`fiber rpc ${method} failed: ${JSON.stringify(body.error)}`);
    }
    return body.result;
  }

  nodeInfo() {
    return this.call('node_info', {});
  }

  listChannels(opts = {}) {
    return this.call('list_channels', opts);
  }

  connectPeer({ address, pubkey, save }) {
    return this.call('connect_peer', { address, pubkey, save });
  }

  listPeers() {
    return this.call('list_peers', {});
  }

  openChannel({ pubkey, fundingAmountShannons, public: isPublic, shutdownScript }) {
    return this.call('open_channel', {
      pubkey,
      funding_amount: hexU128(fundingAmountShannons),
      public: isPublic,
      shutdown_script: shutdownScript,
    });
  }

  // currency: 'Fibt' for CKB testnet, per the Currency enum. Pass paymentHash (no
  // paymentPreimage) for a hold invoice: per the RPC docs, the TLC is accepted and held
  // until the preimage is later supplied via settleInvoice.
  // hashAlgorithm defaults to fnn's own default ('ckb_hash') when omitted - pass 'sha256'
  // explicitly for hold invoices, since the payment_hash is computed client-side with
  // sha256 (@noble/hashes), not CKB's blake2b-based ckb_hash.
  newInvoice({ amountShannons, description, currency = 'Fibt', expirySeconds, finalExpiryDeltaMs, paymentHash, paymentPreimage, hashAlgorithm }) {
    return this.call('new_invoice', {
      amount: hexU128(amountShannons),
      description,
      currency,
      expiry: expirySeconds != null ? hexU64(expirySeconds) : undefined,
      final_expiry_delta: finalExpiryDeltaMs != null ? hexU64(finalExpiryDeltaMs) : undefined,
      payment_hash: paymentHash,
      payment_preimage: paymentPreimage,
      hash_algorithm: hashAlgorithm,
    });
  }

  getInvoice(paymentHash) {
    return this.call('get_invoice', { payment_hash: paymentHash });
  }

  // Settles a held invoice by revealing the preimage. Per the RPC docs this is the only
  // documented way to resolve a `Received` (held, HTLC-locked) invoice.
  settleInvoice(paymentHash, paymentPreimage) {
    return this.call('settle_invoice', { payment_hash: paymentHash, payment_preimage: paymentPreimage });
  }

  // Per the RPC docs, only works while the invoice is still `Open` (not yet `Received`).
  cancelInvoice(paymentHash) {
    return this.call('cancel_invoice', { payment_hash: paymentHash });
  }

  sendPayment({ invoice, targetPubkey, amountShannons, keysend, allowSelfPayment }) {
    return this.call('send_payment', {
      invoice,
      target_pubkey: targetPubkey,
      amount: amountShannons != null ? hexU128(amountShannons) : undefined,
      keysend,
      allow_self_payment: allowSelfPayment,
    });
  }

  getPayment(paymentHash) {
    return this.call('get_payment', { payment_hash: paymentHash });
  }
}

export { FiberClient, hexU64, hexU128, fromHex, peerIdFromPubkey };
