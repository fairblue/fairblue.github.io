'use strict';
// TikTokリンクボード 動作検証: node test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const util = require('util');

const HTML_PATH = path.join(__dirname, 'index.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');

const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
const scriptBodies = [];
html.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_, body) => { scriptBodies.push(body); return ''; });
const code = scriptBodies.join('\n;\n');
const styleText = (html.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []).join('\n');
const markupOnly = html
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS  ' + name);
  } catch (e) {
    failures.push(name);
    console.log('FAIL  ' + name + '\n      -> ' + (e && e.message ? e.message : String(e)));
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function fmt(v) {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch (e) {
    try { return util.inspect(v, { depth: 2 }); } catch (e2) { return String(v); }
  }
}
function same(actual, expected, msg) {
  if (Object.is(actual, expected)) return;
  const a = fmt(actual);
  const b = fmt(expected);
  if (a !== b) throw new Error((msg ? msg + ': ' : '') + 'expected ' + b + ', got ' + a);
}

// ---- 最小DOMシム ----
class FakeEl {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.listeners = {};
    this._text = '';
    this.className = '';
    this.style = {};
    this.value = '';
    this.hidden = false;
    this.id = '';
  }
  appendChild(c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; }
    return c;
  }
  get firstChild() { return this.children[0] || null; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = v == null ? '' : String(v);
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'id') this.id = String(v);
    if (k === 'class') this.className = String(v);
  }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  dispatch(type, extra) {
    const ev = Object.assign({
      type, target: this, currentTarget: this, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }
    }, extra || {});
    for (const f of (this.listeners[type] || []).slice()) f.call(this, ev);
    return ev;
  }
  focus() { this.ownerDocument.activeElement = this; }
  get offsetWidth() { return 0; }
}

function makeDocument() {
  const registry = new Map();
  const doc = {
    activeElement: null,
    getElementById(id) {
      if (!registry.has(id)) {
        const e = new FakeEl('div', doc);
        e.id = id;
        registry.set(id, e);
      }
      return registry.get(id);
    },
    createElement(tag) { return new FakeEl(tag, doc); }
  };
  return doc;
}

class MemoryStorage {
  constructor(init) { this.data = Object.assign({}, init || {}); }
  getItem(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; }
  setItem(k, v) { this.data[k] = String(v); }
  removeItem(k) { delete this.data[k]; }
}

function boot(opts = {}) {
  const doc = makeDocument();
  const win = {
    document: doc,
    location: { hash: opts.hash || '' },
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    confirm: opts.confirm || (() => true),
    _listeners: {},
    addEventListener(type, fn) { (win._listeners[type] = win._listeners[type] || []).push(fn); }
  };
  win.history = { replaceState(_s, _t, url) { win.location.hash = String(url); } };
  if (opts.storageThrows) {
    Object.defineProperty(win, 'localStorage', {
      get() { throw new Error('SecurityError: storage disabled'); },
      configurable: true, enumerable: true
    });
  } else {
    win.localStorage = opts.storage || new MemoryStorage();
  }
  win.window = win;
  vm.createContext(win);
  vm.runInContext(code, win, { filename: 'index.html#script' });
  return { win, doc, LB: win.LinkBoard, app: win.LinkBoard && win.LinkBoard.app };
}

function walk(node, out = []) { out.push(node); node.children.forEach((c) => walk(c, out)); return out; }
function byClass(node, cls) { return walk(node).filter((n) => (' ' + n.className + ' ').includes(' ' + cls + ' ')); }
function rows(env) { return env.doc.getElementById('rank-list').children; }
function rowIds(env) { return rows(env).map((r) => r.getAttribute('data-id')); }
function rowById(env, id) { return rows(env).find((r) => r.getAttribute('data-id') === id); }
function countText(row) { return byClass(byClass(row, 'count')[0], 'count-num')[0].textContent; }
function openLink(row) { return byClass(row, 'open')[0]; }
function submit(env, url, genre, note) {
  const d = env.doc;
  d.getElementById('reg-url').value = url;
  d.getElementById('reg-genre').value = genre;
  d.getElementById('reg-note').value = note || '';
  return d.getElementById('register-form').dispatch('submit');
}

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const base = boot();
const LB = base.LB;
const SEEDS = LB ? LB.SEED_ENTRIES : [];
const KEYS = LB ? LB.STORAGE_KEYS : {};
const ids = (list) => list.map((e) => e.id);

