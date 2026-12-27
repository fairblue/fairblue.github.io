/*
 * 傷病手当金 いくらもらえる？チェッカー 単体テスト
 * 作成者：Claude Code（claude-opus-5-6）
 * 作成時は実行権限がなく、このテストは未実行。公開前に必ず一度動かすこと。
 *
 * 使い方
 *   node test.js                     同じフォルダの index.html を検査する
 *   node test.js path/to/file.html   検査するファイルを指定する
 *   node test.js --package           公開版の検査。「静的検査（公開差分）」の失敗を終了コードから外す
 *
 * 期待値は shoubyou-SOURCE-CHECK.md の計算仕様と手計算の値。実装に合わせて変えない。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const args = process.argv.slice(2);
const isPackage = args.includes('--package');
const target = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(__dirname, 'index.html'));
const PUBLIC_DIFF = '静的検査（公開差分）';
const PAGE_URL = 'https://fairblue.github.io/tools/shoubyou-teatekin-checker/';

/* ---------- テストの実行 ---------- */

const results = [];
let currentGroup = '';

function group(name, fn) {
  currentGroup = name;
  console.log('\n■ ' + name);
  fn();
}

function test(name, fn) {
  let error = null;
  try { fn(); } catch (e) { error = e; }
  results.push({ group: currentGroup, ok: !error });
  console.log((error ? '  FAIL ' : '  PASS ') + name);
  if (error) console.log('       ' + String(error.message).split('\n').join('\n       '));
}

function eq(actual, expected, label) {
  assert.strictEqual(actual, expected, label + '：期待 ' + expected + ' ／ 実際 ' + actual);
}

function includes(text, part) {
  assert.ok(String(text).includes(part), '「' + part + '」が見つからない');
}

function count(text, pattern) {
  return (text.match(pattern) || []).length;
}

/* ---------- 読み込み ---------- */

let html;
try {
  html = fs.readFileSync(target, 'utf8');
} catch (e) {
  console.error('HTMLを読み込めません：' + e.message);
  process.exit(1);
}

const page = html.replace(/<!--[\s\S]*?-->/g, '');
const appMatch = /<script id="app">([\s\S]*?)<\/script>/.exec(page);
const app = appMatch ? appMatch[1] : '';
const markup = page.replace(/<script\b[\s\S]*?<\/script>/gi, '');
const css = (page.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

let calculate = function () { throw new Error('calculate を読み込めていない'); };

group('読み込み', () => {
  test('<script id="app"> が1つある', () => {
    eq(count(page, /<script id="app">/g), 1, '個数');
  });
  test('vmで実行し、calculate を取り出せる', () => {
    const sandbox = { module: { exports: {} } };
    vm.runInNewContext(app, sandbox, { filename: 'index.html#app', timeout: 5000 });
    assert.strictEqual(typeof sandbox.module.exports.calculate, 'function', 'calculate が関数ではない');
    calculate = sandbox.module.exports.calculate;
  });
});

/* ---------- 計算の補助 ---------- */

function run(input) {
  const r = calculate(Object.assign({ avg: 300000, unit: 'days', days: 90, tenure: 'over', hasWage: 'no' }, input));
  assert.strictEqual(r.status, 'ok', '計算できるはずの入力がエラーになった：' + JSON.stringify(r.errors));
  return r;
}

function check(input, expected) {
  const r = run(input);
  Object.keys(expected).forEach((key) => eq(r[key], expected[key], key));
  return r;
}

function checkRows(r, expected) {
  const actual = r.rows.map((row) => [row.from, row.to, row.days, row.amount]);
  assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected),
    '内訳：期待 ' + JSON.stringify(expected) + ' ／ 実際 ' + JSON.stringify(actual));
}

function checkRowSum(r) {
  eq(r.rows.reduce((sum, row) => sum + row.amount, 0), r.total, '内訳の合計');
  eq(r.rows.reduce((sum, row) => sum + row.days, 0), r.paid, '内訳の日数の合計');
}

function note(r, id) {
  return Array.from(r.notes).find((n) => n.id === id);
}

function rejects(input, fields) {
  const r = calculate(Object.assign({ avg: 300000, unit: 'days', days: 90, tenure: 'over', hasWage: 'no' }, input));
  eq(r.status, 'error', 'status');
  eq(Object.keys(r.errors).sort().join(','), fields.slice().sort().join(','), 'エラーの項目');
  fields.forEach((f) => assert.ok(typeof r.errors[f] === 'string' && r.errors[f].length > 0, f + ' のエラー文が空'));
  eq(r.total, undefined, 'エラー時の total');
}

