'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

// index.html から計算ロジック (<script id="tedori-engine">) を直接抽出して読み込む
const htmlPath = path.join(__dirname, 'index.html');
const htmlContent = fs.readFileSync(htmlPath, 'utf8');

function loadEngineFromHtml(html) {
  const match = html.match(/<script\s+id=["']tedori-engine["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    throw new Error('index.html 内に <script id="tedori-engine"> が見つかりません');
  }
  const scriptCode = match[1];
  const sandbox = {
    module: { exports: {} },
    exports: {},
    globalThis: {}
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(scriptCode, sandbox, { filename: 'index.html#tedori-engine' });
  return sandbox.module.exports;
}

const engine = loadEngineFromHtml(htmlContent);

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// --- 1. 代表年収の正常系レンジ検証 ---
test('01. 年収400万円・40歳未満・扶養0人で手取りが310万〜325万円の範囲に収まる', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 400, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.hasError, false);
  assert.ok(res.annualTakeHome >= 3100000 && res.annualTakeHome <= 3250000, `想定範囲外: ${res.annualTakeHome}`);
});

test('02. 年収600万円・40歳未満・扶養0人で手取りが460万〜480万円の範囲に収まる', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 600, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, true);
  assert.ok(res.annualTakeHome >= 4600000 && res.annualTakeHome <= 4800000, `想定範囲外: ${res.annualTakeHome}`);
});

test('03. 年収400万円・40歳未満・扶養0人の社会保険料内訳が近似料率と一致する', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 400, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.socialInsurance.health, 200000);
  assert.strictEqual(res.socialInsurance.pension, 366000);
  assert.strictEqual(res.socialInsurance.employment, 24000);
  assert.strictEqual(res.socialInsurance.nursing, 0);
  assert.strictEqual(res.socialInsurance.total, 590000);
});

test('04. 年収400万円の給与所得控除・2027年分基礎控除・課税所得・所得税・住民税が検算値と一致する', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 400, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.salaryDeduction, 1240000);
  assert.strictEqual(res.salaryIncome, 2760000);
  // 2027年分（令和9年分）：合計所得132万円超のため基礎控除58万円
  assert.strictEqual(res.deductions.basic, 580000);
  assert.strictEqual(res.taxableIncome, 1590000);
  // 1,590,000 * 5% = 79,500 -> * 1.021 = 81,169.5 -> 100円未満切捨て 81,100
  assert.strictEqual(res.incomeTax, 81100);
  // 1,590,000 * 10% + 5,000 = 164,000
  assert.strictEqual(res.residentTax, 164000);
  assert.strictEqual(res.annualTakeHome, 3164900);
});

test('05. 月手取り（12分割）と月手取り（16分割）が年手取りから正しく算出される', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 400, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.monthly12, Math.round(res.annualTakeHome / 12));
  assert.strictEqual(res.monthly16, Math.round(res.annualTakeHome / 16));
  assert.ok(res.monthly12 > res.monthly16, '12分割は16分割より大きいこと');
});

test('06. 手取り率と内訳バー比率の合計が100%に一致する', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 500, ageGroup: 'under40', dependents: 0 });
  const sumExact =
    res.ratios.exact.takeHome +
    res.ratios.exact.socialInsurance +
    res.ratios.exact.incomeTax +
    res.ratios.exact.residentTax;
  assert.ok(Math.abs(sumExact - 100) < 0.001, `構成比合計が100%でない: ${sumExact}`);
});

// --- 2. 年齢区分・介護保険の検証 ---
test('07. 40〜64歳は40歳未満より介護保険料（0.8%）分だけ社会保険料が増える', () => {
  const u40 = engine.calculateTedori({ annualIncomeMan: 500, ageGroup: 'under40', dependents: 0 });
  const a40 = engine.calculateTedori({ annualIncomeMan: 500, ageGroup: 'age40to64', dependents: 0 });
  assert.strictEqual(u40.socialInsurance.nursing, 0);
  assert.strictEqual(a40.socialInsurance.nursing, 40000);
  assert.strictEqual(a40.socialInsurance.total - u40.socialInsurance.total, 40000);
  assert.ok(a40.annualTakeHome < u40.annualTakeHome, '介護保険加算により手取りが減ること');
});

test('08. 65歳以上も40歳未満より介護保険近似（0.8%）分だけ社会保険料が増える', () => {
  const u40 = engine.calculateTedori({ annualIncomeMan: 500, ageGroup: 'under40', dependents: 0 });
  const a65 = engine.calculateTedori({ annualIncomeMan: 500, ageGroup: 'age65plus', dependents: 0 });
  assert.strictEqual(a65.socialInsurance.nursing, 40000);
  assert.ok(a65.socialInsurance.total > u40.socialInsurance.total);
  assert.strictEqual(a65.ageLabel, '65歳以上');
});

