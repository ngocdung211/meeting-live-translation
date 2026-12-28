# Privacy Policy — Meeting Live Translation

**Last updated:** December 27, 2026

## 1. Overview & Single Purpose
**Meeting Live Translation** is a Chrome Extension (Manifest V3) built for a single purpose: **real-time bilingual captioning and Chinese–Vietnamese reading/translation study tools**. It provides:
1. Live bilingual subtitles on **Google Meet**, **Microsoft Teams Web**, **Zoom Web Client**, and **YouTube** with plain-text (`.txt`) and **Google NotebookLM** export.
2. An offline-first **Chinese–Vietnamese Web Reading & Learning Suite** (**Hover Lookup**, **Selection Lookup**, reversible **Reading Mode**, Web Speech pronunciation, personal **Vocabulary** management, and local-first **Page Translation**) on websites you explicitly allow via **optional host permissions**.

We operate **zero analytics, ads, or tracking**, and **never store or retain** your submitted passages, captions, or generated translations on our servers. In the **production** Chrome Extension, AI requests are routed through the **Duno-hosted Cloudflare Worker** intermediary to Google's Gemini API without requiring a personal API key; the Worker collects only minimal anonymous usage counters and sanitized operational errors. Other features call third-party translation, speech-to-text, or NotebookLM endpoints directly over HTTPS (see Section 3).

