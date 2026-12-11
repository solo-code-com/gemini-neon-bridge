# Dialectic Review — Human-in-the-loop với Gemini Web

Kỹ năng này đóng gói ngữ cảnh dự án thành một prompt sẵn sàng dán vào **Gemini Web**, để Gemini đọc mã nguồn thật qua connector `@Solo-Code-ReadLocal` rồi trả về nhận xét/phản biện. Người dùng là người copy, dán và quyết định — không có automation trình duyệt, không xoay tài khoản.

> [!IMPORTANT]
> **Không tự động hóa Gemini.** Không điều khiển trình duyệt, không đăng nhập hộ, không tự gửi request. Mọi thao tác gửi/nhận đều do người dùng thực hiện bằng tay, đúng Điều khoản Dịch vụ của Google.

## Khi nào dùng

- Cần một lớp phản biện độc lập trước khi sửa code lớn.
- Cần Gemini đọc toàn bộ repo (qua `@Solo-Code-ReadLocal`) thay vì dán từng file.
- Muốn giữ lịch sử trao đổi giữa IDE Agent và Gemini Web trong `runtime_data/turns/`.

## Quy trình 3 bước

### Bước 1 — IDE Agent đóng gói ngữ cảnh

```powershell
node context-packer/pack-prompt.js pack `
  --mode dialectic `
  --cwd "F:\Project\MyApp" `
  --task "Rà soát kiến trúc tầng auth, chỉ ra lỗ hổng kèm file:line" `
  --clip
```

Lệnh này gom: `git status --short`, `git diff --stat`, `<PROJECT_STATE_LEDGER>` và 2 lượt trao đổi gần nhất, rồi ghi `runtime_data/prompt_ready.md`.

- Dòng đầu luôn là `@Solo-Code-ReadLocal ` để Gemini gắn connector đọc mã nguồn.
- `--clip` copy thẳng vào clipboard (UTF-8, giữ dấu tiếng Việt). Nếu clipboard bị chặn, lệnh chỉ cảnh báo và file vẫn được tạo.
- `--mode plan` khi cần kế hoạch; `--mode dialectic` khi cần phản biện. Giá trị khác bị từ chối.
- `--out` chỉ ghi đè khi có `--force`.

### Bước 2 — Người dùng dán lên Gemini Web

1. Mở `gemini.google.com`, tạo chat mới.
2. `Ctrl + V`.
3. Kiểm tra chip `@Solo-Code-ReadLocal` đã xuất hiện ở đầu prompt. Nếu chưa có connector: **Tuỳ chỉnh → Trình kết nối → + Tuỳ chỉnh**, dán URL MCP server (`Start-MCP.bat` in ra), để trống 2 ô OAuth; sau đó gõ `@` và chọn connector.
4. Gửi và chờ trả lời. Có thể yêu cầu Gemini xuất kèm khối `<LEDGER_DELTA>` để cập nhật trạng thái dự án.
5. Khi Gemini chốt xong đề bài, yêu cầu nó gọi `submit_task_spec` để lưu xuống máy (Gemini sẽ hỏi xác nhận vì tool này không read-only). Đề bài xuất hiện ở tab **Inbox** trên dashboard kèm badge số việc chờ; bấm **Copy đề bài** rồi dán cho IDE Agent.

### Bước 3 — Ghi lại phản hồi và thi công

```powershell
node context-packer/pack-prompt.js record --role web --from-clip --cwd "F:\Project\MyApp"
```

- Lưu phản hồi vào `runtime_data/turns/` và cập nhật `LivingLedgerEngine`.
- Nếu phản hồi chứa `<LEDGER_DELTA>`, ledger được cập nhật tự động (task xong, task đang làm).
- IDE Agent đọc phản hồi, **kiểm chứng bằng compiler/test thật**, rồi mới sửa code.

Sau khi sửa xong, ghi lại phía IDE để lượt sau có ngữ cảnh:

```powershell
node context-packer/pack-prompt.js record --role ide --file ket-qua.md --cwd "F:\Project\MyApp"
```

## Lệnh

| Lệnh | Việc |
|---|---|
| `pack --mode plan\|dialectic --cwd <dir> --task "<đề bài>" [--clip] [--out <path>]` | Tạo `runtime_data/prompt_ready.md`, tuỳ chọn copy clipboard |
| `record --role web\|ide (--file <path> \| --from-clip) --cwd <dir>` | Lưu một lượt, cập nhật ledger |
| `ledger --show --cwd <dir>` | In ledger hiện tại |
| `ledger --reset --cwd <dir>` | Đặt lại ledger mặc định |

Biến môi trường:

- `MCP_MENTION` — tên connector trong prompt (mặc định `@Solo-Code-ReadLocal`).
- `NEON_BRIDGE_HOME` — đổi thư mục `runtime_data/` (mặc định ở gốc repo).

## Quy tắc

1. Không dán prompt vào chat đang có việc khác; mỗi lượt nên là một chat mới hoặc chat nối tiếp có chủ đích.
2. Prompt đã chứa `git status`/`git diff --stat`; nếu thay đổi lớn, chạy lại `pack` thay vì sửa tay.
3. Không tin phản hồi của Gemini là đúng: kiểm chứng bằng test/compiler trước khi áp dụng.
4. Không đưa `.env`, token hay khoá bí mật vào `--task` hay file được record.
5. Giữ connector `@Solo-Code-ReadLocal` ở chế độ read-only; server MCP không có tool ghi.

## Kiểm chứng nhanh

```powershell
cd context-packer
npm test
```

Test phủ: prompt bắt đầu bằng `@Solo-Code-ReadLocal `, có git status/diff/ledger, chỉ giữ 2 lượt gần nhất, escape XML, ledger mặc định, `<LEDGER_DELTA>`, và 3 lệnh CLI.
