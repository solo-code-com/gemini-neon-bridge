import fnmatch
import hashlib
import json
import os
import re
import secrets
import subprocess
import time
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastmcp import FastMCP

import roots_config

# Repo root va thu muc du lieu local: MCP khong bao gio duoc doc vao runtime_data
# (chua dashboard token, turns, ledger, log, inbox).
REPO_ROOT = Path(__file__).resolve().parent.parent
_DATA_HOME = Path(os.environ.get("NEON_BRIDGE_HOME") or (REPO_ROOT / "runtime_data"))
try:
    DATA_ROOT = _DATA_HOME.expanduser().resolve()
except OSError:
    DATA_ROOT = _DATA_HOME.expanduser().absolute()

# === CHỈNH SỬA DANH SÁCH THƯ MỤC ĐƯỢC PHÉP ĐỌC TẠI ĐÂY ===
# Lưu ý bảo mật: Chỉ trỏ vào thư mục dự án cụ thể, TUYỆT ĐỐI KHÔNG trỏ vào gốc C:\ hoặc D:\
# Thư mục thêm sau này nên khai báo trong roots.json (xem manage_roots.py),
# file đó được nạp lại khi thay đổi nên không cần restart server.
ALLOWED_DIRS: dict[str, Path] = {
    "workspace": Path(__file__).parent / "workspace",
    "projects": Path(r"F:\Project\chat_gemini"),
}

# roots.json: máy nào cũng khác nhau nên file này bị gitignore.
ROOTS_FILE = roots_config.ROOTS_FILE
_ROOTS_CACHE: dict = {"mtime": object(), "aliases": set()}


def _reload_user_roots() -> None:
    """Nạp lại roots.json khi mtime đổi.

    - File không tồn tại: xoá các alias từng nạp từ file (giữ root mặc định).
    - File hỏng/JSON sai: giữ nguyên cấu hình tốt gần nhất, không làm sập server.
    - Chỉ động vào alias do file quản lý, không đụng "workspace"/"projects".
    """
    try:
        mtime = ROOTS_FILE.stat().st_mtime_ns
    except OSError:
        mtime = None
    if mtime == _ROOTS_CACHE["mtime"]:
        return
    _ROOTS_CACHE["mtime"] = mtime

    roots, errors = roots_config.load(ROOTS_FILE)
    for message in errors:
        print(f"[roots] {message}")
    if errors and not roots and _ROOTS_CACHE["aliases"]:
        return  # file vừa bị sửa hỏng: giữ cấu hình cũ thay vì xoá sạch

    for alias in _ROOTS_CACHE["aliases"] - set(roots):
        ALLOWED_DIRS.pop(alias, None)
    ALLOWED_DIRS.update(roots)
    _ROOTS_CACHE["aliases"] = set(roots)

# Đường dẫn gốc thư mục trên domain Cloudflare Tunnel của bạn (chỉ dùng để hiển thị log hướng dẫn)
PUBLIC_MCP_HOST = os.environ.get("MCP_PUBLIC_HOST", "https://mcp.your-domain.example")

# === CƠ CHẾ XÁC THỰC ===
#   path  = chỉ dùng URL bí mật (hành vi cũ, không còn khuyến nghị)
#   oauth = chỉ dùng OAuth 2.1 + PKCE (khuyến nghị)
#   both  = OAuth 2.1 (mặc định khi MCP_PUBLIC_HOST đã cấu hình thật)
# OAuth biến URL /mcp thành công khai được: request không có Bearer token hợp lệ -> 401.
MCP_AUTH_MODE = os.environ.get("MCP_AUTH_MODE", "").strip().lower()


def _is_placeholder_host(host: str) -> bool:
    return (not host) or "your-domain.example" in host or not host.startswith("https://")


def _build_auth(mode_hint: str):
    mode = mode_hint if mode_hint in ("oauth", "path", "both") else ""
    if not mode:
        mode = "both" if not _is_placeholder_host(PUBLIC_MCP_HOST) else "path"
    if mode == "path":
        return None, mode
    try:
        # Import muon: khong bat buoc phai co fastmcp/auth de chay che do 'path'.
        from oauth_provider import build_provider

        return build_provider(), mode
    except RuntimeError as exc:
        if mode_hint == "oauth":
            # Fail-closed: da yeu cau OAuth thi khong duoc tu ha cap ve URL bi mat.
            raise
        print(f"[auth] {exc}")
        print("[auth] Tam chay che do 'path' (URL bi mat). Dat MCP_AUTH_MODE=path neu co y.")
        return None, "path"


# AUTH_PROVIDER/AUTH_MODE/MCP_PATH duoc khoi tao sau khi co SECRET_TOKEN (ben duoi).

