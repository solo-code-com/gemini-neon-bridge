# gemini-neon-bridge — fork `solo-code-com`

Fork của [furinamikuvn/gemini-neon-bridge](https://github.com/furinamikuvn/gemini-neon-bridge),
được duy trì tại **https://github.com/solo-code-com/gemini-neon-bridge**.

Từ phiên bản **2.0.0**, fork này **không còn điều khiển Gemini Web tự động**.
Nó gồm hai công cụ độc lập, đều chạy trên máy bạn:

1. **`mcp-server/`** — MCP server **chỉ đọc** để Gemini Web đọc mã nguồn thật qua
   connector, xác thực OAuth 2.1 + PKCE, public qua Cloudflare Tunnel.
2. **`context-packer/`** — đóng gói ngữ cảnh thành prompt sẵn sàng dán vào Gemini
   Web, kèm dashboard local để làm toàn bộ luồng mà không cần terminal.

> Triết lý: **không tự gửi request tới Gemini, không xoay vòng tài khoản**. Mọi
> lượt gửi/nhận do người dùng thực hiện bằng tay, đúng Điều khoản Dịch vụ của
> Google. Server MCP không có tool ghi/xoá/chạy lệnh.

---

## Fork này khác gì bản gốc

| Khía cạnh | Bản gốc (`furinamikuvn`, 1.x) | Fork này (2.0.0) |
|---|---|---|
| Gửi prompt tới Gemini | Tự động qua trình duyệt + extension | Người dùng copy/paste (human-in-the-loop) |
| Tài khoản | Pool nhiều tài khoản, cooldown, tự chuyển | Một tài khoản, không xoay vòng |
| Phụ thuộc Node | Có thư viện điều khiển trình duyệt | **0 dependency** |
| Đóng gói ngữ cảnh | Bridge tự chèn | CLI `pack-prompt.js` + tab trên dashboard |
| Giao diện | Không có | Dashboard local `127.0.0.1:8099`, 3 tab |
| Xác thực MCP | URL bí mật | OAuth 2.1 + PKCE + DCR (mặc định) |
| Thư mục được đọc | Cố định trong code | `ALLOWED_DIRS` + `roots.json` nạp lại nóng |
| Skill | `neon` | `dialectic-review` (3 bước thủ công) |
| Script vận hành | `--login`, `--install-extension` | `Start-MCP.bat`, `Stop-MCP.bat`, `Roots.bat`, `Dashboard.bat` |

**Đã đồng bộ từ upstream** (tính đến lúc tách nhánh): hạn mức đọc 350 KB/lần
đọc, 500 KB/lần batch, 2500 dòng/lần slice. Không merge commit README cho skill
`neon` cũ (fork đã bỏ skill này) và commit sửa extension (fork không còn
extension trình duyệt).

---

## 1. Kiến trúc

Ba tiến trình độc lập, không tranh port:

| Thành phần | Port | Vai trò | Khởi động bằng |
|---|---|---|---|
| MCP server (Python/FastMCP) | `8091` | 9 tool chỉ đọc cho Gemini Web | `Start-MCP.bat` |
| cloudflared | — | Public `https://<host>/mcp` | `Start-MCP.bat` |
| Dashboard (Node) | `8099` | GUI quản trị + Context Packer | `Dashboard.bat` |

Luồng: Gemini Web → connector OAuth → MCP server → đọc file trong
`ALLOWED_DIRS`/`roots.json`. Packer chỉ tạo văn bản; người dùng dán vào chat.

---

## 2. Yêu cầu

| Thành phần | Phiên bản |
|---|---|
| Python | 3.11+ |
| Node.js | 20+ (chỉ cho `context-packer/` và dashboard) |
| Cloudflare Tunnel | `cloudflared` (nếu muốn Gemini Web gọi từ Internet) |
| Tài khoản | Google AI Pro/Ultra có tính năng Connector |

---

## 3. Bắt đầu nhanh

### Bước 1 — Cấu hình thư mục được đọc

Khai báo dự án trong `mcp-server/roots.json` (file gitignore, nạp lại nóng) hoặc
dùng CLI:

```powershell
.\mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py add myapp "F:\Project\MyApp"
```

`workspace` là root built-in duy nhất. Mọi alias khác đến từ `roots.json`; tool
không truyền `root` sẽ báo lỗi kèm danh sách alias. Không hardcode đường dẫn
máy cá nhân vào `readonly_mcp.py`.

### Bước 2 — Cài môi trường

```powershell
cd mcp-server
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

### Bước 3 — Khai báo host và tunnel

Tạo `mcp-server/.env.local` (đã gitignore):

```ini
MCP_PUBLIC_HOST=https://mcp.<domain-cua-ban>
MCP_PORT=8091
CF_TUNNEL_TOKEN=<token-neu-chay-tunnel-bang-token>
```

Tunnel có hai cách:

- **Tạo trên dashboard Cloudflare (khuyến nghị khi `cloudflared login` lỗi
  `Failed to fetch resource`):** Zero Trust → Networks → Tunnels → tạo tunnel →
  copy token → thêm CNAME `mcp` trỏ `<TUNNEL_ID>.cfargotunnel.com` (Proxied, không
  dùng bản ghi `A`). Khai báo ingress ở máy trong
  `%USERPROFILE%\.cloudflared\neon-mcp.yml`:

  ```yaml
  tunnel: <TUNNEL_ID>
  credentials-file: C:\Users\<USER>\.cloudflared\<TUNNEL_ID>.json
  ingress:
    - hostname: mcp.<domain>
      service: http://127.0.0.1:8091
    - service: http_status:404
  ```

  `<TUNNEL_ID>.json` gồm `AccountTag`, `TunnelSecret`, `TunnelID` lấy từ token
  (`TunnelSecret` giữ nguyên chuỗi `s` trong token).

- **Tạo bằng CLI:** `cloudflared tunnel login`, `tunnel create`,
  `tunnel route dns`, rồi `cloudflared tunnel run <tên>`.

### Bước 4 — Chạy

```powershell
Start-MCP.bat
```

Script đọc `.env.local`, mở server + tunnel (thu nhỏ), ghi PID vào
`runtime_data/`, rồi chờ metadata trả `200` trước khi in URL. Khi
`MCP_AUTH_MODE=path`, script bỏ qua bước kiểm tra OAuth và in hướng dẫn lấy URL
trong cửa sổ server.

### Bước 5 — Gắn vào Gemini Web

1. `gemini.google.com` → **Tuỳ chỉnh → Trình kết nối → + Tuỳ chỉnh**.
2. Dán `https://<host>/mcp`, **để trống 2 ô OAuth** (Gemini tự đăng ký client qua
   DCR rồi chạy PKCE).
