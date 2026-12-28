/*
 * 介護休業給付金チェッカー 単体テスト
 * 作成者：Claude Code（claude-opus-5-6）
 *
 *   node test.js                     同じフォルダの index.html を検査する
 *   node test.js path/to/file.html   検査するファイルを指定する
 *   node test.js --package           公開版の検査。GA4、GoatCounter、絶対URLの og:image だけを許す
 *
 * 期待値は SOURCE-CHECK.md の検算例と境界の値。実装に合わせて変えない。
 * 画面の操作は簡易なDOMの代用品で動かす。見た目と寸法はここでは確かめられない。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const args = process.argv.slice(2);
const isPackage = args.includes('--package');
const target = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(__dirname, 'index.html'));
const PAGE_URL = 'https://fairblue.github.io/tools/kaigo-kyugyou-kyufukin-checker/';
const STORE_KEY = 'kaigo-kyugyou-kyufukin-checker-v1';

let passed = 0;
let failed = 0;
function group(name, fn) { console.log('\n■ ' + name); fn(); }
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    console.log('  FAIL ' + name + '\n       ' + e.message);
  }
}
function eq(actual, expected, label) { assert.strictEqual(actual, expected, label + '：期待 ' + expected + ' ／ 実際 ' + actual); }
function includes(text, part) { assert.ok(String(text).includes(part), '「' + part + '」が見つからない'); }
function excludes(text, part) { assert.ok(!String(text).includes(part), '「' + part + '」が含まれている'); }
function count(text, pattern) { return (text.match(pattern) || []).length; }

const html = fs.readFileSync(target, 'utf8');
const page = html.replace(/<!--[\s\S]*?-->/g, '');
const appMatch = /<script id="app">([\s\S]*?)<\/script>/.exec(page);
assert.ok(appMatch, 'script#app がない');
const app = appMatch[1];
const css = (page.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const markup = page.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
const plain = markup.replace(/<[^>]+>/g, '');

const sandbox = { module: { exports: {} } };
vm.runInNewContext(app, sandbox, { filename: 'index.html#app', timeout: 5000 });
const api = sandbox.module.exports;

const BASE = { mode: 'avg', amount: '300000', days: '93', used: '0', wage: '0' };
function run(input) {
  const r = api.calculate(Object.assign({}, BASE, input));
  eq(r.status, 'ok', 'status（' + JSON.stringify(r.errors) + '）');
  return r;
}
function rejects(input, key, part) {
  const r = api.calculate(Object.assign({}, BASE, input));
  eq(r.status, 'error', 'status');
  eq(Object.keys(r.errors).join(','), key, 'エラーの項目');
  if (part) includes(r.errors[key], part);
}
const pays = (r) => r.periods.map((p) => p.pay).join(',');

/* ---------- 計算 ---------- */

group('検算例', () => {
  test('月給30万円・93日 → 201,000×3＋20,100＝623,100円', () => {
    const r = run({});
    eq(r.daily, 10000, '日額');
    eq(pays(r), '201000,201000,201000,20100', '内訳');
    eq(r.total, 623100, '総額');
    eq(r.per30, 201000, '30日あたり');
    eq(r.rest, 0, '残り');
  });
  test('月給60万円・30日 → 上限366,222円', () => {
    const r = run({ amount: '600000', days: '30' });
    eq(r.total, 366222, '総額');
    eq(r.limit, 'max', '上限');
    eq(r.effective, 18220, '実効日額');
  });
  test('月給8万円・30日 → 下限64,380円', () => {
    const r = run({ amount: '80000', days: '30' });
    eq(r.total, 64380, '総額');
    eq(r.limit, 'min', '下限');
    eq(r.effective, 3203, '実効日額');
  });
  test('6か月合計180万円は、月給30万円と同額', () => { eq(run({ mode: 'sum', amount: '1800000' }).total, 623100, '総額'); });
  test('既受給61日・今回40日 → 対象32日、30日と2日で214,400円', () => {
    const r = run({ used: '61', days: '40' });
    eq(r.target, 32, '対象日数');
    eq(r.rest, 0, '残り');
    eq(r.periods.map((p) => p.days).join(','), '30,2', '区切り');
    eq(r.total, 214400, '総額');
    includes(api.notes(r).join(''), '40日のうち32日分だけが対象');
  });
});

