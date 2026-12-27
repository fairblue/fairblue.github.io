/*
 * 出産手当金・出産育児一時金チェッカー 単体テスト
 * 作成者：Claude Code（claude-opus-5-6）
 *
 * 使い方
 *   node test.js                     同じフォルダの index.html を検査する
 *   node test.js path/to/file.html   検査するファイルを指定する
 *   node test.js --package           公開版の検査。GA4、GoatCounter、絶対URLの og:image だけを許す
 *
 * 期待値は SOURCE-CHECK.md の検算例と境界の値。実装に合わせて変えない。
 * 画面の操作は簡易なDOMの代用品で動かす。見た目、幅、タップ領域の実測はここではできない。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const args = process.argv.slice(2);
const isPackage = args.includes('--package');
const target = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(__dirname, 'index.html'));
const PAGE_URL = 'https://fairblue.github.io/tools/shussan-teatekin-checker/';

let passed = 0;
let failed = 0;

function group(name, fn) {
  console.log('\n■ ' + name);
  fn();
}
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  PASS ' + name);
  } catch (e) {
    failed += 1;
    console.log('  FAIL ' + name);
    console.log('       ' + String(e.message).split('\n').join('\n       '));
  }
}
function eq(actual, expected, label) {
  assert.strictEqual(actual, expected, label + '：期待 ' + expected + ' ／ 実際 ' + actual);
}
function includes(text, part) { assert.ok(String(text).includes(part), '「' + part + '」が見つからない'); }
function excludes(text, part) { assert.ok(!String(text).includes(part), '「' + part + '」が含まれている'); }
function count(text, pattern) { return (text.match(pattern) || []).length; }

const html = fs.readFileSync(target, 'utf8');
const page = html.replace(/<!--[\s\S]*?-->/g, '');
const appMatch = /<script id="app">([\s\S]*?)<\/script>/.exec(page);
const app = appMatch ? appMatch[1] : '';
const css = (page.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const markup = page.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
const plain = markup.replace(/<[^>]+>/g, '');

const sandbox = { module: { exports: {} } };
vm.runInNewContext(app, sandbox, { filename: 'index.html#app', timeout: 5000 });
const api = sandbox.module.exports;

const BASE = { avg: '300000', under12: false, multi: false, children: '1', late: '0', early: '0', facility: true, cost: '' };
function run(input) {
  const r = api.calculate(Object.assign({}, BASE, input));
  eq(r.status, 'ok', 'status（' + JSON.stringify(r.errors) + '）');
  return r;
}
function rejects(input, fields) {
  const r = api.calculate(Object.assign({}, BASE, input));
  eq(r.status, 'error', 'status');
  eq(Object.keys(r.errors).sort().join(','), fields.slice().sort().join(','), 'エラーの項目');
  return r.errors;
}

/* ---------- 計算 ---------- */

group('検算例（SOURCE-CHECK 第4章）', () => {
  const twins = { multi: true, children: '2' };
  [
    ['30万円', {}, 6667, 98, 653366, 500000, 1153366],
    ['30万円、補償制度の対象外', { facility: false }, 6667, 98, 653366, 488000, 1141366],
    ['30万円、5日遅れ', { late: '5' }, 6667, 103, 686701, 500000, 1186701],
    ['30万円、5日早い', { early: '5' }, 6667, 93, 620031, 500000, 1120031],
    ['30万円、双子', twins, 6667, 154, 1026718, 1000000, 2026718],
    ['30万円、双子、補償制度の対象外', Object.assign({ facility: false }, twins), 6667, 154, 1026718, 976000, 2002718],
    ['30万円、双子、5日遅れ', Object.assign({ late: '5' }, twins), 6667, 159, 1060053, 1000000, 2060053],
    ['40万円、加入12か月未満', { avg: '400000', under12: true }, 7113, 98, 697074, 500000, 1197074],
    ['28万円、加入12か月未満', { avg: '280000', under12: true }, 6220, 98, 609560, 500000, 1109560]
  ].forEach(([name, input, daily, days, allowance, grant, total]) => {
    test(name + ' → 合計' + total + '円', () => {
      const r = run(input);
      eq(r.daily, daily, '日額');
      eq(r.days, days, '日数');
      eq(r.allowance, allowance, '出産手当金');
      eq(r.grant, grant, '一時金');
      eq(r.total, total, '給付合計');
    });
  });
});