3. Trong chat: `@Solo-Code-ReadLocal liệt kê các root và đọc README.md`.

Kiểm chứng:

```powershell
curl https://<host>/.well-known/oauth-authorization-server   # 200 + JSON endpoints
curl -X POST https://<host>/mcp                              # 401 (đúng)
```

> Tên `@mention` là **tên connector bạn đặt** trong Gemini. Server đặt
> `serverInfo.name = Solo-Code-ReadLocal` (đổi bằng `MCP_SERVER_NAME`), nhưng chip
> trong chat theo tên connector.

---

## 4. Thêm thư mục được đọc (không cần restart)

```powershell
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py add docs "D:\Tailieu"
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py list
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py remove docs
```

Hoặc click `Roots.bat` (có hộp thoại chọn thư mục). Server tự nạp lại
`mcp-server/roots.json` khi file đổi. Điều kiện: đường dẫn tuyệt đối, thư mục
tồn tại, không phải gốc ổ đĩa, alias `[a-z][a-z0-9_-]*`. `validate_root_path`
còn từ chối `Path.home()`, Desktop/Documents/Downloads/Pictures/Music/Videos,
`.ssh/.aws/.cloudflared/.config/.local`, `Windows`, `Program Files*`,
`ProgramData` (hoặc `/etc`, `/usr`, `/var`) và bất kỳ đường dẫn là cha/con của
`mcp-server/` hay `runtime_data/`.

---

## 5. Context packer

### CLI

```powershell
# 1. Đóng gói + copy clipboard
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

Prompt sinh ra bắt đầu bằng `@Solo-Code-ReadLocal ` và gồm: `git status --short`,
`git diff --stat`, `<PROJECT_STATE_LEDGER>`, 2 lượt trao đổi gần nhất, đề bài.

- `--mode` chỉ nhận `plan` hoặc `dialectic`; giá trị khác **báo lỗi**.
- `--out` từ chối ghi đè file đã có, trừ khi thêm `--force`.
- `--clip` lỗi (Group Policy, thiếu `xclip`) chỉ cảnh báo; file vẫn được tạo.
- `<LEDGER_DELTA>` nằm trong code block Markdown bị bỏ qua (không ghi vào ledger).
- Thư mục dữ liệu mặc định `runtime_data/`, đổi bằng `NEON_BRIDGE_HOME`.

### Dashboard

Click **Dashboard.bat** (hoặc `cd context-packer && npm run start:dashboard`) →
`http://127.0.0.1:8099`. Ba tab:

- **Quản trị MCP:** trạng thái server/tunnel/metadata/connector, Start–Stop,
  quản lý thư mục đọc, **gắn nhãn tài khoản Gemini + quota thủ công**, xem log
  JSONL và **nhật ký OAuth** (`audit.log`: register/authorize/token/revoke).