BLOCKED_NAMES = {
    ".env",
    ".env.local",
    ".env.production",
    ".oauth_state.json",
    ".oauth_state.json.tmp",
    ".sealed_key",
    ".secret_key",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "secrets.json",
    "credentials.json",
    "dashboard_token",
    "roots.json",
    "audit.log",
    "mcp.pid",
    "tunnel.pid",
    "prompt_ready.md",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".git-credentials",
    ".pgpass",
    ".my.cnf",
}
BLOCKED_SUFFIXES = {".pem", ".key", ".p12", ".pfx", ".tfstate", ".kdbx"}

# Trang thai OAuth co the doi ten/vi tri qua MCP_OAUTH_STATE_FILE. Chan dung
# canonical path cua file dang duoc cau hinh, khong chi dua vao ten file.
_OAUTH_STATE_RAW = os.environ.get("MCP_OAUTH_STATE_FILE") or str(
    Path(__file__).parent / ".oauth_state.json"
)
try:
    _OAUTH_STATE_PATH = Path(_OAUTH_STATE_RAW).expanduser().resolve()
except OSError:
    _OAUTH_STATE_PATH = Path(_OAUTH_STATE_RAW).expanduser().absolute()
OAUTH_STATE_PATHS = {_OAUTH_STATE_PATH, Path(str(_OAUTH_STATE_PATH) + ".tmp")}

BINARY_SUFFIXES = {
    ".mft", ".bak", ".exe", ".dll", ".pdb", ".bin", ".png", ".jpg", ".jpeg",
    ".webp", ".gif", ".ico", ".woff", ".woff2", ".db", ".db-shm", ".db-wal",
    ".zip", ".tar", ".gz", ".pdf", ".asar", ".pak", ".node",
}
IGNORED_DIRS = {".git", "node_modules", "target", ".venv", "venv", "__pycache__", "dist", "build", ".next"}
MAX_BYTES = 350_000  # Tối đa 350 KB / lần đọc đơn
MAX_BATCH_BYTES = 500_000  # Tối đa 500 KB cho 1 lần đọc gộp nhiều vùng
MAX_BATCH_TARGETS = 10
MAX_FIND_RESULTS = 300
MAX_SLICE_LINES = 2500
DEFAULT_SLICE_LINES = 1000
MAX_SLICE_FILE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_SYMBOL_FILE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_SEARCH_FILE_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_SEARCH_QUERY_CHARS = 120
MAX_SEARCH_SECONDS = 3.0
MAX_SYMBOLS = 450
MAX_SEARCH_HITS = 120
SAFE_GIT_REF_RE = re.compile(r"^[A-Za-z0-9_./~^][A-Za-z0-9_./~^-]{0,63}$")

KEY_FILE = Path(__file__).parent / ".secret_key"
if KEY_FILE.exists():
    SECRET_TOKEN = KEY_FILE.read_text(encoding="utf-8").strip()
else:
    SECRET_TOKEN = secrets.token_hex(24)
    KEY_FILE.write_text(SECRET_TOKEN, encoding="utf-8")

AUTH_PROVIDER, AUTH_MODE = _build_auth(MCP_AUTH_MODE)
MCP_PATH = "/mcp" if AUTH_PROVIDER else f"/mcp-{SECRET_TOKEN}"

# Tên server hiển thị cho client (initialize -> serverInfo.name).
# Gemini Web đặt tên @mention theo tên connector bạn gõ trong UI, nên đổi tên
# ở đây chỉ ảnh hưởng client mới; connector đã thêm phải sửa/đổi tên trong UI.
MCP_SERVER_NAME = (os.environ.get("MCP_SERVER_NAME") or "Solo-Code-ReadLocal").strip() or "Solo-Code-ReadLocal"

mcp = FastMCP(name=MCP_SERVER_NAME, auth=AUTH_PROVIDER)

# Khai báo mọi tool là read-only để Gemini hiện badge "Read-only" và giảm ma sát xin quyền.
READ_ONLY_ANNOTATIONS = {
    "readOnlyHint": True,
    "destructiveHint": False,
    "idempotentHint": True,
    "openWorldHint": False,
}

# Tool duy nhat duoc ghi: chi ghi mot file .md vao thu muc inbox cach ly.
INBOX_WRITE_ANNOTATIONS = {
    "readOnlyHint": False,
    "destructiveHint": False,
    "idempotentHint": False,
    "openWorldHint": False,
}

INBOX_MAX_ITEMS = 100
INBOX_MAX_CONTENT_BYTES = 65_536
INBOX_MAX_TITLE_CHARS = 120
INBOX_MAX_PROJECT_CHARS = 80


def _resolve_inbox_dir() -> Path:
    """Thu muc nhan de bai tu Gemini: MCP_INBOX_DIR > NEON_BRIDGE_HOME/inbox > repo/runtime_data/inbox."""
    env_dir = os.environ.get("MCP_INBOX_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    home = os.environ.get("NEON_BRIDGE_HOME")
    if home:
        return (Path(home).expanduser() / "inbox").resolve()
    return Path(__file__).resolve().parent.parent / "runtime_data" / "inbox"


INBOX_DIR = _resolve_inbox_dir()


def _slugify_title(title: str) -> str:
    """Bo dau, chi giu [a-z0-9-], toi da 40 ky tu; khong bao gio chua '/' hay '..'."""
    # 'đ' khong tach duoc bang NFKD nen phai thay truoc.
    text = str(title or "").replace("đ", "d").replace("Đ", "D")
    normalized = unicodedata.normalize("NFKD", text)
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text).strip("-")
    slug = slug[:40].strip("-")
    return slug or "task"


