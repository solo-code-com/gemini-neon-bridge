/**
 * Dashboard quản trị Local MCP — HTTP server chỉ nghe 127.0.0.1.
 *
 * Nguyên tắc:
 *  - Bind cứng 127.0.0.1: KHÔNG bao giờ đưa qua Cloudflare Tunnel.
 *  - Kiểm tra Host (chặn DNS rebinding), token ngẫu nhiên mỗi lần chạy
 *    (gửi qua header x-dashboard-token), chỉ POST cho thao tác thay đổi.
 *  - Không thêm dependency: http/fs/net/https đều có sẵn.
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const { REPO_ROOT, DATA_ROOT } = require('../modules/paths');
const { loadEnvLocal, applyEnvLocal } = require('../modules/envLocal');

// Nap .env.local truoc khi config/PromptPacker doc MCP_MENTION luc require.
applyEnvLocal();

const { PromptPacker } = require('../modules/PromptPacker');
const { LivingLedgerEngine } = require('../modules/LivingLedgerEngine');
const { detectHarness } = require('../modules/harnessDetector');
const log = require('../modules/logger');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 8099;
const MAX_BODY = 64 * 1024;
// Phản hồi dán từ Gemini Web có thể dài; riêng record được nới trần.
const MAX_RECORD_BODY = 512 * 1024;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MCP_DIR = path.join(REPO_ROOT, 'mcp-server');
const ROOTS_FILE = process.env.MCP_ROOTS_FILE || path.join(MCP_DIR, 'roots.json');
const LOG_DIR = path.join(DATA_ROOT, 'logs');
const INBOX_DIR = process.env.MCP_INBOX_DIR
  ? path.resolve(process.env.MCP_INBOX_DIR)
  : path.join(DATA_ROOT, 'inbox');
const INBOX_ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9-]+-[0-9a-f]{4}$/;
const OAUTH_STATE_FILE = process.env.MCP_OAUTH_STATE_FILE
  ? path.resolve(process.env.MCP_OAUTH_STATE_FILE)
  : path.join(MCP_DIR, '.oauth_state.json');
const ACCOUNTS_FILE = process.env.MCP_ACCOUNTS_FILE
  ? path.resolve(process.env.MCP_ACCOUNTS_FILE)
  : path.join(DATA_ROOT, 'accounts.json');
const AUDIT_FILE = process.env.MCP_AUDIT_FILE
  ? path.resolve(process.env.MCP_AUDIT_FILE)
  : path.join(MCP_DIR, 'audit.log');

// ---------------------------------------------------------------- helpers
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function resolveProjectDir(rawCwd) {
  const text = String(rawCwd ?? '').trim();
  if (!text) throw httpError(400, 'thieu cwd');
  const abs = path.resolve(text);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (_) {
    throw httpError(400, `cwd khong ton tai: ${abs}`);
  }
  if (!stat.isDirectory()) throw httpError(400, `cwd khong phai thu muc: ${abs}`);
  return abs;
}

function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > limit) {
        rejected = true;
        chunks.length = 0;
        // Không destroy socket: phải còn kênh để trả 413 cho client.
        reject(httpError(413, 'body qua lon'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function readEnvLocal() {
  return loadEnvLocal(path.join(MCP_DIR, '.env.local'));
}

function config() {
  const env = { ...readEnvLocal(), ...process.env };
  return {
    mcpPort: Number(env.MCP_PORT || 8091),
    publicHost: String(env.MCP_PUBLIC_HOST || '').replace(/\/+$/, ''),
    rootsFile: env.MCP_ROOTS_FILE || ROOTS_FILE
  };
}

function isAllowedHost(hostHeader, port) {
  const value = String(hostHeader || '').toLowerCase();
  return [
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`
  ].includes(value);
}

function tokenMatches(expected, provided) {
  if (!expected || !provided) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(provided));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readCookie(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return '';
}

// ------------------------------------------------------- folder picker
const PS_FOLDER_DIALOG = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = New-Object System.Windows.Forms.Form',
  '$owner.TopMost = $true',
  '$owner.ShowInTaskbar = $false',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$dialog.Description = 'Chon thu muc cho Gemini doc (chi-doc)'",
  '$dialog.ShowNewFolderButton = $true',
  '$result = $dialog.ShowDialog($owner)',
  'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }'
].join('; ');

function defaultBrowseFolder() {
  if (process.platform !== 'win32') {
    return Promise.reject(httpError(501, 'Browse chi ho tro tren Windows; hay nhap duong dan thu cong.'));
  }

  // execFile thay spawnSync: hop thoai co the mo toi 60 giay, chan event loop
  // se lam dashboard treo ca trang trong luc cho.
  return new Promise((resolve, reject) => {
    execFile(
      'powershell',
      ['-STA', '-NoProfile', '-Command', PS_FOLDER_DIALOG],
      { encoding: 'utf8', timeout: 60_000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || '').trim().slice(0, 200);
          reject(httpError(500, `hop thoai loi: ${detail}`));
          return;
        }
        resolve(String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || '');
      }
    );
  });
}

function tailLines(text, limit) {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean);
  return lines.slice(Math.max(0, lines.length - limit));
}

// `?limit=abc` -> Number(...) = NaN -> slice(NaN) trả toàn bộ log. Kẹp về
// khoảng hợp lệ để tham số hỏng không mở toang response.
function clampLimit(raw, fallback = 80, max = 500) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(n)));
}

function readTail(file, maxBytes) {
  try {
    const { size } = fs.statSync(file);
    const start = Math.max(0, size - maxBytes);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return '';
  }
}

function latestLogFile() {
  try {
    const files = fs
      .readdirSync(LOG_DIR)
      // "bridge-" là tên cũ: vẫn đọc được để không mất log trước khi đổi tên.
      .filter((n) => /^(?:bridge|packer)-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n));
    let newest = null;
    let newestMtime = 0;
    for (const name of files) {
      const full = path.join(LOG_DIR, name);
      const { mtimeMs } = fs.statSync(full);
      if (mtimeMs >= newestMtime) {
        newestMtime = mtimeMs;
        newest = full;
      }
    }
    return newest;
  } catch (_) {
    return null;
  }
}

function readLogs({ limit = 80, level = '', event = '' } = {}) {
  const file = latestLogFile();
  if (!file) return { file: null, records: [] };
  const cap = clampLimit(limit);
  const raw = readTail(file, 512 * 1024);
  const records = [];
  for (const line of tailLines(raw, 4000)) {
    try {
      const rec = JSON.parse(line);
      if (level && rec.level !== level) continue;
      if (event && !String(rec.event || '').includes(event)) continue;
      records.push(rec);
    } catch (_) { /* dòng hỏng thì bỏ */ }
  }
  return { file, records: records.slice(Math.max(0, records.length - cap)) };
}

