/*
 * 架空のパチンコ台シリーズ 第2弾「P どぱガキ沼フィーバー」— 羽根モノ純粋ロジック（DOM非依存）
 *
 * 方針：結果を決めるのはこのモジュール、Canvas は描くだけ。
 *  - 羽根の開閉スケジュール、沼タワー（3段回転円盤）の穴判定、払い出し、大当たりラウンド管理をここで持つ。
 *  - 盤面の釘・玉の移動（重力・釘との衝突）は index.html 側の軽量物理。
 *    ただし「羽根に拾われた玉が沼タワーのどの穴へ落ちるか」は Canvas の当たり判定ではなく、
 *    このモジュールの角度判定（玉の角度と円盤の穴の角度）と乱数で決める。
 *  - 乱数は mulberry32（シード指定可）。テストでは固定シードで再現する。
 *
 * 「仕様」= BRIEF-build.md / DESIGN-PLAN.md に書かれている値。
 * 「独自設定」= 仕様に数値がないため実装側で決めた値（README・報告に明記）。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HaneLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TAU = Math.PI * 2;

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

  // 角度を [-π, π) に正規化
  function wrapAngle(a) {
    a = (a + Math.PI) % TAU;
    if (a < 0) a += TAU;
    return a - Math.PI;
  }

  // ---------------------------------------------------------------- スペック
  var SPEC = {
    START_BALLS: 250,          // 仕様：持ち玉250玉から開始
    LEND_BALLS: 250,           // 仕様：玉貸し +250（無料・回数無制限）
    GENERAL_PRIZE: 5,          // 仕様：一般入賞口 5玉
    BONUS_CATCH_PRIZE: 10,     // 仕様：大当たり中に拾った玉1個 = 10玉
    START_PRIZE: 0,            // 独自設定：仕様に記載がないため始動口の賞球は 0
    BONUS_ROUNDS: 5,           // 仕様：大当たり 5ラウンド（終了後は連チャンゾーンへ）
    RENCHAN_RATE: 0.80,        // 仕様：連チャン継続率 80%固定（全設定共通・上限なし）
    ROUND_MAX_CATCH: 8,        // 仕様：各ラウンド最大8個拾うか
    ROUND_MAX_TIME: 15,        // 仕様：15秒で終了
    BRAKE_BUDGET: 1.2,         // 仕様：沼ブレーキは1回の沼チャレンジにつき合計1.2秒
    NEAR_MISS_SLOWMO: 0.35,    // 仕様（DESIGN-PLAN Pass2 修正4）：最下段到達で物理速度0.35倍
    MAX_BALLS_ON_BOARD: 30,    // 仕様：同時表示は最大30個程度

    WING_OPEN: 0.5,            // 仕様：通常時 0.5秒×2回開閉
    WING_TIMES: 2,
    WING_GAP: 0.3,             // 独自設定：2回の開放の間の閉じ時間
    WING_QUEUE_MAX: 2,         // 独自設定：開閉中の始動口入賞は最大2セットまで後ろに積む（それ以上は無効）

    BONUS_OPENING: 5.8,        // 独自設定：V入賞→1R開始までの見せ場＋ファンファーレ時間（演出ヒットストップ0.45s込みで実時間約6.25s）
    ROUND_INTERVAL: 1.0        // 独自設定：ラウンド間の羽根閉鎖時間
  };

  // 設定1〜6（羽根モノの物理パラメータ段階化。設定3が現行スペックと完全一致）
  var DEFAULT_SETTING = 3;
  var SETTINGS = {
    1: { level: 1, label: '設定1', brakeBudget: 0.80, brakeFactor: 0.34, discSpeedScale: 1.12, routeHalf: 0.230, wingOpen: 0.44 },
    2: { level: 2, label: '設定2', brakeBudget: 1.00, brakeFactor: 0.29, discSpeedScale: 1.06, routeHalf: 0.245, wingOpen: 0.47 },
    3: { level: 3, label: '設定3', brakeBudget: 1.20, brakeFactor: 0.25, discSpeedScale: 1.00, routeHalf: 0.260, wingOpen: 0.50 },
    4: { level: 4, label: '設定4', brakeBudget: 1.35, brakeFactor: 0.21, discSpeedScale: 0.94, routeHalf: 0.280, wingOpen: 0.53 },
    5: { level: 5, label: '設定5', brakeBudget: 1.50, brakeFactor: 0.18, discSpeedScale: 0.88, routeHalf: 0.300, wingOpen: 0.56 },
    6: { level: 6, label: '設定6', brakeBudget: 1.60, brakeFactor: 0.15, discSpeedScale: 0.82, routeHalf: 0.320, wingOpen: 0.60 }
  };
  function normalizeSetting(lv) {
    var n = Math.round(Number(lv));
    return (n >= 1 && n <= 6) ? n : DEFAULT_SETTING;
  }
  function getSettingConfig(lv) {
    return SETTINGS[normalizeSetting(lv)];
  }

  // 沼タワー（独自設定：穴の数・幅・回転速度・ブレーキ倍率など。仕様は「3段・穴複数・金のV穴は1つ」）
  // 角度は「円盤上の位置」。玉が乗るのは円盤の手前側（画面下方向 = +π/2）付近。
  var TOWER = {
    stages: [
      { name: '上段', holes: 3, route: 0, speed: 2.2, dir: 1 },   // route: 次の段へつながる穴（Sunburst縁）
      { name: '中段', holes: 3, route: 0, speed: 2.7, dir: -1 },
      { name: '下段', holes: 3, route: 0, speed: 3.1, dir: 1 }    // 下段の route = 金のV穴
    ],
    holeHalf: 0.20,        // 通常穴の半幅（rad）
    routeHalf: 0.26,       // 次段穴・V穴の半幅（rad）。少しだけ大きい
    hazard: 2.4,           // 穴の真上にいる間、1秒あたりに落ちる強さ（落下確率 = 1 - exp(-hazard·dt)）
    settle: 0.55,          // 段に落ちてから穴に落ち得るまでの転がり時間（秒）
    maxDwell: 6.0,         // これを超えたら最寄りの穴へ強制落下（秒）
    brakeFactor: 0.25,     // 沼ブレーキ中の回転倍率
    ballDamp: 2.6,         // 転がる玉の角速度の減衰（1/秒）
    ballPull: 3.0,         // 玉が手前（+π/2）へ戻ろうとする強さ
    front: Math.PI / 2,
    dropTime: 0.32,        // 穴→次の段までの落下時間（秒・描画用）
    assistPull: 14.0,      // 連チャンVチャレンジ時：対象（次段穴・V穴／V縁）への引き寄せ強度
    assistTrack: 3.6,      // 連チャンVチャレンジ時：円盤回転への追従ダンピング
    assistHazard: 6.8,     // 連チャンVチャレンジ時：対象穴上での落下強度
    assistMaxDwell: 2.8,   // 連チャンVチャレンジ時：各段の最大滞在時間（秒）
    grazeMinDwell: 0.45,   // 終了チャレンジ：V縁かすめ発動までの最短滞在時間（秒）
    grazeMaxDwell: 1.15    // 終了チャレンジ：V縁かすめ発動の上限滞在時間（秒）
  };

  // 「もしも〜だったら」リーチ一文カード（DESIGN-PLAN C-3）
  var MOSHIMO = [
    'もしも釘が全部ぐにゃぐにゃだったら',
    'もしも沼の底にもう1台パチンコがあったら',
    'もしも金のまるへいが玉を運んでくれたら',
    'もしもブレーキが1.2秒じゃなく永遠だったら',
    'もしもVゾーンがこっちへ歩いてきたら',
    'もしもくだものを拾うたびに10玉増えたら',
    'もしもオバケがハズレ穴にフタをしたら',
    'もしも羽根が閉まるのを忘れてしまったら'
  ];

  function pickMoshimo(rng, lastIndex) {
    var n = MOSHIMO.length;
    var i = Math.floor(rng() * n);
    if (n > 1 && i === lastIndex) i = (i + 1 + Math.floor(rng() * (n - 1))) % n;
    return i;
  }

  // ---------------------------------------------------------------- 発射パワー
  // power: 0..1（ハンドルの引っ張り量）。帯は DESIGN-PLAN の「弱・左 / 中・中央 / 強・右」。
  // 帯の境目と速度は独自設定。
  var POWER_BANDS = [
    { id: 'weak', label: '弱・左', max: 0.40 },
    { id: 'mid', label: '中・中央', max: 0.75 },
    { id: 'strong', label: '強・右', max: 1.0 }
  ];
  var LAUNCH_MIN_SPEED = 560;   // 独自設定：内部解像度 360×540 上の px/秒
  var LAUNCH_MAX_SPEED = 860;
  var LAUNCH_MIN_POWER = 0.08;  // 独自設定：これ未満は空打ち（玉を消費しない）

  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function powerBand(power) {
    var p = clamp01(power);
    for (var i = 0; i < POWER_BANDS.length; i++) if (p <= POWER_BANDS[i].max) return POWER_BANDS[i];
    return POWER_BANDS[POWER_BANDS.length - 1];
  }
  function launchSpeed(power) {
    var p = clamp01(power);
    return LAUNCH_MIN_SPEED + (LAUNCH_MAX_SPEED - LAUNCH_MIN_SPEED) * p;
  }

  // ---------------------------------------------------------------- 羽根スケジュール
  // 1セット = [開 openDur][閉 0.3s][開 openDur]。start からの相対時刻で窓を返す。
  function wingWindows(start, openDur) {
    var dur = (typeof openDur === 'number' && openDur > 0) ? openDur : SPEC.WING_OPEN;
    var w = [], t = start;
    for (var i = 0; i < SPEC.WING_TIMES; i++) {
      w.push({ open: t, close: t + dur, first: i === 0 });
      t += dur + SPEC.WING_GAP;
    }
    return w;
  }
  function wingSetLength(openDur) {
    var dur = (typeof openDur === 'number' && openDur > 0) ? openDur : SPEC.WING_OPEN;
    return SPEC.WING_TIMES * dur + (SPEC.WING_TIMES - 1) * SPEC.WING_GAP;
  }

  // ---------------------------------------------------------------- 払い出し
  function payoutFor(kind, state) {
    if (kind === 'general') return SPEC.GENERAL_PRIZE;
    if (kind === 'start') return SPEC.START_PRIZE;
    if (kind === 'catch') return state === 'bonus' ? SPEC.BONUS_CATCH_PRIZE : 0;
    return 0;
  }

  // ---------------------------------------------------------------- 沼タワー
  function Tower(rng, setting) {
    this.rng = rng;
    this.setting = normalizeSetting(setting);
    this.cfg = getSettingConfig(this.setting);
    this.brakeBudget = this.cfg.brakeBudget;
    this.angles = TOWER.stages.map(function () { return rng() * TAU; });
    this.balls = [];
    this.nextId = 1;
    this.brakeLeft = this.brakeBudget;
    this.braking = false;     // 実際に効いているか
    this.brakeHeld = false;   // ボタンが押されているか
  }

  Tower.prototype.setSetting = function (lv) {
    this.setting = normalizeSetting(lv);
    this.cfg = getSettingConfig(this.setting);
    this.brakeBudget = this.cfg.brakeBudget;
    if (this.balls.length === 0) this.brakeLeft = this.brakeBudget;
    else if (this.brakeLeft > this.brakeBudget) this.brakeLeft = this.brakeBudget;
    return this.cfg;
  };

  // 穴 i の円盤上の角度
  function holeAngle(stageIdx, i) {
    return i * TAU / TOWER.stages[stageIdx].holes;
  }
  Tower.prototype.holeWorldAngle = function (stageIdx, i) {
    return this.angles[stageIdx] + holeAngle(stageIdx, i);
  };

  // 玉の世界角度 ballAngle の真下にある穴（なければ -1）
  Tower.prototype.holeUnder = function (stageIdx, ballAngle) {
    var st = TOWER.stages[stageIdx];
    for (var i = 0; i < st.holes; i++) {
      var half = i === st.route ? this.cfg.routeHalf : TOWER.holeHalf;
      if (Math.abs(wrapAngle(ballAngle - this.holeWorldAngle(stageIdx, i))) <= half) return i;
    }
    return -1;
  };
  Tower.prototype.nearestHole = function (stageIdx, ballAngle) {
    var st = TOWER.stages[stageIdx], best = 0, bd = Infinity;
    for (var i = 0; i < st.holes; i++) {
      var d = Math.abs(wrapAngle(ballAngle - this.holeWorldAngle(stageIdx, i)));
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  };

  Tower.prototype.isEmpty = function () { return this.balls.length === 0; };

  // 玉を最上段に入れる。空のタワーに入った時だけ「沼チャレンジ」開始＝ブレーキ残量を現在の設定上限へ戻す。
  Tower.prototype.addBall = function (opts) {
    opts = opts || {};
    var newChallenge = this.balls.length === 0;
    if (newChallenge) this.brakeLeft = this.brakeBudget;
    var b = this.makeBall(0, opts);
    this.balls.push(b);
    return { ball: b, newChallenge: newChallenge };
  };
  Tower.prototype.makeBall = function (stage, opts) {
    opts = opts || {};
    var r = this.rng;
    return {
      id: this.nextId++,
      stage: stage,
      angle: TOWER.front + (r() - 0.5) * 1.6,
      omega: (r() - 0.5) * 7,
      dwell: 0,
      falling: 0,       // >0 の間は穴から次段へ落下中（描画用）
      assist: opts.assist || null,   // null | 'win' | 'lose'（連チャンVチャレンジ用）
      mode: opts.mode || 'normal',   // 'normal' | 'bonus' | 'renchan'
      grazedV: false,
      rimSide: opts.assist === 'lose' ? (r() < 0.5 ? 1 : -1) : 1
    };
  };
  Tower.prototype.resetBrake = function () { this.brakeLeft = this.brakeBudget; };

  Tower.prototype.nearestNonRouteHole = function (stageIdx, ballAngle) {
    var st = TOWER.stages[stageIdx], best = (st.route + 1) % st.holes, bd = Infinity;
    for (var i = 0; i < st.holes; i++) {
      if (i === st.route) continue;
      var d = Math.abs(wrapAngle(ballAngle - this.holeWorldAngle(stageIdx, i)));
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  };

  // dt: シミュレーション秒（スローモーション中は呼び出し側で縮めて渡す）
  Tower.prototype.update = function (dt, events) {
    var i, rng = this.rng;
    // ブレーキ：玉がタワーにある間だけ・残量がある間だけ効く
    var canBrake = this.balls.length > 0 && this.brakeLeft > 0;
    this.braking = this.brakeHeld && canBrake;
    var factor = 1;
    if (this.braking) {
      var used = Math.min(dt, this.brakeLeft);
      this.brakeLeft -= used;
      if (this.brakeLeft <= 1e-9) {
        this.brakeLeft = 0;
        events.push({ type: 'brake-empty' });
      }
      factor = this.cfg.brakeFactor;
    }
    // 円盤は常に回り続ける（設定による回転速度倍率を反映）
    var speedScale = this.cfg.discSpeedScale;
    for (i = 0; i < TOWER.stages.length; i++) {
      var st = TOWER.stages[i];
      this.angles[i] = (this.angles[i] + st.dir * st.speed * speedScale * factor * dt) % TAU;
    }
    // 玉
    var keep = [];
    for (i = 0; i < this.balls.length; i++) {
      var b = this.balls[i];
      if (b.falling > 0) {
        b.falling -= dt;
        if (b.falling <= 0) {
          b.falling = 0;
          if (b.stage === 2) events.push({ type: 'near-miss', ball: b.id });
        }
        keep.push(b);
        continue;
      }
      b.dwell += dt;
      var curSt = TOWER.stages[b.stage];
      var hole = -1;

      if (b.assist === 'win' || (b.assist === 'lose' && b.stage < TOWER.stages.length - 1)) {
        // 連チャン継続アシスト（および終了チャレンジの上・中段突破）：次段穴／V穴へマグネット補正
        var routeA = this.holeWorldAngle(b.stage, curSt.route);
        var discOmega = curSt.dir * curSt.speed * speedScale * factor;
        var diff = wrapAngle(routeA - b.angle);
        b.omega += (-TOWER.ballDamp * b.omega + TOWER.assistPull * diff + TOWER.assistTrack * (discOmega - b.omega)) * dt;
        b.angle += b.omega * dt;
        if (b.dwell >= TOWER.settle) {
          var distRoute = Math.abs(wrapAngle(b.angle - routeA));
          if (distRoute <= this.cfg.routeHalf * 1.35 && rng() < 1 - Math.exp(-TOWER.assistHazard * dt)) {
            hole = curSt.route;
          }
          if (hole < 0 && b.dwell >= TOWER.assistMaxDwell) hole = curSt.route;
        }
      } else if (b.assist === 'lose' && b.stage === TOWER.stages.length - 1) {
        // 連チャン終了チャレンジ最下段：V穴の縁に近づいてかすめた後、ハズレ穴へ外れる
        var vA = this.holeWorldAngle(b.stage, curSt.route);
        var dOmega = curSt.dir * curSt.speed * speedScale * factor;
        var rimHalf = this.cfg.routeHalf;
        if (!b.grazedV) {
          var rimTarget = vA + b.rimSide * (rimHalf + 0.08);
          var rimDiff = wrapAngle(rimTarget - b.angle);
          b.omega += (-TOWER.ballDamp * b.omega + TOWER.assistPull * rimDiff + TOWER.assistTrack * (dOmega - b.omega)) * dt;
          b.angle += b.omega * dt;
          if (b.dwell >= TOWER.grazeMinDwell && (Math.abs(wrapAngle(b.angle - vA)) <= rimHalf + 0.25 || b.dwell >= TOWER.grazeMaxDwell)) {
            b.grazedV = true;
            b.omega = dOmega + b.rimSide * 4.5;
            events.push({ type: 'v-graze', ball: b.id, stage: b.stage });
          }
        } else {
          var outHole = this.nearestNonRouteHole(b.stage, b.angle);
          var outA = this.holeWorldAngle(b.stage, outHole);
          var outDiff = wrapAngle(outA - b.angle);
          b.omega += (-TOWER.ballDamp * b.omega + (TOWER.assistPull * 0.9) * outDiff + TOWER.assistTrack * (dOmega - b.omega)) * dt;
          b.angle += b.omega * dt;
          if (b.dwell >= TOWER.settle) {
            var uLose = this.holeUnder(b.stage, b.angle);
            if (uLose >= 0 && uLose !== curSt.route && rng() < 1 - Math.exp(-TOWER.assistHazard * dt)) {
              hole = uLose;
            }
            if (hole < 0 && b.dwell >= TOWER.assistMaxDwell) hole = outHole;
          }
        }
      } else {
        // 通常・大当たり中：従来の自由転がり物理
        b.omega += (-TOWER.ballDamp * b.omega - TOWER.ballPull * wrapAngle(b.angle - TOWER.front)) * dt;
        b.angle += b.omega * dt;
        if (b.dwell >= TOWER.settle) {
          var under = this.holeUnder(b.stage, b.angle);
          if (under >= 0 && rng() < 1 - Math.exp(-TOWER.hazard * dt)) hole = under;
          if (hole < 0 && b.dwell >= TOWER.maxDwell) hole = this.nearestHole(b.stage, b.angle);
        }
      }

      if (hole < 0) { keep.push(b); continue; }

      var isRoute = hole === curSt.route;
      if (!isRoute) {
        var outEv = { type: 'tower-out', ball: b.id, stage: b.stage, hole: hole };
        if (b.grazedV) outEv.grazedV = true;
        if (b.mode === 'renchan') outEv.renchanLose = true;
        events.push(outEv);
        continue;
      }
      if (b.stage === TOWER.stages.length - 1) {
        events.push({ type: 'v', ball: b.id });
        continue;
      }
      events.push({ type: 'tower-drop', ball: b.id, from: b.stage, to: b.stage + 1 });
      var nb = this.makeBall(b.stage + 1, { assist: b.assist, mode: b.mode });
      nb.id = b.id;
      this.nextId--;
      nb.falling = TOWER.dropTime;
      keep.push(nb);
    }
    this.balls = keep;
  };

  Tower.prototype.ballOnStage = function (stage) {
    for (var i = 0; i < this.balls.length; i++) if (this.balls[i].stage === stage) return true;
    return false;
  };

  // ---------------------------------------------------------------- 台本体（状態遷移）
  // state: 'normal' | 'bonus' | 'renchan'
  // bonus.phase: 'opening' | 'round' | 'interval'
  // renchan.phase: 'bonus' | 'aim' | 'tower'
  function Machine(opts) {
    opts = opts || {};
    this.rng = opts.rng || mulberry32(opts.seed != null ? opts.seed : (Date.now() >>> 0));
    this.setting = normalizeSetting(opts.setting);
    this.balls = SPEC.START_BALLS;
    this.maxBalls = this.balls;
    this.bonusCount = 0;
    this.lendCount = 0;
    this.fired = 0;
    this.time = 0;
    this.state = 'normal';
    this.wing = [];          // 通常時の開放窓 {open, close}（絶対時刻）
    this.wingWasOpen = false;
    this.bonus = null;
    this.renchan = null;           // 連チャン状態 { count, totalPaid, phase, outcome }
    this.lastRenchanResult = null; // 直近終了リザルト { count, totalPaid }
    this.tower = new Tower(this.rng, this.setting);
    this.lastMoshimo = -1;
    this.pending = [];       // update 外（onCatch 等）で起きたイベント。次の update で返す
  }

  Machine.prototype.getSetting = function () { return this.setting; };
  Machine.prototype.getSettingConfig = function () { return getSettingConfig(this.setting); };
  Machine.prototype.setSetting = function (lv) {
    this.setting = normalizeSetting(lv);
    return this.tower.setSetting(this.setting);
  };

  Machine.prototype.track = function () {
    if (this.balls > this.maxBalls) this.maxBalls = this.balls;
  };

  // 発射（1発 = 1玉）。玉がなければ false。
  Machine.prototype.fire = function () {
    if (this.balls <= 0) return false;
    this.balls--;
    this.fired++;
    return true;
  };
  Machine.prototype.lend = function () {
    this.balls += SPEC.LEND_BALLS;
    this.lendCount++;
    this.track();
    return this.balls;
  };
  Machine.prototype.pay = function (n) {
    if (n > 0) { this.balls += n; this.track(); }
    return n;
  };

  Machine.prototype.onGeneral = function () { return this.pay(payoutFor('general', this.state)); };
  Machine.prototype.onOut = function () { return 0; };

  // 始動口入賞：通常時は羽根を wingOpen×2 開閉（設定3=0.5秒）。開閉中なら後ろに積む（最大 WING_QUEUE_MAX セット）。
  Machine.prototype.onStart = function () {
    var paid = this.pay(payoutFor('start', this.state));
    if (this.state !== 'normal') return { scheduled: false, paid: paid };
    var lastClose = this.wing.length ? this.wing[this.wing.length - 1].close : -Infinity;
    var pendingSets = 0;
    for (var i = 0; i < this.wing.length; i++) if (this.wing[i].first && this.wing[i].open > this.time) pendingSets++;
    var active = lastClose > this.time;
    if (active && pendingSets >= SPEC.WING_QUEUE_MAX) return { scheduled: false, paid: paid };
    var start = active ? lastClose + SPEC.WING_GAP : this.time;
    this.wing = this.wing.concat(wingWindows(start, getSettingConfig(this.setting).wingOpen));
    return { scheduled: true, start: start, paid: paid };
  };

  Machine.prototype.isWingOpen = function () {
    if (this.state === 'bonus') return this.bonus.phase === 'round';
    if (this.state === 'renchan') return this.renchan.phase === 'aim';
    for (var i = 0; i < this.wing.length; i++) {
      if (this.time >= this.wing[i].open && this.time < this.wing[i].close) return true;
    }
    return false;
  };

  // 羽根が玉を拾った → 沼タワーへ。大当たり中は 1個 = 10玉 払い出し＋カウント。
  // 連チャンゾーン中は1回のVチャレンジごとに80%固定の継続抽選を行い、タワー内アシストで結果を表現する。
  Machine.prototype.onCatch = function () {
    if (!this.isWingOpen()) return { accepted: false };
    var paid = this.pay(payoutFor('catch', this.state));
    var res = { accepted: true, paid: paid, roundEnded: false };
    var ballOpts = { mode: this.state, assist: null };
    if (this.state === 'bonus') {
      this.bonus.catches++;
      this.bonus.totalPaid += paid;
      if (this.renchan) this.renchan.totalPaid += paid;
      if (this.bonus.catches >= SPEC.ROUND_MAX_CATCH) {
        this.endRound(this.pending);
        res.roundEnded = true;
      }
    } else if (this.state === 'renchan') {
      this.renchan.phase = 'tower';
      var cont = this.rng() < SPEC.RENCHAN_RATE;
      this.renchan.outcome = cont ? 'continue' : 'end';
      ballOpts.assist = cont ? 'win' : 'lose';
      res.renchanChallenge = true;
      this.pending.push({
        type: 'renchan-challenge',
        count: this.renchan.count,
        totalPaid: this.renchan.totalPaid
      });
    }
    var add = this.tower.addBall(ballOpts);
    res.newChallenge = add.newChallenge;
    if (add.newChallenge) {
      this.lastMoshimo = pickMoshimo(this.rng, this.lastMoshimo);
      res.moshimo = MOSHIMO[this.lastMoshimo];
    }
    return res;
  };

  Machine.prototype.setBrake = function (held) { this.tower.brakeHeld = !!held; };
  Machine.prototype.brakeAvailable = function () {
    return !this.tower.isEmpty() && this.tower.brakeLeft > 0;
  };
  Machine.prototype.brakeLeft = function () { return this.tower.brakeLeft; };

  // 通常時・連チャンVチャレンジ中、最下段に玉がいる間はスローモーション（大当たり中は連続するので行わない）
  Machine.prototype.slowMo = function () {
    return (this.state === 'normal' || this.state === 'renchan') && this.tower.ballOnStage(2);
  };
  Machine.prototype.timeScale = function () {
    return this.slowMo() ? SPEC.NEAR_MISS_SLOWMO : 1;
  };

  // ----- 大当たり・連チャンゾーン
  Machine.prototype.startBonus = function (events, isContinue) {
    if (!this.renchan) {
      this.renchan = { count: 1, totalPaid: 0, phase: 'bonus', outcome: null };
    } else {
      this.renchan.phase = 'bonus';
      this.renchan.outcome = null;
    }
    this.state = 'bonus';
    this.bonusCount++;
    this.wing = [];
    this.bonus = {
      round: 0, rounds: SPEC.BONUS_ROUNDS, phase: 'opening', phaseTime: 0,
      catches: 0, totalPaid: 0
    };
    events.push({
      type: 'bonus-start',
      rounds: this.bonus.rounds,
      chainCount: this.renchan.count,
      chainTotalPaid: this.renchan.totalPaid,
      isContinue: !!isContinue
    });
  };
  Machine.prototype.startRound = function (events) {
    var b = this.bonus;
    b.round++;
    b.phase = 'round';
    b.phaseTime = 0;
    b.catches = 0;
    this.tower.resetBrake();
    events.push({ type: 'round-start', round: b.round, rounds: b.rounds });
  };
  Machine.prototype.endRound = function (events) {
    var b = this.bonus;
    if (!b || b.phase !== 'round') return;
    events.push({ type: 'round-end', round: b.round, catches: b.catches });
    b.phase = 'interval';
    b.phaseTime = 0;
  };
  Machine.prototype.endBonus = function (events) {
    var b = this.bonus;
    var r = this.renchan || { count: 1, totalPaid: b.totalPaid };
    events.push({
      type: 'bonus-end',
      rounds: b.round,
      totalPaid: b.totalPaid,
      chainCount: r.count,
      chainTotalPaid: r.totalPaid
    });
    this.bonus = null;
    this.tower.balls = [];
    this.tower.resetBrake();
    this.renchan = {
      count: r.count,
      totalPaid: r.totalPaid,
      phase: 'aim',
      outcome: null
    };
    this.state = 'renchan';
    events.push({
      type: 'renchan-start',
      count: this.renchan.count,
      totalPaid: this.renchan.totalPaid
    });
  };
  Machine.prototype.endRenchan = function (events) {
    if (!this.renchan) return;
    var result = { count: this.renchan.count, totalPaid: this.renchan.totalPaid };
    this.lastRenchanResult = result;
    events.push({ type: 'renchan-end', count: result.count, totalPaid: result.totalPaid });
    this.state = 'normal';
    this.renchan = null;
    this.wing = [];
  };
  Machine.prototype.onV = function (events) {
    if (this.state === 'bonus') {
      // 大当たり中のV再入賞キャップ（最大10R）は撤廃：5R固定のまま演出イベントのみ通知
      events.push({ type: 'bonus-v', rounds: this.bonus.rounds });
    } else if (this.state === 'renchan') {
      this.renchan.count++;
      events.push({
        type: 'renchan-continue',
        count: this.renchan.count,
        totalPaid: this.renchan.totalPaid
      });
      this.startBonus(events, true);
    } else {
      this.renchan = { count: 1, totalPaid: 0, phase: 'bonus', outcome: null };
      this.startBonus(events, false);
    }
  };

  // 時間を進める。dt は物理と同じシミュレーション秒（スロー中は縮めて渡す）。
  Machine.prototype.update = function (dt) {
    var events = this.pending;
    this.pending = [];
    this.time += dt;

    // 沼タワー
    var tev = [];
    this.tower.update(dt, tev);
    for (var i = 0; i < tev.length; i++) {
      events.push(tev[i]);
      if (tev[i].type === 'v') this.onV(events);
      else if (tev[i].type === 'tower-out' && this.state === 'renchan' && this.renchan && this.renchan.phase === 'tower' && this.tower.isEmpty()) {
        this.endRenchan(events);
      }
    }

    // 大当たりの進行
    if (this.state === 'bonus') {
      var b = this.bonus;
      b.phaseTime += dt;
      if (b.phase === 'opening' && b.phaseTime >= SPEC.BONUS_OPENING) this.startRound(events);
      else if (b.phase === 'round' && b.phaseTime >= SPEC.ROUND_MAX_TIME) this.endRound(events);
      else if (b.phase === 'interval' && b.phaseTime >= SPEC.ROUND_INTERVAL) {
        if (b.round >= b.rounds) this.endBonus(events);
        else this.startRound(events);
      }
    } else if (this.state === 'normal') {
      // 通常時：済んだ窓を捨てる
      while (this.wing.length && this.wing[0].close <= this.time) this.wing.shift();
    }

    var open = this.isWingOpen();
    if (open !== this.wingWasOpen) events.push({ type: open ? 'wing-open' : 'wing-close' });
    this.wingWasOpen = open;
    return events;
  };

  Machine.prototype.snapshot = function () {
    return {
      balls: this.balls, maxBalls: this.maxBalls, bonusCount: this.bonusCount,
      setting: this.setting,
      state: this.state,
      round: this.bonus ? this.bonus.round : 0,
      rounds: this.bonus ? this.bonus.rounds : 0,
      phase: this.bonus ? this.bonus.phase : (this.renchan ? this.renchan.phase : null),
      catches: this.bonus ? this.bonus.catches : 0,
      roundTimeLeft: this.bonus && this.bonus.phase === 'round' ? Math.max(0, SPEC.ROUND_MAX_TIME - this.bonus.phaseTime) : 0,
      wingOpen: this.isWingOpen(),
      towerBalls: this.tower.balls.length,
      brakeLeft: this.tower.brakeLeft,
      brakeBudget: this.tower.brakeBudget,
      braking: this.tower.braking,
      renchanActive: this.renchan !== null,
      renchanCount: this.renchan ? this.renchan.count : 0,
      renchanTotalPaid: this.renchan ? this.renchan.totalPaid : 0,
      lastRenchanResult: this.lastRenchanResult ? { count: this.lastRenchanResult.count, totalPaid: this.lastRenchanResult.totalPaid } : null
    };
  };

  // ---------------------------------------------------------------- Fake Door
  var REQUEST_EMAIL = 'velvet-orbit-317@muse.ai';
  function buildMailto(kind) {
    var subject = kind === 'pro'
      ? '架空のパチンコ台シリーズ Pro 先行案内の申し込み'
      : '次の妄想台リクエスト（P どぱガキ沼フィーバーから）';
    var body = kind === 'pro'
      ? 'Pro版（月額¥500・準備中）の先行案内を希望します。'
      : 'こんな台を遊んでみたい：';
    return 'mailto:' + REQUEST_EMAIL + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }

  return {
    SPEC: SPEC,
    TOWER: TOWER,
    SETTINGS: SETTINGS,
    DEFAULT_SETTING: DEFAULT_SETTING,
    MOSHIMO: MOSHIMO,
    POWER_BANDS: POWER_BANDS,
    LAUNCH_MIN_POWER: LAUNCH_MIN_POWER,
    REQUEST_EMAIL: REQUEST_EMAIL,
    mulberry32: mulberry32,
    wrapAngle: wrapAngle,
    normalizeSetting: normalizeSetting,
    getSettingConfig: getSettingConfig,
    pickMoshimo: pickMoshimo,
    powerBand: powerBand,
    launchSpeed: launchSpeed,
    wingWindows: wingWindows,
    wingSetLength: wingSetLength,
    payoutFor: payoutFor,
    holeAngle: holeAngle,
    buildMailto: buildMailto,
    Tower: Tower,
    Machine: Machine
  };
});
