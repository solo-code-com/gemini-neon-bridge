"""OAuth 2.1 authorization server cho Gemini Custom MCP connector.

Thay the "URL bi mat" bang xac thuc that:
  - Gemini la OAuth client (tu dong DCR - RFC 7591)
  - Server nay la authorization server, mount san:
        /.well-known/oauth-authorization-server
        /.well-known/oauth-protected-resource
        /authorize   (authorization code + PKCE S256)
        /token       (code + refresh)
        /register    (DCR)
        /revoke
    (cac route do FastMCP/mcp-sdk cung cap; lop nay chi them persistence + chinh sach)

Vi sao khong dung "secret path" lam co che chinh: path nam trong URL, URL nam trong
lich su trinh duyet, log Cloudflare, screenshot, v.v. OAuth token thi khong.

Bien moi truong:
    MCP_PUBLIC_HOST              https URL cong khai cua tunnel (bat buoc)
    MCP_OAUTH_STATE_FILE         mac dinh: <mcp-server>/.oauth_state.json
    MCP_OAUTH_ALLOW_LOCAL_REDIRECT=1  cho phep redirect ve 127.0.0.1 (chi de test tay)
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Iterable

from fastmcp.server.auth.auth import ClientRegistrationOptions, RevocationOptions
from fastmcp.server.auth.providers.in_memory import InMemoryOAuthProvider
from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationParams,
    RefreshToken,
    RegistrationError,
    TokenError,
)
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken

DEFAULT_STATE_FILE = Path(__file__).parent / ".oauth_state.json"
DEFAULT_AUDIT_FILE = Path(__file__).parent / "audit.log"

# 6 redirect URI chinh thuc cua Gemini (README.md:66-71).
GOOGLE_REDIRECT_PATTERNS: tuple[str, ...] = (
    r"^https://oauth-redirect\.googleusercontent\.com/(?:r|a)/.+$",
    r"^https://oauth-redirect-sandbox\.googleusercontent\.com/(?:r|a)/.+$",
    r"^https://oauth-redirect-test\.googleusercontent\.com/(?:r|a)/.+$",
)

# Chi bat khi test tay tren may: http://127.0.0.1:<port>/...
LOCAL_REDIRECT_PATTERN = r"^http://(?:127\.0\.0\.1|localhost):\d{2,5}/\S*$"

MAX_CLIENTS = max(1, int(os.environ.get("MCP_OAUTH_MAX_CLIENTS", "10") or "10"))
REGISTER_RATE_LIMIT = max(1, int(os.environ.get("MCP_OAUTH_REGISTER_RATE", "30") or "30"))
REGISTER_RATE_WINDOW_SECONDS = 60
AUDIT_MAX_BYTES = max(64 * 1024, int(os.environ.get("MCP_AUDIT_MAX_BYTES", str(1024 * 1024)) or str(1024 * 1024)))
REFRESH_TTL_DAYS = max(0, int(os.environ.get("MCP_OAUTH_REFRESH_TTL_DAYS", "30") or "30"))
ENROLL_WINDOW_SECONDS = max(60, int(os.environ.get("MCP_OAUTH_ENROLL_SECONDS", "600") or "600"))
DEFAULT_ENROLL_FILE = Path(__file__).parent / ".oauth_enroll"


def _restrict_file_acl(path: Path) -> None:
    """Windows: bo quyen ke thua tren file nhay cam (token/audit/enroll).

    Script .bat chi khoa duoc file da ton tai luc khoi dong, con
    `.oauth_state.json`/`audit.log` sinh ra luc chay nen phai tu khoa o day.
    `icacls` co san tren Windows; loi/khong co thi bo qua, khong lam chet server.
    """
    if os.name != "nt":
        return
    user = os.environ.get("USERNAME") or ""
    if not user:
        return
    _run_icacls(str(path), user)


def _run_icacls(target: str, user: str) -> None:
    try:
        subprocess.run(
            ["icacls", target, "/inheritance:r", "/grant:r", f"{user}:F"],
            capture_output=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        pass


class RedirectNotAllowed(RegistrationError):
    """redirect_uri không nằm trong allowlist (RFC 7591 §3.2.2 invalid_redirect_uri)."""

    def __init__(self, message: str) -> None:
        super().__init__(error="invalid_redirect_uri", error_description=message)


class MaxClientsReached(RegistrationError):
    """DCR mở nhưng không cho phình vô hạn file state."""

    def __init__(self, message: str) -> None:
        super().__init__(error="invalid_client_metadata", error_description=message)


class EnrollmentClosed(RegistrationError):
    """Sau lần liên kết đầu, chỉ nhận client mới trong cửa sổ đăng ký."""

    def __init__(self, message: str) -> None:
        super().__init__(error="invalid_client_metadata", error_description=message)


class FileBackedOAuthProvider(InMemoryOAuthProvider):
    """InMemoryOAuthProvider + luu client/token xuong dia + allowlist redirect_uri.

    - Persistence: restart server khong lam mat refresh token (Gemini khong phai link lai).
    - Allowlist: DCR la mo, nen phai chan client dang ky redirect_uri la cua ke tan cong;
      neu khong, bat ky ai biet URL deu tu dang ky roi tu cap token cho chinh ho.
    - Refresh token KHONG xoay (Persistent Linking): giu nguyen refresh token cu, chi
      cap access token moi. Client nao khong luu refresh token moi van hoat dong.
    """

    def __init__(
        self,
        *,
        base_url: str,
        state_file: str | os.PathLike[str] = DEFAULT_STATE_FILE,
        audit_file: str | os.PathLike[str] = DEFAULT_AUDIT_FILE,
        allow_local_redirects: bool = False,
        extra_redirect_patterns: Iterable[str] = (),
        enroll_file: str | os.PathLike[str] = DEFAULT_ENROLL_FILE,
        **kwargs: Any,
    ) -> None:
        super().__init__(
            base_url=base_url,
            client_registration_options=ClientRegistrationOptions(enabled=True),
            revocation_options=RevocationOptions(enabled=True),
            **kwargs,
        )
        self.state_file = Path(state_file)
        self.audit_file = Path(audit_file)
        self.max_clients = MAX_CLIENTS
        self._register_hits: list[float] = []
        self._register_hits_lock = threading.Lock()
        self.refresh_token_ttl = REFRESH_TTL_DAYS * 24 * 60 * 60
        self.enroll_file = Path(enroll_file)
        self.redirect_patterns = [re.compile(p) for p in GOOGLE_REDIRECT_PATTERNS]
        if allow_local_redirects:
            self.redirect_patterns.append(re.compile(LOCAL_REDIRECT_PATTERN))
        for pattern in extra_redirect_patterns:
            self.redirect_patterns.append(re.compile(pattern))
        self._load_state()

    # ------------------------------------------------------------------ policy
    def validate_redirect_uri(self, uri: str) -> bool:
        return any(p.match(uri) for p in self.redirect_patterns)

    def enrollment_open(self) -> bool:
        if os.environ.get("MCP_OAUTH_ENROLL") == "1":
            return True
        try:
            until = float(self.enroll_file.read_text(encoding="utf-8").strip())
        except (OSError, ValueError):
            return False
        return until > time.time()

    def _authorized_client_ids(self) -> set[str]:
        """Client da tung duoc cap access/refresh token (da lien ket that su)."""
        ids: set[str] = set()
        for token in list(self.access_tokens.values()):
            client_id = getattr(token, "client_id", None)
            if client_id:
                ids.add(client_id)
        for token in list(self.refresh_tokens.values()):
            client_id = getattr(token, "client_id", None)
            if client_id:
                ids.add(client_id)
        return ids

    def _evict_oldest_unused_client(self) -> bool:
        """Khi day slot: xoa client cu nhat chua tung duoc cap token.

        Client vua dang ky nam cuoi dict va khong bao gio bi chon, nen mot ke
        quet /register truoc khi nguoi dung lien ket khong chiem duoc het cho.
        Tra ve True neu da xoa duoc mot slot.
        """
        authorized = self._authorized_client_ids()
        unused = [client_id for client_id in self.clients if client_id not in authorized]
        if not unused:
            return False
        victim = unused[0]
        self.clients.pop(victim, None)
        for code in [c for c, v in self.auth_codes.items() if getattr(v, "client_id", None) == victim]:
            self.auth_codes.pop(code, None)
        return True

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        redirect_uris = [str(u) for u in (client_info.redirect_uris or [])]
        if not redirect_uris:
            raise RedirectNotAllowed("Thieu redirect_uris")

        now = time.time()
        with self._register_hits_lock:
            self._register_hits = [
                t for t in self._register_hits if now - t < REGISTER_RATE_WINDOW_SECONDS
            ]
            if len(self._register_hits) >= REGISTER_RATE_LIMIT:
                self._audit("register_rejected", reason="rate_limit", client_id=client_info.client_id)
                raise RegistrationError(
                    f"qua nhieu yeu cau dang ky ({REGISTER_RATE_LIMIT}/{REGISTER_RATE_WINDOW_SECONDS}s). "
                    "Thu lai sau."
                )
            self._register_hits.append(now)

        rejected = [u for u in redirect_uris if not self.validate_redirect_uri(u)]
        if rejected:
            self._audit("register_rejected", client_id=client_info.client_id, redirect_uris=rejected)
            raise RedirectNotAllowed(f"redirect_uri khong duoc phep: {rejected[0]}")

        # Cua so dang ky dong sau lan LIEN KET dau (da co token), khong phai chi
        # sau lan dang ky dau: nho vay ke quet /register truoc khi user link khong
        # khoa duoc duong vao cua user.
        if self._authorized_client_ids() and not self.enrollment_open():
            self._audit(
                "register_rejected",
                reason="enrollment_closed",
                client_id=client_info.client_id,
                count=len(self.clients),
            )
            raise EnrollmentClosed(
                "cua so dang ky da dong. Chay `MCP.bat enroll` (hoac dat MCP_OAUTH_ENROLL=1) "
                "de mo 10 phut roi them connector."
            )

        existing = len(getattr(self, "clients", {}) or {})
        if existing >= self.max_clients and self._evict_oldest_unused_client():
            self._audit(
                "client_evicted",
                reason="client_cap",
                client_id=client_info.client_id,
                count=existing,
            )
            existing = len(self.clients)
        if existing >= self.max_clients:
            self._audit(
                "register_rejected",
                reason="max_clients",
                client_id=client_info.client_id,
                count=existing,
            )
            raise MaxClientsReached(
                f"da dat gioi han {self.max_clients} client. Xoa client cu bang manage_auth.py "
                "hoac dat MCP_OAUTH_MAX_CLIENTS cao hon."
            )

        await super().register_client(client_info)
        self._save_state()
        self._audit("register", client_id=client_info.client_id, redirect_uris=redirect_uris)

    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams) -> str:
        # Provider goc tu dong cap code (khong co trang consent). Voi allowlist
        # redirect_uri o tren, code chi den duoc host cua Google => an toan cho
        # truong hop 1 nguoi dung, khong can UI.
        self._audit("authorize", client_id=client.client_id, redirect_uri=str(params.redirect_uri))
        return await super().authorize(client, params)

    async def exchange_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: Any
    ) -> OAuthToken:
        token = await super().exchange_authorization_code(client, authorization_code)
        stored = self.refresh_tokens.get(token.refresh_token) if token.refresh_token else None
        if stored is not None and self.refresh_token_ttl > 0:
            stored.expires_at = int(time.time()) + self.refresh_token_ttl
        self._save_state()
        self._audit("token_issued", client_id=client.client_id, grant="authorization_code")
        return token

    async def exchange_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]
    ) -> OAuthToken:
        if refresh_token.expires_at and refresh_token.expires_at <= time.time():
            self._audit("refresh_rejected", client_id=client.client_id, reason="expired")
            raise TokenError("invalid_grant", "refresh token da het han; hay lien ket lai connector")
        token = await super().exchange_refresh_token(client, refresh_token, scopes)
        # Persistent Linking: tra lai dung refresh token cu, huy cai moi.
        rotated = token.refresh_token
        if rotated and rotated != refresh_token.token:
            self.refresh_tokens.pop(rotated, None)
            self._refresh_to_access_map.pop(rotated, None)
        self.refresh_tokens[refresh_token.token] = refresh_token
        self._refresh_to_access_map[refresh_token.token] = token.access_token
        self._access_to_refresh_map[token.access_token] = refresh_token.token
        token.refresh_token = refresh_token.token
        self._save_state()
        self._audit("token_refreshed", client_id=client.client_id)
        return token

    async def revoke_token(self, token: AccessToken | RefreshToken) -> None:
        await super().revoke_token(token)
        self._save_state()
        self._audit("revoke", client_id=getattr(token, "client_id", None))

    # -------------------------------------------------------------- persistence
    def _save_state(self) -> None:
        try:
            payload = {
                "version": 1,
                "savedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "clients": {k: v.model_dump(mode="json") for k, v in self.clients.items()},
                "access_tokens": {k: v.model_dump(mode="json") for k, v in self.access_tokens.items()},
                "refresh_tokens": {k: v.model_dump(mode="json") for k, v in self.refresh_tokens.items()},
                "access_to_refresh": dict(self._access_to_refresh_map),
                "refresh_to_access": dict(self._refresh_to_access_map),
            }
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_file.with_suffix(self.state_file.suffix + ".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self.state_file)
            try:
                os.chmod(self.state_file, 0o600)
            except OSError:
                pass
            _restrict_file_acl(self.state_file)
        except Exception as exc:  # khong duoc lam chet server vi loi ghi file
            print(f"[oauth] Khong luu duoc state: {exc}")

    def _load_state(self) -> None:
        if not self.state_file.exists():
            return
        try:
            data = json.loads(self.state_file.read_text(encoding="utf-8"))
            now = time.time()
            self.clients = {
                k: OAuthClientInformationFull.model_validate(v) for k, v in data.get("clients", {}).items()
            }
            self.access_tokens = {
                k: AccessToken.model_validate(v)
                for k, v in data.get("access_tokens", {}).items()
                if (v.get("expires_at") or now + 1) > now
            }
            self.refresh_tokens = {
                k: RefreshToken.model_validate(v)
                for k, v in data.get("refresh_tokens", {}).items()
                if (v.get("expires_at") or now + 1) > now
            }
            self._access_to_refresh_map = {
                k: v for k, v in data.get("access_to_refresh", {}).items()
                if v in self.refresh_tokens
            }
            self._refresh_to_access_map = {
                k: v for k, v in data.get("refresh_to_access", {}).items()
                if k in self.refresh_tokens
            }
        except Exception as exc:
            print(f"[oauth] State hong, bo qua ({self.state_file}): {exc}")

    # ------------------------------------------------------------------- audit
    def _audit(self, event: str, **fields: Any) -> None:
        record = {"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, **fields}
        try:
            self.audit_file.parent.mkdir(parents=True, exist_ok=True)
            # Giu audit.log co dinh kich thuoc: doi sang .1 khi vuot nguong.
            if self.audit_file.exists() and self.audit_file.stat().st_size > AUDIT_MAX_BYTES:
                os.replace(self.audit_file, self.audit_file.with_name(self.audit_file.name + ".1"))
            # File vua duoc tao (lan dau hoac sau khi xoay) thua ACL mac dinh cua
            # thu muc, nen khoa lai. File da co san giu nguyen ACL tu lan truoc.
            created = not self.audit_file.exists()
            with self.audit_file.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(record, ensure_ascii=False) + "\n")
            if created:
                _restrict_file_acl(self.audit_file)
        except Exception:
            pass
        print(f"[oauth] {event}: {fields.get('client_id') or ''}")


def is_placeholder_host(host: str) -> bool:
    return (not host) or "your-domain.example" in host or not host.startswith("https://")


def build_provider() -> FileBackedOAuthProvider:
    """Tao provider tu bien moi truong. Nem loi ro rang neu thieu cau hinh."""
    host = os.environ.get("MCP_PUBLIC_HOST", "").strip().rstrip("/")
    if is_placeholder_host(host):
        raise RuntimeError(
            "MCP_AUTH_MODE=oauth can MCP_PUBLIC_HOST la URL HTTPS that cua tunnel "
            f"(hien tai: {host!r}). Vi du: MCP_PUBLIC_HOST=https://abc-xyz.trycloudflare.com"
        )
    return FileBackedOAuthProvider(
        base_url=host,
        state_file=os.environ.get("MCP_OAUTH_STATE_FILE", str(DEFAULT_STATE_FILE)),
        audit_file=os.environ.get("MCP_AUDIT_FILE", str(DEFAULT_AUDIT_FILE)),
        enroll_file=os.environ.get("MCP_OAUTH_ENROLL_FILE", str(DEFAULT_ENROLL_FILE)),
        allow_local_redirects=os.environ.get("MCP_OAUTH_ALLOW_LOCAL_REDIRECT", "") == "1",
    )
