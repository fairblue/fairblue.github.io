'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

// index.html から計算ロジック (<script id="zangyoudai-engine">) を直接抽出して検証する
const htmlPath = path.join(__dirname, 'index.html');
const htmlContent = fs.readFileSync(htmlPath, 'utf8');

function loadEngineFromHtml(html) {
  const match = html.match(/<script\s+id=["']zangyoudai-engine["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    throw new Error('index.html 内に <script id="zangyoudai-engine"> が見つかりません');
  }
  const scriptCode = match[1];
  const sandbox = {
    module: { exports: {} },
    exports: {},
    globalThis: {}
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(scriptCode, sandbox, { filename: 'index.html#zangyoudai-engine' });
  return sandbox.module.exports;
}

const engine = loadEngineFromHtml(htmlContent);

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================
// 1. ブリーフ指定 検算4ケースの完全一致検証
// ============================================================

test('01. 検算1：月給300,000円・160時間・時間外20時間 → 基礎時給1,875円・合計46,875円', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 20
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.hasError, false);
  assert.strictEqual(res.hourlyRate, 1875);
  assert.strictEqual(res.overtimeUpTo60Pay, 46875);
  assert.strictEqual(res.overtimeOver60Pay, 0);
  assert.strictEqual(res.totalOvertimePay, 46875);
});

test('02. 検算2：月給280,000円・160時間・時間外25時間うち深夜3時間 → 基礎時給1,750円・時間外54,688円・深夜1,313円・合計56,001円', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 280000,
    avgMonthlyHours: 160,
    overtimeHours: 25,
    overtimeNightHours: 3
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.hourlyRate, 1750);
  assert.strictEqual(res.overtimeUpTo60Pay, 54688);
  assert.strictEqual(res.overtimeNightExtraPay, 1313);
  assert.strictEqual(res.totalOvertimePay, 56001);
  assert.strictEqual(res.totalWorkedOvertimeHours, 25);
});

test('03. 検算3：月給300,000円・160時間・時間外80時間 → 60h分140,625円＋20h分56,250円＝196,875円', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 80
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.hourlyRate, 1875);
  assert.strictEqual(res.overtimeUpTo60Hours, 60);
  assert.strictEqual(res.overtimeOver60Hours, 20);
  assert.strictEqual(res.overtimeUpTo60Pay, 140625);
  assert.strictEqual(res.overtimeOver60Pay, 56250);
  assert.strictEqual(res.totalOvertimePay, 196875);
});

test('04. 検算4：月給250,000円・160時間・法定休日8時間うち深夜2時間 → 基礎時給1,562.5円・休日16,875円・深夜781円・合計17,656円', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 250000,
    avgMonthlyHours: 160,
    holidayHours: 8,
    holidayNightHours: 2
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.hourlyRate, 1562.5);
  assert.strictEqual(res.holidayPay, 16875);
  assert.strictEqual(res.holidayNightExtraPay, 781);
  assert.strictEqual(res.totalOvertimePay, 17656);
  assert.strictEqual(res.totalWorkedOvertimeHours, 8);
});

// ============================================================
// 2. 割増区分・境界値・複合計算の検証
// ============================================================

test('05. 時間外ちょうど60時間は全額×1.25、60時間超分は0円', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 320000,
    avgMonthlyHours: 160,
    overtimeHours: 60
  });
  assert.strictEqual(res.hourlyRate, 2000);
  assert.strictEqual(res.overtimeUpTo60Hours, 60);
  assert.strictEqual(res.overtimeOver60Hours, 0);
  assert.strictEqual(res.overtimeUpTo60Pay, 150000);
  assert.strictEqual(res.overtimeOver60Pay, 0);
  assert.strictEqual(res.totalOvertimePay, 150000);
});

test('06. 時間外60.5時間（0.5時間刻み境界）で0.5時間分のみ×1.50が適用される', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 320000,
    avgMonthlyHours: 160,
    overtimeHours: 60.5
  });
  assert.strictEqual(res.overtimeUpTo60Hours, 60);
  assert.strictEqual(res.overtimeOver60Hours, 0.5);
  assert.strictEqual(res.overtimeUpTo60Pay, 150000);
  assert.strictEqual(res.overtimeOver60Pay, 1500);
  assert.strictEqual(res.totalOvertimePay, 151500);
});

