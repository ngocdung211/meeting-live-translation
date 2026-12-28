# Meeting Live Translation

[Bản thử 2.1.0 và danh sách nghiệm thu trên Chrome](docs/acceptance-v2.md)

Chrome Extension (Manifest V3) hiển thị **phụ đề song ngữ trực tiếp, ổn định** trên **Google Meet** và **YouTube** (Tiếng Trung kèm Pinyin căn giữa cụm từ, Tiếng Anh, Nhật, Hàn, Việt, Pháp, Đức, Tây Ban Nha, Thái...), hỗ trợ cửa sổ nổi **Picture-in-Picture**, xuất sang **Google NotebookLM**, và tích hợp bộ công cụ **đọc & học tiếng Trung – Việt ngoại tuyến (offline-first)** trên mọi trang web HTTP(S).

---

## ✨ Điểm nổi bật

1. **Khung phụ đề nổi ổn định (Zero-Shift Live Overlay & PiP) trên Google Meet & YouTube:**
   - Bố cục song ngữ theo từng đoạn ổn định: nguyên văn + Pinyin / Hán Việt ở trên, bản dịch ở dưới — chữ gốc không bao giờ bị nhảy dòng khi bản dịch cập nhật.
   - Hỗ trợ **phụ đề YouTube ngay trong trình phát** (theo dõi CC và quảng cáo, tự trả lại phụ đề gốc khi tắt lớp dịch).
   - Tự động ẩn phụ đề gốc rối mắt của Meet (và tự khôi phục ngay nếu bạn ẩn khung nổi bằng phím tắt).
   - Kéo thả, đổi kích thước 4 cạnh (tự giữ trọn trong khung hình & nhớ vị trí cho lần họp sau), có nút **`↓ Mới nhất`** khi cuộn lên đọc lại và nút **`⧉ Tách cửa sổ`** (Always-on-top Document PiP).
2. **Dịch phụ đề theo lựa chọn của bạn**
   - Mặc định chỉ hiện phụ đề gốc. Trong Cài đặt, bạn có thể cho phép Google Dịch dịch phụ đề mới. Khi dịch vụ Duno đã được cấu hình, Gemini Flash Lite có thể tinh chỉnh bản dịch. Bạn không cần nhập khóa. Chỉ dùng nội dung công khai.
3. **Đọc & Tra từ tiếng Trung trên web (Offline-First):**
   - **Hover Lookup (`Alt` / `Option` + di chuột):** Giữ phím `Alt`/`Option` và trỏ vào chữ Hán trên trang web để mở **Lookup Popup** cho cụm từ dài nhất khớp từ điển tại vị trí con trỏ (di chuột bình thường không làm phiền việc đọc).
   - **Dịch câu bằng AI ưu tiên (`Option + Shift` / `Alt + Shift` + di chuột):** Nhấn giữ tổ hợp phím khi trỏ vào câu tiếng Trung để mở thẻ dịch ưu tiên AI theo quyền đã cấp.
   - **Selection Lookup & Page Translation:** Bôi đen chữ Hán để hiện nút kích hoạt tra từ hoặc dịch đoạn văn tối đa 5.000 ký tự. Chọn Local Only để chỉ dịch trên thiết bị. Khi cho phép dịch trực tuyến, AI First, Local First và Google First có thể gửi đoạn văn tới Duno (Gemini) và Google Translate theo [thứ tự đã chọn](docs/adr/0004-page-translation-provider-choice.md).
   - **Reading Mode (`Off` / `Pinyin` / `Hán Việt` / cả hai):** Gắn phiên âm ruby theo từng trang web, dùng chung tùy chọn cỡ chữ/màu/ngưỡng từ quen (**Shared Reading Preferences**), hoàn nguyên nguyên vẹn DOM khi tắt và tự động bỏ qua vùng nhập liệu, khối code hoặc các trang trong **Site Blacklist**.
   - **Từ điển hợp nhất, Từ vựng cá nhân & Lịch sử dịch:** Tra offline CC-CEDICT + CVDICT + Wiktionary Việt + Unicode Unihan (bộ thủ, số nét, âm Hán Việt phân biệt rõ với nghĩa tiếng Việt) + ví dụ Tatoeba & từ đồng nghĩa COW; lưu sổ từ vựng trong `IndexedDB` và xuất/nhập JSON, CSV; lưu **Translation History** cục bộ (tối đa 500 mục, không lưu URL). [Nguồn dữ liệu](public/dictionary/SOURCES.md)
4. **Side Panel 5 tab & Cài đặt đầy đủ:**
   - Thanh **Current Site** điều khiển nhanh **Reading Mode** và **Site Blacklist** theo tên miền.
   - 5 tab cấp cao: **Phụ đề** (Live Captions & NotebookLM), **Từ điển**, **Dịch** (kèm **Lịch sử dịch**), **Từ vựng** (kèm **Từ đã biết**), và **Cài đặt**.
   - Trong **Cài đặt**: xem trước trực tiếp theo từng nơi đọc (Web, Thẻ dịch, Bảng dịch, YouTube, Meet), tìm kiếm cài đặt, bật/tắt độc lập Hover Lookup, Selection Lookup, Reading Mode/Web Learning, giọng đọc `zh-TW`/`zh-CN`, giọng & tốc độ phát âm, chế độ dịch trang, quản lý quyền dịch trực tuyến, **Site Blacklist**, bộ nhớ đệm dịch trang (tắt mặc định) và lưu URL nguồn từ vựng (tắt mặc định).
5. **Xuất `.txt` & Gửi 1 chạm sang NotebookLM mặc định:**
   - Hỗ trợ gắn **Notebook mặc định**, tuỳ chọn kèm Pinyin/bản dịch, tự động nạp nguồn vào NotebookLM.

---

## ⌨️ Phím tắt nhanh

- **Tra từ trên trang web:** Giữ `Alt` (Windows/Linux) hoặc `Option` (macOS) + di chuột vào chữ Hán
- **Dịch câu ưu tiên AI:** Giữ `Alt + Shift` (Windows/Linux) hoặc `Option + Shift` (macOS) + di chuột vào câu
- **Ẩn / Hiện khung phụ đề Meet hoặc YouTube:** `Alt + S` (hoặc `Ctrl + Shift + S` trên macOS)
- **Tách / Đóng cửa sổ nổi PiP:** `Alt + W` (hoặc `Ctrl + Shift + W` trên macOS)
- **Bật / Tắt phụ đề gốc Meet:** phím `C`

---

## 🚀 Cài đặt nhanh (30 giây)

1. Mở `chrome://extensions` trên Chrome / Edge / Arc / Brave.
2. Bật **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
3. Bấm **Load unpacked (Tải tiện ích đã giải nén)** và chọn thư mục `dist/` của dự án (hoặc giải nén file trong `release/`).

---

## 🛠 Phát triển, Kiểm thử & Đóng gói Release

```bash
npm install
npm run typecheck
npm test
npm run build
npm run build:mobile
npx playwright install chromium   # lần đầu chạy E2E
npm run test:e2e
```

Sau khi chạy `npm run build` (phiên bản `2.1.x` hiện tại), bản đóng gói sẵn sàng đưa lên Chrome Web Store nằm tại `dist/` và `release/meeting-live-translation-v<version>.zip`.
