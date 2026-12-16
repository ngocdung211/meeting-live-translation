# Offline dictionary data

`entries.json.gz` is an adapted, combined Chinese–Vietnamese–English dictionary, character metadata, example sentence, and sense-linked synonym bundle. Lexical entries are distributed under the [Creative Commons Attribution-ShareAlike 4.0 International license](https://creativecommons.org/licenses/by-sa/4.0/), Unicode Unihan character properties are distributed under the [Unicode® Terms of Use / Unicode License V3](https://www.unicode.org/terms_of_use.html), Tatoeba example sentences are distributed under [Creative Commons Attribution 2.0 France (CC BY 2.0 FR)](https://creativecommons.org/licenses/by/2.0/fr/), and Chinese Open Wordnet synsets are distributed under the WordNet-style permissive license reproduced below.

## Sources & Licenses

- **CVDICT**, created by Phong Phan (`ph0ngp`) from CC-CEDICT, [GitHub repository](https://github.com/ph0ngp/CVDICT) (pinned commit `c379d909e308343a247e51619f7839a2060a271c`, dated `2024-12-02T17:46:19Z`, `122,591` entries). Distributed under **CC BY-SA 4.0**. Provides primary Chinese–Vietnamese definitions keyed by Traditional/Simplified spelling and Pinyin.
- **CC-CEDICT**, maintained by its contributors and published by MDBG. Based on CEDICT by Paul Andrew Denisowski, copyright 1997 and 1998. Snapshot dated `2026-12-15T21:47:50Z` (`125,591` entries). The [download page](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) and [export archive](https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz) provide the source under **CC BY-SA 4.0**. Stores Traditional/Simplified headwords, Pinyin, and English glosses.
- **Vietnamese Wiktionary contributors**, via Tatu Ylönen's Wiktextract and Kaikki. [Source wiki](https://vi.wiktionary.org) · [Raw extract](https://kaikki.org/viwiktionary/raw-wiktextract-data.jsonl.gz) (snapshot dated `2026-12-14`, **CC BY-SA 4.0**). Extracts Mandarin (`zh`/`cmn`) definitions with Vietnamese text and part-of-speech tags, filtering explicitly marked non-Mandarin senses and attaching only to unambiguous single-pronunciation written forms.
- **Unicode Unihan Database**, Unicode Character Database **Version 18.0.0** (dated `2026-07-31`), [pinned archive](https://www.unicode.org/Public/18.0.0/ucd/Unihan.zip). Distributed under the **Unicode® Terms of Use / Unicode License V3**. Extracts `kMandarin`, `kVietnamese` (**Hán Việt**), `kDefinition`, `kRSUnicode` (radical + residual strokes), `kTotalStrokes`, `kTraditionalVariant`, and `kSimplifiedVariant`.
- **Tatoeba (`cmn`–`vie`)**, maintained by [Tatoeba contributors](https://tatoeba.org). Weekly export snapshot dated `2026-12-12T06:38Z` (`cmn_sentences_detailed.tsv.bz2`, `vie_sentences_detailed.tsv.bz2`, `cmn-vie_links.tsv.bz2`, `798` direct `cmn`–`vie` pairs). Distributed under **CC BY 2.0 FR** (with contributor attribution in the source tables). Matched to dictionary headwords via maximal forward matching and capped at up to `3` attested example sentences per headword (`661` unique sentences across `1,422` dictionary entries).
- **Chinese Open Wordnet (COW)**, **Version 1.1** (`2026-10`), [GitHub repository](https://github.com/bond-lab/cow) · [pinned release archive `cow-1.1.tar.xz`](https://github.com/bond-lab/cow/releases/download/v1.1/cow-1.1.tar.xz) (`82,660` lexical entries, `46,189` synsets). Citation: Shan Wang and Francis Bond (2013), *Building the Chinese Open Wordnet (COW): Starting from Core Synsets*, IJCNLP 2013. Filtered to high-confidence (`confidenceScore` ≥ 1.0) senses whose lemmas appear in the dictionary, retaining `10,380` synsets containing at least two distinct dictionary headwords. Distributed under the **WordNet-style permissive license**:

  > Chinese Open Wordnet Copyright 2013, 2014 by Francis Bond and Shan Wang; 2015–2022 by Francis Bond and Luís Morgado da Costa; 2023–2026 by Francis Bond. All rights reserved. Permission to use, copy, modify and distribute this software and database and its documentation for any purpose and without fee or royalty is hereby granted, provided that the copyright notice, permission notice, and disclaimer appear in all copies. THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" WITHOUT REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED, INCLUDING WITHOUT LIMITATION ANY WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, OR NON-INFRINGEMENT.

Selected curated Vietnamese definitions, Hán Việt readings, and usage examples written for the extension are in `src/background/caption-dictionary.ts` in the project source tree.

## Reproducing `entries.json.gz`

All text fields are normalized to Unicode NFC without collapsing distinct senses across sources:

```sh
curl -fsSL "https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz" -o cedict.gz
curl -fsSL "https://kaikki.org/viwiktionary/raw-wiktextract-data.jsonl.gz" -o viwiktionary.gz
curl -fsSL "https://raw.githubusercontent.com/ph0ngp/CVDICT/c379d909e308343a247e51619f7839a2060a271c/CVDICT.u8" -o CVDICT.u8
curl -fsSL "https://www.unicode.org/Public/18.0.0/ucd/Unihan.zip" -o Unihan.zip
curl -fsSL "https://downloads.tatoeba.org/exports/per_language/cmn/cmn_sentences_detailed.tsv.bz2" -o cmn_sentences_detailed.tsv.bz2
curl -fsSL "https://downloads.tatoeba.org/exports/per_language/vie/vie_sentences_detailed.tsv.bz2" -o vie_sentences_detailed.tsv.bz2
curl -fsSL "https://downloads.tatoeba.org/exports/per_language/cmn/cmn-vie_links.tsv.bz2" -o cmn-vie_links.tsv.bz2
curl -fsSL "https://github.com/bond-lab/cow/releases/download/v1.1/cow-1.1.tar.xz" -o cow-1.1.tar.xz
python3 scripts/build-dictionary.py cedict.gz viwiktionary.gz CVDICT.u8 Unihan.zip public/dictionary/entries.json.gz \
  --tatoeba-cmn cmn_sentences_detailed.tsv.bz2 \
  --tatoeba-vie vie_sentences_detailed.tsv.bz2 \
  --tatoeba-links cmn-vie_links.tsv.bz2 \
  --cow cow-1.1.tar.xz \
  --max-examples 3
```

## SHA-256 Checksums

Source inputs:

```text
7c0cd568f6c5679328628d708895025af65af57ae93ef7ce2c0935f359628506  cedict.gz
79c0d3cd6e93cfcb66967a052c572ef854a826fd67f797596d09736cf9269a71  viwiktionary.gz
4dde4b204193efa9c192d7f7daeab1bb579c8ccd7c41ed90d1b6caee22ba0948  CVDICT.u8
4c93ea9c1f636451729a840978f1667a53886af37ba854fdcce109721c63d43e  Unihan.zip
aa78ac9fe4686e3a2b366251d5d1d4a84caa0b05b3a8a96aa4d833893b6171ed  cmn_sentences_detailed.tsv.bz2
fe7baa395aac3c5930e5d8afa7f05790e6e647af3edc2acc84e75ec3b49e6563  vie_sentences_detailed.tsv.bz2
bd1db1ec9741ae918c62b2fd41b5b569c0e3be44b222a9a9d417a928d7d2d26c  cmn-vie_links.tsv.bz2
93e9357dda50a38ce626904c2229479afa177df74d9c504aebfeba06ff2f241e  cow-1.1.tar.xz
```

Generated asset (`7.6 MB`):

```text
692a66f22cbcdb2d0cf72fbb65fca1d6035dbf3fcc2527b49a5481b7033bc27e  public/dictionary/entries.json.gz
```

## Editorial phrase supplement

The extension contributors provide original Vietnamese glosses for the compound 換來 and its attributive form 換來的 under CC BY-SA 4.0. Both forms occur in the driver’s license example in [issue 11](https://github.com/ngocdung211/meeting-live-translation/issues/11). The loader indexes both scripts after loading the base bundle. Rebuild with npm run build from the repository root. The compressed asset stays unchanged.

SHA-256 of src/background/editorial-phrases.ts is 0d285e7898888558e59cfb113fdfe459e3c20fe1c5c873f7ee30f56c979b142a.
