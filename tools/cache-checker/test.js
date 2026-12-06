/* キャッシュ設定チェッカー 動作検証テスト
 * index.html 内の <script> を抽出して vm で実行し、DOMシム上で検証する。
 * 実行: node test.js （cache-checker フォルダ内で）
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

let selectedElement = null;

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
    offsetWidth: 0,
    name: "",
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
    append(...nodes) {
      for (const n of nodes) if (n) this.appendChild(n);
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
    removeAttribute(name) {
      delete this._attrs[name];
    },
    addEventListener(type, fn) {
      (this._listeners[type] = this._listeners[type] || []).push(fn);
    },
    dispatch(type, extra) {
      const event = Object.assign(
        { type, preventDefault() {}, currentTarget: this, target: this },
        extra || {}
      );
      (this._listeners[type] || []).forEach((fn) => fn(event));
    },
    click() {
      this.dispatch("click");
    },
    focus() {
      this._focused = true;
    },
    select() {
      this._selected = true;
      selectedElement = this;
    },
    reset() {},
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
  "checker-form", "url-input", "headers-input", "input-error", "result-panel",
  "empty-state", "summary-counts", "summary-conclusion", "findings-list",
  "recommendation-code", "recommendation-note", "report-preview",
  "hero-diagnose", "sample-button", "copy-recommendation", "copy-report",
  "reset-button", "input-section",
];
let clipboardText = null;
let clipboardShouldFail = false;
let execCommandShouldFail = false;
let fallbackClipboard = null;

function loadTool(prefill) {
  const elements = {};
  for (const id of IDS) elements[id] = makeElement("div", id);
  elements["checker-form"] = makeElement("form", "checker-form");
  elements["url-input"] = makeElement("input", "url-input");
  elements["headers-input"] = makeElement("textarea", "headers-input");
  elements["report-preview"] = makeElement("pre", "report-preview");

  // 資源種別ラジオ5つ
  const radios = {};
  for (const value of ["html", "hashed", "unhashed", "api", "other"]) {
    const r = makeElement("input", "");
    r.name = "resource-type";
    r.value = value;
    r.checked = value === "html";
    radios[value] = r;
  }

  const body = makeElement("body", "");
  const storage = Object.assign({}, prefill || {});
  const sandbox = {
    console,
    URL,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    document: {
      readyState: "complete",
      body,
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => makeElement(tag),
      createDocumentFragment: () => makeFragment(),
      querySelector: (sel) => {
        if (typeof sel !== "string" || !sel.includes('name="resource-type"')) return null;
        const valueMatch = sel.match(/\[value="([^"]+)"\]/);
        if (sel.includes(":checked")) {
          return Object.values(radios).find((r) => r.checked) || null;
        }
        if (valueMatch) return radios[valueMatch[1]] || null;
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: () => {},
      execCommand: (cmd) => {
        if (execCommandShouldFail) return false;
        if (cmd === "copy" && selectedElement) {
          fallbackClipboard = selectedElement.value;
          return true;
        }
        return false;
      },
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
  sandbox.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  vm.createContext(sandbox);
  vm.runInContext(scriptSrc, sandbox);

  if (!sandbox.window.CacheChecker) throw new Error("window.CacheChecker が公開されていません");
  return { elements, storage, sandbox, radios, CC: sandbox.window.CacheChecker };
}

const main = loadTool(null);
const elements = main.elements;
const storage = main.storage;
const CC = main.CC;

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
function ids(findings) {
  return findings.map((f) => f.id);
}
function sev(findings, id) {
  const f = findings.find((x) => x.id === id);
  return f ? f.severity : null;
}

const SAMPLE = [
  "HTTP/1.1 200 OK",
  "Cache-Control: max-age=600",
  'ETag: "6b05e9ab-24044a"',
  "Last-Modified: Tue, 24 Nov 2026 19:46:51 GMT",
  "Expires: Wed, 25 Nov 2026 16:53:12 GMT",
  "Vary: Accept-Encoding",
  "Date: Wed, 25 Nov 2026 16:43:12 GMT",
  "Age: 0",
].join("\n");

/* ---------- 1. 静的チェック ---------- */
check("外部リクエスト・fetch・eval・innerHTMLなし",
  !/fetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|innerHTML|eval\s*\(/.test(html));
check("外部リソース読み込みなし（src/href=http・@import・url(http)なし）",
  !/(src|href)\s*=\s*["']https?:|@import|url\(\s*https?:/.test(html));
check("box-shadowなし", !/box-shadow/.test(html));
check("グラデーションなし", !/linear-gradient|radial-gradient/.test(html));
check("ALL-CAPS見出しなし（text-transform: uppercaseなし）", !/text-transform:\s*uppercase/.test(html));
check("h1に句点がない", !/<h1>[^<]*。<\/h1>/.test(html));
check("DESIGN-v2固定6トークンが揃っている",
  ["--bg: #F5F5F7", "--paper: #FFFFFF", "--ink: #1D1D1F", "--sub: #6E6E73", "--line: #D2D2D7", "--accent: #0066CC"].every((c) => html.includes(c)));
check("トークン参照徹底（:rootの外に色リテラルなし）",
  !/(#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\()/.test(html.replace(/:root\s*\{[^}]*\}/, "")));
check("良好の記号は○（⭕なし）", !/⭕/.test(html));
check("主CTAは1つだけ",
  (html.match(/class="[^"]*primary-button[^"]*"/g) || []).length === 1);
check("h1はLinear headline 28px（30px・26px・700以上なし）",
  !/font-size:\s*(30|26)px/.test(html) && !/font-weight:\s*(700|800|900)/.test(html) && /h1\s*\{\s*font-size:\s*28px/.test(html));
check("font-sizeはLinear梯子（40／28／22／20／16／14／13／12px）だけ",
  (() => {
    const sizes = [...html.matchAll(/font-size:\s*(\d+)px/g)].map((m) => m[1]);
    return sizes.length > 0 && sizes.every((s) => ["40", "28", "22", "20", "16", "14", "13", "12"].includes(s));
  })());
check("エラー入力欄にaria-describedbyがある",
  /id="headers-input"[^>]*aria-describedby="input-error"/.test(html));
check("結果パネルのフェードアップアニメーションなし（即描画）",
  !/result-in|@keyframes/.test(html));
check("prefers-reduced-motion無効化規定が残っている",
  /@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(html));
check("summary-countsは左寄せかつtabular-nums",
  /\.summary-counts\s*\{[^}]*text-align:\s*left;[^}]*font-variant-numeric:\s*tabular-nums;/s.test(html));
check("フォーム送信ボタンは主ボタン見た目・リセットボタンはbutton-tertiary",
  /<button\s+class="submit-button"\s+type="submit">/.test(html) &&
  /<button\s+class="button-tertiary"\s+id="reset-button"/.test(html));
check("ラジオ入力のタップ領域は44x44pxを維持",
  /\.radio-option\s+input\[type="radio"\]\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/s.test(html));

/* ---------- 2. parseHeaders ---------- */
const ph = CC.parseHeaders(SAMPLE);
check("parseHeaders サンプルは7ヘッダー", Object.keys(ph.raw).length === 7, "実測 " + Object.keys(ph.raw).length);
check("parseHeaders ステータス行は無視される", !("http/1.1 200 ok" in ph.raw));
check("parseHeaders max-age=600", ph.directives["max-age"] === 600);
check("parseHeaders ETagあり・weakではない", ph.etag === '"6b05e9ab-24044a"' && ph.etagWeak === false);
check("parseHeaders Age=0（nullではない）", ph.age === 0);
check("parseHeaders Varyは小文字の配列", JSON.stringify(ph.vary) === '["accept-encoding"]');
check("parseHeaders 大文字小文字を区別しない",
  CC.parseHeaders("CACHE-CONTROL: NO-CACHE").directives["no-cache"] === true);
check("parseHeaders 重複ヘッダーは結合される",
  CC.parseHeaders("Cache-Control: no-cache\nCache-Control: max-age=60").directives["max-age"] === 60 &&
  CC.parseHeaders("Cache-Control: no-cache\nCache-Control: max-age=60").directives["no-cache"] === true);
check("parseHeaders 数値でないmax-ageは無視される",
  CC.parseHeaders("Cache-Control: max-age=abc").directives["max-age"] === null);
check("parseHeaders stale-while-revalidateを読む",
  CC.parseHeaders("Cache-Control: max-age=60, stale-while-revalidate=30").directives["stale-while-revalidate"] === 30);
check("parseHeaders weak ETagを検出する",
  CC.parseHeaders('ETag: W/"abc"').etagWeak === true);
check("parseHeaders コロンのない行は無視される",
  Object.keys(CC.parseHeaders("hello world\nCache-Control: no-cache").raw).length === 1);
check("parseHeaders 空入力は空", Object.keys(CC.parseHeaders("").raw).length === 0 && CC.parseHeaders("").cacheControl === null);
check("parseHeaders Pragmaを読む",
  CC.parseHeaders("Pragma: no-cache").pragma === "no-cache");

/* ---------- 3. auditHeaders — サンプル ---------- */
const sampleFindings = CC.auditHeaders(CC.parseHeaders(SAMPLE), "html");
check("監査 サンプルは注意1件のみ", JSON.stringify(ids(sampleFindings)) === '["R18"]',
  "実測 " + JSON.stringify(ids(sampleFindings)));
check("監査 サンプルR18は注意", sev(sampleFindings, "R18") === "note");
check("監査 サンプルにR8は出ない（ExpiresはDate＋max-ageと一致）", sev(sampleFindings, "R8") === null);
check("監査 サンプルにR11は出ない（Age=0）", sev(sampleFindings, "R11") === null);
check("監査 サンプルに良好は付かない（no-cacheなし）", sev(sampleFindings, "G1") === null);

/* ---------- 4. auditHeaders — ルール別 ---------- */
function audit(text, type) {
  return CC.auditHeaders(CC.parseHeaders(text), type);
}
check("R1 Cache-Control欠落は重大",
  JSON.stringify(ids(audit('ETag: "x"', "html"))) === '["R1"]');
check("R1＋R7 Cache-Controlも検証子もなし",
  JSON.stringify(ids(audit("Content-Type: text/html", "html"))) === '["R1","R7"]');
check("R2 HTML max-age=86400は重大（R18は出ない）",
  JSON.stringify(ids(audit("Cache-Control: max-age=86400\nETag: \"x\"", "html"))) === '["R2"]');
check("R2 境界 max-age=3600は重大",
  ids(audit("Cache-Control: max-age=3600\nETag: \"x\"", "html")).includes("R2"));
check("R2 境界 max-age=3599は重大ではない",
  !ids(audit("Cache-Control: max-age=3599\nETag: \"x\"", "html")).includes("R2"));
check("R2 immutableも重大",
  ids(audit("Cache-Control: max-age=60, immutable\nETag: \"x\"", "html")).includes("R2"));
check("R3 ハッシュ付きにno-cacheは重大（R5は出ない）",
  JSON.stringify(ids(audit("Cache-Control: no-cache", "hashed"))) === '["R3","R7"]');
check("R3 ハッシュ付き max-age=0は重大",
  ids(audit("Cache-Control: max-age=0", "hashed")).includes("R3"));
check("R4 Vary: * は重大（G1は出ない）",
  JSON.stringify(ids(audit("Cache-Control: no-cache\nETag: \"x\"\nVary: *", "html"))) === '["R4"]');
check("R5 ハッシュ付き max-age=86400は警告",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=86400\nETag: \"x\"", "hashed"))) === '["R5"]');
check("R5 ハッシュ付き immutableなし・max-age=31536000は警告",
  ids(audit("Cache-Control: public, max-age=31536000\nETag: \"x\"", "hashed")).includes("R5"));
check("G2 ハッシュ付き immutable＋max-age=31536000は良好のみ",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=31536000, immutable\nETag: \"x\"", "hashed"))) === '["G2"]');
check("G1 HTML no-cache＋ETagは良好のみ",
  JSON.stringify(ids(audit("Cache-Control: no-cache\nETag: \"x\"", "html"))) === '["G1"]');
