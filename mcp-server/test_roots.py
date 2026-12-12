"""Test cho roots.json hot-reload + CLI quản lý thư mục.

Chạy: python -m pytest mcp-server/test_roots.py -q
"""
import json
import os
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))

try:  # pragma: no cover - stub khi may chua cai fastmcp
    import fastmcp  # noqa: F401
except ModuleNotFoundError:  # pragma: no cover
    stub = types.ModuleType("fastmcp")

    class _FastMCP:
        def __init__(self, *args, **kwargs):
            pass

        def tool(self, *args, **kwargs):
            if len(args) == 1 and callable(args[0]) and not kwargs:
                return args[0]

            def deco(fn):
                return fn
            return deco

        def run(self, *args, **kwargs):
            raise RuntimeError("stub FastMCP khong chay server")

    stub.FastMCP = _FastMCP
    sys.modules["fastmcp"] = stub

import manage_roots  # noqa: E402
import readonly_mcp as m  # noqa: E402
import roots_config as rc  # noqa: E402


def _raw(tool):
    return getattr(tool, "fn", tool)


def _touch_future(path: Path) -> None:
    """Đẩy mtime lên tương lai để chắc chắn reload thấy thay đổi."""
    future = os.path.getmtime(path) + 10
    os.utime(path, (future, future))


def _use_roots_file(monkeypatch, path: Path) -> None:
    monkeypatch.setattr(m, "ROOTS_FILE", path)
    monkeypatch.setattr(m, "_ROOTS_CACHE", {"mtime": object(), "aliases": set()})


# ------------------------------------------------------------ validate path
def test_validate_chap_nhan_thu_muc_that(tmp_path):
    assert rc.validate_root_path(str(tmp_path)) == tmp_path.resolve()


def test_validate_tu_choi_duong_dan_tuong_doi():
    with pytest.raises(ValueError, match="tuyet doi"):
        rc.validate_root_path("some/relative/dir")


def test_validate_tu_choi_thu_muc_khong_ton_tai(tmp_path):
    with pytest.raises(ValueError, match="khong ton tai"):
        rc.validate_root_path(str(tmp_path / "khong-co"))


def test_validate_tu_choi_tep(tmp_path):
    f = tmp_path / "a.txt"
    f.write_text("x", encoding="utf-8")
    with pytest.raises(ValueError, match="khong phai thu muc"):
        rc.validate_root_path(str(f))


def test_validate_tu_choi_goc_o_dia():
    anchor = Path(Path.cwd().anchor)
    with pytest.raises(ValueError, match="goc o dia"):
        rc.validate_root_path(str(anchor))


# --------------------------------------------------------------- load/save
def test_save_roi_load_khop(tmp_path):
    target = tmp_path / "roots.json"
    rc.save({"docs": tmp_path}, target)

    roots, errors = rc.load(target)
    assert errors == []
    assert roots == {"docs": tmp_path.resolve()}


def test_load_bao_loi_alias_sai_va_alias_mac_dinh(tmp_path):
    target = tmp_path / "roots.json"
    target.write_text(
        json.dumps({
            "docs": str(tmp_path),
            "Co Dau": str(tmp_path),
            "workspace": str(tmp_path),
        }),
        encoding="utf-8",
    )

    roots, errors = rc.load(target)
    assert list(roots) == ["docs"]
    assert any("alias khong hop le" in e for e in errors)
    assert any("trung root mac dinh" in e for e in errors)


def test_load_json_hong_tra_loi_chu_khong_crash(tmp_path):
    target = tmp_path / "roots.json"
    target.write_text("{khong-phai-json", encoding="utf-8")

    roots, errors = rc.load(target)
    assert roots == {}
    assert errors and "that bai" in errors[0]


def test_file_khong_ton_tai_la_rong(tmp_path):
    roots, errors = rc.load(tmp_path / "missing.json")
    assert (roots, errors) == ({}, [])


