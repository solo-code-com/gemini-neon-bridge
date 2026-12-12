# Changelog

Mọi thay đổi đáng chú ý được ghi tại đây theo chuẩn
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) và
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Dashboard xem `audit.log`:** mục “Nhật ký OAuth” đọc GET `/api/audit`
  (JSONL: register/authorize/token/revoke), lọc theo event và kẹp `limit`
  1–500. Chỉ đọc đuôi file, không tải cả log vào bộ nhớ.

### Changed

- **Bỏ root `projects` hardcode:** chỉ còn `workspace` built-in; mọi dự án khai
  báo qua `roots.json`. Tool không truyền `root` báo lỗi kèm danh sách alias.
  Server cảnh báo khi hai root lồng nhau.
- **Tìm kiếm sạch hơn:** luôn bỏ qua `.solocode` và cache (`.pytest_cache`,
  `.mypy_cache`, `.tox`, `coverage`, `htmlcov`, `.idea`, `.vs`...). Thư mục
  boundary trong `.harness.lock` chỉ bị bỏ qua khi `mode != "root"`.
- **`find_files`** trả đường dẫn POSIX và resolve một lần mỗi file.
- **`search_code`** đặt deadline trước khi walk và đọc file theo dòng, nên dự án
  lớn không còn vượt ngân sách thời gian.
- **Báo khi kết quả bị cắt:** `find_files` (trần 300 / ~3 giây) và `search_code`
  (trần `max_hits` / ~3 giây) thêm mục `<truncated>` ở cuối danh sách thay vì im
  lặng bỏ bớt; `search_code` đánh dấu `"truncated": true`.
- **`search_code(regex=True)` mặc định tắt:** deadline chỉ kiểm giữa các dòng nên
  một mẫu backtracking (`(a+)+$`) có thể treo threadpool. Bật lại bằng
  `MCP_SEARCH_REGEX=1` khi thật sự cần.
- **`list_symbols` sạch nhiễu hơn:** regex JS/TS chỉ bắt khai báo ở cột 0 và chỉ
  áp cho `.js/.jsx/.ts/.tsx/.mjs/.cjs`; `.html/.css/.yaml/.json` trả mục lục
  rỗng thay vì "symbol" giả. `include_private_fn=False` giữ `__dunder__`.
- **Dashboard không treo khi mở hộp chọn thư mục:** dùng `execFile` thay
  `spawnSync`, nên hộp thoại 60 giây không chặn event loop của dashboard.
- **`manage_auth.py` đọc `mcp-server/.env.local`** (biến môi trường vẫn thắng),
  nên probe cổng MCP đúng khi chạy trực tiếp ngoài `MCP.bat`; port sai/ngoài
  1–65535 rơi về `8091`.
- **Header `read_file_lines` chính xác khi cắt giữa chừng:** báo `Lines s+` thay
  vì `Lines s-e` dù byte budget đã dừng sớm; `search_code` kiểm deadline mỗi
  100 dòng thay vì 500.
- **Không sập khi `.secret_key` không ghi được:** máy read-only dùng token trong
  RAM và cảnh báo, thay vì ném lỗi lúc import.

### Removed

- **`/api/inbox/export-handoff`** và nút “Gửi sang Handoff dự án”. Dashboard
  không còn ghi file vào dự án; Handoff thuộc orchestrator.
- `handoffInboxDir` khỏi kết quả `detectHarness()`.

### Security

