'use strict';

/*
 * サブスク棚卸し 年間コストチェッカー のテスト
 * 実行: node test.js（同じディレクトリの index.html を読む）
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

let passed = 0;
let failed = 0;

function section(title) {
  console.log('\n[' + title + ']');
}

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('PASS ' + name);
  } catch (e) {
    failed += 1;
    console.log('FAIL ' + name);
    console.log('     ' + String(e && e.message ? e.message : e).split('\n').join('\n     '));
  }
}

function near(actual, expected, label) {
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) < 1e-6,
    (label || '値') + ': 期待 ' + expected + ' / 実際 ' + actual
  );
}

function row(amount, cycle, extra) {
  return Object.assign(
    { name: 'テスト', amount: amount, cycle: cycle || 'monthly', freq: 'often', cancel: false, category: 'その他' },
    extra || {}
  );
}

/* ---------- 読み込みと抽出 ---------- */
let html = '';
let calc = {};

section('読み込み');

test('index.html を読み込める', function () {
  html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert.ok(html.length > 0, 'index.html が空');
});

test('CALC範囲を抽出して評価できる', function () {
  const begin = '/*CALC-BEGIN*/';
  const end = '/*CALC-END*/';
  assert.strictEqual(html.split(begin).length - 1, 1, 'CALC-BEGIN は1か所だけ必要');
  assert.strictEqual(html.split(end).length - 1, 1, 'CALC-END は1か所だけ必要');
  const from = html.indexOf(begin) + begin.length;
  const to = html.indexOf(end);
  assert.ok(to > from, 'CALC-END が CALC-BEGIN より前にある');
  const names = ['parseYen', 'toYearly', 'roundYen', 'formatYen', 'classifyRow', 'collectItems', 'calcSubscription', 'buildCopyText'];
  const loaded = new Function(html.slice(from, to) + '\nreturn {' + names.join(',') + '};')();
  names.forEach(function (n) {
    assert.strictEqual(typeof loaded[n], 'function', n + ' が関数ではない');
  });
  calc = loaded;
});

/* ---------- 計算 ---------- */
section('周期の換算と合計');

test('月額のみ: 1000円 → 月1000・年12000', function () {
  const r = calc.calcSubscription([row('1000', 'monthly')], '');
  near(r.monthlyTotal, 1000);
  near(r.yearlyTotal, 12000);
});

test('年額のみ: 12000円 → 月1000（÷12）・年12000', function () {
  const r = calc.calcSubscription([row('12000', 'yearly')], '');
  near(r.monthlyTotal, 1000);
  near(r.yearlyTotal, 12000);
});

test('週額のみ: 500円 → 年26000（×52）', function () {
  near(calc.calcSubscription([row('500', 'weekly')], '').yearlyTotal, 26000);
});

test('週額のみ: 500円 → 月換算 500×52÷12', function () {
  near(calc.calcSubscription([row('500', 'weekly')], '').monthlyTotal, 500 * 52 / 12);
});

test('月額・年額・週額の混在合計', function () {
  const r = calc.calcSubscription([row('1000', 'monthly'), row('10000', 'yearly'), row('500', 'weekly')], '');
  near(r.yearlyTotal, 48000);
  near(r.monthlyTotal, 4000);
});

test('年額10000円の月換算は丸めずに保持する（833.33…）', function () {
  const r = calc.calcSubscription([row('10000', 'yearly')], '');
  near(r.monthlyTotal, 10000 / 12);
  assert.notStrictEqual(r.monthlyTotal, 833);
});

test('年額10000円の月換算の表示は833円', function () {
  const r = calc.calcSubscription([row('10000', 'yearly')], '');
  assert.strictEqual(calc.formatYen(r.monthlyTotal), '833円');
});

test('合計は丸め前の値から出す（年額10000円×3 → 月2500円、2499円ではない）', function () {
  const r = calc.calcSubscription([row('10000', 'yearly'), row('10000', 'yearly'), row('10000', 'yearly')], '');
  near(r.monthlyTotal, 2500);
  assert.strictEqual(calc.formatYen(r.monthlyTotal), '2,500円');
});

test('formatYen は四捨五入して3桁区切りにする', function () {
  assert.strictEqual(calc.formatYen(1234567.5), '1,234,568円');
  assert.strictEqual(calc.formatYen(999.4), '999円');
  assert.strictEqual(calc.formatYen(0), '0円');
});

