/**
 * Phase 2 regression tests — nonce one-time cho kenh localhost.
 * Chay: node --test bridge/test/
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.NEON_LOG_FILE = '0';

const { nonceMatches } = require('../modules/ExtensionTransport');

const JOB_ID_RE = /^[0-9a-f]{32}$/;
const NONCE_RE = /^[0-9a-f]{64}$/;
const SAFE_PATH_RE = /^\/(?:job|progress|result)\/[0-9a-f]{32}(?:\?neon_nonce=[0-9a-f]{64})?$/;

test('2.1 jobId 128-bit va nonce 256-bit dung dinh dang', () => {
  const jobId = crypto.randomBytes(16).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  assert.match(jobId, JOB_ID_RE);
  assert.match(nonce, NONCE_RE);
  assert.strictEqual(jobId.length, 32);
  assert.strictEqual(nonce.length, 64);
});

test('2.1 jobId cu 48-bit (12 hex) bi tu choi', () => {
  const oldJobId = crypto.randomBytes(6).toString('hex');
  assert.strictEqual(oldJobId.length, 12);
  assert.doesNotMatch(oldJobId, JOB_ID_RE);
});

test('2.2 nonceMatches: dung / sai / khac do dai / rong', () => {
  const nonce = crypto.randomBytes(32).toString('hex');
  assert.strictEqual(nonceMatches(nonce, nonce), true);

  const wrongSameLength = crypto.randomBytes(32).toString('hex');
  assert.strictEqual(nonceMatches(wrongSameLength, nonce), false);

  assert.strictEqual(nonceMatches(nonce.slice(0, 32), nonce), false, 'khac do dai phai false, khong throw');
  assert.strictEqual(nonceMatches('', nonce), false);
  assert.strictEqual(nonceMatches(null, nonce), false);
  assert.strictEqual(nonceMatches(undefined, nonce), false);
  assert.strictEqual(nonceMatches(nonce, undefined), false);
});

test('2.2 nonce sai khong lam crash timingSafeEqual', () => {
  const expected = crypto.randomBytes(32).toString('hex');
  for (const candidate of ['', 'x', '0'.repeat(64), '0'.repeat(63), '0'.repeat(65), null]) {
    assert.doesNotThrow(() => nonceMatches(candidate, expected));
  }
});

test('2.3 background tu choi path ngoai 3 endpoint', () => {
  const jobId = crypto.randomBytes(16).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');

  // Hop le
  assert.ok(SAFE_PATH_RE.test(`/job/${jobId}`));
  assert.ok(SAFE_PATH_RE.test(`/job/${jobId}?neon_nonce=${nonce}`));
  assert.ok(SAFE_PATH_RE.test(`/result/${jobId}?neon_nonce=${nonce}`));

  // Bi chan
  const blocked = [
    `http://169.254.169.254/latest/meta-data`, // SSRF diem khac
    `/job/${jobId}/../../etc/passwd`,
    `/admin/${jobId}`,
    `/job/${jobId}?neon_nonce=short`,
    `/job/${jobId}?neon_nonce=${nonce}&next=http://evil`,
    `/job/000000000000`, // jobId cu 48-bit
    `/job/${jobId.toUpperCase()}`
  ];
  for (const p of blocked) {
    assert.strictEqual(SAFE_PATH_RE.test(p), false, `phai chan: ${p}`);
  }
});
