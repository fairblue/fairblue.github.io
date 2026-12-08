/* WebSocket接続診断ツール 動作検証テスト
 * index.html 内の <script> を抽出して vm で実行し、DOMシム＋FakeWebSocket上で検証する。
 * 実行: node test.js （websocket-checker フォルダ内で）
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const htmlFile = process.argv[2] || "index.html";
const html = fs.readFileSync(path.join(__dirname, htmlFile), "utf-8");
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) {
  console.error("FAIL: <script> が見つかりません");
  process.exit(1);
}
const scriptSrc = scriptMatch[1];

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
    _attrs: {},
    classList: null,
    style: {},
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
    },
    reset() {},
  };
  el.classList = makeClassList();
  return el;
}

function makeFragment() {
  return { _isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; } };
}

const ELEMENT_TAGS = {
  "diagnose-form": "form",
  "url-input": "input", "subprotocol-input": "input",
  "timeout-input": "input", "echowait-input": "input",
  "message-input": "textarea",
  "diagnose-button": "button", "sample-button": "button",
  "empty-sample-button": "button", "disconnect-button": "button",
  "reset-button": "button", "copy-button": "button",
  "timeline-list": "ul", "findings-list": "div",
  "report-output": "pre", "response-output": "pre",
};

const elements = {};
function getElement(id) {
  if (!elements[id]) elements[id] = makeElement(ELEMENT_TAGS[id] || "div", id);
  return elements[id];
}

const storage = {
  _map: new Map(),
  getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
  setItem(k, v) { this._map.set(k, String(v)); },
  removeItem(k) { this._map.delete(k); },
  clear() { this._map.clear(); },
};

const clipboardWrites = [];
const navigatorStub = {
  clipboard: {
    writeText(text) {
      clipboardWrites.push(text);
      return Promise.resolve();
    },
  },
};

const locationStub = { protocol: "file:" };

/* ---------- FakeWebSocket ---------- */
class FakeWebSocket {
  static instances = [];
  static throwNext = false;
  static reset() { FakeWebSocket.instances = []; FakeWebSocket.throwNext = false; }
  constructor(url, protocols) {
    // 生成時失敗の再現用（new WebSocket() が例外を投げる場合）。
    if (FakeWebSocket.throwNext) {
      FakeWebSocket.throwNext = false;
      throw new Error("WebSocket を作れませんでした");
    }
    this.url = url;
    this.protocols = protocols;
    this.protocol = "";
    this.readyState = 0;
    this.sent = [];
    this.closeCalled = false;
    this.closeCodeArg = null;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    FakeWebSocket.instances.push(this);
  }
  send(data) { this.sent.push(data); }
  close(code) { this.closeCalled = true; this.closeCodeArg = code; this.readyState = 3; }
  emitOpen() { this.readyState = 1; if (this.onopen) this.onopen({}); }
  emitMessage(data) { if (this.onmessage) this.onmessage({ data }); }
  emitError() { if (this.onerror) this.onerror({}); }
  emitClose(code, reason) {
    this.readyState = 3;
    if (this.onclose) this.onclose({ code, reason: reason || "" });
  }
}

function buildSandbox() {
  const sandbox = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    performance,
    Date,
    URL,
    JSON,
    Math,
    Promise,
    navigator: navigatorStub,
    location: locationStub,
    localStorage: storage,
    WebSocket: FakeWebSocket,
  };
  sandbox.window = sandbox;
  sandbox.document = {
    getElementById: (id) => getElement(id),
    createElement: (tag) => makeElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text == null ? "" : text), parent: null }),
    createDocumentFragment: () => makeFragment(),
    createRange: () => ({
      selectNodeContents() {},
    }),
  };
  sandbox.window.getSelection = () => ({
    removeAllRanges() {},
    addRange() {},
  });
  sandbox.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  vm.createContext(sandbox);
  vm.runInContext(scriptSrc, sandbox, { filename: "index-script.js" });
  if (!sandbox.window.WebSocketChecker) throw new Error("window.WebSocketChecker が公開されていません");
  return { elements, storage, sandbox, WC: sandbox.window.WebSocketChecker };
}

