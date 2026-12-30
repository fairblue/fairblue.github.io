#!/usr/bin/env node
'use strict';

/**
 * iDeCo 節税額 いくら？チェッカー テストスイート
 * 使い方:
 *   node ideco-out/test.js              通常チェック（公開前ローカルHTML）
 *   node ideco-out/test.js --package    公開パッケージ差分（GA4/GoatCounter/og絶対URL）を許容
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const args = process.argv.slice(2);
const isPackage = args.includes('--package');
const fileArg = args.find((a) => !a.startsWith('-'));
const htmlPath = fileArg ? path.resolve(fileArg) : path.join(__dirname, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

const CANONICAL_URL = 'https://fairblue.github.io/tools/ideco-setsuzei-checker/';

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    failures.push({ name, message: err && err.message ? err.message : String(err) });
  }
}

/* --- index.html から計算スクリプトを抽出 --- */
function extractScriptById(source, id) {
  const re = new RegExp('<script\\s+id="' + id + '"[^>]*>([\\s\\S]*?)<\\/script>');
  const m = source.match(re);
  if (!m) throw new Error('script#' + id + ' が見つかりません');
  return m[1];
}

const calcCode = extractScriptById(html, 'ideco-calc');
const uiCode = extractScriptById(html, 'ideco-ui');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(calcCode, sandbox);
const C = sandbox.IdecoCalc;

/* ============================================================
 * 1. API・定数の基本検証
 * ============================================================ */
test('IdecoCalc が抽出でき、主要関数が揃っている', () => {
  assert.strictEqual(typeof C, 'object');
  ['truncThousand', 'bracketIndex', 'incomeTax', 'limitFor', 'maxMonthly',
    'normalizeDigits', 'parseYen', 'parseMan', 'fmt', 'validate',
    'savingsFor', 'calculate', 'processLines', 'copyText'].forEach((k) => {
    assert.strictEqual(typeof C[k], 'function', k + ' が関数ではない');
  });
  assert.strictEqual(C.BRACKETS.length, 7);
  assert.strictEqual(C.MIN_MONTHLY, 5000);
});

/* ============================================================
 * 2. 1,000円未満切捨・税率区分・速算表境界
 * ============================================================ */
test('truncThousand: 1,000円未満切捨と負数0丸め', () => {
  assert.strictEqual(C.truncThousand(0), 0);
  assert.strictEqual(C.truncThousand(999), 0);
  assert.strictEqual(C.truncThousand(1000), 1000);
  assert.strictEqual(C.truncThousand(1999), 1000);
  assert.strictEqual(C.truncThousand(4000999), 4000000);
  assert.strictEqual(C.truncThousand(-5000), 0);
});

test('bracketIndex: 国税庁 No.2260 の全7区分境界', () => {
  const cases = [
    [0, 0],
    [1000, 0],
    [1949000, 0],
    [1949999, 0],
    [1950000, 1],
    [3299000, 1],
    [3300000, 2],
    [6949000, 2],
    [6950000, 3],
    [8999000, 3],
    [9000000, 4],
    [17999000, 4],
    [18000000, 5],
    [39999000, 5],
    [40000000, 6],
    [100000000, 6]
  ];
  cases.forEach(([yen, expected]) => {
    assert.strictEqual(C.bracketIndex(yen), expected, '課税所得 ' + yen);
  });
});

test('速算表の全6境界で基準所得税額が連続している', () => {
  for (let i = 1; i < C.BRACKETS.length; i++) {
    const prev = C.BRACKETS[i - 1];
    const curr = C.BRACKETS[i];
    const boundary = curr.min;
    const leftBase = (boundary / 1000) * (prev.rateBp / 10) - prev.ded;
    const rightBase = (boundary / 1000) * (curr.rateBp / 10) - curr.ded;
    assert.strictEqual(leftBase, rightBase, '境界 ' + boundary + ' で不連続');
  }
});

