#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { DATA_ROOT, EXTENSION_DIR } = require('./modules/paths');
const { AccountPoolManager } = require('./modules/AccountPoolManager');
const { QuotaTelemetryEngine } = require('./modules/QuotaTelemetryEngine');
const { BridgeOrchestrator } = require('./modules/BridgeOrchestrator');
const { findChromeExecutable, isExtensionInstalledInProfile } = require('./modules/ExtensionTransport');
const platform = require('./modules/platform');
const log = require('./modules/logger');

function parseArgs(argv) {
  const opts = {
    login: false, loginIndex: 1,
    checkAuth: false, checkAuthIndex: 1,
    installExtension: false, installExtIndex: 1,
    status: false, autoRotate: true, profile: null,
    continueChat: false, newChat: false, sticky: true,
    cwd: process.cwd(), chatUrl: '', raw: false, headed: false,
    model: 'neon', thinking: 'high', mode: 'planner',
    withMcp: true, strictNeon: true, openApp: false,
    transport: 'auto', prompt: '', promptFile: '',
    output: '', screenshot: '', timeout: 600,
    ledgerInit: false, ledgerStatus: false, help: false
  };

  const positional = [];
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--login') {
      opts.login = true;
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.loginIndex = parseInt(argv[++i], 10) || 1;
    } else if (arg === '--check-auth') {
      opts.checkAuth = true;
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.checkAuthIndex = parseInt(argv[++i], 10) || 1;
    } else if (arg === '--install-extension') {
      opts.installExtension = true;
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.installExtIndex = parseInt(argv[++i], 10) || 1;
    } else if (arg === '--status') { opts.status = true; }
    else if (arg === '--auto-rotate') { opts.autoRotate = true; }
    else if (arg === '--no-auto-rotate') { opts.autoRotate = false; }
    else if (arg === '--profile' && i + 1 < argv.length) { opts.profile = parseInt(argv[++i], 10) || 1; }
    else if (arg === '--continue' || arg === '-c') { opts.continueChat = true; }
    else if (arg === '--new') { opts.newChat = true; opts.continueChat = false; }
    else if (arg === '--sticky') { opts.sticky = true; }
    else if (arg === '--no-sticky') { opts.sticky = false; }
    else if (arg === '--cwd' && i + 1 < argv.length) { opts.cwd = argv[++i]; }
    else if (arg === '--chat-url' && i + 1 < argv.length) { opts.chatUrl = argv[++i]; opts.continueChat = true; }
    else if (arg === '--raw') { opts.raw = true; }
    else if (arg === '--headed') { opts.headed = true; }
    else if (arg === '--model' && i + 1 < argv.length) { opts.model = argv[++i].toLowerCase(); }
    else if (arg === '--thinking' && i + 1 < argv.length) { opts.thinking = argv[++i].toLowerCase(); }
    else if (arg === '--mode' && i + 1 < argv.length) { opts.mode = argv[++i].toLowerCase(); }
    else if (arg === '--with-mcp') { opts.withMcp = true; }
    else if (arg === '--no-mcp') { opts.withMcp = false; }
    else if (arg === '--strict-neon') { opts.strictNeon = true; }
    else if (arg === '--no-strict-neon') { opts.strictNeon = false; }
    else if (arg === '--open-app') { opts.openApp = true; }
    else if (arg === '--transport' && i + 1 < argv.length) { opts.transport = argv[++i].toLowerCase(); }
    else if (arg === '--prompt' && i + 1 < argv.length) { opts.prompt = argv[++i]; }
    else if (arg === '--prompt-file' && i + 1 < argv.length) { opts.promptFile = argv[++i]; }
    else if ((arg === '--output' || arg === '-o') && i + 1 < argv.length) { opts.output = argv[++i]; }
    else if (arg === '--screenshot' && i + 1 < argv.length && !argv[i + 1].startsWith('--')) { opts.screenshot = argv[++i]; }
    else if (arg === '--timeout' && i + 1 < argv.length) { opts.timeout = parseInt(argv[++i], 10) || 600; }
    else if (arg === '--ledger-init') { opts.ledgerInit = true; }
    else if (arg === '--ledger-status') { opts.ledgerStatus = true; }
    else if (arg === '--help' || arg === '-h') { opts.help = true; }
    else if (!arg.startsWith('--')) { positional.push(arg); }
  }

  if (!opts.prompt && opts.promptFile && fs.existsSync(opts.promptFile)) {
    opts.prompt = fs.readFileSync(opts.promptFile, 'utf8');
  }
  if (!opts.prompt && positional.length > 0) {
    opts.prompt = positional.join(' ');
  }
  return opts;
}

