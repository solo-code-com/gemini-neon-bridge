const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_ROOT } = require('./paths');

const TURNS_DIR = path.join(DATA_ROOT, 'runtime', 'turns');
const MAX_STORED_TURNS = 6;
const MAX_STORED_CHARS = 12000;
const RECENT_FULL_TURNS = 2;
const OLDER_TURN_CAP = 3500;

function makeProjectTurnsFile(projectDir) {
  const abs = path.resolve(projectDir || process.cwd());
  const base = (path.basename(abs) || 'root').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
  const hash = crypto.createHash('sha1').update(abs.toLowerCase()).digest('hex').slice(0, 8);
  return path.join(TURNS_DIR, `${base}_${hash}.json`);
}

class ContextHandoffSerializer {
  constructor(turnsFile = null, projectDir = process.cwd()) {
    this.projectDir = path.resolve(projectDir || process.cwd());
    this.turnsFile = turnsFile || makeProjectTurnsFile(this.projectDir);
  }

  loadTurns() {
    try {
      if (fs.existsSync(this.turnsFile)) {
        return JSON.parse(fs.readFileSync(this.turnsFile, 'utf8'));
      }
    } catch (_) {}
    return [];
  }

  saveTurns(turns) {
    try {
      fs.mkdirSync(path.dirname(this.turnsFile), { recursive: true });
      fs.writeFileSync(this.turnsFile, JSON.stringify(turns.slice(-MAX_STORED_TURNS), null, 2), 'utf8');
    } catch (_) {}
  }

  recordTurn(role, content) {
    const turns = this.loadTurns();
    const sanitized = (content || '').trim();
    const digest = sanitized.length > MAX_STORED_CHARS
      ? `${sanitized.slice(0, MAX_STORED_CHARS)}\n... [truncated at ${MAX_STORED_CHARS} chars]`
      : sanitized;
    const last = turns[turns.length - 1];
    if (last && last.role === role && last.content === digest) {
      return;
    }
    turns.push({ role, content: digest, timestamp: new Date().toISOString() });
    this.saveTurns(turns);
  }

  createHandoffBootstrapPayload({ fromProfile, toProfile, ledgerEngine, currentPrompt, modelLabel = 'Gemini 4 Neon' }) {
    const turns = this.loadTurns();
    const { xml: ledgerXml } = ledgerEngine.compactLedger(ledgerEngine.loadLedger());

    let digestXml = '';
    turns.forEach((t, idx) => {
      const relIdx = idx - turns.length;
      const isRecent = idx >= turns.length - RECENT_FULL_TURNS;
      const raw = t.content || '';
      const body = (!isRecent && raw.length > OLDER_TURN_CAP)
        ? `${raw.slice(0, OLDER_TURN_CAP)}\n... [older turn shortened]`
        : raw;
      digestXml += `    <TURN index="${relIdx}" role="${t.role}">${body}</TURN>\n`;
    });

    return `<NEON_SYSTEM_HANDOFF version="1.0" reason="ACCOUNT_QUOTA_OR_DOWNGRADE_ROTATION" from_profile="${fromProfile}" to_profile="${toProfile}" project="${path.basename(this.projectDir)}">
  <INSTRUCTION>
    You are ${modelLabel} taking over an active review/dialectic session for project "${path.basename(this.projectDir)}" after the previous account hit quota or a silent model downgrade.
    Read <PROJECT_STATE_LEDGER> and <RECENT_SESSION_DIGEST> carefully.
    If @Solo-Code-MCP is attached, inspect the real source files directly before replying to <ACTIVE_TASK_PROMPT>.
  </INSTRUCTION>
  <PROJECT_STATE_LEDGER>
${ledgerXml}
  </PROJECT_STATE_LEDGER>
  <RECENT_SESSION_DIGEST>
${digestXml || '    <TURN index="0" role="System">Fresh session initialized.</TURN>\n'}
  </RECENT_SESSION_DIGEST>
  <ACTIVE_TASK_PROMPT>
${currentPrompt}
  </ACTIVE_TASK_PROMPT>
</NEON_SYSTEM_HANDOFF>`;
  }
}

module.exports = { ContextHandoffSerializer, TURNS_DIR };