test('incomeTax: 全7区分および復興特別所得税2.1%・100円未満切捨の検算', () => {
  const cases = [
    [0, 0],
    [999, 0],
    [1000, 0],         // 50 * 1.021 = 51.05 -> 0
    [2000, 100],       // 100 * 1.021 = 102.1 -> 100
    [1949000, 99400],  // 97,450 * 1.021 = 99,496.45 -> 99,400
    [1950000, 99500],  // 97,500 * 1.021 = 99,547.5 -> 99,500
    [3299000, 237200], // 232,400 * 1.021 = 237,280.4 -> 237,200
    [3300000, 237300], // 232,500 * 1.021 = 237,382.5 -> 237,300
    [4000000, 380300], // 372,500 * 1.021 = 380,322.5 -> 380,300
    [6950000, 982700], // 962,500 * 1.021 = 982,712.5 -> 982,700
    [9000000, 1464100],   // 1,434,000 * 1.021 = 1,464,114 -> 1,464,100
    [18000000, 4496400],  // 4,404,000 * 1.021 = 4,496,484 -> 4,496,400
    [40000000, 13481200], // 13,204,000 * 1.021 = 13,481,284 -> 13,481,200
    [50000000, 18075700]  // 17,704,000 * 1.021 = 18,075,784 -> 18,075,700
  ];
  cases.forEach(([yen, expected]) => {
    assert.strictEqual(C.incomeTax(yen), expected, '課税所得 ' + yen);
  });
});

/* ============================================================
 * 3. 差額方式の節税計算・境界ケース
 * ============================================================ */
test('初期値ケース: 会社員・月23,000円・課税所得400万円・住民税ON・30年', () => {
  const r = C.calculate({
    category: 'employee', other: 0, monthly: 23000,
    taxableYen: 4000000, includeResident: true, years: 30
  });
  assert.strictEqual(r.annual, 276000);
  assert.strictEqual(r.taxBefore, 380300);
  assert.strictEqual(r.taxAfter, 323900);
  assert.strictEqual(r.incomeSave, 56400);
  assert.strictEqual(r.residentSave, 27600);
  assert.strictEqual(r.total, 84000);
  assert.strictEqual(r.net, 192000);
  assert.strictEqual(r.ratePct, 30.4);
  assert.strictEqual(r.longTerm, 2520000);
  assert.strictEqual(r.marginalRatePct, 20);
  assert.strictEqual(r.crossesBracket, false);
  assert.strictEqual(r.overLimit, false);
  assert.strictEqual(r.noTax, false);
});

test('税率区分またぎ（20%→10%）: 会社員・月62,000円・課税所得400万円', () => {
  const r = C.calculate({
    category: 'employee', other: 0, monthly: 62000,
    taxableYen: 4000000, includeResident: true, years: 20
  });
  assert.strictEqual(r.annual, 744000);
  assert.strictEqual(r.taxableAfter, 3256000);
  assert.strictEqual(r.taxBefore, 380300);
  assert.strictEqual(r.taxAfter, 232800); // (325600 - 97500) = 228100 -> *1.021 = 232890.1 -> 232800
  assert.strictEqual(r.incomeSave, 147500);
  assert.strictEqual(r.residentSave, 74400);
  assert.strictEqual(r.total, 221900);
  assert.strictEqual(r.bracketBefore, 2);
  assert.strictEqual(r.bracketAfter, 1);
  assert.strictEqual(r.crossesBracket, true);
  assert.strictEqual(r.overLimit, false);
  // 単純掛け算(744,000 * 20.42% = 151,924)より小さいこと
  assert.ok(r.incomeSave < Math.floor(r.annual * 0.2042));
});

