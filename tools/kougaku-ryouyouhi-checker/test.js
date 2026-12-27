/*
 * 高額療養費 自己負担限度額チェッカー 単体テスト
 * 作成者：Claude Code（claude-opus-5-6）
 * 最終ゲートの修正パッチを作った時点では、実行の許可が下りず未実行。
 * 公開前に node test.js と、公開差分を入れた後の node test.js --package を動かし、どちらも FAIL 0 のログを残すこと。
 *
 * 使い方
 *   node test.js                     同じフォルダの index.html を検査する
 *   node test.js path/to/file.html   検査するファイルを指定する
 *   node test.js --package           公開版の検査。GA4、GoatCounter、絶対URLの og:image だけを許す
 *
 * 期待値は SOURCE-CHECK.md の検算例と境界の値。実装に合わせて変えない。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const args = process.argv.slice(2);
const isPackage = args.includes('--package');
const target = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(__dirname, 'index.html'));
const PAGE_URL = 'https://fairblue.github.io/tools/kougaku-ryouyouhi-checker/';

/* ---------- テストの実行 ---------- */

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

function includes(text, part) {
  assert.ok(String(text).includes(part), '「' + part + '」が見つからない');
}

function excludes(text, part) {
  assert.ok(!String(text).includes(part), '「' + part + '」が含まれている');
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
const css = (page.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const markup = page.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
const plain = markup.replace(/<[^>]+>/g, '');

let api = {};

group('読み込み', () => {
  test('<script id="app"> が1つある', () => { eq(count(page, /<script id="app">/g), 1, '個数'); });
  test('計算用の関数を取り出せる', () => {
    const sandbox = { module: { exports: {} } };
    vm.runInNewContext(app, sandbox, { filename: 'index.html#app', timeout: 5000 });
    ['calculate', 'parseTotal', 'geometry', 'tableRows', 'isExpired', 'offerHref'].forEach((name) => {
      eq(typeof sandbox.module.exports[name], 'function', name);
    });
    api = sandbox.module.exports;
  });
});

/* ---------- 計算の補助 ---------- */

const BASE = { age: 'under', category: 'u', visit: '', total: 1000000, ratio: 3, multi: 'no' };

function run(input) {
  const r = api.calculate(Object.assign({}, BASE, input));
  eq(r.status, 'ok', 'status（' + JSON.stringify(r.errors) + '）');
  return r;
}

function check(input, limit, copay, windowPay, refund) {
  const r = run(input);
  eq(r.limit, limit, '上限額');
  eq(r.copay, copay, '窓口負担（適用なし）');
  eq(r.window, windowPay, '窓口負担（適用あり）');
  eq(r.refund, refund, '払い戻し');
  return r;
}

function rejects(input, fields) {
  const r = api.calculate(Object.assign({}, BASE, input));
  eq(r.status, 'error', 'status');
  eq(Object.keys(r.errors).sort().join(','), fields.slice().sort().join(','), 'エラーの項目');
  return r.errors;
}

/* ---------- 検算例 ---------- */

group('検算例（SOURCE-CHECK 第6章）', () => {
  [
    [1, { category: 'u' }, 92940, 300000, 92940, 207060],
    [2, { category: 'u', multi: 'yes' }, 44400, 300000, 44400, 255600],
    [3, { category: 'i' }, 183130, 300000, 183130, 116870],
    [4, { category: 'a', total: 2000000 }, 281290, 600000, 281290, 318710],
    [5, { category: 'a', total: 2000000, multi: 'yes' }, 140100, 600000, 140100, 459900],
    [6, { category: 'e' }, 61500, 300000, 61500, 238500],
    [7, { category: 'o' }, 36900, 300000, 36900, 263100],
    [8, { category: 'o', multi: 'yes' }, 24600, 300000, 24600, 275400],
    [9, { category: 'u', total: 200000 }, 85800, 60000, 60000, 0],
    [10, { category: 'u', total: 200000, multi: 'yes' }, 44400, 60000, 44400, 15600],
    [11, { category: 'u', total: 500000, ratio: 2 }, 87940, 100000, 87940, 12060],
    [12, { age: 'over', category: 'g1' }, 92940, 300000, 92940, 207060],
    [13, { age: 'over', category: 'ippan', visit: 'out', total: 150000, ratio: 2 }, 22000, 30000, 22000, 8000],
    [14, { age: 'over', category: 'ippan', visit: 'all', total: 500000, ratio: 2 }, 61500, 100000, 61500, 38500],
    [15, { age: 'over', category: 'ippan', visit: 'all', total: 500000, ratio: 2, multi: 'yes' }, 44400, 100000, 44400, 55600],
    [16, { age: 'over', category: 'low2', visit: 'out', total: 150000, ratio: 1 }, 11000, 15000, 11000, 4000],
    [17, { age: 'over', category: 'low2', visit: 'all', total: 500000, ratio: 1 }, 25700, 50000, 25700, 24300],
    [18, { age: 'over', category: 'low2', visit: 'all', total: 500000, ratio: 1, multi: 'yes' }, 24600, 50000, 24600, 25400],
    [19, { age: 'over', category: 'low1', visit: 'out', total: 100000, ratio: 1 }, 8000, 10000, 8000, 2000],
    [20, { age: 'over', category: 'low1', visit: 'all', total: 500000, ratio: 1, multi: 'yes' }, 15700, 50000, 15700, 34300]
  ].forEach(([no, input, limit, copay, windowPay, refund]) => {
    test('No.' + no + ' → 上限額' + limit + '円、払い戻し' + refund + '円', () => {
      check(input, limit, copay, windowPay, refund);
    });
  });
});

/* ---------- 境界 ---------- */

group('境界（SOURCE-CHECK 第7章）', () => {
  [[285999, 85800], [286000, 85800], [286049, 85800], [286050, 85801], [286100, 85801]].forEach(([total, limit]) => {
    test('区分ウ、総医療費' + total + '円 → 上限額' + limit + '円', () => { eq(run({ total }).limit, limit, '上限額'); });
  });
  [['a', 901000, 270300], ['i', 597000, 179100], ['u', 286000, 85800]].forEach(([category, total, limit]) => {
    test('区分' + category + '、基準額ちょうどの' + total + '円と1円 → 加算0円', () => {
      eq(run({ category, total }).limit, limit, '基準額ちょうど');
      eq(run({ category, total: 1 }).limit, limit, '1円');
    });
  });
  [[200000, 60000, 60000, 0], [205000, 61500, 61500, 0], [205010, 61503, 61500, 3]].forEach(([total, copay, windowPay, refund]) => {
    test('区分エ、総医療費' + total + '円 → 払い戻し' + refund + '円', () => {
      check({ category: 'e', total }, 61500, copay, windowPay, refund);
    });
  });
  test('総医療費1円、3割 → 窓口負担0円、払い戻し0円', () => { check({ total: 1 }, 85800, 0, 0, 0); });
});

/* ---------- 多数回該当・受診の内容 ---------- */

group('多数回該当', () => {
  test('わからない → 通常と多数回の両方の額が返る', () => {
    const r = check({ multi: 'unknown' }, 92940, 300000, 92940, 207060);
    eq(r.alt.limit, 44400, '多数回の上限額');
    eq(r.alt.window, 44400, '多数回の窓口負担');
    eq(r.alt.refund, 255600, '多数回の払い戻し');
    includes(r.lead, '多数回該当なら、上限額は44,400円に下がります。');
  });
  test('該当しない → 多数回の額を返さない', () => { eq(run({ multi: 'no' }).alt, null, 'alt'); });
  test('わからない、窓口負担が2つの上限額の間 → 通常は0円、多数回なら15,600円', () => {
    const r = check({ total: 200000, multi: 'unknown' }, 85800, 60000, 60000, 0);
    eq(r.alt.refund, 15600, '多数回の払い戻し');
    includes(r.lead, '通常の上限額に届きません');
    includes(r.lead, '15,600円');
  });
  [
    ['一般の外来', { category: 'ippan', visit: 'out' }, 22000],
    ['低所得者Ⅱの外来', { category: 'low2', visit: 'out' }, 11000],
    ['低所得者Ⅰの外来', { category: 'low1', visit: 'out' }, 8000],
    ['低所得者Ⅰの世帯', { category: 'low1', visit: 'all' }, 15700]
  ].forEach(([name, input, limit]) => {
    test(name + 'は、多数回該当の選択を変えても' + limit + '円', () => {
      ['yes', 'no', 'unknown'].forEach((multi) => {
        const r = run(Object.assign({ age: 'over', multi }, input));
        eq(r.limit, limit, multi + 'の上限額');
        eq(r.alt, null, multi + 'の alt');
        includes(r.notes.join('\n'), '多数回該当の額がない');
        excludes(r.copyText, '多数回該当');
      });
    });
  });
});

group('70歳以上の現役並み', () => {
  [['g3', 'a'], ['g2', 'i'], ['g1', 'u']].forEach(([over, under]) => {
    test(over + ' は、受診の内容を渡しても ' + under + ' と同じ額', () => {
      ['', 'out', 'all'].forEach((visit) => {
        ['yes', 'no'].forEach((multi) => {
          const total = 2000000;
          eq(run({ age: 'over', category: over, visit, total, multi }).limit,
            run({ category: under, total, multi }).limit, visit + '/' + multi);
        });
      });
      includes(run({ age: 'over', category: over }).notes.join('\n'), '外来だけの上限がない');
    });
  });
});

group('共通条件', () => {
  test('払い戻しは0円以上で、適用ありの窓口負担との合計が、適用なしの窓口負担と一致する', () => {
    const cases = [];
    ['a', 'i', 'u', 'e', 'o'].forEach((category) => cases.push({ age: 'under', category }));
    ['g3', 'g2', 'g1'].forEach((category) => cases.push({ age: 'over', category }));
    ['ippan', 'low2', 'low1'].forEach((category) => {
      ['out', 'all'].forEach((visit) => cases.push({ age: 'over', category, visit }));
    });
    cases.forEach((base) => {
      [1, 7, 79999, 205000, 286051, 901000, 1234567, 50000000].forEach((total) => {
        [1, 2, 3].forEach((ratio) => {
          ['yes', 'no', 'unknown'].forEach((multi) => {
            const input = Object.assign({ total, ratio, multi }, base);
            const r = run(input);
            [r].concat(r.alt ? [r.alt] : []).forEach((x) => {
              assert.ok(x.refund >= 0, '払い戻しが負：' + JSON.stringify(input));
              eq(x.window + x.refund, r.copay, JSON.stringify(input));
            });
          });
        });
      });
    });
  });
});

/* ---------- 文言 ---------- */

group('結果の文と計算式', () => {
  test('上限額を超える', () => { eq(run({}).lead, '窓口負担が上限額を超えます。', '文'); });
  test('上限額に届かない', () => {
    eq(run({ total: 200000 }).lead, '窓口負担は60,000円で、上限額に届きません。払い戻しの目安は0円です。', '文');
  });
  test('上限額と同じ', () => {
    eq(run({ category: 'e', total: 205000 }).lead, '窓口負担は61,500円で、上限額と同じです。払い戻しの目安は0円です。', '文');
  });
  [
    [{}, '85,800円＋（1,000,000円−286,000円）×1%＝92,940円'],
    [{ total: 286000 }, '総医療費が286,000円以下のため、1%の加算はなく85,800円'],
    [{ category: 'e' }, '区分エの上限額は、医療費にかかわらず61,500円'],
    [{ multi: 'yes' }, '多数回該当の上限額は、医療費にかかわらず44,400円']
  ].forEach(([input, text]) => {
    test('計算式：' + text, () => { eq(run(input).formulas.join(' / '), text, '式'); });
  });
});

group('コピー文', () => {
  test('DESIGN-PLAN 第9章の例と一致する', () => {
    const expected = [
      '高額療養費の自己負担限度額（目安）',
      '',
      '上限額：92,940円',
      '多数回該当の場合：44,400円',
      '',
      '窓口負担（限度額適用なし）：300,000円',
      '窓口負担（限度額適用あり）：92,940円（多数回該当なら44,400円）',
      '限度額適用なしで払った場合の払い戻し：207,060円（多数回該当なら255,600円）',
      '年間上限：53万円（計算には含めていません）',
      '',
      '計算の条件',
      '年齢：70歳未満',
      '所得区分：ウ（標準報酬月額28万〜50万円）',
      '1か月の総医療費：1,000,000円（10割）',
      '窓口負担割合：3割',
      '計算式：85,800円＋（1,000,000円−286,000円）×1%',
      '',
      '協会けんぽが公開している、令和8年8月〜令和9年7月診療分の表で計算した目安です。支給の可否と金額は、加入先の健康保険が決定します。',
      '付加給付と自治体の医療費助成は含めていません。',
      '制度情報の最終確認日：2026-12-25',
      PAGE_URL
    ].join('\n');
    eq(run({ multi: 'unknown' }).copyText, expected, 'コピー文');
  });
  test('「該当する」「該当しない」では、額を1つだけ出して条件を書く', () => {
    includes(run({ multi: 'yes' }).copyText, '多数回該当：該当する');
    includes(run({ multi: 'no' }).copyText, '多数回該当：該当しない');
    excludes(run({ multi: 'yes' }).copyText, '多数回該当なら');
    excludes(run({ multi: 'no' }).copyText, '多数回該当なら');
  });
  test('外来のみでは、受診の内容と外来の年間上限を書く', () => {
    const text = (category) => run({ age: 'over', category, visit: 'out' }).copyText;
    includes(text('ippan'), '受診の内容：外来のみ（個人）');
    includes(text('ippan'), '外来の年間上限（個人）：216,000円');
    includes(text('low2'), '外来の年間上限（個人）：96,000円');
    includes(text('low1'), '外来の年間上限（個人）：協会けんぽの表に記載なし');
  });
});

/* ---------- 最終ゲートの回帰 ---------- */

group('最終ゲートの回帰：70歳以上の「入院を含む（世帯）」', () => {
  const NOTE = '外来の分には、個人ごとの上限額もあります。この計算には入れていないため、実際の払い戻しは表示より多くなる場合があります。加入先で確認してください。';
  const ZERO = '世帯の上限額だけで計算した払い戻しの目安は0円です。';
  const IPPAN = { age: 'over', category: 'ippan', ratio: 2 };

  test('一般、300,000円、2割：0円が世帯の上限額だけの計算だと書く', () => {
    const r = check(Object.assign({}, IPPAN, { visit: 'all', total: 300000 }), 61500, 60000, 60000, 0);
    eq(r.lead, '窓口負担は60,000円で、上限額に届きません。' + ZERO, '文');
  });
  test('同じ人の外来200,000円だけなら、払い戻しは18,000円で注記を出さない', () => {
    const r = check(Object.assign({}, IPPAN, { visit: 'out', total: 200000 }), 22000, 40000, 22000, 18000);
    excludes(r.notes.join('\n'), NOTE);
    excludes(r.copyText, NOTE);
  });
  test('多数回該当がわからない時の0円の文も、世帯の上限額だけの計算だと書く', () => {
    const r = run(Object.assign({}, IPPAN, { visit: 'all', total: 200000, multi: 'unknown' }));
    eq(r.alt.refund, 0, '多数回の払い戻し');
    eq(r.lead, '窓口負担は40,000円で、上限額に届きません。多数回該当で上限額が44,400円に下がっても、' + ZERO, '文');
  });
  test('一般、低所得者Ⅱ・Ⅰの世帯では、払い戻しの有無にかかわらず注記とコピー文に出す', () => {
    ['ippan', 'low2', 'low1'].forEach((category) => {
      [100000, 1000000].forEach((total) => {
        const r = run({ age: 'over', category, visit: 'all', ratio: 1, total });
        includes(r.notes.join('\n'), NOTE);
        includes(r.copyText, NOTE);
      });
    });
  });
  test('外来のみの0円の文は、もとのまま', () => {
    eq(run(Object.assign({}, IPPAN, { visit: 'out', total: 100000 })).lead,
      '窓口負担は20,000円で、上限額に届きません。払い戻しの目安は0円です。', '文');
  });
  test('現役並みと70歳未満には、この注記を出さない', () => {
    [{ age: 'over', category: 'g1', visit: 'all', total: 200000 }, { category: 'u', visit: 'all', total: 200000 }].forEach((input) => {
      const r = run(input);
      excludes(r.notes.join('\n'), NOTE);
      excludes(r.copyText, NOTE);
      excludes(r.lead, '世帯の上限額だけで計算した');
    });
  });
});

group('最終ゲートの回帰：文言', () => {
  test('窓口負担（限度額適用あり）の説明が、年齢ごとに変わる', () => {
    eq(run({}).windowNote,
      '1つの医療機関で払う場合の目安です。世帯の合算や年間上限により、あとから払い戻しを受けられる場合があります。', '70歳未満');
    ['g1', 'ippan'].forEach((category) => {
      eq(run({ age: 'over', category, visit: 'all' }).windowNote,
        '複数の医療機関で払うと、窓口で払う合計がこの額を超えることがあります。超えた分の払い戻しは、加入先で確認してください。', category);
    });
    includes(app, 'r.windowNote);');
    excludes(page, '超えた分の払い戻しはありません');
  });
  test('総医療費の補足文に、薬局の分と世帯の範囲がある', () => {
    [
      '入院と外来、医科と歯科は分けてください。薬局の分は、処方せんを出した医療機関の分に足してください。',
      '1人が同じ月に受けた外来の、保険適用前の10割の額を合計して入力します。薬局の分も含めます。',
      '同じ月の、同じ健康保険に入っている世帯（被保険者と被扶養者）のうち、70歳以上の方の医療費を、10割の額で合計して入力します。薬局の分も含めます。負担割合が違う方がいる場合は計算できません。'
    ].forEach((text) => includes(app, text));
  });
  test('計算していないものに、外来の個人上限との組み合わせと75歳になる月がある', () => {
    includes(plain, '70歳以上の方の、外来の個人上限と世帯の上限を組み合わせた計算');
    includes(plain, '月の途中で75歳になる方の、その月の上限額（通常の半額）');
  });
  test('出典欄に宮城県のURLがあり、自治体の案内だと書く', () => {
    includes(markup, 'href="https://www.pref.miyagi.jp/soshiki/kkh-iryou/kokuho10.html"');
    includes(plain, '自治体の国保の案内のため');
    excludes(plain, '名古屋市');
  });
  test('公式の原文を確認していない手続きと時期を断定しない', () => {
    includes(plain, '申請の期限と払い戻しの時期は、加入先で確認してください。');
    includes(plain, '住民税非課税の方は、必要な手続きを受診前に加入先で確認してください。');
    ['翌月1日から2年', '3か月以上かかる', '別に認定証の申請が必要'].forEach((part) => excludes(plain, part));
  });
  test('公開HTMLに、作業中のコメントが残っていない', () => {
    ['未実行', '未確認', 'SOURCE-CHECK', 'DESIGN-PLAN'].forEach((part) => excludes(html, part));
  });
});

/* ---------- 入力 ---------- */

group('入力', () => {
  [['1,000,000', 1000000], ['１００００００', 1000000], ['１，０００，０００', 1000000], [' 1000000 ', 1000000], ['1', 1], ['50,000,000', 50000000]]
    .forEach(([raw, value]) => {
      test(JSON.stringify(raw) + ' を' + value + '円として受け付ける', () => { eq(run({ total: raw }).total, value, '総医療費'); });
    });
  ['', '   ', null, undefined].forEach((total) => {
    test('総医療費 ' + JSON.stringify(total) + ' は空欄のエラー', () => {
      eq(rejects({ total }, ['total']).total, '1か月の総医療費を入力してください。', '文言');
    });
  });
  ['abc', '100万', '1000.5', '-1000', '1e6', '30,00', 1.5].forEach((total) => {
    test('総医療費 ' + JSON.stringify(total) + ' は形式のエラー', () => {
      eq(rejects({ total }, ['total']).total, '総医療費は、1000000のように数字だけで入力してください。', '文言');
    });
  });
  [0, '0', 50000001, '50,000,001'].forEach((total) => {
    test('総医療費 ' + JSON.stringify(total) + ' は範囲のエラー', () => {
      eq(rejects({ total }, ['total']).total, '総医療費は、1円から50,000,000円の間で入力してください。', '文言');
    });
  });
  test('所得区分が未選択、または年齢と合わない', () => {
    rejects({ category: '' }, ['category']);
    rejects({ category: 'ippan' }, ['category']);
    rejects({ age: 'over', category: 'u' }, ['category']);
  });
  test('70歳以上の一般、低所得者Ⅱ・Ⅰは、受診の内容が必須', () => {
    ['ippan', 'low2', 'low1'].forEach((category) => { rejects({ age: 'over', category, visit: '' }, ['visit']); });
  });
  test('負担割合が未選択', () => { rejects({ ratio: '' }, ['ratio']); });
  test('複数の誤りを一度に返す', () => { rejects({ category: '', total: '', ratio: '' }, ['category', 'total', 'ratio']); });
});

/* ---------- 図・表・日付 ---------- */

group('柱の図', () => {
  const near = (actual, expected, label) => {
    assert.ok(Math.abs(actual - expected) < 0.001, label + '：期待 ' + expected + ' ／ 実際 ' + actual);
  };
  test('例1：負担する分と戻る分で全高になり、比率の注意は出ない', () => {
    const g = api.geometry(run({}));
    near(g.keep, 30.98, '負担する分');
    near(g.keep + g.back, 100, '合計');
    near(g.line, g.keep, '天井の位置');
    eq(g.adjusted, false, '比率の注意');
  });
  test('例9：柱が天井の下で終わり、戻る分がない', () => {
    const g = api.geometry(run({ total: 200000 }));
    eq(g.back, 0, '戻る分');
    near(g.line, 100, '天井の位置');
    assert.ok(g.keep < g.line, '柱が天井に届いている');
  });
  test('例1のわからない：3つに分かれ、天井が2本ある', () => {
    const g = api.geometry(run({ multi: 'unknown' }));
    near(g.keep, 14.8, '多数回の天井まで');
    near(g.multiLine, 14.8, '点線の天井');
    near(g.line, 30.98, '実線の天井');
    near(g.keep + g.maybe + g.back, 100, '合計');
  });
  test('区分オ、50,000,000円：天井2本が離れて見え、比率の注意が出る', () => {
    const g = api.geometry(run({ category: 'o', total: 50000000, multi: 'unknown' }));
    assert.ok(g.keep >= 3 && g.maybe >= 2.999, '細すぎる');
    near(g.keep + g.maybe + g.back, 100, '合計');
    eq(g.adjusted, true, '比率の注意');
  });
  test('1円：窓口負担が0円でも描ける', () => {
    const g = api.geometry(run({ total: 1, multi: 'unknown' }));
    assert.ok(g.keep >= 3 && g.line <= 100.001 && g.multiLine < g.line, JSON.stringify(g));
  });
});

group('比較表', () => {
  const pickColumn = (rows, key) => rows.map((row) => row[key]).join(' / ');
  test('70歳未満、1,000,000円での額', () => {
    eq(pickColumn(api.tableRows('under', 1000000), 'month'), '271,290円 / 183,130円 / 92,940円 / 61,500円 / 36,900円', '上限額');
  });
  test('計算前は式で書く', () => {
    eq(api.tableRows('under', null)[2].month, '85,800円＋（総医療費−286,000円）×1%', '区分ウ');
  });
  test('70歳未満の多数回該当と年間上限', () => {
    const rows = api.tableRows('under', null);
    eq(pickColumn(rows, 'multi'), '140,100円 / 93,000円 / 44,400円 / 44,400円 / 24,600円', '多数回');
    eq(pickColumn(rows, 'annual'), '168万円 / 111万円 / 53万円 / 53万円（※） / 29万円', '年間上限');
  });
  test('70歳以上の外来、多数回該当、年間上限', () => {
    const rows = api.tableRows('over', null);
    eq(pickColumn(rows, 'out'), 'なし / なし / なし / 22,000円（年間216,000円） / 11,000円（年間96,000円） / 8,000円', '外来');
    eq(pickColumn(rows, 'multi'), '140,100円 / 93,000円 / 44,400円 / 44,400円 / 24,600円 / 記載なし', '多数回');
    eq(pickColumn(rows, 'annual'), '168万円 / 111万円 / 53万円 / 53万円（※） / 29万円 / 18万円', '年間上限');
  });
});

group('適用期間の注意', () => {
  test('2027-07-31 は出さず、2027-08-01 から出す', () => {
    eq(api.isExpired(new Date(2027, 6, 31, 23, 59)), false, '7月31日');
    eq(api.isExpired(new Date(2027, 7, 1, 0, 0)), true, '8月1日');
    eq(api.isExpired(new Date(2028, 0, 1)), true, '翌年1月');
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

group('静的検査', () => {
  const tokens = {
    '--bg': '#F5F5F7', '--paper': '#FFFFFF', '--ink': '#1D1D1F',
    '--sub': '#6E6E73', '--line': '#D2D2D7', '--accent': '#0066CC'
  };
  Object.keys(tokens).forEach((name) => {
    test('固定トークン ' + name + ' は ' + tokens[name], () => { eq(token(name), tokens[name], name); });
  });
  test('色の値は :root の中だけに書く', () => {
    eq(count(css.replace(/:root\s*\{[^}]*\}/, ''), /#[0-9a-f]{3,8}\b/gi), 0, '件数');
  });
  [
    ['--p-body', '--p-surface', 4.5], ['--p-body', '--p-canvas', 4.5], ['--p-ink', '--p-surface', 4.5],
    ['--p-link', '--p-surface', 4.5], ['--p-canvas', '--p-action', 4.5], ['--p-canvas', '--p-selected', 4.5],
    ['--p-control-line', '--p-canvas', 3], ['--p-control-line', '--p-burden', 3], ['--p-error', '--p-canvas', 3],
    ['--accent', '--p-surface', 3]
  ].forEach(([front, back, min]) => {
    test('コントラスト：' + front + ' と ' + back + ' は ' + min + ':1以上', () => {
      const ratio = contrast(token(front), token(back));
      assert.ok(ratio >= min, '実際 ' + ratio.toFixed(2));
    });
  });
  test('影が0件', () => { eq(count(css + markup + app, /(?:box|text|drop)-?shadow/gi), 0, '件数'); });
  test('グラデーションが0件', () => { eq(count(css + markup + app, /gradient/gi), 0, '件数'); });
  test('HTMLの挿入が0件', () => {
    eq(count(page, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/g), 0, '件数');
  });
  test('アプリのコードに通信が0件', () => {
    eq(count(app, /\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|EventSource/g), 0, '件数');
  });
  test('外部のスタイルシートとフォントが0件', () => {
    eq(count(page, /rel="stylesheet"|@import|@font-face|url\(/gi), 0, '件数');
  });
  test('canonical と meta', () => {
    includes(markup, '<link rel="canonical" href="' + PAGE_URL + '">');
    ['name="description"', 'property="og:title"', 'property="og:description"', 'property="og:type"']
      .forEach((part) => includes(markup, part));
  });
  test('動きを減らす設定とフォーカス枠がある', () => {
    includes(css, 'prefers-reduced-motion: reduce');
    includes(css, ':focus-visible { outline: 3px solid var(--accent)');
  });
  test('localStorage：専用のキーで保存、復元、削除をする', () => {
    includes(app, "STORE_KEY = 'kougaku-ryouyouhi-checker:v1'");
    ['setItem', 'getItem', 'removeItem'].forEach((name) => includes(app, 'localStorage.' + name + '(STORE_KEY'));
    includes(plain, '入力内容はこの端末のブラウザにだけ保存し、外部には送信しません。');
  });
  test('入力欄にラベルがあり、コピーは初期状態で無効', () => {
    includes(markup, '<label class="label" for="total">');
    eq(count(markup, /<fieldset\b/g), count(markup, /<legend\b/g), 'fieldset と legend の数');
    assert.ok(/<button[^>]*id="copy"[^>]*\sdisabled/.test(markup), 'disabled がない');
  });
  test('エラーの aria 属性を付ける', () => {
    ["'aria-invalid', 'true'", "'aria-describedby'", "'role', 'alert'"].forEach((part) => includes(app, part));
  });
  test('Fake Door：商品名、価格、準備中の文言', () => {
    ['高額療養費 申請前チェックシート', '買い切り ¥500', '提供を準備中・料金は発生しません。',
      '病名や治療の内容は書かないでください。', '先行案内にメールで登録する'].forEach((part) => includes(plain, part));
  });
  test('Fake Door：宛先、件名、本文', () => {
    includes(markup, 'href="mailto:velvet-orbit-317@muse.ai"');
    const url = new URL(api.offerHref());
    eq(url.pathname, 'velvet-orbit-317@muse.ai', '宛先');
    eq(url.searchParams.get('subject'), '【先行案内】高額療養費 自己負担限度額チェッカー／申請前チェックシート', '件名');
    eq(url.searchParams.get('body'), '高額療養費 申請前チェックシートの先行案内を希望します。', '本文');
  });
  [
    '令和8年8月〜令和9年7月の診療分を計算します。',
    '協会けんぽが公開している、令和8年8月〜令和9年7月診療分の表で計算した目安です。支給の可否と金額は、加入先の健康保険が決定します。',
    'このツールは、高額療養費の自己負担限度額の目安を計算するものです。診断や治療、受診に関する助言は行いません。',
    '健康保険組合などの付加給付と、自治体の医療費助成',
    '1円未満の扱いにより、実際の額と差が出る場合があります。',
    '国保の目安（宮城県の案内による、旧ただし書き所得）',
    '70歳以上75歳未満の国保の目安（宮城県の案内による、課税所得）',
    '制度情報の最終確認日：2026-12-25'
  ].forEach((text) => {
    test('固定の文言：' + text.slice(0, 24), () => { includes(plain, text); });
  });
  test('出典のない年収の目安を出していない', () => { excludes(plain + app, '年収'); });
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
    /* 計測の初期化だけを許し、入力値や計算結果に触れるコードは許さない */
    const setup = !src && /\bgtag\s*\(/.test(body) &&
      !/localStorage|document\.|querySelector|copyText|STORE_KEY|\.value\b|innerHTML|\bfetch\b|XMLHttpRequest|sendBeacon/.test(body);
    if (!(allowPublic && (ga4 || goat || setup))) problems.push('script：' + (src || body.trim().slice(0, 60)));
  });
  return problems;
}

group(isPackage ? '公開差分（--package：計測タグと絶対URLを許す）' : '公開差分（計測タグなし、og:image は相対）', () => {
  test('許可した差分だけで構成されている', () => {
    eq(publicProblems(page, isPackage).join(' ／ '), '', '問題');
  });

  const minimal = '<meta property="og:image" content="og.png"><script id="app">1</script>';
  const published = '<meta property="og:image" content="' + PAGE_URL + 'og.png"><script id="app">1</script>' +
    '<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST123"></script>' +
    "<script>window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('js', new Date()); gtag('config', 'G-TEST123');</script>" +
    '<script data-goatcounter="https://fairblue.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script>';
  test('検査の確認：公開前の形は、どちらの検査でも通る', () => {
    eq(publicProblems(minimal, false).length, 0, '通常');
    eq(publicProblems(minimal, true).length, 0, '--package');
  });
  test('検査の確認：公開版は --package の時だけ通る', () => {
    eq(publicProblems(published, false).length, 4, '通常');
    eq(publicProblems(published, true).length, 0, '--package');
  });
  test('検査の確認：ほかの外部スクリプトと、入力値に触れる計測は --package でも通さない', () => {
    eq(publicProblems(minimal + '<script src="https://example.com/a.js"></script>', true).length, 1, '外部スクリプト');
    eq(publicProblems(minimal + "<script>gtag('event', 'x', { v: document.getElementById('total').value });</script>", true).length, 1, '入力値の送信');
  });
});

/* ---------- 集計 ---------- */

console.log('\n合計 PASS ' + passed + ' / FAIL ' + failed);
process.exitCode = failed > 0 ? 1 : 0;