- **Context Packer:** chọn `cwd`, đóng gói + copy prompt, lưu phản hồi (web/ide)
  kèm cập nhật ledger, xem/reset ledger và 6 lượt gần nhất.
- **Inbox:** đề bài Gemini gửi xuống qua tool `submit_task_spec`; badge số việc
  chờ, lọc trạng thái, copy đề bài cho IDE Agent, đánh dấu xong/mở lại, xoá.

### Task Inbox (chiều Web → máy)

Khi chốt xong kế hoạch trên Gemini, yêu cầu nó gọi
`submit_task_spec` (Gemini sẽ hỏi xác nhận vì tool không read-only). Server
validate rồi ghi **một file `.md`** vào `runtime_data/inbox/`:

```
<!-- inbox-meta: {"id":"20261211-143022-them-tab-inbox-a1b2","title":"...","project":"...","createdAt":"...","status":"pending"} -->

# Nội dung đề bài
```

Mở tab **Inbox** trên dashboard, chọn đề bài, bấm **Copy đề bài** rồi dán cho
IDE Agent. Không có tool nào khác ghi được ra ngoài thư mục này.

Dashboard bind cứng loopback, token mỗi lần chạy
(`runtime_data/dashboard_token`), chặn `Host`/`Origin` lạ. **Không** public port
này. Nút Stop chỉ dừng tiến trình của repo (theo PID hoặc command line khớp),
không kill mọi `cloudflared`/`python` trên máy.

Xem `skill/dialectic-review/SKILL.md` để biết quy trình 3 bước đầy đủ.

---

## 6. Cấu trúc

```
.
├── mcp-server/            # MCP read-only (Python)
│   ├── readonly_mcp.py    # 9 tool đọc, không tool ghi
│   ├── oauth_provider.py  # OAuth 2.1 + PKCE + DCR, state lưu file
│   ├── roots_config.py    # đọc/ghi roots.json
│   ├── manage_roots.py    # CLI thêm/xoá thư mục
│   ├── manage_auth.py     # CLI dọn client/token OAuth
│   ├── smoke_oauth.py     # test end-to-end qua domain
│   ├── test_*.py
│   └── .env.local         # token tunnel, host, port (gitignore)
├── context-packer/        # Node, 0 dependency
│   ├── pack-prompt.js     # CLI pack/record/ledger
│   ├── modules/config.js  # MENTION + slug dùng chung
│   ├── modules/PromptPacker.js
│   ├── modules/LivingLedgerEngine.js
│   ├── dashboard/         # web UI local (3 tab)
│   └── test/              # packer + dashboard tests
├── skill/dialectic-review/SKILL.md
├── Start-MCP.bat  Stop-MCP.bat  Roots.bat  Dashboard.bat
└── runtime_data/          # inbox, turns, ledger, log, pid, token, accounts.json (gitignore)
```

---

## 7. Bảo mật

- Server MCP có **9 tool đọc** (`readOnlyHint: true`) và **1 tool ghi duy nhất**
  là `submit_task_spec` (`readOnlyHint: false`) chỉ ghi file `.md` vào
  `runtime_data/inbox/`; không có tool sửa code, xoá hay chạy lệnh.
- Chặn đường dẫn thoát khỏi root (`..`, absolute), chặn file nhạy cảm
  (`.env.*`, `.secret_key`, `.oauth_state*`, `id_rsa`, `.npmrc`, `.netrc`,
  `.git-credentials`, `*.tfstate`, `*.kdbx`…), so sánh **không phân biệt
  hoa/thường**, và **không đọc được `runtime_data/`** (token/turns/ledger/log/inbox).
- Chặn canonical path của OAuth state kể cả khi đổi tên qua
  `MCP_OAUTH_STATE_FILE`; `MCP_AUTH_MODE=oauth` mà provider lỗi thì server dừng
  (fail-closed), không hạ cấp về `path`.
- `git_audit` kiểm tra `git diff --name-only -z` trước khi xuất diff, từ chối
  nếu chạm file bị chặn hoặc dùng magic pathspec (`:...`); mọi lệnh git tắt
  `fsmonitor`/`ext-diff`/`pager`.
- `find_files` và `list_dir` kiểm tra lại blocklist sau khi resolve symlink.
- `find_files`/`search_code` có ngân sách ~3 giây và trần kết quả; khi bị cắt,
  danh sách có thêm mục `<truncated>` ở cuối để biết phải thu hẹp truy vấn.
- Dashboard chỉ nghe `127.0.0.1`; `?token=` được đổi thành `302 /` + cookie
  `HttpOnly; SameSite=Strict`; HTML có CSP + `X-Frame-Options: DENY`; POST cần
  token hoặc Origin loopback.
- Prompt packer escape XML cho task, git output, ledger. Dashboard không ghi vào
  dự án: MCP là nơi duy nhất ghi `runtime_data/inbox` qua `submit_task_spec`.
