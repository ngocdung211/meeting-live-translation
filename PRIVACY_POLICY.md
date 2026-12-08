# Privacy Policy — Meeting Live Translation

**Last updated:** December 2, 2026

## 1. Overview
**Meeting Live Translation** is a Chrome Extension (Manifest V3) that displays real-time bilingual subtitles on Google Meet and enables users to export their own meeting transcripts to plain-text (`.txt`) files or directly into their own Google NotebookLM notebooks.

We **do not** operate any external tracking, analytics, or backend storage servers, and we **do not** collect, store, rent, or sell any personal or meeting data.

## 2. Data Stored Locally on Your Device
The extension stores the following data in your browser's local storage (`chrome.storage.local`):
- Visual and language preferences (selected languages, font sizes, colors, Pinyin, HSK and word lookup preferences, floating subtitle box position/dimensions).
- Optional user-provided Google AI Studio API Key (for Gemma / Gemini refinement).
- Optional user-configured Default Google NotebookLM URL and recently opened Notebook titles discovered locally on your browser.
- Recent Google Meet caption transcripts captured locally from your active meeting tab so you can read, search, rename, summarize, or export them.

You can delete individual sessions, clear your current session, or remove your API key at any time directly inside the Side Panel, or remove all stored data by uninstalling the extension.

## 3. Third-Party Services Used Strictly at Your Direction
- **Live Translation & AI Refinement:** Live caption text from Google Meet is sent directly over HTTPS from your browser to `translate.googleapis.com` or `clients5.google.com` (Google Translate) and, if you explicitly provide an API key and enable AI mode, to `generativelanguage.googleapis.com` (Google Generative Language API for Gemma / Gemini) solely to translate or summarize your captions.
- **Chinese Word Lookup:** Dictionary entries and contextual hints are looked up locally from data included in the extension. If no dictionary entry matches, only your selected word or phrase is sent to Google Translate at `translate.googleapis.com` or `clients5.google.com`. If you request a Vietnamese translation of an English dictionary entry, only the public English definitions are sent. Recent fallback results are cached temporarily in memory.
- **Google NotebookLM Export:** Only when you explicitly click **"Send to Google NotebookLM"**, the extension formats your chosen transcript locally and assists in adding it as a text source into your designated Notebook on `notebook.google.com` / `notebooklm.google.com`.

## 4. Permissions Justification
- `storage`: Stores your settings, session history, and temporary NotebookLM export payload locally in `chrome.storage.local`.
- `sidePanel`: Provides the companion Side Panel UI for reading longer transcript blocks, searching, configuring settings, and exporting.
- `clipboardWrite`: Copies formatted transcripts to your clipboard when you click Copy or Send to NotebookLM.
- Host permissions (`https://meet.google.com/*`, `https://notebook.google.com/*`, `https://notebooklm.google.com/*`, `https://translate.googleapis.com/*`, `https://clients5.google.com/*`, `https://generativelanguage.googleapis.com/*`): Required strictly to read live captions in Google Meet, request translations, and insert transcripts into your own Google NotebookLM notebook upon request.
