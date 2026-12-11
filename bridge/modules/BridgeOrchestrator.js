const log = require('./logger');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { DATA_ROOT } = require('./paths');
const { AccountPoolManager } = require('./AccountPoolManager');
const { QuotaTelemetryEngine } = require('./QuotaTelemetryEngine');
const { LivingLedgerEngine } = require('./LivingLedgerEngine');
const { ContextHandoffSerializer } = require('./ContextHandoffSerializer');
const { isExtensionInstalledInProfile, runExtensionAttempt } = require('./ExtensionTransport');

function buildDirective({ mode = 'planner', isContinue = false, withMcp = true }) {
  const mcpClause = withMcp
    ? 'Use the LocalReadOnly MCP tools (triggered via @LocalReadOnly at the start of the turn: list_roots, list_dir, find_files, read_file_lines, list_symbols, search_code, git_audit) to verify real source files instead of guessing.'
    : 'Reason directly from the prompt context and Web Search.';

  if (mode === 'dialectic') {
    if (isContinue) {
      return `[DIALECTIC REBUTTAL FROM IDE AGENT]:
The local IDE engineering agent verified your previous proposal against real files, compiler checks, and test runs.
Review the evidence below, admit any flawed assumption, challenge any missed edge case, and output:
1. [ASSESSMENT & NEW FINDINGS]
2. [CODE-LEVEL RISKS / BUGS (with file:line)]
3. [CONVERGED PATCH / IMPLEMENTATION SPEC]
${mcpClause}
`;
    }
    return `[DUAL-BRAIN DIALECTIC — WEB ARCHITECT (GEMINI 4 NEON HIGH) <-> IDE EXECUTOR]:
You are the independent Architecture Reviewer & Auditor (4 Neon High) collaborating with the local IDE engineer.
Rules:
1. Zero sycophancy: point out root causes, architectural drift, regression risks, and missed invariants directly.
2. ${mcpClause}
3. Structure output clearly for cross-verification:
   - **[BUGS & RISKS]**: Cite exact file:line, failure mechanism, and boundary conditions.
   - **[ARCHITECTURE / PATCH]**: Data flow, invariants, and falsification tests.
   - **[NEXT PROMPT REFINEMENT]**: Concrete checklist for the next turn or execution.
4. Optionally append a compact <LEDGER_DELTA> block if task state changed.

---
[PROBLEM STATEMENT & LOCAL EVIDENCE]:
`;
  }

  if (isContinue) {
    return `[PLAN UPDATE / REFINEMENT REQUEST]:
Maintain Web-First verification and update the implementation plan per the request below (${mcpClause}):
`;
  }

  return `[MASTER IMPLEMENTATION PLANNER — GEMINI 4 NEON HIGH]:
You are the Lead Architect collaborating with the local IDE executor.
Requirements:
1. Web-First verification for external specs, APIs, and docs.
2. Output concrete architecture, step-by-step tasks, parallelizable modules, file list, and acceptance tests.
3. ${mcpClause}
4. Optionally append <LEDGER_DELTA> at the end if sprint state changed.

---
[TASK]:
`;
}

class BridgeOrchestrator {
  constructor(options = {}) {
    this.options = options;
    const projectCwd = options.cwd || process.cwd();
    this.poolManager = new AccountPoolManager();
    this.ledgerEngine = new LivingLedgerEngine(options.ledgerPath, projectCwd);
    this.handoffSerializer = new ContextHandoffSerializer(null, projectCwd);
  }