test('07. 60時間超の時間外に深夜10時間が含まれる場合、+0.25上乗せで実質1.75倍相当になる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 320000,
    avgMonthlyHours: 160,
    overtimeHours: 70,
    overtimeNightHours: 10
  });
  // 基礎時給2000: 60h*1.25=150,000 + 10h*1.5=30,000 + 10h*0.25=5,000 = 185,000
  assert.strictEqual(res.overtimeUpTo60Pay, 150000);
  assert.strictEqual(res.overtimeOver60Pay, 30000);
  assert.strictEqual(res.overtimeNightExtraPay, 5000);
  assert.strictEqual(res.totalOvertimePay, 185000);
});

test('08. 法定内残業は×1.00で計算される（0.5時間刻み含む）', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    statutoryWithinHours: 7.5
  });
  // 1875 * 1.0 * 7.5 = 14062.5 -> 14063
  assert.strictEqual(res.statutoryWithinPay, 14063);
  assert.strictEqual(res.totalOvertimePay, 14063);
});

test('09. 全区分（時間外70h・うち深夜5h・法定休日8h・うち深夜2h・法定内4h）を同時に合算できる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 320000,
    avgMonthlyHours: 160,
    overtimeHours: 70,
    overtimeNightHours: 5,
    holidayHours: 8,
    holidayNightHours: 2,
    statutoryWithinHours: 4
  });
  // 時給2000:
  // 60*1.25=150000, 10*1.5=30000, 5*0.25=2500, 8*1.35=21600, 2*0.25=1000, 4*1.0=8000 -> 213100
  assert.strictEqual(res.overtimeUpTo60Pay, 150000);
  assert.strictEqual(res.overtimeOver60Pay, 30000);
  assert.strictEqual(res.overtimeNightExtraPay, 2500);
  assert.strictEqual(res.holidayPay, 21600);
  assert.strictEqual(res.holidayNightExtraPay, 1000);
  assert.strictEqual(res.statutoryWithinPay, 8000);
  assert.strictEqual(res.totalOvertimePay, 213100);
  // 対象時間は深夜を二重計上せず 70 + 8 + 4 = 82時間
  assert.strictEqual(res.totalWorkedOvertimeHours, 82);
});

test('10. 平均所定労働時間が小数の場合（年休120日・8h ≒ 163.3時間）でも正確に算出される', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 163.3,
    overtimeHours: 20
  });
  assert.strictEqual(res.valid, true);
  // 300000 / 163.3 * 1.25 * 20 = 45927.740355... -> 45928
  assert.strictEqual(res.overtimeUpTo60Pay, 45928);
  assert.strictEqual(res.totalOvertimePay, 45928);
});

test('11. 深夜時間が親時間とちょうど等しい場合（全時間深夜）は正常に計算される', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 320000,
    avgMonthlyHours: 160,
    overtimeHours: 10,
    overtimeNightHours: 10,
    holidayHours: 6,
    holidayNightHours: 6
  });
  assert.strictEqual(res.valid, true);
  // ot: 2000*1.25*10=25000 + night 2000*0.25*10=5000 (計30000 = 1.5倍)
  // hol: 2000*1.35*6=16200 + night 2000*0.25*6=3000 (計19200 = 1.6倍)
  assert.strictEqual(res.totalOvertimePay, 49200);
});

test('12. 残業時間がすべて0時間の場合は0円を返す', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 0,
    overtimeNightHours: 0,
    holidayHours: 0,
    holidayNightHours: 0,
    statutoryWithinHours: 0
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.totalOvertimePay, 0);
  assert.strictEqual(res.totalWorkedOvertimeHours, 0);
});

test('13. 算定基礎月給0円はエラーにせず0円として安全に算出される', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 0,
    avgMonthlyHours: 160,
    overtimeHours: 10
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.hourlyRate, 0);
  assert.strictEqual(res.totalOvertimePay, 0);
});

// ============================================================
// 3. 固定残業代（任意）差額の検証
// ============================================================

test('14. 固定残業代が未入力（空文字）のとき fixedOvertime は null', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 20,
    fixedOvertimePay: ''
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.fixedOvertime, null);
});

test('15. 固定残業代を超過した場合（合計46,875円 vs 固定40,000円 → +6,875円・exceeded）', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 20,
    fixedOvertimePay: 40000
  });
  assert.strictEqual(res.fixedOvertime.amount, 40000);
  assert.strictEqual(res.fixedOvertime.diff, 6875);
  assert.strictEqual(res.fixedOvertime.status, 'exceeded');
});

test('16. 固定残業代の範囲内の場合（合計46,875円 vs 固定60,000円 → -13,125円・within）', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 20,
    fixedOvertimePay: 60000
  });
  assert.strictEqual(res.fixedOvertime.diff, -13125);
  assert.strictEqual(res.fixedOvertime.status, 'within');
});