// `audit.log` là JSONL do MCP server ghi (register/authorize/token/revoke).
// Chỉ đọc đuôi file: file có thể lớn sau nhiều lần thử connector.
function readAudit({ limit = 100, event = '' } = {}) {
  const cap = clampLimit(limit, 100, 500);
  const raw = readTail(AUDIT_FILE, 512 * 1024);
  const records = [];
  for (const line of tailLines(raw, 4000)) {
    try {
      const rec = JSON.parse(line);
      if (event && !String(rec.event || '').includes(event)) continue;
      records.push(rec);
    } catch (_) { /* dòng hỏng thì bỏ */ }
  }
  return {
    file: fs.existsSync(AUDIT_FILE) ? AUDIT_FILE : null,
    records: records.slice(Math.max(0, records.length - cap))
  };
}

function portListening(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function processRunning(name) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'tasklist' : 'pgrep';
    const args = isWin ? ['/FI', `IMAGENAME eq ${name}.exe`, '/NH'] : ['-x', name];
    execFile(cmd, args, { timeout: 4000, windowsHide: true }, (err, stdout) => {
      if (err && !stdout) return resolve(false);
      const text = String(stdout || '').toLowerCase();
      resolve(!/no tasks are running|info:/.test(text) && text.includes(name.toLowerCase()));
    });
  });
}