/* ---------- 検算例 ---------- */

group('検算例1〜9', () => {
  test('例1：17万円、33日 → 日額3,780円、総額113,400円', () => {
    check({ avg: 170000, days: 33 }, { d: 5670, daily: 3780, paid: 30, total: 113400 });
  });
  test('例2：30万円、90日 → 総額580,029円と30日ごとの内訳', () => {
    const r = check({}, { d: 10000, daily: 6667, pay: 6667, elig: 87, paid: 87, over: 0, total: 580029 });
    checkRows(r, [[1, 30, 27, 180009], [31, 60, 30, 200010], [61, 90, 30, 200010]]);
    checkRowSum(r);
  });
  test('例3：40万円、90日、12か月未満 → 総額618,831円', () => {
    check({ avg: 400000, tenure: 'under' },
      { base: 320000, d: 10670, daily: 7113, paid: 87, total: 618831, capped: true });
  });
  test('例3の比較：12か月以上 → 日額8,887円、総額773,169円', () => {
    check({ avg: 400000, tenure: 'over' }, { base: 400000, daily: 8887, total: 773169, capped: false });
  });
  test('例3の比較：わからない → 上限をかけず、少なくなる場合があると表示', () => {
    const r = check({ avg: 400000, tenure: 'unknown' }, { base: 400000, daily: 8887, total: 773169 });
    assert.ok(note(r, 'unknown'), '「わからない」の注意がない');
    includes(note(r, 'unknown').text, '12か月未満');
    includes(note(r, 'unknown').text, '少なくなる');
  });
  test('例4：30万円、90日、給与3,000円 → 差額3,667円、総額319,029円', () => {
    check({ hasWage: 'yes', wage: 3000 }, { daily: 6667, pay: 3667, paid: 87, total: 319029 });
  });
  test('例5：30万円、3日 → 0円。日額は6,667円のまま', () => {
    const r = check({ days: 3 }, { daily: 6667, elig: 0, paid: 0, total: 0 });
    assert.ok(note(r, 'waiting'), '待期の説明がない');
    includes(note(r, 'waiting').text, '待期');
  });
  test('例6：30万円、4日 → 6,667円', () => {
    check({ days: 4 }, { daily: 6667, paid: 1, total: 6667 });
  });
  test('例7：30万円、600日 → 540日で頭打ち、総額3,600,180円、警告あり', () => {
    const r = check({ days: 600 }, { elig: 597, paid: 540, over: 57, total: 3600180, overLimit: true });
    assert.ok(note(r, 'overLimit') && note(r, 'overLimit').warn, '上限の警告がない');
    checkRowSum(r);
  });
  test('例8：22万円、45日 → 総額205,254円と内訳', () => {
    const r = check({ avg: 220000, days: 45 }, { d: 7330, daily: 4887, paid: 42, total: 205254 });
    checkRows(r, [[1, 30, 27, 131949], [31, 45, 15, 73305]]);
    checkRowSum(r);
  });
  test('例9：30万円、90日、給与8,000円 → 差額0円、総額0円', () => {
    check({ hasWage: 'yes', wage: 8000 }, { daily: 6667, pay: 0, paid: 87, total: 0 });
  });
});

/* ---------- 境界 ---------- */

group('境界：待期', () => {
  [[1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 1, 6667]].forEach(([days, paid, total]) => {
    test(days + '日休業 → 支給対象' + paid + '日、' + total + '円', () => {
      check({ days }, { leave: days, paid, total });
    });
  });
});

group('境界：12か月未満の上限', () => {
  [
    [319949, 319949, 10660, 7107],
    [319999, 319999, 10670, 7113],
    [320000, 320000, 10670, 7113],
    [320001, 320000, 10670, 7113],
    [320250, 320000, 10670, 7113]
  ].forEach(([avg, base, d, daily]) => {
    test('平均' + avg + '円 → 計算に使う額' + base + '円、日額' + daily + '円', () => {
      check({ avg, tenure: 'under' }, { base, d, daily, capped: avg > 320000 });
    });
  });
  test('平均320250円、12か月以上 → 上限なしで日額7120円', () => {
    check({ avg: 320250, tenure: 'over' }, { base: 320250, d: 10680, daily: 7120, capped: false });
  });
});