test('17. 固定残業代と同額の場合（合計46,875円 vs 固定46,875円 → 0円・exact）', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 20,
    fixedOvertimePay: 46875
  });
  assert.strictEqual(res.fixedOvertime.diff, 0);
  assert.strictEqual(res.fixedOvertime.status, 'exact');
});

test('18. 固定残業代に0円を明示入力した場合は差額が算出される', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 20,
    fixedOvertimePay: '0'
  });
  assert.ok(res.fixedOvertime !== null);
  assert.strictEqual(res.fixedOvertime.amount, 0);
  assert.strictEqual(res.fixedOvertime.diff, 46875);
  assert.strictEqual(res.fixedOvertime.status, 'exceeded');
});

// ============================================================
// 4. 全角数字・カンマ入力の正規化検証
// ============================================================

test('19. 全角数字・カンマ付き入力（「３００，０００」「１６０」「２０．５」）を正規化して計算できる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: '３００，０００',
    avgMonthlyHours: '１６０',
    overtimeHours: '２０．５',
    fixedOvertimePay: '４０，０００'
  });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.input.baseMonthlySalary, 300000);
  assert.strictEqual(res.input.avgMonthlyHours, 160);
  assert.strictEqual(res.input.overtimeHours, 20.5);
  // 1875 * 1.25 * 20.5 = 48046.875 -> 48047
  assert.strictEqual(res.totalOvertimePay, 48047);
  assert.strictEqual(res.fixedOvertime.diff, 8047);
});

// ============================================================
// 5. 入力検証（負数・深夜超過・所定時間0以下・異常値で結果null）
// ============================================================

test('20. 算定基礎月給が負数のときエラーとなり結果が null になる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: -100000,
    avgMonthlyHours: 160,
    overtimeHours: 20
  });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.hasError, true);
  assert.strictEqual(res.result, null);
  assert.strictEqual(res.errors[0].code, 'SALARY_NEGATIVE');
  assert.ok(res.errorMap.baseMonthlySalary);
});

test('21. 平均所定労働時間が0のとき AVG_HOURS_NON_POSITIVE エラーとなる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 0,
    overtimeHours: 20
  });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.result, null);
  assert.strictEqual(res.errors[0].code, 'AVG_HOURS_NON_POSITIVE');
});

test('22. 平均所定労働時間が負数（-160）のとき AVG_HOURS_NON_POSITIVE エラーとなる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: -160,
    overtimeHours: 20
  });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.result, null);
  assert.strictEqual(res.errors[0].code, 'AVG_HOURS_NON_POSITIVE');
});

test('23. 各残業時間・固定残業代に負数を入れた場合はすべてエラーとなる', () => {
  const fields = [
    'overtimeHours',
    'overtimeNightHours',
    'holidayHours',
    'holidayNightHours',
    'statutoryWithinHours',
    'fixedOvertimePay'
  ];
  for (const field of fields) {
    const payload = { baseMonthlySalary: 300000, avgMonthlyHours: 160, [field]: -1 };
    const res = engine.calculateZangyoudai(payload);
    assert.strictEqual(res.valid, false, `${field}=-1 がエラーになること`);
    assert.strictEqual(res.result, null);
    assert.ok(res.errorMap[field], `${field} のエラーメッセージが存在すること`);
  }
});

test('24. 時間外の深夜時間が法定時間外労働時間を超えるとき OVERTIME_NIGHT_EXCEEDS_PARENT エラーとなる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 10,
    overtimeNightHours: 10.5
  });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.result, null);
  assert.strictEqual(res.errors[0].code, 'OVERTIME_NIGHT_EXCEEDS_PARENT');
  assert.ok(res.errorMap.overtimeNightHours);
});

test('25. 法定休日の深夜時間が法定休日労働時間を超えるとき HOLIDAY_NIGHT_EXCEEDS_PARENT エラーとなる', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    holidayHours: 4,
    holidayNightHours: 5
  });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.result, null);
  assert.strictEqual(res.errors[0].code, 'HOLIDAY_NIGHT_EXCEEDS_PARENT');
  assert.ok(res.errorMap.holidayNightHours);
});

test('26. 必須欄（月給・平均所定労働時間）が空・文字列・NaN・Infinity のときエラーとなる', () => {
  for (const bad of ['', 'abc', NaN, Infinity, null, undefined]) {
    const r1 = engine.calculateZangyoudai({ baseMonthlySalary: bad, avgMonthlyHours: 160 });
    assert.strictEqual(r1.valid, false, `salary=${String(bad)} でエラーになること`);
    assert.strictEqual(r1.result, null);

    const r2 = engine.calculateZangyoudai({ baseMonthlySalary: 300000, avgMonthlyHours: bad });
    assert.strictEqual(r2.valid, false, `avgHours=${String(bad)} でエラーになること`);
    assert.strictEqual(r2.result, null);
  }
});

