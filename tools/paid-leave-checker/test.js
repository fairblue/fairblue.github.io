'use strict';
// 有給休暇チェッカーの純粋関数テスト（外部依存なし）
// 使い方: node test.js [HTMLのパス]
// パスを省くと、同じフォルダの index.html、無ければ out-index.html を読む
// 注意: 作成時は実行権限が下りず未実行。期待値は法定表と out-index.html のコードを読んで決めた
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ---------- 読み込み ----------
const candidates = process.argv[2]
  ? [path.resolve(process.argv[2])]
  : ['index.html', 'out-index.html'].map((f) => path.join(__dirname, f));
const htmlPath = candidates.find((p) => fs.existsSync(p));
if (!htmlPath) {
  console.error('FAIL HTMLが見つかりません: ' + candidates.join(', '));
  process.exit(1);
}

// window.__paidLeave へ代入している script だけを評価する。画面側の script は DOM が要るので対象外
function loadCore(file) {
  const html = fs.readFileSync(file, 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const defs = scripts.filter((s) => /\.__paidLeave\s*=(?!=)/.test(s));
  if (defs.length !== 1) throw new Error('__paidLeave を定義する script が ' + defs.length + ' 個あります（1個のはず）');
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(defs[0], sandbox, { filename: path.basename(file) });
  if (!sandbox.__paidLeave) throw new Error('window.__paidLeave が公開されていません');
  return sandbox.__paidLeave;
}

let core;
try {
  core = loadCore(htmlPath);
} catch (e) {
  console.error('FAIL 読み込み: ' + e.message);
  process.exit(1);
}

// ---------- テスト用の道具 ----------
let total = 0;
let passed = 0;

function test(name, fn) {
  total++;
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (e) {
    console.log('FAIL ' + name + '\n     ' + e.message);
  }
}

// vm 内の配列・オブジェクトはプロトタイプが違うため、JSON にして比べる
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((label ? label + ': ' : '') + '期待値 ' + b + ' / 実際 ' + a);
}

const BASE = {
  hireDate: '2020-04-01', weeklyDays: 5, weeklyHours: 40,
  attendance: 'yes', taken: 0, carryover: 0, today: '2024-12-01'
};
const run = (over) => core.compute(Object.assign({}, BASE, over));

function expectFields(over, expected) {
  const res = run(over);
  if (!('status' in expected)) eq(res.status, 'ok', 'status');
  Object.keys(expected).forEach((key) => {
    if (!(key in res)) throw new Error('戻り値に ' + key + ' がありません');
    eq(res[key], expected[key], key);
  });
}

const addISO = (date, months) => core.toISO(core.addMonthsClamped(date, months));

// ---------- 法定表（実装の表は参照せず、期待値をここに直接書く） ----------
const STAGES = ['6か月', '1年6か月', '2年6か月', '3年6か月', '4年6か月', '5年6か月', '6年6か月'];
const NORMAL = [10, 11, 12, 14, 16, 18, 20];
const PROPORTIONAL = {
  4: [7, 8, 9, 10, 12, 13, 15],
  3: [5, 6, 6, 8, 9, 10, 11],
  2: [3, 4, 4, 5, 6, 6, 7],
  1: [1, 2, 2, 2, 3, 3, 3]
};
// 2020-04-01 入社なら、付与日は 2020-10-01 から毎年 10-01
const grantDay = (i) => (2020 + i) + '-10-01';

test('公開API: 必要な関数と表がそろっている', () => {
  ['compute', 'addMonthsClamped', 'parseDate', 'toISO'].forEach((f) => eq(typeof core[f], 'function', f));
  eq(core.grantTable.normal, NORMAL, 'normal');
  eq(core.grantTable.proportional, PROPORTIONAL, 'proportional');
});

NORMAL.forEach((days, i) => {
  test('通常表 ' + STAGES[i] + ' = ' + days + '日', () => {
    expectFields({ today: grantDay(i) }, {
      category: 'normal',
      latestGrantDate: grantDay(i),
      latestGrantDays: days,
      nextGrantDate: grantDay(i + 1),
      nextGrantDays: NORMAL[Math.min(i + 1, 6)]
    });
  });
});

