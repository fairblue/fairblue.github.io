/*
 * 作成：Claude Code（claude-opus-5-6）
 * 期待値の正本：SOURCE-CHECK.md（4章の検算例）　画面の正本：DESIGN-PLAN.md
 * 作成時は書き込み権限がなく、このテストは未実行。合否は実行して確かめること。
 *
 * node test.js            すべての失敗を終了コードに反映する
 * node test.js --package  「公開差分」の失敗を終了コードから外す
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const PACKAGE = process.argv.includes('--package');
const PUBLIC_GROUP = '静的検査（公開差分）';
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

const script = /<script id="app">([\s\S]*?)<\/script>/.exec(html);
if (!script) {
  console.error('index.html に <script id="app"> が見つかりません');
  process.exit(1);
}
const sandbox = { module: { exports: {} } };
vm.runInNewContext(script[1], sandbox, { filename: 'index.html#app' });
const app = sandbox.module.exports;

const groups = new Map();
function test(group, name, fn) {
  if (!groups.has(group)) groups.set(group, { pass: 0, failures: [] });
  const g = groups.get(group);
  try {
    fn();
    g.pass++;
  } catch (e) {
    g.failures.push(name + '\n      ' + String(e.message).split('\n').join('\n      '));
  }
}
// vm の中で作られたオブジェクトは prototype が違うため、JSON にそろえて比べる
const plain = (v) => JSON.parse(JSON.stringify(v));
const same = (actual, expected) => assert.deepStrictEqual(plain(actual), expected);
const eq = assert.strictEqual;

function calc(over) {
  return app.calculate(Object.assign(
    { wageMode: 'monthly', amount: '300000', startDate: '', periods: '12', topUp: 'yes' }, over));
}
function ok(over) {
  const r = calc(over);
  eq(r.status, 'ok', JSON.stringify(r.errors));
  return r;
}
function fails(over, key) {
  const r = calc(over);
  eq(r.status, 'error');
  same(Object.keys(r.errors), [key]);
  assert.ok(r.errors[key].length > 0);
}

/* ---------- 検算例 ---------- */
const EX = '検算例（SOURCE-CHECK 4章）';
function example(name, input, want) {
  test(EX, name, () => {
    const r = ok(input);
    eq(r.w0, want.w0, 'w0');
    eq(r.w, want.w, 'w');
    eq(r.limit, want.limit, 'limit');
    same(r.periods.map((p) => p.amount), want.amounts);
    eq(r.baseTotal, want.base, 'baseTotal');
    eq(r.topUp, want.topUp, 'topUp');
    eq(r.grandTotal, want.total, 'grandTotal');
  });
}
const rows = (a, na, b, nb) => Array(na).fill(a).concat(Array(nb).fill(b));

example('例1 月給30万円・12期間', {},
  { w0: 10000, w: 10000, limit: 'none', amounts: rows(201000, 6, 150000, 6), base: 2106000, topUp: 36400, total: 2142400 });
example('例2 上限到達', { amount: '500000' },
  { w0: 16666, w: 16540, limit: 'upper', amounts: rows(332454, 6, 248100, 6), base: 3483324, topUp: 60205, total: 3543529 });
example('例3 下限適用', { amount: '90000' },
  { w0: 3000, w: 3203, limit: 'lower', amounts: rows(64380, 6, 48045, 6), base: 674550, topUp: 11658, total: 686208 });
example('例4 境界の前後と端数', { wageMode: 'total6', amount: '1700000', periods: '8' },
  { w0: 9444, w: 9444, limit: 'none', amounts: rows(189824, 6, 141660, 2), base: 1422264, topUp: 34376, total: 1456640 });
