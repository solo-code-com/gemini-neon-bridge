# Local Read-Only MCP + Manual Context Packer

Hai phần độc lập, đều chạy trên máy bạn:

1. **`mcp-server/`** — MCP server **chỉ đọc** để Gemini Web đọc mã nguồn thật qua connector, xác thực OAuth 2.1 + PKCE, public qua Cloudflare Tunnel.
2. **`context-packer/`** — đóng gói ngữ cảnh thành prompt sẵn sàng dán vào Gemini Web. Người dùng tự copy/paste (human-in-the-loop), **không có automation trình duyệt, không xoay tài khoản**.

> Triết lý: **không tự động gửi request tới Gemini**. Mọi lượt gửi/nhận do người dùng thực hiện bằng tay, đúng Điều khoản Dịch vụ của Google. Server MCP không có tool ghi/xoá/chạy lệnh.

---

## 1. Yêu cầu

| Thành phần | Phiên bản |
|---|---|
| Python | 3.11+ |
| Node.js | 20+ (chỉ cần cho `context-packer/` và dashboard) |
| Cloudflare Tunnel | `cloudflared` (nếu muốn Gemini Web gọi được từ Internet) |
| Tài khoản | Google AI Pro/Ultra có tính năng Connector |

---

## 2. Chạy MCP server

### Bước 1 — Cấu hình thư mục được đọc