test('0件なら合計・件数は0で、内訳とエラーは空', function () {
  const r = calc.calcSubscription([], '');
  assert.strictEqual(r.count, 0);
  assert.strictEqual(r.yearlyTotal, 0);
  assert.strictEqual(r.monthlyTotal, 0);
  assert.deepStrictEqual(r.byCategory, []);
  assert.deepStrictEqual(r.errors, []);
});

section('利用頻度と解約検討');

test('ほぼ使わない契約だけを年間で合計する', function () {
  const r = calc.calcSubscription([
    row('1000', 'monthly', { freq: 'rarely' }),
    row('6000', 'yearly', { freq: 'rarely' }),
    row('2000', 'monthly', { freq: 'sometimes' }),
    row('3000', 'monthly', { freq: 'often' })
  ], '');
  near(r.rarelyYearly, 18000);
});

test('解約検討にチェックした契約だけを年間で合計する', function () {
  const r = calc.calcSubscription([
    row('1000', 'monthly', { cancel: true }),
    row('100', 'weekly', { cancel: true }),
    row('5000', 'monthly')
  ], '');
  near(r.cancelYearly, 17200);
});

test('ほぼ使わない・解約検討の両方に入る契約は、合計では1回だけ数える', function () {
  const r = calc.calcSubscription([row('1000', 'monthly', { freq: 'rarely', cancel: true })], '');
  near(r.rarelyYearly, 12000);
  near(r.cancelYearly, 12000);
  near(r.yearlyTotal, 12000);
});

test('該当がなければ、ほぼ使わない・解約検討は0', function () {
  const r = calc.calcSubscription([row('1000', 'monthly')], '');
  assert.strictEqual(r.rarelyYearly, 0);
  assert.strictEqual(r.cancelYearly, 0);
});

section('カテゴリ別集計');

test('カテゴリごとに月換算・年間・件数を出す', function () {
  const r = calc.calcSubscription([
    row('1000', 'monthly', { category: '動画' }),
    row('6000', 'yearly', { category: '動画' }),
    row('500', 'monthly', { category: '音楽' })
  ], '');
  assert.strictEqual(r.byCategory.length, 2);
  const video = r.byCategory.find(function (g) { return g.category === '動画'; });
  const music = r.byCategory.find(function (g) { return g.category === '音楽'; });
  near(video.yearly, 18000);
  near(video.monthly, 1500);
  assert.strictEqual(video.count, 2);
  near(music.yearly, 6000);
  near(music.monthly, 500);
  assert.strictEqual(music.count, 1);
});

test('未知のカテゴリと未指定のカテゴリは「その他」にまとめる', function () {
  const r = calc.calcSubscription([
    row('100', 'monthly', { category: '存在しない分類' }),
    row('200', 'monthly', { category: undefined }),
    row('300', 'monthly', { category: 'その他' })
  ], '');
  assert.strictEqual(r.byCategory.length, 1);
  assert.strictEqual(r.byCategory[0].category, 'その他');
  assert.strictEqual(r.byCategory[0].count, 3);
  near(r.byCategory[0].yearly, 7200);
});

test('カテゴリは年間額の大きい順に並ぶ', function () {
  const r = calc.calcSubscription([
    row('100', 'monthly', { category: '音楽' }),
    row('900', 'monthly', { category: 'クラウド' }),
    row('500', 'monthly', { category: 'アプリ' })
  ], '');
  assert.deepStrictEqual(r.byCategory.map(function (g) { return g.category; }), ['クラウド', 'アプリ', '音楽']);
});

test('カテゴリ別の合計が、全体の合計・件数と一致する', function () {
  const r = calc.calcSubscription([
    row('1480', 'monthly', { category: '動画' }),
    row('10000', 'yearly', { category: 'クラウド' }),
    row('333', 'weekly', { category: 'ジム・習い事' })
  ], '');
  near(r.byCategory.reduce(function (s, g) { return s + g.yearly; }, 0), r.yearlyTotal);
  near(r.byCategory.reduce(function (s, g) { return s + g.monthly; }, 0), r.monthlyTotal);
  assert.strictEqual(r.byCategory.reduce(function (s, g) { return s + g.count; }, 0), r.count);
});

section('行の判定');

test('件数は有効な行だけを数える', function () {
  const r = calc.calcSubscription([row('100'), row('200'), row('abc'), row('', 'monthly', { name: '' })], '');
  assert.strictEqual(r.count, 2);
});