test(EX, '例5 期間の中で境界を跨ぐ', () => {
  eq(app.periodAmount(10000, 178), 153400);
  eq(app.periodAmount(16540, 178), 253723);
});
[['yes', 36400, true, 237400], ['no', 0, false, 201000], ['unknown', 36400, false, 201000]].forEach(([topUp, extra, included, total]) => {
  test(EX, '例6 期間数1・上乗せ ' + topUp, () => {
    const r = ok({ periods: '1', topUp });
    eq(r.baseTotal, 201000);
    eq(r.topUp, extra);
    eq(r.topUpIncluded, included);
    eq(r.grandTotal, total);
  });
});
[[2977200, 16540, 16540, 'none'], [2977380, 16541, 16540, 'upper'], [576540, 3203, 3203, 'none'], [576539, 3202, 3203, 'lower']].forEach(([sum, w0, w, limit]) => {
  test(EX, '例7 6か月合計 ' + sum, () => {
    const r = ok({ wageMode: 'total6', amount: String(sum) });
    same([r.w0, r.w, r.limit], [w0, w, limit]);
  });
});

/* ---------- 境界 ---------- */
const BD = '計算の境界';
[[150, 201000], [151, 199300], [179, 151700], [180, 150000], [181, 150000]].forEach(([prior, want]) => {
  test(BD, 'periodAmount(10000, ' + prior + ')', () => eq(app.periodAmount(10000, prior), want));
});
[[16539, 16539, 'none'], [16540, 16540, 'none'], [16541, 16540, 'upper'], [3202, 3203, 'lower'], [3203, 3203, 'none'], [3204, 3204, 'none']].forEach(([w0, w, limit]) => {
  test(BD, 'applyLimits(' + w0 + ')', () => same(app.applyLimits(w0), { w, limit }));
});
test(BD, 'wageDaily の2つの入力方法', () => {
  eq(app.wageDaily(1800000, 'total6'), 10000);
  eq(app.wageDaily(300000, 'monthly'), 10000);
  eq(app.wageDaily(1700000, 'total6'), 9444);
});
test(BD, '6期間目は67%、7期間目は50%', () => {
  const p = ok({ periods: '7' }).periods;
  same([p[5].index, p[5].days67, p[5].days50, p[5].rateLabel], [6, 30, 0, '67%']);
  same([p[6].index, p[6].days67, p[6].days50, p[6].rateLabel], [7, 0, 30, '50%']);
});
test(BD, '期間数24', () => {
  const r = ok({ periods: '24', topUp: 'no' });
  eq(r.periods.length, 24);
  eq(r.grandTotal, 201000 * 6 + 150000 * 18);
});
test(BD, '上乗せは1期間でも28日分', () => {
  eq(ok({ periods: '1' }).topUpDays, 28);
  eq(ok({ periods: '24' }).topUp, 36400);
});

/* ---------- 入力 ---------- */
const IN = '入力の検証';
[['空', ''], ['空白だけ', '  '], ['0', '0'], ['負数', '-1'], ['文字', 'abc'], ['小数', '1.5'], ['単位つき', '30万'], ['大きすぎる', '100000000'], ['未指定', undefined], ['NaN', NaN]].forEach(([name, amount]) => {
  test(IN, '賃金：' + name, () => fails({ amount }, 'amount'));
});
['0', '25', '-1', '1.5', '', 'abc'].forEach((periods) => {
  test(IN, '期間数："' + periods + '"', () => fails({ periods }, 'periods'));
});
['2027-02-30', '2027-13-01', '2027-00-10', '2027/04/01', 'incomplete', '0002-04-01'].forEach((startDate) => {
  test(IN, '日付：' + startDate, () => fails({ startDate }, 'startDate'));
});
test(IN, '選択肢以外の値', () => {
  fails({ wageMode: 'x' }, 'wageMode');
  fails({ topUp: '' }, 'topUp');
});
test(IN, '全角数字とカンマは直して受け付ける', () => {
  eq(ok({ amount: '３００，０００' }).grandTotal, 2142400);
  eq(ok({ amount: '300,000', periods: '１２' }).grandTotal, 2142400);
});
test(IN, '賃金1円と入力上限は受け付ける', () => {
  eq(ok({ amount: '1' }).limit, 'lower');
  eq(ok({ amount: '99999999' }).limit, 'upper');
});
test(IN, '複数の誤りをまとめて返す', () => {
  same(Object.keys(calc({ amount: '', periods: '0' }).errors), ['amount', 'periods']);
  eq(app.calculate().status, 'error');
});