# ------------------------------------------------------------ hot reload
def test_hot_reload_them_thu_muc_khong_can_restart(tmp_path, monkeypatch):
    roots_file = tmp_path / "roots.json"
    shared = tmp_path / "docs"
    shared.mkdir()
    _use_roots_file(monkeypatch, roots_file)

    with pytest.raises(ValueError):
        m._get_root("docs")

    rc.save({"docs": shared}, roots_file)
    assert m._get_root("docs") == shared.resolve()


def test_hot_reload_xoa_thu_muc(tmp_path, monkeypatch):
    roots_file = tmp_path / "roots.json"
    shared = tmp_path / "docs"
    shared.mkdir()
    _use_roots_file(monkeypatch, roots_file)
    rc.save({"docs": shared}, roots_file)
    assert "docs" in _raw(m.list_roots)()

    rc.save({}, roots_file)
    _touch_future(roots_file)
    assert "docs" not in _raw(m.list_roots)()


def test_json_hong_giu_cau_hinh_tot_gan_nhat(tmp_path, monkeypatch):
    roots_file = tmp_path / "roots.json"
    shared = tmp_path / "docs"
    shared.mkdir()
    _use_roots_file(monkeypatch, roots_file)
    rc.save({"docs": shared}, roots_file)
    assert m._get_root("docs") == shared.resolve()

    roots_file.write_text("{hong", encoding="utf-8")
    _touch_future(roots_file)
    assert m._get_root("docs") == shared.resolve(), "khong duoc mat quyen vi file hong"


def test_root_mac_dinh_khong_bi_file_ghi_de(tmp_path, monkeypatch):
    roots_file = tmp_path / "roots.json"
    _use_roots_file(monkeypatch, roots_file)
    original = m.ALLOWED_DIRS["workspace"]
    roots_file.write_text(json.dumps({"workspace": str(tmp_path)}), encoding="utf-8")

    m._reload_user_roots()
    assert m.ALLOWED_DIRS["workspace"] == original
    assert m.ALLOWED_DIRS["workspace"] != tmp_path.resolve()


def test_projects_khong_con_la_root_builtin(tmp_path, monkeypatch):
    roots_file = tmp_path / "roots.json"
    _use_roots_file(monkeypatch, roots_file)
    assert "projects" not in m.ALLOWED_DIRS

    shared = tmp_path / "du-an"
    shared.mkdir()
    rc.save({"projects": shared}, roots_file)
    assert m._get_root("projects") == shared.resolve()


def test_thieu_root_bao_loi_kem_danh_sach_alias():
    with pytest.raises(ValueError, match="Thieu tham so 'root'.*workspace"):
        m._get_root("")


def test_read_code_batch_nap_alias_moi_trong_cung_lan_goi(tmp_path, monkeypatch):
    roots_file = tmp_path / "roots.json"
    _use_roots_file(monkeypatch, roots_file)
    proj_a = tmp_path / "proj-a"
    proj_b = tmp_path / "proj-b"
    for proj, text in ((proj_a, "line1\nline2\n"), (proj_b, "alpha\nbeta\n")):
        proj.mkdir()
        (proj / "f.py").write_text(text, encoding="utf-8")

    rc.save({"alpha": proj_a}, roots_file)
    _touch_future(roots_file)
    out = _raw(m.read_code_batch)(root="", specs=["alpha:f.py:1-2"])
    assert "line1" in out

    # Sua roots.json roi goi batch ngay: reload phai xay ra truoc _parse_batch_spec.
    rc.save({"beta": proj_b}, roots_file)
    _touch_future(roots_file)
    out = _raw(m.read_code_batch)(root="", specs=["beta:f.py:1-2"])
    assert "alpha" in out


def test_canh_bao_root_long_nhau(tmp_path, monkeypatch, capsys):
    parent = tmp_path / "parent"
    child = parent / "child"
    child.mkdir(parents=True)
    monkeypatch.setattr(m, "ALLOWED_DIRS", {"a": parent, "b": child, "workspace": tmp_path / "ws"})
    m._warn_nested_roots()
    out = capsys.readouterr().out
    assert "root long nhau" in out


