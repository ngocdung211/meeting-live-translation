# Privacy Policy — Meeting Live Translation

**Last updated:** December 17, 2026

## 1. Overview
**Meeting Live Translation** is a Chrome Extension (Manifest V3) providing:
1. Real-time bilingual subtitles on **Google Meet and YouTube** with plain-text (`.txt`) and **Google NotebookLM** export.
2. An offline-first **Chinese–Vietnamese Web Reading & Learning Suite** across ordinary HTTP(S) webpages (**Hover Lookup**, **Selection Lookup**, reversible **Reading Mode**, Web Speech pronunciation, personal **Vocabulary** management, and local-first **Page Translation**).

We operate **zero telemetry, analytics, tracking, or backend storage servers**, and we **do not** collect, store, rent, or sell any personal, browsing, or meeting data.

## 2. Offline-First & Local-Only Workflows
The following capabilities execute **100% locally on your device** with **zero remote network requests**:
- **Dictionary Lookup (`LookupPopup` & Side Panel `Dictionary` tab):** Powered by bundled offline lexical datasets (`public/dictionary/entries.json.gz`, including CC-CEDICT, CVDICT, Vietnamese Wiktionary, Unicode Unihan readings/radicals/strokes, and curated Tatoeba/Chinese Open Wordnet entries).
- **Web Reading & Lookup (`Alt`/Option + Hover, Selection Lookup, Reading Mode `Pinyin` / `Hán Việt`):** Processed strictly inside your browser using the local content script and the extension's background service worker. We never crawl, log, or transmit webpage text during reading or dictionary lookup.
- **Personal Vocabulary (`IndexedDB` + JSON/CSV import & export):** Saved vocabulary items (headwords, variants, Pinyin, **Hán Việt**, meanings, and optional context sentence) are stored locally in extension-origin `IndexedDB` and never leave your browser unless you manually export a JSON/CSV file.
  - Optional **source URL capture** (`vocabCaptureSourceUrl`) is **disabled by default**. When disabled, new saves omit webpage URLs. Importing a vocabulary file preserves any URLs already in the file, even when capture is off.
- **On-Device Page Translation (`Local Translator`):** Selected webpage passages and Side Panel **Translate** inputs default to Chrome's built-in on-device `Translator` API (`zh-Hant`/`zh` → `vi`) for local processing. A language pack may require a download. See section 4 for online options.

## 3. Data Stored Locally on Your Device & Storage Limitations
- **Settings & Meeting Sessions (`chrome.storage.local`):**
  - Language, visual, subtitle, speech (`speechLang`, `speechVoiceURI`, `speechRate`), web-learning feature toggles (`webLearningEnabled`, `webHoverLookupEnabled`, `webSelectionLookupEnabled`), per-site **Reading Mode** preferences, **Site Blacklist** hostnames, NotebookLM URLs/titles, and recent Google Meet transcripts.
  - Optional user-provided **Google AI Studio (Gemini) API Key** and **Groq API Key**.
  - **Security Limitation:** Browser extension storage (`chrome.storage.local`) is **not** a hardware-backed or encrypted secret vault. Any API key you enter is stored locally in `chrome.storage.local` on your device and is accessed only inside the privileged extension background worker (and Side Panel settings/Mic UI for Groq), never injected into webpage DOMs or content scripts.
- **Vocabulary & Translation Cache (`IndexedDB`):**
  - Personal **Vocabulary Items** are stored in extension-origin `IndexedDB`.
  - **Translation History** is off by default. Enabling it in Side Panel Translate saves the last 500 source texts, translations, timestamps and Local Only flags in a separate local IndexedDB database. Page URLs are omitted. Turning it off stops recording. Delete one entry or clear all in the same panel. Manual Side Panel entries use current provider permissions on replay. Local Only entries, page entries and older entries without origin information replay locally because the original site rules cannot be checked without a site identifier. Clear the input to start a new manual translation.
  - The optional **Page Translation Cache** (`pageTranslationCacheEnabled`) is **disabled by default**. When opted in, it stores bounded local translation cache entries in `IndexedDB` and can be cleared at any time in **Settings → Page Translation & Cache**.

You can remove your API keys, clear cached translations, delete vocabulary items or meeting sessions, or disable web learning / blacklist any site at any time in the Side Panel, or remove all stored data by uninstalling the extension.