test('27. 月の上限時間（744時間）超過および入力オブジェクト自体が null/undefined のとき例外を投げずエラーとなる', () => {
  const overH = engine.calculateZangyoudai({ baseMonthlySalary: 300000, avgMonthlyHours: 160, overtimeHours: 745 });
  assert.strictEqual(overH.valid, false);
  assert.strictEqual(overH.errors[0].code, 'HOURS_TOO_HIGH');

  const rNull = engine.calculateZangyoudai(null);
  const rUndef = engine.calculateZangyoudai(undefined);
  assert.strictEqual(rNull.valid, false);
  assert.strictEqual(rUndef.valid, false);
});

// ============================================================
// 6. 月給別早見表・コピペ用テキスト・除外手当7種の検証
// ============================================================

test('28. 月給別早見表が20万〜50万（7行）・160時間・10/20/30/45/60/80時間（6列）を正確に生成する', () => {
  const table = engine.buildQuickReferenceTable();
  assert.strictEqual(table.avgMonthlyHours, 160);
  assert.deepStrictEqual(Array.from(table.hourColumns), [10, 20, 30, 45, 60, 80]);
  assert.strictEqual(table.rows.length, 7);
  assert.strictEqual(table.rows[0].salary, 200000);
  assert.strictEqual(table.rows[6].salary, 500000);

  // 30万円の行を検算1・検算3と照合
  const row30 = table.rows.find((r) => r.salary === 300000);
  assert.strictEqual(row30.hourlyRate, 1875);
  assert.strictEqual(row30.cells.find((c) => c.hours === 10).amount, 23438);
  assert.strictEqual(row30.cells.find((c) => c.hours === 20).amount, 46875);
  assert.strictEqual(row30.cells.find((c) => c.hours === 30).amount, 70313);
  assert.strictEqual(row30.cells.find((c) => c.hours === 45).amount, 105469);
  assert.strictEqual(row30.cells.find((c) => c.hours === 60).amount, 140625);
  assert.strictEqual(row30.cells.find((c) => c.hours === 80).amount, 196875);
});

test('29. formatHourlyRate が整数（1,875円）と小数（1,562.5円）を正しく整形する', () => {
  assert.strictEqual(engine.formatHourlyRate(1875), '1,875円');
  assert.strictEqual(engine.formatHourlyRate(1562.5), '1,562.5円');
  assert.strictEqual(engine.formatHourlyRate(300000 / 163.3), '1,837.11円');
});

test('30. formatCopyText が合計・基礎時給・固定残業代差額・注記を含むテキストを生成し、エラー時は空文字を返す', () => {
  const res = engine.calculateZangyoudai({
    baseMonthlySalary: 300000,
    avgMonthlyHours: 160,
    overtimeHours: 80,
    fixedOvertimePay: 100000
  });
  const text = engine.formatCopyText(res);
  assert.ok(text.includes('300,000円'));
  assert.ok(text.includes('1,875円'));
  assert.ok(text.includes('196,875円'));
  assert.ok(text.includes('固定残業代：100,000円'));
  assert.ok(text.includes('+96,875円'));
  assert.ok(text.includes('労働基準法第37条'));
  assert.strictEqual(engine.formatCopyText({ valid: false }), '');
});

test('31. 除外できる手当7種が法定7項目すべて揃っている', () => {
  assert.strictEqual(engine.EXCLUDABLE_ALLOWANCES.length, 7);
  const joined = engine.EXCLUDABLE_ALLOWANCES.map((a) => a.name).join(' ');
  const required = [
    '家族手当',
    '通勤手当',
    '別居手当',
    '子女教育手当',
    '住宅手当',
    '臨時に支払われた賃金',
    '1か月を超える期間ごとに支払われる賃金'
  ];
  for (const name of required) {
    assert.ok(joined.includes(name), `除外手当が不足: ${name}`);
  }
});

// ============================================================
// 7. index.html 静的仕様・DESIGN.md・セキュリティ契約チェック
// ============================================================

test('32. index.html に必須 OGP meta・title・meta description が設定されている', () => {
  assert.ok(/<title>.*残業代 いくら？チェッカー.*<\/title>/.test(htmlContent));
  assert.ok(/<meta\s+name="description"\s+content="[^"]+">/.test(htmlContent));
  assert.ok(/<meta\s+property="og:title"\s+content="[^"]+">/.test(htmlContent));
  assert.ok(/<meta\s+property="og:description"\s+content="[^"]+">/.test(htmlContent));
  assert.ok(/<meta\s+property="og:type"\s+content="website">/.test(htmlContent));
  assert.ok(htmlContent.includes('https://fairblue.github.io/tools/zangyoudai-checker/og.png'));
});