INBOX_META_PREFIX = "<!-- inbox-meta: "
INBOX_DEDUPE_WINDOW_SECONDS = 60
INBOX_DEDUPE_TITLE_SECONDS = 30
INBOX_DEDUPE_TITLE_RATIO = 0.7


def _read_inbox_meta(path: Path) -> Optional[dict]:
    try:
        with path.open("r", encoding="utf-8") as fh:
            first = fh.readline().rstrip("\r\n")
        if not first.startswith(INBOX_META_PREFIX) or not first.endswith(" -->"):
            return None
        return json.loads(first[len(INBOX_META_PREFIX):-len(" -->")])
    except (OSError, ValueError):
        return None


def _title_words(value) -> set[str]:
    text = str(value or "").replace("đ", "d").replace("Đ", "D")
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    return {w for w in re.split(r"[^a-z0-9]+", ascii_text.lower()) if w}


def _dice_coefficient(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return 2 * len(a & b) / (len(a) + len(b))


def _find_recent_duplicate(clean_title: str, clean_content: str, clean_project: str, now: datetime):
    """Tra ve (path, meta) cua muc pending trung, trong 60s gan nhat cung project."""
    content_hash = hashlib.sha256(clean_content.encode("utf-8")).hexdigest()
    words = _title_words(clean_title)

    for path in INBOX_DIR.glob("*.md"):
        meta = _read_inbox_meta(path)
        if not meta or meta.get("status") != "pending":
            continue
        if str(meta.get("project") or "") != clean_project:
            continue
        try:
            created = datetime.fromisoformat(str(meta.get("createdAt") or ""))
        except ValueError:
            continue
        age = (now - created).total_seconds()
        if age < -5 or age > INBOX_DEDUPE_WINDOW_SECONDS:
            continue
        try:
            body = path.read_text(encoding="utf-8").split("\n\n", 1)[1].strip()
        except (OSError, IndexError):
            continue
        if hashlib.sha256(body.encode("utf-8")).hexdigest() == content_hash:
            return path, meta
        if age <= INBOX_DEDUPE_TITLE_SECONDS and _dice_coefficient(
            words, _title_words(meta.get("title"))
        ) >= INBOX_DEDUPE_TITLE_RATIO:
            return path, meta
    return None


def _is_blocked_file(path: Path) -> bool:
    # So sanh khong phan biet hoa/thuong: tren Windows ".ENV" mo dung file ".env",
    # nen blocklist theo ten phai casefold ca hai phia.
    name = path.name.casefold()
    if name == ".env" or name.startswith(".env."):
        return True
    if name.startswith(".oauth_state"):
        return True
    if name in BLOCKED_NAMES or path.suffix.casefold() in BLOCKED_SUFFIXES:
        return True
    # MCP_OAUTH_STATE_FILE co the doi ten sang bat ky (vd "session.dat").
    try:
        resolved = path.resolve()
    except OSError:
        resolved = path.absolute()
    if resolved in OAUTH_STATE_PATHS:
        return True
    # Toan bo runtime_data (token dashboard, turns, ledger, log, inbox) la noi bo.
    return resolved == DATA_ROOT or DATA_ROOT in resolved.parents


def _mask(value: str) -> str:
    """Che secret khi in ra console: chỉ giữ 4 ký tự đầu/cuối."""
    return f"{value[:4]}...{value[-4:]}" if len(value) > 12 else "****"


def _is_likely_binary(path: Path) -> bool:
    if path.suffix.lower() in BINARY_SUFFIXES:
        return True
    try:
        with path.open("rb") as fh:
            chunk = fh.read(2048)
        return b"\x00" in chunk
    except OSError:
        return True


def _read_text_capped(path: Path) -> str:
    size = path.stat().st_size
    with path.open("rb") as fh:
        data = fh.read(MAX_BYTES + 1)
    if size > MAX_BYTES or len(data) > MAX_BYTES:
        return (
            data[:MAX_BYTES].decode("utf-8-sig", errors="replace")
            + f"\n\n[...Da cat bot vi vuot qua {MAX_BYTES // 1000} KB. Hay dung read_file_lines(root, rel_path, start_line, end_line) de doc tiep tung doan!]"
        )
    return data.decode("utf-8-sig", errors="replace")


def _get_root(root: str) -> Path:
    _reload_user_roots()
    if root not in ALLOWED_DIRS:
        valid = ", ".join(ALLOWED_DIRS.keys())
        raise ValueError(f"Thu muc goc '{root}' khong hop le. Cac muc cho phep: {valid}")
    base = ALLOWED_DIRS[root].resolve()
    if not base.exists():
        raise ValueError(f"Thu muc '{root}' ({base}) chua ton tai tren may.")
    return base


def _safe_path(root: str, rel_path: str) -> Path:
    base = _get_root(root)
    target = (base / rel_path).resolve()
    if not target.is_relative_to(base):
        raise ValueError("Truy cap bi tu choi: duong dan nam ngoai thu muc cho phep.")
    if _is_blocked_file(target):
        raise ValueError("Truy cap bi tu choi: tep nhay cam bi chan.")
    return target


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def list_roots() -> dict[str, str]:
    """Liet ke danh sach cac thu muc goc (alias) duoc phep doc tren may."""
    _reload_user_roots()
    return {
        alias: ("OK" if path.exists() else "KHONG TON TAI")
        for alias, path in ALLOWED_DIRS.items()
    }


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def list_dir(root: str = "projects", rel_path: str = ".") -> list[str]:
    """Liet ke tep va thu muc con trong mot thu muc goc (root) duoc cap quyen."""
    base = _get_root(root)
    target = _safe_path(root, rel_path)
    if not target.is_dir():
        raise ValueError("Duong dan khong phai thu muc.")
    entries: list[str] = []
    for p in target.iterdir():
        if _is_blocked_file(p) or p.name in IGNORED_DIRS:
            continue
        try:
            resolved = p.resolve()
        except (OSError, RuntimeError):
            continue
        if _is_blocked_file(resolved) or not resolved.is_relative_to(base):
            continue
        entries.append(f"{p.name}/" if p.is_dir() else p.name)
    return sorted(entries)


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def read_file(root: str, rel_path: str) -> str:
    """Doc noi dung tep van ban trong thu muc goc (chi doc, toi da 350 KB)."""
    target = _safe_path(root, rel_path)
    if not target.is_file():
        raise ValueError("Khong tim thay tep.")
    if _is_likely_binary(target):
        raise ValueError("Tep nhi phan khong ho tro doc van ban.")
    return _read_text_capped(target)


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def find_files(root: str = "projects", pattern: str = "*", max_depth: int = 5) -> list[str]:
    """Tim kiem tep theo mau glob (vi du: '*.py', '*.rs', '*.ts') trong thu muc goc voi gioi han do sau."""
    base = _get_root(root)
    results: list[str] = []
    base_depth = len(base.parts)

    for dirpath, dirnames, filenames in os.walk(base):
        current = Path(dirpath)
        depth = len(current.parts) - base_depth
        if depth >= max_depth:
            dirnames[:] = []
        else:
            dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]

        for fname in filenames:
            candidate = current / fname
            if _is_blocked_file(candidate):
                continue
            if fnmatch.fnmatch(fname, pattern):
                resolved = candidate.resolve()
                # Symlink ten binh thuong co the tro toi .env: kiem tra lai sau
                # khi resolve, giong nhu search_code.
                if _is_blocked_file(resolved):
                    continue
                if resolved.is_relative_to(base):
                    results.append(str(resolved.relative_to(base)))
                    if len(results) >= MAX_FIND_RESULTS:
                        return sorted(results)
    return sorted(results)