group('境界：給与差額（日額6,667円）', () => {
  [[0, 6667], [6666, 1], [6667, 0], [8000, 0]].forEach(([wage, pay]) => {
    test('給与' + wage + '円 → 差額' + pay + '円', () => {
      check({ days: 4, hasWage: 'yes', wage }, { daily: 6667, pay, total: pay });
    });
  });
  [6667, 8000].forEach((wage) => {
    test('給与' + wage + '円でも「対象外」とせず「差額の目安は0円」と表示', () => {
      const r = run({ hasWage: 'yes', wage });
      assert.ok(note(r, 'wage'), '給与の説明がない');
      includes(note(r, 'wage').text, '差額の目安は0円');
      assert.ok(!note(r, 'wage').text.includes('対象外'), '「対象外」と表示している');
    });
  });
  test('給与「なし」の時は、給与額の欄に値が残っていても引かない', () => {
    check({ hasWage: 'no', wage: 3000 }, { wage: 0, pay: 6667, total: 580029 });
  });
});

group('境界：通算上限540日', () => {
  [
    [540, 537, 537, 0, 3580179, false],
    [543, 540, 540, 0, 3600180, false],
    [544, 541, 540, 1, 3600180, true]
  ].forEach(([days, elig, paid, over, total, warn]) => {
    test(days + '日休業 → 計算日数' + paid + '日、超過' + over + '日、警告' + (warn ? 'あり' : 'なし'), () => {
      const r = check({ days }, { elig, paid, over, total, overLimit: warn });
      eq(Boolean(note(r, 'overLimit')), warn, '警告の有無');
      checkRowSum(r);
    });
  });
  test('600日の内訳で、上限をまたぐ行は3日分だけ計上する', () => {
    const rows = run({ days: 600 }).rows;
    eq(rows.length, 20, '行数');
    eq(rows[18].from, 541, '19行目の開始日');
    eq(rows[18].days, 3, '19行目の支給日数');
    eq(rows[18].over, 27, '19行目の超過日数');
    eq(rows[18].amount, 20001, '19行目の金額');
    eq(rows[19].days, 0, '20行目の支給日数');
    eq(rows[19].amount, 0, '20行目の金額');
  });
});

group('月数入力', () => {
  test('3か月 → 90日として計算し、例2と同じ総額', () => {
    check({ unit: 'months', months: 3, days: '' }, { leave: 90, paid: 87, total: 580029 });
  });
  test('1か月 → 30日、支給対象27日', () => {
    check({ unit: 'months', months: 1 }, { leave: 30, paid: 27, total: 180009 });
  });
  test('18か月 → 540日、警告なし', () => {
    check({ unit: 'months', months: 18 }, { leave: 540, paid: 537, over: 0, total: 3580179, overLimit: false });
  });
  test('36か月 → 1080日、540日で頭打ち', () => {
    check({ unit: 'months', months: 36 },
      { leave: 1080, elig: 1077, paid: 540, over: 537, total: 3600180, overLimit: true });
  });
  test('月数を選んだ時は、日数欄の値を使わない', () => {
    check({ unit: 'months', months: 3, days: 10 }, { leave: 90 });
  });
});

group('休業開始日', () => {
  [
    ['2025-03-28', '2025-03-31', true],
    ['2025-03-29', '2025-04-01', false]
  ].forEach(([startDate, payStart, outside]) => {
    test(startDate + '開始、12か月未満 → ' + payStart + '、32万円の前提' + (outside ? '外' : '内'), () => {
      const r = check({ avg: 400000, tenure: 'under', startDate },
        { payStart, outOfPremise: outside, base: 320000, total: 618831 });
      eq(Boolean(note(r, 'premise')), outside, '注意の有無');
      if (outside) includes(note(r, 'premise').text, '30万円になる場合があります');
    });
  });
  test('年をまたぐ：2026-12-30 → 2027-01-02', () => {
    check({ startDate: '2026-12-30' }, { payStart: '2027-01-02' });
  });
  test('うるう年：2028-02-28 → 2028-03-02', () => {
    check({ startDate: '2028-02-28' }, { payStart: '2028-03-02' });
  });
  test('空欄 → 目安日なしで計算できる', () => {
    check({ startDate: '' }, { payStart: null, total: 580029 });
  });
  test('差額0円 → 支給開始の目安日を出さない', () => {
    const r = check({ startDate: '2026-12-01', hasWage: 'yes', wage: 8000 }, { pay: 0, payStart: null });
    assert.ok(!r.copyText.includes('支給開始の目安日'));
  });
  test('休業3日 → 支給開始の目安日を出さない', () => {
    check({ startDate: '2026-12-01', days: 3 }, { payStart: null });
  });
});

