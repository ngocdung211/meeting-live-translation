"""Merge CC-CEDICT, Vietnamese Wiktionary, CVDICT, and Unihan for offline lookup."""

from __future__ import annotations

import argparse
import bz2
import collections
import gzip
import json
import re
import tarfile
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path


CEDICT_ROW = re.compile(r'(\S+) (\S+) \[\[?([^\]]+)\]\]? /(.+)/')
DIALECT = re.compile(
    r'^(?:\([^)]*(?:hokkien|cantonese|quảng đông|min nan|mân nam|hakka|tiều châu|teochew|'
    r'ngô ngữ|shanghainese|fuzhou|gan|xiang|hak[ -]ka|triều châu|khách gia)[^)]*\))',
    re.IGNORECASE,
)
NON_MANDARIN_TAGS = {
    'Cantonese', 'Hakka', 'Hokkien', 'Min-Nan', 'Teochew', 'Wu', 'Shanghainese', 'Fuzhou',
}
PARTS_OF_SPEECH = {
    'adj': 'Tính từ',
    'adv': 'Phó từ',
    'conj': 'Liên từ',
    'det': 'Từ hạn định',
    'intj': 'Thán từ',
    'noun': 'Danh từ',
    'num': 'Số từ',
    'pron': 'Đại từ',
    'verb': 'Động từ',
}
UNIHAN_FIELDS = {
    'kMandarin',
    'kVietnamese',
    'kDefinition',
    'kRSUnicode',
    'kTotalStrokes',
    'kTraditionalVariant',
    'kSimplifiedVariant',
}


def nfc(text: str) -> str:
    """Return text normalized to Unicode NFC."""
    return unicodedata.normalize('NFC', text)


def open_text_source(path: Path):
    """Open plain UTF-8, gzip, or bzip2-compressed text source."""
    if path.suffix == '.gz':
        return gzip.open(path, 'rt', encoding='utf-8')
    if path.suffix == '.bz2':
        return bz2.open(path, 'rt', encoding='utf-8')
    return open(path, 'rt', encoding='utf-8')


def read_cedict_like(path: Path) -> dict[tuple[str, str], dict[str, list[str]]]:
    """Read a CEDICT-format file (CC-CEDICT or CVDICT) indexed by (trad, simp) and pinyin."""
    entries: dict[tuple[str, str], dict[str, list[str]]] = collections.defaultdict(
        lambda: collections.defaultdict(list)
    )
    with open_text_source(path) as source:
        for line in source:
            match = CEDICT_ROW.fullmatch(line.strip())
            if match is None:
                continue
            traditional, simplified, pinyin, definitions = (nfc(part) for part in match.groups())
            readings = entries[(traditional, simplified)]
            for definition in definitions.split('/'):
                cleaned = definition.strip()
                if cleaned and cleaned not in readings[pinyin]:
                    readings[pinyin].append(cleaned)
    return entries


def read_vietnamese_glosses(path: Path) -> dict[str, list[list[str | None]]]:
    """Collect Mandarin glosses with explicit Vietnamese content normalized to NFC."""
    entries: dict[str, list[list[str | None]]] = collections.defaultdict(list)
    with open_text_source(path) as source:
        for line in source:
            entry = json.loads(line)
            if entry.get('lang_code') not in ('zh', 'cmn') or NON_MANDARIN_TAGS.intersection(
                entry.get('tags', [])
            ):
                continue
            word = nfc(entry['word'])
            part = PARTS_OF_SPEECH.get(entry.get('pos'))
            for sense in entry.get('senses', []):
                if NON_MANDARIN_TAGS.intersection(sense.get('tags', [])):
                    continue
                for gloss in sense.get('glosses', []):
                    cleaned = nfc(gloss.strip().rstrip('.').strip())
                    if (
                        not DIALECT.match(cleaned)
                        and cleaned != word
                        and re.search(r'[A-Za-zÀ-ỹ]', cleaned)
                    ):
                        item: list[str | None] = [cleaned, part]
                        if item not in entries[word]:
                            entries[word].append(item)
    return entries