function checkMetadata(url) {
  return new Promise((resolve) => {
    if (!url) return resolve({ ok: false, status: 0, error: 'chua cau hinh MCP_PUBLIC_HOST' });
    // https.get nem dong bo voi scheme khac (vd MCP_PUBLIC_HOST=http://...),
    // va /api/status bi poll lien tuc nen mot URL sai se thanh 500 moi lan.
    let target;
    try {
      target = new URL(`${url}/.well-known/oauth-authorization-server`);
    } catch (_) {
      return resolve({ ok: false, status: 0, error: 'MCP_PUBLIC_HOST khong phai URL hop le' });
    }
    if (target.protocol !== 'https:') {
      return resolve({ ok: false, status: 0, error: 'MCP_PUBLIC_HOST phai dung https://' });
    }
    const started = Date.now();
    let req;
    try {
      req = https.get(
        target,
        { headers: { 'User-Agent': UA }, timeout: 6000 },
        (res) => {
          res.resume();
          resolve({ ok: res.statusCode === 200, status: res.statusCode, ms: Date.now() - started });
        }
      );
    } catch (err) {
      resolve({ ok: false, status: 0, error: err.code || err.message });
      return;
    }
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, error: 'timeout' }); });
    req.on('error', (err) => resolve({ ok: false, status: 0, error: err.code || err.message }));
  });
}

// /api/status duoc poll moi 6 giay: cache ket qua dat de khong spawn `tasklist`
// hay goi HTTPS moi lan. Giu promise dang chay trong cache nen cac poll chong
// nhau dung chung mot lan kiem tra thay vi ban them request.
const STATUS_CACHE = new Map(); // key -> { at, ttl, promise }
const STATUS_METADATA_TTL_MS = 30_000;
const STATUS_PROCESS_TTL_MS = 15_000;
const STATUS_FAIL_TTL_MS = 5_000; // loi/timeout: thu lai som de dashboard tu hoi

function cachedStatus(key, opts, factory) {
  const now = Date.now();
  const hit = STATUS_CACHE.get(key);
  if (hit && now - hit.at < hit.ttl) return hit.promise;
  const entry = { at: now, ttl: opts.ttl, promise: null };
  entry.promise = Promise.resolve()
    .then(factory)
    .then((value) => {
      if (!opts.ok(value)) entry.ttl = Math.min(opts.ttl, STATUS_FAIL_TTL_MS);
      return value;
    })
    .catch((err) => {
      STATUS_CACHE.delete(key);
      throw err;
    });
  STATUS_CACHE.set(key, entry);
  return entry.promise;
}

function invalidateStatusCache() {
  STATUS_CACHE.clear();
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

// --------------------------------------------------------------- task inbox
const INBOX_META_RE = /^<!-- inbox-meta: (.*) -->\s*$/;

function sanitizeTitle(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function readInboxItems() {
  let names = [];
  try {
    names = fs.readdirSync(INBOX_DIR).filter((n) => n.endsWith('.md'));
  } catch (_) {
    return [];
  }

  const items = [];
  for (const name of names) {
    const id = name.slice(0, -3);
    if (!INBOX_ID_RE.test(id)) continue;
    try {
      const raw = fs.readFileSync(path.join(INBOX_DIR, name), 'utf8');
      const nl = raw.indexOf('\n');
      const first = nl === -1 ? raw : raw.slice(0, nl);
      const match = INBOX_META_RE.exec(first);
      if (!match) continue;
      const meta = JSON.parse(match[1]);
      const content = (nl === -1 ? '' : raw.slice(nl + 1)).replace(/^\r?\n/, '');
      items.push({
        id,
        title: sanitizeTitle(meta.title) || '(khong tieu de)',
        project: meta.project || '',
        createdAt: meta.createdAt || '',
        status: meta.status === 'done' ? 'done' : 'pending',
        chars: content.length,
        content
      });
    } catch (_) {
      // File hỏng: bỏ qua, không làm sập danh sách.
    }
  }

  items.sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id)
  );
  return items;
}

function inboxSummary() {
  const items = readInboxItems();
  return {
    pending: items.filter((i) => i.status === 'pending').length,
    total: items.length
  };
}