test('09. 介護保険料の増加により社会保険料控除が増え、課税所得と税額がわずかに減る', () => {
  const u40 = engine.calculateTedori({ annualIncomeMan: 600, ageGroup: 'under40', dependents: 0 });
  const a40 = engine.calculateTedori({ annualIncomeMan: 600, ageGroup: 'age40to64', dependents: 0 });
  assert.ok(a40.taxableIncome < u40.taxableIncome);
  assert.ok(a40.incomeTax + a40.residentTax < u40.incomeTax + u40.residentTax);
});

// --- 3. 扶養控除の検証 ---
test('10. 扶養人数が0人→1人で所得税・住民税が減り、手取りが増える', () => {
  const dep0 = engine.calculateTedori({ annualIncomeMan: 500, ageGroup: 'under40', dependents: 0 });
  const dep1 = engine.calculateTedori({ annualIncomeMan: 500, ageGroup: 'under40', dependents: 1 });
  assert.strictEqual(dep1.deductions.dependent, 380000);
  assert.ok(dep1.incomeTax < dep0.incomeTax, '扶養1人で所得税が減ること');
  assert.ok(dep1.residentTax < dep0.residentTax, '扶養1人で住民税が減ること');
  assert.ok(dep1.annualTakeHome > dep0.annualTakeHome, '扶養1人で手取りが増えること');
});

test('11. 扶養人数が1人→3人でさらに税額が減り、社会保険料は変わらない', () => {
  const dep1 = engine.calculateTedori({ annualIncomeMan: 700, ageGroup: 'age40to64', dependents: 1 });
  const dep3 = engine.calculateTedori({ annualIncomeMan: 700, ageGroup: 'age40to64', dependents: 3 });
  assert.strictEqual(dep3.socialInsurance.total, dep1.socialInsurance.total, '扶養人数で社保は変わらないこと');
  assert.strictEqual(dep3.deductions.dependent, 1140000);
  assert.ok(dep3.incomeTax < dep1.incomeTax);
  assert.ok(dep3.residentTax < dep1.residentTax);
  assert.ok(dep3.annualTakeHome > dep1.annualTakeHome);
});

// --- 4. 給与所得控除・2027年分基礎控除・累進税率の境界帯テスト ---
test('12. 低年収100万円では給与所得控除65万円・基礎控除95万円で課税所得0円・税額0円近似になる', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 100, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.salaryDeduction, 650000);
  assert.strictEqual(res.salaryIncome, 350000);
  assert.strictEqual(res.deductions.basic, 950000);
  assert.strictEqual(res.taxableIncome, 0);
  assert.strictEqual(res.incomeTax, 0);
  assert.strictEqual(res.residentTax, 0);
  assert.strictEqual(res.annualTakeHome, 1000000 - res.socialInsurance.total);
});

test('13. 給与所得控除テーブル（最低保障65万円近似）の各区分（170万 / 190万 / 300万 / 500万 / 750万 / 1000万）が正確に適用される', () => {
  assert.strictEqual(engine.calcSalaryDeduction(500000).amount, 500000);   // 65万未満は年収上限
  assert.strictEqual(engine.calcSalaryDeduction(1700000).amount, 650000);  // 190万以下：最低保障65万
  assert.strictEqual(engine.calcSalaryDeduction(1900000).amount, 650000);  // 境界190万：65万
  assert.strictEqual(engine.calcSalaryDeduction(3000000).amount, 980000);  // 300万*30% + 8万
  assert.strictEqual(engine.calcSalaryDeduction(5000000).amount, 1440000); // 500万*20% + 44万
  assert.strictEqual(engine.calcSalaryDeduction(7500000).amount, 1850000); // 750万*10% + 110万
  assert.strictEqual(engine.calcSalaryDeduction(10000000).amount, 1950000);// 上限195万
});