group('丸めの境界', () => {
  [[300149, 10000, 6667], [300150, 10010, 6673], [299850, 10000, 6667], [299849, 9990, 6660], [320000, 10670, 7113]]
    .forEach(([avg, tens, daily]) => {
      test('平均' + avg + '円 → ' + tens + '円 → 日額' + daily + '円', () => {
        const r = run({ avg: String(avg) });
        eq(r.tens, tens, '10円単位');
        eq(r.daily, daily, '日額');
      });
    });
  test('1円単位の丸め：端数1/3は切捨て、2/3は切上げ', () => {
    eq(api.dailyAmount(10010), 6673, '6673.33');
    eq(api.dailyAmount(10000), 6667, '6666.67');
    eq(api.dailyAmount(9990), 6660, '6660');
  });
});

group('加入12か月未満の上限', () => {
  test('32万円ちょうどは上限なし、320,001円から上限がかかる', () => {
    eq(run({ avg: '320000', under12: true }).capped, false, '320000');
    eq(run({ avg: '320001', under12: true }).capped, true, '320001');
    eq(run({ avg: '320001', under12: true }).used, 320000, '計算に使う額');
  });
  test('チェックがなければ40万円のまま計算する', () => {
    const r = run({ avg: '400000' });
    eq(r.used, 400000, '計算に使う額');
    eq(r.daily, 8887, '日額');
  });
  test('上限がかかったことを、過程と注記に書く', () => {
    const r = run({ avg: '400000', under12: true });
    includes(r.steps[0], '加入12か月未満のため320,000円');
    includes(r.notes.join(''), '32万円を上限に計算しました');
  });
});

group('日数と暦', () => {
  test('遅れ60日 → 158日、早い60日 → 産前0日', () => {
    eq(run({ late: '60' }).days, 158, '遅れ');
    eq(run({ early: '60' }).pre, 0, '早い');
    eq(run({ early: '60' }).days, 56, '早い');
  });
  test('空欄は0日として扱う', () => { eq(run({ late: '', early: '' }).days, 98, '日数'); });
  const cal = (input) => Array.from(api.calendarDays(api.period(Object.assign({}, BASE, input))));
  test('既定は6行ちょうどで、最後が出産日', () => {
    const d = cal({});
    eq(d.length, 42, '丸の数');
    eq(d[41], 'pre birth', '最後');
  });
  test('5日遅れ：先頭が2つ空き、破線が5つ、最後が出産日', () => {
    const d = cal({ late: '5' });
    eq(d.length, 49, 'マスの数');
    eq(d.filter((k) => k === 'blank').length, 2, '空き');
    eq(d.filter((k) => k.startsWith('late')).length, 5, '遅れた日');
    eq(d.filter((k) => k.startsWith('pre')).length, 42, '産前');
    eq(d[48], 'late birth', '最後');
  });
  test('どの日数でも、マスは7の倍数で、丸の数が産前日数と合う', () => {
    for (let n = 0; n <= 60; n += 1) {
      [{ late: String(n) }, { early: String(n) }, { multi: true, late: String(n) }].forEach((input) => {
        const d = cal(input);
        eq(d.length % 7, 0, '端数 ' + JSON.stringify(input));
        eq(d.filter((k) => k !== 'blank').length, api.period(Object.assign({}, BASE, input)).pre, '丸の数');
      });
    }
  });
});

group('出産費用との差額', () => {
  test('60万円 → 窓口負担100,000円', () => { eq(run({ cost: '600000' }).copay, 100000, '窓口負担'); });
  test('一時金と同額 → 0円', () => { eq(run({ cost: '500000' }).copay, 0, '窓口負担'); });
  test('45万円 → マイナスにせず0円、差の50,000円を注記', () => {
    const r = run({ cost: '450000' });
    eq(r.copay, 0, '窓口負担');
    includes(r.notes.join(''), '50,000円少ない');
  });
  test('空欄なら行を出さない', () => {
    eq(run({}).copay, null, '窓口負担');
    excludes(JSON.stringify(run({}).rows), '窓口負担');
  });
});