// ---- データ ----
check('window.LinkBoard が公開され、純粋関数がそろっている', () => {
  assert(LB, 'LinkBoard がない');
  ['parseTikTokUrl', 'sortEntries', 'filterEntries', 'addClick', 'countFor', 'validateSubmission', 'renderRows'].forEach((f) => {
    assert(typeof LB[f] === 'function', f + ' がない');
  });
  assert(LB.app, 'UIの初期化に失敗している');
});

check('シードが12件ある', () => { same(SEEDS.length, 12); });

check('シードが10ジャンルをすべて網羅し、ジャンル一覧と一致する', () => {
  same(Array.from(LB.GENRES), ['料理', '音楽', 'ダンス', '動物', 'ライフハック', 'コメディ', '美容', '旅行', '勉強', 'その他']);
  const covered = new Set(SEEDS.map((s) => s.genre));
  LB.GENRES.forEach((g) => assert(covered.has(g), g + ' のシードがない'));
});

check('シード全件が id・url・title・author・genre・addedAt・checkedAt・clicks を持つ', () => {
  SEEDS.forEach((s) => {
    ['id', 'url', 'title', 'author', 'genre', 'addedAt', 'checkedAt'].forEach((k) => {
      assert(typeof s[k] === 'string' && s[k].length > 0, s.id + ' の ' + k);
    });
    ['day', 'week', 'month', 'total'].forEach((k) => assert(typeof s.clicks[k] === 'number', s.id + ' clicks.' + k));
  });
  same(new Set(SEEDS.map((s) => s.id)).size, 12, 'id の重複');
  same(new Set(SEEDS.map((s) => s.url)).size, 12, 'url の重複');
});

check('シードの全URLが登録時と同じ検証を通り、正規化しても変わらない', () => {
  SEEDS.forEach((s) => {
    const p = LB.parseTikTokUrl(s.url);
    assert(p.ok, s.id + ' が検証を通らない');
    same(p.url, s.url, s.id);
  });
});

check('シードのクリック初期値が day ≤ week ≤ month ≤ total、total は30〜900', () => {
  SEEDS.forEach((s) => {
    const c = s.clicks;
    assert(c.day <= c.week && c.week <= c.month && c.month <= c.total, s.id + ' の大小関係');
    assert(c.total >= 30 && c.total <= 900, s.id + ' の total=' + c.total);
  });
});

check('シードの addedAt が 2026-11-05〜2026-12-02 に分散している', () => {
  const ts = SEEDS.map((s) => Date.parse(s.addedAt));
  ts.forEach((t, i) => assert(t >= Date.parse('2026-11-05') && t <= Date.parse('2026-12-02'), SEEDS[i].id));
  assert(new Set(SEEDS.map((s) => s.addedAt)).size >= 12, '日付が偏っている');
});

// ---- URL検証 ----
check('URL検証：www の動画URLを受け付け、クエリを除いて正規化する', () => {
  const p = LB.parseTikTokUrl('https://www.tiktok.com/@abc.def_1/video/7123456789?is_from_webapp=1&lang=ja#top');
  assert(p.ok);
  same(p.url, 'https://www.tiktok.com/@abc.def_1/video/7123456789');
  same(LB.parseTikTokUrl('https://www.tiktok.com/@abc.def_1/video/7123456789/').url, p.url, '末尾スラッシュ');
});

check('URL検証：tiktok.com（www なし）の動画URLを www にそろえる', () => {
  const p = LB.parseTikTokUrl('https://tiktok.com/@abc/video/123');
  assert(p.ok);
  same(p.url, 'https://www.tiktok.com/@abc/video/123');
});

check('URL検証：vm.tiktok.com / vt.tiktok.com の短縮URLを受け付ける', () => {
  const a = LB.parseTikTokUrl('https://vm.tiktok.com/ZMabc123/');
  const b = LB.parseTikTokUrl('https://vt.tiktok.com/ZSxyz789');
  assert(a.ok && b.ok);
  same(a.url, 'https://vm.tiktok.com/ZMabc123/');
  same(b.url, 'https://vt.tiktok.com/ZSxyz789/');
});

