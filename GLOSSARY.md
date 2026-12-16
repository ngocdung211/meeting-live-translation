# Meeting Live Translation & Chinese–Vietnamese Learning

Domain language for the extension's dual capabilities: live bilingual captions for meetings and videos, and offline-first Chinese–Vietnamese web reading and study.

## Live Captions

**Live Session**:
A recorded or active meeting or video caption stream with its captured source segments and translations.
_Avoid_: Transcript, history item, room log

**Caption Surface**:
An extension-rendered caption display (floating overlay, Picture-in-Picture window, or **Side Panel** live view) for a **Live Session**.
_Avoid_: Caption box, subtitle bar

**Caption Lookup**:
Opening the **Lookup Popup** for a Chinese word or multi-word phrase directly inside a **Caption Surface**.
_Avoid_: Subtitle dictionary, caption hover

**Inline Gloss**:
A short Vietnamese meaning displayed beneath difficult Chinese words (above the learner's HSK threshold) inside a **Caption Surface**; distinct from **Reading Mode**.
_Avoid_: Ruby gloss, inline translation, caption pinyin

## Web Reading & Lookup

**Hover Lookup**:
Holding Alt (Option on macOS) and pointing at Chinese text on a webpage to inspect the matched **Dictionary Entry** in the **Lookup Popup**.
_Avoid_: Mouseover popup, auto-hover

**Selection Lookup**:
Selecting Chinese text on a webpage to reveal a floating trigger icon that opens either the **Lookup Popup** or a **Page Translation**.
_Avoid_: Highlight translate, auto-translate

**Lookup Popup**:
The compact floating card anchored near Chinese text on a webpage or **Caption Surface** showing headword variants, Pinyin, **Hán Việt**, Vietnamese meanings, speech playback, bookmarking, and a link to **Side Panel** details.
_Avoid_: Tooltip, modal, mini-dictionary

**Reading Mode**:
A per-site webpage annotation state (`Off`, `Pinyin`, or `Hán Việt`) that attaches reversible ruby annotations to Chinese text without altering editable content or **Caption Surfaces**; distinct from **Inline Gloss**.
_Avoid_: Ruby mode, inline gloss, furigana

**Site Blacklist**:
A user-managed list of hostnames where **Hover Lookup**, **Selection Lookup**, and **Reading Mode** are disabled.
_Avoid_: Blocklist, ignore list, excluded domains

## Dictionary & Vocabulary

**Dictionary Entry**:
An offline lexical record containing Traditional and Simplified headwords, Pinyin readings, Vietnamese definitions, provenance, and optional attested examples or sense-linked synonyms.
_Avoid_: Word card, lexicon row

**Character Entry**:
A single-character record providing readings, **Hán Việt** values, radical, stroke count, and character meanings where known, explicitly distinguishing missing fields from known data.
_Avoid_: Hanzi info, glyph metadata

**Hán Việt**:
The Sino-Vietnamese reading of a Chinese character or word, used as a phonetic/etymological reading rather than a Vietnamese translation; when assembled per character from **Character Entries** rather than a curated word reading, it is labeled as character-derived.
_Avoid_: Vietnamese meaning, translation

**Vocabulary Item**:
A learner-saved personal study record storing the headword, script variants, reading, meaning, captured sentence or caption context, creation timestamp, and an optional opt-in source URL.
_Avoid_: Bookmark, flashcard, saved word

## Translation & Workspace

**Page Translation**:
An on-demand Vietnamese translation of selected webpage text or **Side Panel** input, performed local-first via **Local Translator** with optional explicit **Remote Fallback** and visible provider labeling.
_Avoid_: Caption translation, auto-translation

**Local Translator**:
On-device browser translation used as the default engine for **Page Translation** without transmitting selected text over the network.
_Avoid_: Offline Google Translate, built-in AI

**Remote Fallback**:
An explicitly user-authorized remote AI translation path for **Page Translation** when **Local Translator** is unavailable or on explicit user request.
_Avoid_: Cloud translate, silent fallback

**Side Panel**:
The persistent browser side workspace opened from the extension toolbar icon, housing the Current Site bar (**Reading Mode** and **Site Blacklist** toggles) and four tabs: Live Captions, Dictionary, Translate, and Vocabulary.
_Avoid_: Sidebar, drawer, extension popup