## 2. Offline-First & Local-Only Workflows
The following features run **100% locally on your device** with **zero remote network requests**:
- **Dictionary Lookup (`LookupPopup` & Side Panel `Dictionary` tab):** Powered by bundled offline lexical datasets (`public/dictionary/entries.json.gz`, including CC-CEDICT, CVDICT, Vietnamese Wiktionary, Unicode Unihan readings/radicals/strokes, and curated Tatoeba/Chinese Open Wordnet entries).
- **Web Reading & Lookup (`Alt`/Option + Hover, Selection Lookup, Reading Mode `Pinyin` / `Hán Việt`):** Runs only on websites where you explicitly grant access (per-site or all-sites via Chrome's `optional_host_permissions` prompt). Browser-protected pages (`chrome://`, Chrome Web Store), editable inputs, and any host on your **Site Blacklist** are always excluded. No webpage text is transmitted during local lookup or reading annotation.
- **Personal Vocabulary (`IndexedDB` + JSON/CSV import & export):** Saved **Vocabulary Items** (headwords, variants, Pinyin, **Hán Việt**, meanings, optional context sentence) remain in extension-origin `IndexedDB` and never leave your browser unless you manually export a file. Optional **source URL capture** (`vocabCaptureSourceUrl`) is **disabled by default**.
- **On-Device Page Translation (`Local Translator`):** Uses Chrome's built-in on-device `Translator` API (`zh-Hant`/`zh` → `vi`) locally. A language pack download may occur through Chrome when you click the download button inside the Side Panel.

## 3. Third-Party & Intermediary Data Transfers
When you enable or trigger a remote feature, data is transmitted **over HTTPS** to the corresponding provider (or via the Duno Worker intermediary for production AI features):

| Feature | Data Sent | Destination & Trigger |
| --- | --- | --- |
| **Live Captions** (Meet, Teams Web, Zoom Web Client, YouTube) | Captured subtitle utterance text (no video/audio, no page URL) | `translate.googleapis.com` / `clients5.google.com` (Google Translate); optionally **Duno Worker** (`*.workers.dev`) → Google Gemini API **only** after affirmative online consent |
| **Page Translation** (Side Panel & **Translation Card**) | Selected passage or caption sentence (≤ 5,000 chars), plus optional **Page Translation Context** (and meeting context on **Caption Surfaces**). Page URL is excluded. | **Off until opted in.** Depending on your **Page Translation Mode** (`AI First`, `Local First`, `Google First`, `Local Only`), sends text to **Duno Worker** (`*.workers.dev`) → Google Gemini API and/or `translate.googleapis.com` / `clients5.google.com` |
| **Sentence Explanation** | Requested sentence (on explicit **Explain** click) | **Duno Worker** (`*.workers.dev`) → Google Gemini API (blocked by `Local Only` and requires online consent) |
| **On-Demand CC-CEDICT Definition Translation & Gloss Fallback** | Dictionary gloss or single word text | `translate.googleapis.com` / `clients5.google.com` when you click **Translate definitions to Vietnamese** or enable caption short-gloss fallback |
| **Microphone Speech-to-Text** *(optional)* | Microphone audio clips | `api.groq.com` (Groq Whisper) **only** if you enter a Groq API key and explicitly click Start Listening |
| **Google NotebookLM Export** *(optional)* | Selected meeting transcript text | `notebook.google.com` / `notebooklm.google.com` **only** when you click **Send to Google NotebookLM** |

## 4. Local Storage, Retention & User Controls
- **`chrome.storage.local` (trusted extension contexts only):** Stores preferences, **Site Blacklist**, per-site **Reading Mode** defaults, **Local Only** host list, NotebookLM notebook links, recent **Live Sessions**, and optional user-provided API keys (Gemini / Groq).
  - **Security Limitation:** `chrome.storage.local` is not a hardware-backed secret vault. Keys stay on your device, are accessed only by the background worker (and Settings / Mic UI), and are never injected into webpages.
- **`IndexedDB`:** Stores personal **Vocabulary Items**, optional **Translation History** (off by default, capped at the latest 500 entries, omits page URLs), and optional **Page Translation Cache** (off by default).
- **Your Controls:** You can revoke any website permission in the Side Panel (**Settings → Website Access Permissions**), add any host to **Site Blacklist** or **Local Only**, turn off online consent, delete keys/cache/history/vocabulary, or uninstall the extension to erase all local data.

## 5. Permissions Justification
- `storage`: Persists settings, per-site **Reading Mode** / **Site Blacklist**, **Live Sessions**, and temporary NotebookLM / dictionary handoff payloads locally.
- `sidePanel`: Renders the persistent **five-tab Side Panel** workspace (**Live Captions**, **Dictionary**, **Translate**, **Vocabulary**, **Settings**).
- `clipboardWrite`: Copies formatted transcripts or translations when you click Copy or Send to NotebookLM.
- `tabs`: Reads the active tab's hostname for the Current Site bar and interacts with active Meet / Teams / Zoom / YouTube / NotebookLM tabs upon user action.
- `offscreen`: Hosts Chrome's built-in on-device `Translator` API in a privileged extension document when the Side Panel is closed.
- `scripting`: Registers and injects `content-web.js` **only** on websites where you explicitly grant optional host permission (per-site or all-sites).
- **Required `host_permissions`:**
  - `https://meet.google.com/*`, `https://teams.microsoft.com/*`, `https://teams.live.com/*`, `https://*.zoom.us/wc/*`, `https://app.zoom.us/wc/*`, `https://www.youtube.com/*`: Capture native captions and render the bilingual overlay on supported Meeting Platforms and YouTube.
  - `https://notebook.google.com/*`, `https://notebooklm.google.com/*`: Support optional one-click transcript export to NotebookLM.
  - `https://generativelanguage.googleapis.com/*`, `https://translate.googleapis.com/*`, `https://clients5.google.com/*`, `https://api.groq.com/*`: Call user-authorized translation, AI, and optional microphone STT endpoints directly.
- **`optional_host_permissions` (`http://*/*`, `https://*/*`):** Not granted at install time. Requested **only** after you click **+ This site** or **All websites** in the Side Panel so you can use **Hover Lookup**, **Selection Lookup**, and reversible **Reading Mode** on the sites you choose.

## 6. Chrome Web Store Limited Use Compliance & Contact
The use of information received from Google APIs and browser permissions will adhere to the **Chrome Web Store User Data Policy**, including the **Limited Use** requirements. We do not use or transfer user data for advertising, creditworthiness, or unrelated purposes.

**Support & Privacy Contact:** Open an issue at [github.com/ngocdung211/meeting-live-translation/issues](https://github.com/ngocdung211/meeting-live-translation/issues).