test('税率区分またぎ（10%→5%）: 課税所得200万円・月62,000円', () => {
  const r = C.calculate({
    category: 'employee', other: 0, monthly: 62000,
    taxableYen: 2000000, includeResident: true, years: 10
  });
  assert.strictEqual(r.taxBefore, 104600); // 102,500 * 1.021 = 104,652.5 -> 104,600
  assert.strictEqual(r.taxAfter, 64100);   // 1,256,000 * 5% = 62,800 -> *1.021 = 64,118.8 -> 64,100
  assert.strictEqual(r.incomeSave, 40500);
  assert.strictEqual(r.residentSave, 74400);
  assert.strictEqual(r.total, 114900);
  assert.strictEqual(r.crossesBracket, true);
});

test('課税所得ちょうど195万円境界から控除して5%区分へ降りる', () => {
  const r = C.calculate({
    category: 'employee', other: 0, monthly: 5000,
    taxableYen: 1950000, includeResident: true, years: 1
  });
  assert.strictEqual(r.bracketBefore, 1);
  assert.strictEqual(r.bracketAfter, 0);
  assert.strictEqual(r.taxBefore, 99500); // 97,500 * 1.021 = 99,547.5
  assert.strictEqual(r.taxAfter, 96400);  // 1,890,000 * 5% = 94,500 -> *1.021 = 96,484.5
  assert.strictEqual(r.incomeSave, 3100);
  assert.strictEqual(r.residentSave, 6000);
  assert.strictEqual(r.total, 9100);
  assert.strictEqual(r.crossesBracket, true);
});

test('課税所得 < 年間掛金: 控除後課税所得は0止まり・住民税も課税所得上限', () => {
  const r = C.calculate({
    category: 'employee', other: 0, monthly: 23000,
    taxableYen: 200000, includeResident: true, years: 5
  });
  assert.strictEqual(r.annual, 276000);
  assert.strictEqual(r.taxableBefore, 200000);
  assert.strictEqual(r.taxableAfter, 0);
  assert.strictEqual(r.taxBefore, 10200); // 10,000 * 1.021 = 10,210 -> 10,200
  assert.strictEqual(r.taxAfter, 0);
  assert.strictEqual(r.incomeSave, 10200);
  assert.strictEqual(r.residentBase, 200000);
  assert.strictEqual(r.residentSave, 20000);
  assert.strictEqual(r.total, 30200);
  assert.strictEqual(r.net, 245800);
});

test('課税所得0円（第3号で本人所得なし等）: 節税額は0円', () => {
  const r = C.calculate({
    category: 'spouse', other: 0, monthly: 23000,
    taxableYen: 0, includeResident: true, years: 20
  });
  assert.strictEqual(r.incomeSave, 0);
  assert.strictEqual(r.residentSave, 0);
  assert.strictEqual(r.total, 0);
  assert.strictEqual(r.net, 276000);
  assert.strictEqual(r.ratePct, 0);
  assert.strictEqual(r.longTerm, 0);
  assert.strictEqual(r.marginalRatePct, 0);
  assert.strictEqual(r.noTax, true);
  assert.strictEqual(r.overLimit, false);
});

test('課税所得1,000円未満（500円）: 切捨で0円扱い・節税額0円', () => {
  const r = C.calculate({
    category: 'employee', other: 0, monthly: 10000,
    taxableYen: 500, includeResident: true, years: 10
  });
  assert.strictEqual(r.taxableBefore, 0);
  assert.strictEqual(r.noTax, true);
  assert.strictEqual(r.total, 0);
});

test('住民税を含めない場合: residentSave = 0、total = incomeSave', () => {
  const r = C.calculate({
    category: 'employee', other: 0, monthly: 23000,
    taxableYen: 4000000, includeResident: false, years: 10
  });
  assert.strictEqual(r.incomeSave, 56400);
  assert.strictEqual(r.residentSave, 0);
  assert.strictEqual(r.total, 56400);
  assert.strictEqual(r.longTerm, 564000);
});

test('最高税率45%区分・自営業月75,000円（年90万円）', () => {
  const r = C.calculate({
    category: 'self', other: 0, monthly: 75000,
    taxableYen: 45000000, includeResident: true, years: 10
  });
  assert.strictEqual(r.annual, 900000);
  assert.strictEqual(r.incomeSave, 413500);
  assert.strictEqual(r.residentSave, 90000);
  assert.strictEqual(r.total, 503500);
  assert.strictEqual(r.marginalRatePct, 45);
  assert.strictEqual(r.overLimit, false);
});

