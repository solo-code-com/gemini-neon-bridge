"""Tests cho tool submit_task_spec (Task Inbox).

Chạy: python -m pytest mcp-server/test_inbox.py -q
"""
import asyncio
import json
import re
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

import readonly_mcp as m  # noqa: E402

ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[a-z0-9-]+-[0-9a-f]{4}$")


def _submit(title, content, project=""):
    return getattr(m.submit_task_spec, "fn", m.submit_task_spec)(
        title=title, content=content, project=project
    )


@pytest.fixture()
def inbox(tmp_path, monkeypatch):
    path = tmp_path / "inbox"
    monkeypatch.setattr(m, "INBOX_DIR", path)
    return path


# --------------------------------------------------------------- happy path
def test_submit_tao_file_voi_meta_hop_le(inbox):
    body = "# Đề bài\n\nDòng thứ hai có dấu tiếng Việt."
    res = _submit("Thêm tab Inbox", body, "gemini-neon-bridge")

    assert res["ok"] is True
    assert res["status"] == "pending"
    assert ID_RE.match(res["id"])
    assert res["bytes"] == len(body.encode("utf-8"))

    file = inbox / f"{res['id']}.md"
    assert file.exists()
    raw = file.read_text(encoding="utf-8")
    first_line, rest = raw.split("\n", 1)

    assert first_line.startswith("<!-- inbox-meta: ")
    assert first_line.endswith(" -->")
    meta = json.loads(first_line[len("<!-- inbox-meta: "):-len(" -->")])
    assert meta["id"] == res["id"]
    assert meta["title"] == "Thêm tab Inbox"
    assert meta["project"] == "gemini-neon-bridge"
    assert meta["status"] == "pending"
    assert rest.strip() == body


def test_meta_escape_dong_comment_html(inbox):
    """'-->' trong title khong duoc dong comment som."""
    res = _submit("A --> B", "noi dung")
    file = inbox / f"{res['id']}.md"
    first_line = file.read_text(encoding="utf-8").split("\n", 1)[0]

    assert first_line.count("-->") == 1  # chi con dau dong comment
    assert "--\\u003e" in first_line


# ------------------------------------------------------- ten file an toan
@pytest.mark.parametrize(
    "title",
    [
        "../../etc/passwd",
        "..\\..\\Windows\\win.ini",
        "Sửa lỗi #1: xoá /etc/shadow",
        "a b\tc\nnewline",
    ],
)
def test_title_doc_hai_khong_thoat_thu_muc(inbox, title):
    res = _submit(title, "noi dung")

    assert ID_RE.match(res["id"])
    assert "/" not in res["id"] and "\\" not in res["id"]
    file = inbox / f"{res['id']}.md"
    assert file.parent.resolve() == inbox.resolve()
    assert file.exists()


# --------------------------------------------------------------- validate
@pytest.mark.parametrize(
    "title,content",
    [
        ("", "noi dung"),
        ("   ", "noi dung"),
        ("T", ""),
        ("T", "   "),
        ("T", "a" * 65_537),
    ],
)
def test_input_khong_hop_le_bi_tu_choi(inbox, title, content):
    with pytest.raises(ValueError):
        _submit(title, content)


def test_gioi_han_100_muc(inbox):
    inbox.mkdir(parents=True, exist_ok=True)
    for i in range(100):
        (inbox / f"20260101-0000{i:02d}-fill-0000.md").write_text("x", encoding="utf-8")

    with pytest.raises(ValueError, match="Inbox da day"):
        _submit("T", "noi dung")


def test_muc_da_xong_khong_tinh_vao_gioi_han(inbox):
    inbox.mkdir(parents=True, exist_ok=True)
    for i in range(100):
        meta = json.dumps({"id": f"done-{i}", "status": "done"})
        (inbox / f"20260101-0000{i:02d}-done-0000.md").write_text(
            f"<!-- inbox-meta: {meta} -->\n\nbody\n", encoding="utf-8"
        )

    res = _submit("Muc moi", "noi dung moi")
    assert res["ok"] is True
    assert res["status"] == "pending"


# ------------------------------------------------------------ dedupe
def test_slug_giu_chu_d(inbox):
    res = _submit("Đổi tên mặc định", "noi dung")
    assert "doi-ten-mac-dinh" in res["id"]


def test_dedupe_cung_noi_dung_trong_60_giay(inbox):
    first = _submit("Task A", "noi dung giong het", "p")
    second = _submit("Task B", "noi dung giong het", "p")

    assert second.get("deduplicated") is True
    assert second["id"] == first["id"]
    assert len(list(inbox.glob("*.md"))) == 1


def test_dedupe_tieu_de_gan_giong_trong_30_giay(inbox):
    first = _submit("Đổi tên mặc định", "noi dung A", "p")
    second = _submit("Đổi tên mặc định toàn repo", "noi dung B", "p")

    assert second.get("deduplicated") is True
    assert second["id"] == first["id"]
    assert len(list(inbox.glob("*.md"))) == 1


def test_dedupe_khong_ap_dung_khac_project(inbox):
    first = _submit("Cung tieu de", "cung noi dung", "p1")
    second = _submit("Cung tieu de", "cung noi dung", "p2")

    assert not second.get("deduplicated")
    assert first["id"] != second["id"]
    assert len(list(inbox.glob("*.md"))) == 2


# ------------------------------------------------------------- annotations
def test_annotation_read_only_false():
    """Gemini phai thay tool ghi de hoi xac nhan."""
    if not hasattr(m.mcp, "list_tools"):
        assert m.INBOX_WRITE_ANNOTATIONS["readOnlyHint"] is False
        return

    tools = asyncio.run(m.mcp.list_tools())
    tool = next(t for t in tools if t.name == "submit_task_spec")
    annotations = tool.annotations
    assert getattr(annotations, "read_only_hint", None) is False
    assert getattr(annotations, "destructive_hint", True) is False
