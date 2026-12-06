/* コンサル依頼前チェック 動作検証テスト（DESIGN-PLAN.md §7.3）
 * HTML 内の <style> と <script> を抽出し、vm と最小限の DOM シムで検証する。依存パッケージなし。
 * 実行: node test.js [HTMLファイル]
 * 省略時は、このファイルと同じフォルダの consult-index.html、なければ index.html を読む。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const htmlPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : ["consult-index.html", "index.html"].map((name) => path.join(__dirname, name)).find((file) => fs.existsSync(file));
if (!htmlPath) throw new Error("consult-index.html も index.html も見つかりません");

const html = fs.readFileSync(htmlPath, "utf8");
const css = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n");
const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join("\n");

/* ---------- 期待値 ---------- */

const STORE_KEY = "consult-precheck:v1";

const TOKENS = {
  "--bg": "#F5F5F7",
  "--paper": "#FFFFFF",
  "--ink": "#1D1D1F",
  "--sub": "#6E6E73",
  "--line": "#D2D2D7",
  "--accent": "#0066CC"
};

const BANNED = ["嘘つき", "詐欺", "悪徳", "ぼったくり", "危険", "違法", "絶対NG", "騙されている", "確実に失敗"];

const DISCLAIMER = "本ツールは、外部コンサルティング等の依頼前に確認すべき一般的な観点を発注側で自己点検するための参考チェックリストです。特定の事業者や提案の適否・合法性を判定・保証するものではなく、法的助言を行うものでもありません。契約書の法的判断は弁護士へ、契約トラブルは消費者ホットライン（188）等の公的窓口へご相談ください。";

const OFFER_PHRASES = ["提供を準備中", "料金は発生しません", "法律事務は対象外"];

const OFFER_BANNED = ["申し込む", "購入する"];

const OFFER_REQUIRED = [
  "相談できるのは、業務要件・成果物・AI技術の妥当性についての壁打ちです。",
  "弁護士",
  "188",
  "成果物の形式、納期、キャンセル条件は未定です。"
];

const PLAN_ASKS = {
  "1-1": "契約前に、当方の現状や業務の流れ、予算、人員をお伝えする場を設けていただけますか。",
  "1-2": "ご提案のうち、当方の業種や規模、人員に合わせて決めた部分を教えてください。",
  "1-3": "達成の目安となる指標と、そこまでの手順、日程を教えてください。",
  "1-4": "導入後に当方で必要になる作業と、おおよその時間を教えてください。",
  "2-1": "当方と近い規模や課題の支援事例があれば、期間と取り組み内容を差し支えない範囲で教えてください。",
  "2-2": "契約後に実務を担当される方のご経歴と、稼働の頻度を教えてください。",
  "2-3": "ご対応いただける範囲と、対象外になる範囲を教えてください。",
  "2-4": "再委託の予定の有無と、窓口の責任者の方を教えてください。",
  "3-1": "基本料金に含まれる支援の範囲と、成果物の形式、納品時期を書面でいただけますか。",
  "3-2": "今回の契約が準委任と請負のどちらを想定しているか、違いも含めて教えてください。",
  "3-3": "範囲外の作業をお願いする場合の、ご相談の手順と費用の決め方を教えてください。",
  "3-4": "契約終了後に当方へ残る資料、データ、アカウント権限と、引き継ぎの方法を教えてください。",
  "4-1": "お見積りの内訳（作業項目、工数、回数、期間）をいただけますか。",
  "4-2": "初期費用、月額費用、成功報酬、実費を含めた総額と、追加費用が発生する条件を教えてください。",
  "4-3": "お支払いの時期とその理由を教えてください。分割や後払いが可能かどうかも伺いたいです。",
  "4-4": "見込まれる効果の前提条件と、効果が出にくい場合を教えてください。",
  "5-1": "契約期間、自動更新の有無、中途解約の通知期限と違約金の条件を、書面で確認させてください。",
  "5-2": "秘密保持の取り決めと、制作物や資料の著作権・利用権の帰属を教えてください。",
  "5-3": "持ち帰って検討し、他社のお見積りとも比べたいので、お返事の期限を教えてください。",
  "5-4": "お支払いの手続きは契約書面と重要事項を確認した後に進めたいので、書面をいただける時期を教えてください。"
};

const BAND_ASK = "契約前に質問推奨";
const BAND_ALIGN = "要すり合わせの項目がある";
const BAND_GOOD = "確認が進んでいる";