// Meta-only inbox counter cho /api/status: chi doc dong dau moi file va cache
// theo (mtime, size) tung file. Truoc day moi lan poll doc toan bo noi dung.
const inboxMetaCache = new Map(); // name -> { mtimeMs, size, status }

function readInboxMetaOnly(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const first = buf.subarray(0, n).toString('utf8').split('\n', 1)[0].replace(/\r$/, '');
    const match = INBOX_META_RE.exec(first);
    return match ? JSON.parse(match[1]) : null;
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* bo qua */ }
    }
  }
}

function inboxItemStatus(name) {
  const file = path.join(INBOX_DIR, name);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (_) {
    return null;
  }
  const cached = inboxMetaCache.get(name);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.status;
  }
  const meta = readInboxMetaOnly(file);
  const status = meta && meta.status === 'done' ? 'done' : 'pending';
  inboxMetaCache.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, status });
  return status;
}

function inboxSummaryMeta() {
  let names;
  try {
    names = fs.readdirSync(INBOX_DIR).filter((name) => name.endsWith('.md'));
  } catch (_) {
    return { pending: 0, total: 0 };
  }
  const seen = new Set(names);
  for (const name of inboxMetaCache.keys()) {
    if (!seen.has(name)) inboxMetaCache.delete(name);
  }
  let pending = 0;
  for (const name of names) {
    if (inboxItemStatus(name) === 'pending') pending += 1;
  }
  return { pending, total: names.length };
}

// ------------------------------------------------ Gemini account labels
function accountsPayload() {
  const state = readJson(OAUTH_STATE_FILE) || {};
  const clients = state.clients || {};
  const saved = readJson(ACCOUNTS_FILE) || {};
  const items = Object.entries(clients).map(([clientId, info]) => {
    const account = saved[clientId] || {};
    const issued = info && info.client_id_issued_at;
    return {
      clientId,
      clientName: (info && info.client_name) || '',
      issuedAt: issued ? new Date(Number(issued) * 1000).toISOString() : '',
      label: account.label || '',
      quota: account.quota === 'limited' ? 'limited' : 'ok',
      resetAt: account.resetAt || '',
      updatedAt: account.updatedAt || ''
    };
  });
  items.sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)));
  return { items, accountsFile: ACCOUNTS_FILE };
}

function saveAccount(payload) {
  const clientId = String(payload.clientId || '').trim();
  if (!clientId) throw httpError(400, 'thieu clientId');

  const state = readJson(OAUTH_STATE_FILE) || {};
  if (!state.clients || !state.clients[clientId]) {
    throw httpError(400, 'clientId khong ton tai trong .oauth_state.json');
  }

  const label = String(payload.label || '').trim();
  if (label.length > 80) throw httpError(400, 'label toi da 80 ky tu');

  const quota = String(payload.quota || 'ok');
  if (!['ok', 'limited'].includes(quota)) throw httpError(400, `quota khong hop le: ${quota}`);

  const resetAt = String(payload.resetAt || '').trim();
  if (resetAt && Number.isNaN(Date.parse(resetAt))) throw httpError(400, 'resetAt khong hop le');

  const saved = readJson(ACCOUNTS_FILE) || {};
  saved[clientId] = {
    label,
    quota,
    resetAt,
    updatedAt: new Date().toISOString()
  };
  writeFileAtomic(ACCOUNTS_FILE, JSON.stringify(saved, null, 2) + '\n');
  log.info('accounts.update', { clientId, quota, hasLabel: Boolean(label) });
  return saved[clientId];
}

function updateInboxStatus(id, status) {
  const file = path.join(INBOX_DIR, `${id}.md`);
  if (!fs.existsSync(file)) return false;

  const raw = fs.readFileSync(file, 'utf8');
  const nl = raw.indexOf('\n');
  const first = nl === -1 ? raw : raw.slice(0, nl);
  const match = INBOX_META_RE.exec(first);
  if (!match) throw httpError(400, 'file inbox khong hop le');

  const meta = JSON.parse(match[1]);
  meta.status = status;
  const line = `<!-- inbox-meta: ${JSON.stringify(meta).replace(/-->/g, '--\\u003e')} -->`;
  const rest = nl === -1 ? '\n' : raw.slice(nl);
  writeFileAtomic(file, line + rest);
  return true;
}