group('休業中の賃金による調整', () => {
  const pay = (wage, more) => run(Object.assign({ days: '30', wage: String(wage) }, more)).total;
  test('月給30万円・賃金10万円 → 140,000円', () => { eq(pay(100000), 140000, '支給額'); });
  test('月給30万円・賃金3万円（13％以下） → 201,000円', () => { eq(pay(30000), 201000, '支給額'); });
  test('月給30万円・賃金24万円（80％） → 0円', () => { eq(pay(240000), 0, '支給額'); });
  test('公式例：月給21万円・賃金15万円 → 18,000円', () => { eq(pay(150000, { amount: '210000' }), 18000, '支給額'); });
  test('13％の境界：39,000円は全額、39,001円は差額', () => {
    eq(pay(39000), 201000, '39,000円');
    eq(pay(39001), 200999, '39,001円');
  });
  test('80％の境界：239,999円は1円、240,000円は0円', () => {
    eq(pay(239999), 1, '239,999円');
    eq(run({ days: '30', wage: '240000' }).state, 'none', '状態');
  });
  test('上限の人は、上限額を基準に13％と80％を判定する', () => {
    eq(pay(71058, { amount: '600000' }), 366222, '13％ちょうど');
    eq(pay(71059, { amount: '600000' }), 366221, '13％超');
    eq(pay(437280, { amount: '600000' }), 0, '80％');
  });
  test('最後の3日は賃金を日割りにする：93日・賃金10万円 → 434,000円', () => {
    const r = run({ wage: '100000' });
    eq(pays(r), '140000,140000,140000,14000', '内訳');
    eq(r.total, 434000, '総額');
  });
});

group('区切り、残り、端数', () => {
  [[1, '1'], [29, '29'], [30, '30'], [31, '30,1'], [60, '30,30'], [61, '30,30,1'], [90, '30,30,30'], [93, '30,30,30,3']].forEach(([days, expected]) => {
    test(days + '日 → ' + expected, () => { eq(run({ days: String(days) }).periods.map((p) => p.days).join(','), expected, '区切り'); });
  });
  test('既受給・今回・残りの合計は、いつも93日', () => {
    for (let used = 0; used <= 92; used += 1) {
      for (let days = 1; days <= 93; days += 1) {
        const r = run({ used: String(used), days: String(days) });
        eq(r.used + r.target + r.rest, 93, used + '/' + days);
        eq(r.periods.reduce((s, p) => s + p.days, 0), r.target, '内訳の日数');
        eq(r.periods.reduce((s, p) => s + p.pay, 0), r.total, '内訳の額');
      }
    }
  });
  test('最大3期間の注記は、91日以上の時だけ出る', () => {
    includes(api.notes(run({})).join(''), '最大3期間');
    includes(api.notes(run({ days: '91' })).join(''), '91日を続けて休む場合');
    includes(api.copyText(run({})), '最大3期間');
    eq(api.notes(run({ days: '90' })).length, 0, '90日の注記');
  });
  test('支給なしの注記は、上限を反映した月額で書く', () => {
    includes(api.notes(run({ amount: '600000', days: '30', wage: '440000' })).join(''), '計算に使う月額（546,600円）の80％以上');
  });
  test('既受給92日なら、対象は1日で6,700円', () => { eq(run({ used: '92', days: '5' }).total, 6700, '総額'); });
  test('日額と支給額は1円未満を切り捨てる', () => {
    const r = run({ amount: '200000', days: '30' });
    eq(r.daily, 6666, '日額');
    eq(r.total, 133986, '支給額');
  });
  test('上限と下限のちょうどの額では、置き換えの表示を出さない', () => {
    eq(run({ amount: '546600' }).limit, '', '上限');
    eq(run({ amount: '546630' }).limit, 'max', '上限超');
    eq(run({ amount: '96090' }).limit, '', '下限');
    eq(run({ amount: '96060' }).limit, 'min', '下限未満');
  });
  test('早見表', () => {
    eq(api.quickTable().map((q) => q.per30 + '/' + q.total).join(' '),
      '100500/311550 133986/415356 167493/519228 201000/623100 267993/830778 366222/1135288', '30日/93日');
  });
});