check('URL検証：異常系をすべて弾く', () => {
  const bad = [
    '',
    'http://www.tiktok.com/@abc/video/123',
    'https://www.youtube.com/watch?v=abc',
    'https://www.tiktok.com/@abc',
    'https://www.tiktok.com/@abc/video/12a',
    'https://www.tiktok.com/video/123',
    'https://tiktok.com.evil.example/@a/video/1',
    'https://evil.example/?u=https://www.tiktok.com/@a/video/1',
    'https://user@www.tiktok.com/@a/video/1',
    'https://www.tiktok.com:8443/@a/video/1',
    'https://vm.tiktok.com/',
    'javascript:alert(1)'
  ];
  bad.forEach((u) => assert(!LB.parseTikTokUrl(u).ok, '通ってしまった: ' + u));
  same(LB.parseTikTokUrl('http://www.tiktok.com/@abc/video/123').reason, 'scheme');
});

// ---- 並び替え・絞り込み ----
check('並び替え：最新は addedAt の新しい順', () => {
  same(ids(LB.sortEntries(SEEDS, 'latest', {}, NOW)),
    ['s14', 's05', 's11', 's09', 's07', 's13', 's03', 's10', 's06', 's04', 's02', 's12']);
});

check('並び替え：1日は day の多い順（同数は新しい順）', () => {
  same(ids(LB.sortEntries(SEEDS, 'day', {}, NOW)),
    ['s05', 's09', 's14', 's12', 's07', 's11', 's03', 's10', 's06', 's13', 's02', 's04']);
});

check('並び替え：1週間は week の多い順', () => {
  same(ids(LB.sortEntries(SEEDS, 'week', {}, NOW)),
    ['s07', 's11', 's05', 's09', 's14', 's06', 's13', 's03', 's12', 's02', 's10', 's04']);
});

check('並び替え：1ヶ月は month の多い順', () => {
  same(ids(LB.sortEntries(SEEDS, 'month', {}, NOW)),
    ['s12', 's02', 's07', 's10', 's04', 's13', 's06', 's03', 's09', 's11', 's05', 's14']);
});

check('並び替え：期間ごとに1位が変わる（タブの意味がある）', () => {
  const tops = ['latest', 'day', 'week', 'month'].map((p) => LB.sortEntries(SEEDS, p, {}, NOW)[0].id);
  same(new Set(tops).size, 4, '1位: ' + tops.join(','));
});

check('並び替え：同数の時は addedAt の新しい順で、毎回同じ', () => {
  const a = { id: 'x1', genre: '料理', addedAt: '2026-11-10', clicks: { day: 5, week: 5, month: 5, total: 5 } };
  const b = { id: 'x2', genre: '料理', addedAt: '2026-11-20', clicks: { day: 5, week: 5, month: 5, total: 5 } };
  same(ids(LB.sortEntries([a, b], 'week', {}, NOW)), ['x2', 'x1']);
  same(ids(LB.sortEntries([b, a], 'week', {}, NOW)), ['x2', 'x1']);
});

check('ジャンル絞り込み：1ジャンルだけ／すべて', () => {
  same(ids(LB.filterEntries(SEEDS, '動物')), ['s05', 's06']);
  same(LB.filterEntries(SEEDS, 'all').length, 12);
  same(LB.filterEntries(SEEDS, null).length, 12);
});

check('ジャンル絞り込みと期間タブの併用', () => {
  same(ids(LB.sortEntries(LB.filterEntries(SEEDS, '勉強'), 'day', {}, NOW)), ['s12', 's13']);
  same(ids(LB.sortEntries(LB.filterEntries(SEEDS, '勉強'), 'week', {}, NOW)), ['s13', 's12']);
});

// ---- クリック加算 ----
check('addClick：元のデータを変えずに、全期間の数を1増やす', () => {
  const c0 = {};
  const c1 = LB.addClick(c0, 's05', NOW);
  same(Object.keys(c0), [], '元データが変わった');
  same(c1.s05.length, 1);
  const s05 = SEEDS.find((s) => s.id === 's05');
  same(LB.countFor(s05, 'day', c1, NOW), 15);
  same(LB.countFor(s05, 'week', c1, NOW), 38);
  same(LB.countFor(s05, 'month', c1, NOW), 38);
  same(LB.countFor(s05, 'latest', c1, NOW), 38);
});