test('端数のある課税所得（400.05万円 = 4,000,500円）が1,000円未満切捨される', () => {
  const r1 = C.calculate({
    category: 'employee', other: 0, monthly: 23000,
    taxableYen: 4000500, includeResident: true, years: 1
  });
  const r2 = C.calculate({
    category: 'employee', other: 0, monthly: 23000,
    taxableYen: 4000000, includeResident: true, years: 1
  });
  assert.strictEqual(r1.taxableBefore, 4000000);
  assert.strictEqual(r1.taxableAfter, 3724000);
  assert.strictEqual(r1.total, r2.total);
});

/* ============================================================
 * 4. 2026年12月施行の新上限・他制度掛金・上限超過時の処理
 * ============================================================ */
test('limitFor: 全6区分の2026年12月施行新上限', () => {
  assert.strictEqual(C.limitFor('employee', 0), 62000);
  assert.strictEqual(C.limitFor('employeeCorp', 0), 62000);
  assert.strictEqual(C.limitFor('employeeCorp', 20000), 42000);
  assert.strictEqual(C.limitFor('employeeCorp', 27500), 34500);
  assert.strictEqual(C.limitFor('employeeCorp', 62000), 0);
  assert.strictEqual(C.limitFor('civil', 0), 54000);
  assert.strictEqual(C.limitFor('civil', 99999), 54000); // 固定8,000円で入力無視
  assert.strictEqual(C.limitFor('shigaku', 0), 55000);
  assert.strictEqual(C.limitFor('self', 0), 75000);
  assert.strictEqual(C.limitFor('self', 15000), 60000);
  assert.strictEqual(C.limitFor('spouse', 0), 23000);
});

test('maxMonthly: 1,000円単位切捨・5,000円未満は0', () => {
  assert.strictEqual(C.maxMonthly(62000), 62000);
  assert.strictEqual(C.maxMonthly(34500), 34000);
  assert.strictEqual(C.maxMonthly(5999), 5000);
  assert.strictEqual(C.maxMonthly(5000), 5000);
  assert.strictEqual(C.maxMonthly(4999), 0);
  assert.strictEqual(C.maxMonthly(0), 0);
});

test('上限超過（公務員・月60,000円）: 入力額のまま計算＋上限内最大54,000円も併記', () => {
  const r = C.calculate({
    category: 'civil', other: 0, monthly: 60000,
    taxableYen: 5000000, includeResident: true, years: 20
  });
  assert.strictEqual(r.limit, 54000);
  assert.strictEqual(r.otherApplied, 8000);
  assert.strictEqual(r.overLimit, true);
  assert.strictEqual(r.overBy, 6000);
  assert.strictEqual(r.belowMinimumLimit, false);
  assert.strictEqual(r.annual, 720000);
  assert.ok(r.atMax !== null);
  assert.strictEqual(r.atMax.monthly, 54000);
  assert.strictEqual(r.atMax.annual, 648000);
  const exactMax = C.calculate({
    category: 'civil', other: 0, monthly: 54000,
    taxableYen: 5000000, includeResident: true, years: 20
  });
  assert.strictEqual(r.atMax.total, exactMax.total);
  assert.strictEqual(r.atMax.incomeSave, exactMax.incomeSave);
  assert.strictEqual(r.atMax.residentSave, exactMax.residentSave);
});

test('上限超過（企業年金あり・他制度27,500円・月40,000円）: 上限34,500円・最大月額34,000円', () => {
  const r = C.calculate({
    category: 'employeeCorp', other: 27500, monthly: 40000,
    taxableYen: 5000000, includeResident: true, years: 10
  });
  assert.strictEqual(r.limit, 34500);
  assert.strictEqual(r.overLimit, true);
  assert.strictEqual(r.overBy, 5500);
  assert.strictEqual(r.atMax.monthly, 34000);
});

