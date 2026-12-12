"""Quản lý danh sách thư mục được phép đọc (`roots.json`).

Tách riêng khỏi `readonly_mcp.py` để CLI (`manage_roots.py`) và server dùng
chung một logic kiểm tra. File này **không** expose qua MCP: model không thể
tự thêm quyền đọc, chỉ người dùng trên máy mới sửa được.

Định dạng `roots.json`:
    {
      "docs": "D:\\\\Tailieu",
      "data": "E:\\\\Data"
    }
"""
import json
import os
import re
from pathlib import Path

ROOTS_FILE = Path(
    os.environ.get("MCP_ROOTS_FILE") or (Path(__file__).parent / "roots.json")
)

# alias được dùng trong `root=` và trong spec của read_code_batch ("alias:path:1-50"),
# nên phải không chứa ':' và không có khoảng trắng.
ALIAS_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")

# Trùng tên root mặc định trong readonly_mcp.ALLOWED_DIRS sẽ ghi đè cấu hình gốc.
# Chỉ còn "workspace" là built-in; mọi dự án (kể cả alias "projects") khai báo
# qua roots.json.
RESERVED_ALIASES = {"workspace"}


MCP_DIR = Path(__file__).resolve().parent
REPO_ROOT = MCP_DIR.parent

_HOME_SENSITIVE_NAMES = (
    "Desktop",
    "Documents",
    "Downloads",
    "Pictures",
    "Music",
    "Videos",
    ".ssh",
    ".aws",
    ".azure",
    ".cloudflared",
    ".config",
    ".local",
)


def _get_data_root() -> Path:
    raw = os.environ.get("NEON_BRIDGE_HOME")
    target = Path(raw).expanduser() if raw else (REPO_ROOT / "runtime_data")
    try:
        return target.resolve()
    except OSError:
        return target.absolute()


def _is_system_denylisted(path: Path) -> bool:
    """Kiểm tra thư mục hệ thống / thư mục nhạy cảm trong home sau khi resolve."""
    try:
        home = Path.home().resolve()
    except (OSError, RuntimeError):
        home = None

    if home is not None:
        if path == home:
            return True
        for name in _HOME_SENSITIVE_NAMES:
            sensitive = home / name
            if path == sensitive or path.is_relative_to(sensitive):
                return True

    if os.name == "nt":
        sys_drive = (os.environ.get("SystemDrive") or "C:").rstrip("\\/") + "\\"
        drive_root = Path(sys_drive)
        for win_dir in (drive_root / "Windows", drive_root / "ProgramData"):
            if path == win_dir or path.is_relative_to(win_dir):
                return True
        # Chặn mọi C:\Program Files* (Program Files, Program Files (x86), ...)
        if (
            len(path.parts) >= 2
            and path.parts[0].casefold() == sys_drive.casefold()
            and path.parts[1].casefold().startswith("program files")
        ):
            return True
    else:
        for posix_dir in (Path("/etc"), Path("/usr"), Path("/var")):
            if path == posix_dir or path.is_relative_to(posix_dir):
                return True

    return False


def validate_root_path(raw) -> Path:
    """Chuẩn hoá + kiểm tra một đường dẫn trước khi cho vào allowlist."""
    text = str(raw or "").strip()
    if not text:
        raise ValueError("duong dan rong")

    path = Path(text).expanduser()
    if not path.is_absolute():
        raise ValueError(f"phai la duong dan tuyet doi: {text}")

    path = path.resolve()
    if not path.exists():
        raise ValueError(f"khong ton tai: {path}")
    if not path.is_dir():
        raise ValueError(f"khong phai thu muc: {path}")
    if len(path.parts) <= 1:
        raise ValueError(f"khong duoc tro vao goc o dia: {path}")

    if _is_system_denylisted(path):
        raise ValueError(f"khong duoc tro vao thu muc he thong/nhay cam: {path}")

    data_root = _get_data_root()
    for internal in (MCP_DIR, data_root):
        if path.is_relative_to(internal) or internal.is_relative_to(path):
            raise ValueError(f"khong duoc tro vao thu muc noi bo MCP/runtime_data: {path}")

    return path


def load(path=None) -> tuple[dict[str, Path], list[str]]:
    """Đọc roots.json -> (roots hợp lệ, danh sách lỗi). File thiếu = rỗng."""
    target = Path(path or ROOTS_FILE)
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}, []
    except Exception as exc:  # JSON hỏng, quyền, encoding...
        return {}, [f"doc {target} that bai: {exc}"]

    if not isinstance(data, dict):
        return {}, [f"{target.name} phai la object dang {{\"alias\": \"duong/dan\"}}"]

    roots: dict[str, Path] = {}
    errors: list[str] = []
    for alias, raw in data.items():
        if not isinstance(alias, str) or not ALIAS_RE.match(alias):
            errors.append(f"alias khong hop le: {alias!r} (chi a-z, 0-9, _-, bat dau bang chu)")
            continue
        if alias in RESERVED_ALIASES:
            errors.append(f"alias '{alias}' trung root mac dinh - bo qua")
            continue
        try:
            roots[alias] = validate_root_path(raw)
        except ValueError as exc:
            errors.append(f"{alias}: {exc}")
    return roots, errors


def save(roots: dict[str, Path], path=None) -> Path:
    """Ghi nguyên tử: file tạm rồi os.replace, tránh đọc phải file dở dang."""
    target = Path(path or ROOTS_FILE)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = {alias: str(Path(p)) for alias, p in roots.items()}
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    os.replace(tmp, target)
    return target


def read_raw(path=None) -> dict[str, str]:
    """Đọc thô để CLI sửa từng mục mà không làm mất entry đang sai."""
    target = Path(path or ROOTS_FILE)
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except Exception as exc:
        raise ValueError(f"doc {target} that bai: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"{target.name} phai la object {{alias: duong/dan}}")
    return {str(k): str(v) for k, v in data.items()}