group('明細と注記', () => {
  test('30万円の計算過程', () => {
    eq(run({}).steps.join(' / '),
      '標準報酬月額の平均：300,000円 / ÷30：10,000円 / 10円単位に四捨五入：10,000円 / ×2/3を1円単位に四捨五入：日額6,667円 / 日額×98日：653,366円', '過程');
  });
  test('÷30の端数は「約」を付けて2桁まで出す', () => {
    includes(run({ avg: '320000' }).steps[1], '約10,666.66円');
    includes(run({ avg: '300001' }).steps[1], '約10,000.03円');
  });
  test('月給からの概算と、早い時の前提を注記する', () => {
    includes(run({ estimated: true }).notes.join(''), '月給からの概算です');
    includes(run({ early: '5' }).notes.join(''), '予定日の41日前（予定日を含めて42日）から休み始めた前提');
    includes(run({ early: '5', multi: true, children: '2' }).notes.join(''), '予定日の97日前（予定日を含めて98日）から休み始めた前提');
    eq(run({}).notes.length, 0, '既定の注記');
  });
  test('窓口負担の注記に、直接支払制度などを使う前提を書く', () => {
    ['600000', '450000'].forEach((cost) => includes(run({ cost }).notes.join(''), '直接支払制度などを使う場合の目安'));
  });
});

group('入力', () => {
  [['300,000', 300000], ['３０００００', 300000], ['３００，０００', 300000], [' 300000 ', 300000], ['50000', 50000], ['2,000,000', 2000000]]
    .forEach(([raw, value]) => {
      test(JSON.stringify(raw) + ' を受け付ける', () => { eq(run({ avg: raw }).average, value, '平均'); });
    });
  ['', '  ', null, undefined].forEach((avg) => {
    test('平均 ' + JSON.stringify(avg) + ' は未入力のエラー', () => { includes(rejects({ avg }, ['avg']).avg, '入力してください'); });
  });
  ['30万', '300000.5', '-300000', '3e5', '30,00', '<b>1</b>'].forEach((avg) => {
    test('平均 ' + JSON.stringify(avg) + ' は形式のエラー', () => { includes(rejects({ avg }, ['avg']).avg, '数字だけ'); });
  });
  ['0', '49999', '2000001'].forEach((avg) => {
    test('平均 ' + avg + ' は範囲のエラー', () => { includes(rejects({ avg }, ['avg']).avg, 'の間で'); });
  });
  test('日数：61、文字、マイナスを弾く', () => {
    ['61', 'abc', '-1'].forEach((v) => { rejects({ late: v }, ['late']); rejects({ early: v }, ['early']); });
  });
  test('遅れと早まりの同時入力を弾く', () => { includes(rejects({ late: '3', early: '2' }, ['late']).late, '片方だけ'); });
  test('多胎と子どもの数の矛盾を弾く', () => {
    rejects({ multi: true, children: '1' }, ['children']);
    rejects({ multi: false, children: '2' }, ['children']);
    rejects({ children: '5' }, ['children']);
  });
  test('出産費用：文字と範囲外を弾き、0円は受け付ける', () => {
    rejects({ cost: 'abc' }, ['cost']);
    rejects({ cost: '10000001' }, ['cost']);
    eq(run({ cost: '0' }).copay, 0, '窓口負担');
  });
  test('複数の誤りを一度に返す', () => { rejects({ avg: '', late: '99', cost: 'x' }, ['avg', 'late', 'cost']); });
});

/* ---------- 画面の操作（簡易DOM） ---------- */

