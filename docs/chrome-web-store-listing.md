# Chrome Web Store Listing & Submission Kit (`v2.2.0`)

Copy and paste each field below into the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).

---

## 1. Upload Package
- **ZIP file:** `release/meeting-live-translation-v2.2.0.zip` (built via `npm run check:full`)
- **Version:** `2.2.0`
- **Category:** `Productivity` (or `Education`)
- **Language:** Default `Vietnamese (vi)`, localized `English (en)` & `Traditional Chinese (zh_TW)`

---

## 2. Store Listing

### Short Description (`extDesc`, hard limit ≤ 132 chars)
- **vi (118 chars):** `Phụ đề song ngữ Meet, Teams, Zoom, YouTube kèm từ điển Trung–Việt offline, Pinyin/Hán Việt Reading Mode và dịch trang.`
- **en (120 chars):** `Bilingual live captions for Meet, Teams, Zoom & YouTube, plus offline Chinese lookup, Pinyin Reading Mode & translation.`
- **zh_TW (52 chars):** `Meet、Teams、Zoom 與 YouTube 即時雙語字幕，搭配離線中越詞典、拼音閱讀模式與網頁翻譯。`

### Full Description (English)
```
Meeting Live Translation gives you real-time bilingual subtitles and an offline-first Chinese–Vietnamese learning toolkit right inside Chrome.

KEY FEATURES
• Live Bilingual Captions: Capture and translate live captions on Google Meet, Microsoft Teams Web, Zoom Web Client, and YouTube with aligned Pinyin, Hán Việt, and optional inline word glosses.
• Floating Overlay & Picture-in-Picture: Drag, resize, pin, and pop out captions into Document Picture-in-Picture so subtitles stay visible while presenting or switching windows.
• Offline Chinese–Vietnamese Dictionary: Instant hover lookup (Alt/Option + hover), selection lookup, stroke/radical character breakdowns, attested examples, and sense-linked synonyms powered by a bundled offline dataset (no server required).
• Per-Site Reading Mode (Opt-In Permissions): Choose only the websites you want via optional host permissions (click "+ This site" or "All websites" in the Side Panel) to annotate Chinese text with reversible Pinyin and Hán Việt ruby readings without breaking links or page handlers.
• Local-First Page Translation: Uses Chrome's built-in on-device Translator by default, with optional user-consented AI First / Local First / Google First modes (using your own Gemini API key) and structured study notes on short passages.
• Personal Vocabulary & NotebookLM Export: Save words to local IndexedDB, import/export JSON or CSV, and export meeting transcripts to .txt or Google NotebookLM in one click.

PRIVACY FIRST
• Zero proprietary backend servers, zero telemetry, zero ads.
• No all-sites host warning on install — grant web-reading access only to sites you choose.
• Per-site Blacklist and Local Only controls keep sensitive sites completely offline.
```

### Full Description (Vietnamese)
```
Meeting Live Translation kết hợp phụ đề song ngữ thời gian thực với bộ công cụ học & tra từ tiếng Trung–Việt ưu tiên ngoại tuyến ngay trên Chrome.

TÍNH NĂNG CHÍNH
• Phụ đề song ngữ trực tiếp: Hỗ trợ Google Meet, Microsoft Teams Web, Zoom Web Client và YouTube với Pinyin căn chỉnh theo từ, âm Hán Việt và nghĩa ngắn dưới từ khó.
• Cửa sổ nổi & Picture-in-Picture: Kéo thả, đổi kích thước, tách cửa sổ Document PiP luôn nổi khi chia sẻ màn hình hoặc đổi tab.
• Từ điển Trung–Việt ngoại tuyến: Tra từ tức thì (giữ Alt/Option + trỏ chuột hoặc bôi đen), xem âm Hán Việt, phân tích từng chữ (bộ thủ, nét), câu ví dụ và từ đồng nghĩa hoàn toàn offline.
• Chế độ đọc theo từng trang (tùy chọn quyền): Chỉ xin quyền đọc web trên các trang bạn chủ động bấm cho phép ("+ Trang này" hoặc "Tất cả trang web" trong Side Panel). Gắn Pinyin/Hán Việt dạng ruby có thể hoàn nguyên DOM nguyên vẹn.
• Dịch trang ưu tiên cục bộ: Mặc định dùng Chrome Translator ngay trên thiết bị, hỗ trợ tùy chọn đồng ý trực tuyến (AI First / Local First / Google First với Gemini API key riêng) kèm ghi chú từ vựng & hàm ý cho đoạn ngắn.
• Sổ từ vựng & xuất NotebookLM: Lưu từ vựng cục bộ trong IndexedDB, xuất/nhập JSON/CSV và xuất biên bản cuộc họp sang .txt hoặc Google NotebookLM.

QUYỀN RIÊNG TƯ
• Không có máy chủ backend riêng, không telemetry, không quảng cáo.
• Không hiện cảnh báo truy cập mọi trang web lúc cài đặt.
• Hỗ trợ danh sách Chặn trang (Site Blacklist) và Chỉ trên thiết bị (Local Only) theo từng tên miền.
```