def _read_numbered_slice(
    root: str,
    rel_path: str,
    start_line: int = 1,
    end_line: int = DEFAULT_SLICE_LINES,
    byte_budget: int = MAX_BYTES,
) -> str:
    target = _safe_path(root, rel_path)
    if not target.is_file():
        raise ValueError("Khong tim thay tep.")
    if _is_likely_binary(target):
        raise ValueError("Tep nhi phan khong ho tro doc van ban.")

    size_bytes = target.stat().st_size
    if size_bytes > MAX_SLICE_FILE_BYTES:
        if start_line != 1:
            raise ValueError(
                f"Tep qua lon ({size_bytes} bytes > {MAX_SLICE_FILE_BYTES} bytes) de doc theo khoang dong."
            )
        read_cap = min(byte_budget, MAX_BYTES) + 4096
        with target.open("rb") as fh:
            raw = fh.read(read_cap)
        lines = raw.decode("utf-8-sig", errors="replace").splitlines()
        header = f"[File: {rel_path} | Lines 1-{min(len(lines), MAX_SLICE_LINES)} (capped) | {size_bytes} bytes]"
        numbered: list[str] = [header]
        total_bytes = len(header.encode("utf-8"))
        capped_end = min(len(lines), end_line if end_line >= 1 else DEFAULT_SLICE_LINES, MAX_SLICE_LINES)
        for idx in range(1, capped_end + 1):
            entry = f"{idx}: {lines[idx - 1]}"
            entry_bytes = len(entry.encode("utf-8")) + 1
            if total_bytes + entry_bytes > byte_budget:
                break
            numbered.append(entry)
            total_bytes += entry_bytes
        numbered.append(f"[...Dung som do tep qua lon ({size_bytes} bytes) hoac vuot gioi han {byte_budget // 1000} KB]")
        return "\n".join(numbered)

    lines = target.read_text(encoding="utf-8-sig", errors="replace").splitlines()
    total = len(lines)
    if total == 0:
        return f"[File: {rel_path} | 0 lines | {size_bytes} bytes]\n(empty file)"

    if start_line < 0:
        tail_n = min(abs(start_line), MAX_SLICE_LINES)
        s = max(1, total - tail_n + 1)
        e = total
    else:
        s = max(1, min(start_line, total))
        requested_end = end_line if end_line >= s else s + DEFAULT_SLICE_LINES - 1
        e = min(total, requested_end, s + MAX_SLICE_LINES - 1)

    header = f"[File: {rel_path} | Lines {s}-{e} of {total} | {size_bytes} bytes]"
    numbered: list[str] = [header]
    # Đếm theo BYTE UTF-8, không phải ký tự: file tiếng Việt/emoji sẽ vượt ngân sách
    # thật nếu đếm len(chars) (mỗi ký tự có dấu = 2-3 byte).
    total_bytes = len(header.encode("utf-8"))
    for idx in range(s, e + 1):
        entry = f"{idx}: {lines[idx - 1]}"
        entry_bytes = len(entry.encode("utf-8")) + 1  # +1 cho '\n'
        if total_bytes + entry_bytes > byte_budget:
            numbered.append(f"[...Dung som do vuot gioi han {byte_budget // 1000} KB]")
            break
        numbered.append(entry)
        total_bytes += entry_bytes
    return "\n".join(numbered)


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def read_file_lines(root: str, rel_path: str, start_line: int = 1, end_line: int = DEFAULT_SLICE_LINES) -> str:
    """Doc theo khoang dong (1-indexed, toi da 2500 dong/lan) cho cac tep lon ma khong bi cat duoi.
    Neu truyen start_line < 0 (vi du -120) se doc N dong cuoi tep.
    Neu can doc nhieu tep hoac nhieu vung cung luc, hay uu tien goi read_code_batch de giam so vong tool-call.
    """
    return _read_numbered_slice(root, rel_path, start_line, end_line, MAX_BYTES)