test('他制度掛金で枠が5,000円未満になる場合（58,000円→枠4,000円）: belowMinimumLimit=true, atMax=null', () => {
  const r = C.calculate({
    category: 'employeeCorp', other: 58000, monthly: 5000,
    taxableYen: 5000000, includeResident: true, years: 10
  });
  assert.strictEqual(r.limit, 4000);
  assert.strictEqual(r.belowMinimumLimit, true);
  assert.strictEqual(r.overLimit, true);
  assert.strictEqual(r.maxMonthly, 0);
  assert.strictEqual(r.atMax, null);
});

test('私学共済の上限ちょうど55,000円は超過にならない', () => {
  const r = C.calculate({
    category: 'shigaku', other: 0, monthly: 55000,
    taxableYen: 5000000, includeResident: true, years: 10
  });
  assert.strictEqual(r.limit, 55000);
  assert.strictEqual(r.otherApplied, 7000);
  assert.strictEqual(r.overLimit, false);
  assert.strictEqual(r.overBy, 0);
  assert.strictEqual(r.atMax, null);
});

/* ============================================================
 * 5. 入力検証（validate / normalizeDigits）
 * ============================================================ */
test('validate: 正常入力（全角・カンマ・小数4桁・他制度空欄）', () => {
  const v = C.validate({
    category: 'employeeCorp',
    other: '',
    monthly: '２３，０００',
    taxable: '４１２．５',
    includeResident: true,
    years: '３０'
  });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.values.other, 0);
  assert.strictEqual(v.values.monthly, 23000);
  assert.strictEqual(v.values.taxableYen, 4125000);
  assert.strictEqual(v.values.years, 30);
});

test('validate: 月額掛金の不正値（空・5,000円未満・1,000円単位違反・負数・小数・文字列）', () => {
  const base = { category: 'employee', other: '0', taxable: '400', includeResident: true, years: '30' };
  ['', '0', '4000', '4999', '5500', '23100', '-10000', '23000.5', 'abc'].forEach((m) => {
    const v = C.validate(Object.assign({}, base, { monthly: m }));
    assert.strictEqual(v.ok, false, 'monthly=' + m + ' はエラーになるべき');
    assert.ok(v.errors.monthly, 'monthly=' + m + ' にエラー文が必要');
  });
  // 5,000円ちょうどと上限超過(100,000円)はバリデーション通過（上限超過は警告扱い）
  assert.strictEqual(C.validate(Object.assign({}, base, { monthly: '5000' })).ok, true);
  assert.strictEqual(C.validate(Object.assign({}, base, { monthly: '100000' })).ok, true);
});

test('validate: 課税所得の不正値（空・負数・小数5桁・上限超過・文字）と0の許容', () => {
  const base = { category: 'employee', other: '0', monthly: '23000', includeResident: true, years: '30' };
  ['', '-1', '400.12345', '100001', 'abc'].forEach((t) => {
    const v = C.validate(Object.assign({}, base, { taxable: t }));
    assert.strictEqual(v.ok, false, 'taxable=' + t + ' はエラーになるべき');
    assert.ok(v.errors.taxable);
  });
  assert.strictEqual(C.validate(Object.assign({}, base, { taxable: '0' })).ok, true);
  assert.strictEqual(C.validate(Object.assign({}, base, { taxable: '400.1234' })).ok, true);
});

test('validate: 他制度掛金の不正値（負数・文字・上限超過）', () => {
  const base = { category: 'employeeCorp', monthly: '23000', taxable: '400', includeResident: true, years: '30' };
  ['-1000', '62001', '1000.5', 'xyz'].forEach((o) => {
    const v = C.validate(Object.assign({}, base, { other: o }));
    assert.strictEqual(v.ok, false, 'other=' + o + ' はエラーになるべき');
    assert.ok(v.errors.other);
  });
  // 第1号は75,000円まで許容、75,001円はエラー
  assert.strictEqual(C.validate(Object.assign({}, base, { category: 'self', other: '75000' })).ok, true);
  assert.strictEqual(C.validate(Object.assign({}, base, { category: 'self', other: '75001' })).ok, false);
});