group('入力の検査', () => {
  [['300,000', 300000], ['３０００００', 300000], ['３００，０００', 300000], [' 300000 ', 300000]].forEach(([raw, value]) => {
    test(JSON.stringify(raw) + ' を受け付ける', () => { eq(api.parse(raw), value, '値'); });
  });
  ['30万', '300000.5', '-300000', '3e5', '30,00', '<b>1</b>'].forEach((amount) => {
    test(JSON.stringify(amount) + ' は形式のエラー', () => { rejects({ amount }, 'amount', '数字だけ'); });
  });
  test('賃金の空欄と範囲外', () => {
    rejects({ amount: '' }, 'amount', '入力してください');
    rejects({ amount: '9999' }, 'amount', 'の間で');
    rejects({ mode: 'sum', amount: '59999' }, 'amount', 'の間で');
  });
  test('日数は1〜93、受けた日数は0〜92', () => {
    ['', '0', '94', '1.5'].forEach((days) => rejects({ days }, 'days'));
    ['93', 'a', '-1'].forEach((used) => rejects({ used }, 'used'));
  });
  test('任意の欄は、空欄なら0として扱う', () => { eq(run({ used: '', wage: '' }).total, 623100, '総額'); });
  test('休業中の賃金の誤り', () => { rejects({ wage: 'x' }, 'wage'); rejects({ wage: '10000001' }, 'wage'); });
});

/* ---------- 画面の操作（簡易DOM） ---------- */

function open(options) {
  const opt = options || {};
  const store = opt.store || {};
  const nodes = {};
  const copied = [];
  const winOn = {};
  function node(tag, id) {
    return {
      tag, id, value: '', checked: false, hidden: false, className: '', attrs: {}, kids: [], on: {}, own: '', style: {}, selected: false,
      scrollHeight: 598, offsetHeight: 262, clientHeight: 260,
      get textContent() { return this.own + this.kids.map((k) => k.textContent).join(''); },
      set textContent(v) { this.own = String(v); this.kids = []; },
      appendChild(k) { this.kids.push(k); return k; },
      getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; },
      setAttribute(n, v) { this.attrs[n] = String(v); },
      removeAttribute(n) { delete this.attrs[n]; },
      addEventListener(n, f) { (this.on[n] = this.on[n] || []).push(f); },
      focus() {}, select() { this.selected = true; }
    };
  }
  Array.from(markup.matchAll(/<([a-z0-9]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)).forEach(([, tag, attrs, id]) => {
    const n = node(tag, id);
    n.value = (/\bvalue="([^"]*)"/.exec(attrs) || [])[1] || '';
    n.checked = /\schecked\b/.test(attrs);
    n.hidden = /\shidden\b/.test(attrs);
    nodes[id] = n;
  });
  const localStorage = {
    getItem(k) { if (opt.blocked) throw new Error('blocked'); return k in store ? store[k] : null; },
    setItem(k, v) { if (opt.blocked) throw new Error('blocked'); store[k] = String(v); },
    removeItem(k) { if (opt.blocked) throw new Error('blocked'); delete store[k]; }
  };
  vm.runInNewContext(app, {
    document: { getElementById: (id) => nodes[id] || null, createElement: (tag) => node(tag, ''), execCommand: () => false },
    window: { localStorage, addEventListener(n, f) { winOn[n] = f; } },
    navigator: opt.noClipboard ? {} : { clipboard: { writeText: (t) => { copied.push(t); return { then(done) { done(); } }; } } },
    setTimeout: (f) => { f(); return 1; }, clearTimeout() {}
  }, { timeout: 5000 });
  const fire = (id, type) => (nodes[id].on[type] || []).forEach((f) => f({ preventDefault() {} }));
  return {
    nodes, fire, store, copied, winOn,
    type(id, value) { nodes[id].value = value; fire(id, 'input'); },
    enter(id, value) { nodes[id].value = value; fire(id, 'input'); fire(id, 'change'); }
  };
}

