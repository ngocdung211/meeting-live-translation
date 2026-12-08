# Offline dictionary data

`entries.json.gz` is an adapted, combined dictionary distributed under the [Creative Commons Attribution-ShareAlike 4.0 International license](https://creativecommons.org/licenses/by-sa/4.0/).

- **CC-CEDICT**, maintained by its contributors and published by MDBG. Based on CEDICT by Paul Andrew Denisowski, copyright 1997 and 1998. Snapshot dated 2026-11-30 21:46:55 UTC. The [download page](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) provides the source archive under CC BY-SA 4.0. This adaptation groups records by traditional and simplified spellings and stores the Pinyin and glosses in compressed JSON.
- **Vietnamese Wiktionary contributors**, via Tatu Ylonen's Wiktextract and Kaikki. [Source wiki](https://vi.wiktionary.org) · [Extract](https://kaikki.org/viwiktionary/rawdata.html) from the dump dated 2026-10-02. The adaptation extracts Mandarin definitions with Vietnamese text and retains a part-of-speech tag where available and filters explicitly marked non-Mandarin senses. It attaches these glosses only to matching written forms with one distinct dictionary reading.

Selected Vietnamese definitions and usage examples written for the extension are in `src/background/caption-dictionary.ts` in the project source tree.

To reproduce with the two downloaded gzip source archives:

```sh
python3 scripts/build-dictionary.py cedict.gz viwiktionary.gz public/dictionary/entries.json.gz
```

Source file SHA-256:

```text
1d567b7523d9f8cdb71da33764ba541e3687f1804a1831687e1c8bbddd45ae4e  cedict.gz
1f0abd21982660b5fc2eff5eb3fbacbed2d9fe8f476af794dbed0d927ffb8187  viwiktionary.gz
```
