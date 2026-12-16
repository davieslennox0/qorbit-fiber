// pm2 process manager config. Run from the repo root: `pm2 start ecosystem.config.js`.
const fs = require('fs');
const path = require('path');

// Tiny inline .env parser (no root-level node_modules/dotenv needed here) - just KEY=VALUE
// lines, # comments, blank lines skipped.
function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i === -1) continue;
    out[t.slice(0, i)] = t.slice(i + 1);
  }
  return out;
}

const env = loadEnv(path.join(__dirname, '.env'));

module.exports = {
  apps: [
    {
      name: 'qf-fnn-provider',
      cwd: `${__dirname}/fiber/provider`,
      script: 'start.sh',
      interpreter: 'none',
      env: { FIBER_SECRET_KEY_PASSWORD: env.FIBER_SECRET_KEY_PASSWORD, RUST_LOG: 'info' },
      autorestart: true,
      max_restarts: 10,
      out_file: `${__dirname}/fiber/provider.log`,
      error_file: `${__dirname}/fiber/provider.log`,
    },
    {
      name: 'qf-fnn-agent',
      cwd: `${__dirname}/fiber/agent`,
      script: 'start.sh',
      interpreter: 'none',
      env: { FIBER_SECRET_KEY_PASSWORD: env.FIBER_SECRET_KEY_PASSWORD, RUST_LOG: 'info' },
      autorestart: true,
      max_restarts: 10,
      out_file: `${__dirname}/fiber/agent.log`,
      error_file: `${__dirname}/fiber/agent.log`,
    },
    {
      name: 'qf-backend',
      cwd: `${__dirname}/backend`,
      script: 'src/server.js',
      env: Object.assign({ NODE_ENV: 'production' }, env),
      autorestart: true,
      max_restarts: 10,
    },
    {
      name: 'qf-demo-agent',
      cwd: `${__dirname}`,
      script: 'scripts/demo-agent.js',
      env: Object.assign({ NODE_ENV: 'production' }, env),
      autorestart: false,
      cron_restart: '*/15 * * * *',
      max_restarts: 10,
    },
  ],
};
