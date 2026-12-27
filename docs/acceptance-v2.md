# Nghiệm thu Chrome 2.1.0

**Chờ chủ dự án xác nhận.** Chưa gộp vào main hoặc phát hành. Từ thư mục dự án đã cài phụ thuộc và Chromium của Playwright, chạy `npm run check:full`. Lệnh này kiểm tra kiểu, chạy Vitest, dựng extension và PWA rồi chạy Playwright. Vào `chrome://extensions`, bật Developer mode, chọn Load unpacked và mở thư mục `dist/`. Kiểm tra số phiên bản rồi tải lại các trang thử.

## Kiểm tra trên Chrome thật

- [ ] **Nâng cấp.** Trong hồ sơ thử, nạp bản cũ với dữ liệu mẫu, sau đó thay nội dung cùng thư mục bằng bản mới và nhấn Reload. Kiểm tra ID giữ nguyên, khóa không nhân đôi, tùy chọn đọc, từ vựng và phiên cũ còn đủ. Nạp từ đường dẫn khác có thể tạo ID mới.
- [ ] **Khóa riêng.** Đặt tên, đổi thứ tự, tắt một khóa, lưu và mở lại. Thử Test và Test All khi đồng ý gửi yêu cầu có thể tính phí. Kiểm tra khóa bị che, mô hình ưu tiên, thời gian và trạng thái từng khóa. Nếu gặp 503, kiểm tra khóa vẫn được lưu. Xóa khóa thử. Chỉ báo trạng thái đã ẩn thông tin nhạy cảm.
- [ ] **Quyền riêng tư.** Tải gói tiếng Trung → Việt trong tab Dịch nếu cần. Thử Local Only toàn cục và riêng từng trang. Kiểm tra trong Network của service worker với dữ liệu mẫu rằng dịch, tra từ và phân tích không gửi văn bản ra ngoài và không thể gọi giải thích. Thử thu hồi quyền trực tuyến và chặn trang.
- [ ] **Đọc và dịch.** Trên trang tiếng Trung, giữ Option (Alt) trên 清華大學 để tra cụm từ. Giữ thêm Shift trong 500 ms trên câu “我昨天去台北買東西。今天下午要去清華大學上課，晚上再回家。” Chỉ câu thứ hai được dịch, gồm cả phần sau dấu phẩy. Thử bôi đen đoạn khác, ghim thẻ, tra từng từ, nghe, sao chép, lưu và đóng bằng Escape.
- [ ] **Bố cục.** Thu hẹp cửa sổ, thử tiếng Việt và Anh, nền sáng và tối. Đổi cỡ biểu tượng, màu, độ mờ, cách nhóm chữ và kích thước trên cả bốn giao diện. Kiểm tra Pinyin ở trên và Hán Việt ở dưới từng từ khi xuống dòng. Bật tắt từng dòng mà không dịch lại. Tắt chế độ đọc và thử lại liên kết gốc.
- [ ] **Học tập.** Đổi HSK, đánh dấu rồi bỏ đánh dấu từ đã biết ở cả hai hệ chữ. Thử tra và lưu riêng. Khi đã cho phép AI, yêu cầu giải thích “你是用雞腿換來的駕照嗎？” và kiểm tra cách diễn đạt tiếng Việt phân biệt nghĩa đen đổi đùi gà lấy bằng với lời mỉa mai người lái xe.
- [ ] **Cài đặt và lịch sử.** Tìm, thu gọn, xem trước, đặt lại giao diện, đổi và tắt phím tắt. Kiểm tra lịch sử ban đầu tắt, bật rồi dịch, tìm, sao chép, dịch lại dưới Local Only, xóa từng mục và xóa hết. Kiểm tra phiên phụ đề còn nguyên.
- [ ] **Phụ đề.** Bật CC trong cuộc Meet thử có sự đồng ý và video YouTube có phụ đề. Kiểm tra khung hiện, bản dịch cập nhật khi chuyển câu và tiếp tục hoạt động khi đổi chế độ dịch trang.

Ghi phản hồi vào [#29](https://github.com/ngocdung211/meeting-live-translation/issues/29) với mã commit, phiên bản Chrome, hệ điều hành và kết quả từng mục. Không gửi khóa, nhật ký mạng hoặc nội dung riêng tư.

## Đối chiếu 39 yêu cầu của [#11](https://github.com/ngocdung211/meeting-live-translation/issues/11)

Tên ngắn tương ứng với tệp [tests](../tests/) có đuôi `.test.ts`. E2E chạy [extension đã dựng](../e2e/extension.e2e.ts) trên trang mô phỏng. Các bước thủ công ở trên bổ sung cho kiểm thử tự động.

| Số | Hành vi | Bằng chứng và bước đối chiếu |
| --- | --- | --- |
| 1 | Nâng cấp | settings-panel và bước nâng cấp |
| 2–5 | Quản lý, lưu, thử khóa và giới hạn mô hình | settings-panel và bước khóa riêng |
| 6–7 | 429, 503, thời hạn và hủy | page-translation-gemini, page-translation-background |
| 8 | Cách ly khóa | background-site-dictionary, settings-panel, page-translation-gemini |
| 9–11 | Chế độ, đồng ý, giới hạn theo trang | page-translation-background, sidepanel-translate và bước quyền riêng tư |
| 12 | Tiến trình và nhà cung cấp | web-page-translation, page-translation-background |
| 13 | Sắc thái tiếng Việt | [Lời nhắc AI](../src/background/gemini.ts) và bước học tập |
| 14–15 | Cụm dài nhất, tô sáng và tra chữ | caption-dictionary, caret-hit-test, lookup-popup |
| 16–19 | Câu, vùng chọn, biểu tượng và hủy | E2E, web-learning, web-page-translation |
| 20–22 | Căn dòng, bật tắt và phát âm theo cụm | E2E, chinese-nlp, settings-panel |
| 23–24 | Tra từ và thao tác trên thẻ | web-page-translation, speech và bước đọc và dịch |
| 25–26 | Phân tích và giải thích | E2E, page-translation-background và bước học tập |
| 27–30 | Khôi phục trang, HSK và từ đã biết | E2E, reading-mode, background-vocabulary và bước học tập |
| 31–33 | Tùy chỉnh từng giao diện, màu và chủ đề | settings-panel, E2E và bước bố cục |
| 34–35 | Tìm cài đặt, đặt lại và phím tắt | settings-panel, E2E và bước cài đặt |
| 36–37 | Lịch sử, URL và mục thứ 501 | page-translation-background, sidepanel-translate |
| 38 | Kích hoạt và phục hồi phụ đề | E2E, youtube-caption, translation-recovery và bước phụ đề |
| 39 | Bản dựng và nghiệm thu | [check:full](../package.json) và xác nhận của chủ dự án |