def _parse_batch_spec(spec: str, default_root: str) -> tuple[str, str, int, int]:
    """Phan tich chuoi 'path:start-end' hoac 'root:path:start-end' thanh (root, rel_path, start, end)."""
    raw = spec.strip()
    item_root = default_root
    for known_root in ALLOWED_DIRS.keys():
        prefix = f"{known_root}:"
        if raw.startswith(prefix):
            item_root = known_root
            raw = raw[len(prefix):]
            break

    start_line = 1
    end_line = DEFAULT_SLICE_LINES
    m = re.match(r"^(.+?):(-?\d+)(?:-(\d+))?$", raw)
    if m:
        rel_path = m.group(1).strip()
        start_line = int(m.group(2))
        end_line = int(m.group(3)) if m.group(3) else (start_line + DEFAULT_SLICE_LINES - 1)
    else:
        rel_path = raw
    return item_root, rel_path, start_line, end_line


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def read_code_batch(root: str = "projects", specs: Optional[list[str]] = None) -> str:
    """Doc gop nhieu vung ma nguon/tai lieu trong DUY NHAT 1 lan goi tool (toi da 10 muc, tong tran 500 KB).
    Truyen danh sach chuoi 'specs' dang 'rel_path:start-end' (hoac 'root:rel_path:start-end'), vi du:
    ['src/app.py:1-250', 'src/core/engine.py:100-400'].
    """
    if not specs:
        raise ValueError("Can truyen danh sach 'specs' khong rong.")
    if len(specs) > MAX_BATCH_TARGETS:
        raise ValueError(f"Toi da {MAX_BATCH_TARGETS} muc trong mot lan read_code_batch.")

    sections: list[str] = []
    used_bytes = 0
    for idx, spec in enumerate(specs, start=1):
        if not isinstance(spec, str) or not spec.strip():
            sections.append(f"=== [{idx}/{len(specs)}] INVALID SPEC ===\n[Error: Chuoi rong]")
            continue

        item_root, rel_path, start_line, end_line = _parse_batch_spec(spec, root)
        remaining = MAX_BATCH_BYTES - used_bytes
        if remaining < 512:
            sections.append(f"=== [{idx}/{len(specs)}] {rel_path} ===\n[Skipped: Da cham tran {MAX_BATCH_BYTES // 1000} KB cua goi batch]")
            continue

        try:
            body = _read_numbered_slice(
                item_root,
                rel_path,
                start_line=start_line,
                end_line=end_line,
                byte_budget=min(MAX_BYTES, remaining),
            )
            block = f"=== [{idx}/{len(specs)}] {item_root}:{rel_path} ===\n{body}"
        except Exception as exc:
            block = f"=== [{idx}/{len(specs)}] {item_root}:{rel_path} ===\n[Error: {exc}]"
        used_bytes += len(block.encode("utf-8", errors="replace")) + 2
        sections.append(block)

    return "\n\n".join(sections)


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def list_symbols(root: str = "projects", rel_path: str = "", include_private_fn: bool = True) -> dict:
    """Trich muc luc cau truc (struct/fn trong Rust; heading trong Markdown; def/class trong Python; function/class trong JS/TS) kem so dong."""
    target = _safe_path(root, rel_path)
    if not target.is_file():
        raise ValueError("Khong tim thay tep.")
    if _is_likely_binary(target):
        raise ValueError("Tep nhi phan khong ho tro trich ky hieu.")

    size_bytes = target.stat().st_size
    if size_bytes > MAX_SYMBOL_FILE_BYTES:
        raise ValueError(
            f"Tep qua lon ({size_bytes} bytes > {MAX_SYMBOL_FILE_BYTES} bytes) khong ho tro trich ky hieu."
        )
    lines = target.read_text(encoding="utf-8-sig", errors="replace").splitlines()
    suffix = target.suffix.lower()
    symbols: list[dict[str, object]] = []

    if suffix == ".rs":
        rust_re = re.compile(
            r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+)?(mod|struct|enum|trait|impl|fn|const|type)\b"
        )
        for idx, line in enumerate(lines, start=1):
            m = rust_re.match(line)
            if not m:
                continue
            kind = m.group(1)
            stripped = line.strip()
            if kind == "fn" and not include_private_fn and not stripped.startswith("pub"):
                continue
            sig = stripped.rstrip("{").strip()
            symbols.append({"line": idx, "kind": kind, "signature": sig[:160]})
    elif suffix in {".md", ".markdown"}:
        md_re = re.compile(r"^(#{1,4})\s+(.+?)\s*$")
        for idx, line in enumerate(lines, start=1):
            m = md_re.match(line)
            if m:
                symbols.append({"line": idx, "kind": f"h{len(m.group(1))}", "signature": m.group(2)[:160]})
    elif suffix == ".py":
        py_re = re.compile(r"^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z0-9_]+.*)$")
        for idx, line in enumerate(lines, start=1):
            m = py_re.match(line)
            if m:
                indent = len(m.group(1))
                kind = m.group(2)
                if indent > 4 and kind == "def" and not include_private_fn:
                    continue
                symbols.append({"line": idx, "kind": kind, "signature": line.strip().rstrip(":")[:160]})
    else:
        gen_re = re.compile(r"^\s*(?:export\s+)?(?:async\s+)?(function|class|const|interface|type)\s+[A-Za-z0-9_]+")
        for idx, line in enumerate(lines, start=1):
            m = gen_re.match(line)
            if m:
                symbols.append({"line": idx, "kind": m.group(1), "signature": line.strip().rstrip("{")[:160]})

    truncated = len(symbols) > MAX_SYMBOLS
    return {
        "root": root,
        "rel_path": rel_path,
        "total_lines": len(lines),
        "size_bytes": size_bytes,
        "symbol_count": len(symbols),
        "truncated": truncated,
        "symbols": symbols[:MAX_SYMBOLS],
    }


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def search_code(
    root: str = "projects",
    query: str = "",
    path_prefix: str = "",
    glob: str = "*",
    regex: bool = False,
    case_sensitive: bool = True,
    max_hits: int = 60,
) -> list[dict[str, object]]:
    """Tim kiem chuoi hoac regex trong ma nguon/tai lieu (tra ve file, so dong, doan ma)."""
    if not query:
        raise ValueError("Can truyen tham so 'query' khong rong.")
    if len(query) > MAX_SEARCH_QUERY_CHARS:
        raise ValueError(f"Tham so 'query' toi da {MAX_SEARCH_QUERY_CHARS} ky tu.")
    limit = max(1, min(max_hits, MAX_SEARCH_HITS))

    flags = 0 if case_sensitive else re.IGNORECASE
    compiled = re.compile(query, flags) if regex else None
    needle = query if case_sensitive else query.lower()

    base = _get_root(root)
    search_root = _safe_path(root, path_prefix) if path_prefix.strip() else base
    if search_root.is_file():
        files_iter = [search_root]
    elif search_root.is_dir():
        files_iter = []
        for dirpath, dirnames, filenames in os.walk(search_root):
            dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
            for fname in sorted(filenames):
                candidate = Path(dirpath) / fname
                if not _is_blocked_file(candidate) and fnmatch.fnmatch(fname, glob):
                    files_iter.append(candidate)
    else:
        raise ValueError("path_prefix khong ton tai.")

    hits: list[dict[str, object]] = []
    deadline = time.monotonic() + MAX_SEARCH_SECONDS
    for fpath in files_iter:
        if time.monotonic() >= deadline:
            return hits
        try:
            resolved = fpath.resolve()
        except (OSError, RuntimeError):
            continue
        if not resolved.is_relative_to(base) or _is_blocked_file(resolved):
            continue
        try:
            if resolved.stat().st_size > MAX_SEARCH_FILE_BYTES:
                continue
        except OSError:
            continue
        if _is_likely_binary(resolved):
            continue
        rel = str(resolved.relative_to(base)).replace("\\", "/")
        try:
            text_lines = resolved.read_text(encoding="utf-8-sig", errors="replace").splitlines()
        except OSError:
            continue
        for idx, line in enumerate(text_lines, start=1):
            if idx % 500 == 0 and time.monotonic() >= deadline:
                return hits
            matched = bool(compiled.search(line)) if compiled else (needle in (line if case_sensitive else line.lower()))
            if matched:
                hits.append({"file": rel, "line": idx, "text": line.strip()[:240]})
                if len(hits) >= limit:
                    return hits
    return hits


