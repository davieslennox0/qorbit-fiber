import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';

const ALGORITHM = 'ML-DSA-44';

let cachedProviderKeypair = null;

// Canonical JSON: recursively sort object keys so the same logical payload hashes identically
// regardless of key insertion order - both sides (agent SDK, provider backend) must
// independently reproduce the exact same digest to verify a signature.
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc, k) => {
      acc[k] = canonicalize(value[k]);
      return acc;
    }, {});
  }
  return value;
}

function canonicalJsonBytes(value) {
  return new TextEncoder().encode(JSON.stringify(canonicalize(value)));
}

function hashPayload(value) {
  return sha256(canonicalJsonBytes(value));
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function fromBase64(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

// Derives an ML-DSA-44 keypair from a seed string via sha256 (ml_dsa44.keygen needs a 32-byte
// seed). The seed is always a dedicated PQ_SEED secret, never a Fiber/CKB wallet key - agent/
// provider identity is a separate custody domain from channel funds.
function deriveKeypair(seed) {
  const h = sha256(new TextEncoder().encode(`qorbit-fiber-pq-seed:${seed}`));
  return ml_dsa44.keygen(h);
}

// The provider process has exactly one identity for its lifetime, derived from its own
// PQ_SEED env var and cached after first use.
function getPqKeypair(pqSeed) {
  if (cachedProviderKeypair) return cachedProviderKeypair;
  if (!pqSeed) throw new Error('PQ_SEED is required to derive the provider ML-DSA-44 keypair');
  cachedProviderKeypair = deriveKeypair(pqSeed);
  return cachedProviderKeypair;
}

function signPayload(secretKey, payload) {
  const digest = hashPayload(payload);
  const signature = ml_dsa44.sign(digest, secretKey);
  return { signature: toBase64(signature), digest: toBase64(digest) };
}

// Signs a receipt with the PROVIDER's own cached keypair.
function signReceipt(receipt, pqSeed) {
  const { secretKey, publicKey } = getPqKeypair(pqSeed);
  const { signature, digest } = signPayload(secretKey, receipt);
  return { signature, digest, publicKey: toBase64(publicKey), algorithm: ALGORITHM };
}

// Signs an arbitrary request payload with an AGENT's own secret key, passed in explicitly -
// each agent manages its own keypair via the SDK, independent of the provider process.
function signRequest(agentSecretKey, payload) {
  return signPayload(agentSecretKey, payload);
}

function verifyPqSignature(payload, signatureB64, publicKeyB64) {
  const digest = hashPayload(payload);
  return ml_dsa44.verify(fromBase64(signatureB64), digest, fromBase64(publicKeyB64));
}

// Raw-string variants: hash the exact bytes of a string with no JSON wrapping, for the
// request-signing scheme (sha256 of the literal "method+path+body+timestamp" concatenation).
function hashRawString(str) {
  return sha256(new TextEncoder().encode(str));
}

function signRawString(secretKey, str) {
  const digest = hashRawString(str);
  const signature = ml_dsa44.sign(digest, secretKey);
  return { signature: toBase64(signature), digest: toBase64(digest) };
}

function verifyRawString(str, signatureB64, publicKeyB64) {
  const digest = hashRawString(str);
  return ml_dsa44.verify(fromBase64(signatureB64), digest, fromBase64(publicKeyB64));
}

export {
  ALGORITHM, deriveKeypair, getPqKeypair, signReceipt, signRequest, verifyPqSignature,
  canonicalJsonBytes, hashPayload, toBase64, fromBase64,
  hashRawString, signRawString, verifyRawString,
};
