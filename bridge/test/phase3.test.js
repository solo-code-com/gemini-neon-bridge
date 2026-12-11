/**
 * Phase 3 regression tests — lõi DOM dùng chung (extension/shared/gemini-dom.js).
 *
 * Mục tiêu: chốt hành vi của cây quyết định chống hạ cấp để 3 nơi dùng lại
 * (extension content script, bridge QuotaTelemetryEngine, test) không lệch nhau.
 *
 * Chạy: node --test bridge/test/phase3.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const EXT_DIR = path.resolve(__dirname, '..', '..', 'extension');
const Dom = require(path.join(EXT_DIR, 'shared', 'gemini-dom.js'));

// 3.17 require QuotaTelemetryEngine -> logger; đừng ghi JSONL thật khi test.
process.env.NEON_LOG_FILE = '0';

test('3.1 chạy được ở Node (UMD-lite export) và ở content script', () => {
  assert.ok(Dom && typeof Dom === 'object');
  for (const key of ['MODEL_SELECTORS', 'classifyPreSend', 'classifyPostResponse', 'modeAlreadyMatched', 'thinkingItemRegex', 'isHighDemandText']) {
    assert.ok(Dom[key], `thieu ${key}`);
  }
});

test('3.2 modelSpec: ten la -> fallback neon', () => {
  assert.strictEqual(Dom.modelSpec('carbon').label, '4 Carbon');
  assert.strictEqual(Dom.modelSpec('khong-ton-tai').label, '4 Neon');
  assert.strictEqual(Dom.modelSpec(undefined).label, '4 Neon');
});

test('3.3 modeAlreadyMatched: đúng model + đúng mức tư duy', () => {
  assert.strictEqual(Dom.modeAlreadyMatched('neon', 'high', '4 Neon · Cao'), true);
  assert.strictEqual(Dom.modeAlreadyMatched('neon', 'high', '4 Neon · Thấp'), false);
  assert.strictEqual(Dom.modeAlreadyMatched('neon', 'low', '4 Neon Thấp'), true);
  assert.strictEqual(Dom.modeAlreadyMatched('carbon', 'medium', '4 Carbon Trung bình'), true);
  assert.strictEqual(Dom.modeAlreadyMatched('carbon', 'medium', '4 Neon Trung bình'), false);
});

test('3.4 classifyPreSend: hạ cấp model và mức tư duy', () => {
  assert.strictEqual(Dom.classifyPreSend('neon', 'high', '4 Neon · Cao'), null);

  const modelFlip = Dom.classifyPreSend('neon', 'high', '4 Hydrogen · Cao');
  assert.strictEqual(modelFlip.code, 'E_BRIDGE_203');
  assert.match(modelFlip.reason, /SILENT_DOWNGRADE/);

  const thinkingFlip = Dom.classifyPreSend('neon', 'high', '4 Neon · Thấp');
  assert.strictEqual(thinkingFlip.code, 'E_BRIDGE_203');
  assert.match(thinkingFlip.reason, /THINKING_DOWNGRADE/);

  // Hydrogen không bao giờ bị coi là "hạ cấp" từ chính nó.
  assert.strictEqual(Dom.classifyPreSend('hydrogen', 'low', '4 Hydrogen · Thấp'), null);
});

test('3.5 classifyPostResponse: tầng 1 — banner nhu cầu cao mới xuất hiện', () => {
  const r = Dom.classifyPostResponse(
    { modeText: '4 Neon · Cao', thoughtsCount: 3, footerText: '', highDemandCount: 1, highDemandText: 'Nhu cầu dùng Neon tăng cao' },
    { targetModel: 'neon', targetThinking: 'high', initHighDemandCount: 0 }
  );
  assert.strictEqual(r.downgraded, true);
  assert.match(r.reason, /HIGH_DEMAND_FALLBACK/);
});

test('3.6 classifyPostResponse: tầng 2 — nút mode bị đổi model', () => {
  const r = Dom.classifyPostResponse(
    { modeText: '4 Flash', thoughtsCount: 0, footerText: '', highDemandCount: 0, highDemandText: '' },
    { targetModel: 'neon', targetThinking: 'high', initHighDemandCount: 0 }
  );
  assert.strictEqual(r.downgraded, true);
  assert.match(r.reason, /POST_MODE_FLIP/);
});

test('3.7 classifyPostResponse: tầng 3 — footer ghi model khác', () => {
  const r = Dom.classifyPostResponse(
    { modeText: '4 Neon · Cao', thoughtsCount: 2, footerText: 'Câu trả lời này được tạo bằng một mô hình khác', highDemandCount: 0, highDemandText: '' },
    { targetModel: 'neon', targetThinking: 'high', initHighDemandCount: 0 }
  );
  assert.strictEqual(r.downgraded, true);
  assert.match(r.reason, /FOOTER_DOWNGRADE/);
});

test('3.8 classifyPostResponse: tầng 4 — hint từ RPC hook', () => {
  const r = Dom.classifyPostResponse(
    { modeText: '4 Neon · Cao', thoughtsCount: 2, footerText: '', highDemandCount: 0, highDemandText: '' },
    { targetModel: 'neon', targetThinking: 'high', initHighDemandCount: 0, rpcDowngradeHint: 'server selected fallback' }
  );
  assert.strictEqual(r.downgraded, true);
  assert.match(r.reason, /RPC_DOWNGRADE/);
});

test('3.9 classifyPostResponse: heuristic trả lời quá nhanh, strict vs warning', () => {
  const snapshot = { modeText: '4 Neon · Cao', thoughtsCount: 0, footerText: '', highDemandCount: 0, highDemandText: '' };
  const opts = { targetModel: 'neon', targetThinking: 'high', initHighDemandCount: 0, elapsedSec: 2, promptLen: 400, msgLen: 900 };

  const strict = Dom.classifyPostResponse(snapshot, opts);
  assert.strictEqual(strict.downgraded, true);
  assert.match(strict.reason, /NO_THINKING_FAST_FALLBACK/);

  const lenient = Dom.classifyPostResponse(snapshot, { ...opts, strictNeon: false });
  assert.strictEqual(lenient.downgraded, false);
  assert.match(lenient.warning, /without model-thoughts/);
});

test('3.10 classifyPostResponse: Hydrogen bỏ qua mọi kiểm tra', () => {
  const r = Dom.classifyPostResponse(
    { modeText: '4 Flash', thoughtsCount: 0, footerText: 'flash', highDemandCount: 5, highDemandText: 'high demand' },
    { targetModel: 'hydrogen', targetThinking: 'low', initHighDemandCount: 0, rpcDowngradeHint: 'x' }
  );
  assert.strictEqual(r.downgraded, false);
  assert.strictEqual(r.warning, null);
});

test('3.11 isHighDemandText: khớp banner thật, loại text rác/quá dài', () => {
  assert.strictEqual(Dom.isHighDemandText('Nhu cầu dùng 4 Neon tăng cao, hãy thử lại sau'), true);
  assert.strictEqual(Dom.isHighDemandText('generated by another model'), true);
  assert.strictEqual(Dom.isHighDemandText(''), false);
  assert.strictEqual(Dom.isHighDemandText('x'.repeat(400)), false);
  assert.strictEqual(Dom.isHighDemandText('Đoạn văn bình thường'), false);
});

test('3.12 pattern là chuỗi để dùng được trong page.evaluate', () => {
  assert.strictEqual(typeof Dom.HIGH_DEMAND_PATTERN, 'string');
  assert.strictEqual(typeof Dom.QUOTA_ALERT_PATTERN, 'string');
  assert.ok(new RegExp(Dom.HIGH_DEMAND_PATTERN, 'i').test('high demand for Neon'));
});

// ---------------------------------------------------------------- platform
const Platform = require('../modules/platform');

test('3.13 chromeCandidates: mỗi hệ điều hành trả đúng dạng đường dẫn', () => {
  const win = Platform.chromeCandidates('win32', { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' });
  assert.strictEqual(win.length, 3);
  assert.ok(win.every((p) => p.endsWith('chrome.exe')));

  const linux = Platform.chromeCandidates('linux', {});
  assert.ok(linux.includes('/usr/bin/google-chrome'));
  assert.ok(linux.every((p) => !p.endsWith('.exe')));

  const mac = Platform.chromeCandidates('darwin', { HOME: '/Users/a' });
  assert.ok(mac.some((p) => p.includes('Google Chrome.app/Contents/MacOS/Google Chrome')));
});

test('3.14 findChromeExecutable: dùng hàm exists được tiêm vào', () => {
  const fakeExists = (p) => p.includes('x86');
  const found = Platform.findChromeExecutable('win32', { LOCALAPPDATA: 'C:\\Local' }, fakeExists);
  assert.strictEqual(found, 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe');

  assert.strictEqual(Platform.findChromeExecutable('linux', {}, () => false), null);
});

test('3.15 clipboardCommand: escape đúng và có fallback null', () => {
  const win = Platform.clipboardCommand("O'Brien", 'win32');
  assert.strictEqual(win.command, 'powershell');
  assert.match(win.args[2], /Set-Clipboard -Value 'O''Brien'/);

  assert.strictEqual(Platform.clipboardCommand('x', 'darwin').command, 'pbcopy');
  assert.strictEqual(Platform.clipboardCommand('x', 'linux').command, 'wl-copy');
  assert.strictEqual(Platform.clipboardCommand('x', 'aix'), null);
});

test('3.16 lệnh kill/đếm tiến trình: đúng profile, không đụng profile khác', () => {
  const dir = "F:\\Project\\chat_gemini\\runtime_data\\browser_profile_1";
  const countWin = Platform.profileProcessCountCommand(dir, 'win32');
  assert.match(countWin, /Get-CimInstance Win32_Process/);
  assert.ok(countWin.includes('browser_profile_1'));

  const killWin = Platform.profileKillCommand(dir, 'win32');
  assert.match(killWin, /Stop-Process/);

  const killNix = Platform.profileKillCommand("/home/a/it's profile", 'linux');
  assert.ok(killNix.startsWith('pkill -f -- '));
  assert.ok(killNix.includes("it'\\''s profile"), 'phải escape nháy đơn cho shell');
});

test('3.17 bridge dùng chung lõi DOM, không còn bản sao selector', () => {
  const { QuotaTelemetryEngine, MODEL_SELECTORS } = require('../modules/QuotaTelemetryEngine');
  assert.strictEqual(MODEL_SELECTORS, Dom.MODEL_SELECTORS, 'phải cùng một object, không copy');
  assert.strictEqual(typeof QuotaTelemetryEngine.prototype.verifyPostResponseModel, 'function');
});