def _git_argv(args: list[str]) -> list[str]:
    """Chen co an toan: khong de .git/config chay fsmonitor/ext-diff/pager.

    `--no-ext-diff`/`--no-textconv` chi hop le voi `git diff`, nen chi them khi
    lenh la diff.
    """
    argv = [
        "git", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false",
        "-c", "core.pager=cat", "--no-pager"
    ]
    if args and args[0] == "diff":
        argv.extend(["diff", "--no-ext-diff", "--no-textconv", *args[1:]])
    else:
        argv.extend(args)
    return argv


def _run_git(base: Path, args: list[str]) -> str:
    proc = subprocess.run(
        _git_argv(args),
        cwd=str(base),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=10,
        shell=False,
    )
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        raise ValueError(f"Lenh git that bai: {err[:300]}")
    return proc.stdout


def _assert_diff_has_no_blocked(base: Path, ref: str, path_filter: str) -> None:
    """`git diff` in ca noi dung file, nen file bi chan phai bi loai truoc.

    -z + core.quotepath=false: git khong boc ten file trong ngoac kep va khong
    escape Unicode, nen khong the lot qua _is_blocked_file bang ten la.
    """
    args = ["diff", "--name-only", "-z"]
    if ref:
        args.append(ref)
    if path_filter:
        args.extend(["--", path_filter])
    for rel in _run_git(base, args).split("\x00"):
        rel = rel.strip()
        if not rel:
            continue
        if _is_blocked_file(base / rel):
            raise ValueError(f"git diff cham toi tep bi chan: {rel}")


