"""Combine downloaded CC-CEDICT and Vietnamese Wiktionary data for offline lookup."""

import argparse
import collections
import gzip
import json
import re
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


def read_cedict(path):
    """Return definitions indexed by the two written forms and pronunciation."""
    entries = collections.defaultdict(lambda: collections.defaultdict(list))
    with gzip.open(path, 'rt', encoding='utf-8') as source:
        for line in source:
            match = CEDICT_ROW.fullmatch(line.strip())
            if match is None:
                continue
            traditional, simplified, pinyin, definitions = match.groups()
            readings = entries[traditional, simplified]
            for definition in definitions.split('/'):
                if definition and definition not in readings[pinyin]:
                    readings[pinyin].append(definition)
    return entries


def read_vietnamese_glosses(path):
    """Collect Mandarin glosses with explicit Vietnamese content."""
    entries = collections.defaultdict(list)
    with gzip.open(path, 'rt', encoding='utf-8') as source:
        for line in source:
            entry = json.loads(line)
            if entry.get('lang_code') != 'zh' or NON_MANDARIN_TAGS.intersection(entry.get('tags', [])):
                continue
            part = PARTS_OF_SPEECH.get(entry.get('pos'))
            for sense in entry.get('senses', []):
                if NON_MANDARIN_TAGS.intersection(sense.get('tags', [])):
                    continue
                for gloss in sense.get('glosses', []):
                    gloss = gloss.strip().rstrip('.').strip()
                    if not DIALECT.match(gloss) and gloss != entry['word'] and re.search(r'[A-Za-zÀ-ỹ]', gloss):
                        item = [gloss, part]
                        if item not in entries[entry['word']]:
                            entries[entry['word']].append(item)
    return entries


def build_dictionary(cedict_path, wiktionary_path, output_path):
    """Write a deterministic gzip snapshot with safe cross-source alignments."""
    dictionary = read_cedict(cedict_path)
    vietnamese = read_vietnamese_glosses(wiktionary_path)
    # A spelling without reliably matched Pinyin must not attach to a homograph.
    pronunciations = collections.defaultdict(set)
    for (traditional, simplified), readings in dictionary.items():
        for form in (traditional, simplified):
            pronunciations[form].update(readings)

    rows = []
    matched = 0
    for (traditional, simplified), readings in sorted(dictionary.items()):
        row = [traditional, simplified, list(readings.items())]
        if len(pronunciations[traditional] | pronunciations[simplified]) == 1:
            glosses = vietnamese.get(traditional) or vietnamese.get(simplified)
            if glosses:
                row.append(glosses)
                matched += 1
        rows.append(row)
    encoded = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    output_path.write_bytes(gzip.compress(encoded, mtime=0))
    print(f'{len(rows):,} headwords, {matched:,} aligned Vietnamese glosses')


def main():
    """Parse local snapshot paths and build the extension asset."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cedict', type=Path)
    parser.add_argument('viwiktionary', type=Path)
    parser.add_argument('output', type=Path)
    options = parser.parse_args()
    build_dictionary(options.cedict, options.viwiktionary, options.output)


if __name__ == '__main__':
    main()