group('画面の操作（簡易DOM）', () => {
  test('開いた時点で、例の総額と巻尺が出る', () => {
    const { nodes } = open();
    eq(nodes.tool.hidden, false, '表示');
    eq(nodes.total.textContent, '623,100', '総額');
    eq(nodes.tape.attrs['aria-label'], '93日のうち、受けた分0日、今回93日、残り0日', '読み上げ');
    eq(nodes.periods.kids.length, 4, '内訳の行');
    eq(nodes.quick.kids.length, 6, '早見表の行');
  });
  test('巻尺の幅の比は、受けた分・今回・残りの日数と合う', () => {
    const ui = open();
    ui.enter('used', '20');
    ui.enter('days', '40');
    const pieces = ui.nodes.tape.kids.filter((k) => k.className.startsWith('piece'));
    eq(pieces.map((k) => k.className.split('-')[1] + k.style.flexGrow).join(' '), 'used20 now30 now10 rest33', '帯');
    eq(ui.nodes.rest.textContent, '33日', '残り');
  });
  test('入力の途中ではエラー文を出さず、古い金額とコピー用の文は消す', () => {
    const ui = open();
    ui.type('days', '');
    eq(ui.nodes['days-error'].hidden, true, 'エラー文');
    eq(ui.nodes['result-body'].hidden, true, '結果');
    eq(ui.nodes.detail.hidden, true, '内訳');
    eq(ui.nodes['copy-text'].value, '', 'コピー用の文');
  });
  test('欄を離れるとエラーが付き、直すと消える', () => {
    const ui = open();
    ui.enter('days', '94');
    eq(ui.nodes.days.attrs['aria-invalid'], 'true', 'aria-invalid');
    includes(ui.nodes['days-error'].textContent, '！ 1〜93日の間で');
    ui.type('days', '30');
    eq('aria-invalid' in ui.nodes.days.attrs, false, 'aria-invalid');
    eq(ui.nodes['days-error'].hidden, true, 'エラー文');
    eq(ui.nodes.total.textContent, '201,000', '総額');
  });
  test('入れ方を切り替えると金額を換算し、結果は変わらない', () => {
    const ui = open();
    ui.fire('mode-sum', 'change');
    eq(ui.nodes.amount.value, '1800000', '6か月合計');
    includes(ui.nodes['amount-label'].textContent, '合計');
    eq(ui.nodes.total.textContent, '623,100', '総額');
    ui.fire('mode-avg', 'change');
    eq(ui.nodes.amount.value, '300000', '月給');
  });
  test('入力とチェックを保存し、開き直すと戻る', () => {
    const first = open();
    first.enter('days', '40');
    first.nodes['check-2'].checked = true;
    first.fire('check-2', 'change');
    const again = open({ store: first.store });
    eq(again.nodes.days.value, '40', '日数');
    eq(again.nodes['check-2'].checked, true, 'チェック');
    eq(again.nodes['check-count'].textContent, '1', '数');
    eq(again.nodes.example.hidden, true, '例の説明');
  });
  test('誤った入力は保存しない', () => {
    const first = open();
    first.enter('days', '40');
    first.enter('days', '999');
    eq(open({ store: first.store }).nodes.days.value, '40', '日数');
  });
  test('壊れた保存内容や、保存できない環境でも動く', () => {
    ['{', 'null', '[]', '{"input":{"days":"abc"}}', '{"input":5,"checks":"x"}'].forEach((v) => {
      eq(open({ store: { [STORE_KEY]: v } }).nodes.total.textContent, '623,100', v);
    });
    const ui = open({ blocked: true });
    ui.enter('days', '30');
    eq(ui.nodes.total.textContent, '201,000', '総額');
  });
  test('保存した内容を消すと、例に戻る', () => {
    const ui = open();
    ui.enter('days', '40');
    ui.nodes['check-1'].checked = true;
    ui.fire('clear', 'click');
    eq(STORE_KEY in ui.store, false, '保存');
    eq(ui.nodes.days.value, '93', '日数');
    eq(ui.nodes['check-1'].checked, false, 'チェック');
  });
  test('コピーする文に、額・残り・内訳・注意が入る', () => {
    const ui = open();
    ui.enter('used', '61');
    ui.enter('days', '40');
    ui.fire('copy', 'click');
    ['214,400円', '残る日数：0日', '1〜30日目：201,000円', '31〜32日目：13,400円', 'ハローワークが決めます'].forEach((t) => includes(ui.copied[0], t));
    eq(ui.nodes['copy-status'].textContent, '結果をコピーしました。', '通知');
  });
  test('コピー用の欄は、描画時と画面幅の変更時に全文の高さへ合わせる', () => {
    const ui = open();
    const box = ui.nodes['copy-text'];
    eq(box.style.height, '600px', '初期表示');
    box.scrollHeight = 698;
    ui.enter('days', '40');
    eq(box.style.height, '700px', '入力後');
    box.scrollHeight = 798;
    ui.winOn.resize();
    eq(box.style.height, '800px', '画面幅の変更後');
  });
  test('コピーできない時は、文を選択して案内する', () => {
    const ui = open({ noClipboard: true });
    ui.fire('copy', 'click');
    eq(ui.nodes['copy-text'].selected, true, '選択');
    includes(ui.nodes['copy-status'].textContent, 'コピーできませんでした');
  });
});

