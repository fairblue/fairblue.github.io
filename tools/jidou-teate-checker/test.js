'use strict';
// 実行: node test.js
// index.html から計算ロジックを読み取って検証する。画面側は簡易な代用DOMで動かすだけで、描画は確かめられない。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const script = id => {
  const m = html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'));
  if (!m) throw new Error('script#' + id + ' がない');
  return m[1];
};
const JT = vm.runInNewContext(script('logic') + '\nJT;');

let pass = 0, fail = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + '\n  期待 ' + e + '\n  実際 ' + a); }
}
const ok = (name, cond) => eq(name, !!cond, true);

const i = JT.idx;
const NOW = i(2026, 12);
const calc = (...list) => JT.calc(list.map(([y, m]) => i(y, m)), NOW);
const at = (list, y, m) => JT.monthOf(list.map(([a, b]) => i(a, b)), i(y, m));

console.log('--- 1人の月額');
eq('2歳は15,000円', calc([2024, 12]).monthly, 15000);
eq('5歳は10,000円', calc([2021, 12]).monthly, 10000);
eq('17歳は10,000円', calc([2009, 12]).monthly, 10000);

console.log('--- 3歳の境界');
eq('3歳誕生月は15,000円', at([[2023, 12]], 2026, 12).total, 15000);
eq('3歳誕生月の翌月は10,000円', at([[2023, 12]], 2027, 1).total, 10000);
eq('第3子は3歳誕生月の翌月も30,000円', at([[2015, 1], [2018, 1], [2023, 12]], 2027, 1).amounts[2], 30000);

console.log('--- 支給開始');
eq('出生月は0円', at([[2026, 12]], 2026, 12).total, 0);
eq('出生月の翌月は15,000円', at([[2026, 12]], 2027, 1).total, 15000);
eq('出生前は0円で順位もつかない', at([[2026, 12]], 2026, 11), { ranks: [0], amounts: [0], total: 0 });

console.log('--- 支給終了とカウント終了');
eq('3月生まれの支給終了', JT.payEnd(i(2009, 3)), i(2027, 3));
eq('4月生まれの支給終了', JT.payEnd(i(2009, 4)), i(2028, 3));
eq('1月生まれの支給終了', JT.payEnd(i(2009, 1)), i(2027, 3));
eq('12月生まれの支給終了', JT.payEnd(i(2009, 12)), i(2028, 3));
eq('3月生まれは終了月まで10,000円', at([[2009, 3]], 2027, 3).total, 10000);
eq('3月生まれは終了の翌月から0円', at([[2009, 3]], 2027, 4).total, 0);
eq('4月生まれは同じ時点でまだ10,000円', at([[2009, 4]], 2027, 4).total, 10000);
eq('3月生まれのカウント終了', JT.countEnd(i(2005, 3)), i(2027, 3));
eq('4月生まれのカウント終了', JT.countEnd(i(2005, 4)), i(2028, 3));

console.log('--- 第3子以降');
eq('3人', at([[2015, 5], [2018, 5], [2022, 5]], 2026, 12).amounts, [10000, 10000, 30000]);
eq('4人で第4子が0歳', at([[2012, 5], [2015, 5], [2018, 5], [2026, 5]], 2026, 12).amounts, [10000, 10000, 30000, 30000]);
eq('入力順が逆でも年齢順に数える', at([[2022, 5], [2015, 5], [2018, 5]], 2026, 12).ranks, [3, 1, 2]);
eq('同じ月の生まれは入力順', at([[2015, 5], [2022, 5], [2022, 5]], 2026, 12).ranks, [1, 2, 3]);
eq('大学生年代の上の子は0円で人数に入る', at([[2005, 6], [2012, 5], [2016, 5]], 2026, 12), { ranks: [1, 2, 3], amounts: [0, 10000, 30000], total: 40000 });
eq('カウント終了月は第3子のまま', at([[2004, 4], [2010, 5], [2015, 6]], 2027, 3).ranks, [1, 2, 3]);
eq('カウント終了の翌月に順位と額が下がる', at([[2004, 4], [2010, 5], [2015, 6]], 2027, 4), { ranks: [0, 1, 2], amounts: [0, 10000, 10000], total: 20000 });

console.log('--- 支給6回分と合計');
const two = calc([2021, 4], [2024, 10]);
eq('初期例の今月分', two.monthly, 25000);
eq('6回の支給月', two.payments.map(p => p.month), [2, 4, 6, 8, 10, 12].map(m => i(2027, m)));
eq('2027年2月は12月分と1月分', [two.payments[0].from, two.payments[0].to], [i(2026, 12), i(2027, 1)]);
eq('6回の額（12月は10月分25,000＋11月分20,000）', two.payments.map(p => p.total), [50000, 50000, 50000, 50000, 50000, 45000]);
eq('奇数月から見ると翌月が最初', JT.payments([i(2021, 4)], i(2027, 1))[0].month, i(2027, 2));
eq('12か月合計（25,000×11＋20,000）', two.year, 295000);
const three = calc([2004, 4], [2010, 5], [2015, 6]);
eq('途中で第3子が外れる12か月合計（40,000×4＋20,000×8）', three.year, 320000);
eq('途中で第3子が外れる支給', three.payments.slice(0, 3).map(p => p.total), [80000, 80000, 40000]);

