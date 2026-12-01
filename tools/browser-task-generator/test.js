/* ブラウザ定型作業 自動化スクリプト生成ツール 動作検証テスト
 * index.html 内の <script> を抽出して vm で実行し、DOMシム上で検証する。
 * 実行: node test.js （browser-task-generator フォルダ内で）
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");

function pythonSyntaxOk(code) {
  try {
    execFileSync("python3", ["-c", "import ast,sys; ast.parse(sys.stdin.read())"], {
      input: code,
      stdio: ["pipe", "ignore", "pipe"],
    });
    return true;
  } catch (e) {
    return false;
  }
}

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
    replaceChildren() {
      this.children = [];
      this._text = "";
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

const IDS = [
  "taskInput", "errorBox", "results", "emptyState", "stepList",
  "unclassifiedBox", "unclassifiedList", "codeOutput", "configOutput",
  "copyStatus", "generateButton", "trySampleButton", "emptySampleButton",
  "heroSample", "heroSample2", "heroWrite", "copyButton", "resetButton", "resultsHeading",
  "inputSection", "stepCount", "fragileCount", "authWarning",
];
const elements = {};
for (const id of IDS) elements[id] = makeElement("div", id);
elements.taskInput = makeElement("textarea", "taskInput");
elements.errorBox = makeElement("div", "errorBox");

const radios = [
  Object.assign(makeElement("input", ""), { value: "browser-use", checked: true, name: "runner" }),
  Object.assign(makeElement("input", ""), { value: "playwright", checked: false, name: "runner" }),
];

const body = makeElement("body", "");
const storage = {};
let confirmResult = true;
let clipboardText = null;
let clipboardShouldFail = false;
const execCommandCalls = [];

function querySelector(sel) {
  const m = sel.match(/^input\[name="runner"\](?::checked|\[value="([^"]+)"\])?$/);
  if (m) {
    if (sel.includes(":checked")) return radios.find((r) => r.checked) || null;
    if (m[1]) return radios.find((r) => r.value === m[1]) || null;
    return radios[0];
  }
  return null;
}

const sandbox = {
  console,
  document: {
    readyState: "complete",
    body,
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => makeElement(tag),
    querySelector,
    querySelectorAll: (sel) => {
      if (sel === 'input[name="runner"]') return radios;
      return [];
    },
    addEventListener: () => {},
    execCommand: (cmd) => {
      execCommandCalls.push(cmd);
      return true;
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
sandbox.window.confirm = () => confirmResult;
vm.createContext(sandbox);
vm.runInContext(scriptSrc, sandbox);

const BTG = sandbox.BrowserTaskGen;
if (!BTG) throw new Error("window.BrowserTaskGen が公開されていません");

/* ---------- テスト枠 ---------- */
let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === "function") {
      return r.then(
        () => { passed++; console.log("PASS: " + name); },
        (e) => { failed++; failures.push(name + ": " + e.message); console.log("FAIL: " + name + ": " + e.message); }
      );
    }
    passed++;
    console.log("PASS: " + name);
  } catch (e) {
    failed++;
    failures.push(name + ": " + e.message);
    console.log("FAIL: " + name + ": " + e.message);
  }
  return Promise.resolve();
}
function eq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error((msg || "") + " 期待=" + JSON.stringify(expected) + " 実際=" + JSON.stringify(actual));
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg || "条件を満たさない");
}
function includes(hay, needle, msg) {
  if (typeof hay !== "string" || !hay.includes(needle)) {
    throw new Error((msg || "") + " 「" + needle + "」を含むはず。実際=" + JSON.stringify(String(hay).slice(0, 200)));
  }
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function setInput(text) {
  elements.taskInput.value = text;
}
function setRunner(value) {
  radios.forEach((r) => { r.checked = (r.value === value); });
}
function clickGenerate() {
  elements.generateButton.click();
}

/* ---------- 1. 分類ルール ---------- */
const classifyCases = [
  ["サイトを開く", "open"], ["ページにアクセスする", "open"],
  ["名前を入力する", "input"], ["住所を記入する", "input"],
  ["ボタンをクリックする", "click"], ["送信を押す", "click"], ["項目を選択する", "click"],
  ["一覧を取得する", "extract"], ["結果を保存する", "extract"], ["表を抽出する", "extract"],
  ["5秒待つ", "wait"], ["読み込み待ちをする", "wait"],
  ["全ての案件を繰り返す", "loop"], ["一覧の件数分処理する", "loop"],
  ["ログインする", "auth"], ["認証を済ませる", "auth"],
  ["ファイルをダウンロードする", "download"],
  ["もし在庫があれば注文する", "branch"], ["条件に合う場合だけ進む", "branch"],
  ["今日の天気は晴れ", "other"], ["なんとなく調べる", "other"],
  ["ログイン後のページを開く", "open"], // 誤分類の修正：操作の動詞（開く）が認証より先に当たる
  ["検索条件を入力する", "input"], // 誤分類の修正：「条件」より「入力」が先に当たる
  ["保存先を選択する", "click"], // 選択が操作の動詞。保存先の選択はクリック操作
  ["全ての案件を処理する", "loop"], // 漢字の「全て」も繰り返し
  ["ファイルをダウンロードして保存する", "download"], // downloadがextractより先に当たる
  ["ログイン情報を入力する", "input"], // 操作の動詞が先。認証の属性は別に保持する
  ["ログインボタンを押す", "click"], // 同上
  ["毎朝9時にサイトを開く", "open"],
  ["予算3万円以上の案件だけを保存する", "extract"], // 「保存」が「予算」より後でも抽出
];
(async () => {
  for (const [text, expected] of classifyCases) {
    await test("classify: 「" + text + "」→" + expected, () => {
      eq(BTG.classify(text), expected);
    });
  }

  await test("normalizeDigits: 全角数字を半角化", () => {
    eq(BTG.normalizeDigits("予算３万円、５秒待つ"), "予算3万円、5秒待つ");
  });

  await test("extractSchedule: 毎朝9時を拾う", () => {
    eq(BTG.extractSchedule("毎朝9時にサイトを開く"), "毎朝9時");
    eq(BTG.extractSchedule("毎日サイトを開く"), "毎日");
    eq(BTG.extractSchedule("サイトを開く"), null);
  });
  await test("extractSchedule: 「時間」は定期実行ではない", () => {
    eq(BTG.extractSchedule("1時間待つ"), null);
    eq(BTG.extractSchedule("24時間以内に取得する"), null);
    eq(BTG.extractSchedule("9時に開く"), "9時");
  });

  await test("extractAuth: 認証の有無を属性として拾う", () => {
    eq(BTG.extractAuth("ログイン情報を入力する"), true);
    eq(BTG.extractAuth("ログインボタンを押す"), true);
    eq(BTG.extractAuth("サイトを開く"), false);
  });

  await test("getSteps: 認証の属性がステップに付く", () => {
    setInput("ログイン情報を入力する\nサイトを開く");
    const steps = BTG.getSteps();
    eq(steps[0].type, "input");
    eq(steps[0].auth, true);
    eq(steps[1].type, "open");
    eq(steps[1].auth, false);
  });

  await test("getSteps: 定期実行の情報がステップに付く", () => {
    setInput("毎朝9時にクラウドワークスのマイページを開く\n一覧を取得する");
    const steps = BTG.getSteps();
    eq(steps[0].schedule, "毎朝9時");
    eq(steps[1].schedule, null);
  });

  await test("getSteps: 空行を無視し前後の空白を除去", () => {
    setInput("\n  サイトを開く  \n\n一覧を取得する\n");
    const steps = BTG.getSteps();
    eq(steps.length, 2);
    eq(steps[0].text, "サイトを開く");
    eq(steps[0].type, "open");
    eq(steps[1].type, "extract");
  });

  await test("getSteps: 空入力は0件", () => {
    setInput("   \n\n  ");
    eq(BTG.getSteps().length, 0);
  });

  /* ---------- 2. サンプル生成（browser-use） ---------- */
  await test("サンプル：3ステップが経路図に出る", () => {
    elements.heroSample.click();
    eq(elements.stepList.children.length, 5); // 3ステップ＋矢印2
    eq(elements.stepCount.textContent, "3");
    eq(elements.emptyState.hidden, true);
    ok(elements.results.classList.contains("visible"), "resultsにvisibleが付く");
  });
  await test("サンプル：browser-use骨子に現行APIの要素がある", () => {
    const code = elements.codeOutput.textContent;
    includes(code, "from browser_use import Agent, Browser, ChatOpenAI");
    ok(!code.includes("langchain_openai"), "langchain_openai の旧importを使わない");
    ok(!code.includes("ChatOllama"), "ChatOllamaを使わない");
    includes(code, "ChatOpenAI(model=\"qwen-agent-8b\"");
    includes(code, "http://localhost:11434/v1");
    includes(code, "ANONYMIZED_TELEMETRY");
    includes(code, "judge=False");
    includes(code, "user_data_dir");
    includes(code, "asyncio.run(agent.run())");
    includes(code, "browser-use 1.0 のドキュメントで確認してください");
    includes(code, "定期実行：毎朝9時");
  });
  await test("サンプル：生成したbrowser-use骨子がPython構文として通る", () => {
    ok(pythonSyntaxOk(elements.codeOutput.textContent), "ast.parseが通る");
  });
  await test("サンプル：設定ひな形に専用プロファイル・テレメトリOFF・judge無効化", () => {
    const cfg = elements.configOutput.textContent;
    includes(cfg, "専用Chromeプロファイル");
    includes(cfg, "テレメトリ: OFF");
    includes(cfg, "judge: 無効化");
    includes(cfg, "パスワード: スクリプトや設定ファイルに記載しない");
    includes(cfg, "python run_task.py");
  });
  await test("サンプル：脆いステップ数が正しい（open／extract／extract→0）", () => {
    eq(elements.fragileCount.textContent, "0");
  });
  await test("サンプル：定期実行の注記が経路図に出る", () => {
    includes(elements.stepList.textContent, "定期実行：毎朝9時");
  });
  await test("サンプル：認証ステップなしのとき警告文は既定文", () => {
    includes(elements.authWarning.textContent, "専用プロファイルで事前にログインしてください");
  });

  /* ---------- 3. Playwright生成 ---------- */
  await test("Playwright：骨子にsync_playwrightと各操作がある", () => {
    setInput("サイトを開く\n名前を入力する\nボタンをクリックする\n5秒待つ\n一覧を取得する\nもし在庫があれば注文する\n全ての案件を繰り返す\nファイルをダウンロードする");
    setRunner("playwright");
    clickGenerate();
    const code = elements.codeOutput.textContent;
    includes(code, "from playwright.sync_api import sync_playwright");
    includes(code, "launch_persistent_context");
    ok(!code.includes("    context = browser.new_context()"), "一時コンテキストの既定を使わない（注記の言及は除く）");
    ok(!code.includes("    browser.close()"), "永続コンテキストでは browser.close() を使わない");
    includes(code, "page.goto(");
    includes(code, ".fill(");
    includes(code, ".click()");
    includes(code, "wait_for_timeout(1000)");
    includes(code, "inner_text()");
    includes(code, "if True:");
    includes(code, "for item in []:");
    includes(code, "expect_download()");
    eq(elements.stepCount.textContent, "8");
    // 脆いステップ：input・click・wait・download の4件
    eq(elements.fragileCount.textContent, "4");
  });
  await test("Playwright：生成した骨子がPython構文として通る", () => {
    ok(pythonSyntaxOk(elements.codeOutput.textContent), "ast.parseが通る");
  });
  await test("Playwright：認証つきの入力は値を書かず注記だけにする", () => {
    setInput("ログイン情報を入力する\nサイトを開く");
    setRunner("playwright");
    clickGenerate();
    const code = elements.codeOutput.textContent;
    ok(!code.includes(".fill("), "認証つきの入力で .fill( を出さない");
    includes(code, "fill は出さない");
    includes(code, "認証が関わる操作です");
    includes(code, "事前に専用プロファイルでログイン済みであること");
  });
  await test("脆いステップ：認証が関わるステップは種類を問わず脆い", () => {
    setInput("ログイン後のページを開く");
    setRunner("browser-use");
    clickGenerate();
    eq(elements.stepCount.textContent, "1");
    eq(elements.fragileCount.textContent, "1");
  });
  await test("Playwright：認証・定期実行つきの骨子がPython構文として通る", () => {
    setInput("毎朝9時にログインする\nサイトを開く\nログイン情報を入力する");
    setRunner("playwright");
    clickGenerate();
    ok(pythonSyntaxOk(elements.codeOutput.textContent), "ast.parseが通る");
  });
  await test("browser-use：認証・定期実行つきの骨子がPython構文として通る", () => {
    setInput("毎朝9時にログインする\nサイトを開く");
    setRunner("browser-use");
    clickGenerate();
    const code = elements.codeOutput.textContent;
    includes(code, "定期実行：毎朝9時");
    includes(code, "パスワードをスクリプトへ書かない");
    ok(pythonSyntaxOk(code), "ast.parseが通る");
  });
  await test("Playwright：設定ひな形に永続プロファイルの注記があり、テレメトリ・judgeの行はない", () => {
    setInput("サイトを開く");
    setRunner("playwright");
    clickGenerate();
    includes(elements.configOutput.textContent, "launch_persistent_context");
    ok(!elements.configOutput.textContent.includes("テレメトリ"), "Playwrightの設定にテレメトリの行はない");
    ok(!elements.configOutput.textContent.includes("judge"), "Playwrightの設定にjudgeの行はない");
  });

  /* ---------- 4. 認証・未分類 ---------- */
  await test("認証ステップ：警告文が切り替わり、ステップ内に注意書きが出る", () => {
    setInput("ログインする\nサイトを開く");
    setRunner("browser-use");
    clickGenerate();
    includes(elements.authWarning.textContent, "認証ステップが含まれています");
    includes(elements.stepList.textContent, "認証は専用プロファイルで事前に済ませてください");
    eq(elements.fragileCount.textContent, "1");
  });
  await test("認証の属性：入力・クリック型でも認証警告が出る", () => {
    setInput("ログイン情報を入力する\nサイトを開く");
    clickGenerate();
    includes(elements.authWarning.textContent, "認証ステップが含まれています");
    includes(elements.stepList.textContent, "認証は専用プロファイルで事前に済ませてください");
    includes(elements.codeOutput.textContent, "パスワードをスクリプトへ書かない");
  });
  await test("未分類：分類できなかった行が一覧に出る", () => {
    setInput("サイトを開く\n今日の天気は晴れ");
    clickGenerate();
    eq(elements.unclassifiedBox.hidden, false);
    includes(elements.unclassifiedList.textContent, "今日の天気は晴れ");
    eq(elements.fragileCount.textContent, "1"); // otherは脆い
  });
  await test("未分類：注記が「該当するテンプレートなし」になる", () => {
    setInput("今日の天気は晴れ");
    clickGenerate();
    includes(elements.stepList.textContent, "該当するテンプレートなし");
    ok(!elements.stepList.textContent.includes("この種類のテンプレートを選択"), "未分類の行に分類済みの注記は出ない");
  });
  await test("未分類なし：未分類ボックスは隠れる", () => {
    setInput("サイトを開く");
    clickGenerate();
    eq(elements.unclassifiedBox.hidden, true);
  });
  await test("分類済み：注記が「この種類のテンプレートを選択」になる", () => {
    setInput("サイトを開く");
    clickGenerate();
    includes(elements.stepList.textContent, "この種類のテンプレートを選択");
  });

  /* ---------- 5. エラーと空状態 ---------- */
  await test("空入力：エラーを出し、前の結果を隠す", () => {
    setInput("サイトを開く");
    clickGenerate();
    ok(elements.results.classList.contains("visible"), "生成後は結果が見える");
    setInput("");
    clickGenerate();
    includes(elements.errorBox.textContent, "作業文が空です");
    includes(elements.errorBox.textContent, "手順を1行以上入力してから");
    ok(!elements.results.classList.contains("visible"), "空入力では前の結果を隠す");
    eq(elements.emptyState.hidden, false);
  });
  await test("エラー後に正しい入力で生成するとエラーが消える", () => {
    setInput("サイトを開く");
    clickGenerate();
    eq(elements.errorBox.textContent, "");
  });

  /* ---------- 6. コピー ---------- */
  await test("コピー：Clipboard API成功で完了文", async () => {
    clipboardShouldFail = false;
    clipboardText = null;
    setInput("サイトを開く");
    clickGenerate();
    elements.copyButton.click();
    await tick();
    eq(clipboardText, elements.codeOutput.textContent);
    eq(elements.copyStatus.textContent, "骨子をコピーしました。");
  });
  await test("コピー：Clipboard API失敗時はフォールバックで完了文", async () => {
    clipboardShouldFail = true;
    elements.copyButton.click();
    await tick();
    eq(elements.copyStatus.textContent, "骨子をコピーしました。");
    ok(execCommandCalls.includes("copy"), "execCommand(copy)が呼ばれた");
    clipboardShouldFail = false;
  });
  await test("コピー：骨子がないときはエラーを出す", async () => {
    // リセットして骨子を空にする
    confirmResult = true;
    elements.resetButton.click();
    elements.copyButton.click();
    await tick();
    includes(elements.errorBox.textContent, "コピーする骨子がありません");
  });

  /* ---------- 7. リセットと保存 ---------- */
  await test("リセット：confirmがtrueなら入力と保存が消える", () => {
    confirmResult = true;
    setInput("サイトを開く");
    elements.taskInput.dispatch("input");
    ok("browser-task-generator-task" in storage, "保存されている");
    elements.resetButton.click();
    eq(elements.taskInput.value, "");
    ok(!("browser-task-generator-task" in storage), "保存が消えた");
    eq(elements.emptyState.hidden, false);
  });
  await test("リセット：confirmがfalseなら消えない", () => {
    confirmResult = false;
    setInput("サイトを開く");
    elements.taskInput.dispatch("input");
    elements.resetButton.click();
    eq(elements.taskInput.value, "サイトを開く");
    confirmResult = true;
  });
  await test("保存：入力イベントでlocalStorageに保存される", () => {
    setInput("保存テストの作業文");
    elements.taskInput.dispatch("input");
    eq(storage["browser-task-generator-task"], "保存テストの作業文");
    eq(storage["browser-task-generator-runner"], "browser-use");
  });
  await test("保存：ランナー選択が保存される", () => {
    setRunner("playwright");
    radios[1].dispatch("change");
    eq(storage["browser-task-generator-runner"], "playwright");
    setRunner("browser-use");
    radios[0].dispatch("change");
  });

  /* ---------- 8. ヒーロー操作 ---------- */
  await test("heroSample2：不安解消の直後のCTAもサンプルで骨子を作る", () => {
    elements.heroSample2.click();
    eq(elements.stepCount.textContent, "3");
  });
  await test("heroWrite：入力欄へスクロールしフォーカスする", () => {
    elements.inputSection._scrollCalls = [];
    elements.taskInput._focused = false;
    elements.heroWrite.click();
    eq(elements.inputSection._scrollCalls.length, 1);
    eq(elements.inputSection._scrollCalls[0].behavior, "auto");
    eq(elements.taskInput._focused, true);
  });
  await test("リセット：手順数と脆いステップ数を0に戻す", () => {
    confirmResult = true;
    setInput("ボタンをクリックする");
    clickGenerate();
    eq(elements.stepCount.textContent, "1");
    eq(elements.fragileCount.textContent, "1");
    elements.resetButton.click();
    eq(elements.stepCount.textContent, "0");
    eq(elements.fragileCount.textContent, "0");
  });
  await test("emptySample：空状態からサンプルで生成できる", () => {
    confirmResult = true;
    elements.resetButton.click();
    elements.emptySampleButton.click();
    eq(elements.stepCount.textContent, "3");
  });

  /* ---------- 9. 生成物の安全性・体裁 ---------- */
  await test("HTMLに外部リクエスト・fetch・eval・innerHTMLがない", () => {
    ok(!/innerHTML/.test(html), "innerHTMLなし");
    ok(!/fetch\s*\(/.test(html), "fetchなし");
    ok(!/\bXMLHttpRequest\b/.test(html), "XMLHttpRequestなし");
    ok(!/sendBeacon/.test(html), "sendBeaconなし");
    ok(!/\bWebSocket\b/.test(html), "WebSocketなし");
    ok(!/\beval\s*\(/.test(html), "evalなし");
    ok(!/<script[^>]+src=/.test(html), "外部スクリプトなし");
    ok(!/<link[^>]+href="http/.test(html), "外部CSSなし");
  });
  await test("hero-note：設計図であって実行環境ではない注意書きがある", () => {
    includes(html, "これは設計図（骨子）であって、実行環境ではありません");
  });
  await test("骨子コードにパスワード入力欄がない", () => {
    setInput("ログインする\nサイトを開く");
    clickGenerate();
    const code = elements.codeOutput.textContent;
    ok(!/password\s*=/.test(code), "password= の直書きなし");
    includes(code, "パスワードをスクリプトへ書かない");
  });
  await test("全角数字の行でも生成できる", () => {
    setInput("予算３万円以上の案件だけを保存する");
    clickGenerate();
    eq(elements.stepCount.textContent, "1");
    includes(elements.codeOutput.textContent, "予算3万円");
  });

  console.log("\n==== 結果: PASS " + passed + " / FAIL " + failed + " ====");
  if (failures.length) {
    console.log("失敗一覧:");
    failures.forEach((f) => console.log(" - " + f));
    process.exitCode = 1;
  }
})();