- Từ chối UNC/device/ổ đĩa/đường dẫn tuyệt đối **trước** `Path.resolve()`;
  chặn tên thiết bị Windows (`CON`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`).
- Mở rộng blocklist theo path component: `.git`, `.ssh`, `.aws`, `.azure`,
  `.kube`, `.docker`, `.gnupg`, `gcloud`, `kubeconfig`, `.envrc`, `.oauth_enroll`,
  `*.tfvars`, `*.jks`, `*.keystore`, `*.ovpn`; thêm `*.env` (vd `prod.env`) và
  thư mục `.direnv/`.
- Chống chiếm slot DCR: cửa sổ `/register` chỉ đóng sau khi một client **được cấp
  token** (liên kết thật), và khi đầy `MCP_OAUTH_MAX_CLIENTS` server đuổi client
  cũ nhất chưa từng được cấp token. Client đã liên kết không bị đuổi.
- `read_file` và `read_file_lines` chặn nội dung private key.
- Tiêu đề inbox được sanitize trước khi render dashboard.
- Giới hạn `/register` (30 request/phút) và xoay `audit.log` khi vượt 1 MB.
- `runtime_data` được khoá NTFS ACL khi Start/Dashboard, nên `dashboard_token`
  sinh lúc chạy cũng chỉ user hiện tại đọc được. `.env.local` (chứa
  `CF_TUNNEL_TOKEN`), `audit.log`, `.oauth_enroll` cũng được khoá; server tự khoá
  lại `.oauth_state.json`/`audit.log` vừa ghi/sau khi xoay.
- `/api/status` kiểm tra `MCP_PUBLIC_HOST` phải là `https://` trước khi gọi
  metadata, nên cấu hình sai scheme trả `error` thay vì 500 mỗi lần poll.
- `/api/logs?limit=` không hợp lệ bị kẹp về 1–500 (mặc định 80) thay vì
  `slice(NaN)` trả toàn bộ log; cổng dashboard sai bị từ chối thay vì `listen(NaN)`.
- CI ghim `actions/checkout`, `actions/setup-node`, `actions/setup-python` theo
  commit SHA thay vì tag `v7` (tag có thể bị trỏ lại).

### Performance

- `/api/status` không còn đọc log và chỉ đọc dòng meta của inbox (cache theo
  mtime/size từng file). `/api/packer/state` chạy `git status`/`git diff` song
  song, không block event loop.
- `/api/status` cache kết quả metadata (~30 giây) và kiểm tra `cloudflared`
  (~15 giây), dedupe request đang chạy nên poll 6 giây không spawn `tasklist`
  hay gọi HTTPS liên tục; cache bị xoá khi Start/Stop/đổi roots/đổi tài khoản.
- CI có thêm job `mcp-server` trên Windows; `fastmcp` ghim `4.2.8`.

## [2.2.0] - 2026-12-11

### Added

- **Solo-Code Harness aware:** `harnessDetector` đọc `.harness.lock`/`.harness-tier`,
  chèn `<HARNESS_CONTEXT>` (boundary dirs + rule Scope Fence) vào prompt, badge
  `Harness vX (tier)` trên dashboard. Inbox có nút xuất đề bài thành
  `.gemini/antigravity/handoff/inbox/<slug>-plan.md` (không ghi đè, kiểm realpath).
- **Task Inbox nâng cao:** dedupe submit trong 60s (hash nội dung) và 30s (tiêu
  đề gần giống), `clear-done`, cột Thao tác, nhãn “Chờ giao/Đã xong”, thời gian
  gọn, layout 2 cột.
- **Dashboard thân thiện:** hero trạng thái 1 câu, tab đánh số theo việc, thông
  số/log trong `<details>`, nút copy địa chỉ kết nối, `?tab=inbox|packer`.
- **CLI `MCP.bat`:** menu 1–10 (bật/tắt, dashboard, thư mục, địa chỉ+token,
  Inbox, Packer, dọn client, mở cửa sổ liên kết) + gọi trực tiếp
  `start|stop|dashboard|roots|status|info|inbox|packer|clean-clients|enroll`.
- **Nhãn tài khoản + quota thủ công:** bảng “Tài khoản Gemini” (email do người
  dùng đặt, quota ok/limited, giờ reset) lưu `runtime_data/accounts.json`.
- **Quản lý OAuth:** `manage_auth.py list|cleanup` (hết hạn, prefix, mồ côi,
  `--keep-newest N`), `MCP_OAUTH_MAX_CLIENTS`.

### Security

- Enrollment: sau client đầu, `/register` đóng; mở 10 phút bằng `MCP.bat enroll` (hoặc menu 10);
  refresh token TTL 30 ngày (`MCP_OAUTH_REFRESH_TTL_DAYS`).
- `MCP_AUTH_MODE=oauth` fail-closed; `runtime_data/` bị chặn khỏi MCP; blocklist
  mở rộng + symlink resolve; roots denylist; git tắt fsmonitor/ext-diff/pager.
- Dashboard: 302 xoá `?token=` + cookie HttpOnly, CSP, `X-Frame-Options`, POST
  cần token/Origin; handoff kiểm realpath.

### Changed

- Đồng bộ hạn mức đọc từ upstream: 350 KB/lần `read_file`, 500 KB/lần
  `read_code_batch`, 2500 dòng/lần `read_file_lines`.
- CI dùng actions v7; node 20/22 và Python 3.11–3.13.

## [2.1.0] - 2026-12-11

### Added

- Tool MCP `submit_task_spec(title, content, project)`: Gemini Web lưu đề bài đã
  chốt thành file `.md` trong `runtime_data/inbox/`. Đây là tool **duy nhất**
  ghi dữ liệu; metadata `readOnlyHint: false` buộc Gemini hỏi xác nhận.
- Tab **Inbox** trên dashboard: badge số việc chờ, lọc theo trạng thái, xem nội
  dung, copy đề bài, đánh dấu xong/mở lại, xoá.
- API `GET /api/inbox`, `POST /api/inbox/status`, `POST /api/inbox/delete`;
  `/api/status` thêm `inbox.pending` / `inbox.total`.

### Security

- `submit_task_spec` chỉ ghi vào `MCP_INBOX_DIR` (mặc định
  `runtime_data/inbox/`); tên file do server sinh, không nhận đường dẫn từ model.
- Validate: title 1–120 ký tự, content ≤ 64 KB, project ≤ 80 ký tự, tối đa 100
  file; slug bỏ dấu, chỉ `[a-z0-9-]`; ghi nguyên tử `tmp + os.replace`.
- Dashboard validate `id` bằng regex và trả 400 với `../secret`.

## [2.0.0] - 2026-12-11

Tái cấu trúc lớn: bỏ toàn bộ tự động hóa trình duyệt và xoay vòng tài khoản để
tuân thủ Điều khoản Dịch vụ của Google, chuyển sang **Local Read-Only MCP +
Manual Context Packer (human-in-the-loop)**.

### Breaking Changes

- Bỏ lớp tự động hóa trình duyệt: xóa `extension/` (Chrome Extension MV3, hook
  RPC trong trang, Khiên 4 Tầng) và phụ thuộc điều khiển trình duyệt.
- Bỏ xoay vòng đa tài khoản: xóa `AccountPoolManager`, `QuotaTelemetryEngine`,
  `ExtensionTransport`, `BridgeOrchestrator`, `bridge/neon-bridge.js` và file
  cấu hình pool mẫu.
- Thay `bridge/` bằng `context-packer/`; CLI mới là
  `context-packer/pack-prompt.js` (Node.js 20+, không dependency).
- `skill/neon/SKILL.md` → `skill/dialectic-review/SKILL.md` (quy trình 3 bước
  thủ công).
- `Start-MCP.bat` không còn host hardcode: đọc `MCP_PUBLIC_HOST` từ
  `mcp-server/.env.local` hoặc biến môi trường.

### Added

- CLI `pack-prompt.js` với `pack` (`--mode plan|dialectic`, `--clip`, `--out`,
  `--force`), `record` (`--role web|ide`, `--file`/`--from-clip`) và `ledger`
  (`--show`, `--reset`).
- `context-packer/modules/config.js` gom `MENTION` và `makeProjectSlug`;
  `NEON_BRIDGE_HOME` đổi thư mục dữ liệu (mặc định `runtime_data/`).
- Dashboard local (`Dashboard.bat` hoặc `npm run start:dashboard`) tại
  `127.0.0.1:8099`: trạng thái server/tunnel/metadata/connector, start-stop,
  quản lý thư mục đọc, xem log JSONL.
- Test mở rộng: 14 test dashboard trong `context-packer/test/` (tổng 43 test
  Node), `test_roots.py` được thêm vào CI (tổng 60 test Python).

### Security

- Blocklist so sánh không phân biệt hoa/thường: `.ENV`, `.Env.Local` bị chặn
  như `.env` trên Windows (`523847a`).
- Chặn canonical path của OAuth state và `.tmp`, kể cả khi đổi tên qua
  `MCP_OAUTH_STATE_FILE` (`523847a`).
- `git_audit` chạy `git diff --name-only` trước `diff`/`diff_stat` và từ chối
  nếu thay đổi chạm file bị chặn (`523847a`).
- Escape XML cho task, output Git và toàn bộ ledger; giới hạn task 20k ký tự,
  Git 8k ký tự (`7318b8e`).

### Fixed

- Ghi turns/ledger qua file tạm rồi `rename`, ném lỗi thật; `record` không còn
  báo "đã lưu" khi ghi thất bại (`7318b8e`).
- `--mode` sai báo lỗi thay vì âm thầm rơi về `plan`; `--out` cần `--force` để
  ghi đè; `--clip` lỗi chỉ cảnh báo và vẫn tạo file (`7318b8e`).
- `Start-MCP.bat` ghi `runtime_data/mcp.pid` và `tunnel.pid`;
  `Stop-MCP.bat` chỉ dừng tiến trình thuộc repo này (`0243e30`).
- Log đổi sang `packer-*.jsonl`; dashboard vẫn đọc được `bridge-*.jsonl` cũ
  (`0243e30`).
- Health check của `Start-MCP.bat` không còn báo sai khi chạy
  `MCP_AUTH_MODE=path`.

## [1.1.0] - 2026-12-11

- Thêm OAuth 2.1 + PKCE + Dynamic Client Registration cho MCP server.
- Ghim Extension ID, thêm lockfile, structured logging, hỗ trợ thêm thư mục
  đọc qua `roots.json`, dashboard local.

## [1.0.0] - 2026-12-11

- Bản đầu: Local Read-Only MCP server (Cloudflare Tunnel) và cầu nối
  Zero-CDP Extension MV3 đa tài khoản.