test('名前も金額も空の行は、エラーにせず除外する', function () {
  const r = calc.calcSubscription([row('', 'monthly', { name: '' }), row(' ', 'monthly', { name: ' ' }), row('1000')], '');
  assert.strictEqual(r.count, 1);
  assert.deepStrictEqual(r.errors, []);
  near(r.yearlyTotal, 12000);
});

test('名前だけで金額が空の行はエラー', function () {
  const r = calc.calcSubscription([row('', 'monthly', { name: '動画サービス' })], '');
  assert.strictEqual(r.count, 0);
  assert.deepStrictEqual(r.errors, [0]);
  assert.strictEqual(calc.classifyRow({ name: '動画サービス', amount: '' }).reason, 'empty');
});

test('金額だけで名前が空の行は「名称未入力」として計算する', function () {
  const rows = [row('1000', 'monthly', { name: '' })];
  const r = calc.calcSubscription(rows, '');
  assert.strictEqual(r.count, 1);
  assert.deepStrictEqual(r.errors, []);
  near(r.yearlyTotal, 12000);
  assert.strictEqual(calc.collectItems(rows)[0].name, '名称未入力');
});

test('負数の行はエラーになり、合計に入らない', function () {
  const r = calc.calcSubscription([row('1000'), row('-500')], '');
  assert.deepStrictEqual(r.errors, [1]);
  assert.strictEqual(r.count, 1);
  near(r.yearlyTotal, 12000);
});

test('数字でない金額の行はエラーになり、合計に入らない', function () {
  const r = calc.calcSubscription([row('abc'), row('1000'), row('12a')], '');
  assert.deepStrictEqual(r.errors, [0, 2]);
  assert.strictEqual(r.count, 1);
  near(r.yearlyTotal, 12000);
});

test('0円は有効な1件として数える', function () {
  const r = calc.calcSubscription([row('0')], '');
  assert.strictEqual(r.count, 1);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.yearlyTotal, 0);
});

section('手取りに対する割合');

test('月3000円・手取り300000円 → 1%', function () {
  near(calc.calcSubscription([row('3000')], '300000').ratioPercent, 1);
});

test('割合は小数第1位に丸める（切り捨て側 1.333… → 1.3）', function () {
  near(calc.calcSubscription([row('4000')], '300000').ratioPercent, 1.3);
});

test('割合は小数第1位に丸める（切り上げ側 1.666… → 1.7）', function () {
  near(calc.calcSubscription([row('5000')], '300000').ratioPercent, 1.7);
});

test('手取りが全角・カンマ区切りでも割合を出す', function () {
  near(calc.calcSubscription([row('3000')], '３００，０００').ratioPercent, 1);
});

test('手取りが未入力なら ratioPercent は null', function () {
  assert.strictEqual(calc.calcSubscription([row('3000')], '').ratioPercent, null);
  assert.strictEqual(calc.calcSubscription([row('3000')], undefined).ratioPercent, null);
});

test('手取りが0なら ratioPercent は null', function () {
  assert.strictEqual(calc.calcSubscription([row('3000')], '0').ratioPercent, null);
});

test('手取りが負数なら ratioPercent は null', function () {
  assert.strictEqual(calc.calcSubscription([row('3000')], '-300000').ratioPercent, null);
});

test('手取りが数字でなければ ratioPercent は null', function () {
  assert.strictEqual(calc.calcSubscription([row('3000')], 'abc').ratioPercent, null);
});

section('金額の読み取り');

test('全角数字を読み取る', function () {
  assert.deepStrictEqual(calc.parseYen('１５００'), { status: 'ok', value: 1500 });
});

test('半角・全角のカンマ区切りを読み取る', function () {
  assert.deepStrictEqual(calc.parseYen('1,500'), { status: 'ok', value: 1500 });
  assert.deepStrictEqual(calc.parseYen('１，５００'), { status: 'ok', value: 1500 });
});

test('円記号・「円」・前後の空白が付いていても読み取る', function () {
  assert.strictEqual(calc.parseYen('¥1,500').value, 1500);
  assert.strictEqual(calc.parseYen('￥1500').value, 1500);
  assert.strictEqual(calc.parseYen(' 1500円 ').value, 1500);
});

test('空文字・空白・null・undefined は empty', function () {
  ['', '  ', null, undefined].forEach(function (v) {
    assert.deepStrictEqual(calc.parseYen(v), { status: 'empty', value: null });
  });
});

test('半角・全角のマイナスは negative', function () {
  assert.strictEqual(calc.parseYen('-500').status, 'negative');
  assert.strictEqual(calc.parseYen('－５００').status, 'negative');
});