check('期間外（8日前）のクリックは1週間に入らず、1ヶ月には入る', () => {
  const s05 = SEEDS.find((s) => s.id === 's05');
  const c = LB.addClick(LB.addClick({}, 's05', NOW), 's05', NOW - 8 * DAY);
  same(LB.countFor(s05, 'day', c, NOW), 15);
  same(LB.countFor(s05, 'week', c, NOW), 38);
  same(LB.countFor(s05, 'month', c, NOW), 39);
});

check('自分のクリックで期間の順位が入れ替わる', () => {
  let c = {};
  for (let i = 0; i < 5; i++) c = LB.addClick(c, 's04', NOW);
  const order = ids(LB.sortEntries(SEEDS, 'day', c, NOW));
  // s04 は 1+5=6 回で最下位から7位に上がる（7位＝0始まりの添字6）
  same(order.indexOf('s04'), 6, 's04 の位置');
  // 同じ6回の s11 は addedAt が新しいので、s04 の直前（6位＝添字5）に来る
  same(order.indexOf('s11'), 5, 's11 の位置（同点タイブレーク）');
  same(order[order.indexOf('s04') - 1], 's11', 's04 の直前');
});

// ---- UI：表示・クリック ----
check('初期表示で12行が最新順に並ぶ', () => {
  same(rows(base).length, 12);
  same(rowIds(base)[0], 's14');
  same(base.doc.getElementById('tab-latest').getAttribute('aria-selected'), 'true');
});

