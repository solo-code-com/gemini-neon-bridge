# Gemini Neon Bridge & Local Read-Only MCP

Bộ công cụ mã nguồn mở giúp:
1. **Kết nối Gemini Web (`gemini.google.com`) đọc trực tiếp mã nguồn trên máy cá nhân (Chỉ-Đọc / Read-Only)** thông qua giao thức chính chủ **Custom MCP (`Model Context Protocol`)** với chi phí **0đ** (không cần thuê VPS, không cần thẻ Visa/Mastercard).
2. **Làm cầu nối "Song Não" (`/neon`):** Cho IDE Agent cục bộ (`4 Hydrogen` — context `1M`, chạy compiler/test) đối thoại phản biện chéo với `Gemini 4 Neon Cao` trên Web (tận dụng quota Pro Web, không đốt quota IDE), chạy qua **Chrome Extension MV3 `0%` CDP** để vẫn giữ nguyên quyền gọi `@Solo-Code-MCP`.

> **Cảnh báo bảo mật quan trọng:** Vui lòng đọc kỹ [SECURITY.md](./SECURITY.md) và Mục 4 bên dưới trước khi mở đường truyền MCP từ Internet vào máy tính cá nhân.

---

## Cấu Trúc Dự Án

```text
gemini-neon-bridge/
├── README.md
├── SECURITY.md
├── .gitignore
├── mcp-server/                  # MCP Server Python chỉ-đọc (FastMCP + Read-Only Git/Code Tools)
│   ├── readonly_mcp.py
│   ├── oauth_provider.py        # Authorization server OAuth 2.1 (PKCE + DCR)
│   ├── requirements.txt
│   └── start_mcp.bat
├── extension/                   # Chrome Extension MV3 (0% CDP, 0% giật focus, Khiên 4 Tầng)
│   ├── manifest.json
│   ├── rpc_hook.js
│   ├── background.js
│   ├── content.js
│   └── shared/gemini-dom.js     # Selector + cây quyết định dùng chung với bridge
├── bridge/                      # CLI điều phối đa tài khoản, Sticky Session & Handoff theo dự án
│   ├── neon-bridge.js
│   ├── package.json
│   ├── config/pool_state.example.json
│   ├── test/                    # node:test (npm test)
│   └── modules/                 # gồm platform.js cho Windows/macOS/Linux
└── skill/
    └── neon/SKILL.md            # File SKILL.md gắn cho Agent IDE (hỗ trợ lệnh /neon*)
```

---

## Phần 1: Cơ Chế Hoạt Động (Vì Sao Gemini Web Đọc Được File Máy?)

Gemini Web chạy trên cloud nên không tự truy cập được `127.0.0.1` hay ổ đĩa của bạn. Nó hoạt động qua tính năng chính chủ **Connected Apps / Custom MCP (`+ Tuỳ chỉnh`)**:

```text
Gemini Web (Cloud) ──HTTPS──▶ Cloudflare Tunnel ──▶ readonly_mcp.py (localhost:8091) ──▶ Thư mục dự án (Read-Only)
```

1. **Cloudflare Tunnel (`cloudflared`):** Mở một kết nối mã hóa đi ra (outbound) từ máy bạn lên Cloudflare — không cần mở port modem/router, tắt terminal là ngắt hoàn toàn.
2. **Bảo mật (xác thực thật, không phải "bí mật"):**
   - **Mặc định — OAuth 2.1 + PKCE (S256) + DCR** do chính `oauth_provider.py` đảm nhận: Gemini tự đăng ký client, tự lấy Bearer token; request không có token hợp lệ bị `401` ở cả `/mcp` lẫn `/.well-known/*` tương ứng. URL `/mcp` vì thế **không cần giữ bí mật**, không cần Cloudflare Access, không cần thẻ quốc tế.
   - **Tuỳ chọn cũ — `MCP_AUTH_MODE=path`:** chỉ dựa vào URL bí mật `/mcp-<48_hex_token>`. Ai biết URL là đọc được, nên chỉ dùng khi thật cần tương thích ngược.
3. **Bí mật kỹ thuật với Bridge (`0%` CDP):** Gemini Web sẽ vô hiệu hóa Custom MCP nếu phát hiện trình duyệt gắn kênh gỡ lỗi CDP (`Playwright`, `--remote-debugging-port`). Do đó, phần cầu nối `/neon` sử dụng **Chrome Extension MV3** chạy trực tiếp trong Chrome bình thường (`0%` CDP) để vừa gọi được `@Solo-Code-MCP` vừa giữ Khiên 4 Tầng chống hạ cấp ngầm.