@mcp.tool(annotations=READ_ONLY_ANNOTATIONS)
def git_audit(
    root: str = "projects",
    mode: str = "status",
    ref_spec: str = "HEAD~1..HEAD",
    path_filter: str = "src/",
    max_lines: int = 300,
) -> str:
    """Kiem toan Git chi-doc (whitelist an toan): status | log | diff | diff_stat."""
    base = _get_root(root)
    if not (base / ".git").exists():
        raise ValueError(f"Thu muc '{root}' khong phai Git repository.")

    clean_mode = mode.strip().lower()
    if clean_mode == "status":
        return _run_git(base, ["status", "--short", "--branch"])

    if clean_mode == "log":
        n = max(1, min(max_lines, 30))
        return _run_git(base, ["log", f"-n{n}", "--oneline", "--decorate"])

    clean_ref = ref_spec.strip()
    if clean_ref and not SAFE_GIT_REF_RE.match(clean_ref):
        raise ValueError("ref_spec khong hop le.")

    clean_path = path_filter.strip().replace("\\", "/")
    if clean_path:
        if clean_path.startswith("-"):
            raise ValueError("path_filter khong duoc bat dau bang '-'.")
        if clean_path.startswith(":"):
            # Git magic pathspec (:(glob), :(exclude), :/...) co the mo rong
            # pham vi ngoai du kien hoac lach kiem tra ten file.
            raise ValueError("path_filter khong duoc bat dau bang ':'.")
        resolved_filter = (base / clean_path).resolve()
        if not resolved_filter.is_relative_to(base):
            raise ValueError("path_filter nam ngoai thu muc goc.")
        if _is_blocked_file(resolved_filter):
            raise ValueError("path_filter tro toi tep bi chan.")

    if clean_mode == "diff_stat":
        _assert_diff_has_no_blocked(base, clean_ref, clean_path)
        args = ["diff", "--stat"]
        if clean_ref:
            args.append(clean_ref)
        if clean_path:
            args.extend(["--", clean_path])
        return _run_git(base, args)

    if clean_mode == "diff":
        _assert_diff_has_no_blocked(base, clean_ref, clean_path)
        args = ["diff", "--unified=3"]
        if clean_ref:
            args.append(clean_ref)
        if clean_path:
            args.extend(["--", clean_path])
        out = _run_git(base, args)
        lines = out.splitlines()
        cap = max(20, min(max_lines, 500))
        if len(lines) > cap:
            out = "\n".join(lines[:cap]) + f"\n\n[...Da cat bot: {len(lines)} dong tong, chi hien {cap} dong dau]"
        if len(out.encode("utf-8", errors="replace")) > MAX_BYTES:
            out = out.encode("utf-8", errors="replace")[:MAX_BYTES].decode("utf-8", errors="replace") + f"\n\n[...Cat bot do vuot {MAX_BYTES // 1000} KB]"
        return out or "(Khong co thay doi diff)"

    raise ValueError("mode khong hop le. Dung: status | log | diff | diff_stat")