---

## 3. Privacy Practices Tab (Copy-Paste)

### Single Purpose Description
```
Provide real-time bilingual live captioning on supported video/meeting platforms (Google Meet, Microsoft Teams Web, Zoom Web Client, YouTube) and an offline-first Chinese–Vietnamese reading, dictionary lookup, and translation toolkit inside Chrome.
```

### Permission Justifications
| Permission | Copy-paste justification |
| --- | --- |
| `storage` | Stores user preferences, per-site Reading Mode / Site Blacklist / Local Only settings, recent Live Sessions, and temporary handoff payloads for NotebookLM and dictionary details locally in `chrome.storage.local`. |
| `sidePanel` | Displays the persistent five-tab Side Panel workspace (Live Captions, Dictionary, Translate, Vocabulary, Settings) and the Current Site permission/reading bar. |
| `clipboardWrite` | Copies formatted meeting transcripts or translated text to the clipboard only when the user clicks Copy or Send to Google NotebookLM. |
| `tabs` | Reads the active tab hostname for the Current Site bar (Reading Mode, Blacklist, and optional host permission prompts) and communicates with active Meet, Teams, Zoom, YouTube, or NotebookLM tabs on user action. |
| `offscreen` | Hosts Chrome's built-in on-device `Translator` API in an extension document context when the Side Panel is closed. |
| `scripting` | Dynamically registers and injects `content-web.js` strictly on websites for which the user explicitly grants optional host permissions (per-site or all-sites). |
| `host_permissions` | Scoped strictly to supported caption platforms (Google Meet, Microsoft Teams Web, Zoom Web Client, YouTube), optional Google NotebookLM export, and user-authorized translation/AI/STT endpoints (`generativelanguage.googleapis.com`, `translate.googleapis.com`, `clients5.google.com`, `api.groq.com`). |
| `optional_host_permissions` (`http://*/*`, `https://*/*`) | Not granted at install time. Requested only when the user clicks "+ This site" or "All websites" in the Side Panel to enable Hover Lookup, Selection Lookup, and reversible Reading Mode on chosen HTTP(S) pages. |

### Data Usage Disclosures
- **Check:** `Website content` (only text captured during Live Captions or explicitly submitted for remote translation/AI/NotebookLM export; offline dictionary lookup and Reading Mode never transmit page content).
- **Check all 3 Limited Use certifications:**
  - Data is **not** sold to third parties.
  - Data is **not** used or transferred for purposes unrelated to the item's core functionality.
  - Data is **not** used or transferred to determine creditworthiness or for lending purposes.
- **Remote code:** `No, I am not using remote code` (all JS, dictionaries, and OpenCC/Pinyin logic are bundled locally inside the ZIP).
- **Privacy Policy URL:** Push `PRIVACY_POLICY.md` to GitHub and paste the public HTTPS link:
  `https://github.com/ngocdung211/meeting-live-translation/blob/main/PRIVACY_POLICY.md` (or your GitHub Pages URL).

---

## 4. Pre-Submit Visual Asset Checklist
- [x] Extension icon `128×128` PNG (`public/icons/icon128.png`)
- [ ] **Screenshots:** 1–5 PNG/JPEG images, **exact `1280×800`** (or `640×400`), no alpha transparency
- [ ] **Small promo tile (optional but recommended):** `440×280` PNG/JPEG
- [ ] Publish first as **Unlisted** (optional sanity test on a clean Chrome profile), then switch to **Public**.
