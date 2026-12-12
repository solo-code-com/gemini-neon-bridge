"""Tests cho cleanup client/token OAuth và giới hạn số client."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))

import manage_auth  # noqa: E402


def _state():
    return {
        "version": 1,
        "savedAt": "2026-01-01T00:00:00Z",
        "clients": {
            "google-1": {"client_name": "Google", "client_id_issued_at": 1},
            "smoke-1": {"client_name": "neon-smoke", "client_id_issued_at": 2},
            "orphan-1": {"client_name": "Google", "client_id_issued_at": 3},
        },
        "access_tokens": {
            "a-live": {"client_id": "google-1", "expires_at": 10_000},
            "a-dead": {"client_id": "smoke-1", "expires_at": 1},
        },
        "refresh_tokens": {
            "r-google": {"client_id": "google-1"},
            "r-smoke": {"client_id": "smoke-1"},
        },
        "access_to_refresh": {"a-live": "r-google", "a-dead": "r-smoke"},
        "refresh_to_access": {"r-google": "a-live", "r-smoke": "a-dead"},
    }


def test_cleanup_xoa_prefix_het_han_va_mo_coi():
    state = _state()
    stats = manage_auth.cleanup_state(state, drop_prefixes=("neon-",), now=5_000)

    assert "smoke-1" not in state["clients"]
    assert "orphan-1" not in state["clients"]
    assert list(state["clients"]) == ["google-1"]

    assert list(state["access_tokens"]) == ["a-live"]
    assert list(state["refresh_tokens"]) == ["r-google"]
    assert state["access_to_refresh"] == {"a-live": "r-google"}
    assert state["refresh_to_access"] == {"r-google": "a-live"}

    assert stats["clients_removed"] == 2
    assert stats["access_removed"] == 1
    assert stats["refresh_removed"] == 1


def test_cleanup_khong_xoa_client_con_token_va_khong_co_prefix():
    state = _state()
    stats = manage_auth.cleanup_state(state, drop_prefixes=(), now=5_000)

    assert set(state["clients"]) == {"google-1", "smoke-1"}
    assert "orphan-1" not in state["clients"]
    assert stats["clients_removed"] == 1
    assert "a-live" in state["access_tokens"]


def test_cleanup_keep_newest_chi_giu_n_client_moi():
    state = {
        "version": 1,
        "savedAt": "2026-01-01T00:00:00Z",
        "clients": {
            "c-old": {"client_name": "Google", "client_id_issued_at": 1},
            "c-mid": {"client_name": "Google", "client_id_issued_at": 2},
            "c-new": {"client_name": "Google", "client_id_issued_at": 3},
        },
        "access_tokens": {
            "a-old": {"client_id": "c-old", "expires_at": 10_000},
            "a-mid": {"client_id": "c-mid", "expires_at": 10_000},
            "a-new": {"client_id": "c-new", "expires_at": 10_000},
        },
        "refresh_tokens": {
            "r-old": {"client_id": "c-old"},
            "r-mid": {"client_id": "c-mid"},
            "r-new": {"client_id": "c-new"},
        },
        "access_to_refresh": {
            "a-old": "r-old",
            "a-mid": "r-mid",
            "a-new": "r-new",
        },
        "refresh_to_access": {
            "r-old": "a-old",
            "r-mid": "a-mid",
            "r-new": "a-new",
        },
    }

    stats = manage_auth.cleanup_state(state, keep_newest=2, now=5_000)

    assert set(state["clients"]) == {"c-mid", "c-new"}
    assert set(state["access_tokens"]) == {"a-mid", "a-new"}
    assert set(state["refresh_tokens"]) == {"r-mid", "r-new"}
    assert state["access_to_refresh"] == {"a-mid": "r-mid", "a-new": "r-new"}
    assert stats["clients_removed"] == 1
    assert stats["access_removed"] == 1
    assert stats["refresh_removed"] == 1


def test_cleanup_giu_access_token_het_han_khi_duoc_yeu_cau():
    state = _state()
    manage_auth.cleanup_state(state, drop_expired_access=False, now=5_000)
    assert "a-dead" in state["access_tokens"]


def test_save_state_ghi_atomic_va_cap_nhat_savedAt(tmp_path):
    target = tmp_path / "state.json"
    state = _state()
    manage_auth.save_state(target, state)

    assert target.exists()
    assert not (tmp_path / "state.json.tmp").exists()
    loaded = manage_auth.load_state(target)
    assert loaded["savedAt"] != "2026-01-01T00:00:00Z"


def test_max_clients_mac_dinh_hop_le():
    pytest.importorskip("fastmcp")
    import oauth_provider

    assert isinstance(oauth_provider.MAX_CLIENTS, int)
    assert oauth_provider.MAX_CLIENTS >= 1


def test_load_env_local_khong_ghi_de_bien_moi_truong(tmp_path, monkeypatch):
    import os

    env_file = tmp_path / ".env.local"
    env_file.write_text("MCP_PORT=9123\nCC_TEST=abc\n", encoding="utf-8")
    monkeypatch.setenv("MCP_PORT", "9000")
    monkeypatch.delenv("CC_TEST", raising=False)

    manage_auth._load_env_local(env_file)

    assert os.environ["MCP_PORT"] == "9000"
    assert os.environ["CC_TEST"] == "abc"


@pytest.mark.parametrize(
    "raw,expected",
    [("9123", 9123), ("0", 8091), ("70000", 8091), ("abc", 8091), ("", 8091)],
)
def test_mcp_port_luon_hop_le(monkeypatch, raw, expected):
    monkeypatch.setenv("MCP_PORT", raw)
    assert manage_auth._mcp_port() == expected


def test_dcr_tu_choi_khi_vuot_max_clients(tmp_path, monkeypatch):
    pytest.importorskip("fastmcp")
    import asyncio
    import time

    from mcp.server.auth.provider import AccessToken
    from mcp.shared.auth import OAuthClientInformationFull

    from oauth_provider import FileBackedOAuthProvider, MaxClientsReached

    monkeypatch.setenv("MCP_OAUTH_ENROLL", "1")
    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=tmp_path / "state.json",
        audit_file=tmp_path / "audit.log",
        enroll_file=tmp_path / "enroll",
    )
    provider.max_clients = 1

    def client(index: int) -> OAuthClientInformationFull:
        return OAuthClientInformationFull(
            client_id=f"client-{index}",
            redirect_uris=["https://oauth-redirect.googleusercontent.com/r/app"],
        )

    asyncio.run(provider.register_client(client(1)))
    # Client duy nhat da co token -> khong duoc duoi de lay slot.
    provider.access_tokens["access-1"] = AccessToken(
        token="access-1", client_id="client-1", scopes=[], expires_at=int(time.time()) + 3600
    )
    with pytest.raises(MaxClientsReached):
        asyncio.run(provider.register_client(client(2)))


def test_enrollment_window_dong_sau_khi_client_dau_duoc_cap_token(tmp_path):
    pytest.importorskip("fastmcp")
    import asyncio
    import time

    from mcp.server.auth.provider import AccessToken
    from mcp.shared.auth import OAuthClientInformationFull

    from oauth_provider import EnrollmentClosed, FileBackedOAuthProvider

    enroll_file = tmp_path / "enroll"
    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=tmp_path / "state.json",
        audit_file=tmp_path / "audit.log",
        enroll_file=enroll_file,
    )

    def client(index: int) -> OAuthClientInformationFull:
        return OAuthClientInformationFull(
            client_id=f"client-{index}",
            redirect_uris=["https://oauth-redirect.googleusercontent.com/r/app"],
        )

    # Chua co token: dang ky van mo, nen ke quet /register truoc khi user lien
    # ket khong khoa duoc duong vao cua user.
    asyncio.run(provider.register_client(client(1)))
    asyncio.run(provider.register_client(client(2)))
    assert len(provider.clients) == 2

    # Client da duoc cap token = da lien ket that su -> cua so dong.
    provider.access_tokens["access-1"] = AccessToken(
        token="access-1", client_id="client-1", scopes=[], expires_at=int(time.time()) + 3600
    )
    with pytest.raises(EnrollmentClosed):
        asyncio.run(provider.register_client(client(3)))

    enroll_file.write_text(str(int(time.time()) + 600), encoding="utf-8")
    asyncio.run(provider.register_client(client(3)))
    assert len(provider.clients) == 3


def test_register_day_slot_thi_duoi_client_chua_lien_ket(tmp_path):
    pytest.importorskip("fastmcp")
    import asyncio
    import time

    from mcp.server.auth.provider import AccessToken
    from mcp.shared.auth import OAuthClientInformationFull

    from oauth_provider import FileBackedOAuthProvider, MaxClientsReached

    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=tmp_path / "state.json",
        audit_file=tmp_path / "audit.log",
        enroll_file=tmp_path / "enroll",
    )
    provider.max_clients = 2

    def client(index: int) -> OAuthClientInformationFull:
        return OAuthClientInformationFull(
            client_id=f"client-{index}",
            redirect_uris=["https://oauth-redirect.googleusercontent.com/r/app"],
        )

    asyncio.run(provider.register_client(client(1)))
    asyncio.run(provider.register_client(client(2)))
    # Client 1 da duoc cap token -> khong bi duoi.
    provider.access_tokens["access-1"] = AccessToken(
        token="access-1", client_id="client-1", scopes=[], expires_at=int(time.time()) + 3600
    )

    (tmp_path / "enroll").write_text(str(int(time.time()) + 600), encoding="utf-8")
    asyncio.run(provider.register_client(client(3)))
    assert set(provider.clients) == {"client-1", "client-3"}
    assert "access-1" in provider.access_tokens

    # Moi slot da co token -> khong con client "chua lien ket" nao de duoi.
    provider.access_tokens["access-3"] = AccessToken(
        token="access-3", client_id="client-3", scopes=[], expires_at=int(time.time()) + 3600
    )
    with pytest.raises(MaxClientsReached):
        asyncio.run(provider.register_client(client(4)))
    assert set(provider.clients) == {"client-1", "client-3"}


def test_load_bo_refresh_token_het_han(tmp_path):
    pytest.importorskip("fastmcp")
    import json

    from oauth_provider import FileBackedOAuthProvider

    state_file = tmp_path / "state.json"
    state_file.write_text(json.dumps({
        "version": 1,
        "clients": {},
        "access_tokens": {},
        "refresh_tokens": {
            "expired": {"token": "expired", "client_id": "c", "scopes": [], "expires_at": 1},
            "live": {"token": "live", "client_id": "c", "scopes": []}
        },
        "access_to_refresh": {},
        "refresh_to_access": {"expired": "a", "live": "a"}
    }), encoding="utf-8")

    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=state_file,
        audit_file=tmp_path / "audit.log",
        enroll_file=tmp_path / "enroll",
    )
    assert "expired" not in provider.refresh_tokens
    assert "live" in provider.refresh_tokens
    assert "expired" not in provider._refresh_to_access_map


def test_refresh_token_het_han_bi_tu_choi(tmp_path):
    pytest.importorskip("fastmcp")
    import asyncio

    from mcp.server.auth.provider import RefreshToken, TokenError
    from mcp.shared.auth import OAuthClientInformationFull

    from oauth_provider import FileBackedOAuthProvider

    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=tmp_path / "state.json",
        audit_file=tmp_path / "audit.log",
        enroll_file=tmp_path / "enroll",
    )
    client = OAuthClientInformationFull(
        client_id="client-1",
        redirect_uris=["https://oauth-redirect.googleusercontent.com/r/app"],
    )
    expired = RefreshToken(token="r", client_id="client-1", scopes=[], expires_at=1)

    with pytest.raises(TokenError):
        asyncio.run(provider.exchange_refresh_token(client, expired, []))


def test_register_bi_gioi_han_theo_cua_so(tmp_path):
    pytest.importorskip("fastmcp")
    import asyncio
    import time

    from mcp.server.auth.provider import RegistrationError
    from mcp.shared.auth import OAuthClientInformationFull

    import oauth_provider
    from oauth_provider import FileBackedOAuthProvider

    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=tmp_path / "state.json",
        audit_file=tmp_path / "audit.log",
        enroll_file=tmp_path / "enroll",
    )
    provider._register_hits = [time.time()] * oauth_provider.REGISTER_RATE_LIMIT
    client = OAuthClientInformationFull(
        client_id="client-x",
        redirect_uris=["https://oauth-redirect.googleusercontent.com/r/app"],
    )

    with pytest.raises(RegistrationError, match="qua nhieu"):
        asyncio.run(provider.register_client(client))
    assert not provider.clients


def test_audit_xoay_khi_vuot_nguong(tmp_path, monkeypatch):
    pytest.importorskip("fastmcp")

    import oauth_provider
    from oauth_provider import FileBackedOAuthProvider

    audit = tmp_path / "audit.log"
    audit.write_text("x" * 500, encoding="utf-8")
    monkeypatch.setattr(oauth_provider, "AUDIT_MAX_BYTES", 100)

    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=tmp_path / "state.json",
        audit_file=audit,
        enroll_file=tmp_path / "enroll",
    )
    provider._audit("rotate_test")

    assert (tmp_path / "audit.log.1").exists()
    assert "rotate_test" in audit.read_text(encoding="utf-8")

def test_icacls_dung_tham_so_khoa_acl(monkeypatch):
    import oauth_provider

    calls = []

    def fake_run(argv, **kwargs):
        calls.append((argv, kwargs))

    monkeypatch.setattr(oauth_provider.subprocess, "run", fake_run)
    oauth_provider._run_icacls(r"C:\data\state.json", "tester")

    assert len(calls) == 1
    argv, kwargs = calls[0]
    assert argv == ["icacls", r"C:\data\state.json", "/inheritance:r", "/grant:r", "tester:F"]
    assert kwargs["check"] is False


def test_icacls_loi_khong_lam_sap_server(monkeypatch):
    import oauth_provider

    def boom(*_args, **_kwargs):
        raise OSError("khong co icacls")

    monkeypatch.setattr(oauth_provider.subprocess, "run", boom)
    oauth_provider._run_icacls("state.json", "tester")  # khong raise
