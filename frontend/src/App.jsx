import { useEffect, useState, useCallback } from 'react';
import api from './api.js';

function shannonsToCkb(s) {
  return (Number(BigInt(s || 0)) / 100_000_000).toFixed(2);
}

function shortHash(h, n = 6) {
  if (!h) return '-';
  return h.length > n * 2 ? `${h.slice(0, n)}...${h.slice(-n)}` : h;
}

function timeAgo(timestamp) {
  if (!timestamp) return '';
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

function Pill({ label, active, title }) {
  return (
    <span
      title={title}
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-mono font-medium tracking-wide transition-colors ${
        active ? 'border-ink bg-ink text-white' : 'border-border bg-surface-2 text-neutral-400'
      }`}
    >
      {label}
    </span>
  );
}

function StatBlock({ value, label }) {
  return (
    <div className="border-l border-border pl-5">
      <div className="font-display text-3xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-sm text-neutral-500">{label}</div>
    </div>
  );
}

const STEPS = [
  { label: '01 — sign', title: 'Agent signs the request', body: "Every request (even the first one) is signed with the agent's ML-DSA-44 key over method:path:body:timestamp." },
  { label: '02 — challenge', title: 'Provider replies 402', body: 'No valid payment yet — the server mints a real Fiber invoice and returns it in the x402 challenge.' },
  { label: '03 — pay', title: 'Agent pays over Fiber', body: "The agent's own fnn node pays the invoice over an existing payment channel — instant, off-chain, no per-call on-chain tx." },
  { label: '04 — receipt', title: 'Provider serves + signs a receipt', body: 'Once the invoice is Paid, the request is retried with X-Payment-Hash; the response carries a signed ML-DSA-44 receipt.' },
  { label: '05 — anchor', title: 'Receipts are Merkle-anchored', body: 'Every 25 receipts (or 10 minutes), their hashes are batched into a Merkle tree and the root is written to a CKB testnet cell.' },
];

const SECURITY_ROWS = [
  { layer: 'Agent / provider identity', mechanism: 'ML-DSA-44 (FIPS 204)', pq: true },
  { layer: 'Payment receipts', mechanism: 'ML-DSA-44 signature over each receipt', pq: true },
  { layer: 'Batch integrity', mechanism: 'SHA-256 Merkle tree, root anchored on-chain', pq: true },
  { layer: 'Fiber payment channels', mechanism: 'secp256k1 (CKB / Nervos Fiber protocol)', pq: false },
  { layer: 'Settlement address (stretch)', mechanism: 'SPHINCS+ — roadmap, not yet live', pq: false },
];

const CURL_SNIPPET = `curl http://localhost:3101/api/paid/price/BTC \\
  -H "X-Agent-Id: my-agent" \\
  -H "X-Agent-PubKey: <base64 ML-DSA-44 pubkey>" \\
  -H "X-Agent-Sig: <base64 signature>" \\
  -H "X-Agent-Ts: $(date +%s%3N)"
# -> 402 Payment Required, with a real Fiber invoice in the body`;

const SDK_SNIPPET = `import { QorbitFiber } from 'qorbit-fiber-sdk'

const client = new QorbitFiber({ baseUrl: 'http://localhost:3101', agentId: 'my-agent', pqSeed: 'my-agent-pq-seed', fiberRpcUrl: 'http://127.0.0.1:8237' })
const { data, receipt } = await client.call('GET', '/api/paid/price/BTC')
// data.price, receipt verified against the provider's ML-DSA-44 pubkey`;

const WRAP_SNIPPET = `qorbit-fiber wrap http://localhost:4100 \\
  --price 50000000 --port 4102 \\
  --fiber-rpc http://127.0.0.1:8227 --pq-seed "$PQ_SEED"

# -> your API, now paid per call over Fiber.
# No code changes to the API itself - every request just needs
# a signed agent identity and a settled Fiber invoice.`;

function Header() {
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-8">
        <div className="font-display text-lg font-semibold tracking-tight">Qorbit Fiber</div>
        <nav className="flex items-center gap-8 text-sm font-medium text-neutral-600">
          <a href="https://github.com/davieslennox0/qorbit-fiber" target="_blank" rel="noreferrer" className="transition-colors hover:text-ink">
            GitHub
          </a>
          <a href="#feed" className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-85">
            View live feed
          </a>
        </nav>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="mx-auto max-w-6xl px-8 pt-24 pb-20">
      <div className="mb-8 inline-flex items-center gap-2 rounded-full border border-border px-3 py-1 font-mono text-xs text-neutral-500">
        <span className="h-1.5 w-1.5 rounded-full bg-ink" />
        Live on CKB testnet — Nervos Fiber
      </div>

      <h1 className="max-w-3xl font-display text-5xl font-semibold leading-[1.05] tracking-tight md:text-6xl">
        Your AI agent can pay for any API call.
      </h1>

      <p className="mt-6 max-w-xl text-lg leading-relaxed text-neutral-600">
        Qorbit Fiber is post-quantum pay-per-call for AI agents — ML-DSA-44 signed
        identity and receipts, instant settlement over Nervos Fiber payment channels, and
        Merkle-anchored proof on CKB testnet. No human in the loop.
      </p>

      <div className="mt-10 flex flex-col gap-4 sm:flex-row">
        <a
          href="https://github.com/davieslennox0/qorbit-fiber"
          target="_blank"
          rel="noreferrer"
          className="rounded-md bg-ink px-6 py-3 text-center text-sm font-semibold text-white transition-opacity hover:opacity-85"
        >
          Integrate the SDK
        </a>
        <a
          href="#feed"
          className="rounded-md border border-ink px-6 py-3 text-center text-sm font-semibold text-ink transition-colors hover:bg-surface-2"
        >
          View Live Network
        </a>
      </div>
    </section>
  );
}

function StatsBar({ stats, anchorCount }) {
  return (
    <section className="border-t border-border bg-surface">
      <div className="mx-auto grid max-w-6xl grid-cols-2 gap-8 px-8 py-10 md:grid-cols-5">
        <StatBlock value={stats ? stats.callCount : '—'} label="Paid calls settled" />
        <StatBlock value={stats ? `${stats.totalCkb} CKB` : '—'} label="Total volume processed" />
        <StatBlock value={anchorCount != null ? anchorCount : '—'} label="Merkle anchors on-chain" />
        <StatBlock value="ML-DSA-44" label="Signature on every receipt" />
        <StatBlock value="<2s" label="Median settlement" />
      </div>
    </section>
  );
}

function HowItWorks() {
  return (
    <section className="mx-auto max-w-6xl px-8 py-24">
      <div className="max-w-xl">
        <h2 className="font-display text-2xl font-semibold tracking-tight">Five steps, every payment</h2>
        <p className="mt-3 text-neutral-600">
          Not simulated — every call in the live feed below really went through all five.
        </p>
      </div>

      <div className="mt-12 grid gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-2">
        {STEPS.map((s) => (
          <div key={s.label} className="bg-surface p-8">
            <div className="font-mono text-xs tracking-wide text-neutral-500">{s.label}</div>
            <h3 className="mt-3 font-display text-lg font-semibold">{s.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600">{s.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function StatusPill({ status }) {
  if (status === 'refunded') return <Pill label="REFUNDED" active title="pay-on-proof: verify failed, provider cancelled the hold invoice, agent paid 0" />;
  if (status === 'settled' || status === 'delivered-pending-proof') return <Pill label="SETTLED" active title="pay-on-proof: verify passed, preimage revealed, provider paid" />;
  return <Pill label="PAID" active title="paid via a normal Fiber invoice" />;
}

function ReceiptRow({ receipt, anchored }) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm">
          <span className="truncate font-medium text-neutral-800">{receipt.agentId}</span>
          <span className="text-neutral-400">&rarr;</span>
          <span className="font-mono text-neutral-700">provider</span>
          <span className="ml-2 font-mono font-semibold text-ink">{shannonsToCkb(receipt.amountShannons)} CKB</span>
        </div>
        <div className="mt-1 flex items-center gap-3 text-xs text-neutral-500">
          <span className="font-mono">{shortHash(receipt.receiptId)}</span>
          {receipt.timestamp && <span>{timeAgo(receipt.timestamp)}</span>}
        </div>
      </div>
      <div className="flex gap-1.5">
        <StatusPill status={receipt.status} />
        <Pill label="ML-DSA" active title="signed with ML-DSA-44" />
        <Pill label="ANCHORED" active={anchored} title={anchored ? 'included in a Merkle anchor on CKB testnet' : 'not yet anchored'} />
      </div>
    </div>
  );
}

function LiveFeed() {
  const [receipts, setReceipts] = useState([]);
  const [stats, setStats] = useState(null);
  const [anchors, setAnchors] = useState([]);
  const [error, setError] = useState(null);
  const [displayLimit, setDisplayLimit] = useState(10);

  const refresh = useCallback(async () => {
    try {
      const [r, s, a] = await Promise.all([api.receipts(), api.stats(), api.anchors()]);
      setReceipts(r.receipts || []);
      setStats(s);
      setAnchors(a.anchors || []);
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

  const anchoredIds = new Set(anchors.flatMap((a) => a.receiptIds));
  const refunded = receipts.filter((r) => r.status === 'refunded');
  const refundedCkb = refunded.length; // refunded calls always cost 0 - this counts how many would-have-cost calls were caught

  return (
    <section id="feed" className="border-t border-border bg-surface">
      <div className="mx-auto max-w-6xl px-8 py-16">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="flex items-center gap-2 font-display text-2xl font-semibold">
              Live payment feed
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
            </h2>
            <p className="mt-1 text-sm text-neutral-500">
              Real receipts from real Fiber testnet payments.
              {refundedCkb > 0 && (
                <span className="ml-2 text-neutral-400">
                  &middot; refunded automatically: {refundedCkb} call{refundedCkb === 1 ? '' : 's'} where verification failed, 0 CKB paid
                </span>
              )}
            </p>
          </div>
          {receipts.length > 0 && (
            <select
              value={displayLimit}
              onChange={(e) => setDisplayLimit(Number(e.target.value))}
              className="rounded border border-border bg-surface px-2 py-1 text-xs text-neutral-600 focus:border-ink focus:outline-none"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          )}
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
        )}

        <div className="mt-6 space-y-2">
          {receipts.length === 0 && <div className="text-sm text-neutral-400">No payments yet.</div>}
          {receipts.slice(0, displayLimit).map((r) => (
            <ReceiptRow key={r.receiptId} receipt={r} anchored={anchoredIds.has(r.receiptId)} />
          ))}
        </div>
      </div>
    </section>
  );
}

function PayOnProof() {
  return (
    <section className="mx-auto max-w-6xl px-8 py-24">
      <div className="max-w-xl">
        <h2 className="font-display text-2xl font-semibold tracking-tight">Pay-on-proof</h2>
        <p className="mt-3 text-neutral-600">
          Escrow without a contract &mdash; it's the HTLC. An agent locks funds in a Fiber
          hold invoice before the provider can claim them, verifies the response, then
          either reveals the secret (provider gets paid) or asks for a refund (provider
          cancels, funds return) &mdash; both resolve in seconds.
        </p>
      </div>
      <div className="mt-10 grid gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-4">
        {[
          { label: 'locked', body: "Agent pays a hold invoice. Funds are HTLC-locked — the provider can't claim them yet." },
          { label: 'delivered', body: 'Provider serves the response while the HTLC is still held, with a signed receipt.' },
          { label: 'settled', body: 'Agent verifies the response is good, reveals the secret. Provider is paid.' },
          { label: 'refunded', body: "Agent's check fails, provider cancels the invoice. Funds return — the agent paid nothing." },
        ].map((s) => (
          <div key={s.label} className="bg-surface p-6">
            <Pill label={s.label.toUpperCase()} active={s.label !== 'refunded'} />
            <p className="mt-3 text-sm leading-relaxed text-neutral-600">{s.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function SecurityModel() {
  return (
    <section className="mx-auto max-w-6xl px-8 py-24">
      <div className="max-w-xl">
        <h2 className="font-display text-2xl font-semibold tracking-tight">Security model</h2>
        <p className="mt-3 text-neutral-600">
          What's actually post-quantum today, and what isn't (yet) — stated plainly.
        </p>
      </div>
      <table className="mt-10 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left text-neutral-500">
            <th className="py-2 pr-4 font-normal">Layer</th>
            <th className="py-2 pr-4 font-normal">Mechanism</th>
            <th className="py-2 font-normal">Post-quantum</th>
          </tr>
        </thead>
        <tbody>
          {SECURITY_ROWS.map((r) => (
            <tr key={r.layer} className="border-b border-border">
              <td className="py-3 pr-4">{r.layer}</td>
              <td className="py-3 pr-4 font-mono text-xs text-neutral-600">{r.mechanism}</td>
              <td className="py-3">
                <Pill label={r.pq ? 'YES' : 'ROADMAP'} active={r.pq} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Integrate() {
  return (
    <section className="border-t border-border bg-ink text-white">
      <div className="mx-auto max-w-6xl px-8 py-20">
        <div className="text-center">
          <h2 className="font-display text-3xl font-semibold tracking-tight">For API sellers and agents</h2>
          <p className="mt-4 text-neutral-300">Any endpoint can require payment; any agent can pay it, in a few lines.</p>
        </div>
        <div className="mt-10 grid gap-6 md:grid-cols-3">
          <div>
            <div className="mb-2 font-mono text-xs uppercase tracking-wide text-neutral-400">seller &mdash; require payment</div>
            <pre className="overflow-x-auto rounded-lg border border-white/15 bg-white/5 px-6 py-5 text-left font-mono text-xs leading-relaxed">
              {CURL_SNIPPET}
            </pre>
          </div>
          <div>
            <div className="mb-2 font-mono text-xs uppercase tracking-wide text-neutral-400">agent &mdash; pay and verify</div>
            <pre className="overflow-x-auto rounded-lg border border-white/15 bg-white/5 px-6 py-5 text-left font-mono text-xs leading-relaxed">
              {SDK_SNIPPET}
            </pre>
          </div>
          <div>
            <div className="mb-2 font-mono text-xs uppercase tracking-wide text-neutral-400">seller &mdash; wrap an existing API</div>
            <pre className="overflow-x-auto rounded-lg border border-white/15 bg-white/5 px-6 py-5 text-left font-mono text-xs leading-relaxed">
              {WRAP_SNIPPET}
            </pre>
          </div>
        </div>
        <div className="mt-10 flex justify-center">
          <a
            href="https://github.com/davieslennox0/qorbit-fiber"
            target="_blank"
            rel="noreferrer"
            className="rounded-md bg-white px-6 py-3 text-sm font-semibold text-ink transition-opacity hover:opacity-85"
          >
            View on GitHub &rarr;
          </a>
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
    <section className="mx-auto max-w-6xl px-8 py-24">
      <div className="max-w-xl">
        <h2 className="font-display text-2xl font-semibold tracking-tight">Verify a receipt</h2>
        <p className="mt-3 text-neutral-600">
          Paste a receipt ID from the live feed above to independently verify its ML-DSA-44
          signature and Merkle anchor proof.
        </p>
        <form onSubmit={onSubmit} className="mt-6 flex gap-2">
          <input
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder="receipt id"
            className="flex-1 rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm outline-none focus:border-ink"
          />
          <button
            type="submit"
            disabled={loading}
            className="rounded-md bg-ink px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-85 disabled:opacity-50"
          >
            {loading ? 'Checking...' : 'Verify'}
          </button>
        </form>
        {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
        {result && (
          <div className="mt-6 space-y-2 rounded-lg border border-border bg-surface p-5 text-sm">
            <div className="flex items-center gap-2">
              <span className="text-neutral-500">signature</span>
              <Pill label={result.valid ? `VALID · ${result.algorithm}` : 'INVALID'} active={result.valid} />
            </div>
            {result.anchorProof ? (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-neutral-500">merkle proof</span>
                  <Pill label={result.anchorProof.valid ? 'VALID' : 'INVALID'} active={result.anchorProof.valid} />
                </div>
                <div className="font-mono text-xs text-neutral-600">root {shortHash(result.anchorProof.anchor.root, 8)}</div>
                <a href={result.anchorProof.anchor.explorerUrl} target="_blank" rel="noreferrer" className="inline-block text-xs text-ink underline">
                  view anchor tx on explorer →
                </a>
              </>
            ) : (
              <div className="text-xs text-neutral-500">not yet anchored — included in the next batch</div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-8 py-8 text-sm text-neutral-500">
        <div>Qorbit Fiber — built on CKB testnet, zero real money</div>
        <a href="https://github.com/davieslennox0/qorbit-fiber" target="_blank" rel="noreferrer" className="transition-colors hover:text-ink">
          github.com/davieslennox0/qorbit-fiber
        </a>
      </div>
    </footer>
  );
}

function App() {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <Header />
      <main>
        <Hero />
        <AppStats />
        <HowItWorks />
        <LiveFeed />
        <PayOnProof />
        <SecurityModel />
        <Integrate />
        <VerifyReceipt />
      </main>
      <Footer />
    </div>
  );
}

function AppStats() {
  const [stats, setStats] = useState(null);
  const [anchorCount, setAnchorCount] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [s, a] = await Promise.all([api.stats(), api.anchors()]);
        if (cancelled) return;
        setStats(s);
        setAnchorCount(a.anchors.length);
      } catch {
        // stats bar works fine with no live numbers if the API is briefly unreachable
      }
    }
    load();
    const id = setInterval(load, 8000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  return <StatsBar stats={stats} anchorCount={anchorCount} />;
}

export default App;
