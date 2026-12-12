"""Quản lý client/token OAuth đã đăng ký (file .oauth_state.json).

Dùng khi file state phình ra sau nhiều lần thử connector. Chạy khi MCP đã dừng;
nếu server đang chạy, nó sẽ ghi đè lại state bằng bản trong RAM.

    .venv\\Scripts\\python.exe manage_auth.py list
    .venv\\Scripts\\python.exe manage_auth.py cleanup --drop-prefix neon-
"""
import argparse
import json
import os
import socket
import sys
import time
from pathlib import Path

DEFAULT_STATE_FILE = Path(__file__).parent / ".oauth_state.json"


def _load_env_local(path: Path | None = None) -> None:
    """Nap mcp-server/.env.local de probe dung MCP_PORT nhu MCP.bat.

    Bien moi truong da co luon thang file, giong envLocal.js cua dashboard.
    """
    path = Path(path) if path is not None else Path(__file__).parent / ".env.local"
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and value and key not in os.environ:
            os.environ[key] = value


def load_state(path: Path) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("state file khong phai object JSON")
    return data


def save_state(path: Path, state: dict) -> None:
    target = Path(path)
    tmp = target.with_name(target.name + ".tmp")
    state["savedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, target)
    try:
        os.chmod(target, 0o600)
    except OSError:
        pass


def cleanup_state(
    state: dict,
    drop_prefixes=(),
    drop_expired_access=True,
    keep_newest=None,
    now=None,
) -> dict:
    """Xoá token hết hạn, client prefix/mồ côi, và (tuỳ chọn) chỉ giữ N client mới nhất."""
    now = time.time() if now is None else now
    stats = {"access_removed": 0, "refresh_removed": 0, "clients_removed": 0}

    access = dict(state.get("access_tokens") or {})
    refresh = dict(state.get("refresh_tokens") or {})
    access_to_refresh = dict(state.get("access_to_refresh") or {})
    refresh_to_access = dict(state.get("refresh_to_access") or {})
    clients = dict(state.get("clients") or {})

    if drop_expired_access:
        for key, token in list(access.items()):
            expires = token.get("expires_at") if isinstance(token, dict) else None
            if isinstance(expires, (int, float)) and expires < now:
                access.pop(key, None)
                access_to_refresh.pop(key, None)
                stats["access_removed"] += 1

    referenced = {
        token.get("client_id")
        for token in list(access.values()) + list(refresh.values())
        if isinstance(token, dict) and token.get("client_id")
    }
    prefixes = tuple(str(p) for p in drop_prefixes if p)

    for client_id, info in list(clients.items()):
        name = str((info or {}).get("client_name") or "") if isinstance(info, dict) else ""
        if (prefixes and name.startswith(prefixes)) or client_id not in referenced:
            clients.pop(client_id, None)
            stats["clients_removed"] += 1

    if keep_newest is not None and keep_newest >= 0:
        ordered = sorted(
            clients.items(),
            key=lambda kv: ((kv[1] or {}).get("client_id_issued_at") or 0) if isinstance(kv[1], dict) else 0,
            reverse=True,
        )
        for client_id, _info in ordered[keep_newest:]:
            clients.pop(client_id, None)
            stats["clients_removed"] += 1

    keep = set(clients)
    for key, token in list(access.items()):
        if not isinstance(token, dict) or token.get("client_id") not in keep:
            access.pop(key, None)
            access_to_refresh.pop(key, None)
            stats["access_removed"] += 1

    for key, token in list(refresh.items()):
        if not isinstance(token, dict) or token.get("client_id") not in keep:
            refresh.pop(key, None)
            refresh_to_access.pop(key, None)
            stats["refresh_removed"] += 1

    for key in list(access_to_refresh):
        if key not in access or access_to_refresh[key] not in refresh:
            access_to_refresh.pop(key, None)
    for key in list(refresh_to_access):
        if key not in refresh or refresh_to_access[key] not in access:
            refresh_to_access.pop(key, None)

    state["clients"] = clients
    state["access_tokens"] = access
    state["refresh_tokens"] = refresh
    state["access_to_refresh"] = access_to_refresh
    state["refresh_to_access"] = refresh_to_access
    return stats


def _mcp_port() -> int:
    try:
        port = int(os.environ.get("MCP_PORT", "8091") or "8091")
    except ValueError:
        return 8091
    return port if 1 <= port <= 65535 else 8091


def _server_is_up(port: int | None = None) -> bool:
    if port is None:
        port = _mcp_port()
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(0.4)
    try:
        return sock.connect_ex(("127.0.0.1", port)) == 0
    finally:
        sock.close()


def cmd_list(args) -> int:
    state = load_state(Path(args.state))
    clients = state.get("clients") or {}
    print(f"state: {args.state}")
    print(
        f"clients={len(clients)} access_tokens={len(state.get('access_tokens') or {})} "
        f"refresh_tokens={len(state.get('refresh_tokens') or {})}"
    )
    for client_id, info in sorted(
        clients.items(), key=lambda kv: (kv[1] or {}).get("client_id_issued_at") or 0
    ):
        info = info or {}
        issued = info.get("client_id_issued_at")
        when = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(issued)) if issued else "?"
        print(f"  {when}  {info.get('client_name') or '(none)':<12}  {client_id}")
    return 0


def cmd_cleanup(args) -> int:
    if _server_is_up() and not args.force:
        print(f"[LOI] MCP dang chay tren {_mcp_port()} - dung server truoc khi cleanup.", file=sys.stderr)
        return 1

    state = load_state(Path(args.state))
    stats = cleanup_state(
        state,
        drop_prefixes=args.drop_prefix,
        drop_expired_access=not args.keep_expired,
        keep_newest=args.keep_newest,
    )
    save_state(Path(args.state), state)
    print(
        "da xoa: clients={clients_removed} access={access_removed} refresh={refresh_removed}".format(**stats)
    )
    print(
        f"con lai: clients={len(state.get('clients') or {})} "
        f"access={len(state.get('access_tokens') or {})} "
        f"refresh={len(state.get('refresh_tokens') or {})}"
    )
    return 0


def main(argv=None) -> int:
    _load_env_local()
    parser = argparse.ArgumentParser(description="Quan ly client/token OAuth cua MCP")
    parser.add_argument("--state", default=str(DEFAULT_STATE_FILE))
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="liet ke client va so token")
    p_list.set_defaults(func=cmd_list)

    p_clean = sub.add_parser("cleanup", help="xoa token het han / client rac")
    p_clean.add_argument(
        "--drop-prefix", action="append", default=[], help="xoa client co ten bat dau bang prefix"
    )
    p_clean.add_argument("--keep-expired", action="store_true", help="giu access token da het han")
    p_clean.add_argument(
        "--keep-newest", type=int, default=None, help="chi giu N client moi nhat, xoa cac client cu hon"
    )
    p_clean.add_argument("--force", action="store_true", help=f"chay ca khi MCP dang mo cong {_mcp_port()}")
    p_clean.set_defaults(func=cmd_cleanup)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
