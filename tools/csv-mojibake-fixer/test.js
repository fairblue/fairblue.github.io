'use strict';
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const m = html.match(/<script>\n([\s\S]*?)<\/script>/);
const mod = { exports: {} };
new Function('module', 'exports', m[1])(mod, mod.exports);
const CsvFix = mod.exports;

let pass = 0, fail = 0;
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log(`ok - ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL - ${name}: ${e && e.message ? e.message : e}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error((msg || 'assertEqual failed') + ` expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`);
  }
}

test('HTML contains six fixed design tokens after whitespace removal', () => {
  const compact = html.replace(/\s+/g, '');
  const tokens = [
    '--bg:#F5F5F7',
    '--paper:#FFFFFF',
    '--ink:#1D1D1F',
    '--sub:#6E6E73',
    '--line:#D2D2D7',
    '--accent:#0066CC'
  ];
  for (const t of tokens) {
    assert(compact.includes(t), `missing token: ${t}`);
  }
});

test('HTML excludes box-shadow and gradient(', () => {
  assert(!html.includes('box-shadow'), 'box-shadow found');
  assert(!html.includes('gradient('), 'gradient( found');
});

test('HTML includes OGP, Twitter card and goatcounter', () => {
  for (const t of ['og:title', 'og:image', 'twitter:card', 'fairblue.goatcounter.com']) {
    assert(html.includes(t), `missing: ${t}`);
  }
});

test('HTML includes prices, free note and contact email', () => {
  for (const t of ['¥49,800', '¥9,800', '料金は発生しません', 'velvet-orbit-317@muse.ai']) {
    assert(html.includes(t), `missing: ${t}`);
  }
});

test('makeSampleBytes decodes as shift_jis with customer name', () => {
  const s = CsvFix.makeSampleBytes();
  assert(s && s.bytes, 'no sample bytes');
  const cand = CsvFix.decodeCandidates(s.bytes);
  assert(cand.length > 0, 'no candidates');
  assertEqual(cand[0].encoding, 'shift_jis');
  assert(cand[0].text.includes('顧客名'), 'sample text missing 顧客名');
});

test('UTF-8 bytes first candidate is utf-8', () => {
  const bytes = new TextEncoder().encode('名前,金額\n田中,1000\n');
  const cand = CsvFix.decodeCandidates(bytes);
  assert(cand.length > 0, 'no candidates');
  assertEqual(cand[0].encoding, 'utf-8');
});

test('UTF-16LE BOM bytes first candidate is utf-16le and hasBom true', () => {
  const str = '名前,金額\n田中,1000\n';
  const arr = [0xFF, 0xFE];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    arr.push(code & 0xFF, (code >> 8) & 0xFF);
  }
  const bytes = new Uint8Array(arr);
  const cand = CsvFix.decodeCandidates(bytes);
  assert(cand.length > 0, 'no candidates');
  assertEqual(cand[0].encoding, 'utf-16le');
  assertEqual(CsvFix.hasBom(bytes, 'utf-16le'), true, 'BOM not detected');
});

test('EUC-JP known bytes first candidate is euc-jp', () => {
  const bytes = new Uint8Array([0xCC,0xBE,0xC1,0xB0,0x2C,0xB6,0xE2,0xB3,0xDB,0x0A]);
  const cand = CsvFix.decodeCandidates(bytes);
  assert(cand.length > 0, 'no candidates');
  assertEqual(cand[0].encoding, 'euc-jp');
});

test('ASCII-like bytes are not misdetected as utf-16le', () => {
  const bytes = new TextEncoder().encode('id,name,price\n1,apple,100\n');
  const cand = CsvFix.decodeCandidates(bytes);
  assert(cand.length > 0, 'no candidates');
  assert(cand[0].encoding !== 'utf-16le', 'ascii misdetected as utf-16le');
});

test('scoreMojibake is lower for clean text than mojibake example', () => {
  const clean = CsvFix.scoreMojibake('こんにちは、東京です');
  const moji = CsvFix.scoreMojibake(CsvFix.makeMojibakeExample());
  assert(clean < moji, `scores not expected: clean=${clean}, mojibake=${moji}`);
});

test('detectDelimiter chooses comma, tab and semicolon', () => {
  assertEqual(CsvFix.detectDelimiter('a,b,c\n1,2,3\n'), ',', 'comma');
  assertEqual(CsvFix.detectDelimiter('a\tb\n1\t2\n'), '\t', 'tab');
  assertEqual(CsvFix.detectDelimiter('a;b\n1;2\n'), ';', 'semicolon');
});

test('parseCsv handles quoted comma, escaped quotes, quoted newline and trailing empty line removal', () => {
  const rows = CsvFix.parseCsv('a,"b,c","d""e"\n"f\n g",h\n', ',');
  assert(Array.isArray(rows), 'rows not array');
  assertEqual(rows.length, 2, 'rows length');
  assertEqual(rows[0].length, 3, 'row0 length');
  assertEqual(rows[0][0], 'a', 'row0 col0');
  assertEqual(rows[0][1], 'b,c', 'quoted comma');
  assertEqual(rows[0][2], 'd"e', 'escaped quote');
  assertEqual(rows[1].length, 2, 'row1 length');
  assertEqual(rows[1][0], 'f\n g', 'quoted newline');
  assertEqual(rows[1][1], 'h', 'row1 col1');
});

test('repairPastedText repairs makeMojibakeExample to EXAMPLE_SOURCE', () => {
  const r = CsvFix.repairPastedText(CsvFix.makeMojibakeExample());
  assert(r && r.ok === true, 'not ok');
  assertEqual(r.text, CsvFix.EXAMPLE_SOURCE, 'repaired text mismatch');
});

test('repairPastedText handles Latin-1 and Windows-1252 mojibake, rejects clean text', () => {
  const utf8Bytes = new TextEncoder().encode('こんにちは');
  let latin1 = '';
  for (const b of utf8Bytes) latin1 += String.fromCharCode(b);
  const r1 = CsvFix.repairPastedText(latin1);
  assert(r1 && r1.ok === true, 'latin1 not ok');
  assertEqual(r1.text, 'こんにちは', 'latin1 text');

  const r2 = CsvFix.repairPastedText('æ—¥æœ¬èªž');
  assert(r2 && r2.ok === true, 'windows1252 not ok');
  assertEqual(r2.text, '日本語', 'windows1252 text');

  const r3 = CsvFix.repairPastedText('これは普通の文です');
  assert(r3 && r3.ok === false, 'normal text should not repair');
});

test('encodeShiftJis roundtrips Japanese and rejects emoji', () => {
  const sjis = CsvFix.encodeShiftJis('顧客名');
  assert(sjis && sjis instanceof Uint8Array && sjis.length > 0, 'not encoded');
  assertEqual(new TextDecoder('shift_jis').decode(sjis), '顧客名', 'shift_jis roundtrip');
  assertEqual(CsvFix.encodeShiftJis('顧客名😊'), null, 'emoji should fail');
});

test('buildDownloadText has single leading BOM', () => {
  const dl = CsvFix.buildDownloadText('abc');
  assertEqual(dl[0], '\uFEFF', 'BOM missing');
  assertEqual(dl.indexOf('\uFEFF', 1), -1, 'duplicate BOM');
});

test('decodeCandidates returns 5 candidates in non-decreasing score order', () => {
  const cands = CsvFix.decodeCandidates(new TextEncoder().encode('a,b\n1,2\n'));
  assertEqual(cands.length, 5, 'candidate count');
  for (let i = 0; i < cands.length - 1; i++) {
    assert(cands[i].score <= cands[i + 1].score, `score not monotonic at ${i}: ${cands[i].score} > ${cands[i + 1].score}`);
  }
});

test('innerHTML assignments are only empty string clears', () => {
  const assignments = html.matchAll(/\binnerHTML\s*=\s*(?<rhs>[^;\n]+)/g);
  for (const { groups: { rhs } } of assignments) {
    const value = rhs.trim();
    assert(
      value === "''" || value === '""',
      `Unexpected innerHTML assignment: ${value}`
    );
  }
});

console.log(`PASS ${pass} / FAIL ${fail}`);
if (fail > 0) process.exit(1);