'use strict';
/*
 * 失業保険 基本手当チェッカー 自動テスト
 * 作成：Claude Code（claude-opus-5-5）
 * 生成時は実行権限がなく未実行。使う前に一度実行し、結果を確認すること。
 *
 * 実行：node test.js            （同じフォルダの index.html を検査する。依存パッケージなし）
 *       node test.js --package  （公開パッケージ用。下の「公開差分」の失敗だけなら exit 0）
 *
 * 期待値は SOURCE-CHECK.md の 4章と7.1〜7.5 から書き写したもので、index.html からは取っていない。
 *
 * 公開パッケージとの差分について
 *   公開側の index.html には GA4 と GoatCounter のタグが入り、og:image などが絶対URLになる。
 *   そのため「静的検査（公開差分）」の項目は、公開側では一部落ちてよい。
 *   ほかの項目と分けて数え、--package を付けた時だけ終了コードの判定から外す。
 *   「計算」「日数表」「早見表」「静的検査（共通）」の失敗は、公開側でも直す必要がある。
 *
 * 検査しないもの：画面の描画、操作、コピー、見た目（ブラウザでの確認が別に必要）
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PACKAGE_MODE = process.argv.includes('--package');
const G_CALC = '計算（No.1〜45）';
const G_DAYS = '日数表（全マス）';
const G_QUICK = '早見表（全セル）';
const G_STATIC = '静的検査（共通）';
const G_DIFF = '静的検査（公開差分）';

const results = new Map([G_CALC, G_DAYS, G_QUICK, G_STATIC, G_DIFF].map((g) => [g, { pass: 0, fails: [] }]));

// vm の中で作られた値とも比べられるよう、JSON の文字列にして比較する
const show = (value) => (value === undefined ? 'undefined' : JSON.stringify(value));

// actual は関数で渡す。例外が出ても、その項目だけを FAIL にして続ける
function check(group, name, actual, expected) {
  const bucket = results.get(group);
  let got;
  try {
    got = show(actual());
  } catch (e) {
    got = '例外: ' + e.message;
  }
  if (got === show(expected)) bucket.pass += 1;
  else bucket.fails.push(name + '\n      期待: ' + show(expected) + '\n      実際: ' + got);
}

/* ---------- 読み込み ---------- */

