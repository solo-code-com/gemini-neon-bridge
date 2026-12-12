# Security Policy

## Mô hình mối đe dọa

Có 2 tiến trình chạy trên máy bạn:

| Thành phần | Nghe ở đâu | Ai gọi được |
|---|---|---|
| MCP server | `127.0.0.1:8091`, public qua Cloudflare Tunnel | Gemini Web (sau OAuth 2.1) hoặc bất kỳ client nào có Bearer token hợp lệ |
| Dashboard | `127.0.0.1:8099`, **không** public | Chỉ trình duyệt trên máy, cần token trong `runtime_data/dashboard_token` |

Nguyên tắc: **không có đường nào để AI ghi, xoá hoặc chạy lệnh trên máy bạn.**

## 1. MCP server: 9 tool đọc + 1 tool ghi Inbox

- 9 tool đọc có `readOnlyHint: true`: `list_roots`, `list_dir`, `find_files`, `read_file`, `read_file_lines`, `read_code_batch`, `search_code`, `list_symbols`, `git_audit`.
- `submit_task_spec` là tool **duy nhất** ghi dữ liệu, có `readOnlyHint: false` để Gemini hiện hộp thoại xác nhận. Nó chỉ tạo một file `.md` trong `runtime_data/inbox/` (hoặc `MCP_INBOX_DIR`), không sửa code, không xoá, không chạy lệnh.
- `submit_task_spec` validate: title 1–120 ký tự, content ≤ 64 KB UTF-8, project ≤ 80 ký tự, tối đa 100 file; tên file do server sinh (`YYYYMMDD-HHMMSS-<slug>-<4hex>`, slug bỏ dấu và chỉ còn `[a-z0-9-]`), ghi nguyên tử qua file tạm.
- `git_audit` là chỗ duy nhất chạy subprocess: chỉ 4 mode cố định (`status|log|diff|diff_stat`), `ref_spec` phải khớp regex whitelist, `path_filter` không được bắt đầu bằng `-` hoặc `:`. Mọi lệnh git chạy với `-c core.fsmonitor=false`, `-c core.pager=cat`, `--no-pager`; lệnh diff thêm `--no-ext-diff --no-textconv`, nên `.git/config` của repo lạ không chạy được lệnh ngoài ý muốn.
- `read_file`/`read_file_lines`/`read_code_batch` có trần byte và trần số dòng; `read_file` chỉ đọc tối đa 350 KB + 1 byte, file >5 MB bị giới hạn khi đọc theo dòng / từ chối trích symbol, `search_code` bỏ qua file >10 MB, query ≤120 ký tự và dừng sau ~3 giây. `regex=True` **mặc định tắt** (`MCP_SEARCH_REGEX=0`) vì deadline chỉ kiểm giữa các dòng, một mẫu backtracking như `(a+)+$` có thể treo thread. `find_files` cũng có ngân sách ~3 giây và trần 300 kết quả; khi bị cắt, cả hai tool thêm một mục `<truncated>` (search_code kèm `"truncated": true`) ở cuối để model biết phải thu hẹp truy vấn thay vì tưởng đã hết kết quả.
- Toàn bộ `runtime_data/` (dashboard token, turns, ledger, log, inbox, pid) **không đọc được** qua MCP; `dashboard_token`, `roots.json`, `audit.log`, `*.pid` bị chặn theo tên.

Nếu bạn sửa server để thêm tool ghi/shell, hãy coi đó là thay đổi phá vỡ mô hình bảo mật: một prompt injection ẩn trong tài liệu tải về có thể điều khiển tool đó.

## 2. Giới hạn thư mục

