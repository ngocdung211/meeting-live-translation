# Unified Offline Dictionary Pipeline and Three-Tier Local Storage Split

We evolve `scripts/build-dictionary.py` into a single reproducible offline data pipeline merging CVDICT, CC-CEDICT, Vietnamese Wiktionary, Unicode Unihan (`kVietnamese`, radicals, stroke counts), and a curated size-capped subset of Tatoeba (`cmn`–`vie`) + Chinese Open Wordnet (targeting ≤15–20 MB total compressed assets), serving both general webpages and Meet/YouTube captions. Extension storage is split into three tiers: keep `Settings` and `MeetingSession[]` in `chrome.storage.local`, store `VocabularyItem` records (and opt-in `TranslationCache`) in extension-origin `IndexedDB`, and keep offline dictionary data as lazy-loaded compressed JSON assets (`public/dictionary/*.json.gz`) in the service worker unless Phase 1 benchmarks require IndexedDB indexing.

## Considered Options

- **Separate dictionaries for captions vs. web learning**: Rejected because it duplicates bundle size and fragments Hán Việt and Vietnamese definitions.
- **Migrating `Settings` and `MeetingSession[]` to IndexedDB**: Rejected to avoid unnecessary migration risk for existing users.
- **Bundling full Tatoeba dumps**: Rejected due to excessive extension package size.

## Consequences

- `public/dictionary/SOURCES.md` must track all dataset licenses and SHA-256 hashes.
- Meet and YouTube captions automatically inherit Hán Việt readings, character details, TTS, and Vocabulary saving through the shared `dictionary-popup.ts` component.