function authSummary() {
  const state = readJson(OAUTH_STATE_FILE);
  if (!state || typeof state !== 'object') {
    return { linked: false, clients: 0, accessTokens: 0, refreshTokens: 0 };
  }
  const clients = Object.keys(state.clients || {}).length;
  return {
    linked: clients > 0,
    clients,
    accessTokens: Object.keys(state.access_tokens || {}).length,
    refreshTokens: Object.keys(state.refresh_tokens || {}).length,
    savedAt: state.savedAt || null
  };
}

function rootsSummary(rootsFile) {
  const defaults = [
    { alias: 'workspace', path: path.join(MCP_DIR, 'workspace'), builtin: true }
  ];
  const raw = readJson(rootsFile) || {};
  const custom = Object.entries(raw).map(([alias, p]) => {
    let exists = false;
    try { exists = fs.statSync(p).isDirectory(); } catch (_) { exists = false; }
    return { alias, path: p, builtin: false, exists };
  });
  return defaults.map((d) => {
    let exists = false;
    try { exists = fs.statSync(d.path).isDirectory(); } catch (_) { exists = false; }
    return { ...d, exists };
  }).concat(custom);
}

// ------------------------------------------------------------- side effects
function runBat(fileName) {
  const full = path.join(REPO_ROOT, fileName);
  if (!fs.existsSync(full)) {
    return { ok: false, error: `khong thay ${fileName}` };
  }
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/c', full], { cwd: REPO_ROOT, detached: true, stdio: 'ignore', windowsHide: true })
    : spawn('bash', [full], { cwd: REPO_ROOT, detached: true, stdio: 'ignore' });
  child.unref();
  return { ok: true, started: fileName };
}

function pythonBin() {
  const venv = process.platform === 'win32'
    ? path.join(MCP_DIR, '.venv', 'Scripts', 'python.exe')
    : path.join(MCP_DIR, '.venv', 'bin', 'python');
  return fs.existsSync(venv) ? venv : 'python';
}

function runRootsCli(args) {
  return new Promise((resolve) => {
    execFile(
      pythonBin(),
      [path.join(MCP_DIR, 'manage_roots.py'), ...args],
      { timeout: 15000, windowsHide: true },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          output: String(stdout || '').trim(),
          error: String(stderr || '').trim() || (err ? err.message : '')
        });
      }
    );
  });
}

