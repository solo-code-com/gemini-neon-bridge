# Security Policy & Risk Disclosure

## 1. Mô Hình Đe Dọa (Threat Model)
Dự án này nối **Gemini Web (Cloud)** với dữ liệu trên **máy cá nhân** thông qua Custom MCP (`Model Context Protocol`) và tự động hóa trình duyệt qua Chrome Extension MV3 (`0%` CDP). Vì có đường truyền từ Internet vào máy cục bộ, bạn bắt buộc phải nắm rõ các rủi ro sau trước khi triển khai:

1. **Xác thực (đã sửa tận gốc):**
   - Mặc định server chạy **OAuth 2.1 + PKCE (S256) + DCR**: Gemini là OAuth client, server là authorization server. Mọi request tới `/mcp` không kèm Bearer token hợp lệ đều `401`. URL không còn là bí mật.
   - `redirect_uri` khi đăng ký client bị giới hạn đúng 6 mẫu `https://oauth-redirect[-sandbox|-test].googleusercontent.com/{r,a}/*`; client đăng ký redirect lạ bị trả `400 invalid_redirect_uri`. Nhờ vậy không ai tự đăng ký client rồi tự cấp token cho mình.
   - Client/token lưu tại `mcp-server/.oauth_state.json` (quyền 600, đã gitignore); mọi sự kiện ghi `audit.log`. Ai đọc được file state thì chiếm được quyền đọc máy — đừng sync thư mục này lên cloud.
   - Chế độ cũ `MCP_AUTH_MODE=path` (chỉ dựa vào `/mcp-<48_hex_token>`) vẫn còn để tương thích ngược, **không khuyến nghị**: ai biết URL là đọc được.

2. **Rủi ro lộ dữ liệu bí mật dạng văn bản thuần (Plaintext Secrets):**
   - `readonly_mcp.py` đã chặn `.env`, `.key`, `.pem`, `id_rsa`, `secrets.json`, `credentials.json`, tuy nhiên nếu bạn đặt API key hoặc thông tin nhạy cảm trực tiếp bên trong mã nguồn `.py`, `.rs`, `.ts`, `.md`, AI trên cloud vẫn có thể đọc được.
   - **Biện pháp bắt buộc:** Chỉ trỏ `ALLOWED_DIRS` vào các thư mục mã nguồn sạch, tuyệt đối không trỏ vào gốc ổ đĩa (`C:\`, `D:\`) hay thư mục chứa ví/tài liệu cá nhân.

3. **Nghiêm cấm mở tool Ghi/Xóa/Chạy lệnh (`write_file`, `run_command`) qua MCP Web:**
   - Một đoạn văn bản độc hại ẩn trong repo tải từ Internet (*Indirect Prompt Injection*) có thể đánh lừa mô hình gọi công cụ phá hỏng hoặc trích xuất dữ liệu máy nếu bạn mở quyền ghi file hoặc thực thi shell. Giữ server ở chế độ **Read-Only** tuyệt đối.

4. **Kiểm toán Extension MV3 trước khi Load Unpacked:**
   - Extension yêu cầu quyền `https://gemini.google.com/*` và `http://127.0.0.1/*`, chỉ kích hoạt logic tự động khi URL có hash `#neon_job=<32hex>&neon_nonce=<64hex>&neon_port=...`. Kênh localhost chỉ chấp nhận request có đúng **nonce 256-bit** của job đó (so sánh thời gian hằng số), job id 128-bit, và `Origin` phải là `chrome-extension://*` — trang web thường không đọc được response. Toàn bộ mã nguồn trong `extension/` được giữ nguyên dạng rõ ràng, không obfuscate để người dùng tự kiểm tra trước khi nạp vào trình duyệt.
   - `manifest.json` ghim `key` nên Extension ID luôn là `iokkhpbdmpoijbfbkhlnjcomciagfdfo`. ID cố định không thay thế nonce (mọi extension đều có thể gọi `127.0.0.1`), nhưng giúp phát hiện extension giả mạo đội lốt trong log và tránh đổi quyền khi reload.

5. **Tài khoản, ToS & Giao diện Web:**
   - Công cụ sử dụng đúng giao diện web chính chủ của Gemini (Custom App + UI trình duyệt), không dùng API lậu. Tuy nhiên Google có thể thay đổi DOM selector bất kỳ lúc nào.
   - **Cảnh báo Điều khoản Dịch vụ (ToS):** Việc tự động hóa gửi request liên tục với tần suất cao hoặc lạm dụng xoay nhiều tài khoản nhằm cày/vượt hạn mức gói web có nguy cơ vi phạm ToS của Google và dẫn đến khóa tính năng hoặc đình chỉ tài khoản. Người dùng tự chịu trách nhiệm với tần suất sử dụng; khuyến nghị chỉ dùng cho các phiên review kiến trúc bình thường hoặc chuyển sang Gemini API chính thức nếu cần chạy automation dày đặc.

6. **Nhật ký vận hành (JSONL):**
   - `runtime_data/logs/bridge-*.jsonl` chứa URL chat, profile, thời lượng job, mã lỗi. Trường có tên chứa `token/secret/password/nonce/api_key/authorization/cookie` bị che thành `***` trước khi ghi, nhưng URL chat vẫn có thể nhạy cảm — đừng đính kèm log công khai khi báo lỗi. Giới hạn dung lượng bằng `NEON_LOG_LEVEL=warn` hoặc `NEON_LOG_FILE=0`.