test('13b. 2027年分（令和9年分）基礎控除の132万円境界（年収200万円=95万円 / 年収201万円=58万円）が正確に適用される', () => {
  assert.strictEqual(engine.calcBasicDeduction(1320000).amount, 950000);
  assert.strictEqual(engine.calcBasicDeduction(1320001).amount, 580000);

  // 年収160万円：給与所得控除65万→給与所得95万→基礎控除95万で課税所得0円
  const r160 = engine.calculateTedori({ annualIncomeMan: 160, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(r160.salaryDeduction, 650000);
  assert.strictEqual(r160.salaryIncome, 950000);
  assert.strictEqual(r160.deductions.basic, 950000);
  assert.strictEqual(r160.taxableIncome, 0);
  assert.strictEqual(r160.incomeTax, 0);

  // 年収200万円：給与所得控除68万→給与所得132万円ちょうど→基礎控除95万円
  const r200 = engine.calculateTedori({ annualIncomeMan: 200, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(r200.salaryDeduction, 680000);
  assert.strictEqual(r200.salaryIncome, 1320000);
  assert.strictEqual(r200.deductions.basic, 950000);
  assert.strictEqual(r200.taxableIncome, 75000);

  // 年収201万円：給与所得132万7,000円（132万円超）→基礎控除58万円
  const r201 = engine.calculateTedori({ annualIncomeMan: 201, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(r201.salaryIncome, 1327000);
  assert.strictEqual(r201.deductions.basic, 580000);
});

test('14. 年収1,000万円（課税所得600万円台）で所得税率20%帯が適用される', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 1000, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.salaryDeduction, 1950000);
  assert.strictEqual(res.incomeTaxDetail.rate, 0.20);
  assert.ok(res.annualTakeHome > 6800000 && res.annualTakeHome < 7600000, `想定範囲外: ${res.annualTakeHome}`);
});

test('15. 高年収5,000万円で最高税率45%帯（課税所得4,000万円超）に到達する', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 5000, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.incomeTaxDetail.rate, 0.45);
  assert.ok(res.takeHomeRate < 55, '高年収帯で累進課税により手取り率が下がること');
});

test('16. 年収が増えると年手取りも単調増加し、手取り率は高所得ほど低下する', () => {
  const r300 = engine.calculateTedori({ annualIncomeMan: 300, ageGroup: 'under40', dependents: 0 });
  const r600 = engine.calculateTedori({ annualIncomeMan: 600, ageGroup: 'under40', dependents: 0 });
  const r1200 = engine.calculateTedori({ annualIncomeMan: 1200, ageGroup: 'under40', dependents: 0 });
  assert.ok(r300.annualTakeHome < r600.annualTakeHome && r600.annualTakeHome < r1200.annualTakeHome);
  assert.ok(r300.takeHomeRate > r600.takeHomeRate && r600.takeHomeRate > r1200.takeHomeRate);
});

test('17. 小数年収（例：450.5万円）および全角数字入力（例：「４００」）を正常に正規化して計算できる', () => {
  const dec = engine.calculateTedori({ annualIncomeMan: '450.5', ageGroup: 'under40', dependents: '0' });
  assert.strictEqual(dec.valid, true);
  assert.strictEqual(dec.grossYen, 4505000);

  const fw = engine.calculateTedori({ annualIncomeMan: '４００', ageGroup: 'under40', dependents: '１' });
  assert.strictEqual(fw.valid, true);
  assert.strictEqual(fw.grossYen, 4000000);
  assert.strictEqual(fw.input.dependents, 1);
});

// --- 5. 0や異常入力のエラーフラグ検証 ---
test('18. 年収0でエラーフラグ(valid: false, hasError: true)と INCOME_TOO_LOW を返す', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 0, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.hasError, true);
  assert.strictEqual(res.errors[0].code, 'INCOME_TOO_LOW');
  assert.ok(res.errorMap.annualIncomeMan.length > 0);
});

test('19. 年収マイナス値（-300）でエラーフラグを返す', () => {
  const res = engine.calculateTedori({ annualIncomeMan: -300, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.hasError, true);
  assert.strictEqual(res.errors[0].code, 'INCOME_TOO_LOW');
});

test('20. 年収が空文字・文字列・NaN・Infinity でエラーフラグを返す', () => {
  for (const bad of ['', 'abc', NaN, Infinity, null, undefined]) {
    const res = engine.calculateTedori({ annualIncomeMan: bad, ageGroup: 'under40', dependents: 0 });
    assert.strictEqual(res.valid, false, `bad=${String(bad)} で valid=false になるべき`);
    assert.strictEqual(res.hasError, true);
    assert.ok(res.errorMap.annualIncomeMan, `bad=${String(bad)} のエラーメッセージが存在すること`);
  }
});

test('21. 年収上限（10,000万円）超えで INCOME_TOO_HIGH エラーを返す', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 10001, ageGroup: 'under40', dependents: 0 });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.hasError, true);
  assert.strictEqual(res.errors[0].code, 'INCOME_TOO_HIGH');
});

