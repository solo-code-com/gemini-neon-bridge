import fnmatch
import hashlib
import itertools
import json
import os
import re
import secrets
import subprocess
import threading
import time
import unicodedata
from contextlib import contextmanager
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
# Mọi dự án nên khai báo trong roots.json (xem manage_roots.py), file đó được
# nạp lại khi thay đổi nên không cần restart server. Không hardcode đường dẫn
# cá nhân vào file tracked: máy khác clone sẽ thấy root không tồn tại.
ALLOWED_DIRS: dict[str, Path] = {
    "workspace": Path(__file__).parent / "workspace",
}

# roots.json: máy nào cũng khác nhau nên file này bị gitignore.
ROOTS_FILE = roots_config.ROOTS_FILE
_ROOTS_CACHE: dict = {"mtime": object(), "aliases": set()}
# FastMCP co the goi tool tu nhieu thread (va roots.json hot-reload chay trong
# chinh call do). Khoa RLock bao ve _ROOTS_CACHE + ALLOWED_DIRS.
_ROOTS_LOCK = threading.RLock()


def _reload_user_roots() -> None:
    """Nạp lại roots.json khi mtime đổi.

    - File không tồn tại: xoá các alias từng nạp từ file (giữ root mặc định).
    - File hỏng/JSON sai: giữ nguyên cấu hình tốt gần nhất, không làm sập server.
    - Chỉ động vào alias do file quản lý, không đụng root built-in "workspace".
    """
    with _ROOTS_LOCK:
        _reload_user_roots_locked()


def _reload_user_roots_locked() -> None:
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
    "kubeconfig",
    ".envrc",
    ".yarnrc.yml",
    ".oauth_enroll",
}
BLOCKED_SUFFIXES = {".pem", ".key", ".p12", ".pfx", ".tfstate", ".kdbx", ".tfvars", ".jks", ".keystore", ".ovpn", ".env"}

# Path component nhay cam: chan ca thu muc, khong chi ten file. Vi du
# `.git/config`, `.aws/credentials`, `.kube/config`, `.docker/config.json`.
BLOCKED_DIR_COMPONENTS = {
    ".git", ".ssh", ".aws", ".azure", ".kube", ".docker", ".gnupg", "gcloud",
    ".direnv",
}

# Ten thiet bi danh rieng cua Windows. Path.resolve() tren Windows co the kich
# hoat truy van SMB/device truoc khi containment duoc kiem tra, nen phai chan
# theo cu phap TRUOC khi resolve.
WINDOWS_RESERVED_NAMES = {
    "con", "prn", "aux", "nul",
    *(f"com{i}" for i in range(1, 10)),
    *(f"lpt{i}" for i in range(1, 10)),
}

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
# Cache/agent dirs khong bao gio chua ma nguon du an. ".solocode" luon bi bo qua:
# tren repo harness no chiem phan lon so file va lam find/search tra ket qua rac.
IGNORED_DIRS = {
    ".git", "node_modules", "target", ".venv", "venv", "__pycache__", "dist",
    "build", ".next", ".pytest_cache", ".ruff_cache", ".mypy_cache", ".tox",
    ".nox", "coverage", "htmlcov", ".harness-tmp", ".idea", ".vs", ".solocode",
    ".direnv",
}
# Cac thu muc harness (khai bao trong [boundaries].dirs cua .harness.lock) chi
# bi bo qua khi repo KHONG o mode "root". O mode "root", .kilo/.opencode/... la
# mot phan cua workspace va van can duoc tim (hook/plugin).
_HARNESS_IGNORED_CACHE: dict[str, tuple[int | None, tuple[str, ...]]] = {}
_HARNESS_CACHE_LOCK = threading.Lock()
MAX_BYTES = 350_000  # Tối đa 350 KB / lần đọc đơn
MAX_BATCH_BYTES = 500_000  # Tối đa 500 KB cho 1 lần đọc gộp nhiều vùng
MAX_BATCH_TARGETS = 10
MAX_FIND_RESULTS = 300
MAX_FIND_SECONDS = 3.0
MAX_SLICE_LINES = 2500
DEFAULT_SLICE_LINES = 1000
MAX_SLICE_FILE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_SYMBOL_FILE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_SEARCH_FILE_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_SEARCH_QUERY_CHARS = 120
MAX_SEARCH_SECONDS = 3.0
# Regex do model cung cap co the backtracking ham mu ((a+)+$) tren mot dong dai:
# deadline chi duoc kiem giua cac dong nen ReDoS treo ca threadpool. Mac dinh tat;
# bat bang MCP_SEARCH_REGEX=1 khi that su can.
SEARCH_REGEX_ENABLED = os.environ.get("MCP_SEARCH_REGEX", "0").strip() == "1"
MAX_SYMBOLS = 450
MAX_SEARCH_HITS = 120
SAFE_GIT_REF_RE = re.compile(r"^[A-Za-z0-9_./~^][A-Za-z0-9_./~^-]{0,63}$")

