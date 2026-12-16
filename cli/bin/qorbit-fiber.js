#!/usr/bin/env node
// qorbit-fiber CLI: `wrap` puts x402-over-Fiber payment gating in front of any existing
// HTTP API in one command. `init` scaffolds the config it reads. Thin argv parsing only -
// the real logic lives in backend/src/wrap-server.js, reused as-is from the rest of the
// project so this isn't a second, divergent implementation of the same payment flow.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const CONFIG_PATH = path.join(process.cwd(), 'qorbit.config.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return {};
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { flags[key] = next; i++; }
      else flags[key] = true;
    }
  }
  return flags;
}

async function cmdInit() {
  if (fs.existsSync(CONFIG_PATH)) {
    console.error(`${CONFIG_PATH} already exists - not overwriting.`);
    process.exit(1);
  }
  const template = {
    fiberRpcUrl: 'http://127.0.0.1:8227',
    pqSeed: '<hex seed for this provider identity - keep secret, separate from any CKB wallet key>',
    priceShannons: '100000000',
    port: 4102,
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(template, null, 2) + '\n');
  console.log(`Wrote ${CONFIG_PATH}. Fill in fiberRpcUrl/pqSeed, then:\n  qorbit-fiber wrap <targetUrl>`);
}

async function cmdWrap(argv) {
  const targetUrl = argv[0];
  if (!targetUrl) {
    console.error('usage: qorbit-fiber wrap <targetUrl> [--price <shannons>] [--port <port>] [--fiber-rpc <url>] [--pq-seed <hex>]');
    process.exit(1);
  }
  const flags = parseFlags(argv.slice(1));
  const config = loadConfig();

  const priceShannons = flags.price || config.priceShannons;
  const port = Number(flags.port || config.port || 4102);
  const fiberRpcUrl = flags['fiber-rpc'] || config.fiberRpcUrl;
  const pqSeed = flags['pq-seed'] || config.pqSeed || process.env.QORBIT_PQ_SEED;

  if (!priceShannons || !fiberRpcUrl || !pqSeed) {
    console.error('missing priceShannons / fiberRpcUrl / pqSeed - pass as flags, set in qorbit.config.json (qorbit-fiber init), or set QORBIT_PQ_SEED.');
    process.exit(1);
  }

  const { startWrapServer } = await import(path.join(REPO_ROOT, 'backend/src/wrap-server.js'));
  const { providerIdPromise } = await startWrapServer({
    targetUrl,
    priceShannons,
    port,
    fiberRpcUrl,
    pqSeed,
    description: flags.description || `paid access to ${targetUrl}`,
  });
  const providerId = await providerIdPromise;
  console.log(`qorbit-fiber wrap: http://127.0.0.1:${port} -> ${targetUrl}`);
  console.log(`price: ${priceShannons} shannons/call | provider: ${providerId}`);
  console.log('every request now needs X-Agent-Id/X-Agent-PubKey/X-Agent-Sig/X-Agent-Ts headers + a paid Fiber invoice.');
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (cmd === 'init') return cmdInit();
  if (cmd === 'wrap') return cmdWrap(rest);
  console.log('usage:\n  qorbit-fiber init\n  qorbit-fiber wrap <targetUrl> [--price <shannons>] [--port <port>] [--fiber-rpc <url>] [--pq-seed <hex>]');
  process.exit(cmd ? 1 : 0);
}

main();