let html;
let appCode;
let Checker;
try {
  html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const match = html.match(/<script\b[^>]*\bid=["']app["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) throw new Error('script id="app" が見つからない');
  appCode = match[1];
  // document を渡さないので、画面の処理は動かず計算関数だけが読み込まれる
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(appCode, sandbox, { filename: 'index.html#app' });
  Checker = sandbox.module.exports;
  if (typeof Checker.calculate !== 'function') throw new Error('module.exports に Checker が入っていない');
} catch (e) {
  console.error('FAIL 読み込み: ' + e.message);
  process.exit(1);
}

// 画面と同じ入口（文字列の入力）から計算する。w0 × 180 を6か月の合計として渡す
const run = (age, w0, reason, years, months) => Checker.calculate({
  mode: 'total',
  wage: String(w0 * 180),
  age: String(age),
  years: String(years),
  months: String(months),
  reason
});

/* ---------- 7.1 日額 ---------- */

const DAILY = [
  // No., 年齢, w0, 期待日額, 上限・下限の適用
  [1, 40, 3000, 2562, 'lower'],
  [2, 40, 5479, 4383, null],
  [3, 40, 5480, 4384, null],
  [4, 40, 6000, 4683, null],
  [5, 40, 9000, 6013, null],
  [6, 40, 13490, 6745, null],
  [7, 40, 13491, 6745, null],
  [8, 29, 15000, 7450, 'upper'],
  [9, 30, 15000, 7500, null],
  [10, 44, 17000, 8270, 'upper'],
  [11, 45, 17000, 8500, null],
  [12, 59, 20000, 9110, 'upper'],
  [13, 60, 20000, 7830, 'upper'],
  [14, 59, 10000, 6307, null],
  [15, 60, 10000, 5348, null],
  [16, 60, 7000, 5039, null],
  [17, 60, 5480, 4384, null],
  [18, 60, 12120, 5454, null],
  [19, 60, 12121, 5454, null]
];
DAILY.forEach(([no, age, w0, y, limit]) => {
  check(G_CALC, `No.${no} 日額 ${age}歳 w0=${w0}`, () => {
    const r = run(age, w0, 'jiko', 5, 0);
    return { 関数: Checker.benefitDaily(age, w0), 入力から: r.y, 適用: r.limit };
  }, { 関数: y, 入力から: y, 適用: limit });
});

check(G_CALC, 'No.20 65歳は計算しない', () => {
  const r = run(65, 10000, 'jiko', 5, 0);
  return { 関数: Checker.benefitDaily(65, 10000), status: r.status, 金額なし: !('y' in r) && !('total' in r) };
}, { 関数: null, status: 'senior', 金額なし: true });

/* ---------- 7.2 入力の換算 ---------- */

[
  [21, 1500000, 'total', 8333],
  [22, 250000, 'monthly', 8333],
  [23, 1080000, 'total', 6000]
].forEach(([no, amount, mode, w0]) => {
  check(G_CALC, `No.${no} 換算 ${mode} ${amount}円`, () => ({
    関数: Checker.wageDaily(amount, mode),
    入力から: Checker.calculate({ mode, wage: String(amount), age: '40', years: '5', months: '0', reason: 'jiko' }).w0
  }), { 関数: w0, 入力から: w0 });
});

/* ---------- 7.3 給付日数 ---------- */

[
  [24, 'jiko', 40, 9, 11, 90],
  [25, 'jiko', 40, 10, 0, 120],
  [26, 'jiko', 40, 19, 11, 120],
  [27, 'jiko', 40, 20, 0, 150],
  [28, 'kaisha', 29, 5, 0, 120],
  [29, 'kaisha', 30, 5, 0, 180],
  [30, 'kaisha', 34, 4, 11, 120],
  [31, 'kaisha', 35, 4, 11, 150],
  [32, 'kaisha', 44, 20, 0, 270],
  [33, 'kaisha', 45, 20, 0, 330],
  [34, 'kaisha', 60, 20, 0, 240],
  [35, 'kaisha', 50, 0, 11, 90],
  [36, 'kaisha', 50, 1, 0, 180],
  [37, 'konnan', 44, 1, 0, 300],
  [38, 'konnan', 45, 1, 0, 360],
  [39, 'konnan', 45, 0, 11, 150]
].forEach(([no, reason, age, years, months, days]) => {
  check(G_CALC, `No.${no} 日数 ${reason} ${age}歳 ${years}年${months}か月`,
    () => run(age, 9000, reason, years, months).days, days);
});

check(G_CALC, 'No.40 29歳で20年はエラー', () => {
  const r = run(29, 9000, 'kaisha', 20, 0);
  return { status: r.status, 項目: Object.keys(r.errors || {}) };
}, { status: 'error', 項目: ['combo'] });

/* ---------- 7.4 総額 ---------- */

[
  [41, 40, 9000, 'jiko', 5, 6013, 90, 541170, '1年'],
  [42, 35, 10000, 'kaisha', 12, 6307, 240, 1513680, '1年'],
  [43, 50, 20000, 'kaisha', 20, 9110, 330, 3006300, '1年＋30日'],
  [44, 45, 9000, 'konnan', 5, 6013, 360, 2164680, '1年＋60日'],
  [45, 63, 10000, 'teinen', 30, 5348, 150, 802200, '1年']
].forEach(([no, age, w0, reason, years, y, days, total, period]) => {
  check(G_CALC, `No.${no} 総額 ${reason} ${age}歳 w0=${w0} ${years}年`, () => {
    const r = run(age, w0, reason, years, 0);
    return { y: r.y, days: r.days, total: r.total, period: r.period };
  }, { y, days, total, period });
});

/* ---------- 4.1〜4.3 日数表 ---------- */

// 各マスについて、年齢帯の全年齢 × 期間の下端と上端で照合する。20年以上の上端は50年で代表させる
const COLS_GENERAL = [['10年未満', 0, 119], ['10〜20年', 120, 239], ['20年以上', 240, 600]];
const COLS_COMPANY = [['1年未満', 0, 11], ['1〜5年', 12, 59], ['5〜10年', 60, 119], ['10〜20年', 120, 239], ['20年以上', 240, 600]];
const COLS_HARD = [['1年未満', 0, 11], ['1年以上', 12, 600]];
const DAY_TABLES = [
  { reason: 'jiko', key: 'general', cols: COLS_GENERAL, rows: [['全年齢', 15, 64, [90, 120, 150]]] },
  { reason: 'teinen', key: 'general', cols: COLS_GENERAL, rows: [['全年齢', 15, 64, [90, 120, 150]]] },
  {
    reason: 'kaisha',
    key: 'company',
    cols: COLS_COMPANY,
    rows: [
      ['30歳未満', 15, 29, [90, 90, 120, 180, null]],
      ['30〜34歳', 30, 34, [90, 120, 180, 210, 240]],
      ['35〜44歳', 35, 44, [90, 150, 180, 240, 270]],
      ['45〜59歳', 45, 59, [90, 180, 240, 270, 330]],
      ['60〜64歳', 60, 64, [90, 150, 180, 210, 240]]
    ]
  },
  {
    reason: 'konnan',
    key: 'hard',
    cols: COLS_HARD,
    rows: [
      ['45歳未満', 15, 44, [150, 300]],
      ['45〜64歳', 45, 64, [150, 360]]
    ]
  }
];
DAY_TABLES.forEach(({ reason, key, cols, rows }) => {
  rows.forEach(([rowLabel, minAge, maxAge, expected], row) => {
    cols.forEach(([colLabel, minMonths, maxMonths], col) => {
      check(G_DAYS, `${reason} ${rowLabel} × ${colLabel}`, () => {
        const mismatches = [];
        for (let age = minAge; age <= maxAge; age += 1) {
          [minMonths, maxMonths].forEach((months) => {
            const days = Checker.benefitDays(reason, age, months);
            if (days !== expected[col]) mismatches.push(`${age}歳${months}か月=${days}`);
          });
        }
        return { 画面の表の値: Checker.TABLES[key].rows[row].days[col], 不一致: mismatches };
      }, { 画面の表の値: expected[col], 不一致: [] });
    });
  });
});

/* ---------- 7.5 月給別早見表 ---------- */

const QUICK_AGES = ['30歳未満', '30〜44歳', '45〜59歳', '60〜64歳'];
const U = 'upper';
const QUICK = [
  // 月給, w0, [日額, 上限の表示] × 4つの年齢帯
  [150000, 5000, [[4000, null], [4000, null], [4000, null], [4000, null]]],
  [200000, 6666, [[5036, null], [5036, null], [5036, null], [4916, null]]],
  [250000, 8333, [[5775, null], [5775, null], [5775, null], [5264, null]]],
  [300000, 10000, [[6307, null], [6307, null], [6307, null], [5348, null]]],
  [350000, 11666, [[6629, null], [6629, null], [6629, null], [5431, null]]],
  [400000, 13333, [[6744, null], [6744, null], [6744, null], [5999, null]]],
  [450000, 15000, [[7450, U], [7500, null], [7500, null], [6750, null]]],
  [500000, 16666, [[7450, U], [8270, U], [8333, null], [7499, null]]]
];
check(G_QUICK, '行の数と月給', () => Checker.quickTable().map((r) => r.monthly), QUICK.map((r) => r[0]));
check(G_QUICK, '年齢帯の見出し', () => Checker.AGE_BANDS.map((b) => b.label), QUICK_AGES);
QUICK.forEach(([monthly, w0, cells], row) => {
  check(G_QUICK, `月給${monthly} の w0`, () => Checker.quickTable()[row].w0, w0);
  cells.forEach(([value, limit], col) => {
    check(G_QUICK, `月給${monthly} × ${QUICK_AGES[col]}`, () => {
      const cell = Checker.quickTable()[row].cells[col];
      return [cell.value, cell.limit];
    }, [value, limit]);
  });
});

/* ---------- 静的検査（共通） ---------- */

const count = (text, regex) => (text.match(regex) || []).length;
const css = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
const markup = html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
const metaContent = (key) => {
  const tag = (html.match(/<meta\b[^>]*>/gi) || []).find((t) => t.includes(`"${key}"`));
  const content = tag && tag.match(/\bcontent="([^"]*)"/i);
  return content ? content[1] : null;
};