# Khi ket qua bi cat (gioi han so luong hoac het ngan sach thoi gian), chen mot
# muc danh dau thay vi im lang bo bot. Giu nguyen kieu list[...] de khong pha
# client dang doc ket qua.
TRUNCATED_MARK = "<truncated>"


def _find_truncated_note(reason: str) -> str:
    detail = (
        f"da dat gioi han {MAX_FIND_RESULTS} ket qua"
        if reason == "cap"
        else f"da het ngan sach {MAX_FIND_SECONDS:g} giay"
    )
    return (
        f"{TRUNCATED_MARK} {detail}; thu hep 'pattern', giam 'max_depth' "
        "hoac chia nho thu muc."
    )


def _search_truncated_hit(reason: str, limit: int) -> dict[str, object]:
    detail = (
        f"da dat gioi han {limit} ket qua"
        if reason == "hits"
        else f"da het ngan sach {MAX_SEARCH_SECONDS:g} giay"
    )
    return {
        "file": TRUNCATED_MARK,
        "line": 0,
        "text": f"{detail}; thu hep 'path_prefix'/'glob' hoac dung 'query' cu the hon.",
        "truncated": True,
    }


KEY_FILE = Path(__file__).parent / ".secret_key"


def _load_or_create_secret() -> str:
    """Doc token path-auth; khong lam sap import khi FS chi-doc.

    Tren may khoa quyen/ổ đĩa read-only, ghi file that bai chi lam token doi
    moi lan khoi dong (van dung duoc), khong duoc nem loi luc import.
    """
    try:
        existing = KEY_FILE.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    except OSError:
        pass
    token = secrets.token_hex(24)
    try:
        KEY_FILE.write_text(token, encoding="utf-8")
    except OSError as exc:
        print(f"[warn] khong ghi duoc {KEY_FILE}: {exc}")
    return token


SECRET_TOKEN = _load_or_create_secret()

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


def _count_pending_items() -> int:
    """Dem muc chua xong; file khong co meta hop le van tinh la dang cho.

    Truoc day gioi han 100 dem ca muc da "done", nen don tren dashboard khong
    giai phong duoc cho (chi xoa moi giai phong).
    """
    total = 0
    for path in INBOX_DIR.glob("*.md"):
        meta = _read_inbox_meta(path)
        if meta is None or meta.get("status") != "done":
            total += 1
    return total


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


