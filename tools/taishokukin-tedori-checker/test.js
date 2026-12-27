'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass += 1;
  } else {
    fail += 1;
    console.log(`FAIL ${name}\n  期待値: ${e}\n  実際値: ${a}`);
  }
}

/* ---------- 計算部分の抽出 ---------- */
const START = '/*CALC-START*/';
const END = '/*CALC-END*/';
const from = html.indexOf(START);
const to = html.indexOf(END);
if (from < 0 || to < from) {
  console.log('FAIL CALC区間が見つかりません');
  process.exit(1);
}
const calcSource = html.slice(from + START.length, to);
const sandbox = { module: { exports: {} } };
vm.runInNewContext(calcSource, sandbox);
const C = sandbox.module.exports;

const browserLike = {};
let browserError = '';
try {
  vm.runInNewContext(calcSource, browserLike);
} catch (e) {
  browserError = String(e);
}
check('moduleがない環境でも例外なし', browserError, '');
check('CALC区間はDOMを参照しない', /\b(document|window|localStorage|navigator)\b/.test(calcSource), false);

/* ---------- 勤続年数と控除 ---------- */
[
  [1, 0, 1], [0, 1, 1], [0, 6, 1], [0, 11, 1], [5, 0, 5], [5, 1, 6],
  [10, 2, 11], [20, 0, 20], [20, 1, 21], [29, 1, 30], [60, 11, 61]
].forEach(([y, m, n]) => check(`勤続 ${y}年${m}か月`, C.serviceYears(y, m), n));

[
  [1, 800000], [2, 800000], [3, 1200000], [5, 2000000], [19, 7600000], [20, 8000000],
  [21, 8700000], [30, 15000000], [31, 15700000], [38, 20600000], [40, 22000000]
].forEach(([n, d]) => {
  check(`控除 ${n}年`, C.deduction(n, false), d);
  check(`控除 ${n}年・障害`, C.deduction(n, true), d + 1000000);
});
check('控除 10年2か月', C.deduction(C.serviceYears(10, 2), false), 4400000);

/* ---------- 代表例：退職金、年、月、障害、T、所得税等、住民税、手取り ---------- */
[
  [20000000, 30, 0, false, 2500000, 155702, 250000, 19594298],
  [20000000, 31, 0, false, 2150000, 119967, 215000, 19665033],
  [10000000, 20, 0, false, 1000000, 51050, 100000, 9848950],
  [10000000, 20, 1, false, 650000, 33182, 65000, 9901818],
  [5000000, 5, 0, false, 1500000, 76575, 150000, 4773425],
  [6000000, 5, 0, false, 2500000, 155702, 250000, 5594298],
  [6000000, 5, 1, false, 1800000, 91890, 180000, 5728110],
  [1000000, 0, 6, false, 100000, 5105, 10000, 984895],
  [3000000, 2, 0, true, 600000, 30630, 60000, 2909370],
  [100000000, 38, 0, false, 39700000, 13358764, 3970000, 82671236]
].forEach(([yen, y, m, dis, t, income, resident, net]) => {
  const r = C.calculate(yen, C.serviceYears(y, m), dis);
  check(`代表例 ${yen}円 ${y}年${m}か月 障害${dis}`,
    [r.taxable, r.income, r.resident, r.net, r.total], [t, income, resident, net, income + resident]);
});
check('実効税率', C.calculate(20000000, 30, false).rate, 2.03);
check('実効税率 0円', C.calculate(15000000, 30, false).rate, 0);
check('申告書未提出の参考額', C.calculate(20000000, 30, false).withholding, 4084000);
check('申告書未提出の参考額 端数切捨て', C.calculate(15001999, 30, false).withholding, 3063408);

/* ---------- 税金0円付近 ---------- */
[
  [14999999, 0, 0, 0, 0],
  [15000000, 0, 0, 0, 0],
  [15001999, 0, 0, 0, 0],
  [15002000, 1000, 51, 0, 0],
  [15004000, 2000, 102, 100, 0]
].forEach(([yen, t, income, city, pref]) => {
  const r = C.calculate(yen, 30, false);
  check(`0円付近 ${yen}円`, [r.taxable, r.income, r.city, r.pref, r.total], [t, income, city, pref, income + city + pref]);
});
let zeroOk = true;
for (let n = 1; n <= 62; n += 1) {
  [false, true].forEach((dis) => {
    const d = C.deduction(n, dis);
    if (C.calculate(d, n, dis).total !== 0) zeroOk = false;
    if (C.calculate(d + 1999, n, dis).total !== 0) zeroOk = false;
    if (C.calculate(d + 2000, n, dis).total !== 51) zeroOk = false;
    if (C.calculate(d, n, dis).zeroMax !== d + 1999) zeroOk = false;
  });
}
check('全勤続年数で控除＋1,999円は0円、＋2,000円は51円', zeroOk, true);

