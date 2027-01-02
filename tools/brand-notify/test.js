'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const htmlPath = path.join(__dirname, 'index.html');
const ogHtmlPath = path.join(__dirname, 'og.html');
const htmlContent = fs.readFileSync(htmlPath, 'utf8');
const ogHtmlContent = fs.readFileSync(ogHtmlPath, 'utf8');

function loadEngineFromHtml(html) {
  const match = html.match(/<script\s+id=["']brand-notify-engine["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    throw new Error('index.html 内に <script id="brand-notify-engine"> が見つかりません');
  }
  const scriptCode = match[1];
  const sandbox = {
    module: { exports: {} },
    exports: {},
    globalThis: {},
    URL: URL,
    encodeURIComponent: encodeURIComponent
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(scriptCode, sandbox, { filename: 'index.html#brand-notify-engine' });
  return sandbox.module.exports;
}

const engine = loadEngineFromHtml(htmlContent);

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================
// 1. キーワード解析・入力検証テスト
// ============================================================

test('01. 空のキーワードは空配列として有効になる', () => {
  const res = engine.parseKeywords('');
  assert.strictEqual(res.valid, true);
  assert.deepStrictEqual(Array.from(res.keywords), []);
  assert.strictEqual(res.error, null);
});

test('02. 半角カンマ・全角読点・全角カンマ混在で最大5件まで分割・重複除去できる', () => {
  const res = engine.parseKeywords('新作, 発売日、コラボ，再販, 新作');
  assert.strictEqual(res.valid, true);
  assert.deepStrictEqual(Array.from(res.keywords), ['新作', '発売日', 'コラボ', '再販']);
});

test('03. キーワードがちょうど5件なら有効', () => {
  const res = engine.parseKeywords('新作, 発売, コラボ, 再販, 抽選');
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.keywords.length, 5);
});

test('04. キーワードが6件以上ならエラーを返す', () => {
  const res = engine.parseKeywords('a, b, c, d, e, f');
  assert.strictEqual(res.valid, false);
  assert.ok(res.error.includes('5件以内'));
});

test('05. 公式サイトURLは空欄なら有効', () => {
  const res = engine.validateHttpsUrl('');
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.url, '');
});

test('06. 公式サイトURLは https:// 形式のみ許可する', () => {
  const ok = engine.validateHttpsUrl('https://www.nike.com/jp/');
  assert.strictEqual(ok.valid, true);
  assert.strictEqual(ok.url, 'https://www.nike.com/jp/');
});

test('07. 公式サイトURLの http:// は拒否する', () => {
  const ng = engine.validateHttpsUrl('http://example.com/');
  assert.strictEqual(ng.valid, false);
  assert.ok(ng.error.includes('https://'));
});

test('08. 公式サイトURLの javascript: スキームは拒否する', () => {
  const ng = engine.validateHttpsUrl('javascript:alert(1)');
  assert.strictEqual(ng.valid, false);
});

test('09. 公式サイトURLに空白や不正形式があれば拒否する', () => {
  assert.strictEqual(engine.validateHttpsUrl('https://exa mple.com').valid, false);
  assert.strictEqual(engine.validateHttpsUrl('not-a-url').valid, false);
  assert.strictEqual(engine.validateHttpsUrl('https://localhost').valid, false);
});

test('10. ブランド名未入力はエラーになる', () => {
  const res = engine.validateWatchInput({ name: '   ', category: 'ファッション', frequency: 'each' }, []);
  assert.strictEqual(res.valid, false);
  assert.ok(res.errors.name);
});

test('11. ブランド名はちょうど40文字なら有効、41文字ならエラー', () => {
  const name40 = 'あ'.repeat(40);
  const name41 = 'あ'.repeat(41);
  assert.strictEqual(engine.validateWatchInput({ name: name40, category: 'ファッション', frequency: 'each' }, []).valid, true);
  const ng = engine.validateWatchInput({ name: name41, category: 'ファッション', frequency: 'each' }, []);
  assert.strictEqual(ng.valid, false);
  assert.ok(ng.errors.name.includes('40文字以内'));
});

test('12. 無効なカテゴリや通知頻度はエラーになる', () => {
  const ngCat = engine.validateWatchInput({ name: 'Test', category: '存在しない', frequency: 'each' }, []);
  assert.strictEqual(ngCat.valid, false);
  assert.ok(ngCat.errors.category);

  const ngFreq = engine.validateWatchInput({ name: 'Test', category: 'その他', frequency: 'weekly' }, []);
  assert.strictEqual(ngFreq.valid, false);
  assert.ok(ngFreq.errors.frequency);
});

// ============================================================
// 2. ウォッチ登録・上限5件・削除・一時停止/再開テスト
// ============================================================