def decode_unihan_codepoints(value: str, self_char: str) -> str:
    """Decode space-separated U+XXXX Unihan variant tokens, excluding self-references."""
    chars: list[str] = []
    for token in value.split():
        codepoint = token.split('<', 1)[0]
        if not codepoint.startswith('U+'):
            continue
        char = nfc(chr(int(codepoint[2:], 16)))
        if char != self_char and char not in chars:
            chars.append(char)
    return ''.join(chars)


def read_unihan(path: Path) -> dict[str, list[str]]:
    """Extract NFC-normalized readings, Hán Việt, radical, strokes, and variants from Unihan.zip."""
    raw_chars: dict[str, dict[str, str]] = collections.defaultdict(dict)
    target_files = ('Unihan_Readings.txt', 'Unihan_IRGSources.txt', 'Unihan_Variants.txt')
    with zipfile.ZipFile(path) as archive:
        available = set(archive.namelist())
        for filename in target_files:
            if filename not in available:
                continue
            with archive.open(filename) as handle:
                for raw_line in handle:
                    line = raw_line.decode('utf-8').strip()
                    if not line or line.startswith('#'):
                        continue
                    parts = line.split('\t')
                    if len(parts) != 3:
                        continue
                    codepoint, field, value = parts
                    if field not in UNIHAN_FIELDS or not codepoint.startswith('U+'):
                        continue
                    raw_char = chr(int(codepoint[2:], 16))
                    char = nfc(raw_char)
                    normalized_val = nfc(value)
                    # Canonical codepoints take precedence over CJK Compatibility Ideographs that NFC-fold to them.
                    if raw_char == char:
                        raw_chars[char][field] = normalized_val
                    else:
                        raw_chars[char].setdefault(field, normalized_val)

    characters: dict[str, list[str]] = {}
    for char, fields in sorted(raw_chars.items()):
        trad_variants = decode_unihan_codepoints(fields.get('kTraditionalVariant', ''), char)
        simp_variants = decode_unihan_codepoints(fields.get('kSimplifiedVariant', ''), char)
        record = [
            fields.get('kMandarin', ''),
            fields.get('kVietnamese', ''),
            fields.get('kRSUnicode', ''),
            fields.get('kTotalStrokes', ''),
            fields.get('kDefinition', ''),
            trad_variants,
            simp_variants,
        ]
        # Trim trailing empty strings to keep the serialized asset compact.
        while record and record[-1] == '':
            record.pop()
        if record:
            characters[char] = record
    return characters


def merge_reading_sources(
    cedict_readings: dict[str, list[str]],
    cvdict_readings: dict[str, list[str]],
) -> list[list]:
    """Merge CC-CEDICT and CVDICT readings for one headword pair without collapsing senses."""
    cv_by_lower = {pinyin.lower(): (pinyin, defs) for pinyin, defs in cvdict_readings.items()}
    merged: list[list] = []
    matched_lower: set[str] = set()

    for pinyin, en_defs in cedict_readings.items():
        lower_pinyin = pinyin.lower()
        matched_lower.add(lower_pinyin)
        cv_match = cv_by_lower.get(lower_pinyin)
        if cv_match:
            merged.append([pinyin, en_defs, cv_match[1]])
        else:
            merged.append([pinyin, en_defs])

    for pinyin, vi_defs in cvdict_readings.items():
        if pinyin.lower() not in matched_lower:
            merged.append([pinyin, [], vi_defs])

    return merged


def _is_variant_only_row(row: list) -> bool:
    """Return True if every reading in a DataRow only contains cross-reference variant glosses."""
    return all(
        len(reading[1]) > 0
        and all(re.match(r'^(?:old |archaic )?variant of ', gloss) for gloss in reading[1])
        for reading in row[2]
    )