/* ---------- 日付 ---------- */
const DT = '日付';
test(DT, '月末開始（2027-01-31）', () => same(app.periodDates('2027-01-31', 3), [
  { startDate: '2027-01-31', endDate: '2027-02-27' },
  { startDate: '2027-02-28', endDate: '2027-03-30' },
  { startDate: '2027-03-31', endDate: '2027-04-29' }
]));
test(DT, 'うるう年の2月（2028-01-31）', () => eq(app.periodDates('2028-01-31', 2)[1].startDate, '2028-02-29'));
test(DT, '月初開始と年またぎ', () => {
  const d = app.periodDates('2027-04-01', 12);
  same(d[0], { startDate: '2027-04-01', endDate: '2027-04-30' });
  same(d[11], { startDate: '2028-03-01', endDate: '2028-03-31' });
});
test(DT, '結果の期間に日付が入り、金額は変わらない', () => {
  const r = ok({ startDate: '2027-01-31' });
  eq(r.periods[1].startDate, '2027-02-28');
  eq(r.periods[1].endDate, '2027-03-30');
  eq(r.grandTotal, 2142400);
  eq(ok({}).periods[0].startDate, '');
});
test(DT, '不正な日付は空の一覧', () => same(app.periodDates('2027-02-30', 3), []));
test(DT, '日付の表示', () => {
  eq(app.dateRange('2027-04-01', '2027-04-30'), '2027/4/1〜4/30');
  eq(app.dateRange('2027-12-15', '2028-01-14'), '2027/12/15〜2028/1/14');
});

/* ---------- コピー ---------- */
const CP = 'コピー用テキスト';
const NOTE = '1期間を30日とした目安です。支給の可否と金額はハローワークが決定します。';
test(CP, 'DESIGN-PLAN の例と一致', () => eq(app.copyText(ok({})), [
  '育児休業給付金の目安',
  '総額：2,142,400円（12期間）',
  '給付金：2,106,000円',
  '上乗せ：36,400円（対象になった場合）',
  '1〜6期間目：各201,000円',
  '7〜12期間目：各150,000円',
  '計算に使った賃金日額：10,000円',
  NOTE
].join('\n')));
test(CP, '期間数1と7', () => {
  assert.ok(app.copyText(ok({ periods: '1' })).includes('\n1期間目：201,000円\n'));
  assert.ok(app.copyText(ok({ periods: '7' })).includes('\n7期間目：150,000円\n'));
});
test(CP, 'わからない・対象外でも総額と免責が入る', () => {
  const unknown = app.copyText(ok({ topUp: 'unknown' }));
  const none = app.copyText(ok({ topUp: 'no' }));
  [unknown, none].forEach((t) => assert.ok(t.includes('総額：2,106,000円') && t.includes(NOTE)));
  assert.ok(unknown.includes('さらに約36,400円'));
  assert.ok(none.includes('上乗せ：0円'));
});
test(CP, '上限の適用を書く', () => assert.ok(app.copyText(ok({ amount: '500000' })).includes('16,540円（上限を適用）')));
test(CP, 'エラーの結果は空', () => eq(app.copyText(calc({ amount: '' })), ''));

