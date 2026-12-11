const path = require('path');
const { EXTENSION_DIR } = require('./paths');

// Một nguồn sự thật duy nhất cho selector + cây quyết định chống hạ cấp
// (dùng chung với extension qua UMD-lite, không cần bundler).
const NeonDom = require(path.join(EXTENSION_DIR, 'shared', 'gemini-dom.js'));
const { MODEL_SELECTORS } = NeonDom;

class QuotaTelemetryEngine {
  constructor() {
    this.quotaExceeded = false;
    this.quotaReason = null;
    this.silentDowngraded = false;
    this.authExpired = false;
    this.rpcDowngradeHint = null;
  }

  attachNetworkWatcher(page) {
    page.on('response', async (response) => {
      try {
        const status = response.status();
        const url = response.url();
        if (status === 429) {
          this.quotaExceeded = true;
          this.quotaReason = `HTTP 429 Too Many Requests (${url.slice(0, 80)})`;
          return;
        }
        if (url.includes('StreamGenerate') || url.includes('batchexecute')) {
          if (status >= 400) {
            this.quotaExceeded = true;
            this.quotaReason = `RPC Error HTTP ${status} (${url.slice(0, 80)})`;
            return;
          }
          try {
            const text = await response.text();
            if (/QUOTA_EXCEEDED|RATE_LIMIT_EXCEEDED|RESOURCE_EXHAUSTED/i.test(text)) {
              if (url.includes('StreamGenerate') || status >= 400 || /"error"|code: 429|code: 8/i.test(text)) {
                this.quotaExceeded = true;
                this.quotaReason = 'RPC Stream returned RESOURCE_EXHAUSTED / QUOTA_EXCEEDED';
              }
            }
          } catch (_) {}
        }
      } catch (_) {}
    });
  }

  async checkAuth(page) {
    return await page.evaluate(() => {
      if (window.location.href.includes('accounts.google.com')) {
        return { loggedIn: false, reason: 'Redirected to Google Accounts login page', account: null };
      }
      const candidates = Array.from(document.querySelectorAll('a[href*="accounts.google.com/ServiceLogin"], a[aria-label="Sign in"], a[aria-label="Đăng nhập"], [data-test-id="sidenav-error-action-link"], button, a'));
      const visibleSignIn = candidates.some((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const text = (el.innerText || '').trim();
        const aria = (el.getAttribute('aria-label') || '').trim();
        const href = el.getAttribute('href') || '';
        const testId = el.getAttribute('data-test-id') || '';
        return /^(Sign in|Đăng nhập)$/i.test(text) || /^(Sign in|Đăng nhập)$/i.test(aria) || href.includes('ServiceLogin') || testId === 'sidenav-error-action-link';
      });
      if (visibleSignIn) return { loggedIn: false, reason: 'Sign-in button visible (Guest Mode)', account: null };
      const accountEl = document.querySelector('a[aria-label*="Google Account"], a[aria-label*="Tài khoản Google"], button[aria-label*="Google Account"], button[aria-label*="Tài khoản Google"], img.gb_P, [data-ogsr-up]');
      const accountLabel = accountEl ? (accountEl.getAttribute('aria-label') || 'Google Account Active') : null;
      return { loggedIn: Boolean(accountLabel), reason: accountLabel ? 'Authenticated' : 'No Google Account avatar detected', account: accountLabel };
    });
  }

  async countHighDemandBanners(page) {
    return await page.evaluate(({ patternSrc, scanSel, maxText }) => {
      const re = new RegExp(patternSrc, 'i');
      return Array.from(document.querySelectorAll(scanSel)).filter((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const text = (el.innerText || '').trim();
        if (!text || text.length > maxText || !re.test(text)) return false;
        return !Array.from(el.children).some((ch) => re.test((ch.innerText || '').trim()));
      }).length;
    }, { patternSrc: NeonDom.HIGH_DEMAND_PATTERN, scanSel: NeonDom.BANNER_SCAN_SELECTOR, maxText: NeonDom.BANNER_MAX_TEXT }).catch(() => 0);
  }