check("G1 Last-Modifiedだけでも良好",
  ids(audit("Cache-Control: no-cache\nLast-Modified: Tue, 24 Nov 2026 19:46:51 GMT", "html")).includes("G1"));
check("R6 HTML max-ageあり・検証子なしは警告（R7・R18は出ない）",
  JSON.stringify(ids(audit("Cache-Control: max-age=600", "html"))) === '["R6"]');
check("R7はG2が成り立つとき出ない",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=31536000, immutable", "hashed"))) === '["G2"]');
check("R11はmax-age=0のとき出ない",
  JSON.stringify(ids(audit("Cache-Control: max-age=0\nAge: 0\nETag: \"x\"", "html"))) === '["R17"]');
check("G1はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: no-cache, no-store, must-revalidate\nETag: \"x\"", "html"))) === '["R12"]');
check("G2はno-cacheがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=31536000, immutable, no-cache", "hashed"))) === '["R3","R7"]');
check("G2はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=31536000, immutable, no-store", "hashed"))) === '["R12"]');
check("R2が出たときR6は出ない",
  JSON.stringify(ids(audit("Cache-Control: max-age=86400", "html"))) === '["R2"]');
check("R2はno-cacheがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: no-cache, max-age=86400\nETag: \"x\"", "html"))) === '["G1"]');
check("R2はimmutableだけでも出る",
  JSON.stringify(ids(audit("Cache-Control: immutable\nETag: \"x\"", "html"))) === '["R2"]');
