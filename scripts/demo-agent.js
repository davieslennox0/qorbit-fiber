// Runs 20 paid calls against the Qorbit Fiber backend through the SDK's full 402 -> pay ->
// retry -> verify loop, logging one line per call. Each call settles over a real Fiber
// testnet channel payment - no on-chain transaction per call.
import { QorbitFiber } from '../sdk/src/index.js';

const BASE_URL = process.env.BACKEND_URL || 'http://127.0.0.1:3101';
const AGENT_ID = process.env.AGENT_ID || 'qorbit-demo-agent';
const AGENT_PQ_SEED = process.env.AGENT_PQ_SEED;
const AGENT_FIBER_RPC = process.env.AGENT_FIBER_RPC || 'http://127.0.0.1:8237';

const SYMBOLS = ['BTC', 'ETH', 'CKB', 'SOL', 'USDC'];

async function main() {
  const client = new QorbitFiber({
    baseUrl: BASE_URL,
    agentId: AGENT_ID,
    pqSeed: AGENT_PQ_SEED,
    fiberRpcUrl: AGENT_FIBER_RPC,
  });

  for (let i = 0; i < 20; i++) {
    const symbol = SYMBOLS[i % SYMBOLS.length];
    const start = Date.now();
    try {
      const { status, body, receiptValid } = await client.call('GET', `/api/paid/price/${symbol}`);
      const ms = Date.now() - start;
      console.log(`[${i + 1}/20] GET /api/paid/price/${symbol} -> ${status} price=${body.price} receiptValid=${receiptValid} (${ms}ms)`);
    } catch (err) {
      console.log(`[${i + 1}/20] GET /api/paid/price/${symbol} -> FAILED: ${err.message}`);
    }
  }

  const { receipts } = await client.receipts();
  console.log(`done. ${receipts.length} receipts visible at ${BASE_URL}/api/receipts`);
}

main().catch((e) => {
  console.error('demo-agent.js failed:', e);
  process.exit(1);
});