def _harness_ignored_prefixes(base: Path) -> tuple[str, ...]:
    """Doc [boundaries].dirs tu .harness.lock (fail-safe, khong dependency).

    Tra ve cac prefix POSIX tuong doi so voi `base`. Chi ap dung khi mode !=
    "root": o mode root, cac thu muc nhu .kilo/.opencode la mot phan workspace.
    """
    lock = base / ".harness.lock"
    try:
        mtime = lock.stat().st_mtime_ns
    except OSError:
        return ()

    key = str(lock)
    with _HARNESS_CACHE_LOCK:
        cached = _HARNESS_IGNORED_CACHE.get(key)
        if cached and cached[0] == mtime:
            return cached[1]

    prefixes: set[str] = set()
    try:
        import tomllib  # Python 3.11+

        data = tomllib.loads(lock.read_text(encoding="utf-8"))
        mode = str((data.get("harness") or {}).get("mode") or "").strip().lower()
        if mode != "root":
            for item in (data.get("boundaries") or {}).get("dirs") or []:
                if not isinstance(item, str):
                    continue
                rel = item.strip().replace("\\", "/").strip("/")
                if rel and rel not in {".", ".."} and ".." not in rel.split("/"):
                    prefixes.add(rel)
    except Exception:
        # File hong/thieu tomllib: fail-safe, khong lam sap search.
        prefixes = set()

    result = tuple(sorted(prefixes))
    with _HARNESS_CACHE_LOCK:
        _HARNESS_IGNORED_CACHE[key] = (mtime, result)
    return result


def _rel_posix(path: Path, base: Path) -> str:
    try:
        rel = path.relative_to(base)
    except ValueError:
        return ""
    return "" if not rel.parts else rel.as_posix()


def _is_ignored_dir(rel_posix: str, name: str, harness_prefixes: tuple[str, ...]) -> bool:
    if name in IGNORED_DIRS:
        return True
    if not harness_prefixes:
        return False
    for prefix in harness_prefixes:
        if rel_posix == prefix or rel_posix.startswith(prefix + "/"):
            return True
    return False


def _is_blocked_file(path: Path, resolved: Optional[Path] = None) -> bool:
    # So sanh khong phan biet hoa/thuong: tren Windows ".ENV" mo dung file ".env",
    # nen blocklist theo ten phai casefold ca hai phia.
    name = path.name.casefold()
    if name == ".env" or name.startswith(".env."):
        return True
    if name.startswith(".oauth_state") or name.startswith(".oauth_enroll"):
        return True
    if name in BLOCKED_NAMES or path.suffix.casefold() in BLOCKED_SUFFIXES:
        return True
    if any(part.casefold() in BLOCKED_DIR_COMPONENTS for part in path.parts):
        return True
    # MCP_OAUTH_STATE_FILE co the doi ten sang bat ky (vd "session.dat").
    if resolved is None:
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
    text = data[:MAX_BYTES].decode("utf-8-sig", errors="replace")
    if _looks_like_private_key(text):
        raise ValueError("Tep chua private key: bi chan.")
    if size > MAX_BYTES or len(data) > MAX_BYTES:
        return (
            text
            + f"\n\n[...Da cat bot vi vuot qua {MAX_BYTES // 1000} KB. Hay dung read_file_lines(root, rel_path, start_line, end_line) de doc tiep tung doan!]"
        )
    return text


def _get_root(root: str) -> Path:
    _reload_user_roots()
    with _ROOTS_LOCK:
        base = ALLOWED_DIRS.get(root)
        valid = ", ".join(sorted(ALLOWED_DIRS))
    if base is None:
        if not str(root or "").strip():
            raise ValueError(f"Thieu tham so 'root'. Cac alias hien co: {valid}")
        raise ValueError(f"Thu muc goc '{root}' khong hop le. Cac muc cho phep: {valid}")
    base = base.resolve()
    if not base.exists():
        raise ValueError(f"Thu muc '{root}' ({base}) chua ton tai tren may.")
    return base


def _unsafe_rel_path_reason(rel_path: str) -> Optional[str]:
    """Tra ve ly do neu rel_path la UNC/device/drive/absolute hoac ten thiet bi."""
    text = str(rel_path if rel_path is not None else "")
    stripped = text.strip()
    if stripped.startswith(("\\\\", "//", "\\\\?\\", "\\\\.\\")):
        return "duong dan UNC/device"
    if re.match(r"^[A-Za-z]:", stripped):
        return "duong dan o dia"
    try:
        if Path(stripped).is_absolute():
            return "duong dan tuyet doi"
    except (OSError, ValueError):
        return "duong dan khong hop le"
    for part in re.split(r"[\\/]+", stripped):
        base = part.strip().rstrip(". ").split(".", 1)[0].casefold()
        if base in WINDOWS_RESERVED_NAMES:
            return "ten thiet bi Windows"
    return None