# ------------------------------------------------------------------ CLI
def test_cli_add_va_remove(tmp_path, monkeypatch, capsys):
    roots_file = tmp_path / "roots.json"
    monkeypatch.setattr(rc, "ROOTS_FILE", roots_file)
    shared = tmp_path / "docs"
    shared.mkdir()

    assert manage_roots.main(["add", "docs", str(shared)]) == 0
    assert json.loads(roots_file.read_text(encoding="utf-8"))["docs"] == str(shared.resolve())

    assert manage_roots.main(["remove", "docs"]) == 0
    assert json.loads(roots_file.read_text(encoding="utf-8")) == {}


def test_cli_tu_choi_alias_mac_dinh(tmp_path, monkeypatch):
    monkeypatch.setattr(rc, "ROOTS_FILE", tmp_path / "roots.json")
    shared = tmp_path / "docs"
    shared.mkdir()

    assert manage_roots.main(["add", "workspace", str(shared)]) == 1
    assert not (tmp_path / "roots.json").exists()


def test_cli_tu_choi_goc_o_dia(tmp_path, monkeypatch):
    monkeypatch.setattr(rc, "ROOTS_FILE", tmp_path / "roots.json")
    assert manage_roots.main(["add", "root", str(Path(Path.cwd().anchor))]) == 1


# --------------------------------------------------- F-05 denylist
def test_validate_tu_choi_home_va_thu_muc_nhay_cam(tmp_path, monkeypatch):
    fake_home = tmp_path / "fake_home"
    fake_home.mkdir()
    monkeypatch.setattr(rc.Path, "home", classmethod(lambda cls: fake_home))

    with pytest.raises(ValueError, match="he thong/nhay cam"):
        rc.validate_root_path(str(fake_home))

    for sub in ("Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos",
                ".ssh", ".aws", ".azure", ".cloudflared", ".config", ".local"):
        d = fake_home / sub
        d.mkdir()
        with pytest.raises(ValueError, match="he thong/nhay cam"):
            rc.validate_root_path(str(d))
        nested = d / "sub"
        nested.mkdir()
        with pytest.raises(ValueError, match="he thong/nhay cam"):
            rc.validate_root_path(str(nested))


def test_validate_tu_choi_thu_muc_he_thong_windows():
    if os.name != "nt":
        pytest.skip("Chi chay tren Windows")
    win_dir = Path(os.environ.get("SystemDrive", "C:") + "\\Windows")
    if win_dir.exists():
        with pytest.raises(ValueError, match="he thong/nhay cam"):
            rc.validate_root_path(str(win_dir))


def test_validate_tu_choi_mcp_dir_va_data_root_hai_chieu(tmp_path, monkeypatch):
    # MCP_DIR va cha/con cua MCP_DIR
    with pytest.raises(ValueError, match="noi bo MCP/runtime_data"):
        rc.validate_root_path(str(rc.MCP_DIR))
    with pytest.raises(ValueError, match="noi bo MCP/runtime_data"):
        rc.validate_root_path(str(rc.REPO_ROOT))
    ws = rc.MCP_DIR / "workspace"
    if ws.exists():
        with pytest.raises(ValueError, match="noi bo MCP/runtime_data"):
            rc.validate_root_path(str(ws))

    # DATA_ROOT (NEON_BRIDGE_HOME) va cha/con cua DATA_ROOT
    custom_data = tmp_path / "parent_dir" / "runtime_data"
    child_data = custom_data / "inbox"
    child_data.mkdir(parents=True)
    monkeypatch.setenv("NEON_BRIDGE_HOME", str(custom_data))

    with pytest.raises(ValueError, match="noi bo MCP/runtime_data"):
        rc.validate_root_path(str(custom_data))
    with pytest.raises(ValueError, match="noi bo MCP/runtime_data"):
        rc.validate_root_path(str(child_data))
    with pytest.raises(ValueError, match="noi bo MCP/runtime_data"):
        rc.validate_root_path(str(custom_data.parent))


# --------------------------------------------------- bề mặt MCP chỉ đọc
def test_khong_co_tool_mcp_de_tu_them_quyen():
    """Model không được có đường nào tự thêm root; chỉ file local + CLI."""
    for name in ("add_root", "remove_root", "grant_root"):
        assert not hasattr(m, name)
