(() => {
  const hash = (location.hash || '').replace(/^#/, '');
  if (!hash.includes('neon_job=')) return;

  const params = new URLSearchParams(hash);
  const jobId = params.get('neon_job') || '';
  const nonce = params.get('neon_nonce') || '';
  const port = parseInt(params.get('neon_port') || '', 10);
  // Chi nhan job do bridge phat hanh: 32 hex (128-bit) + nonce 64 hex (256-bit).
  if (!/^[0-9a-f]{32}$/.test(jobId) || !/^[0-9a-f]{64}$/.test(nonce) || !port) return;

  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch (_) {}

  // Selector + pattern + cây quyết định dùng chung với bridge:
  // extension/shared/gemini-dom.js được nạp TRƯỚC file này trong manifest.
  const Dom = globalThis.NeonDom;
  if (!Dom) {
    console.error('[NeonBridge] shared/gemini-dom.js chua duoc nap — kiem tra lai manifest.json roi reload extension.');
    return;
  }
  const MODEL_SELECTORS = Dom.MODEL_SELECTORS;
  const HIGH_DEMAND_RE = Dom.HIGH_DEMAND_RE;
  const QUOTA_ALERT_RE = Dom.QUOTA_ALERT_RE;

  let rpcDowngradeHint = null;
  window.addEventListener('message', (evt) => {
    if (evt && evt.data && evt.data.__neonBridgeRpc && evt.data.reason) {
      rpcDowngradeHint = String(evt.data.reason);
    }
  });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function hostHttp(path, method = 'GET', payload = undefined) {
    return new Promise((resolve) => {
      try {
        // Gan nonce vao moi request: day la lop xac thuc that cua kenh localhost.
        const sep = path.includes('?') ? '&' : '?';
        const fullPath = `${path}${sep}neon_nonce=${nonce}`;
        chrome.runtime.sendMessage(
          { type: 'NEON_HTTP', port, path: fullPath, method, payload },
          (resp) => resolve(resp || { ok: false, error: 'No response from background' })
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function pressEscape() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    document.body.click();
  }

  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function checkAuthDom() {
    if (location.href.includes('accounts.google.com')) {
      return { loggedIn: false, reason: 'Redirected to Google Accounts login page', account: null };
    }
    const candidates = Array.from(document.querySelectorAll('a[href*="accounts.google.com/ServiceLogin"], a[aria-label="Sign in"], a[aria-label="Đăng nhập"], [data-test-id="sidenav-error-action-link"], button, a'));
    const visibleSignIn = candidates.some((el) => {
      if (!isVisible(el)) return false;
      const text = (el.innerText || '').trim();
      const aria = (el.getAttribute('aria-label') || '').trim();
      const href = el.getAttribute('href') || '';
      const testId = el.getAttribute('data-test-id') || '';
      return /^(Sign in|Đăng nhập)$/i.test(text) || /^(Sign in|Đăng nhập)$/i.test(aria) || href.includes('ServiceLogin') || testId === 'sidenav-error-action-link';
    });
    if (visibleSignIn) {
      return { loggedIn: false, reason: 'Sign-in button visible (Guest Mode)', account: null };
    }
    const accountEl = document.querySelector('a[aria-label*="Google Account"], a[aria-label*="Tài khoản Google"], button[aria-label*="Google Account"], button[aria-label*="Tài khoản Google"], img.gb_P, [data-ogsr-up]');
    const accountLabel = accountEl ? (accountEl.getAttribute('aria-label') || 'Google Account Active') : null;
    return {
      loggedIn: Boolean(accountLabel),
      reason: accountLabel ? 'Authenticated with Google Account' : 'No Google Account avatar detected',
      account: accountLabel
    };
  }

  function countHighDemandBanners() {
    return Array.from(document.querySelectorAll(Dom.BANNER_SCAN_SELECTOR)).filter((el) => {
      if (!isVisible(el)) return false;
      const text = (el.innerText || '').trim();
      if (!text || text.length > Dom.BANNER_MAX_TEXT || !HIGH_DEMAND_RE.test(text)) return false;
      return !Array.from(el.children).some((ch) => HIGH_DEMAND_RE.test((ch.innerText || '').trim()));
    }).length;
  }

  function checkDOMQuota(initHdCount) {
    if (rpcDowngradeHint) {
      return { exceeded: true, isDowngrade: true, reason: `E_BRIDGE_203_RPC_DOWNGRADE: ${rpcDowngradeHint}` };
    }
    const hdNodes = Array.from(document.querySelectorAll(Dom.BANNER_SCAN_SELECTOR)).filter((el) => {
      if (!isVisible(el)) return false;
      const text = (el.innerText || '').trim();
      if (!text || text.length > Dom.BANNER_MAX_TEXT || !HIGH_DEMAND_RE.test(text)) return false;
      return !Array.from(el.children).some((ch) => HIGH_DEMAND_RE.test((ch.innerText || '').trim()));
    });
    if (hdNodes.length > initHdCount) {
      const latestText = (hdNodes[hdNodes.length - 1].innerText || '').replace(/\s+/g, ' ').trim();
      return { exceeded: true, isDowngrade: true, reason: `E_BRIDGE_203_HIGH_DEMAND_FALLBACK: "${latestText.slice(0, 120)}"` };
    }
    const alertEls = Array.from(document.querySelectorAll(Dom.QUOTA_ALERT_SELECTOR));
    for (const el of alertEls) {
      const text = (el.innerText || '').trim();
      if (QUOTA_ALERT_RE.test(text)) {
        return { exceeded: true, isDowngrade: false, reason: `DOM Alert: "${text.slice(0, 100)}"` };
      }
    }
    const errorBubbles = Array.from(document.querySelectorAll(Dom.RESPONSE_ERROR_SELECTOR));
    for (const el of errorBubbles) {
      const text = (el.innerText || '').trim();
      if (QUOTA_ALERT_RE.test(text)) {
        return { exceeded: true, isDowngrade: false, reason: `Response Error Block: "${text.slice(0, 100)}"` };
      }
    }
    return { exceeded: false, isDowngrade: false, reason: null };
  }

  function triggerHover(el) {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    for (const evName of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) {
      const Ctor = evName.startsWith('pointer') ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(evName, { bubbles: evName.endsWith('over') || evName.endsWith('move'), cancelable: true, clientX: cx, clientY: cy, view: window }));
    }
  }

  async function ensureModelMode(targetThinking = 'high', targetModel = 'neon') {
    const modelKey = (targetModel || 'neon').toLowerCase();
    const spec = MODEL_SELECTORS[modelKey] || MODEL_SELECTORS.neon;
    const report = { initialModeText: '', modelSelected: false, thinkingSelected: false, finalModeText: '', targetModel: modelKey, targetThinking };

    const chatTab = Array.from(document.querySelectorAll('button, [role="tab"]'))
      .find((el) => isVisible(el) && /^(Cuộc trò chuyện|Chat)$/i.test((el.innerText || '').trim()));
    if (chatTab) {
      chatTab.click();
      await sleep(500);
    }

    const getModeBtn = () => document.querySelector(Dom.MODE_BUTTON_SELECTOR);
    let modeBtn = getModeBtn();
    if (!modeBtn) {
      report.finalModeText = 'Mode button not found';
      return report;
    }

    report.initialModeText = (modeBtn.innerText || '').replace(/\s+/g, ' ').trim();
    const checkMatched = (txt) => Dom.modeAlreadyMatched(modelKey, targetThinking, txt);

    if (checkMatched(report.initialModeText)) {
      report.modelSelected = true;
      report.thinkingSelected = true;
      report.finalModeText = report.initialModeText;
      return report;
    }

    modeBtn.click();
    await sleep(700);

    let modelItem = document.querySelector(`gem-menu-item[data-test-id="${spec.testId}"], button[data-test-id="${spec.testId}"]`);
    if (!modelItem) {
      modelItem = Array.from(document.querySelectorAll('gem-menu-item, [role="menuitem"], [role="menuitemradio"]'))
        .find((el) => isVisible(el) && spec.regex.test(el.innerText || ''));
    }

    if (modelItem) {
      if (modelItem.getAttribute('aria-disabled') === 'true') {
        pressEscape();
        const err = new Error(`E_BRIDGE_202_MODEL_DISABLED: Model ${spec.label} is disabled/locked!`);
        err.code = 'E_BRIDGE_202';
        throw err;
      }
      if (modelItem.getAttribute('aria-checked') !== 'true') {
        modelItem.click();
        report.modelSelected = true;
        await sleep(900);
      } else {
        report.modelSelected = true;
      }
    }

    modeBtn = getModeBtn();
    const afterModelText = modeBtn ? (modeBtn.innerText || '').replace(/\s+/g, ' ').trim() : '';
    if (checkMatched(afterModelText)) {
      report.thinkingSelected = true;
      report.finalModeText = afterModelText;
      pressEscape();
      return report;
    }

    const menuOpen = document.querySelectorAll('gem-menu, [role="menu"]').length > 0;
    if (!menuOpen && modeBtn) {
      modeBtn.click();
      await sleep(700);
    }

    const thinkingTrigger = Array.from(document.querySelectorAll('gem-menu-item, [role="menuitem"]'))
      .find((el) => isVisible(el) && /Cấp độ tư duy|Thinking level/i.test(el.innerText || ''));

    if (thinkingTrigger) {
      triggerHover(thinkingTrigger);
      await sleep(700);
      const thinkingRe = Dom.thinkingItemRegex(targetThinking);

      const findThinkingItem = () => Array.from(document.querySelectorAll('gem-menu-item, [role="menuitem"], [role="menuitemradio"], button'))
        .find((el) => el !== thinkingTrigger && isVisible(el) && thinkingRe.test(el.innerText || ''));

      let thinkingItem = findThinkingItem();
      if (!thinkingItem) {
        thinkingTrigger.click();
        await sleep(600);
        thinkingItem = findThinkingItem();
      }
      if (thinkingItem) {
        if (thinkingItem.getAttribute('aria-checked') !== 'true') {
          thinkingItem.click();
          report.thinkingSelected = true;
          await sleep(800);
        } else {
          report.thinkingSelected = true;
          pressEscape();
          await sleep(300);
        }
      } else {
        pressEscape();
      }
    } else {
      pressEscape();
    }

    modeBtn = getModeBtn();
    report.finalModeText = modeBtn ? (modeBtn.innerText || '').replace(/\s+/g, ' ').trim() : '';

    const preSend = Dom.classifyPreSend(modelKey, targetThinking, report.finalModeText);
    if (preSend) {
      const err = new Error(preSend.reason);
      err.code = preSend.code;
      throw err;
    }
    return report;
  }

  function handleMcpPermissionPrompts() {
    const allowRegex = /^(Luôn cho phép|Always allow|Allow always)$/i;
    const ctxRegex = /(Solo-Code-MCP|Cho phép Gemini|Allow Gemini|list roots|read file|read code batch|search code|list symbols|git audit)/i;
    const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const btn of btns) {
      if (!isVisible(btn)) continue;
      const label = ((btn.innerText || '') + ' ' + (btn.getAttribute('aria-label') || '')).trim();
      if (!allowRegex.test(label)) continue;
      let probe = btn.closest('model-response, mat-card, [role="dialog"], .tool-confirmation, .extension-permission, div');
      for (let hop = 0; hop < 4 && probe; hop++) {
        if (ctxRegex.test(probe.innerText || '')) {
          btn.click();
          return true;
        }
        probe = probe.parentElement;
      }
    }
    return false;
  }

  function extractRichMarkdown() {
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
        const lang = langMatch ? langMatch[1] : '';
        const codeText = (codeEl ? codeEl.innerText : node.innerText).replace(/\n+$/, '');
        return `\n\`\`\`${lang}\n${codeText}\n\`\`\`\n\n`;
      }
      if (tag === 'code' && (!node.parentElement || node.parentElement.tagName.toLowerCase() !== 'pre')) {
        return `\`${node.innerText}\``;
      }
      if (tag === 'table') {
        const rows = Array.from(node.querySelectorAll('tr'));
        if (rows.length === 0) return '';
        const mdRows = [];
        rows.forEach((tr, rowIdx) => {
          const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
            (c.innerText || '').trim().replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|')
          );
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
  }

  function verifyPostResponseModel(targetModel, targetThinking, elapsedSec, promptLen, msgLen, strictNeon, initHdCount) {
    const modeBtn = document.querySelector(Dom.MODE_BUTTON_SELECTOR);
    const modeText = modeBtn ? (modeBtn.innerText || '').replace(/\s+/g, ' ').trim() : '';
    const thoughtsCount = document.querySelectorAll(Dom.THOUGHTS_SELECTOR).length;
    const containers = Array.from(document.querySelectorAll(Dom.RESPONSE_CONTAINER_SELECTOR));
    const lastResp = containers.length > 0 ? containers[containers.length - 1] : null;
    const footerNodes = lastResp ? Array.from(lastResp.querySelectorAll(Dom.FOOTER_SELECTOR)) : [];
    const footerText = footerNodes.map((n) => ((n.innerText || '') + ' ' + (n.getAttribute('aria-label') || '')).trim()).join(' | ');
    const hdNodes = Array.from(document.querySelectorAll(Dom.BANNER_SCAN_SELECTOR)).filter((el) => {
      if (!isVisible(el)) return false;
      const text = (el.innerText || '').trim();
      if (!text || text.length > Dom.BANNER_MAX_TEXT || !HIGH_DEMAND_RE.test(text)) return false;
      return !Array.from(el.children).some((ch) => HIGH_DEMAND_RE.test((ch.innerText || '').trim()));
    });
    const highDemandText = hdNodes.length > 0 ? (hdNodes[hdNodes.length - 1].innerText || '').replace(/\s+/g, ' ').trim() : '';

    const snapshot = { modeText, thoughtsCount, footerText, highDemandCount: hdNodes.length, highDemandText };
    const verdict = Dom.classifyPostResponse(snapshot, {
      targetModel,
      targetThinking,
      elapsedSec,
      promptLen,
      msgLen,
      strictNeon,
      initHighDemandCount: initHdCount,
      rpcDowngradeHint
    });
    return { ...snapshot, ...verdict };
  }

  function pasteIntoEditor(editor, text) {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const evt = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    editor.dispatchEvent(evt);
  }

  (async () => {
    try {
      const jobResp = await hostHttp(`/job/${encodeURIComponent(jobId)}`);
      if (!jobResp.ok || !jobResp.json) return;
      const job = jobResp.json;
      await sleep(2500);

      const auth = checkAuthDom();
      if (!auth.loggedIn) {
        await hostHttp(`/result/${encodeURIComponent(jobId)}`, 'POST', {
          success: false,
          errorCode: 'E_BRIDGE_102',
          error: `E_BRIDGE_102_AUTH_EXPIRED: ${auth.reason}`,
          auth
        });
        return;
      }

      if (job.isNewChat && !job.isContinue && location.pathname !== '/app') {
        const newBtn = document.querySelector('a[aria-label*="Cuộc trò chuyện mới"], button[aria-label*="Cuộc trò chuyện mới"], a[aria-label*="New chat"], button[aria-label*="New chat"], [data-test-id*="new-chat"]');
        if (newBtn) {
          newBtn.click();
          await sleep(1200);
        }
      }

      const modeReport = await ensureModelMode(job.targetThinking, job.targetModel);
      await hostHttp(`/progress/${encodeURIComponent(jobId)}`, 'POST', {
        event: 'MODE_LOCKED',
        modeText: modeReport.finalModeText,
        account: auth.account
      });

      let editor = null;
      for (let i = 0; i < 30; i++) {
        editor = document.querySelector('rich-textarea div.ql-editor, div.ql-editor[contenteditable="true"]');
        if (editor && isVisible(editor)) break;
        await sleep(500);
      }
      if (!editor) throw new Error('Gemini editor input not found');

      const initMsgCount = document.querySelectorAll('message-content, .model-response-text, [data-test-id="model-response"]').length;
      const initHdCount = countHighDemandBanners();

      editor.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      await sleep(250);

      const rawPrompt = String(job.finalPrompt || '');
      const cleanPrompt = job.withMcp
        ? rawPrompt.replace(/^\s*`@?Solo-Code-MCP`?\s*/i, '').trimStart()
        : rawPrompt;
      const mcpFallbackText = `@Solo-Code-MCP ${cleanPrompt}`;

      if (job.withMcp) {
        pasteIntoEditor(editor, '@Solo-Code-MCP ');
        await sleep(450);
        const chipOk = Boolean(editor.querySelector('[data-at-mention-chip="true"], .inline-chip'));
        if (chipOk) {
          pasteIntoEditor(editor, ` ${cleanPrompt}`);
          await sleep(500);
        } else {
          document.execCommand('selectAll', false, null);
          document.execCommand('delete', false, null);
          await sleep(150);
          pasteIntoEditor(editor, mcpFallbackText);
          await sleep(500);
        }
      } else {
        pasteIntoEditor(editor, cleanPrompt);
        await sleep(500);
      }

      if ((editor.innerText || '').trim().length < 5) {
        document.execCommand('insertText', false, job.withMcp ? mcpFallbackText : cleanPrompt);
        await sleep(500);
      }

      const chipAttached = Boolean(editor.querySelector('[data-at-mention-chip="true"], .inline-chip'));
      await hostHttp(`/progress/${encodeURIComponent(jobId)}`, 'POST', {
        event: 'PROMPT_PASTED',
        chipAttached,
        len: (editor.innerText || '').length,
        initMsgCount
      });

      const sendBtn = document.querySelector('button[aria-label*="Gửi tin nhắn"], button[aria-label*="Gửi"], button[aria-label*="Send message"], button[aria-label*="Send"], button.send-button, [data-test-id="send-button"]');
      if (sendBtn && isVisible(sendBtn)) {
        sendBtn.click();
      } else {
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      }
      await sleep(1500);

      const startTime = Date.now();
      const baseTimeoutMs = (job.timeoutSec || 600) * 1000;
      const hardCeilingMs = Math.max(baseTimeoutMs, 900 * 1000);
      let lastTextLen = 0;
      let lastGrowthTime = Date.now();
      let stableTicks = 0;
      let loopTick = 0;
      let answeredEarly = false;
      let quotaReason = null;
      let lastMcpActionTime = 0;
      let lastStatus = { isGenerating: false, msgCount: 0, msgLen: 0, hasNewResponse: false };

      while ((Date.now() - startTime) < hardCeilingMs) {
        await sleep(3000);
        loopTick++;
        const elapsedMs = Date.now() - startTime;
        const elapsed = Math.round(elapsedMs / 1000);

        if (job.withMcp && handleMcpPermissionPrompts()) {
          await hostHttp(`/progress/${encodeURIComponent(jobId)}`, 'POST', { event: 'MCP_ALLOW', elapsed });
          lastGrowthTime = Date.now();
          lastMcpActionTime = Date.now();
          answeredEarly = false;
          await sleep(1200);
          continue;
        }

        const domQuota = checkDOMQuota(initHdCount);
        if (domQuota.exceeded) {
          quotaReason = domQuota.reason;
          await hostHttp(`/progress/${encodeURIComponent(jobId)}`, 'POST', { event: 'QUOTA_OR_DOWNGRADE', elapsed, reason: quotaReason, isDowngrade: domQuota.isDowngrade });
          break;
        }

        const isGenerating = Array.from(document.querySelectorAll('button[aria-label*="Ngừng"], button[aria-label*="Dừng"], button[aria-label*="Stop"], button.stop-button, [data-test-id="stop-button"]')).some(isVisible);
        const hasAnswerNow = Array.from(document.querySelectorAll('button, [role="button"]')).some((el) => isVisible(el) && /Trả lời ngay|Answer now/i.test((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')));
        const msgEls = Array.from(document.querySelectorAll('message-content, .model-response-text, [data-test-id="model-response"]'));
        const hasNewResponse = msgEls.length > initMsgCount;
        const lastMsg = hasNewResponse ? msgEls[msgEls.length - 1] : null;
        const msgText = lastMsg ? (lastMsg.innerText || '').trim() : '';

        lastStatus = { isGenerating, hasAnswerNow, msgCount: msgEls.length, hasNewResponse, msgLen: msgText.length };

        if (lastStatus.msgLen > lastTextLen) {
          lastTextLen = lastStatus.msgLen;
          lastGrowthTime = Date.now();
          stableTicks = 0;
        }

        if (loopTick % 2 === 0 || loopTick <= 4) {
          await hostHttp(`/progress/${encodeURIComponent(jobId)}`, 'POST', {
            event: 'TICK',
            elapsed,
            isGenerating,
            msgCount: lastStatus.msgCount,
            hasNewResponse,
            msgLen: lastStatus.msgLen
          });
        }

        // Avoid interrupting long Thinking + MCP tool-call loops at 90s; only use as late fallback (>= 360s).
        const answerNowThresholdSec = Math.max(360, Math.round(baseTimeoutMs / 1000) - 60);
        if (elapsed >= answerNowThresholdSec && !answeredEarly && hasAnswerNow && lastStatus.msgLen === 0) {
          const ansBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => isVisible(el) && /Trả lời ngay|Answer now/i.test((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')));
          if (ansBtn) ansBtn.click();
          answeredEarly = true;
          lastGrowthTime = Date.now();
        }

        const mcpSilentMs = Date.now() - Math.max(startTime, lastMcpActionTime);
        if (mcpSilentMs >= 210000 && lastStatus.msgLen === 0 && !isGenerating) break;

        const minLen = job.raw ? 1 : 151;
        if (!isGenerating && hasNewResponse && lastStatus.msgLen >= minLen) {
          stableTicks++;
          if (stableTicks >= 3) break;
        } else {
          stableTicks = 0;
        }

        const idleMs = Date.now() - lastGrowthTime;
        if (elapsedMs >= baseTimeoutMs && (!isGenerating || idleMs > 60000)) break;
      }

      if (quotaReason) {
        const isDowngrade = /E_BRIDGE_203|HIGH_DEMAND|RPC_DOWNGRADE/i.test(quotaReason);
        await hostHttp(`/result/${encodeURIComponent(jobId)}`, 'POST', {
          success: false,
          errorCode: isDowngrade ? 'E_BRIDGE_203' : 'E_BRIDGE_201',
          error: quotaReason,
          auth
        });
        return;
      }

      const totalElapsedSec = Math.round((Date.now() - startTime) / 1000);
      const markdown = extractRichMarkdown();
      const postCheck = verifyPostResponseModel(
        job.targetModel,
        job.targetThinking,
        totalElapsedSec,
        cleanPrompt.length,
        markdown.length,
        job.strictNeon,
        initHdCount
      );

      if (postCheck.downgraded) {
        await hostHttp(`/result/${encodeURIComponent(jobId)}`, 'POST', {
          success: false,
          errorCode: 'E_BRIDGE_203',
          error: postCheck.reason || 'E_BRIDGE_203_POST_SILENT_DOWNGRADE',
          auth,
          postCheck
        });
        return;
      }

      const syncStart = Date.now();
      let finalChatUrl = location.href;
      while ((Date.now() - syncStart) < 10000) {
        finalChatUrl = location.href;
        if (finalChatUrl.startsWith('https://gemini.google.com/app/') && finalChatUrl !== 'https://gemini.google.com/app') {
          break;
        }
        await sleep(1000);
      }

      const fenceCount = (markdown.match(/```/g) || []).length;
      const isTruncated = Boolean(lastStatus.isGenerating || fenceCount % 2 !== 0);

      await hostHttp(`/result/${encodeURIComponent(jobId)}`, 'POST', {
        success: true,
        markdown,
        chatUrl: finalChatUrl,
        modeText: modeReport.finalModeText,
        thoughtsCount: postCheck.thoughtsCount,
        warning: postCheck.warning,
        isTruncated,
        totalElapsedSec,
        auth,
        chipAttached
      });
    } catch (err) {
      await hostHttp(`/result/${encodeURIComponent(jobId)}`, 'POST', {
        success: false,
        errorCode: err.code || 'E_BRIDGE_EXT_ERR',
        error: err.message || String(err)
      });
    } finally {
      await sleep(300);
      try { chrome.runtime.sendMessage({ type: 'NEON_CLOSE_SELF_TAB' }); } catch (_) {}
    }
  })();
})();