---

## Phần 2: Hướng Dẫn Tự Dựng MCP Local Read-Only (5 Bước)

> **Điều kiện trước khi làm:** Tài khoản Google cá nhân trên `https://gemini.google.com/apps` đã hiện nút **`+ Tuỳ chỉnh`** (`Add a custom app`) trong mục *Tuỳ chỉnh $\rightarrow$ Trình kết nối*.

### Bước 1: Lấy tên miền miễn phí trỏ về Cloudflare
*(Nếu đã có sẵn tên miền trên Cloudflare, bỏ qua bước này.)*
1. Đăng ký 1 tên miền miễn phí tại nhà cung cấp tên miền bất kỳ (ví dụ **DigitalPlat Domains** xác minh bằng GitHub) và chọn một đuôi tên miền còn trống.
2. Thêm tên miền vào **Cloudflare (gói Free)** để nhận 2 địa chỉ Nameserver (`xxx.ns.cloudflare.com`).
3. Dán 2 Nameserver đó vào phần quản lý DNS bên DigitalPlat và đợi 5–15 phút tới khi Cloudflare báo **Active**.

### Bước 2: Cài & cấu hình Cloudflare Tunnel

> **Không cần thẻ quốc tế, không cần Cloudflare Access.** Từ bản này, xác thực nằm ngay trong MCP server: **OAuth 2.1 + PKCE (S256) + DCR** theo đúng tài liệu *Connected Apps* của Google. 6 Redirect URI của Google đã được server allowlist sẵn, bạn không phải khai báo ở đâu.

- **Cách nhanh (tên miền tạm, đổi mỗi lần chạy):**
  ```powershell
  cloudflared tunnel --url http://localhost:8091
  ```
  Copy hostname dạng `https://xxx-yyy.trycloudflare.com` rồi đặt `MCP_PUBLIC_HOST` bằng đúng hostname đó.
- **Cách ổn định (tên miền riêng):**
  ```powershell
  winget install --id Cloudflare.cloudflared
  cloudflared tunnel login
  cloudflared tunnel create my-mcp-tunnel
  cloudflared tunnel route dns my-mcp-tunnel mcp.your-domain.example
  ```
  Tạo file `%USERPROFILE%\.cloudflared\config.yml`:
  ```yaml
  tunnel: <TUNNEL_ID_CUA_BAN>
  credentials-file: C:\Users\<USER>\.cloudflared\<TUNNEL_ID_CUA_BAN>.json

  ingress:
    - hostname: mcp.your-domain.example
      service: http://localhost:8091
    - service: http_status:404
  ```

### Bước 3: Chỉnh thư mục dự án & chạy MCP Server Python
1. Mở `mcp-server/readonly_mcp.py`, sửa `ALLOWED_DIRS` trỏ đúng vào thư mục mã nguồn sạch của bạn (ví dụ `D:\Projects\MyApp`).
2. Đặt biến môi trường (PowerShell):
   ```powershell
   $env:MCP_PUBLIC_HOST = "https://mcp.your-domain.example"   # bắt buộc để bật OAuth 2.1
   # $env:MCP_AUTH_MODE = "oauth"   # mặc định: "both" khi đã có MCP_PUBLIC_HOST
   ```
   | `MCP_AUTH_MODE` | Ý nghĩa |
   |---|---|
   | `oauth` / `both` (mặc định) | OAuth 2.1 bắt buộc; URL là `/mcp` và **không còn là bí mật** (thiếu Bearer token → 401) |
   | `path` | Hành vi cũ: chỉ dựa vào URL bí mật `/mcp-<token>` (không khuyến nghị) |
3. Cài môi trường ảo và chạy:
   ```powershell
   cd mcp-server
   python -m venv .venv
   .\.venv\Scripts\pip install -r requirements.txt
   .\.venv\Scripts\python.exe readonly_mcp.py
   ```
   Server in ra `URL gắn vào Gemini Web: https://.../mcp` kèm chế độ xác thực.
4. Mở thêm 1 cửa sổ PowerShell bật Tunnel (hoặc dùng `start_mcp.bat`):
   ```powershell
   cloudflared tunnel run my-mcp-tunnel
   ```

