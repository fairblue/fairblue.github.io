/*
 * 架空のパチンコ台シリーズ 第3弾「P AIアニメ覚醒 100DAYS」— 抽選純粋ロジック（ブラウザ／Node両対応）
 *
 * 方針：
 *  - 抽選・状態遷移・先読みティア・演出プランの決定をDOM非依存の純粋ロジックとして提供する。
 *  - 外部依存なし、ES2019範囲、UMD風エクスポート（ブラウザ: window.PachiLogic / Node: module.exports）。
 *  - 先読みティア（0〜5）ごとに条件付き当選確率を単調増加させつつ、
 *    全確率の公式により加重平均が仕様値（通常 1/119.8、覚醒RUSH 1/31.5）へ厳密一致するよう設計。
 *  - 独自設定：RUSHはST46回転（1 - (1 - 1/31.5)^46 ≒ 77.3%、設計書の継続率約77%相当に対応）。
 *  - 設定1〜6（2026-12-07追加）：通常時確率と覚醒RUSH突入率を段階化。デフォルト設定4＝現行スペック（SPEC）と完全一致。
 *    RUSH中確率（1/31.5）・ST46回転・時短100回転は全設定共通。setSetting(n) で抽選に反映される。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PachiLogic = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- シード付きRNG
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

  // ---------------------------------------------------------------- スペック定数
  var COUNTS_PER_ROUND = 8;
  var BALLS_PER_COUNT = 15;

  var SPEC = Object.freeze({
    probNormal: 1 / 119.8,
    probRush: 1 / 31.5,
    rushEntryRate: 0.55,
    jitanSpins: 100,
    payoutPerRound: COUNTS_PER_ROUND * BALLS_PER_COUNT, // 120玉
    countsPerRound: COUNTS_PER_ROUND,
    ballsPerCount: BALLS_PER_COUNT,
    rushStSpins: 46 // 独自設定：ST46回転で継続率約77.3%（RUSH中大当たりは全てRUSH継続）
  });

  // ---------------------------------------------------------------- 図柄・先読み分布テーブル
  var ODD_FIGURES = [1, 3, 5, 7, 9];
  var EVEN_FIGURES = [2, 4, 6, 8];

  // 先読みティア事前分布（0=白, 1=青, 2=緑, 3=赤, 4=金, 5=虹）合計 1.0000
  var HOLD_TIER_PROBS = [0.84, 0.10, 0.04, 0.015, 0.0042, 0.0008];

  // ティア別の条件付き大当たり確率を構築（加重平均が baseProb と厳密一致するよう Tier 0 で調整）
  function buildConditionalHitProbs(baseProb, upperTierProbs) {
    var result = [0, upperTierProbs[1], upperTierProbs[2], upperTierProbs[3], upperTierProbs[4], upperTierProbs[5]];
    var upperSum = 0;
    var i;
    for (i = 1; i < HOLD_TIER_PROBS.length; i++) {
      upperSum += HOLD_TIER_PROBS[i] * result[i];
    }
    var remaining = baseProb - upperSum;
    result[0] = remaining > 0 ? remaining / HOLD_TIER_PROBS[0] : 0;
    return result;
  }

  // 通常・時短時（合計 = 1/119.8 ≒ 0.0083472）
  // Tier 0: ~0.24%, Tier 1: 1.0%, Tier 2: 3.5%, Tier 3: 12%, Tier 4: 32%, Tier 5: 100%
  var HIT_PROB_BY_TIER_NORMAL = buildConditionalHitProbs(
    SPEC.probNormal,
    [0, 0.01, 0.035, 0.12, 0.32, 1.0]
  );

  // 覚醒RUSH時（合計 = 1/31.5 ≒ 0.0317460）
  // Tier 0: ~1.66%, Tier 1: 4.0%, Tier 2: 12%, Tier 3: 35%, Tier 4: 70%, Tier 5: 100%
  var HIT_PROB_BY_TIER_RUSH = buildConditionalHitProbs(
    SPEC.probRush,
    [0, 0.04, 0.12, 0.35, 0.70, 1.0]
  );

  // ---------------------------------------------------------------- 設定1〜6
  // 通常時（時短中含む）の大当り確率と覚醒RUSH突入率を段階化。設定4＝現行スペック。
  var DEFAULT_SETTING = 4;
  var SETTINGS = Object.freeze([
    null,
    Object.freeze({ setting: 1, denom: 132,   probNormal: 1 / 132,   probRush: SPEC.probRush, rushEntryRate: 0.52 }),
    Object.freeze({ setting: 2, denom: 128,   probNormal: 1 / 128,   probRush: SPEC.probRush, rushEntryRate: 0.53 }),
    Object.freeze({ setting: 3, denom: 124,   probNormal: 1 / 124,   probRush: SPEC.probRush, rushEntryRate: 0.54 }),
    Object.freeze({ setting: 4, denom: 119.8, probNormal: SPEC.probNormal, probRush: SPEC.probRush, rushEntryRate: SPEC.rushEntryRate }),
    Object.freeze({ setting: 5, denom: 114,   probNormal: 1 / 114,   probRush: SPEC.probRush, rushEntryRate: 0.565 }),
    Object.freeze({ setting: 6, denom: 108,   probNormal: 1 / 108,   probRush: SPEC.probRush, rushEntryRate: 0.58 })
  ]);

  // 設定ごとの通常時ティア別条件付き確率（上位ティアは共通、Tier 0 で加重平均を各設定値へ厳密一致）
  var HIT_PROB_BY_TIER_NORMAL_BY_SETTING = [null];
  (function () {
    var k;
    for (k = 1; k <= 6; k++) {
      HIT_PROB_BY_TIER_NORMAL_BY_SETTING.push(k === DEFAULT_SETTING
        ? HIT_PROB_BY_TIER_NORMAL
        : buildConditionalHitProbs(SETTINGS[k].probNormal, [0, 0.01, 0.035, 0.12, 0.32, 1.0]));
    }
  })();

  var currentSetting = DEFAULT_SETTING;

  function normalizeSetting(n) {
    var v = Math.round(Number(n));
    return (v >= 1 && v <= 6) ? v : DEFAULT_SETTING;
  }

  function setSetting(n) {
    currentSetting = normalizeSetting(n);
    return currentSetting;
  }

  function getSetting() {
    return currentSetting;
  }

  function getSettingSpec(n) {
    return SETTINGS[n === undefined ? currentSetting : normalizeSetting(n)];
  }

  // ハズレ時のリーチ発生確率（ティア別：全体加重平均が約9.8% = 仕様8〜12%の中央付近）
  var MISS_REACH_PROB_BY_TIER = [0.055, 0.18, 0.45, 0.80, 0.95, 1.0];

  // ハズレ時の先バレ発生確率（ティア別：全体で約0.65%、当たり時約45%と合わせ信頼度約40%）
  var MISS_SAKIBARE_PROB_BY_TIER = [0.001, 0.005, 0.02, 0.18, 0.40, 0.80];

  // ---------------------------------------------------------------- 内部ヘルパー
  function normalizeRng(rng) {
    return typeof rng === 'function' ? rng : Math.random;
  }

  function clampTier(tier) {
    var n = Math.floor(Number(tier));
    if (isNaN(n) || n < 0) return 0;
    if (n > 5) return 5;
    return n;
  }

  function pickRounds(isRushBonus, rand) {
    var r = rand();
    if (isRushBonus) {
      // RUSH突入・継続時：10R:20% / 6R:45% / 4R:35%
      if (r < 0.20) return 10;
      if (r < 0.65) return 6;
      return 4;
    }
    // 通常大当たり時：10R:10% / 6R:40% / 4R:50%
    if (r < 0.10) return 10;
    if (r < 0.50) return 6;
    return 4;
  }

  function pickFigure(isRushBonus, rounds, rand) {
    if (isRushBonus) {
      // 10R時は7図柄が出やすい演出寄り配分（いずれにしても必ず奇数図柄）
      if (rounds === 10 && rand() < 0.5) {
        return 7;
      }
      return ODD_FIGURES[Math.floor(rand() * ODD_FIGURES.length)];
    }
    return EVEN_FIGURES[Math.floor(rand() * EVEN_FIGURES.length)];
  }

  function buildPresentationPlan(params, rand) {
    var hit = params.hit;
    var tier = params.tier;
    var mode = params.mode;
    var rush = params.rush;
    var rounds = params.rounds;
    var isFast = mode === 'rush' || mode === 'jitan';

    var reachTier = 0;
    var gijiRen = 0;
    var sakibare = false;
    var revival = false;
    var premium = false;
    var zone = false;

    if (hit) {
      // 当たり時：リーチは必ず1〜3（高ティアほど上位リーチ寄り）
      var rReach = rand();
      if (tier >= 4) {
        reachTier = rReach < 0.80 ? 3 : 2;
      } else if (tier >= 2) {
        reachTier = rReach < 0.60 ? 3 : rReach < 0.92 ? 2 : 1;
      } else if (isFast) {
        reachTier = rReach < 0.50 ? 3 : rReach < 0.85 ? 2 : 1;
      } else {
        reachTier = rReach < 0.55 ? 3 : rReach < 0.90 ? 2 : 1;
      }

      // 疑似連（0〜3）
      var rGiji = rand();
      if (reachTier === 3) {
        gijiRen = rGiji < 0.40 ? 3 : rGiji < 0.78 ? 2 : rGiji < 0.93 ? 1 : 0;
      } else if (reachTier === 2) {
        gijiRen = rGiji < 0.20 ? 3 : rGiji < 0.55 ? 2 : rGiji < 0.80 ? 1 : 0;
      } else {
        gijiRen = rGiji < 0.15 ? 2 : rGiji < 0.40 ? 1 : 0;
      }

      // 先バレ
      var sakiProb = tier >= 5 ? 0.90 : tier >= 3 ? 0.75 : tier >= 1 ? 0.50 : 0.35;
      sakibare = rand() < sakiProb;

      // 復活昇格（当たり時のみ低確率：約10%）
      revival = rand() < 0.10;

      // プレミアム上乗せ増殖ループ（当たり時のみ：虹保留や10R・RUSH時に発生しやすい）
      var premProb = 0.04;
      if (tier === 5) {
        premProb = 0.65;
      } else if (rush && rounds === 10) {
        premProb = 0.45;
      } else if (rush) {
        premProb = 0.10;
      } else if (rounds === 10) {
        premProb = 0.25;
      }
      premium = rand() < premProb;

      // 特殊ゾーン突入
      var zoneProb = reachTier === 3 ? 0.50 : reachTier === 2 ? 0.28 : 0.10;
      if (tier >= 4) zoneProb = Math.min(0.85, zoneProb + 0.25);
      zone = rand() < zoneProb;
    } else {
      // ハズレ時：revival / premium は必ず false
      revival = false;
      premium = false;

      // ハズレリーチ（全体で約8〜12%程度）
      var missReachProb = MISS_REACH_PROB_BY_TIER[tier];
      if (rand() < missReachProb) {
        var rMissReach = rand();
        if (tier >= 3) {
          reachTier = rMissReach < 0.35 ? 3 : rMissReach < 0.80 ? 2 : 1;
        } else if (tier === 2) {
          reachTier = rMissReach < 0.18 ? 3 : rMissReach < 0.60 ? 2 : 1;
        } else {
          reachTier = rMissReach < 0.08 ? 3 : rMissReach < 0.42 ? 2 : 1;
        }
      } else {
        reachTier = 0;
      }

      // ハズレ時の疑似連（0〜3）
      if (reachTier === 0) {
        gijiRen = rand() < 0.015 ? 1 : 0;
      } else {
        var rMissGiji = rand();
        if (reachTier === 3) {
          gijiRen = rMissGiji < 0.15 ? 3 : rMissGiji < 0.55 ? 2 : rMissGiji < 0.85 ? 1 : 0;
        } else if (reachTier === 2) {
          gijiRen = rMissGiji < 0.05 ? 3 : rMissGiji < 0.25 ? 2 : rMissGiji < 0.60 ? 1 : 0;
        } else {
          gijiRen = rMissGiji < 0.25 ? 1 : 0;
        }
      }

      // ハズレ時の先バレ
      sakibare = rand() < MISS_SAKIBARE_PROB_BY_TIER[tier];

      // ハズレ時の特殊ゾーン（上位リーチ時のみ低確率）
      if (reachTier >= 2) {
        zone = rand() < (reachTier === 3 ? 0.22 : 0.08);
      }
    }

    return {
      reachTier: reachTier,
      gijiRen: gijiRen,
      sakibare: sakibare,
      revival: revival,
      premium: premium,
      zone: zone
    };
  }

  // ---------------------------------------------------------------- 公開API

  /**
   * 遊技状態オブジェクトを生成する
   */
  function createState() {
    return {
      mode: 'normal', // 'normal' | 'rush' | 'jitan'
      spins: 0,
      rushCount: 0,
      jitanLeft: 0,
      rushLeft: 0,
      totalJackpots: 0,
      chain: 0
    };
  }

  /**
   * 保留入賞時に先読み期待度ティア（0=通常〜5=虹）を抽選する
   */
  function drawHoldTier(rng) {
    var rand = normalizeRng(rng);
    var r = rand();
    var acc = 0;
    var i;
    for (i = 0; i < HOLD_TIER_PROBS.length; i++) {
      acc += HOLD_TIER_PROBS[i];
      if (r < acc) {
        return i;
      }
    }
    return HOLD_TIER_PROBS.length - 1;
  }

  /**
   * 1回転の抽選を実行し、stateを更新して結果＋演出プランを返す
   */
  function spin(state, rng, holdTier) {
    var st = state || createState();
    var rand = normalizeRng(rng);

    var prevMode = st.mode === 'rush' || st.mode === 'jitan' ? st.mode : 'normal';
    var fastMode = prevMode === 'rush' || prevMode === 'jitan';

    // 先読みティアの確定（未指定ならここで事前抽選）
    var tier = (holdTier === undefined || holdTier === null)
      ? drawHoldTier(rand)
      : clampTier(holdTier);

    // モードと先読みティアに応じた大当たり抽選
    var settingSpec = SETTINGS[currentSetting];
    var hitTable = prevMode === 'rush' ? HIT_PROB_BY_TIER_RUSH : HIT_PROB_BY_TIER_NORMAL_BY_SETTING[currentSetting];
    var hitProb = hitTable[tier];
    var hit = rand() < hitProb;

    st.spins += 1;

    var figure = null;
    var rounds = 0;
    var rush = false;
    var jitan = 0;

    if (hit) {
      st.totalJackpots += 1;
      if (prevMode === 'normal') {
        st.chain = 1;
      } else {
        st.chain += 1;
      }

      if (prevMode === 'rush') {
        // RUSH中の大当たりは全てRUSH継続（奇数図柄）
        rush = true;
        jitan = 0;
        rounds = pickRounds(true, rand);
        figure = pickFigure(true, rounds, rand);
        st.mode = 'rush';
        st.rushCount += 1;
        st.rushLeft = SPEC.rushStSpins;
        st.jitanLeft = 0;
      } else {
        // 通常時・時短中の大当たり：設定別突入率（設定4＝55%）で奇数図柄→覚醒RUSH突入、残りは偶数図柄→通常＋時短100
        rush = rand() < settingSpec.rushEntryRate;
        if (rush) {
          jitan = 0;
          rounds = pickRounds(true, rand);
          figure = pickFigure(true, rounds, rand);
          st.mode = 'rush';
          st.rushCount += 1;
          st.rushLeft = SPEC.rushStSpins;
          st.jitanLeft = 0;
        } else {
          jitan = SPEC.jitanSpins;
          rounds = pickRounds(false, rand);
          figure = pickFigure(false, rounds, rand);
          st.mode = 'jitan';
          st.jitanLeft = SPEC.jitanSpins;
          st.rushLeft = 0;
        }
      }
    } else {
      // ハズレ時のモード更新
      if (prevMode === 'rush') {
        // 手動で mode='rush' にされた場合も安全にSTカウントする
        var currentRushLeft = typeof st.rushLeft === 'number' && st.rushLeft > 0
          ? st.rushLeft
          : SPEC.rushStSpins;
        st.rushLeft = currentRushLeft - 1;
        if (st.rushLeft <= 0) {
          st.rushLeft = 0;
          st.mode = 'normal';
          st.chain = 0;
        }
      } else if (prevMode === 'jitan') {
        var currentJitanLeft = typeof st.jitanLeft === 'number' && st.jitanLeft > 0
          ? st.jitanLeft
          : SPEC.jitanSpins;
        st.jitanLeft = currentJitanLeft - 1;
        if (st.jitanLeft <= 0) {
          st.jitanLeft = 0;
          st.mode = 'normal';
          st.chain = 0;
        }
      }
    }

    var plan = buildPresentationPlan({
      hit: hit,
      tier: tier,
      mode: prevMode,
      rush: rush,
      rounds: rounds
    }, rand);

    return {
      hit: hit,
      figure: figure,
      rounds: rounds,
      rush: rush,
      jitan: jitan,
      reachTier: plan.reachTier,
      gijiRen: plan.gijiRen,
      sakibare: plan.sakibare,
      revival: plan.revival,
      premium: plan.premium,
      zone: plan.zone,
      payoutPerRound: SPEC.payoutPerRound,
      totalPayout: rounds * SPEC.payoutPerRound,
      holdTier: tier,
      setting: currentSetting,
      fastMode: fastMode,
      prevMode: prevMode,
      nextMode: st.mode,
      jitanLeft: st.jitanLeft,
      rushLeft: st.rushLeft,
      state: st
    };
  }

  return {
    SPEC: SPEC,
    SETTINGS: SETTINGS,
    DEFAULT_SETTING: DEFAULT_SETTING,
    setSetting: setSetting,
    getSetting: getSetting,
    getSettingSpec: getSettingSpec,
    createState: createState,
    drawHoldTier: drawHoldTier,
    spin: spin,
    mulberry32: mulberry32
  };
});
