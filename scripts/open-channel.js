// Connects the agent node to the provider node and opens a Fiber payment channel between
// them, funded from the provider side, then polls list_channels until ChannelReady.
import { FiberClient, peerIdFromPubkey } from '../backend/src/services/fiber.js';

const PROVIDER_RPC = process.env.PROVIDER_FIBER_RPC || 'http://127.0.0.1:8227';
const AGENT_RPC = process.env.AGENT_FIBER_RPC || 'http://127.0.0.1:8237';

// TODO: pass an explicit shutdown_script once the provider/agent have a stable CKB address
// scheme end to end; for now rely on fnn's default (the configured private key's
// secp256k1_blake160_sighash_all script), per open_channel's documented default.

async function main() {
  const provider = new FiberClient(PROVIDER_RPC);
  const agent = new FiberClient(AGENT_RPC);

  const [providerInfo, agentInfo] = await Promise.all([provider.nodeInfo(), agent.nodeInfo()]);
  console.log('provider pubkey:', providerInfo.pubkey);
  console.log('agent pubkey:', agentInfo.pubkey);

  const agentP2pAddr = `/ip4/127.0.0.1/tcp/8238/p2p/${peerIdFromPubkey(agentInfo.pubkey)}`;
  console.log('connecting provider -> agent at', agentP2pAddr);
  await provider.connectPeer({ address: agentP2pAddr, save: true });

  let connected = false;
  for (let i = 0; i < 10 && !connected; i++) {
    const peers = await provider.listPeers();
    connected = peers.peers.some((p) => p.pubkey === agentInfo.pubkey);
    if (!connected) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!connected) throw new Error('provider failed to connect to agent peer');
  console.log('peers connected.');

  // 10,000 CKB funding, well within the provider's 100,000 CKB faucet balance.
  const fundingAmountShannons = 10_000n * 100_000_000n;
  console.log('opening channel, funding', fundingAmountShannons.toString(), 'shannons from provider...');
  const opened = await provider.openChannel({
    pubkey: agentInfo.pubkey,
    fundingAmountShannons,
    public: true,
  });
  console.log('temporary_channel_id:', opened.temporary_channel_id);

  console.log('waiting for ChannelReady...');
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    const { channels } = await provider.listChannels({ include_closed: true });
    const ch = channels.find((c) => c.channel_id === opened.temporary_channel_id || true);
    const target = channels[0];
    if (target) {
      const stateStr = JSON.stringify(target.state);
      console.log(`  [${i}] state: ${stateStr}`);
      if (stateStr.includes('ChannelReady')) {
        ready = true;
        console.log('Channel ready. channel_outpoint:', JSON.stringify(target.channel_outpoint));
        console.log('local_balance:', target.local_balance, 'remote_balance:', target.remote_balance);
        break;
      }
      if (stateStr.includes('Closed') || target.failure_detail) {
        throw new Error(`channel failed: ${stateStr} ${target.failure_detail || ''}`);
      }
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (!ready) throw new Error('channel did not become ready within timeout');
}

main().catch((e) => {
  console.error('open-channel.js failed:', e);
  process.exit(1);
});
