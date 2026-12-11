"""Kiểm thử OAuth 2.1 authorization server (Phase 1).

Chạy trong venv có fastmcp + httpx:
    mcp-server\\.venv\\Scripts\\python.exe -m pytest mcp-server\\test_oauth.py -q

Nếu thiếu dependency, cả file được skip (không làm đỏ bộ test của môi trường tối giản).
"""
from __future__ import annotations

import base64
import hashlib
import secrets
import sys
from pathlib import Path

import pytest

pytest.importorskip("fastmcp")
pytest.importorskip("httpx")
pytest.importorskip("starlette")

sys.path.insert(0, str(Path(__file__).parent))

from fastmcp import FastMCP  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402

from oauth_provider import FileBackedOAuthProvider, RedirectNotAllowed  # noqa: E402

BASE = "https://neon-test.example.com"
GOOD_REDIRECT = "https://oauth-redirect.googleusercontent.com/r/neon-bridge-test"


def _pkce() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(48)).decode().rstrip("=")
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return verifier, challenge


@pytest.fixture
def provider(tmp_path):
    return FileBackedOAuthProvider(
        base_url=BASE,
        state_file=tmp_path / "oauth_state.json",
        audit_file=tmp_path / "audit.log",
    )


@pytest.fixture
def client(provider):
    mcp = FastMCP(name="test-server", auth=provider)

    @mcp.tool
    def ping() -> str:
        return "pong"

    app = mcp.http_app(path="/mcp")
    with TestClient(app) as c:
        yield c, provider


def _register(client, redirect_uri=GOOD_REDIRECT):
    return client.post(
        "/register",
        json={
            "redirect_uris": [redirect_uri],
            "client_name": "Gemini Test",
            "token_endpoint_auth_method": "client_secret_post",
        },
    )


def _authorize(client, client_id, redirect_uri=GOOD_REDIRECT, challenge="x" * 43):
    return client.get(
        "/authorize",
        params={
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": "abc123",
        },
        follow_redirects=False,
    )


def _mcp_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }


# --------------------------------------------------------------- metadata
def test_metadata_du_cho_gemini(client):
    c, _ = client
    r = c.get("/.well-known/oauth-authorization-server")
    assert r.status_code == 200, r.text
    md = r.json()
    assert md["authorization_endpoint"] == f"{BASE}/authorize"
    assert md["token_endpoint"] == f"{BASE}/token"
    assert md["registration_endpoint"] == f"{BASE}/register"
    assert md["revocation_endpoint"] == f"{BASE}/revoke"
    assert md["response_types_supported"] == ["code"]
    assert "S256" in md["code_challenge_methods_supported"]
    assert "refresh_token" in md["grant_types_supported"]


def test_protected_resource_metadata(client):
    c, _ = client
    r = c.get("/.well-known/oauth-protected-resource/mcp")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["resource"] == f"{BASE}/mcp"
    assert body["authorization_servers"] == [f"{BASE}/"]
    assert "header" in body["bearer_methods_supported"]


# ------------------------------------------------------------ chặn truy cập
def test_mcp_khong_co_token_thi_401(client):
    c, _ = client
    r = c.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
        headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream"},
    )
    assert r.status_code == 401, f"phai 401, nhan {r.status_code}: {r.text[:200]}"


def test_mcp_token_bia_thi_401(client):
    c, _ = client
    r = c.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
        headers=_mcp_headers("test_access_token_bia"),
    )
    assert r.status_code == 401


# ---------------------------------------------------------------- DCR
def test_dcr_redirect_google_duoc_chap_nhan(client):
    c, _ = client
    r = _register(c)
    assert r.status_code in (200, 201), r.text
    body = r.json()
    assert body["client_id"]
    assert body.get("client_secret")


@pytest.mark.parametrize(
    "bad_redirect",
    [
        "https://evil.example/callback",
        "http://127.0.0.1:9999/cb",
        "https://oauth-redirect.googleusercontent.com.evil.com/r/x",
    ],
)
def test_dcr_redirect_la_bi_tu_choi(client, bad_redirect):
    c, _ = client
    r = _register(c, redirect_uri=bad_redirect)
    assert r.status_code >= 400, f"phai tu choi {bad_redirect}, nhan {r.status_code}"
    assert "error" in r.text


def test_register_client_kiem_tra_truc_tiep(provider):
    from mcp.shared.auth import OAuthClientInformationFull

    info = OAuthClientInformationFull(
        client_id="x",
        redirect_uris=["https://evil.example/cb"],
        token_endpoint_auth_method="client_secret_post",
    )
    import asyncio

    with pytest.raises(RedirectNotAllowed):
        asyncio.run(provider.register_client(info))


