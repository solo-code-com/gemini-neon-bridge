const log = require('./logger');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_ROOT } = require('./paths');

// Tên connector đọc mã nguồn, đổi qua MCP_MENTION nếu cần.
const MENTION = (process.env.MCP_MENTION || '@LocalReadOnly').trim();

function makeProjectSlug(projectDir) {
  const abs = path.resolve(projectDir || process.cwd());
  const base = (path.basename(abs) || 'root').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
  const hash = crypto.createHash('sha1').update(abs.toLowerCase()).digest('hex').slice(0, 8);
  return `${base}_${hash}`;
}

class LivingLedgerEngine {
  constructor(ledgerPath = null, projectDir = process.cwd()) {
    this.projectDir = path.resolve(projectDir || process.cwd());
    this.ledgerPath = ledgerPath || this.findDefaultLedgerPath(this.projectDir);
  }

  findDefaultLedgerPath(projectDir = process.cwd()) {
    const absDir = path.resolve(projectDir || process.cwd());
    const cwdLedger = path.join(absDir, 'state_ledger.json');
    if (fs.existsSync(cwdLedger)) return cwdLedger;
    const dotLedger = path.join(absDir, '.neon_project_state.json');
    if (fs.existsSync(dotLedger)) return dotLedger;

    const slug = makeProjectSlug(absDir);
    return path.join(DATA_ROOT, 'ledger', 'projects', `${slug}.json`);
  }

  getDefaultLedger() {
    const projName = path.basename(this.projectDir || process.cwd()) || 'Default Project';
    return {
      schemaVersion: '1.0',
      lastUpdatedUtc: new Date().toISOString(),
      environment: {
        projectName: projName,
        projectPath: this.projectDir,
        domainType: 'SOFTWARE_PROJECT',
        runtimeStack: {
          node: process.version,
          platform: process.platform
        },
        bannedOrDeprecatedApis: []
      },
      registryMap: {
        namespaceId: 'project_core',
        registeredIdentifiers: {},
        coreFileSignatures: []
      },
      sprintState: {
        currentSprintId: 'Sprint 1',
        sprintGoal: 'Architecture design & implementation',
        completedMilestonesDigest: [],
        recentCompletedTasks: [],
        activeTask: {
          id: 'TASK-001',
          title: 'Initial Setup',
          assignedSubagents: ['IDE Agent'],
          dependencies: [],
          currentBlockerOrContext: 'Active'
        },
        nextTasksQueue: []
      },
      invariantsAndPitfalls: {
        architecturalInvariants: [
          `${MENTION} (qua connector doc ma nguon) truoc khi lap ke hoach, de xac minh tren file that`,
          'All state transitions must be backed by compiler/test output'
        ],
        knownPitfalls: []
      }
    };
  }

  loadLedger() {
    try {
      if (fs.existsSync(this.ledgerPath)) {
        return JSON.parse(fs.readFileSync(this.ledgerPath, 'utf8'));
      }
    } catch (_) {}
    return this.getDefaultLedger();
  }