async function runLoginMode(profileIndex) {
  const pool = new AccountPoolManager();
  const prof = pool.getProfile(profileIndex);
  if (!prof) { console.error(`Profile ${profileIndex} not found`); process.exit(1); }
  fs.mkdirSync(prof.profileDir, { recursive: true });
  pool.cleanZombieLocks(prof.profileDir);
  const chromeExe = findChromeExecutable() || platform.chromeCandidates()[0];
  const launchCmd = `"${chromeExe}" --user-data-dir="${prof.profileDir}" https://gemini.google.com/app`;
  const copied = platform.copyToClipboard(launchCmd);
  console.log('='.repeat(72));
  console.log(`[NEON BRIDGE - LOGIN PROFILE ${profileIndex}]`);
  console.log(`Profile Dir : ${prof.profileDir}`);
  console.log(`Launch Cmd  : ${launchCmd}${copied ? ' (copied to clipboard)' : ''}`);
  console.log('1. Run the command above and sign in to Google Pro.');
  console.log('2. Close Chrome when done.');
  console.log(`3. Verify: node neon-bridge.js --check-auth ${profileIndex}`);
  console.log('='.repeat(72));
}

async function runInstallExtension(profileIndex) {
  const pool = new AccountPoolManager();
  const prof = pool.getProfile(profileIndex);
  if (!prof) { console.error(`Profile ${profileIndex} not found`); process.exit(1); }
  fs.mkdirSync(prof.profileDir, { recursive: true });
  const installed = isExtensionInstalledInProfile(prof.profileDir);
  const chromeExe = findChromeExecutable() || platform.chromeCandidates()[0];
  const cmd = `"${chromeExe}" --user-data-dir="${prof.profileDir}" "https://gemini.google.com/app"`;
  const copied = platform.copyToClipboard(EXTENSION_DIR);
  console.log('='.repeat(72));
  console.log(`[ZERO-CDP EXTENSION SETUP - PROFILE ${profileIndex}]`);
  console.log(`Status        : ${installed ? 'INSTALLED' : 'NOT INSTALLED'}`);
  console.log(`Extension Dir : ${EXTENSION_DIR}${copied ? ' (copied to clipboard)' : ''}`);
  console.log(`Launch Chrome : ${cmd}`);
  console.log('1. Open Chrome with the command above -> navigate to chrome://extensions');
  console.log('2. Enable Developer mode -> Load unpacked -> select the extension folder');
  console.log('3. Close Chrome. --with-mcp will now run 0% CDP via ExtensionTransport.');
  console.log('='.repeat(72));
}