/* ---------- 短期退職手当等 ---------- */
[
  [5000000, 5, 1500000, false],
  [5000001, 5, 1500000, true],
  [5001000, 5, 1501000, true],
  [5001000, 6, 1300000, false],
  [6000000, 5, 2500000, true],
  [6000000, 6, 1800000, false]
].forEach(([yen, n, t, shortTerm]) => {
  const r = C.calculate(yen, n, false);
  check(`短期 ${yen}円 ${n}年`, [r.taxable, r.shortTerm], [t, shortTerm]);
});

/* ---------- 速算表の境界 ---------- */
[
  [1949000, 99496], [1950000, 99547],
  [3299000, 237280], [3300000, 237382],
  [6949000, 982508], [6950000, 982712],
  [8999000, 1463879], [9000000, 1464114],
  [17999000, 4496147], [18000000, 4496484],
  [39999000, 13480875], [40000000, 13481284]
].forEach(([t, income]) => {
  check(`速算表 T=${t}`, C.incomeTax(t), income);
  const r = C.calculate(15000000 + t * 2, 30, false);
  check(`速算表 計算全体 T=${t}`, [r.taxable, r.income], [t, income]);
});

/* ---------- 住民税の100円未満切捨て ---------- */
[
  [1000, 0, 0], [2000, 100, 0], [3000, 100, 100], [5000, 300, 200],
  [1001000, 60000, 40000], [2501000, 150000, 100000], [2504000, 150200, 100100]
].forEach(([t, city, pref]) => {
  const r = C.calculate(15000000 + t * 2, 30, false);
  check(`住民税 T=${t}`, [r.taxable, r.city, r.pref], [t, city, pref]);
});

/* ---------- ＋1年比較 ---------- */
const next30 = C.compareNextYear(20000000, 30, false);
check('＋1年 30→31年', [next30.deductionDiff, next30.totalDiff, next30.netDiff], [700000, -70735, 70735]);
const next5 = C.compareNextYear(6000000, 5, false);
check('＋1年 5→6年で短期から外れる',
  [next5.now.shortTerm, next5.next.shortTerm, next5.netDiff], [true, false, 133812]);
check('＋1年 20→21年の控除増', C.compareNextYear(20000000, 20, false).deductionDiff, 700000);
check('＋1年 19→20年の控除増', C.compareNextYear(20000000, 19, false).deductionDiff, 400000);
check('＋1年 1→2年の控除増', C.compareNextYear(20000000, 1, false).deductionDiff, 0);

/* ---------- 早見表 ---------- */
check('早見表の全48件', C.quickTable(), [
  [226575, 1540822, 3456439, 5641089, 8075884, 10617884],
  [75525, 506752, 1236622, 2029284, 3019509, 4111834],
  [0, 304652, 932422, 1694454, 2582579, 3674904],
  [0, 151050, 628222, 1388722, 2196699, 3237974],
  [0, 0, 264337, 856372, 1616872, 2473346],
  [0, 0, 0, 405702, 1084522, 1861869],
  [0, 0, 0, 113287, 557277, 1312672],
  [0, 0, 0, 0, 226575, 780322]
]);

/* ---------- 入力の読み取り ---------- */
[
  ['2000', 20000000], ['２，０００', 20000000], [' 2,000　', 20000000], ['２０００．５', 20005000],
  ['0.0001', 1], ['1500.1999', 15001999], ['002000', 20000000], ['99,999', 999990000]
].forEach(([text, yen]) => check(`金額「${text}」`, C.parseAmount(text), { yen }));
[
  ['', 'empty'], [' 　', 'empty'], ['0', 'invalid'], ['0.0000', 'invalid'], ['-1', 'invalid'],
  ['－１', 'invalid'], ['abc', 'invalid'], ['1.2.3', 'invalid'], ['1e3', 'invalid'],
  ['1.00001', 'decimals'], ['99999.0001', 'over'], ['100000', 'over']
].forEach(([text, error]) => check(`金額エラー「${text}」`, C.parseAmount(text), { error }));
[
  ['0', 60, 0], ['60', 60, 60], ['３０', 60, 30], ['61', 60, null], ['1.5', 60, null],
  ['', 60, null], ['-1', 60, null], ['11', 11, 11], ['12', 11, null]
].forEach(([text, max, value]) => check(`整数「${text}」上限${max}`, C.parseInteger(text, max), value));
check('桁区切り', [0, 999, 1000, 19594298, 999990000].map(C.formatNumber),
  ['0', '999', '1,000', '19,594,298', '999,990,000']);

