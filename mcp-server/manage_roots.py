"""CLI quản lý thư mục được phép đọc của MCP server.

Chạy bằng Python trong venv:
    .venv\\Scripts\\python.exe manage_roots.py list
    .venv\\Scripts\\python.exe manage_roots.py add docs "D:\\Tailieu"
    .venv\\Scripts\\python.exe manage_roots.py remove docs

Server tự nạp lại khi `roots.json` đổi (không cần restart).
Không có tool MCP nào gọi được file này — chỉ người dùng trên máy.
"""
import argparse
import sys
from pathlib import Path

import roots_config as rc


def _fail(message: str) -> int:
    print(f"[LOI] {message}", file=sys.stderr)
    return 1


def cmd_list(_args) -> int:
    roots, errors = rc.load()
    raw = {}
    try:
        raw = rc.read_raw()
    except ValueError as exc:
        print(f"[canh bao] {exc}", file=sys.stderr)

    print(f"File cau hinh: {rc.ROOTS_FILE}")
    if not raw:
        print("  (chua co thu muc tuy chinh nao)")
    for alias, text in raw.items():
        path = Path(text)
        ok = path.exists() and path.is_dir()
        print(f"  - {alias}: {path} [{'OK' if ok else 'KHONG TON TAI / KHONG PHAI THU MUC'}]")
    for message in errors:
        print(f"  [!] {message}")
    print("\nRoot mac dinh (khai bao trong readonly_mcp.py): workspace, projects")
    return 0


def cmd_add(args) -> int:
    alias = args.alias.strip()
    if not rc.ALIAS_RE.match(alias):
        return _fail("alias chi gom a-z, 0-9, _-, bat dau bang chu (vi du: docs)")
    if alias in rc.RESERVED_ALIASES:
        return _fail(f"'{alias}' la root mac dinh, chon alias khac")

    try:
        path = rc.validate_root_path(args.path)
    except ValueError as exc:
        return _fail(str(exc))

    try:
        raw = rc.read_raw()
    except ValueError as exc:
        return _fail(f"{exc} - sua tay file truoc khi them")

    if alias in raw and not args.force:
        return _fail(f"alias '{alias}' da ton tai ({raw[alias]}). Dung --force de ghi de")

    raw[alias] = str(path)
    try:
        rc.save({k: Path(v) for k, v in raw.items()})
    except OSError as exc:
        return _fail(f"khong ghi duoc {rc.ROOTS_FILE}: {exc}")

    print(f"Da them: {alias} -> {path}")
    print(f"File: {rc.ROOTS_FILE}")
    print("Server dang chay se tu nhan trong lan goi tool ke tiep.")
    return 0


def cmd_remove(args) -> int:
    alias = args.alias.strip()
    try:
        raw = rc.read_raw()
    except ValueError as exc:
        return _fail(str(exc))

    if alias not in raw:
        return _fail(f"khong co alias '{alias}' trong {rc.ROOTS_FILE}")

    raw.pop(alias)
    try:
        rc.save({k: Path(v) for k, v in raw.items()})
    except OSError as exc:
        return _fail(f"khong ghi duoc {rc.ROOTS_FILE}: {exc}")

    print(f"Da xoa: {alias}")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Quan ly thu muc MCP duoc phep doc")
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="liet ke thu muc tuy chinh")
    p_list.set_defaults(func=cmd_list)

    p_add = sub.add_parser("add", help="them thu muc")
    p_add.add_argument("alias")
    p_add.add_argument("path")
    p_add.add_argument("--force", action="store_true", help="ghi de alias da co")
    p_add.set_defaults(func=cmd_add)

    p_rm = sub.add_parser("remove", help="xoa thu muc")
    p_rm.add_argument("alias")
    p_rm.set_defaults(func=cmd_remove)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
