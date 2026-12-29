# Meeting Live Translation & Multilingual Study

Domain language for the extension's dual capabilities: live bilingual captions for meetings and videos, and offline-first multilingual web reading and Chinese study.

## Languages

**Interface Language**:
The display language used for extension controls, settings, status notices, and export labels (`en` or `vi`), independent of the active **Translation Pair**.
_Avoid_: UI locale, app language, target language

**Translation Pair**:
The active source language and target language shared across **Live Captions** and **Page Translation**, stored independently from **Interface Language**.
_Avoid_: Language mode, caption languages

## Live Captions

**Live Session**:
A recorded or active meeting or video caption stream with its captured source segments and translations.
_Avoid_: Transcript, history item, room log

**Meeting Platform**:
A supported browser-based online meeting service (Google Meet, Microsoft Teams Web, or Zoom Web Client) from which the extension captures native captions into a **Live Session** and renders a **Caption Surface**.
_Avoid_: Call app, video site, meeting tab

**Caption Surface**:
An extension-rendered caption display (floating overlay, Picture-in-Picture window, or **Side Panel** live view) for a **Live Session**.
_Avoid_: Caption box, subtitle bar

**Caption Lookup**:
Opening the **Lookup Popup** for a Chinese word or multi-word phrase directly inside a **Caption Surface**.
_Avoid_: Subtitle dictionary, caption hover

**Inline Gloss**:
A short meaning in the active target language displayed beneath difficult Chinese words (above the learner's HSK threshold) inside a **Caption Surface**; distinct from **Reading Mode**.
_Avoid_: Ruby gloss, inline translation, caption pinyin

## Web Reading & Lookup

**Shared Reading Preferences**:
The learner’s common choices for reading size, color and familiar-word filtering across **Reading Mode**, the **Translation Card**, **Side Panel** translation and **Live Captions**. Each view can show or hide Pinyin and **Hán Việt** independently.
_Avoid_: Per-view reading styles

**Hover Lookup**:
An offline lookup of the longest matching **Dictionary Entry** under the pointer, shown in the **Lookup Popup**.
_Avoid_: Mouseover popup, auto-hover

**Selection Lookup**:
Selecting text on a webpage (Chinese text, or non-Chinese text when the **Translation Pair** uses a non-Chinese source language) to reveal a floating trigger icon that opens either the **Lookup Popup** or a **Page Translation**.
_Avoid_: Highlight translate, auto-translate

**Lookup Popup**:
The compact floating card anchored near Chinese text on a webpage or **Caption Surface** showing headword variants, Pinyin, optional **Hán Việt**, target-language meanings (offline English or Vietnamese, with optional machine fallback), speech playback, and bookmarking.
_Avoid_: Tooltip, modal, mini-dictionary

**Reading Mode**:
A per-site choice to show Pinyin, **Hán Việt**, both, or neither alongside Chinese webpage text. It leaves editable content and **Caption Surfaces** unchanged.
_Avoid_: Ruby mode, inline gloss, furigana

**Site Blacklist**:
A user-managed list of hostnames where **Hover Lookup**, **Selection Lookup**, and **Reading Mode** are disabled.
_Avoid_: Blocklist, ignore list, excluded domains

## Dictionary & Vocabulary

**Dictionary Entry**:
An offline lexical record containing Traditional and Simplified headwords, Pinyin readings, English and Vietnamese definitions, optional **Hán Việt**, provenance, and optional attested examples or sense-linked synonyms.
_Avoid_: Word card, lexicon row

**Character Entry**:
A single-character record providing readings, **Hán Việt** values, radical, stroke count, and character meanings where known, explicitly distinguishing missing fields from known data.
_Avoid_: Hanzi info, glyph metadata

**Hán Việt**:
The Sino-Vietnamese reading of a Chinese character or word, used as a phonetic/etymological reading rather than a Vietnamese translation; when assembled per character from **Character Entries** rather than a curated word reading, it is labeled as character-derived.
_Avoid_: Vietnamese meaning, translation

**Known Word**:
A word the learner explicitly marks as familiar across Traditional and Simplified forms. Familiarity is independent of saving a **Vocabulary Item** and can hide reading aids above the learner’s HSK threshold.
_Avoid_: Easy word, saved word

**Vocabulary Item**:
A learner-saved personal study record storing the headword, script variants, reading, meaning, captured sentence or caption context, creation timestamp, and an optional opt-in source URL.
_Avoid_: Bookmark, flashcard, saved word

## Translation & Workspace

**Translation Card**:
The floating view on a webpage or **Caption Surface** that pairs selected source text (or a hovered live caption sentence) with its **Page Translation**. It is distinct from the **Lookup Popup** for a dictionary entry and the persistent **Side Panel**.
_Avoid_: Translation panel, sentence popup

**Page Translation**:
An on-demand translation in the active target language of selected webpage text, a sentence at the pointer (on a webpage or **Caption Surface**), or **Side Panel** input. The result identifies the provider that translated it, and when produced by AI on short passages includes highlighted difficult vocabulary and optional implied meaning in the target language.
_Avoid_: Caption translation, auto-translation

**Sentence Analysis**:
An offline breakdown of a sentence into words, their readings, and dictionary meanings. The learner can save individual words as **Vocabulary Items**.
_Avoid_: Sentence translation

**Sentence Explanation**:
An optional, learner-requested deep explanation of grammar, sentence structure, slang, and extended contextual nuance—distinct from the concise vocabulary and implied-meaning notes returned inline with a **Gemini Translate** **Page Translation**.
_Avoid_: **Sentence Analysis**

**Page Translation Mode**:
The learner’s choice of which providers may translate text and in what order. The choices are **Gemini Translate** (default), Google Translate, Local First, and Local Only.
_Avoid_: AI First, AI translate, Try Duno, caption translation mode

**Online Translation Consent**:
A single learner opt-in authorizing remote **Gemini Translate** and Google Translate processing across **Page Translation** and **Live Captions**, distinct from Chrome's `optional_host_permissions`.
_Avoid_: Caption consent, separate page consent, Try Duno consent

**Page Translation Context**:
Learner-supplied tone preferences and terminology mappings applied to **Gemini Translate** **Page Translation**, kept separate from the meeting context used for **Live Captions**.
_Avoid_: Meeting context, prompt override, system prompt

**Local Translator**:
On-device browser translation that processes text without sending it to a remote provider.
_Avoid_: Offline Google Translate, built-in AI

**Remote Fallback**:
An authorized switch to Gemini or Google Translate when an earlier provider cannot complete a **Page Translation**.
_Avoid_: Cloud translate, silent fallback

**Side Panel**:
The persistent browser side workspace opened from the extension toolbar icon, housing the Current Site bar (**Reading Mode** and **Site Blacklist** toggles) and four tabs: Live Captions, Translate, Vocabulary, and Settings.
_Avoid_: Sidebar, drawer, extension popup

**Translation History**:
An optional, local list of up to 500 recent Page Translations. Clearing it leaves Live Sessions and provider caches intact.
