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


def test_dcr_tu_choi_khi_vuot_max_clients(tmp_path):
    pytest.importorskip("fastmcp")
    import asyncio

    from mcp.shared.auth import OAuthClientInformationFull

    from oauth_provider import FileBackedOAuthProvider, MaxClientsReached

    provider = FileBackedOAuthProvider(
        base_url="https://example.test",
        state_file=tmp_path / "state.json",
        audit_file=tmp_path / "audit.log",
    )
    provider.max_clients = 1

    def client(index: int) -> OAuthClientInformationFull:
        return OAuthClientInformationFull(
            client_id=f"client-{index}",
            redirect_uris=["https://oauth-redirect.googleusercontent.com/r/app"],
        )

    asyncio.run(provider.register_client(client(1)))
    with pytest.raises(MaxClientsReached):
        asyncio.run(provider.register_client(client(2)))
