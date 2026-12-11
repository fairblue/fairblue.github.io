'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const HTML_PATH = path.join(__dirname, 'index.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');

// ---- <script> 抽出（src付き・JSON等は除外） ----
function extractScripts(src) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(src))) {
    const attrs = m[1] || '';
    if (/\bsrc\s*=/.test(attrs)) continue;
    const t = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i);
    if (t && !/javascript|module|text\/babel/i.test(t[1])) continue;
    out.push(m[2]);
  }
  return out.join('\n;\n');
}
const scriptSrc = extractScripts(html);
assert.ok(scriptSrc.trim().length > 0, 'index.html に <script> が見つからない');

const NAMES = ['rarityOf', 'drawOne', 'drawOneFromRarity', 'drawMany', 'DATA', 'RATES'];

// ---- 最小DOMモック ----
function makeEl() {
  const target = function () {};
  const store = {
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    children: [],
    childNodes: [],
    textContent: '',
    innerHTML: '',
    innerText: '',
    value: '',
    length: 0,
  };
  return new Proxy(target, {
    get(t, p) {
      if (p === Symbol.toPrimitive) return () => '';
      if (p === Symbol.iterator) return function* () {};
      if (p === 'then') return undefined;
      if (p === 'toString' || p === 'valueOf') return () => '';
      if (p in store) return store[p];
      store[p] = makeEl();
      return store[p];
    },
    set(t, p, v) { store[p] = v; return true; },
    apply() { return makeEl(); },
    construct() { return makeEl(); },
  });
}

function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => { m.set(String(k), String(v)); },
    removeItem: (k) => { m.delete(String(k)); },
    clear: () => m.clear(),
    key: (i) => Array.from(m.keys())[i] ?? null,
    get length() { return m.size; },
  };
}

function loadViaVm() {
  const module = { exports: {} };
  const document = {
    getElementById: () => makeEl(),
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    getElementsByClassName: () => [],
    getElementsByTagName: () => [],
    createElement: () => makeEl(),
    createTextNode: () => makeEl(),
    createDocumentFragment: () => makeEl(),
    addEventListener() {},
    removeEventListener() {},
    body: makeEl(),
    head: makeEl(),
    documentElement: makeEl(),
    readyState: 'loading',
    cookie: '',
  };
  const sandbox = {
    module,
    exports: module.exports,
    document,
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    navigator: { userAgent: 'node', clipboard: { writeText: () => Promise.resolve() } },
    location: { href: 'http://localhost/', search: '', hash: '', reload() {} },
    history: { pushState() {}, replaceState() {} },
    console,
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    fetch: () => new Promise(() => {}),
    alert() {},
    confirm: () => false,
    prompt: () => null,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    getComputedStyle: () => makeEl(),
    Image: function () { return makeEl(); },
    Audio: function () { return makeEl(); },
    URL, URLSearchParams, TextEncoder, TextDecoder,
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1024,
    innerHeight: 768,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(scriptSrc, ctx, { filename: 'index.html<script>', timeout: 5000 });
  const ex = module.exports;
  for (const n of NAMES) {
    if (ex == null || ex[n] === undefined) throw new Error(`module.exports.${n} が取得できない`);
  }
  return ex;
}

// ---- フォールバック：対象定義だけを抽出してeval ----
// 文字列・コメント・テンプレートを飛ばしつつ括弧の深さを数えて宣言の終端を探す
function scanEnd(src, start, mode) {
  let depth = 0;
  let i = start;
  let seenBody = false;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') { i = src.indexOf('\n', i); if (i < 0) return n; continue; }
    if (c === '/' && c2 === '*') { i = src.indexOf('*/', i + 2); if (i < 0) return n; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') { i += 2; continue; }
        if (q === '`' && src[i] === '$' && src[i + 1] === '{') {
          let d = 1;
          i += 2;
          while (i < n && d > 0) {
            if (src[i] === '{') d++;
            else if (src[i] === '}') d--;
            i++;
          }
          continue;
        }
        i++;
      }
      i++;
      continue;
    }
    if (c === '{' || c === '(' || c === '[') {
      depth++;
      if (c === '{') seenBody = true;
    } else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (mode === 'function' && depth === 0 && c === '}' && seenBody) return i + 1;
    } else if (mode === 'var' && depth === 0 && c === ';') {
      return i + 1;
    } else if (mode === 'var' && depth === 0 && c === '\n') {
      // セミコロン省略：前後が式の続きでなければ終端
      const rest = src.slice(i + 1).match(/^\s*(\S)/);
      const prev = src.slice(start, i).trimEnd().slice(-1);
      if (!rest || (!/[.?:+\-*/%&|^,=<>(\[`]/.test(rest[1]) && !/[=,+\-*/%&|^?:(\[{<>]/.test(prev))) return i;
    }
    i++;
  }
  return n;
}

function findDecl(src, name) {
  const fnRe = new RegExp(`(?:^|[^\\w$.])((?:async\\s+)?function\\s*\\*?\\s*${name}\\s*\\()`, 'm');
  const varRe = new RegExp(`(?:^|[^\\w$.])((?:const|let|var)\\s+${name}\\s*=)`, 'm');
  let m = fnRe.exec(src);
  if (m) {
    const s = m.index + m[0].length - m[1].length;
    return { name, start: s, code: src.slice(s, scanEnd(src, s, 'function')) };
  }
  m = varRe.exec(src);
  if (m) {
    const s = m.index + m[0].length - m[1].length;
    return { name, start: s, code: src.slice(s, scanEnd(src, s, 'var')) };
  }
  return null;
}

function loadViaExtraction() {
  const IGNORE = new Set([
    'function', 'return', 'const', 'let', 'var', 'if', 'else', 'for', 'of', 'in', 'while', 'do',
    'new', 'typeof', 'break', 'continue', 'switch', 'case', 'default', 'throw', 'try', 'catch',
    'Math', 'Array', 'Object', 'Number', 'String', 'Boolean', 'JSON', 'Set', 'Map',
    'true', 'false', 'null', 'undefined', 'this',
  ]);
  const found = new Map();
  const queue = [...NAMES];
  while (queue.length) {
    const name = queue.shift();
    if (found.has(name) || IGNORE.has(name)) continue;
    const d = findDecl(scriptSrc, name);
    if (!d) {
      if (NAMES.includes(name)) throw new Error(`フォールバック：${name} の定義が見つからない`);
      continue;
    }
    found.set(name, d);
    // 依存する識別子（ヘルパー関数・定数）も抽出対象に加える
    const body = d.code.replace(/(["'`])(?:\\.|(?!\1)[\s\S])*?\1/g, '""');
    const ids = new Set(body.match(/[A-Za-z_$][\w$]*/g) || []);
    for (const id of ids) if (!found.has(id) && !IGNORE.has(id)) queue.push(id);
  }
  const decls = [...found.values()].sort((a, b) => a.start - b.start);
  const code =
    decls.map((d) => d.code).join('\n;\n') +
    `\n;this.__exports = {${NAMES.map((n) => `${n}: typeof ${n} !== 'undefined' ? ${n} : undefined`).join(', ')}};`;
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'extracted.js', timeout: 5000 });
  return sandbox.__exports;
}

