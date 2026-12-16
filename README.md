# Meeting Live Translation

[Bản thử 2.0.0 và danh sách nghiệm thu trên Chrome](docs/acceptance-v2.md)

Chrome Extension (Manifest V3) hiển thị **phụ đề song ngữ trực tiếp, ổn định** trên **Google Meet** (Tiếng Trung kèm Pinyin căn giữa cụm từ, Tiếng Anh, Nhật, Hàn, Việt, Pháp, Đức, Tây Ban Nha, Thái...), hỗ trợ cửa sổ nổi **Picture-in-Picture**, xuất sang **Google NotebookLM**, và tích hợp bộ công cụ **đọc & học tiếng Trung – Việt ngoại tuyến (offline-first)** trên mọi trang web HTTP(S).

---

## ✨ Điểm nổi bật

1. **Khung phụ đề nổi ổn định (Zero-Shift Live Overlay & PiP):**
   - Bố cục song ngữ theo từng đoạn ổn định: nguyên văn + Pinyin ở trên, bản dịch ở dưới — chữ gốc không bao giờ bị nhảy dòng khi bản dịch cập nhật.
   - Tự động ẩn phụ đề gốc rối mắt của Meet (và tự khôi phục ngay nếu bạn ẩn khung nổi bằng phím tắt).
   - Kéo thả, đổi kích thước 4 cạnh (tự giữ trọn trong khung hình & nhớ vị trí cho lần họp sau), có nút **`↓ Mới nhất`** khi cuộn lên đọc lại và nút **`⧉ Tách cửa sổ`** (Always-on-top Document PiP).
2. **Dịch tức thì + Tinh chỉnh ngữ cảnh AI 3 tầng (Gemma 4 31B ⇄ Gemini 3.1 Flash Lite):**
   - Hiện ngay bản nháp **Google Translate** (~100ms), sau đó tự động tinh chỉnh mượt bằng **Gemma 4 31B** và tự động chuyển dự phòng sang **Gemini 3.1 Flash Lite** nếu chạm giới hạn tốc độ.
3. **Đọc & Tra từ tiếng Trung trên web (Offline-First):**
   - **Hover Lookup (`Alt` / `Option` + di chuột):** Giữ phím `Alt`/`Option` và trỏ vào chữ Hán trên trang web để mở **Lookup Popup** cho cụm từ dài nhất khớp từ điển tại vị trí con trỏ (di chuột bình thường không làm phiền việc đọc).
   - **Selection Lookup & Page Translation:** Bôi đen chữ Hán để hiện nút kích hoạt tra từ hoặc dịch đoạn văn tối đa 5.000 ký tự. Chọn Local Only để chỉ dịch trên thiết bị. Khi cho phép dịch trực tuyến, AI First, Local First và Google First có thể gửi đoạn văn tới Gemini/Gemma và Google Translate theo [thứ tự đã chọn](docs/adr/0004-page-translation-provider-choice.md).
   - **Reading Mode (`Off` / `Pinyin` / `Hán Việt` / cả hai):** Gắn phiên âm ruby theo từng trang web, hoàn nguyên nguyên vẹn DOM khi tắt và tự động bỏ qua vùng nhập liệu, khối code hoặc các trang trong **Site Blacklist**.
   - **Từ điển hợp nhất & Từ vựng cá nhân:** Tra offline CC-CEDICT + CVDICT + Wiktionary Việt + Unicode Unihan (bộ thủ, số nét, âm Hán Việt phân biệt rõ với nghĩa tiếng Việt) + ví dụ Tatoeba & từ đồng nghĩa COW; lưu sổ từ vựng trong `IndexedDB` và xuất/nhập JSON, CSV. [Nguồn dữ liệu](public/dictionary/SOURCES.md)
4. **Side Panel 4 tab & Cài đặt đầy đủ:**
   - Thanh **Current Site** điều khiển nhanh **Reading Mode** và **Site Blacklist** theo tên miền.
   - 4 tab cấp cao: **Phụ đề trực tiếp** (kèm Cài đặt & NotebookLM), **Từ điển**, **Dịch trang**, và **Từ vựng**.
   - Trong **Cài đặt**: bật/tắt độc lập Hover Lookup, Selection Lookup, Reading Mode/Web Learning, giọng đọc `zh-TW`/`zh-CN`, giọng & tốc độ phát âm, chế độ dịch trang, quản lý **Site Blacklist**, bộ nhớ đệm dịch trang (tắt mặc định) và lưu URL nguồn từ vựng (tắt mặc định).
5. **Xuất `.txt` & Gửi 1 chạm sang NotebookLM mặc định:**
   - Hỗ trợ gắn **Notebook mặc định**, tuỳ chọn kèm Pinyin/bản dịch, tự động nạp nguồn vào NotebookLM.

---

## ⌨️ Phím tắt nhanh

- **Tra từ trên trang web:** Giữ `Alt` (Windows/Linux) hoặc `Option` (macOS) + di chuột vào chữ Hán
- **Ẩn / Hiện khung phụ đề Meet:** `Alt + S` (hoặc `Ctrl + Shift + S` trên macOS)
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

Sau khi chạy `npm run build`, bản đóng gói sẵn sàng đưa lên Chrome Web Store nằm tại `dist/` và `release/meeting-live-translation-v<version>.zip`.