[4, 3, 2, 1].forEach((weeklyDays) => {
  PROPORTIONAL[weeklyDays].forEach((days, i) => {
    test('比例付与 週' + weeklyDays + '日 ' + STAGES[i] + ' = ' + days + '日', () => {
      expectFields({ weeklyDays, weeklyHours: weeklyDays * 5, today: grantDay(i) }, {
        category: 'proportional',
        latestGrantDate: grantDay(i),
        latestGrantDays: days,
        nextGrantDays: PROPORTIONAL[weeklyDays][Math.min(i + 1, 6)]
      });
    });
  });
});

test('通常表 7年6か月以降も20日のまま', () => {
  expectFields({ today: '2027-10-01' }, { latestGrantDate: '2027-10-01', latestGrantDays: 20, nextGrantDays: 20 });
  expectFields({ today: '2040-10-01' }, { latestGrantDate: '2040-10-01', latestGrantDays: 20, nextGrantDays: 20 });
});

test('付与日の前日はまだ前の段階', () => {
  expectFields({ today: '2021-09-30' }, {
    latestGrantDate: '2020-10-01', latestGrantDays: 10, nextGrantDate: '2021-10-01', nextGrantDays: 11
  });
});

// ---------- 通常・比例の区分 ----------
test('週4日でも週30時間ちょうどなら通常表', () => {
  expectFields({ weeklyDays: 4, weeklyHours: 30, today: '2020-10-01' }, { category: 'normal', latestGrantDays: 10 });
});

test('週4日で週29.5時間なら比例付与', () => {
  expectFields({ weeklyDays: 4, weeklyHours: 29.5, today: '2020-10-01' }, { category: 'proportional', latestGrantDays: 7 });
});

test('週3日でも週30時間以上なら通常表', () => {
  expectFields({ weeklyDays: 3, weeklyHours: 36, today: '2020-10-01' }, { category: 'normal', latestGrantDays: 10 });
});

test('週5日なら週30時間未満でも通常表', () => {
  expectFields({ weeklyDays: 5, weeklyHours: 20, today: '2020-10-01' }, { category: 'normal', latestGrantDays: 10 });
});

test('週5日なら労働時間が空欄でも通常表で計算する', () => {
  expectFields({ weeklyDays: 5, weeklyHours: '', today: '2020-10-01' }, { category: 'normal', latestGrantDays: 10 });
});

test('フォームと同じ文字列の入力でも計算できる', () => {
  expectFields({ weeklyDays: '4', weeklyHours: '20', taken: '1.5', carryover: '2', today: '2024-12-01' }, {
    category: 'proportional', latestGrantDays: 12, taken: 1.5, carryover: 2, remaining: 12.5
  });
});

// ---------- 年5日の取得義務 ----------
test('5日義務: 通常の初回付与10日は対象', () => {
  expectFields({ today: '2020-10-01' }, { latestGrantDays: 10, obligationTarget: true, obligationRemaining: 5, obligationAchieved: false });
});

test('5日義務: 週4日 3年6か月の10日は対象', () => {
  expectFields({ weeklyDays: 4, weeklyHours: 20, today: '2023-10-01' }, { latestGrantDays: 10, obligationTarget: true, obligationRemaining: 5 });
});

test('5日義務: 週4日 2年6か月の9日は対象外', () => {
  expectFields({ weeklyDays: 4, weeklyHours: 20, today: '2022-10-01' }, {
    latestGrantDays: 9, obligationTarget: false, obligationRemaining: null,
    obligationAchieved: false, obligationDeadline: null, daysToDeadline: null
  });
});

test('5日義務: 週3日は9日（4年6か月）で対象外、10日（5年6か月）で対象', () => {
  expectFields({ weeklyDays: 3, weeklyHours: 18, today: '2024-10-01' }, { latestGrantDays: 9, obligationTarget: false });
  expectFields({ weeklyDays: 3, weeklyHours: 18, today: '2025-10-01' }, { latestGrantDays: 10, obligationTarget: true });
});

test('5日義務: 繰越を足して10日以上でも、付与9日なら対象外', () => {
  expectFields({ weeklyDays: 4, weeklyHours: 20, carryover: 8, today: '2022-10-01' }, { latestGrantDays: 9, obligationTarget: false });
});

test('5日義務: 取得済み4.5日なら残り0.5日', () => {
  expectFields({ taken: 4.5 }, { obligationRemaining: 0.5, obligationAchieved: false });
});

test('5日義務: 取得済み5日で達成', () => {
  expectFields({ taken: 5 }, { obligationRemaining: 0, obligationAchieved: true });
});

test('5日義務: 取得済み7日でも達成で、残りはマイナスにならない', () => {
  expectFields({ taken: 7 }, { obligationRemaining: 0, obligationAchieved: true });
});