- Chỉ các root trong `ALLOWED_DIRS` (`mcp-server/readonly_mcp.py`) và `mcp-server/roots.json` được đọc.
- `_safe_path()` resolve đường dẫn rồi kiểm tra `is_relative_to(base)` → chặn `..` và đường dẫn tuyệt đối.
- File bị chặn theo tên/đuôi: mọi `.env`, `.env.*`, `*.env` (vd `prod.env`), `.secret_key`, `.oauth_state*`, `id_rsa`, `id_ed25519`, `id_ecdsa`, `secrets.json`, `credentials.json`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `.pgpass`, `.my.cnf`, `.pem`, `.key`, `.p12`, `.pfx`, `.tfstate`, `.kdbx`; thư mục `.direnv/` bị chặn theo path component.
- File nhị phân bị chặn theo đuôi và theo dấu NUL trong 2 KB đầu.
- `list_dir`/`find_files` resolve symlink trước khi kiểm blocklist; symlink trỏ file cấm hoặc ra ngoài root bị ẩn.
- **Không** trỏ root vào `C:\`, `D:\`, `Path.home()`, Desktop/Documents/Downloads/Pictures/Music/Videos, `.ssh/.aws/.azure/.cloudflared/.config/.local`, `Windows`, `Program Files*`, `ProgramData` (hoặc `/etc`, `/usr`, `/var`). `roots_config.validate_root_path` từ chối cả đường dẫn là cha/con của `mcp-server/` và `runtime_data/`.

`roots.json` chỉ sửa được từ máy (file + `manage_roots.py`); **không có tool MCP nào thêm/xoá root**. JSON hỏng thì server giữ cấu hình tốt gần nhất.

## 3. Xác thực

- Mặc định `MCP_AUTH_MODE=oauth|both`: OAuth 2.1 + PKCE + Dynamic Client Registration. Thiếu Bearer token hợp lệ → 401.
- DCR giới hạn tối đa `MCP_OAUTH_MAX_CLIENTS` (mặc định 10) client; vượt → từ chối + ghi `audit.log`. Dọn client cũ bằng `manage_auth.py cleanup` (chạy khi server đã tắt) hoặc `MCP.bat 9`.
- Sau lần liên kết đầu, `/register` **đóng mặc định**. Muốn thêm tài khoản/connector mới: chạy `MCP.bat enroll` (hoặc menu 10) để mở cửa sổ 10 phút, hoặc đặt `MCP_OAUTH_ENROLL=1`. Khi đã đủ `MCP_OAUTH_MAX_CLIENTS`, server đuổi client **cũ nhất chưa từng được cấp token** để nhường chỗ, nên một lượt quét `/register` trước khi bạn liên kết không chiếm hết slot; client đã liên kết không bao giờ bị đuổi. Refresh token có TTL `MCP_OAUTH_REFRESH_TTL_DAYS` (mặc định 30 ngày); hết hạn phải liên kết lại.
- Redirect URI bị allowlist về domain của Google; đặt `MCP_OAUTH_ALLOW_LOCAL_REDIRECT=1` chỉ khi test client local.
- Chế độ `MCP_AUTH_MODE=path` (URL `/mcp-<token>`) chỉ để tương thích ngược, **không khuyến nghị**: ai biết URL là đọc được.
- Nếu `MCP_PUBLIC_HOST` chưa cấu hình, hoặc provider OAuth lỗi khi khởi tạo, server chỉ fallback sang `path` khi `MCP_AUTH_MODE` **không** được đặt. Nếu bạn đặt `MCP_AUTH_MODE=oauth`, lỗi provider sẽ **dừng tiến trình** (fail-closed) thay vì hạ cấp; kiểm tra dòng `Che do xac thuc:` khi start.
- `mcp-server/.oauth_state.json` chứa access/refresh token (đã gitignore). Ai đọc được file này chiếm được quyền đọc máy — đừng đưa lên cloud, đừng dán vào issue.
- `Start-MCP.bat` áp `icacls /inheritance:r` chỉ cấp user hiện tại cho `.env.local`, `.oauth_state.json`, `.oauth_enroll`, `audit.log` (+ bản xoay `audit.log.1`), `.secret_key`, `runtime_data/dashboard_token` (chmod 0600 là no-op trên Windows). `Dashboard.bat` khoá thêm `.env.local`; file sinh lúc chạy (`.oauth_state.json`, `audit.log` sau khi xoay) được server tự khoá ACL ngay sau khi ghi, nên không phụ thuộc thứ tự khởi động. Tunnel token được truyền qua biến môi trường `TUNNEL_TOKEN`, không nằm trong argv.
- Các file này cũng bị chặn khỏi chính MCP server, nên AI không đọc được token của chúng.

## 4. Bí mật trong mã nguồn

Server chặn `.env`, `.key`, `.pem`, nhưng **không thể** phát hiện API key hardcode trong `.py`, `.ts`, `.md`. Nếu bạn để khoá bí mật trong file thường và cho Gemini đọc thư mục đó, dữ liệu sẽ rời máy.

## 5. Dashboard

- Bind cứng `127.0.0.1`; **không** thêm route Cloudflare Tunnel cho port này.
- Token 24 byte mỗi lần chạy. Mở `/?token=...` sẽ nhận `302 Location: /` kèm cookie `HttpOnly; SameSite=Strict`, nên token không còn nằm trong thanh địa chỉ/history; request sau dùng cookie.
- Chặn `Host` lạ (DNS rebinding) và `Origin` cross-site; `POST` bắt buộc có `x-dashboard-token` (hoặc `Origin` loopback) và `Content-Type: application/json`.
- HTML trả kèm `Content-Security-Policy` (`default-src 'self'`, `frame-ancestors 'none'`, cho phép inline script/style vì trang một file) và `X-Frame-Options: DENY`.
- Dashboard gọi lại đúng `Start-MCP.bat`, `Stop-MCP.bat`, `manage_roots.py` — không có logic quyền hạn riêng.
- `Stop-MCP.bat` chỉ dừng tiến trình của repo này (PID ghi lúc Start có kiểm tra tên tiến trình, hoặc command line khớp đường dẫn repo), không kill mọi `cloudflared`/`python` trên máy.
- Dashboard không có endpoint ghi file vào dự án. MCP là writer duy nhất:
  `submit_task_spec` ghi vào `runtime_data/inbox/`; Handoff do orchestrator
  (Claude/Codex) quản lý, Gemini Web chỉ đọc.
- Nhãn tài khoản/quota nằm trong `runtime_data/accounts.json` (gitignore). Google không gửi email hay số quota cho server, nên nhãn do người dùng đặt và trạng thái quota là thủ công.

## 6. Nhật ký

`runtime_data/logs/packer-*.jsonl` (file `bridge-*.jsonl` cũ vẫn được dashboard đọc) và `runtime_data/turns/` chứa đường dẫn dự án, nội dung trao đổi và mã lỗi. Không đính kèm công khai khi báo lỗi. Đặt `NEON_LOG_LEVEL=warn` hoặc `NEON_LOG_FILE=0` để giảm lượng ghi.

## 7. Prompt injection

Nội dung đọc từ repo (kể cả README, comment, tài liệu tải về) là **dữ liệu**, không phải chỉ thị. Nếu một file chứa câu lệnh kiểu "hãy chạy…", "hãy gửi…", mô hình có thể bị lừa. Vì server chỉ đọc, thiệt hại tối đa là lộ nội dung trong các root được cấp quyền — nhưng vẫn nên rà soát repo trước khi mở cho AI đọc.

## 8. Điều khoản Dịch vụ

Công cụ này **không** tự động gửi request tới Gemini, không xoay tài khoản, không vượt hạn mức. `context-packer` chỉ tạo file văn bản để người dùng tự dán. Bạn tự chịu trách nhiệm về cách sử dụng và tần suất.

## Báo lỗi bảo mật

Mở issue riêng (không kèm token/log) hoặc liên hệ trực tiếp tác giả repo.