@mcp.tool(annotations=INBOX_WRITE_ANNOTATIONS)
def submit_task_spec(title: str, content: str, project: str = "") -> dict:
    """Luu de bai da chot tu Gemini Web vao runtime_data/inbox (chi ghi thu muc cach ly).

    Day la tool duy nhat co readOnlyHint=False: Gemini se hoi xac nhan truoc khi
    ghi. Khong dung duong dan do model cung cap; ten file do server sinh.
    """
    clean_title = str(title or "").strip()
    if not (1 <= len(clean_title) <= INBOX_MAX_TITLE_CHARS):
        raise ValueError(f"title phai tu 1 den {INBOX_MAX_TITLE_CHARS} ky tu")

    clean_content = str(content or "").strip()
    if not clean_content:
        raise ValueError("content khong duoc rong")
    body_bytes = len(clean_content.encode("utf-8"))
    if body_bytes > INBOX_MAX_CONTENT_BYTES:
        raise ValueError("content vuot qua 64 KB")

    clean_project = str(project or "").strip()
    if len(clean_project) > INBOX_MAX_PROJECT_CHARS:
        raise ValueError(f"project toi da {INBOX_MAX_PROJECT_CHARS} ky tu")

    INBOX_DIR.mkdir(parents=True, exist_ok=True)
    now = datetime.now()

    duplicate = _find_recent_duplicate(clean_title, clean_content, clean_project, now)
    if duplicate:
        path, meta = duplicate
        return {
            "ok": True,
            "id": path.stem,
            "title": str(meta.get("title") or clean_title),
            "project": str(meta.get("project") or clean_project),
            "bytes": body_bytes,
            "status": "pending",
            "deduplicated": True,
        }

    if sum(1 for _ in INBOX_DIR.glob("*.md")) >= INBOX_MAX_ITEMS:
        raise ValueError("Inbox da day (toi da 100 muc). Hay don bot tren Dashboard.")

    task_id = f"{now:%Y%m%d-%H%M%S}-{_slugify_title(clean_title)}-{secrets.token_hex(2)}"
    meta = {
        "id": task_id,
        "title": clean_title,
        "project": clean_project,
        "createdAt": now.isoformat(timespec="seconds"),
        "status": "pending",
    }
    # '-->' trong JSON se dong comment HTML som; escape thanh \u003e.
    meta_json = json.dumps(meta, ensure_ascii=False).replace("-->", "--\\u003e")

    target = INBOX_DIR / f"{task_id}.md"
    if target.exists():
        raise ValueError("trung id, hay thu lai")
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(f"<!-- inbox-meta: {meta_json} -->\n\n{clean_content}\n", encoding="utf-8")
    os.replace(tmp, target)

    return {
        "ok": True,
        "id": task_id,
        "title": clean_title,
        "project": clean_project,
        "bytes": body_bytes,
        "status": "pending",
    }


if __name__ == "__main__":
    ALLOWED_DIRS["workspace"].mkdir(parents=True, exist_ok=True)
    _reload_user_roots()
    secret_path = f"/mcp-{SECRET_TOKEN}"
    print("=" * 60)
    print(f"Server: {MCP_SERVER_NAME}")
    print("Cac thu muc duoc cap quyen (Read-Only):")
    for alias, path in ALLOWED_DIRS.items():
        status = "OK" if path.exists() else "CHUA TON TAI"
        print(f"  - {alias}: {path} [{status}]")
    print(f"  (them/xoa: python manage_roots.py add|remove ... -> {ROOTS_FILE})")
    print(f"Che do xac thuc: {AUTH_MODE}")
    if AUTH_PROVIDER:
        print(f"URL gan vao Gemini Web: {PUBLIC_MCP_HOST.rstrip('/')}{MCP_PATH}")
        print("  -> Gemini tu dang ky client (DCR) va xin quyen qua OAuth 2.1.")
        print("  -> URL nay KHONG con la bi mat: thieu Bearer token hop le la 401.")
    else:
        print(f"URL gan vao Gemini Web: {PUBLIC_MCP_HOST.rstrip('/')}/mcp-{_mask(SECRET_TOKEN)}")
        print(f"(Token day du nam trong file: {KEY_FILE} - dung chia se man hinh/terminal!)")
    print("=" * 60)
    port = int(os.environ.get("MCP_PORT", "8091"))
    mcp.run(transport="http", host="127.0.0.1", port=port, path=MCP_PATH)
