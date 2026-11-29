"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    pass += 1;
  } catch (error) {
    fail += 1;
    console.error("FAIL:", name, "-", error.message);
  }
}

class FakeClassList {
  constructor() { this.items = new Set(); }
  add(name) { this.items.add(name); }
  remove(name) { this.items.delete(name); }
  contains(name) { return this.items.has(name); }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.listeners = Object.create(null);
    this.attributes = Object.create(null);
    this.classList = new FakeClassList();
    this.className = "";
    this.value = "";
    this.type = "";
    this.hidden = false;
    this.text = "";
    this.files = [];
    this.offsetWidth = 1;
  }
  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  addEventListener(type, fn) {
    (this.listeners[type] || (this.listeners[type] = [])).push(fn);
  }
  dispatch(type, event = {}) {
    event.target = event.target || this;
    for (const fn of this.listeners[type] || []) fn(event);
  }
  click() { this.dispatch("click", { target: this }); }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView(options) { this.scrollOptions = options; }
}

class FakeStorage {
  constructor(initial) { this.data = new Map(initial || []); }
  getItem(key) { return this.data.has(key) ? this.data.get(key) : null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
}

// setItem が例外を出す保存先（Cookieをブロックした環境の再現）。
class ThrowingStorage {
  getItem() { return null; }
  setItem() { throw new Error("storage blocked"); }
  removeItem() {}
}

class FakeDocument {
  constructor(reducedMotion) {
    this.body = new FakeElement("body", this);
    this.activeElement = this.body;
    // 引数が false のときだけ「動きを減らさない」文書になる（スライドインの検証用）。
    // 既定は true（動きを減らす）で、従来のテストの動きを変えない。
    const reduced = reducedMotion !== false;
    this.defaultView = {
      matchMedia: () => ({ matches: reduced }),
      setTimeout,
      clearTimeout
    };
  }
  createElement(tagName) { return new FakeElement(tagName, this); }
}

const html = fs.readFileSync("index.html", "utf8");
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/i);
assert.ok(scriptMatch, "index.html にスクリプトがある");
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  globalThis: {},
  document: null,
  window: undefined
};
vm.runInNewContext(scriptMatch[1], sandbox, { filename: "index.html-script.js" });
const API = sandbox.globalThis.SurveyClassifier;

function deepEqual(actual, expected, message) {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);
}

const training = API.BUILTIN_TRAINING;
const sampleTexts = API.SAMPLE_TEXT.split("\n");
const sampleResults = API.classifyTexts(sampleTexts, training);
const sampleSummary = API.summarize(sampleResults);

