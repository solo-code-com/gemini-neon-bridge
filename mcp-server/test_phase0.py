"""Phase 0 regression tests cho MCP server read-only.

Chay: python -m pytest mcp-server/test_phase0.py -q
"""
import inspect
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))

# Cho phep chay test ma khong can cai fastmcp: stub toi thieu neu thieu.
try:  # pragma: no cover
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

import readonly_mcp as m  # noqa: E402


def _raw(tool):
    """FastMCP boc ham goc trong .fn (hoac tra ve chinh no neu la ham thuong)."""
    return getattr(tool, "fn", tool)


# ----------------------------------------------------------- 0.2 secret key
def test_secret_key_khong_ghi_duoc_thi_van_chay(tmp_path, monkeypatch):
    target = tmp_path / "khong-co-thu-muc" / ".secret_key"
    monkeypatch.setattr(m, "KEY_FILE", target)

    token = m._load_or_create_secret()

    assert len(token) == 48
    assert all(c in "0123456789abcdef" for c in token)
    assert not target.exists()


# ---------------------------------------------------------------- 0.3 byte
def test_byte_budget_dem_utf8_bytes_khong_phai_ky_tu(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    src = tmp_path / "vi.txt"
    src.write_text(
        "\n".join(f"Dòng số {i} có dấu tiếng Việt và emoji 🚀🚀" for i in range(1, 800)),
        encoding="utf-8",
    )

    out = m._read_numbered_slice("workspace", "vi.txt", 1, 800, byte_budget=4000)

    assert "Dung som" in out, "phai cat som khi vuot ngan sach"
    # Header khong duoc noi da doc du 1-800 khi byte budget dung giua chung.
    assert "Lines 1+" in out
    # Cho phep sai so nho cho header + dong thong bao cat.
    assert len(out.encode("utf-8")) <= 4000 + 200, (
        f"vuot ngan sach: {len(out.encode('utf-8'))} bytes"
    )


def test_byte_budget_khong_cat_khi_du_cho(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    src = tmp_path / "small.txt"
    src.write_text("a\nb\nc\n", encoding="utf-8")
    out = m._read_numbered_slice("workspace", "small.txt", 1, 3, byte_budget=10_000)
    assert "Dung som" not in out
    assert "3: c" in out


# ------------------------------------------------- 0.4 mutable default arg
def test_read_code_batch_default_khong_phai_list_rong():
    sig = inspect.signature(_raw(m.read_code_batch))
    assert sig.parameters["specs"].default is None


def test_read_code_batch_specs_rong_thi_bao_loi():
    with pytest.raises(ValueError):
        _raw(m.read_code_batch)(specs=None)


# ------------------------------------------------ 0.5 khong lo token day du
def test_mask_khong_lo_token():
    mask = getattr(m, "_mask", None)
    if mask is None:  # _mask duoc dinh nghia trong __main__, chap nhan vang mat
        pytest.skip("_mask chi ton tai trong entrypoint")
    token = "0123456789abcdef0123456789abcdef"
    masked = mask(token)
    assert token not in masked
    assert masked.startswith("0123") and masked.endswith("cdef")


# --------------------------------------- regression: chan path traversal
@pytest.mark.parametrize("bad", ["../../etc/passwd", "..\\..\\windows\\win.ini", "/etc/passwd"])
def test_safe_path_chan_traversal(bad):
    with pytest.raises(Exception):
        m._safe_path("workspace", bad)


def test_safe_path_chan_file_bi_cam(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / ".env").write_text("SECRET=1", encoding="utf-8")
    with pytest.raises(Exception):
        m._safe_path("workspace", ".env")


@pytest.mark.parametrize("name", [".oauth_state.json", ".oauth_state.json.tmp", ".oauth_state"])
def test_oauth_state_khong_doc_duoc_qua_mcp(tmp_path, monkeypatch, name):
    """Token OAuth nam trong state file: neu root duoc cap quyen chua no thi
    model van khong duoc doc, ke ca khi MCP_OAUTH_STATE_FILE doi ten."""
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    state = tmp_path / name
    state.write_text(
        '{"access_tokens": {"abc": {"token": "test_access_thuc_te"}}}',
        encoding="utf-8",
    )

    with pytest.raises(Exception, match="nhay cam"):
        m._safe_path("workspace", name)
    with pytest.raises(Exception):
        _raw(m.read_file)("workspace", name)


@pytest.mark.parametrize(
    "name",
    [".ENV", ".Env.Local", ".OAUTH_STATE.JSON", "ID_RSA", "Credentials.JSON", "Secrets.Json"],
)
def test_blocklist_khong_phan_biet_hoa_thuong(name):
    """Windows khong phan biet hoa/thuong: '.ENV' mo dung file '.env'."""
    assert m._is_blocked_file(Path(name)) is True


@pytest.mark.parametrize(
    "name", [".env.staging", ".env.development", ".npmrc", ".pypirc", ".netrc", ".git-credentials"]
)
def test_blocklist_mo_rong_env_va_file_secret(name):
    assert m._is_blocked_file(Path(name)) is True


def test_runtime_data_bi_chan_toan_bo(tmp_path, monkeypatch):
    """Token dashboard, turns, ledger, log, inbox nam trong DATA_ROOT: khong doc qua MCP."""
    data_root = tmp_path / "runtime_data"
    monkeypatch.setattr(m, "DATA_ROOT", data_root)
    (data_root / "turns").mkdir(parents=True)

    assert m._is_blocked_file(data_root / "dashboard_token") is True
    assert m._is_blocked_file(data_root / "turns" / "x.json") is True
    assert m._is_blocked_file(tmp_path / "other.txt") is False


def test_oauth_mode_fail_closed_khi_thieu_public_host():
    """MCP_AUTH_MODE=oauth ma khong tao duoc provider -> phai exit, khong ha cap path."""
    pytest.importorskip("fastmcp")
    import os
    import subprocess
    import sys

    env = os.environ.copy()
    env["MCP_AUTH_MODE"] = "oauth"
    env["MCP_PUBLIC_HOST"] = ""
    proc = subprocess.run(
        [sys.executable, "-c", "import readonly_mcp"],
        cwd=str(Path(__file__).parent),
        env=env,
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0
    combined = (proc.stdout or "") + (proc.stderr or "")
    assert "MCP_PUBLIC_HOST" in combined


def test_git_args_co_co_an_toan():
    """git read-only phai tat fsmonitor/pager va ext-diff."""
    diff_args = m._git_argv(["diff", "--stat"])
    assert diff_args[:1] == ["git"]
    assert "core.fsmonitor=false" in diff_args
    assert "--no-ext-diff" in diff_args
    assert "--no-textconv" in diff_args

    status_args = m._git_argv(["status", "--short"])
    assert "core.fsmonitor=false" in status_args
    assert "--no-ext-diff" not in status_args


def test_block_oauth_state_theo_canonical_path(tmp_path, monkeypatch):
    """MCP_OAUTH_STATE_FILE co the doi ten sang 'session.dat' trong root doc duoc."""
    custom = tmp_path / "session.dat"
    custom.write_text("{}", encoding="utf-8")
    resolved = custom.resolve()
    monkeypatch.setattr(m, "OAUTH_STATE_PATHS", {resolved, Path(str(resolved) + ".tmp")})

    assert m._is_blocked_file(custom) is True
    assert m._is_blocked_file(tmp_path / "khac.dat") is False


def test_git_audit_chan_diff_chua_file_bi_cam(tmp_path, monkeypatch):
    """read_file chan .env nhung git diff van in noi dung neu file da duoc track."""
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    env_file = tmp_path / ".env"
    env_file.write_text("SECRET=1", encoding="utf-8")
    subprocess.run(["git", "add", "-f", ".env"], cwd=tmp_path, check=True)
    subprocess.run(
        ["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"],
        cwd=tmp_path,
        check=True,
    )
    env_file.write_text("SECRET=2", encoding="utf-8")

    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    with pytest.raises(Exception, match="bi chan"):
        _raw(m.git_audit)(root="workspace", mode="diff", ref_spec="", path_filter="")
    with pytest.raises(Exception, match="bi chan"):
        _raw(m.git_audit)(root="workspace", mode="diff_stat", ref_spec="", path_filter="")


def test_git_audit_van_chay_khi_khong_co_file_cam(tmp_path, monkeypatch):
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    src = tmp_path / "app.py"
    src.write_text("print(1)\n", encoding="utf-8")
    subprocess.run(["git", "add", "app.py"], cwd=tmp_path, check=True)
    subprocess.run(
        ["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"],
        cwd=tmp_path,
        check=True,
    )
    src.write_text("print(2)\n", encoding="utf-8")

    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    out = _raw(m.git_audit)(root="workspace", mode="diff", ref_spec="", path_filter="")
    assert "print(2)" in out


def test_tep_json_thuong_van_doc_duoc(tmp_path, monkeypatch):
    """Chot chan khong duoc qua tay: JSON khong nhay cam van doc binh thuong."""
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "notes.json").write_text('{"a": 1}', encoding="utf-8")

    assert m._safe_path("workspace", "notes.json").name == "notes.json"


def test_read_file_bo_bom_utf8(tmp_path, monkeypatch):
    """Notepad/PowerShell thuong ghi BOM; model khong nen thay ky tu \\ufeff."""
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "bom.txt").write_bytes("Xin chao".encode("utf-8-sig"))

    out = _raw(m.read_file)("workspace", "bom.txt")
    assert not out.startswith("\ufeff")
    assert out.startswith("Xin chao")


# ------------------------------------------- ten server (serverInfo.name)
def test_ten_server_mac_dinh_la_solo_code_mcp():
    assert m.MCP_SERVER_NAME == "Solo-Code-ReadLocal"
    if hasattr(m.mcp, "name"):  # stub FastMCP khong co thuoc tinh nay
        assert m.mcp.name == "Solo-Code-ReadLocal"


def test_ten_server_doc_duoc_tu_env(monkeypatch):
    import importlib

    monkeypatch.setenv("MCP_SERVER_NAME", "Ten-Khac")
    reloaded = importlib.reload(m)
    try:
        assert reloaded.MCP_SERVER_NAME == "Ten-Khac"
        if hasattr(reloaded.mcp, "name"):
            assert reloaded.mcp.name == "Ten-Khac"
    finally:
        monkeypatch.delenv("MCP_SERVER_NAME", raising=False)
        importlib.reload(m)


# ------------------------------------- regression: git ref khong bi injection
@pytest.mark.parametrize("bad", ["main; rm -rf /", "--upload-pack=evil", "a b", "`id`"])
def test_git_ref_regex_chan_injection(bad):
    assert not m.SAFE_GIT_REF_RE.match(bad)

def test_git_audit_chan_file_cam_trong_thu_muc_unicode(tmp_path, monkeypatch):
    """Ten thu muc co dau cach/Unicode khong duoc lam lot file cam qua quotepath."""
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    folder = tmp_path / "tài liệu"
    folder.mkdir()
    env_file = folder / ".env"
    env_file.write_text("SECRET=1", encoding="utf-8")
    subprocess.run(["git", "add", "-f", "tài liệu/.env"], cwd=tmp_path, check=True)
    subprocess.run(
        ["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"],
        cwd=tmp_path,
        check=True,
    )
    env_file.write_text("SECRET=2", encoding="utf-8")

    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    with pytest.raises(Exception, match="bi chan"):
        _raw(m.git_audit)(root="workspace", mode="diff", ref_spec="", path_filter="")


def test_git_audit_tu_choi_magic_pathspec(tmp_path, monkeypatch):
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)

    with pytest.raises(Exception, match="bat dau bang ':'"):
        _raw(m.git_audit)(
            root="workspace", mode="diff", ref_spec="", path_filter=":(glob)**/*.env"
        )