async function runCheckAuth(profileIndex, targetModel = 'neon', targetThinking = 'high') {
  const pool = new AccountPoolManager();
  const prof = pool.getProfile(profileIndex);
  if (!prof) { console.error(`Profile ${profileIndex} not found`); process.exit(1); }
  let session = null;
  try {
    session = await pool.launchContext(profileIndex, true);
    const page = session.context.pages()[0] || await session.context.newPage();
    const telemetry = new QuotaTelemetryEngine();
    telemetry.attachNetworkWatcher(page);
    await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 40000 });
    await page.waitForTimeout(3000);
    const auth = await telemetry.checkAuth(page);
    let modeReport = null;
    if (auth.loggedIn) {
      pool.markConfigured(profileIndex, auth.account);
      try { modeReport = await telemetry.ensureModelMode(page, targetThinking, targetModel); } catch (e) { modeReport = { error: e.message }; }
    }
    await session.context.close();
    pool.releasePidLock(prof.profileDir);
    console.log(JSON.stringify({ profileIndex, profileName: prof.name, auth, modeReport }, null, 2));
  } catch (e) {
    if (session) try { await session.context.close(); } catch (_) {}
    pool.releasePidLock(prof.profileDir);
    console.error(JSON.stringify({ profileIndex, error: e.message }, null, 2));
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    console.log(`
GEMINI NEON BRIDGE - CLI USAGE:
  --status                    : Show account pool, cooldowns, ledger & sticky sessions
  --login [1|2|3]             : Open Chrome profile to sign in to Google Pro
  --install-extension [1|2|3] : Setup Zero-CDP Extension MV3 on target profile
  --check-auth [1|2|3]        : Verify login & model availability
  --model <neon|carbon|hydro> : Target Gemini Web model (default: neon)
  --thinking <high|med|low>   : Thinking level (default: high)
  --mode <planner|dialectic>  : Master Planner or Dual-Brain Dialectic mode
  --with-mcp / --no-mcp       : Attach @Solo-Code-MCP chip (default: --with-mcp)
  --transport <auto|extension|playwright> : Delivery transport (default: auto)
  --continue / --new          : Resume sticky session or start a fresh chat
  --cwd <path>                : Project directory for ledger & sticky session
  --prompt / --prompt-file    : Task text or file path
  --output, -o <path>         : Save response Markdown to file
  --timeout <seconds>         : Base timeout in seconds (default: 600)
`);
    process.exit(0);
  }

  const orchestrator = new BridgeOrchestrator(opts);
  if (opts.status) { orchestrator.printStatusDashboard(); process.exit(0); }
  if (opts.login) { await runLoginMode(opts.loginIndex); process.exit(0); }
  if (opts.installExtension) { await runInstallExtension(opts.installExtIndex); process.exit(0); }
  if (opts.checkAuth) { await runCheckAuth(opts.checkAuthIndex, opts.model, opts.thinking); process.exit(0); }

  if (opts.ledgerInit) {
    const cwdLedger = path.join(process.cwd(), 'state_ledger.json');
    if (!fs.existsSync(cwdLedger)) {
      orchestrator.ledgerEngine.saveLedger(orchestrator.ledgerEngine.getDefaultLedger());
      console.log(`Initialized state_ledger.json at: ${cwdLedger}`);
    } else {
      console.log(`state_ledger.json already exists at: ${cwdLedger}`);
    }
    process.exit(0);
  }

  if (opts.ledgerStatus) {
    const { tokenCount, xml } = orchestrator.ledgerEngine.compactLedger(orchestrator.ledgerEngine.loadLedger());
    console.log(`Ledger Path: ${orchestrator.ledgerEngine.ledgerPath}`);
    console.log(`Estimated Tokens: ${tokenCount} / 3,800 max`);
    console.log(xml.slice(0, 500));
    process.exit(0);
  }

  if (!opts.prompt) {
    console.error('ERROR: Missing --prompt or --prompt-file. Use --help for usage.');
    process.exit(1);
  }

  try {
    await orchestrator.run(opts);
    process.exit(0);
  } catch (err) {
    log.event('run.settled', { ok: false, errorCode: err.code || null });
    console.error(`[NEON BRIDGE FATAL ERROR]: ${err.message}`);
    process.exit(err.code === 'E_BRIDGE_204' ? 24 : 1);
  }
}

if (require.main === module) {
  main().catch((err) => { console.error('[UNCAUGHT EXCEPTION]:', err); process.exit(99); });
}

module.exports = { parseArgs };