check("APIを読み込める", () => assert.ok(API));
check("カテゴリが5種類ある", () => assert.equal(API.CATEGORIES.length, 5));
check("内蔵学習データが25件", () => assert.equal(training.length, 25));
check("各カテゴリの内蔵学習データが5件", () => {
  const counts = Object.fromEntries(API.CATEGORIES.map((c) => [c, 0]));
  training.forEach((item) => counts[item.category]++);
  Object.values(counts).forEach((count) => assert.equal(count, 5));
});
check("学習データにカテゴリ外の値がない", () => {
  training.forEach((item) => assert.ok(API.CATEGORIES.includes(item.category)));
});
check("特徴量にbi-gramが含まれる", () => assert.ok(API.featuresFor("abcdef").includes("ab")));
check("特徴量にtri-gramが含まれる", () => assert.ok(API.featuresFor("abcdef").includes("abc")));
check("特徴量で空白を除去する", () => assert.deepEqual(API.featuresFor("あ い").includes("あい"), true));
check("学習モデルの件数が25", () => assert.equal(API.createModel(training).trainingCount, 25));
check("事前確率のカテゴリ件数を保持する", () => assert.equal(API.createModel(training).categoryCounts["その他"], 5));
check("サンプルは10件", () => assert.equal(sampleTexts.length, 10));
check("サンプル10件の分類がすべて完了する", () => assert.equal(sampleResults.length, 10));
check("分類結果にカテゴリがある", () => sampleResults.forEach((r) => assert.ok(API.CATEGORIES.includes(r.category))));
check("分類結果に信頼度がある", () => sampleResults.forEach((r) => assert.ok(r.confidence >= 0 && r.confidence <= 1)));
check("信頼度が有限値", () => sampleResults.forEach((r) => assert.ok(Number.isFinite(r.confidence))));
check("要確認フラグがboolean", () => sampleResults.forEach((r) => assert.equal(typeof r.needsReview, "boolean")));
check("信頼度0.40未満は要確認になる", () => {
  const result = API.classifyOne("まったく未知の文字列xyz", training);
  assert.equal(result.category, "会場・設備");
  assert.ok(result.confidence < 0.40);
  assert.equal(result.needsReview, true);
});
check("信頼度が高い既知の文は要確認にならない", () => {
  const result = API.classifyOne("料理がとても美味しかった", training);
  assert.equal(result.category, "料理・ドリンク");
  assert.ok(result.confidence > 0.99);
  assert.equal(result.needsReview, false);
});
check("1位と2位が接戦のときも要確認になる", () => {
  const result = API.classifyOne("カレーが冷めていて残念だった", training);
  assert.ok(result.confidence - result.secondConfidence < 0.10);
  assert.equal(result.needsReview, true);
});
// サンプル10件の期待カテゴリ（2026-11-22に実測して固定）。
// 1件目だけ生成AI（DeepSeek flash）の分類（料理・ドリンク）と異なり、信頼度40.9%・2位との差8.3%で要確認になる。
// サンプルの多くは学習データの文言と重なるため、この一致率は実データの精度を示さない。
const EXPECTED_SAMPLE_CATEGORIES = ["価格・グッズ", "接客・スタッフ", "会場・設備", "価格・グッズ", "料理・ドリンク", "接客・スタッフ", "価格・グッズ", "会場・設備", "接客・スタッフ", "料理・ドリンク"];
check("サンプル10件の分類結果が固定値と一致する", () => {
  sampleResults.forEach((result, index) => assert.equal(result.category, EXPECTED_SAMPLE_CATEGORIES[index]));
});
check("カテゴリ別件数の合計が10件", () => {
  const total = Object.values(sampleSummary.counts).reduce((a, b) => a + b, 0);
  assert.equal(total, 10);
});
check("代表文の集計プロパティがある", () => assert.ok(sampleSummary.representatives));
check("代表文が表示対象として集計される", () => {
  const reps = Object.values(sampleSummary.representatives).flat();
  assert.ok(reps.length > 0);
});
check("カテゴリごとの代表文は最大3件", () => {
  Object.values(sampleSummary.representatives).forEach((items) => assert.ok(items.length <= 3));
});
check("入力を1行ずつ読み取る", () => {
  deepEqual(API.parseInput("回答\n料理が美味しい"), ["料理が美味しい"]);
});
check("CSVの1列目を読む", () => {
  deepEqual(API.parseInput("自由記述,評価\n料理が美味しい,5"), ["料理が美味しい"]);
});
check("CSVの列名行を自動で除く", () => {
  deepEqual(API.parseInput("コメント,評価\nよかった,5"), ["よかった"]);
});
check("CSVの引用符内カンマを保持する", () => {
  deepEqual(API.parseInput('自由記述,評価\n"料理,ドリンクがよかった",5'), ["料理,ドリンクがよかった"]);
});
check("BOM付きCSVの読み込み", () => {
  deepEqual(API.parseInput("\uFEFF自由記述,評価\nよかった,5"), ["よかった"]);
});
check("空行を読み飛ばす", () => deepEqual(API.parseInput("\n\nよかった\n"), ["よかった"]));
check("読める行がない入力は空配列", () => deepEqual(API.parseInput("自由記述"), []));
check("1行目に「内容」を含む実データを消さない", () => {
  deepEqual(API.parseInput("イベントの内容がよかった\nスタッフが親切"), ["イベントの内容がよかった", "スタッフが親切"]);
});
check("1行だけの「特に意見はない」を消さない", () => {
  deepEqual(API.parseInput("特に意見はない"), ["特に意見はない"]);
});
check("1行1件の貼り付けでカンマを切らない", () => {
  deepEqual(API.parseInput("料理,ドリンクがよかった"), ["料理,ドリンクがよかった"]);
});
check("GoogleフォームのCSVは列名から自由記述の列を探す", () => {
  deepEqual(API.parseInput("タイムスタンプ,自由記述,評価\n2026/11/22 10:00,よかった,5"), ["よかった"]);
});
check("CSV出力で数式として開かれるセルを無害化する", () => {
  const csv = API.resultsToCSV([{ text: "=SUM(A1:A2)", category: "その他", confidence: 0.5, needsReview: false }]);
  assert.ok(csv.includes("\"'=SUM(A1:A2)\""));
});
check("CSV出力にBOMが付く", () => assert.ok(API.resultsToCSV(sampleResults).startsWith("\uFEFF")));
check("CSV出力にヘッダーがある", () => assert.ok(API.resultsToCSV(sampleResults).includes("自由記述")));
check("CSV出力に分類結果を含む", () => assert.ok(API.resultsToCSV(sampleResults).includes(sampleResults[0].category)));
check("CSV出力に信頼度を含む", () => assert.ok(API.resultsToCSV(sampleResults).includes("%")));
check("CSV出力に10件分の明細がある", () => {
  const rows = API.resultsToCSV(sampleResults).split("\r\n");
  assert.equal(rows.length, 11);
});
check("分類結果の決定性", () => {
  deepEqual(API.classifyTexts(sampleTexts, training), API.classifyTexts(sampleTexts, training));
});

