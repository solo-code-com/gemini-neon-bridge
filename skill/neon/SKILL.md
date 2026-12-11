---
name: neon
description: "Dual-Brain Bridge & 4-Layer Anti-Downgrade Guard connecting a local IDE agent (4 Hydrogen / fast executor) with Gemini Web (4 Neon High + @Solo-Code-MCP MCP via Zero-CDP Extension MV3): Master Planning, real-code auditing, and continuous dialectic review. Triggered by /neon, /neon-plan, /neon-tiep, /neon-tranh-bien, /neon-moi, /neon-status, /neon-login."
---

# Dual-Brain Dialectic & Gemini Neon Bridge (`/neon`)

Kỹ năng này kết nối **IDE Agent cục bộ (chạy model nhanh, context `1M`, tiết kiệm quota)** với **Gemini Web (`4 Neon Cao` trên `https://gemini.google.com/app`, có thể gắn `@Solo-Code-MCP` MCP đọc thẳng mã nguồn thật)** thông qua [neon-bridge.js](../../bridge/neon-bridge.js).

> [!IMPORTANT]
> **Vì sao dùng Zero-CDP Chrome Extension MV3 (`0%` Playwright / `--remote-debugging-port`)?**
> Google Gemini Web vô hiệu hóa Custom MCP (`@Solo-Code-MCP`) trên mọi trình duyệt có gắn kênh gỡ lỗi CDP. Khi chạy Chrome bình thường với Extension MV3 (`extension/`), Gemini Web vẫn gọi được `@Solo-Code-MCP` để đọc toàn bộ repo, đồng thời giữ đủ Khiên 4 Tầng chống hạ cấp ngầm và không giật tiêu điểm chuột/bàn phím.

---

## 1. BẢNG LỆNH ĐIỀU KHIỂN

| Lệnh tắt | Chế độ vận hành | Quy trình thực thi |
| :--- | :--- | :--- |
| **`/neon <đề bài>`** | **Plan + Thực thi** | Gửi đề bài qua `neon-bridge.js --model neon --thinking high --auto-rotate` $\rightarrow$ lưu plan $\rightarrow$ chia Subagent / tự thi công & chạy kiểm thử $\rightarrow$ cập nhật Ledger. |
| **`/neon-plan <đề bài>`** | **Chỉ Lập Plan & Trình Duyệt** | Chạy `neon-bridge.js` xuất `neon_plan.md` + URL phiên chat để người dùng duyệt trước, **chưa sửa code**. |
| **`/neon-tranh-bien <đề bài / lỗi>`** | **Đối Thoại Song Não (`--mode dialectic`)** | Kích hoạt **Vòng Lặp Phản Biện Song Não 5 Nhịp** ở Mục 2: IDE Agent ↔ Web Architect (`4 Neon Cao`) phản biện chéo bằng code thật và compiler/test. |
| **`/neon-tiep <nội dung>`** | **Hội Thoại Nối Tiếp (`--continue`)** | Gửi phản hồi nối tiếp vào **đúng phiên chat đang dở của dự án** (tự ghim đúng Profile sở hữu URL đó). |
| **`/neon-moi <đề bài>`** | **Mở Phiên Chat Mới (`--new`)** | Mở phiên mới khi chuyển hẳn sang chủ đề khác. Mặc định bridge tự giữ Sticky Session theo thư mục dự án. |
| **`/neon-status`** | **Kiểm tra Pool & Ledger** | Chạy `node <bridge>/neon-bridge.js --status` xem trạng thái 3 Profile (`[EXT]` / `[CDP]`), Cooldown 5h và Ledger. |
| **`/neon-login [1\|2\|3]`** | **Đăng nhập Pool Profile** | Xuất lệnh mở Chrome sạch cho Profile `1..3` để đăng nhập Google Pro. |

---

## 2. GIAO THỨC ĐỐI THOẠI SONG NÃO & KIỂM CHỨNG CHÉO (5 NHỊP)

- **IDE Agent (`4 Hydrogen`):** Nắm ngữ cảnh trực tiếp, chạy `git diff`, compiler, test suite thật và kiểm chứng mọi luận điểm của Web Architect.
- **Web Architect (`4 Neon Cao`):** Suy luận sâu trên quota Gemini Web (không đốt quota 5h IDE), gọi `@Solo-Code-MCP` đọc repo thật để tìm lỗ hổng kiến trúc, edge case và phản biện độc lập.

> [!CAUTION]
> **LUẬT CHỐNG ĐỒNG THUẬN MÙ QUÁNG (MUTUAL ZERO-TRUST DIALECTIC):**
> - Cấm nghe theo một chiều từ cả hai phía. Mọi kết luận chấp nhận hay bác bỏ đều phải kèm bằng chứng thật (`file:line`, `git diff`, log compiler/test).
> - Lặp phản biện (`--continue --mode dialectic`) cho tới khi không còn phản biện nào đứng vững mới chốt thi công.