def test_find_files_bo_qua_symlink_tro_toi_file_cam(tmp_path, monkeypatch):
    """Symlink t?n b?nh th??ng tr? t?i .env kh?ng ???c xu?t hi?n trong k?t qu?."""
    (tmp_path / ".env").write_text("SECRET=1", encoding="utf-8")
    link = tmp_path / "notes.txt"
    try:
        link.symlink_to(tmp_path / ".env")
    except (OSError, NotImplementedError):
        pytest.skip("moi truong khong cho tao symlink")

    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    found = _raw(m.find_files)(root="workspace", pattern="*", max_depth=3)
    assert "notes.txt" not in found


# ------------------------------------------- F-07: list_dir symlink & blocklist
@pytest.mark.parametrize(
    "name",
    ["id_ecdsa", ".pgpass", ".my.cnf", "terraform.tfstate", "vault.kdbx"],
)
def test_blocklist_mo_rong_f07(name):
    assert m._is_blocked_file(Path(name)) is True


def test_list_dir_bo_qua_symlink_tro_toi_file_cam(tmp_path, monkeypatch):
    (tmp_path / ".env").write_text("SECRET=1", encoding="utf-8")
    (tmp_path / "ok.txt").write_text("hello", encoding="utf-8")
    link = tmp_path / "notes.txt"
    try:
        link.symlink_to(tmp_path / ".env")
    except (OSError, NotImplementedError):
        pytest.skip("moi truong khong cho tao symlink")

    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    entries = _raw(m.list_dir)(root="workspace", rel_path=".")
    assert "ok.txt" in entries
    assert "notes.txt" not in entries