def _segment_headwords(text: str, headword_set: set[str], max_len: int) -> list[str]:
    """Segment Chinese sentence using greedy longest-match over dictionary headwords."""
    tokens: list[str] = []
    idx = 0
    length = len(text)
    while idx < length:
        matched: str | None = None
        for span_len in range(min(max_len, length - idx), 0, -1):
            candidate = text[idx:idx + span_len]
            if candidate in headword_set:
                matched = candidate
                break
        if matched:
            tokens.append(matched)
            idx += len(matched)
        else:
            idx += 1
    return tokens


def read_tatoeba_examples(
    cmn_path: Path,
    vie_path: Path,
    links_path: Path,
    rows: list[list],
    max_examples: int = 3,
) -> tuple[list[list[str]], dict[str, list[int]]]:
    """Extract capped NFC-normalized cmn-vie Tatoeba pairs matched to dictionary headwords."""
    cmn_sentences: dict[str, str] = {}
    with open_text_source(cmn_path) as handle:
        for line in handle:
            parts = line.rstrip('\n').split('\t')
            if len(parts) < 3:
                continue
            text = nfc(parts[2].strip())
            if text:
                cmn_sentences[parts[0]] = text

    vie_sentences: dict[str, str] = {}
    with open_text_source(vie_path) as handle:
        for line in handle:
            parts = line.rstrip('\n').split('\t')
            if len(parts) < 3:
                continue
            text = nfc(parts[2].strip())
            if text:
                vie_sentences[parts[0]] = text

    pairs: list[tuple[int, int, int, str, str]] = []
    with open_text_source(links_path) as handle:
        for line in handle:
            parts = line.strip().split('\t')
            if len(parts) < 2:
                continue
            cmn_id, vie_id = parts[0], parts[1]
            cmn_text = cmn_sentences.get(cmn_id)
            vie_text = vie_sentences.get(vie_id)
            if not cmn_text or not vie_text:
                continue
            try:
                cmn_num = int(cmn_id)
                vie_num = int(vie_id)
            except ValueError:
                continue
            pairs.append((len(cmn_text), cmn_num, vie_num, cmn_text, vie_text))

    # Shortest sentences first, breaking ties deterministically by numeric Tatoeba IDs.
    pairs.sort()

    headword_set: set[str] = set()
    hw_to_indices: dict[str, list[int]] = collections.defaultdict(list)
    max_len = 1
    for idx, row in enumerate(rows):
        traditional, simplified = row[0], row[1]
        headword_set.add(traditional)
        headword_set.add(simplified)
        max_len = max(max_len, len(traditional), len(simplified))
        hw_to_indices[traditional].append(idx)
        if simplified != traditional:
            hw_to_indices[simplified].append(idx)

    sentences: list[list[str]] = []
    sentence_to_idx: dict[tuple[str, str], int] = {}
    refs_by_row: dict[int, list[int]] = collections.defaultdict(list)

    for _, _, _, cmn_text, vie_text in pairs:
        matched_rows: set[int] = set()
        for token in _segment_headwords(cmn_text, headword_set, max_len):
            candidates = hw_to_indices[token]
            if len(candidates) == 1:
                matched_rows.add(candidates[0])
            elif len(token) >= 2:
                # Multiple traditional variants for the same multi-char simplified word share the sense.
                matched_rows.update(candidates)
            else:
                exact_trad = [idx for idx in candidates if rows[idx][0] == token]
                if len(exact_trad) == 1 and len({rows[idx][0] for idx in candidates}) == 1:
                    matched_rows.add(exact_trad[0])

        for row_idx in sorted(matched_rows):
            row_refs = refs_by_row[row_idx]
            if len(row_refs) >= max_examples:
                continue
            if any(sentences[ex_idx][0] == cmn_text for ex_idx in row_refs):
                continue
            pair_key = (cmn_text, vie_text)
            if pair_key not in sentence_to_idx:
                sentence_to_idx[pair_key] = len(sentences)
                sentences.append([cmn_text, vie_text])
            row_refs.append(sentence_to_idx[pair_key])

    return sentences, {str(row_idx): refs for row_idx, refs in sorted(refs_by_row.items())}


