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
const C = new Function(`${calcCode}; return { calcInheritance, heirsOf, rateRow, parseMan, parseCount, deadlineOf, RATE_TABLE, BASE_DEDUCTION, PER_HEIR, SPOUSE_FLOOR };`)();

let pass = 0;
let fail = 0;
function eq(name, actual, expected) {
  if (Object.is(actual, expected)) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}: 期待 ${expected} / 実際 ${actual}`); }
}

const M = 10000;
const calc = (man, spouse, children = 0, parents = 0, siblings = 0) =>
  C.calcInheritance(man * M, spouse, { children, parents, siblings });

// 1. ブリーフの検算例
const ex1 = calc(5000, true, 2);
eq('検算例1: 遺産5000万・配偶者+子2人 基礎控除4800万', ex1.deduction, 4800 * M);
eq('検算例1: 遺産5000万・配偶者+子2人 課税遺産200万', ex1.taxable, 200 * M);
eq('検算例1: 遺産5000万・配偶者+子2人 総額20万', ex1.total, 20 * M);
eq('検算例1: 遺産5000万・配偶者+子2人 軽減後家族全体10万円', ex1.family, 10 * M);
eq('検算例1: 遺産5000万・配偶者+子2人 実効税率0.4%', Math.round(ex1.rate * 10) / 10, 0.4);

const ex2 = calc(10000, true, 2);
eq('検算例2: 遺産1億・配偶者+子2人 基礎控除4800万', ex2.deduction, 4800 * M);
eq('検算例2: 遺産1億・配偶者+子2人 課税遺産5200万', ex2.taxable, 5200 * M);
eq('検算例2: 遺産1億・配偶者+子2人 総額630万円（軽減前）', ex2.total, 630 * M);
eq('検算例2: 遺産1億・配偶者+子2人 軽減後家族全体315万円', ex2.family, 315 * M);

const ex3 = calc(5000, false, 1);
eq('検算例3: 遺産5000万・子1人 基礎控除3600万', ex3.deduction, 3600 * M);
eq('検算例3: 遺産5000万・子1人 総額160万円', ex3.total, 160 * M);
eq('検算例3: 遺産5000万・子1人 家族全体160万円', ex3.family, 160 * M);

const ex4 = calc(4000, false, 1);
eq('検算例4: 遺産4000万・子1人 基礎控除3600万', ex4.deduction, 3600 * M);
eq('検算例4: 遺産4000万・子1人 総額40万円', ex4.total, 40 * M);
eq('検算例4: 遺産4000万・子1人 家族全体40万円', ex4.family, 40 * M);

// 2. 基礎控除・申告要否・0円境界・配偶者のみ
const zero = calc(0, false, 1);
eq('遺産0円 税額0円', zero.family, 0);
eq('遺産0円 実効税率0%', zero.rate, 0);
eq('遺産0円 申告不要', zero.needsFiling, false);

const justBase = calc(3600, false, 1);
eq('基礎控除ちょうど（3600万・子1人）税額0円', justBase.family, 0);
eq('基礎控除ちょうど 申告不要', justBase.needsFiling, false);

const plusOneYen = C.calcInheritance(3600 * M + 1, false, { children: 1, parents: 0, siblings: 0 });
eq('基礎控除+1円 税額0円（千円未満切捨て）', plusOneYen.total, 0);
eq('基礎控除+1円 申告必要の目安', plusOneYen.needsFiling, true);

const plusOneMan = calc(3601, false, 1);
eq('基礎控除+1万円 税額1000円', plusOneMan.family, 1000);

const spouseOnly = calc(20000, true, 0);
eq('配偶者のみ2億 基礎控除3600万', spouseOnly.deduction, 3600 * M);
eq('配偶者のみ2億 総額4860万', spouseOnly.total, 4860 * M);
eq('配偶者のみ2億 軽減後家族全体0円', spouseOnly.family, 0);
eq('配偶者のみ2億 申告必要', spouseOnly.needsFiling, true);

eq('相続人0人はnull', calc(5000, false, 0, 0, 0), null);

// 3. 相続人の順位・法定相続分・2割加算
const rank1 = calc(10000, true, 1, 2, 3);
eq('順位制御: 子がいると父母・兄弟姉妹を無視（相続人2人）', rank1.heirCount, 2);
eq('順位制御: 有効順位はchildren', rank1.rank, 'children');

const rank2 = calc(10000, true, 0, 2, 3);
eq('順位制御: 子0・父母2だと兄弟姉妹を無視（相続人3人）', rank2.heirCount, 3);
eq('順位制御: 有効順位はparents', rank2.rank, 'parents');
eq('父母2人+配偶者1億 総額666万6400円', rank2.total, 6666400);
eq('父母2人+配偶者1億 軽減後家族全体222万2000円（2割加算なし）', rank2.family, 2222000);

const spSib = calc(10000, true, 0, 0, 1);
eq('配偶者+兄弟姉妹1人 1億 基礎控除4200万', spSib.deduction, 4200 * M);
eq('配偶者+兄弟姉妹1人 1億 総額837万5000円', spSib.total, 8375000);
eq('配偶者+兄弟姉妹1人 1億 兄弟姉妹2割加算込み251万2500円', spSib.family, 2512500);

const sibOnly = calc(5000, false, 0, 0, 2);
eq('兄弟姉妹のみ2人 5000万 総額80万', sibOnly.total, 80 * M);
eq('兄弟姉妹のみ2人 5000万 2割加算込み96万', sibOnly.family, 96 * M);

const parOnly = calc(5000, false, 0, 2, 0);
eq('父母のみ2人 5000万 2割加算なし80万', parOnly.family, 80 * M);

// 4. 速算表の境界（No.4155：左は課税遺産総額=法定相続分に応ずる取得金額（子1人）、右は手計算の税額（万円））
const bounds = [
  [1000, 100],
  [3000, 400],
  [5000, 800],
  [10000, 2300],
  [20000, 6300],
  [30000, 10800],
  [60000, 25800],
];
bounds.forEach(([amountMan, expectedMan], i) => {
  const estateYen = (3600 + amountMan) * M;
  const at = C.calcInheritance(estateYen, false, { children: 1, parents: 0, siblings: 0 });
  const over = C.calcInheritance(estateYen + 1000, false, { children: 1, parents: 0, siblings: 0 });
  eq(`速算表境界 ${amountMan}万ちょうど 税額`, at.total, expectedMan * M);
  eq(`速算表境界 ${amountMan}万は下の段`, at.groups[0].rate, C.RATE_TABLE[i][1]);
  eq(`速算表境界 ${amountMan}万+1000円は上の段`, over.groups[0].rate, C.RATE_TABLE[i + 1][1]);
  eq(`速算表境界 ${amountMan}万で上の段の式も同額`, amountMan * C.RATE_TABLE[i + 1][1] / 100 - C.RATE_TABLE[i + 1][2], expectedMan);
});

// 5. 早見表（期待値・計算・HTML記載の3者照合）
const quickCols = [
  [true, 1], [true, 2], [true, 3],
  [false, 1], [false, 2], [false, 3],
];
const quickExpected = [
  [4000, [0, 0, 0, 40, 0, 0]],
  [5000, [40, 10, 0, 160, 80, 19.98]],
  [6000, [90, 60, 30, 310, 180, 120]],
  [7000, [160, 112.5, 79.98, 480, 320, 219.99]],
  [8000, [235, 175, 137.49, 680, 470, 329.97]],
  [9000, [310, 240, 199.98, 920, 620, 480]],
  [10000, [385, 315, 262.47, 1220, 770, 629.97]],
  [15000, [920, 747.5, 664.98, 2860, 1840, 1440]],
  [20000, [1670, 1350, 1217.49, 4860, 3340, 2459.94]],
  [30000, [3460, 2860, 2539.98, 9180, 6920, 5460]],
  [50000, [7605, 6555, 5962.47, 19000, 15210, 12979.92]],
];
eq('早見表の行数', (html.match(/<tr data-estate="/g) || []).length, quickExpected.length);
for (const [estateMan, expectedList] of quickExpected) {
  const calcList = quickCols.map(([sp, ch]) => calc(estateMan, sp, ch).family);
  const expYen = expectedList.map((v) => Math.round(v * M));
  eq(`早見 計算 ${estateMan}万`, calcList.join('/'), expYen.join('/'));
  const row = html.match(new RegExp(`<tr data-estate="${estateMan}">.*?</tr>`));
  const htmlCells = row
    ? [...row[0].matchAll(/<td>([\d,.]+)(万円|円)<\/td>/g)].map((m) => Math.round(Number(m[1].replace(/,/g, '')) * (m[2] === '万円' ? M : 1)))
    : [];
  eq(`早見 HTML ${estateMan}万`, htmlCells.join('/'), expYen.join('/'));
}

// 6. 入力パーサ・申告期限
eq('金額: 全角とカンマ', C.parseMan('５，０００').yen, 5000 * M);
eq('金額: 万円つき', C.parseMan('10000万円').yen, 10000 * M);
eq('金額: 空欄は0円', C.parseMan('').yen, 0);
eq('金額: 小数', C.parseMan('4800.5').yen, 48005000);
eq('金額: 負の数はエラー', C.parseMan('-100').ok, false);
eq('金額: 文字はエラー', C.parseMan('abc').ok, false);
eq('金額: 上限100億円はOK', C.parseMan('1000000').ok, true);
eq('金額: 上限超えはエラー', C.parseMan('1000001').ok, false);

eq('人数: 全角と単位', C.parseCount('２人', 20).n, 2);
eq('人数: 空欄は0人', C.parseCount('', 20).n, 0);
eq('人数: 負の数はエラー', C.parseCount('-1', 20).ok, false);
eq('人数: 小数はエラー', C.parseCount('1.5', 20).ok, false);
eq('人数: 父母上限2はOK', C.parseCount('2', 2).ok, true);
eq('人数: 父母3はエラー', C.parseCount('3', 2).ok, false);

const iso = (t) => new Date(t).toISOString().slice(0, 10);
const d1 = C.deadlineOf('2026-01-06');
eq('期限: 通常日 2026-01-06 -> 2026-11-06', iso(d1.due) + '/' + iso(d1.shifted), '2026-11-06/2026-11-06');
const d2 = C.deadlineOf('2026-04-30');
eq('期限: 月末丸め+日曜送り 2026-04-30 -> 2027-02-28 -> 2027-03-01', iso(d2.due) + '/' + iso(d2.shifted), '2027-02-28/2027-03-01');
const d3 = C.deadlineOf('2026-03-01');
eq('期限: 年末年始送り 2026-03-01 -> 2027-01-01 -> 2027-01-04', iso(d3.due) + '/' + iso(d3.shifted), '2027-01-01/2027-01-04');
eq('期限: 不正日付 2026-02-30 はnull', C.deadlineOf('2026-02-30'), null);

// 7. 画面部を最小の代用DOMで検証
function runUI(stored) {
  class Node {
    constructor(id) {
      this.id = id;
      this.children = [];
      this.own = '';
      this.attrs = {};
      this.style = {};
      this.on = {};
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.classes = new Set();
      this.classList = {
        toggle: (c, f) => (f ? this.classes.add(c) : this.classes.delete(c)),
        contains: (c) => this.classes.has(c),
      };
    }
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.own = String(v); this.children = []; }
    appendChild(c) { this.children.push(c); return c; }
    replaceChildren(...c) { this.own = ''; this.children = c; }
    setAttribute(k, v) { this.attrs[k] = v; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, f) { this.on[t] = f; }
    focus() {}
    select() {}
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
  return {
    nodes,
    store,
    window,
    type: (id, v) => { nodes[id].value = v; nodes[id].on.input(); },
    setSpouse: (yes) => {
      nodes['spouse-yes'].checked = yes;
      nodes['spouse-no'].checked = !yes;
      nodes[yes ? 'spouse-yes' : 'spouse-no'].on.change();
    },
  };
}

const KEY = 'souzokuzei-checker-v1';
const ui = runUI({});
eq('画面: 初期の家族全体納付目安 100,000', ui.nodes['family-number'].textContent, '100,000');
eq('画面: 初期の総額 200,000円', ui.nodes.total.textContent, '200,000円');
eq('画面: 初期の実効税率 0.4%', ui.nodes.rate.textContent, '0.4%');
eq('画面: HTML初期値', /id="estate"[^>]*value="5000"/.test(html) && /id="children"[^>]*value="2"/.test(html), true);
eq('画面: 子>0で父母・兄弟姉妹は無効化', ui.nodes.parents.disabled && ui.nodes.siblings.disabled, true);
eq('画面: 基礎控除の積み上げ板は5要素', ui.nodes.stack.children.length, 5);

const fitted = () => `${ui.nodes.summary.value.length + 102}px`;
eq('画面: コピー欄は全文+枠線の高さ', ui.nodes.summary.style.height, fitted());
ui.nodes.summary.style.height = '';
ui.window.innerWidth = 390;
ui.window.on.resize();
eq('画面: 幅変更でコピー欄の高さを再計算', ui.nodes.summary.style.height, fitted());

// 遺産1億円・配偶者+子2人
ui.type('estate', '10000');
eq('画面: 1億・配偶者+子2人 総額6,300,000円', ui.nodes.total.textContent, '6,300,000円');
eq('画面: 1億・配偶者+子2人 家族全体3,150,000', ui.nodes['family-number'].textContent, '3,150,000');
eq('画面: コピー文に家族全体納付目安', ui.nodes.summary.value.includes('家族全体の納付目安：3,150,000円'), true);

// 遺産5000万・子1人
ui.type('estate', '5000');
ui.setSpouse(false);
ui.nodes['children-dec'].on.click();
eq('画面: ステッパーで子2->1', ui.nodes.children.value, '1');
eq('画面: 5000万・子1人 1,600,000', ui.nodes['family-number'].textContent, '1,600,000');

// 子0にすると父母・兄弟姉妹が有効化、父母を1にすると兄弟姉妹が無効化
ui.nodes['children-dec'].on.click();
eq('画面: 子0かつ配偶者なしで相続人0人エラー', ui.nodes['heirs-error'].textContent.includes('相続人が0人です'), true);
eq('画面: 子0で父母・兄弟姉妹は入力可能', !ui.nodes.parents.disabled && !ui.nodes.siblings.disabled, true);
ui.nodes['parents-inc'].on.click();
eq('画面: 父母1人で兄弟姉妹は無効化', ui.nodes.siblings.disabled, true);
eq('画面: 5000万・父母1人 1,600,000', ui.nodes['family-number'].textContent, '1,600,000');

// 配偶者のみ・遺産1億
ui.nodes['parents-dec'].on.click();
ui.setSpouse(true);
ui.type('estate', '10000');
eq('画面: 配偶者のみ1億 家族全体0円', ui.nodes['family-number'].textContent, '0');
eq('画面: 配偶者のみ1億 0円でも申告必要の案内', ui.nodes['filing-head'].textContent, '納める税額は0円の目安ですが、申告は必要です');

// 入力エラー時の挙動と保存抑止
const savedBeforeError = ui.store[KEY];
ui.type('estate', 'abc');
eq('画面: 不正金額で税額は—', ui.nodes['family-number'].textContent, '—');
eq('画面: 不正金額でaria-invalid', ui.nodes.estate.attrs['aria-invalid'], 'true');
eq('画面: 不正金額でエラー文あり', ui.nodes['estate-error'].textContent.length > 0, true);
eq('画面: エラー時はコピー無効', ui.nodes.copy.disabled, true);
eq('画面: 不正値は保存しない', ui.store[KEY], savedBeforeError);

// リセット・復元・壊れた保存値
ui.nodes.reset.on.click();
eq('画面: リセット後に初期値100,000へ復帰', ui.nodes['family-number'].textContent, '100,000');
eq('画面: リセットで保存削除', KEY in ui.store, false);
eq('画面: 保存値の復元（4000万・子1人=400,000）', runUI({
  [KEY]: JSON.stringify({ estate: '4000', spouse: 'no', children: '1', parents: '0', siblings: '0', date: '' }),
}).nodes['family-number'].textContent, '400,000');
eq('画面: 壊れた保存値は無視して初期値', runUI({ [KEY]: '{broken' }).nodes['family-number'].textContent, '100,000');

// 8. 静的検査（固定トークン・禁止プロパティ・外部通信なし・必須記載）
const tokens = { bg: '#F5F5F7', paper: '#FFFFFF', ink: '#1D1D1F', sub: '#6E6E73', line: '#D2D2D7', accent: '#0066CC' };
for (const [name, value] of Object.entries(tokens)) {
  eq(`固定トークン --${name}`, html.includes(`--${name}: ${value};`), true);
}
for (const word of ['box-shadow', 'text-shadow', 'drop-shadow', 'gradient', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'fetch', 'XMLHttpRequest', 'sendBeacon', 'WebSocket']) {
  eq(`禁止語 ${word} が0件`, html.toLowerCase().split(word.toLowerCase()).length - 1, 0);
}
const css = between('<style>', '</style>');
eq(':root 以外に生の色指定がない', /#[0-9a-f]{3,8}\b/i.test(css.slice(css.indexOf('}') + 1)), false);
eq('外部通信・外部リソース読み込みなし', /<(script|img|iframe)[^>]*\ssrc=|<link[^>]*stylesheet|@import|url\(/i.test(html), false);
eq('CSP default-src none', html.includes("default-src 'none'"), true);
eq('reduced-motion 対応', css.includes('prefers-reduced-motion: reduce'), true);
eq('canonical URL', html.includes('<link rel="canonical" href="https://fairblue.github.io/tools/souzokuzei-checker/">'), true);
eq('贈与税チェッカーへの導線', html.includes('href="../zoyozei-checker/"'), true);
for (const text of [
  '<p>買い切り500円（準備中）</p>',
  '提供を準備中',
  '料金は発生しません',
  'mailto:velvet-orbit-317@muse.ai',
  '小規模宅地等の特例',
  '生命保険金',
  '生前贈与加算',
  '2割加算',
  '税務上の助言ではありません',
]) {
  eq(`必須文言: ${text}`, html.includes(text), true);
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
