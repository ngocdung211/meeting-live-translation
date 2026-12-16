"""Merge CC-CEDICT, Vietnamese Wiktionary, CVDICT, and Unihan for offline lookup."""

import argparse
import collections
import gzip
import json
import re
import unicodedata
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
    """Open plain UTF-8 or gzip-compressed text source."""
    if path.suffix == '.gz':
        return gzip.open(path, 'rt', encoding='utf-8')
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


def build_dictionary(
    cedict_path: Path,
    wiktionary_path: Path,
    cvdict_path: Path,
    unihan_path: Path,
    output_path: Path,
) -> None:
    """Write a deterministic v2 gzip dictionary bundle with merged lexical and Unihan data."""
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

    payload = {'v': 2, 'entries': rows, 'characters': characters}
    encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(gzip.compress(encoded, mtime=0))
    print(
        f'{len(rows):,} headwords, {cvdict_matched:,} CVDICT entries, '
        f'{wikt_matched:,} aligned Wiktionary glosses, {len(characters):,} Unihan characters'
    )


def main() -> None:
    """Parse local snapshot paths and build the unified offline dictionary asset."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cedict', type=Path)
    parser.add_argument('viwiktionary', type=Path)
    parser.add_argument('cvdict', type=Path)
    parser.add_argument('unihan', type=Path)
    parser.add_argument('output', type=Path)
    options = parser.parse_args()
    build_dictionary(
        options.cedict,
        options.viwiktionary,
        options.cvdict,
        options.unihan,
        options.output,
    )


if __name__ == '__main__':
    main()