let api;
let loadMode;
try {
  api = loadViaVm();
  loadMode = 'vm';
} catch (e) {
  console.warn(`[info] vm実行で取得失敗（${e.message}）→ 関数抽出フォールバックに切り替え`);
  api = loadViaExtraction();
  loadMode = 'extract';
}
for (const n of NAMES) assert.ok(api[n] !== undefined, `${n} が取得できない`);
const { rarityOf, drawOne, drawOneFromRarity, drawMany, DATA, RATES } = api;

// ---- テストランナー（失敗時は例外をそのまま投げて終了コード非0） ----
let count = 0;
function test(name, fn) {
  try {
    fn();
    count++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  NG  ${name}`);
    throw e;
  }
}

const rarityOfItem = (it) => (it && typeof it.rarity === 'string' ? it.rarity : rarityOf(it.followers_man));
const rateOf = (v) => (typeof v === 'number' ? v : Number(v && (v.rate ?? v.value ?? v.p)));

console.log(`load mode: ${loadMode}`);

// rarityOf 境界値
const cases = [[1000, 'UR'], [999, 'SSR'], [300, 'SSR'], [299, 'SR'], [100, 'SR'], [99, 'R'], [30, 'R'], [29, 'N'], [0, 'N']];
for (const [v, want] of cases) {
  test(`rarityOf(${v}) === '${want}'`, () => assert.strictEqual(rarityOf(v), want));
}

// DATA
test('DATA は配列で70件', () => {
  assert.ok(Array.isArray(DATA), 'DATA が配列ではない');
  assert.strictEqual(DATA.length, 70);
});
test('DATA の username に重複がない', () => {
  const names = DATA.map((d) => d.username);
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  assert.strictEqual(dup.length, 0, `重複: ${[...new Set(dup)].join(', ')}`);
});
test('DATA の url が全員 https://www.tiktok.com/@ で始まる', () => {
  const bad = DATA.filter((d) => typeof d.url !== 'string' || !d.url.startsWith('https://www.tiktok.com/@'));
  assert.strictEqual(bad.length, 0, `不正URL: ${bad.map((d) => d.username).join(', ')}`);
});
test('DATA の followers_man が全員 > 0', () => {
  const bad = DATA.filter((d) => !(typeof d.followers_man === 'number' && d.followers_man > 0));
  assert.strictEqual(bad.length, 0, `不正値: ${bad.map((d) => d.username).join(', ')}`);
});

// RATES
test('RATES の合計が 1.0（誤差1e-9）', () => {
  const vals = (Array.isArray(RATES) ? RATES : Object.values(RATES)).map(rateOf);
  const sum = vals.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `合計 = ${sum}`);
});

// drawOneFromRarity('UR')
test("drawOneFromRarity('UR') を200回引いて全員UR帯", () => {
  for (let i = 0; i < 200; i++) {
    const it = drawOneFromRarity('UR');
    assert.ok(it, `${i}回目が空`);
    assert.ok(it.followers_man >= 1000, `${i}回目: ${it.username} (${it.followers_man})`);
  }
});

// drawMany
test('drawMany(10) が10件返す', () => {
  const r = drawMany(10);
  assert.ok(Array.isArray(r), '配列ではない');
  assert.strictEqual(r.length, 10);
  for (const it of r) assert.ok(it && it.username, '要素が不正');
});

// 排出率分布
test('drawOne() 20000回のレア度分布が排出率±2%以内', () => {
  const N = 20000;
  const expected = { UR: 0.01, SSR: 0.04, SR: 0.15, R: 0.35, N: 0.45 };
  const counts = { UR: 0, SSR: 0, SR: 0, R: 0, N: 0 };
  for (let i = 0; i < N; i++) {
    const r = rarityOfItem(drawOne());
    assert.ok(r in counts, `未知のレア度: ${r}`);
    counts[r]++;
  }
  for (const k of Object.keys(expected)) {
    const got = counts[k] / N;
    assert.ok(
      Math.abs(got - expected[k]) <= 0.02,
      `${k}: 実測 ${(got * 100).toFixed(2)}% / 期待 ${expected[k] * 100}%`
    );
  }
});

console.log(`ALL PASS (${count} tests)`);
