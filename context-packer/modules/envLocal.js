/**
 * Loader .env.local dung chung cho dashboard, pack-prompt (CLI) va cac module
 * phu. File nam o mcp-server/.env.local (gitignore) va chi chua KEY=VALUE.
 *
 * Bien moi truong da co trong process.env luon thang file, giong hanh vi cu cua
 * server.js: shell/CI van co the override ma khong bi file de len.
 */
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_ENV_FILE = process.env.MCP_ENV_FILE || path.join(REPO_ROOT, 'mcp-server', '.env.local');

function parseEnv(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

function loadEnvLocal(file = DEFAULT_ENV_FILE) {
  try {
    return parseEnv(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return {};
  }
}

function applyEnvLocal(target = process.env, file = DEFAULT_ENV_FILE) {
  const values = loadEnvLocal(file);
  for (const [key, value] of Object.entries(values)) {
    if (!(key in target)) target[key] = value;
  }
  return values;
}

module.exports = {
  DEFAULT_ENV_FILE,
  parseEnv,
  loadEnvLocal,
  applyEnvLocal
};