console.log('--- 総額');
eq('2009年3月生まれは残り4か月で40,000円', calc([2009, 3]).total, 40000);
eq('初期例（1,600,000＋2,015,000）', two.total, 3615000);
eq('2026年12月生まれの全期間（15,000×36か月＋10,000×183か月）', calc([2026, 12]).total, 2370000);
eq('総額は額の区間の合計と一致', three.segments.reduce((s, g) => s + g.value * (g.to - g.from + 1), 0), three.total);

console.log('--- 対象外と入力エラー');
const old = calc([2004, 4], [2005, 6]);
eq('全員18歳年度末経過は0円', [old.ok, old.monthly, old.year, old.total], [true, 0, 0, 0]);
eq('22歳年度末経過の子は順位なし', calc([2003, 4]).children[0].rank, 0);
eq('未来の生年月はエラー', calc([2021, 4], [2027, 1]), { ok: false, error: 'future', indexes: [1] });
eq('0人はエラー', JT.calc([], NOW), { ok: false, error: 'empty' });
eq('年齢2歳2か月は2024年10月', JT.fromAge(NOW, 2, 2), i(2024, 10));
eq('年齢と生年月は往復で一致', JT.toAge(NOW, i(2024, 10)), { years: 2, months: 2 });

console.log('--- ページの検査');
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
for (const t of ['--bg: #F5F5F7;', '--paper: #FFFFFF;', '--ink: #1D1D1F;', '--sub: #6E6E73;', '--line: #D2D2D7;', '--accent: #0066CC;']) ok('固定トークン ' + t, css.includes(t));
ok('影とグラデーションがない', !/shadow|gradient/i.test(css));
ok(':root以外に生の16進色がない', !/#[0-9a-f]{3,8}\b/i.test(css.replace(/:root\s*\{[\s\S]*?\}/, '')));
ok('外部のスクリプト・CSS・画像・通信がない', !/<script[^>]+src=|<link[^>]+stylesheet|<img|@import|url\(|fetch\(|XMLHttpRequest|sendBeacon/i.test(html));
const ids = [...html.replace(/<script[\s\S]*?<\/script>/g, '').matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
eq('idの重複がない', ids.length, new Set(ids).size);
const refs = [...script('ui').matchAll(/\$\('([A-Za-z]+)'\)/g)].map(m => m[1]);
eq('画面側が参照するidがすべてある', refs.filter(r => !ids.includes(r)), []);

console.log('--- 画面側の動作（代用DOM、2026年12月に固定）');
const els = {};
const el = id => els[id] || (els[id] = {
  id, textContent: '', innerHTML: '', hidden: false, disabled: false, attrs: {}, on: {},
  setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
  addEventListener(k, f) { this.on[k] = f; }, focus() { els.focused = id; }
});
class FixedDate extends Date { static now() { return Date.UTC(2026, 11, 27); } }
vm.runInNewContext(script('logic') + script('ui'), { document: { getElementById: el }, Date: FixedDate, setTimeout: f => f(), clearTimeout() {} });
const change = (id, key, value) => el('rows').on.change({ target: { dataset: { id, key }, value: String(value) } });
const del = id => el('rows').on.click({ target: { dataset: { del: id } } });

eq('初期表示の月額と総額', [el('monthly').textContent, el('total').textContent], ['25,000', '3,615,000円']);
eq('通帳は6行', (el('book').innerHTML.match(/<tr/g) || []).length, 6);
change(2, 'y', 2027);
ok('未来の入力で合計を隠し、理由と属性を出す', el('result').hidden && el('more').hidden && el('err-2').textContent.startsWith('！') && el('f-y-2').attrs['aria-invalid'] === 'true');
change(2, 'y', 2024);
ok('直すと合計とエラー表示が戻る', !el('result').hidden && el('err-2').textContent === '' && !('aria-invalid' in el('f-y-2').attrs) && el('monthly').textContent === '25,000');
el('add').on.click();
ok('未選択の行は除いて計算し、その旨を出す', el('monthly').textContent === '25,000' && el('skipped').textContent.includes('1人') && els.focused === 'f-y-3');
el('modes').on.change({ target: { value: 'age' } });
change(3, 'ay', 0); change(3, 'am', 5);
eq('年齢モードで第3子を足すと55,000円', el('monthly').textContent, '55,000');
for (let k = 0; k < 9; k++) el('add').on.click();
ok('8人で追加が止まる', el('add').disabled && (el('rows').innerHTML.match(/class="child"/g) || []).length === 8);
for (let id = 1; id <= 8; id++) del(id);
ok('0人で案内を出し、追加ボタンへ移る', el('result').hidden && el('blocked').innerHTML.includes('入力されていません') && els.focused === 'add');

console.log('\nPASS ' + pass + ' / FAIL ' + fail);
process.exit(fail ? 1 : 0);
