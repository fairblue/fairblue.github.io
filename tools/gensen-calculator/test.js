"use strict";
// 源泉徴収・差引請求額計算ツール テスト
// 実行：node test.js（index.html と同じフォルダに置く）
// index.html の <script id="gensen-core"> を抜き出して vm で評価し、計算ロジックを検証する（関数を複製しない）。

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(name + (detail ? " — " + detail : "")); }
}
function eq(name, actual, expected) {
  check(name, actual === expected, "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}
function throws(name, fn) {
  let threw = false;
  try { fn(); } catch (e) { threw = true; }
  check(name, threw, "expected an exception");
}

// ---------- 計算ロジックの抽出 ----------
const coreMatch = html.match(/<script id="gensen-core"[^>]*>([\s\S]*?)<\/script>/);
if (!coreMatch) {
  console.error("FAIL: <script id=\"gensen-core\"> が見つかりません");
  process.exit(1);
}
const C = vm.runInNewContext(coreMatch[1] + ";GensenCore", {});
check("core: GensenCore を取り出せる", C && typeof C.withholding === "function");

// UI スクリプトの構文チェック（実行はしない）
const uiMatch = html.match(/<script id="gensen-ui"[^>]*>([\s\S]*?)<\/script>/);
check("ui: gensen-ui スクリプトが存在する", !!uiMatch);
if (uiMatch) {
  let ok = true;
  try { new vm.Script(uiMatch[1]); } catch (e) { ok = false; }
  check("ui: 構文エラーがない", ok);
}

// ---------- 源泉徴収税額：境界 ----------
eq("源泉 0円", C.withholding(0), 0);
eq("源泉 1円", C.withholding(1), 0);
eq("源泉 9円", C.withholding(9), 0);
eq("源泉 10円", C.withholding(10), 1);
eq("源泉 100,000円", C.withholding(100000), 10210);
eq("源泉 111,370円", C.withholding(111370), 11370);
eq("源泉 999,999円", C.withholding(999999), 102099);
eq("源泉 100万円ちょうど", C.withholding(1000000), 102100);
eq("源泉 100万円+1円", C.withholding(1000001), 102100);
eq("源泉 100万円+5円", C.withholding(1000005), 102101);
eq("源泉 200万円", C.withholding(2000000), 306300);
throws("源泉 負の数は例外", () => C.withholding(-1));
throws("源泉 小数は例外", () => C.withholding(1.5));

// BigInt による独立計算との一致（浮動小数誤差がないこと）
function refWithholding(a) {
  const b = BigInt(a);
  return Number(b <= 1000000n ? (b * 1021n) / 10000n : ((b - 1000000n) * 2042n) / 10000n + 102100n);
}
{
  let mismatch = 0, firstBad = null;
  let x = 12345;
  for (let i = 0; i < 300000; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const a = i < 100000 ? i : (i < 200000 ? x % 3000000 : (x % 2000000) * 100000 + (x % 100000));
    if (C.withholding(a) !== refWithholding(a)) { mismatch++; if (firstBad === null) firstBad = a; }
  }
  for (const a of [200000000000, 199999999999, 10000000000, 9999999999]) {
    if (C.withholding(a) !== refWithholding(a)) { mismatch++; if (firstBad === null) firstBad = a; }
  }
  check("源泉 30万件の BigInt 照合", mismatch === 0, "mismatch " + mismatch + " first " + firstBad);
}

// ---------- 消費税：税率ごとに1回だけ切り捨て ----------
eq("消費税 3,333円×10%", C.consumptionTax(3333, 10), 333);
eq("消費税 3,333円×8%", C.consumptionTax(3333, 8), 266);
eq("消費税 0円", C.consumptionTax(0, 10), 0);
throws("消費税 税率5%は例外", () => C.consumptionTax(1000, 5));
{
  const r = C.calcInvoice([
    { name: "A", amount: 1005, subject: false, rate: 10 },
    { name: "B", amount: 1005, subject: false, rate: 10 }
  ]);
  eq("端数 行ごとでなく合計で1回（1,005円×2→201円）", r.taxTotal, 201);
  eq("端数 税率別の行は1つ", r.byRate.length, 1);
}
{
  const r = C.calcInvoice([
    { name: "A", amount: 1999, subject: false, rate: 8 },
    { name: "B", amount: 1999, subject: false, rate: 10 }
  ]);
  eq("端数 8%分 1,999円→159円", r.byRate.find(b => b.rate === 8).tax, 159);
  eq("端数 10%分 1,999円→199円", r.byRate.find(b => b.rate === 10).tax, 199);
  eq("端数 税込合計", r.total, 1999 + 1999 + 159 + 199);
}

// ---------- 請求書の計算 ----------
{
  const r = C.calcInvoice([
    { name: "デザイン制作", amount: 200000, subject: true, rate: 10 },
    { name: "交通費", amount: 3000, subject: false, rate: 10 }
  ]);
  eq("請求 源泉対象小計", r.subjectSubtotal, 200000);
  eq("請求 対象外小計", r.otherSubtotal, 3000);
  eq("請求 消費税", r.taxTotal, 20300);
  eq("請求 請求合計", r.total, 223300);
  eq("請求 源泉徴収税額", r.withholding, 20420);
  eq("請求 差引請求額", r.net, 202880);
  // 比較：源泉対象分の税込（200,000+20,000）に掛けた場合
  eq("比較 税込に掛けた場合の源泉", r.withholdingIfTaxIncluded, 22462);
  eq("比較 差額", r.comparisonDiff, 2042);

  const text = C.buildInvoiceText(r);
  check("テキスト 明細行", text.includes("デザイン制作　200,000円"));
  check("テキスト 対象外の印", text.includes("交通費（源泉徴収対象外）　3,000円"));
  check("テキスト 小計", text.includes("小計（税抜）　203,000円"));
  check("テキスト 税率別", text.includes("10%対象　203,000円　消費税　20,300円"));
  check("テキスト 合計", text.includes("合計（税込）　223,300円"));
  check("テキスト 源泉徴収税額", text.includes("源泉徴収税額　\u221220,420円"));
  check("テキスト 差引請求額", text.includes("差引請求額　202,880円"));
  check("テキスト 8%がない時は注記なし", !text.includes("軽減税率"));
}
{
  // 8%の行を含む比較
  const r = C.calcInvoice([
    { name: "原稿料", amount: 50000, subject: true, rate: 10 },
    { name: "原稿料（軽減）", amount: 30000, subject: true, rate: 8 },
    { name: "資料代", amount: 1000, subject: false, rate: 8 }
  ]);
  eq("8%混在 源泉対象小計", r.subjectSubtotal, 80000);
  eq("8%混在 消費税", r.taxTotal, 5000 + 2480);
  eq("8%混在 源泉", r.withholding, 8168);
  eq("8%混在 差引", r.net, 81000 + 7480 - 8168);
  eq("8%混在 税込対象額", r.subjectTaxIncluded, 80000 + 5000 + 2400);
  eq("8%混在 税込に掛けた源泉", r.withholdingIfTaxIncluded, 8923);
  eq("8%混在 差額", r.comparisonDiff, 755);
  check("8%混在 テキストに※と注記", C.buildInvoiceText(r).includes("原稿料（軽減）※　30,000円") && C.buildInvoiceText(r).includes("※は軽減税率（8%）対象"));
}
{
  const r = C.calcInvoice([{ name: "顧問料", amount: 2000000, subject: true, rate: 10 }]);
  eq("200万円 源泉", r.withholding, 306300);
  eq("200万円 請求合計", r.total, 2200000);
  eq("200万円 差引", r.net, 1893700);
  eq("200万円 税込に掛けた源泉", r.withholdingIfTaxIncluded, 347140);
  eq("200万円 差額", r.comparisonDiff, 40840);
  check("200万円 超過の式表示", C.formulaText(2000000).includes("20.42%") && C.formulaText(2000000).includes("306,300円"));
}
{
  const r = C.calcInvoice([{ name: "x", amount: 1000000, subject: true, rate: 10 }]);
  eq("100万円ちょうど 差引", r.net, 1100000 - 102100);
  check("100万円ちょうど 100万円以下の式", C.formulaText(1000000).includes("10.21%"));
  const r2 = C.calcInvoice([{ name: "x", amount: 1000001, subject: true, rate: 10 }]);
  eq("100万円+1円 源泉", r2.withholding, 102100);
  eq("100万円+1円 消費税", r2.taxTotal, 100000);
}
{
  const r = C.calcInvoice([]);
  eq("明細0行 合計", r.total, 0);
  eq("明細0行 源泉", r.withholding, 0);
  eq("明細0行 差引", r.net, 0);
  eq("明細0行 差額", r.comparisonDiff, 0);
  const r1 = C.calcInvoice([{ name: "x", amount: 1, subject: true, rate: 10 }]);
  eq("1円 源泉", r1.withholding, 0);
  eq("1円 消費税", r1.taxTotal, 0);
  eq("1円 差引", r1.net, 1);
  const rn = C.calcInvoice([{ name: "x", amount: 50000, subject: false, rate: 10 }]);
  eq("対象外のみ 源泉0", rn.withholding, 0);
  eq("対象外のみ 差額0", rn.comparisonDiff, 0);
}

// ---------- 手取り逆算 ----------
{
  const r = C.reverseFromNet(100000);
  eq("逆算 国税庁例 100,000→111,370", r.fee, 111370);
  eq("逆算 国税庁例 源泉", r.withholding, 11370);
  eq("逆算 国税庁例 手取り一致", r.net, 100000);
}
eq("逆算 0円", C.reverseFromNet(0).fee, 0);
eq("逆算 境目 897,899", C.reverseFromNet(897899).fee, 999998);
eq("逆算 境目 897,900→100万円", C.reverseFromNet(897900).fee, 1000000);
eq("逆算 境目 897,901→100万1円", C.reverseFromNet(897901).fee, 1000001);
check("逆算 897,900 は100万円以下扱い", C.reverseFromNet(897900).overThreshold === false);
check("逆算 897,901 は100万円超扱い", C.reverseFromNet(897901).overThreshold === true);
throws("逆算 負の数は例外", () => C.reverseFromNet(-1));
{
  let bad = 0, firstBad = null;
  for (let n = 0; n <= 2000000; n++) {
    const fee = C.reverseFromNet(n).fee;
    if (C.netOf(fee) !== n) { bad++; if (firstBad === null) firstBad = n; }
  }
  for (const n of [5000000, 123456789, 1000000000, 7958000000]) {
    if (C.netOf(C.reverseFromNet(n).fee) !== n) { bad++; if (firstBad === null) firstBad = n; }
  }
  check("逆算 0〜200万円の全件で手取りが一致", bad === 0, "bad " + bad + " first " + firstBad);
}

// ---------- 入力の解釈・表示 ----------
{
  const p = C.parseAmount("1,000");
  check("入力 カンマ付き", p.ok && p.value === 1000);
  const z = C.parseAmount("１２３");
  check("入力 全角数字", z.ok && z.value === 123);
  const y = C.parseAmount("¥2,000円");
  check("入力 円記号", y.ok && y.value === 2000);
  const e = C.parseAmount("");
  check("入力 空欄は0扱い", e.ok && e.empty && e.value === 0);
  check("入力 負の数はエラー", !C.parseAmount("-5").ok);
  check("入力 小数はエラー", !C.parseAmount("1.5").ok);
  check("入力 文字はエラー", !C.parseAmount("abc").ok);
  check("入力 100億円超はエラー", !C.parseAmount("10000000001").ok);
  check("入力 エラー文に直し方", C.parseAmount("abc").error.includes("0以上の整数"));
}
eq("表示 桁区切り", C.formatYen(1234567), "1,234,567");
eq("表示 マイナス記号", C.formatYen(-20420), "\u221220,420");
eq("表示 0", C.formatYen(0), "0");

// ---------- 静的検査：デザイン規定 ----------
const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
const css = styleMatch ? styleMatch[1] : "";
check("CSS インラインの style がある", css.length > 0);

for (const bad of ["box-shadow", "text-shadow", "drop-shadow", "linear-gradient", "radial-gradient", "conic-gradient", "gradient("]) {
  check("禁止プロパティなし: " + bad, !html.toLowerCase().includes(bad));
}

const rootMatch = css.match(/:root\s*\{([^}]*)\}/);
const root = rootMatch ? rootMatch[1] : "";
for (const [k, v] of [["--bg", "#F5F5F7"], ["--paper", "#FFFFFF"], ["--ink", "#1D1D1F"], ["--sub", "#6E6E73"], ["--line", "#D2D2D7"], ["--accent", "#0066CC"]]) {
  check("固定トークン " + k + ": " + v, new RegExp(k + ":\\s*" + v + ";").test(root));
}
{
  const outside = css.replace(/:root\s*\{[^}]*\}/, "");
  const hex = outside.match(/#[0-9a-fA-F]{3,8}\b/g);
  check("生の hex は :root の外にない", !hex, hex ? hex.join(",") : "");
}
check("tap トークン 44px", /--tap:\s*44px;/.test(root));
function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp("(^|\\n)" + esc + "\\s*\\{([^}]*)\\}"));
  return m ? m[2] : "";
}
for (const sel of [".mode", ".toggle", ".btn", ".btn-text", ".input, .select"]) {
  const r = rule(sel);
  check("44px 高さ: " + sel, r.includes("min-height: var(--tap)"));
}
for (const sel of [".mode", ".toggle", ".btn", ".btn-text"]) {
  check("44px 幅: " + sel, rule(sel).includes("min-width: var(--tap)"));
}
check("源泉対象はピル型トグル（aria-pressed）", html.includes('"class": "toggle"') && html.includes('"aria-pressed": row.subject ? "true" : "false"'));
check("checkbox を使っていない（44px 走査対策）", !html.includes('type: "checkbox"') && !html.includes('type="checkbox"'));
check(":focus-visible の outline", /:focus-visible\s*\{\s*outline:\s*3px solid var\(--accent\)/.test(css));
check("reduced-motion", css.includes("@media (prefers-reduced-motion: reduce)") && /transition:\s*none !important/.test(css));
check("320px 対応のメディアクエリ", css.includes("@media (max-width: 400px)") && css.includes("@media (max-width: 720px)"));
check("請求書テキストは内部スクロール", rule(".invoice-text").includes("overflow: auto"));
check("tnum（tabular-nums）", (css.match(/tabular-nums/g) || []).length >= 4);
check("等幅スタック", css.includes('"JetBrains Mono", ui-monospace'));
check("見出しは weight 300", rule("h1").includes("font-weight: 300") && rule("h2").includes("font-weight: 300"));
check("ボタンはピル（9999px）", root.includes("--r-pill: 9999px") && rule(".btn").includes("border-radius: var(--r-pill)"));
check("ALL-CAPS ラベルなし", !/>(CALCULATOR|INVOICE|NEW|BETA)</.test(html));

// ラベル常時表示
{
  const ids = [...html.matchAll(/<(input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m => m[2]);
  check("静的入力欄がある", ids.length >= 2);
  for (const id of ids) check("label for=" + id, html.includes('<label for="' + id + '"'));
  check("動的行 品名ラベル", html.includes('el("label", { "for": id + "-name" }, "品名")'));
  check("動的行 金額ラベル", html.includes('el("label", { "for": id + "-amount" }, "税抜金額（円）")'));
  check("動的行 税率ラベル", html.includes('el("label", { "for": id + "-rate" }, "消費税率")'));
  check("placeholder で代用していない", !/placeholder=/.test(html) && !html.includes("placeholder:"));
}
// エラー表示
check("エラー aria-invalid", html.includes('setAttribute("aria-invalid", "true")'));
check("エラー role=alert", html.includes('role="alert"') && html.includes('role: "alert"'));
check("エラー aria-describedby", html.includes('"aria-describedby": id + "-err"') && html.includes('aria-describedby="rev-net-hint rev-net-error"'));
check("エラー 記号付き", html.includes('"× " + message'));
check("エラー 枠2px", rule('.input[aria-invalid="true"]').includes("2px solid var(--p-ruby)"));

// 文言
for (const s of ["明細を追加", "請求書用テキストをコピー", "コピーしました", "この行を削除", "金額から計算", "手取りから逆算", "差引請求額（振込額）", "消費税を分けずに税込総額へ掛けた場合"]) {
  check("文言: " + s, html.includes(s));
}

// 注意書き
for (const s of ["所得税法", "判定は、使う方ご自身で", "司法書士", "外交員", "税務の助言ではありません", "No.2795", "nta.go.jp"]) {
  check("注意書き: " + s, html.includes(s));
}

// Fake Door
for (const s of ["請求書・見積テンプレート＋源泉徴収チェックリスト", "買い切り", "¥1,000", "提供を準備中", "料金は発生しません", "先行案内に登録する", 'href="mailto:velvet-orbit-317@muse.ai']) {
  check("Fake Door: " + s, html.includes(s));
}

// メタ・単一ファイル・外部通信なし
check("canonical", html.includes('<link rel="canonical" href="https://fairblue.github.io/tools/gensen-calculator/">'));
check("og:image og.png", html.includes('<meta property="og:image" content="https://fairblue.github.io/tools/gensen-calculator/og.png">'));
check("og:url", html.includes('<meta property="og:url" content="https://fairblue.github.io/tools/gensen-calculator/">'));
check("og:title", html.includes('property="og:title"'));
check("twitter:card", html.includes('name="twitter:card" content="summary_large_image"'));
check("viewport", html.includes('name="viewport" content="width=device-width, initial-scale=1"'));
check("lang=ja", html.includes('<html lang="ja">'));
check("GoatCounter なし", !/goatcounter/i.test(html));
check("外部 script なし", !/<script[^>]+src=/i.test(html));
check("外部 CSS なし", !/<link[^>]+rel="stylesheet"/i.test(html) && !/@import/i.test(html));
check("通信 API なし", !/\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/.test(html));
check("外部フォントなし", !/fonts\.googleapis|@font-face/i.test(html));
check("localStorage 保存", html.includes("localStorage.setItem(STORAGE_KEY") && html.includes("localStorage.getItem(STORAGE_KEY"));

// ---------- 結果 ----------
const total = passed + failed;
if (failed) {
  console.log("FAILED:");
  for (const f of failures) console.log("  ✗ " + f);
}
console.log((failed ? "FAIL " : "PASS ") + passed + "/" + total);
process.exit(failed ? 1 : 0);