/* ---------- 静的検査 ---------- */

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function token(name) {
  const m = new RegExp('(?:^|[\\s{;])' + name + ':\\s*(#[0-9A-Fa-f]{6});').exec(css);
  assert.ok(m, name + ' がない');
  return m[1];
}

group('静的検査：デザイン', () => {
  const fixed = { '--bg': '#F5F5F7', '--paper': '#FFFFFF', '--ink': '#1D1D1F', '--sub': '#6E6E73', '--line': '#D2D2D7', '--accent': '#0066CC' };
  Object.keys(fixed).forEach((name) => { test('固定トークン ' + name, () => { eq(token(name), fixed[name], name); }); });
  test('色の値は :root の中だけに書く', () => {
    const rest = css.replace(/:root\s*\{[^}]*\}/, '') + markup.replace(/href="[^"]*"/g, '');
    eq(count(rest, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi), 0, '件数');
  });
  [
    ['--p-body', '--paper', 4.5], ['--p-body', '--p-soft', 4.5], ['--p-body', '--p-tape', 4.5], ['--paper', '--p-deep', 4.5],
    ['--paper', '--p-action', 4.5], ['--p-error', '--paper', 4.5], ['--p-mute', '--paper', 3], ['--p-mute', '--p-soft', 3],
    ['--p-mute', '--p-deep', 3], ['--p-mute', '--p-tape', 3], ['--p-action', '--p-soft', 3], ['--p-action', '--p-tape', 3]
  ].forEach(([a, b, min]) => {
    test('コントラスト ' + a + ' と ' + b + ' は ' + min + ':1以上', () => {
      const ratio = contrast(token(a), token(b));
      assert.ok(ratio >= min, '実際 ' + ratio.toFixed(2));
    });
  });
  test('影とグラデーションが0件', () => { eq(count(css + markup + app, /shadow|gradient/gi), 0, '件数'); });
  test('絵文字が0件', () => { eq(count(page, /\p{Extended_Pictographic}/gu), 0, '件数'); });
  test('主ボタンは1つだけ', () => { eq(count(markup, /class="[^"]*button-primary/g), 1, '件数'); });
  test('フォーカス枠と、動きを減らす設定がある', () => {
    includes(css, ':focus-visible { outline: 3px solid');
    includes(css, 'prefers-reduced-motion: reduce');
    eq(count(css, /outline:\s*(?:0|none)/g), 0, 'outline を消す指定');
  });
});