/* ---------- 入力 ---------- */

group('全角・カンマ・範囲の端', () => {
  test('カンマ区切りの 300,000', () => { check({ avg: '300,000' }, { avg: 300000, total: 580029 }); });
  test('全角の ３０００００ と ９０', () => {
    check({ avg: '３０００００', days: '９０' }, { avg: 300000, leave: 90, total: 580029 });
  });
  test('全角カンマの ３００，０００', () => { check({ avg: '３００，０００' }, { avg: 300000, total: 580029 }); });
  test('月数の ３', () => { check({ unit: 'months', months: '３' }, { leave: 90, total: 580029 }); });
  test('給与の ３，０００', () => {
    check({ hasWage: 'yes', wage: '３，０００' }, { wage: 3000, pay: 3667, total: 319029 });
  });
  test('平均の下限10,000円と上限2,000,000円を受け付ける', () => {
    run({ avg: '10,000' });
    run({ avg: '2,000,000' });
  });
  test('日数の上限1,080日を受け付ける', () => { check({ days: '1,080' }, { leave: 1080, paid: 540 }); });
  test('給与の上限100,000円を受け付ける', () => {
    check({ hasWage: 'yes', wage: '100,000' }, { wage: 100000, pay: 0 });
  });
  test('加入期間の初期値は「わからない」', () => { check({ tenure: undefined }, { tenure: 'unknown' }); });
});

group('不正入力', () => {
  ['', '   ', null, undefined, 'abc', '30万', '300000.5', '-300000', '3e5', '30,00', 9999, 2000001].forEach((avg) => {
    test('平均 ' + JSON.stringify(avg) + ' はエラー', () => { rejects({ avg }, ['avg']); });
  });
  ['', 'abc', 0, -1, '1.5', '1e2', 1081].forEach((days) => {
    test('日数 ' + JSON.stringify(days) + ' はエラー', () => { rejects({ days }, ['days']); });
  });
  ['', 'abc', 0, -1, '1.5', 37].forEach((months) => {
    test('月数 ' + JSON.stringify(months) + ' はエラー', () => { rejects({ unit: 'months', months }, ['months']); });
  });
  ['', 'abc', -1, '0.5', 100001].forEach((wage) => {
    test('給与「あり」で ' + JSON.stringify(wage) + ' はエラー', () => { rejects({ hasWage: 'yes', wage }, ['wage']); });
  });
  ['2025-02-30', '2025-13-01', '2027-02-29', '2025/04/01', 'invalid'].forEach((startDate) => {
    test('開始日 ' + startDate + ' はエラー', () => { rejects({ startDate }, ['startDate']); });
  });
  test('加入期間に選択肢以外の値はエラー', () => { rejects({ tenure: 'other' }, ['tenure']); });
  test('複数の誤りを一度に返す', () => {
    rejects({ avg: '', days: 0, hasWage: 'yes', wage: '' }, ['avg', 'days', 'wage']);
  });
});

group('コピー文', () => {
  test('総額、目安である旨、確認日、URLが入る', () => {
    const text = run({}).copyText;
    ['総額の目安：580,029円', '目安です', '加入先の健康保険が決定します', '2026-12-24', PAGE_URL]
      .forEach((part) => includes(text, part));
  });
});

/* ---------- 静的検査 ---------- */