/* ---------- 静的検査 ---------- */
['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write',
  'box-shadow', 'text-shadow', 'drop-shadow', 'gradient'
].forEach((word) => check(`禁止語なし ${word}`, html.includes(word), false));

const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
const css = styleMatch ? styleMatch[1] : '';
const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
const root = rootMatch ? rootMatch[1] : '';
[
  '--bg: #F5F5F7;', '--paper: #FFFFFF;', '--ink: #1D1D1F;',
  '--sub: #6E6E73;', '--line: #D2D2D7;', '--accent: #0066CC;'
].forEach((token) => check(`固定トークン ${token}`, root.includes(token), true));
const componentCss = css.replace(/:root\s*\{[\s\S]*?\}/, '');
check('部品CSSに生のhexなし', /#[0-9a-fA-F]{3,8}\b/.test(componentCss), false);
check('部品CSSで--accentを使わない', componentCss.includes('var(--accent)'), false);
check('reduced-motion対応', css.includes('prefers-reduced-motion: reduce'), true);
check('focus-visibleは3px', /:focus-visible\s*\{\s*outline:\s*3px solid/.test(css), true);

const PAGE = 'https://fairblue.github.io/tools/taishokukin-tedori-checker/';
check('タイトル', html.includes('<title>退職金 手取り・税金チェッカー</title>'), true);
check('canonical', html.includes(`<link rel="canonical" href="${PAGE}">`), true);
check('og:url', html.includes(`<meta property="og:url" content="${PAGE}">`), true);
check('og:imageは相対', html.includes('<meta property="og:image" content="og.png">'), true);
check('twitter:card', html.includes('<meta name="twitter:card" content="summary_large_image">'), true);
check('description', /<meta name="description" content="[^"]+">/.test(html), true);
check('og:description', /<meta property="og:description" content="[^"]+">/.test(html), true);

check('計測タグなし', /googletagmanager|gtag\(|goatcounter/i.test(html), false);
check('外部送信・外部読込の処理なし',
  /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|@import|<script[^>]+src=|<img|<iframe|rel="stylesheet"/i.test(html), false);
const externalLinks = [...html.matchAll(/<a\b[^>]*\shref="(https?:[^"]+)"/g)].map((m) => m[1]);
check('外部リンクは国税庁の2件', externalLinks, [
  'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1420.htm',
  'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2260.htm'
]);

const mailLinks = [...html.matchAll(/href="(mailto:[^"]+)"/g)].map((m) => m[1]);
check('mailtoは1件', mailLinks.length, 1);
const [mailAddress, mailQuery = ''] = (mailLinks[0] || '').split('?');
check('mailtoの宛先', mailAddress, 'mailto:velvet-orbit-317@muse.ai');
let subject = '';
try {
  subject = decodeURIComponent(mailQuery.replace(/^subject=/, ''));
} catch (e) {
  subject = String(e);
}
check('mailtoは固定の件名だけ（金額・本文なし）', subject, '退職金手取り早見シートの先行案内を希望');
check('mailtoをスクリプトで扱わない', html.slice(html.indexOf('<script>')).includes('mailto'), false);

const publicServantItem = '<li>公務員・議員として勤続5年以下で受け取る退職金</li>';
const conditionList = (html.match(/<fieldset[^>]*\sid="condition"[\s\S]*?<\/ul>/) || [''])[0];
const excludedList = (html.match(/<section[^>]*\sid="excluded"[\s\S]*?<\/ul>/) || [''])[0];
check('公務員・議員の対象外表記が2件以上', html.split(publicServantItem).length - 1 >= 2, true);
check('公務員・議員の対象外表記が条件リストにある', conditionList.includes(publicServantItem), true);
check('公務員・議員の対象外表記が対象外節にある', excludedList.includes(publicServantItem), true);

check('placeholderなし', /\splaceholder=/.test(html), false);
check('保存キー', html.includes("'taishokukin-tedori-checker:v1'"), true);
check('保存の削除処理', html.includes('localStorage.removeItem(STORAGE_KEY)'), true);
check('コピーボタンは初期状態で無効', /<button[^>]*id="copy"[^>]*\sdisabled>/.test(html), true);
check('エラー欄は4件', (html.match(/class="error"[^>]*role="alert"/g) || []).length, 4);
check('準備中の明記', html.includes('提供を準備中・料金は発生しません'), true);
check('最終確認日', html.includes('制度情報の最終確認日：2026年12月21日'), true);

const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
check('idの重複なし', ids.length, new Set(ids).size);
const usedIds = [...html.matchAll(/\$\('([a-z-]+)'\)/g)].map((m) => m[1]);
check('スクリプトが参照するidが存在', usedIds.filter((id) => !ids.includes(id)), []);

console.log(`PASS: ${pass} / FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