test('13. ウォッチ追加で5件まで登録でき、6件目は上限エラー＋有料枠案内を返す', () => {
  let list = [];
  for (let i = 1; i <= 5; i++) {
    const r = engine.addWatch(list, {
      name: 'Brand ' + i,
      keywords: '新作',
      category: 'ファッション',
      frequency: 'each',
      officialUrl: ''
    }, '2027-01-03T00:00:00Z', 'id_' + i);
    assert.strictEqual(r.ok, true);
    list = r.watches;
  }
  assert.strictEqual(list.length, 5);

  const sixth = engine.addWatch(list, {
    name: 'Brand 6',
    keywords: '',
    category: 'その他',
    frequency: 'daily',
    officialUrl: ''
  });
  assert.strictEqual(sixth.ok, false);
  assert.strictEqual(sixth.limitExceeded, true);
  assert.ok(sixth.errors.limit.includes('5件'));
  assert.ok(sixth.errors.limit.includes('300円'));
  assert.strictEqual(sixth.watches.length, 5);
});

test('14. removeWatch は指定IDのみ削除し元配列を変更しない', () => {
  const r1 = engine.addWatch([], { name: 'A', category: '飲食', frequency: 'each' }, '2027-01-03T00:00:00Z', 'w1');
  const r2 = engine.addWatch(r1.watches, { name: 'B', category: '飲食', frequency: 'daily' }, '2027-01-03T00:00:00Z', 'w2');
  const after = engine.removeWatch(r2.watches, 'w1');
  assert.strictEqual(r2.watches.length, 2);
  assert.strictEqual(after.length, 1);
  assert.strictEqual(after[0].id, 'w2');
});

test('15. toggleWatchPaused は一時停止と再開を切り替え元オブジェクトを変更しない', () => {
  const r1 = engine.addWatch([], { name: 'YOASOBI', category: '音楽・ライブ', frequency: 'each' }, '2027-01-03T00:00:00Z', 'w1');
  assert.strictEqual(r1.watches[0].paused, false);
  const pausedList = engine.toggleWatchPaused(r1.watches, 'w1');
  assert.strictEqual(pausedList[0].paused, true);
  assert.strictEqual(r1.watches[0].paused, false);
  const resumedList = engine.toggleWatchPaused(pausedList, 'w1');
  assert.strictEqual(resumedList[0].paused, false);
});

// ============================================================
// 3. クエリ組み立て・3導線URL・Google News RSS URLテスト
// ============================================================

test('16. キーワード空ならブランド名のみでクエリを組み立てる', () => {
  const q = engine.buildSearchQuery({ name: '無印良品', keywords: [] });
  assert.strictEqual(q, '無印良品');
});

test('17. キーワード1件ならスペース結合、ブランド名重複は除外する', () => {
  assert.strictEqual(engine.buildSearchQuery({ name: 'UNIQLO', keywords: ['コラボ'] }), 'UNIQLO コラボ');
  assert.strictEqual(engine.buildSearchQuery({ name: 'UNIQLO', keywords: ['UNIQLO'] }), 'UNIQLO');
});

test('18. キーワード2件以上ならブランド名 + (語1 OR 語2) で組み立てる', () => {
  const q = engine.buildSearchQuery({ name: 'Nike Air Max', keywords: ['新作', '発売日', '抽選'] });
  assert.strictEqual(q, 'Nike Air Max (新作 OR 発売日 OR 抽選)');
});

test('19. buildWatchUrls が Googleニュース・Google検索・X検索・RSS URL を安全にエンコードする', () => {
  const urls = engine.buildWatchUrls({ name: 'A&B 新作', keywords: ['コラボ'] });
  const expectedEncoded = encodeURIComponent('A&B 新作 コラボ');
  assert.strictEqual(urls.googleNewsUrl, 'https://news.google.com/search?q=' + expectedEncoded + '&hl=ja&gl=JP&ceid=JP:ja');
  assert.strictEqual(urls.googleSearchUrl, 'https://www.google.com/search?q=' + expectedEncoded + '&hl=ja');
  assert.strictEqual(urls.xSearchUrl, 'https://x.com/search?q=' + expectedEncoded + '&f=live');
  assert.strictEqual(urls.rssUrl, 'https://news.google.com/rss/search?q=' + expectedEncoded + '&hl=ja&gl=JP&ceid=JP:ja');
  assert.ok(!urls.rssUrl.includes('&B'));
});

// ============================================================
// 4. メールアドレス検証・申込mailto生成・テキスト出力テスト
// ============================================================

test('20. メールアドレス検証は正常系を通し不正系を拒否する', () => {
  assert.strictEqual(engine.validateEmail('user@example.com').valid, true);
  assert.strictEqual(engine.validateEmail('user+tag@sub.example.co.jp').valid, true);
  assert.strictEqual(engine.validateEmail('').valid, false);
  assert.strictEqual(engine.validateEmail('invalid-email').valid, false);
  assert.strictEqual(engine.validateEmail('a..b@example.com').valid, false);
  assert.strictEqual(engine.validateEmail('user@localhost').valid, false);
});