### Quy trình 5 Nhịp:
1. **Nhịp 1 — Gửi hồ sơ & bằng chứng thực địa (IDE Agent):** Gom ngữ cảnh/lỗi cần thẩm định vào `neon_prompt.txt`, gọi `neon-bridge.js --mode dialectic --model neon --thinking high --with-mcp --auto-rotate`.
2. **Nhịp 2 — Rà soát độc lập (`4 Neon Cao`):** Gọi `@Solo-Code-MCP` (`read_code_batch` tối đa 10 vùng/lần, `read_file_lines` tối đa `1000` dòng/lần, `list_symbols`, `search_code`, `git_audit`) kiểm tra toàn repo, chỉ rõ lỗ hổng/rủi ro kèm `file:line`.
3. **Nhịp 3 — Phản biện ngược (IDE Agent):** Kiểm chứng từng luận điểm trên mã nguồn & test thật; nếu phát hiện đoán nhầm/thiếu case biên, viết phản biện gửi tiếp qua `--continue --mode dialectic`. *(Lưu ý: hễ vừa sửa tệp xong mà gửi `--continue`, bắt buộc nhắc rõ trong prompt yêu cầu Neon gọi lại `@Solo-Code-MCP` đọc bản mới nhất trên đĩa, tránh đọc nhầm kết quả cũ từ lượt trước).*
4. **Nhịp 4 — Hội tụ phương án (`--continue`):** Trao đổi tiếp đến khi cả hai bên thống nhất một phương án tối giản, sạch nhất.
5. **Nhịp 5 — Thi công & Nghiệm thu:** IDE Agent sửa code, chạy full test thật và báo cáo kết quả cho người dùng.

---

## 3. CÚ PHÁP CLI CHUẨN (`neon-bridge.js`)

```powershell
# 1. Xem trạng thái Pool & Extension
node bridge/neon-bridge.js --status

# 2. Thiết lập Profile & Extension Zero-CDP (1 lần duy nhất mỗi Profile)
node bridge/neon-bridge.js --login 1
node bridge/neon-bridge.js --install-extension 1

# 3. Đối thoại phản biện / lập kế hoạch mới
node bridge/neon-bridge.js `
  --mode dialectic --model neon --thinking high --with-mcp --auto-rotate `
  --cwd "<project-dir>" `
  --prompt-file "<prompt.txt>" `
  --output "<neon_round1.md>"

# 4. Nối tiếp phản biện vào đúng phiên chat của dự án
node bridge/neon-bridge.js `
  --continue --mode dialectic --with-mcp `
  --cwd "<project-dir>" `
  --prompt-file "<rebuttal.txt>" `
  --output "<neon_round2.md>"
```

---

## 4. KHIÊN 4 TẦNG CHỐNG HẠ CẤP NGẦM & HANDOFF THEO DỰ ÁN

1. **Tầng 1 (Pre-Send Mode Lock):** Chọn đúng model (`4 Neon` / `Carbon` / `Hydrogen`) + hover/mở `Cấp độ tư duy` $\rightarrow$ `Cao`; phát hiện tụt model sẽ ném `E_BRIDGE_203` ngay.
2. **Tầng 2 (`MAIN`-World RPC Hook):** [rpc_hook.js](../../extension/rpc_hook.js) theo dõi `window.fetch` bắt `HTTP 429` / `RESOURCE_EXHAUSTED` trên `StreamGenerate`.
3. **Tầng 3 (Post-Response Watch):** Quét banner *"Nhu cầu dùng Neon hiện đang tăng cao / Câu trả lời này được tạo bằng một mô hình khác"*, kiểm tra `modeBtn`, `footer`, và tốc độ sinh bất thường (`< 3.5s`).
4. **Tầng 4 (Pool Failover & Per-Project Handoff):** Tự động chuyển Profile kế tiếp kèm `<NEON_SYSTEM_HANDOFF>` (lưu riêng theo từng dự án: giữ nguyên tới `12,000` ký tự cho 2 lượt gần nhất + `state_ledger` riêng của dự án + chỉ dẫn gọi lại `@Solo-Code-MCP`).

---

## 5. LƯU Ý GIỚI HẠN TOOL-CALL TRÊN GEMINI WEB

- **Ngân sách gọi tool mỗi lượt:** Gemini Web chỉ cho phép khoảng `15–25` bước gọi tool trong một lượt trả lời. Nếu prompt bắt đọc lan man quá nhiều tệp rời rạc, lượt trả lời cuối có thể chạm trần (`0 tool calls remaining`) và rơi về câu fallback.
- **Cách dùng tối ưu:**
  - Khi bật `--with-mcp`, không tự viết `@Solo-Code-MCP[...]` hay `@Solo-Code-MCP\n...` dính liền ở đầu prompt; luôn để khoảng trắng sau `@Solo-Code-MCP ` (extension tự động chuẩn hóa và tách khoảng trắng khi dán chip).
  - Nếu connector `Solo-Code-MCP` đã nạp **`read_code_batch`**, ưu tiên gom tối đa `10` vùng (`1000` dòng/vùng, tổng `160 KB`) vào 1–2 lần gọi.
  - Nếu chưa làm mới connector (chỉ có `read_file_lines`), hãy ghim sẵn danh sách `3–8` vùng `file:start-end` trong prompt và dặn rõ chỉ gọi tối đa `8–10` tool calls/lượt; khi cần kiểm toán thêm vùng khác thì nối tiếp bằng `--continue`.
  - Nếu một URL chat cũ đã rơi vào trạng thái `tool = 0`, hãy dùng `--new` để mở phiên chat mới thay vì `--continue` vào chính URL đó.
