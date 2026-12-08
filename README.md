# Meeting Live Translation

Chrome Extension (Manifest V3) hiển thị **phụ đề song ngữ trực tiếp, ổn định** trên **Google Meet** (Tiếng Trung kèm Pinyin căn giữa cụm từ, Tiếng Anh, Nhật, Hàn, Việt, Pháp, Đức, Tây Ban Nha, Thái...), hỗ trợ cửa sổ nổi **Picture-in-Picture** khi chuyển tab và gửi 1 chạm vào **Google NotebookLM**.

---

## ✨ Điểm nổi bật

1. **Khung phụ đề nổi ổn định (Zero-Shift Live Overlay & PiP):**
   - Bố cục song ngữ theo từng đoạn ổn định: nguyên văn + Pinyin ở trên, bản dịch ở dưới — chữ gốc không bao giờ bị nhảy dòng khi bản dịch cập nhật.
   - Tự động ẩn phụ đề gốc rối mắt của Meet (và tự khôi phục ngay nếu bạn ẩn khung nổi bằng phím tắt).
   - Kéo thả, đổi kích thước 4 cạnh (tự giữ trọn trong khung hình & nhớ vị trí cho lần họp sau), có nút **`↓ Mới nhất`** khi cuộn lên đọc lại và nút **`⧉ Tách cửa sổ`** (Always-on-top Document PiP).
2. **Dịch tức thì + Tinh chỉnh ngữ cảnh AI 3 tầng (Gemma 4 31B ⇄ Gemini 3.1 Flash Lite):**
   - Hiện ngay bản nháp **Google Translate** (~100ms, không chờ `...`), sau đó tự động tinh chỉnh mượt bằng **Gemma 4 31B** (`30 RPM`, `14.4K lượt/ngày`) và tự động chuyển dự phòng sang **Gemini 3.1 Flash Lite** (`250K TPM`) nếu chạm giới hạn tốc độ.
3. **Side Panel tối ưu cho việc đọc sâu & quản lý nhiều phiên họp:**
   - Mở thẳng vào tab **Phụ đề**, tự động gộp các câu liên tiếp của cùng người nói thành đoạn văn dài dễ đọc, giữ nguyên vị trí cuộn & focus bàn phím.
   - Tự đánh tên phiên họp theo ngày giờ & thứ tự tăng dần (`YYYY-MM-DD HH:mm #1`, `#2`...) và cho phép **Đổi tên** từng phiên họp.
4. **Xuất `.txt` & Gửi 1 chạm sang NotebookLM mặc định:**
   - Hỗ trợ hướng dẫn gắn **Notebook mặc định** ngay lần đầu sử dụng, tuỳ chọn bật/tắt Pinyin và bản dịch, tự động nạp nguồn và tự đóng hộp thông báo sau vài giây khi hoàn tất (kèm sao chép dự phòng vào Clipboard nếu mạng gián đoạn).

5. **Tra từ và cụm tiếng Trung trong extension:** Bấm vào chữ Hán trong khung Meet, PiP hoặc Side Panel để mở cụm dài nhất gồm tối đa 3 từ liền nhau có trong từ điển và chứa từ bạn bấm. Dùng các nút trong popup để tra riêng từ đã bấm hoặc chọn cụm khác. Nghĩa được đánh số và nhóm theo Pinyin. Một số mục có nhãn từ loại và ví dụ tiếng Việt.
   - Tra mục từ offline với CC-CEDICT và phần nghĩa tiếng Việt có sẵn. Nếu mục chỉ có nghĩa tiếng Anh, bấm **Dịch các nghĩa sang tiếng Việt** khi có mạng. Từ hoặc cụm không có mục từ sẽ hiện bản dịch Google nếu dịch được. [Nguồn dữ liệu](public/dictionary/SOURCES.md)
   - Trong **Cài đặt → Tra nghĩa tiếng Trung**, chọn **Bấm**, **Di chuột** hoặc **Tắt**.

---

## ⌨️ Phím tắt nhanh trên Google Meet (Windows / Linux & MacBook)

- **Ẩn / Hiện khung phụ đề:** `Alt + S` (hoặc `Ctrl + Shift + S` trên MacBook)
- **Tách / Đóng cửa sổ nổi PiP:** `Alt + W` (hoặc `Ctrl + Shift + W` trên MacBook)
- **Bật / Tắt phụ đề gốc Meet:** phím `C` (hoặc bấm trực tiếp nút bật phụ đề trên khung nổi / Side Panel)

---

## 🚀 Cài đặt nhanh (30 giây)

1. Mở `chrome://extensions` trên Chrome / Edge / Arc / Brave.
2. Bật **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
3. Bấm **Load unpacked (Tải tiện ích đã giải nén)** và chọn thư mục `dist/` của dự án (hoặc giải nén file trong `release/`).

---

## 🛠 Phát triển & Đóng gói Release

```bash
npm install
npm run typecheck
npm test
npm run build
```
Sau khi chạy `npm run build`, bản đóng gói sẵn sàng đưa lên Chrome Web Store nằm tại `dist/` và `release/meeting-live-translation-v<version>.zip`.
