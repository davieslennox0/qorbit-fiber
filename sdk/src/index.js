// Qorbit Fiber SDK - a thin client for AI agents to call x402-gated endpoints paid over a
// Nervos Fiber testnet channel, with ML-DSA-44 (post-quantum) request signing and receipt
// verification. Reuses the backend's own crypto/RPC modules by relative import (resolves
// their node dependencies relative to backend/, so the SDK itself needs no separate install).
import crypto from 'crypto';
import { deriveKeypair, signRawString, verifyPqSignature, toBase64 } from '../../backend/src/middleware/pq-signing.js';
import { FiberClient } from '../../backend/src/services/fiber.js';

function sha256Hex(bufOrHex) {
  const buf = Buffer.isBuffer(bufOrHex) ? bufOrHex : Buffer.from(String(bufOrHex).replace(/^0x/, ''), 'hex');
  return '0x' + crypto.createHash('sha256').update(buf).digest('hex');
}

class QorbitFiber {
  constructor({ baseUrl, agentId, pqSeed, fiberRpcUrl }) {
    if (!baseUrl) throw new Error('QorbitFiber requires baseUrl');
    if (!agentId) throw new Error('QorbitFiber requires agentId');
    if (!pqSeed) throw new Error('QorbitFiber requires pqSeed (the agent\'s own ML-DSA-44 seed)');
    if (!fiberRpcUrl) throw new Error('QorbitFiber requires fiberRpcUrl (this agent\'s own fnn node)');

    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.agentId = agentId;
    this.keypair = deriveKeypair(pqSeed);
    this.pubKeyB64 = toBase64(this.keypair.publicKey);
    this.fiber = new FiberClient(fiberRpcUrl);
    this._providerInfo = null;
  }

  _signedHeaders(method, path, bodyStr) {
    const ts = String(Date.now());
    const signed = `${method}:${path}:${bodyStr}:${ts}`;
    const { signature } = signRawString(this.keypair.secretKey, signed);
    return {
      'X-Agent-Id': this.agentId,
      'X-Agent-PubKey': this.pubKeyB64,
      'X-Agent-Sig': signature,
      'X-Agent-Ts': ts,
    };
  }

  async _providerInfoFor() {
    if (!this._providerInfo) {
      const res = await fetch(`${this.baseUrl}/.well-known/agent.json`);
      this._providerInfo = await res.json();
    }
    return this._providerInfo;
  }

  /// Calls a paid (or free) endpoint, handling the full 402 -> pay-via-Fiber -> retry loop
  /// automatically. Returns { status, body, receipt, receiptValid }.
  async call(method, path, { body } = {}) {
    const bodyStr = body != null ? JSON.stringify(body) : '';
    const headers = { ...this._signedHeaders(method, path, bodyStr) };
    if (body != null) headers['Content-Type'] = 'application/json';

    let res = await fetch(`${this.baseUrl}${path}`, { method, headers, body: bodyStr || undefined });

    if (res.status === 402) {
      const challenge = await res.json();
      const accept = challenge.accepts?.find((a) => a.scheme === 'fiber-invoice');
      if (!accept) throw new Error('402 response had no fiber-invoice option');

      const payment = await this.fiber.sendPayment({ invoice: accept.extra.invoiceAddress });
      let paid = false;
      for (let i = 0; i < 30; i++) {
        const p = await this.fiber.getPayment(payment.payment_hash);
        if (p.status === 'Success') { paid = true; break; }
        if (p.status === 'Failed') throw new Error(`fiber payment failed: ${p.failed_error}`);
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!paid) throw new Error('fiber payment did not settle in time');

      const headers2 = {
        ...this._signedHeaders(method, path, bodyStr),
        'X-Payment-Hash': accept.extra.paymentHash,
      };
      if (body != null) headers2['Content-Type'] = 'application/json';
      res = await fetch(`${this.baseUrl}${path}`, { method, headers: headers2, body: bodyStr || undefined });
    }

    const responseBody = await res.json();
    let receipt = null;
    let receiptValid = null;
    const receiptB64 = res.headers.get('x-receipt');
    const receiptSig = res.headers.get('x-receipt-sig');
    if (receiptB64 && receiptSig) {
      receipt = JSON.parse(Buffer.from(receiptB64, 'base64').toString('utf8'));
      const providerInfo = await this._providerInfoFor();
      receiptValid = verifyPqSignature(receipt, receiptSig, providerInfo.pqPublicKey);
    }

    return { status: res.status, body: responseBody, receipt, receiptValid };
  }

  async receipts() {
    const res = await fetch(`${this.baseUrl}/api/receipts`);
    return res.json();
  }

  /// Pay-on-proof: locks a Fiber hold invoice, lets the provider deliver the response while
  /// the HTLC is held (not yet claimable), verifies it with the caller-supplied `verify`
  /// predicate, then settles (reveal the secret, provider is paid) or rejects (provider
  /// cancels, this agent is refunded) - both resolve in seconds. Returns
  /// { data, receipt, receiptValid, outcome: 'settled' | 'refunded', finalReceipt }.
  async callProof(method, path, { verify } = {}) {
    const secret = crypto.randomBytes(32);
    const hash = sha256Hex(secret);

    let res;
    for (let i = 0; i < 2; i++) {
      // First call: no prior state -> 402 with the hold invoice. We then pay and retry the
      // same request; the server internally waits for the invoice to reach `Received`
      // before delivering, so a single retry (after paying) is normally enough.
      const headers = { ...this._signedHeaders(method, path, ''), 'X-Pay-Mode': 'proof', 'X-Proof-Hash': hash };
      res = await fetch(`${this.baseUrl}${path}`, { method, headers });

      if (res.status === 402) {
        const challenge = await res.json();
        const accept = challenge.accepts?.find((a) => a.scheme === 'fiber-hold-invoice');
        if (!accept) throw new Error('402 response had no fiber-hold-invoice option');
        if (i === 0) {
          this.fiber.sendPayment({ invoice: accept.extra.invoiceAddress }).catch(() => {});
          // Give the HTLC a moment to propagate before the provider polls for `Received`.
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
      }
      break;
    }

    if (res.status !== 200) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(`pay-on-proof delivery failed: ${res.status} ${errBody.error || ''}`);
    }

    const data = await res.json();
    let receipt = null;
    let receiptValid = null;
    const receiptB64 = res.headers.get('x-receipt');
    const receiptSig = res.headers.get('x-receipt-sig');
    if (receiptB64 && receiptSig) {
      receipt = JSON.parse(Buffer.from(receiptB64, 'base64').toString('utf8'));
      const providerInfo = await this._providerInfoFor();
      receiptValid = verifyPqSignature(receipt, receiptSig, providerInfo.pqPublicKey);
    }

    const ok = verify ? Boolean(verify(data)) : true;
    const endpoint = ok ? '/api/proof/settle' : '/api/proof/reject';
    const settleBody = ok ? { paymentHash: hash, preimage: '0x' + secret.toString('hex') } : { paymentHash: hash, reason: 'verify failed' };
    const finalRes = await fetch(`${this.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settleBody),
    });
    const finalBody = await finalRes.json();
    if (!finalRes.ok) throw new Error(`${endpoint} failed: ${finalBody.error}`);

    return { data, receipt, receiptValid, outcome: ok ? 'settled' : 'refunded', finalReceipt: finalBody.receipt };
  }
}

export { QorbitFiber };