group('静的検査', () => {
  const tokens = {
    '--bg': '#F5F5F7', '--paper': '#FFFFFF', '--ink': '#1D1D1F',
    '--sub': '#6E6E73', '--line': '#D2D2D7', '--accent': '#0066CC'
  };
  Object.keys(tokens).forEach((name) => {
    test('固定トークン ' + name + ' は ' + tokens[name] + ' で、定義は1回だけ', () => {
      const found = Array.from(css.matchAll(new RegExp('(?:^|[\\s{;])' + name + '\\s*:\\s*([^;}]+)', 'g')), (m) => m[1].trim());
      eq(found.join(' / ').toUpperCase(), tokens[name], name);
    });
  });
  test('影が0件', () => { eq(count(markup, /(?:box|text|drop)-shadow/gi) + count(app, /shadow/gi), 0, '件数'); });
  test('gradientが0件', () => { eq(count(markup, /gradient/gi) + count(app, /gradient/gi), 0, '件数'); });
  test('アプリのコードに innerHTML などのHTML挿入が0件', () => {
    eq(count(app, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/g), 0, '件数');
  });
  test('アプリのコードに fetch / XHR などの通信が0件', () => {
    eq(count(app, /\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|EventSource/g), 0, '件数');
  });
  test('og:image は og.png を指す（相対、または公開先の絶対URL）', () => {
    const m = /<meta property="og:image" content="([^"]*)"/.exec(markup);
    assert.ok(m, 'og:image がない');
    assert.ok(['og.png', './og.png', PAGE_URL + 'og.png'].includes(m[1]), '想定外の値：' + m[1]);
  });
  test('Fake Door：商品名、価格、準備中・料金なしの文言、メール登録', () => {
    ['傷病手当金 申請前チェックシート', '買い切り ¥500', '提供を準備中・料金は発生しません。', '先行案内にメールで登録する', '病名や症状は書かないでください。']
      .forEach((part) => includes(markup, part));
    assert.ok(/<a\b[^>]*id="offer-link"[^>]*href="mailto:/.test(markup), 'リンク先がmailtoではない');
  });
  [
    'この金額は入力内容から計算した目安です。支給の可否と金額は、加入先の健康保険が決定します。',
    'このツールは、協会けんぽが公開している情報をもとに、傷病手当金の目安を計算するものです。受給できるかどうかの判定や、医療・法律に関する助言は行いません。',
    '実際の金額は、標準報酬月額、給与の支払い、ほかの給付や年金との調整などで変わります。申請の前に、加入先の健康保険または勤務先の担当者に確認してください。',
    '業務上や通勤中の病気・ケガは労災保険の対象で、このツールの計算対象外です。',
    '制度情報の最終確認日：2026-12-24'
  ].forEach((text) => {
    test('免責：' + text.slice(0, 24) + '…', () => { includes(markup, text); });
  });
  [
    '月数は1か月を30日として計算しています。',
    '初日から続けて休むものとして計算しています。',
    '給与は、入力した額をすべての支給対象日から同じように引いています。',
    '通算1年6か月は、540日を上限の目安にしています。実際の満了日とは異なる場合があります。',
    '標準報酬月額の等級と、健康保険組合ごとの付加給付は反映していません。'
  ].forEach((text) => {
    test('簡略化の説明：' + text.slice(0, 20) + '…', () => { includes(markup, text); });
  });
  test('localStorage：保存・復元・削除があり、専用のキーを使う', () => {
    ['setItem', 'getItem', 'removeItem'].forEach((name) => {
      assert.ok(new RegExp('localStorage\\.' + name + '\\(STORE_KEY').test(app), name + ' がない');
    });
    assert.ok(/STORE_KEY\s*=\s*'shoubyou-teatekin-checker:/.test(app), '専用のキーではない');
  });
  test('localStorage：端末内だけに保存する旨と、消すボタンがある', () => {
    includes(markup, '入力内容はこの端末のブラウザにだけ保存し、外部には送信しません。');
    includes(markup, '保存した入力内容を消す');
  });
});

group(PUBLIC_DIFF, () => {
  test('og:image が相対パス', () => {
    const m = /<meta property="og:image" content="([^"]*)"/.exec(markup);
    assert.ok(m, 'og:image がない');
    assert.ok(m[1] && !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(m[1]), '相対パスではない：' + m[1]);
  });
  test('GA4タグが0件', () => {
    eq(count(page, /googletagmanager\.com|google-analytics\.com|\bgtag\s*\(/g), 0, '件数');
  });
  test('GoatCounterが0件', () => { eq(count(page, /goatcounter|gc\.zgo\.at/gi), 0, '件数'); });
  test('外部スクリプトが0件', () => { eq(count(page, /<script\b[^>]*\ssrc\s*=/gi), 0, '件数'); });
  test('scriptは app の1つだけ', () => { eq(count(page, /<script\b/gi), 1, '個数'); });
  test('ページ全体で innerHTML / fetch / XHR が0件', () => {
    eq(count(page, /innerHTML|\bfetch\s*\(|XMLHttpRequest/g), 0, '件数');
  });
});

/* ---------- 集計 ---------- */

const failed = results.filter((r) => !r.ok);
const excluded = isPackage ? failed.filter((r) => r.group === PUBLIC_DIFF) : [];
const blocking = failed.length - excluded.length;

if (excluded.length) {
  console.log('\n--package：FAILのうち' + excluded.length + '件は「' + PUBLIC_DIFF + '」のため、終了コードに含めない');
}
console.log('\n合計 PASS ' + (results.length - failed.length) + ' / FAIL ' + failed.length);
process.exitCode = blocking > 0 ? 1 : 0;