function open() {
  const nodes = {};
  let focused = '';
  function node(tag, id) {
    return {
      tag, id, value: '', checked: false, hidden: false, className: '', attrs: {}, kids: [], on: {}, own: '',
      get textContent() { return this.own + this.kids.map((k) => k.textContent).join(''); },
      set textContent(v) { this.own = String(v); this.kids = []; },
      appendChild(k) { this.kids.push(k); return k; },
      getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; },
      setAttribute(n, v) { this.attrs[n] = v; },
      removeAttribute(n) { delete this.attrs[n]; },
      addEventListener(n, f) { (this.on[n] = this.on[n] || []).push(f); },
      focus() { focused = this.id; }
    };
  }
  Array.from(markup.matchAll(/<([a-z0-9]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)).forEach(([, tag, attrs, id]) => {
    const n = node(tag, id);
    n.value = (/\bvalue="([^"]*)"/.exec(attrs) || [])[1] || (tag === 'select' ? '1' : '');
    n.checked = /\schecked\b/.test(attrs);
    n.hidden = /\shidden\b/.test(attrs);
    const d = /aria-describedby="([^"]*)"/.exec(attrs);
    if (d) n.attrs['aria-describedby'] = d[1];
    nodes[id] = n;
  });
  const document = {
    getElementById: (id) => nodes[id] || null,
    createElement: (tag) => node(tag, ''),
    createTextNode: (text) => { const n = node('#text', ''); n.textContent = text; return n; }
  };
  vm.runInNewContext(app, { document }, { timeout: 5000 });
  const fire = (id, type, extra) => (nodes[id].on[type] || []).forEach((f) => f(Object.assign({ preventDefault() {} }, extra)));
  return {
    nodes, fire,
    type(id, value) { nodes[id].value = value; fire(id, 'input'); },
    choose(id, value) { nodes[id].value = value; fire(id, 'change'); },
    toggle(id, on) { nodes[id].checked = on; fire(id, 'change'); },
    submit() { fire('form', 'submit'); },
    focused: () => focused
  };
}

