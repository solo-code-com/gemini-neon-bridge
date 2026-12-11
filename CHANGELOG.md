# Changelog

Mọi thay đổi đáng chú ý được ghi tại đây theo chuẩn
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) và
[Semantic Versioning](https://semver.org/).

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
