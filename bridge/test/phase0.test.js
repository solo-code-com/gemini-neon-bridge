/**
 * Phase 0 regression tests — khoa cac hotfix da ap dung.
 * Chay: node --test bridge/test/
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Không ghi JSONL thật khi chạy test (tránh làm bẩn runtime_data/logs).
process.env.NEON_LOG_FILE = '0';

const { AccountPoolManager } = require('../modules/AccountPoolManager');
const { decideCorsHeaders, nonceMatches, MAX_LOCAL_BODY_BYTES } = require('../modules/ExtensionTransport');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'neon-p0-'));
}

test('0.1 E_BRIDGE_203 (nghi ngo ha cap) khong duoc phat cooldown 5 gio', () => {
  const dir = tmpDir();
  const pool = new AccountPoolManager(path.join(dir, 'pool_state.json'));

  pool.markSuspectDowngrade(1);
  pool.markSuspectDowngrade(1);
  assert.notStrictEqual(pool.getProfile(1).status, 'COOLDOWN', '2 lan nghi ngo chua duoc cooldown');

  pool.markSuspectDowngrade(1);
  const prof = pool.getProfile(1);
  assert.strictEqual(prof.status, 'COOLDOWN');
  const minutes = (new Date(prof.cooldownUntil) - Date.now()) / 60000;
  assert.ok(minutes > 14 && minutes <= 15.5, `cooldown phai ~15 phut, thuc te ${minutes.toFixed(1)}`);
});

test('0.1 markSuccess reset nghi ngo', () => {
  const dir = tmpDir();
  const pool = new AccountPoolManager(path.join(dir, 'pool_state.json'));
  pool.markSuspectDowngrade(1);
  pool.markSuspectDowngrade(1);
  pool.markSuccess(1, 'test@example.com');
  assert.strictEqual(pool.getProfile(1).suspectDowngrades, 0);
  assert.strictEqual(pool.getProfile(1).status, 'READY');
});

test('0.1 quota that (201/202) van cooldown 5 gio', () => {
  const dir = tmpDir();
  const pool = new AccountPoolManager(path.join(dir, 'pool_state.json'));
  pool.markCooldown(1, 305);
  const prof = pool.getProfile(1);
  assert.strictEqual(prof.status, 'COOLDOWN');
  const minutes = (new Date(prof.cooldownUntil) - Date.now()) / 60000;
  assert.ok(minutes > 300, `quota that phai ~305 phut, thuc te ${minutes.toFixed(1)}`);
});

test('0.2 cleanZombieLocks khong xoa lock khi bridge khac dang song', () => {
  const dir = tmpDir();
  const pool = new AccountPoolManager(path.join(dir, 'pool_state.json'));

  fs.writeFileSync(path.join(dir, '.bridge_pid.lock'), JSON.stringify({ pid: process.pid }), 'utf8');
  fs.writeFileSync(path.join(dir, 'SingletonLock'), 'x', 'utf8');

  pool.cleanZombieLocks(dir);

  assert.ok(fs.existsSync(path.join(dir, 'SingletonLock')), 'SingletonLock KHONG duoc xoa khi owner con song');
  assert.ok(fs.existsSync(path.join(dir, '.bridge_pid.lock')), 'pid lock cua owner con song phai duoc giu');
});

test('0.2 cleanZombieLocks don lock mo coi khi khong con ai dung', () => {
  const dir = tmpDir();
  const pool = new AccountPoolManager(path.join(dir, 'pool_state.json'));

  // PID khong ton tai -> lock mo coi.
  fs.writeFileSync(path.join(dir, '.bridge_pid.lock'), JSON.stringify({ pid: 0x7ffffff0 }), 'utf8');
  fs.writeFileSync(path.join(dir, 'SingletonLock'), 'x', 'utf8');

  pool.cleanZombieLocks(dir);

  assert.strictEqual(fs.existsSync(path.join(dir, 'SingletonLock')), false, 'lock mo coi phai bi don');
  assert.strictEqual(fs.existsSync(path.join(dir, '.bridge_pid.lock')), false);
});

test('0.6 CORS: chi cho origin cua extension', () => {
  const ext = decideCorsHeaders('chrome-extension://abcdefghijklmnop');
  assert.strictEqual(ext.allowed, true);
  assert.strictEqual(ext.reject, false);
  assert.strictEqual(ext.headers['Access-Control-Allow-Origin'], 'chrome-extension://abcdefghijklmnop');

  // Trang web that (ke ca gemini.google.com) khong duoc ACAO va bi reject.
  for (const origin of ['https://gemini.google.com', 'https://evil.example', 'http://127.0.0.1:3000']) {
    const d = decideCorsHeaders(origin);
    assert.strictEqual(d.allowed, false, `${origin} khong duoc allow`);
    assert.strictEqual(d.reject, true, `${origin} phai bi reject`);
    assert.strictEqual(d.headers['Access-Control-Allow-Origin'], undefined);
  }

  // Khong co Origin (curl / vai GET cua extension) -> khong reject, nhung cung khong cap ACAO.
  const none = decideCorsHeaders(undefined);
  assert.strictEqual(none.allowed, false);
  assert.strictEqual(none.reject, false);
  assert.strictEqual(none.headers['Access-Control-Allow-Origin'], undefined);
});

test('0.6 tran body 1MB duoc khai bao va ap dung', () => {
  assert.strictEqual(MAX_LOCAL_BODY_BYTES, 1_000_000);
});