# ------------------------------------------- F-08: Memory DoS & ReDoS
def test_read_text_capped_khong_nap_het_file_lon(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    big = tmp_path / "big.txt"
    # Ghi file 6 MB (> MAX_BYTES 350 KB)
    big.write_bytes(b"A" * (6 * 1024 * 1024))

    monkeypatch.setattr(Path, "read_bytes", lambda self: (_ for _ in ()).throw(AssertionError("khong duoc goi read_bytes()")))
    out = _raw(m.read_file)("workspace", "big.txt")
    assert "Da cat bot" in out
    assert f"{m.MAX_BYTES // 1000} KB" in out
    assert len(out.encode("utf-8")) <= m.MAX_BYTES + 1024


def test_read_numbered_slice_khong_nap_het_file_lon(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    big = tmp_path / "big_lines.txt"
    big.write_bytes((b"line_content_1234567890\n") * 250_000)  # ~6 MB

    monkeypatch.setattr(Path, "read_text", lambda self, *a, **kw: (_ for _ in ()).throw(AssertionError("khong duoc goi read_text()")))
    out = m._read_numbered_slice("workspace", "big_lines.txt", start_line=1, end_line=50)
    assert "1: line_content_1234567890" in out
    assert "tep qua lon" in out

    with pytest.raises(ValueError, match="Tep qua lon"):
        m._read_numbered_slice("workspace", "big_lines.txt", start_line=10, end_line=20)


def test_list_symbols_bo_qua_file_lon_hon_5mb(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    big = tmp_path / "big.py"
    big.write_bytes(b"# comment\n" * 600_000)  # ~6 MB

    with pytest.raises(ValueError, match="Tep qua lon"):
        _raw(m.list_symbols)(root="workspace", rel_path="big.py")


def test_search_code_gioi_han_query_va_bo_qua_file_10mb(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "small.py").write_text("target_token = 1\n", encoding="utf-8")
    huge = tmp_path / "huge.log"
    huge.write_bytes(b"target_token\n" * 1_000_000)  # ~13 MB

    with pytest.raises(ValueError, match="toi da 120"):
        _raw(m.search_code)(root="workspace", query="x" * 121)

    hits = _raw(m.search_code)(root="workspace", query="target_token")
    files = {h["file"] for h in hits}
    assert "small.py" in files
    assert "huge.log" not in files


def test_search_code_dung_khi_qua_deadline(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "a.py").write_text("needle\n", encoding="utf-8")
    (tmp_path / "b.py").write_text("needle\n", encoding="utf-8")

    # Gia lap thoi gian troi nhanh sau lan doc dau tien
    calls = {"n": 0}

    def fake_monotonic():
        calls["n"] += 1
        # deadline() + check trong vong walk + check truoc file dau tien = 3 lan.
        return 0.0 if calls["n"] <= 3 else 10.0

    monkeypatch.setattr(m.time, "monotonic", fake_monotonic)
    hits = _raw(m.search_code)(root="workspace", query="needle")
    # a.py khop truoc khi het gio; muc cuoi la dau hieu bi cat, khong phai hit.
    assert hits[0]["file"] == "a.py"
    assert len(hits) == 2
    assert hits[1]["truncated"] is True
    assert hits[1]["file"] == m.TRUNCATED_MARK


def test_search_code_bao_khi_dat_gioi_han_hit(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "many.txt").write_text("needle\n" * 50, encoding="utf-8")

    hits = _raw(m.search_code)(root="workspace", query="needle", max_hits=3)
    assert [h["line"] for h in hits[:3]] == [1, 2, 3]
    assert len(hits) == 4
    assert hits[-1]["truncated"] is True
    assert hits[-1]["file"] == m.TRUNCATED_MARK
    assert "gioi han 3" in hits[-1]["text"]


def test_search_code_regex_tat_mac_dinh_chong_redos(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "a.py").write_text("needle\n", encoding="utf-8")

    # Mau backtracking ham mu khong duoc compile khi regex dang tat.
    with pytest.raises(ValueError, match="MCP_SEARCH_REGEX"):
        _raw(m.search_code)(root="workspace", query="(a+)+$", regex=True)

    monkeypatch.setattr(m, "SEARCH_REGEX_ENABLED", True)
    hits = _raw(m.search_code)(root="workspace", query="need.+", regex=True)
    assert [h["line"] for h in hits] == [1]


# ------------------------------- A0: search scope, .harness.lock, POSIX path
def test_find_files_luon_bo_qua_solocode_va_cache(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    for rel in (".solocode/huge.py", ".pytest_cache/x.py", ".ruff_cache/y.py", ".direnv/z.py", "src/real.py"):
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("x", encoding="utf-8")

    found = _raw(m.find_files)(root="workspace", pattern="*.py", max_depth=4)
    assert found == ["src/real.py"]


def test_harness_boundaries_chi_ignore_khi_mode_khac_root(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / ".harness.lock").write_text(
        '[harness]\nmode = "client"\n[boundaries]\ndirs = [".kilo", ".gemini"]\n',
        encoding="utf-8",
    )
    for rel in (".kilo/hook.py", ".gemini/plan.py", "src/app.py"):
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("needle\n", encoding="utf-8")

    assert _raw(m.find_files)(root="workspace", pattern="*.py") == ["src/app.py"]
    assert {h["file"] for h in _raw(m.search_code)(root="workspace", query="needle")} == {"src/app.py"}

    (tmp_path / ".harness.lock").write_text(
        '[harness]\nmode = "root"\n[boundaries]\ndirs = [".kilo", ".gemini"]\n',
        encoding="utf-8",
    )
    found = _raw(m.find_files)(root="workspace", pattern="*.py")
    assert ".kilo/hook.py" in found and ".gemini/plan.py" in found


def test_harness_lock_hong_khong_lam_sap_search(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / ".harness.lock").write_text("[[[ khong phai toml", encoding="utf-8")
    (tmp_path / "app.py").write_text("needle\n", encoding="utf-8")

    assert _raw(m.find_files)(root="workspace", pattern="*.py") == ["app.py"]
    assert len(_raw(m.search_code)(root="workspace", query="needle")) == 1


def test_find_files_tra_ve_posix_tren_windows(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    target = tmp_path / "pkg" / "mod.py"
    target.parent.mkdir()
    target.write_text("x", encoding="utf-8")

    found = _raw(m.find_files)(root="workspace", pattern="*.py")
    assert found == ["pkg/mod.py"]
    assert "\\" not in found[0]


def test_find_files_dung_khi_qua_deadline(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "a.py").write_text("x", encoding="utf-8")

    calls = {"n": 0}

    def fake_monotonic():
        calls["n"] += 1
        # Lan 1 tao deadline; lan 2 (dau walk) da coi nhu het gio.
        return 0.0 if calls["n"] <= 1 else 10.0

    monkeypatch.setattr(m.time, "monotonic", fake_monotonic)
    found = _raw(m.find_files)(root="workspace", pattern="*.py")
    assert len(found) == 1
    assert found[0].startswith(m.TRUNCATED_MARK)


def test_find_files_bao_khi_dat_gioi_han(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    src = tmp_path / "src"
    src.mkdir()
    for index in range(m.MAX_FIND_RESULTS + 5):
        (src / f"f{index:04d}.py").write_text("x", encoding="utf-8")

    found = _raw(m.find_files)(root="workspace", pattern="*.py")
    assert len(found) == m.MAX_FIND_RESULTS + 1
    assert found[-1].startswith(m.TRUNCATED_MARK)
    assert found[: m.MAX_FIND_RESULTS] == sorted(found[: m.MAX_FIND_RESULTS])


def test_list_symbols_loc_private_theo_ten(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "mod.py").write_text(
        "def public():\n"
        "    pass\n\n"
        "def _private():\n"
        "    pass\n\n"
        "class A:\n"
        "    def method(self):\n"
        "        pass\n\n"
        "    def _hidden(self):\n"
        "        pass\n",
        encoding="utf-8",
    )

    all_names = [s["signature"] for s in _raw(m.list_symbols)(
        root="workspace", rel_path="mod.py", include_private_fn=True
    )["symbols"]]
    assert any(n.startswith("def _private") for n in all_names)
    assert any(n.startswith("def _hidden") for n in all_names)

    public = [s["signature"] for s in _raw(m.list_symbols)(
        root="workspace", rel_path="mod.py", include_private_fn=False
    )["symbols"]]
    assert any(n.startswith("def public") for n in public)
    assert any(n.startswith("def method") for n in public)
    assert not any(n.startswith("def _") for n in public)


def test_list_symbols_giu_dunder_khi_an_private(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "mod.py").write_text(
        "class A:\n"
        "    def __init__(self):\n"
        "        pass\n"
        "    def _hidden(self):\n"
        "        pass\n"
        "    def public(self):\n"
        "        pass\n",
        encoding="utf-8",
    )

    names = [s["signature"] for s in _raw(m.list_symbols)(
        root="workspace", rel_path="mod.py", include_private_fn=False
    )["symbols"]]
    assert any("__init__" in n for n in names)
    assert not any("_hidden" in n for n in names)
    assert any("public" in n for n in names)


def test_list_symbols_js_chi_top_level_va_html_khong_sinh_rac(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    (tmp_path / "app.js").write_text(
        "const top = 1;\n"
        "export function run() {}\n"
        "function outer() {\n"
        "  const local = 2;\n"
        "  function inner() {}\n"
        "}\n",
        encoding="utf-8",
    )
    js = _raw(m.list_symbols)(root="workspace", rel_path="app.js")["symbols"]
    assert [(s["line"], s["kind"]) for s in js] == [(1, "const"), (2, "function"), (3, "function")]
    names = " ".join(s["signature"] for s in js)
    assert "local" not in names
    assert "inner" not in names

    (tmp_path / "index.html").write_text(
        "<script>\n  const nav = 1;\n  function boot() {}\n</script>\n",
        encoding="utf-8",
    )
    html = _raw(m.list_symbols)(root="workspace", rel_path="index.html")
    assert html["symbols"] == []


def test_git_audit_mac_dinh_khong_chi_loc_src(tmp_path, monkeypatch):
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.email", "test@example.test"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=tmp_path, check=True)
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "a.md").write_text("one\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=tmp_path, check=True)
    (tmp_path / "docs" / "a.md").write_text("two\n", encoding="utf-8")

    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    out = _raw(m.git_audit)(root="workspace", mode="diff", ref_spec="")
    assert "docs/a.md" in out


# ------------------------- A3: UNC/device guard, blocklist, private key
@pytest.mark.parametrize(
    "bad",
    [
        r"\\server\share\file.txt",
        r"\\?\C:\Windows\win.ini",
        r"\\.\PhysicalDrive0",
        "//server/share/file.txt",
        r"C:\Windows\win.ini",
        r"C:relative\file.txt",
        "CON",
        "aux.txt",
        "sub/NUL.log",
    ],
)
def test_safe_path_chan_unc_device_drive_truoc_khi_resolve(bad, monkeypatch):
    monkeypatch.setattr(
        Path,
        "resolve",
        lambda self, *a, **kw: (_ for _ in ()).throw(AssertionError("khong duoc resolve")),
    )
    with pytest.raises(ValueError, match="bi tu choi"):
        m._safe_path("workspace", bad)


@pytest.mark.parametrize(
    "rel",
    [
        ".git/config",
        ".ssh/id_rsa",
        ".aws/credentials",
        ".kube/config",
        ".docker/config.json",
        "gcloud/credentials.db",
        "kubeconfig",
        ".envrc",
        ".yarnrc.yml",
        ".oauth_enroll",
        "secrets.tfvars",
        "key.jks",
        "key.keystore",
        "vpn.ovpn",
        "prod.env",
        "deploy/prod.ENV",
        ".direnv/python-3.12/bin/activate",
    ],
)
def test_blocklist_mo_rong_theo_path_component(rel):
    assert m._is_blocked_file(Path(rel)) is True


def test_read_file_chan_private_key(tmp_path, monkeypatch):
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    key = tmp_path / "notes.txt"
    key.write_text(
        "-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="private key"):
        _raw(m.read_file)("workspace", "notes.txt")
    with pytest.raises(ValueError, match="private key"):
        m._read_numbered_slice("workspace", "notes.txt", 1, 10)


def test_git_audit_tu_choi_path_filter_unc(tmp_path, monkeypatch):
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    monkeypatch.setitem(m.ALLOWED_DIRS, "workspace", tmp_path)
    with pytest.raises(Exception, match="bi tu choi"):
        _raw(m.git_audit)(
            root="workspace", mode="diff", ref_spec="", path_filter=r"\\server\share"
        )