  printStatusDashboard() {
    const state = this.poolManager.loadState();
    const ledger = this.ledgerEngine.loadLedger();
    const { tokenCount } = this.ledgerEngine.compactLedger(ledger);

    log.info('='.repeat(80));
    log.info('  GEMINI NEON BRIDGE - MULTI-ACCOUNT, DIALECTIC & ZERO-CDP EXTENSION');
    log.info('='.repeat(80));
    log.info(' PROFILE | ACCOUNT NAME              | STATUS       | COOLDOWN / DETAIL          | REQS ');
    log.info('-'.repeat(80));

    state.profiles.forEach((p) => {
      const idxStr = `Acc ${p.index}`.padEnd(8);
      const nameStr = (p.name || 'Profile').slice(0, 24).padEnd(26);
      const statusStr = (p.status || 'UNKNOWN').padEnd(13);

      let detail = 'READY';
      if (p.status === 'COOLDOWN' && p.cooldownUntil) {
        const remainingMs = new Date(p.cooldownUntil) - new Date();
        if (remainingMs > 0) {
          const hours = Math.floor(remainingMs / 3600000);
          const mins = Math.floor((remainingMs % 3600000) / 60000);
          detail = `${hours}h ${mins}m left`;
        } else {
          detail = 'Cooldown expired';
        }
      } else if (p.status === 'UNCONFIGURED') {
        detail = 'Run --login <idx>';
      } else if (p.status === 'AUTH_EXPIRED') {
        detail = 'Auth expired (--login)';
      }

      const hasExt = p.profileDir ? isExtensionInstalledInProfile(p.profileDir) : false;
      const extTag = hasExt ? 'EXT' : 'CDP';
      const detailStr = detail.slice(0, 26).padEnd(27);
      const reqsStr = `${p.totalRequests || 0} reqs [${extTag}]`;
      log.info(` ${idxStr}| ${nameStr}| ${statusStr}| ${detailStr}| ${reqsStr}`);
    });

    log.info('-'.repeat(80));
    log.info(` PROJECT STATE LEDGER (${this.ledgerEngine.ledgerPath}):`);
    log.info(` - Project     : ${ledger.environment?.projectName || 'N/A'} (${ledger.environment?.domainType || 'GENERAL'})`);
    log.info(` - Sprint      : ${ledger.sprintState?.currentSprintId || 'Sprint 1'} - ${ledger.sprintState?.sprintGoal || ''}`);
    log.info(` - Active Task : [${ledger.sprintState?.activeTask?.id || 'N/A'}] ${ledger.sprintState?.activeTask?.title || 'None'}`);
    log.info(` - Token Budget: ${tokenCount} / 3,800 tokens (${tokenCount <= 3800 ? 'OK' : 'WARN'})`);

    const sessions = this.loadProjectSessions();
    const sessionEntries = Object.entries(sessions);
    log.info('-'.repeat(80));
    log.info(` STICKY SESSIONS (${sessionEntries.length}):`);
    if (sessionEntries.length === 0) {
      log.info(' - (None)');
    } else {
      for (const [projKey, info] of sessionEntries) {
        log.info(` - [${projKey}] Acc ${info.profileIndex || '?'} | ${info.modeText || 'Neon'} | ${info.chatUrl}`);
      }
    }
    log.info('='.repeat(80));
  }

  prepareFinalPrompt(promptPayload, opts, effectiveContinue, isFailoverHandoff) {
    if (isFailoverHandoff || opts.raw) return promptPayload.trim();
    const directive = buildDirective({
      mode: opts.mode || 'planner',
      isContinue: Boolean(effectiveContinue),
      withMcp: opts.withMcp !== false
    });
    const { xmlBlock } = this.ledgerEngine.buildInjectionContext(!effectiveContinue);
    return `${directive}\n${xmlBlock}\n${promptPayload.trim()}`;
  }