test('小数・文字・指数表記は invalid', function () {
  ['1.5', '１．５', 'abc', '1e3'].forEach(function (v) {
    assert.strictEqual(calc.parseYen(v).status, 'invalid', v);
  });
});

test('上限の9,999,999円は有効、1円超えると too_large', function () {
  assert.deepStrictEqual(calc.parseYen('9999999'), { status: 'ok', value: 9999999 });
  assert.strictEqual(calc.parseYen('10000000').status, 'too_large');
});

section('コピー用テキスト');

function copySample() {
  const rows = [
    row('1480', 'monthly', { name: '動画A', category: '動画', cancel: true, freq: 'rarely' }),
    row('10000', 'yearly', { name: 'クラウドB', category: 'クラウド', freq: 'sometimes' }),
    row('500', 'weekly', { name: '' })
  ];
  return calc.buildCopyText(calc.calcSubscription(rows, '271828'), rows);
}

function lineOf(text, word) {
  const found = text.split('\n').filter(function (l) { return l.startsWith('・') && l.includes(word); });
  assert.strictEqual(found.length, 1, '「' + word + '」の明細が1行ではない');
  return found[0];
}

test('年間合計・月換算合計・件数が入る', function () {
  const text = copySample();
  assert.ok(text.includes('年間合計：53,760円'), text);
  assert.ok(text.includes('月換算合計：4,480円'), text);
  assert.ok(text.includes('3件'), text);
});

test('ほぼ使わない・解約検討分の年間額が入る', function () {
  const text = copySample();
  assert.ok(text.includes('ほぼ使わない：年間17,760円'), text);
  assert.ok(text.includes('解約検討分：年間17,760円'), text);
});

test('明細に名前・周期・金額・月換算・利用頻度が入る', function () {
  const line = lineOf(copySample(), 'クラウドB');
  ['年額10,000円', '月換算833円', 'ときどき'].forEach(function (w) {
    assert.ok(line.includes(w), w + ' がない: ' + line);
  });
});

test('名前が空の契約は、明細で「名称未入力」と出る', function () {
  assert.ok(lineOf(copySample(), '名称未入力').includes('週額500円'));
});

test('解約検討マークは、チェックした契約の明細にだけ付く', function () {
  const text = copySample();
  assert.ok(lineOf(text, '動画A').includes('【解約を検討】'));
  assert.ok(!lineOf(text, 'クラウドB').includes('【解約を検討】'));
  assert.ok(!lineOf(text, '名称未入力').includes('【解約を検討】'));
});

test('手取りの金額と割合は入らない', function () {
  const text = copySample();
  ['手取り', '割合', '%', '％', '271828', '271,828'].forEach(function (w) {
    assert.ok(!text.includes(w), w + ' が入っている');
  });
});

test('金額を確認できない行は明細に出さず、除外件数を書く', function () {
  const rows = [row('1000', 'monthly', { name: '有効' }), row('abc', 'monthly', { name: '読めない行' })];
  const text = calc.buildCopyText(calc.calcSubscription(rows, ''), rows);
  assert.ok(!text.includes('読めない行'), text);
  assert.ok(/確認できない1件/.test(text), text);
});

/* ---------- 静的検査 ---------- */
function page() {
  assert.ok(html.length > 0, 'index.html を読み込めていない');
  return html;
}

function css() {
  const blocks = page().match(/<style[^>]*>[\s\S]*?<\/style>/gi);
  assert.ok(blocks, 'style 要素がない');
  return blocks.join('\n');
}

/* head・script・style・タグを除いた、画面に出る文言 */
function visibleText() {
  return page()
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
    .replace(/<[^>]+>/g, '');
}

function absent(pattern) {
  const hit = page().match(pattern);
  assert.ok(!hit, '見つかった: ' + (hit && hit[0]));
}

section('デザイン');

[
  ['--bg', '#F5F5F7'],
  ['--paper', '#FFFFFF'],
  ['--ink', '#1D1D1F'],
  ['--sub', '#6E6E73'],
  ['--line', '#D2D2D7'],
  ['--accent', '#0066CC']
].forEach(function (token) {
  test('固定トークン ' + token[0] + ' が ' + token[1], function () {
    assert.ok(new RegExp('[\\s{;]' + token[0] + '\\s*:\\s*' + token[1] + '\\s*;', 'i').test(css()), '定義がない');
  });
});

