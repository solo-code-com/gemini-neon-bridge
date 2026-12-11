"""Smoke test OAuth 2.1 + MCP qua domain đã deploy (stdlib, không cần cài thêm).

Kiểm tra đúng chuỗi mà Gemini Web sẽ đi:
  metadata -> DCR -> authorize (PKCE) -> token -> initialize -> tools/list

Dùng:
  python smoke_oauth.py
  BASE=https://mcp.example.com python smoke_oauth.py

Lưu ý: phải gửi User-Agent giống browser, nếu không Cloudflare Bot Fight Mode
trả 403 / "error code: 1010".
"""
import base64
import hashlib
import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("BASE", "https://mcp.starcraft.site").rstrip("/")

# Google là client duy nhất được allowlist cho redirect_uri; test chỉ đọc `code`
# trong Location header nên không cần host thật.
REDIRECT = "https://oauth-redirect.googleusercontent.com/r/neon-smoke"

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_(method, url, body=None, headers=None, follow=True):
    data = None
    h = {"User-Agent": UA}
    h.update(headers or {})
    if body is not None:
        data = json.dumps(body).encode()
        h.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    opener = urllib.request.build_opener() if follow else urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=30) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read().decode()


def main():
    ok = True

    status, _, _ = request_("GET", BASE + "/.well-known/oauth-protected-resource/mcp")
    print(f"1. protected-resource metadata -> {status}")
    ok &= status == 200

    status, _, text = request_("POST", BASE + "/register", {
        "client_name": "neon-smoke",
        "redirect_uris": [REDIRECT],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "client_secret_post",
    })
    print(f"2. /register -> {status}")
    if status not in (200, 201):
        print("   body:", text[:400])
        return 1
    client = json.loads(text)
    client_id = client["client_id"]
    client_secret = client.get("client_secret", "")

    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()
    ).decode().rstrip("=")
    query = urllib.parse.urlencode({
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": REDIRECT,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": "smoke-state",
    })
    status, headers, text = request_("GET", BASE + "/authorize?" + query, follow=False)
    location = headers.get("location", "")
    print(f"3. /authorize -> {status}")
    if status not in (301, 302, 303, 307) or not location:
        print("   body:", text[:300])
        return 1
    params = urllib.parse.parse_qs(urllib.parse.urlparse(location).query)
    code = (params.get("code") or [""])[0]
    ok &= params.get("state") == ["smoke-state"] and bool(code)

    form = urllib.parse.urlencode({
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": REDIRECT,
        "client_id": client_id,
        "client_secret": client_secret,
        "code_verifier": verifier,
    }).encode()
    req = urllib.request.Request(
        BASE + "/token",
        data=form,
        headers={"Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            status, text = resp.status, resp.read().decode()
    except urllib.error.HTTPError as exc:
        status, text = exc.code, exc.read().decode()
    print(f"4. /token -> {status}")
    if status != 200:
        print("   body:", text[:400])
        return 1
    token = json.loads(text)
    ok &= bool(token.get("access_token")) and bool(token.get("refresh_token"))

    auth = {
        "Authorization": "Bearer " + token["access_token"],
        "Accept": "application/json, text/event-stream",
    }
    status, headers, text = request_("POST", BASE + "/mcp", {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "smoke", "version": "0"},
        },
    }, headers=auth)
    print(f"5. initialize -> {status}")
    if status != 200:
        print("   body:", text[:400])
        return 1
    session = headers.get("mcp-session-id")
    if session:
        auth["Mcp-Session-Id"] = session
    request_("POST", BASE + "/mcp", {"jsonrpc": "2.0", "method": "notifications/initialized"}, headers=auth)

    status, _, text = request_("POST", BASE + "/mcp", {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, headers=auth)
    names = []
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("data:"):
            line = line[5:].strip()
        if not line.startswith("{"):
            continue
        try:
            payload = json.loads(line)
        except ValueError:
            continue
        for tool in (payload.get("result") or {}).get("tools", []) or []:
            names.append(tool["name"])
    print(f"6. tools/list -> {status}, {len(names)} tools: {', '.join(sorted(names))}")
    ok &= status == 200 and len(names) > 0

    print("\nRESULT:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