// 値が正しいことに加え、別の場所で上書きしていないことも見る
Object.entries({
  bg: '#F5F5F7', paper: '#FFFFFF', ink: '#1D1D1F', sub: '#6E6E73', line: '#D2D2D7', accent: '#0066CC'
}).forEach(([name, value]) => {
  check(G_STATIC, `共通トークン --${name}`, () =>
    [...css.matchAll(new RegExp(`(?<![\\w-])--${name}\\s*:\\s*([^;}]+)`, 'g'))].map((m) => m[1].trim().toUpperCase()),
  [value]);
});

check(G_STATIC, 'shadow 0件', () => count(html, /(?:box|text|drop)-shadow/gi), 0);
check(G_STATIC, 'gradient 0件', () => count(html, /gradient\s*\(/gi), 0);
check(G_STATIC, 'innerHTML 0件', () => count(html, /innerHTML/g), 0);
check(G_STATIC, 'アプリ本体の fetch 0件', () => count(appCode, /\bfetch\s*\(/g), 0);
check(G_STATIC, 'アプリ本体の XMLHttpRequest 0件', () => count(appCode, /XMLHttpRequest/g), 0);

check(G_STATIC, '制度情報最終確認日（ページ）', () => markup.includes('制度情報最終確認日：2026-12-22'), true);
check(G_STATIC, '制度情報最終確認日（コピー用の文章）', () =>
  Checker.copyText(run(40, 9000, 'jiko', 5, 0)).includes('制度情報最終確認日：2026-12-22'), true);

[
  '失業保険 受給前チェックシート（準備中）',
  '買い切り500円',
  '提供を準備中・料金は発生しません',
  '先行案内に登録する'
].forEach((text) => {
  check(G_STATIC, `Fake Door の文言「${text}」`, () => markup.includes(text), true);
});
check(G_STATIC, 'Fake Door の mailto', () => /<a\b[^>]*\bhref="mailto:velvet-orbit-317@muse\.ai[?"]/i.test(markup), true);

[
  'https://www.mhlw.go.jp/content/11607000/001729233.pdf',
  'https://www.hellowork.mhlw.go.jp/insurance/insurance_basicbenefit.html',
  'https://www.hellowork.mhlw.go.jp/insurance/insurance_benefitdays.html',
  'https://www.hellowork.mhlw.go.jp/help/question05.html',
  'https://jsite.mhlw.go.jp/kagawa-hellowork/zyuuyou_kussyon_00004.html'
].forEach((url) => {
  check(G_STATIC, `出典リンク ${url}`, () => markup.includes(`href="${url}"`), true);
});

['setItem', 'getItem', 'removeItem'].forEach((method) => {
  check(G_STATIC, `localStorage.${method} を使用`, () => appCode.includes(`localStorage.${method}(`), true);
});

// 各入力欄が、文字のある label に囲まれているか、label の for で指されているか
check(G_STATIC, '全入力欄に label がある', () => {
  const labels = [...markup.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)]
    .filter((m) => m[2].replace(/<[^>]*>/g, '').trim() !== '');
  const targets = labels.map((m) => (m[1].match(/\bfor="([^"]*)"/i) || [])[1]).filter(Boolean);
  const controls = /<(?:input|textarea|select)\b[^>]*>/gi;
  const wrapped = labels.reduce((n, m) => n + count(m[2], controls), 0);
  const all = markup.match(controls) || [];
  const linked = all.filter((tag) => targets.includes((tag.match(/\bid="([^"]*)"/i) || [])[1])).length;
  return { 入力欄あり: all.length > 0, labelなし: all.length - wrapped - linked };
}, { 入力欄あり: true, labelなし: 0 });

/* ---------- 静的検査（公開差分）：公開パッケージ側では落ちてよい ---------- */

check(G_DIFF, 'og:image が相対パス', () => metaContent('og:image'), 'og.png');
check(G_DIFF, 'twitter:image が相対パス', () => metaContent('twitter:image'), 'og.png');
check(G_DIFF, '外部スクリプト 0件', () => count(html, /<script\b[^>]*\bsrc\s*=/gi), 0);
check(G_DIFF, 'script は id="app" の1つだけ', () => count(html, /<script\b[^>]*>/gi), 1);
check(G_DIFF, 'ページ全体の fetch / XMLHttpRequest 0件', () => count(html, /\bfetch\s*\(|XMLHttpRequest/g), 0);

/* ---------- 結果 ---------- */

let passed = 0;
let failed = 0;
results.forEach(({ pass, fails }, group) => {
  passed += pass;
  failed += fails.length;
  console.log(`${group}: PASS ${pass} / FAIL ${fails.length}`);
  fails.forEach((detail) => console.log('  FAIL ' + detail));
});
const diffFailed = results.get(G_DIFF).fails.length;
console.log(`合計: PASS ${passed} / FAIL ${failed}（うち公開差分の FAIL ${diffFailed}）`);
if (PACKAGE_MODE && diffFailed) console.log('--package 指定のため、公開差分の FAIL は終了コードに含めない');

process.exitCode = failed - (PACKAGE_MODE ? diffFailed : 0) > 0 ? 1 : 0;
