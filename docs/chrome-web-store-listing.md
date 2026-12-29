# Chrome Web Store Listing & Submission Kit (`v2.3.0`)

Copy and paste each field below into the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).

---

## 1. Upload Package
- **Extension Name (`extName`, hard limit ≤ 45 chars):** `Chinese Learning & Meeting Translator – Duno` (44 chars)
- **ZIP file:** `release/meeting-live-translation-v2.2.0.zip` (built via `npm run check:full`)
- **Category:** `Productivity` (or `Education`)
- **Language:** Default `English (en)`, localized `Vietnamese (vi)`, `Traditional Chinese (zh_TW)` & `Simplified Chinese (zh_CN)`

---

## 2. Store Listing

### Short Description (`extDesc`, hard limit ≤ 132 chars)
- **en (120 chars):** `Bilingual live captions for Meet, Teams, Zoom & YouTube, plus offline Chinese lookup, Pinyin Reading Mode & translation.`
- **vi (118 chars):** `Phụ đề song ngữ Meet, Teams, Zoom, YouTube kèm từ điển Trung–Việt offline, Pinyin/Hán Việt Reading Mode và dịch trang.`
- **zh_TW (52 chars):** `Meet、Teams、Zoom 與 YouTube 即時雙語字幕，搭配離線中文詞典、拼音閱讀模式與多語網頁翻譯。`
- **zh_CN (52 chars):** `Meet、Teams、Zoom 与 YouTube 实时双语字幕，搭配离线中文词典、拼音阅读模式与多语网页翻译。`

### Full Description (English)
```
Chinese Learning & Meeting Translator – Duno combines real-time bilingual live captions with an offline-first Chinese reading, dictionary lookup, and Gemini Translate study toolkit right inside Chrome.

KEY FEATURES
• Interactive 5-Step Onboarding Guide: Launches once on fresh install with a hands-on playground (Pinyin toggle, floating selection icon, live Alt / Shift shortcut strip, Gemini Translate study card, and real Vocabulary saving).
• Live Bilingual Captions & PiP: Capture and translate live captions on Google Meet, Microsoft Teams Web, Zoom Web Client, and YouTube with aligned Pinyin, optional Hán Việt, inline word glosses, and an always-on-top Document Picture-in-Picture window.
• Offline Dictionary & Per-Site Reading Mode: Instant hover lookup (Alt/Option + hover), selection lookup, stroke/radical character breakdowns, and reversible Pinyin / Hán Việt ruby readings on websites you explicitly allow via optional host permissions — with clean single-line Chinese clipboard copy.
• Gemini Translate with Study Notes: Unified Online Translation Consent enables Gemini Translate (with Google Translate, Local First, and Local Only options right from the Translation Card dropdown) plus inline key vocabulary and implied-meaning notes on short passages.
• Personal Vocabulary, Quizlet / Anki & Silent NotebookLM Export: Save words with clean sentence context (zero leaked social-media buttons), copy 2-column TSV flashcards for Quizlet/Anki, send meeting transcripts or dedicated Vocabulary sheets silently to Google NotebookLM with live Side Panel status, and back up anytime via collapsible JSON/CSV export/import.

STREAMLINED 4-TAB SIDE PANEL
• Live Captions (with NotebookLM export), Translate, Vocabulary, and Settings — plus the Current Site bar for per-site Reading Mode, Site Blacklist, and quick access to the 5-step guide.

PRIVACY FIRST
• No all-sites host warning on install — grant web-reading access only to sites you choose.
• Unified opt-in consent before any text is sent remotely; per-site Blacklist and Local Only controls keep sensitive sites completely offline.
• IndexedDB translation caching is enabled by default to avoid redundant requests and can be cleared anytime from Settings.
```