### Bước 4: Gắn vào Gemini Web
1. Vào **gemini.google.com $\rightarrow$ Tuỳ chỉnh $\rightarrow$ Trình kết nối $\rightarrow$ `+ Tuỳ chỉnh`**.
2. Dán URL `https://.../mcp` (**để trống 2 ô OAuth** — Gemini tự đăng ký client qua DCR rồi tự chạy luồng OAuth 2.1 + PKCE) $\rightarrow$ xác nhận kết nối.
3. Trong cửa sổ chat mới, gõ `@Solo-Code-MCP` (hoặc cài quyền `Luôn cho phép` trong phần *Xem xét quyền*) và thử: *"@Solo-Code-MCP liệt kê các root và đọc thử README.md"*.

> Kiểm chứng nhanh bằng curl: `curl https://<host>/.well-known/oauth-authorization-server` phải trả JSON có `authorization_endpoint`, `token_endpoint`, `registration_endpoint`; còn `curl -X POST https://<host>/mcp` **không** kèm `Authorization` phải trả **401**.
> Client/token OAuth được lưu ở `mcp-server/.oauth_state.json` (đã gitignore) nên restart server không phải liên kết lại; mọi sự kiện ghi vào `mcp-server/audit.log`.
> **Tên `@mention`:** cái bạn gõ trong chat là **tên connector bạn đặt** khi thêm, không phải tên server. Bản này đặt `serverInfo.name = Solo-Code-MCP` (đổi bằng biến môi trường `MCP_SERVER_NAME`), nên connector phải được đặt tên **`Solo-Code-MCP`** thì `@Solo-Code-MCP` mới gợi ý. Đổi tên xong trong Gemini thì reload extension (xem Bước 2).

### Bước 5 (tuỳ chọn): domain riêng bằng Tunnel token (khi `tunnel login` lỗi)

Nếu `cloudflared tunnel login` báo `Failed to fetch resource` và không tạo được `cert.pem`, dùng đường token — tunnel do dashboard quản, máy chỉ giữ token:

1. **Zero Trust $\rightarrow$ Networks $\rightarrow$ Tunnels $\rightarrow$ Create a tunnel $\rightarrow$ Cloudflared**, đặt tên (ví dụ `neon-mcp`), copy **token**.
2. **DNS:** thêm `CNAME` tên `mcp` trỏ tới `<TUNNEL_ID>.cfargotunnel.com`, **Proxied**. Form đòi "IPv4 address" là bạn đang chọn bản ghi `A` — đổi sang `CNAME`.
3. Khai báo ingress ngay trên máy (không phụ thuộc dashboard):
   ```yaml
   # %USERPROFILE%\.cloudflared\neon-mcp.yml
   tunnel: <TUNNEL_ID>
   credentials-file: C:\Users\<USER>\.cloudflared\<TUNNEL_ID>.json
   ingress:
     - hostname: mcp.<domain>
       service: http://127.0.0.1:8091
     - service: http_status:404
   ```
   `<TUNNEL_ID>.json` = `{"AccountTag": "...", "TunnelSecret": "...", "TunnelID": "..."}`. Token chính là base64 của ba trường này (`TunnelSecret` giữ nguyên chuỗi `s` trong token).
4. `mcp-server/.env.local` (đã gitignore, **và** bị chính MCP server chặn đọc):
   ```
   CF_TUNNEL_TOKEN=<token>
   MCP_PUBLIC_HOST=https://mcp.<domain>
   MCP_PORT=8091
   ```
5. Chạy `mcp-server\start_mcp.bat`: nó ưu tiên `neon-mcp.yml`, fallback sang token.

> ⚠️ Nếu zone bật **Bot Fight Mode**, Cloudflare trả `403` / `error code: 1010` cho client không giả lập browser (ví dụ `Python-urllib`). Trước khi gắn vào Gemini, tắt Bot Fight Mode cho zone đó hoặc tạo WAF *Skip* cho `/mcp` và `/.well-known/*`.

### Bước 6: Khởi động bằng 1 click

| File | Việc nó làm |
|---|---|
| `Start-MCP.bat` | Nạp `.env.local` → mở server (thu nhỏ) → mở tunnel (thu nhỏ) → chờ metadata trả `200` → in URL dán vào Gemini |
| `Stop-MCP.bat` | Dừng đúng tiến trình `python readonly_mcp.py` và `cloudflared` (không giết Python khác) |