test('validate: 継続年数の境界（1〜50のみ許可）', () => {
  const base = { category: 'employee', other: '0', monthly: '23000', taxable: '400', includeResident: true };
  ['', '0', '51', '-5', '10.5', 'abc'].forEach((y) => {
    const v = C.validate(Object.assign({}, base, { years: y }));
    assert.strictEqual(v.ok, false, 'years=' + y + ' はエラーになるべき');
    assert.ok(v.errors.years);
  });
  assert.strictEqual(C.validate(Object.assign({}, base, { years: '1' })).ok, true);
  assert.strictEqual(C.validate(Object.assign({}, base, { years: '50' })).ok, true);
});

test('processLines と copyText が必要な項目・超過注意・URLを出力する', () => {
  const r = C.calculate({
    category: 'civil', other: 0, monthly: 60000,
    taxableYen: 4000000, includeResident: true, years: 20
  });
  const lines = C.processLines(r);
  assert.ok(lines.length >= 8);
  assert.ok(lines.some((l) => l.includes('×1.021')));
  assert.ok(lines.some((l) => l.includes('住民税の軽減')));

  const txt = C.copyText(r, CANONICAL_URL);
  assert.ok(txt.includes('公務員'));
  assert.ok(txt.includes('上限を月6,000円超えています'));
  assert.ok(txt.includes('月54,000円'));
  assert.ok(txt.includes('受取時は課税対象'));
  assert.ok(txt.includes(CANONICAL_URL));
});

/* ============================================================
 * 6. セキュリティ・CSP・デザイン土台・必須文言チェック
 * ============================================================ */
test('uiCode (#ideco-ui) に構文エラーがない', () => {
  assert.doesNotThrow(() => new vm.Script(uiCode));
});