  async checkDOMQuota(page, initHighDemandCount = 0) {
    if (this.quotaExceeded) return { exceeded: true, reason: this.quotaReason, isDowngrade: this.silentDowngraded };
    const sel = {
      scan: NeonDom.BANNER_SCAN_SELECTOR,
      quota: NeonDom.QUOTA_ALERT_SELECTOR,
      error: NeonDom.RESPONSE_ERROR_SELECTOR
    };
    const domResult = await page.evaluate(({ initHdCount, hdPatternSrc, quotaPatternSrc, s, maxText }) => {
      const quotaRegex = new RegExp(quotaPatternSrc, 'i');
      const hdRegex = new RegExp(hdPatternSrc, 'i');
      const hdNodes = Array.from(document.querySelectorAll(s.scan)).filter((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const text = (el.innerText || '').trim();
        if (!text || text.length > maxText || !hdRegex.test(text)) return false;
        return !Array.from(el.children).some((ch) => hdRegex.test((ch.innerText || '').trim()));
      });
      if (hdNodes.length > initHdCount) {
        const latestText = (hdNodes[hdNodes.length - 1].innerText || '').replace(/\s+/g, ' ').trim();
        return { exceeded: true, isDowngrade: true, reason: `E_BRIDGE_203_HIGH_DEMAND_FALLBACK: "${latestText.slice(0, 120)}"` };
      }
      for (const el of document.querySelectorAll(s.quota)) {
        const text = (el.innerText || '').trim();
        if (quotaRegex.test(text)) return { exceeded: true, isDowngrade: false, reason: `DOM Alert: "${text.slice(0, 100)}"` };
      }
      for (const el of document.querySelectorAll(s.error)) {
        const text = (el.innerText || '').trim();
        if (quotaRegex.test(text)) return { exceeded: true, isDowngrade: false, reason: `Response Error Block: "${text.slice(0, 100)}"` };
      }
      return { exceeded: false, isDowngrade: false, reason: null };
    }, {
      initHdCount: initHighDemandCount,
      hdPatternSrc: NeonDom.HIGH_DEMAND_PATTERN,
      quotaPatternSrc: NeonDom.QUOTA_ALERT_PATTERN,
      s: sel,
      maxText: NeonDom.BANNER_MAX_TEXT
    });

    if (domResult.exceeded) {
      this.quotaExceeded = true;
      this.quotaReason = domResult.reason;
      if (domResult.isDowngrade) this.silentDowngraded = true;
    }
    return domResult;
  }

  async ensureModelMode(page, targetThinking = 'high', targetModel = 'neon') {
    const modelKey = (targetModel || 'neon').toLowerCase();
    const spec = MODEL_SELECTORS[modelKey] || MODEL_SELECTORS.neon;
    const report = { initialModeText: '', modelSelected: false, thinkingSelected: false, finalModeText: '', targetModel: modelKey, targetThinking };

    const chatTab = page.locator('button:has-text("Cuộc trò chuyện"), [role="tab"]:has-text("Cuộc trò chuyện"), button:has-text("Chat"), [role="tab"]:has-text("Chat")').first();
    if (await chatTab.count() > 0) {
      try { await chatTab.click({ timeout: 2000 }); await page.waitForTimeout(600); } catch (_) {}
    }

    const modeBtn = page.locator(NeonDom.MODE_BUTTON_SELECTOR).first();
    if (await modeBtn.count() === 0) {
      report.finalModeText = 'Mode button not found';
      return report;
    }

    report.initialModeText = ((await modeBtn.innerText()) || '').replace(/\s+/g, ' ').trim();
    await modeBtn.click();
    await page.waitForTimeout(800);

    let modelLocator = page.locator(`gem-menu-item[data-test-id="${spec.testId}"]`).first();
    if (await modelLocator.count() === 0) {
      modelLocator = page.locator('gem-menu-item, [role="menuitem"], [role="menuitemradio"]').filter({ hasText: spec.regex }).first();
    }

    if (await modelLocator.count() > 0) {
      if (await modelLocator.getAttribute('aria-disabled') === 'true') {
        await page.keyboard.press('Escape');
        const err = new Error(`E_BRIDGE_202_MODEL_DISABLED: Model ${spec.label} is disabled!`);
        err.code = 'E_BRIDGE_202';
        this.quotaExceeded = true;
        this.quotaReason = err.message;
        throw err;
      }
      if (await modelLocator.getAttribute('aria-checked') !== 'true') {
        await modelLocator.click();
        report.modelSelected = true;
        await page.waitForTimeout(1000);
        await modeBtn.click();
        await page.waitForTimeout(800);
      } else {
        report.modelSelected = true;
      }
    }

    const currentModeText = NeonDom.normalizeModeText(await modeBtn.innerText());
    const wantLow = targetThinking === 'low';
    const wantMed = targetThinking === 'medium';

    if (NeonDom.modeAlreadyMatched(modelKey, targetThinking, currentModeText)) {
      report.thinkingSelected = true;
      report.finalModeText = currentModeText;
      await page.keyboard.press('Escape').catch(() => {});
      return report;
    }

    if (await page.locator('gem-menu, [role="menu"]').count() === 0) {
      await modeBtn.click();
      await page.waitForTimeout(700);
    }

    const thinkingTrigger = page.locator('gem-menu-item').filter({ hasText: /Cấp độ tư duy|Thinking level/i }).first();
    if (await thinkingTrigger.count() > 0) {
      await thinkingTrigger.hover();
      await page.waitForTimeout(700);
      const thinkingRegex = NeonDom.thinkingItemRegex(targetThinking);
      const thinkingItem = page.locator('gem-menu-item').filter({ hasText: thinkingRegex }).first();
      if (await thinkingItem.count() > 0) {
        if (!(await thinkingItem.isVisible().catch(() => false))) {
          await thinkingTrigger.click().catch(() => {});
          await page.waitForTimeout(600);
        }
        if (await thinkingItem.getAttribute('aria-checked') !== 'true') {
          await thinkingItem.click();
          report.thinkingSelected = true;
          await page.waitForTimeout(800);
        } else {
          report.thinkingSelected = true;
          await page.keyboard.press('Escape');
          await page.waitForTimeout(400);
        }
      } else {
        await page.keyboard.press('Escape');
      }
    } else {
      await page.keyboard.press('Escape');
    }

    report.finalModeText = NeonDom.normalizeModeText(await modeBtn.innerText());
    const preSend = NeonDom.classifyPreSend(modelKey, targetThinking, report.finalModeText);
    if (preSend) {
      const err = new Error(preSend.reason);
      err.code = preSend.code;
      this.silentDowngraded = true;
      this.quotaReason = err.message;
      // Chỉ hạ cấp model mới coi là "hết quota" trong nội bộ engine (tương thích hành vi cũ);
      // hạ cấp mức tư duy thì chỉ cảnh báo.
      if (preSend.reason.includes('SILENT_DOWNGRADE')) this.quotaExceeded = true;
      throw err;
    }
    return report;
  }

