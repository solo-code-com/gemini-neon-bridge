#!/usr/bin/env node
/**
 * pack-prompt — đóng gói ngữ cảnh thủ công cho Gemini Web.
 *
 *   pack   --mode plan|dialectic --cwd <dir> --task "<đề bài>" [--clip] [--out <path>]
 *   record --role web|ide (--file <path>|--from-clip) --cwd <dir>
 *   ledger --show|--reset --cwd <dir>
 *
 * Không gọi mạng, không điều khiển trình duyệt. Người dùng tự copy/paste.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { DATA_ROOT } = require('./modules/paths');
const { applyEnvLocal } = require('./modules/envLocal');

// CLI doc cung file .env.local voi dashboard/MCP (process.env van thang file).
applyEnvLocal();

const { PromptPacker } = require('./modules/PromptPacker');
const { LivingLedgerEngine } = require('./modules/LivingLedgerEngine');

const HELP = `pack-prompt — manual context packer cho Gemini Web

  pack   --mode plan|dialectic --cwd <dir> --task "<de bai>" [--clip] [--out <path>] [--force]
  record --role web|ide (--file <path> | --from-clip) --cwd <dir>
  ledger --show | --reset --cwd <dir>

Vi du:
  node context-packer/pack-prompt.js pack --mode plan --cwd . --task "Ra soat kien truc" --clip
  node context-packer/pack-prompt.js record --role web --from-clip --cwd .
  node context-packer/pack-prompt.js ledger --show --cwd .

Ghi chu: --out ghi de can --force; --mode sai bi tu choi; --clip loi chi canh bao.
`;

function parseArgs(argv) {
  const out = { _: [] };
  const flags = new Set(['clip', 'from-clip', 'show', 'reset', 'help', 'force']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (flags.has(key)) {
      out[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`thieu gia tri cho --${key}`);
    }
    out[key] = value;
    i += 1;
  }
  return out;
}

// ---------------------------------------------------------------- clipboard
function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function tempFile(name) {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  return path.join(DATA_ROOT, name);
}

function copyToClipboard(text) {
  if (process.platform === 'win32') {
    const file = tempFile('clipboard_out.tmp');
    fs.writeFileSync(file, text, 'utf8');
    try {
      const res = spawnSync(
        'powershell',
        [
          '-STA',
          '-NoProfile',
          '-Command',
          `Set-Clipboard -Value ([IO.File]::ReadAllText(${psQuote(file)}))`
        ],
        { encoding: 'utf8', timeout: 15000 }
      );
      if (res.status !== 0) {
        throw new Error((res.stderr || 'Set-Clipboard that bai').trim());
      }
      return true;
    } finally {
      try { fs.unlinkSync(file); } catch (_) { /* bo qua */ }
    }
  }

  const tool = process.platform === 'darwin' ? 'pbcopy' : 'xclip';
  const args = process.platform === 'darwin' ? [] : ['-selection', 'clipboard'];
  const res = spawnSync(tool, args, { input: text, encoding: 'utf8', timeout: 15000 });
  if (res.status !== 0) throw new Error(`khong copy duoc bang ${tool}`);
  return true;
}

function readClipboard() {
  if (process.platform === 'win32') {
    const file = tempFile('clipboard_in.tmp');
    try {
      const res = spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `[IO.File]::WriteAllText(${psQuote(file)}, (Get-Clipboard -Raw), (New-Object Text.UTF8Encoding($false)))`
        ],
        { encoding: 'utf8', timeout: 15000 }
      );
      if (res.status !== 0) {
        throw new Error((res.stderr || 'Get-Clipboard that bai').trim());
      }
      return fs.readFileSync(file, 'utf8');
    } finally {
      try { fs.unlinkSync(file); } catch (_) { /* bo qua */ }
    }
  }

  const tool = process.platform === 'darwin' ? 'pbpaste' : 'xclip';
  const args = process.platform === 'darwin' ? [] : ['-selection', 'clipboard', '-o'];
  const res = spawnSync(tool, args, { encoding: 'utf8', timeout: 15000 });
  if (res.status !== 0) throw new Error(`khong doc duoc clipboard bang ${tool}`);
  return String(res.stdout || '');
}