test('CSP meta が要件を満たす（--package時はGA4/GoatCounter拡張を許容）', () => {
  const m = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(m, 'CSP meta が存在しない');
  const csp = m[1];
  if (!isPackage) {
    assert.strictEqual(
      csp,
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'"
    );
  } else {
    assert.ok(csp.includes("default-src 'none'"), 'default-src none が欠落');
    assert.ok(csp.includes("base-uri 'none'"), 'base-uri none が欠落');
    assert.ok(csp.includes("form-action 'none'"), 'form-action none が欠落');
    const allowedHosts = /^((www\.)?googletagmanager\.com|([a-z0-9*-]+\.)?google-analytics\.com|([a-z0-9*-]+\.)?analytics\.google\.com|gc\.zgo\.at|([a-z0-9*-]+\.)?goatcounter\.com)$/;
    const urls = csp.match(/https?:\/\/[^\s;'"]+/g) || [];
    urls.forEach((u) => {
      const host = u.replace(/^https?:\/\//, '').split('/')[0];
      assert.ok(allowedHosts.test(host), '未許可のCSPホスト: ' + host);
    });
  }
});

test('危険API（innerHTML/fetch/XHR/eval等）がツールコードに含まれない', () => {
  const ownJs = calcCode + '\n' + uiCode;
  const forbidden = [
    /\binnerHTML\b/,
    /\bouterHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bnavigator\.sendBeacon\b/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/
  ];
  forbidden.forEach((re) => {
    assert.ok(!re.test(ownJs), '禁止パターンを検出: ' + re);
  });
});

test('外部スクリプト読込がない（--package時はGA4/GoatCounterのみ許容）', () => {
  const extScripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/gi)].map((m) => m[1]);
  if (!isPackage) {
    assert.strictEqual(extScripts.length, 0, '外部scriptが混入: ' + extScripts.join(', '));
  } else {
    const allowed = /^https:\/\/(www\.googletagmanager\.com|gc\.zgo\.at|[^/]+\.goatcounter\.com)\/|^\/\/gc\.zgo\.at\/count\.js$/;
    extScripts.forEach((src) => {
      assert.ok(allowed.test(src), '未許可の外部script: ' + src);
    });
  }
});

test('canonical と og タグが仕様通り（--package時はog:image絶対URLを許容）', () => {
  assert.ok(html.includes('<link rel="canonical" href="' + CANONICAL_URL + '">'));
  assert.ok(html.includes('<meta property="og:url" content="' + CANONICAL_URL + '">'));
  const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
  assert.ok(ogImg, 'og:image がない');
  if (!isPackage) {
    assert.strictEqual(ogImg[1], 'og.png');
  } else {
    assert.ok(
      ogImg[1] === 'og.png' || ogImg[1] === CANONICAL_URL + 'og.png',
      '想定外の og:image: ' + ogImg[1]
    );
  }
});

test('共有土台の固定6トークンが :root に無改変で定義されている', () => {
  const rootMatch = html.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(rootMatch, ':root が見つからない');
  const root = rootMatch[1];
  [
    '--bg: #F5F5F7;',
    '--paper: #FFFFFF;',
    '--ink: #1D1D1F;',
    '--sub: #6E6E73;',
    '--line: #D2D2D7;',
    '--accent: #0066CC;'
  ].forEach((decl) => {
    assert.ok(root.includes(decl), '固定トークン欠落または改変: ' + decl);
  });
});

test('CSSに影・グラデーションがなく、44pxタップ・focus-visible・reduced-motion・tabular-nums を備える', () => {
  const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'styleタグがない');
  const css = styleMatch[1];
  ['box-shadow', 'text-shadow', 'drop-shadow', 'linear-gradient', 'radial-gradient', 'conic-gradient'].forEach((ban) => {
    assert.ok(!css.includes(ban), '禁止CSSを検出: ' + ban);
  });
  assert.ok(css.includes('--tap: 44px;'), '44pxタップ変数がない');
  assert.ok(css.includes(':focus-visible'), ':focus-visible がない');
  assert.ok(css.includes('prefers-reduced-motion'), 'prefers-reduced-motion がない');
  assert.ok(css.includes('tabular-nums'), 'tabular-nums がない');
});

test('アクセシビリティ属性（role="alert", aria-invalid, aria-describedby）がある', () => {
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('aria-invalid'));
  assert.ok(html.includes('aria-describedby'));
});

test('Fake Door 文言と mailto リンクが仕様通り含まれる', () => {
  assert.ok(html.includes('iDeCo 加入前チェックシート 買い切り'));
  assert.ok(html.includes('500円'));
  assert.ok(html.includes('準備中'));
  assert.ok(html.includes('提供を準備中・料金は発生しません'));
  assert.ok(html.includes('mailto:velvet-orbit-317@muse.ai'));
});

test('必須注意書きが揃い、禁止表現「2027年予定」を含まない', () => {
  [
    '小規模企業共済等掛金控除',
    '運用益は非課税',
    '退職所得控除',
    '公的年金等控除',
    '60歳まで引き出せません',
    '所得税の課税所得を流用',
    '公式原文は未確認',
    '金融助言ではありません'
  ].forEach((phrase) => {
    assert.ok(html.includes(phrase), '必須注意書き欠落: ' + phrase);
  });
  assert.ok(!html.includes('2027年予定'), '禁止表現「2027年予定」が含まれている');
});

/* --- 結果出力 --- */
console.log('[' + (isPackage ? 'package' : 'local') + '] ' + path.relative(process.cwd(), htmlPath));
if (failures.length > 0) {
  failures.forEach((f) => {
    console.error('FAIL: ' + f.name + '\n  ' + f.message);
  });
  console.error('\n結果: ' + passed + '件合格 / ' + failed + '件失敗（計' + (passed + failed) + '件）');
  process.exit(1);
} else {
  console.log('PASS: 全' + passed + '件合格');
}