def _looks_like_private_key(text: str) -> bool:
    sample = text[:65536]
    return "-----BEGIN " in sample and "PRIVATE KEY-----" in sample


def _safe_path(root: str, rel_path: str) -> Path:
    reason = _unsafe_rel_path_reason(rel_path)
    if reason:
        raise ValueError(f"Truy cap bi tu choi: {reason}.")
    base = _get_root(root)
    target = (base / rel_path).resolve()
    if not target.is_relative_to(base):
        raise ValueError("Truy cap bi tu choi: duong dan nam ngoai thu muc cho phep.")
    if _is_blocked_file(target, resolved=target):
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
def list_dir(root: str = "", rel_path: str = ".") -> list[str]:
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
def find_files(root: str = "", pattern: str = "*", max_depth: int = 5) -> list[str]:
    """Tim kiem tep theo mau glob (vi du: '*.py', '*.rs', '*.ts') trong thu muc goc voi gioi han do sau."""
    base = _get_root(root)
    results: list[str] = []
    base_depth = len(base.parts)
    harness_prefixes = _harness_ignored_prefixes(base)
    # Ngan sach thoi gian tao TRUOC khi walk, giong search_code: cay thu muc lon
    # (hoac o mang) khong duoc phep treo tool vo han.
    deadline = time.monotonic() + MAX_FIND_SECONDS
    truncated = ""

    for dirpath, dirnames, filenames in os.walk(base):
        if time.monotonic() >= deadline:
            truncated = _find_truncated_note("budget")
            break
        current = Path(dirpath)
        depth = len(current.parts) - base_depth
        rel_dir = _rel_posix(current, base)
        if depth >= max_depth:
            dirnames[:] = []
        else:
            # Sap xep de ket qua bi cat (cap/ngan sach) van on dinh giua cac lan goi.
            dirnames[:] = sorted(
                d for d in dirnames
                if not _is_ignored_dir(f"{rel_dir}/{d}" if rel_dir else d, d, harness_prefixes)
            )

        for fname in sorted(filenames):
            candidate = current / fname
            if _is_blocked_file(candidate):
                continue
            if fnmatch.fnmatch(fname, pattern):
                try:
                    resolved = candidate.resolve()
                except (OSError, RuntimeError):
                    continue
                # Symlink ten binh thuong co the tro toi .env: kiem tra lai sau
                # khi resolve, giong nhu search_code.
                if _is_blocked_file(resolved, resolved=resolved):
                    continue
                if resolved.is_relative_to(base):
                    results.append(resolved.relative_to(base).as_posix())
                    if len(results) >= MAX_FIND_RESULTS:
                        truncated = _find_truncated_note("cap")
                        break
        if truncated:
            break
    results.sort()
    if truncated:
        results.append(truncated)
    return results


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
        decoded = raw.decode("utf-8-sig", errors="replace")
        if _looks_like_private_key(decoded):
            raise ValueError("Tep chua private key: bi chan.")
        lines = decoded.splitlines()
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
    if _looks_like_private_key("\n".join(lines)):
        raise ValueError("Tep chua private key: bi chan.")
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
    stopped = False
    for idx in range(s, e + 1):
        entry = f"{idx}: {lines[idx - 1]}"
        entry_bytes = len(entry.encode("utf-8")) + 1  # +1 cho '\n'
        if total_bytes + entry_bytes > byte_budget:
            stopped = True
            break
        numbered.append(entry)
        total_bytes += entry_bytes
    if stopped:
        # Header cu ghi "Lines s-e" du byte budget da dung som; doi thanh "s+"
        # de nguoi doc biet con nua va tranh tuong da doc du e.
        numbered[0] = f"[File: {rel_path} | Lines {s}+ of {total} | {size_bytes} bytes]"
        numbered.append(f"[...Dung som do vuot gioi han {byte_budget // 1000} KB]")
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
    with _ROOTS_LOCK:
        known_roots = list(ALLOWED_DIRS)
    for known_root in known_roots:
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
def read_code_batch(root: str = "", specs: Optional[list[str]] = None) -> str:
    """Doc gop nhieu vung ma nguon/tai lieu trong DUY NHAT 1 lan goi tool (toi da 10 muc, tong tran 500 KB).
    Truyen danh sach chuoi 'specs' dang 'rel_path:start-end' (hoac 'root:rel_path:start-end'), vi du:
    ['src/app.py:1-250', 'src/core/engine.py:100-400'].
    """
    if not specs:
        raise ValueError("Can truyen danh sach 'specs' khong rong.")
    if len(specs) > MAX_BATCH_TARGETS:
        raise ValueError(f"Toi da {MAX_BATCH_TARGETS} muc trong mot lan read_code_batch.")

    # roots.json co the vua duoc sua: reload truoc khi parse spec de alias moi
    # duoc nhan dien trong cung mot lan goi tool.
    _reload_user_roots()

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
def list_symbols(root: str = "", rel_path: str = "", include_private_fn: bool = True) -> dict:
    """Trich muc luc cau truc (struct/fn trong Rust; heading trong Markdown; def/class trong Python; function/class/const top-level trong JS/TS) kem so dong."""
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
        py_re = re.compile(r"^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z0-9_]+)")
        for idx, line in enumerate(lines, start=1):
            m = py_re.match(line)
            if m:
                kind = m.group(2)
                name = m.group(3)
                is_dunder = name.startswith("__") and name.endswith("__")
                if kind == "def" and not include_private_fn and name.startswith("_") and not is_dunder:
                    continue
                symbols.append({"line": idx, "kind": kind, "signature": line.strip().rstrip(":")[:160]})
    elif suffix in {".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"}:
        # Chi khai bao top-level (cot 0): code long trong <script> cua HTML hoac
        # than ham thut le khong con bi tinh la "symbol" (truoc day index.html
        # sinh 148 muc, 104 la `const` cuc bo). Duoi khac tra muc luc rong thay
        # vi sinh "symbol" gia tu regex chung.
        gen_re = re.compile(
            r"^(?:export\s+)?(?:default\s+)?(?:async\s+)?"
            r"(function|class|const|interface|type|enum)\s+[A-Za-z0-9_$]+"
        )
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
    root: str = "",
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
    if regex and not SEARCH_REGEX_ENABLED:
        raise ValueError(
            "regex=True dang bi tat de chong ReDoS. Dat MCP_SEARCH_REGEX=1 "
            "(mcp-server/.env.local) neu that su can, va chi dung mau don gian."
        )
    limit = max(1, min(max_hits, MAX_SEARCH_HITS))

    flags = 0 if case_sensitive else re.IGNORECASE
    compiled = re.compile(query, flags) if regex else None
    needle = query if case_sensitive else query.lower()

    base = _get_root(root)
    search_root = _safe_path(root, path_prefix) if path_prefix.strip() else base
    hits: list[dict[str, object]] = []
    # Deadline phai tao TRUOC khi walk: neu tao sau, mot cay thu muc lon co the
    # ngon het ngan sach thoi gian truoc khi doc file dau tien.
    deadline = time.monotonic() + MAX_SEARCH_SECONDS
    harness_prefixes = _harness_ignored_prefixes(base)
    stop: dict[str, str] = {"reason": ""}

    def scan_file(fpath: Path) -> bool:
        """Quet mot file; tra ve False khi het deadline/du hit."""
        if time.monotonic() >= deadline:
            stop["reason"] = "budget"
            return False
        try:
            resolved = fpath.resolve()
        except (OSError, RuntimeError):
            return True
        if not resolved.is_relative_to(base) or _is_blocked_file(resolved, resolved=resolved):
            return True
        try:
            if resolved.stat().st_size > MAX_SEARCH_FILE_BYTES:
                return True
        except OSError:
            return True
        if _is_likely_binary(resolved):
            return True
        rel = resolved.relative_to(base).as_posix()
        try:
            with resolved.open("r", encoding="utf-8-sig", errors="replace") as fh:
                for idx, line in enumerate(fh, start=1):
                    # Kiem tra moi 100 dong: du re de cat som tren file lon, van
                    # khong goi monotonic cho tung dong.
                    if idx % 100 == 0 and time.monotonic() >= deadline:
                        stop["reason"] = "budget"
                        return False
                    line = line.rstrip("\r\n")
                    matched = (
                        bool(compiled.search(line))
                        if compiled
                        else (needle in (line if case_sensitive else line.lower()))
                    )
                    if matched:
                        hits.append({"file": rel, "line": idx, "text": line.strip()[:240]})
                        if len(hits) >= limit:
                            stop["reason"] = "hits"
                            return False
        except OSError:
            return True
        return True

    def finish() -> list[dict[str, object]]:
        if stop["reason"]:
            hits.append(_search_truncated_hit(stop["reason"], limit))
        return hits

    if search_root.is_file():
        candidates = [search_root]
        for fpath in candidates:
            if not scan_file(fpath):
                break
        return finish()

    if not search_root.is_dir():
        raise ValueError("path_prefix khong ton tai.")

    for dirpath, dirnames, filenames in os.walk(search_root):
        if time.monotonic() >= deadline:
            stop["reason"] = "budget"
            return finish()
        current = Path(dirpath)
        rel_dir = _rel_posix(current, base)
        dirnames[:] = sorted(
            d for d in dirnames
            if not _is_ignored_dir(f"{rel_dir}/{d}" if rel_dir else d, d, harness_prefixes)
        )
        for fname in sorted(filenames):
            candidate = current / fname
            if _is_blocked_file(candidate) or not fnmatch.fnmatch(fname, glob):
                continue
            if not scan_file(candidate):
                return finish()
    return finish()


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
    root: str = "",
    mode: str = "status",
    ref_spec: str = "HEAD~1..HEAD",
    path_filter: str = "",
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
        reason = _unsafe_rel_path_reason(clean_path)
        if reason:
            raise ValueError(f"path_filter bi tu choi: {reason}.")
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

    if _count_pending_items() >= INBOX_MAX_ITEMS:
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
    payload = f"<!-- inbox-meta: {meta_json} -->\n\n{clean_content}\n".encode("utf-8")
    # O_CREAT|O_EXCL tao file nguyen tu: hai request dong thoi khong the cung
    # ghi mot id (check exists + write truoc day la TOCTOU).
    try:
        fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise ValueError("trung id, hay thu lai")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(payload)
    except OSError:
        try:
            target.unlink()
        except OSError:
            pass
        raise

    return {
        "ok": True,
        "id": task_id,
        "title": clean_title,
        "project": clean_project,
        "bytes": body_bytes,
        "status": "pending",
    }


def _warn_nested_roots() -> None:
    """Canh bao khi 2 alias long nhau: se nhan doi ket qua find/search."""
    try:
        with _ROOTS_LOCK:
            items = sorted(ALLOWED_DIRS.items())
    except Exception:
        return
    for (alias_a, path_a), (alias_b, path_b) in itertools.combinations(items, 2):
        try:
            a = path_a.resolve()
            b = path_b.resolve()
        except OSError:
            continue
        if a == b:
            print(f"[roots] CANH BAO: alias '{alias_a}' va '{alias_b}' tro cung mot thu muc.")
        elif a.is_relative_to(b):
            print(f"[roots] CANH BAO: '{alias_a}' nam trong '{alias_b}' (root long nhau).")
        elif b.is_relative_to(a):
            print(f"[roots] CANH BAO: '{alias_b}' nam trong '{alias_a}' (root long nhau).")


if __name__ == "__main__":
    ALLOWED_DIRS["workspace"].mkdir(parents=True, exist_ok=True)
    _reload_user_roots()
    _warn_nested_roots()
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