group('静的検査：HTML', () => {
  test('HTMLの挿入が0件', () => { eq(count(page, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/g), 0, '件数'); });
  test('アプリのコードに通信が0件', () => { eq(count(app, /\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|EventSource/g), 0, '件数'); });
  test('localStorageへの保存がある', () => { eq(count(app, /localStorage\.(?:setItem|getItem|removeItem)/g), 3, '件数'); });
  test('外部のスタイルシート、フォント、画像が0件', () => {
    eq(count(page, /rel="stylesheet"|@import|@font-face|url\(|<img\b|<iframe\b/gi), 0, '件数');
  });
  test('idの重複がなく、参照先がすべてある', () => {
    const ids = Array.from(markup.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    eq(new Set(ids).size, ids.length, 'idの数');
    Array.from(app.matchAll(/\$\('([^']+)'\)/g), (m) => m[1]).forEach((id) => assert.ok(ids.includes(id), id + ' がない'));
    Array.from(markup.matchAll(/(?:aria-describedby|aria-labelledby|\sfor)="([^"]+)"/g), (m) => m[1].split(' ')).flat()
      .forEach((id) => assert.ok(ids.includes(id), id + ' がない'));
  });
  test('文字入力の4欄にラベル、inputmode、role="alert" のエラー文がある', () => {
    ['amount', 'days', 'used', 'wage'].forEach((id) => {
      includes(markup, 'for="' + id + '"');
      includes(markup, 'id="' + id + '-error" role="alert"');
    });
    eq(count(markup, /inputmode="numeric"/g), 4, 'inputmode');
    eq(count(markup, /placeholder=/g), 0, 'placeholder');
  });
  test('コピー用の欄は readonly', () => { assert.ok(/<textarea[^>]*id="copy-text"[^>]*readonly/.test(markup), 'readonly がない'); });
  test('コピー用の欄に固定の高さを付けない', () => { eq(count(css, /\.copy\s*\{[^}]*[\s;]height:/g), 0, '件数'); });
  test('canonical、description、og一式', () => {
    includes(markup, '<link rel="canonical" href="' + PAGE_URL + '">');
    includes(markup, '<meta property="og:url" content="' + PAGE_URL + '">');
    ['name="description"', 'property="og:title"', 'property="og:description"', 'property="og:image"', 'name="twitter:card"'].forEach((p) => includes(markup, p));
  });
  test('公式リンクが4本ある', () => {
    ['https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/0000158665.html', 'https://www.hellowork.mhlw.go.jp/doc/kaigokyuugyou.pdf',
      'https://jsite.mhlw.go.jp/tokushima-roudoukyoku/newpage_02068.html', 'https://jsite.mhlw.go.jp/tokushima-roudoukyoku/content/contents/002562872.pdf']
      .forEach((url) => includes(markup, 'href="' + url + '"'));
  });
  test('作業中の言葉が残っていない', () => {
    ['TODO', 'SOURCE-CHECK', 'DESIGN-PLAN', 'Muse'].forEach((part) => excludes(html.replace(/@muse\.ai/g, ''), part));
  });
});

group('静的検査：文言', () => {
  test('Fake Door：商品名、検討中、予定価格、準備中、料金なし、販売しない可能性、メールの用途', () => {
    ['介護休業 手続きチェックシート', 'まとめるシートを検討しています。予定価格は買い切り500円です。', '提供を準備中・料金は発生しません',
      '希望が少ない場合は販売しないことがあります。', '先行案内にメールで登録する', 'メールアドレスは、このシートの案内にだけ使います。'].forEach((t) => includes(plain, t));
    excludes(plain, 'まとめたシートです');
  });
  test('雇用保険の対象者を、導入部と条件の見出しの直後に書く', () => {
    const text = '雇用保険に入っている人が対象です。';
    includes(/<header class="top">[\s\S]*?<\/header>/.exec(markup)[0], text);
    assert.ok(/条件の確認<\/span><\/h2>\s*<p><strong>雇用保険に入っている人が対象です。/.test(markup), '条件の見出しの直後にない');
  });
  test('支給0円の期間の注記は、残り日数と同じ結果欄にある', () => {
    const result = /<div id="result-body">[\s\S]*?<\/section>/.exec(markup)[0];
    includes(result, 'id="rest"');
    includes(result, '支給が0円の期間も93日に数えています。実際に数えるかどうかは、ハローワークに確認してください。');
  });
  test('支給が0円でも、計算では日数に数える（注記と一致）', () => {
    const r = run({ days: '30', wage: '240000' });
    eq(r.total, 0, '総額');
    eq(r.rest, 63, '残り');
  });
  test('Fake Door：宛先と件名', () => {
    const url = new URL(/href="(mailto:[^"]+)"/.exec(markup)[1]);
    eq(url.pathname, 'velvet-orbit-317@muse.ai', '宛先');
    eq(url.searchParams.get('subject'), '【先行案内】介護休業 手続きチェックシート', '件名');
  });
  [
    '制度情報の確認日：2026年12月28日', '支給の可否と額は、ハローワークが決めます。', '医療、介護、法律についての助言は行いません。',
    '令和9年7月31日までの額', '同じ家族について3回まで', '最後の期間は暦の日数で数える', '1円未満は切り捨てています。',
    '働く日が10日を超える期間は給付の対象外', '2か月を経過する日が入る月の末日', '判定はしません。', '日割りにして計算',
    '1回の休業につき最大3期間です。'
  ].forEach((t) => { test('注意書き：' + t, () => { includes(plain, t); }); });
});

/* ---------- 公開差分 ---------- */

/* 問題の一覧を返す。allowPublic が true の時だけ、GA4、GoatCounter、絶対URLの og:image を許す */
function publicProblems(source, allowPublic) {
  const problems = [];
  const image = /<meta property="og:image" content="([^"]*)"/.exec(source);
  const images = allowPublic ? ['og.png', PAGE_URL + 'og.png'] : ['og.png'];
  if (!image || !images.includes(image[1])) problems.push('og:image：' + (image ? image[1] : 'なし'));
  Array.from(source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)).forEach(([, attrs, body]) => {
    if (attrs.trim() === 'id="app"') return;
    const src = (/\bsrc="([^"]*)"/.exec(attrs) || [])[1] || '';
    const ga4 = /^https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-[A-Z0-9]+$/.test(src);
    const goat = /^(?:https:)?\/\/gc\.zgo\.at\/count\.js$/.test(src) &&
      attrs.includes('data-goatcounter="https://fairblue.goatcounter.com/count"');
    /* 計測の初期化だけを許し、入力値や保存内容に触れるコードは許さない */
    const setup = !src && /\bgtag\s*\(/.test(body) &&
      !/localStorage|document\.|querySelector|\.value\b|innerHTML|\bfetch\b|XMLHttpRequest|sendBeacon/.test(body);
    if (!(allowPublic && (ga4 || goat || setup))) problems.push('script：' + (src || body.trim().slice(0, 60)));
  });
  return problems;
}

