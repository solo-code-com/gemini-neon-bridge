chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'NEON_HTTP') {
    const { port, path, method = 'GET', payload } = msg;
    const portNum = Number(port);
    // Chan content script (hoac ma bi chen) dung service worker lam proxy toi
    // bat ky dich nao tren may: chi cho 127.0.0.1, port hop le, va 3 endpoint cua bridge.
    const SAFE_PATH_RE = /^\/(?:job|progress|result)\/[0-9a-f]{32}(?:\?neon_nonce=[0-9a-f]{64})?$/;
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535 ||
        typeof path !== 'string' || !SAFE_PATH_RE.test(path)) {
      sendResponse({ ok: false, error: 'Blocked: invalid port or path' });
      return false;
    }
    const url = `http://127.0.0.1:${portNum}${path}`;
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json' }
    };
    if (payload !== undefined) {
      opts.body = JSON.stringify(payload);
    }
    fetch(url, opts)
      .then(async (res) => {
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        sendResponse({ ok: res.ok, status: res.status, json, text });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'NEON_CLOSE_SELF_TAB') {
    if (sender && sender.tab && typeof sender.tab.id === 'number') {
      chrome.tabs.remove(sender.tab.id).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