const storage = new FakeStorage();
const doc = new FakeDocument();
const app = API.mount(doc, storage);

check("画面のDOMを構築する", () => assert.ok(app.root));
check("初期状態では結果パネルが非表示で空状態が見える", () => {
  assert.equal(app.refs.resultPanel.hidden, true);
  assert.equal(app.refs.empty.hidden, false);
});
check("初期表示の空状態文言を用意する", () => {
  assert.ok(app.refs.empty.textContent.includes("まだ分類していません"));
});
check("空入力のエラー文言", () => {
  app.refs.textarea.value = "";
  assert.equal(app.runClassification(), false);
  assert.equal(app.refs.error.textContent, "入力が空です。自由記述を1行ずつ貼り付けるか、CSVファイルを選んでください。");
});
check("読める行がない場合のエラー", () => {
  app.refs.textarea.value = "自由記述";
  assert.equal(app.runClassification(), false);
  assert.equal(app.refs.error.textContent, "読める行がありませんでした。1行目が列名の場合は2行目以降にデータを入れてください。");
});
check("サンプル入力が10件", () => {
  app.refs.sampleButton.click();
  assert.equal(app.refs.textarea.value.split("\n").length, 10);
});
check("画面から分類を実行できる", () => {
  assert.equal(app.runClassification(), true);
  assert.equal(app.results.length, 10);
});
check("分類後に結果パネルが表示される", () => assert.equal(app.refs.resultPanel.hidden, false));
check("分類後に要約文を表示する", () => assert.ok(app.refs.summary.textContent.includes("最も多いのは")));
check("分類後に代表文の表を表示する", () => assert.ok(app.refs.summaryTable.textContent.length > 0));
check("分類後に明細表を表示する", () => assert.ok(app.refs.detailTable.textContent.length > 0));
check("分類後に明細の信頼度を表示する", () => {
  assert.ok(app.refs.detailTable.textContent.includes("%"));
});
check("同数のとき要約文に同数と書く", () => {
  app.refs.textarea.value = "料理がとても美味しかった\nスタッフの笑顔が素敵だった";
  assert.equal(app.runClassification(), true);
  assert.ok(app.refs.summary.textContent.includes("同数"));
});
check("GoogleフォームのCSVは質問文の列名でも感想の列を読む", () => {
  deepEqual(
    API.parseInput("タイムスタンプ,今回のイベントの感想を教えてください,満足度\n2026/11/22 10:00,よかった,5"),
    ["よかった"]
  );
});

check("一覧にない列名のCSVは列名行を除いて1列目を読む", () => {
  deepEqual(
    API.parseInput("質問,評価\nよかった,5"),
    ["よかった"]
  );
});