check("R12だけが出る（no-store＋max-age＝600・検証子あり）",
  JSON.stringify(ids(audit("Cache-Control: no-store, max-age=600\nETag: \"x\"", "html"))) === '["R12"]');
check("R12だけが出る（no-store＋max-age＝86400）",
  JSON.stringify(ids(audit("Cache-Control: no-store, max-age=86400\nETag: \"x\"", "html"))) === '["R12"]');
check("R12だけが出る（no-store＋max-age＝600・検証子なし）",
  JSON.stringify(ids(audit("Cache-Control: no-store, max-age=600", "html"))) === '["R12"]');
check("R11はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: no-store, max-age=600\nAge: 700\nETag: \"x\"", "html"))) === '["R12"]');
check("R17はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: no-store, max-age=0", "html"))) === '["R12"]');
check("R5はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: no-store", "hashed"))) === '["R12"]');
check("R10はR9があるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: public\nVary: Cookie", "api"))) === '["R7","R9"]');
check("R10はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: public, no-store", "api"))) === '["G3"]');
check("G2は重大があるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=31536000, immutable\nVary: *\nETag: \"x\"", "hashed"))) === '["R4"]');
check("G3は重大があるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: private, no-cache\nVary: *", "api"))) === '["R4","R7"]');
check("R12の直し方は資源種別の推奨設定に従う",
  (() => {
    const f = audit("Cache-Control: public, max-age=31536000, immutable, no-store", "hashed").find((x) => x.id === "R12");
    return f && f.fix.includes("public, max-age=31536000, immutable") && !f.fix.includes("no-cache");
  })());
