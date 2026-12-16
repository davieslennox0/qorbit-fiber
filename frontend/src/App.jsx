import { useEffect, useState, useCallback } from 'react';
import api from './api.js';

function shannonsToCkb(s) {
  return (Number(BigInt(s || 0)) / 100_000_000).toFixed(2);
}

function shortHash(h, n = 10) {
  if (!h) return '';
  return h.length > n * 2 ? `${h.slice(0, n)}...${h.slice(-n)}` : h;
}

function Badge({ children, tone = 'default' }) {
  const tones = {
    default: 'bg-surface-2 text-ink border-border',
    pq: 'bg-ink text-white border-ink',
    warn: 'border-border text-ink/60',
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

function Hero() {
  return (
    <header className="border-b border-border px-6 py-16 text-center">
      <p className="font-mono text-xs uppercase tracking-widest text-ink/50">CKBoost · Show Me the Use Case</p>
      <h1 className="mt-4 font-display text-4xl font-semibold sm:text-5xl">Qorbit Fiber</h1>
      <p className="mx-auto mt-4 max-w-xl text-ink/70">
        Post-quantum pay-per-call for AI agents, settled over Nervos Fiber. Agents sign every
        request with ML-DSA-44, pay instantly over a Lightning-style channel, and every receipt
        is batched into a Merkle root anchored on CKB testnet.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Badge tone="pq">ML-DSA-44 signed receipts</Badge>
        <Badge>Nervos Fiber (CKB testnet)</Badge>
        <Badge>Merkle-anchored</Badge>
      </div>
    </header>
  );
}

function LiveFeed() {
  const [receipts, setReceipts] = useState([]);
  const [stats, setStats] = useState(null);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([api.receipts(), api.stats()]);
      setReceipts(r.receipts || []);
      setStats(s);
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [refresh]);

  return (
    <section className="border-b border-border px-6 py-12">
      <div className="mx-auto max-w-3xl">
        <h2 className="font-display text-2xl font-semibold">Live payment feed</h2>
        <p className="mt-1 text-sm text-ink/60">
          Real receipts from real Fiber testnet payments, polled every few seconds.
        </p>
        {stats && (
          <div className="mt-4 flex gap-6 font-mono text-sm">
            <div><span className="text-ink/50">calls</span> {stats.callCount}</div>
            <div><span className="text-ink/50">total</span> {stats.totalCkb} CKB</div>
          </div>
        )}
        {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
        <ul className="mt-6 divide-y divide-border rounded-lg border border-border">
          {receipts.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-ink/50">No payments yet.</li>
          )}
          {receipts.map((r) => (
            <li key={r.receiptId} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
              <div className="min-w-0">
                <div className="font-mono text-xs text-ink/50">{shortHash(r.receiptId, 6)}</div>
                <div className="truncate">{r.agentId}</div>
              </div>
              <div className="font-mono">{shannonsToCkb(r.amountShannons)} CKB</div>
              <Badge tone="pq">ML-DSA ✓</Badge>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const STEPS = [
  { title: 'Agent signs the request', body: "Every request (even the first one) is signed with the agent's ML-DSA-44 key over method:path:body:timestamp." },
  { title: 'Provider replies 402', body: 'No valid payment yet → the server mints a real Fiber invoice and returns it in the x402 challenge.' },
  { title: 'Agent pays over Fiber', body: "The agent's own fnn node pays the invoice over an existing payment channel — instant, off-chain, no per-call on-chain tx." },
  { title: 'Provider serves + signs a receipt', body: 'Once the invoice is Paid, the request is retried with X-Payment-Hash; the response carries a signed ML-DSA-44 receipt.' },
  { title: 'Receipts are Merkle-anchored', body: 'Every 25 receipts (or 10 minutes), their hashes are batched into a Merkle tree and the root is written to a CKB testnet cell.' },
];

function HowItWorks() {
  return (
    <section className="border-b border-border px-6 py-12">
      <div className="mx-auto max-w-3xl">
        <h2 className="font-display text-2xl font-semibold">How it works</h2>
        <ol className="mt-6 space-y-6">
          {STEPS.map((s, i) => (
            <li key={s.title} className="flex gap-4">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-ink font-mono text-sm">
                {i + 1}
              </div>
              <div>
                <div className="font-medium">{s.title}</div>
                <div className="text-sm text-ink/60">{s.body}</div>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const SECURITY_ROWS = [
  { layer: 'Agent / provider identity', mechanism: 'ML-DSA-44 (FIPS 204)', pq: true },
  { layer: 'Payment receipts', mechanism: 'ML-DSA-44 signature over each receipt', pq: true },
  { layer: 'Batch integrity', mechanism: 'SHA-256 Merkle tree, root anchored on-chain', pq: true },
  { layer: 'Fiber payment channels', mechanism: 'secp256k1 (CKB / Nervos Fiber protocol)', pq: false },
  { layer: 'Settlement address (stretch)', mechanism: 'SPHINCS+ — roadmap, not yet live', pq: false },
];

function SecurityModel() {
  return (
    <section className="border-b border-border px-6 py-12">
      <div className="mx-auto max-w-3xl">
        <h2 className="font-display text-2xl font-semibold">Security model</h2>
        <p className="mt-1 text-sm text-ink/60">
          What's actually post-quantum today, and what isn't (yet) — stated plainly.
        </p>
        <table className="mt-6 w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-ink/50">
              <th className="py-2 pr-4 font-normal">Layer</th>
              <th className="py-2 pr-4 font-normal">Mechanism</th>
              <th className="py-2 font-normal">Post-quantum</th>
            </tr>
          </thead>
          <tbody>
            {SECURITY_ROWS.map((r) => (
              <tr key={r.layer} className="border-b border-border">
                <td className="py-2 pr-4">{r.layer}</td>
                <td className="py-2 pr-4 font-mono text-xs text-ink/70">{r.mechanism}</td>
                <td className="py-2">
                  {r.pq ? <Badge tone="pq">yes</Badge> : <Badge tone="warn">no — roadmap</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const CURL_SNIPPET = `curl http://localhost:3101/api/paid/price/BTC \\
  -H "X-Agent-Id: my-agent" \\
  -H "X-Agent-PubKey: <base64 ML-DSA-44 pubkey>" \\
  -H "X-Agent-Sig: <base64 signature>" \\
  -H "X-Agent-Ts: $(date +%s%3N)"
# -> 402 Payment Required, with a real Fiber invoice in the body`;

const SDK_SNIPPET = `import { QorbitFiber } from 'qorbit-fiber-sdk';

const client = new QorbitFiber({
  baseUrl: 'http://localhost:3101',
  agentId: 'my-agent',
  pqSeed: 'my-agent-pq-seed',
  fiberRpcUrl: 'http://127.0.0.1:8237',
});

const { data, receipt } = await client.call('GET', '/api/paid/price/BTC');
// data.price, receipt verified against the provider's ML-DSA-44 pubkey`;

function CodeBlock({ children }) {
  return (
    <pre className="overflow-x-auto rounded-lg border border-border bg-surface-2 p-4 font-mono text-xs leading-relaxed">
      {children}
    </pre>
  );
}

function Integrate() {
  return (
    <section className="border-b border-border px-6 py-12">
      <div className="mx-auto grid max-w-3xl gap-8 sm:grid-cols-2">
        <div>
          <h3 className="font-display text-lg font-semibold">For API sellers</h3>
          <p className="mt-1 text-sm text-ink/60">Any endpoint can require payment with one middleware call.</p>
          <div className="mt-4"><CodeBlock>{CURL_SNIPPET}</CodeBlock></div>
        </div>
        <div>
          <h3 className="font-display text-lg font-semibold">For agents</h3>
          <p className="mt-1 text-sm text-ink/60">The SDK handles the 402 → pay → retry → verify loop.</p>
          <div className="mt-4"><CodeBlock>{SDK_SNIPPET}</CodeBlock></div>
        </div>
      </div>
    </section>
  );
}

function VerifyReceipt() {
  const [id, setId] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    if (!id.trim()) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.verifyReceipt(id.trim());
      setResult(r);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="px-6 py-12">
      <div className="mx-auto max-w-3xl">
        <h2 className="font-display text-2xl font-semibold">Verify a receipt</h2>
        <p className="mt-1 text-sm text-ink/60">
          Paste a receipt ID from the live feed to independently verify its ML-DSA-44 signature
          and Merkle anchor proof.
        </p>
        <form onSubmit={onSubmit} className="mt-4 flex gap-2">
          <input
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder="receipt id"
            className="flex-1 rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm outline-none focus:border-ink"
          />
          <button
            type="submit"
            disabled={loading}
            className="rounded-lg bg-ink px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {loading ? 'Checking...' : 'Verify'}
          </button>
        </form>
        {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
        {result && (
          <div className="mt-4 space-y-2 rounded-lg border border-border p-4 text-sm">
            <div className="flex items-center gap-2">
              <span className="text-ink/50">signature</span>
              {result.valid ? <Badge tone="pq">valid ({result.algorithm})</Badge> : <Badge tone="warn">invalid</Badge>}
            </div>
            {result.anchorProof ? (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-ink/50">merkle proof</span>
                  {result.anchorProof.valid ? <Badge tone="pq">valid</Badge> : <Badge tone="warn">invalid</Badge>}
                </div>
                <div className="font-mono text-xs text-ink/70">
                  root {shortHash(result.anchorProof.anchor.root, 8)}
                </div>
                <a
                  href={result.anchorProof.anchor.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block text-xs underline"
                >
                  view anchor tx on explorer →
                </a>
              </>
            ) : (
              <div className="text-xs text-ink/50">not yet anchored — included in the next batch</div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function App() {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <Hero />
      <LiveFeed />
      <HowItWorks />
      <SecurityModel />
      <Integrate />
      <VerifyReceipt />
      <footer className="px-6 py-8 text-center text-xs text-ink/40">
        CKB testnet only · zero real money · built for CKBoost "Show Me the Use Case"
      </footer>
    </div>
  );
}

export default App;