// 市場調査 §8-1 の分類と質問
const RESEARCH = [
  ["課題整理と提案の具体性", [
    "契約前に自社の現状・業務フロー・制約条件（予算・人員）のヒアリングがあったか",
    "提案内容が一般論ではなく、自社の業種・規模・リソースを前提に具体化されているか",
    "ゴール（達成指標・成功の定義）と、そこに至る手順・スケジュールが説明されているか",
    "導入後に自社側で必要な稼働時間・運用負荷が事前に提示されているか"
  ]],
  ["実績・専門性と担当体制の透明性", [
    "自社と同規模または類似課題での具体的な支援事例（期間・取り組み内容）を確認できたか",
    "契約後に実際に実務を担当するメンバー（経歴・稼働頻度）が明確になっているか",
    "「対応できる領域」と「対応できない領域（対象外）」の線引きが誠実に説明されているか",
    "再委託（下請けへの丸投げ）の有無や、窓口責任者が明示されているか"
  ]],
  ["成果物・業務範囲（スコープ）の明確さ", [
    "支援範囲（どこまでが基本料金内か）と成果物の形式・納品時期が書面で明記されているか",
    "契約の性質が「助言・伴走（準委任）」か「成果物完成（請負）」か説明を受け理解したか",
    "範囲外の追加要望が発生した場合の相談手順・費用ルールが確認できているか",
    "契約終了後に自社へノウハウ・データ・アカウント権限が残る設計（自走支援）になっているか"
  ]],
  ["料金体系と費用対効果の納得感", [
    "見積書に金額の内訳（作業項目・工数・回数・期間など）が記載されているか",
    "初期費用・月額費用・成功報酬・実費など、総額と追加費用の発生条件が明確か",
    "支払タイミング（一括前払いか分割・後払いか）に無理がなく、根拠が納得できるか",
    "「必ず儲かる」「確実に元が取れる」等の過剰な保証ではなく、効果の前提条件やリスクも説明されているか"
  ]],
  ["契約条件・解約ルール・検討プロセス", [
    "契約期間・自動更新の有無・中途解約の通知期限と違約金条件を書面で確認したか",
    "秘密保持（NDA）および制作物・ドキュメントの著作権・利用権の帰属が確認できているか",
    "「今日中の即決割引」「今決めないと枠が埋まる」等の焦らせがなく、持ち帰り検討・相見積もりの時間があるか",
    "契約書面・重要事項の確認前に決済手続きや借入・高額分割払いを勧められていないか"
  ]]
];

/* ---------- 最小限の DOM シム ---------- */

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

class Element {
  constructor(tag) {
    this.tag = tag.toLowerCase();
    this.parent = null;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.style = {};
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.selected = false;
    this.offsetHeight = 0;
    this.scrollHeight = 0;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "value") this.value = String(value);
    if (name === "hidden" || name === "disabled") this[name] = true;
  }
  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null;
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node instanceof Element) node.parent = this;
      this.children.push(node);
    }
  }
  get textContent() {
    return this.children.map((node) => (node instanceof Element ? node.textContent : String(node))).join("");
  }
  set textContent(text) {
    this.children = text === "" ? [] : [String(text)];
  }
  addEventListener(type, listener) {
    (this.listeners[type] = this.listeners[type] || []).push(listener);
  }
  async fire(type) {
    await Promise.all((this.listeners[type] || []).map((listener) => listener({ type, preventDefault() {} })));
  }
  focus() {}
  select() { this.selected = true; }
  scrollIntoView() {}
  all() {
    return this.children.filter((node) => node instanceof Element).flatMap((node) => [node, ...node.all()]);
  }
}