check("「タイムスタンプの表示がずれていた」は実データとして残る", () => {
  deepEqual(
    API.parseInput("タイムスタンプの表示がずれていた\nスタッフが親切"),
    ["タイムスタンプの表示がずれていた", "スタッフが親切"]
  );
});

check("列が1列だけのとき、カンマを含む行は途中で切らない", () => {
  deepEqual(
    API.parseInput("感想\n料理,接客ともに良かった"),
    ["料理,接客ともに良かった"]
  );
});

check("列が1列だけのとき、引用符で囲んだセルも正しく読む", () => {
  deepEqual(
    API.parseInput("感想\n\"料理,接客ともに良かった\""),
    ["料理,接客ともに良かった"]
  );
  deepEqual(
    API.parseInput("感想\n\"1行目\n2行目\""),
    ["1行目\n2行目"]
  );
});

check("閉じない引用符があるとき、後ろの回答は1件にまとめない", () => {
  // フォールバックは貼り付けた行そのもの。先頭の引用符が残るのは既知の欠点で、
  // 3件の回答が1件にまとまるよりはましなため、このままにする。
  deepEqual(
    API.parseInput("感想\n\"また来たい\n楽しかった\nスタッフが親切"),
    ["\"また来たい", "楽しかった", "スタッフが親切"]
  );
});

check("保存先がないとき、追加できたと表示しない", () => {
  const noStorageApp = API.mount(new FakeDocument(), null);
  noStorageApp.refs.trainingText.value = "追加するテスト例";
  noStorageApp.refs.trainingCategory.value = "その他";
  assert.equal(noStorageApp.addTraining(), true);
  assert.equal(noStorageApp.refs.trainingMessage.textContent.includes("保存できませんでした"), true);
});

check("タブ区切りのGoogleフォームCSVを読む", () => {
  deepEqual(
    API.parseInput("タイムスタンプ\t感想\t満足度\n2026/11/22 10:00:00\tよかった\t5"),
    ["よかった"]
  );
});

check("末尾に空行があっても列名行はデータにならない", () => {
  deepEqual(
    API.parseInput("質問,評価\nよかった,5\n\n"),
    ["よかった"]
  );
});

check("メールアドレスの列は自由記述の列に選ばない", () => {
  deepEqual(
    API.parseInput("タイムスタンプ,メールアドレス,今回のイベントの感想を教えてください,満足度\n2026/11/22 10:00,foo@example.com,よかった,5"),
    ["よかった"]
  );
});

check("タブで始まるセルもCSV出力で無害化する", () => {
  assert.equal(API.csvEscape("\t悪口").startsWith("\"'"), true);
  assert.equal(API.csvEscape("=1+1").startsWith("\"'"), true);
  assert.equal(API.csvEscape("普通の文").startsWith("\"'"), false);
});

check("保存先が例外を出すとき、追加できたと表示しない", () => {
  const blockedApp = API.mount(new FakeDocument(), new ThrowingStorage());
  blockedApp.refs.trainingText.value = "追加するテスト例";
  blockedApp.refs.trainingCategory.value = "その他";
  assert.equal(blockedApp.addTraining(), true);
  assert.equal(blockedApp.refs.trainingMessage.textContent.includes("保存できませんでした"), true);
});

check("カンマを含む行を数行貼っても途中で切らない", () => {
  deepEqual(
    API.parseInput("料理,接客ともに良かった\n会場,広かった"),
    ["料理,接客ともに良かった", "会場,広かった"]
  );
});

check("列名が質問文のとき、読んだ列を画面に表示する", () => {
  const motionDoc = new FakeDocument(false);
  const motionApp = API.mount(motionDoc, new FakeStorage());
  motionApp.refs.textarea.value = "タイムスタンプ,今回のイベントの感想を教えてください,満足度\n2026/11/22 10:00,よかった,5";
  assert.equal(motionApp.runClassification(), true);
  assert.equal(motionApp.refs.columnNote.textContent.includes("今回のイベントの感想を教えてください"), true);
});

