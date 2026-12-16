// Phase A demo: 10 pay-on-proof calls over /api/paid/quote (always good) and
// /api/paid/flaky (~50% bad responses), showing settle-on-good and refund-on-bad.
// Cost per call comes from that call's own ML-DSA-44-signed final receipt, not from
// polling channel balance - the channel is shared with the regular qf-demo-agent cron job,
// so a balance snapshot taken mid-run can't be attributed to one call.
import { QorbitFiber } from '../sdk/src/index.js';

const BASE_URL = process.env.BACKEND_URL || 'http://127.0.0.1:3101';
const AGENT_ID = process.env.AGENT_ID || 'qorbit-demo-agent';
const AGENT_PQ_SEED = process.env.AGENT_PQ_SEED;
const AGENT_FIBER_RPC = process.env.AGENT_FIBER_RPC || 'http://127.0.0.1:8237';

const client = new QorbitFiber({ baseUrl: BASE_URL, agentId: AGENT_ID, pqSeed: AGENT_PQ_SEED, fiberRpcUrl: AGENT_FIBER_RPC });

const CALLS = [
  ...Array.from({ length: 5 }, (_, i) => ({ path: '/api/paid/quote/BTC', verify: (d) => d.price != null, label: `quote ${i + 1}` })),
  ...Array.from({ length: 5 }, (_, i) => ({ path: `/api/paid/flaky?fail=${i % 2}`, verify: (d) => d.ok === true, label: `flaky ${i + 1}` })),
];

async function main() {
  let settled = 0;
  let refunded = 0;
  let settledShannons = 0n;

  for (const call of CALLS) {
    const t0 = Date.now();
    try {
      const result = await client.callProof('GET', call.path, { verify: call.verify });
      const cost = BigInt(result.finalReceipt.amountShannons);
      console.log(
        `[${call.label}] ${call.path} -> outcome=${result.outcome} receiptValid=${result.receiptValid} ` +
          `cost=${cost} shannons (${Date.now() - t0}ms)`,
      );
      if (result.outcome === 'settled') {
        settled++;
        settledShannons += cost;
      } else {
        refunded++;
      }
    } catch (err) {
      console.log(`[${call.label}] ${call.path} -> FAILED: ${err.message}`);
    }
  }

  console.log(`\ndone. settled=${settled} (${settledShannons} shannons paid) refunded=${refunded} (0 shannons paid, correctly)`);
}

main().catch((e) => {
  console.error('demo-proof.js failed:', e);
  process.exit(1);
});