check("R17はR3が出たとき出ない",
  JSON.stringify(ids(audit("Cache-Control: max-age=0", "hashed"))) === '["R3","R7"]');
check("R5はR1が出たとき出ない",
  JSON.stringify(ids(audit("Content-Type: text/html", "hashed"))) === '["R1","R7"]');
check("R7 ETagもLast-Modifiedもなしは警告",
  ids(audit("Cache-Control: no-cache", "html")).includes("R7"));
check("R8 Expiresが過去は警告",
  JSON.stringify(ids(audit("Cache-Control: no-cache\nETag: \"x\"\nExpires: Wed, 01 Jan 2020 00:00:00 GMT\nDate: Wed, 25 Nov 2026 16:43:12 GMT", "html"))) === '["R8","G1"]');
check("R9 Vary: Cookie＋publicは警告",
  ids(audit("Cache-Control: public, max-age=60\nETag: \"x\"\nVary: Accept-Encoding, Cookie", "html")).includes("R9"));
check("R9 Vary: Cookieだけ（publicなし）は出ない",
  !ids(audit("Cache-Control: private, max-age=60\nETag: \"x\"\nVary: Cookie", "html")).includes("R9"));
check("R10 APIにpublicは警告",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=60\nETag: \"x\"", "api"))) === '["R10"]');
check("G3 API privateは良好のみ",
  JSON.stringify(ids(audit("Cache-Control: private, no-cache\nETag: \"x\"", "api"))) === '["G3"]');