## 4. Third-Party Services Used Strictly at Your Direction
- **Google Meet and YouTube Live Captions Translation & AI Refinement:** Live caption text from Google Meet or YouTube is sent directly over HTTPS from your browser to `translate.googleapis.com` or `clients5.google.com` (Google Translate) and, if you explicitly provide a Gemini API key and enable AI mode (`hybrid`), to `generativelanguage.googleapis.com` (Google Generative Language API for Gemma / Gemini) solely to translate or summarize your meeting captions.
- **Key tests and sentence study:** Test and Test All contact Google’s Generative Language API with the selected key or each enabled key, respectively. Offline Sentence Analysis uses the bundled dictionary. Choosing Explain sends the requested text to the same Google API when permitted. Local Only blocks this explanation.
- **Page Translation:** Automatic online translation is off until you opt in. AI First tries Gemini/Gemma, Google Translate, then Local Translator. Local First tries Local Translator, Gemini/Gemma, then Google Translate. Google First tries Google Translate then Gemini/Gemma. Each online step may send the requested passage over HTTPS to `generativelanguage.googleapis.com` (using your API key) or `translate.googleapis.com` (in the query string). The page URL and surrounding page are excluded. On short passages (up to 300 Unicode characters, configurable in Settings), AI **Page Translation** may also return inline structured study notes (highlighted vocabulary and optional implied meaning) in the same request. If you configure **Page Translation Context** (tone or terminology preferences), it is stored locally and sent alongside your AI translation requests to `generativelanguage.googleapis.com`. Pressing the sentence shortcut (`Option/Alt + Shift` or `Ctrl + Shift`) over a live caption on a **Caption Surface** triggers an on-demand AI **Page Translation** that merges your meeting context with **Page Translation Context** (excluding page URLs) under the same online consent and `Local Only` rules. Before opting in you may also explicitly request a single Gemini translation. Uncheck permission in Settings to revoke. Global and per-site Local Only block online translation. Blacklisted sites disable page learning. Live Captions have separate controls.
- **On-Demand CC-CEDICT Definition Translation & Caption Word Fallback:** When viewing an English-only CC-CEDICT dictionary entry and you explicitly click **"Translate definitions to Vietnamese"** (or during live caption short-gloss fallback), only the dictionary gloss/word text is sent to `translate.googleapis.com` / `clients5.google.com`.
- **Optional Microphone Speech-to-Text (Groq Whisper):** Only if you configure a Groq API key and explicitly start microphone listening, microphone audio is sent over HTTPS to `api.groq.com`.
- **Google NotebookLM Export:** Only when you explicitly click **"Send to Google NotebookLM"**, the extension formats your chosen transcript locally and assists in adding it as a text source into your designated Notebook on `notebook.google.com` / `notebooklm.google.com`.

## 5. Permissions Justification
- `storage`: Stores your settings, per-site Reading Mode / Site Blacklist preferences, session history, and temporary handoff payloads locally in `chrome.storage.local`.
- `sidePanel`: Provides the persistent four-tab Side Panel workspace (**Live Captions**, **Dictionary**, **Translate**, **Vocabulary**) and Settings UI.
- `clipboardWrite`: Copies formatted transcripts or translated text to your clipboard when you click Copy or Send to NotebookLM.
- `tabs`: Detects the active tab's hostname for the Side Panel's Current Site bar (**Reading Mode** and **Site Blacklist** controls) and interacts with active Google Meet / NotebookLM tabs upon user action.
- `offscreen`: Hosts Chrome's built-in on-device `Translator` API in a privileged extension document context when the Side Panel is closed.
- Host permissions (`http://*/*`, `https://*/*`): Required for the non-intrusive web-reading content script (`Hover Lookup`, `Selection Lookup`, and reversible `Reading Mode`) on ordinary HTTP(S) pages. Browser-protected pages (`chrome://`, Chrome Web Store), editable inputs, and any host on your **Site Blacklist** are excluded, and no page content is transmitted off-device during local lookup or reading annotation.
- Service-specific host permissions (`https://meet.google.com/*`, `https://www.youtube.com/*`, `https://notebook.google.com/*`, `https://notebooklm.google.com/*`, `https://generativelanguage.googleapis.com/*`, `https://translate.googleapis.com/*`, `https://clients5.google.com/*`, `https://api.groq.com/*`): Required strictly for Meet and YouTube caption reading, optional NotebookLM export, and user-authorized translation/STT endpoints.
