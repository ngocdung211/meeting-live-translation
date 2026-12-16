# Offline dictionary data

`entries.json.gz` is an adapted, combined Chinese–Vietnamese–English dictionary and character metadata bundle. Lexical entries are distributed under the [Creative Commons Attribution-ShareAlike 4.0 International license](https://creativecommons.org/licenses/by-sa/4.0/), and Unicode Unihan character properties are distributed under the [Unicode® Terms of Use / Unicode License V3](https://www.unicode.org/terms_of_use.html).

## Sources & Licenses

- **CVDICT**, created by Phong Phan (`ph0ngp`) from CC-CEDICT, [GitHub repository](https://github.com/ph0ngp/CVDICT) (pinned commit `c379d909e308343a247e51619f7839a2060a271c`, dated `2024-12-02T17:46:19Z`, `122,591` entries). Distributed under **CC BY-SA 4.0**. Provides primary Chinese–Vietnamese definitions keyed by Traditional/Simplified spelling and Pinyin.
- **CC-CEDICT**, maintained by its contributors and published by MDBG. Based on CEDICT by Paul Andrew Denisowski, copyright 1997 and 1998. Snapshot dated `2026-12-15T21:47:50Z` (`125,591` entries). The [download page](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) and [export archive](https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz) provide the source under **CC BY-SA 4.0**. Stores Traditional/Simplified headwords, Pinyin, and English glosses.
- **Vietnamese Wiktionary contributors**, via Tatu Ylönen's Wiktextract and Kaikki. [Source wiki](https://vi.wiktionary.org) · [Raw extract](https://kaikki.org/viwiktionary/raw-wiktextract-data.jsonl.gz) (snapshot dated `2026-12-14`, **CC BY-SA 4.0**). Extracts Mandarin (`zh`/`cmn`) definitions with Vietnamese text and part-of-speech tags, filtering explicitly marked non-Mandarin senses and attaching only to unambiguous single-pronunciation written forms.
- **Unicode Unihan Database**, Unicode Character Database **Version 18.0.0** (dated `2026-07-31`), [pinned archive](https://www.unicode.org/Public/18.0.0/ucd/Unihan.zip). Distributed under the **Unicode® Terms of Use / Unicode License V3**. Extracts `kMandarin`, `kVietnamese` (**Hán Việt**), `kDefinition`, `kRSUnicode` (radical + residual strokes), `kTotalStrokes`, `kTraditionalVariant`, and `kSimplifiedVariant`.

Selected curated Vietnamese definitions, Hán Việt readings, and usage examples written for the extension are in `src/background/caption-dictionary.ts` in the project source tree.

## Reproducing `entries.json.gz`

All text fields are normalized to Unicode NFC without collapsing distinct senses across sources:

```sh
curl -fsSL "https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz" -o cedict.gz
curl -fsSL "https://kaikki.org/viwiktionary/raw-wiktextract-data.jsonl.gz" -o viwiktionary.gz
curl -fsSL "https://raw.githubusercontent.com/ph0ngp/CVDICT/c379d909e308343a247e51619f7839a2060a271c/CVDICT.u8" -o CVDICT.u8
curl -fsSL "https://www.unicode.org/Public/18.0.0/ucd/Unihan.zip" -o Unihan.zip
python3 scripts/build-dictionary.py cedict.gz viwiktionary.gz CVDICT.u8 Unihan.zip public/dictionary/entries.json.gz
```

## SHA-256 Checksums

Source inputs:

```text
7c0cd568f6c5679328628d708895025af65af57ae93ef7ce2c0935f359628506  cedict.gz
79c0d3cd6e93cfcb66967a052c572ef854a826fd67f797596d09736cf9269a71  viwiktionary.gz
4dde4b204193efa9c192d7f7daeab1bb579c8ccd7c41ed90d1b6caee22ba0948  CVDICT.u8
4c93ea9c1f636451729a840978f1667a53886af37ba854fdcce109721c63d43e  Unihan.zip
```

Generated asset:

```text
7c7a86648fa926c3137515540bfdbeaafdf85a55fa2ac3c9c924b0d8067c44e5  public/dictionary/entries.json.gz
```
