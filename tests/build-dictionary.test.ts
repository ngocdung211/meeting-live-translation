import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, expect, it } from 'vitest';

const tempDirs: string[] = [];
const python = process.platform === 'win32' ? 'python' : 'python3';

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a minimal deterministic uncompressed ZIP archive in memory (no external zip binary needed). */
function createStoredZip(files: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.from(content, 'utf8');
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    localParts.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

it('merges CVDICT, CC-CEDICT, Wiktionary, and Unihan into NFC-normalized deterministic v2 JSON without collapsing senses', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dict-build-'));
  tempDirs.push(dir);

  const cedictPath = path.join(dir, 'cedict.gz');
  const wiktPath = path.join(dir, 'viwiktionary.gz');
  const cvdictPath = path.join(dir, 'CVDICT.u8');
  const unihanPath = path.join(dir, 'Unihan.zip');
  const outA = path.join(dir, 'out-a.json.gz');
  const outB = path.join(dir, 'out-b.json.gz');

  // NFD-decomposed Vietnamese in CVDICT & Wiktionary should normalize to NFC
  const nfdTiemNang = 'ti\u0065\u0302\u0300m n\u0103ng'; // tiềm năng in NFD
  const nfdTiem = 'ti\u0065\u0302\u0300m'; // tiềm in NFD

  fs.writeFileSync(
    cedictPath,
    zlib.gzipSync(
      [
        '潛力 潜力 [qian2 li4] /potential; latent capacity/',
        '行 行 [hang2] /row; line/',
        '行 行 [xing2] /to walk; to go/',
        '二線 二线 [er4 xian4] /second line of defense/secondary position/'
      ].join('\n')
    )
  );

  fs.writeFileSync(
    wiktPath,
    zlib.gzipSync(
      [
        JSON.stringify({
          word: '潛力',
          lang_code: 'zh',
          pos: 'noun',
          senses: [{ glosses: ['Sức mạnh tiềm tàng'] }]
        }),
        // Polyphonic homograph: must NOT blindly attach to 行
        JSON.stringify({
          word: '行',
          lang_code: 'zh',
          pos: 'verb',
          senses: [{ glosses: ['Đi'] }]
        })
      ].join('\n')
    )
  );

  fs.writeFileSync(
    cvdictPath,
    [
      `潛力 潜力 [qian2 li4] /${nfdTiemNang}/năng lực tiềm ẩn/`,
      '行 行 [hang2] /hàng/dòng/',
      '行 行 [xing2] /đi/được/',
      'USB記憶棒 USB记忆棒 [U S B ji4 yi4 bang4] /ổ flash USB/'
    ].join('\n')
  );

  fs.writeFileSync(
    unihanPath,
    createStoredZip({
      'Unihan_Readings.txt': [
        `U+6F5B\tkMandarin\tqián`,
        `U+6F5B\tkVietnamese\t${nfdTiem}`,
        `U+6F5B\tkDefinition\thide; hidden, secret, latent`,
        `U+6F5C\tkMandarin\tqián`,
        `U+6F5C\tkDefinition\thide; hidden, secret, latent`,
        `U+8C48\tkMandarin\tqǐ`,
        `U+8C48\tkVietnamese\tkhải`,
        `U+8C48\tkDefinition\thow? (canonical)`,
        `U+F900\tkDefinition\thow? (compat)`
      ].join('\n'),
      'Unihan_IRGSources.txt': [
        `U+6F5B\tkRSUnicode\t85.12`,
        `U+6F5B\tkTotalStrokes\t15`,
        `U+6F5C\tkRSUnicode\t85.12`,
        `U+6F5C\tkTotalStrokes\t15`,
        `U+8C48\tkRSUnicode\t151.3`,
        `U+8C48\tkTotalStrokes\t10`,
        `U+F900\tkRSUnicode\t151.3`,
        `U+F900\tkTotalStrokes\t10`
      ].join('\n'),
      'Unihan_Variants.txt': [
        `U+6F5C\tkTraditionalVariant\tU+6F5B`,
        `U+6F5B\tkSimplifiedVariant\tU+6F5C`
      ].join('\n')
    })
  );

  execFileSync(
    python,
    ['scripts/build-dictionary.py', cedictPath, wiktPath, cvdictPath, unihanPath, outA],
    { encoding: 'utf8' }
  );
  execFileSync(
    python,
    ['scripts/build-dictionary.py', cedictPath, wiktPath, cvdictPath, unihanPath, outB],
    { encoding: 'utf8' }
  );

  const bytesA = fs.readFileSync(outA);
  const bytesB = fs.readFileSync(outB);
  expect(createHash('sha256').update(bytesA).digest('hex')).toBe(
    createHash('sha256').update(bytesB).digest('hex')
  );

  const parsed = JSON.parse(zlib.gunzipSync(bytesA).toString('utf8'));
  expect(parsed.v).toBe(2);
  expect(Array.isArray(parsed.entries)).toBe(true);
  expect(typeof parsed.characters).toBe('object');

  const byTrad = new Map<string, unknown[]>(parsed.entries.map((row: unknown[]) => [row[0] as string, row]));

  // Both CVDICT senses + CC-CEDICT + Wiktionary preserved, normalized to NFC
  const qianli = byTrad.get('潛力')!;
  expect(qianli[1]).toBe('潜力');
  expect(qianli[2]).toEqual([['qian2 li4', ['potential; latent capacity'], ['tiềm năng', 'năng lực tiềm ẩn']]]);
  expect(qianli[3]).toEqual([['Sức mạnh tiềm tàng', 'Danh từ']]);

  // Polyphonic homograph keeps both readings & does not attach ambiguous Wiktionary gloss
  const xing = byTrad.get('行')!;
  expect(xing[2]).toEqual([
    ['hang2', ['row; line'], ['hàng', 'dòng']],
    ['xing2', ['to walk; to go'], ['đi', 'được']]
  ]);
  expect(xing[3]).toBeUndefined();

  // CC-CEDICT-only and CVDICT-only entries both preserved
  expect(byTrad.get('二線')![2]).toEqual([['er4 xian4', ['second line of defense', 'secondary position']]]);
  expect(byTrad.get('USB記憶棒')![2]).toEqual([['U S B ji4 yi4 bang4', [], ['ổ flash USB']]]);

  // Unihan character data normalized to NFC with variants preserved
  expect(parsed.characters['潛']).toEqual([
    'qián',
    'tiềm',
    '85.12',
    '15',
    'hide; hidden, secret, latent',
    '',
    '潜'
  ]);
  expect(parsed.characters['潜']).toEqual([
    'qián',
    '',
    '85.12',
    '15',
    'hide; hidden, secret, latent',
    '潛'
  ]);
  expect(parsed.characters['豈']).toEqual([
    'qǐ',
    'khải',
    '151.3',
    '10',
    'how? (canonical)'
  ]);
});

