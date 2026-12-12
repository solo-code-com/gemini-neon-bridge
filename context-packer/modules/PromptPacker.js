/**
 * PromptPacker — đóng gói ngữ cảnh để người dùng dán thủ công vào Gemini Web.
 *
 * Không gọi mạng, không điều khiển trình duyệt, không xoay tài khoản.
 * Mọi prompt xuất ra bắt đầu bằng `@Solo-Code-ReadLocal ` để Gemini Web gắn connector
 * đọc mã nguồn (nếu người dùng đã cài).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync, execFile } = require('child_process');

const { DATA_ROOT } = require('./paths');
const { MENTION, makeProjectSlug } = require('./config');
const { detectHarness, formatHarnessXml } = require('./harnessDetector');

const TURNS_DIR = path.join(DATA_ROOT, 'turns');
const MAX_STORED_TURNS = 6;
const MAX_STORED_CHARS = 12000;
const RECENT_FULL_TURNS = 2;
const OLDER_TURN_CAP = 3500;
const MAX_TASK_CHARS = 20000;
const MAX_GIT_CHARS = 8000;

function capText(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}\n... [truncated at ${max} chars]` : value;
}

const MODE_DIRECTIVES = {
  plan:
    'Lập kế hoạch triển khai cho <ACTIVE_TASK_PROMPT> dựa trên ngữ cảnh bên dưới. ' +
    'Nêu thứ tự bước, rủi ro và tiêu chí kiểm chứng; chưa sửa code.',
  dialectic:
    'Phản biện và kiểm chứng <ACTIVE_TASK_PROMPT> dựa trên ngữ cảnh bên dưới. ' +
    'Chỉ ra chỗ sai/thiếu kèm file:line khi có thể; đừng tán thành máy móc.'
};

function makeProjectTurnsFile(projectDir) {
  return path.join(TURNS_DIR, `${makeProjectSlug(projectDir)}.json`);
}

function buildGitArgs(args) {
  // Không để .git/config của repo lạ chạy fsmonitor/ext-diff/pager.
  const base = [
    '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false',
    '-c', 'core.pager=cat', '--no-pager'
  ];
  if (args[0] === 'diff') {
    return [...base, 'diff', '--no-ext-diff', '--no-textconv', ...args.slice(1)];
  }
  return [...base, ...args];
}

function defaultGitRunner(cwd, args) {
  try {
    return execFileSync('git', buildGitArgs(args), {
      cwd,
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch (_) {
    return '';
  }
}

function defaultGitRunnerAsync(cwd, args) {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        buildGitArgs(args),
        { cwd, encoding: 'utf8', timeout: 10000, windowsHide: true },
        (err, stdout) => resolve(err ? '' : String(stdout || '').trim())
      );
    } catch (_) {
      resolve('');
    }
  });
}

function xmlEscape(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

class PromptPacker {
  constructor({ projectDir = process.cwd(), turnsFile = null, ledgerEngine = null, gitRunner = null, gitRunnerAsync = null } = {}) {
    this.projectDir = path.resolve(projectDir || process.cwd());
    this.turnsFile = turnsFile || makeProjectTurnsFile(this.projectDir);
    this.ledgerEngine = ledgerEngine;
    this.gitRunner = gitRunner || defaultGitRunner;
    this.gitRunnerAsync = gitRunnerAsync || defaultGitRunnerAsync;
  }

  loadTurns() {
    try {
      if (fs.existsSync(this.turnsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.turnsFile, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch (_) { /* file hỏng coi như rỗng */ }
    return [];
  }

  saveTurns(turns) {
    fs.mkdirSync(path.dirname(this.turnsFile), { recursive: true });
    const tmp = `${this.turnsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(turns.slice(-MAX_STORED_TURNS), null, 2), 'utf8');
    // Ghi xong file tam moi thay the: khong de lai JSON do dang khi crash.
    fs.renameSync(tmp, this.turnsFile);
  }

  recordTurn(role, content) {
    const cleanRole = String(role || '').trim().toLowerCase();
    if (!['web', 'ide'].includes(cleanRole)) {
      throw new Error(`role khong hop le: ${role} (dung web|ide)`);
    }
    const text = String(content ?? '').trim();
    if (!text) throw new Error('noi dung rong');

    const turns = this.loadTurns();
    const digest = text.length > MAX_STORED_CHARS
      ? `${text.slice(0, MAX_STORED_CHARS)}\n... [truncated at ${MAX_STORED_CHARS} chars]`
      : text;
    const last = turns[turns.length - 1];
    if (last && last.role === cleanRole && last.content === digest) return turns.length;

    turns.push({ role: cleanRole, content: digest, timestamp: new Date().toISOString() });
    this.saveTurns(turns);
    return turns.length;
  }

  gitStatusShort() {
    return this.gitRunner(this.projectDir, ['status', '--short']) || '(clean)';
  }

  gitDiffStat() {
    return this.gitRunner(this.projectDir, ['diff', '--stat']) || '(no changes)';
  }

  async gitStatusShortAsync() {
    return (await this.gitRunnerAsync(this.projectDir, ['status', '--short'])) || '(clean)';
  }

  async gitDiffStatAsync() {
    return (await this.gitRunnerAsync(this.projectDir, ['diff', '--stat'])) || '(no changes)';
  }

  recentTurnsXml() {
    const turns = this.loadTurns();
    if (!turns.length) return '';
    return turns
      .map((turn, idx) => {
        const isRecent = idx >= turns.length - RECENT_FULL_TURNS;
        const raw = String(turn.content || '');
        const body = (!isRecent && raw.length > OLDER_TURN_CAP)
          ? `${raw.slice(0, OLDER_TURN_CAP)}\n... [older turn shortened]`
          : raw;
        const rel = idx - turns.length;
        return `    <TURN index="${rel}" role="${xmlEscape(turn.role)}">${xmlEscape(body)}</TURN>`;
      })
      .join('\n');
  }

  ledgerXml() {
    if (!this.ledgerEngine) return '';
    const { xml } = this.ledgerEngine.compactLedger(this.ledgerEngine.loadLedger());
    return xml;
  }

  buildPrompt({ mode = 'plan', task = '' } = {}) {
    if (!Object.prototype.hasOwnProperty.call(MODE_DIRECTIVES, mode)) {
      throw new Error(`mode khong hop le: ${mode} (dung plan|dialectic)`);
    }
    const cleanMode = mode;
    const cleanTask = String(task || '').trim();
    if (!cleanTask) throw new Error('thieu --task');

    const ledger = this.ledgerXml();
    const turnsXml = this.recentTurnsXml();

    const blocks = [
      `<MODE>${cleanMode}</MODE>`,
      '',
      '<ACTIVE_TASK_PROMPT>',
      xmlEscape(capText(cleanTask, MAX_TASK_CHARS)),
      '</ACTIVE_TASK_PROMPT>',
      '',
      '<GIT_STATUS_SHORT>',
      xmlEscape(capText(this.gitStatusShort(), MAX_GIT_CHARS)),
      '</GIT_STATUS_SHORT>',
      '',
      '<GIT_DIFF_STAT>',
      xmlEscape(capText(this.gitDiffStat(), MAX_GIT_CHARS)),
      '</GIT_DIFF_STAT>'
    ];

    if (ledger) blocks.push('', ledger);
    const harness = detectHarness(this.projectDir);
    if (harness) blocks.push('', formatHarnessXml(harness));
    if (turnsXml) {
      blocks.push('', '<RECENT_SESSION_DIGEST>', turnsXml, '</RECENT_SESSION_DIGEST>');
    }

    return `${MENTION} ${MODE_DIRECTIVES[cleanMode]}\n\n${blocks.join('\n')}\n`;
  }
}

module.exports = {
  PromptPacker,
  MENTION,
  MODE_DIRECTIVES,
  TURNS_DIR,
  MAX_STORED_TURNS,
  makeProjectTurnsFile,
  buildGitArgs
};