// -------------------------------------------------------------------- server
function createServer({ token, port = DEFAULT_PORT, openBrowser = false, browseFolder = null } = {}) {
  if (!token) throw new Error('thieu dashboard token');
  const pickFolder = browseFolder || defaultBrowseFolder;

  const server = http.createServer(async (req, res) => {
    // Khi test hoặc khi bind port 0, Host header thật là port đã cấp phát.
    const bound = server.address();
    const activePort = bound && bound.port ? bound.port : port;
    const url = new URL(req.url, `http://${HOST}:${activePort}`);
    const cfg = config();

    const json = (status, payload) => {
      const body = JSON.stringify(payload);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(body);
    };

    if (url.pathname === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }

    // Chặn DNS rebinding: Host phải đúng là loopback + port của mình.
    if (!isAllowedHost(req.headers.host, activePort)) {
      json(403, { error: 'host khong duoc phep' });
      return;
    }

    // Thao tác thay đổi: chặn cross-origin (CSRF từ trang web khác).
    const origin = req.headers.origin;
    if (origin) {
      const allowed = [`http://127.0.0.1:${activePort}`, `http://localhost:${activePort}`, `http://[::1]:${activePort}`];
      if (!allowed.includes(String(origin).toLowerCase())) {
        json(403, { error: 'origin khong duoc phep' });
        return;
      }
    } else if (req.method === 'POST' && !req.headers['x-dashboard-token']) {
      json(403, { error: 'thieu origin hoac x-dashboard-token' });
      return;
    }

    const queryToken = url.searchParams.get('token');
    const provided =
      req.headers['x-dashboard-token'] ||
      queryToken ||
      readCookie(req, 'dash_token');
    if (!tokenMatches(token, provided)) {
      if (url.pathname === '/api/status') {
        json(401, { error: 'thieu hoac sai token' });
      } else {
        res.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(
          'Can mo dashboard bang URL co ?token=... (server in ra khi khoi dong).\n' +
            'Token nam trong runtime_data/dashboard_token\n'
        );
      }
      return;
    }

    // Nhớ token bằng cookie loopback để F5 / mở lại "/" không bị 403.
    // HttpOnly + SameSite=Strict: JS không đọc được, trang ngoài không gửi kèm.
    res.setHeader('Set-Cookie', `dash_token=${token}; Path=/; HttpOnly; SameSite=Strict`);

    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        if (queryToken) {
          const tab = String(url.searchParams.get('tab') || '').toLowerCase();
          const safeTab = ['mcp', 'packer', 'inbox'].includes(tab) ? tab : '';
          res.writeHead(302, {
            Location: safeTab ? `/?tab=${safeTab}` : '/',
            'Cache-Control': 'no-store'
          });
          res.end();
          return;
        }
        const html = fs.readFileSync(path.join(__dirname, 'index.html'));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
          'X-Frame-Options': 'DENY',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/status') {
        const [mcpUp, tunnelUp, metadata] = await Promise.all([
          portListening(cfg.mcpPort),
          cachedStatus(
            'process:cloudflared',
            { ttl: STATUS_PROCESS_TTL_MS, ok: (v) => v === true },
            () => processRunning('cloudflared')
          ),
          cachedStatus(
            `metadata:${cfg.publicHost}`,
            { ttl: STATUS_METADATA_TTL_MS, ok: (v) => Boolean(v && v.ok) },
            () => checkMetadata(cfg.publicHost)
          )
        ]);
        json(200, {
          now: new Date().toISOString(),
          mcp: {
            running: mcpUp,
            port: cfg.mcpPort,
            publicHost: cfg.publicHost,
            url: `${cfg.publicHost}/mcp`,
            metadata
          },
          tunnel: { running: tunnelUp },
          auth: authSummary(),
          roots: rootsSummary(cfg.rootsFile),
          inbox: inboxSummaryMeta()
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/logs') {
        const limit = clampLimit(url.searchParams.get('limit'), 80, 500);
        json(200, readLogs({
          limit,
          level: url.searchParams.get('level') || '',
          event: url.searchParams.get('event') || ''
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/audit') {
        json(200, readAudit({
          limit: clampLimit(url.searchParams.get('limit'), 100, 500),
          event: url.searchParams.get('event') || ''
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/accounts') {
        json(200, accountsPayload());
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/inbox') {
        const status = url.searchParams.get('status') || 'all';
        if (!['all', 'pending', 'done'].includes(status)) {
          throw httpError(400, `status khong hop le: ${status}`);
        }
        const items = readInboxItems().filter((i) => status === 'all' || i.status === status);
        json(200, { items });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/packer/state') {
        const cwd = resolveProjectDir(url.searchParams.get('cwd'));
        const engine = new LivingLedgerEngine(null, cwd);
        const packer = new PromptPacker({ projectDir: cwd, ledgerEngine: engine });
        // Git co the cham tren repo lon: chay song song, khong block event loop.
        const [gitStatus, gitDiffStat] = await Promise.all([
          packer.gitStatusShortAsync(),
          packer.gitDiffStatAsync()
        ]);
        json(200, {
          cwd,
          ledgerPath: engine.ledgerPath,
          ledger: engine.loadLedger(),
          turnsFile: packer.turnsFile,
          turns: packer.loadTurns(),
          gitStatus,
          gitDiffStat,
          harness: detectHarness(cwd)
        });
        return;
      }

      if (req.method === 'POST') {
        const type = String(req.headers['content-type'] || '');
        if (!type.includes('application/json')) {
          json(415, { error: 'can application/json' });
          return;
        }
        const body = await readJsonBody(
          req,
          url.pathname === '/api/packer/record' ? MAX_RECORD_BODY : MAX_BODY
        );

        let payload = {};
        try {
          payload = body ? JSON.parse(body) : {};
        } catch (_) {
          json(400, { error: 'JSON khong hop le' });
          return;
        }

        if (url.pathname === '/api/start') {
          invalidateStatusCache();
          json(200, runBat('Start-MCP.bat'));
          return;
        }
        if (url.pathname === '/api/stop') {
          invalidateStatusCache();
          json(200, runBat('Stop-MCP.bat'));
          return;
        }
        if (url.pathname === '/api/roots') {
          const alias = String(payload.alias || '').trim();
          const action = payload.action === 'remove' ? 'remove' : 'add';
          if (!alias) {
            json(400, { error: 'thieu alias' });
            return;
          }
          const args = action === 'remove'
            ? ['remove', alias]
            : ['add', alias, String(payload.path || '')];
          const result = await runRootsCli(args);
          invalidateStatusCache();
          json(200, { action, alias, ...result });
          return;
        }

        if (url.pathname === '/api/accounts') {
          const entry = saveAccount(payload);
          invalidateStatusCache();
          json(200, { ok: true, clientId: String(payload.clientId || '').trim(), account: entry });
          return;
        }

        if (url.pathname === '/api/roots/browse') {
          const selected = String(await pickFolder() || '').trim();
          if (!selected) {
            json(200, { ok: true, cancelled: true, path: '' });
            return;
          }
          let isDir = false;
          try {
            isDir = fs.statSync(selected).isDirectory();
          } catch (_) {
            isDir = false;
          }
          if (!isDir) throw httpError(400, `duong dan khong phai thu muc: ${selected}`);
          json(200, { ok: true, path: selected });
          return;
        }

        if (url.pathname === '/api/packer/pack') {
          const cwd = resolveProjectDir(payload.cwd);
          const mode = String(payload.mode || 'plan');
          const task = String(payload.task || '');
          if (!['plan', 'dialectic'].includes(mode)) {
            throw httpError(400, `mode khong hop le: ${mode}`);
          }
          if (!task.trim()) throw httpError(400, 'thieu task');

          const engine = new LivingLedgerEngine(null, cwd);
          const packer = new PromptPacker({ projectDir: cwd, ledgerEngine: engine });
          const prompt = packer.buildPrompt({ mode, task });

          let outFile = null;
          if (payload.saveFile !== false) {
            outFile = path.join(DATA_ROOT, 'prompt_ready.md');
            writeFileAtomic(outFile, prompt);
          }
          log.info('packer.pack', { mode, cwd, chars: prompt.length });
          json(200, { ok: true, prompt, chars: prompt.length, outFile, mode, cwd });
          return;
        }

        if (url.pathname === '/api/packer/record') {
          const cwd = resolveProjectDir(payload.cwd);
          const role = String(payload.role || '').trim().toLowerCase();
          const content = String(payload.content || '');
          if (!['web', 'ide'].includes(role)) {
            throw httpError(400, `role khong hop le: ${role}`);
          }
          if (!content.trim()) throw httpError(400, 'thieu content');

          const engine = new LivingLedgerEngine(null, cwd);
          const packer = new PromptPacker({ projectDir: cwd, ledgerEngine: engine });
          const totalTurns = packer.recordTurn(role, content);
          const deltaApplied = engine.applyLedgerDeltaFromResponse(content);
          if (!deltaApplied) engine.saveLedger(engine.loadLedger());

          log.info('packer.record', { role, cwd, totalTurns, deltaApplied });
          json(200, {
            ok: true,
            totalTurns,
            deltaApplied,
            turnsFile: packer.turnsFile,
            ledger: engine.loadLedger()
          });
          return;
        }

        if (url.pathname === '/api/packer/ledger/reset') {
          const cwd = resolveProjectDir(payload.cwd);
          const engine = new LivingLedgerEngine(null, cwd);
          engine.saveLedger(engine.getDefaultLedger());
          log.info('packer.ledger_reset', { cwd });
          json(200, { ok: true, ledgerPath: engine.ledgerPath, ledger: engine.loadLedger() });
          return;
        }

        if (url.pathname === '/api/inbox/status') {
          const id = String(payload.id || '').trim();
          const status = String(payload.status || '');
          if (!INBOX_ID_RE.test(id)) throw httpError(400, 'id khong hop le');
          if (!['pending', 'done'].includes(status)) {
            throw httpError(400, `status khong hop le: ${status}`);
          }
          if (!updateInboxStatus(id, status)) throw httpError(404, 'khong thay muc inbox');
          log.info('inbox.status', { id, status });
          json(200, { ok: true, id, status });
          return;
        }

        if (url.pathname === '/api/inbox/delete') {
          const id = String(payload.id || '').trim();
          if (!INBOX_ID_RE.test(id)) throw httpError(400, 'id khong hop le');
          const file = path.join(INBOX_DIR, `${id}.md`);
          if (!fs.existsSync(file)) throw httpError(404, 'khong thay muc inbox');
          fs.unlinkSync(file);
          log.info('inbox.delete', { id });
          json(200, { ok: true, id });
          return;
        }

        if (url.pathname === '/api/inbox/clear-done') {
          let deleted = 0;
          for (const item of readInboxItems()) {
            if (item.status !== 'done') continue;
            try {
              fs.unlinkSync(path.join(INBOX_DIR, `${item.id}.md`));
              deleted += 1;
            } catch (_) { /* file bi xoa boi tien trinh khac: bo qua */ }
          }
          log.info('inbox.clear_done', { deleted });
          json(200, { ok: true, deleted });
          return;
        }
      }

      json(404, { error: 'khong co endpoint' });
    } catch (err) {
      json(err.status || 500, { error: err.message });
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[dashboard] Cong ${port} dang bi chiem. Dashboard co the dang chay san;`);
      console.error('  dung Dashboard.bat (se mo lai bang token hien tai) hoac --port=8098.');
      process.exitCode = 1;
    } else {
      console.error('[dashboard]', err.message);
      process.exitCode = 1;
    }
  });

  if (openBrowser) {
    server.once('listening', () => {
      const url = `http://${HOST}:${port}/?token=${token}`;
      const opener = process.platform === 'win32'
        ? spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true })
        : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      opener.unref();
    });
  }

  return server;
}

function main() {
  const args = process.argv.slice(2);
  const portArg = args.find((a) => a.startsWith('--port='));
  const rawPort = portArg ? portArg.split('=')[1] : process.env.DASHBOARD_PORT || DEFAULT_PORT;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`[LOI] port khong hop le: ${rawPort}`);
    process.exit(1);
  }
  const noOpen = args.includes('--no-open');

  const token = crypto.randomBytes(24).toString('hex');

  const server = createServer({ token, port, openBrowser: !noOpen });
  server.listen(port, HOST, () => {
    // Chỉ ghi token SAU khi bind thành công. Nếu cổng bận, file token của
    // instance đang chạy phải được giữ nguyên (nếu không, tab đang mở sẽ 401).
    try {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
      fs.writeFileSync(path.join(DATA_ROOT, 'dashboard_token'), token + '\n', { mode: 0o600 });
    } catch (_) { /* vẫn chạy được, chỉ không lưu token */ }

    console.log('='.repeat(58));
    console.log('  MCP DASHBOARD (chi local)');
    console.log('='.repeat(58));
    console.log(`  http://${HOST}:${port}/?token=${token}`);
    console.log(`  Token: ${path.join(DATA_ROOT, 'dashboard_token')}`);
    console.log('  KHONG mo port nay ra Internet / Cloudflare Tunnel.');
    console.log('  Ctrl+C de dung.');
  });
}

module.exports = {
  createServer,
  isAllowedHost,
  tokenMatches,
  tailLines,
  clampLimit,
  readLogs,
  readAudit,
  readEnvLocal,
  rootsSummary,
  checkMetadata,
  cachedStatus,
  invalidateStatusCache,
  INBOX_DIR,
  readInboxItems,
  inboxSummary,
  inboxSummaryMeta,
  sanitizeTitle,
  accountsPayload,
  ACCOUNTS_FILE,
  AUDIT_FILE,
  HOST,
  DEFAULT_PORT
};

if (require.main === module) main();