test('21. buildApplicationMailto はウォッチ未登録または不正メール時にエラーを返す', () => {
  const noWatch = engine.buildApplicationMailto('user@example.com', []);
  assert.strictEqual(noWatch.valid, false);
  assert.ok(noWatch.error.includes('1件以上'));

  const badMail = engine.buildApplicationMailto('bad', [{ id: '1', name: 'A', keywords: [], category: 'その他', frequency: 'each', paused: false }]);
  assert.strictEqual(badMail.valid, false);
  assert.ok(badMail.error);
});

test('22. buildApplicationMailto は velvet-orbit-317@muse.ai 宛の mailto URL と一覧本文を生成する', () => {
  const watches = [
    { id: '1', name: 'Nike Air Max', keywords: ['新作', '抽選'], category: 'ファッション', frequency: 'each', officialUrl: 'https://www.nike.com/jp/', paused: false },
    { id: '2', name: 'YOASOBI', keywords: ['ライブ'], category: '音楽・ライブ', frequency: 'daily', officialUrl: '', paused: true }
  ];
  const res = engine.buildApplicationMailto('fan@example.com', watches);
  assert.strictEqual(res.valid, true);
  assert.ok(res.mailtoUrl.startsWith('mailto:velvet-orbit-317@muse.ai?subject='));
  assert.ok(res.body.includes('fan@example.com'));
  assert.ok(res.body.includes('Nike Air Max'));
  assert.ok(res.body.includes('YOASOBI'));
  assert.ok(res.body.includes('一時停止'));
  assert.ok(res.body.includes('https://news.google.com/rss/search?q='));
  assert.ok(res.body.includes('配信停止'));
});

test('23. buildProWaitlistMailto は拡張枠先行案内の mailto URL を返す', () => {
  const url = engine.buildProWaitlistMailto();
  assert.ok(url.startsWith('mailto:velvet-orbit-317@muse.ai?subject='));
  const decoded = decodeURIComponent(url);
  assert.ok(decoded.includes('300円'));
  assert.ok(decoded.includes('20件'));
  assert.ok(decoded.includes('料金は発生しない'));
});

test('24. formatWatchListText は空時と登録時の両方を整形する', () => {
  assert.ok(engine.formatWatchListText([]).includes('ありません'));
  const txt = engine.formatWatchListText([
    { id: '1', name: 'Sony WH-1000XM', keywords: [], category: 'ガジェット', frequency: 'daily', officialUrl: 'https://www.sony.jp/', paused: false }
  ]);
  assert.ok(txt.includes('Sony WH-1000XM'));
  assert.ok(txt.includes('1日まとめ'));
  assert.ok(txt.includes('（ブランド名のみ）'));
  assert.ok(txt.includes('https://www.sony.jp/'));
});

// ============================================================
// 5. localStorage シリアライズ / デシリアライズ安全性テスト
// ============================================================

test('25. serializeWatches / deserializeWatches は往復一致し余計な email フィールドを落とす', () => {
  const watches = [
    { id: 'w1', name: 'Nike Air Max', keywords: ['新作'], category: 'ファッション', frequency: 'each', officialUrl: 'https://www.nike.com/jp/', paused: false, email: 'secret@example.com' }
  ];
  const json = engine.serializeWatches(watches);
  assert.ok(!json.includes('secret@example.com'), 'メールアドレスはシリアライズに含めない');
  const restored = engine.deserializeWatches(json);
  assert.strictEqual(restored.length, 1);
  assert.strictEqual(restored[0].name, 'Nike Air Max');
  assert.strictEqual(restored[0].email, undefined);
});

test('26. deserializeWatches は破損JSON・非配列・6件超・不正URLを安全にサニタイズする', () => {
  assert.deepStrictEqual(Array.from(engine.deserializeWatches('{broken')), []);
  assert.deepStrictEqual(Array.from(engine.deserializeWatches('{"not":"array"}')), []);

  const badList = [];
  for (let i = 0; i < 8; i++) {
    badList.push({
      id: 'x' + i,
      name: 'Item ' + i,
      keywords: ['k1'],
      category: '不正カテゴリ',
      frequency: 'unknown',
      officialUrl: 'javascript:alert(1)',
      paused: i % 2 === 0
    });
  }
  const restored = engine.deserializeWatches(JSON.stringify(badList));
  assert.strictEqual(restored.length, 5);
  assert.strictEqual(restored[0].category, 'その他');
  assert.strictEqual(restored[0].frequency, 'each');
  assert.strictEqual(restored[0].officialUrl, '');
});