test('5日義務: 対象外なら5日取得しても達成扱いにしない', () => {
  expectFields({ weeklyDays: 4, weeklyHours: 20, taken: 5, today: '2022-10-01' }, { obligationTarget: false, obligationAchieved: false });
});

// ---------- 入社6か月未満 ----------
test('入社6か月未満: 付与前で、次回が最初の付与になる', () => {
  expectFields({ hireDate: '2024-09-01' }, {
    beforeFirstGrant: true, latestGrantDate: null, latestGrantDays: null,
    nextGrantDate: '2025-03-01', nextGrantDays: 10,
    obligationTarget: false, obligationRemaining: null, obligationAchieved: false, obligationDeadline: null,
    remaining: null, overTaken: false, expiryDate: null, carryoverExpiryDate: null
  });
});

test('入社6か月未満: 比例付与の次回日数は週の日数に合わせる', () => {
  expectFields({ hireDate: '2024-09-01', weeklyDays: 3, weeklyHours: 15 }, { beforeFirstGrant: true, nextGrantDate: '2025-03-01', nextGrantDays: 5 });
});

test('初回付与の前日は付与前、当日は付与済み', () => {
  expectFields({ today: '2020-09-30' }, { beforeFirstGrant: true, nextGrantDate: '2020-10-01' });
  expectFields({ today: '2020-10-01' }, { beforeFirstGrant: false, latestGrantDate: '2020-10-01' });
});

test('入社当日でも計算できる', () => {
  expectFields({ hireDate: '2024-12-01' }, { beforeFirstGrant: true, nextGrantDate: '2025-06-01' });
});

// ---------- 月末入社・うるう年 ----------
test('月末入社: 1/31 の6か月後は 7/31', () => {
  eq(addISO('2024-01-31', 6), '2024-07-31');
  expectFields({ hireDate: '2024-01-31' }, { latestGrantDate: '2024-07-31', nextGrantDate: '2025-07-31' });
});

test('月末入社: 8/31 の6か月後は平年なら 2/28', () => {
  eq(addISO('2022-08-31', 6), '2023-02-28');
  expectFields({ hireDate: '2022-08-31', today: '2023-02-27' }, { beforeFirstGrant: true, nextGrantDate: '2023-02-28' });
  expectFields({ hireDate: '2022-08-31', today: '2023-02-28' }, { beforeFirstGrant: false, latestGrantDate: '2023-02-28' });
});

test('月末入社: 8/31 の6か月後はうるう年なら 2/29', () => {
  eq(addISO('2023-08-31', 6), '2024-02-29');
  expectFields({ hireDate: '2023-08-31', today: '2024-02-29' }, { latestGrantDate: '2024-02-29', nextGrantDate: '2025-02-28' });
});

test('月末入社: 2/28 に丸めた後も、うるう年の付与日は 2/29 に戻る', () => {
  expectFields({ hireDate: '2022-08-31', today: '2024-02-28' }, { latestGrantDate: '2023-02-28', latestGrantDays: 10, nextGrantDate: '2024-02-29' });
  expectFields({ hireDate: '2022-08-31', today: '2024-02-29' }, { latestGrantDate: '2024-02-29', latestGrantDays: 11, nextGrantDate: '2025-02-28' });
});

test('うるう日入社: 2/29 の6か月後は 8/29', () => {
  expectFields({ hireDate: '2024-02-29' }, { latestGrantDate: '2024-08-29', nextGrantDate: '2025-08-29' });
});

test('addMonthsClamped: 30日までの月と年またぎ', () => {
  eq(addISO('2024-03-31', 6), '2024-09-30', '3/31');
  eq(addISO('2024-10-31', 6), '2025-04-30', '10/31');
  eq(addISO('2024-12-15', 1), '2025-01-15', '12/15');
  eq(addISO('2024-02-29', 12), '2025-02-28', '2/29の1年後');
});

// ---------- 残日数 ----------
test('残日数: 付与16 + 繰越5.5 - 取得3 = 18.5', () => {
  expectFields({ carryover: 5.5, taken: 3 }, { latestGrantDays: 16, remaining: 18.5, overTaken: false });
});

test('残日数: 取得と繰越が空欄なら0日として扱う', () => {
  expectFields({ carryover: '', taken: '' }, { taken: 0, carryover: 0, remaining: 16, overTaken: false });
});