check('「開く」が target="_blank" と rel="noopener noreferrer" を持ち、TikTokのURLを指す', () => {
  rows(base).forEach((r) => {
    const a = openLink(r);
    assert(a && a.tagName === 'A', '開くリンクがない');
    same(a.getAttribute('target'), '_blank');
    same(a.getAttribute('rel'), 'noopener noreferrer');
    assert(/^https:\/\/www\.tiktok\.com\//.test(a.getAttribute('href')), a.getAttribute('href'));
  });
});

check('行全体ではなく「開く」だけがクリック対象', () => {
  rows(base).forEach((r) => {
    assert(r.tagName === 'LI', '行が li でない');
    same(Object.keys(r.listeners).length, 0, '行にイベントがある');
    same(walk(r).filter((n) => n.tagName === 'A').length, 1, '行内のリンク数');
  });
});

const storeA = new MemoryStorage();
const envA = boot({ storage: storeA });
check('「開く」で回数が1増え、localStorage に保存される（並びはその場で変えない）', () => {
  const before = rowIds(envA);
  const row = rowById(envA, 's05');
  same(countText(row), '37');
  const ev = openLink(row).dispatch('click');
  assert(!ev.defaultPrevented, 'リンク遷移を止めている');
  same(countText(row), '38');
  const saved = JSON.parse(storeA.getItem(KEYS.clicks));
  same(saved.s05.length, 1);
  same(rowIds(envA), before);
});

check('再読み込み後もクリック数が残る', () => {
  const env = boot({ storage: storeA });
  same(countText(rowById(env, 's05')), '38');
});

// ---- 登録フォーム ----
const storeB = new MemoryStorage();
const envB = boot({ storage: storeB });
const MY_URL = 'https://www.tiktok.com/@test.user_01/video/7123456789012345678';
check('登録（正常）：正規化して保存し、最新タブの先頭に「あなたの登録」付きで出る', () => {
  submit(envB, MY_URL + '?is_from_webapp=1&sender_device=pc', '料理', 'テストの登録');
  same(rows(envB).length, 13);
  const first = rows(envB)[0];
  assert(/^me-/.test(first.getAttribute('data-id')), '先頭が自分の登録でない');
  assert(first.textContent.includes('あなたの登録'), '印がない');
  assert(first.className.includes('is-own'), '縦線のクラスがない');
  const saved = JSON.parse(storeB.getItem(KEYS.entries));
  same(saved.length, 1);
  same(saved[0].url, MY_URL);
  assert(envB.doc.getElementById('rank-status').textContent.includes('ランキングに追加しました'));
  same(envB.doc.getElementById('reg-url').value, '');
});

check('登録したリンクは再読み込み後も残る', () => {
  const env = boot({ storage: storeB });
  same(rows(env).length, 13);
  assert(rowIds(env)[0].startsWith('me-'));
});

check('登録（重複）：クエリや末尾スラッシュが違っても弾き、順位を示す', () => {
  submit(envB, MY_URL + '/?lang=en', '料理', '');
  const err = envB.doc.getElementById('reg-url-error').textContent;
  assert(err.includes('すでに登録されています'), err);
  assert(/ランキング\d+位/.test(err), err);
  same(rows(envB).length, 13);
  submit(envB, SEEDS[0].url, '料理', '');
  assert(envB.doc.getElementById('reg-url-error').textContent.includes('すでに登録されています'), 'シードの重複');
});

check('登録（異常）：TikTok以外のURLは直し方つきのエラーで、URL欄にフォーカス', () => {
  const env = boot();
  submit(env, 'https://youtube.com/watch?v=abc', '料理', '');
  const err = env.doc.getElementById('reg-url-error');
  assert(err.textContent.startsWith('エラー：'), err.textContent);
  assert(err.textContent.includes('リンクをコピー'), err.textContent);
  same(err.hidden, false);
  same(env.doc.getElementById('reg-url').getAttribute('aria-invalid'), 'true');
  assert(env.doc.activeElement === env.doc.getElementById('reg-url'),
    'フォーカスが URL欄にない（' + (env.doc.activeElement && env.doc.activeElement.id) + '）');
  same(rows(env).length, 12);
});

check('登録（異常）：ジャンル未選択と41字のひとことがエラーで、最初のエラー欄にフォーカス', () => {
  const env = boot();
  submit(env, 'https://vm.tiktok.com/ZMabc123/', '', 'あ'.repeat(41));
  assert(env.doc.getElementById('reg-genre-error').textContent.includes('ジャンルを選んでください'));
  assert(env.doc.getElementById('reg-note-error').textContent.includes('（いま41字）'));
  assert(env.doc.activeElement === env.doc.getElementById('reg-genre'),
    'フォーカスがジャンル欄にない（' + (env.doc.activeElement && env.doc.activeElement.id) + '）');
  same(rows(env).length, 12);
  submit(env, 'https://vm.tiktok.com/ZMabc123/', '旅行', 'あ'.repeat(40));
  same(rows(env).length, 13, '40字ちょうどは通る');
  same(env.doc.getElementById('reg-note-error').hidden, true);
});

check('登録しても期間タブは切り替わらない', () => {
  const env = boot();
  env.doc.getElementById('tab-week').dispatch('click');
  submit(env, 'https://vt.tiktok.com/ZSkeep01/', '勉強', '');
  same(env.doc.getElementById('tab-week').getAttribute('aria-selected'), 'true');
  same(env.win.location.hash, '#rank-week');
});

check('ひとことの <script> はテキストのまま表示され、innerHTML 系を使っていない', () => {
  const env = boot();
  const xss = '<script>alert(1)</' + 'script>';
  submit(env, 'https://vm.tiktok.com/ZMxss001/', 'その他', xss);
  const title = byClass(rows(env)[0], 'title')[0];
  same(title.textContent, xss);
  assert(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(code), 'HTML文字列で描画している');
});

check('「自分の登録をすべて消す」：件数つきで確認し、登録とそのクリックだけ消す（シードは残る）', () => {
  const store = new MemoryStorage();
  let asked = '';
  const env = boot({ storage: store, confirm: (m) => { asked = m; return true; } });
  submit(env, 'https://vm.tiktok.com/ZMdel001/', '料理', '消す');
  const myId = rowIds(env)[0];
  openLink(rows(env)[0]).dispatch('click');
  openLink(rowById(env, 's03')).dispatch('click');
  env.doc.getElementById('clear-mine').dispatch('click');
  assert(asked.includes('1件'), asked);
  same(rows(env).length, 12);
  assert(!rowIds(env).some((id) => id.startsWith('me-')));
  const clicks = JSON.parse(store.getItem(KEYS.clicks));
  assert(!clicks[myId], '自分の登録のクリックが残っている');
  same(clicks.s03.length, 1, 'シードへのクリックまで消えた');
  same(JSON.parse(store.getItem(KEYS.entries)), []);
});

check('確認でキャンセルすると何も消えない', () => {
  const env = boot({ confirm: () => false });
  submit(env, 'https://vm.tiktok.com/ZMkeep02/', '料理', '');
  env.doc.getElementById('clear-mine').dispatch('click');
  same(rows(env).length, 13);
});

check('「自分のクリック記録を消す」でクリック加算分がリセットされる', () => {
  const store = new MemoryStorage();
  const env = boot({ storage: store });
  openLink(rowById(env, 's02')).dispatch('click');
  same(countText(rowById(env, 's02')), '413');
  env.doc.getElementById('clear-clicks').dispatch('click');
  same(countText(rowById(env, 's02')), '412');
  same(JSON.parse(store.getItem(KEYS.clicks)), {});
});

// ---- 保存領域の故障 ----
check('localStorage に壊れたJSONがあっても、シードだけで表示される', () => {
  const store = new MemoryStorage({ [KEYS.entries]: '{broken', [KEYS.clicks]: '[[[' });
  const env = boot({ storage: store });
  same(rows(env).length, 12);
});

check('localStorage が例外を投げる環境でも表示され、登録はその場だけ使える', () => {
  const env = boot({ storageThrows: true });
  assert(env.app, 'UIが初期化されない');
  same(env.app.storageAvailable, false);
  same(rows(env).length, 12);
  submit(env, 'https://vm.tiktok.com/ZMmem001/', '音楽', '');
  same(rows(env).length, 13);
  assert(env.doc.getElementById('rank-status').textContent.includes('保存できない'));
});

// ---- タブ・ジャンル・ハッシュ ----
check('期間タブ：左右キーで移動し、aria-selected とハッシュが変わる', () => {
  const env = boot();
  env.doc.getElementById('tab-latest').dispatch('keydown', { key: 'ArrowRight' });
  same(env.doc.getElementById('tab-day').getAttribute('aria-selected'), 'true');
  same(env.doc.getElementById('tab-latest').getAttribute('aria-selected'), 'false');
  assert(env.doc.activeElement === env.doc.getElementById('tab-day'),
    'フォーカスが1日タブにない（' + (env.doc.activeElement && env.doc.activeElement.id) + '）');
  same(env.win.location.hash, '#rank-day');
  same(rowIds(env)[0], 's05');
  env.doc.getElementById('tab-day').dispatch('keydown', { key: 'ArrowLeft' });
  env.doc.getElementById('tab-latest').dispatch('keydown', { key: 'ArrowLeft' });
  same(env.doc.getElementById('tab-month').getAttribute('aria-selected'), 'true');
});

check('定義行が期間タブに合わせて切り替わる', () => {
  const env = boot();
  const def = env.doc.getElementById('rank-definition');
  assert(def.textContent.includes('登録が新しい順'), def.textContent);
  env.doc.getElementById('tab-week').dispatch('click');
  assert(def.textContent.includes('他の人のクリックは反映されません'), def.textContent);
  assert(def.textContent.includes('直近7日間'), def.textContent);
});

check('ジャンルボタン：「すべて」＋10ジャンル、押すと絞り込まれ期間タブと併用できる', () => {
  const env = boot();
  const btns = env.doc.getElementById('genre-filter').children;
  same(btns.length, 11);
  same(btns[0].textContent, 'すべて');
  btns.find((b) => b.textContent === '動物').dispatch('click');
  same(rowIds(env), ['s06', 's05'].sort((a, b) => (a === 's05' ? -1 : 1)));
  env.doc.getElementById('tab-month').dispatch('click');
  same(rowIds(env), ['s06', 's05']);
  same(env.win.location.hash, '#rank-month&genre=' + encodeURIComponent('動物'));
});

check('URLハッシュから期間とジャンルが復元される', () => {
  const env = boot({ hash: '#rank-week&genre=' + encodeURIComponent('動物') });
  same(env.doc.getElementById('tab-week').getAttribute('aria-selected'), 'true');
  same(rowIds(env), ['s05', 's06']);
  same(LB.parseHash('#guide'), null);
  same(JSON.parse(JSON.stringify(LB.parseHash('#rank-day&genre=料理'))), { period: 'day', genre: '料理' });
});

check('空状態：文言と登録フォームへのリンクが出る', () => {
  const list = base.doc.createElement('ol');
  LB.renderRows(list, [], {});
  assert(list.textContent.includes('このジャンルにはまだリンクがありません。'), list.textContent);
  assert(list.textContent.includes('下のフォームから登録できます'));
  const a = walk(list).find((n) => n.tagName === 'A');
  same(a && a.getAttribute('href'), '#register');
});

// ---- 静的な文言・権利ルール ----
check('注記：公式無関係・ダウンロード代行なし・localStorage限定の文がある', () => {
  [
    'このサイトはTikTok公式とは関係のない個人運営の案内です',
    '動画のダウンロード代行はしません',
    '扱うのはURLとテキストだけです',
    '登録したリンクはこのブラウザ（localStorage）にだけ保存され',
    '他の人には表示されません',
    '他の人のクリックは反映されません',
    '並びの見本として置いた数字です'
  ].forEach((t) => assert(html.includes(t), 'ない: ' + t));
});

check('外部リソースの読み込みタグ・通信処理がない', () => {
  assert(!/<(img|video|iframe|audio|source|object|embed|link)\b/i.test(html), '読み込みタグがある');
  same(scriptTags.length, 1, 'script タグの数');
  assert(!/<[^>]*\bsrc\s*=/i.test(markupOnly), 'src 属性がある');
  assert(!/@import|url\(/i.test(styleText), 'CSS で外部読み込みしている');
  assert(!/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|import\s*\(/.test(code), '通信処理がある');
  assert(!/createElement\s*\(\s*['"`](img|script|iframe|video|audio|link)['"`]\s*\)/i.test(code), '読み込み要素を動的に作っている');
  assert(!/\bnew\s+Image\b/.test(code), 'new Image で読み込んでいる');
});

check('静的リンクは ページ内・ツール集・mailto だけ', () => {
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  assert(hrefs.length > 0);
  hrefs.forEach((h) => assert(/^#|^\.\.\/$|^mailto:/.test(h), '想定外のリンク: ' + h));
});

check('Pro：mailto の宛先と件名（URLエンコード済み）が正しい', () => {
  const m = html.match(/href="(mailto:[^"]*)"/);
  assert(m, 'mailto がない');
  const href = m[1];
  assert(!/[\s\u3000-\u9fff]/.test(href), 'エンコードされていない文字がある');
  const [addr, query] = href.slice('mailto:'.length).split('?');
  same(addr, 'velvet-orbit-317@muse.ai');
  const params = new URLSearchParams(query);
  same(decodeURIComponent(query.replace(/^subject=/, '')), 'TikTokリンクボード Pro案内希望');
  assert(params.has('subject'));
  assert(html.includes('Proの案内を受け取る（メール）'));
});

check('Pro：「まだ提供していません」と価格・予定機能3つがある', () => {
  ['まだ提供していません', '月額', '¥500', 'ジャンル別ランキングの新着お知らせ', '登録リンクの並び替え・固定表示', '月次ジャンルレポート']
    .forEach((t) => assert(html.includes(t), 'ない: ' + t));
});

check('ガイド：3項目と確認日「2026年12月3日」がある', () => {
  ['保存（ダウンロード）', 'お気に入り', 'コレクション', '確認日：2026年12月3日'].forEach((t) => assert(html.includes(t), 'ない: ' + t));
});

check('期間タブが tablist/tab/aria-selected でマークアップされている', () => {
  assert(/role="tablist"/.test(html));
  same((html.match(/role="tab"/g) || []).length, 4);
  same((html.match(/role="tab"[^>]*aria-selected="(true|false)"/g) || []).length, 4);
});

check('様式トークンと角丸なし・影なし', () => {
  ['--paper:#FFFFFF', '--ink:#1C2B45', '--pencil:#5B6B82', '--blue:#2563EB', '--bg:#E9EDF2', 'min(100% - 2rem,58rem)']
    .forEach((t) => assert(styleText.replace(/\s+/g, '').includes(t.replace(/\s+/g, '')), 'ない: ' + t));
  assert(!/border-radius:\s*(?!0[;}\s])/.test(styleText), '角丸がある');
  assert(!/box-shadow|text-shadow/.test(styleText), '影がある');
});

check('登録フォームのジャンル select に10ジャンルがある', () => {
  const sel = html.match(/<select id="reg-genre"[\s\S]*?<\/select>/);
  assert(sel);
  LB.GENRES.forEach((g) => assert(sel[0].includes('<option value="' + g + '">'), g));
});

console.log('\n' + passed + ' passed, ' + failures.length + ' failed');
if (failures.length) {
  console.log('失敗: ' + failures.join(' / '));
  process.exit(1);
}