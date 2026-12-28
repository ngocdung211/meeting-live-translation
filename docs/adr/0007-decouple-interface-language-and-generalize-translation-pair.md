# Decouple Interface Language from a Shared Multilingual Translation Pair

Revise the Vietnamese-target and Chinese-source assumptions in [ADR-0002](0002-dual-translation-pipeline.md), [ADR-0004](0004-page-translation-provider-choice.md), and [ADR-0006](0006-streaming-structured-page-translation-and-caption-card.md) so the extension works cleanly for English-speaking users and supports English-to-Chinese (`zh-TW` and `zh-CN`) alongside Chinese-to-English and Chinese-to-Vietnamese.

We separate **Interface Language** (`en` or `vi`, used for extension UI chrome, status messages, and export labels) from a single shared **Translation Pair** (`sourceLang` → `targetLang`, including explicit `zh-CN` and `zh-TW` on both sides) used across both **Live Captions** and **Page Translation**, with a two-way quick switcher (`Source ⇄ Target`) on the Translate tab and automatic swap when selecting identical source and target languages.

- **First-run defaults & upgrade safety**: Switch `manifest.json` `default_locale` to `en`. On fresh install, auto-detect **Interface Language** from the browser UI language (`vi*` → Vietnamese with **Hán Việt** enabled; all others → English with `targetLang: en` and **Hán Việt** disabled by default while keeping the Settings toggle available). Existing users upgrading keep all previously stored settings intact.
- **Target-language content vs Interface Language chrome**: Translations, **AI Meeting Summary**, **Sentence Explanation**, inline AI study notes (`[VOCAB]` and `[NUANCE]`), **Inline Gloss**, and **Lookup Popup** / **Dictionary** definitions follow `targetLang` (prioritizing offline CC-CEDICT/Unihan English definitions when `targetLang` is `en`, machine-translating for other non-`vi` targets, and hiding Vietnamese-only offline examples when `targetLang !== 'vi'`). System chrome, error notices, and export/NotebookLM structural labels follow **Interface Language**.
- **English-to-Chinese support & web selection gating**: Enable `en → zh-TW` and `en → zh-CN` across **Live Captions**, Side Panel Translate, and **Translation Card** (including `Option/Alt + Shift` sentence translation), with regional script/terminology discipline (Taiwan Traditional vs Mainland Simplified), CJK font stacks, `lang="zh-Hant"`/`"zh-Hans"` attributes, and English abbreviation-safe segmentation. Keep **Hover Lookup** strictly Chinese-only, and activate non-Chinese **Selection Lookup** and sentence shortcuts only when the active source language is non-Chinese (with noise filtering for URLs/numbers/tiny selections). Do not render Pinyin or token lookup on Chinese *target* output in this phase.
- **Mid-session language switching**: Changing `sourceLang` or `targetLang` during an active **Live Session** cancels pending draft timers and in-flight requests, refreshes **Inline Gloss**, and applies the new pair to new and unfinished (`pending`/`draft`/`error`) segments while leaving already-finalized (`done`) segments unchanged to avoid unexpected API bursts.

## Considered Options

- **Separate language pairs for Live Captions vs Page Translation**: Rejected to keep the mental model and settings simple; a quick `Source ⇄ Target` switcher on the Translate tab covers flipping directions without maintaining duplicate language settings.
- **Coupling `targetLang` to `uiLocale`**: Rejected because English-UI users must be able to translate English → Chinese (`en → zh-TW`/`zh-CN`) without switching the extension UI into Chinese.
- **Always showing the floating Selection Lookup trigger for English webpage text**: Rejected because it spams users copying English text while studying Chinese; gating non-Chinese selection by active `sourceLang` avoids noise.
- **Auto-retranslating finalized Live Session segments on target-language change**: Rejected to avoid sudden quota burn and latency spikes mid-meeting.
- **Rendering Pinyin/word lookup on Chinese target output for `en → zh`**: Deferred to keep target captions clean and fast for Chinese readers first.

## Consequences

- `WebLearningPublicSettings` must expose `sourceLang` and `targetLang` so `content-web` and `TranslationCard` obey the active **Translation Pair**.
- Local Chrome `Translator` probing must map arbitrary BCP-47 pairs (e.g., `en` → `zh-Hant`/`zh-Hans`, `zh-Hant`/`zh` → `en`/`vi`) instead of Chinese-source-only candidates.
- Structured AI **Page Translation** (`[VOCAB]`) omits `(pinyin)` when the source language is non-Chinese, and the parser must accept both parenthesized reading and plain `phrase: meaning` formats.
- Scope for this phase covers the Chrome Extension and shared modules (`src/shared/`); dedicated Mobile PWA and iOS Safari Userscript localization/UI controls remain out of scope unless scheduled separately.
