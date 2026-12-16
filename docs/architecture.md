# Kiến trúc Meeting Live Translation

## Các lớp của extension

| Lớp | Trách nhiệm |
| --- | --- |
| Thu nhận phụ đề | Content script Meet và YouTube đọc phụ đề gốc trên trang. Bộ chuẩn hóa luồng phụ đề YouTube ghép nối phụ đề cuộn ASR và tách cue SRT/VTT trước khi chuyển qua bộ xử lý phân đoạn để gộp thành các đoạn có thể dịch. [Điểm vào Meet](../src/content-meet/index.ts#L45) · [Điểm vào YouTube](../src/content-youtube/index.ts#L204) · [Bộ đọc YouTube](../src/content-youtube/dom-detector.ts#L194) · [Bộ phân đoạn](../src/shared/segmenter.ts#L184) |
| Điều phối và dữ liệu | Service worker nhận đoạn nguồn, định tuyến đa nền tảng (`meet.google.com` và `www.youtube.com`, tách phiên theo mã phòng hoặc `yt-<id>`), điều phối dịch, cập nhật phiên, rồi phát bản dịch cho các giao diện. Cài đặt và phiên được lưu trong Chrome Storage. [Xử lý đoạn](../src/background/index.ts#L186) · [Lưu cài đặt](../src/shared/storage.ts#L166) · [Lưu phiên](../src/shared/storage.ts#L215) |
| Hiển thị | Khung nổi (dùng chung cho Meet/YouTube, hỗ trợ tự gắn vào container fullscreen) và Document PiP hiển thị phụ đề trực tiếp. Side Panel đọc phiên hiện hành và phiên đã lưu, kèm cài đặt và xuất nội dung. [Khởi tạo PiP](../src/content-meet/floating-overlay.ts#L1046) · [Khởi tạo Side Panel](../src/sidepanel/index.ts#L533) |

## Luồng dịch và xuất nội dung

Google Translate cung cấp bản dịch nhanh và là chế độ mặc định. Chế độ kết hợp dùng Gemma hoặc Gemini để tinh chỉnh theo ngữ cảnh khi có API key. NotebookLM nhận nội dung của phiên mà người dùng chọn qua luồng xuất. [Cài đặt mặc định](../src/shared/types.ts#L131) · [Dịch Google](../src/background/gemini.ts#L246) · [Dịch AI](../src/background/gemini.ts#L492) · [Định dạng nguồn NotebookLM](../src/shared/exporter.ts#L116) · [Điểm vào NotebookLM](../src/content-notebooklm/index.ts#L29)

## Luồng tra từ tiếng Trung

1. Bộ phân tích dùng phân đoạn tiếng Trung, OpenCC và Pinyin để tạo token từ phụ đề gốc. Mỗi bề mặt giữ bố cục đang có, đánh dấu từ có thể tra và gắn nghĩa ngắn gọn (tối đa 1–3 từ / ~12 ký tự) bên dưới các từ khó vượt ngưỡng HSK qua luồng gộp theo lô. [Phân tích token](../src/shared/chinese-nlp.ts#L161) · [Nghĩa ngắn dưới từ](../src/shared/inline-gloss.ts#L1) · [Nguồn Meet/PiP](../src/content-meet/floating-overlay.ts#L1097) · [Nguồn Side Panel](../src/sidepanel/index.ts#L1803)
2. Mỗi bề mặt có một popup nằm ngoài luồng bố cục. **Bấm** là mặc định và **Di chuột** đợi 300 ms. Khi mở, popup gửi ứng viên chứa từ được chọn, một đến ba token Hán liền nhau ở hai phía. Ứng viên dài nhất khớp mục từ được ưu tiên. Dấu câu kết thúc việc ghép. Nút trong popup cho tra riêng từ hoặc đổi sang cụm khác. Các nhóm Pinyin có danh sách nghĩa, từ loại và ví dụ khi có. Gợi ý theo câu hiện chỉ dùng quy tắc đã kiểm tra cho một số mẫu cụ thể. [Tạo ứng viên](../src/shared/caption-lookup.ts#L118) · [Hiển thị mục từ](../src/shared/dictionary-popup.ts#L104) · [Cài đặt](../src/sidepanel/sidepanel.html#L195)
3. Worker tải chỉ mục từ điển khi tra lần đầu. Dữ liệu CC-CEDICT hỗ trợ hai dạng chữ và các cách đọc. Nghĩa tiếng Việt lấy từ các mục Wiktionary khớp được hoặc phần biên tập bổ sung. Khi chỉ có nghĩa tiếng Anh, người dùng có thể yêu cầu Google dịch các nghĩa theo từng cách đọc, hoặc worker tự gộp tra nghĩa ngắn (`LOOKUP_WORD_GLOSSES`) có cache (fallback sang nghĩa tiếng Anh CC-CEDICT khi thiếu dịch máy). Chỉ mục từ hoặc cụm thiếu dữ liệu mới dùng dịch máy từ tiếng Trung qua luồng dự phòng sẵn có. [Tra mục từ](../src/background/caption-dictionary.ts#L97) · [Nghĩa ngắn theo lô](../src/background/caption-dictionary.ts#L168) · [Dịch nghĩa theo yêu cầu](../src/background/caption-dictionary.ts#L139) · [Worker](../src/background/index.ts#L429) · [Chuẩn bị dữ liệu](../scripts/build-dictionary.py#L70) · [Nguồn và giấy phép](../public/dictionary/SOURCES.md)
4. Bản dịch cập nhật trong vùng riêng để giữ phần tử nguồn đang tra. Side Panel cũng giữ các token đầu đoạn còn nguyên khi phụ đề nối dài. Popup theo vị trí của từ, đóng khi từ biến mất và bỏ kết quả đã lỗi thời khi người dùng chuyển từ. [Cập nhật Meet/PiP](../src/content-meet/floating-overlay.ts#L1191) · [Cập nhật Side Panel](../src/sidepanel/index.ts#L1885) · [Cập nhật popup](../src/shared/caption-lookup.ts#L316)

## Bản web di động và kiểm tra

PWA có điểm vào và quy trình build riêng. Nó hỗ trợ nhận dạng Web Speech hoặc Gemini Audio và dùng chung một số mô-đun văn bản. Popup chỉ được gắn tại các điểm vào của extension. [Web Speech](../src/mobile/index.ts#L509) · [Gemini Audio](../src/mobile/index.ts#L660) · [Build PWA](../scripts/build-mobile.mjs#L24)

Các kiểm thử tự động mô phỏng Meet, PiP, Side Panel và phản hồi Google. Có kiểm thử cho chế độ kích hoạt, khớp cụm 1–3 từ, giản thể và phồn thể, nhiều cách đọc, dịch các nghĩa theo yêu cầu, chuyển từ khi yêu cầu cũ chưa về và đường dự phòng khi gặp 429. [Kiểm thử popup](../tests/caption-lookup.test.ts#L1) · [Kiểm thử Side Panel](../tests/caption-controls.test.ts#L156) · [Kiểm thử dữ liệu từ điển](../tests/caption-dictionary.test.ts#L1) · [Kiểm thử đường tra nghĩa](../tests/word-meaning.test.ts#L1)
