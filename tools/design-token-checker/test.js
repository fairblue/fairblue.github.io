/* デザイントークン整合チェッカー 動作検証テスト
 * index.html 内の <script> を抽出して vm で実行し、DOMシム上で検証する。
 * 実行: node test.js （design-token-checker フォルダ内で）
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const htmlFile = process.argv[2] || "index.html";
const html = fs.readFileSync(path.join(__dirname, htmlFile), "utf-8");
const scriptSrc = html.match(/<script>([\s\S]*?)<\/script>/)[1];

/* ---------- 最小DOMシム ---------- */
function makeClassList() {
  const set = new Set();
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toString: () => [...set].join(" "),
  };
}

function makeElement(tag, id) {
  const el = {
    tagName: (tag || "div").toUpperCase(),
    id: id || "",
    value: "",
    disabled: false,
    hidden: false,
    className: "",
    checked: false,
    children: [],
    parent: null,
    _text: "",
    _listeners: {},
    _focused: false,
    _selected: false,
    _scrollCalls: [],
    _attrs: {},
    classList: null,
    style: {},
    get textContent() {
      let t = this._text;
      for (const c of this.children) t += c.textContent;
      return t;
    },
    set textContent(v) {
      this._text = String(v == null ? "" : v);
      this.children = [];
    },
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (this.parent) {
        const i = this.parent.children.indexOf(this);
        if (i >= 0) this.parent.children.splice(i, 1);
        this.parent = null;
      }
    },
    replaceChildren(...nodes) {
      this.children = [];
      // DocumentFragment の子を展開する
      for (const n of nodes) {
        if (n && n._isFragment) {
          for (const c of n.children) this.appendChild(c);
        } else if (n) {
          this.appendChild(n);
        }
      }
    },
    setAttribute(name, value) {
      this._attrs[name] = String(value);
    },
    getAttribute(name) {
      return this._attrs[name] || null;
    },
    addEventListener(type, fn) {
      (this._listeners[type] = this._listeners[type] || []).push(fn);
    },
    dispatch(type) {
      (this._listeners[type] || []).forEach((fn) => fn({ type }));
    },
    click() {
      this.dispatch("click");
    },
    focus() {
      this._focused = true;
    },
    select() {
      this._selected = true;
    },
    scrollIntoView(opts) {
      this._scrollCalls.push(opts || {});
    },
  };
  el.classList = makeClassList();
  return el;
}

function makeFragment() {
  return { _isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; } };
}

const IDS = [
  "token-input", "bg-select", "input-error", "summary-panel", "issues-list",
  "copy-btn", "sample-btn", "reset-btn", "audit-btn", "empty-audit-btn",
  "report-fallback", "copy-heading", "input-heading", "issues-heading", "summary-heading",
];
let confirmResult = true;
let clipboardText = null;
let clipboardShouldFail = false;

