# Kiểm tra trước khi phát hành

Sao chép bảng vào ghi chú của phiên bản. Ghi phiên bản, commit, Chrome, hệ điều hành và ngày kiểm tra. Mỗi cột dùng ✅ khi đạt, ❌ kèm bước tái hiện khi lỗi, ⬜ khi chưa xác nhận. Dùng dấu — nếu không áp dụng. Ghi riêng kết quả tự động và kết quả trên nền tảng thật.

Chạy `npm run check:full` trên commit dự kiến phát hành. Nạp lại `dist/` và làm mới các tab trước khi kiểm tra thực tế. Dùng hồ sơ thử nghiệm và cuộc họp có sự đồng ý của người tham gia.

| Hạng mục và điều kiện đạt | Tự động | Thực tế | Bằng chứng |
|---|---|---|---|
| Nâng cấp từ bản trước, mở lại hai lần. Giữ màu, kích thước, bộ lọc, lựa chọn CC và dữ liệu học | ⬜ | ⬜ | |
| Cài đặt ở 320, 400, 480 px, sáng/tối, VI/EN. Không tràn, dùng được bàn phím, tìm kiếm và thu gọn | ⬜ | ⬜ | |
| Pinyin trên chữ Hán, Hán Việt bên dưới. Kiểu chữ dùng chung và bật tắt độc lập trên từng giao diện | ⬜ | ⬜ | |
| YouTube thường, rạp hát, toàn màn hình. Phụ đề tránh thanh điều khiển, Option-hover tra đúng từ | ⬜ | ⬜ | |
| YouTube khi tua, đổi video, ngắt câu, quảng cáo và bật tắt CC. Câu cũ biến mất, CC gốc trở lại khi cần | ⬜ | ⬜ | |
| Meet bật CC, đổi người nói, di chuyển khung và mở lại. Vị trí độc lập với YouTube | ⬜ | ⬜ | |
| Microsoft Teams Web (`teams.microsoft.com` / `teams.live.com`) bật Live Captions thật: nhận đúng người nói, ẩn/hiện CC gốc an toàn, phiên lưu tiền tố `teams-` tách biệt và xuất NotebookLM không lẫn Meet/Zoom | ⬜ | ⬜ | |
| Zoom Web Client (`*.zoom.us/wc/*` / `app.zoom.us/wc/*`) bật Closed Captions / Live Transcription thật: nhận đúng dòng phụ đề & người nói, `Alt+S` / `Alt+W` PiP và tra từ hoạt động bình thường, phiên lưu tiền tố `zoom-` tách biệt | ⬜ | ⬜ | |
| Từ vựng và Từ đã biết còn sau khi mở lại. Bỏ đánh dấu một từ giữ nguyên các từ còn lại | ⬜ | ⬜ | |
| Userscript Threads trên Safari iOS (`docs/threads-pinyin.user.js`): bật **Keep Downloaded** trên iCloud Drive, mở `threads.com`/`threads.net` trong Safari thấy thanh nút nổi, Pinyin Phồn thể đúng (ví dụ `什麼` → `shén me`), dịch chọn/chạm bằng Google/Gemini không nhảy trang; debug qua `Mac → Safari → Develop → iPhone` Web Inspector nếu cần | ⬜ | ⬜ | |
| Bản ZIP giải nén được, manifest đúng phiên bản, nạp được trên hồ sơ sạch | ⬜ | ⬜ | |
| Kiểm tra tách biệt build: `npm run build` (`dist/` & ZIP công khai) không có `generativelanguage.googleapis.com` hay UI nhập key thủ công; `npm run build:dev` (`dist-dev/` & `-dev.zip`) giữ quy trình key thủ công cho dev | ⬜ | ⬜ | |

Ghi rõ các mục còn thiếu trước khi quyết định phát hành. Dùng [kịch bản v2](acceptance-v2.md) để kiểm tra sâu khi thay đổi dịch thuật, quyền riêng tư hoặc lưu trữ. Chỉ lưu bằng chứng đã loại bỏ khóa, dữ liệu riêng tư và nội dung cuộc họp.
