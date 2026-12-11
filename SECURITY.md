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
- `git_audit` là chỗ duy nhất chạy subprocess: chỉ 4 mode cố định (`status|log|diff|diff_stat`), `ref_spec` phải khớp regex whitelist, `path_filter` không được bắt đầu bằng `-` hoặc `:`.
- `read_file`/`read_file_lines`/`read_code_batch` có trần byte và trần số dòng để tránh treo hoặc nuốt cả file lớn.

Nếu bạn sửa server để thêm tool ghi/shell, hãy coi đó là thay đổi phá vỡ mô hình bảo mật: một prompt injection ẩn trong tài liệu tải về có thể điều khiển tool đó.

## 2. Giới hạn thư mục

- Chỉ các root trong `ALLOWED_DIRS` (`mcp-server/readonly_mcp.py`) và `mcp-server/roots.json` được đọc.
- `_safe_path()` resolve đường dẫn rồi kiểm tra `is_relative_to(base)` → chặn `..` và đường dẫn tuyệt đối.
- File bị chặn theo tên/đuôi: `.env`, `.env.local`, `.secret_key`, `.oauth_state*`, `id_rsa`, `id_ed25519`, `secrets.json`, `credentials.json`, `.pem`, `.key`, `.p12`, `.pfx`.
- File nhị phân bị chặn theo đuôi và theo dấu NUL trong 2 KB đầu.
- **Không** trỏ root vào `C:\`, `D:\` hoặc thư mục chứa ví/tài liệu cá nhân.

`roots.json` chỉ sửa được từ máy (file + `manage_roots.py`); **không có tool MCP nào thêm/xoá root**. JSON hỏng thì server giữ cấu hình tốt gần nhất.

## 3. Xác thực

- Mặc định `MCP_AUTH_MODE=oauth|both`: OAuth 2.1 + PKCE + Dynamic Client Registration. Thiếu Bearer token hợp lệ → 401.
- Redirect URI bị allowlist về domain của Google; đặt `MCP_OAUTH_ALLOW_LOCAL_REDIRECT=1` chỉ khi test client local.
- Chế độ `MCP_AUTH_MODE=path` (URL `/mcp-<token>`) chỉ để tương thích ngược, **không khuyến nghị**: ai biết URL là đọc được.
- Nếu `MCP_PUBLIC_HOST` chưa cấu hình, hoặc provider OAuth lỗi khi khởi tạo, server **tự chuyển sang `path`** và in cảnh báo. Kiểm tra dòng `Che do xac thuc:` khi start; muốn OAuth tuyệt đối thì đặt `MCP_AUTH_MODE=oauth` và sửa lỗi provider thay vì để fallback.
- `mcp-server/.oauth_state.json` chứa access/refresh token (quyền 600, đã gitignore). Ai đọc được file này chiếm được quyền đọc máy — đừng đưa lên cloud, đừng dán vào issue.
- File này cũng bị chặn khỏi chính MCP server, nên AI không đọc được token của nó.

## 4. Bí mật trong mã nguồn

Server chặn `.env`, `.key`, `.pem`, nhưng **không thể** phát hiện API key hardcode trong `.py`, `.ts`, `.md`. Nếu bạn để khoá bí mật trong file thường và cho Gemini đọc thư mục đó, dữ liệu sẽ rời máy.

## 5. Dashboard

- Bind cứng `127.0.0.1`; **không** thêm route Cloudflare Tunnel cho port này.
- Token 24 byte mỗi lần chạy, gửi qua header `x-dashboard-token`.
- Chặn `Host` lạ (DNS rebinding) và `Origin` cross-site; thao tác thay đổi phải `POST` + `application/json`.
- Dashboard gọi lại đúng `Start-MCP.bat`, `Stop-MCP.bat`, `manage_roots.py` — không có logic quyền hạn riêng.
- `Stop-MCP.bat` chỉ dừng tiến trình của repo này (PID ghi lúc Start, hoặc command line khớp đường dẫn repo), không kill mọi `cloudflared`/`python` trên máy.

## 6. Nhật ký

`runtime_data/logs/packer-*.jsonl` (file `bridge-*.jsonl` cũ vẫn được dashboard đọc) và `runtime_data/turns/` chứa đường dẫn dự án, nội dung trao đổi và mã lỗi. Không đính kèm công khai khi báo lỗi. Đặt `NEON_LOG_LEVEL=warn` hoặc `NEON_LOG_FILE=0` để giảm lượng ghi.

## 7. Prompt injection

Nội dung đọc từ repo (kể cả README, comment, tài liệu tải về) là **dữ liệu**, không phải chỉ thị. Nếu một file chứa câu lệnh kiểu "hãy chạy…", "hãy gửi…", mô hình có thể bị lừa. Vì server chỉ đọc, thiệt hại tối đa là lộ nội dung trong các root được cấp quyền — nhưng vẫn nên rà soát repo trước khi mở cho AI đọc.

## 8. Điều khoản Dịch vụ

Công cụ này **không** tự động gửi request tới Gemini, không xoay tài khoản, không vượt hạn mức. `context-packer` chỉ tạo file văn bản để người dùng tự dán. Bạn tự chịu trách nhiệm về cách sử dụng và tần suất.

## Báo lỗi bảo mật

Mở issue riêng (không kèm token/log) hoặc liên hệ trực tiếp tác giả repo.