- Chạy lại `Start-MCP.bat` khi đang chạy thì **không mở trùng**: nó thấy cổng 8091 đã listen và `cloudflared` đã có thì bỏ qua, chỉ kiểm tra lại health.
- Shortcut ngoài Desktop: **Start MCP (Solo-Code-MCP)** / **Stop MCP (Solo-Code-MCP)**.
- Nếu health báo `[X]`: mở 2 cửa sổ thu nhỏ để xem lỗi, hoặc kiểm tra DNS + Bot Fight Mode.

### Bước 7: Thêm thư mục được đọc (không cần restart)

Mặc định chỉ có 2 root: `workspace` và `projects`. Thêm thư mục khác theo 2 cách:

**Cách 1 — click:** chạy `Roots.bat` → `1` (Thêm) → nhập alias (vd `docs`) → chọn thư mục trong hộp thoại.

**Cách 2 — CLI:**
```powershell
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py add docs "D:\Tailieu"
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py list
mcp-server\.venv\Scripts\python.exe mcp-server\manage_roots.py remove docs
```

Lệnh ghi vào `mcp-server/roots.json` (đã gitignore):
```json
{ "docs": "D:\\Tailieu" }
```

Server **tự nạp lại khi file đổi** (theo mtime) — thêm/xoá xong gọi tool là thấy ngay, không phải Stop/Start. Nếu file JSON hỏng, server giữ cấu hình tốt gần nhất thay vì mất quyền.