group(isPackage ? '公開差分（--package：計測タグと絶対URLを許す）' : '公開差分（計測タグなし、og:image は相対）', () => {
  test('許可した差分だけで構成されている', () => { eq(publicProblems(page, isPackage).join(' ／ '), '', '問題'); });
  const published = '<meta property="og:image" content="' + PAGE_URL + 'og.png"><script id="app">1</script>' +
    '<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST123"></script>' +
    "<script>function gtag(){dataLayer.push(arguments);} gtag('config', 'G-TEST123');</script>" +
    '<script data-goatcounter="https://fairblue.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script>';
  test('検査の確認：公開版の形は --package の時だけ通る', () => {
    eq(publicProblems(published, false).length, 4, '通常');
    eq(publicProblems(published, true).length, 0, '--package');
  });
  test('検査の確認：ほかの外部スクリプトと、入力値に触れる計測は通さない', () => {
    eq(publicProblems(published + '<script src="https://example.com/a.js"></script>', true).length, 1, '外部スクリプト');
    eq(publicProblems(published + "<script>gtag('event', 'x', { v: localStorage.length });</script>", true).length, 1, '保存内容');
  });
});

console.log('\n合計 PASS ' + passed + ' / FAIL ' + failed);
process.exitCode = failed > 0 ? 1 : 0;