test('box-shadow を使っていない', function () { absent(/box-shadow/i); });
test('text-shadow を使っていない', function () { absent(/text-shadow/i); });
test('gradient を使っていない', function () { absent(/gradient/i); });

test('prefers-reduced-motion に対応している', function () {
  assert.ok(/@media[^{]*prefers-reduced-motion\s*:\s*reduce/.test(css()), '指定がない');
});

test('tabular-nums を使っている', function () {
  assert.ok(/font-variant-numeric\s*:\s*tabular-nums/.test(css()), '指定がない');
});

section('安全性と外部通信');

test('インラインスクリプトに構文エラーがない', function () {
  const scripts = Array.from(page().matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi));
  assert.ok(scripts.length > 0, 'script 要素がない');
  scripts.forEach(function (m) { new vm.Script(m[1]); });
});

test('innerHTML を使っていない', function () { absent(/innerHTML/); });
test('fetch を使っていない', function () { absent(/\bfetch\s*\(/); });
test('XMLHttpRequest を使っていない', function () { absent(/XMLHttpRequest/); });
test('WebSocket を使っていない', function () { absent(/WebSocket/); });
test('sendBeacon・EventSource を使っていない', function () { absent(/sendBeacon|EventSource/); });
test('外部スクリプトを読み込んでいない', function () { absent(/<script\b[^>]*\bsrc\s*=/i); });

test('外部CSSを読み込んでいない', function () {
  absent(/<link\b[^>]*\brel\s*=\s*["']?[^"'>]*stylesheet/i);
  absent(/@import/i);
  absent(/url\(\s*["']?(?:https?:)?\/\//i);
});

section('ページの内容');

test('title に「サブスク」が入っている', function () {
  const m = page().match(/<title>([\s\S]*?)<\/title>/i);
  assert.ok(m && m[1].includes('サブスク'), 'title に「サブスク」がない');
});

test('og:image が相対パスの og.png', function () {
  const tag = (page().match(/<meta\b[^>]*>/gi) || []).find(function (t) {
    return /property\s*=\s*["']og:image["']/i.test(t);
  });
  assert.ok(tag, 'og:image がない');
  assert.ok(/content\s*=\s*["'](?:\.\/)?og\.png["']/i.test(tag), tag);
});

test('先行案内の mailto がある', function () {
  assert.ok(/href\s*=\s*["']mailto:velvet-orbit-317@muse\.ai[?"']/i.test(page()), 'mailto がない');
});

test('先行案内に「¥500」「準備中」がある', function () {
  const text = visibleText();
  assert.ok(/[¥￥]500(?!\d)/.test(text), '¥500 がない');
  assert.ok(text.includes('準備中'), '準備中 がない');
});

test('先行案内に「料金は発生しません」がある', function () {
  assert.ok(visibleText().includes('料金は発生しません'), '文言がない');
});

test('免責: 金融に関する助言ではないと書いている', function () {
  assert.ok(/金融[^。]*助言[^。]*(?:ではありません|ではない|ではなく)/.test(visibleText()), '文言がない');
});

test('免責: 契約条件や違約金は各自で確認するよう書いている', function () {
  const sentence = visibleText().split(/[。\n]/).find(function (s) {
    return s.includes('契約条件') && s.includes('違約金') && s.includes('確認');
  });
  assert.ok(sentence, '該当する文がない');
});

test('localStorage に保存し、読み戻している', function () {
  assert.ok(/localStorage\.setItem\s*\(/.test(page()), 'setItem がない');
  assert.ok(/localStorage\.getItem\s*\(/.test(page()), 'getItem がない');
});

test('入力エラーを aria-invalid で示している', function () {
  assert.ok(/setAttribute\(\s*['"]aria-invalid['"]\s*,\s*['"]true['"]\s*\)/.test(page()), '設定している箇所がない');
});

test('label 要素があり、手取り欄と入力行の各欄に対応している', function () {
  const labels = page().match(/<label\b[^>]*>/gi) || [];
  assert.ok(labels.length > 0, 'label 要素がない');
  assert.ok(labels.some(function (l) { return /\sfor="take-home"/.test(l); }), '手取り欄の label がない');
  ['name', 'amount', 'category'].forEach(function (f) {
    assert.ok(labels.some(function (l) { return l.includes('data-for="' + f + '"'); }), f + ' の label がない');
  });
});

/* ---------- 結果 ---------- */
console.log('\n合計 ' + (passed + failed) + '件 / PASS ' + passed + '件 / FAIL ' + failed + '件');
if (failed > 0) process.exit(1);