# ------------------------------------------------------- luồng PKCE đầy đủ
def test_luong_oauth_day_du_va_goi_tool(client):
    c, _ = client
    reg = _register(c).json()
    client_id, client_secret = reg["client_id"], reg["client_secret"]
    verifier, challenge = _pkce()

    # 1. /authorize -> 302 kem code
    r = _authorize(c, client_id, challenge=challenge)
    assert r.status_code in (302, 303), r.text
    location = r.headers["location"]
    assert location.startswith(GOOD_REDIRECT)
    assert "code=" in location
    assert "state=abc123" in location
    code = location.split("code=")[1].split("&")[0]

    # 2. /token -> access + refresh
    r = c.post(
        "/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": GOOD_REDIRECT,
            "client_id": client_id,
            "client_secret": client_secret,
            "code_verifier": verifier,
        },
    )
    assert r.status_code == 200, r.text
    tok = r.json()
    assert tok["access_token"].startswith("test_access_token_")
    assert tok["refresh_token"]
    assert tok["token_type"].lower() == "bearer"

    # 3. Dùng access token gọi MCP: initialize + tools/list
    headers = _mcp_headers(tok["access_token"])
    init = c.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "test", "version": "1.0"},
            },
        },
        headers=headers,
    )
    assert init.status_code == 200, init.text
    session_id = init.headers.get("mcp-session-id")
    if session_id:
        headers["mcp-session-id"] = session_id
        c.post(
            "/mcp",
            json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            headers=headers,
        )

    listing = c.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        headers=headers,
    )
    assert listing.status_code == 200, listing.text
    assert "ping" in listing.text

    # 4. code dùng lại -> invalid_grant
    replay = c.post(
        "/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": GOOD_REDIRECT,
            "client_id": client_id,
            "client_secret": client_secret,
            "code_verifier": verifier,
        },
    )
    assert replay.status_code >= 400


def test_refresh_token_khong_xoay(client):
    c, _ = client
    reg = _register(c).json()
    verifier, challenge = _pkce()
    loc = _authorize(c, reg["client_id"], challenge=challenge).headers["location"]
    code = loc.split("code=")[1].split("&")[0]
    tok = c.post(
        "/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": GOOD_REDIRECT,
            "client_id": reg["client_id"],
            "client_secret": reg["client_secret"],
            "code_verifier": verifier,
        },
    ).json()

    r = c.post(
        "/token",
        data={
            "grant_type": "refresh_token",
            "refresh_token": tok["refresh_token"],
            "client_id": reg["client_id"],
            "client_secret": reg["client_secret"],
        },
    )
    assert r.status_code == 200, r.text
    refreshed = r.json()
    assert refreshed["access_token"] != tok["access_token"]
    # Persistent Linking: refresh token giu nguyen
    assert refreshed["refresh_token"] == tok["refresh_token"]

    # Refresh token cu van dung duoc lan nua
    r2 = c.post(
        "/token",
        data={
            "grant_type": "refresh_token",
            "refresh_token": tok["refresh_token"],
            "client_id": reg["client_id"],
            "client_secret": reg["client_secret"],
        },
    )
    assert r2.status_code == 200, r2.text


def test_revoke_lam_chet_token(client):
    c, _ = client
    reg = _register(c).json()
    verifier, challenge = _pkce()
    loc = _authorize(c, reg["client_id"], challenge=challenge).headers["location"]
    code = loc.split("code=")[1].split("&")[0]
    tok = c.post(
        "/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": GOOD_REDIRECT,
            "client_id": reg["client_id"],
            "client_secret": reg["client_secret"],
            "code_verifier": verifier,
        },
    ).json()

    r = c.post(
        "/revoke",
        data={
            "token": tok["access_token"],
            "client_id": reg["client_id"],
            "client_secret": reg["client_secret"],
        },
    )
    assert r.status_code == 200, r.text

    r2 = c.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
        headers=_mcp_headers(tok["access_token"]),
    )
    assert r2.status_code == 401, "token da revoke phai bi tu choi"


# ------------------------------------------------------------ persistence
def test_state_luu_qua_restart(tmp_path):
    state = tmp_path / "oauth_state.json"
    audit = tmp_path / "audit.log"

    p1 = FileBackedOAuthProvider(base_url=BASE, state_file=state, audit_file=audit)
    mcp = FastMCP(name="t1", auth=p1)
    app = mcp.http_app(path="/mcp")
    with TestClient(app) as c:
        reg = _register(c).json()
        verifier, challenge = _pkce()
        loc = _authorize(c, reg["client_id"], challenge=challenge).headers["location"]
        code = loc.split("code=")[1].split("&")[0]
        tok = c.post(
            "/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": GOOD_REDIRECT,
                "client_id": reg["client_id"],
                "client_secret": reg["client_secret"],
                "code_verifier": verifier,
            },
        ).json()

    assert state.exists(), "state phai duoc ghi xuong dia"

    p2 = FileBackedOAuthProvider(base_url=BASE, state_file=state, audit_file=audit)
    assert reg["client_id"] in p2.clients, "client phai song sot qua restart"
    assert tok["refresh_token"] in p2.refresh_tokens, "refresh token phai song sot qua restart"

    # Audit log co ghi su kien
    assert audit.exists()
    assert "register" in audit.read_text(encoding="utf-8")


def test_state_file_hong_khong_lam_chet_provider(tmp_path):
    state = tmp_path / "oauth_state.json"
    state.write_text("{not json", encoding="utf-8")
    p = FileBackedOAuthProvider(base_url=BASE, state_file=state, audit_file=tmp_path / "a.log")
    assert p.clients == {}
