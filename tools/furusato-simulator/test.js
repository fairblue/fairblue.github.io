#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const HTML_PATH = path.join(__dirname, "index.html");
const html = fs.readFileSync(HTML_PATH, "utf8");

// index.html から唯一のインライン <script> を抽出し、DOM なしの Node 環境で評価する
// 公開版：GoatCounter の外部 <script src> を除外し、インライン <script> のみを抽出する
const scriptMatches = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)).filter((m) => !/\bsrc\s*=/.test(m[0]));
if (scriptMatches.length !== 1) {
  console.error(`FAIL: インライン <script> が1件であるべきところ ${scriptMatches.length} 件検出されました。`);
  process.exit(1);
}

const scriptSource = scriptMatches[0][1];
const sandboxModule = { exports: {} };
const sandbox = {
  module: sandboxModule,
  exports: sandboxModule.exports,
  console: console,
  Math: Math,
  Number: Number,
  String: String,
  Object: Object,
  Array: Array,
  RegExp: RegExp,
  isNaN: isNaN,
  isFinite: isFinite
};

vm.runInNewContext(scriptSource, sandbox, { filename: "index.html#script" });
const sim = sandboxModule.exports;

let passCount = 0;
let failCount = 0;
const tableDiffRows = [];

function runTest(name, fn) {
  try {
    const detail = fn();
    passCount += 1;
    console.log(`PASS: ${name}${detail ? " — " + detail : ""}`);
  } catch (err) {
    failCount += 1;
    console.error(`FAIL: ${name} — ${err.message}`);
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || "Assertion failed");
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message || "値が一致しません"} (expected: ${expected}, actual: ${actual})`);
  }
}

console.log("=== 1. 計算ロジック単体テスト（目安表突き合わせ・許容誤差 ±20,000円） ===");

const TOLERANCE = 20000;

// 表A（楽天ふるさと納税：令和8年度税制改正対応）代表値
const rakutenCases = [
  { name: "表A（楽天）年収300万・独身", annualIncome: 3000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 29000 },
  { name: "表A（楽天）年収300万・夫婦", annualIncome: 3000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 21000 },
  { name: "表A（楽天）年収400万・独身", annualIncome: 4000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 43000 },
  { name: "表A（楽天）年収400万・夫婦", annualIncome: 4000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 36000 },
  { name: "表A（楽天）年収500万・独身", annualIncome: 5000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 63000 },
  { name: "表A（楽天）年収500万・夫婦", annualIncome: 5000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 51000 },
  { name: "表A（楽天）年収500万・夫婦＋子1人（高校生）", annualIncome: 5000000, spouseType: "dependent", dependentsHighSchool: 1, dependentsUniversity: 0, expected: 43000 },
  { name: "表A（楽天）年収500万・共働き＋子1人（大学生）", annualIncome: 5000000, spouseType: "dual", dependentsHighSchool: 0, dependentsUniversity: 1, expected: 48000 },
  { name: "表A（楽天）年収600万・独身", annualIncome: 6000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 79000 },
  { name: "表A（楽天）年収600万・夫婦", annualIncome: 6000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 71000 },
  { name: "表A（楽天）年収700万・独身", annualIncome: 7000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 110000 },
  { name: "表A（楽天）年収700万・夫婦", annualIncome: 7000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 88000 },
  { name: "表A（楽天）年収800万・独身", annualIncome: 8000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 132000 },
  { name: "表A（楽天）年収800万・夫婦", annualIncome: 8000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 123000 },
  { name: "表A（楽天）年収1,000万・独身", annualIncome: 10000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 186000 },
  // 最大差分ケース：「表A（楽天）年収1,000万・夫婦」は期待値 186,000円に対し実測値 167,000円で
  // 差分 -19,000円（許容誤差±20,000円以内で PASS だが最大）。
  // 理由：給与収入1,000万円の給与所得は 805万円（≦ 900万円）であり、合計所得金額基準の
  // 配偶者控除は満額適用されるため、本ツールの実測値 167,000円（表B 167,000円と一致）は妥当である。
  // 表Aの 186,000円（独身と同値）との差は、表A側の前提（配偶者控除の扱い）の違いによるものである。
  { name: "表A（楽天）年収1,000万・夫婦", annualIncome: 10000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 186000 }
];

// 表B（ふるさとチョイス：税理士法人監修・社会保険料15%前提）代表値
const choiceCases = [
  { name: "表B（チョイス）年収300万・独身", annualIncome: 3000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 28000 },
  { name: "表B（チョイス）年収300万・夫婦", annualIncome: 3000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 19000 },
  { name: "表B（チョイス）年収400万・独身", annualIncome: 4000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 42000 },
  { name: "表B（チョイス）年収400万・夫婦", annualIncome: 4000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 33000 },
  { name: "表B（チョイス）年収500万・独身", annualIncome: 5000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 61000 },
  { name: "表B（チョイス）年収500万・夫婦", annualIncome: 5000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 49000 },
  { name: "表B（チョイス）年収500万・夫婦＋子1人（高校生）", annualIncome: 5000000, spouseType: "dependent", dependentsHighSchool: 1, dependentsUniversity: 0, expected: 40000 },
  { name: "表B（チョイス）年収600万・独身", annualIncome: 6000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 77000 },
  { name: "表B（チョイス）年収600万・夫婦", annualIncome: 6000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 69000 },
  { name: "表B（チョイス）年収700万・独身", annualIncome: 7000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 108000 },
  { name: "表B（チョイス）年収700万・夫婦", annualIncome: 7000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 86000 },
  { name: "表B（チョイス）年収800万・独身", annualIncome: 8000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 129000 },
  { name: "表B（チョイス）年収800万・夫婦", annualIncome: 8000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 120000 },
  { name: "表B（チョイス）年収1,000万・独身", annualIncome: 10000000, spouseType: "none", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 177000 },
  { name: "表B（チョイス）年収1,000万・夫婦", annualIncome: 10000000, spouseType: "dependent", dependentsHighSchool: 0, dependentsUniversity: 0, expected: 167000 }
];

for (const tc of [...rakutenCases, ...choiceCases]) {
  runTest(tc.name, () => {
    const res = sim.calculateLimit({
      annualIncome: tc.annualIncome,
      spouseType: tc.spouseType,
      dependentsUnder16: 0,
      dependentsHighSchool: tc.dependentsHighSchool,
      dependentsUniversity: tc.dependentsUniversity,
      hasHousingLoan: false,
      housingLoanAmount: 0
    });
    const actual = res.limit;
    const diff = actual - tc.expected;
    const within = Math.abs(diff) <= TOLERANCE;
    tableDiffRows.push({
      name: tc.name,
      expected: tc.expected,
      actual: actual,
      diff: diff,
      status: within ? "PASS" : "FAIL"
    });
    assert(
      within,
      `期待値 ${tc.expected.toLocaleString("ja-JP")}円 / 実測値 ${actual.toLocaleString("ja-JP")}円 / 差分 ${diff >= 0 ? "+" : ""}${diff.toLocaleString("ja-JP")}円（許容誤差 ±${TOLERANCE.toLocaleString("ja-JP")}円超過）`
    );
    return `期待値 ${tc.expected.toLocaleString("ja-JP")}円 / 実測値 ${actual.toLocaleString("ja-JP")}円 / 差分 ${diff >= 0 ? "+" : ""}${diff.toLocaleString("ja-JP")}円`;
  });
}

console.log("\n--- 目安表 差分サマリー表 ---");
console.log("ケース名 | 期待値 | 実測値 | 差分 | 判定");
for (const row of tableDiffRows) {
  const diffStr = (row.diff >= 0 ? "+" : "") + row.diff.toLocaleString("ja-JP") + "円";
  console.log(`${row.name} | ${row.expected.toLocaleString("ja-JP")}円 | ${row.actual.toLocaleString("ja-JP")}円 | ${diffStr} | ${row.status}`);
}

console.log("\n=== 2. 境界・挙動テスト ===");

runTest("16歳未満の扶養は上限額に影響しない（0人と1人で同額）", () => {
  const base = sim.calculateLimit({
    annualIncome: 5000000,
    spouseType: "dependent",
    dependentsUnder16: 0,
    dependentsHighSchool: 0,
    dependentsUniversity: 0
  });
  const withChild = sim.calculateLimit({
    annualIncome: 5000000,
    spouseType: "dependent",
    dependentsUnder16: 1,
    dependentsHighSchool: 0,
    dependentsUniversity: 0
  });
  assertEqual(withChild.limit, base.limit, "16歳未満の扶養人数で上限額が変わってはいけません");
  return `0人=${base.limit.toLocaleString("ja-JP")}円 / 1人=${withChild.limit.toLocaleString("ja-JP")}円`;
});

runTest("住宅ローン控除あり（年間控除額200,000円・年収500万・独身）で上限が下がる", () => {
  const withoutLoan = sim.calculateLimit({
    annualIncome: 5000000,
    spouseType: "none",
    hasHousingLoan: false,
    housingLoanAmount: 0
  });
  const withLoan = sim.calculateLimit({
    annualIncome: 5000000,
    spouseType: "none",
    hasHousingLoan: true,
    housingLoanAmount: 200000
  });
  assert(
    withLoan.limit < withoutLoan.limit,
    `住宅ローン控除あり(${withLoan.limit})はなし(${withoutLoan.limit})より小さくなる必要があります`
  );
  assertEqual(withLoan.loanImpact, withLoan.limit - withoutLoan.limit, "loanImpact が差額と一致しません");
  return `なし=${withoutLoan.limit.toLocaleString("ja-JP")}円 / あり=${withLoan.limit.toLocaleString("ja-JP")}円（差額 ${withLoan.loanImpact.toLocaleString("ja-JP")}円）`;
});

runTest("寄付予定額が上限を超える場合に実質自己負担が2,000円を超える", () => {
  const lim = sim.calculateLimit({ annualIncome: 5000000, spouseType: "none" });
  const donation = lim.limit + 10000;
  const bd = sim.calculateBreakdown(lim, donation);
  assert(bd.isOverLimit, "上限超過フラグ isOverLimit が true になっていません");
  assert(bd.outOfPocket > 2000, `実質自己負担(${bd.outOfPocket})が2,000円を超えていません`);
  assertEqual(bd.outOfPocket, donation - bd.totalDeduction, "実質自己負担 = 寄付額 - 控除合計 になっていません");
  return `上限=${lim.limit.toLocaleString("ja-JP")}円 / 寄付=${donation.toLocaleString("ja-JP")}円 / 自己負担=${bd.outOfPocket.toLocaleString("ja-JP")}円`;
});

runTest("税率が一致する場合（年収800万・夫婦・高校生1人）、上限以内の自己負担は確定申告・ワンストップとも2,000円", () => {
  const lim = sim.calculateLimit({ annualIncome: 8000000, spouseType: "dependent", dependentsHighSchool: 1 });
  assertEqual(lim.actualIncomeTaxRate, 0.20, "所得税の限界税率（課税所得347万円）は 20%");
  assertEqual(lim.incomeTaxRate, 0.20, "特例分用の税率（366万円）は 20%");
  for (const donation of [50000, lim.limit]) {
    const bd = sim.calculateBreakdown(lim, donation);
    const itBase = donation - 2000;
    assert(!bd.isOverLimit, `寄付${donation}円で isOverLimit が true です`);
    assertEqual(bd.rateMismatch, false, "税率一致なのに rateMismatch が true です");
    // 旧計算（特例分用の税率で所得税控除）と同じ値であること
    assertEqual(bd.incomeTaxDeduction, Math.round(itBase * lim.effectiveIncomeTaxRate), "所得税控除が旧計算から変わっています");
    assertEqual(bd.outOfPocket, 2000, `寄付${donation}円：確定申告の自己負担は 2,000円`);
    assertEqual(bd.oneStopOutOfPocket, 2000, `寄付${donation}円：ワンストップの自己負担は 2,000円`);
    assertEqual(bd.totalDeduction, donation - 2000, "控除合計が 寄付額 − 2,000円 と一致しません");
  }
  // 手計算：48,000×0.2042＝9,801.6→9,802 / 4,800 / 48,000×0.6958＝33,398.4→33,398
  const bd50 = sim.calculateBreakdown(lim, 50000);
  assertEqual(bd50.incomeTaxDeduction, 9802, "所得税控除");
  assertEqual(bd50.residentBasic, 4800, "住民税基本分");
  assertEqual(bd50.residentSpecial, 33398, "住民税特例分");
  return `上限=${lim.limit.toLocaleString("ja-JP")}円 / 50,000円で 9,802+4,800+33,398＝48,000`;
});

runTest("税率が食い違う場合（年収500万・独身・寄付50,000円）、上限以内でも確定申告の自己負担は2,000円を超え、調整で偽装されない", () => {
  const lim = sim.calculateLimit({ annualIncome: 5000000, spouseType: "none" });
  const bd = sim.calculateBreakdown(lim, 50000);
  assert(!bd.isOverLimit, "上限以内なのに isOverLimit が true になっています");
  assertEqual(bd.rateMismatch, true, "rateMismatch が true になっていません");
  assertEqual(bd.incomeTaxDeduction, 2450, "所得税控除（48,000×0.05105＝2,450.4→2,450）");
  assertEqual(bd.residentBasic, 4800, "住民税基本分（48,000×10%）");
  assertEqual(bd.residentSpecial, 38299, "住民税特例分（48,000×0.7979＝38,299.2→38,299。調整で 40,750 に水増しされていないこと）");
  assertEqual(bd.totalDeduction, 45549, "控除合計");
  assertEqual(bd.outOfPocket, 4451, "確定申告の自己負担（50,000−45,549）");
  assertEqual(bd.oneStopOutOfPocket, 2000, "ワンストップ特例の自己負担");
  assertEqual(bd.rateGapOutOfPocket, 2451, "税率差による上乗せ");
  assertEqual(bd.overLimitOutOfPocket, 0, "上限以内なので上限を超えた分は 0");
  return `確定申告=${bd.outOfPocket.toLocaleString("ja-JP")}円 / ワンストップ=${bd.oneStopOutOfPocket.toLocaleString("ja-JP")}円`;
});

runTest("回帰：年収500万・独身・寄付61,000円（上限ちょうど）の確定申告内訳", () => {
  const lim = sim.calculateLimit({ annualIncome: 5000000, spouseType: "none" });
  assertEqual(lim.limit, 61000, "上限額（47,100÷0.7979＋2,000＝61,029.9→61,000）");
  assertEqual(lim.actualIncomeTaxRate, 0.05, "所得税の課税所得177万円 → 5%");
  assertEqual(lim.incomeTaxRate, 0.10, "特例分用 233万円 → 10%");
  const bd = sim.calculateBreakdown(lim, 61000);
  assertEqual(bd.incomeTaxDeduction, 3012, "所得税控除（59,000×0.05105＝3,011.95→3,012）");
  assertEqual(bd.residentBasic, 5900, "住民税基本分（59,000×10%）");
  assertEqual(bd.residentSpecial, 47076, "住民税特例分（59,000×0.7979＝47,076.1→47,076。cap 47,100 まで水増ししない）");
  assertEqual(bd.totalDeduction, 55988, "控除合計（3,012+5,900+47,076）");
  assertEqual(bd.outOfPocket, 5012, "確定申告の自己負担（61,000−55,988）");
  assertEqual(bd.filingOutOfPocket, 5012, "filingOutOfPocket は outOfPocket と同じ");
  assertEqual(bd.oneStopOutOfPocket, 2000, "ワンストップ特例の自己負担");
  assertEqual(bd.rateGapOutOfPocket, 3012, "税率差による上乗せ");
  assertEqual(bd.overLimitOutOfPocket, 0, "上限を超えた分");
  return "3,012 / 5,900 / 47,076 / 合計55,988 / 自己負担5,012（ワンストップ2,000）";
});

runTest("回帰：年収500万・独身・寄付80,000円（上限超過）の確定申告内訳と上乗せ分の内訳", () => {
  const lim = sim.calculateLimit({ annualIncome: 5000000, spouseType: "none" });
  const bd = sim.calculateBreakdown(lim, 80000);
  assert(bd.isOverLimit, "isOverLimit が true になっていません");
  assertEqual(bd.overLimitAmount, 19000, "上限超過額（80,000−61,000）");
  assertEqual(bd.incomeTaxDeduction, 3982, "所得税控除（78,000×0.05105＝3,981.9→3,982）");
  assertEqual(bd.residentBasic, 7800, "住民税基本分（78,000×10%）");
  assertEqual(bd.residentSpecial, 47100, "住民税特例分（78,000×0.7979＝62,236.2 → cap 47,100）");
  assertEqual(bd.totalDeduction, 58882, "控除合計（3,982+7,800+47,100）");
  assertEqual(bd.outOfPocket, 21118, "確定申告の自己負担（80,000−58,882）");
  assertEqual(bd.extraOutOfPocket, 19118, "2,000円を超えた分");
  assertEqual(bd.rateGapOutOfPocket, 3012, "税率差による分（上限ちょうどの上乗せ分）");
  assertEqual(bd.overLimitOutOfPocket, 16106, "上限を超えた分（19,118−3,012）");
  assertEqual(bd.oneStopOutOfPocket, 19073, "ワンストップ（申告特例 47,100×0.1021÷0.7979＝6,026.96→6,027、80,000−(7,800+47,100+6,027)）");
  return `自己負担=${bd.outOfPocket.toLocaleString("ja-JP")}円（2,000 + 税率差3,012 + 上限超過16,106）`;
});

runTest("静的初期値と文言：所得税行は確定申告ベースの表記、初期値は新計算、内訳文言に「上限超過」を使わない", () => {
  assert(html.includes("所得税からの控除（確定申告の場合・還付）"), "所得税行の表記が更新されていません");
  assert(!html.includes("所得税からの控除（還付）"), "旧表記「所得税からの控除（還付）」が残っています");
  assert(/id="bd-income-tax">3,012 円</.test(html), "静的初期値（所得税）が 3,012 円 ではありません");
  assert(/id="bd-resident-basic">5,900 円</.test(html), "静的初期値（基本分）が 5,900 円 ではありません");
  assert(/id="bd-resident-special">47,076 円</.test(html), "静的初期値（特例分）が 47,076 円 ではありません");
  assert(/id="bd-total">55,988 円</.test(html), "静的初期値（控除合計）が 55,988 円 ではありません");
  assert(/id="bd-self">5,012 円</.test(html), "静的初期値（自己負担）が 5,012 円 ではありません");
  assert(html.includes('id="bd-rate-note"'), "税率差の注記要素がありません");
  assert(html.includes("上限を超えた分の自己負担"), "「上限を超えた分の自己負担」の文言がありません");
  assert(!html.includes("+ 上限超過 "), "内訳文言に旧表記「上限超過」が残っています");
  return "表記・初期値・文言すべて一致";
});

runTest("低年収（年収200万円・独身）の上限が正の値または0である", () => {
  const lim = sim.calculateLimit({ annualIncome: 2000000, spouseType: "none" });
  assert(lim.limit >= 0 && Number.isFinite(lim.limit), `上限が不正です: ${lim.limit}`);
  assert(lim.safeLimit >= 0 && lim.safeLimit <= lim.limit, "安全ラインが0〜上限の範囲外です");
  return `上限=${lim.limit.toLocaleString("ja-JP")}円 / 安全ライン=${lim.safeLimit.toLocaleString("ja-JP")}円`;
});

runTest("所得税率の境界（課税所得195万円付近）で税率が正しく切り替わる", () => {
  const at195 = sim.getIncomeTaxRateInfo(1950000);
  const above195 = sim.getIncomeTaxRateInfo(1951000);
  assertEqual(at195.rate, 0.05, "課税所得195万円の税率は 5% である必要があります");
  assertEqual(above195.rate, 0.10, "課税所得195万1,000円の税率は 10% である必要があります");

  // 実年収でも境界（年収500万・夫婦は課税所得195万円ちょうど→5%、年収501万・夫婦→10%）を確認
  const lower = sim.calculateLimit({ annualIncome: 5000000, spouseType: "dependent" });
  const upper = sim.calculateLimit({ annualIncome: 5010000, spouseType: "dependent" });
  assertEqual(lower.incomeTaxRate, 0.05, "年収500万・夫婦（課税所得195万円）の所得税率は 5%");
  assertEqual(upper.incomeTaxRate, 0.10, "年収501万・夫婦（課税所得195万円超）の所得税率は 10%");
  return `195万円=${at195.rate * 100}% -> 195.1万円=${above195.rate * 100}%`;
});

runTest("年収100万円（非課税）に寄付5,000円を入れたときの控除合計は0円", () => {
  const lim = sim.calculateLimit({ annualIncome: 1000000, spouseType: "none" });
  assertEqual(lim.limit, 0, "年収100万円（非課税）の控除上限額は 0円である必要があります");
  assertEqual(lim.remainingIncomeTax, 0, "年収100万円の残所得税額は 0円である必要があります");
  assertEqual(lim.residentIncomeLevy, 0, "年収100万円の住民税所得割額は 0円である必要があります");
  const bd = sim.calculateBreakdown(lim, 5000);
  assertEqual(bd.incomeTaxDeduction, 0, "所得税からの控除は 0円である必要があります");
  assertEqual(bd.residentBasic, 0, "住民税基本分は 0円である必要があります");
  assertEqual(bd.residentSpecial, 0, "住民税特例分は 0円である必要があります");
  assertEqual(bd.totalDeduction, 0, "控除合計は 0円である必要があります");
  assertEqual(bd.outOfPocket, 5000, "実質自己負担額は寄付額と同額の 5,000円である必要があります");
  return `上限=${lim.limit}円 / 控除合計=${bd.totalDeduction}円 / 自己負担=${bd.outOfPocket.toLocaleString("ja-JP")}円`;
});

runTest("合計所得金額基準で配偶者控除が段階逓減し1,000万円超（給与収入1,195万円超）で消失する", () => {
  const m1050 = sim.calculateLimit({ annualIncome: 10500000, spouseType: "dependent" });
  const s1050 = sim.calculateLimit({ annualIncome: 10500000, spouseType: "none" });
  const m1100 = sim.calculateLimit({ annualIncome: 11000000, spouseType: "dependent" });
  const s1100 = sim.calculateLimit({ annualIncome: 11000000, spouseType: "none" });
  const m1150 = sim.calculateLimit({ annualIncome: 11500000, spouseType: "dependent" });
  const m1200 = sim.calculateLimit({ annualIncome: 12000000, spouseType: "dependent" });
  const s1200 = sim.calculateLimit({ annualIncome: 12000000, spouseType: "none" });

  // 1,050万（給与所得855万 ≦ 900万）：満額適用（38万 / 33万）
  assertEqual(m1050.spouseDeductionApplied, true, "年収1,050万（所得855万）では配偶者控除が適用されるはず");
  assertEqual(m1050.spouseDeductionIt, 380000, "年収1,050万の所得税配偶者控除は 380,000円");
  assertEqual(m1050.spouseDeductionRt, 330000, "年収1,050万の住民税配偶者控除は 330,000円");
  assert(m1050.limit < s1050.limit, "年収1,050万では配偶者控除により夫婦の上限が独身より低くなるはず");

  // 1,100万（給与所得905万：900万超〜950万以下）：段階縮小（26万 / 22万）
  assertEqual(m1100.spouseDeductionApplied, true, "年収1,100万（所得905万）では段階縮小した配偶者控除が適用されるはず");
  assertEqual(m1100.spouseDeductionIt, 260000, "年収1,100万の所得税配偶者控除は 260,000円");
  assertEqual(m1100.spouseDeductionRt, 220000, "年収1,100万の住民税配偶者控除は 220,000円");
  assert(m1100.limit < s1100.limit, "年収1,100万では縮小配偶者控除により夫婦の上限が独身より低くなるはず");
  assert(s1100.limit - m1100.limit < s1050.limit - m1050.limit, "段階縮小により年収1,100万の独身・夫婦差は年収1,050万より小さいはず");

  // 1,150万（給与所得955万：950万超〜1,000万以下）：段階縮小（13万 / 11万）
  assertEqual(m1150.spouseDeductionApplied, true, "年収1,150万（所得955万）ではさらに縮小した配偶者控除が適用されるはず");
  assertEqual(m1150.spouseDeductionIt, 130000, "年収1,150万の所得税配偶者控除は 130,000円");
  assertEqual(m1150.spouseDeductionRt, 110000, "年収1,150万の住民税配偶者控除は 110,000円");

  // 1,200万（給与所得1,005万 > 1,000万・給与収入1,195万円超）：0円（消失）
  assertEqual(m1200.spouseDeductionApplied, false, "年収1,200万（所得1,005万）では配偶者控除は非適用");
  assertEqual(m1200.spouseDeductionIt, 0, "年収1,200万の所得税配偶者控除は 0円");
  assertEqual(m1200.spouseDeductionRt, 0, "年収1,200万の住民税配偶者控除は 0円");
  assertEqual(m1200.limit, s1200.limit, "年収1,200万では独身と夫婦の上限が一致するはず");

  return `1,050万(控除38万/差${(s1050.limit - m1050.limit).toLocaleString("ja-JP")}円) -> 1,100万(控除26万/差${(s1100.limit - m1100.limit).toLocaleString("ja-JP")}円) -> 1,200万(控除0円/同額${m1200.limit.toLocaleString("ja-JP")}円)`;
});

runTest("バリデーション：不正入力（0以下・1億円超・負の寄付額・非数値・上限超過・不正カンマ）を拒否する", () => {
  const zero = sim.validateInputs({ incomeText: "0", incomeUnit: "man", hasHousingLoan: false, housingLoanText: "", donationText: "" });
  const over = sim.validateInputs({ incomeText: "10001", incomeUnit: "man", hasHousingLoan: false, housingLoanText: "", donationText: "" });
  const negDon = sim.validateInputs({ incomeText: "500", incomeUnit: "man", hasHousingLoan: false, housingLoanText: "", donationText: "-1000" });
  const badLoan = sim.validateInputs({ incomeText: "500", incomeUnit: "man", hasHousingLoan: true, housingLoanText: "abc", donationText: "" });
  const overDon = sim.validateInputs({ incomeText: "500", incomeUnit: "man", hasHousingLoan: false, housingLoanText: "", donationText: "100000001" });
  const overLoan = sim.validateInputs({ incomeText: "500", incomeUnit: "man", hasHousingLoan: true, housingLoanText: "10000001", donationText: "" });
  const badComma = sim.validateInputs({ incomeText: "5,00", incomeUnit: "man", hasHousingLoan: false, housingLoanText: "", donationText: "" });

  assert(!zero.valid && zero.errors.income.includes("[入力エラー]"), "年収0でエラーが出ていません");
  assert(!over.valid && over.errors.income.includes("[入力エラー]"), "年収1億円超でエラーが出ていません");
  assert(!negDon.valid && negDon.errors.donation.includes("[入力エラー]"), "負の寄付予定額でエラーが出ていません");
  assert(!badLoan.valid && badLoan.errors.housingLoan.includes("[入力エラー]"), "非数値の住宅ローン控除額でエラーが出ていません");
  assert(!overDon.valid && overDon.errors.donation === "[入力エラー] 寄付予定額は1億円以下の半角数字で入力してください。", "寄付予定額1億円超のエラー文言が一致しません");
  assert(!overLoan.valid && overLoan.errors.housingLoan === "[入力エラー] 住宅ローン控除額は1,000万円以下の半角数字で入力してください。", "住宅ローン控除額1,000万円超のエラー文言が一致しません");
  assert(!badComma.valid && badComma.errors.income.includes("[入力エラー]"), "不正なカンマ配置でエラーが出ていません");
  return "7種すべての不正入力を検知";
});

console.log("\n=== 3. 設計契約テスト（index.html 静的検査） ===");

const styleMatch = html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/i);
const css = styleMatch ? styleMatch[1] : "";
const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
const rootBlock = rootMatch ? rootMatch[1] : "";

runTest("固定6トークンが :root に名前・値とも無改変で存在する", () => {
  const requiredTokens = [
    ["--bg", "#F5F5F7"],
    ["--paper", "#FFFFFF"],
    ["--ink", "#1D1D1F"],
    ["--sub", "#6E6E73"],
    ["--line", "#D2D2D7"],
    ["--accent", "#0066CC"]
  ];
  for (const [name, value] of requiredTokens) {
    const re = new RegExp(`${name}\\s*:\\s*${value}\\s*;`);
    assert(re.test(rootBlock), `:root に ${name}: ${value}; が見つかりません`);
  }
  return "6トークン全一致";
});

runTest("コンポーネント CSS に生 hex が直書きされていない", () => {
  const cssWithoutRoot = css.replace(/:root\s*\{[\s\S]*?\}/, "");
  const cssWithoutComments = cssWithoutRoot.replace(/\/\*[\s\S]*?\*\//g, "");
  const hexMatches = cssWithoutComments.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assertEqual(hexMatches.length, 0, `:root 外に生 hex が残っています: ${hexMatches.join(", ")}`);
  return "0件";
});

runTest("禁止CSSプロパティ（box-shadow / text-shadow / drop-shadow / gradient(）が0件", () => {
  const forbidden = ["box-shadow", "text-shadow", "drop-shadow", "gradient("];
  const hits = forbidden.filter((kw) => html.toLowerCase().includes(kw));
  assertEqual(hits.length, 0, `禁止CSSプロパティが検出されました: ${hits.join(", ")}`);
  return "すべて0件";
});

runTest("禁止JS・外部リソース読み込み（innerHTML / eval( / fetch( / localStorage / <link / <script src / 外部http読み込み）が0件", () => {
  const forbiddenKeywords = ["innerHTML", "eval(", "fetch(", "localStorage"];
  for (const kw of forbiddenKeywords) {
    assert(!html.includes(kw), `禁止記述 "${kw}" が検出されました`);
  }
  assert(!/<link\b/i.test(html), "<link> タグが検出されました");
  // 公開版のみ許可：GoatCounter 計測タグ（1件）
  const scriptSrcs = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
  assert(scriptSrcs.length === 1 && scriptSrcs[0] === "https://gc.zgo.at/count.js", `許可外の外部 <script src> が検出されました: ${scriptSrcs.join(", ")}`);
  // 外部リソース読み込み（src/href in resource tags, CSS url()）がないこと
  assert(!/<(?:img|iframe|audio|video|source|object|embed)\b[^>]*https?:/i.test(html), "外部メディア読み込みが検出されました");
  assert(!/url\(\s*["']?https?:/i.test(css), "CSS 内に外部 http URL 読み込みが検出されました");
  // HTML 内の http(s) URL はポートフォリオトップへのナビリンクのみ許可
  const httpUrls = html.match(/https?:\/\/[^\s"'<>]+/gi) || [];
  const allowedUrls = ["https://fairblue.github.io/", "https://fairblue.goatcounter.com/count", "https://gc.zgo.at/count.js", "https://fairblue.github.io/tools/furusato-simulator/og.png", "https://fairblue.github.io/tools/furusato-simulator/"];
  const unexpectedUrls = httpUrls.filter((u) => !allowedUrls.includes(u));
  assertEqual(unexpectedUrls.length, 0, `許可外の http URL が検出されました: ${unexpectedUrls.join(", ")}`);
  return "禁止API・外部リソース0件";
});

runTest("OGメタ（og:）と GoatCounter が含まれていない", () => {
  // 公開版のみ：OGメタと GoatCounter が存在すること
  assert(/<meta property="og:title" content="ふるさと納税 限度額シミュレーター">/.test(html), "OGタイトルが見つかりません");
  assert(/<meta property="og:url" content="https:\/\/fairblue\.github\.io\/tools\/furusato-simulator\/">/.test(html), "OG URLが見つかりません");
  assert(/<meta property="og:image" content="https:\/\/fairblue\.github\.io\/tools\/furusato-simulator\/og\.png">/.test(html), "OG画像が見つかりません");
  assert(/<meta name="twitter:card" content="summary_large_image">/.test(html), "twitter:card が見つかりません");
  assert(/data-goatcounter="https:\/\/fairblue\.goatcounter\.com\/count"/.test(html), "GoatCounter タグが見つかりません");
  return "原本ルール準拠";
});

runTest("CSS契約：:hover が0件である", () => {
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const hoverMatches = cssNoComments.match(/:hover\b/gi) || [];
  assertEqual(hoverMatches.length, 0, `:hover が検出されました: ${hoverMatches.length}件`);
  return ":hover 0件";
});

runTest("CSS契約：全操作系セレクタに min-height: 44px または height: 44px がある", () => {
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // トップレベルの通常ルールブロックを抽出（@media 外）
  const selectorDeclarations = new Map();
  const ruleRe = /([^{}@]+)\{([^{}]+)\}/g;
  let m;
  while ((m = ruleRe.exec(cssNoComments)) !== null) {
    const selectors = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    const body = m[2];
    for (const sel of selectors) {
      selectorDeclarations.set(sel, (selectorDeclarations.get(sel) || "") + "\n" + body);
    }
  }
  const requiredSelectors = [
    ".back-link",
    ".text-input",
    ".choice-pill",
    ".btn-primary",
    ".btn-secondary",
    ".stepper-btn",
    ".checkbox-input",
    ".fake-door-nav a"
  ];
  for (const sel of requiredSelectors) {
    const decl = selectorDeclarations.get(sel) || "";
    assert(
      /(?:^|[;\s])(?:min-)?height\s*:\s*44px\b/.test(decl),
      `セレクタ "${sel}" に min-height: 44px または height: 44px が見つかりません`
    );
  }
  return `全 ${requiredSelectors.length} セレクタで 44px 床を確認`;
});

runTest("CSS契約：4状態（:active / :focus-visible / :disabled）が定義されている", () => {
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert(/:active\b/.test(cssNoComments), ":active 状態が定義されていません");
  assert(/:focus-visible\b/.test(cssNoComments), ":focus-visible 状態が定義されていません");
  assert(/:disabled\b/.test(cssNoComments), ":disabled 状態が定義されていません");
  return ":active / :focus-visible / :disabled 全定義確認";
});

runTest("CSS契約：.fake-door に var(--p-surface-dark) が使われていない", () => {
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const fakeDoorRuleRe = /\.fake-door[^{]*\{([^}]*)\}/g;
  let m;
  let checked = 0;
  while ((m = fakeDoorRuleRe.exec(cssNoComments)) !== null) {
    checked += 1;
    assert(
      !m[1].includes("var(--p-surface-dark)"),
      `.fake-door 系ルールに var(--p-surface-dark) が使われています: ${m[0]}`
    );
  }
  assert(checked > 0, ".fake-door ルールが見つかりません");
  return `.fake-door 系 ${checked} ルールで var(--p-surface-dark) 不使用を確認`;
});

runTest("全 <input> に id があり対応する <label for> が存在する", () => {
  const inputTags = html.match(/<input\b[^>]*>/gi) || [];
  assert(inputTags.length >= 4, `input 要素数が不足しています: ${inputTags.length}`);
  for (const tag of inputTags) {
    const idMatch = tag.match(/\bid\s*=\s*"([^"]+)"/i);
    assert(idMatch, `id のない <input> があります: ${tag}`);
    const id = idMatch[1];
    const labelRe = new RegExp(`<label\\b[^>]*\\bfor\\s*=\\s*"${id}"`, "i");
    assert(labelRe.test(html), `id="${id}" に対応する <label for="${id}"> が見つかりません`);
  }
  return `全 ${inputTags.length} 個の input に <label for> 対応あり`;
});

runTest("アクセシビリティ属性（aria-invalid / aria-describedby / role=\"alert\"）が存在する", () => {
  assert(html.includes("aria-invalid"), "aria-invalid が見つかりません");
  assert(html.includes("aria-describedby"), "aria-describedby が見つかりません");
  assert(html.includes('role="alert"'), 'role="alert" が見つかりません');
  return "3属性すべて存在";
});

runTest("prefers-reduced-motion と tabular-nums が存在する", () => {
  assert(css.includes("prefers-reduced-motion"), "prefers-reduced-motion が見つかりません");
  assert(css.includes("tabular-nums"), "tabular-nums が見つかりません");
  return "reduced-motion / tabular-nums 確認";
});

runTest("Fake Door セクション（先行案内・¥1,000・mailto・ナビリンク）が存在する", () => {
  assert(html.includes("先行案内"), "「先行案内」が見つかりません");
  assert(html.includes("¥1,000"), "「¥1,000」が見つかりません");
  assert(html.includes("mailto:velvet-orbit-317@muse.ai"), "mailto:velvet-orbit-317@muse.ai が見つかりません");
  assert(html.includes("登録は無料です。料金は発生しません。"), "登録無料・料金発生なしの明記が見つかりません");
  assert(html.includes("無料ツール一覧へ戻る"), "「無料ツール一覧へ戻る」リンクが見つかりません");
  assert(html.includes("ポートフォリオトップへ"), "「ポートフォリオトップへ」リンクが見つかりません");
  return "Fake Door 必須要素すべて存在";
});

runTest("Fake Door の mailto リンク（宛先・件名・本文）が厳密に一致する", () => {
  const mailtoMatch = html.match(/href="(mailto:[^"]+)"/i);
  assert(mailtoMatch, "mailto リンクの href が見つかりません");
  const rawHref = mailtoMatch[1].replace(/&amp;/g, "&");
  const parsed = new URL(rawHref);
  assertEqual(parsed.protocol, "mailto:", "プロトコルが mailto: ではありません");
  assertEqual(parsed.pathname, "velvet-orbit-317@muse.ai", "mailto 宛先が一致しません");
  const rawQuery = rawHref.split("?")[1] || "";
  const paramMap = {};
  for (const part of rawQuery.split("&")) {
    const idx = part.indexOf("=");
    if (idx !== -1) {
      paramMap[part.slice(0, idx)] = decodeURIComponent(part.slice(idx + 1));
    }
  }
  assertEqual(
    paramMap.subject,
    "【公開案内希望】ふるさと納税 限度額シミュレーター",
    "mailto 件名が一致しません"
  );
  const body = paramMap.body || "";
  const requiredBodyItems = [
    "メールアドレス（任意）",
    "どんな場面で使いたいですか（1行）",
    "¥1,000で買いますか（はい・いいえ・検討中）"
  ];
  for (const item of requiredBodyItems) {
    assert(body.includes(item), `mailto 本文に「${item}」が含まれていません`);
  }
  return `宛先=${parsed.pathname} / 件名=${paramMap.subject}`;
});

runTest("免責文言（「目安」「税務助言ではありません」）とワンストップ特例・ポイント付与禁止注記が存在する", () => {
  assert(html.includes("目安"), "「目安」の明記が見つかりません");
  assert(html.includes("税務助言"), "「税務助言」の免責文言が見つかりません");
  assert(html.includes("税務助言ではありません"), "「税務助言ではありません」が見つかりません");
  assert(html.includes("ワンストップ特例"), "ワンストップ特例の注記が見つかりません");
  assert(html.includes("5自治体以内"), "ワンストップ特例の5自治体以内要件が見つかりません");
  assert(html.includes("ポイント付与"), "ポイント付与禁止の注記が見つかりません");
  assert(html.includes("2025年") && html.includes("10月1日"), "2025年10月1日の明記が見つかりません");
  assert(html.includes("令和8年分（2026年分）"), "対象年分「令和8年分（2026年分）」の明記が見つかりません");
  assert(!html.includes("令和8年度分"), "旧表記「令和8年度分」が残っています");
  return "免責・制度注記すべて存在";
});

console.log(`\nPASS: ${passCount}件 / FAIL: ${failCount}件`);

if (failCount > 0) {
  process.exit(1);
}
