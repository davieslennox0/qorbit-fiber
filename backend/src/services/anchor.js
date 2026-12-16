// Batches signed receipts into a Merkle tree and anchors the root to a CKB testnet cell
// every 25 receipts, or every 10 minutes if any are pending. Anchoring uses its own
// dedicated wallet (ANCHOR_PRIVATE_KEY), separate from the Fiber nodes' wallets.
import fs from 'fs';
import path from 'path';
import { ClientPublicTestnet, ClientPublicMainnet, SignerCkbPrivateKey, Transaction, fixedPointFrom } from '@ckb-ccc/core';
import { sha256, buildLayers, getRoot, getProof, verifyProof } from '../utils/merkle.js';

const ANCHORS_PATH = path.join(process.cwd(), 'data', 'anchors.jsonl');
const BATCH_SIZE = Number(process.env.ANCHOR_BATCH_SIZE) || 25;
const MAX_WAIT_MS = 10 * 60 * 1000;

// Output data layout (our own format, not a standard): magic "QFB1" (4 bytes) + root
// (32 bytes) + count (4 bytes, big-endian u32) + fromTimestamp (8 bytes, BE u64 ms) +
// toTimestamp (8 bytes, BE u64 ms).
const MAGIC = Buffer.from('51464231', 'hex');

function leafFor(receipt) {
  return sha256(Buffer.from(JSON.stringify(receipt)));
}

function encodeAnchorData({ root, count, fromTimestamp, toTimestamp }) {
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32BE(count, 0);
  const fromBuf = Buffer.alloc(8);
  fromBuf.writeBigUInt64BE(BigInt(fromTimestamp), 0);
  const toBuf = Buffer.alloc(8);
  toBuf.writeBigUInt64BE(BigInt(toTimestamp), 0);
  return Buffer.concat([MAGIC, root, countBuf, fromBuf, toBuf]);
}

function readAnchors() {
  if (!fs.existsSync(ANCHORS_PATH)) return [];
  return fs.readFileSync(ANCHORS_PATH, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function appendAnchor(anchor) {
  fs.mkdirSync(path.dirname(ANCHORS_PATH), { recursive: true });
  fs.appendFileSync(ANCHORS_PATH, JSON.stringify(anchor) + '\n');
}

class AnchorService {
  constructor({ anchorPrivateKey, network = 'testnet' }) {
    this.network = network;
    this.pending = []; // { receipt }
    this.clientOwner = network === 'mainnet' ? ClientPublicMainnet.open() : ClientPublicTestnet.open();
    this.client = this.clientOwner.value;
    this.signer = anchorPrivateKey ? new SignerCkbPrivateKey(this.client, anchorPrivateKey) : null;
    this._timer = setInterval(() => this._flushIfDue().catch((e) => console.error('anchor flush failed:', e.message)), 60_000);
  }

  recordReceipt(receipt) {
    this.pending.push(receipt);
    if (this.pending.length >= BATCH_SIZE) {
      this._flush().catch((e) => console.error('anchor flush failed:', e.message));
    }
  }

  async _flushIfDue() {
    if (this.pending.length === 0) return;
    const oldestTs = this.pending[0].timestamp;
    if (Date.now() - oldestTs >= MAX_WAIT_MS) {
      await this._flush();
    }
  }

  async _flush() {
    if (!this.signer) {
      console.error('anchor: no ANCHOR_PRIVATE_KEY configured, skipping anchor (receipts remain queued)');
      return;
    }
    const batch = this.pending.splice(0, this.pending.length);
    if (batch.length === 0) return;

    const leaves = batch.map(leafFor);
    const layers = buildLayers(leaves);
    const root = getRoot(layers);
    const fromTimestamp = batch[0].timestamp;
    const toTimestamp = batch[batch.length - 1].timestamp;
    const data = encodeAnchorData({ root, count: batch.length, fromTimestamp, toTimestamp });

    const lock = (await this.signer.getRecommendedAddressObj()).script;
    const tx = Transaction.from({
      outputs: [{ capacity: fixedPointFrom(200), lock }],
      outputsData: ['0x' + data.toString('hex')],
    });
    await tx.completeInputsByCapacity(this.signer);
    await tx.completeFeeBy(this.signer);
    const txHash = await this.signer.sendTransaction(tx);

    appendAnchor({
      anchorId: txHash,
      root: root.toString('hex'),
      count: batch.length,
      fromTimestamp,
      toTimestamp,
      txHash,
      receiptIds: batch.map((r) => r.receiptId),
    });
    console.log(`anchored ${batch.length} receipts: root=0x${root.toString('hex')} tx=${txHash}`);
  }

  explorerUrl(txHash) {
    return this.network === 'mainnet'
      ? `https://explorer.nervos.org/transaction/${txHash}`
      : `https://pudge.explorer.nervos.org/transaction/${txHash}`;
  }

  // Finds the anchor containing receiptId and returns its Merkle proof against that anchor's
  // root, re-deriving the leaf set from the same receipts.jsonl records.
  proofFor(receiptId, allReceipts) {
    const anchors = readAnchors();
    const anchor = anchors.find((a) => a.receiptIds.includes(receiptId));
    if (!anchor) return null;

    const batch = anchor.receiptIds.map((id) => allReceipts.find((r) => r.receiptId === id)).filter(Boolean);
    if (batch.length !== anchor.receiptIds.length) return null;

    const leaves = batch.map(leafFor);
    const layers = buildLayers(leaves);
    const index = anchor.receiptIds.indexOf(receiptId);
    const proof = getProof(layers, index);
    const leafHex = leaves[index].toString('hex');
    const valid = verifyProof(leafHex, proof, anchor.root);

    return {
      anchor: { txHash: anchor.txHash, root: anchor.root, count: anchor.count, explorerUrl: this.explorerUrl(anchor.txHash) },
      leaf: leafHex,
      proof,
      valid,
    };
  }
}

export { AnchorService, readAnchors, leafFor };