function findByTag(root, tag) {
  const out = [];
  const walk = (node) => {
    if (!node || !node.children) return;
    for (const child of node.children) {
      if (child.tagName === tag) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function resetInputs(ctx) {
  FakeWebSocket.reset();
  clipboardWrites.length = 0;
  ctx.storage.clear();
  locationStub.protocol = "file:";
  const e = new Proxy(ctx.elements, { get: (t, id) => getElement(id) });
  e["url-input"].value = "ws://127.0.0.1:8000/ws/chat/lobby/";
  e["subprotocol-input"].value = "";
  e["timeout-input"].value = "10";
  e["echowait-input"].value = "5";
  e["message-input"].value = '{"message": "Hello"}';
  e["error-box"].textContent = "";
  e["error-box"].hidden = true;
  e["summary-conclusion"].textContent = "";
  e["connect-time-value"].textContent = "";
  e["echo-time-value"].textContent = "";
  e["close-code-value"].textContent = "";
  e["timeline-list"].children = [];
  e["findings-list"].children = [];
  e["report-output"].textContent = "";
  e["response-output"].textContent = "";
  e["response-section"].hidden = true;
  e["empty-state"].hidden = false;
  e["result-content"].hidden = true;
  e["disconnect-button"].disabled = true;
  locationStub.protocol = "file:";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- テストランナー ---------- */
let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("PASS " + name);
  } else {
    fail++;
    failures.push(name);
    console.log("FAIL " + name + (extra ? " — " + extra : ""));
  }
}
function eq(name, actual, expected) {
  check(name, actual === expected, "actual=" + JSON.stringify(actual) + " expected=" + JSON.stringify(expected));
}
function has(name, text, sub) {
  check(name, String(text).includes(sub), "missing: " + sub);
}
function notHas(name, text, sub) {
  check(name, !String(text).includes(sub), "unexpected: " + sub);
}

async function main() {
  /* ---- 静的チェック ---- */
  check("scriptタグは1つだけ", (html.match(/<script>/g) || []).length === 1);
  check("fetch( を使わない", !/fetch\s*\(/.test(html));
  check("XMLHttpRequest を使わない", !/XMLHttpRequest/.test(html));
  check("sendBeacon を使わない", !/sendBeacon/.test(html));
  check("eval( を使わない", !/eval\s*\(/.test(html));
  check("innerHTML を使わない", !/innerHTML/.test(html));
  check("document.write を使わない", !/document\.write/.test(html));
  check("new window.WebSocket で接続する", /new window\.WebSocket/.test(html));
  check("lang=ja", /<html lang="ja">/.test(html));
  check("印刷用CSSがある", /@media print/.test(html));
  check("reduced-motion対応がある", /prefers-reduced-motion/.test(html));
  check("close(1000) で閉じる", /close\(1000\)/.test(html));
  check("「切断コード」の表記は無い", !/切断コード/.test(html));
  check("警告の指摘に淡い赤地がある", /severity-warning[\s\S]{0,300}rgba\(184, 50, 36, 0\.08\)/.test(html));
  check("良好の青は見出しだけに付く", /\.finding\.severity-good \.finding-heading/.test(html));

  const ctx = buildSandbox();
  const WC = ctx.WC;
  const e = ctx.elements;

  /* ---- validateUrl ---- */
  eq("validateUrl: ws:// はOK", WC.validateUrl("ws://127.0.0.1:8000/ws/chat/lobby/"), null);
  eq("validateUrl: wss:// はOK", WC.validateUrl("wss://example.com/socket"), null);
  has("validateUrl: http:// は直し方を示す", WC.validateUrl("http://example.com/socket"), "ws(s):// に直してください");
  has("validateUrl: https:// は直し方を示す", WC.validateUrl("https://example.com/socket"), "ws(s):// に直してください");
  has("validateUrl: スキーム無しは形式エラー", WC.validateUrl("example.com/socket"), "形式が正しくありません");
  has("validateUrl: 空文字は形式エラー", WC.validateUrl(""), "形式が正しくありません");
  has("validateUrl: ホスト無しは形式エラー", WC.validateUrl("ws://"), "形式が正しくありません");
  eq("validateUrl: 前後の空白は許容", WC.validateUrl("  ws://example.com/x  "), null);
  eq("validateUrl: ポート付きはOK", WC.validateUrl("ws://example.com:8080/ws"), null);

  /* ---- isMixedContentBlocked ---- */
  check("mixed: httpsページ＋ws:// はブロック", WC.isMixedContentBlocked("https:", "ws://example.com/x"));
  check("mixed: httpsページ＋wss:// はOK", !WC.isMixedContentBlocked("https:", "wss://example.com/x"));
  check("mixed: file://＋ws:// はOK", !WC.isMixedContentBlocked("file:", "ws://127.0.0.1:8000/ws/"));
  check("mixed: httpページ＋ws:// はOK", !WC.isMixedContentBlocked("http:", "ws://example.com/x"));
  check("mixed: httpsページ＋ws://127.0.0.1 は試す", !WC.isMixedContentBlocked("https:", "ws://127.0.0.1:8000/ws/chat/lobby/"));
  check("mixed: httpsページ＋ws://localhost は試す", !WC.isMixedContentBlocked("https:", "ws://localhost:8000/ws/"));
  check("mixed: httpsページ＋ws://[::1] は試す", !WC.isMixedContentBlocked("https:", "ws://[::1]:8000/ws/"));
  check("mixed: httpsページ＋ws://127.0.0.2 は試す", !WC.isMixedContentBlocked("https:", "ws://127.0.0.2:8000/ws/"));
  check("mixed: httpsページ＋ws://128.0.0.1 はブロック", WC.isMixedContentBlocked("https:", "ws://128.0.0.1:8000/ws/"));

  /* ---- sanitizeUrlForStorage ---- */
  eq("sanitize: 通常URLはそのまま", WC.sanitizeUrlForStorage("ws://example.com/socket"), "ws://example.com/socket");
  check("sanitize: ユーザー情報を除く", !WC.sanitizeUrlForStorage("ws://user:pass123@example.com/socket").includes("pass123"));
  check("sanitize: tokenクエリを除く", !WC.sanitizeUrlForStorage("wss://example.com/s?token=abc123&room=1").includes("abc123"));
  check("sanitize: token除去後もroomは残る", WC.sanitizeUrlForStorage("wss://example.com/s?token=abc123&room=1").includes("room=1"));
  check("sanitize: authクエリを除く", !WC.sanitizeUrlForStorage("wss://example.com/s?auth=xyz").includes("xyz"));
  check("sanitize: 無効URLはnull（保存しない）", WC.sanitizeUrlForStorage("not a url") === null);
  eq("sanitize: ユーザー名・パスワード両方を除く", WC.sanitizeUrlForStorage("ws://user:pass@example.com/"), "ws://example.com/");
  eq("sanitize: フラグメントを除く", WC.sanitizeUrlForStorage("ws://example.com/s#secret"), "ws://example.com/s");
  check("sanitize: jwtクエリを除く", !WC.sanitizeUrlForStorage("wss://example.com/s?jwt=abc123&room=1").includes("abc123"));
  check("sanitize: X-Amz-Signatureを除く", !WC.sanitizeUrlForStorage("wss://example.com/s?X-Amz-Signature=xyz&room=1").includes("xyz"));
  check("sanitize: signatureクエリを除く", !WC.sanitizeUrlForStorage("wss://example.com/s?signature=xyz").includes("xyz"));
  check("sanitize: credentialクエリを除く", !WC.sanitizeUrlForStorage("wss://example.com/s?credential=xyz").includes("xyz"));
  check("sanitize: ticketクエリを除く", !WC.sanitizeUrlForStorage("wss://example.com/s?ticket=xyz").includes("xyz"));
  check("sanitize表示: フラグメントを除く", !WC.sanitizeUrlForDisplay("ws://example.com/s#secret").includes("secret"));
  check("sanitize表示: tokenクエリを除く", !WC.sanitizeUrlForDisplay("wss://example.com/s?token=abc123&room=1").includes("abc123"));
  check("sanitize表示: 無効URLでもtokenを除く", !WC.sanitizeUrlForDisplay("ws://user:pass@example.com:bad port/?token=abc123").includes("abc123"));
  eq("sanitizeサブプロトコル: 通常値はそのまま", WC.sanitizeSubprotocolForStorage("chat"), "chat");
  eq("sanitizeサブプロトコル: Bearerは空にする", WC.sanitizeSubprotocolForStorage("Bearer abc123"), "");
  eq("sanitizeサブプロトコル: JWT形は空にする", WC.sanitizeSubprotocolForStorage("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"), "");
  eq("sanitizeサブプロトコル: 長すぎる値は空にする", WC.sanitizeSubprotocolForStorage("x".repeat(100)), "");
  eq("sanitizeサブプロトコル: 英数字だけの32文字は空にする", WC.sanitizeSubprotocolForStorage("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4"), "");
  eq("sanitizeサブプロトコル: base64風の長い値は空にする", WC.sanitizeSubprotocolForStorage("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4+/=="), "");
  eq("sanitizeサブプロトコル: 英数字だけの31文字は残る", WC.sanitizeSubprotocolForStorage("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d"), "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d");
  eq("sanitizeサブプロトコル: 普通の名前は残る", WC.sanitizeSubprotocolForStorage("graphql-ws"), "graphql-ws");

  /* ---- closeCodeMeaning ---- */
  has("closeCode: 1000 正常終了", WC.closeCodeMeaning(1000), "正常終了");
  has("closeCode: 1001 going away", WC.closeCodeMeaning(1001), "going away");
  has("closeCode: 1006 異常終了", WC.closeCodeMeaning(1006), "異常終了");
  has("closeCode: 1011 サーバー内部エラー", WC.closeCodeMeaning(1011), "サーバー内部エラー");
  has("closeCode: 1002 プロトコルエラー", WC.closeCodeMeaning(1002), "プロトコルエラー");
  has("closeCode: 1009 メッセージ過大", WC.closeCodeMeaning(1009), "メッセージ過大");
  has("closeCode: 1010 必須拡張", WC.closeCodeMeaning(1010), "必須拡張");
  has("closeCode: 未定義はその旨", WC.closeCodeMeaning(9999), "未定義");
  has("closeCode: 1005 コードなし", WC.closeCodeMeaning(1005), "コードなし");
  has("closeCode: 1012 サービス再起動", WC.closeCodeMeaning(1012), "再起動");
  has("closeCode: 1013 再試行", WC.closeCodeMeaning(1013), "再試行");
  has("closeCode: 1014 ゲートウェイ", WC.closeCodeMeaning(1014), "ゲートウェイ");
  has("closeCode: 1015 TLS", WC.closeCodeMeaning(1015), "TLS");

  /* ---- buildFindings ---- */
  let f = WC.buildFindings({ invalidReason: "URLの形式が正しくありません。ws:// または wss:// で始まるURLを入れてください。" });
  check("findings 無効URL: 重大1件だけ", f.length === 1 && f[0].severity === "critical" && f[0].title.includes("URLを確認してください"));

  f = WC.buildFindings({ connectTimedOut: true, opened: false });
  check("findings D4: タイムアウトは重大", f.some((x) => x.severity === "critical" && x.title.includes("制限時間")));
  has("findings D4: ncの手順がある", f.map((x) => x.lines.join("")).join(""), "nc -vz");

  f = WC.buildFindings({ errorSeen: true, closeCode: 1006, elapsedAtClose: 120, immediateFailure: true });
  check("findings D3: 即時失敗（1006）は重大", f.some((x) => x.severity === "critical" && x.title.includes("すぐに切れました")));
  has("findings D3: curlの手順がある", f.map((x) => x.lines.join("")).join(""), "curl");

  f = WC.buildFindings({ errorSeen: true, closeCode: 1011, elapsedAtClose: 300, immediateFailure: true });
  check("findings D3: 即時失敗（1011）も重大", f.some((x) => x.severity === "critical" && x.title.includes("すぐに切れました")));

  f = WC.buildFindings({ opened: true, connectMs: 42, echoReceived: true, echoMs: 128, closeCode: 1000 });
  check("findings D5: 接続確立は良好", f.some((x) => x.severity === "good" && x.title.includes("接続が確立しました")));
  check("findings D6: エコー応答は良好", f.some((x) => x.severity === "good" && x.title.includes("エコーの応答")));
  check("findings D5: 「101を確認した」とは書かない", !f.map((x) => x.lines.join("")).join("").includes("101を確認した"));
  has("findings D6: pingではないと明記", f.map((x) => x.lines.join("")).join(""), "ping/pongではなく");
  check("findings D8: close 1000は参考", f.some((x) => x.severity === "low" && x.title.includes("1000")));

  f = WC.buildFindings({ opened: true, connectMs: 50, echoReceived: false, echoWaitExpired: true, closeCode: null });
  check("findings D7: エコー無しは警告", f.some((x) => x.severity === "warning" && x.title.includes("エコーの応答がありません")));

  f = WC.buildFindings({ opened: true, connectMs: 50, echoReceived: false, closedBeforeEcho: true, closeCode: 1006 });
  check("findings: 応答前に閉じたは警告", f.some((x) => x.severity === "warning" && x.title.includes("応答前に接続が閉じました")));

  f = WC.buildFindings({ errorSeen: true, closeCode: 1006, elapsedAtClose: 2000, immediateFailure: false });
  check("findings D9: error＋1006は注意", f.some((x) => x.severity === "medium" && x.title.includes("ハンドシェイク失敗の可能性")));
  has("findings D9: 断定しないと明記", f.map((x) => x.lines.join("")).join(""), "ハンドシェイクの失敗とは限りません");

  f = WC.buildFindings({ invalidReason: "このページは https で開かれているため、ws:// への接続はブラウザがブロックする可能性が高いです。", invalidKind: "mixed" });
  check("findings D2: 混合コンテンツは専用の指摘", f.length === 1 && f[0].title.includes("混合コンテンツ"));
  has("findings D2: 可能性として書く", f.map((x) => x.lines.join("")).join(""), "可能性が高いです");
  has("findings D2: ループバックの例外に触れる", f.map((x) => x.lines.join("")).join(""), "ループバック");
  notHas("findings D2: D1の文面は出ない", f.map((x) => x.lines.join("")).join(""), "URLの形式を直して");

  f = WC.buildFindings({ opened: true, connectMs: 42, errorSeen: true, closeCode: 1006, elapsedAtClose: 120, immediateFailure: true });
  check("findings: 接続後の即時失敗はD3を出さない", !f.some((x) => x.title.includes("すぐに切れました")));
  check("findings: 接続後の1006はD9を出さない", !f.some((x) => x.title.includes("ハンドシェイク失敗の可能性")));

  f = WC.buildFindings({ errorSeen: true, closeCode: 1006, elapsedAtClose: 120, immediateFailure: true, closedByTool: true });
  check("findings: ツールが閉じた場合はD3を出さない", !f.some((x) => x.title.includes("すぐに切れました")));
  check("findings: ツールが閉じた場合はD9を出さない", !f.some((x) => x.title.includes("ハンドシェイク失敗の可能性")));
  check("findings: ツールが閉じた場合はクローズコード指摘を出さない", !f.some((x) => x.title.includes("クローズコード")));

  f = WC.buildFindings({ opened: true, connectMs: 50, echoReceived: false, closedBeforeEcho: true, closeCode: 1006, closedByTool: true });
  check("findings: ツールが切った場合は応答前切断を出さない", !f.some((x) => x.title.includes("応答前に接続が閉じました")));

  f = WC.buildFindings({ errorSeen: true, closeCode: 1006, elapsedAtClose: 120, immediateFailure: true });
  has("findings D3: どこでに経過時間がある", f.map((x) => x.lines.join("")).join(""), "120 ms");
  has("findings D3: 次に確認することに101の確認がある", f.map((x) => x.lines.join("")).join(""), "ステータスが101になっているか確認する");

  f = WC.buildFindings({ opened: true, connectMs: 42 });
  has("findings D5: どこでに接続時間がある", f.map((x) => x.lines.join("")).join(""), "42 ms");
  const d5 = f.find((x) => x.title.includes("接続が確立しました"));
  check("findings D5: 何がは見出しと重ならない", d5 && !d5.lines[0].includes("接続が確立しました。ハンドシェイクは成功しました"));

  f = WC.buildFindings({ opened: true, echoReceived: true, echoMs: 128 });
  const d6 = f.find((x) => x.title.includes("エコーの応答"));
  check("findings D6: 何がに往復時間は入らない", d6 && !d6.lines[0].includes("往復時間は"));
  check("findings D6: なぜに往復時間は入らない", d6 && !d6.lines[2].includes("往復時間は"));
  has("findings D6: どこでにも往復時間がある", d6 ? d6.lines[1] : "", "128 ms");

  f = WC.buildFindings({ connectTimedOut: true, connectTimeoutSec: 10 });
  has("findings D4: どこでに制限時間がある", f.map((x) => x.lines.join("")).join(""), "10 秒");
  notHas("findings D4: 次に確認することに事実は入らない", f.map((x) => x.lines.join("")).join(""), "ツール側の制限時間で終了しました");

  f = WC.buildFindings({ opened: true, echoWaitExpired: true, echoWaitSec: 5 });
  has("findings D7: どこでに待ち時間がある", f.map((x) => x.lines.join("")).join(""), "5 秒");

  f = WC.buildFindings({ errorSeen: true, closeCode: null, elapsedAtClose: 2000, immediateFailure: false });
  check("findings D3補: エラーだけの指摘がある", f.some((x) => x.title.includes("接続エラーが発生しました")));

  f = WC.buildFindings({ errorSeen: true, closeCode: 1006, elapsedAtClose: 2000, immediateFailure: false, closedByTool: true });
  check("findings D3補: ツールが閉じた場合は出さない", !f.some((x) => x.title.includes("接続エラーが発生しました")));

  f = WC.buildFindings({ opened: true, connectMs: 50, echoReceived: false, echoWaitExpired: true, echoWaitSec: 5, nonEchoResponse: true });
  check("findings D7b: 応答はあったがエコーではない", f.some((x) => x.severity === "warning" && x.title.includes("応答はありましたが、エコーではありません")));
  check("findings D7b: その場合はD7は出ない", !f.some((x) => x.title === "エコーの応答がありません"));
  has("findings D7b: 加工して返す可能性に触れる", f.map((x) => x.lines.join("")).join(""), "加工して返す");

  f = WC.buildFindings({ opened: true, connectMs: 50, echoReceived: false, echoWaitExpired: true, echoWaitSec: 5, nonEchoResponse: false });
  check("findings D7: 応答が全くない場合はD7が出る", f.some((x) => x.title === "エコーの応答がありません"));
  check("findings D7: 応答が全くない場合はD7bは出ない", !f.some((x) => x.title.includes("応答はありましたが、エコーではありません")));

  f = WC.buildFindings({ constructionFailed: true });
  check("findings 生成失敗: WebSocketを開始できませんでした", f.some((x) => x.severity === "critical" && x.title.includes("WebSocketを開始できませんでした")));
  check("findings 生成失敗: D3補は出ない", !f.some((x) => x.title.includes("接続エラーが発生しました")));
  check("findings 生成失敗: 指摘は1件だけ", f.length === 1);

  locationStub.protocol = "https:";
  f = WC.buildFindings({ constructionFailed: true, url: "ws://example.com/socket" });
  has("findings 生成失敗: https＋ws:// なら混合コンテンツの可能性を書く", f.map((x) => x.lines.join("")).join(""), "混合コンテンツとしてブロックした可能性もあります");
  f = WC.buildFindings({ constructionFailed: true, url: "wss://example.com/socket" });
  notHas("findings 生成失敗: wss:// なら混合コンテンツは書かない", f.map((x) => x.lines.join("")).join(""), "混合コンテンツ");
  locationStub.protocol = "file:";
  f = WC.buildFindings({ constructionFailed: true, url: "ws://example.com/socket" });
  notHas("findings 生成失敗: file:// なら混合コンテンツは書かない", f.map((x) => x.lines.join("")).join(""), "混合コンテンツ");

  check("findings: 切断コードの表記は無い", !WC.buildFindings({ closeCode: 1006 }).map((x) => x.lines.join("") + x.title).join("").includes("切断コード"));

  f = WC.buildFindings({ opened: true, requestedProtocol: "chat", selectedProtocol: "" });
  check("findings D10: サブプロトコルが選択されませんでした", f.some((x) => x.title.includes("サブプロトコルが選択されませんでした")));
  notHas("findings D10: 「または不要でした」は無い", f.map((x) => x.lines.join("")).join(""), "または不要でした");

  f = WC.buildFindings({ opened: true, closeCode: 1011 });
  check("findings D8: close 1011は警告", f.some((x) => x.severity === "warning" && x.title.includes("1011")));
  f = WC.buildFindings({ opened: true, closeCode: 1002 });
  check("findings D8: close 1002は注意", f.some((x) => x.severity === "medium" && x.title.includes("1002")));
  has("findings D8: 1006は原因不明と明記", WC.buildFindings({ closeCode: 1006 }).map((x) => x.lines.join("")).join(""), "原因はこのコードからは分かりません");

  f = WC.buildFindings({ opened: true, requestedProtocol: "chat", selectedProtocol: "chat" });
  check("findings D10: サブプロトコル選択は参考", f.some((x) => x.severity === "low" && x.title.includes("サブプロトコルが選択されました")));
  f = WC.buildFindings({ opened: true, requestedProtocol: "chat", selectedProtocol: "" });
  check("findings D10: サブプロトコル未選択は注意", f.some((x) => x.severity === "medium" && x.title.includes("サブプロトコルが選択されませんでした")));

  /* ---- buildReport ---- */
  const report = WC.buildReport({
    url: "ws://user:secretpass@example.com/socket",
    date: "2026-11-27T01:45:00.000Z",
    observations: { opened: true, connectMs: 42, echoReceived: true, echoMs: 128, closeCode: 1000 },
    findings: WC.buildFindings({ opened: true, connectMs: 42, echoReceived: true, echoMs: 128, closeCode: 1000 }),
  });
  has("report: URLを含む", report, "example.com/socket");
  notHas("report: パスワードを含まない", report, "secretpass");
  has("report: 接続の結果を含む", report, "接続できました");
  has("report: 往復時間を含む", report, "128 ms");
  has("report: 観測事実の節がある", report, "観測事実");
  has("report: 分からないことの節がある", report, "このツールでは分からないこと");
  has("report: HTTPステータスは見えないと明記", report, "HTTPのステータスコード");

  const reportInvalid = WC.buildReport({
    url: "ws://example.com/x",
    date: "2026-11-27T01:45:00.000Z",
    observations: { invalidReason: "このページは https で開かれているため、ws:// への接続はブラウザがブロックします。", invalidKind: "mixed" },
    findings: WC.buildFindings({ invalidReason: "このページは https で開かれているため、ws:// への接続はブラウザがブロックします。", invalidKind: "mixed" }),
  });
  has("report無効: 接続を開始しませんでした", reportInvalid, "接続を開始しませんでした");

  const reportDisc = WC.buildReport({
    url: "ws://example.com/x",
    date: "2026-11-27T01:45:00.000Z",
    observations: { opened: true, connectMs: 42, echoReceived: false, echoWaitExpired: false, userDisconnected: true, closedByTool: true, closeCode: 1006 },
    findings: WC.buildFindings({ opened: true, connectMs: 42, echoReceived: false, closedBeforeEcho: true, closeCode: 1006, closedByTool: true, userDisconnected: true }),
  });
  has("report切断: 利用者が切断しました", reportDisc, "利用者が切断しました");
  notHas("report切断: エコー待ちの文は出ない", reportDisc, "エコー待ち時間内に応答を受け取りませんでした");

  const reportNonEcho = WC.buildReport({
    url: "ws://127.0.0.1:8000/ws/chat/lobby/",
    date: "2026-11-27T01:45:00.000Z",
    observations: { opened: true, connectMs: 42, echoReceived: false, echoWaitExpired: true, echoWaitSec: 5, nonEchoResponse: true, closeCode: 1000 },
    findings: WC.buildFindings({ opened: true, echoReceived: false, echoWaitExpired: true, echoWaitSec: 5, nonEchoResponse: true }),
  });
  has("report非エコー: 送った内容と一致する応答は無かったと書く", reportNonEcho, "送った内容と一致する応答は受け取りませんでした");
  notHas("report非エコー: 応答が無かったとは書かない", reportNonEcho, "エコー待ち時間内に応答を受け取りませんでした");

  const reportToolClosed = WC.buildReport({
    url: "ws://127.0.0.1:8000/ws/chat/lobby/",
    date: "2026-11-27T01:45:00.000Z",
    observations: { opened: true, connectMs: 42, echoReceived: true, echoMs: 128, closeCode: 1005, closedByTool: true },
    findings: WC.buildFindings({ opened: true, echoReceived: true, echoMs: 128, closeCode: 1005, closedByTool: true }),
  });
  has("reportツール閉じ: ツールが閉じた後のコードと書く", reportToolClosed, "ツールが閉じた後のコードです");
  notHas("reportツール閉じ: ツール閉じは括弧ではない", reportToolClosed, "（ツールが閉じた後のコードです）");
  has("reportツール閉じ: クローズコードの行が読める", reportToolClosed, "closeイベントのコードは 1005 でした。コードなしの終了（Closeフレームにコードがなかった）。ツールが閉じた後のコードです。");
  has("reportツール閉じ: 1005の説明は名詞で終わる", reportToolClosed, "コードなしの終了");
  notHas("reportツール閉じ: 括弧は二重にならない", reportToolClosed, "))");

  /* ---- DOMフロー: 成功 ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  check("flow成功: WebSocketが1つ作られた", FakeWebSocket.instances.length === 1);
  eq("flow成功: URLが渡された", FakeWebSocket.instances[0].url, "ws://127.0.0.1:8000/ws/chat/lobby/");
  const sock = FakeWebSocket.instances[0];
  sock.protocol = "";
  sock.emitOpen();
  check("flow成功: メッセージが送られた", sock.sent.length === 1 && sock.sent[0] === '{"message": "Hello"}');
  sock.emitMessage('{"message": "Hello"}');
  await sleep(50);
  sock.emitClose(1000, "");
  await sleep(50);
  has("flow成功: 要約は接続できました", e["summary-conclusion"].textContent, "接続できました");
  has("flow成功: 要約に往復時間がある", e["summary-conclusion"].textContent, "ms");
  eq("flow成功: クローズコード表示は1000", e["close-code-value"].textContent, "1000");
  check("flow成功: タイムラインが4件以上", e["timeline-list"].children.length >= 4);
  check("flow成功: 指摘が2件以上", e["findings-list"].children.length >= 2);
  has("flow成功: レポートにURLがある", e["report-output"].textContent, "127.0.0.1:8000");
  has("flow成功: 応答が表示される", e["response-output"].textContent, '{"message": "Hello"}');
  check("flow成功: 切断ボタンが無効化された", e["disconnect-button"].disabled === true);
  eq("flow成功: close(1000)で閉じた", sock.closeCodeArg, 1000);
  has("flow成功: タイムラインにツールが閉じた記録がある", e["timeline-list"].textContent, "ツールが接続を閉じました");
  const flowCodes = findByTag(e["findings-list"], "CODE");
  check("flow成功: どこでの観測値はcode要素で出る", flowCodes.length >= 1 && flowCodes.every((c) => /^\d+$/.test(c.textContent)));

  /* ---- DOMフロー: 即時失敗（1006） ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sock2 = FakeWebSocket.instances[0];
  sock2.emitError();
  sock2.emitClose(1006, "");
  await sleep(50);
  has("flow即時失敗: 要約は接続できませんでした", e["summary-conclusion"].textContent, "接続できませんでした");
  has("flow即時失敗: D3の指摘がある", e["findings-list"].textContent, "接続がすぐに切れました");
  has("flow即時失敗: D9の指摘がある", e["findings-list"].textContent, "ハンドシェイク失敗の可能性");

  /* ---- DOMフロー: 即時失敗（1011・コード不問の確認） ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sock3 = FakeWebSocket.instances[0];
  sock3.emitError();
  sock3.emitClose(1011, "internal error");
  await sleep(50);
  has("flow即時失敗1011: D3の指摘がある", e["findings-list"].textContent, "接続がすぐに切れました");
  has("flow即時失敗1011: reasonが表示される", e["findings-list"].textContent, "internal error");

  /* ---- DOMフロー: タイムアウト ---- */
  resetInputs(ctx);
  e["timeout-input"].value = "1";
  e["echowait-input"].value = "1";
  e["diagnose-form"].dispatch("submit");
  check("flowタイムアウト: ソケットは作られた", FakeWebSocket.instances.length === 1);
  await sleep(1300);
  has("flowタイムアウト: D4の指摘がある", e["findings-list"].textContent, "制限時間を超えました");

  /* ---- DOMフロー: エコー待ちタイムアウト ---- */
  resetInputs(ctx);
  e["timeout-input"].value = "10";
  e["echowait-input"].value = "1";
  e["diagnose-form"].dispatch("submit");
  const sock4 = FakeWebSocket.instances[0];
  sock4.emitOpen();
  check("flowエコー待ち: 送信はされた", sock4.sent.length === 1);
  await sleep(1300);
  has("flowエコー待ち: D7の指摘がある", e["findings-list"].textContent, "エコーの応答がありません");

  /* ---- DOMフロー: 無効URL ---- */
  resetInputs(ctx);
  e["url-input"].value = "http://example.com/socket";
  e["diagnose-form"].dispatch("submit");
  check("flow無効URL: ソケットは作られない", FakeWebSocket.instances.length === 0);
  has("flow無効URL: エラーに直し方がある", e["error-box"].textContent, "ws(s):// に直してください");
  has("flow無効URL: 指摘にURL確認がある", e["findings-list"].textContent, "URLを確認してください");

  /* ---- DOMフロー: 混合コンテンツ ---- */
  resetInputs(ctx);
  locationStub.protocol = "https:";
  e["url-input"].value = "ws://example.com/socket";
  e["diagnose-form"].dispatch("submit");
  check("flow混合: ソケットは作られない", FakeWebSocket.instances.length === 0);
  has("flow混合: エラーに混合コンテンツの説明がある", e["error-box"].textContent, "ブロックする可能性が高いです");
  has("flow混合: 指摘は混合コンテンツ専用", e["findings-list"].textContent, "混合コンテンツでブロックされる可能性があります");
  notHas("flow混合: D1の文面は出ない", e["findings-list"].textContent, "URLの形式を直して");
  has("flow混合: 要約は接続を開始しませんでした", e["summary-conclusion"].textContent, "接続を開始しませんでした");

  /* ---- DOMフロー: httpsページでもループバック宛ては接続を試す ---- */
  resetInputs(ctx);
  locationStub.protocol = "https:";
  e["diagnose-form"].dispatch("submit");
  check("flowループバック: httpsでも127.0.0.1はソケットが作られる", FakeWebSocket.instances.length === 1);
  locationStub.protocol = "file:";

  /* ---- DOMフロー: サンプルボタン ---- */
  resetInputs(ctx);
  e["url-input"].value = "wss://example.com/other";
  e["sample-button"].click();
  eq("flowサンプル: URLが既定値に戻る", e["url-input"].value, "ws://127.0.0.1:8000/ws/chat/lobby/");
  eq("flowサンプル: メッセージが既定値に戻る", e["message-input"].value, '{"message": "Hello"}');
  check("flowサンプル: 注意書きが表示される", e["sample-notice"].hidden === false);

  /* ---- DOMフロー: 切断ボタン ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sock5 = FakeWebSocket.instances[0];
  sock5.emitOpen();
  e["disconnect-button"].click();
  check("flow切断: ソケットのcloseが呼ばれた", sock5.closeCalled === true);
  eq("flow切断: close(1000)で閉じた", sock5.closeCodeArg, 1000);
  has("flow切断: タイムラインに切断の記録がある", e["timeline-list"].textContent, "利用者が切断しました");
  sock5.emitClose(1006, "");
  await sleep(50);
  has("flow切断: 要約は利用者が切断したため", e["summary-conclusion"].textContent, "利用者が切断したため");
  has("flow切断: レポートは利用者が切断しました", e["report-output"].textContent, "利用者が切断しました");
  notHas("flow切断: D9は出ない", e["findings-list"].textContent, "ハンドシェイク失敗の可能性");
  notHas("flow切断: D3は出ない", e["findings-list"].textContent, "接続がすぐに切れました");
  notHas("flow切断: 応答前切断は出ない", e["findings-list"].textContent, "応答前に接続が閉じました");
  has("flow切断: タイムラインにツールが閉じた記録がある", e["timeline-list"].textContent, "ツールが接続を閉じました");

  /* ---- DOMフロー: リセットボタン ---- */
  resetInputs(ctx);
  e["url-input"].value = "wss://example.com/other";
  e["timeout-input"].value = "30";
  e["reset-button"].click();
  eq("flowリセット: URLが既定値に戻る", e["url-input"].value, "ws://127.0.0.1:8000/ws/chat/lobby/");
  eq("flowリセット: 制限時間が既定値に戻る", e["timeout-input"].value, "10");

  /* ---- DOMフロー: 認証情報付きURLの保存 ---- */
  resetInputs(ctx);
  e["url-input"].value = "ws://user:pass123@example.com/socket";
  e["url-input"].dispatch("input");
  check("flow保存: 認証情報の注意書きが出る", e["credential-note"].hidden === false);
  const stored = JSON.parse(ctx.storage.getItem("ws-checker-v1"));
  check("flow保存: 保存されたURLにパスワードが無い", !stored.url.includes("pass123"));
  check("flow保存: hadCredentialsが保存された", stored.hadCredentials === true);
  e["url-input"].value = "";
  e["credential-note"].hidden = true;
  // ページを開いたときの順（restoreSettings → setCredentialNotice）で呼ぶ。
  WC.restoreSettings();
  WC.setCredentialNotice();
  check("flow復元: 注意書きが出る", e["credential-note"].hidden === false);
  has("flow復元: 復元の言い方になっている", e["credential-note"].textContent, "含まれていました");
  eq("flow復元: URLは認証情報なしで復元される", e["url-input"].value, "ws://example.com/socket");
  e["url-input"].value = "ws://example.com/other";
  e["url-input"].dispatch("input");
  check("flow復元: URLを書き直すと注意書きが消える", e["credential-note"].hidden === true);
  e["subprotocol-input"].value = "Bearer abc123";
  e["url-input"].dispatch("input");
  const stored2 = JSON.parse(ctx.storage.getItem("ws-checker-v1"));
  eq("flow保存サブプロトコル: token風は空で保存", stored2.subprotocol, "");

  /* ---- DOMフロー: 長い応答の省略 ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sock6 = FakeWebSocket.instances[0];
  sock6.emitOpen();
  sock6.emitMessage("x".repeat(1500));
  await sleep(50);
  has("flow長い応答: 省略の注記がある", e["response-output"].textContent, "省略しました");
  check("flow長い応答: 1000文字＋注記に収まる", e["response-output"].textContent.length < 1100);
  sock6.emitMessage('{"message": "Hello"}');
  await sleep(50);
  has("flow長い応答: エコーが来れば完了する", e["summary-conclusion"].textContent, "接続できました");

  /* ---- DOMフロー: 絵文字の省略（サロゲートペアを割らない） ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sockEmoji = FakeWebSocket.instances[0];
  sockEmoji.emitOpen();
  sockEmoji.emitMessage("😀".repeat(999) + "x" + "😀".repeat(300));
  await sleep(50);
  const emojiShown = e["response-output"].textContent;
  const emojiBody = emojiShown.replace("…（省略しました）", "");
  check("flow絵文字: 1000文字で切れる", Array.from(emojiBody).length === 1000);
  check("flow絵文字: 末尾が壊れたサロゲートでない", !/[\uD800-\uDBFF]$/.test(emojiBody));

  /* ---- DOMフロー: エコーと違う応答 ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sock9 = FakeWebSocket.instances[0];
  sock9.emitOpen();
  sock9.emitMessage("ようこそ");
  await sleep(50);
  check("flow非エコー: 応答は表示される", e["response-output"].textContent.includes("ようこそ"));
  check("flow非エコー: まだ診断は終わらない", e["disconnect-button"].disabled === false);
  has("flow非エコー: 送った内容と異なると記録される", e["timeline-list"].textContent, "送った内容と異なります");
  sock9.emitMessage('{"message": "Hello"}');
  await sleep(50);
  has("flow非エコー: エコーが来れば接続できました", e["summary-conclusion"].textContent, "接続できました");

  /* ---- DOMフロー: エコーと違う応答だけ（D7b） ---- */
  resetInputs(ctx);
  e["timeout-input"].value = "10";
  e["echowait-input"].value = "1";
  e["diagnose-form"].dispatch("submit");
  const sockD7b = FakeWebSocket.instances[0];
  sockD7b.emitOpen();
  sockD7b.emitMessage("ようこそ");
  await sleep(1300);
  has("flow非エコーだけ: D7bの指摘がある", e["findings-list"].textContent, "応答はありましたが、エコーではありません");
  notHas("flow非エコーだけ: D7は出ない", e["findings-list"].textContent, "エコーの応答がありません");
  has("flow非エコーだけ: 要約はメッセージがあったと書く", e["summary-conclusion"].textContent, "サーバーからのメッセージはありました");
  has("flow非エコーだけ: レポートは一致する応答が無かったと書く", e["report-output"].textContent, "送った内容と一致する応答は受け取りませんでした");

  /* ---- DOMフロー: 無効URLでの再診断 ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sockInv = FakeWebSocket.instances[0];
  sockInv.emitOpen();
  e["url-input"].value = "http://example.com/socket";
  e["diagnose-form"].dispatch("submit");
  check("flow再診断無効URL: 切断ボタンが無効化された", e["disconnect-button"].disabled === true);
  sockInv.emitClose(1006, "");
  await sleep(50);
  has("flow再診断無効URL: 要約は接続を開始しませんでした", e["summary-conclusion"].textContent, "接続を開始しませんでした");

  /* ---- DOMフロー: WebSocketの生成失敗 ---- */
  resetInputs(ctx);
  FakeWebSocket.throwNext = true;
  e["diagnose-form"].dispatch("submit");
  has("flow生成失敗: 生成できない指摘がある", e["findings-list"].textContent, "WebSocketを開始できませんでした");
  notHas("flow生成失敗: D3補は出ない", e["findings-list"].textContent, "接続エラーが発生しました");
  has("flow生成失敗: エラー文が出る", e["error-box"].textContent, "WebSocketを開始できませんでした");

  /* ---- DOMフロー: 接続中に切断（1秒超の遅れたcloseでもD3補は出ない） ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sockDisc = FakeWebSocket.instances[0];
  e["disconnect-button"].click();
  sockDisc.emitError();
  sockDisc.emitClose(1006, "");
  await sleep(50);
  has("flow接続中切断: 要約は接続する前に切断しました", e["summary-conclusion"].textContent, "接続する前に切断しました");
  notHas("flow接続中切断: D3補は出ない", e["findings-list"].textContent, "接続エラーが発生しました");
  notHas("flow接続中切断: D3は出ない", e["findings-list"].textContent, "接続がすぐに切れました");

  /* ---- DOMフロー: 前の診断の遅れたcloseは新しい画面を上書きしない ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sockA = FakeWebSocket.instances[0];
  sockA.emitOpen();
  e["diagnose-form"].dispatch("submit");
  check("flow遅れclose: 新しいソケットが作られた", FakeWebSocket.instances.length === 2);
  sockA.emitClose(1006, "");
  await sleep(50);
  has("flow遅れclose: 新しい診断の要約が残る", e["summary-conclusion"].textContent, "接続できませんでした");

  /* ---- DOMフロー: サブプロトコル ---- */
  resetInputs(ctx);
  e["subprotocol-input"].value = "chat";
  e["diagnose-form"].dispatch("submit");
  const sock7 = FakeWebSocket.instances[0];
  eq("flowサブプロトコル: プロトコルが渡された", JSON.stringify(sock7.protocols), JSON.stringify(["chat"]));
  sock7.protocol = "chat";
  sock7.emitOpen();
  sock7.emitMessage('{"message": "Hello"}');
  await sleep(50);
  has("flowサブプロトコル: 選択の指摘がある", e["findings-list"].textContent, "サブプロトコルが選択されました");

  /* ---- DOMフロー: コピーボタン ---- */
  resetInputs(ctx);
  e["diagnose-form"].dispatch("submit");
  const sock8 = FakeWebSocket.instances[0];
  sock8.emitOpen();
  sock8.emitMessage('{"message": "Hello"}');
  await sleep(50);
  e["copy-button"].click();
  await sleep(50);
  check("flowコピー: clipboardにレポートが渡された", clipboardWrites.length === 1 && clipboardWrites[0].includes("WebSocket接続診断レポート"));

  /* ---- 回帰テスト: aria-invalid・DESIGN.md v2・公開パッケージ（15項目） ---- */
  resetInputs(ctx);
  e["url-input"].value = "http://example.com/socket";
  e["diagnose-form"].dispatch("submit");
  eq("a11y回帰: 無効URLでaria-invalid=trueが付く", e["url-input"].getAttribute("aria-invalid"), "true");
  e["url-input"].value = "ws://127.0.0.1:8000/ws/chat/lobby/";
  e["diagnose-form"].dispatch("submit");
  check("a11y回帰: 正常診断開始でaria-invalidが解除される", e["url-input"].getAttribute("aria-invalid") !== "true");
  e["url-input"].value = "http://example.com/socket";
  e["diagnose-form"].dispatch("submit");
  e["sample-button"].click();
  check("a11y回帰: サンプル読込でaria-invalidが解除される", e["url-input"].getAttribute("aria-invalid") !== "true");
  e["url-input"].value = "http://example.com/socket";
  e["diagnose-form"].dispatch("submit");
  e["reset-button"].click();
  check("a11y回帰: リセットでaria-invalidが解除される", e["url-input"].getAttribute("aria-invalid") !== "true");
  check("a11y回帰: #url-inputにaria-describedby=error-boxがある", /<input[^>]*id="url-input"[^>]*aria-describedby="error-box"/.test(html));

  check("v2固定トークン: --bg #F5F5F7", /--bg:\s*#F5F5F7;/.test(html));
  check("v2固定トークン: --paper #FFFFFF", /--paper:\s*#FFFFFF;/.test(html));
  check("v2固定トークン: --ink #1D1D1F", /--ink:\s*#1D1D1F;/.test(html));
  check("v2固定トークン: --sub #6E6E73", /--sub:\s*#6E6E73;/.test(html));
  check("v2固定トークン: --line #D2D2D7", /--line:\s*#D2D2D7;/.test(html));
  check("v2固定トークン: --accent #0066CC", /--accent:\s*#0066CC;/.test(html));
  check("v2禁止プロパティ: shadow・gradientが0件", !/(box-shadow|text-shadow|drop-shadow|linear-gradient|radial-gradient|conic-gradient)/i.test(html));

  check("公開要素: Fake Doorとmailtoがあり余計な約束がない",
    html.includes("このツールを仕事で使う方へ") &&
    html.includes("¥1,000（買い切り・税込）") &&
    html.includes("公開案内への登録（無料）") &&
    html.includes("mailto:velvet-orbit-317@muse.ai") &&
    !html.includes("公開しない場合も")
  );
  check("公開要素: OGメタとGoatCounterタグがある",
    html.includes('property="og:type" content="website"') &&
    html.includes('property="og:url" content="https://fairblue.github.io/tools/websocket-checker/"') &&
    html.includes('property="og:image" content="https://fairblue.github.io/tools/websocket-checker/og.png"') &&
    html.includes('data-goatcounter="https://fairblue.goatcounter.com/count"')
  );
  check("公開要素: フッター訂正とlocalhostサンプル明記がある",
    html.includes("アクセス計測タグを除く") &&
    html.includes("アクセス数の計測にGoatCounterを使っています。") &&
    html.includes("localhostサンプルはローカルファイルで開く人向けです。")
  );

  console.log("\n==== 結果: PASS " + pass + " / FAIL " + fail + " ====");
  if (failures.length) console.log("失敗した項目:\n- " + failures.join("\n- "));
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("テスト実行エラー:", err && err.stack || err);
  process.exit(2);
});