function loadTool(prefill) {
  const elements = {};
  for (const id of IDS) elements[id] = makeElement("div", id);
  elements["token-input"] = makeElement("textarea", "token-input");
  elements["bg-select"] = makeElement("select", "bg-select");

  const body = makeElement("body", "");
  const storage = Object.assign({}, prefill || {});
  const sandbox = {
    console,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    document: {
      readyState: "complete",
      body,
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => makeElement(tag),
      createDocumentFragment: () => makeFragment(),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: (k) => { delete storage[k]; },
    },
    navigator: {
      clipboard: {
        writeText: async (t) => {
          if (clipboardShouldFail) throw new Error("clipboard unavailable");
          clipboardText = t;
        },
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.confirm = () => confirmResult;
  vm.createContext(sandbox);
  vm.runInContext(scriptSrc, sandbox);

  if (!sandbox.window.DesignTokenChecker) throw new Error("window.DesignTokenChecker が公開されていません");
  return { elements, storage, sandbox, DTC: sandbox.window.DesignTokenChecker };
}

const main = loadTool(null);
const elements = main.elements;
const storage = main.storage;
const DTC = main.DTC;

/* ---------- テスト枠 ---------- */
let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(name + (extra ? " — " + extra : ""));
    console.log("FAIL: " + name + (extra ? " — " + extra : ""));
  }
}
function byCategory(issues, cat) {
  return issues.filter((i) => i.category === cat);
}
function hasIssue(issues, cat, token) {
  return issues.some((i) => i.category === cat && (!token || i.token === token || i.token === "--" + token));
}

const SAMPLE = `:root {
  --paper: #FFFFFF;
  --ink: #1C2B45;
  --pencil: #5B6B82;
  --blue: #2563EB;
  --red-text: #B83224;
  --bg: #E9EDF2;
  --color-text: #1C2B45;
  --color-muted: #5B6B82;
  --spacing-sm: 8px;
  --spacing-md: 16px;
  --spacing-lg: 20px;
  --spacing-xl: 28px;
  --radius-sm: 4px;
  --action: var(--blue);
  --action-hover: var(--action);
  --danger: #B83224;
  --missing-ref: var(--no-such-token);
  --loop-a: var(--loop-b);
  --loop-b: var(--loop-a);
}`;

/* ---------- 1. 静的チェック ---------- */
check("外部リクエスト・fetch・eval・innerHTMLなし",
  !/fetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|innerHTML|eval\s*\(/.test(html));
check("外部URLなし", !/https?:\/\//.test(html));

/* ---------- 2. normalizeColor / normalizeDimension ---------- */
check("normalizeColor #FFF -> #ffffff", DTC.normalizeColor("#FFF") === "#ffffff");
check("normalizeColor #1C2B45 -> #1c2b45", DTC.normalizeColor("#1C2B45") === "#1c2b45");
check("normalizeColor rgb(28, 43, 69) -> #1c2b45", DTC.normalizeColor("rgb(28, 43, 69)") === "#1c2b45");
check("normalizeColor rgba -> #1c2b45", DTC.normalizeColor("rgba(28, 43, 69, 1)") === "#1c2b45");
check("normalizeColor 不正値は null", DTC.normalizeColor("not-a-color") === null);
check("normalizeDimension 1rem -> 16", DTC.normalizeDimension("1rem") === 16);
check("normalizeDimension 8px -> 8", DTC.normalizeDimension("8px") === 8);
check("normalizeDimension 2rem -> 32", DTC.normalizeDimension("2rem") === 32);
check("normalizeDimension 0 -> 0", DTC.normalizeDimension("0") === 0);

/* ---------- 3. contrastRatio ---------- */
const rInk = DTC.contrastRatio("#1C2B45", "#E9EDF2");
check("contrast ink/bg 約12.06", rInk > 11.5 && rInk < 12.5, "実測 " + rInk);
const rPencil = DTC.contrastRatio("#5B6B82", "#E9EDF2");
check("contrast pencil/bg 4.61±0.01", rPencil > 4.60 && rPencil < 4.62, "実測 " + rPencil);
const rBlue = DTC.contrastRatio("#2563EB", "#E9EDF2");
check("contrast blue/bg 4.40±0.01", rBlue > 4.39 && rBlue < 4.41, "実測 " + rBlue);
const rRed = DTC.contrastRatio("#B83224", "#E9EDF2");
check("contrast red-text/bg 約5.07", rRed > 4.9 && rRed < 5.3, "実測 " + rRed);
check("contrast 同色は 1", DTC.contrastRatio("#FFFFFF", "#FFFFFF") === 1);
check("contrast 白黒は 21", DTC.contrastRatio("#000000", "#FFFFFF") === 21);

/* ---------- 4. parseTokens ---------- */
const tokens = DTC.parseTokens(SAMPLE);
check("parseTokens サンプルは19件", tokens.length === 19, "実測 " + tokens.length);
check("parseTokens --paper は color", tokens.find((t) => t.name === "paper").kind === "color");
check("parseTokens --action は alias", tokens.find((t) => t.name === "action").kind === "alias");
check("parseTokens --spacing-sm は dimension", tokens.find((t) => t.name === "spacing-sm").kind === "dimension");
check("parseTokens 行だけの入力も読める",
  DTC.parseTokens("--a: #fff;\n--b: 8px;").length === 2);
check("parseTokens コメントを無視する",
  DTC.parseTokens("/* --x: #000; */\n--a: #fff;").length === 1);
check("parseTokens 空入力は0件", DTC.parseTokens("").length === 0);
check("parseTokens :rootなし・セミコロンなしの行は無視",
  DTC.parseTokens("--a #fff").length === 0);

/* ---------- 5. detectCycles ---------- */
const cycles = DTC.detectCycles(tokens);
check("detectCycles サンプルは循環1件", cycles.length === 1, "実測 " + JSON.stringify(cycles));
check("detectCycles 循環に loop-a/b を含む",
  cycles.length === 1 && cycles[0].includes("loop-a") && cycles[0].includes("loop-b"));
check("detectCycles 自己参照は循環1件",
  DTC.detectCycles(DTC.parseTokens("--a: var(--a);")).length === 1);
check("detectCycles 正常な連鎖は0件",
  DTC.detectCycles(DTC.parseTokens("--a: var(--b); --b: #fff;")).length === 0);

/* ---------- 6. auditTokens — サンプル全体 ---------- */
const result = DTC.auditTokens(tokens, "bg");
check("audit サンプル合計13件", result.summary.total === 13, "実測 " + result.summary.total);
check("audit サンプル重大2件", result.summary.error === 2, "実測 " + result.summary.error);
check("audit サンプル警告11件", result.summary.warning === 11, "実測 " + result.summary.warning);
check("audit 命名5件", byCategory(result.issues, "命名").length === 5,
  "実測 " + byCategory(result.issues, "命名").length);
check("audit 命名に --blue", hasIssue(result.issues, "命名", "blue"));
check("audit 命名に --color-text", hasIssue(result.issues, "命名", "color-text"));
check("audit 命名に --danger", hasIssue(result.issues, "命名", "danger"));
check("audit コントラスト1件", byCategory(result.issues, "コントラスト").length === 1,
  "実測 " + byCategory(result.issues, "コントラスト").length);
check("audit コントラストに --blue（警告）",
  result.issues.some((i) => i.category === "コントラスト" && i.token === "--blue" && i.severity === "warning"));
check("audit コントラストに面の色（--paper/--bg）は含まれない",
  !result.issues.some((i) => i.category === "コントラスト" && (i.token === "--paper" || i.token === "--bg")));
check("audit 間隔2件", byCategory(result.issues, "間隔").length === 2,
  "実測 " + byCategory(result.issues, "間隔").length);
check("audit 間隔に --spacing-lg", hasIssue(result.issues, "間隔", "spacing-lg"));
check("audit 間隔に --spacing-xl", hasIssue(result.issues, "間隔", "spacing-xl"));
check("audit 重複3件", byCategory(result.issues, "重複").length === 3,
  "実測 " + byCategory(result.issues, "重複").length);
check("audit 参照2件", byCategory(result.issues, "参照").length === 2,
  "実測 " + byCategory(result.issues, "参照").length);
check("audit 参照に --missing-ref", hasIssue(result.issues, "参照", "missing-ref"));

/* ---------- 7. auditTokens — 分野別の境界 ---------- */
// 命名
check("命名 --blue-500 は警告なし",
  !hasIssue(DTC.auditTokens(DTC.parseTokens("--blue-500: #2563EB;"), "").issues, "命名", "blue-500"));
check("命名 --Blue は重大",
  DTC.auditTokens(DTC.parseTokens("--Blue: #fff;"), "").issues.some((i) => i.category === "命名" && i.severity === "error"));
check("命名 --sm は警告",
  hasIssue(DTC.auditTokens(DTC.parseTokens("--sm: 8px;"), "").issues, "命名", "sm"));
check("命名 aliasのセマンティックは警告なし",
  !hasIssue(DTC.auditTokens(DTC.parseTokens("--blue-500: #2563EB; --color-text: var(--blue-500);"), "").issues, "命名", "color-text"));
check("命名 寸法のセマンティック直値は警告なし",
  !hasIssue(DTC.auditTokens(DTC.parseTokens("--spacing-sm: 8px;"), "").issues, "命名", "spacing-sm"));
// コントラスト
const cErr = DTC.auditTokens(DTC.parseTokens("--bg: #FFFFFF; --muted: #AAAAAA;"), "bg");
check("コントラスト #AAAAAAは重大",
  cErr.issues.some((i) => i.category === "コントラスト" && i.severity === "error" && i.token === "--muted"));
const cWarn = DTC.auditTokens(DTC.parseTokens("--bg: #FFFFFF; --muted: #808080;"), "bg");
check("コントラスト #808080は警告",
  cWarn.issues.some((i) => i.category === "コントラスト" && i.severity === "warning" && i.token === "--muted"));
const cOk = DTC.auditTokens(DTC.parseTokens("--bg: #FFFFFF; --muted: #595959;"), "bg");
check("コントラスト #595959は指摘なし",
  byCategory(cOk.issues, "コントラスト").length === 0);
check("コントラスト 背景が色でない場合は対象なし",
  byCategory(DTC.auditTokens(DTC.parseTokens("--bg: 8px; --a: #111111;"), "bg").issues, "コントラスト").length === 0);
// 間隔
check("間隔 6pxは警告",
  hasIssue(DTC.auditTokens(DTC.parseTokens("--spacing-x: 6px;"), "").issues, "間隔", "spacing-x"));
check("間隔 3pxは警告",
  hasIssue(DTC.auditTokens(DTC.parseTokens("--spacing-x: 3px;"), "").issues, "間隔", "spacing-x"));
check("間隔 2pxは指摘なし",
  !hasIssue(DTC.auditTokens(DTC.parseTokens("--spacing-x: 2px;"), "").issues, "間隔", "spacing-x"));
check("間隔 0.5rem=8pxは指摘なし",
  !hasIssue(DTC.auditTokens(DTC.parseTokens("--spacing-x: 0.5rem;"), "").issues, "間隔", "spacing-x"));
check("間隔 %は対象外",
  !hasIssue(DTC.auditTokens(DTC.parseTokens("--spacing-x: 5%;"), "").issues, "間隔", "spacing-x"));
check("間隔 20pxは集合の警告（倍数の警告ではない）",
  DTC.auditTokens(DTC.parseTokens("--spacing-x: 20px;"), "").issues
    .filter((i) => i.category === "間隔" && i.token === "--spacing-x").length === 1 &&
  DTC.auditTokens(DTC.parseTokens("--spacing-x: 20px;"), "").issues
    .some((i) => i.category === "間隔" && i.message.includes("間隔スケールの外")));
check("間隔 6pxは倍数の警告（集合の警告ではない）",
  DTC.auditTokens(DTC.parseTokens("--spacing-x: 6px;"), "").issues
    .filter((i) => i.category === "間隔" && i.token === "--spacing-x").length === 1 &&
  DTC.auditTokens(DTC.parseTokens("--spacing-x: 6px;"), "").issues
    .some((i) => i.category === "間隔" && i.message.includes("4pxの倍数")));
check("間隔 --font-size: 14px は対象外",
  !hasIssue(DTC.auditTokens(DTC.parseTokens("--font-size: 14px;"), "").issues, "間隔", "font-size"));
// 重複
const d1 = DTC.auditTokens(DTC.parseTokens("--a: #fff; --b: #FFFFFF;"), "");
check("重複 #fffと#FFFFFFは1件",
  byCategory(d1.issues, "重複").length === 1);
const d2 = DTC.auditTokens(DTC.parseTokens("--p: #fff; --a: var(--p); --b: var(--p);"), "");
check("重複 同一プリミティブへの複数aliasは指摘なし",
  byCategory(d2.issues, "重複").length === 0);
const d3 = DTC.auditTokens(DTC.parseTokens("--a: 8px; --b: 8px; --c: 8px;"), "");
check("重複 3つ同じ値は1件にまとめる",
  byCategory(d3.issues, "重複").length === 1);
check("重複 50% と 50px は別物",
  byCategory(DTC.auditTokens(DTC.parseTokens("--a: 50%; --b: 50px;"), "").issues, "重複").length === 0);
check("重複の指摘に値が表示される",
  DTC.auditTokens(DTC.parseTokens("--a: #fff; --b: #FFFFFF;"), "").issues
    .some((i) => i.category === "重複" && i.where.toLowerCase().includes("#ffffff")));
check("重複 1rem と 16px は同じ値で1件",
  byCategory(DTC.auditTokens(DTC.parseTokens("--a: 1rem; --b: 16px;"), "").issues, "重複").length === 1);
check("重複 1rem と 16px のどこでには元の値が出る",
  DTC.auditTokens(DTC.parseTokens("--a: 1rem; --b: 16px;"), "").issues
    .some((i) => i.category === "重複" && i.where.includes("1rem") && i.where.includes("16px")));
check("同名トークンは後の定義で上書きされる",
  DTC.parseTokens("--x: #fff; --x: #000;").length === 1 &&
  DTC.parseTokens("--x: #fff; --x: #000;")[0].value === "#000000");
check("セミコロンなしの行は次の行とつながらない",
  DTC.parseTokens("--a: #fff\n--b: 8px").length === 2);
// 参照
check("参照 fallback付きでも未定義は重大",
  DTC.auditTokens(DTC.parseTokens("--a: var(--nope, #fff);"), "").issues.some((i) => i.category === "参照" && i.severity === "error"));
check("参照 {group.token} 形式の未定義は重大",
  DTC.auditTokens(DTC.parseTokens("--a: {color.missing};"), "").issues.some((i) => i.category === "参照" && i.severity === "error"));
check("参照 {group.token} 形式の定義済みは指摘なし",
  byCategory(DTC.auditTokens(DTC.parseTokens("--color-base: #fff; --a: {color.base};"), "").issues, "参照").length === 0);
check("参照 {colors.blue.500} の3段形式も認識する",
  DTC.auditTokens(DTC.parseTokens("--colors-blue-500: #2563EB; --a: {colors.blue.500};"), "").issues
    .filter((i) => i.category === "参照").length === 0);
check("参照 {colors.blue.500} の未定義は重大",
  DTC.auditTokens(DTC.parseTokens("--a: {colors.blue.500};"), "").issues
    .some((i) => i.category === "参照" && i.severity === "error"));
check("コントラスト --on-surface は面の色として除外されない",
  DTC.auditTokens(DTC.parseTokens("--bg: #FFFFFF; --on-surface: #AAAAAA;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--on-surface"));
check("コントラスト --text-on-bg は面の色として除外されない",
  DTC.auditTokens(DTC.parseTokens("--bg: #FFFFFF; --text-on-bg: #AAAAAA;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--text-on-bg"));
check("コントラスト --surface-1 は面の色として除外される",
  !DTC.auditTokens(DTC.parseTokens("--bg: #E9EDF2; --surface-1: #FFFFFF;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--surface-1"));
check("コントラスト --color-bg は面の色として除外される",
  !DTC.auditTokens(DTC.parseTokens("--bg: #E9EDF2; --color-bg: #FFFFFF;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--color-bg"));
check("コントラスト --color-surface は面の色として除外される",
  !DTC.auditTokens(DTC.parseTokens("--bg: #E9EDF2; --color-surface: #FFFFFF;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--color-surface"));
check("コントラスト --button-bg は面の色として除外される",
  !DTC.auditTokens(DTC.parseTokens("--bg: #E9EDF2; --button-bg: #FFFFFF;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--button-bg"));
check("コントラスト --section-bg は面の色として除外される",
  !DTC.auditTokens(DTC.parseTokens("--bg: #E9EDF2; --section-bg: #FFFFFF;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--section-bg"));
check("コントラスト --surface-on-accent は文字色として監査される",
  DTC.auditTokens(DTC.parseTokens("--bg: #E9EDF2; --surface-on-accent: #FFFFFF;"), "bg").issues
    .some((i) => i.category === "コントラスト" && i.token === "--surface-on-accent"));

/* ---------- 8. DOM操作 ---------- */
const input = elements["token-input"];
const bgSelect = elements["bg-select"];
const summaryPanel = elements["summary-panel"];
const issuesList = elements["issues-list"];
const inputError = elements["input-error"];

// 空入力のエラー
input.value = "";
elements["audit-btn"].click();
check("空入力でエラー文言が出る", inputError.textContent.length > 0);
check("空入力で入力欄にフォーカスする", input._focused === true);

// サンプルボタン
elements["sample-btn"].click();
check("サンプルボタンで入力欄が埋まる", input.value.includes("--paper: #FFFFFF"));
check("サンプル後に背景候補が入る", bgSelect.children.length > 0);
check("背景の初期値は bg", bgSelect.value === "bg", "実測 " + bgSelect.value);

// 監査ボタン
elements["audit-btn"].click();
check("要約に「指摘 13件のうち 重大 2件・警告 11件・注意 0件」",
  summaryPanel.textContent.includes("指摘 13件のうち 重大 2件・警告 11件・注意 0件"),
  "実測: " + summaryPanel.textContent.slice(0, 120));
check("指摘の一覧が表示される", issuesList.textContent.includes("命名"));
check("初回監査で slide-in が付く", summaryPanel.classList.contains("slide-in"));
check("監査で localStorage に保存される", storage["design-token-checker-state"] !== undefined);

// 2回目の監査ではアニメーションを再生しない
summaryPanel.classList.remove("slide-in");
elements["audit-btn"].click();
check("2回目の監査で slide-in は再付与されない", !summaryPanel.classList.contains("slide-in"));

// 指摘0件の表示
input.value = "--blue-500: #2563EB;\n--color-text: var(--blue-500);";
elements["audit-btn"].click();
check("指摘0件で「指摘はありませんでした」",
  summaryPanel.textContent.includes("指摘はありませんでした"),
  "実測: " + summaryPanel.textContent.slice(0, 120));

// 復元（壊れた保存データ・正常な保存データ）
const brokenCtx = loadTool({ "design-token-checker-state": "{broken json" });
check("壊れた保存データでは空の状態から始まる",
  brokenCtx.elements["token-input"].value === "");
const goodCtx = loadTool({ "design-token-checker-state": JSON.stringify({ input: "--a: #fff;", bgName: "" }) });
check("保存データから入力が復元される",
  goodCtx.elements["token-input"].value === "--a: #fff;");

// HTMLの静的チェック（ゲート指摘の反映）
check("指摘の一覧の地は紙（--paper）",
  /\.issue-item\s*\{[^}]*background:\s*var\(--paper\)/.test(html));
check("要約パネルに太罫線がある",
  /\.summary-panel\s*\{[^}]*border-top:\s*3px solid var\(--ink\)/.test(html));
check("コピーボタンは副ボタンの見た目",
  html.includes('id="copy-btn" class="secondary-button"'));
check("空状態の監査ボタンは副ボタンの見た目",
  html.includes('id="empty-audit-btn" class="secondary-button"'));
check("塗りの主CTAは監査ボタン1つだけ",
  (html.match(/<button id="audit-btn" type="button">/g) || []).length === 1);
check("監査ボタンは副ボタンではない",
  !html.includes('id="audit-btn" class="secondary-button"'));
check("サンプルボタンとリセットボタンは副ボタン",
  html.includes('id="sample-btn" class="secondary-button"') &&
  html.includes('id="reset-btn" class="secondary-button"'));
check("ヒーローに不安解消の1行がある",
  html.includes("登録不要・端末内だけ・サンプル付き"));
check("h1に句点がない",
  !/<h1>[^<]*。<\/h1>/.test(html));

// コピー（成功）
elements["sample-btn"].click();
elements["audit-btn"].click();
(async () => {})(); // clipboardは非同期のため、click後に1ティック待つ
setTimeout(() => {
  elements["copy-btn"].click();
  setTimeout(() => {
    check("コピーでレポートがクリップボードに入る",
      clipboardText !== null && clipboardText.includes("指摘 13件"),
      clipboardText ? clipboardText.slice(0, 80) : "null");
    check("コピーボタンの文言が変わる",
      elements["copy-btn"].textContent.includes("コピーしました"));
    // コピー失敗時はフォールバックを表示
    clipboardShouldFail = true;
    clipboardText = null;
    elements["copy-btn"].click();
    setTimeout(() => {
      check("コピー失敗時にフォールバックを表示する",
        elements["report-fallback"].textContent.length > 0 || elements["report-fallback"].children.length > 0);
      // リセット
      clipboardShouldFail = false;
      confirmResult = true;
      elements["reset-btn"].click();
      check("リセットで入力欄が空になる", input.value === "");
      check("リセットで保存が消える", storage["design-token-checker-state"] === undefined);
      check("リセットで slide-in が外れる", !summaryPanel.classList.contains("slide-in"));
      // リセットのキャンセル
      input.value = "--a: #fff;";
      confirmResult = false;
      elements["reset-btn"].click();
      check("リセットのキャンセルで入力が残る", input.value === "--a: #fff;");
      confirmResult = true;
      finish();
    }, 50);
  }, 50);
}, 50);

function finish() {
  console.log(`\n${pass} passed, ${fail} failed (計 ${pass + fail} 項目)`);
  if (fail > 0) {
    console.log("失敗一覧:");
    for (const f of failures) console.log(" - " + f);
    process.exit(1);
  }
}