  finalizeAttemptSuccess({
    opts,
    cwd,
    activeProfile,
    finalMarkdown,
    finalChatUrl,
    modeText,
    thoughtsCount,
    totalElapsedSec,
    isTruncated,
    authAccount
  }) {
    if (!finalMarkdown || finalMarkdown.length < (opts.raw ? 1 : 100)) {
      throw new Error(`Empty or too-short response (${finalMarkdown ? finalMarkdown.length : 0} chars)`);
    }
    if (isTruncated) {
      log.warn('[BridgeOrchestrator] WARNING: Response may be truncated. Run --continue to fetch remainder.');
    }

    this.ledgerEngine.applyLedgerDeltaFromResponse(finalMarkdown);
    this.handoffSerializer.recordTurn(`Web Architect (${modeText || opts.model})`, finalMarkdown);
    this.poolManager.markSuccess(activeProfile.index, authAccount);

    this.saveLastState({
      lastChatUrl: finalChatUrl,
      lastProfileIndex: activeProfile.index,
      lastMode: modeText,
      lastThinkingTraceCount: thoughtsCount,
      lastPromptPreview: opts.prompt.slice(0, 120)
    });
    this.saveProjectSession(cwd, {
      chatUrl: finalChatUrl,
      profileIndex: activeProfile.index,
      modeText,
      lastModeType: opts.mode || 'planner',
      lastPromptPreview: opts.prompt.slice(0, 120)
    });

    if (opts.output) {
      fs.mkdirSync(path.dirname(opts.output), { recursive: true });
      const truncNotice = isTruncated ? `\n<!-- [WARNING: OUTPUT TRUNCATED — USE --continue] -->` : '';
      const outputContent = `<!-- GEMINI NEON BRIDGE (Mode: ${modeText} | Thoughts: ${thoughtsCount} | Elapsed: ${totalElapsedSec}s) -->\n<!-- Profile: ${activeProfile.index} (${activeProfile.name}) | Time: ${new Date().toISOString()} | URL: ${finalChatUrl} -->${truncNotice}\n\n${finalMarkdown}\n`;
      fs.writeFileSync(opts.output, outputContent, 'utf8');
      log.info(`Saved output to: ${opts.output}`);
    }

    log.info(`Chat URL: ${finalChatUrl}`);
    log.event('run.settled', {
      ok: true,
      profileIndex: activeProfile.index,
      model: modeText || opts.model,
      elapsedSec: totalElapsedSec,
      thoughtsCount,
      truncated: Boolean(isTruncated)
    });
    if (opts.openApp && finalChatUrl.startsWith('https://gemini.google.com/app')) {
      const geminiExe = path.join(process.env.LOCALAPPDATA || '', 'Google', 'Gemini', 'Gemini.exe');
      if (fs.existsSync(geminiExe)) {
        try {
          execFile(geminiExe, [finalChatUrl], { detached: true, windowsHide: false }, () => {});
        } catch (_) {}
      }
    }

    return {
      success: true,
      markdown: finalMarkdown,
      chatUrl: finalChatUrl,
      profileIndex: activeProfile.index,
      modeText,
      thoughtsCount,
      isTruncated
    };
  }

