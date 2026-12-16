// Prints each Fiber node's testnet CKB address (derived from its own default funding lock
// script, as reported by node_info - never from the raw ckb/key, which fnn keeps encrypted
// on disk) and polls CKB testnet balances until both are funded.
import { ClientPublicTestnet, Address, Script } from '@ckb-ccc/core';
import { FiberClient } from '../backend/src/services/fiber.js';

const NODES = [
  { name: 'provider', rpc: process.env.PROVIDER_FIBER_RPC || 'http://127.0.0.1:8227' },
  { name: 'agent', rpc: process.env.AGENT_FIBER_RPC || 'http://127.0.0.1:8237' },
];

const MIN_CKB = 1000n;
const SHANNONS_PER_CKB = 100_000_000n;

async function addressFor(node) {
  const client = new FiberClient(node.rpc);
  const info = await client.nodeInfo();
  const lock = info.default_funding_lock_script;
  const script = Script.from({
    codeHash: lock.code_hash,
    hashType: lock.hash_type,
    args: lock.args,
  });
  const ckbClient = new ClientPublicTestnet();
  const address = await Address.fromScript(script, ckbClient).toString();
  return { ...node, script, address, ckbClient };
}

async function balanceOf(ckbClient, script) {
  const capacity = await ckbClient.getBalance([script]);
  return capacity; // shannons, BigInt
}

async function main() {
  const resolved = await Promise.all(NODES.map(addressFor));

  console.log('\nTestnet CKB addresses (Pudge) - claim faucet CKB for each:\n');
  for (const n of resolved) {
    console.log(`  ${n.name.padEnd(10)} ${n.address}`);
  }
  console.log('\nFaucet: https://faucet.nervos.org/ (select Testnet)');
  console.log(`Waiting for both to reach >= ${MIN_CKB} CKB (polling every 30s)...`);
  console.log('(Ctrl+C and rerun with smaller amounts later if you want to proceed with less.)\n');

  const funded = new Set();
  while (funded.size < resolved.length) {
    for (const n of resolved) {
      if (funded.has(n.name)) continue;
      let shannons;
      try {
        shannons = await balanceOf(n.ckbClient, n.script);
      } catch (e) {
        console.log(`  [${n.name}] balance check failed: ${e.message}`);
        continue;
      }
      const ckb = shannons / SHANNONS_PER_CKB;
      console.log(`  [${n.name}] balance: ${ckb} CKB`);
      if (ckb >= MIN_CKB) {
        funded.add(n.name);
        console.log(`  [${n.name}] funded.`);
      }
    }
    if (funded.size < resolved.length) {
      await new Promise((r) => setTimeout(r, 30_000));
    }
  }

  console.log('\nBoth nodes funded. Proceeding to channel setup.');
}

main().catch((e) => {
  console.error('addresses.js failed:', e);
  process.exit(1);
});