function parseHtml(source) {
  const root = new Element("root");
  let current = root;
  const markup = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!doctype[^>]*>/i, "")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  for (const [, close, tag, attributes, text] of markup.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/gi)) {
    if (text !== undefined) {
      current.append(text);
    } else if (close) {
      current = current.parent || root;
    } else {
      const node = new Element(tag);
      for (const [, name, dq, sq] of attributes.matchAll(/([^\s="'\/]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g)) {
        const raw = dq !== undefined ? dq : (sq !== undefined ? sq : "");
        node.setAttribute(name, raw.replace(/&amp;/g, "&"));
      }
      current.append(node);
      if (!VOID_TAGS.has(node.tag)) current = node;
    }
  }
  return root;
}

// 1回の呼び出しが1回のページ読み込みに当たる
function openPage(options = {}) {
  const root = parseHtml(options.html || html);
  const storage = { ...options.storage };
  const page = { storage, confirmResult: true, confirmMessages: [], clipboard: null, clipboardFails: false, execResult: false };
  page.byId = (id) => root.all().find((node) => node.getAttribute("id") === id) || null;

  const sandbox = {
    document: {
      documentElement: root.all().find((node) => node.tag === "html"),
      getElementById: page.byId,
      createElement: (tag) => new Element(tag),
      execCommand: () => page.execResult
    },
    localStorage: {
      getItem: (key) => {
        if (options.storageFails) throw new Error("storage unavailable");
        return key in storage ? storage[key] : null;
      },
      setItem: (key, value) => {
        if (options.storageFails) throw new Error("storage unavailable");
        storage[key] = String(value);
      },
      removeItem: (key) => { delete storage[key]; }
    },
    navigator: {
      clipboard: {
        writeText: async (text) => {
          if (page.clipboardFails) throw new Error("clipboard unavailable");
          page.clipboard = text;
        }
      }
    },
    confirm: (message) => {
      page.confirmMessages.push(message);
      return page.confirmResult;
    },
    addEventListener() {}
  };
  sandbox.window = sandbox;
  vm.runInNewContext(script, sandbox);

  page.text = (id) => page.byId(id).textContent;
  page.click = (id) => page.byId(id).fire("click");
  page.radio = (id, value) => root.all().find((node) =>
    node.tag === "input" && node.getAttribute("name") === `answer-${id}` && node.value === value);
  page.choose = (id, value) => page.radio(id, value).fire("change");
  page.checkedCount = () => root.all().filter((node) => node.tag === "input" && node.checked).length;
  page.fieldsets = () => root.all().filter((node) => node.tag === "fieldset");
  return page;
}

/* ---------- テスト枠 ---------- */

let passed = 0;
let total = 0;

async function check(name, run) {
  total += 1;
  try {
    await run();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.log(`FAIL  ${name} -> ${String((error && error.message) || error).replace(/\s+/g, " ")}`);
  }
}

function ok(condition, reason) {
  if (!condition) throw new Error(reason);
}

function equal(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, `${label}：期待 ${e}、実際 ${a}`);
}

/* ---------- テスト本体 ---------- */

async function main() {
  // document のない環境で読み込み、DOM に触れない関数とデータだけを取り出す
  const app = vm.runInNewContext(
    `${script}\n;({ CATEGORIES, QUESTIONS, completion, judgeBand, buildLetter });`, {});
  const { CATEGORIES, QUESTIONS } = app;
  const ids = QUESTIONS.map((item) => item.id);
  const askOf = (id) => QUESTIONS.find((item) => item.id === id).ask;

  // 全問を base で答え、changes の分だけ差し替える
  const answersOf = (base, changes = {}) => ({ ...Object.fromEntries(ids.map((id) => [id, base])), ...changes });
  const partials = (count) => Object.fromEntries(ids.slice(0, count).map((id) => [id, "partial"]));
  const saved = (answers) => ({ storage: { [STORE_KEY]: JSON.stringify(answers) } });
  const percentOf = (answers) => app.completion(answers, QUESTIONS);
  const expectBand = (answers, percent, name) => {
    equal(percentOf(answers), percent, "完了度");
    equal(app.judgeBand(answers).name, name, "帯");
  };

  const staticNodes = parseHtml(html).all();
  const staticById = (id) => staticNodes.find((node) => node.getAttribute("id") === id);
  const leadIn = staticNodes.find((node) => node.tag === "p" && node.textContent.includes("【先行案内受付中】"));
  const bodyText = staticNodes.find((node) => node.tag === "body").textContent;

  /* 静的検査：32 */

  const rootBlock = (css.match(/:root\s*\{([^}]*)\}/) || [])[1] || "";
  for (const [name, value] of Object.entries(TOKENS)) {
    await check(`静的検査：固定トークン ${name} が ${value} のまま :root にある`, () => {
      const pattern = new RegExp(`(?<![\\w-])${name}\\s*:\\s*([^;]+);`, "g");
      equal([...rootBlock.matchAll(pattern)].map((m) => m[1].trim()), [value], ":root の宣言");
      equal([...css.matchAll(pattern)].length, 1, "CSS全体での宣言数");
    });
  }

  await check("静的検査：CSS内の :root 外に生 hex が0件", () => {
    const cssWithoutRoot = css.replace(/:root\s*\{[^}]*\}/g, "");
    equal(cssWithoutRoot.match(/#[0-9a-f]{3,8}\b/gi) || [], [], ":root 外の生 hex");
  });

  await check("静的検査：影が0件", () => {
    equal(html.match(/box-?shadow|text-?shadow|drop-shadow/gi) || [], [], "影の指定");
  });
  await check("静的検査：グラデーションが0件", () => {
    equal(html.match(/[\w-]*gradient\s*\(/gi) || [], [], "グラデーションの指定");
  });

  // title・meta・画面の文言・スクリプト内の文言をまとめて見るため、HTML全文を対象にする
  for (const word of BANNED) {
    await check(`静的検査：禁止語「${word}」がない`, () => {
      const at = html.indexOf(word);
      ok(at < 0, `見つかった箇所：${html.slice(Math.max(0, at - 15), at + word.length + 15)}`);
    });
  }

  const isExternal = (url) => /(^|[\s,])(https?:)?\/\//i.test(url || "");
  await check("静的検査：fetch・XMLHttpRequest などの通信処理がない", () => {
    equal(script.match(/\bfetch\s*\(|\bXMLHttpRequest\b|\bsendBeacon\b|\bWebSocket\b|\bEventSource\b/g) || [], [], "通信処理");
  });
  await check("静的検査：外部スクリプトを読み込まない", () => {
    equal(html.match(/<script\b[^>]*\ssrc\s*=[^>]*>/gi) || [], [], "src付きのscript");
  });
  await check("静的検査：外部画像を読み込まない", () => {
    const images = staticNodes.filter((node) => node.tag === "img" &&
      (isExternal(node.getAttribute("src")) || isExternal(node.getAttribute("srcset"))));
    equal(images.map((node) => node.attributes), [], "外部画像");
  });
  await check("静的検査：リンク以外に外部のファイルを読み込む指定がない", () => {
    const loads = staticNodes.filter((node) => node.tag !== "a" && node.tag !== "img" &&
      ["src", "srcset", "poster", "data"].some((name) => isExternal(node.getAttribute(name))));
    const links = staticNodes.filter((node) => node.tag === "link" &&
      node.getAttribute("rel") !== "canonical" && isExternal(node.getAttribute("href")));
    equal([...loads, ...links].map((node) => node.attributes), [], "外部を読み込む要素");
    equal(html.match(/@import\b|url\(\s*["']?(?:https?:)?\/\/[^)]*\)/gi) || [], [], "外部を読み込むCSS");
  });

  await check("静的検査：免責の全文が折りたたまれずにある", () => {
    const node = staticById("disclaimer");
    ok(node, "#disclaimer がない");
    equal(node.textContent.trim(), DISCLAIMER, "免責文");
    for (let box = node; box; box = box.parent) ok(!box.hidden && box.tag !== "details", `${box.tag} で隠れている`);
  });
  await check("静的検査：先行案内の導入文に、準備中・料金なし・法律事務は対象外がある", () => {
    ok(leadIn, "【先行案内受付中】の段落がない");
    for (const phrase of OFFER_PHRASES) ok(leadIn.textContent.includes(phrase), `「${phrase}」がない`);
  });
  await check("静的検査：2つの登録ボタンの直前に、準備中・料金なし・法律事務は対象外がある", () => {
    for (const id of ["lead-spot", "lead-diagnosis"]) {
      const link = staticById(id);
      ok(link, `#${id} がない`);
      const siblings = link.parent.parent.children.filter((node) => node instanceof Element);
      const before = siblings[siblings.indexOf(link.parent) - 1];
      for (const phrase of OFFER_PHRASES) {
        ok(before && before.textContent.includes(phrase), `#${id} の直前に「${phrase}」がない`);
      }
    }
  });

  for (const price of ["9,800", "49,800"]) {
    await check(`静的検査：${price}円を税込で表示している`, () => {
      // 「49,800円」の一部を「9,800円」と数えないよう、直前の数字とカンマを除く
      ok(new RegExp(`(?<![\\d,])${price}円税込`).test(bodyText), `導入文に「${price}円税込」がない`);
      ok(new RegExp(`(?<![\\d,])${price}円（税込）`).test(bodyText), `料金欄に「${price}円（税込）」がない`);
    });
  }

  await check("静的検査：先行案内の禁止表現「申し込む」「購入する」がない", () => {
    for (const word of OFFER_BANNED) {
      const at = html.indexOf(word);
      ok(at < 0, `「${word}」が見つかった：${html.slice(Math.max(0, at - 15), at + word.length + 15)}`);
    }
  });
  await check("静的検査：先行案内に相談範囲・弁護士・188・未定条件が記載されている", () => {
    for (const phrase of OFFER_REQUIRED) {
      ok(bodyText.includes(phrase), `「${phrase}」がない`);
    }
  });
  await check("静的検査：先行案内の mailto リンクがパーセントエンコードされ、件名・本文雛形・機密注意と送信先表記がある", () => {
    const expectedSubjects = {
      "lead-spot": "【先行案内】スポット相談（60分・9,800円税込）",
      "lead-diagnosis": "【先行案内】業務棚卸し・AI活用診断（49,800円税込）"
    };
    for (const [id, subject] of Object.entries(expectedSubjects)) {
      const href = staticById(id).getAttribute("href") || "";
      ok(href.startsWith("mailto:velvet-orbit-317@muse.ai?"), `#${id} の宛先が一致しない`);
      ok(/^[\x20-\x7E]+$/.test(href), `#${id} の href に未エンコードの非ASCII文字が含まれる`);
      const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
      equal(params.get("subject"), subject, `#${id} の subject`);
      const body = params.get("body") || "";
      ok(body.includes("お名前："), `#${id} の body に「お名前：」がない`);
      ok(body.includes("ご希望の連絡方法："), `#${id} の body に「ご希望の連絡方法：」がない`);
      ok(body.includes("提案書・社名・契約書等の機密情報はメールに書かないでください"), `#${id} の body に機密情報注意がない`);
    }
    ok(bodyText.includes("velvet-orbit-317@muse.ai"), "送信先アドレスが画面に明記されていない");
    ok(bodyText.includes("Webメールの方はこのアドレス宛に送信してください"), "Webメール向けの案内がない");
  });
  await check("静的検査：個人情報の扱い（#privacy）に利用目的・第三者非提供・回答非送信がある", () => {
    const heading = staticById("privacy");
    ok(heading, "#privacy がない");
    const sectionText = heading.parent.textContent.slice(heading.parent.textContent.indexOf("個人情報の扱い"));
    ok(sectionText.includes("メールアドレス") && sectionText.includes("お名前"), "取得情報の記載がない");
    ok(sectionText.includes("先行案内の連絡にのみ使用"), "利用目的の限定がない");
    ok(sectionText.includes("第三者へ提供しません"), "第三者非提供の記載がない");
    ok(sectionText.includes("サーバーへ送られません"), "回答内容がサーバーへ送られない記載がない");
  });
  await check("静的検査：読み取り専用質問文欄に resize: none があり、無効ボタンに :active が効かない", () => {
    ok(/\.letter\s*\{[^}]*resize\s*:\s*none\s*;/s.test(css), ".letter に resize: none がない");
    ok(/\.button\.primary:not\(:disabled\):not\(\[aria-disabled="true"\]\):active/.test(css), "無効主ボタンの :active 除外がない");
  });

  /* 質問データ：10 */

  await check("質問データ：総数が20問で、画面にも20問出る", () => {
    equal(QUESTIONS.length, 20, "データの質問数");
    equal(new Set(ids).size, 20, "重複を除いた質問番号の数");
    equal(openPage().fieldsets().length, 20, "画面の質問数");
  });
  await check("質問データ：カテゴリが5つ", () => {
    equal(CATEGORIES.length, 5, "カテゴリ数");
  });
  for (let i = 0; i < 5; i += 1) {
    await check(`質問データ：カテゴリ${i + 1}が4問`, () => {
      ok(CATEGORIES[i], "カテゴリがない");
      equal(CATEGORIES[i].items.map((item) => item.id), [1, 2, 3, 4].map((n) => `${i + 1}-${n}`), "質問番号");
    });
  }
  await check("質問データ：カテゴリ名と質問文が市場調査 §8-1 と一致", () => {
    RESEARCH.forEach(([name, texts], i) => {
      equal(CATEGORIES[i].name, name, `カテゴリ${i + 1}の名前`);
      texts.forEach((text, j) => equal(CATEGORIES[i].items[j].text, text, `${i + 1}-${j + 1}`));
    });
  });
  await check("質問データ：全問に相手へ送る文がある", () => {
    const lacking = QUESTIONS.filter((item) => typeof item.ask !== "string" || !/\S。$/.test(item.ask));
    equal(lacking.map((item) => item.id), [], "送る文がない質問");
    equal(new Set(QUESTIONS.map((item) => item.ask)).size, QUESTIONS.length, "重複を除いた文の数");
  });
  await check("質問データ：20問の相手に送る文（ask）が DESIGN-PLAN.md §5.3 と一致する", () => {
    for (const item of QUESTIONS) {
      equal(item.ask, PLAN_ASKS[item.id], `${item.id} の ask`);
    }
  });

  /* 採点と帯：13 */

  await check("採点と帯：全問「確認できた」で100%", () => {
    equal(percentOf(answersOf("yes")), 100, "完了度");
  });
  await check("採点と帯：全問「一部不明」で50%", () => {
    equal(percentOf(answersOf("partial")), 50, "完了度");
  });
  await check("採点と帯：全問「未確認」で0%", () => {
    equal(percentOf(answersOf("no")), 0, "完了度");
  });
  await check("採点と帯：1問だけ「一部不明」なら切り捨てで97%", () => {
    equal(percentOf(answersOf("yes", partials(1))), 97, "完了度");
  });
  await check("採点と帯：80%で未確認0件なら「確認が進んでいる」", () => {
    expectBand(answersOf("yes", partials(8)), 80, BAND_GOOD);
  });
  await check("採点と帯：80%でも未確認が1件あれば「要すり合わせの項目がある」", () => {
    expectBand(answersOf("yes", { ...partials(6), "5-3": "no" }), 80, BAND_ALIGN);
  });
  await check("採点と帯：80%に届かなければ、未確認0件でも「要すり合わせの項目がある」", () => {
    expectBand(answersOf("yes", partials(9)), 77, BAND_ALIGN);
  });
  await check("採点と帯：50%は「要すり合わせの項目がある」、50%未満は「契約前に質問推奨」", () => {
    expectBand(answersOf("partial"), 50, BAND_ALIGN);
    expectBand(answersOf("partial", { "1-1": "no" }), 47, BAND_ASK);
  });
  await check("採点と帯：5-4が未確認なら、完了度が高くても「契約前に質問推奨」と理由を出す", () => {
    const answers = answersOf("yes", { "5-4": "no" });
    expectBand(answers, 95, BAND_ASK);
    ok(app.judgeBand(answers).reason.includes("5-4が未確認のため、手続きの前に質問することをおすすめします"), "理由の文がない");
    expectBand(answersOf("yes", { "5-4": "partial" }), 97, BAND_GOOD);
    equal(app.judgeBand(answersOf("no")).reason, "", "5-4だけが原因ではない時の理由");
  });
  await check("採点と帯：未回答がある間は結果を出さず、全問答えると出す", async () => {
    const answers = answersOf("yes");
    delete answers["5-4"];
    const page = openPage(saved(answers));
    await page.click("show-result");
    equal([page.byId("result").hidden, page.byId("letter-section").hidden], [true, true], "19問回答時の非表示");
    await page.choose("5-4", "yes");
    await page.click("show-result");
    equal([page.byId("result").hidden, page.byId("letter-section").hidden], [false, false], "20問回答時の非表示");
    equal(page.text("percent"), "100%", "画面の完了度");
  });
  await check("採点と帯：カテゴリ別完了度（8点満点・切り捨て）と #by-category の表示", async () => {
    const answers = answersOf("yes", {
      "2-1": "partial", // カテゴリ2: 7/8 = 87.5 -> 87%
      "3-1": "partial", "3-2": "no", // カテゴリ3: 5/8 = 62.5 -> 62%
      "4-1": "partial", "4-2": "no", "4-3": "no", // カテゴリ4: 3/8 = 37.5 -> 37%
      "5-1": "no", "5-2": "no", "5-3": "no", "5-4": "no" // カテゴリ5: 0/8 = 0%
    });
    const expectedPercents = [100, 87, 62, 37, 0];
    CATEGORIES.forEach((category, i) => {
      equal(app.completion(answers, category.items), expectedPercents[i], `カテゴリ${i + 1}の計算`);
    });
    const page = openPage(saved(answers));
    await page.click("show-result");
    const rows = page.byId("by-category").children.filter((node) => node instanceof Element);
    equal(rows.length, 5, "#by-category の行数");
    rows.forEach((row, i) => {
      const dt = row.children.find((node) => node instanceof Element && node.tag === "dt");
      const dd = row.children.find((node) => node instanceof Element && node.tag === "dd");
      equal(dt.textContent, CATEGORIES[i].name, `#by-category ${i + 1}行目のカテゴリ名`);
      equal(dd.textContent, `${expectedPercents[i]}%`, `#by-category ${i + 1}行目の完了度`);
    });
  });
  await check("採点と帯：#open-count と #bands（aria-current=\"true\" と「現在」）の表示", async () => {
    const cases = [
      { answers: answersOf("yes", { "5-4": "no" }), open: 1, band: BAND_ASK },
      { answers: answersOf("yes", { "1-1": "partial", "2-2": "no" }), open: 2, band: BAND_ALIGN },
      { answers: answersOf("yes", { "1-1": "partial" }), open: 1, band: BAND_GOOD }
    ];
    for (const c of cases) {
      const page = openPage(saved(c.answers));
      await page.click("show-result");
      equal(page.text("open-count"), `契約前に確認しておきたい項目：${c.open}件`, `${c.band} の #open-count`);
      const items = page.byId("bands").children.filter((node) => node instanceof Element);
      equal(items.length, 3, "#bands の段数");
      const current = items.filter((node) => node.getAttribute("aria-current") === "true");
      equal(current.length, 1, "aria-current=\"true\" の件数");
      ok(current[0].textContent.includes(c.band) && current[0].textContent.includes("現在"), "選択中の帯と「現在」表示");
      const others = items.filter((node) => node !== current[0]);
      for (const other of others) {
        equal(other.getAttribute("aria-current"), null, "非選択の帯の aria-current");
        ok(!other.textContent.includes("現在"), "非選択の帯に「現在」がない");
      }
    }
  });
  await check("採点と帯：結果表示後に回答を変更すると、完了度・帯・質問文が即時更新される", async () => {
    const page = openPage(saved(answersOf("yes")));
    await page.click("show-result");
    equal(page.text("percent"), "100%", "変更前の完了度");
    equal(page.byId("letter-body").hidden, true, "変更前は質問文欄が非表示");
    await page.choose("5-4", "no");
    equal(page.text("percent"), "95%", "変更後の完了度");
    equal(page.text("open-count"), "契約前に確認しておきたい項目：1件", "変更後の件数");
    const current = page.byId("bands").children.find((node) => node instanceof Element && node.getAttribute("aria-current") === "true");
    ok(current && current.textContent.includes(BAND_ASK), "変更後の帯");
    equal(page.byId("reason").hidden, false, "5-4理由の表示");
    equal(page.byId("letter-body").hidden, false, "変更後は質問文欄が表示");
    ok(page.byId("letter").value.includes(askOf("5-4")), "変更後の質問文に5-4が入る");
  });

  /* 質問文：9 */

  await check("質問文：該当0件なら質問文を作らず、欄の代わりに案内を出す", async () => {
    equal(app.buildLetter(answersOf("yes")), "", "質問文");
    const page = openPage(saved(answersOf("yes")));
    await page.click("show-result");
    equal(page.byId("letter-section").hidden, false, "質問文の節の非表示");
    equal(page.byId("letter-body").hidden, true, "欄とボタンの非表示");
    equal(page.byId("no-letter").hidden, false, "案内の非表示");
  });
  await check("質問文：「確認できた」の項目は含めない", () => {
    const letter = app.buildLetter(answersOf("no", { "2-1": "yes" }));
    ok(letter.includes(askOf("2-2")), "未確認の2-2が入っていない");
    ok(!letter.includes(askOf("2-1")), "確認できた2-1が入っている");
  });
  await check("質問文：「一部不明」の項目を含める", () => {
    ok(app.buildLetter(answersOf("yes", { "3-2": "partial" })).includes(askOf("3-2")), "3-2が入っていない");
  });
  await check("質問文：「未確認」の項目を含める", () => {
    ok(app.buildLetter(answersOf("yes", { "4-1": "no" })).includes(askOf("4-1")), "4-1が入っていない");
  });
  await check("質問文：該当する項目だけに1から連番を付ける", () => {
    const letter = app.buildLetter(answersOf("yes", { "1-2": "no", "3-4": "partial", "5-1": "no" }));
    equal(letter.split("\n").filter((line) => /^\d+\. /.test(line)),
      [`1. ${askOf("1-2")}`, `2. ${askOf("3-4")}`, `3. ${askOf("5-1")}`], "番号付きの行");
  });

  await check("質問文：一部不明・未確認で質問直下の .added が表示され、確認できたで隠れる", async () => {
    const page = openPage();
    const added = page.byId("q-1-1").all().find((node) => node.getAttribute("class") === "added");
    ok(added, "q-1-1 の .added がない");
    equal(added.hidden, true, "未回答時は非表示");
    await page.choose("1-1", "partial");
    equal(added.hidden, false, "一部不明で表示");
    equal(added.textContent, `質問文に追加：「${askOf("1-1")}」`, ".added の文言");
    await page.choose("1-1", "no");
    equal(added.hidden, false, "未確認でも表示");
    await page.choose("1-1", "yes");
    equal(added.hidden, true, "確認できたに戻すと非表示");
  });

  const letterAnswers = answersOf("yes", { "1-2": "no", "3-4": "partial" });
  await check("質問文：コピーに成功すると、全文が渡り完了を知らせる", async () => {
    const page = openPage(saved(letterAnswers));
    await page.click("show-result");
    await page.click("copy");
    equal(page.clipboard, app.buildLetter(letterAnswers), "コピーした文");
    equal(page.text("copy-status"), "質問文をコピーしました", "通知");
    equal(page.byId("copy-status").getAttribute("role"), "status", "通知のrole");
  });
  await check("質問文：clipboard が失敗しても execCommand(\"copy\") が成功すればコピー完了を知らせる", async () => {
    const page = openPage(saved(letterAnswers));
    page.clipboardFails = true;
    page.execResult = true;
    await page.click("show-result");
    await page.click("copy");
    equal(page.byId("letter").selected, true, "フォールバック時の文面選択");
    equal(page.text("copy-status"), "質問文をコピーしました", "フォールバック成功の通知");
  });
  await check("質問文：コピーに失敗すると、文面を選択して手動コピーを案内する", async () => {
    const page = openPage(saved(letterAnswers));
    page.clipboardFails = true;
    await page.click("show-result");
    await page.click("copy");
    equal(page.byId("letter").selected, true, "文面の選択");
    equal(page.text("copy-status"),
      "! ブラウザがコピーを許可していません。選択済みの文面を、手動でコピーしてください。", "通知");
  });

  /* 保存：8 */

  await check("保存：選択するたびに質問番号と回答だけを保存する", async () => {
    const page = openPage();
    await page.choose("1-1", "yes");
    equal(page.storage, { [STORE_KEY]: '{"1-1":"yes"}' }, "1問目の後");
    await page.choose("1-2", "no");
    equal(page.storage, { [STORE_KEY]: '{"1-1":"yes","1-2":"no"}' }, "2問目の後");
  });
  await check("保存：読み込み時に回答を復元する", () => {
    const page = openPage(saved({ "1-1": "partial", "5-4": "no" }));
    equal([page.radio("1-1", "partial").checked, page.radio("5-4", "no").checked], [true, true], "選択");
    equal(page.checkedCount(), 2, "選択済みの数");
    equal(page.text("progress-text"), "20問中2問に回答", "進み具合");
  });
  await check("保存：値が壊れていれば空の状態で始める", () => {
    for (const broken of ["{壊れた値", "null", '{"1-1":"unknown"}']) {
      const page = openPage({ storage: { [STORE_KEY]: broken } });
      equal(page.checkedCount(), 0, `${broken} の時の選択済みの数`);
      equal(page.text("progress-text"), "20問中0問に回答", `${broken} の時の進み具合`);
    }
  });
  await check("保存：保存できない時は対処を知らせ、回答は続けられる", async () => {
    const page = openPage({ storageFails: true });
    await page.choose("1-1", "yes");
    equal(page.text("save-error"),
      "! ブラウザの設定で回答を保存できません。このページを閉じる前に質問文をコピーしてください。", "エラー");
    equal(page.text("progress-text"), "20問中1問に回答", "進み具合");
  });
  await check("保存：リセットを確認すると、回答と保存した値が消える", async () => {
    const page = openPage(saved(answersOf("yes")));
    await page.click("reset");
    equal(page.confirmMessages, ["20問の回答をすべて消します。元には戻せません。"], "確認の文");
    equal(page.storage, {}, "保存した値");
    equal(page.checkedCount(), 0, "選択済みの数");
  });
  await check("保存：リセットの確認でキャンセルすると、何も消えない", async () => {
    const before = saved(answersOf("yes"));
    const page = openPage(before);
    page.confirmResult = false;
    await page.click("reset");
    equal(page.confirmMessages.length, 1, "確認の回数");
    equal(page.storage, before.storage, "保存した値");
    equal(page.checkedCount(), 20, "選択済みの数");
  });
  await check("保存：回答0件の時は #reset が無効で、1問答えると有効になる", async () => {
    const page = openPage();
    equal(page.byId("reset").disabled, true, "回答0件時の #reset.disabled");
    await page.choose("1-1", "yes");
    equal(page.byId("reset").disabled, false, "1問回答後の #reset.disabled");
  });
  await check("保存：リセットすると結果・質問文が再非表示になり、#reset が無効化され、#copy-status が残留しない", async () => {
    const page = openPage(saved(letterAnswers));
    await page.click("show-result");
    await page.click("copy");
    equal(page.text("copy-status"), "質問文をコピーしました", "リセット前のコピー通知");
    await page.click("reset");
    equal(page.byId("result").hidden, true, "リセット後の #result.hidden");
    equal(page.byId("letter-section").hidden, true, "リセット後の #letter-section.hidden");
    equal(page.byId("reset").disabled, true, "リセット後の #reset.disabled");
    equal(page.text("copy-status"), "", "リセット後の #copy-status");
    equal(page.byId("letter").value, "", "リセット後の #letter.value");
    for (const [id, value] of Object.entries(letterAnswers)) {
      await page.choose(id, value);
    }
    await page.click("show-result");
    equal(page.text("copy-status"), "", "同一回答で再表示しても #copy-status が残留しない");
  });

  /* エラーと無効：4 */

  const unanswered = ["1-2", "3-4", "5-1"];
  const openWithErrors = async () => {
    const answers = answersOf("yes");
    for (const id of unanswered) delete answers[id];
    const page = openPage(saved(answers));
    await page.click("show-result");
    return page;
  };

  await check("エラーと無効：未回答の質問だけに aria-invalid が付き、答えると外れる", async () => {
    const page = await openWithErrors();
    const invalid = () => page.fieldsets()
      .filter((node) => node.getAttribute("aria-invalid") === "true")
      .map((node) => node.getAttribute("id"));
    equal(invalid(), unanswered.map((id) => `q-${id}`), "aria-invalid の質問");
    await page.choose("1-2", "yes");
    equal(invalid(), ["q-3-4", "q-5-1"], "1-2に答えた後");
  });
  await check("エラーと無効：aria-describedby が表示中のエラー文を指す", async () => {
    const page = await openWithErrors();
    for (const id of unanswered) {
      const described = (page.byId(`q-${id}`).getAttribute("aria-describedby") || "").split(" ");
      const errors = described.map(page.byId).filter((node) => node && !node.hidden);
      ok(errors.some((node) => node.textContent === "! 未回答です。3つから1つ選んでください。"), `${id} のエラー文を指していない`);
    }
  });
  await check("エラーと無効：未回答のまとめが role=\"alert\" で、質問へのリンクになる", async () => {
    const page = await openWithErrors();
    const box = page.byId("missing");
    equal(box.getAttribute("role"), "alert", "role");
    equal(box.textContent, "! 未回答の質問が3問あります。1-2、3-4、5-1に答えると完了度が出ます。", "まとめの文");
    equal(box.all().filter((node) => node.tag === "a").map((node) => node.getAttribute("href")),
      unanswered.map((id) => `#q-${id}`), "リンク先");
  });
  await check("エラーと無効：登録先のURLが未設定ならボタンを無効にする", () => {
    const withoutUrl = html.replace(/<a\b[^>]*\sid="lead-[^>]*>/g, (tag) => tag.replace(/\shref="[^"]*"/, ' href=""'));
    const unset = openPage({ html: withoutUrl });
    const set = openPage();
    for (const id of ["lead-spot", "lead-diagnosis"]) {
      equal(unset.byId(id).getAttribute("aria-disabled"), "true", `未設定の #${id} の aria-disabled`);
      equal(unset.byId(id).getAttribute("href"), null, `未設定の #${id} の href`);
      equal(unset.text(id), "先行案内の受付はまだ始まっていません。", `未設定の #${id} の文言`);
      equal(set.byId(id).getAttribute("aria-disabled"), null, `設定済みの #${id} の aria-disabled`);
    }
  });

  console.log(`${passed}/${total}`);
  if (passed !== total) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