test('27. サンプルデータがすべてバリデーションを通過する', () => {
  assert.ok(engine.SAMPLE_WATCHES.length >= 2);
  engine.SAMPLE_WATCHES.forEach((sample) => {
    const check = engine.validateWatchInput(sample, []);
    assert.strictEqual(check.valid, true, 'サンプルが無効: ' + sample.name);
  });
});

// ============================================================
// 6. HTML / CSS / DESIGN.md 静的契約テスト
// ============================================================

test('28. index.html に innerHTML の使用が一切ない', () => {
  assert.strictEqual(/innerHTML/i.test(htmlContent), false, 'innerHTML が含まれています');
});

test('29. index.html に外部ネットワーク読み込み（http/https の script/link/img/url()）がない', () => {
  assert.strictEqual(/<(?:script|img|iframe)\b[^>]*\bsrc\s*=\s*["']https?:/i.test(htmlContent), false);
  assert.strictEqual(/<link\b[^>]*\bhref\s*=\s*["']https?:/i.test(htmlContent), false);
  assert.strictEqual(/url\(\s*["']?https?:/i.test(htmlContent), false);
  assert.strictEqual(/@import\s+/i.test(htmlContent), false);
});

test('30. index.html と og.html の CSS に shadow / gradient が一切含まれない', () => {
  const forbidden = /(box-shadow|text-shadow|drop-shadow|linear-gradient|radial-gradient|conic-gradient)/i;
  assert.strictEqual(forbidden.test(htmlContent), false, 'index.html に禁止CSSプロパティが含まれています');
  assert.strictEqual(forbidden.test(ogHtmlContent), false, 'og.html に禁止CSSプロパティが含まれています');
});

test('31. index.html の :root に固定6トークンが名前・値とも無改変で存在する', () => {
  const expected = [
    ['--bg', '#F5F5F7'],
    ['--paper', '#FFFFFF'],
    ['--ink', '#1D1D1F'],
    ['--sub', '#6E6E73'],
    ['--line', '#D2D2D7'],
    ['--accent', '#0066CC']
  ];
  for (const [name, val] of expected) {
    const re = new RegExp(name + '\\s*:\\s*' + val + '\\s*;');
    assert.ok(re.test(htmlContent), '固定トークン不足: ' + name + ': ' + val);
  }
});

test('32. index.html の :root 以外の CSS に生の hex カラーが直書きされていない', () => {
  const styleMatch = htmlContent.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'style タグが見つかりません');
  const css = styleMatch[1];
  const withoutRoot = css.replace(/:root\s*\{[\s\S]*?\}/, '');
  const hexMatches = withoutRoot.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.deepStrictEqual(hexMatches, [], ':root 外に生の hex があります: ' + hexMatches.join(', '));
});

test('33. index.html に必須の OGP・title・description メタタグが揃っている', () => {
  assert.ok(htmlContent.includes('<title>ブランド新着ウォッチ ― 好きなブランド・話題の新着をメールで受け取る</title>'));
  assert.ok(htmlContent.includes('property="og:image" content="https://fairblue.github.io/tools/brand-notify/og.png"'));
  assert.ok(htmlContent.includes('property="og:title"'));
  assert.ok(htmlContent.includes('property="og:description"'));
  assert.ok(htmlContent.includes('name="description"'));
});

test('34. index.html に試験運用の正直な案内文・料金非発生・配信停止案内・非保存明記が含まれる', () => {
  assert.ok(htmlContent.includes('メール通知は試験運用の申込受付中です。申込メールを送ると、確認のうえ配信を開始します。料金は発生しません。配信停止は返信でいつでもできます。'));
  assert.ok(htmlContent.includes('提供を準備中'));
  assert.ok(htmlContent.includes('先行案内登録で料金は発生しません'));
  assert.ok(htmlContent.includes('velvet-orbit-317@muse.ai'));
  assert.ok(htmlContent.includes('prefers-reduced-motion: reduce'));
});

test('35. index.html のメールアドレス欄は localStorage に保存するコードを持たない', () => {
  const scriptMatches = htmlContent.match(/<script\b[^>]*>([\s\S]*?)<\/script>/gi) || [];
  const joinedScripts = scriptMatches.join('\n');
  assert.strictEqual(/localStorage\.setItem\([^)]*email/i.test(joinedScripts), false);
});

// ============================================================
// テスト実行
// ============================================================

let passed = 0;
let failed = 0;

for (const t of tests) {
  try {
    t.fn();
    passed++;
    console.log('PASS: ' + t.name);
  } catch (err) {
    failed++;
    console.error('FAIL: ' + t.name);
    console.error('  ' + (err && err.stack ? err.stack : err));
  }
}

console.log('\n結果: ' + passed + ' PASS / ' + failed + ' FAIL (合計 ' + tests.length + ' 件)');
if (failed > 0) {
  process.exit(1);
}
