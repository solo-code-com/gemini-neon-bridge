/**
 * Tests cho dashboard local (không cần mạng, không spawn tiến trình).
 * Chạy: node --test test/dashboard.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');

const dash = require('../dashboard/server');

const TOKEN = 'test-token-0123456789';

function startServer() {
  return new Promise((resolve) => {
    const server = dash.createServer({ token: TOKEN, port: 0 });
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
test('D.1 isAllowedHost chỉ nhận loopback đúng port', () => {
  assert.strictEqual(dash.isAllowedHost('127.0.0.1:8099', 8099), true);
  assert.strictEqual(dash.isAllowedHost('localhost:8099', 8099), true);
  assert.strictEqual(dash.isAllowedHost('[::1]:8099', 8099), true);
  assert.strictEqual(dash.isAllowedHost('127.0.0.1:9999', 8099), false);
  assert.strictEqual(dash.isAllowedHost('evil.example:8099', 8099), false);
  assert.strictEqual(dash.isAllowedHost('', 8099), false);
});

test('D.2 tokenMatches so sánh hằng thời gian, sai độ dài = false', () => {
  assert.strictEqual(dash.tokenMatches(TOKEN, TOKEN), true);
  assert.strictEqual(dash.tokenMatches(TOKEN, TOKEN.slice(0, -1)), false);
  assert.strictEqual(dash.tokenMatches(TOKEN, 'x'.repeat(TOKEN.length)), false);
  assert.strictEqual(dash.tokenMatches(TOKEN, ''), false);
  assert.strictEqual(dash.tokenMatches('', ''), false);
});

test('D.3 tailLines lấy đúng N dòng cuối, bỏ dòng rỗng', () => {
  const text = 'a\n\nb\nc\n';
  assert.deepStrictEqual(dash.tailLines(text, 2), ['b', 'c']);
  assert.deepStrictEqual(dash.tailLines('', 5), []);
});

test('D.4 readEnvLocal đọc file .env.local của mcp-server nếu có', () => {
  const env = dash.readEnvLocal();
  assert.strictEqual(typeof env, 'object');
  // Không assert nội dung: máy nào cũng có thể chưa tạo file.
});

test('D.5 rootsSummary đánh dấu alias không tồn tại', () => {
  const roots = dash.rootsSummary(path.join(__dirname, 'khong-co-roots.json'));
  assert.ok(roots.some((r) => r.alias === 'workspace' && r.builtin));
  assert.ok(roots.every((r) => typeof r.exists === 'boolean'));
});

// ---------------------------------------------------------------- HTTP surface
test('D.6 thiếu token thì /api/status trả 401', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: '/api/status' });
    assert.strictEqual(res.status, 401);
    assert.match(res.body, /token/i);
  } finally {
    server.close();
  }
});

test('D.7 trang chủ không có token trả 403 kèm hướng dẫn', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: '/' });
    assert.strictEqual(res.status, 403);
    assert.match(res.body, /dashboard_token/);
  } finally {
    server.close();
  }
});

test('D.8 có token thì trang chủ trả HTML của dashboard', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: `/?token=${TOKEN}` });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.body, /MCP Dashboard/);
    assert.match(res.headers['cache-control'], /no-store/);
  } finally {
    server.close();
  }
});

test('D.9 Host lạ (DNS rebinding) bị chặn 403 dù token đúng', async () => {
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

test('D.10 Origin cross-site bị chặn 403', async () => {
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

test('D.11 POST thao tác phải là application/json (chống form CSRF)', async () => {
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

test('D.12 endpoint lạ trả 404, không lộ chi tiết', async () => {
  const { server, port } = await startServer();
  try {
    const res = await request({ port, pathName: `/api/khong-co?token=${TOKEN}` });
    assert.strictEqual(res.status, 404);
  } finally {
    server.close();
  }
});

test('D.13 /api/logs lọc được theo level dù chưa có file log', async () => {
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

test('D.14 createServer từ chối chạy khi thiếu token', () => {
  assert.throws(() => dash.createServer({ port: 0 }), /token/);
});
