# Nâng cấp lên 2.0.0

`2.0.0` bỏ lớp tự động hóa trình duyệt và xoay vòng tài khoản. Phần
`mcp-server/` (OAuth 2.1 + PKCE + DCR, `roots.json`, các tool chỉ đọc) **tương
thích ngược**: không cần đăng ký lại connector trên Gemini Web.

## 1. Dọn máy

- Gỡ extension đã nạp thủ công: `chrome://extensions` → Remove (trên từng
  Chrome profile cũ).
- Xóa trạng thái cũ nếu không còn dùng: thư mục hồ sơ trình duyệt
  (`browser_profile_*`), file cấu hình pool trong `bridge/config/`,
  `last_neon_chat.json`.
- Kiểm tra `mcp-server/.env.local` có `MCP_PUBLIC_HOST=https://<domain>` vì
  `Start-MCP.bat` không còn host mặc định.

## 2. Đổi lệnh

| Trước (1.x, tự động) | Từ 2.0.0 (thủ công) |
|---|---|
| `node bridge/neon-bridge.js --mode dialectic --cwd <dir> --prompt-file <f>` | `node context-packer/pack-prompt.js pack --mode dialectic --cwd <dir> --task "<đề bài>" --clip` |
| Bridge tự mở trình duyệt, gửi prompt và lấy kết quả | `Ctrl+V` dán lên Gemini Web → copy phản hồi → `node context-packer/pack-prompt.js record --role web --from-clip --cwd <dir>` |
| `node bridge/neon-bridge.js --status` | `node context-packer/pack-prompt.js ledger --show --cwd <dir>` hoặc `Dashboard.bat` |
| `skill/neon/SKILL.md` | `skill/dialectic-review/SKILL.md` |
| Log `bridge-*.jsonl` | Log `packer-*.jsonl` (dashboard vẫn đọc file cũ) |

## 3. Lưu ý

- Dữ liệu nằm trong `runtime_data/`; đổi bằng `NEON_BRIDGE_HOME`.
- Nếu dự án đã có `state_ledger.json`, packer chỉ dùng lại khi file đúng schema
  của tool; file lạ không bị ghi đè.
- `Stop-MCP.bat` chỉ dừng tiến trình của repo này. Instance cũ chạy trước khi
  nâng cấp không có PID file: `Stop-MCP.bat` vẫn tìm theo command line khớp
  đường dẫn repo, nếu không thấy thì đóng cửa sổ server bằng tay một lần.
- Nếu chạy `MCP_AUTH_MODE=path`, `Start-MCP.bat` không kiểm tra metadata OAuth;
  URL `/mcp-<token>` in ra trong cửa sổ server.

## 4. Kiểm chứng sau khi nâng cấp

```powershell
.\.mcp-server\.venv\Scripts\python.exe -m pytest mcp-server\test_phase0.py mcp-server\test_roots.py mcp-server\test_oauth.py -q
cd context-packer; npm test
node context-packer\pack-prompt.js pack --mode plan --cwd . --task "smoke" --out "$env:TEMP\p.md"
```

Kỳ vọng: 60 test Python, 43 test Node, file prompt bắt đầu bằng
`@Solo-Code-ReadLocal `.
