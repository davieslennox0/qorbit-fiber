// Qorbit Fiber SDK - a thin client for AI agents to call x402-gated endpoints paid over a
// Nervos Fiber testnet channel, with ML-DSA-44 (post-quantum) request signing and receipt
// verification. Reuses the backend's own crypto/RPC modules by relative import (resolves
// their node dependencies relative to backend/, so the SDK itself needs no separate install).
import { deriveKeypair, signRawString, verifyPqSignature, toBase64 } from '../../backend/src/middleware/pq-signing.js';
import { FiberClient } from '../../backend/src/services/fiber.js';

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
}

export { QorbitFiber };