Mở `mcp-server/readonly_mcp.py`, sửa `ALLOWED_DIRS` trỏ vào thư mục dự án cụ thể (đừng trỏ `C:\` hay `D:\`):

```python
ALLOWED_DIRS: dict[str, Path] = {
    "workspace": Path(__file__).parent / "workspace",
    "projects": Path(r"F:\Project\MyApp"),
}
```

### Bước 2 — Cài môi trường

```powershell
cd mcp-server
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

### Bước 3 — Chạy và public

```powershell
# Terminal 1: server (mặc định 127.0.0.1:8091)
cd mcp-server
$env:MCP_PUBLIC_HOST = "https://mcp.your-domain.example"
.\.venv\Scripts\python.exe readonly_mcp.py

# Terminal 2: tunnel
cloudflared tunnel run <ten-tunnel>
```

Hoặc dùng `start_mcp.bat` (đọc `mcp-server/.env.local`) và `Start-MCP.bat` ở gốc repo.

**Chế độ xác thực**

| `MCP_AUTH_MODE` | Ý nghĩa |
|---|---|
| `oauth` / `both` (mặc định khi có `MCP_PUBLIC_HOST`) | OAuth 2.1 + PKCE; URL `/mcp` công khai được, thiếu Bearer token → 401 |
| `path` | Hành vi cũ: URL bí mật `/mcp-<token>` (không khuyến nghị) |

### Bước 4 — Gắn vào Gemini Web

1. `gemini.google.com` → **Tuỳ chỉnh → Trình kết nối → + Tuỳ chỉnh**.
2. Dán `https://<host>/mcp`, **để trống 2 ô OAuth** (Gemini tự đăng ký client qua DCR rồi chạy PKCE).
3. Trong chat: `@LocalReadOnly liệt kê các root và đọc README.md`.

Kiểm chứng:

```powershell
curl https://<host>/.well-known/oauth-authorization-server   # 200 + JSON endpoints
curl -X POST https://<host>/mcp                              # 401 (đúng)
```

> Tên `@mention` là **tên connector bạn đặt** trong Gemini. Server đặt `serverInfo.name = Solo-Code-MCP` (đổi bằng `MCP_SERVER_NAME`), nhưng chip trong chat theo tên connector.

### Thêm thư mục được đọc (không cần restart)

```powershell
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py add docs "D:\Tailieu"
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py list
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py remove docs
```

Hoặc click `Roots.bat` (có hộp thoại chọn thư mục). Server tự nạp lại `mcp-server/roots.json` khi file đổi. Điều kiện: đường dẫn tuyệt đối, thư mục tồn tại, không phải gốc ổ đĩa, alias `[a-z][a-z0-9_-]*`.

---

## 3. Context packer (thủ công)

```powershell
# 1. Đóng gói ngữ cảnh + copy clipboard
node context-packer/pack-prompt.js pack `
  --mode dialectic --cwd "F:\Project\MyApp" `
  --task "Rà soát tầng auth, chỉ ra lỗ hổng kèm file:line" --clip

# 2. Dán (Ctrl+V) lên Gemini Web, gửi, copy phản hồi

# 3. Lưu phản hồi + cập nhật ledger
node context-packer/pack-prompt.js record --role web --from-clip --cwd "F:\Project\MyApp"

# Xem / đặt lại ledger dự án
node context-packer/pack-prompt.js ledger --show --cwd "F:\Project\MyApp"
node context-packer/pack-prompt.js ledger --reset --cwd "F:\Project\MyApp"
```

Prompt sinh ra bắt đầu bằng `@LocalReadOnly ` và gồm: `git status --short`, `git diff --stat`, `<PROJECT_STATE_LEDGER>`, 2 lượt trao đổi gần nhất, đề bài hiện tại.

- `--mode` chỉ nhận `plan` hoặc `dialectic`; giá trị khác **báo lỗi** (không âm thầm đổi thành plan).
- `--out` từ chối ghi đè file đã có, trừ khi thêm `--force`.
- `--clip` lỗi (Group Policy, thiếu `xclip`) chỉ cảnh báo; file vẫn được tạo.
- Thư mục dữ liệu mặc định là `runtime_data/`, đổi bằng `NEON_BRIDGE_HOME`.

Xem `skill/dialectic-review/SKILL.md` để biết quy trình 3 bước đầy đủ.

---

## 4. Dashboard (chỉ local)

Click **Dashboard.bat** (hoặc `cd context-packer && npm run start:dashboard`) → `http://127.0.0.1:8099`. Dashboard có 2 tab:

- **Quản trị MCP:** trạng thái server/tunnel/metadata/connector, Start–Stop, quản lý thư mục đọc, xem log JSONL.
- **Context Packer:** chọn thư mục dự án (`cwd`), đóng gói prompt và copy vào clipboard, lưu phản hồi (web/ide) kèm cập nhật `<LEDGER_DELTA>`, xem/reset ledger và 6 lượt gần nhất — không cần mở terminal.

Bind cứng loopback, token mỗi lần chạy (`runtime_data/dashboard_token`), chặn `Host`/`Origin` lạ. **Không** public port này.

Nút Stop chỉ dừng tiến trình **của repo này** (theo PID ghi lúc Start, hoặc command line khớp đường dẫn repo), không kill mọi `cloudflared`/`python` trên máy.

---

## 5. Cấu trúc

```
.
├── mcp-server/            # MCP read-only (Python)
│   ├── readonly_mcp.py    # 9 tool đọc, không tool ghi
│   ├── oauth_provider.py  # OAuth 2.1 + PKCE + DCR, state lưu file
│   ├── roots_config.py    # đọc/ghi roots.json
│   ├── manage_roots.py    # CLI thêm/xoá thư mục
│   ├── smoke_oauth.py     # test end-to-end qua domain
│   ├── test_*.py
│   └── .env.local         # token tunnel, host, port (gitignore)
├── context-packer/        # Node, 0 dependency
│   ├── pack-prompt.js     # CLI pack/record/ledger
│   ├── modules/config.js  # MENTION + slug dùng chung
│   ├── modules/PromptPacker.js
│   ├── modules/LivingLedgerEngine.js
│   ├── dashboard/         # web UI local
│   └── test/              # packer + dashboard tests
├── skill/dialectic-review/SKILL.md
├── Start-MCP.bat  Stop-MCP.bat  Roots.bat  Dashboard.bat
└── runtime_data/          # turns, ledger, log, dashboard_token (gitignore)
```

---

## 6. Bảo mật

- Server MCP **chỉ đọc**: 9 tool, đều `readOnlyHint`; không có `write_file`, `delete`, `run_command`.
- Đường dẫn bị chặn thoát khỏi root (`..`, absolute), chặn file nhạy cảm (`.env`, `.secret_key`, `.oauth_state*`, `id_rsa`, `credentials.json`…). So sánh tên **không phân biệt hoa/thường** (Windows coi `.ENV` là `.env`), chặn canonical path của OAuth state khi đổi tên qua `MCP_OAUTH_STATE_FILE`, và `git_audit` từ chối `diff` nếu thay đổi chạm file bị chặn.
- OAuth state lưu `mcp-server/.oauth_state.json` (quyền 600, gitignore).
- Dashboard chỉ nghe `127.0.0.1`, không đưa ra Internet.

Chi tiết: [SECURITY.md](SECURITY.md).

---

## 7. Giới hạn

- Gemini Web chỉ đọc được khi tunnel + server đang chạy.
- Connector và tính năng `@mention` phụ thuộc gói Google AI và khu vực.
- ToS: bạn tự chịu trách nhiệm về tần suất sử dụng; công cụ này không tự động gửi request.
- Chưa kiểm chứng trên macOS/Linux bằng máy thật; script `.bat` chỉ dành cho Windows.

---

## 8. Lịch sử & nâng cấp

- [CHANGELOG.md](CHANGELOG.md) — thay đổi theo từng phiên bản.
- [MIGRATION.md](MIGRATION.md) — nâng cấp từ 1.x lên 2.0.0.

---

## 9. Giấy phép

[MIT](LICENSE). Nếu bạn cần giấy phép khác, thay `LICENSE` và trường `license` trong `context-packer/package.json`.