def _load_cow_xml_root(path: Path) -> ET.Element:
    """Parse Chinese Open Wordnet WN-LMF XML from a plain .xml file or .tar.xz archive."""
    if path.name.endswith('.tar.xz') or path.suffix == '.xz':
        with tarfile.open(path, 'r:xz') as archive:
            xml_members = [m for m in archive.getmembers() if m.isfile() and m.name.endswith('.xml')]
            if not xml_members:
                raise FileNotFoundError(f'No XML file found in COW archive: {path}')
            extracted = archive.extractfile(xml_members[0])
            if extracted is None:
                raise FileNotFoundError(f'Unable to read {xml_members[0].name} from {path}')
            return ET.parse(extracted).getroot()
    return ET.parse(path).getroot()


def read_cow_synsets(path: Path, rows: list[list]) -> list[list]:
    """Extract sense-linked Chinese Open Wordnet synsets filtered to dictionary headwords."""
    root = _load_cow_xml_root(path)
    lexicon = root.find('Lexicon')
    if lexicon is None:
        return []

    simp_to_indices: dict[str, list[int]] = collections.defaultdict(list)
    for idx, row in enumerate(rows):
        simp_to_indices[row[1]].append(idx)

    synset_defs: dict[str, str] = {}
    for synset_el in lexicon.findall('Synset'):
        synset_id = synset_el.attrib.get('id', '').strip()
        if not synset_id:
            continue
        def_el = synset_el.find('Definition')
        if def_el is not None and def_el.text:
            cleaned_def = nfc(def_el.text.strip())
            if cleaned_def:
                synset_defs[synset_id] = cleaned_def

    synset_members: dict[str, set[int]] = collections.defaultdict(set)
    for entry_el in lexicon.findall('LexicalEntry'):
        lemma_el = entry_el.find('Lemma')
        if lemma_el is None:
            continue
        written_form = nfc(lemma_el.attrib.get('writtenForm', '').strip())
        if not written_form or written_form not in simp_to_indices:
            continue

        candidates = simp_to_indices[written_form]
        target_indices: list[int] = []
        if len(candidates) == 1:
            target_indices = candidates
        else:
            prons = {
                nfc(p.text.strip()).lower()
                for p in lemma_el.findall('Pronunciation')
                if p.text and p.text.strip()
            }
            matched = [
                idx
                for idx in candidates
                if any(reading[0].lower() in prons for reading in rows[idx][2])
            ]
            pool = matched if matched else candidates
            non_variant = [idx for idx in pool if not _is_variant_only_row(rows[idx])]
            if len(non_variant) == 1:
                target_indices = non_variant
            elif len(written_form) >= 2 and matched:
                target_indices = matched
            elif len(written_form) >= 2 and non_variant:
                target_indices = non_variant

        if not target_indices:
            continue

        for sense_el in entry_el.findall('Sense'):
            confidence = sense_el.attrib.get('confidenceScore')
            if confidence is not None:
                try:
                    if float(confidence) < 1.0:
                        continue
                except ValueError:
                    continue
            synset_id = sense_el.attrib.get('synset', '').strip()
            if synset_id:
                synset_members[synset_id].update(target_indices)

    synsets: list[list] = []
    for synset_el in lexicon.findall('Synset'):
        synset_id = synset_el.attrib.get('id', '').strip()
        members = sorted(synset_members.get(synset_id, set()))
        # Skip singleton synsets or synsets that collapse to a single simplified headword.
        if len({rows[idx][1] for idx in members}) < 2:
            continue
        pos = nfc(synset_el.attrib.get('partOfSpeech', '').strip())
        record: list = [synset_id, pos, members]
        if synset_id in synset_defs:
            record.append(synset_defs[synset_id])
        synsets.append(record)

    return synsets