  saveLedger(ledgerObj) {
    try {
      fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
      ledgerObj.lastUpdatedUtc = new Date().toISOString();
      const tmp = `${this.ledgerPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(ledgerObj, null, 2), 'utf8');
      fs.renameSync(tmp, this.ledgerPath);
    } catch (e) {
      log.warn('[LivingLedgerEngine] Could not save state_ledger.json:', e.message);
    }
  }

  estimateTokens(str) {
    return Math.ceil(Buffer.byteLength(str, 'utf8') / 3.2);
  }

  compactLedger(ledger) {
    const cloned = JSON.parse(JSON.stringify(ledger));

    if (cloned.sprintState && cloned.sprintState.recentCompletedTasks && cloned.sprintState.recentCompletedTasks.length > 5) {
      const excess = cloned.sprintState.recentCompletedTasks.slice(0, cloned.sprintState.recentCompletedTasks.length - 5);
      cloned.sprintState.recentCompletedTasks = cloned.sprintState.recentCompletedTasks.slice(-5);
      if (!cloned.sprintState.completedMilestonesDigest) cloned.sprintState.completedMilestonesDigest = [];
      cloned.sprintState.completedMilestonesDigest.push(`Completed earlier: ${excess.map((t) => t.id || t.title).join(', ')}`);
    }

    const activeDeps = new Set(cloned.sprintState?.activeTask?.dependencies || []);
    if (cloned.registryMap && cloned.registryMap.coreFileSignatures) {
      cloned.registryMap.coreFileSignatures = cloned.registryMap.coreFileSignatures.map((f) => {
        const isDep = activeDeps.has(f.path);
        const isInProgress = f.status === 'IN_PROGRESS' || f.status === 'NEEDS_REFACTOR';
        if (!isDep && !isInProgress && f.status === 'STABLE') {
          return { path: f.path, exportsSummary: '(STABLE)', status: f.status };
        }
        return f;
      });
    }

    if (cloned.invariantsAndPitfalls && cloned.invariantsAndPitfalls.knownPitfalls) {
      const activePitfalls = [];
      for (const p of cloned.invariantsAndPitfalls.knownPitfalls) {
        if (p.active === false) {
          const rule = `[RESOLVED] ${p.rootCauseAndFix || p.symptom}`.slice(0, 100);
          if (!cloned.invariantsAndPitfalls.architecturalInvariants.includes(rule)) {
            cloned.invariantsAndPitfalls.architecturalInvariants.push(rule);
          }
        } else {
          activePitfalls.push(p);
        }
      }
      cloned.invariantsAndPitfalls.knownPitfalls = activePitfalls;
    }

    let xml = this.exportToXml(cloned);
    let tokens = this.estimateTokens(xml);
    if (tokens > 3800) {
      if (cloned.sprintState.nextTasksQueue && cloned.sprintState.nextTasksQueue.length > 3) {
        cloned.sprintState.nextTasksQueue = cloned.sprintState.nextTasksQueue.slice(0, 3);
      }
      if (cloned.registryMap.coreFileSignatures && cloned.registryMap.coreFileSignatures.length > 10) {
        cloned.registryMap.coreFileSignatures = cloned.registryMap.coreFileSignatures.slice(0, 10);
      }
      xml = this.exportToXml(cloned);
      tokens = this.estimateTokens(xml);
    }

    return { compactedLedger: cloned, xml, tokenCount: tokens };
  }

  exportToXml(ledger) {
    const env = ledger.environment || {};
    const reg = ledger.registryMap || {};
    const sprint = ledger.sprintState || {};
    const inv = ledger.invariantsAndPitfalls || {};

    const stackStr = Object.entries(env.runtimeStack || {}).map(([k, v]) => `${k}="${v}"`).join(' ');
    const bannedStr = (env.bannedOrDeprecatedApis || []).map((b) => `    <BANNED>${b}</BANNED>`).join('\n');
    const regIdentsStr = Object.entries(reg.registeredIdentifiers || {})
      .map(([k, v]) => `    <IDENTIFIERS type="${k}">${Array.isArray(v) ? v.join(', ') : v}</IDENTIFIERS>`)
      .join('\n');
    const filesStr = (reg.coreFileSignatures || [])
      .map((f) => `    <FILE path="${f.path}" status="${f.status}">${f.exportsSummary}</FILE>`)
      .join('\n');
    const completedStr = (sprint.completedMilestonesDigest || []).map((m) => `    <MILESTONE>${m}</MILESTONE>`).join('\n');
    const recentTasksStr = (sprint.recentCompletedTasks || []).map((t) => `    <DONE id="${t.id}">${t.summary}</DONE>`).join('\n');
    const active = sprint.activeTask || {};
    const activeStr = `    <ACTIVE_TASK id="${active.id || ''}" title="${active.title || ''}">
      <BLOCKER_OR_CONTEXT>${active.currentBlockerOrContext || 'Normal'}</BLOCKER_OR_CONTEXT>
    </ACTIVE_TASK>`;
    const nextTasksStr = (sprint.nextTasksQueue || []).map((t) => `    <QUEUE_TASK id="${t.id}" priority="${t.priority}">${t.title}</QUEUE_TASK>`).join('\n');
    const invStr = (inv.architecturalInvariants || []).map((i) => `    <INVARIANT>${i}</INVARIANT>`).join('\n');
    const pitStr = (inv.knownPitfalls || []).map((p) => `    <PITFALL id="${p.id}" active="${p.active}">${p.symptom} -> ${p.rootCauseAndFix}</PITFALL>`).join('\n');

    return `<PROJECT_STATE_LEDGER version="1.0" project="${env.projectName || ''}" domain="${env.domainType || ''}">
  <ENVIRONMENT ${stackStr}>
${bannedStr}
  </ENVIRONMENT>
  <REGISTRY namespace="${reg.namespaceId || ''}">
${regIdentsStr}
${filesStr}
  </REGISTRY>
  <SPRINT id="${sprint.currentSprintId || ''}" goal="${sprint.sprintGoal || ''}">
${completedStr}
${recentTasksStr}
${activeStr}
${nextTasksStr}
  </SPRINT>
  <INVARIANTS_AND_PITFALLS>
${invStr}
${pitStr}
  </INVARIANTS_AND_PITFALLS>
</PROJECT_STATE_LEDGER>`;
  }

  buildInjectionContext(isNewSession = true) {
    const ledger = this.loadLedger();
    const { xml, tokenCount } = this.compactLedger(ledger);
    if (isNewSession) {
      return {
        xmlBlock: `\n<!-- LIVING PROJECT STATE (Auto-compacted: ${tokenCount} tokens) -->\n${xml}\n`,
        tokenCount
      };
    }
    const active = ledger.sprintState?.activeTask;
    const deltaXml = `<PROJECT_STATE_DELTA>
  <ACTIVE_TASK id="${active?.id || ''}" title="${active?.title || ''}">
    <STATUS>${active?.currentBlockerOrContext || 'In progress'}</STATUS>
  </ACTIVE_TASK>
</PROJECT_STATE_DELTA>`;
    return { xmlBlock: `\n${deltaXml}\n`, tokenCount: this.estimateTokens(deltaXml) };
  }

  applyLedgerDeltaFromResponse(rawText) {
    if (!rawText || !rawText.includes('<LEDGER_DELTA>')) return false;
    try {
      const match = rawText.match(/<LEDGER_DELTA>([\s\S]*?)<\/LEDGER_DELTA>/i);
      if (!match) return false;
      const deltaBody = match[1];
      const ledger = this.loadLedger();

      const doneMatches = deltaBody.matchAll(/<DONE(?:\s+id="([^"]+)")?>([\s\S]*?)<\/DONE>/gi);
      for (const m of doneMatches) {
        const id = m[1] || `TASK-${Date.now()}`;
        const summary = (m[2] || '').trim();
        if (summary) {
          if (!ledger.sprintState.recentCompletedTasks) ledger.sprintState.recentCompletedTasks = [];
          ledger.sprintState.recentCompletedTasks.push({ id, summary });
        }
      }

      const activeMatch = deltaBody.match(/<ACTIVE_TASK(?:\s+id="([^"]+)")?(?:\s+title="([^"]+)")?>([\s\S]*?)<\/ACTIVE_TASK>/i);
      if (activeMatch) {
        ledger.sprintState.activeTask = {
          id: activeMatch[1] || ledger.sprintState.activeTask?.id || 'NEXT',
          title: activeMatch[2] || ledger.sprintState.activeTask?.title || '',
          currentBlockerOrContext: (activeMatch[3] || '').trim()
        };
      }

      this.saveLedger(ledger);
      log.info('[LivingLedgerEngine] Updated project ledger from <LEDGER_DELTA>.');
      return true;
    } catch (e) {
      log.warn('[LivingLedgerEngine] Failed parsing <LEDGER_DELTA>:', e.message);
      return false;
    }
  }
}

module.exports = { LivingLedgerEngine };
