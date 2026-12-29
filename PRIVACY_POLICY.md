# Privacy Policy — Chinese Learning & Meeting Translator – Duno

**Last updated:** December 29, 2026

## 1. Overview & Single Purpose
**Chinese Learning & Meeting Translator – Duno** is a Chrome Extension (Manifest V3) built for a single purpose: **real-time bilingual captioning and Chinese–Vietnamese/English reading, dictionary lookup, and translation study tools**. It provides:
1. Live bilingual subtitles on **Google Meet**, **Microsoft Teams Web**, **Zoom Web Client**, and **YouTube** with plain-text (`.txt`) and silent **Google NotebookLM** export.
2. An offline-first **Web Reading & Chinese Learning Suite** (**Hover Lookup**, **Selection Lookup**, reversible **Reading Mode** with clean single-line clipboard copy, Web Speech pronunciation, personal **Vocabulary** management with NotebookLM & Quizlet/Anki export, **Gemini Translate** **Page Translation** with inline study notes, and an interactive 5-step onboarding guide at `guide.html`) on websites you explicitly allow via **optional host permissions**.

The production extension needs no personal Gemini key. If configured, Duno's Cloudflare Worker forwards authorized text to Google Gemini. The Worker code does not persist submitted text or responses. Third-party processing and infrastructure logs require separate review. Under [Google's terms](https://ai.google.dev/gemini-api/terms), unpaid submissions can be used to improve products and reviewed by people. Only use public material. Never submit personal, sensitive or confidential content.

The first authorized Duno request creates a random installation identifier in local storage. The Worker receives this identifier and the connection IP, and uses dated hashes for rate counters. The identifier is not forwarded to Gemini. Counters expire after one minute for short limits and 26 hours for the shared daily bucket. Expired rows are removed by an alarm. Revoking consent stops pending work where possible and cannot recall data already sent.

## 2. Offline-First & Local-Only Workflows
The following features run **100% locally on your device** with **zero remote network requests**:
- **Dictionary Lookup (`LookupPopup`):** Powered by bundled offline lexical datasets (`public/dictionary/entries.json.gz`, including CC-CEDICT, CVDICT, Vietnamese Wiktionary, Unicode Unihan readings/radicals/strokes, and curated Tatoeba/Chinese Open Wordnet entries).
- **Web Reading & Clean Copy (`Alt`/Option + Hover, Selection Lookup, Reading Mode `Pinyin` / `Hán Việt`):** Runs only on websites where you explicitly grant access (per-site or all-sites via Chrome's `optional_host_permissions` prompt). Browser-protected pages (`chrome://`, Chrome Web Store), editable inputs, and any host on your **Site Blacklist** are always excluded. Copying under **Reading Mode** strips `<rt>`/`<rp>` ruby text locally so copied Chinese stays clean and single-line. No webpage text is transmitted during local lookup or reading annotation.
- **Personal Vocabulary (`IndexedDB`, Quizlet/Anki TSV copy, JSON/CSV Backup & Restore):** Saved **Vocabulary Items** (headwords, variants, Pinyin, **Hán Việt**, meanings, optional clean context sentence) remain in extension-origin `IndexedDB` and never leave your browser unless you manually copy/export them or send them to NotebookLM. Optional **source URL capture** (`vocabCaptureSourceUrl`) is **disabled by default**.
- **On-Device Page Translation (`Local Translator`):** Uses Chrome's built-in on-device `Translator` API locally when you select **Local First** (`auto_local`) or **Local Only** (`local_only`). A language pack download may occur through Chrome when you click the download button inside the Side Panel.
- **Interactive 5-Step Onboarding Guide (`guide.html`):** Opens once automatically on fresh install (`reason === 'install'`) and anytime from the Side Panel `?` button or Quick Start card. The Step 2 playground and Step 3 sample save run locally using bundled example data (`然后他们管这种叫“顶美”`).

## 3. Third-Party & Intermediary Data Transfers
**Online Translation Consent** is a single opt-in covering both **Page Translation** and **Live Captions**. Before you approve it, no webpage or caption text is transmitted to remote translation providers (unconsented **Gemini Translate** / **Google Translate** requests return `CONSENT_REQUIRED` instead of falling back to an on-device download error). You can grant it either from the top banner in the **Side Panel** (which moves beneath **Settings** once approved) or directly inside the closed Shadow DOM **Translation Card** via a trusted user click (`event.isTrusted`) paired with an inline privacy disclosure.

| Feature | Data Sent | Destination & Trigger |
| --- | --- | --- |
| **Live Captions** (Meet, Teams Web, Zoom Web Client, YouTube) | Captured subtitle utterance text (no video/audio, no page URL) | `translate.googleapis.com` / `clients5.google.com` (Google Translate); optionally **Duno Worker** (`*.workers.dev`) → Google Gemini API **only** after unified **Online Translation Consent** |
| **Page Translation** (Side Panel & **Translation Card**) | Selected passage or caption sentence (≤ 5,000 chars), plus optional **Page Translation Context** (and meeting context on **Caption Surfaces**). Page URL is excluded. | **Off until opted in.** Defaults to **Gemini Translate** (`ai_first`). Depending on your **Page Translation Mode** (`Gemini Translate`, `Google Translate`, `Local First`, `Local Only`), sends text to **Duno Worker** (`*.workers.dev`) → Google Gemini API and/or `translate.googleapis.com` / `clients5.google.com`. Inline study notes (key vocabulary and implied meaning) are enabled by default for short passages. |
| **Sentence Explanation** | Requested sentence (on explicit **Explain** click) | **Duno Worker** (`*.workers.dev`) → Google Gemini API (blocked by `Local Only` and requires unified **Online Translation Consent**) |
| **Dictionary and short gloss fallback** | Words and definitions | Google Translate only with unified **Online Translation Consent**, subject to `Local Only` and site restrictions |
| **Meeting summary** | Caption text, sampled for long transcripts | Duno Worker and Gemini after a separate confirmation dialog, subject to `Local Only` |
| **Google NotebookLM Export — Captions & Vocabulary** *(optional)* | Selected meeting transcript or formatted **Vocabulary Items** study sheet | `notebook.google.com` / `notebooklm.google.com` **only** when you click **Send to Google NotebookLM** (performed silently in the NotebookLM tab with live status reported back inside the **Side Panel**, zero floating popup injected) |

## 4. Local Storage, Retention & User Controls
- **`chrome.storage.local` (trusted extension contexts only):** Stores preferences, **Site Blacklist**, per-site **Reading Mode** defaults, **Local Only** host list, unified **Online Translation Consent** flags and approved Worker origin (`pageConsentOrigin`, `captionConsentOrigin`), NotebookLM notebook links (`defaultNotebookUrl`, `vocabNotebookUrl`), latest `NotebookExportStatus`, recent **Live Sessions**, the random installation identifier, and any legacy developer credentials retained on upgrade.
  - **Security Limitation:** `chrome.storage.local` is not a hardware-backed secret vault. Keys stay on your device, are accessed only by the background worker (and Settings / Mic UI in dev builds), and are never injected into webpages.
- **`IndexedDB`:** Stores personal **Vocabulary Items**, optional **Translation History** (off by default, capped at the latest 500 entries, omits page URLs), and the **Page Translation Cache** (**enabled by default** to avoid repeat requests and reduce quota usage; clearable anytime via **Clear Cache** in Settings).
- **Your Controls:** You can revoke any website permission in the Side Panel (**Settings → Website Access Permissions**), add any host to **Site Blacklist** or **Local Only**, uncheck **Online Translation Consent** under Settings (which immediately cancels in-flight requests and brings back the top banner), click **Clear Cache**, delete history/vocabulary, or uninstall the extension to erase all local data.

## 5. Permissions Justification
- `storage`: Persists settings, per-site **Reading Mode** / **Site Blacklist**, **Live Sessions**, `NotebookExportStatus`, and temporary NotebookLM handoff payloads locally.
- `sidePanel`: Renders the persistent **four-tab Side Panel** workspace (**Live Captions**, **Translate**, **Vocabulary**, **Settings**).
- `clipboardWrite`: Copies formatted transcripts, translations, Quizlet/Anki 2-column TSV flashcards, or NotebookLM payloads when you click Copy or Send to NotebookLM.
- `tabs`: Reads the active tab's hostname for the Current Site bar, opens `guide.html` once on fresh install (or when requested), and interacts with active Meet / Teams / Zoom / YouTube / NotebookLM tabs upon user action.
- `offscreen`: Hosts Chrome's built-in on-device `Translator` API in a privileged extension document when the Side Panel is closed.
- `scripting`: Registers and injects `content-web.js` **only** on websites where you explicitly grant optional host permission (per-site or all-sites).
- **Required `host_permissions`:**
  - `https://meet.google.com/*`, `https://teams.microsoft.com/*`, `https://teams.live.com/*`, `https://*.zoom.us/wc/*`, `https://app.zoom.us/wc/*`, `https://www.youtube.com/*`: Capture native captions and render the bilingual overlay on supported Meeting Platforms and YouTube.
  - `https://notebook.google.com/*`, `https://notebooklm.google.com/*`: Support optional silent one-click transcript and vocabulary export to NotebookLM.
  - Google Translate endpoints support authorized translation. The configured Duno origin handles hosted requests. Direct Gemini access and manual key controls are reserved for development builds.
- **`optional_host_permissions` (`http://*/*`, `https://*/*`):** Not granted at install time. Requested **only** after you click **+ This site** or **All websites** in the Side Panel (or **Allow all websites** in `guide.html`) so you can use **Hover Lookup**, **Selection Lookup**, and reversible **Reading Mode** on the sites you choose.

## 6. Chrome Web Store Limited Use Compliance & Contact
The use of information received from Google APIs and browser permissions will adhere to the **Chrome Web Store User Data Policy**, including the **Limited Use** requirements. We do not use or transfer user data for advertising, creditworthiness, or unrelated purposes.

**Support & Privacy Contact:** Open an issue at [github.com/ngocdung211/meeting-live-translation/issues](https://github.com/ngocdung211/meeting-live-translation/issues).