check("スライドインは初回だけ再生される", () => {
  // 動きを減らさない文書で載せないと entering が付かず、検証にならない。
  const motionDoc = new FakeDocument(false);
  const motionApp = API.mount(motionDoc, new FakeStorage());
  let enteringAdds = 0;
  const originalAdd = motionApp.refs.resultPanel.classList.add.bind(motionApp.refs.resultPanel.classList);
  motionApp.refs.resultPanel.classList.add = function (name) {
    if (name === "entering") enteringAdds += 1;
    return originalAdd(name);
  };
  motionApp.refs.textarea.value = "料理がとても美味しかった";
  assert.equal(motionApp.runClassification(), true);
  assert.equal(enteringAdds, 1);
  motionApp.runClassification();
  assert.equal(enteringAdds, 1);
});
check("追加学習データを追加できる", () => {
  app.refs.trainingText.value = "追加するテスト例";
  app.refs.trainingCategory.value = "その他";
  assert.equal(app.addTraining(), true);
  assert.equal(app.training.length, 26);
});
check("追加学習データがlocalStorageに保存される", () => {
  const stored = JSON.parse(storage.getItem(API.STORAGE_KEY));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].text, "追加するテスト例");
});
check("学習データを削除できる", () => {
  const item = app.training.find((entry) => entry.text === "追加するテスト例");
  assert.equal(app.removeTraining(item), true);
  assert.equal(app.training.length, 25);
});
check("削除結果がlocalStorageに保存される", () => {
  assert.deepEqual(JSON.parse(storage.getItem(API.STORAGE_KEY)), []);
});
check("localStorageの学習データを復元する", () => {
  storage.setItem(API.STORAGE_KEY, JSON.stringify([{ text: "復元例", category: "料理・ドリンク" }]));
  const restored = API.mount(new FakeDocument(), storage);
  assert.equal(restored.training.length, 26);
  assert.equal(restored.training[25].text, "復元例");
});
check("不正なlocalStorage値を無視する", () => {
  storage.setItem(API.STORAGE_KEY, "{壊れたJSON");
  assert.equal(API.safeLoad(storage).length, 0);
});
check("リセットの1回目は確認表示になる", () => {
  app.refs.trainingText.value = "リセット対象";
  app.refs.trainingCategory.value = "その他";
  app.addTraining();
  assert.equal(app.resetTraining(), false);
  assert.equal(app.refs.resetTrainingButton.textContent, "もう一度押すとリセットします");
});
check("リセットの2回目で追加例を消す", () => {
  assert.equal(app.resetTraining(), true);
  assert.equal(app.training.length, 25);
});
check("リセット後に保存データを空にする", () => {
  assert.deepEqual(JSON.parse(storage.getItem(API.STORAGE_KEY)), []);
});
check("リセット確認をキャンセルすると通常表示に戻る", () => {
  app.resetTraining();
  app.cancelReset();
  assert.equal(app.refs.resetTrainingButton.textContent, "追加した学習データをリセットする");
});
check("CSV保存ボタンの文言がある", () => {
  assert.equal(app.refs.exportButton.textContent, "分類結果をCSVで保存する");
});
check("CSV保存内容に全明細が含まれる", () => {
  const csv = API.resultsToCSV(app.results);
  assert.ok(csv.includes(app.results[0].text));
  assert.equal(csv.split("\r\n").length, app.results.length + 1);
});
check("分類結果の再実行で結果が同じ", () => {
  const first = JSON.stringify(app.results);
  app.runClassification();
  assert.equal(JSON.stringify(app.results), first);
});
check("CSVファイル入力欄を設置する", () => assert.equal(app.refs.fileInput.type, "file"));
check("Shift_JISの注意書きが画面にある", () => {
  assert.ok(app.root.textContent.includes("Shift_JIS"));
});
check("学習データの案内文が画面にある", () => {
  assert.ok(app.root.textContent.includes("自分の例を追加すると"));
});
check("注意点に形態素解析を使わない旨がある", () => {
  assert.ok(app.root.textContent.includes("形態素解析は行いません"));
});
check("注意点に独立性の仮定がある", () => {
  assert.ok(app.root.textContent.includes("独立性を仮定"));
});
check("注意点にブラウザ内処理の価値がある", () => {
  assert.ok(app.root.textContent.includes("ブラウザ内で完結"));
});

console.log(`PASS: ${pass} / FAIL: ${fail}`);
if (fail > 0) process.exitCode = 1;