check("G3 API no-storeは良好のみ",
  JSON.stringify(ids(audit("Cache-Control: no-store", "api"))) === '["G3"]');
check("R11 Age=max-ageは警告",
  ids(audit("Cache-Control: max-age=60\nAge: 60\nETag: \"x\"", "html")).includes("R11"));
check("R11 Age<max-ageは出ない",
  !ids(audit("Cache-Control: max-age=60\nAge: 59\nETag: \"x\"", "html")).includes("R11"));
check("R12 機密でない資源のno-storeは警告（R7はno-store時は出ない）",
  JSON.stringify(ids(audit("Cache-Control: no-store", "html"))) === '["R12"]');
check("R13 stale-while-revalidateにmax-ageなしは注意",
  JSON.stringify(ids(audit("Cache-Control: stale-while-revalidate=30\nETag: \"x\"", "html"))) === '["R13"]');
check("R14 Pragma: no-cacheは注意",
  ids(audit("Pragma: no-cache\nCache-Control: no-cache\nETag: \"x\"", "html")).includes("R14"));
check("R15 s-maxageだけは注意",
  JSON.stringify(ids(audit("Cache-Control: s-maxage=600\nETag: \"x\"", "html"))) === '["R15"]');
check("R10はprivateがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: public, private, no-cache", "api"))) === '["R7","G3"]');
check("R13はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: no-store, stale-while-revalidate=30", "html"))) === '["R12"]');
check("R15はno-storeがあるとき出ない",
  JSON.stringify(ids(audit("Cache-Control: no-store, s-maxage=600", "html"))) === '["R12"]');
check("R9があるときG1は出ない",
  JSON.stringify(ids(audit("Cache-Control: public, no-cache\nETag: \"x\"\nVary: Cookie", "html"))) === '["R9"]');