### Full Description (Vietnamese)
```
Chinese Learning & Meeting Translator – Duno kết hợp phụ đề song ngữ thời gian thực với bộ công cụ học & tra từ tiếng Trung, Reading Mode và Gemini Translate ngay trong Chrome.

TÍNH NĂNG CHÍNH
• Hướng dẫn tương tác 5 bước: Tự mở một lần khi cài mới với khu vực thực hành trực tiếp (bật/tắt Pinyin, icon nổi khi bôi đen, phím tắt Alt / Shift sáng theo thao tác thật, thẻ Gemini Translate và lưu từ vựng thật).
• Phụ đề song ngữ trực tiếp & PiP: Hỗ trợ Google Meet, Microsoft Teams Web, Zoom Web Client và YouTube kèm Pinyin căn chỉnh theo từ, Hán Việt tùy chọn, nghĩa ngắn dưới từ khó và cửa sổ nổi Document Picture-in-Picture.
• Từ điển offline & Chế độ đọc (opt-in quyền): Tra từ tức thì (Alt/Option + rê chuột hoặc bôi đen) hoàn toàn offline, gắn Pinyin/Hán Việt dạng ruby có thể hoàn nguyên DOM trên các trang bạn chủ động cấp quyền, và sao chép chữ Hán sạch 1 dòng không lẫn Pinyin hay xuống dòng ảo.
• Gemini Translate kèm ghi chú học tập: Đồng ý trực tuyến hợp nhất một chạm cho phép dùng Gemini Translate (kèm menu đổi nhanh Google Translate, Local First, Local Only ngay trên thẻ dịch) cùng từ vựng nổi bật và hàm ý (slang/sắc thái) cho đoạn ngắn.
• Sổ từ vựng, Quizlet / Anki & xuất NotebookLM im lặng: Lưu từ với câu ngữ cảnh sạch (không lẫn nút mạng xã hội), copy TSV 2 cột cho Quizlet/Anki, gửi biên bản họp hoặc sổ từ vựng im lặng sang Google NotebookLM (báo trạng thái trực tiếp trong Side Panel) và sao lưu JSON/CSV thu gọn.

SIDE PANEL 4 TAB GỌN GÀNG
• Phụ đề trực tiếp (kèm NotebookLM), Dịch trang, Từ vựng và Cài đặt — cùng thanh Trang hiện tại để bật Reading Mode, Chặn trang và mở lại hướng dẫn 5 bước.

QUYỀN RIÊNG TƯ
• Không hiện cảnh báo truy cập mọi trang web lúc cài đặt — chỉ xin quyền đọc web trên trang bạn chọn.
• Cần sự đồng ý hợp nhất rõ ràng trước khi gửi văn bản ra ngoài; hỗ trợ Site Blacklist và Local Only theo từng tên miền.
• Bộ nhớ đệm dịch trang (IndexedDB) bật mặc định để tiết kiệm lượt dịch và có thể xoá bất cứ lúc nào trong Cài đặt.
```

---

## 3. Privacy Practices Tab (Copy-Paste)

### Single Purpose Description
```
Provide real-time bilingual live captioning on supported video/meeting platforms (Google Meet, Microsoft Teams Web, Zoom Web Client, YouTube) and an offline-first Chinese reading, dictionary lookup, vocabulary study, and translation toolkit inside Chrome.
```

### Permission Justifications
| Permission | Copy-paste justification |
| --- | --- |
| `storage` | Stores user preferences, per-site Reading Mode / Site Blacklist / Local Only settings, unified consent flags, recent Live Sessions, `NotebookExportStatus`, and temporary NotebookLM handoff payloads locally in `chrome.storage.local`. |
| `sidePanel` | Displays the persistent four-tab Side Panel workspace (Live Captions, Translate, Vocabulary, Settings), the Current Site permission/reading bar, and the one-tap Gemini Translate consent banner until approved. |
| `clipboardWrite` | Copies formatted meeting transcripts, translated text, Quizlet/Anki 2-column TSV flashcards, or NotebookLM export payloads when the user clicks Copy or Send to Google NotebookLM. |
| `tabs` | Reads the active tab hostname for the Current Site bar (Reading Mode, Blacklist, and optional host permission prompts), opens the 5-step interactive guide (`guide.html`) once on fresh install, and communicates with active Meet, Teams, Zoom, YouTube, or NotebookLM tabs on user action. |
| `offscreen` | Hosts Chrome's built-in on-device `Translator` API in an extension document context when the Side Panel is closed. |
| `scripting` | Dynamically registers and injects `content-web.js` strictly on websites for which the user explicitly grants optional host permissions (per-site or all-sites). |
| `host_permissions` | Scoped strictly to supported caption platforms (Google Meet, Microsoft Teams Web, Zoom Web Client, YouTube), optional silent Google NotebookLM export (`notebook.google.com`, `notebooklm.google.com`), Google Translate endpoints (`translate.googleapis.com`, `clients5.google.com`), and the configured Duno Worker origin in production builds. Direct Gemini and Groq endpoints are reserved for development builds. |
| `optional_host_permissions` (`http://*/*`, `https://*/*`) | Not granted at install time. Requested only when the user clicks "+ This site" or "All websites" in the Side Panel (or in `guide.html`) to enable Hover Lookup, Selection Lookup, and reversible Reading Mode on chosen HTTP(S) pages. |

### Data Usage Disclosures
- **Check:** `Website content` (only text captured during Live Captions or explicitly submitted for consented remote translation, AI study notes, or NotebookLM export; offline dictionary lookup and Reading Mode never transmit page content).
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
