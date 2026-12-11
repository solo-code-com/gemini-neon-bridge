/**
 * Phase 4 regression tests — structured logging + extension ID pinning.
 *
 * Chạy: node --test bridge/test/phase4.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const log = require('../modules/logger');

const MANIFEST = path.resolve(__dirname, '..', '..', 'extension', 'manifest.json');
const EXPECTED_EXTENSION_ID = 'iokkhpbdmpoijbfbkhlnjcomciagfdfo';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'neon-log-'));
}

function readLines(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue;
    const raw = fs.readFileSync(path.join(dir, name), 'utf8').trim();
    if (!raw) continue;
    for (const line of raw.split('\n')) out.push(JSON.parse(line));
  }
  return out;
}

test('4.1 info/event ghi JSONL hợp lệ, ts + level + msg', () => {
  const dir = tmpDir();
  log.configure({ dir, level: 'debug', console: false, file: true, keepDays: 14, resetPrune: true });

  log.info('xin chao', { model: 'neon' });
  log.event('ext.job.start', { jobId: 'abc123', nonce: 'deadbeefdeadbeef' });

  const records = readLines(dir);
  assert.strictEqual(records.length, 2);

  const [info, evt] = records;
  assert.strictEqual(info.level, 'info');
  assert.strictEqual(info.msg, 'xin chao');
  assert.strictEqual(info.data.model, 'neon');
  assert.ok(!Number.isNaN(Date.parse(info.ts)), 'ts phải là ISO date');

  assert.strictEqual(evt.event, 'ext.job.start');
  assert.strictEqual(evt.data.jobId, 'abc123');
  assert.strictEqual(evt.data.nonce, '***', 'nonce không được ghi nguyên văn');
});

test('4.2 level filter: info bị chặn khi level=error', () => {
  const dir = tmpDir();
  log.configure({ dir, level: 'error', console: false, file: true, resetPrune: true });

  log.info('khong duoc ghi');
  log.debug('cung khong');
  assert.strictEqual(readLines(dir).length, 0);

  log.error('loi that');
  const records = readLines(dir);
  assert.strictEqual(records.length, 1);
  assert.strictEqual(records[0].level, 'error');
});

test('4.3 console mirror giữ nguyên text, có thể tắt', () => {
  const dir = tmpDir();
  const calls = [];
  const original = console.log;
  console.log = (msg) => calls.push(String(msg));
  try {
    log.configure({ dir, level: 'info', console: true, file: false });
    log.info('dong 1');
    assert.deepStrictEqual(calls, ['dong 1']);

    log.configure({ dir, console: false, file: false });
    log.info('dong 2');
    assert.deepStrictEqual(calls, ['dong 1'], 'tắt console thì không in thêm');
  } finally {
    console.log = original;
  }
});

test('4.4 thư mục log không ghi được thì không ném lỗi', () => {
  const dir = tmpDir();
  const asFile = path.join(dir, 'not-a-dir');
  fs.writeFileSync(asFile, 'x');
  log.configure({ dir: path.join(asFile, 'logs'), level: 'info', console: false, file: true });

  assert.doesNotThrow(() => log.info('van phai song'));
});

test('4.5 prune xoá file cũ hơn keepDays, giữ file mới', () => {
  const dir = tmpDir();
  const old = path.join(dir, 'bridge-2020-01-01.jsonl');
  const fresh = path.join(dir, 'bridge-2999-01-01.jsonl');
  fs.writeFileSync(old, '{}\n');
  fs.writeFileSync(fresh, '{}\n');
  const past = new Date('2020-01-02T00:00:00Z');
  fs.utimesSync(old, past, past);

  log.configure({ dir, level: 'info', console: false, file: true, keepDays: 14, resetPrune: true });
  log.info('kich hoat prune');

  assert.strictEqual(fs.existsSync(old), false, 'file cũ phải bị xoá');
  assert.strictEqual(fs.existsSync(fresh), true, 'file mới phải còn');
});

// ---------------------------------------------------------- extension ID
function extensionIdFromKey(base64Key) {
  const der = Buffer.from(base64Key, 'base64');
  const sha = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  return sha.replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

test('4.6 manifest có key và ID suy ra đúng ID đã ghim', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  assert.ok(manifest.key, 'manifest phải có key để ID không đổi giữa các máy');
  const id = extensionIdFromKey(manifest.key);
  assert.match(id, /^[a-p]{32}$/);
  assert.strictEqual(id, EXPECTED_EXTENSION_ID);
  assert.strictEqual(manifest.version, '1.0.1');
});

test('4.7 key là RSA 2048-bit hợp lệ', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const keyObject = crypto.createPublicKey({
    key: Buffer.from(manifest.key, 'base64'),
    format: 'der',
    type: 'spki'
  });
  assert.strictEqual(keyObject.asymmetricKeyType, 'rsa');
  assert.strictEqual(keyObject.asymmetricKeyDetails.modulusLength, 2048);
});
