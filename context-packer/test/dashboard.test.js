/**
 * Tests cho dashboard local (kh├┤ng cß║ºn mß║íng, kh├┤ng spawn tiß║┐n tr├¼nh).
 * Chß║íy: node --test test/dashboard.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Cô lập runtime_data (turns/ledger/log) cho test dashboard.
process.env.NEON_BRIDGE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-home-'));
process.env.NEON_LOG_CONSOLE = '0';
process.env.MCP_INBOX_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-inbox-'));
// Rỗng để /api/status không gọi mạng tới domain thật.
process.env.MCP_PUBLIC_HOST = '';
// Cô lập OAuth state + nhãn tài khoản cho test.
process.env.MCP_OAUTH_STATE_FILE = path.join(process.env.NEON_BRIDGE_HOME, 'oauth_state.json');
process.env.MCP_ACCOUNTS_FILE = path.join(process.env.NEON_BRIDGE_HOME, 'accounts.json');
process.env.MCP_AUDIT_FILE = path.join(process.env.NEON_BRIDGE_HOME, 'audit.log');
fs.writeFileSync(process.env.MCP_OAUTH_STATE_FILE, JSON.stringify({
  clients: {
    'client-a': { client_name: 'Google', client_id_issued_at: 1765000000 },
    'client-b': { client_name: 'Google', client_id_issued_at: 1765000100 }
  },
  access_tokens: {},
  refresh_tokens: {},
  access_to_refresh: {},
  refresh_to_access: {}
}), 'utf8');

const dash = require('../dashboard/server');

const TOKEN = 'test-token-0123456789';

function startServer(options = {}) {
  return new Promise((resolve) => {
    const server = dash.createServer({ token: TOKEN, port: 0, ...options });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

function request({ port, method = 'GET', pathName = '/', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: pathName,
        headers
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
        );
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// --------------------------------------------------------------- pure helpers
test('D.1 isAllowedHost chß╗ë nhß║¡n loopback ─æ├║ng port', () => {
  assert.strictEqual(dash.isAllowedHost('127.0.0.1:8099', 8099), true);
  assert.strictEqual(dash.isAllowedHost('localhost:8099', 8099), true);
  assert.strictEqual(dash.isAllowedHost('[::1]:8099', 8099), true);
  assert.strictEqual(dash.isAllowedHost('127.0.0.1:9999', 8099), false);
  assert.strictEqual(dash.isAllowedHost('evil.example:8099', 8099), false);
  assert.strictEqual(dash.isAllowedHost('', 8099), false);
});

test('D.2 tokenMatches so s├ính hß║▒ng thß╗¥i gian, sai ─æß╗Ö d├ái = false', () => {
  assert.strictEqual(dash.tokenMatches(TOKEN, TOKEN), true);
  assert.strictEqual(dash.tokenMatches(TOKEN, TOKEN.slice(0, -1)), false);
  assert.strictEqual(dash.tokenMatches(TOKEN, 'x'.repeat(TOKEN.length)), false);
  assert.strictEqual(dash.tokenMatches(TOKEN, ''), false);
  assert.strictEqual(dash.tokenMatches('', ''), false);
});

test('D.3 tailLines lß║Ñy ─æ├║ng N d├▓ng cuß╗æi, bß╗Å d├▓ng rß╗ùng', () => {
  const text = 'a\n\nb\nc\n';
  assert.deepStrictEqual(dash.tailLines(text, 2), ['b', 'c']);
  assert.deepStrictEqual(dash.tailLines('', 5), []);
});

test('D.4 readEnvLocal đọc file .env.local của mcp-server nếu có', () => {
  const env = dash.readEnvLocal();
  assert.strictEqual(typeof env, 'object');
  // Không assert nội dung: máy nào cũng có thể chưa tạo file.
});

test('D.3b clampLimit khong de NaN/am mo toang response', () => {
  assert.strictEqual(dash.clampLimit('abc'), 80);
  assert.strictEqual(dash.clampLimit('0'), 1);
  assert.strictEqual(dash.clampLimit('-5'), 1);
  assert.strictEqual(dash.clampLimit('9999'), 500);
  assert.strictEqual(dash.clampLimit('7'), 7);
});

test('D.3c index.html khong co loi cu phap trong script inline', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1]);
  assert.ok(scripts.length > 0, 'phai tim thay script inline');
  for (const code of scripts) {
    assert.doesNotThrow(() => new Function(code));
  }
});

test('D.4b envLocal parse bỏ dấu nháy và không đè process.env', () => {
  const { parseEnv, applyEnvLocal } = require('../modules/envLocal');
  assert.deepStrictEqual(parseEnv('A=1\n# comment\nB="hai ba"\nC=\'x y\'\n'), {
    A: '1',
    B: 'hai ba',
    C: 'x y'
  });

  const file = path.join(os.tmpdir(), `env-local-${process.pid}.local`);
  fs.writeFileSync(file, 'A=file\nD=4\n', 'utf8');
  try {
    const target = { A: 'shell' };
    applyEnvLocal(target, file);
    assert.strictEqual(target.A, 'shell');
    assert.strictEqual(target.D, '4');
  } finally {
    fs.unlinkSync(file);
  }
});

test('D.6b /api/status không trả logs, chỉ meta inbox', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: `/api/status?token=${TOKEN}` });
    assert.strictEqual(res.status, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.logs, undefined);
    assert.deepStrictEqual(Object.keys(body.inbox).sort(), ['pending', 'total']);
  } finally {
    server.close();
  }
});

test('D.6c checkMetadata từ chối scheme không phải https', async () => {
  const http = await dash.checkMetadata('http://example.com');
  assert.strictEqual(http.ok, false);
  assert.match(http.error, /https/i);

  const broken = await dash.checkMetadata('khong-phai-url');
  assert.strictEqual(broken.ok, false);
  assert.match(broken.error, /URL/i);

  const empty = await dash.checkMetadata('');
  assert.strictEqual(empty.ok, false);
  assert.match(empty.error, /MCP_PUBLIC_HOST/);
});

test('D.6d cachedStatus dedupe in-flight và xoá cache', async () => {
  dash.invalidateStatusCache();
  let calls = 0;
  const factory = async () => {
    calls += 1;
    return { ok: true };
  };
  const opts = { ttl: 5000, ok: (v) => v.ok === true };

  const [first, second] = await Promise.all([
    dash.cachedStatus('demo', opts, factory),
    dash.cachedStatus('demo', opts, factory)
  ]);
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(first, second);

  await dash.cachedStatus('demo', opts, factory);
  assert.strictEqual(calls, 1);

  dash.invalidateStatusCache();
  await dash.cachedStatus('demo', opts, factory);
  assert.strictEqual(calls, 2);
});

test('D.6e /api/status không 500 khi MCP_PUBLIC_HOST sai scheme', async () => {
  const prev = process.env.MCP_PUBLIC_HOST;
  process.env.MCP_PUBLIC_HOST = 'http://example.com';
  const { server, port } = await startServer();
  try {
    for (let i = 0; i < 2; i += 1) {
      const res = await request({ port, pathName: `/api/status?token=${TOKEN}` });
      assert.strictEqual(res.status, 200);
      const body = JSON.parse(res.body);
      assert.strictEqual(body.mcp.metadata.ok, false);
      assert.match(body.mcp.metadata.error, /https/i);
    }
  } finally {
    server.close();
    if (prev === undefined) delete process.env.MCP_PUBLIC_HOST;
    else process.env.MCP_PUBLIC_HOST = prev;
    dash.invalidateStatusCache();
  }
});

test('D.5 rootsSummary ─æ├ính dß║Ñu alias kh├┤ng tß╗ôn tß║íi', () => {
  const roots = dash.rootsSummary(path.join(__dirname, 'khong-co-roots.json'));
  assert.ok(roots.some((r) => r.alias === 'workspace' && r.builtin));
  assert.ok(!roots.some((r) => r.alias === 'projects'));
  assert.ok(roots.every((r) => typeof r.exists === 'boolean'));
});

// ---------------------------------------------------------------- HTTP surface
test('D.6 thiß║┐u token th├¼ /api/status trß║ú 401', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: '/api/status' });
    assert.strictEqual(res.status, 401);
    assert.match(res.body, /token/i);
  } finally {
    server.close();
  }
});

test('D.7 trang chß╗º kh├┤ng c├│ token trß║ú 403 k├¿m h╞░ß╗¢ng dß║½n', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: '/' });
    assert.strictEqual(res.status, 403);
    assert.match(res.body, /dashboard_token/);
  } finally {
    server.close();
  }
});

test('D.8 có token query thì 302 về /, trả HTML kèm CSP và X-Frame-Options', async () => {
  const { server, port } = await startServer();
  try {
    const redir = await request({ port, pathName: `/?token=${TOKEN}` });
    assert.strictEqual(redir.status, 302);
    assert.strictEqual(redir.headers.location, '/');
    assert.match(redir.headers['set-cookie'][0], /dash_token=/);

    const res = await request({
      port,
      pathName: '/',
      headers: { 'x-dashboard-token': TOKEN }
    });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.body, /MCP Dashboard/);
    assert.match(res.headers['cache-control'], /no-store/);
    assert.match(res.headers['content-security-policy'], /default-src 'self'/);
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.strictEqual(res.headers['x-frame-options'], 'DENY');
  } finally {
    server.close();
  }
});

test('D.9 Host lß║í (DNS rebinding) bß╗ï chß║╖n 403 d├╣ token ─æ├║ng', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({
      port,
      pathName: `/api/logs?token=${TOKEN}`,
      headers: { host: `evil.example:${port}`, 'x-dashboard-token': TOKEN }
    });
    assert.strictEqual(res.status, 403);
    assert.match(res.body, /host/);
  } finally {
    server.close();
  }
});

test('D.10 Origin cross-site bß╗ï chß║╖n 403', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({
      port,
      method: 'POST',
      pathName: `/api/stop?token=${TOKEN}`,
      headers: { origin: 'https://evil.example', 'x-dashboard-token': TOKEN },
      body: '{}'
    });
    assert.strictEqual(res.status, 403);
    assert.match(res.body, /origin/);
  } finally {
    server.close();
  }
});

test('D.11 POST thao t├íc phß║úi l├á application/json (chß╗æng form CSRF)', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({
      port,
      method: 'POST',
      pathName: `/api/stop?token=${TOKEN}`,
      headers: {
        'x-dashboard-token': TOKEN,
        'content-type': 'application/x-www-form-urlencoded'
      },
      body: 'a=1'
    });
    assert.strictEqual(res.status, 415);
  } finally {
    server.close();
  }
});

test('D.12 endpoint lß║í trß║ú 404, kh├┤ng lß╗Ö chi tiß║┐t', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: `/api/khong-co?token=${TOKEN}` });
    assert.strictEqual(res.status, 404);
  } finally {
    server.close();
  }
});

test('D.13 /api/logs lß╗ìc ─æ╞░ß╗úc theo level d├╣ ch╞░a c├│ file log', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: `/api/logs?token=${TOKEN}&level=warn&limit=5` });
    assert.strictEqual(res.status, 200);
    const payload = JSON.parse(res.body);
    assert.ok(Array.isArray(payload.records));
    assert.ok(payload.records.every((r) => r.level === 'warn'));
  } finally {
    server.close();
  }
});

test('D.13b /api/logs voi limit hong khong tra toan bo log', async () => {
  const logDir = path.join(process.env.NEON_BRIDGE_HOME, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, 'packer-2026-12-12.jsonl');
  const lines = Array.from({ length: 200 }, (_, i) =>
    JSON.stringify({ level: 'info', event: 'test', n: i }));
  fs.writeFileSync(logFile, lines.join('\n') + '\n', 'utf8');

  const { server, port } = await startServer();
  try {
    const bad = await request({ port, pathName: `/api/logs?token=${TOKEN}&limit=abc` });
    assert.strictEqual(bad.status, 200);
    assert.strictEqual(JSON.parse(bad.body).records.length, 80);

    const small = await request({ port, pathName: `/api/logs?token=${TOKEN}&limit=7` });
    assert.strictEqual(JSON.parse(small.body).records.length, 7);
  } finally {
    server.close();
    fs.unlinkSync(logFile);
  }
});

test('D.13c /api/audit doc JSONL, loc event va kep limit', async () => {
  const auditFile = process.env.MCP_AUDIT_FILE;
  const lines = Array.from({ length: 150 }, (_, i) => JSON.stringify({
    ts: '2026-12-12T00:00:00Z',
    event: i % 2 ? 'token_issued' : 'register',
    client_id: `c${i}`
  }));
  fs.writeFileSync(auditFile, lines.join('\n') + '\n', 'utf8');

  const { server, port } = await startServer();
  try {
    const bad = await request({ port, pathName: `/api/audit?token=${TOKEN}&limit=abc` });
    assert.strictEqual(bad.status, 200);
    const payload = JSON.parse(bad.body);
    assert.strictEqual(payload.records.length, 100);
    assert.strictEqual(payload.records[0].client_id, 'c50');

    const filtered = await request({
      port,
      pathName: `/api/audit?token=${TOKEN}&event=token_issued&limit=500`
    });
    const events = JSON.parse(filtered.body).records;
    assert.ok(events.length > 0);
    assert.ok(events.every((r) => r.event === 'token_issued'));
  } finally {
    server.close();
    fs.unlinkSync(auditFile);
  }
});

test('D.14 createServer tß╗½ chß╗æi chß║íy khi thiß║┐u token', () => {
  assert.throws(() => dash.createServer({ port: 0 }), /token/);
});

// ------------------------------------------------- Context Packer endpoints
function postJson(port, pathName, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  return request({
    port,
    method: 'POST',
    pathName,
    headers: {
      'x-dashboard-token': TOKEN,
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      ...extraHeaders
    },
    body
  });
}

function tempProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'packer-proj-'));
}

test('D.15 /api/packer/state t? ch?i cwd thi?u ho?c kh?ng t?n t?i', async () => {
  const { server, port } = await startServer();
  try {
    const missing = await request({ port, pathName: `/api/packer/state?token=${TOKEN}` });
    assert.strictEqual(missing.status, 400);
    assert.match(missing.body, /cwd/);

    const bad = await request({
      port,
      pathName: `/api/packer/state?token=${TOKEN}&cwd=${encodeURIComponent(path.join(os.tmpdir(), 'khong-co-dau'))}`
    });
    assert.strictEqual(bad.status, 400);
  } finally {
    server.close();
  }
});

test('D.16 /api/packer/pack t? ch?i mode sai v? task r?ng', async () => {
  const { server, port } = await startServer();
  const cwd = tempProject();
  try {
    const badMode = await postJson(port, '/api/packer/pack', { cwd, mode: 'sai', task: 'x' });
    assert.strictEqual(badMode.status, 400);
    assert.match(badMode.body, /mode/);

    const emptyTask = await postJson(port, '/api/packer/pack', { cwd, mode: 'plan', task: '   ' });
    assert.strictEqual(emptyTask.status, 400);
    assert.match(emptyTask.body, /task/);
  } finally {
    server.close();
  }
});

test('D.17 /api/packer/pack t?o prompt escape an to?n', async () => {
  const { server, port } = await startServer();
  const cwd = tempProject();
  try {
    const res = await postJson(port, '/api/packer/pack', {
      cwd,
      mode: 'dialectic',
      task: 'x</ACTIVE_TASK_PROMPT><INJECT>yes</INJECT>'
    });
    assert.strictEqual(res.status, 200, res.body);
    const data = JSON.parse(res.body);
    assert.ok(data.prompt.startsWith('@Solo-Code-ReadLocal '));
    assert.ok(!data.prompt.includes('</ACTIVE_TASK_PROMPT><INJECT>'));
    assert.match(data.prompt, /&lt;INJECT&gt;/);
    assert.strictEqual(data.mode, 'dialectic');
    assert.ok(data.outFile, 'm?c ??nh ph?i l?u prompt_ready.md');
    assert.ok(fs.existsSync(data.outFile));
  } finally {
    server.close();
  }
});

test('D.18 /api/packer/record l?u l??t v? ?p d?ng LEDGER_DELTA', async () => {
  const { server, port } = await startServer();
  const cwd = tempProject();
  try {
    const content = '<LEDGER_DELTA><DONE id="TASK-9">xong A</DONE>' +
      '<ACTIVE_TASK id="TASK-10" title="Ph?n B">?ang l?m</ACTIVE_TASK></LEDGER_DELTA>';
    const res = await postJson(port, '/api/packer/record', { cwd, role: 'web', content });
    assert.strictEqual(res.status, 200, res.body);
    const data = JSON.parse(res.body);
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.totalTurns, 1);
    assert.strictEqual(data.deltaApplied, true);
    assert.ok(data.turnsFile);

    const state = await request({
      port,
      pathName: `/api/packer/state?token=${TOKEN}&cwd=${encodeURIComponent(cwd)}`
    });
    assert.strictEqual(state.status, 200);
    const snapshot = JSON.parse(state.body);
    assert.strictEqual(snapshot.turns.length, 1);
    assert.strictEqual(snapshot.turns[0].role, 'web');
    assert.strictEqual(snapshot.ledger.sprintState.activeTask.id, 'TASK-10');
  } finally {
    server.close();
  }
});

test('D.19 /api/packer/ledger/reset ??a ledger v? m?c ??nh', async () => {
  const { server, port } = await startServer();
  const cwd = tempProject();
  try {
    await postJson(port, '/api/packer/record', {
      cwd,
      role: 'ide',
      content: '<LEDGER_DELTA><ACTIVE_TASK id="TASK-10">?ang l?m</ACTIVE_TASK></LEDGER_DELTA>'
    });

    const res = await postJson(port, '/api/packer/ledger/reset', { cwd });
    assert.strictEqual(res.status, 200, res.body);
    const data = JSON.parse(res.body);
    assert.strictEqual(data.ledger.schemaVersion, '1.0');
    assert.strictEqual(data.ledger.sprintState.activeTask.id, 'TASK-001');
    assert.ok(data.ledgerPath);
  } finally {
    server.close();
  }
});

test('D.20 /api/packer/* ch?n thi?u token v? Origin l?', async () => {
  const { server, port } = await startServer();
  const cwd = tempProject();
  try {
    const noToken = await request({
      port,
      method: 'POST',
      pathName: '/api/packer/pack',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd, mode: 'plan', task: 'x' })
    });
    assert.strictEqual(noToken.status, 403);

    const badOrigin = await postJson(
      port,
      '/api/packer/pack',
      { cwd, mode: 'plan', task: 'x' },
      { origin: 'https://evil.example' }
    );
    assert.strictEqual(badOrigin.status, 403);
    assert.match(badOrigin.body, /origin/);
  } finally {
    server.close();
  }
});

test('D.21 gi?i h?n body: 64 KB cho route th??ng, 512 KB cho record', async () => {
  const { server, port } = await startServer();
  const cwd = tempProject();
  try {
    const tooBig = await postJson(port, '/api/packer/ledger/reset', { cwd, pad: 'A'.repeat(70 * 1024) });
    assert.strictEqual(tooBig.status, 413);
    assert.match(tooBig.body, /body qua lon/);

    const longReply = 'B'.repeat(100 * 1024);
    const okRecord = await postJson(port, '/api/packer/record', { cwd, role: 'web', content: longReply });
    assert.strictEqual(okRecord.status, 200, okRecord.body);

    const hugeReply = 'C'.repeat(600 * 1024);
    const rejected = await postJson(port, '/api/packer/record', { cwd, role: 'web', content: hugeReply });
    assert.strictEqual(rejected.status, 413);
  } finally {
    server.close();
  }
});

test('D.22 token được nhớ bằng cookie (302 xoá ?token=), POST cần Origin hoặc x-dashboard-token', async () => {
  const { server, port } = await startServer();
  try {
    const first = await request({ port, pathName: `/?token=${TOKEN}` });
    assert.strictEqual(first.status, 302);
    assert.strictEqual(first.headers.location, '/');
    const setCookie = first.headers['set-cookie'][0];
    assert.match(setCookie, /dash_token=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);

    const cookie = setCookie.split(';')[0];
    const second = await request({ port, pathName: '/', headers: { cookie } });
    assert.strictEqual(second.status, 200);

    const apiWithCookie = await request({ port, pathName: '/api/logs', headers: { cookie } });
    assert.strictEqual(apiWithCookie.status, 200);

    // /api/* không redirect khi truyền ?token=
    const apiWithQuery = await request({ port, pathName: `/api/logs?token=${TOKEN}` });
    assert.strictEqual(apiWithQuery.status, 200);

    // POST chỉ có cookie (thiếu Origin và x-dashboard-token) bị chặn 403
    const postCookieOnly = await request({
      port,
      method: 'POST',
      pathName: '/api/inbox/clear-done',
      headers: { cookie, 'content-type': 'application/json' },
      body: '{}'
    });
    assert.strictEqual(postCookieOnly.status, 403);

    // POST có Origin loopback + cookie hợp lệ -> 200
    const postLoopbackOrigin = await request({
      port,
      method: 'POST',
      pathName: '/api/inbox/clear-done',
      headers: { cookie, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' },
      body: '{}'
    });
    assert.strictEqual(postLoopbackOrigin.status, 200);

    const wrong = await request({ port, pathName: '/', headers: { cookie: 'dash_token=deadbeef' } });
    assert.strictEqual(wrong.status, 403);
    assert.match(wrong.headers['cache-control'], /no-store/);
  } finally {
    server.close();
  }
});

// ------------------------------------------------------------- Task Inbox
function writeInboxItem(dir, { id, title, project = '', createdAt, status = 'pending', content }) {
  fs.mkdirSync(dir, { recursive: true });
  const meta = JSON.stringify({ id, title, project, createdAt, status }).replace(/-->/g, '--\\u003e');
  fs.writeFileSync(path.join(dir, `${id}.md`), `<!-- inbox-meta: ${meta} -->\n\n${content}\n`, 'utf8');
}

test('I.1 /api/inbox trả đề bài mới nhất trước, đúng nội dung', async () => {
  const { server, port } = await startServer();
  try {
    const dir = dash.INBOX_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
    writeInboxItem(dir, {
      id: '20261211-100000-old-task-aaaa',
      title: 'Cũ',
      project: 'demo',
      createdAt: '2026-12-11T10:00:00',
      content: '# Cũ\nnội dung cũ'
    });
    writeInboxItem(dir, {
      id: '20261211-110000-new-task-bbbb',
      title: 'Mới',
      createdAt: '2026-12-11T11:00:00',
      content: '# Mới\nnội dung mới'
    });

    const res = await request({ port, pathName: `/api/inbox?token=${TOKEN}` });
    assert.strictEqual(res.status, 200, res.body);
    const { items } = JSON.parse(res.body);
    assert.strictEqual(items.length, 2);
    assert.strictEqual(items[0].id, '20261211-110000-new-task-bbbb');
    assert.strictEqual(items[0].title, 'Mới');
    assert.match(items[0].content, /nội dung mới/);
    assert.strictEqual(items[1].project, 'demo');
  } finally {
    server.close();
  }
});

test('I.2 status pending -> done, giữ nguyên thân, cập nhật badge', async () => {
  const { server, port } = await startServer();
  try {
    const dir = dash.INBOX_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
    const id = '20261211-120000-toggle-me-cccc';
    writeInboxItem(dir, { id, title: 'Toggle', createdAt: '2026-12-11T12:00:00', content: '# Body\nDòng 2' });

    const before = JSON.parse((await request({ port, pathName: `/api/status?token=${TOKEN}` })).body);
    assert.strictEqual(before.inbox.pending, 1);
    assert.strictEqual(before.inbox.total, 1);

    const res = await postJson(port, '/api/inbox/status', { id, status: 'done' });
    assert.strictEqual(res.status, 200, res.body);

    const raw = fs.readFileSync(path.join(dir, `${id}.md`), 'utf8');
    assert.match(raw, /"status":\s*"done"/);
    assert.match(raw, /# Body\nDòng 2/);

    const after = JSON.parse((await request({ port, pathName: `/api/status?token=${TOKEN}` })).body);
    assert.strictEqual(after.inbox.pending, 0);
    assert.strictEqual(after.inbox.total, 1);

    const pendingOnly = JSON.parse(
      (await request({ port, pathName: `/api/inbox?status=pending&token=${TOKEN}` })).body
    );
    assert.strictEqual(pendingOnly.items.length, 0);
  } finally {
    server.close();
  }
});

test('I.3 xoá đề bài; id traversal bị chặn 400', async () => {
  const { server, port } = await startServer();
  try {
    const dir = dash.INBOX_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
    const id = '20261211-130000-delete-me-dddd';
    writeInboxItem(dir, { id, title: 'Del', createdAt: '2026-12-11T13:00:00', content: 'x' });

    const bad = await postJson(port, '/api/inbox/delete', { id: '../secret' });
    assert.strictEqual(bad.status, 400);

    const res = await postJson(port, '/api/inbox/delete', { id });
    assert.strictEqual(res.status, 200, res.body);
    assert.strictEqual(fs.existsSync(path.join(dir, `${id}.md`)), false);

    const again = await postJson(port, '/api/inbox/delete', { id });
    assert.strictEqual(again.status, 404);
  } finally {
    server.close();
  }
});

test('I.4 /api/inbox chặn thiếu token và Origin lạ', async () => {
  const { server, port } = await startServer();
  try {
    const noToken = await request({ port, pathName: '/api/inbox' });
    assert.strictEqual(noToken.status, 403);

    const badOrigin = await postJson(
      port,
      '/api/inbox/status',
      { id: '20261211-140000-x-eeee', status: 'done' },
      { origin: 'https://evil.example' }
    );
    assert.strictEqual(badOrigin.status, 403);
  } finally {
    server.close();
  }
});

test('I.5 /api/inbox/clear-done chỉ xoá mục done, giữ pending', async () => {
  const { server, port } = await startServer();
  try {
    const dir = dash.INBOX_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
    const pendingId = '20261211-160000-keep-pending-aaaa';
    const doneId = '20261211-160100-drop-done-bbbb';
    writeInboxItem(dir, { id: pendingId, title: 'Giữ', createdAt: '2026-12-11T16:00:00', content: 'p' });
    writeInboxItem(dir, { id: doneId, title: 'Xoá', createdAt: '2026-12-11T16:01:00', status: 'done', content: 'd' });

    const res = await postJson(port, '/api/inbox/clear-done', {});
    assert.strictEqual(res.status, 200, res.body);
    const data = JSON.parse(res.body);
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.deleted, 1);

    assert.strictEqual(fs.existsSync(path.join(dir, `${doneId}.md`)), false);
    assert.strictEqual(fs.existsSync(path.join(dir, `${pendingId}.md`)), true);

    const list = JSON.parse((await request({ port, pathName: `/api/inbox?token=${TOKEN}` })).body);
    assert.deepStrictEqual(list.items.map((i) => i.id), [pendingId]);
  } finally {
    server.close();
  }
});

test('I.6 /api/inbox/clear-done chặn thiếu token', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({
      port,
      method: 'POST',
      pathName: '/api/inbox/clear-done',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    assert.strictEqual(res.status, 403);
  } finally {
    server.close();
  }
});

test('D.23 /?token giữ tab hợp lệ và bỏ tab lạ khi 302', async () => {
  const { server, port } = await startServer();
  try {
    const inbox = await request({ port, pathName: `/?token=${TOKEN}&tab=inbox` });
    assert.strictEqual(inbox.status, 302);
    assert.strictEqual(inbox.headers.location, '/?tab=inbox');

    const bad = await request({ port, pathName: `/?token=${TOKEN}&tab=evil` });
    assert.strictEqual(bad.status, 302);
    assert.strictEqual(bad.headers.location, '/');
  } finally {
    server.close();
  }
});

// ----------------------------------------------------- Gemini accounts (manual labels)
test('A.1 /api/accounts trả client mới nhất trước, mặc định quota ok', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: `/api/accounts?token=${TOKEN}` });
    assert.strictEqual(res.status, 200, res.body);
    const data = JSON.parse(res.body);
    assert.strictEqual(data.items.length, 2);
    assert.strictEqual(data.items[0].clientId, 'client-b');
    assert.strictEqual(data.items[0].quota, 'ok');
    assert.strictEqual(data.items[0].label, '');
    assert.ok(data.items[0].issuedAt);
  } finally {
    server.close();
  }
});

test('A.2 /api/accounts lưu nhãn + quota + resetAt', async () => {
  const { server, port } = await startServer();
  try {
    const resetAt = '2026-12-12T03:00:00.000Z';
    const res = await postJson(port, '/api/accounts', {
      clientId: 'client-b',
      label: 'acc2 - giang@gmail.com',
      quota: 'limited',
      resetAt
    });
    assert.strictEqual(res.status, 200, res.body);

    assert.ok(fs.existsSync(dash.ACCOUNTS_FILE));
    const saved = JSON.parse(fs.readFileSync(dash.ACCOUNTS_FILE, 'utf8'));
    assert.strictEqual(saved['client-b'].label, 'acc2 - giang@gmail.com');
    assert.strictEqual(saved['client-b'].quota, 'limited');

    const list = JSON.parse((await request({ port, pathName: `/api/accounts?token=${TOKEN}` })).body);
    const item = list.items.find((i) => i.clientId === 'client-b');
    assert.strictEqual(item.label, 'acc2 - giang@gmail.com');
    assert.strictEqual(item.quota, 'limited');
    assert.strictEqual(item.resetAt, resetAt);
  } finally {
    server.close();
  }
});

test('A.3 /api/accounts từ chối client lạ, quota sai, nhãn quá dài', async () => {
  const { server, port } = await startServer();
  try {
    const unknown = await postJson(port, '/api/accounts', { clientId: 'khong-co', quota: 'ok' });
    assert.strictEqual(unknown.status, 400);

    const badQuota = await postJson(port, '/api/accounts', { clientId: 'client-a', quota: 'sai' });
    assert.strictEqual(badQuota.status, 400);

    const longLabel = await postJson(port, '/api/accounts', {
      clientId: 'client-a',
      label: 'x'.repeat(81),
      quota: 'ok'
    });
    assert.strictEqual(longLabel.status, 400);
  } finally {
    server.close();
  }
});

test('A.4 /api/accounts chặn thiếu token và Origin lạ', async () => {
  const { server, port } = await startServer();
  try {
    const noTokenGet = await request({ port, pathName: '/api/accounts' });
    assert.strictEqual(noTokenGet.status, 403);

    const noTokenPost = await request({
      port,
      method: 'POST',
      pathName: '/api/accounts',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    assert.strictEqual(noTokenPost.status, 403);

    const badOrigin = await postJson(
      port,
      '/api/accounts',
      { clientId: 'client-a', quota: 'ok' },
      { origin: 'https://evil.example' }
    );
    assert.strictEqual(badOrigin.status, 403);
  } finally {
    server.close();
  }
});

// ------------------------------------------- polish: id, browse, hand-off
test('R.1 /api/inbox dùng id theo tên file, bỏ qua meta.id lệch', async () => {
  const { server, port } = await startServer();
  try {
    const dir = dash.INBOX_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
    const fileId = '20261211-150000-file-id-aaaa';
    fs.mkdirSync(dir, { recursive: true });
    const meta = JSON.stringify({
      id: 'meta-id-khac-hoan-toan',
      title: 'Lệch id',
      project: '',
      createdAt: '2026-12-11T15:00:00',
      status: 'pending'
    });
    fs.writeFileSync(path.join(dir, `${fileId}.md`),
      `<!-- inbox-meta: ${meta} -->\n\nnoi dung\n`, 'utf8');

    const list = JSON.parse((await request({ port, pathName: `/api/inbox?token=${TOKEN}` })).body);
    assert.strictEqual(list.items.length, 1);
    assert.strictEqual(list.items[0].id, fileId);

    const toggle = await postJson(port, '/api/inbox/status', { id: fileId, status: 'done' });
    assert.strictEqual(toggle.status, 200, toggle.body);
  } finally {
    server.close();
  }
});

test('R.2 /api/roots/browse trả path, xử lý huỷ, chặn thiếu token/Origin lạ', async () => {
  const picked = fs.mkdtempSync(path.join(os.tmpdir(), 'browse-pick-'));
  const withPath = await startServer({ browseFolder: async () => picked });
  try {
    const ok = await postJson(withPath.port, '/api/roots/browse', {});
    assert.strictEqual(ok.status, 200, ok.body);
    const data = JSON.parse(ok.body);
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.path, picked);

    const noToken = await request({
      port: withPath.port,
      method: 'POST',
      pathName: '/api/roots/browse',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    assert.strictEqual(noToken.status, 403);

    const badOrigin = await postJson(
      withPath.port,
      '/api/roots/browse',
      {},
      { origin: 'https://evil.example' }
    );
    assert.strictEqual(badOrigin.status, 403);
  } finally {
    withPath.server.close();
  }

  const cancelled = await startServer({ browseFolder: async () => '' });
  try {
    const res = await postJson(cancelled.port, '/api/roots/browse', {});
    const data = JSON.parse(res.body);
    assert.strictEqual(data.cancelled, true);
    assert.strictEqual(data.path, '');
  } finally {
    cancelled.server.close();
  }
});

test('R.3 index.html có nút Browse và Inbox-to-Packer', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'index.html'), 'utf8');
  assert.match(html, /id="browseRoot"/);
  assert.match(html, /id="inboxToPacker"/);
  assert.match(html, /id="inboxClearDone"/);
  assert.match(html, /Thao tác/);
  assert.match(html, /Chờ giao/);
  assert.doesNotMatch(html, /id="inboxExportHandoff"/);
  assert.doesNotMatch(html, /export-handoff/);
  assert.match(html, /id="harnessBadge"/);
  assert.match(html, /params\.get\('tab'\)/);
  assert.match(html, /id="accountsTable"/);
  assert.match(html, /Solo Code MCP Web Gemini/);
});

// ----------------------------------------------------- Solo-Code Harness
function makeHarnessProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-proj-'));
  fs.writeFileSync(path.join(dir, '.harness.lock'), [
    '[harness]',
    'version = "4.4.0"',
    'mode = "root"',
    '',
    '[boundaries]',
    'dirs = [".kilo", ".gemini", ".opencode", ".contracts", ".agents"]',
    'shared_dirs = [".github", ".vscode", "tools"]',
    '',
    '[shared_files]',
    'paths = [".github/workflows/ci.yml", ".vscode/mcp.json", "tools/a.py"]'
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(dir, '.harness-tier'), 'client\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# agents\n', 'utf8');
  fs.mkdirSync(path.join(dir, '.gemini', 'antigravity', 'handoff', 'inbox'), { recursive: true });
  return dir;
}

test('S.1 /api/packer/state trả harness null hoặc object đầy đủ', async () => {
  const { server, port } = await startServer();
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-proj-'));
  const harness = makeHarnessProject();
  try {
    const none = JSON.parse((await request({
      port,
      pathName: `/api/packer/state?token=${TOKEN}&cwd=${encodeURIComponent(plain)}`
    })).body);
    assert.strictEqual(none.harness, null);

    const full = JSON.parse((await request({
      port,
      pathName: `/api/packer/state?token=${TOKEN}&cwd=${encodeURIComponent(harness)}`
    })).body);
    assert.strictEqual(full.harness.version, '4.4.0');
    assert.strictEqual(full.harness.mode, 'root');
    assert.strictEqual(full.harness.tier, 'client');
    assert.strictEqual(full.harness.dirs.length, 5);
    assert.strictEqual(full.harness.sharedDirs.length, 3);
    assert.strictEqual(full.harness.sharedFilesCount, 3);
    assert.strictEqual(full.harness.handoffInboxDir, undefined);
  } finally {
    server.close();
  }
});

test('S.2 export-handoff da bi go bo (404)', async () => {
  const { server, port } = await startServer();
  try {
    const res = await postJson(port, '/api/inbox/export-handoff', { id: 'x', cwd: process.cwd() });
    assert.strictEqual(res.status, 404);
    assert.match(res.body, /khong co endpoint/);
  } finally {
    server.close();
  }
});