it('ingests capped Tatoeba cmn-vie examples and filtered Chinese Open Wordnet synonyms into deterministic v3 JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dict-build-v3-'));
  tempDirs.push(dir);

  const cedictPath = path.join(dir, 'cedict.gz');
  const wiktPath = path.join(dir, 'viwiktionary.gz');
  const cvdictPath = path.join(dir, 'CVDICT.u8');
  const unihanPath = path.join(dir, 'Unihan.zip');
  const cmnTsv = path.join(dir, 'cmn_sentences.tsv');
  const vieTsv = path.join(dir, 'vie_sentences.tsv');
  const linksTsv = path.join(dir, 'cmn-vie_links.tsv');
  const cowXml = path.join(dir, 'cow-1.1.xml');
  const outA = path.join(dir, 'out-v3-a.json.gz');
  const outB = path.join(dir, 'out-v3-b.json.gz');

  fs.writeFileSync(
    cedictPath,
    zlib.gzipSync(
      [
        '潛力 潜力 [qian2 li4] /potential; latent capacity/',
        '潛能 潜能 [qian2 neng2] /latent capability; potential/',
        '能力 能力 [neng2 li4] /capability; ability/',
        '學習 学习 [xue2 xi2] /to learn; to study/',
        '發 发 [fa1] /to send out; to emit/',
        '髮 发 [fa4] /hair/',
        '銀行 银行 [yin2 hang2] /bank/',
        '行 行 [xing2] /to walk; to go/'
      ].join('\n')
    )
  );
  fs.writeFileSync(wiktPath, zlib.gzipSync(''));
  fs.writeFileSync(
    cvdictPath,
    [
      '潛力 潜力 [qian2 li4] /tiềm năng/',
      '學習 学习 [xue2 xi2] /học tập/',
      '銀行 银行 [yin2 hang2] /ngân hàng/'
    ].join('\n')
  );
  fs.writeFileSync(
    unihanPath,
    createStoredZip({
      'Unihan_Readings.txt': 'U+6F5B\tkMandarin\tqián\nU+6F5B\tkVietnamese\ttiềm'
    })
  );

  // NFD Vietnamese in Tatoeba should normalize to NFC; 3 examples for 學習 should cap to 2
  const nfdHoc = 'ho\u0323c'; // học in NFD
  fs.writeFileSync(
    cmnTsv,
    [
      '10\tcmn\t我每天學習。',
      '11\tcmn\t大家一起学习中文。',
      '12\tcmn\t学习很有趣，我喜欢学习。',
      '13\tcmn\t我去银行。',
      '14\tcmn\t這個詞不在詞典裡。'
    ].join('\n')
  );
  fs.writeFileSync(
    vieTsv,
    [
      `20\tvie\tTôi ${nfdHoc} mỗi ngày.`,
      `21\tvie\tMọi người cùng ${nfdHoc} tiếng Trung.`,
      `22\tvie\t${nfdHoc} rất thú vị.`,
      '23\tvie\tTôi đi ngân hàng.',
      '24\tvie\tKhông có trong từ điển.'
    ].join('\n')
  );
  fs.writeFileSync(
    linksTsv,
    ['10\t20', '11\t21', '12\t22', '13\t23', '14\t24'].join('\n')
  );

  fs.writeFileSync(
    cowXml,
    `<?xml version="1.0" encoding="UTF-8"?>
<LexicalResource>
  <Lexicon id="cow" language="cmn-Hans" version="1.1">
    <LexicalEntry id="w1">
      <Lemma writtenForm="潜力" partOfSpeech="n"><Pronunciation>qian2 li4</Pronunciation></Lemma>
      <Sense id="s1" synset="cow-1-n" />
    </LexicalEntry>
    <LexicalEntry id="w2">
      <Lemma writtenForm="潜能" partOfSpeech="n"><Pronunciation>qian2 neng2</Pronunciation></Lemma>
      <Sense id="s2" synset="cow-1-n" />
    </LexicalEntry>
    <LexicalEntry id="w3">
      <Lemma writtenForm="不在词典" partOfSpeech="n"><Pronunciation>bu4 zai4</Pronunciation></Lemma>
      <Sense id="s3" synset="cow-1-n" />
    </LexicalEntry>
    <LexicalEntry id="w4">
      <Lemma writtenForm="能力" partOfSpeech="n"><Pronunciation>neng2 li4</Pronunciation></Lemma>
      <Sense id="s4" synset="cow-1-n" confidenceScore="0.5" />
    </LexicalEntry>
    <LexicalEntry id="w5">
      <Lemma writtenForm="发" partOfSpeech="v"><Pronunciation>fa1</Pronunciation></Lemma>
      <Sense id="s5" synset="cow-2-v" />
    </LexicalEntry>
    <LexicalEntry id="w6">
      <Lemma writtenForm="学习" partOfSpeech="v"><Pronunciation>xue2 xi2</Pronunciation></Lemma>
      <Sense id="s6" synset="cow-2-v" />
    </LexicalEntry>
    <LexicalEntry id="w7">
      <Lemma writtenForm="银行" partOfSpeech="n"><Pronunciation>yin2 hang2</Pronunciation></Lemma>
      <Sense id="s7" synset="cow-singleton-n" />
    </LexicalEntry>
    <Synset id="cow-1-n" partOfSpeech="n">
      <Definition>潜在的能力</Definition>
    </Synset>
    <Synset id="cow-2-v" partOfSpeech="v" />
    <Synset id="cow-singleton-n" partOfSpeech="n" />
  </Lexicon>
</LexicalResource>`
  );

  const args = [
    'scripts/build-dictionary.py',
    cedictPath,
    wiktPath,
    cvdictPath,
    unihanPath,
    outA,
    '--tatoeba-cmn',
    cmnTsv,
    '--tatoeba-vie',
    vieTsv,
    '--tatoeba-links',
    linksTsv,
    '--cow',
    cowXml,
    '--max-examples',
    '2'
  ];
  execFileSync(python, args, { encoding: 'utf8' });
  execFileSync(
    python,
    args.map((a) => (a === outA ? outB : a)),
    { encoding: 'utf8' }
  );

  const bytesA = fs.readFileSync(outA);
  const bytesB = fs.readFileSync(outB);
  expect(createHash('sha256').update(bytesA).digest('hex')).toBe(
    createHash('sha256').update(bytesB).digest('hex')
  );

  const parsed = JSON.parse(zlib.gunzipSync(bytesA).toString('utf8'));
  expect(parsed.v).toBe(3);

  const rowIdxByTrad = new Map<string, number>();
  parsed.entries.forEach((row: unknown[], idx: number) => {
    rowIdxByTrad.set(row[0] as string, idx);
  });

  // 學習 capped at 2 examples (shortest first) and NFC normalized; 行 does NOT falsely match inside 銀行
  const xuexiRefs: number[] = parsed.exampleRefs[String(rowIdxByTrad.get('學習'))];
  expect(xuexiRefs).toHaveLength(2);
  expect(xuexiRefs.map((i) => parsed.examples[i])).toEqual([
    ['我每天學習。', 'Tôi học mỗi ngày.'],
    ['大家一起学习中文。', 'Mọi người cùng học tiếng Trung.']
  ]);
  expect(parsed.exampleRefs[String(rowIdxByTrad.get('行'))]).toBeUndefined();
  const yinhangRefs: number[] = parsed.exampleRefs[String(rowIdxByTrad.get('銀行'))];
  expect(yinhangRefs.map((i) => parsed.examples[i])).toEqual([
    ['我去银行。', 'Tôi đi ngân hàng.']
  ]);

  // COW synsets: filtered to dictionary headwords, low-confidence excluded, singleton synset excluded, fa1 attached to 發 not 髮
  expect(parsed.synsets).toEqual([
    ['cow-1-n', 'n', [rowIdxByTrad.get('潛力'), rowIdxByTrad.get('潛能')], '潜在的能力'],
    ['cow-2-v', 'v', [rowIdxByTrad.get('學習'), rowIdxByTrad.get('發')]]
  ]);
});