Điều kiện: đường dẫn **tuyệt đối**, thư mục **tồn tại**, **không** phải gốc ổ đĩa (`C:\`, `D:\`), alias dạng `[a-z][a-z0-9_-]*`, không trùng `workspace`/`projects`.

> Bảo mật: **không có tool MCP nào thêm được root**. Model chỉ đọc; quyền cấp thêm thuộc về người dùng trên máy (file `roots.json` + `manage_roots.py`).

### Bước 8: Dashboard (chỉ local)

Click **Dashboard.bat** (hoặc shortcut **MCP Dashboard** ngoài Desktop). Trình duyệt tự mở `http://127.0.0.1:8099/?token=...`.

Xem và làm được:

| Khối | Nội dung |
|---|---|
| Điều khiển | Start / Stop MCP (gọi đúng `Start-MCP.bat` / `Stop-MCP.bat`) |
| Trạng thái | server `:8091`, tunnel `cloudflared`, metadata public `200`, connector đã liên kết? |
| Thư mục được đọc | list root mặc định + `roots.json`, thêm/xoá trực tiếp |
| Account pool | profile, COOLDOWN còn bao nhiêu phút, quota hits |
| Log | tail `runtime_data/logs/bridge-*.jsonl`, lọc theo level/event |

Bảo mật (đã có test):

- Bind cứng `127.0.0.1`; **không** đưa port này qua Cloudflare Tunnel.
- Token ngẫu nhiên mỗi lần chạy, lưu ở `runtime_data/dashboard_token`, gửi qua header `x-dashboard-token`.
- Chặn `Host` lạ (DNS rebinding), chặn `Origin` cross-site, thao tác thay đổi phải `POST` + `application/json`.

```powershell
# chạy bằng npm (không tự mở browser)
cd bridge; npm run dashboard -- --no-open --port=8099
```

> Nếu bạn đổi root mặc định trong `readonly_mcp.py`, sửa luôn hằng tương ứng trong `bridge/dashboard/server.js` (hoặc đặt `MCP_PROJECTS_DIR`) để dashboard hiển thị đúng.

---

## Phần 3: Cài Đặt Cầu Nối `/neon` & Zero-CDP Extension (Tuỳ Chọn Cho IDE)

Nếu bạn muốn tự động hóa nối Antigravity / IDE với Gemini Web (`4 Neon Cao`):

1. **Cấu hình Pool tài khoản:**
   Copy `bridge/config/pool_state.example.json` thành `bridge/config/pool_state.json`.
   *(Tuỳ chọn cài `npm install` trong `bridge/` nếu muốn dùng thêm fallback Playwright `--transport playwright`; nếu chỉ dùng Extension Zero-CDP thì Node.js thuần chạy ngay không cần `npm install`!)*
2. **Đăng nhập Google Pro & Load Unpacked Extension (làm 1 lần cho mỗi Profile `1..3`):**
   ```powershell
   node bridge/neon-bridge.js --login 1
   node bridge/neon-bridge.js --install-extension 1
   ```
   Mở Chrome theo lệnh in ra $\rightarrow$ gõ `chrome://extensions` $\rightarrow$ bật **Developer mode** $\rightarrow$ **Load unpacked** $\rightarrow$ chọn thư mục `extension/` $\rightarrow$ đóng Chrome.
   > `extension/manifest.json` có trường `key` nên **Extension ID cố định** là `iokkhpbdmpoijbfbkhlnjcomciagfdfo` trên mọi máy. Nhờ đó reload/cập nhật extension không làm mất quyền, và log có thể đối chiếu đúng extension. Muốn ID khác thì xoá `key` (ID sẽ đổi theo từng máy) hoặc thay bằng public key của bạn.
3. **Kiểm tra trạng thái Pool:**
   ```powershell
   node bridge/neon-bridge.js --status
   ```
   Thấy `[EXT]` ở cột trạng thái là sẵn sàng.
4. **Cài Skill cho IDE:** Copy thư mục `skill/neon/` vào thư mục skills cấu hình của IDE (sửa đường dẫn trỏ tới `bridge/neon-bridge.js` nếu cần).

> **Nhật ký có cấu trúc:** mỗi lần chạy ghi JSONL vào `runtime_data/logs/bridge-YYYY-MM-DD.jsonl` (giữ 14 ngày). Sự kiện chính: `run.start`, `run.settled`, `ext.job.start`, `ext.job.settled`, `pool.cooldown`, `pool.suspect_downgrade`. Token/nonce/secret trong trường log bị che thành `***`. Điều khiển bằng `NEON_LOG_LEVEL=debug|info|warn|error|silent`, `NEON_LOG_CONSOLE=0`, `NEON_LOG_FILE=0`, `NEON_LOG_KEEP_DAYS=30`.

---

## Phần 4: Rủi Ro Tiềm Ẩn & Giới Hạn Thực Tế

1. **Xác thực:** mặc định (`MCP_AUTH_MODE=oauth|both`) dùng OAuth 2.1 + PKCE, URL `/mcp` không còn là bí mật. Chỉ khi ép `MCP_AUTH_MODE=path` thì URL `/mcp-<token>` mới là chìa khóa — khi đó không được để lộ `.secret_key` hay URL. Token OAuth nằm trong `mcp-server/.oauth_state.json` (quyền 600, đã gitignore); ai đọc được file này thì chiếm được quyền đọc máy, nên đừng đưa file đó lên cloud.
2. **Rò rỉ bí mật trong mã nguồn:** Dù server chặn `.env`, `.key`, `.pem`, AI vẫn đọc được nếu bạn hardcode API key/mật khẩu ngay trong file code thường.
3. **Không mở quyền Ghi / Shell (`run_command`):** Nếu ai đó sửa server thêm tool ghi file hoặc chạy lệnh qua internet, chỉ một prompt injection ẩn trong tài liệu tải về có thể gây hại cho máy tính. **Giữ nguyên chế độ Read-Only.**
4. **Độ ổn định DOM & Rủi ro vi phạm Điều khoản Dịch vụ (ToS) nếu lạm dụng:**
   - Extension bám DOM của `gemini.google.com` nên có thể cần cập nhật selector khi Google thay đổi giao diện.
   - **Cảnh báo ToS:** Việc dùng công cụ tự động gửi request liên tục, dồn dập hoặc lạm dụng xoay vòng nhiều tài khoản để cày/vượt giới hạn gói web có thể vi phạm Điều khoản Dịch vụ (Terms of Service) của Google, dẫn đến hạn chế tính năng hoặc khóa tài khoản. Chỉ nên dùng cho luồng review/phản biện ở nhịp độ sử dụng thông thường; nếu cần automation tần suất cao hãy sử dụng Gemini API chính thức.
5. **Không thay thế IDE Agent:** Gemini Web + MCP mạnh về đọc tổng thể, lên plan và phản biện chéo, nhưng chậm hơn IDE khi cần sửa liên hoàn nhiều file và chạy compiler/test tức thì.

---

## Giấy Phép

Phát hành theo [MIT License](LICENSE). Nếu bạn cần giấy phép khác (ví dụ Apache-2.0 có điều khoản patent), hãy thay file `LICENSE` và trường `license` trong `bridge/package.json`.