// ------------------------------------------------------------------ commands
function cmdPack(args) {
  const cwd = path.resolve(args.cwd || process.cwd());
  const engine = new LivingLedgerEngine(args.ledger || null, cwd);
  const packer = new PromptPacker({ projectDir: cwd, ledgerEngine: engine });

  const prompt = packer.buildPrompt({ mode: args.mode || 'plan', task: args.task });
  const outFile = args.out
    ? path.resolve(args.out)
    : path.join(DATA_ROOT, 'prompt_ready.md');

  if (args.out && fs.existsSync(outFile) && !args.force) {
    throw new Error(`${outFile} da ton tai; them --force de ghi de`);
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, prompt, 'utf8');
  console.log(`Da tao: ${outFile}`);
  console.log(`Do dai: ${prompt.length} ky tu | mode=${args.mode || 'plan'} | cwd=${cwd}`);

  let clipped = false;
  if (args.clip) {
    // Clipboard co the bi Group Policy / thieu xclip chan: chi canh bao, khong
    // duoc lam hong ca lenh sau khi file da ghi xong.
    try {
      clipped = copyToClipboard(prompt);
    } catch (err) {
      console.error(`[CANH BAO] --clip that bai: ${err.message}`);
    }
  }

  console.log(
    clipped
      ? 'Da copy vao clipboard — dan (Ctrl+V) vao Gemini Web.'
      : 'Chua copy. Them --clip neu can.'
  );
  return 0;
}

function cmdRecord(args) {
  const role = args.role;
  if (!['web', 'ide'].includes(role)) {
    throw new Error('--role phai la web hoac ide');
  }
  if (!args.file && !args['from-clip']) {
    throw new Error('can --file <path> hoac --from-clip');
  }

  const content = args.file
    ? fs.readFileSync(path.resolve(args.file), 'utf8')
    : readClipboard();
  if (!String(content).trim()) throw new Error('noi dung rong');

  const cwd = path.resolve(args.cwd || process.cwd());
  const engine = new LivingLedgerEngine(args.ledger || null, cwd);
  const packer = new PromptPacker({ projectDir: cwd, ledgerEngine: engine });

  const total = packer.recordTurn(role, content);

  let deltaApplied = false;
  try {
    deltaApplied = engine.applyLedgerDeltaFromResponse(content);
  } catch (err) {
    console.error(`[CANH BAO] ledger: ${err.message}`);
  }

  if (!deltaApplied) {
    try {
      engine.saveLedger(engine.loadLedger());
    } catch (err) {
      // Turn da luu, chi ledger loi: bao ro va van tra 0.
      console.error(`[CANH BAO] khong ghi duoc ledger: ${err.message}`);
      console.log(`Da luu luot ${role} (tong ${total} luot): ${packer.turnsFile}`);
      return 0;
    }
  }

  console.log(`Da luu luot ${role} (tong ${total} luot): ${packer.turnsFile}`);
  console.log(deltaApplied ? 'Ledger: da ap dung <LEDGER_DELTA> trong phan hoi.' : 'Ledger: chi cap nhat thoi diem.');
  return 0;
}

function cmdLedger(args) {
  const cwd = path.resolve(args.cwd || process.cwd());
  const engine = new LivingLedgerEngine(args.ledger || null, cwd);

  if (args.reset) {
    engine.saveLedger(engine.getDefaultLedger());
    console.log(`Da dat lai ledger: ${engine.ledgerPath}`);
    return 0;
  }

  const ledger = engine.loadLedger();
  console.log(`File: ${engine.ledgerPath}`);
  console.log(JSON.stringify(ledger, null, 2));
  return 0;
}

function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];

  if (!command || args.help) {
    console.log(HELP);
    return command ? 0 : 1;
  }
  if (command === 'pack') return cmdPack(args);
  if (command === 'record') return cmdRecord(args);
  if (command === 'ledger') return cmdLedger(args);

  console.error(`Lenh khong hop le: ${command}\n`);
  console.log(HELP);
  return 1;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`[LOI] ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main, parseArgs, copyToClipboard, readClipboard };
