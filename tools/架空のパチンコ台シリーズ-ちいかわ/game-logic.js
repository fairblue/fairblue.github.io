/*
 * 架空のパチンコ台シリーズ 第1弾 — 抽選・状態遷移ロジック（DOM非依存）
 * もしも『ちいかわ』がパチンコになったら（非公式ファン妄想企画・公式パチンコ化ではありません）
 *
 * 方針：抽選と演出は完全に分離する。
 *  - ヘソ入賞時に乱数 u を取得して保留に積む（入賞時乱数）。保留色はこの時点の状態で事前判定して決める。
 *  - 変動開始時に u を「その時点の状態の確率」で判定し、当否・図柄・ラウンド・RUSH有無を確定する。
 *  - 演出（リーチ・予告・保留色）は確定した結果を見て重み表から選ぶだけ。演出が結果を変えることはない。
 *  - ハズレ側の重みは、表示する信頼度 R から逆算する： fMiss = fHit * p/(1-p) * (1-R)/R
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PachiLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- 乱数
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 重み付き抽選。weights: {key: weight}。合計が1未満なら残りは rest を返す。
  function weightedPick(rng, weights, rest) {
    var keys = Object.keys(weights);
    var total = 0, i;
    for (i = 0; i < keys.length; i++) total += weights[keys[i]];
    var scale = rest === undefined ? total : Math.max(total, 1);
    var r = rng() * scale;
    for (i = 0; i < keys.length; i++) {
      r -= weights[keys[i]];
      if (r < 0) return keys[i];
    }
    return rest === undefined ? keys[keys.length - 1] : rest;
  }

  // ---------------------------------------------------------------- スペック（継続率80%固定 連チャンモデル）
  var RUSH_CONTINUE_RATE = 0.80; // RUSH中の継続率（全モード・全設定共通で80%固定）
  var SPECS = {
    honkaku: {
      id: 'honkaku', label: '本格モード',
      pNormal: 1 / 99.9, pRush: RUSH_CONTINUE_RATE, pST: RUSH_CONTINUE_RATE, stSpins: 1, jitanSpins: 0
    },
    // Vチャレンジ：設計書に数値がないため独自に決めた値（README参照）。RUSH継続率は80%固定
    vchallenge: {
      id: 'vchallenge', label: 'Vチャレンジ',
      pNormal: 1 / 9.9, pRush: RUSH_CONTINUE_RATE, pST: RUSH_CONTINUE_RATE, stSpins: 1, jitanSpins: 0
    }
  };

  var ALLOC_INITIAL = [ // 初当たり（全設定共通：必ずRUSH突入。ラウンド振り分けは出玉量の違い）
    { w: 0.5, rounds: 10, next: 'st' },
    { w: 0.3, rounds: 5, next: 'st' },
    { w: 0.2, rounds: 3, next: 'st' }
  ];
  var ALLOC_RUSH = [ // RUSH中の継続当たり。すべてRUSH継続
    { w: 0.6, rounds: 10, next: 'st' },
    { w: 0.4, rounds: 5, next: 'st' }
  ];
  // ---------------------------------------------------------------- 設定1〜6（実機の「設定」に相当）
  // pMul: 通常時（初当たり）の大当たり確率に掛ける倍率。設定4＝現行スペックそのまま（デフォルト）。
  // 設定が効くのは初当たり確率のみ。RUSH突入100%・RUSH継続率80%・ラウンド振り分けは全設定共通で固定。
  var SETTINGS = {
    1: { pMul: 0.80 },
    2: { pMul: 0.88 },
    3: { pMul: 0.95 },
    4: { pMul: 1.00 },
    5: { pMul: 1.08 },
    6: { pMul: 1.16 }
  };
  var DEFAULT_SETTING = 4;
  function allocInitialFor(setting) {
    return ALLOC_INITIAL;
  }

  var BALLS_PER_ROUND = 100;   // 賞球10玉×10カウント
  var HESO_PRIZE = 3;          // ヘソ賞球（独自設定）
  var DENSAPO_PRIZE = 1;       // 電サポ中の始動口賞球（独自設定）
  var MAX_HOLDS = 4;
  var START_BALLS = 1000;      // 持ち玉の初期値（独自設定・無料）

  // ---------------------------------------------------------------- 図柄（設計書§1）
  var SYMBOLS = [
    null,
    { n: 1, name: '草', motif: 'grass' },
    { n: 2, name: 'チャルメラ', motif: 'bowl' },
    { n: 3, name: 'さすまた', motif: 'sasumata' },
    { n: 4, name: 'ごちそう', motif: 'feast' },
    { n: 5, name: 'パジャマ', motif: 'pajama' },
    { n: 6, name: '杖', motif: 'wand' },
    { n: 7, name: 'ほめられリボン', motif: 'ribbon' }
  ];
  var SYM_RUSH_10R = { 1: 3, 3: 3, 5: 3, 7: 1 }; // 7は10Rプレミアムのときだけ
  var SYM_RUSH_5R = { 1: 1, 3: 1, 5: 1 };
  var SYM_INITIAL_LOW = { 2: 1, 4: 1, 6: 1 };    // 初当たり5R/3R用（どの図柄でもRUSH突入）

  // ---------------------------------------------------------------- 演出カタログ（設計書§2）
  // R: 表示する信頼度（設計書の目安値）。fHit: 当たり時にその演出が選ばれる割合。
  var HOLD_COLORS = [
    { id: 'white', name: '白', label: '通常', R: null, fHit: 0.25, color: '#ffffff', scene: '草むしりの日常' },
    { id: 'blue', name: '青', label: '青保留', R: 0.05, fHit: 0.15, color: '#5aa0ff', scene: 'シール貼りのバイト' },
    { id: 'green', name: '緑', label: '緑保留', R: 0.15, fHit: 0.20, color: '#5fd68a', scene: 'チャルメラの湯気' },
    { id: 'red', name: '赤', label: 'キメラの先読み予告', R: 0.40, fHit: 0.20, color: '#ff4d5e', scene: 'キメラの出現（正体不明＝何かが起きる予告）' },
    { id: 'gold', name: '金', label: '金保留', R: 0.75, fHit: 0.12, color: '#ffc93c', scene: 'ラッコ先生の特訓（討伐ランキング上昇）' },
    { id: 'rainbow', name: '虹', label: '虹保留', R: 0.95, fHit: 0.08, color: 'rainbow', scene: 'むちゃうマンの登場' }
  ];

  var GROUP = { id: 'gun', name: '群予告', R: 0.80, fHit: 0.10,
    scene: '「なんか小さくてかわいいやつ」たちの行進（点と星のシルエットだけ）' };

  // steps: 演出の流れ（場面の概要を言い換えたもの。セリフの引用はしない）
  var REACHES = [
    { id: 'ro', name: '郎入店チャレンジ', tier: 'ノーマルリーチ', R: 0.08, fHit: 0.08, palette: ['#3b2a1a', '#f3c37a'], motif: 'bowl',
      steps: ['行列の店の前で、入るかどうかためらう', 'のれんをくぐれるか…？'], win: '入店できた！', lose: '今日は見送り…' },
    { id: 'mitsuboshi', name: '三ツ星レストラン', tier: 'ノーマルリーチ', R: 0.10, fHit: 0.08, palette: ['#2a1f3d', '#ffd98a'], motif: 'feast',
      steps: ['コース料理が一品ずつ運ばれてくる', '前菜、スープ、そしてメイン…'], win: 'デザートまで完食！', lose: 'メインの前でおなかいっぱい…' },
    { id: 'ribbon', name: 'ほめられリボン', tier: 'ノーマルリーチ', R: 0.12, fHit: 0.08, palette: ['#3d1f2e', '#ff9ec7'], motif: 'ribbon',
      steps: ['がんばった日のご褒美のリボンが近づいてくる', 'もらえるかな…？'], win: 'リボンをもらえた！', lose: 'リボンはまた今度…' },
    { id: 'ana', name: '穴に落ちた編', tier: 'スーパーリーチ（弱）', R: 0.30, fHit: 0.12, palette: ['#1c2633', '#8fb8de'], motif: 'rain',
      steps: ['雨の日、穴の底にひとりきり', 'ちいかわが穴の上から降りてきた！　信頼度アップ'], win: 'ふたりで穴から出られた！', lose: '雨はまだやまない…' },
    { id: 'tobatsu', name: 'おっきい討伐編', tier: 'スーパーリーチ（中）', R: 0.50, fHit: 0.12, palette: ['#2b1a12', '#ff8a4c'], motif: 'sasumata',
      steps: ['さすまたを構えて、おっきいのに挑む', 'あのこがカエルを指さした…？　チャンスアップ'], win: '討伐成功！', lose: 'いったん撤退…' },
    { id: 'banya', name: 'なんとかバニア編', tier: 'スーパーリーチ（中）', R: 0.55, fHit: 0.12, palette: ['#21142e', '#c49cff'], motif: 'star',
      steps: ['人形にされてしまいそうなピンチ', '出口はどこだ…！'], win: '脱出成功！　大逆転', lose: '出口が見つからない…' },
    { id: 'tsue', name: '杖編', tier: 'スーパーリーチ（強）', R: 0.65, fHit: 0.12, palette: ['#13202b', '#7fe0d0'], motif: 'wand',
      steps: ['ふしぎな杖をひと振り、姿が変わっていく', 'もうひと振り…信頼度アップ', '杖を壊せるか！？'], win: '杖を壊して元どおり！', lose: '杖はまだ手の中に…' },
    { id: 'kentei', name: '草むしり検定編', tier: 'スーパーリーチ（最強）', R: 0.75, fHit: 0.10, palette: ['#14261a', '#9be07a'], motif: 'grass',
      steps: ['検定に向けて、毎日勉強', 'いよいよ合否発表…'], win: '合格！', lose: '不合格…また次の検定で' },
    { id: 'fes', name: 'むちゃフェス編', tier: 'スーパーリーチ（最強）', R: 0.80, fHit: 0.10, palette: ['#2a1238', '#ff7ad9'], motif: 'pajama',
      steps: ['パジャマパーティーズのライブは大成功', '怪鳥にさらわれた！？', '代役がステージに立つ…！'], win: 'ライブ再開！', lose: 'ライブは中止に…' },
    { id: 'kabuto', name: 'かぶとむし編', tier: 'プレミアム', R: 0.98, fHit: 0.03, palette: ['#1d2a12', '#e8d36a'], motif: 'star',
      steps: ['新しいともだちとの出会い', 'いっしょに過ごした日々', 'そして別れのとき'], win: 'ともだちに、ありがとう', lose: 'ともだちは森へ帰っていった' },
    { id: 'siren', name: 'セイレーン編', tier: 'プレミアム', R: 0.98, fHit: 0.03, palette: ['#0f2236', '#5fd3ff'], motif: 'wave',
      steps: ['島への招待状が届く', '海を渡って島へ', '激辛カレーで決戦！'], win: '完食して勝利！', lose: '辛さに負けた…' },
    { id: 'yume', name: '夢編', tier: 'プレミアム', R: 0.98, fHit: 0.02, palette: ['#1a1036', '#b7a2ff'], motif: 'moon',
      steps: ['夢の中で、強い力を手に入れた', 'いつもと違う姿で大暴れ！'], win: '夢の力で大当たり！', lose: '目が覚めてしまった…' }
  ];

  // 大当たり確定演出（当たり時のみ発生）
  var KAKUTEI = [
    { id: 'photo', name: 'むちゃうマン記念撮影', text: 'むちゃうマンと記念撮影！', motif: 'camera' },
    { id: 'stage', name: 'むちゃフェスのステージ', text: 'むちゃフェスのステージで大当たりライブ！', motif: 'pajama' },
    { id: 'feast', name: 'ごちそうシーン', text: '三ツ星のごちそうと、むちゃうまプリン！', motif: 'feast' }
  ];
  var KAKUTEI_RATE = 0.12;
  // 復活演出（当たり時のみ発生。いったんハズレに見せてから逆転）
  var REVIVAL = [
    { id: 'kaeru', name: 'あのこのカエル指さし', text: 'あのこがカエルを指さした…復活！' },
    { id: 'yuuki', name: 'ちいかわの勇気出し', text: 'ちいかわが勇気を出した…復活！' },
    { id: 'daiyaku', name: '代役でのステージ登壇', text: '代役がステージに上がった…復活！' }
  ];
  var REVIVAL_RATE = 0.15;

  // 設計書の演出名 17 種 → カタログ上のID
  var EFFECT_CATALOG = {
    '郎入店チャレンジ': 'reach:ro',
    '三ツ星レストラン': 'reach:mitsuboshi',
    'ほめられリボン': 'reach:ribbon',
    '穴に落ちた編': 'reach:ana',
    'おっきい討伐編': 'reach:tobatsu',
    'なんとかバニア編': 'reach:banya',
    '杖編': 'reach:tsue',
    '草むしり検定編': 'reach:kentei',
    'むちゃフェス編': 'reach:fes',
    'かぶとむし編': 'reach:kabuto',
    'セイレーン編': 'reach:siren',
    '夢編': 'reach:yume',
    'むちゃうマン記念撮影': 'kakutei:photo',
    '大当たり確定演出': 'kakutei:*',
    '復活演出': 'revival:*',
    'キメラの先読み予告': 'hold:red',
    '群予告': 'group:gun'
  };

  // 連チャン中・日常の演出テキスト（言い換え）
  var CHAIN_STAGES = ['討伐ランキング 1位アップ', '検定の級アップ', 'むちゃフェスのライブ継続', '報酬アップ', 'ステージアップ'];
  var DAILY = ['草むしりの日常', 'シール貼りのバイト', 'ピクニック日和', 'ほめられリボンを目指して'];

  // ---------------------------------------------------------------- 信頼度テーブル
  function buildTable(items, p) {
    var miss = {}, hit = {}, sumMiss = 0, sumHit = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      hit[it.id] = it.fHit; sumHit += it.fHit;
      if (it.R == null) continue; // 余り枠
      var w = it.fHit * (p / (1 - p)) * ((1 - it.R) / it.R);
      miss[it.id] = w; sumMiss += w;
    }
    return { p: p, hit: hit, miss: miss, missRest: 1 - sumMiss, hitSum: sumHit, feasible: sumMiss <= 1 };
  }
  // テーブル上の理論信頼度 P(当たり|演出)
  function reliabilityOf(table, id, restId) {
    var p = table.p;
    var fh = table.hit[id] || 0;
    var fm = id === restId ? table.missRest : (table.miss[id] || 0);
    if (fh === 0 && fm === 0) return 0;
    return (p * fh) / (p * fh + (1 - p) * fm);
  }

  // RUSH中（継続率80%など高継続率で通常逆算が成立しない状態）の演出テーブル。
  // 当たり側は通常時と同じ fHit を使い、ハズレ側（終了側）は強い演出ほど出にくい重みにして期待度の序列を保つ。
  var RUSH_HOLD_MISS = { blue: 0.22, green: 0.18, red: 0.11, gold: 0.04, rainbow: 0.004 };
  var RUSH_REACH_MISS_TOTAL = 0.75; // 終了時のリーチ発生率（残り25%はリーチなし終了）
  var RUSH_GROUP_MISS = 0.02;
  function buildRushHoldTable(items, p) {
    var hit = {}, miss = {}, sumHit = 0, sumMiss = 0, i;
    for (i = 0; i < items.length; i++) {
      var it = items[i];
      hit[it.id] = it.fHit; sumHit += it.fHit;
      if (it.R == null) continue;
      var w = RUSH_HOLD_MISS[it.id] || 0;
      miss[it.id] = w; sumMiss += w;
    }
    return { p: p, hit: hit, miss: miss, missRest: 1 - sumMiss, hitSum: sumHit, feasible: sumMiss <= 1, rush: true };
  }
  function buildRushReachTable(items, p) {
    var hit = {}, miss = {}, sumHit = 0, rawSum = 0, i;
    for (i = 0; i < items.length; i++) {
      hit[items[i].id] = items[i].fHit; sumHit += items[i].fHit;
      rawSum += items[i].fHit * (1 - items[i].R);
    }
    var sumMiss = 0;
    for (i = 0; i < items.length; i++) {
      var w = RUSH_REACH_MISS_TOTAL * (items[i].fHit * (1 - items[i].R)) / rawSum;
      miss[items[i].id] = w; sumMiss += w;
    }
    return { p: p, hit: hit, miss: miss, missRest: 1 - sumMiss, hitSum: sumHit, feasible: sumMiss <= 1, rush: true };
  }
  function buildRushGroupTable(p) {
    return { p: p, hit: { gun: GROUP.fHit }, miss: { gun: RUSH_GROUP_MISS }, missRest: 1 - RUSH_GROUP_MISS, hitSum: GROUP.fHit, feasible: true, rush: true };
  }

  var tableCache = {};
  function tablesFor(p) {
    var key = p.toFixed(12);
    if (!tableCache[key]) {
      var holdItems = HOLD_COLORS.map(function (h) { return { id: h.id, R: h.R, fHit: h.fHit }; });
      var reachItems = REACHES.map(function (r) { return { id: r.id, R: r.R, fHit: r.fHit }; });
      var hold = buildTable(holdItems, p);
      var reach = buildTable(reachItems, p);
      var group = buildTable([{ id: 'gun', R: GROUP.R, fHit: GROUP.fHit }], p);
      var useRush = !hold.feasible || !reach.feasible || !group.feasible;
      tableCache[key] = {
        hold: useRush ? buildRushHoldTable(holdItems, p) : hold,
        reach: useRush ? buildRushReachTable(reachItems, p) : reach,
        group: useRush ? buildRushGroupTable(p) : group
      };
    }
    return tableCache[key];
  }

  function pickHoldColor(rng, hit, p) {
    var t = tablesFor(p).hold;
    if (hit) return weightedPick(rng, t.hit);
    var m = {}; for (var k in t.miss) m[k] = t.miss[k];
    return weightedPick(rng, m, 'white');
  }
  function pickReach(rng, hit, p) {
    var t = tablesFor(p).reach;
    if (hit) return weightedPick(rng, t.hit);
    return weightedPick(rng, t.miss, 'none');
  }
  function pickGroup(rng, hit, p) {
    var t = tablesFor(p).group;
    var f = hit ? t.hit.gun : t.miss.gun;
    return rng() < f;
  }

  function pickAlloc(rng, table) {
    var r = rng(), acc = 0;
    for (var i = 0; i < table.length; i++) {
      acc += table[i].w;
      if (r < acc) return table[i];
    }
    return table[table.length - 1];
  }

  function randInt(rng, lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); }

  function missSymbols(rng, reach) {
    var a = randInt(rng, 1, 7), c;
    if (reach) {
      do { c = randInt(rng, 1, 7); } while (c === a);
      return [a, c, a];
    }
    var b;
    do { b = randInt(rng, 1, 7); } while (b === a);
    c = randInt(rng, 1, 7);
    return [a, c, b];
  }

  function findById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  // ---------------------------------------------------------------- 状態機械
  function Machine(opts) {
    opts = opts || {};
    this.rng = opts.rng || Math.random;
    this.spec = SPECS[opts.mode || 'honkaku'];
    this.setSetting(opts.setting != null ? opts.setting : DEFAULT_SETTING);
    this.balls = opts.balls != null ? opts.balls : START_BALLS;
    this.resetState();
    this.totalOut = 0;      // 累計出玉（大当たり出玉の合計）
    this.totalSpins = 0;
    this.hitCount = 0;
    this.lent = 0;          // 無料で補充した回数
  }
  Machine.prototype.resetState = function () {
    this.state = 'normal';  // normal | st（RUSH中・継続率80%固定）
    this.stLeft = 0;
    this.jitanLeft = 0;
    this.holds = [];
    this.phase = 'idle';    // idle | spinning | bonus
    this.current = null;
    this.bonus = null;
    this.chain = 0;
    this.lastChain = 0;
    this.chainOut = 0;
    this.lastChainOut = 0;
    this.spinsSinceHit = 0;
    this.lastSymbols = null; // 直前の変動で止まった図柄（待機画面の表示用）
  };
  Machine.prototype.setMode = function (mode) {
    if (!SPECS[mode]) throw new Error('unknown mode: ' + mode);
    this.spec = SPECS[mode];
    this.resetState();
  };
  // 設定変更（1〜6）。保留や状態はそのまま、次の判定から新しい初当たり確率を使う（RUSH継続率は80%固定）
  Machine.prototype.setSetting = function (n) {
    n = Math.round(Number(n));
    if (!SETTINGS[n]) n = DEFAULT_SETTING;
    this.setting = n;
    this.allocInitial = allocInitialFor(n);
    return n;
  };
  Machine.prototype.probFor = function (state) {
    if (state === 'st') return this.spec.pRush;
    var mul = SETTINGS[this.setting].pMul;
    return mul === 1 ? this.spec.pNormal : this.spec.pNormal * mul;
  };
  Machine.prototype.prob = function () { return this.probFor(this.state); };
  Machine.prototype.densapo = function () { return this.state === 'st'; };

  // 玉を1発打つ（持ち玉を1減らす）
  Machine.prototype.fire = function () {
    if (this.balls <= 0) return false;
    this.balls -= 1;
    return true;
  };
  // 持ち玉の無料補充（換金なし・課金なし）
  Machine.prototype.refill = function () {
    this.balls += START_BALLS;
    this.lent += 1;
  };

  // ヘソ入賞：入賞時乱数を取得して保留に積む
  Machine.prototype.enter = function () {
    this.balls += this.densapo() ? DENSAPO_PRIZE : HESO_PRIZE;
    if (this.holds.length >= MAX_HOLDS) return { accepted: false };
    var u = this.rng();
    var p = this.prob();
    var preHit = u < p; // 事前判定（保留色の決定用）
    var color = pickHoldColor(this.rng, preHit, p);
    var hold = { u: u, color: color };
    this.holds.push(hold);
    return { accepted: true, hold: hold };
  };

  Machine.prototype.canStart = function () {
    return this.phase === 'idle' && this.holds.length > 0;
  };

  // 変動開始：当否・図柄・ラウンド・次状態をここで確定し、演出計画を返す
  Machine.prototype.startSpin = function () {
    if (!this.canStart()) return null;
    var hold = this.holds.shift();
    var rng = this.rng;
    var stateAtStart = this.state;
    var p = this.probFor(stateAtStart);
    var hit = hold.u < p;

    if (stateAtStart === 'st') this.stLeft = Math.max(0, this.stLeft - 1);
    this.totalSpins += 1;
    this.spinsSinceHit += 1;

    var plan = {
      hit: hit, stateAtStart: stateAtStart, p: p, holdColor: hold.color,
      rounds: 0, next: null, premium: false, symbols: null,
      reach: null, group: false, kakutei: null, revival: null, duration: 0
    };

    if (hit) {
      var alloc = pickAlloc(rng, stateAtStart === 'st' ? ALLOC_RUSH : this.allocInitial);
      plan.rounds = alloc.rounds;
      plan.next = alloc.next;
      var symTable = stateAtStart === 'st'
        ? (alloc.rounds === 10 ? SYM_RUSH_10R : SYM_RUSH_5R)
        : (alloc.rounds === 10 ? SYM_RUSH_10R : SYM_INITIAL_LOW);
      var s = +weightedPick(rng, symTable);
      plan.symbols = [s, s, s];
      plan.premium = s === 7;
    }

    var reachId = pickReach(rng, hit, p);
    plan.reach = reachId === 'none' ? null : reachId;
    plan.group = pickGroup(rng, hit, p);
    if (hit) {
      if (plan.premium || rng() < KAKUTEI_RATE) {
        plan.kakutei = plan.premium ? 'photo' : KAKUTEI[randInt(rng, 0, KAKUTEI.length - 1)].id;
      } else if (rng() < REVIVAL_RATE) {
        plan.revival = REVIVAL[randInt(rng, 0, REVIVAL.length - 1)].id;
      }
    } else {
      plan.symbols = missSymbols(rng, !!plan.reach);
    }

    plan.duration = this.spinDuration(plan);
    this.phase = 'spinning';
    this.current = plan;
    return plan;
  };

  // 変動時間（ms）。保留が多いときと電サポ中は短縮する
  Machine.prototype.spinDuration = function (plan) {
    var base;
    if (plan.stateAtStart !== 'normal') base = 1500;
    else if (this.holds.length >= 2) base = 3500;
    else base = 6000;
    if (this.spec.id === 'vchallenge') base = Math.min(base, 2500);
    var extra = 0;
    if (plan.reach) {
      var rc = findById(REACHES, plan.reach);
      extra = 2000 + rc.steps.length * 2200;
    }
    if (plan.revival) extra += 2500;
    if (plan.kakutei) extra += 1500;
    return base + extra;
  };

  // 変動停止：当たりなら大当たりへ、ハズレなら回数消化と状態遷移
  Machine.prototype.endSpin = function () {
    if (this.phase !== 'spinning') return null;
    var plan = this.current;
    this.current = null;
    this.lastSymbols = plan.symbols;
    if (plan.hit) {
      this.hitCount += 1;
      this.chain = plan.stateAtStart === 'normal' ? 1 : this.chain + 1;
      if (plan.stateAtStart === 'normal') this.chainOut = 0;
      this.spinsSinceHit = 0;
      this.phase = 'bonus';
      this.bonus = { rounds: plan.rounds, round: 0, next: plan.next, symbol: plan.symbols[0] };
      this.state = 'normal'; // 大当たり中は通常確率扱い（ST/時短は終了後に再セット）
      this.stLeft = 0; this.jitanLeft = 0;
      return { hit: true, bonus: this.bonus };
    }
    var ended = null;
    if (this.state === 'st' && this.stLeft <= 0) ended = 'st';
    if (ended) this.backToNormal();
    this.phase = 'idle';
    return {
      hit: false, ended: ended,
      lastChain: ended ? this.lastChain : 0,
      lastChainOut: ended ? this.lastChainOut : 0
    };
  };

  Machine.prototype.backToNormal = function () {
    this.state = 'normal';
    this.stLeft = 0; this.jitanLeft = 0;
    this.lastChain = this.chain;
    this.lastChainOut = this.chainOut;
    this.chain = 0;
    // RUSH終了で通常へ戻るとき、残保留の事前判定色も通常確率基準へ合わせる（乱数 u 自体は不変）
    if (this.holds.length) {
      var pNormal = this.probFor('normal');
      for (var i = 0; i < this.holds.length; i++) {
        this.holds[i].color = pickHoldColor(this.rng, this.holds[i].u < pNormal, pNormal);
      }
    }
  };

  // 1ラウンド消化（約100個）
  Machine.prototype.completeRound = function () {
    if (this.phase !== 'bonus') return null;
    this.bonus.round += 1;
    this.balls += BALLS_PER_ROUND;
    this.totalOut += BALLS_PER_ROUND;
    this.chainOut += BALLS_PER_ROUND;
    return { round: this.bonus.round, rounds: this.bonus.rounds, done: this.bonus.round >= this.bonus.rounds };
  };

  // 大当たり終了：必ずRUSH（継続率80%固定）へ突入・継続
  Machine.prototype.endBonus = function () {
    if (this.phase !== 'bonus') return null;
    while (this.bonus.round < this.bonus.rounds) this.completeRound();
    this.state = 'st';
    this.stLeft = this.spec.stSpins;
    this.bonus = null;
    this.phase = 'idle';
    return { state: this.state };
  };

  // ---------------------------------------------------------------- 変動のタイムラインと演出イベント（DOM非依存）
  // 変動開始からの経過ms（at）ごとに、効果音（sfx）とテロップ（telop）を並べる。
  // 画面側はこの一覧を順に発火するだけにして、テロップの上書き順をテストできるようにする。
  function makeTimeline(plan) {
    var D = plan.duration, pre = plan.kakutei ? 1500 : 0, tl = { pre: pre, end: D };
    if (plan.reach) {
      tl.l = pre + 700; tl.r = pre + 1200; tl.reachStart = pre + 1400; tl.c = D - 900;
      tl.resultAt = plan.revival ? tl.c - 2500 : tl.c;
      tl.fakeSym = plan.symbols[0] % 7 + 1;
    } else {
      tl.l = pre + (D - pre) * 0.45; tl.r = pre + (D - pre) * 0.7; tl.c = D - 150;
    }
    return tl;
  }

  function spinEvents(plan, tl) {
    var ev = [];
    var hc = findById(HOLD_COLORS, plan.holdColor);
    var tables = tablesFor(plan.p);
    var sure = !!plan.kakutei;
    if (plan.kakutei) {
      // 確定演出の変動では先読みテロップを出さない（t=0 のテロップは確定演出の1つだけ）
      var k = findById(KAKUTEI, plan.kakutei);
      ev.push({ at: 0, key: 'kakutei', sfx: ['kakutei'], telop: { text: k.name + '｜大当たり確定演出', pct: 100, ms: 1600 } });
    } else {
      var pre = [];
      if (hc && hc.R != null) {
        var hPct = Math.round((tables.hold.rush ? reliabilityOf(tables.hold, hc.id, 'white') : hc.R) * 100);
        pre.push({ text: hc.label + '（' + hc.scene + '）', pct: hPct });
      }
      if (plan.group) {
        var gPct = Math.round((tables.group.rush ? reliabilityOf(tables.group, 'gun') : GROUP.R) * 100);
        pre.push({ text: GROUP.name, pct: gPct });
      }
      if (pre.length) {
        var best = pre.reduce(function (a, b) { return a.pct >= b.pct ? a : b; });
        if (best.pct >= 100) sure = true;
        ev.push({ at: 0, key: 'pre', sfx: ['telop'], telop: { text: best.text, pct: best.pct, ms: 2200 } });
      }
    }
    ev.push({ at: tl.l, key: 'l', sfx: ['stop'] });
    ev.push({ at: tl.r, key: 'r', sfx: ['stop'] });
    if (plan.reach) {
      var rc = findById(REACHES, plan.reach);
      var rPct = Math.round((tables.reach.rush ? reliabilityOf(tables.reach, rc.id, 'none') : rc.R) * 100);
      // 確定演出（またはRUSH中虹保留など確定扱い）のあとのリーチは信頼度を下げずに「確定」のまま表示する
      ev.push({ at: tl.reachStart, key: 'reach', sfx: ['reach'],
        telop: { text: rc.tier + '「' + rc.name + '」', pct: sure ? 100 : rPct, ms: 2800 } });
      var span = (tl.resultAt - tl.reachStart) / rc.steps.length;
      for (var s = 1; s < rc.steps.length; s++) ev.push({ at: tl.reachStart + span * s, key: 'step' + s, sfx: ['step'] });
      if (plan.revival) {
        var rv = findById(REVIVAL, plan.revival);
        ev.push({ at: tl.resultAt, key: 'fake', sfx: ['lose'] });
        ev.push({ at: tl.resultAt + 900, key: 'rev', sfx: ['revival'], telop: { text: '復活演出｜' + rv.name, pct: 100, ms: 1800 } });
      }
    }
    ev.push({ at: tl.c, key: 'c', sfx: plan.hit ? ['stop', 'win'] : plan.reach ? ['stop', 'lose'] : ['stop'] });
    ev.sort(function (a, b) { return a.at - b.at; });
    return ev;
  }

  // ---------------------------------------------------------------- Fake Door（申込は mailto のみ）
  var REQUEST_EMAIL = 'velvet-orbit-317@muse.ai';
  var REQUEST_MAX = 500;
  function escapeHTML(s) {
    return String(s).replace(/[&<>"'`]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c];
    });
  }
  function sanitizeRequest(s) {
    // 制御文字（改行・タブ以外）を除き、長さを制限する
    return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, REQUEST_MAX);
  }
  function buildMailto(kind, text) {
    var subject = kind === 'pro'
      ? '架空のパチンコ台シリーズ Pro 申込（月額¥500 税込）'
      : '架空のパチンコ台シリーズ 続編リクエスト';
    // 改行はメールの標準どおり CRLF にそろえる（500字の上限は正規化前の文字数で数える）
    var body = sanitizeRequest(text).replace(/\r\n|\r|\n/g, '\r\n');
    return 'mailto:' + REQUEST_EMAIL + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }

  return {
    mulberry32: mulberry32,
    weightedPick: weightedPick,
    SPECS: SPECS,
    RUSH_CONTINUE_RATE: RUSH_CONTINUE_RATE,
    ALLOC_INITIAL: ALLOC_INITIAL,
    ALLOC_RUSH: ALLOC_RUSH,
    SETTINGS: SETTINGS,
    DEFAULT_SETTING: DEFAULT_SETTING,
    allocInitialFor: allocInitialFor,
    BALLS_PER_ROUND: BALLS_PER_ROUND,
    HESO_PRIZE: HESO_PRIZE,
    DENSAPO_PRIZE: DENSAPO_PRIZE,
    MAX_HOLDS: MAX_HOLDS,
    START_BALLS: START_BALLS,
    SYMBOLS: SYMBOLS,
    HOLD_COLORS: HOLD_COLORS,
    GROUP: GROUP,
    REACHES: REACHES,
    KAKUTEI: KAKUTEI,
    REVIVAL: REVIVAL,
    EFFECT_CATALOG: EFFECT_CATALOG,
    CHAIN_STAGES: CHAIN_STAGES,
    DAILY: DAILY,
    buildTable: buildTable,
    reliabilityOf: reliabilityOf,
    tablesFor: tablesFor,
    pickHoldColor: pickHoldColor,
    pickReach: pickReach,
    pickGroup: pickGroup,
    findById: findById,
    Machine: Machine,
    makeTimeline: makeTimeline,
    spinEvents: spinEvents,
    REQUEST_EMAIL: REQUEST_EMAIL,
    REQUEST_MAX: REQUEST_MAX,
    escapeHTML: escapeHTML,
    sanitizeRequest: sanitizeRequest,
    buildMailto: buildMailto
  };
});
