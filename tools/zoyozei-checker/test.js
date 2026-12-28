'use strict';
// node test.js で実行。index.html から計算部と画面部を抜き出して検証する。
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const between = (a, b) => {
  const i = html.indexOf(a);
  const j = html.indexOf(b);
  if (i < 0 || j < i) throw new Error(`目印が見つからない: ${a}`);
  return html.slice(i + a.length, j);
};
const calcCode = between('/* CALC START */', '/* CALC END */');
const uiCode = between('/* UI START */', '/* UI END */');
const C = new Function(`${calcCode}; return { calcGift, comparePlans, parseMan, SPECIAL_TABLE, GENERAL_TABLE };`)();

let pass = 0;
let fail = 0;
function eq(name, actual, expected) {
  if (Object.is(actual, expected)) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}: 期待 ${expected} / 実際 ${actual}`); }
}
const M = 10000;
const tax = (s, g, years) => C.calcGift(s * M, g * M, years).tax;
const plan = (s, g, years) => C.comparePlans(s * M, g * M).find((p) => p.years === years).tax;

// 検算例
eq('特例500万', tax(500, 0), 485000);
eq('一般500万', tax(0, 500), 530000);
eq('混在 一般100万+特例400万', tax(400, 100), 494000);

// 基礎控除
eq('0円', tax(0, 0), 0);
eq('0円の実効税率', C.calcGift(0, 0).rate, 0);
eq('特例110万', tax(110, 0), 0);
eq('混在で合計110万', tax(60, 50), 0);
eq('110万は申告不要の目安', C.calcGift(110 * M, 0).needsFiling, false);
eq('110万+1円は申告が必要な目安', C.calcGift(110 * M + 1, 0).needsFiling, true);
eq('111万', tax(111, 0), 1000);

// 速算表の境界（期待値は速算表から手計算。左は基礎控除後の額）
const bounds = {
  特例: [[200, 20], [400, 50], [600, 90], [1000, 210], [1500, 410], [3000, 1085], [4500, 1835]],
  一般: [[200, 20], [300, 35], [400, 55], [600, 115], [1000, 275], [1500, 500], [3000, 1250]],
};
for (const [kind, rows] of Object.entries(bounds)) {
  const table = kind === '特例' ? C.SPECIAL_TABLE : C.GENERAL_TABLE;
  const at = (yen) => (kind === '特例' ? C.calcGift(yen, 0) : C.calcGift(0, yen));
  rows.forEach(([base, expected], i) => {
    const total = (base + 110) * M;
    const key = kind === '特例' ? 'special' : 'general';
    eq(`${kind} 控除後${base}万ちょうど`, at(total).tax, expected * M);
    eq(`${kind} 控除後${base}万は下の段`, at(total)[key].rate, table[i][1]);
    eq(`${kind} 控除後${base}万+1円は上の段`, at(total + 1)[key].rate, table[i + 1][1]);
    eq(`${kind} 控除後${base}万で上の段の式も同額`, base * table[i + 1][1] / 100 - table[i + 1][2], expected);
  });
}

// 早見表（期待値、計算、HTMLの記載の3つを照合）
const quick = [
  [110, 0, 0], [200, 9, 9], [300, 19, 19], [500, 48.5, 53], [1000, 177, 231],
  [2000, 585.5, 695], [3000, 1035.5, 1195], [5000, 2049.5, 2289.5], [10000, 4799.5, 5039.5],
];
eq('早見表の行数', (html.match(/<tr data-total=/g) || []).length, quick.length);
for (const [total, s, g] of quick) {
  eq(`早見 特例${total}万`, tax(total, 0), s * M);
  eq(`早見 一般${total}万`, tax(0, total), g * M);
  const row = html.match(new RegExp(`<tr data-total="${total}">.*?</tr>`));
  const cells = row ? [...row[0].matchAll(/<td>([\d,.]+)(万円|円)<\/td>/g)].map((m) => Number(m[1].replace(/,/g, '')) * (m[2] === '円' ? 1 : M)) : [];
  eq(`早見 ${total}万のHTML表記`, cells.join('/'), `${s * M}/${g * M}`);
}

// 分割比較
eq('特例500万 1年', plan(500, 0, 1), 485000);
eq('特例500万 2年均等', plan(500, 0, 2), 280000);
eq('特例500万 3年均等（割り切れない額）', plan(500, 0, 3), 170000);
eq('特例500万 5年均等', plan(500, 0, 5), 0);
eq('特例500万 10年均等', plan(500, 0, 10), 0);
eq('混在1000万 1年', plan(500, 500, 1), 2040000);
eq('混在1000万 2年均等', plan(500, 500, 2), 1015000);

// 入力の読み取り
eq('全角とカンマ', C.parseMan('１，０００').yen, 1000 * M);
eq('万円つき', C.parseMan('500万円').yen, 500 * M);
eq('空欄は0円', C.parseMan('').yen, 0);
eq('小数', C.parseMan('110.5').yen, 1105000);
eq('負の数はエラー', C.parseMan('-1').ok, false);
eq('文字はエラー', C.parseMan('abc').ok, false);
eq('上限10億円', C.parseMan('100000').ok, true);
eq('上限超えはエラー', C.parseMan('5000000').ok, false);

// 画面部を最小の代用DOMで動かす（見た目の検査ではない）
function runUI(stored) {
  class Node {
    constructor(id) { this.id = id; this.children = []; this.own = ''; this.attrs = {}; this.style = {}; this.on = {}; this.value = ''; this.classes = new Set(); this.classList = { toggle: (c, f) => (f ? this.classes.add(c) : this.classes.delete(c)) }; }
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.own = String(v); this.children = []; }
    appendChild(c) { this.children.push(c); return c; }
    replaceChildren(...c) { this.own = ''; this.children = c; }
    setAttribute(k, v) { this.attrs[k] = v; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, f) { this.on[t] = f; }
    focus() {}
    select() {}
    // コピー欄の高さ計算用。上下の枠線が計2pxある想定
    get scrollHeight() { return 100 + this.value.length; }
    get clientHeight() { return 240; }
    get offsetHeight() { return 242; }
  }
  const nodes = {};
  for (const m of html.matchAll(/\sid="([^"]+)"/g)) nodes[m[1]] = new Node(m[1]);
  const store = { ...stored };
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = v; },
    removeItem: (k) => { delete store[k]; },
  };
  const document = { getElementById: (id) => nodes[id] || null, createElement: () => new Node() };
  const window = { innerWidth: 1280, on: {}, addEventListener(t, f) { this.on[t] = f; } };
  new Function('document', 'localStorage', 'navigator', 'window', `${calcCode}\n${uiCode}`)(document, localStorage, {}, window);
  return { nodes, store, window, type: (id, v) => { nodes[id].value = v; nodes[id].on.input(); } };
}
const KEY = 'zoyozei-checker-v1';
const ui = runUI({});
eq('画面 初期の税額', ui.nodes['tax-number'].textContent, '485,000');
eq('画面 HTMLの初期値', /id="special"[^>]*value="500"/.test(html) && /id="general"[^>]*value="0"/.test(html), true);
eq('画面 柱は21本', ui.nodes.plot.children.reduce((n, g) => n + g.children.length, 0), 21);
eq('画面 柱の列（2・5・9・15列目はグループ間）', ui.nodes.plot.children.flatMap((g) => g.children.map((c) => c.style.gridColumn)).join(), '1,3,4,6,7,8,10,11,12,13,14,16,17,18,19,20,21,22,23,24,25');
const fitted = () => `${ui.nodes.summary.value.length + 102}px`;
eq('画面 コピー欄は全文＋枠線の高さ', ui.nodes.summary.style.height, fitted());
ui.nodes.summary.style.height = '';
ui.window.innerWidth = 390;
ui.window.on.resize();
eq('画面 幅が変わるとコピー欄の高さを直す', ui.nodes.summary.style.height, fitted());
eq('画面 計算式は金額と別の要素', ui.nodes.steps.children[3].children.map((c) => c.textContent).join('|'), '特例税率で計算|485,000円|390万円 × 15% − 10万円');
eq('画面 比較表は5行', ui.nodes['split-body'].children.length, 5);
ui.type('special', '400');
ui.type('general', '100');
eq('画面 混在の税額', ui.nodes['tax-number'].textContent, '494,000');
eq('画面 按分の内訳', ui.nodes.steps.textContent.includes('388,000円') && ui.nodes.steps.textContent.includes('106,000円'), true);
eq('画面 コピー文に税額', ui.nodes.summary.value.includes('贈与税額：494,000円'), true);
eq('画面 保存', ui.store[KEY], JSON.stringify({ special: '400', general: '100' }));
eq('画面 コピー文に比較の前提', ui.nodes.summary.value.includes('年を分けた場合の税額の合計\n前提：毎年同額、ほかの贈与なし\n1年で一括：'), true);
eq('画面 内訳の切り捨て注記', ui.nodes.steps.textContent.includes('内訳は円未満切り捨て'), true);
const uneven = runUI({ [KEY]: '{"special":"100","general":"200"}' }).nodes.steps.textContent;
eq('画面 内訳が1円合わない例にも注記', ['63,333円', '126,666円', '190,000円', '内訳は円未満切り捨て'].every((t) => uneven.includes(t)), true);
ui.type('general', 'abc');
eq('画面 エラー時は税額を出さない', ui.nodes['tax-number'].textContent, '—');
eq('画面 エラー属性', ui.nodes.general.attrs['aria-invalid'], 'true');
eq('画面 エラー文', ui.nodes['general-error'].textContent.length > 0, true);
eq('画面 エラー時はコピー無効', ui.nodes.copy.disabled, true);
eq('画面 不正値は保存しない', ui.store[KEY], JSON.stringify({ special: '400', general: '100' }));
ui.nodes.reset.on.click();
eq('画面 リセット後の税額', ui.nodes['tax-number'].textContent, '485,000');
eq('画面 リセットで保存を消す', KEY in ui.store, false);
eq('画面 保存値の復元', runUI({ [KEY]: '{"special":"0","general":"500"}' }).nodes['tax-number'].textContent, '530,000');
eq('画面 壊れた保存値は無視', runUI({ [KEY]: '{oops' }).nodes['tax-number'].textContent, '485,000');

// 静的検査
const tokens = { bg: '#F5F5F7', paper: '#FFFFFF', ink: '#1D1D1F', sub: '#6E6E73', line: '#D2D2D7', accent: '#0066CC' };
for (const [name, value] of Object.entries(tokens)) {
  eq(`固定トークン --${name}`, html.includes(`--${name}: ${value};`), true);
}
for (const word of ['box-shadow', 'text-shadow', 'drop-shadow', 'gradient', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'fetch', 'XMLHttpRequest', 'sendBeacon', 'WebSocket']) {
  eq(`${word} が0件`, html.toLowerCase().split(word.toLowerCase()).length - 1, 0);
}
const css = between('<style>', '</style>');
eq(':root 以外に生の色指定がない', /#[0-9a-f]{3,8}\b/i.test(css.slice(css.indexOf('}') + 1)), false);
eq('外部の部品を読み込まない', /<(script|img|iframe)[^>]*\ssrc=|<link[^>]*stylesheet|@import|url\(/i.test(html), false);
eq('reduced-motion', css.includes('prefers-reduced-motion: reduce'), true);
eq('canonical', html.includes('<link rel="canonical" href="https://fairblue.github.io/tools/zoyozei-checker/">'), true);
eq('og:image', html.includes('<meta property="og:image" content="og.png">'), true);
const headings = [...html.matchAll(/<h[1-3][^>]*>(.*?)<\/h[1-3]>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
for (const text of ['贈与税はいくらかかる？', '何年に分けると、税額はどう変わる？', '分ければ必ずこの税額になるとは限りません', 'このツールで計算していないこと', '贈与税 申告前チェックシート']) {
  eq(`見出し: ${text}`, headings.includes(text), true);
}
eq('柱とラベルが同じ列を使う', /\.plot, \.axis \{[^}]*grid-template-columns:/.test(css), true);
eq('110万円の線のラベル', /id="limit"><div class="limit-label small"><span>110<\/span><span>万円<\/span>/.test(html), true);
eq('コピー欄のリサイズなし', /\.copy-box textarea \{[^}]*resize: none;/.test(css), true);
for (const text of ['<p>買い切り500円（準備中）</p>', 'まとめて贈与を受けたものとして扱われる場合があります', '暦年課税で受けた贈与でも、相続開始前の一定期間のものは相続財産に加算される場合があります。この比較には入っていません。','提供を準備中', '料金は発生しません', 'mailto:velvet-orbit-317@muse.ai', '相続時精算課税', '税務上の助言ではありません']) {
  eq(`必須文言: ${text}`, html.includes(text), true);
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