test('33. index.html に除外手当の実態判断・免責項目・Fake Door 文言と mailto が含まれている', () => {
  const mustInclude = [
    '名称',
    '実態',
    '参考値',
    '就業規則',
    '雇用契約',
    '管理監督者',
    '変形労働時間制',
    'フレックスタイム制',
    '裁量労働制',
    '歩合給',
    '労働基準監督署',
    '法律助言',
    '残業代チェックシート',
    '買い切り500円',
    '料金は発生しません',
    'mailto:velvet-orbit-317@muse.ai',
    '2027-01-02'
  ];
  for (const word of mustInclude) {
    assert.ok(htmlContent.includes(word), `必須文言が不足: ${word}`);
  }
});

test('34. DESIGN.md 固定6トークン保持・禁止CSS(shadow/gradient)ゼロ・:root外への生hex散在なし', () => {
  const requiredTokens = [
    '--bg: #F5F5F7;',
    '--paper: #FFFFFF;',
    '--ink: #1D1D1F;',
    '--sub: #6E6E73;',
    '--line: #D2D2D7;',
    '--accent: #0066CC;'
  ];
  for (const token of requiredTokens) {
    assert.ok(htmlContent.includes(token), `固定トークン欠落: ${token}`);
  }
  const styleMatch = htmlContent.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, '<style> が存在すること');
  const css = styleMatch[1];
  assert.strictEqual(
    /box-shadow|text-shadow|drop-shadow|linear-gradient|radial-gradient|conic-gradient/i.test(css),
    false,
    '禁止CSSプロパティ（shadow/gradient）が検出されました'
  );
  const cssWithoutRoot = css.replace(/:root\s*\{[\s\S]*?\}/, '');
  assert.strictEqual(/#[0-9a-f]{3,8}\b/i.test(cssWithoutRoot), false, ':root 外に生 hex が直書きされています');
  assert.ok(css.includes('prefers-reduced-motion: reduce'));
  assert.ok(css.includes('tabular-nums'));
  assert.ok(css.includes('white-space: nowrap'));
});

test('35. innerHTML不使用・外部通信（fetch/XHR/外部asset）ゼロ・localStorage保存のみ', () => {
  assert.strictEqual(/\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write/i.test(htmlContent), false, 'innerHTML系APIは使用禁止');
  assert.strictEqual(/<script[^>]+src=/i.test(htmlContent), false, '外部script禁止');
  assert.strictEqual(/<link[^>]+rel=["']stylesheet["']/i.test(htmlContent), false, '外部stylesheet禁止');
  assert.strictEqual(/<img[^>]+src=["']https?:/i.test(htmlContent), false, '外部img禁止');
  assert.strictEqual(/\bfetch\s*\(|XMLHttpRequest|navigator\.sendBeacon/i.test(htmlContent), false, '外部通信API禁止');
  assert.ok(htmlContent.includes('localStorage'), 'localStorage保存が実装されていること');
});

test('36. アクセシビリティ属性（aria-invalid・role="alert"・aria-describedby・44pxタップ床）が揃っている', () => {
  assert.ok(htmlContent.includes('aria-invalid="false"'));
  assert.ok(htmlContent.includes("setAttribute('aria-invalid', 'true')"));
  assert.ok(htmlContent.includes('role="alert"'));
  assert.ok(htmlContent.includes('aria-describedby='));
  assert.ok(htmlContent.includes('min-height: 44px'));
  assert.ok(htmlContent.includes('clearResultsForError'));
});

test('37. index.html 内の全 <script> ブロックが構文エラーなくパースできる', () => {
  const scriptRegex = /<script[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  let count = 0;
  while ((match = scriptRegex.exec(htmlContent)) !== null) {
    count++;
    new vm.Script(match[1], { filename: `index.html#script-${count}` });
  }
  assert.ok(count >= 2, `スクリプトブロック数が不足: ${count}`);
});

// ============================================================
// 実行ランナー
// ============================================================

let passed = 0;
let failed = 0;

for (const t of tests) {
  try {
    t.fn();
    console.log(`PASS  ${t.name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL  ${t.name}`);
    console.error(`      ${err.message}`);
    failed++;
  }
}

console.log(`\n結果: ${passed}/${tests.length} PASS (${failed} FAIL)`);
if (failed > 0) {
  process.exit(1);
}