- `Start-MCP.bat`/`Dashboard.bat` khoá ACL NTFS cho `.env.local`, OAuth
  state/enroll, `audit.log`, token/secret; file sinh lúc chạy được server tự
  khoá lại. Tunnel token truyền qua biến môi trường thay vì argv.

Chi tiết: [SECURITY.md](SECURITY.md).

---

## 8. Vận hành

| Việc | Lệnh / file |
|---|---|
| Bật MCP + tunnel | `Start-MCP.bat` (PID: `runtime_data/mcp.pid`, `tunnel.pid`) |
| Tắt MCP + tunnel | `Stop-MCP.bat` (chỉ tiến trình của repo) |
| Thêm/xoá thư mục | `Roots.bat` hoặc `manage_roots.py` |
| Dashboard | `Dashboard.bat` |
| **Một cửa sổ cho tất cả** | `MCP.bat` — menu 1 Bật / 2 Tắt / 3 Dashboard / 4 Thư mục / 5 Làm mới / 6 Địa chỉ + token / 7 Inbox / 8 Gửi yêu cầu / 9 Dọn client rác / 10 Mở cửa sổ liên kết; gọi trực tiếp `MCP.bat start\|stop\|dashboard\|roots\|status\|info\|inbox\|packer\|clean-clients\|enroll` |
| **Dọn client OAuth** | `MCP.bat 9` (tự dừng – dọn – bật lại) hoặc `mcp-server\.venv\Scripts\python.exe mcp-server\manage_auth.py cleanup --drop-prefix neon- --keep-newest 2` khi server đã tắt |
| **Mở đúng tab Dashboard** | `http://127.0.0.1:8099/?tab=packer` hoặc `?tab=inbox` (kèm `?token=` nếu chưa có cookie); tab lạ bị bỏ qua |
| Log | `runtime_data/logs/packer-*.jsonl` (dashboard đọc cả `bridge-*.jsonl` cũ) |

Biến môi trường chính:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `MCP_PUBLIC_HOST` | placeholder | Domain public của MCP server |
| `MCP_AUTH_MODE` | `both` khi có host | `oauth` / `both` / `path` (không khuyến nghị) |
| `MCP_PORT` | `8091` | Port server nội bộ |
| `DASHBOARD_PORT` | `8099` | Port dashboard local (Dashboard.bat/server.js) |
| `MCP_SERVER_NAME` | `Solo-Code-ReadLocal` | `serverInfo.name` |
| `MCP_ROOTS_FILE` | `mcp-server/roots.json` | Danh sách thư mục thêm |
| `MCP_OAUTH_MAX_CLIENTS` | `10` | Số client DCR tối đa; vượt → 403 + audit |
| `MCP_OAUTH_REFRESH_TTL_DAYS` | `30` | TTL refresh token; hết hạn phải liên kết lại |
| `MCP_SEARCH_REGEX` | `0` | Cho phép `search_code(regex=True)`; mặc định tắt để chống ReDoS |
| `MCP_MENTION` | `@Solo-Code-ReadLocal` | Mention trong prompt packer/ledger |
| `NEON_BRIDGE_HOME` | `<repo>/runtime_data` | Nơi lưu turns/ledger/log |
| `NEON_LOG_LEVEL` | `info` | `debug|info|warn|error|silent` |

Kiểm chứng:

```powershell
.\.mcp-server\.venv\Scripts\python.exe -m pytest mcp-server -q
cd context-packer; npm run check; npm test
```

Kỳ vọng: 168 passed + 2 skipped (test symlink cần quyền tạo symlink), 86 test
Node pass.

---

## 9. Giới hạn

- Gemini Web chỉ đọc được khi tunnel + server đang chạy.
- Connector và `@mention` phụ thuộc gói Google AI và khu vực.
- ToS: bạn tự chịu trách nhiệm về tần suất sử dụng; công cụ không tự gửi request.
- Chưa kiểm chứng trên macOS/Linux bằng máy thật; script `.bat` chỉ cho Windows.
- Dashboard chưa có integration test chạy cùng MCP server thật.

---

## 10. Lịch sử & nâng cấp

- [CHANGELOG.md](CHANGELOG.md) — thay đổi theo phiên bản (2.0.0 là mốc tách nhánh).
- [MIGRATION.md](MIGRATION.md) — nâng cấp từ 1.x lên 2.0.0.

---

## 11. Giấy phép & ghi công

[MIT](LICENSE). Nếu cần giấy phép khác, thay `LICENSE` và trường `license`
trong `context-packer/package.json`.

Dự án gốc: [furinamikuvn/gemini-neon-bridge](https://github.com/furinamikuvn/gemini-neon-bridge).
Fork này giữ phần lõi MCP read-only, thay toàn bộ lớp điều khiển trình duyệt
bằng quy trình thủ công có kiểm chứng.