  async verifyPostResponseModel(page, { targetModel = 'neon', targetThinking = 'high', elapsedSec = 0, promptLen = 0, msgLen = 0, strictNeon = true, initHighDemandCount = 0 } = {}) {
    // Trích DOM -> snapshot thuần dữ liệu, rồi giao cho lõi dùng chung quyết định.
    const sel = {
      mode: NeonDom.MODE_BUTTON_SELECTOR,
      thoughts: NeonDom.THOUGHTS_SELECTOR,
      containers: NeonDom.RESPONSE_CONTAINER_SELECTOR,
      footer: NeonDom.FOOTER_SELECTOR,
      scan: NeonDom.BANNER_SCAN_SELECTOR
    };
    const snapshot = await page.evaluate(({ hdPatternSrc, s, maxText }) => {
      const hdRegex = new RegExp(hdPatternSrc, 'i');
      const modeBtn = document.querySelector(s.mode);
      const modeText = modeBtn ? (modeBtn.innerText || '').replace(/\s+/g, ' ').trim() : '';
      const thoughtEls = document.querySelectorAll(s.thoughts);
      const containers = Array.from(document.querySelectorAll(s.containers));
      const lastResp = containers.length > 0 ? containers[containers.length - 1] : null;
      const footerNodes = lastResp ? Array.from(lastResp.querySelectorAll(s.footer)) : [];
      const footerText = footerNodes.map((n) => ((n.innerText || '') + ' ' + (n.getAttribute('aria-label') || '')).trim()).join(' | ');
      const hdNodes = Array.from(document.querySelectorAll(s.scan)).filter((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const text = (el.innerText || '').trim();
        if (!text || text.length > maxText || !hdRegex.test(text)) return false;
        return !Array.from(el.children).some((ch) => hdRegex.test((ch.innerText || '').trim()));
      });
      const highDemandText = hdNodes.length > 0 ? (hdNodes[hdNodes.length - 1].innerText || '').replace(/\s+/g, ' ').trim() : '';
      return { modeText, thoughtsCount: thoughtEls.length, footerText, highDemandCount: hdNodes.length, highDemandText };
    }, { hdPatternSrc: NeonDom.HIGH_DEMAND_PATTERN, s: sel, maxText: NeonDom.BANNER_MAX_TEXT });

    const verdict = NeonDom.classifyPostResponse(snapshot, {
      targetModel,
      targetThinking,
      elapsedSec,
      promptLen,
      msgLen,
      strictNeon,
      initHighDemandCount,
      rpcDowngradeHint: this.rpcDowngradeHint
    });
    return { ...snapshot, ...verdict };
  }
}

module.exports = { QuotaTelemetryEngine, MODEL_SELECTORS };