group('画面の操作（簡易DOM）', () => {
  test('開いた時点で、暦に42＋56の丸がある', () => {
    const { nodes } = open();
    eq(nodes['pre-days'].kids.length, 42, '産前');
    eq(nodes['post-days'].kids.length, 56, '産後');
    eq(nodes['pre-days'].kids[41].className, 'day day-birth', '出産日');
    eq(nodes['result-body'].hidden, true, '結果');
  });
  test('30万円で計算すると合計が出て、見出しへ移動する', () => {
    const ui = open();
    ui.type('avg', '300000');
    ui.submit();
    eq(ui.nodes.total.textContent, '1,153,366円', '給付合計');
    eq(ui.nodes['result-body'].hidden, false, '結果');
    eq(ui.nodes['result-empty'].hidden, true, '案内');
    eq(ui.nodes.rows.kids.length, 4, '明細の行');
    eq(ui.nodes.steps.kids.length, 5, '過程の行');
    eq(ui.focused(), 'result-title', 'フォーカス');
  });
  test('入力を変えると、前の金額を消す', () => {
    const ui = open();
    ui.type('avg', '300000');
    ui.submit();
    ui.type('late', '5');
    eq(ui.nodes['result-body'].hidden, true, '結果');
    includes(ui.nodes['result-empty'].textContent, '入力が変わりました');
    includes(ui.nodes['pre-label'].textContent, '産前 47日（42日＋遅れた5日）');
    eq(ui.nodes['pre-days'].kids.length, 49, 'マスの数');
  });
  test('遅れた時も、出産日の丸は凡例と同じ形にする', () => {
    const ui = open();
    ui.type('late', '5');
    const days = ui.nodes['pre-days'].kids.map((k) => k.className);
    eq(days[48], 'day day-birth', '最後の丸');
    eq(days.filter((c) => c === 'day day-late').length, 4, '破線の丸');
    includes(ui.nodes['calendar-note'].textContent, '遅れた5日の最後の日が出産日です。');
    const legend = Array.from(/<ul class="legend"[\s\S]*?<\/ul>/.exec(markup)[0].matchAll(/<span class="([^"]+)"/g), (m) => m[1]);
    days.filter(Boolean).forEach((c) => assert.ok(legend.includes(c), '凡例にない形：' + c));
  });
  test('週の目盛りが、暦の行数と合う', () => {
    const labels = (ui, id) => ui.nodes[id].kids.map((k) => k.textContent).join(' ');
    const ui = open();
    eq(labels(ui, 'pre-weeks'), '6週前 5 4 3 2 1', '既定の産前');
    eq(labels(ui, 'post-weeks'), '1 2 3 4 5 6 7 8週後', '産後');
    ui.type('late', '5');
    eq(labels(ui, 'pre-weeks'), '7週前 6 5 4 3 2 1', '5日遅れ');
    ui.type('late', '0');
    ui.type('early', '60');
    eq(labels(ui, 'pre-weeks'), '', '産前0日');
    ui.type('early', '0');
    ui.toggle('multi', true);
    eq(ui.nodes['pre-weeks'].kids.length, 14, '多胎');
  });
  test('未入力で押すと、エラーの属性と文が付き、直すと消える', () => {
    const ui = open();
    ui.submit();
    const avg = ui.nodes.avg;
    eq(avg.attrs['aria-invalid'], 'true', 'aria-invalid');
    eq(avg.attrs['aria-describedby'], 'avg-error avg-hint', 'aria-describedby');
    eq(ui.nodes['avg-error'].hidden, false, 'エラー文');
    eq(ui.focused(), 'avg', 'フォーカス');
    ui.type('avg', '300000');
    eq('aria-invalid' in avg.attrs, false, 'aria-invalid');
    eq(avg.attrs['aria-describedby'], 'avg-hint', 'aria-describedby');
    eq(ui.nodes['avg-error'].hidden, true, 'エラー文');
  });
  test('双子以上と子どもの数が連動する', () => {
    const ui = open();
    ui.toggle('multi', true);
    eq(ui.nodes.children.value, '2', '子どもの数');
    eq(ui.nodes['pre-days'].kids.length, 98, '産前');
    ui.choose('children', '3');
    eq(ui.nodes.children.value, '3', '子どもの数');
    eq(ui.nodes.multi.checked, true, '双子以上');
    ui.choose('children', '1');
    eq(ui.nodes.multi.checked, false, '双子以上');
  });
  test('月給で計算すると概算の注記が出て、平均を直すと消える', () => {
    const ui = open();
    ui.nodes.salary.value = '300000';
    ui.fire('use-salary', 'click');
    eq(ui.nodes.total.textContent, '1,153,366円', '給付合計');
    includes(ui.nodes.notes.textContent, '月給からの概算です');
    ui.type('avg', '310000');
    ui.submit();
    excludes(ui.nodes.notes.textContent, '月給からの概算です');
  });
  test('月給の欄が空なら月給のエラー、Enterでも月給で計算する', () => {
    const ui = open();
    ui.fire('use-salary', 'click');
    eq(ui.nodes['salary-error'].hidden, false, 'エラー文');
    ui.nodes.salary.value = '300000';
    ui.fire('salary', 'keydown', { key: 'Enter' });
    eq(ui.nodes.total.textContent, '1,153,366円', '給付合計');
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
  const found = Array.from(css.matchAll(new RegExp('(?:^|[\\s{;])' + name + '\\s*:\\s*([^;}]+)', 'g')), (m) => m[1].trim());
  eq(found.length, 1, name + ' の定義の数');
  return found[0];
}

group('静的検査：デザイン', () => {
  const tokens = {
    '--bg': '#F5F5F7', '--paper': '#FFFFFF', '--ink': '#1D1D1F',
    '--sub': '#6E6E73', '--line': '#D2D2D7', '--accent': '#0066CC'
  };
  Object.keys(tokens).forEach((name) => {
    test('固定トークン ' + name + ' は ' + tokens[name], () => { eq(token(name), tokens[name], name); });
  });
  test('色の値は :root の中だけに書く', () => {
    const rest = css.replace(/:root\s*\{[^}]*\}/, '') + markup.replace(/href="[^"]*"/g, '');
    eq(count(rest, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi), 0, '件数');
  });
  [
    ['--p-body', '--p-canvas', 4.5], ['--p-body', '--p-soft', 4.5], ['--p-ink', '--p-soft', 4.5],
    ['--p-ink', '--p-hairline', 4.5], ['--p-muted', '--p-canvas', 4.5], ['--p-canvas', '--p-action', 4.5],
    ['--p-canvas', '--p-action-pressed', 4.5], ['--accent', '--p-canvas', 3], ['--accent', '--p-soft', 3]
  ].forEach(([front, back, min]) => {
    test('コントラスト：' + front + ' と ' + back + ' は ' + min + ':1以上', () => {
      const ratio = contrast(token(front), token(back));
      assert.ok(ratio >= min, '実際 ' + ratio.toFixed(2));
    });
  });
  test('影が0件', () => { eq(count(css + markup + app, /(?:box|text|drop)-?shadow/gi), 0, '件数'); });
  test('グラデーションが0件', () => { eq(count(css + markup + app, /gradient/gi), 0, '件数'); });
  test('赤は主ボタンだけに使う', () => {
    const users = Array.from(css.matchAll(/([^{}]+)\{([^{}]*var\(--p-action[^{}]*)\}/g), (m) => m[1].trim());
    eq(users.join(' / '), '.button-primary / .button-primary:active', '使っている場所');
    eq(count(markup, /class="[^"]*button-primary/g), 1, '主ボタンの数');
  });
  test('64pxは給付合計だけ', () => {
    eq(count(css.replace(/\.total \{[^}]*\}/, ''), /font-size:[^;]*64px/g), 0, '件数');
    includes(css, 'clamp(36px, 16cqi, 64px)');
  });
  test('絵文字が0件', () => { eq(count(page, /\p{Extended_Pictographic}/gu), 0, '件数'); });
  test('動きを減らす設定とフォーカス枠がある', () => {
    includes(css, 'prefers-reduced-motion: reduce');
    includes(css, ':focus-visible { outline: 3px solid var(--accent)');
  });
  test('入力欄のフォーカスは青い枠、2pxの濃い枠はエラーだけ', () => {
    includes(css, '.input:focus, :focus-visible { outline: 3px solid var(--accent)');
    includes(css, '\n.input[aria-invalid="true"] { padding: 12px 11px; border: 2px solid var(--p-ink)');
    eq(count(css, /outline:\s*(?:0|none)/g), 0, 'outline を消す指定の数');
    eq(count(css, /\.input:focus[^{]*\{[^}]*border/g), 0, 'フォーカスで枠線を変える指定の数');
  });
  test('暦の幅を固定せず、3列の見出しを枠の外でそろえる', () => {
    includes(css, '.calendar { width: 100%; max-width: 360px;');
    includes(css, 'grid-template-columns: 320px 280px minmax(0, 1fr)');
    excludes(css, '.area-calendar { padding-left');
    assert.ok(/<h2 id="result-title"[^>]*>給付の目安<\/h2>\s*<div class="card">/.test(markup), '給付の目安の見出しが枠の外にない');
  });
  test('h1は語の切れ目だけで改行する', () => {
    includes(markup, '<h1><span>出産手当金・</span><span>出産育児一時金</span><span>チェッカー</span></h1>');
    includes(css, 'h1 span { display: inline-block; }');
  });
  test('操作する部品の高さを44px以上に指定している', () => {
    ['.check', 'summary', '.standalone'].forEach((name) => {
      assert.ok(new RegExp(name.replace('.', '\\.') + ' \\{[^}]*min-height: 44px').test(css), name);
    });
    assert.ok(/\.button \{[^}]*min-height: 48px/.test(css), '.button');
    assert.ok(/\.input \{[^}]*height: 56px/.test(css), '.input');
  });
});

group('静的検査：HTML', () => {
  test('JSが参照するidがすべてHTMLにあり、idの重複がない', () => {
    const ids = Array.from(markup.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    eq(new Set(ids).size, ids.length, 'idの数');
    Array.from(app.matchAll(/\$\('([^']+)'\)/g), (m) => m[1]).forEach((id) => assert.ok(ids.includes(id), id + ' がない'));
    ['avg', 'children', 'late', 'early', 'cost', 'salary'].forEach((id) => assert.ok(ids.includes(id + '-error'), id + '-error がない'));
    Array.from(markup.matchAll(/aria-(?:describedby|labelledby)="([^"]+)"/g), (m) => m[1]).forEach((id) => assert.ok(ids.includes(id), id + ' がない'));
  });
  test('すべての入力欄にラベルがあり、文字入力には inputmode がある', () => {
    Array.from(markup.matchAll(/<(?:input|select)\b[^>]*>/g), (m) => m[0]).forEach((tag) => {
      const id = /\sid="([^"]+)"/.exec(tag)[1];
      includes(markup, 'for="' + id + '"');
      if (tag.includes('type="text"')) includes(tag, 'inputmode="numeric"');
    });
    eq(count(markup, /placeholder=/g), 0, 'placeholder');
  });
  test('エラー文に role="alert" がある', () => {
    eq(count(markup, /class="error[^"]*" id="[^"]+-error" role="alert" hidden/g), 6, '件数');
  });
  test('HTMLの挿入が0件', () => { eq(count(page, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/g), 0, '件数'); });
  test('アプリのコードに通信と保存が0件', () => {
    eq(count(app, /\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|EventSource|localStorage|sessionStorage|cookie/g), 0, '件数');
  });
  test('外部のスタイルシート、フォント、画像が0件', () => {
    eq(count(page, /rel="stylesheet"|@import|@font-face|url\(|<img\b|<iframe\b/gi), 0, '件数');
  });
  test('canonical、description、og一式', () => {
    includes(markup, '<link rel="canonical" href="' + PAGE_URL + '">');
    includes(markup, '<meta property="og:url" content="' + PAGE_URL + '">');
    ['name="description"', 'property="og:title"', 'property="og:description"', 'property="og:type"', 'property="og:image"', 'name="twitter:card"']
      .forEach((part) => includes(markup, part));
  });
  test('ツール集への戻りリンクがある', () => { includes(markup, 'href="https://fairblue.github.io/tools/"'); });
  test('公開HTMLに作業中の言葉が残っていない', () => {
    ['TODO', '未確認', 'SOURCE-CHECK', 'DESIGN-PLAN', 'Muse'].forEach((part) => excludes(html.replace(/@muse\.ai/g, ''), part));
  });
});

group('静的検査：文言', () => {
  test('Fake Door：商品名、価格、準備中', () => {
    ['出産手当金 申請前チェックシート', '買い切り¥500（準備中）', '提供を準備中・料金は発生しません', '先行案内にメールで登録する']
      .forEach((part) => includes(plain, part));
  });
  test('Fake Door：宛先と件名', () => {
    const url = new URL(/href="(mailto:[^"]+)"/.exec(markup)[1]);
    eq(url.pathname, 'velvet-orbit-317@muse.ai', '宛先');
    eq(url.searchParams.get('subject'), '【先行案内】出産手当金 申請前チェックシート', '件名');
  });
  [
    '正式な額は、加入している健康保険が審査して決めます。',
    '独自の上乗せ（付加給付）などで額が違う場合があります。',
    '給与が日額より少ない時は差額が支給されます。',
    '出産手当金は原則として対象外で、出産育児一時金だけになります。',
    'その翌日から2年間です。',
    '月給は標準報酬月額そのものではないため',
    '全額が口座に入るわけではありません。',
    '妊娠85日以降の出産が対象です。',
    '医療上の助言は行いません。',
    '小数点以下の端数は切り捨てて入力してください。',
    '直接支払制度などを使う場合の額です。',
    '予定日の41日前（双子以上は97日前）から休み始めた前提で、'
  ].forEach((text) => {
    test('注意書き：' + text.slice(0, 20), () => { includes(plain, text); });
  });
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
    const srcMatch = /\bsrc="([^"]*)"/.exec(attrs);
    const src = srcMatch ? srcMatch[1] : '';
    const ga4 = /^https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-[A-Z0-9]+$/.test(src);
    const goat = /^(?:https:)?\/\/gc\.zgo\.at\/count\.js$/.test(src) &&
      attrs.includes('data-goatcounter="https://fairblue.goatcounter.com/count"');
    /* 計測の初期化だけを許し、入力値に触れるコードは許さない */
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
  test('検査の確認：ほかの外部スクリプトは --package でも通さない', () => {
    eq(publicProblems(published + '<script src="https://example.com/a.js"></script>', true).length, 1, '外部スクリプト');
  });
});

console.log('\n合計 PASS ' + passed + ' / FAIL ' + failed);
process.exitCode = failed > 0 ? 1 : 0;