  async run(opts) {
    const maxAttempts = opts.autoRotate ? 3 : 1;
    let attempt = 0;
    let promptPayload = opts.prompt;
    let isFailoverHandoff = false;
    let lastError = null;

    log.event('run.start', {
      model: opts.model,
      thinking: opts.thinking,
      mode: opts.mode,
      withMcp: opts.withMcp !== false,
      transport: opts.transport,
      newChat: Boolean(opts.newChat),
      continueChat: Boolean(opts.continueChat),
      autoRotate: opts.autoRotate !== false
    });

    const cwd = opts.cwd || process.cwd();
    const projectSession = this.loadProjectSession(cwd);
    const lastState = this.loadLastState();

    let effectiveContinue = false;
    let resumeUrl = '';
    let pinnedProfileIndex = null;

    if (!opts.newChat) {
      if (opts.chatUrl) {
        effectiveContinue = true;
        resumeUrl = opts.chatUrl;
        pinnedProfileIndex = (projectSession && projectSession.chatUrl === opts.chatUrl ? projectSession.profileIndex : null)
          || (lastState.lastChatUrl === opts.chatUrl ? lastState.lastProfileIndex : null);
      } else if (opts.continueChat) {
        const candidate = (projectSession && projectSession.chatUrl && projectSession.chatUrl.startsWith('https://gemini.google.com/app/'))
          ? projectSession
          : (lastState.lastChatUrl && lastState.lastChatUrl.startsWith('https://gemini.google.com/app/')
            ? { chatUrl: lastState.lastChatUrl, profileIndex: lastState.lastProfileIndex }
            : null);
        if (candidate) {
          effectiveContinue = true;
          resumeUrl = candidate.chatUrl;
          pinnedProfileIndex = candidate.profileIndex || null;
        }
      } else if (opts.sticky !== false && projectSession && projectSession.chatUrl && projectSession.chatUrl.startsWith('https://gemini.google.com/app/')) {
        effectiveContinue = true;
        resumeUrl = projectSession.chatUrl;
        pinnedProfileIndex = projectSession.profileIndex || null;
        log.info(`[StickySession] Resuming project session (${this.getProjectKey(cwd)}) -> ${resumeUrl}`);
      }
    }

    let currentProfileIndex = opts.profile ? Number(opts.profile) : (pinnedProfileIndex || this.poolManager.state.activeProfileIndex || 1);

    while (attempt < maxAttempts) {
      attempt++;
      let context = null;
      let page = null;
      let activeProfile = null;

      try {
        if (opts.autoRotate && attempt > 1) {
          activeProfile = this.poolManager.selectNextAvailableProfile(currentProfileIndex);
          currentProfileIndex = activeProfile.index;
          log.info(`[FAILOVER] Rotating to Profile ${currentProfileIndex} (${activeProfile.name})...`);
        } else if (opts.profile) {
          activeProfile = this.poolManager.getProfile(opts.profile);
        } else if (effectiveContinue && pinnedProfileIndex) {
          const pinned = this.poolManager.getProfile(pinnedProfileIndex);
          if (pinned && pinned.status === 'READY') {
            activeProfile = pinned;
            currentProfileIndex = pinned.index;
          } else {
            activeProfile = this.poolManager.selectNextAvailableProfile();
            currentProfileIndex = activeProfile.index;
            promptPayload = this.handoffSerializer.createHandoffBootstrapPayload({
              fromProfile: pinnedProfileIndex,
              toProfile: currentProfileIndex,
              ledgerEngine: this.ledgerEngine,
              currentPrompt: opts.prompt
            });
            isFailoverHandoff = true;
          }
        } else {
          try {
            const reqTransport = (opts.transport || 'auto').toLowerCase();
            if (reqTransport !== 'playwright') {
              const extReady = this.poolManager.loadState().profiles.find(
                (p) => p.status === 'READY' && p.profileDir && isExtensionInstalledInProfile(p.profileDir)
              );
              activeProfile = extReady || this.poolManager.selectNextAvailableProfile();
            } else {
              activeProfile = this.poolManager.selectNextAvailableProfile();
            }
            currentProfileIndex = activeProfile.index;
          } catch (_) {
            activeProfile = this.poolManager.getProfile(1);
            currentProfileIndex = 1;
          }
        }

        if (!activeProfile) throw new Error(`Profile ${currentProfileIndex} does not exist!`);

        const reqTransport = (opts.transport || 'auto').toLowerCase();
        const hasExt = Boolean(activeProfile.profileDir && isExtensionInstalledInProfile(activeProfile.profileDir));
        const useExtension = reqTransport === 'extension' || (reqTransport === 'auto' && hasExt);

        if (useExtension) {
          const targetModel = (opts.model || 'neon').toLowerCase();
          const targetThinking = (opts.thinking || 'high').toLowerCase();
          const targetUrl = (effectiveContinue && !isFailoverHandoff && resumeUrl) ? resumeUrl : 'https://gemini.google.com/app';
          const finalPrompt = this.prepareFinalPrompt(promptPayload, opts, effectiveContinue, isFailoverHandoff);
          this.handoffSerializer.recordTurn('IDE Agent', opts.prompt);

          const extRes = await runExtensionAttempt({
            activeProfile,
            targetUrl,
            timeoutSec: opts.timeout || 600,
            jobPayload: {
              finalPrompt,
              withMcp: opts.withMcp !== false,
              targetModel,
              targetThinking,
              strictNeon: opts.strictNeon !== false,
              timeoutSec: opts.timeout || 600,
              isContinue: Boolean(effectiveContinue && !isFailoverHandoff),
              isNewChat: Boolean(opts.newChat),
              raw: Boolean(opts.raw)
            }
          });
          if (extRes.warning) log.warn(`[AntiDowngrade Warning] ${extRes.warning}`);
          return this.finalizeAttemptSuccess({
            opts,
            cwd,
            activeProfile,
            finalMarkdown: extRes.markdown,
            finalChatUrl: extRes.chatUrl,
            modeText: extRes.modeText,
            thoughtsCount: extRes.thoughtsCount || 0,
            totalElapsedSec: extRes.totalElapsedSec || 0,
            isTruncated: Boolean(extRes.isTruncated),
            authAccount: extRes.auth ? extRes.auth.account : null
          });
        }

        const session = await this.poolManager.launchContext(activeProfile.index, !opts.headed);
        context = session.context;
        page = context.pages()[0] || await context.newPage();
        const telemetry = new QuotaTelemetryEngine();
        telemetry.attachNetworkWatcher(page);

        const targetUrl = (effectiveContinue && !isFailoverHandoff && resumeUrl) ? resumeUrl : 'https://gemini.google.com/app';
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(3000);

        const auth = await telemetry.checkAuth(page);
        if (!auth.loggedIn) {
          this.poolManager.markAuthExpired(activeProfile.index);
          await context.close();
          this.poolManager.releasePidLock(activeProfile.profileDir);
          throw new Error(`E_BRIDGE_102_AUTH_EXPIRED: Profile ${activeProfile.index} is not logged in!`);
        }

        if (!effectiveContinue || isFailoverHandoff) {
          const newChatBtn = page.locator('a[aria-label*="Cuộc trò chuyện mới"], button[aria-label*="Cuộc trò chuyện mới"], a[aria-label*="New chat"], button[aria-label*="New chat"], [data-test-id*="new-chat"]').first();
          if (await newChatBtn.count() > 0) {
            try { await newChatBtn.click({ timeout: 3000 }); await page.waitForTimeout(1000); } catch (_) {}
          }
        }

        const targetModel = (opts.model || 'neon').toLowerCase();
        const targetThinking = (opts.thinking || 'high').toLowerCase();
        const modeReport = await telemetry.ensureModelMode(page, targetThinking, targetModel);
        const finalPrompt = this.prepareFinalPrompt(promptPayload, opts, effectiveContinue, isFailoverHandoff);
        this.handoffSerializer.recordTurn('IDE Agent', opts.prompt);

        const editor = page.locator('rich-textarea div.ql-editor, div.ql-editor[contenteditable="true"]').first();
        await editor.waitFor({ state: 'visible', timeout: 15000 });
        await editor.click();

        const initialMsgCount = await page.evaluate(() => document.querySelectorAll('message-content, .model-response-text, [data-test-id="model-response"]').length);
        const initHighDemandCount = await telemetry.countHighDemandBanners(page);

        let chipAttached = false;
        if (opts.withMcp !== false) {
          chipAttached = await this.attachMcpMentionChip(page, editor);
        }
        const prePasteLen = ((await editor.innerText()) || '').trim().length;

        let injected = false;
        try {
          await page.evaluate((text) => navigator.clipboard.writeText(text), finalPrompt);
          await page.keyboard.press('Control+V');
          await page.waitForTimeout(600);
          if (((await editor.innerText()) || '').trim().length > prePasteLen + 10) injected = true;
        } catch (_) {}

        if (!injected) {
          await editor.evaluate((el, { text, preservePrefix }) => {
            el.focus();
            if (!preservePrefix) document.execCommand('selectAll', false, null);
            document.execCommand('insertText', false, text);
          }, { text: finalPrompt, preservePrefix: chipAttached });
          await page.waitForTimeout(600);
        }

        const sendBtn = page.locator('button[aria-label*="Gửi tin nhắn"], button[aria-label*="Gửi"], button[aria-label*="Send message"], button[aria-label*="Send"], button.send-button, [data-test-id="send-button"]').first();
        // Cho nut Send render (toi da 15s) thay vi click mu mot lan roi that bai im lang.
        let sent = false;
        const sendDeadline = Date.now() + 15000;
        while (Date.now() < sendDeadline) {
          try {
            if (await sendBtn.count() > 0 && await sendBtn.isVisible()) {
              await sendBtn.click({ timeout: 2000 });
              sent = true;
              break;
            }
          } catch (_) {}
          await page.waitForTimeout(300);
        }
        if (!sent) {
          await editor.focus();
          await page.keyboard.press('Enter');
        }
        await page.waitForTimeout(1500);

        const startTime = Date.now();
        const baseTimeoutMs = (opts.timeout || 600) * 1000;
        const hardCeilingMs = Math.max(baseTimeoutMs, 900 * 1000);
        let lastTextLen = 0;
        let lastGrowthTime = Date.now();
        let stableTicks = 0;
        let loopTick = 0;
        let answeredEarly = false;
        let quotaDetected = false;
        let lastMcpActionTime = 0;
        let lastStatus = { isGenerating: false, msgCount: 0, msgLen: 0, hasNewResponse: false };

        while ((Date.now() - startTime) < hardCeilingMs) {
          await page.waitForTimeout(3000);
          loopTick++;
          const elapsedMs = Date.now() - startTime;
          const elapsed = Math.round(elapsedMs / 1000);

          if (opts.withMcp !== false && await this.handleMcpPermissionPrompts(page)) {
            lastGrowthTime = Date.now();
            lastMcpActionTime = Date.now();
            answeredEarly = false;
            await page.waitForTimeout(1500);
            continue;
          }

          const domQuota = await telemetry.checkDOMQuota(page, initHighDemandCount);
          if (telemetry.quotaExceeded || domQuota.exceeded) {
            quotaDetected = true;
            break;
          }

          const status = await page.evaluate((initCount) => {
            const stopEls = Array.from(document.querySelectorAll('button[aria-label*="Ngừng"], button[aria-label*="Dừng"], button[aria-label*="Stop"], button.stop-button, [data-test-id="stop-button"]')).filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            });
            const answerNowEls = Array.from(document.querySelectorAll('button, [role="button"]')).filter((el) => {
              const t = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && /Trả lời ngay|Answer now/i.test(t);
            });
            const msgEls = Array.from(document.querySelectorAll('message-content, .model-response-text, [data-test-id="model-response"]'));
            const hasNewResponse = msgEls.length > initCount;
            const lastMsg = hasNewResponse ? msgEls[msgEls.length - 1] : null;
            const msgText = lastMsg ? (lastMsg.innerText || '').trim() : '';
            return { isGenerating: stopEls.length > 0, hasAnswerNow: answerNowEls.length > 0, msgCount: msgEls.length, hasNewResponse, msgLen: msgText.length };
          }, initialMsgCount);
          lastStatus = status;

          if (status.msgLen > lastTextLen) {
            lastTextLen = status.msgLen;
            lastGrowthTime = Date.now();
            stableTicks = 0;
          }
          if (loopTick % 2 === 0 || loopTick <= 4) {
            log.info(`[+${elapsed}s] Generating=${status.isGenerating} | Msgs=${status.msgCount} (New=${status.hasNewResponse}) | Chars=${status.msgLen}`);
          }
          if (elapsed >= 90 && !answeredEarly && status.hasAnswerNow && status.msgLen === 0) {
            await page.locator('button:has-text("Trả lời ngay"), button:has-text("Answer now")').first().click().catch(() => {});
            answeredEarly = true;
            lastGrowthTime = Date.now();
          }
          if (Date.now() - Math.max(startTime, lastMcpActionTime) >= 210000 && status.msgLen === 0 && !status.isGenerating) break;
          if (!status.isGenerating && status.hasNewResponse && status.msgLen > 150) {
            stableTicks++;
            if (stableTicks >= 3) break;
          } else {
            stableTicks = 0;
          }
          if (elapsedMs >= baseTimeoutMs && (!status.isGenerating || (Date.now() - lastGrowthTime) > 60000)) break;
        }

        if (quotaDetected) {
          this.poolManager.markCooldown(activeProfile.index, 305);
          if (opts.autoRotate && attempt < maxAttempts) {
            const nextProfile = this.poolManager.selectNextAvailableProfile(activeProfile.index);
            promptPayload = this.handoffSerializer.createHandoffBootstrapPayload({
              fromProfile: activeProfile.index,
              toProfile: nextProfile.index,
              ledgerEngine: this.ledgerEngine,
              currentPrompt: opts.prompt
            });
            isFailoverHandoff = true;
            await context.close();
            this.poolManager.releasePidLock(activeProfile.profileDir);
            continue;
          }
          throw new Error(`E_BRIDGE_201_QUOTA_EXCEEDED: Profile ${activeProfile.index} hit 5h quota!`);
        }

        const totalElapsedSec = Math.round((Date.now() - startTime) / 1000);
        const finalMarkdown = await this.extractRichMarkdown(page);
        const postCheck = await telemetry.verifyPostResponseModel(page, {
          targetModel,
          targetThinking,
          elapsedSec: totalElapsedSec,
          promptLen: finalPrompt.length,
          msgLen: finalMarkdown.length,
          strictNeon: opts.strictNeon !== false,
          initHighDemandCount
        });

        if (postCheck.warning) log.warn(`[AntiDowngrade Warning] ${postCheck.warning}`);
        if (postCheck.downgraded) {
          const err = new Error(postCheck.reason || 'E_BRIDGE_203_POST_SILENT_DOWNGRADE');
          err.code = 'E_BRIDGE_203';
          throw err;
        }

        const syncStartTime = Date.now();
        let finalChatUrl = page.url();
        while ((Date.now() - syncStartTime) < 10000) {
          finalChatUrl = page.url();
          if (finalChatUrl.startsWith('https://gemini.google.com/app/') && finalChatUrl !== 'https://gemini.google.com/app') break;
          await page.waitForTimeout(1000);
        }

        const fenceCount = (finalMarkdown.match(/```/g) || []).length;
        const isTruncated = Boolean(lastStatus.isGenerating || fenceCount % 2 !== 0);
        if (opts.screenshot) {
          fs.mkdirSync(path.dirname(opts.screenshot), { recursive: true });
          await page.screenshot({ path: opts.screenshot });
        }

        await context.close();
        this.poolManager.releasePidLock(activeProfile.profileDir);

        return this.finalizeAttemptSuccess({
          opts,
          cwd,
          activeProfile,
          finalMarkdown,
          finalChatUrl,
          modeText: modeReport.finalModeText,
          thoughtsCount: postCheck.thoughtsCount,
          totalElapsedSec,
          isTruncated,
          authAccount: auth.account
        });
      } catch (err) {
        lastError = err;
        log.warn(`[BridgeOrchestrator] Error on Profile ${currentProfileIndex}: ${err.message}`);
        if (context) try { await context.close(); } catch (_) {}
        if (activeProfile) this.poolManager.releasePidLock(activeProfile.profileDir);

        // Quota that (201/202) -> cooldown 5h. Nghi ngo ha cap (203) -> chi ghi nhan,
        // KHONG duoc phep khoa account 5 gio vi day la heuristic.
        const errCode = err.code || '';
        const isHardQuota = errCode === 'E_BRIDGE_201' || errCode === 'E_BRIDGE_202' ||
          (errCode !== 'E_BRIDGE_203' && /quota/i.test(err.message || ''));
        if (activeProfile && isHardQuota) {
          this.poolManager.markCooldown(activeProfile.index, 305);
        } else if (activeProfile && errCode === 'E_BRIDGE_203') {
          this.poolManager.markSuspectDowngrade(activeProfile.index);
        }

        if (opts.autoRotate && attempt < maxAttempts) {
          const hasPriorTurns = this.handoffSerializer.loadTurns().length > 1;
          if ((effectiveContinue || hasPriorTurns) && activeProfile) {
            const nextProfile = this.poolManager.selectNextAvailableProfile(activeProfile.index);
            promptPayload = this.handoffSerializer.createHandoffBootstrapPayload({
              fromProfile: activeProfile.index,
              toProfile: nextProfile.index,
              ledgerEngine: this.ledgerEngine,
              currentPrompt: opts.prompt
            });
            isFailoverHandoff = true;
          } else {
            isFailoverHandoff = false;
          }
          continue;
        }
        break;
      }
    }
    throw lastError || new Error('Failed across all profiles in pool.');
  }

  async attachMcpMentionChip(page, editor) {
    try {
      await editor.click();
      await page.keyboard.type('@local', { delay: 35 });
      const option = page.locator('[role="option"], mat-option, [role="menuitem"], .mention-item, gem-menu-item, li').filter({ hasText: /LocalReadOnly/i }).first();
      await option.waitFor({ state: 'visible', timeout: 2500 });
      await option.click();
      await page.waitForTimeout(350);
      await page.keyboard.press('Shift+Enter');
      await page.waitForTimeout(150);
      return true;
    } catch (_) {
      for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace').catch(() => {});
      return false;
    }
  }

  async handleMcpPermissionPrompts(page) {
    try {
      return Boolean(await page.evaluate(() => {
        const allowRegex = /^(Luôn cho phép|Always allow|Allow always)$/i;
        const ctxRegex = /(LocalReadOnly|Cho phép Gemini|Allow Gemini|list roots|read file|search code|list symbols|git audit)/i;
        for (const btn of document.querySelectorAll('button, [role="button"]')) {
          const rect = btn.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const label = ((btn.innerText || '') + ' ' + (btn.getAttribute('aria-label') || '')).trim();
          if (!allowRegex.test(label)) continue;
          let probe = btn.closest('model-response, mat-card, [role="dialog"], .tool-confirmation, .extension-permission, div');
          for (let hop = 0; hop < 4 && probe; hop++) {
            if (ctxRegex.test(probe.innerText || '')) { btn.click(); return true; }
            probe = probe.parentElement;
          }
        }
        return false;
      }));
    } catch (_) { return false; }
  }

  getProjectKey(cwd = process.cwd()) { return path.resolve(cwd || process.cwd()).toLowerCase(); }
  getProjectSessionsPath() { return path.join(DATA_ROOT, 'runtime', 'project_sessions.json'); }
  loadProjectSessions() {
    try { const f = this.getProjectSessionsPath(); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) {}
    return {};
  }
  loadProjectSession(cwd = process.cwd()) { return this.loadProjectSessions()[this.getProjectKey(cwd)] || null; }
  saveProjectSession(cwd, data) {
    const file = this.getProjectSessionsPath();
    const all = this.loadProjectSessions();
    all[this.getProjectKey(cwd)] = { ...(all[this.getProjectKey(cwd)] || {}), ...data, cwd: path.resolve(cwd || process.cwd()), updatedAt: new Date().toISOString() };
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(all, null, 2), 'utf8'); } catch (_) {}
  }

  loadLastState() {
    const file = path.join(DATA_ROOT, 'last_neon_chat.json');
    try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
    return {};
  }
  saveLastState(data) {
    const file = path.join(DATA_ROOT, 'last_neon_chat.json');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...this.loadLastState(), ...data, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    } catch (_) {}
  }

  async extractRichMarkdown(page) {
    return await page.evaluate(() => {
      const containers = Array.from(document.querySelectorAll('message-content, .model-response-text, [data-test-id="model-response"]'));
      if (containers.length === 0) return '';
      const root = containers[containers.length - 1];
      function nodeToMd(node) {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
        if (node.nodeType !== Node.ELEMENT_NODE) return '';
        const tag = node.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'mat-icon' || node.getAttribute('aria-hidden') === 'true') return '';
        if (tag === 'pre') {
          const codeEl = node.querySelector('code');
          const langMatch = codeEl ? (codeEl.className || '').match(/language-(\w+)/) : null;
          return `\n\`\`\`${langMatch ? langMatch[1] : ''}\n${(codeEl ? codeEl.innerText : node.innerText).replace(/\n+$/, '')}\n\`\`\`\n\n`;
        }
        if (tag === 'code' && (!node.parentElement || node.parentElement.tagName.toLowerCase() !== 'pre')) return `\`${node.innerText}\``;
        if (tag === 'table') {
          const mdRows = [];
          Array.from(node.querySelectorAll('tr')).forEach((tr, rowIdx) => {
            const cells = Array.from(tr.querySelectorAll('th, td')).map((c) => (c.innerText || '').trim().replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|'));
            if (cells.length > 0) {
              mdRows.push(`| ${cells.join(' | ')} |`);
              if (rowIdx === 0) mdRows.push(`| ${cells.map(() => '---').join(' | ')} |`);
            }
          });
          return `\n\n${mdRows.join('\n')}\n\n`;
        }
        let childrenMd = '';
        for (const child of node.childNodes) childrenMd += nodeToMd(child);
        if (tag === 'p') return `\n\n${childrenMd.trim()}\n\n`;
        if (tag === 'h1') return `\n\n# ${childrenMd.trim()}\n\n`;
        if (tag === 'h2') return `\n\n## ${childrenMd.trim()}\n\n`;
        if (tag === 'h3') return `\n\n### ${childrenMd.trim()}\n\n`;
        if (tag === 'h4') return `\n\n#### ${childrenMd.trim()}\n\n`;
        if (tag === 'strong' || tag === 'b') return `**${childrenMd}**`;
        if (tag === 'em' || tag === 'i') return `*${childrenMd}*`;
        if (tag === 'ul' || tag === 'ol') return `\n\n${childrenMd}\n\n`;
        if (tag === 'li') return `- ${childrenMd.trim()}\n`;
        if (tag === 'blockquote') return `\n\n> ${childrenMd.trim()}\n\n`;
        return childrenMd;
      }
      return nodeToMd(root).replace(/\n{3,}/g, '\n\n').trim();
    });
  }
}

module.exports = { BridgeOrchestrator };