test('22. 扶養人数が負数・小数・上限超え・空文字でエラーフラグを返す', () => {
  const cases = [
    { val: -1, code: 'DEPENDENTS_INVALID' },
    { val: 1.5, code: 'DEPENDENTS_INVALID' },
    { val: 'abc', code: 'DEPENDENTS_INVALID' },
    { val: 21, code: 'DEPENDENTS_TOO_HIGH' },
    { val: '', code: 'DEPENDENTS_REQUIRED' }
  ];
  for (const c of cases) {
    const res = engine.calculateTedori({ annualIncomeMan: 400, ageGroup: 'under40', dependents: c.val });
    assert.strictEqual(res.valid, false, `dependents=${c.val}`);
    assert.strictEqual(res.hasError, true);
    assert.strictEqual(res.errors[0].code, c.code);
  }
});

test('23. 未知の年齢区分で AGE_INVALID エラーを返す', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 400, ageGroup: 'unknown99', dependents: 0 });
  assert.strictEqual(res.valid, false);
  assert.strictEqual(res.hasError, true);
  assert.strictEqual(res.errors[0].code, 'AGE_INVALID');
});

test('24. 入力オブジェクト自体が null / undefined のとき例外を投げずエラーフラグを返す', () => {
  const r1 = engine.calculateTedori(null);
  const r2 = engine.calculateTedori(undefined);
  assert.strictEqual(r1.valid, false);
  assert.strictEqual(r1.hasError, true);
  assert.strictEqual(r2.valid, false);
  assert.strictEqual(r2.hasError, true);
});

// --- 6. コピペ用テキスト・HTML静的仕様契約チェック ---
test('25. formatCopyText が2027年分基準の年手取り・12分割・16分割・近似注記を含むテキストを生成する', () => {
  const res = engine.calculateTedori({ annualIncomeMan: 400, ageGroup: 'under40', dependents: 0 });
  const text = engine.formatCopyText(res);
  assert.ok(text.includes('400万円'));
  assert.ok(text.includes('3,164,900円'));
  assert.ok(text.includes('2027年分'));
  assert.ok(text.includes('12分割'));
  assert.ok(text.includes('16分割'));
  assert.ok(text.includes('近似'));
  assert.strictEqual(engine.formatCopyText({ valid: false }), '');
});

test('26. index.html に必須 OGP meta・title・meta description・Fake Door・免責文言・2027年分税制明記・視覚修正が含まれる', () => {
  assert.ok(/<title>.*年収 手取り いくら？チェッカー.*<\/title>/.test(htmlContent));
  assert.ok(/<meta\s+name="description"\s+content="[^"]+">/.test(htmlContent));
  assert.ok(/<meta\s+property="og:title"\s+content="[^"]+">/.test(htmlContent));
  assert.ok(/<meta\s+property="og:description"\s+content="[^"]+">/.test(htmlContent));
  assert.ok(/<meta\s+property="og:type"\s+content="website">/.test(htmlContent));
  assert.ok(htmlContent.includes('https://fairblue.github.io/tools/tedori-checker/og.png'));
  assert.ok(htmlContent.includes('mailto:velvet-orbit-317@muse.ai'));
  assert.ok(htmlContent.includes('買い切り500円'));
  assert.ok(htmlContent.includes('料金は発生しません'));
  assert.ok(htmlContent.includes('給与明細'));
  assert.ok(htmlContent.includes('源泉徴収票'));
  assert.ok(htmlContent.includes('金融助言'));
  assert.ok(htmlContent.includes('2027年分（令和9年分）'));
  assert.ok(htmlContent.includes('95万円'));
  assert.ok(htmlContent.includes('58万円'));
  assert.ok(htmlContent.includes('65万円'));
  assert.ok(htmlContent.includes('field-sizing: content'));
  assert.ok(htmlContent.includes('title-chunk'));
});

test('27. index.html が DESIGN.md 固定6トークンを保持し、禁止プロパティ(shadow/gradient)を一切含まない', () => {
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
  assert.strictEqual(/box-shadow|text-shadow|drop-shadow|linear-gradient|radial-gradient|conic-gradient/i.test(css), false, '禁止CSSプロパティが検出されました');
});

test('28. index.html に外部通信（外部CSS/JS/画像リクエスト）が存在しない', () => {
  assert.strictEqual(/<script[^>]+src=/i.test(htmlContent), false, '外部script禁止');
  assert.strictEqual(/<link[^>]+rel=["']stylesheet["']/i.test(htmlContent), false, '外部stylesheet禁止');
  assert.strictEqual(/<img[^>]+src=["']https?:/i.test(htmlContent), false, '外部img禁止');
  assert.strictEqual(/fetch\s*\(|XMLHttpRequest/i.test(htmlContent), false, '外部通信API禁止');
});

// --- 実行ランナー ---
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
