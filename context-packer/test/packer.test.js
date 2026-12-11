/**
 * Tests cho context-packer (0 dependency, không gọi mạng).
 * Chạy: node --test test/packer.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { PromptPacker, MENTION } = require('../modules/PromptPacker');
const { LivingLedgerEngine } = require('../modules/LivingLedgerEngine');

const CLI = path.resolve(__dirname, '..', 'pack-prompt.js');

function tmpDir(prefix = 'packer-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeProject() {
  const dir = tmpDir('proj-');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n', 'utf8');
  return dir;
}

function makePacker(projectDir, extra = {}) {
  const turnsFile = path.join(projectDir, 'turns.json');
  const ledger = new LivingLedgerEngine(path.join(projectDir, 'state_ledger.json'), projectDir);
  const packer = new PromptPacker({
    projectDir,
    turnsFile,
    ledgerEngine: ledger,
    gitRunner: () => '',
    ...extra
  });
  return { packer, ledger, turnsFile };
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ...env }
  });
}

// ------------------------------------------------------------- PromptPacker
test('P.1 prompt luôn mở đầu bằng "@LocalReadOnly " ở dòng đầu', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir);

  const prompt = packer.buildPrompt({ mode: 'plan', task: 'Ra soát kiến trúc' });

  assert.ok(prompt.startsWith(`${MENTION} `), 'phải có mention + dấu cách');
  assert.strictEqual(MENTION, '@LocalReadOnly');
  assert.ok(prompt.split('\n')[0].startsWith('@LocalReadOnly '));
});

test('P.2 prompt gom task, git status, git diff stat, ledger', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir, {
    gitRunner: (_cwd, args) => (args[0] === 'status' ? ' M src/app.js' : ' src/app.js | 3 +-')
  });

  const prompt = packer.buildPrompt({ mode: 'plan', task: 'Kiểm tra X' });

  assert.match(prompt, /<ACTIVE_TASK_PROMPT>\nKiểm tra X\n<\/ACTIVE_TASK_PROMPT>/);
  assert.match(prompt, /<GIT_STATUS_SHORT>\n M src\/app\.js\n<\/GIT_STATUS_SHORT>/);
  assert.match(prompt, /<GIT_DIFF_STAT>\n src\/app\.js \| 3 \+-\n<\/GIT_DIFF_STAT>/);
  assert.match(prompt, /<PROJECT_STATE_LEDGER/);
});

test('P.3 git rỗng thì ghi chú rõ ràng, không để trống', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir);

  const prompt = packer.buildPrompt({ mode: 'plan', task: 'T' });
  assert.match(prompt, /\(clean\)/);
  assert.match(prompt, /\(no changes\)/);
});

test('P.4 mode plan và dialectic có chỉ dẫn khác nhau', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir);

  const plan = packer.buildPrompt({ mode: 'plan', task: 'T' });
  const dialectic = packer.buildPrompt({ mode: 'dialectic', task: 'T' });

  assert.match(plan, /<MODE>plan<\/MODE>/);
  assert.match(plan, /Lập kế hoạch triển khai/);
  assert.match(dialectic, /<MODE>dialectic<\/MODE>/);
  assert.match(dialectic, /Phản biện và kiểm chứng/);
});

test('P.5 thiếu task thì báo lỗi', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir);
  assert.throws(() => packer.buildPrompt({ mode: 'plan', task: '   ' }), /thieu --task/);
});

test('P.6 chỉ 2 lượt gần nhất giữ nguyên, lượt cũ bị rút gọn', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir);

  packer.recordTurn('web', 'A'.repeat(5000));
  packer.recordTurn('ide', 'lượt hai');
  packer.recordTurn('web', 'lượt ba');

  const prompt = packer.buildPrompt({ mode: 'plan', task: 'T' });

  assert.match(prompt, /<RECENT_SESSION_DIGEST>/);
  assert.match(prompt, /\.\.\. \[older turn shortened\]/);
  assert.match(prompt, /lượt hai/);
  assert.match(prompt, /lượt ba/);
});

test('P.7 recordTurn chống trùng và từ chối role lạ', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir);

  packer.recordTurn('web', 'cùng nội dung');
  const first = packer.loadTurns().length;
  packer.recordTurn('web', 'cùng nội dung');
  assert.strictEqual(packer.loadTurns().length, first, 'không lưu trùng');

  assert.throws(() => packer.recordTurn('admin', 'x'), /role khong hop le/);
});

test('P.8 nội dung lượt được escape XML', () => {
  const dir = makeProject();
  const { packer } = makePacker(dir);

  packer.recordTurn('web', 'a < b & c > d');
  const prompt = packer.buildPrompt({ mode: 'plan', task: 'T' });

  assert.match(prompt, /a &lt; b &amp; c &gt; d/);
});

// --------------------------------------------------------- LivingLedgerEngine
test('L.1 ledger mặc định dùng @LocalReadOnly, không còn tên cũ', () => {
  const dir = makeProject();
  const engine = new LivingLedgerEngine(path.join(dir, 'state_ledger.json'), dir);

  const ledger = engine.getDefaultLedger();
  const text = JSON.stringify(ledger);

  assert.match(text, /@LocalReadOnly/);
  assert.doesNotMatch(text, /@Solo-Code-MCP/);
});

test('L.2 lưu/đọc ledger và xuất XML có PROJECT_STATE_LEDGER', () => {
  const dir = makeProject();
  const engine = new LivingLedgerEngine(path.join(dir, 'state_ledger.json'), dir);

  const ledger = engine.getDefaultLedger();
  ledger.sprintState.activeTask.title = 'Việc đang làm';
  engine.saveLedger(ledger);

  const loaded = engine.loadLedger();
  assert.strictEqual(loaded.sprintState.activeTask.title, 'Việc đang làm');

  const { xml, tokenCount } = engine.compactLedger(loaded);
  assert.match(xml, /<PROJECT_STATE_LEDGER/);
  assert.match(xml, /Việc đang làm/);
  assert.ok(tokenCount > 0);
});

test('L.3 applyLedgerDeltaFromResponse cập nhật DONE + ACTIVE_TASK', () => {
  const dir = makeProject();
  const engine = new LivingLedgerEngine(path.join(dir, 'state_ledger.json'), dir);

  const response = `<LEDGER_DELTA>
<DONE id="TASK-9">Đã xong phần A</DONE>
<ACTIVE_TASK id="TASK-10" title="Phần B">đang làm</ACTIVE_TASK>
</LEDGER_DELTA>`;

  assert.strictEqual(engine.applyLedgerDeltaFromResponse(response), true);
  const ledger = engine.loadLedger();
  assert.ok(ledger.sprintState.recentCompletedTasks.some((t) => t.id === 'TASK-9'));
  assert.strictEqual(ledger.sprintState.activeTask.id, 'TASK-10');
});

test('L.4 response không có LEDGER_DELTA thì trả false', () => {
  const dir = makeProject();
  const engine = new LivingLedgerEngine(path.join(dir, 'state_ledger.json'), dir);
  assert.strictEqual(engine.applyLedgerDeltaFromResponse('chỉ là văn bản'), false);
});

// ---------------------------------------------------------------------- CLI
test('C.1 pack tạo file bắt đầu bằng @LocalReadOnly và giữ tiếng Việt', () => {
  const home = tmpDir('home-');
  const dir = makeProject();

  const res = runCli(
    ['pack', '--mode', 'dialectic', '--cwd', dir, '--task', 'Rà soát kiến trúc, tìm lỗi'],
    { NEON_BRIDGE_HOME: home }
  );

  assert.strictEqual(res.status, 0, res.stderr);
  const file = path.join(home, 'prompt_ready.md');
  assert.ok(fs.existsSync(file), 'phải tạo runtime_data/prompt_ready.md');

  const content = fs.readFileSync(file, 'utf8');
  assert.ok(content.startsWith('@LocalReadOnly '));
  assert.match(content, /Rà soát kiến trúc, tìm lỗi/);
  assert.match(content, /<MODE>dialectic<\/MODE>/);
  assert.ok(!content.includes('\uFFFD'), 'không được có ký tự thay thế (lỗi font)');
});

test('C.2 pack --out ghi đúng đường dẫn chỉ định', () => {
  const home = tmpDir('home-');
  const dir = makeProject();
  const out = path.join(home, 'custom', 'prompt.md');

  const res = runCli(
    ['pack', '--cwd', dir, '--task', 'Task A', '--out', out],
    { NEON_BRIDGE_HOME: home }
  );

  assert.strictEqual(res.status, 0, res.stderr);
  assert.ok(fs.existsSync(out));
});

test('C.3 record --file lưu lượt và lượt đó xuất hiện trong prompt sau', () => {
  const home = tmpDir('home-');
  const dir = makeProject();
  const answer = path.join(dir, 'answer.md');
  fs.writeFileSync(answer, 'Phản hồi của Gemini', 'utf8');

  const rec = runCli(['record', '--role', 'web', '--file', answer, '--cwd', dir], {
    NEON_BRIDGE_HOME: home
  });
  assert.strictEqual(rec.status, 0, rec.stderr);
  assert.match(rec.stdout, /tong 1 luot/);

  const pack = runCli(['pack', '--cwd', dir, '--task', 'T'], { NEON_BRIDGE_HOME: home });
  assert.strictEqual(pack.status, 0, pack.stderr);
  const content = fs.readFileSync(path.join(home, 'prompt_ready.md'), 'utf8');
  assert.match(content, /Phản hồi của Gemini/);
});

test('C.4 record áp dụng LEDGER_DELTA trong phản hồi', () => {
  const home = tmpDir('home-');
  const dir = makeProject();
  const answer = path.join(dir, 'answer.md');
  fs.writeFileSync(
    answer,
    '<LEDGER_DELTA><DONE id="TASK-7">Xong</DONE></LEDGER_DELTA>',
    'utf8'
  );

  const rec = runCli(['record', '--role', 'web', '--file', answer, '--cwd', dir], {
    NEON_BRIDGE_HOME: home
  });
  assert.strictEqual(rec.status, 0, rec.stderr);
  assert.match(rec.stdout, /ap dung <LEDGER_DELTA>/);
});

test('C.5 ledger --show in JSON, --reset tạo ledger mặc định', () => {
  const home = tmpDir('home-');
  const dir = makeProject();

  const show = runCli(['ledger', '--show', '--cwd', dir], { NEON_BRIDGE_HOME: home });
  assert.strictEqual(show.status, 0, show.stderr);
  assert.match(show.stdout, /"schemaVersion": "1.0"/);

  const reset = runCli(['ledger', '--reset', '--cwd', dir], { NEON_BRIDGE_HOME: home });
  assert.strictEqual(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /Da dat lai ledger/);
});

test('C.6 lệnh sai trả mã lỗi kèm hướng dẫn', () => {
  const bad = runCli(['khong-ton-tai']);
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /Lenh khong hop le/);

  const noTask = runCli(['pack', '--cwd', makeProject()]);
  assert.strictEqual(noTask.status, 1);
  assert.match(noTask.stderr, /thieu --task/);
});

test('C.7 record thiếu nguồn nội dung thì báo lỗi', () => {
  const res = runCli(['record', '--role', 'web', '--cwd', makeProject()]);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /--file.*--from-clip|--from-clip/);
});