def build_dictionary(
    cedict_path: Path,
    wiktionary_path: Path,
    cvdict_path: Path,
    unihan_path: Path,
    output_path: Path,
    *,
    tatoeba_cmn: Path | None = None,
    tatoeba_vie: Path | None = None,
    tatoeba_links: Path | None = None,
    cow_path: Path | None = None,
    max_examples: int = 3,
) -> None:
    """Write a deterministic gzip dictionary bundle with merged lexical, Unihan, example, and synonym data."""
    cedict = read_cedict_like(cedict_path)
    cvdict = read_cedict_like(cvdict_path)
    vietnamese = read_vietnamese_glosses(wiktionary_path)
    characters = read_unihan(unihan_path)

    all_keys = sorted(set(cedict.keys()) | set(cvdict.keys()))
    # A Wiktionary spelling without Pinyin must not attach to a polyphonic homograph.
    pronunciations: dict[str, set[str]] = collections.defaultdict(set)
    for key in all_keys:
        traditional, simplified = key
        for source in (cedict.get(key, {}), cvdict.get(key, {})):
            for pinyin in source:
                pronunciations[traditional].add(pinyin.lower())
                pronunciations[simplified].add(pinyin.lower())

    rows: list[list] = []
    wikt_matched = 0
    cvdict_matched = 0
    for key in all_keys:
        traditional, simplified = key
        merged_readings = merge_reading_sources(cedict.get(key, {}), cvdict.get(key, {}))
        if any(len(item) >= 3 and item[2] for item in merged_readings):
            cvdict_matched += 1
        row: list = [traditional, simplified, merged_readings]
        if len(pronunciations[traditional] | pronunciations[simplified]) == 1:
            glosses = vietnamese.get(traditional) or vietnamese.get(simplified)
            if glosses:
                row.append(glosses)
                wikt_matched += 1
        rows.append(row)

    has_tatoeba = any(p is not None for p in (tatoeba_cmn, tatoeba_vie, tatoeba_links))
    if has_tatoeba and not all(p is not None for p in (tatoeba_cmn, tatoeba_vie, tatoeba_links)):
        raise ValueError('All three --tatoeba-cmn, --tatoeba-vie, and --tatoeba-links flags must be provided together')

    has_extras = has_tatoeba or cow_path is not None
    payload: dict = {'v': 3 if has_extras else 2, 'entries': rows, 'characters': characters}

    examples_count = 0
    example_entries_count = 0
    synsets_count = 0
    if has_tatoeba and tatoeba_cmn and tatoeba_vie and tatoeba_links:
        examples, example_refs = read_tatoeba_examples(
            tatoeba_cmn, tatoeba_vie, tatoeba_links, rows, max_examples=max_examples
        )
        payload['examples'] = examples
        payload['exampleRefs'] = example_refs
        examples_count = len(examples)
        example_entries_count = len(example_refs)

    if cow_path is not None:
        synsets = read_cow_synsets(cow_path, rows)
        payload['synsets'] = synsets
        synsets_count = len(synsets)

    encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(gzip.compress(encoded, mtime=0))
    print(
        f'{len(rows):,} headwords, {cvdict_matched:,} CVDICT entries, '
        f'{wikt_matched:,} aligned Wiktionary glosses, {len(characters):,} Unihan characters, '
        f'{examples_count:,} Tatoeba sentences ({example_entries_count:,} entries), '
        f'{synsets_count:,} COW synsets'
    )


def main() -> None:
    """Parse local snapshot paths and build the unified offline dictionary asset."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cedict', type=Path)
    parser.add_argument('viwiktionary', type=Path)
    parser.add_argument('cvdict', type=Path)
    parser.add_argument('unihan', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--tatoeba-cmn', type=Path, default=None)
    parser.add_argument('--tatoeba-vie', type=Path, default=None)
    parser.add_argument('--tatoeba-links', type=Path, default=None)
    parser.add_argument('--cow', type=Path, default=None)
    parser.add_argument('--max-examples', type=int, default=3)
    options = parser.parse_args()
    build_dictionary(
        options.cedict,
        options.viwiktionary,
        options.cvdict,
        options.unihan,
        options.output,
        tatoeba_cmn=options.tatoeba_cmn,
        tatoeba_vie=options.tatoeba_vie,
        tatoeba_links=options.tatoeba_links,
        cow_path=options.cow,
        max_examples=options.max_examples,
    )


if __name__ == '__main__':
    main()