/* ---------- 静的検査（共通） ---------- */
const ST = '静的検査（共通）';
const has = (name, text) => test(ST, name, () => assert.ok(html.includes(text), '見つからない：' + text));
['innerHTML', 'fetch', 'XMLHttpRequest', 'eval', 'document.write', 'box-shadow', 'text-shadow', 'drop-shadow', 'gradient'].forEach((word) => {
  test(ST, '禁止文字列なし：' + word, () => assert.ok(!html.toLowerCase().includes(word.toLowerCase())));
});
Object.entries({ bg: '#F5F5F7', paper: '#FFFFFF', ink: '#1D1D1F', sub: '#6E6E73', line: '#D2D2D7', accent: '#0066CC' }).forEach(([name, value]) => {
  test(ST, 'トークン --' + name, () => {
    const found = html.match(new RegExp('--' + name + ':\\s*([^;]+);', 'g')) || [];
    eq(found.length, 1);
    assert.ok(found[0].endsWith(value + ';'), found[0]);
  });
});
test(ST, '外部リソースなし', () => {
  assert.ok(!/<(?:link|img|iframe)\b/i.test(html));
  assert.ok(!/<script[^>]*\ssrc=/i.test(html.replace(/<script[^>]*(?:googletagmanager|goatcounter|gc\.zgo\.at)[^>]*>/gi, '')));
  assert.ok(!/@import|url\(/i.test(html));
});
test(ST, '絵文字なし', () => assert.ok(!/\p{Extended_Pictographic}/u.test(html)));
has('lang', '<html lang="ja">');
has('title', '<title>育児休業給付金 いくらもらえる？チェッカー</title>');
has('description', '<meta name="description"');
['og:title', 'og:description', 'og:type', 'og:locale'].forEach((p) => has(p, 'property="' + p + '"'));
test(ST, 'og:image', () => assert.ok(/property="og:image" content="[^"]*og\.png"/.test(html)));
has('twitter:card', 'name="twitter:card" content="summary_large_image"');
has('Fake Door の題', '育休手続きチェックシート（買い切り¥500・準備中）');
has('Fake Door の説明', '提供を準備中です。料金は発生しません。');
has('Fake Door の宛先', 'href="mailto:velvet-orbit-317@muse.ai?subject=育休手続きチェックシート先行案内希望"');
has('免責', 'この計算は目安です。支給の可否と金額は、ハローワークが決定します。対象になるかどうかや申請については、原則として勤務先を通じて確認してください。休業中に賃金が支払われた場合の減額と、出生時育児休業給付金を受けた日数の通算は、計算に入れていません。');
has('保存の説明', '入力した内容は、このブラウザの中だけに保存します。送信はしません。');
has('保存キー', 'ikukyu-kyufukin-checker-v1');
has('上限・下限の期限', '令和9年7月31日までの額');
has('aria-live', 'aria-live="polite"');
has('role=alert', 'role="alert"');
has('aria-invalid', 'aria-invalid');
has('focus-visible', ':focus-visible');
has('動きの抑制', 'prefers-reduced-motion: reduce');
has('等幅数字', 'tabular-nums');
['https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/0000135090_00001.html', 'https://www.mhlw.go.jp/content/11600000/001461102.pdf'].forEach((url) => {
  has('公式リンク ' + url.split('/').pop(), 'href="' + url + '" target="_blank" rel="noopener"');
});
test(ST, '入力欄にラベルがある', () => {
  ['amount', 'start', 'periods', 'copy-text'].forEach((id) => assert.ok(html.includes('for="' + id + '"') && html.includes('id="' + id + '"'), id));
  eq((html.match(/<legend>/g) || []).length, 2);
});
test(ST, '上乗せの初期値は「わからない」', () => assert.ok(/name="topUp" value="unknown" checked/.test(html)));

/* ---------- 静的検査（公開差分）：公開側では落ちてよい ---------- */
test(PUBLIC_GROUP, 'GAタグなし', () => assert.ok(!/googletagmanager|google-analytics|gtag\(/i.test(html)));
test(PUBLIC_GROUP, 'goatcounterなし', () => assert.ok(!/goatcounter|gc\.zgo\.at/i.test(html)));
test(PUBLIC_GROUP, 'og:image が絶対URLでない', () => assert.ok(!/property="og:image" content="https?:/i.test(html)));

/* ---------- 結果 ---------- */
let pass = 0;
let fail = 0;
let blocking = 0;
for (const [name, g] of groups) {
  const excluded = PACKAGE && name === PUBLIC_GROUP;
  pass += g.pass;
  fail += g.failures.length;
  if (!excluded) blocking += g.failures.length;
  console.log(name + '：pass ' + g.pass + ' / fail ' + g.failures.length + (excluded ? '（終了コードの判定から除外）' : ''));
  g.failures.forEach((f) => console.log('  - ' + f));
}
console.log('合計：pass ' + pass + ' / fail ' + fail);
process.exitCode = blocking ? 1 : 0;