check("R9があるときG2は出ない",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=31536000, immutable\nVary: Cookie", "hashed"))) === '["R9"]');
check("R9があるときG3は出ない",
  JSON.stringify(ids(audit("Cache-Control: public, private, no-cache\nVary: Cookie", "api"))) === '["R7","R9"]');
check("G2はpublicがないと出ない",
  JSON.stringify(ids(audit("Cache-Control: private, max-age=31536000, immutable", "hashed"))) === '["R7"]');
check("R7とG3は別の側面なので併発する",
  JSON.stringify(ids(audit("Cache-Control: private, max-age=60", "api"))) === '["R7","G3"]');
check("R13とG1は別の側面なので併発する",
  JSON.stringify(ids(audit("Cache-Control: no-cache, stale-while-revalidate=30\nETag: \"x\"", "html"))) === '["R13","G1"]');
check("R16 weak ETagは注意",
  ids(audit("Cache-Control: no-cache\nETag: W/\"abc\"", "html")).includes("R16"));
check("R17 max-age=0にmust-revalidateなしは注意",
  JSON.stringify(ids(audit("Cache-Control: max-age=0\nETag: \"x\"", "html"))) === '["R17"]');
check("R17 max-age=0＋must-revalidateは出ない",
  JSON.stringify(ids(audit("Cache-Control: max-age=0, must-revalidate\nETag: \"x\"", "html"))) === '[]');
check("R18 HTML max-ageあり・no-cacheなしは注意",
  ids(audit("Cache-Control: max-age=600\nETag: \"x\"", "html")).includes("R18"));
check("指摘0件の組み合わせ（unhashedの推奨設定）",
  JSON.stringify(ids(audit("Cache-Control: public, max-age=3600, must-revalidate\nETag: \"x\"", "unhashed"))) === '[]');
check("other種別はG1・R18の対象外",
  JSON.stringify(ids(audit("Cache-Control: no-cache\nETag: \"x\"", "other"))) === '[]');
check("指摘の4要素がすべてある",
  sampleFindings.every((f) => f.what && f.where && f.why && f.fix));
check("指摘の見出しに句点がない",
  sampleFindings.every((f) => !/。$/.test(f.title)));

/* ---------- 5. prescriptionFor / formatReport ---------- */
check("処方箋 html", CC.prescriptionFor("html") === "Cache-Control: no-cache, must-revalidate");
check("処方箋 hashed", CC.prescriptionFor("hashed") === "Cache-Control: public, max-age=31536000, immutable");
check("処方箋 unhashed", CC.prescriptionFor("unhashed") === "Cache-Control: public, max-age=3600, must-revalidate");
check("処方箋 api", CC.prescriptionFor("api") === "Cache-Control: private, no-cache");
check("処方箋 other", CC.prescriptionFor("other") === "Cache-Control: no-cache, must-revalidate");
check("処方箋 不明な種別はother扱い", CC.prescriptionFor("xxx") === "Cache-Control: no-cache, must-revalidate");
const report = CC.formatReport({
  date: "2026/11/26 1:39:00",
  url: "https://fairblue.github.io/",
  resourceType: "html",
  findings: sampleFindings,
  conclusion: "HTMLの更新が最大10分遅れます。",
  recommendation: CC.prescriptionFor("html"),
});
check("レポートにURLが入る", report.includes("https://fairblue.github.io/"));
check("レポートに要約の件数が入る", report.includes("重大0件・警告0件・注意1件・良好0件"));
check("レポートに指摘と対処が入る", report.includes("△ 注意") && report.includes("どう直すか"));
check("レポートに推奨設定が入る", report.includes("Cache-Control: no-cache, must-revalidate"));

/* ---------- 6. DOM操作 ---------- */
const input = elements["headers-input"];
const urlInput = elements["url-input"];
const inputError = elements["input-error"];
const resultPanel = elements["result-panel"];
const emptyState = elements["empty-state"];
const summaryConclusion = elements["summary-conclusion"];
const findingsList = elements["findings-list"];

// 空入力のエラー
input.value = "";
elements["checker-form"].dispatch("submit");
check("空入力でエラー文言が出る", inputError.textContent.includes("ヘッダーが空です"));
check("空入力で入力欄にフォーカスする", input._focused === true);
check("空入力エラーでaria-invalid=trueが付く", input.getAttribute("aria-invalid") === "true");

// 読める行なしのエラー
input.value = "hello world\nfoo bar";
elements["checker-form"].dispatch("submit");
check("読める行なしでエラー文言が出る", inputError.textContent.includes("読めるヘッダー行がありません"));

// ヒーローボタン（空入力→エラー＋フォーカス、入力あり→診断）
input.value = "";
input._focused = false;
elements["hero-diagnose"].click();
check("ヒーローボタンで空入力のエラー文言が出る", inputError.textContent.includes("ヘッダーが空です"));
check("ヒーローボタンで入力欄にフォーカスする", input._focused === true);
input.value = SAMPLE;
elements["hero-diagnose"].click();
check("ヒーローボタンで入力ありの診断が走る",
  summaryConclusion.textContent.includes("注意1件") && resultPanel.hidden === false);
check("正常診断でaria-invalidが解除される", input.getAttribute("aria-invalid") === null);

// サンプルボタン
elements["sample-button"].click();
check("サンプルボタンでURLが入る", urlInput.value === "https://fairblue.github.io/");
check("サンプルボタンでヘッダーが入る", input.value.includes("Cache-Control: max-age=600"));
check("サンプル診断の要約に注意1件", summaryConclusion.textContent.includes("注意1件"),
  "実測: " + summaryConclusion.textContent);
check("サンプル診断の結論は10分遅れ", summaryConclusion.textContent.includes("最大10分遅れます"));
check("指摘の一覧にR18が出る", findingsList.textContent.includes("HTMLはno-cache"));
check("指摘のどこでに実際の値が出る", findingsList.textContent.includes("Cache-Control: max-age=600"));
check("指摘に4要素のラベルが出る",
  findingsList.textContent.includes("何が") && findingsList.textContent.includes("どう直すか"));
check("診断で結果パネルが表示される", resultPanel.hidden === false);
check("初回診断で result-panel クラスが付く", resultPanel.classList.contains("result-panel"));
check("診断で localStorage に保存される", storage["cache-checker-last"] !== undefined);
check("推奨設定が表示される",
  elements["recommendation-code"].textContent === "Cache-Control: no-cache, must-revalidate");

// 重大があるとき結論は重大を優先する
input.value = "Vary: *\nCache-Control: max-age=600\nETag: \"x\"";
elements["checker-form"].dispatch("submit");
check("重大があるとき結論は重大を優先する",
  summaryConclusion.textContent.includes("Varyに*が指定されています"));

// 良好のみのとき結論は良好の見出し
input.value = "Cache-Control: no-cache\nETag: \"x\"";
elements["checker-form"].dispatch("submit");
check("良好のみのとき結論は良好の見出し",
  summaryConclusion.textContent.includes("HTMLの再検証設定が適切です"));

// 保存時にURLのクエリとユーザー情報が除かれる
urlInput.value = "https://example.com/path?token=abc123";
input.value = SAMPLE;
elements["checker-form"].dispatch("submit");
check("保存時にURLのクエリが除かれる",
  JSON.parse(storage["cache-checker-last"]).url === "https://example.com/path");
urlInput.value = "https://user:pass@example.com/";
elements["checker-form"].dispatch("submit");
check("保存時にURLのユーザー情報が除かれる",
  JSON.parse(storage["cache-checker-last"]).url === "https://example.com/");
urlInput.value = "example.com/?token=abc";
elements["checker-form"].dispatch("submit");
check("スキームなしURLでもクエリが除かれる",
  JSON.parse(storage["cache-checker-last"]).url === "example.com/");
urlInput.value = "user:pass@example.com/path";
elements["checker-form"].dispatch("submit");
check("スキームなしURLでもユーザー情報が除かれる",
  JSON.parse(storage["cache-checker-last"]).url === "example.com/path");
urlInput.value = "ftp://u:p@host/x";
elements["checker-form"].dispatch("submit");
check("http／https以外でもURLのユーザー情報が除かれる",
  JSON.parse(storage["cache-checker-last"]).url === "ftp://host/x");
urlInput.value = "//u:p@host/";
elements["checker-form"].dispatch("submit");
check("スキームなし相対URLでもユーザー情報が除かれる",
  JSON.parse(storage["cache-checker-last"]).url === "host/");
// 保存時に機密ヘッダー行が除かれる
input.value = "Cache-Control: max-age=600\nETag: \"x\"\nSet-Cookie: session=abc123\nAuthorization: Bearer secret\nProxy-Authorization: Basic abc\nX-API-Key: secret-key\nX-Auth-Token: tok123\nWWW-Authenticate: Basic\nX-Session-Id: abc\nX-Secret: s\nApi-Key: k\nSet-Cookie2: x";
elements["checker-form"].dispatch("submit");
const savedAfterCookie = JSON.parse(storage["cache-checker-last"]);
check("保存時にSet-CookieとAuthorizationが除かれる",
  !savedAfterCookie.headersText.includes("Set-Cookie") &&
  !savedAfterCookie.headersText.includes("Authorization") &&
  !savedAfterCookie.headersText.includes("Proxy-Authorization") &&
  !savedAfterCookie.headersText.includes("X-API-Key") &&
  !savedAfterCookie.headersText.includes("X-Auth-Token") &&
  !savedAfterCookie.headersText.includes("WWW-Authenticate") &&
  !savedAfterCookie.headersText.includes("X-Session-Id") &&
  !savedAfterCookie.headersText.includes("X-Secret") &&
  !savedAfterCookie.headersText.includes("Api-Key") &&
  savedAfterCookie.headersText.includes("Cache-Control: max-age=600"));

// 2回目の診断でもクラスは付いたまま
elements["sample-button"].click();
check("2回目の診断でも result-panel クラスが付く", resultPanel.classList.contains("result-panel"));

// 復元（壊れた保存データ・正常な保存データ）
const brokenCtx = loadTool({ "cache-checker-last": "{broken json" });
check("壊れた保存データでは空の状態から始まる",
  brokenCtx.elements["headers-input"].value === "");
const goodCtx = loadTool({
  "cache-checker-last": JSON.stringify({
    url: "https://fairblue.github.io/",
    resourceType: "html",
    headersText: SAMPLE,
    date: "2026/11/26 1:39:00",
    conclusion: "HTMLの更新が最大10分遅れます。",
    findings: sampleFindings,
  }),
});
check("保存データからヘッダーが復元される",
  goodCtx.elements["headers-input"].value.includes("Cache-Control: max-age=600"));
check("保存データから結果が復元される",
  goodCtx.elements["summary-conclusion"].textContent.includes("注意1件"));

// 復元は保存された指摘を使わず再監査する
const staleCtx = loadTool({
  "cache-checker-last": JSON.stringify({
    url: "https://fairblue.github.io/",
    resourceType: "html",
    headersText: SAMPLE,
    date: "2026/11/26 1:39:00",
    conclusion: "古い結論です。",
    findings: [{ id: "R99", severity: "critical", title: "古い指摘", what: "古い", where: "x", why: "y", fix: "z" }],
  }),
});
check("復元は保存された指摘を使わず再監査する",
  staleCtx.elements["summary-conclusion"].textContent.includes("最大10分遅れます") &&
  !staleCtx.elements["findings-list"].textContent.includes("古い指摘"));

// 空の保存ヘッダーでは復元しない
const emptyCtx = loadTool({
  "cache-checker-last": JSON.stringify({
    url: "https://fairblue.github.io/",
    resourceType: "html",
    headersText: "",
    date: "2026/11/26 2:45:00",
  }),
});
check("空の保存ヘッダーでは復元しない",
  emptyCtx.elements["headers-input"].value === "" &&
  emptyCtx.elements["summary-conclusion"].textContent === "");

// コピー（成功）
elements["sample-button"].click();
setTimeout(() => {
  elements["copy-recommendation"].click();
  setTimeout(() => {
    check("推奨設定のコピーでクリップボードに入る",
      clipboardText === "Cache-Control: no-cache, must-revalidate",
      clipboardText ? clipboardText.slice(0, 80) : "null");
    check("コピーボタンの文言が変わる",
      elements["copy-recommendation"].textContent.includes("コピーしました"));
    elements["copy-report"].click();
    setTimeout(() => {
      check("レポートのコピーで要約が入る",
        clipboardText !== null && clipboardText.includes("注意1件"),
        clipboardText ? clipboardText.slice(0, 80) : "null");
      // コピー失敗時はフォールバック
      clipboardShouldFail = true;
      clipboardText = null;
      fallbackClipboard = null;
      elements["copy-report"].click();
      setTimeout(() => {
        check("コピー失敗時にフォールバックでコピーされる",
          fallbackClipboard !== null && fallbackClipboard.includes("注意1件"),
          fallbackClipboard ? fallbackClipboard.slice(0, 80) : "null");
        // フォールバックも失敗したときは失敗文言が出る
        execCommandShouldFail = true;
        fallbackClipboard = null;
        elements["copy-report"].click();
        setTimeout(() => {
          check("コピー失敗時に失敗文言が出る",
            elements["copy-report"].textContent.includes("コピーできませんでした"));
          execCommandShouldFail = false;
          // リセット
          clipboardShouldFail = false;
          elements["reset-button"].click();
          check("リセットで入力欄が空になる", input.value === "" && urlInput.value === "");
          check("リセットで保存が消える", storage["cache-checker-last"] === undefined);
          check("リセットで結果が隠れる", resultPanel.hidden === true);
          check("リセットで空状態が戻る", emptyState.hidden === false);
          check("リセットで result-panel クラスが外れる", !resultPanel.classList.contains("result-panel"));
          finish();
        }, 50);
      }, 50);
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