test('残日数: ちょうど使い切ったら0日で、警告は出さない', () => {
  expectFields({ carryover: 4, taken: 20 }, { remaining: 0, overTaken: false });
});

test('残日数: 0.5日でも取りすぎたら0日で止め、警告を出す', () => {
  expectFields({ carryover: 4, taken: 20.5 }, { remaining: 0, overTaken: true });
});

// ---------- 期限と時効 ----------
test('5日義務の期限: 付与日の1年後の前日', () => {
  expectFields({}, { latestGrantDate: '2024-10-01', obligationDeadline: '2025-09-30', daysToDeadline: 303 });
});

test('5日義務の期限: 期限当日は残り0日、翌日は次の年度に移る', () => {
  expectFields({ today: '2025-09-30' }, { obligationDeadline: '2025-09-30', daysToDeadline: 0 });
  expectFields({ today: '2025-10-01' }, { latestGrantDate: '2025-10-01', obligationDeadline: '2026-09-30', daysToDeadline: 364 });
});

test('時効: 直近付与分は付与日の2年後の前日', () => {
  expectFields({}, { expiryDate: '2026-09-30' });
});

test('時効: 繰越分は1つ前の付与日の2年後の前日', () => {
  expectFields({ carryover: 3 }, { carryoverExpiryDate: '2025-09-30' });
});

test('時効: 繰越0日なら繰越分の時効日は出さない', () => {
  expectFields({ carryover: 0 }, { carryoverExpiryDate: null });
});

// ---------- 出勤率 ----------
test('出勤率「はい」: 警告も前提の注記もなし', () => {
  expectFields({ attendance: 'yes' }, { attendance: 'yes', attendanceWarning: false, attendanceAssumed: false });
});

test('出勤率「いいえ」: 警告を出し、目安の日数は計算する', () => {
  expectFields({ attendance: 'no' }, { attendance: 'no', attendanceWarning: true, attendanceAssumed: false, latestGrantDays: 16 });
});

test('出勤率「不明」と未選択: 8割以上を前提にした目安として扱う', () => {
  const expected = { attendance: 'unknown', attendanceWarning: false, attendanceAssumed: true, latestGrantDays: 16 };
  expectFields({ attendance: 'unknown' }, expected);
  expectFields({ attendance: '' }, expected);
});

// ---------- 入力エラー ----------
test('未入力: 足りない項目を返す', () => {
  expectFields({ hireDate: '', weeklyDays: '', weeklyHours: '' }, {
    status: 'incomplete', errors: {}, missing: ['hireDate', 'weeklyDays', 'weeklyHours']
  });
});

test('未入力: 週4日以下で労働時間が空欄なら計算しない', () => {
  expectFields({ weeklyDays: 4, weeklyHours: '' }, { status: 'incomplete', missing: ['weeklyHours'] });
});

test('入力エラー: 未来の入社日と実在しない日付', () => {
  expectFields({ hireDate: '2024-12-02' }, { status: 'error', errors: { hireDate: 'future' } });
  expectFields({ hireDate: '2023-02-29' }, { status: 'error', errors: { hireDate: 'invalid' } });
});

test('入力エラー: 0.5日刻みでない日数とマイナスの日数', () => {
  expectFields({ taken: 0.3 }, { status: 'error', errors: { taken: 'invalid' } });
  expectFields({ carryover: -1 }, { status: 'error', errors: { carryover: 'invalid' } });
});

test('入力エラー: 範囲外の週日数と労働時間', () => {
  expectFields({ weeklyDays: 0 }, { status: 'error', errors: { weeklyDays: 'invalid' } });
  expectFields({ weeklyHours: 0 }, { status: 'error', errors: { weeklyHours: 'invalid' } });
  expectFields({ weeklyHours: 169 }, { status: 'error', errors: { weeklyHours: 'invalid' } });
});

// ---------- 集計 ----------
// 2/29 付与の1年後には応当日がない。民法143条2項ただし書の数え方なら満了日は 2/28 だが、
// 「1年後の日付に丸めてから前日」とする実装では 2/27 になる。仕様の判断が要るため、合否に入れず値だけ表示する
const leap = run({ hireDate: '2023-08-31', today: '2024-03-01' });
console.log('\n要確認（集計外）: 2024-02-29 付与の5日義務の期限 = ' + leap.obligationDeadline +
  '（民法143条2項ただし書の数え方なら 2025-02-28）');

console.log('対象: ' + htmlPath);
console.log(passed + '/' + total + ' PASS');
if (passed !== total) process.exit(1);
