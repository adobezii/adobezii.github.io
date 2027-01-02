(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.GuayanBettingAdvice = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /**
   * 凍結歷史對照口徑（cal-v2-2026-12-26）：專供顯式 `{ strategyVersion: "cal-v2" }`
   * 歷史時間戳回放與 v3-shadow 對照審計使用，確保既定 SHA-256 審計雜湊 100% 可重現。
   */
  const CALIBRATION_V2_LEGACY = Object.freeze({
    version: "cal-v2-2026-12-26",
    shortLabel: "cal-v2",
    winModelShrinkAlpha: 0.4,
    plaModelShrinkAlpha: 0.4,
    qinModelShrinkAlpha: 0.4,
    harvillePlaceGamma: 0.95,
    minEv: 0.05,
    minDevigEdge: 0.03,
    plaMinProb: 0.32,
    winMinOdds: 1.4,
    winMaxOdds: 10.0,
    plaMinOdds: 1.3,
    plaMaxOdds: 8.0,
    qinMinEvEdge: 0.05,
    qinMinDevigEdge: 0.01,
    qinMinOdds: 1.0,
    qinMaxOdds: 20.0,
    qplMinEvEdge: 0.05,
    qplMinDevigEdge: 0.015,
    qplMinOdds: 1.0,
    qplMaxOdds: 12.0,
    kellyFractionCap: 0.25,
    singleBetMaxShare: Object.freeze({ WIN: 0.1, PLA: 0.1, QPL: 0.08, QIN: 0.06 }),
    seasonCWinLl: 2.2441,
    seasonCQplEce: 0.00105,
  });

  /**
   * 2,543 場歷史校準＋穩健 ~3x 回報口徑（cal-v2.1-steady3x，全站唯一正式預設）
   * 保持四池 α=0.40 市場收縮與 Harville QPL γ=0.95 最佳校準核心，收緊高賠上限
   *（WIN 1.8–5.0x、PLA 1.5–3.8x、QPL/QIN 2.0–6.5x；QIN >6.5x 自動降維同組位置Q／$0觀察），
   * 搭配穩健帶正 EV 閘門（WIN/PLA EV≥+2% & 去水≥+1.5%；QPL/QIN EV≥+3%，0 負 EV 滲漏），
   * 單注 0.25×Kelly＋彩池上限＋單場 ≤20% 預算封頂（允許同馬/同組多池並存，不設止盈鎖）。
   * 詳見 docs/betting-advice-calibration.md
   */
  const CALIBRATION_V2 = Object.freeze({
    version: "cal-v2.1-steady3x",
    shortLabel: "cal-v2.1 穩健 ~3x",
    winModelShrinkAlpha: 0.4,
    plaModelShrinkAlpha: 0.4,
    qinModelShrinkAlpha: 0.4,
    harvillePlaceGamma: 0.95,
    minEv: 0.02,
    minDevigEdge: 0.015,
    plaMinProb: 0.30,
    winMinOdds: 1.8,
    winMaxOdds: 5.0,
    plaMinOdds: 1.5,
    plaMaxOdds: 3.8,
    qinMinEvEdge: 0.03,
    qinMinDevigEdge: 0.01,
    qinMinOdds: 2.0,
    qinMaxOdds: 6.5,
    qplMinEvEdge: 0.03,
    qplMinDevigEdge: 0.015,
    qplMinOdds: 2.0,
    qplMaxOdds: 6.5,
    kellyFractionCap: 0.25,
    singleBetMaxShare: Object.freeze({ WIN: 0.1, PLA: 0.1, QPL: 0.08, QIN: 0.06 }),
    defaultMinPlayableRaces: 5,
    fillMinEv: -0.15,
    fillMinDevigEdge: 0.01,
    fillMaxShare: 0,
    maxQuoteAgeSeconds: 180,
    seasonCWinLl: 2.2441,
    seasonCQplEce: 0.00105,
  });
  const CALIBRATION_V1 = CALIBRATION_V2;

  /**
   * 派彩折讓與急冷勝率收縮口徑（cal-v2.2-steady3x，僅由顯式 strategyVersion 觸發，非預設）。
   * 跨語言契約與 research_py/calibrate_v22.py 逐項對齊：
   * - minOddsFloor: 1.05（下限不被 Math.min 拉破）
   * - expectedSchemaVersion: "payout-haircut-v1"
   * - defaultCutoffs: T_LT_4 / T_4_15 / T_GT_15、四池 oddsBands、flowThresholds、flowLookbackMinutes {10, [5, 20]}
   * - fallbackTable: 四池 SHORT / DEFAULT 四級回退預設折讓與相對變異數
   */
  const CALIBRATION_V2_2 = Object.freeze({
    ...CALIBRATION_V2,
    version: "cal-v2.2-steady3x",
    shortLabel: "cal-v2.2 穩健 ~3x",
    minOddsFloor: 1.05,
    expectedSchemaVersion: "payout-haircut-v1",
    defaultCutoffs: Object.freeze({
      timeBuckets: Object.freeze([
        Object.freeze({ key: "T_LT_4", maxMinutes: 4 }),
        Object.freeze({ key: "T_4_15", minMinutesExclusive: 4, maxMinutes: 15 }),
        Object.freeze({ key: "T_GT_15", minMinutesExclusive: 15 }),
      ]),
      oddsBands: Object.freeze({
        WIN: Object.freeze([3.5, 10.0]),
        PLA: Object.freeze([1.6, 3.0]),
        QIN: Object.freeze([12.0, 35.0]),
        QPL: Object.freeze([5.0, 15.0]),
      }),
      flowThresholds: Object.freeze({
        steamLogRatioMax: -0.10,
        driftLogRatioMin: 0.12,
      }),
      flowLookbackMinutes: Object.freeze({
        target: 10,
        min: 5,
        max: 20,
      }),
    }),
    fallbackTable: Object.freeze({
      WIN: Object.freeze({
        SHORT: Object.freeze({ haircut: 0.015, relVar: 0.008 }),
        DEFAULT: Object.freeze({ haircut: 0.03, relVar: 0.012 }),
      }),
      PLA: Object.freeze({
        SHORT: Object.freeze({ haircut: 0.015, relVar: 0.006 }),
        DEFAULT: Object.freeze({ haircut: 0.03, relVar: 0.010 }),
      }),
      QIN: Object.freeze({
        SHORT: Object.freeze({ haircut: 0.025, relVar: 0.015 }),
        DEFAULT: Object.freeze({ haircut: 0.05, relVar: 0.020 }),
      }),
      QPL: Object.freeze({
        SHORT: Object.freeze({ haircut: 0.025, relVar: 0.012 }),
        DEFAULT: Object.freeze({ haircut: 0.05, relVar: 0.016 }),
      }),
    }),
  });
  const LIVE_MARKET_REFRESH_RETRY_MS = 15000;

  // Independent research parameters: never inherit cal-v2's pair thresholds.
  const CALIBRATION_V3 = Object.freeze({
    version: "v3-shadow",
    winModelShrinkAlpha: 0.40,
    plaModelShrinkAlpha: 0.40,
    qinModelShrinkAlpha: 0.40,
    qplModelShrinkAlpha: 0.40,
    harvillePlaceGamma: 0.95,
    minEv: 0.05,
    minDevigEdge: 0.03,
    maxQuoteAgeSeconds: 1800,
    kellyFractionCap: 0.25,
    singleBetMaxShare: Object.freeze({ WIN: 0.10, PLA: 0.10, QIN: 0.06, QPL: 0.08 }),
    riskProfile: Object.freeze({
      maxRaceShare: 0.20,
      maxHorseExposureShare: 0.10,
      maxCrossPoolExposureShare: 0.08,
      reserveFloorShare: 0.20,
      uncertaintyHaircut: 0,
    }),
  });
  const SHADOW_SCHEMA = "guayan-betting-advice-v3-shadow";

  const DEFAULT_OPTIONS = {
    totalBudget: 500,
    mode: "tiered", // "flat" | "tiered" | "capped"
    stopLossPct: 0.6,
    maxRaceShare: 0.2,
    minUnitHkd: 10,
    kellyFractionCap: CALIBRATION_V2.kellyFractionCap,
    singleBetMaxShare: CALIBRATION_V2.singleBetMaxShare,
    winModelShrinkAlpha: CALIBRATION_V2.winModelShrinkAlpha,
    plaModelShrinkAlpha: CALIBRATION_V2.plaModelShrinkAlpha,
    qinModelShrinkAlpha: CALIBRATION_V2.qinModelShrinkAlpha,
    harvillePlaceGamma: CALIBRATION_V2.harvillePlaceGamma,
    winMinProb: 0.08,
    winDualFloor: 0.06,
    winMinEv: CALIBRATION_V2.minEv,
    winMinDevigEdge: CALIBRATION_V2.minDevigEdge,
    winMinOdds: CALIBRATION_V2.winMinOdds,
    winMaxOdds: CALIBRATION_V2.winMaxOdds,
    plaMinProb: CALIBRATION_V2.plaMinProb,
    plaMinEv: CALIBRATION_V2.minEv,
    plaMinDevigEdge: CALIBRATION_V2.minDevigEdge,
    plaMinOdds: CALIBRATION_V2.plaMinOdds,
    plaMaxOdds: CALIBRATION_V2.plaMaxOdds,
    qinMinProb: 0.055,
    qinMinEvEdge: CALIBRATION_V2.qinMinEvEdge,
    qinMinDevigEdge: CALIBRATION_V2.qinMinDevigEdge,
    qinMinOdds: CALIBRATION_V2.qinMinOdds,
    qinMaxOdds: CALIBRATION_V2.qinMaxOdds,
    qplMinProb: 0.14,
    qplMinEvEdge: CALIBRATION_V2.qplMinEvEdge,
    qplMinDevigEdge: CALIBRATION_V2.qplMinDevigEdge,
    qplMinOdds: CALIBRATION_V2.qplMinOdds,
    qplMaxOdds: CALIBRATION_V2.qplMaxOdds,
    minPlayableRaces: CALIBRATION_V2.defaultMinPlayableRaces,
    fillMinEv: CALIBRATION_V2.fillMinEv,
    fillMinDevigEdge: CALIBRATION_V2.fillMinDevigEdge,
    fillMaxShare: CALIBRATION_V2.fillMaxShare,
    guardDrift: true,
  };

  function optionsForCalibration(cal) {
    const isLegacy = cal?.version === CALIBRATION_V2_LEGACY.version;
    return {
      ...DEFAULT_OPTIONS,
      kellyFractionCap: cal.kellyFractionCap,
      singleBetMaxShare: cal.singleBetMaxShare,
      winModelShrinkAlpha: cal.winModelShrinkAlpha,
      plaModelShrinkAlpha: cal.plaModelShrinkAlpha,
      qinModelShrinkAlpha: cal.qinModelShrinkAlpha,
      harvillePlaceGamma: cal.harvillePlaceGamma,
      winMinEv: cal.minEv,
      winMinDevigEdge: cal.minDevigEdge,
      winMinOdds: cal.winMinOdds,
      winMaxOdds: cal.winMaxOdds,
      plaMinProb: cal.plaMinProb,
      plaMinEv: cal.minEv,
      plaMinDevigEdge: cal.minDevigEdge,
      plaMinOdds: cal.plaMinOdds,
      plaMaxOdds: cal.plaMaxOdds,
      qinMinEvEdge: cal.qinMinEvEdge ?? cal.minEv,
      qinMinDevigEdge: cal.qinMinDevigEdge,
      qinMinOdds: cal.qinMinOdds ?? 1.0,
      qinMaxOdds: cal.qinMaxOdds,
      qplMinEvEdge: cal.qplMinEvEdge ?? cal.minEv,
      qplMinDevigEdge: cal.qplMinDevigEdge,
      qplMinOdds: cal.qplMinOdds ?? 1.0,
      qplMaxOdds: cal.qplMaxOdds,
      minPlayableRaces: isLegacy ? 0 : (cal.defaultMinPlayableRaces ?? DEFAULT_OPTIONS.minPlayableRaces),
      fillMinEv: cal.fillMinEv ?? DEFAULT_OPTIONS.fillMinEv,
      fillMinDevigEdge: cal.fillMinDevigEdge ?? DEFAULT_OPTIONS.fillMinDevigEdge,
      fillMaxShare: cal.fillMaxShare ?? DEFAULT_OPTIONS.fillMaxShare,
    };
  }

  function finite(v) {
    return typeof v === "number" && Number.isFinite(v);
  }

  function formatSignedPct(val, digits = 1) {
    if (!finite(val)) return "—";
    const pct = val * 100;
    return `${pct >= 0 ? "+" : ""}${pct.toFixed(digits)}%`;
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function roundTo10(amount, minUnit = 10) {
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    const rounded = Math.round(amount / minUnit) * minUnit;
    return Math.max(minUnit, rounded);
  }

  const MAX_VALID_ODDS = 999;

  function extractSnapshotOdds(snap) {
    const candidates = [
      snap?.quote?.value?.value,
      snap?.quote?.value,
      snap?.odds,
      snap?.value,
    ];
    for (const c of candidates) {
      const n = Number(c);
      if (Number.isFinite(n) && n > 1.0) return n;
    }
    return null;
  }

  /**
   * 市場去水報價讀取器：
   * - 排除無效與未開售佔位值（<= 0 或 >= 999）
   * - 當 allowFloor1x=true（HKJC 合法 PLA 1.0x 最低保底報價，status==="available" 或 floorClamped===true）
   *   允許回傳 1.0 納入盤口齊價與去水分母，避免小場大熱 1.0x 遭踢除而膨脹其餘馬匹去水機率；
   *   候選下注層仍嚴格要求 rawOdds > 1.0，絕不產生 1.0x 注項。
   */
  function extractMarketOdds(snap, { allowFloor1x = false } = {}) {
    const candidates = [
      snap?.quote?.value?.value,
      snap?.quote?.value,
      snap?.odds,
      snap?.value,
    ];
    for (const c of candidates) {
      const n = Number(c);
      if (!Number.isFinite(n) || n <= 0 || n >= MAX_VALID_ODDS) continue;
      if (n > 1.0) return n;
      if (allowFloor1x && n === 1.0 && (snap?.status === "available" || snap?.floorClamped === true)) {
        return 1.0;
      }
    }
    return null;
  }

  /**
   * 統一讀取 liveAdjust 單場退出狀態與顯式機率覆蓋：
   * - 退出馬（scratchedSet）同時相容 `.runners`、`.probabilities` 與 `scratchedHorseNos`
   * - 機率覆蓋（runnersMap）僅讀顯式 `.runners`，避免舊版歷史 `live-adjust-*.js` 的 `.probabilities`
   *   把已於 b4c9694 關閉之 noisy intradayBias 偏移重新注入正式建議。
   */
  function resolveLiveRaceAdjust(liveAdjust, raceNo) {
    const raceObj = liveAdjust?.races?.[String(raceNo)] || liveAdjust?.races?.[Number(raceNo)] || null;
    const runners = raceObj?.runners && typeof raceObj.runners === "object" ? raceObj.runners : {};
    const probs = raceObj?.probabilities && typeof raceObj.probabilities === "object" ? raceObj.probabilities : null;
    const scratchedSet = new Set();
    for (const h of raceObj?.scratchedHorseNos || []) {
      const n = Number(h);
      if (Number.isInteger(n) && n > 0) scratchedSet.add(n);
    }
    for (const map of [runners, probs]) {
      if (!map) continue;
      for (const [k, v] of Object.entries(map)) {
        const n = Number(k);
        if (Number.isInteger(n) && n > 0 && isWithdrawal(v)) scratchedSet.add(n);
      }
    }
    return { runnersMap: runners, scratchedSet };
  }

  function isActiveRaceEntry(entry, liveCtx) {
    const no = runnerNoOf(entry);
    if (!Number.isInteger(no) || no <= 0) return false;
    if (isWithdrawal(entry)) return false;
    if (liveCtx?.scratchedSet?.has(no)) return false;
    if (isWithdrawal(liveCtx?.runnersMap?.[String(no)])) return false;
    return true;
  }

  /**
   * 報價可用性檢查（cal-v2.2 專用）：
   * - requireStatus=true（timeline 嚴格模式）：頂層 status 必為 "available"
   * - requireStatus=false（resolveFlowRegime 寬鬆模式）：頂層 status 未填放行，但有填必為 "available"
   * - 兩層巢狀 quote.status 與 quote.value.status 在任何模式下皆嚴格檢查。
   */
  function isAvailableSnapshotQuote(snap, { requireStatus = true } = {}) {
    if (!snap || typeof snap !== "object") return false;
    const topStatus = snap.status;
    if (requireStatus) {
      if (topStatus !== "available") return false;
    } else if (topStatus != null && topStatus !== "available") {
      return false;
    }
    const quote = snap.quote;
    if (quote && typeof quote === "object") {
      if (quote.status != null && quote.status !== "available") return false;
      const qVal = quote.value;
      if (qVal && typeof qVal === "object") {
        if (qVal.status != null && qVal.status !== "available" && qVal.status !== "official") {
          return false;
        }
      }
    }
    return true;
  }

  function normalizeV22SelectionKey(pool, rawKey) {
    const text = String(rawKey ?? "").trim();
    if (!text) return null;
    if (pool === "WIN" || pool === "PLA") {
      const m = /^(?:horse-)?(\d+)$/.exec(text);
      if (!m) return null;
      const h = Number(m[1]);
      return Number.isInteger(h) && h > 0 ? String(h) : null;
    }
    if (pool === "QIN" || pool === "QPL") {
      return parsePairSelectionKey(text);
    }
    return null;
  }

  /**
   * 驗證派彩折讓模型表（壞表永不拋例外；合法表缺 mode 視為 "bootstrap_shadow"）。
   */
  function validatePayoutModel(model) {
    if (!model || typeof model !== "object" || Array.isArray(model)) {
      return { valid: false, reason: "missing_model", mode: "fallback", model: null };
    }
    if (model.schemaVersion !== CALIBRATION_V2_2.expectedSchemaVersion) {
      return { valid: false, reason: "schema_mismatch", mode: "fallback", model: null };
    }
    if (!model.cells || typeof model.cells !== "object" || Array.isArray(model.cells)) {
      return { valid: false, reason: "missing_cells", mode: "fallback", model: null };
    }
    const rawMode = model.mode;
    const mode = rawMode == null || rawMode === "" ? "bootstrap_shadow" : String(rawMode);
    if (mode !== "production" && mode !== "bootstrap_shadow") {
      return { valid: false, reason: "invalid_mode", mode: "fallback", model: null };
    }
    for (const entry of Object.values(model.cells)) {
      if (!entry || typeof entry !== "object") {
        return { valid: false, reason: "invalid_cell", mode: "fallback", model: null };
      }
      const hc = Number(entry.haircut);
      const rv = Number(entry.relVar);
      if (!Number.isFinite(hc) || hc < 0 || !Number.isFinite(rv) || rv < 0) {
        return { valid: false, reason: "invalid_cell_values", mode: "fallback", model: null };
      }
    }
    return { valid: true, reason: null, mode, model: { ...model, mode } };
  }

  function resolveTimeBucket(minutesToOff, cutoffs = CALIBRATION_V2_2.defaultCutoffs) {
    if (!finite(minutesToOff)) return "T_4_15";
    const buckets = cutoffs?.timeBuckets || CALIBRATION_V2_2.defaultCutoffs.timeBuckets;
    for (const b of buckets) {
      const minEx = b?.minMinutesExclusive;
      const maxIn = b?.maxMinutes;
      if ((minEx == null || minutesToOff > minEx) && (maxIn == null || minutesToOff <= maxIn)) {
        return String(b.key);
      }
    }
    return "T_4_15";
  }

  function resolveOddsBand(pool, rawOdds, cutoffs = CALIBRATION_V2_2.defaultCutoffs) {
    const bands = (cutoffs?.oddsBands || CALIBRATION_V2_2.defaultCutoffs.oddsBands)?.[pool];
    if (!Array.isArray(bands) || bands.length < 2 || !finite(rawOdds)) return "MID";
    if (rawOdds <= bands[0]) return "SHORT";
    if (rawOdds <= bands[1]) return "MID";
    return "LONG";
  }

  /**
   * 固定回望時間窗（target=10m, [5, 20]m）判定走勢狀態 steam / neutral / drift。
   * 快照過濾採 requireStatus=false（放行精簡夾具無頂層 status），但兩層巢狀 status 恆嚴格檢查。
   */
  function resolveFlowRegime(params = {}) {
    const {
      pool = null,
      selectionKey = null,
      raceNo = null,
      currentOdds,
      odds = currentOdds,
      prevOdds: explicitPrevOdds = null,
      snapshots = null,
      refAt = null,
      cutoffs = CALIBRATION_V2_2.defaultCutoffs,
    } = params || {};
    const curOdds = Number(odds);
    const th = cutoffs?.flowThresholds || CALIBRATION_V2_2.defaultCutoffs.flowThresholds;
    const lb = cutoffs?.flowLookbackMinutes || CALIBRATION_V2_2.defaultCutoffs.flowLookbackMinutes;
    const targetMin = Number(lb?.target ?? 10);
    const minMin = Number(lb?.min ?? 5);
    const maxMin = Number(lb?.max ?? 20);

    let resolvedPrevOdds = finite(Number(explicitPrevOdds)) && Number(explicitPrevOdds) > 1.0
      ? Number(explicitPrevOdds)
      : null;
    let bestDeltaMin = null;

    if (resolvedPrevOdds === null && Array.isArray(snapshots) && snapshots.length) {
      const targetKey = pool && selectionKey != null ? normalizeV22SelectionKey(pool, selectionKey) : null;
      const validPoints = [];
      for (const snap of snapshots) {
        if (!snap || typeof snap !== "object") continue;
        if (raceNo != null && snap.raceNo != null && Number(snap.raceNo) !== Number(raceNo)) continue;
        if (pool != null && snap.pool != null && snap.pool !== pool) continue;
        if (targetKey != null && snap.selectionKey != null) {
          const sk = normalizeV22SelectionKey(pool, snap.selectionKey);
          if (sk !== targetKey) continue;
        }
        if (!isAvailableSnapshotQuote(snap, { requireStatus: false })) continue;
        const snapOdds = extractSnapshotOdds(snap);
        if (!finite(snapOdds) || snapOdds <= 1.0) continue;
        const snapNs = typeof snap.atNs === "bigint"
          ? snap.atNs
          : adviceInstant(snap.capturedAt ?? snap.asOf);
        if (snapNs === null) continue;
        validPoints.push({ atNs: snapNs, odds: snapOdds });
      }
      if (validPoints.length) {
        let refNs = typeof refAt === "bigint" ? refAt : (refAt != null ? adviceInstant(refAt) : null);
        if (refNs === null) {
          refNs = validPoints.reduce((max, pt) => (pt.atNs > max ? pt.atNs : max), validPoints[0].atNs);
        }
        let bestDist = Infinity;
        let bestNs = -1n;
        for (const pt of validPoints) {
          if (pt.atNs >= refNs) continue;
          const deltaMin = Number(refNs - pt.atNs) / 60e9;
          if (deltaMin < minMin || deltaMin > maxMin) continue;
          const dist = Math.abs(deltaMin - targetMin);
          if (dist < bestDist || (dist === bestDist && pt.atNs > bestNs)) {
            bestDist = dist;
            bestNs = pt.atNs;
            resolvedPrevOdds = pt.odds;
            bestDeltaMin = deltaMin;
          }
        }
      }
    }

    if (!finite(curOdds) || curOdds <= 1.0 || !finite(resolvedPrevOdds) || resolvedPrevOdds <= 1.0) {
      return { flowRegime: "neutral", logRatio: null, prevOdds: null, lookbackMinutes: null };
    }
    const logRatio = Math.log(curOdds / resolvedPrevOdds);
    let flowRegime = "neutral";
    if (logRatio <= Number(th.steamLogRatioMax ?? -0.10)) flowRegime = "steam";
    else if (logRatio >= Number(th.driftLogRatioMin ?? 0.12)) flowRegime = "drift";
    return { flowRegime, logRatio, prevOdds: resolvedPrevOdds, lookbackMinutes: bestDeltaMin };
  }

  /**
   * 派彩折讓估計（四級回退 + C1 下限保護）：
   * adjustedOdds = Math.max(CALIBRATION_V2_2.minOddsFloor, Math.min(rawOdds, rawOdds / (1 + haircut)))
   */
  function estimateFinalPayout(params = {}) {
    const {
      pool,
      odds,
      minutesToOff = null,
      flowRegime = "neutral",
      payoutModel = null,
      cutoffs = null,
    } = params || {};
    const validated = validatePayoutModel(payoutModel);
    const activeCutoffs = cutoffs || validated.model?.cutoffs || CALIBRATION_V2_2.defaultCutoffs;
    const rawOdds = Number(odds);
    const timeBucket = resolveTimeBucket(minutesToOff, activeCutoffs);
    const oddsBand = resolveOddsBand(pool, rawOdds, activeCutoffs);
    const normFlow = flowRegime === "steam" || flowRegime === "drift" ? flowRegime : "neutral";
    const cellKey = `${pool}|${timeBucket}|${oddsBand}|${normFlow}`;

    const builtinPool = CALIBRATION_V2_2.fallbackTable[pool] || CALIBRATION_V2_2.fallbackTable.WIN;
    const builtinEntry = builtinPool[oddsBand] || builtinPool.DEFAULT;

    let entry = null;
    let fallbackUsed = false;
    if (validated.valid && validated.model.cells && Object.hasOwn(validated.model.cells, cellKey)) {
      entry = validated.model.cells[cellKey];
      fallbackUsed = false;
    } else {
      fallbackUsed = true;
      const modelFbPool = validated.valid ? validated.model.fallback?.[pool] : null;
      entry = modelFbPool?.[oddsBand] || modelFbPool?.DEFAULT || builtinEntry;
    }

    const rawHc = Number(entry?.haircut);
    const rawRv = Number(entry?.relVar);
    const haircut = Number.isFinite(rawHc) && rawHc >= 0 ? rawHc : builtinEntry.haircut;
    const relVar = Number.isFinite(rawRv) && rawRv >= 0 ? rawRv : builtinEntry.relVar;
    const adjustedOdds = Number.isFinite(rawOdds)
      ? Math.max(CALIBRATION_V2_2.minOddsFloor, Math.min(rawOdds, rawOdds / (1 + haircut)))
      : CALIBRATION_V2_2.minOddsFloor;

    return {
      rawOdds,
      adjustedOdds,
      haircut,
      relVar,
      timeBucket,
      oddsBand,
      flowRegime: normFlow,
      cellKey,
      fallbackUsed,
      modelMode: validated.valid ? validated.mode : "fallback",
    };
  }

  /**
   * 急冷勝率收縮：僅在 production 模式且該池 driftProbShrink.status === "active" 且 flowRegime === "drift" 時生效；
   * bootstrap_shadow 與無效表強制鎖死 lambdaDrift = 0。
   */
  function adjustProbForDrift(params = {}) {
    const {
      pCal,
      implied,
      pool,
      flowRegime = "neutral",
      payoutModel = null,
      modelMode = null,
    } = params || {};
    const pBefore = Number(pCal);
    const validated = validatePayoutModel(payoutModel);
    const effMode = modelMode || (validated.valid ? validated.mode : "fallback");

    let lambdaDrift = 0;
    if (flowRegime === "drift" && effMode === "production" && validated.valid) {
      const dInfo = validated.model.driftProbShrink?.[pool];
      const rawLam = Number(dInfo?.lambdaDrift);
      if (dInfo?.status === "active" && Number.isFinite(rawLam) && rawLam > 0) {
        lambdaDrift = clamp(rawLam, 0, 0.5);
      }
    }

    let pAdj = pBefore;
    if (lambdaDrift > 0 && finite(pBefore) && finite(Number(implied))) {
      pAdj = clamp((1 - lambdaDrift) * pBefore + lambdaDrift * Number(implied), 1e-6, 1 - 1e-6);
    } else {
      lambdaDrift = 0;
    }

    return {
      pAdj,
      pCalBeforeDrift: pBefore,
      lambdaDrift,
      applied: lambdaDrift > 0,
    };
  }

  /**
   * cal-v2.2 v5 注碼縮減乘數：kappaOdds × confFactor。
   * - kappaOdds = 1 / (1 + relVar * adjustedOdds^2 / (b * (b + 1))), b = max(0.05, adjustedOdds - 1)
   * - confFactor = clamp(coverage * ageFactor * fallbackFactor, 0.65, 1.0)
   *   - ageFactor = ageSeconds == null ? 0.8 : clamp(1 - ageSeconds / maxQuoteAgeSeconds, 0, 1)
   *   - fallbackFactor = fallbackUsed ? 0.8 : 1.0
   * - useConfidenceDiscount === false 時 confFactor 恆等 1.0（保證 T6 零折讓恆等退化）。
   */
  function computeV22Sizing(params = {}) {
    const {
      adjustedOdds,
      relVar = 0,
      coverage = 1,
      ageSeconds = null,
      maxQuoteAgeSeconds = CALIBRATION_V2_2.maxQuoteAgeSeconds,
      fallbackUsed = false,
      useConfidenceDiscount = true,
    } = params || {};
    const adjO = Number(adjustedOdds);
    const b = Math.max(0.05, (Number.isFinite(adjO) ? adjO : CALIBRATION_V2_2.minOddsFloor) - 1);
    const safeRv = Number.isFinite(Number(relVar)) && Number(relVar) >= 0 ? Number(relVar) : 0;
    const sigmaBSq = safeRv * (Number.isFinite(adjO) ? adjO * adjO : 1);
    const kappaOdds = 1 / (1 + sigmaBSq / (b * (b + 1)));

    const safeCov = Number.isFinite(Number(coverage)) ? clamp(Number(coverage), 0, 1) : 1;
    const maxAge = Number.isFinite(Number(maxQuoteAgeSeconds)) && Number(maxQuoteAgeSeconds) > 0
      ? Number(maxQuoteAgeSeconds)
      : CALIBRATION_V2_2.maxQuoteAgeSeconds;
    const ageFactor = ageSeconds == null || !Number.isFinite(Number(ageSeconds))
      ? 0.8
      : clamp(1 - Number(ageSeconds) / maxAge, 0, 1);
    const fallbackFactor = fallbackUsed ? 0.8 : 1.0;
    const confFactor = useConfidenceDiscount === false
      ? 1.0
      : clamp(safeCov * ageFactor * fallbackFactor, 0.65, 1.0);
    const sizingMultiplier = clamp(kappaOdds * confFactor, 0, 1);

    return {
      kappaOdds,
      confFactor,
      sizingMultiplier,
      v22SizingMultiplier: sizingMultiplier,
      coverage: safeCov,
      ageFactor,
      fallbackFactor,
    };
  }

  /**
   * 直接讀取 input.context.snapshots 建構單場 v2.2 時間軸與四池覆蓋率（絕不改動 raceMarketAt）。
   * expectedCounts：WIN/PLA 使用 activeCount，QIN/QPL 一律使用 pairCount（含 4–6 匹小場 QPL）。
   */
  function buildV22SnapshotTimeline(input = {}, raceNo, opts = {}) {
    const rno = Number(raceNo);
    const race = (input?.meeting?.races || []).find((r) => Number(r?.no ?? r?.raceNo) === rno);
    const liveCtx = resolveLiveRaceAdjust(input?.liveAdjust, rno);
    let activeCount = Number(opts.activeCount);
    if (!Number.isInteger(activeCount) || activeCount < 0) {
      const entries = Array.isArray(race?.entries) ? race.entries : [];
      activeCount = entries.filter((e) => isActiveRaceEntry(e, liveCtx)).length;
    }
    const pairCount = activeCount >= 2 ? (activeCount * (activeCount - 1)) / 2 : 0;
    const expectedCounts = {
      WIN: activeCount,
      PLA: activeCount,
      QIN: pairCount,
      QPL: pairCount,
    };

    const decision = opts.decisionAt !== undefined ? opts.decisionAt : undefined;
    const requestedDecision = typeof decision === "string" ? decision : decision?.[rno];
    const cutoffNs = typeof requestedDecision === "string" ? adviceInstant(requestedDecision) : null;
    const maxAgeSec = finite(Number(opts.maxQuoteAgeSeconds))
      ? Number(opts.maxQuoteAgeSeconds)
      : CALIBRATION_V2_2.maxQuoteAgeSeconds;
    const maxAgeNs = BigInt(Math.round(maxAgeSec)) * 1000000000n;

    let eventNs = raceStart(input, rno);
    const seriesByPool = { WIN: new Map(), PLA: new Map(), QIN: new Map(), QPL: new Map() };
    const latestByPool = { WIN: new Map(), PLA: new Map(), QIN: new Map(), QPL: new Map() };
    const snaps = input?.context?.snapshots;

    for (const snap of snapshotsForRace(snaps, rno)) {
      if (Number(snap?.raceNo) !== rno || !Object.hasOwn(seriesByPool, snap.pool)) continue;
      const ev = adviceInstant(snap.eventAt);
      if (ev !== null && (eventNs === null || ev < eventNs)) eventNs = ev;
      if (!isAvailableSnapshotQuote(snap, { requireStatus: true })) continue;
      const odds = extractMarketOdds(snap, { allowFloor1x: snap.pool === "PLA" });
      if (!finite(odds) || odds < 1.0) continue;
      const sk = normalizeV22SelectionKey(snap.pool, snap.selectionKey);
      if (!sk) continue;

      const capRaw = snap.capturedAt ?? snap.asOf;
      const atNs = capRaw != null ? adviceInstant(capRaw) : null;
      if (cutoffNs !== null) {
        if (atNs === null || atNs > cutoffNs) continue;
      }
      if (eventNs !== null && atNs !== null && atNs >= eventNs) continue;

      const poolSeries = seriesByPool[snap.pool];
      if (!poolSeries.has(sk)) poolSeries.set(sk, []);
      poolSeries.get(sk).push({
        raceNo: rno,
        pool: snap.pool,
        selectionKey: snap.selectionKey,
        status: snap.status,
        quote: snap.quote,
        odds,
        capturedAt: snap.capturedAt ?? snap.asOf ?? null,
        asOf: snap.asOf ?? snap.capturedAt ?? null,
        atNs,
      });
    }

    const quotedCounts = { WIN: 0, PLA: 0, QIN: 0, QPL: 0 };
    const coverageByPool = { WIN: 0, PLA: 0, QIN: 0, QPL: 0 };
    let latestRaceAtNs = null;

    for (const pool of ["WIN", "PLA", "QIN", "QPL"]) {
      for (const [sk, list] of seriesByPool[pool].entries()) {
        list.sort((a, b) => {
          if (a.atNs === b.atNs) return 0;
          if (a.atNs === null) return -1;
          if (b.atNs === null) return 1;
          return a.atNs < b.atNs ? -1 : 1;
        });
        const latest = list[list.length - 1];
        if (cutoffNs !== null && latest.atNs !== null && cutoffNs - latest.atNs > maxAgeNs) {
          continue;
        }
        const ageSeconds = cutoffNs !== null && latest.atNs !== null
          ? Math.max(0, Number(cutoffNs - latest.atNs) / 1e9)
          : null;
        latestByPool[pool].set(sk, { ...latest, ageSeconds });
        quotedCounts[pool] += 1;
        if (latest.atNs !== null && (latestRaceAtNs === null || latest.atNs > latestRaceAtNs)) {
          latestRaceAtNs = latest.atNs;
        }
      }
      coverageByPool[pool] = expectedCounts[pool] > 0
        ? clamp(quotedCounts[pool] / expectedCounts[pool], 0, 1)
        : 0;
    }

    const refNs = cutoffNs ?? latestRaceAtNs;
    const minutesToOff = eventNs !== null && refNs !== null
      ? Number(eventNs - refNs) / 60e9
      : null;

    return {
      raceNo: rno,
      activeCount,
      pairCount,
      expectedCounts,
      quotedCounts,
      coverageByPool,
      eventNs,
      cutoffNs,
      minutesToOff,
      seriesByPool,
      latestByPool,
    };
  }

  const snapshotIndexCache = new WeakMap();
  const validatedSnapshotsCache = new WeakMap();

  function getSnapshotIndex(snaps) {
    if (!Array.isArray(snaps) || snaps.length <= 64) return null;
    const n = snaps.length;
    let cached = snapshotIndexCache.get(snaps);
    if (!cached || cached.length !== n || cached.first !== snaps[0] || cached.last !== snaps[n - 1]) {
      const byRace = new Map();
      const byRacePool = new Map();
      for (let i = 0; i < n; i += 1) {
        const snap = snaps[i];
        if (!snap) continue;
        const rno = Number(snap.raceNo);
        let raceList = byRace.get(rno);
        if (!raceList) {
          raceList = [];
          byRace.set(rno, raceList);
        }
        raceList.push(snap);
        const rpKey = `${rno}|${snap.pool}`;
        let poolList = byRacePool.get(rpKey);
        if (!poolList) {
          poolList = [];
          byRacePool.set(rpKey, poolList);
        }
        poolList.push(snap);
      }
      cached = { length: n, first: snaps[0], last: snaps[n - 1], byRace, byRacePool };
      snapshotIndexCache.set(snaps, cached);
    }
    return cached;
  }

  function snapshotsForRace(snaps, raceNo) {
    if (!Array.isArray(snaps) || !snaps.length) return [];
    const index = getSnapshotIndex(snaps);
    return index ? (index.byRace.get(Number(raceNo)) || []) : snaps;
  }

  function snapshotsForRacePool(snaps, raceNo, pool) {
    if (!Array.isArray(snaps) || !snaps.length) return [];
    const index = getSnapshotIndex(snaps);
    return index ? (index.byRacePool.get(`${Number(raceNo)}|${pool}`) || []) : snaps;
  }

  function buildPoolMarketMap(context, raceNo, pool, placeSlots = 3, { includeQuoteTime = false, allowFloor1x = pool === "PLA" } = {}) {
    const snaps = context?.snapshots;
    if (!Array.isArray(snaps)) return new Map();
    const quotes = new Map();
    for (const snap of snapshotsForRacePool(snaps, raceNo, pool)) {
      if (Number(snap.raceNo) !== Number(raceNo) || snap.pool !== pool || snap.status !== "available") continue;
      const key = String(snap.selectionKey || "");
      const odds = extractMarketOdds(snap, { allowFloor1x });
      if (!key.startsWith("horse-") || !Number.isFinite(odds) || (allowFloor1x ? odds < 1.0 : odds <= 1.0)) continue;
      const hno = Number(key.slice(6));
      if (!Number.isInteger(hno)) continue;
      const ts = String(snap.capturedAt || snap.asOf || "");
      const prev = quotes.get(hno);
      if (!prev || ts >= prev.ts) {
        quotes.set(hno, {ts, odds, snap});
      }
    }
    if (!quotes.size) return new Map();
    let sumInv = 0;
    for (const entry of quotes.values()) sumInv += 1 / entry.odds;
    const mass = pool === "PLA" ? placeSlots : 1.0;
    const out = new Map();
    for (const [hno, entry] of quotes.entries()) {
      out.set(hno, {
        odds: entry.odds,
        floorClamped: entry.odds === 1.0,
        implied: sumInv > 0 ? clamp((mass * (1 / entry.odds)) / sumInv, 0.001, 0.999) : null,
        ...(includeQuoteTime && {quoteTime: marketQuoteTime(entry.snap)}),
      });
    }
    return out;
  }

  // Display metadata only: keep the clocks of the exact winning snapshot.
  function marketQuoteTime(snap) {
    for (const key of ['asOf', 'capturedAt']) {
      const instant = adviceInstant(snap[key]);
      if (instant !== null) {
        return {source: key, ms: Number(instant / 1000000n)};
      }
    }
    return null;
  }

  function parsePairSelectionKey(rawKey) {
    const m = String(rawKey || "").match(/^(?:combo-|pair-)?(\d+)[-,](\d+)$/);
    if (!m) return null;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) return null;
    return a < b ? `${a}-${b}` : `${b}-${a}`;
  }

  /**
   * 讀取連贏（QIN）或位置 Q（QPL）最新配對賠率（優先直讀 MARKET_CONTEXT.snapshots 之 combo-a-b，
   * 依 capturedAt/asOf 取最新報價；無快照時回退 oddsFlow），並於配對齊全時完成場內去水。
   */
  function buildPairMarketMap(context, raceNo, pool, fallbackQuotes = null, placeSlots = 3) {
    const quotes = new Map();
    const snaps = context?.snapshots;
    if (Array.isArray(snaps)) {
      for (const snap of snapshotsForRacePool(snaps, raceNo, pool)) {
        if (Number(snap.raceNo) !== Number(raceNo) || snap.pool !== pool || snap.status !== "available") continue;
        const pairKey = parsePairSelectionKey(snap.selectionKey);
        const odds = extractSnapshotOdds(snap);
        if (!pairKey || !Number.isFinite(odds) || odds <= 1.0) continue;
        const ts = String(snap.capturedAt || snap.asOf || "");
        const prev = quotes.get(pairKey);
        if (!prev || ts >= prev.ts) {
          quotes.set(pairKey, { ts, odds });
        }
      }
    }
    if (fallbackQuotes && typeof fallbackQuotes === "object") {
      for (const [rawKey, rawOdds] of Object.entries(fallbackQuotes)) {
        const pairKey = parsePairSelectionKey(rawKey);
        const odds = Number(rawOdds);
        if (!pairKey || !Number.isFinite(odds) || odds <= 1.0 || quotes.has(pairKey)) continue;
        quotes.set(pairKey, { ts: "", odds });
      }
    }
    if (!quotes.size) return new Map();
    let sumInv = 0;
    for (const entry of quotes.values()) sumInv += 1 / entry.odds;
    const hasFullMarket = quotes.size >= 6;
    const mass = pool === "QPL" ? (placeSlots >= 3 ? 3.0 : 1.0) : 1.0;
    const out = new Map();
    for (const [pairKey, entry] of quotes.entries()) {
      const implied = hasFullMarket && sumInv > 0
        ? clamp((mass * (1 / entry.odds)) / sumInv, 0.0005, 0.999)
        : clamp(1 / entry.odds, 0.0005, 0.999);
      out.set(pairKey, { odds: entry.odds, implied, hasFullMarket });
    }
    return out;
  }

  // Absence of a live pair price is not proof that the pool has not opened.
  // Keep the reason factual so a stale/deployed snapshot is never labelled 待開盤.
  function pendingPairQuoteState(pool, quoteFreshness) {
    if (quoteFreshness?.closed) return "closed";
    const stats = quoteFreshness?.pools?.[pool];
    if (stats?.accepted > 0) return "missing_pair";
    if (stats?.stale > 0) return "stale";
    if (stats?.unavailable > 0 || stats?.invalidTime > 0) return "unavailable";
    if (stats?.future > 0) return "updating";
    const sibling = quoteFreshness?.pools?.[pool === "QIN" ? "QPL" : "QIN"];
    if (sibling && Object.values(sibling).some(count => count > 0)) return "missing_pair";
    return "unquoted";
  }

  function pendingPairReason(poolLabel, state) {
    if (state === "stale") return `即時${poolLabel}賠率已過期（$0 觀察，更新中）`;
    if (state === "missing_pair") return `即時${poolLabel}賠率暫缺（$0 觀察，更新中）`;
    if (state === "unavailable" || state === "updating") return `即時${poolLabel}賠率暫不可用（$0 觀察，更新中）`;
    return `尚未取得即時${poolLabel}賠率（$0 觀察，待更新）`;
  }

  /**
   * 精算 Harville 連贏機率 P({a, b} = Top-2)，直接由已收縮（α=0.40）之 calWinMap 計算，
   * 修正舊版連贏繞過市場收縮造成虛高 EV 的偏差（A+B 114,484 配對 ECE 降 3.8 倍）。
   */
  function computeHarvilleQinProb(winProbMap, horseA, horseB) {
    const a = Number(horseA);
    const b = Number(horseB);
    if (!winProbMap || a === b) return 0;
    const pa = Number(winProbMap instanceof Map ? winProbMap.get(a) : winProbMap[a]);
    const pb = Number(winProbMap instanceof Map ? winProbMap.get(b) : winProbMap[b]);
    if (!finite(pa) || !finite(pb) || pa <= 0 || pb <= 0) return 0;
    const remA = Math.max(1 - pa, 1e-9);
    const remB = Math.max(1 - pb, 1e-9);
    return clamp(pa * (pb / remA) + pb * (pa / remB), 0, 0.999);
  }

  /**
   * 場內對數線性收縮：p_cal_i ∝ p_model_i^alpha * p_mkt_i^(1-alpha)，並維持場內勝率總和為 1。
   */
  function shrinkRaceWinProbs(modelMap, marketMap, alpha = CALIBRATION_V1.winModelShrinkAlpha) {
    const a = clamp(Number(alpha), 0, 1);
    const out = new Map();
    if (!modelMap || !modelMap.size) return out;
    let sum = 0;
    for (const [hno, pRaw] of modelMap.entries()) {
      const pm = clamp(Number(pRaw) || 1e-6, 1e-6, 0.999);
      const imp = marketMap?.get(hno)?.implied;
      const val = (a < 1 && finite(imp))
        ? Math.exp(a * Math.log(pm) + (1 - a) * Math.log(clamp(imp, 1e-6, 0.999)))
        : pm;
      out.set(hno, val);
      sum += val;
    }
    if (sum > 0) {
      for (const [hno, v] of out.entries()) out.set(hno, v / sum);
    }
    return out;
  }

  /**
   * 二元對數勝算（log-odds）收縮：用於位置機率校準。
   */
  function shrinkBinaryProb(pModel, pImplied, alpha = CALIBRATION_V1.plaModelShrinkAlpha) {
    const pm = clamp(Number(pModel), 1e-4, 0.999);
    const a = clamp(Number(alpha), 0, 1);
    if (a >= 1 || !finite(pImplied)) return pm;
    const pi = clamp(Number(pImplied), 1e-4, 0.999);
    const logitM = Math.log(pm / (1 - pm));
    const logitI = Math.log(pi / (1 - pi));
    const z = a * logitM + (1 - a) * logitI;
    return 1 / (1 + Math.exp(-z));
  }

  /**
   * 精算 Harville / Stern 三甲聯合機率 P({a, b} ⊂ Top-3)，取代舊版 2.4×pQin 粗估。
   * 2,543 場實測在 γ=0.95 下將位置 Q 校準誤差 ECE 降低約 8.7 倍。
   */
  function computeHarvilleQplProb(winProbMap, horseA, horseB, gamma = CALIBRATION_V1.harvillePlaceGamma) {
    const a = Number(horseA);
    const b = Number(horseB);
    if (!winProbMap || a === b) return 0;
    const entries = winProbMap instanceof Map ? [...winProbMap.entries()] : Object.entries(winProbMap).map(([k, v]) => [Number(k), Number(v)]);
    if (entries.length < 3) return 0;
    const g = finite(Number(gamma)) ? Number(gamma) : 0.95;
    let sumP = 0;
    const p = new Map();
    for (const [h, raw] of entries) {
      const v = Math.pow(clamp(Number(raw) || 1e-6, 1e-6, 0.999), g);
      p.set(Number(h), v);
      sumP += v;
    }
    if (sumP <= 0 || !p.has(a) || !p.has(b)) return 0;
    for (const [h, v] of p.entries()) p.set(h, v / sumP);

    const pa = p.get(a);
    const pb = p.get(b);
    const remA = Math.max(1 - pa, 1e-9);
    const remB = Math.max(1 - pb, 1e-9);
    let prob = pa * (pb / remA) + pb * (pa / remB); // (a,b,*) + (b,a,*)
    for (const [c, pc] of p.entries()) {
      if (c === a || c === b) continue;
      const remC = Math.max(1 - pc, 1e-9);
      const remAC = Math.max(1 - pa - pc, 1e-9);
      const remBC = Math.max(1 - pb - pc, 1e-9);
      prob += pa * (pc / remA) * (pb / remAC); // (a,c,b)
      prob += pb * (pc / remB) * (pa / remBC); // (b,c,a)
      prob += pc * (pa / remC) * (pb / remAC); // (c,a,b)
      prob += pc * (pb / remC) * (pa / remBC); // (c,b,a)
    }
    return clamp(prob, 0, 0.999);
  }

  function raceProbMap(registry, raceNo) {
    const rr = registry?.races?.find((r) => Number(r.raceNo) === Number(raceNo));
    return rr?.probabilities || null;
  }

  function top1HorseNo(registry, raceNo) {
    const probs = raceProbMap(registry, raceNo);
    if (!probs) return null;
    let bestNo = null;
    let bestP = -1;
    for (const [k, v] of Object.entries(probs)) {
      const p = Number(v?.pWin);
      if (Number.isFinite(p) && p > bestP) {
        bestP = p;
        bestNo = Number(k);
      }
    }
    return bestNo;
  }

  function runnerNoOf(entry) {
    return Number(entry?.no ?? entry?.horseNo ?? 0);
  }

  function runnerNameOf(entry) {
    return String(entry?.name ?? entry?.horseName ?? "").trim() || `#${runnerNoOf(entry)}`;
  }

  // UI only: a live adjustment must never stand in for a missing V9 field.
  // Validate the original declarations, before any subsequent live scratches.
  function completeUiV9Race(race, model, meetingId) {
    const probs = model?.probabilities;
    if (!Array.isArray(race.entries) || model?.raceId !== (race.id || `${meetingId}-R${race.no}`) ||
        !probs || typeof probs !== "object" || Array.isArray(probs)) return false;
    const starters = race.entries.filter(entry => entry?.entryStatus !== "withdrawn");
    if (!starters.length || Object.keys(probs).length !== starters.length) return false;
    const seen = new Set();
    let win = 0, place = 0;
    for (const entry of starters) {
      const no = runnerNoOf(entry);
      const row = probs[no];
      if (!Number.isInteger(no) || no < 1 || seen.has(no) || !Object.hasOwn(probs, no) ||
          (row?.horseNo != null && row.horseNo !== no) ||
          !finite(row?.pWin) || row.pWin < 0 || row.pWin > 1 ||
          !finite(row.pPlace) || row.pPlace < 0 || row.pPlace > 1) return false;
      seen.add(no);
      win += row.pWin;
      place += row.pPlace;
    }
    const slots = model.placeSlots ?? (starters.length >= 7 ? 3 : starters.length >= 4 ? 2 : 1);
    return [1, 2, 3].includes(slots) && Math.abs(win - 1) <= 1e-6 && Math.abs(place - slots) <= 1e-6;
  }

  // Leave cal-v2's research/replay input contract unchanged. Exclude only
  // unusable UI races before the meeting-wide allocation, never after sizing.
  function prepareUiAdviceInput(input) {
    if (!input) return null;
    const { date, meeting, v9, context, v10Shadow, v991, liveAdjust, oddsFlow, conditionPrep } = input;
    const source = meeting?.source;
    const id = source?.meetingId;
    const matches = row => row && (row.meetingId == null || row.meetingId === id)
      && (row.date == null || row.date === date) && (row.meetingDate == null || row.meetingDate === date);
    if (!date || typeof id !== "string" || !id.startsWith(`${date}-`) || !matches(source) ||
        !Array.isArray(meeting.races) || !matches(v9) || v9.meetingDate !== date || !Array.isArray(v9.races) ||
        !matches(context) || context.meetingId !== id || !Array.isArray(context.snapshots) || !context.snapshots.length) return null;
    const snaps = context.snapshots;
    let snapsValid = false;
    if (snaps.length > 64) {
      const cached = validatedSnapshotsCache.get(snaps);
      if (cached && cached.id === id && cached.date === date && cached.length === snaps.length &&
          cached.first === snaps[0] && cached.last === snaps[snaps.length - 1]) {
        snapsValid = cached.valid;
      } else {
        snapsValid = !snaps.some(row => !matches(row) || row.meetingId !== id);
        validatedSnapshotsCache.set(snaps, {
          id, date, length: snaps.length, first: snaps[0], last: snaps[snaps.length - 1], valid: snapsValid,
        });
      }
    } else {
      snapsValid = !snaps.some(row => !matches(row) || row.meetingId !== id);
    }
    if (!snapsValid ||
        [v10Shadow, v991, liveAdjust, oddsFlow, conditionPrep].some(row => row && !matches(row))) return null;

    const models = new Map();
    for (const model of v9.races) {
      const no = model?.raceNo;
      if (!Number.isInteger(no) || no < 1) continue;
      models.set(no, models.has(no) ? null : model);
    }
    const races = meeting.races.filter(race => race && completeUiV9Race(race, models.get(race.no), id));
    if (!races.length) return null;
    if (races.length === meeting.races.length && races.length === v9.races.length) return input;
    return { ...input, meeting: { ...meeting, races }, v9: { ...v9, races: races.map(r => models.get(r.no)) } };
  }

  // Shared by v3 decision-time checks and official quote filtering/display.
  // Parse fractions separately so a future tick cannot round down to the cutoff.
  const adviceInstantCache = new Map();
  function adviceInstant(value) {
    if (typeof value !== "string") return null;
    if (adviceInstantCache.has(value)) return adviceInstantCache.get(value);
    const match = /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
    let parsed = null;
    if (match) {
      const [, day, hour, minute, second, fraction = "", zone] = match;
      const ms = Date.parse(`${day}T${hour}:${minute}:${second}${zone}`);
      // Date.parse silently rolls e.g. 30 February into March.
      if (finite(ms) && new Date(day).toISOString().slice(0, 10) === day) {
        parsed = BigInt(ms) * 1000000n + BigInt(fraction.padEnd(9, "0"));
      }
    }
    if (adviceInstantCache.size >= 16384) adviceInstantCache.clear();
    adviceInstantCache.set(value, parsed);
    return parsed;
  }

  // Resolve once per meeting. Never compare archived prices to today's clock.
  function officialDecision(input) {
    if (input.decisionAt !== undefined) return input.decisionAt;
    const date = input.date || input.meeting?.source?.meetingDate;
    const now = Date.now();
    return date && date >= new Date(now + 8 * 3600000).toISOString().slice(0, 10)
      ? new Date(now).toISOString() : undefined;
  }

  function raceStart(input, raceNo) {
    const race = input.meeting?.races?.find(r => Number(r.no ?? r.raceNo) === raceNo);
    const date = input.date || input.meeting?.source?.meetingDate;
    const time = String(race?.time ?? "").trim();
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
    return match ? adviceInstant(`${date}T${match[1].padStart(2, "0")}:${match[2]}:${match[3] || "00"}+08:00`)
      : adviceInstant(race?.eventAt ?? time);
  }

  // Generation cannot make an old observation fresh. Check every supplied
  // clock, including runner-specific clocks, before consuming a flow signal.
  function currentFlow(input, raceNo, cutoff, onExpiry) {
    const flow = input.oddsFlow?.races?.[raceNo];
    const runners = flow?.runners || {};
    if (cutoff === undefined) return runners;
    if (cutoff === null) return {};
    const lifetime = BigInt(CALIBRATION_V2.maxQuoteAgeSeconds) * 1000000000n;
    const clocks = record => [record?.lastCapturedAt, record?.latestCapturedAt, record?.capturedAt,
      record?.asOf, record?.generatedAt, record?.receivedAt].filter(v => v !== undefined).map(adviceInstant);
    const common = [...clocks(input.oddsFlow), ...clocks(flow)];
    return Object.fromEntries(Object.entries(runners).filter(([, row]) => {
      const times = [...common, ...clocks(row)];
      if (!times.length || times.some(t => t === null || t > cutoff || cutoff - t > lifetime)) return false;
      if (onExpiry) for (const t of times) onExpiry(t + lifetime + 1n);
      return true;
    }));
  }

  function adviceFlowForRace(input, raceNo) {
    const decision = officialDecision(input);
    const cutoff = decision === undefined ? undefined
      : adviceInstant(typeof decision === "string" ? decision : decision?.[raceNo]);
    return currentFlow(input, raceNo, cutoff);
  }

  function quoteNotice(reports) {
    if (!reports.length) return "";
    const count = key => reports.reduce((sum, row) => sum + row[key], 0);
    const limit = CALIBRATION_V2.maxQuoteAgeSeconds;
    const issues = [
      ["invalidDecision", "決策時間無效（場）"], ["stale", "過期"], ["invalidTime", "缺失或無效時間"],
      ["future", "未來"], ["unavailable", "不可用"],
      ["closed", "已開跑（場）"], ["unknownStart", "缺開跑時間（場）"],
    ].filter(([key]) => count(key)).map(([key, label]) => `${label} ${count(key)}`);
    return `報價時效：只採用 ${limit} 秒內報價${issues.length ? `；已排除：${issues.join("、")}` : ""}。`;
  }

  // One deadline per page. Live pages can opt into a bounded retry after a
  // stale/missing asset; frozen decisions and closed books never arm a timer.
  function createAdviceRefresh(win, refresh, options = {}) {
    const doc = win.document;
    const retryMs = finite(Number(options.retryMs)) && Number(options.retryMs) > 0 ? Number(options.retryMs) : 0;
    let timer = null, deadline = null, lastFired = -Infinity;
    function cancel() {
      if (timer !== null) win.clearTimeout(timer);
      timer = deadline = null;
    }
    function resume() {
      cancel();
      if (!doc.hidden && doc.visibilityState !== "hidden") refresh();
    }
    doc.addEventListener("visibilitychange", resume);
    win.addEventListener?.("pageshow", event => { if (event.persisted) resume(); });
    win.addEventListener?.("pagehide", cancel);
    return function schedule(plan) {
      const times = plan?.raceSummaries?.map(r => r.quoteFreshness?.nextReviewAtMs).filter(finite) || [];
      if (retryMs && options.enabled?.() !== false && finite(plan?.liveRefreshAtMs)) times.push(plan.liveRefreshAtMs);
      const next = Math.min(...times);
      if (next === deadline) return;
      cancel();
      if (!finite(next) || next <= lastFired || doc.hidden || doc.visibilityState === "hidden") return;
      deadline = next;
      timer = win.setTimeout(() => {
        if (deadline !== next) return;
        lastFired = next;
        resume();
      }, Math.max(1, next - Date.now()));
    };
  }

  // Use the same decision and book for pricing, devigging and every UI projection.
  // A flow aggregate has no per-selection clock and cannot replace a rejected price.
  function adviceMarketForRace(input, raceNo, plan = null) {
    const rno = Number(raceNo);
    const summary = plan?.raceSummaries?.find(r => r.raceNo === rno);
    const decision = plan?.calibration?.version === CALIBRATION_V2_LEGACY.version
      ? undefined : summary?.quoteFreshness ? summary.quoteFreshness.decisionAt : officialDecision(input);
    return raceMarketAt(input, rno, decision);
  }

  function raceMarketAt(input, raceNo, decision) {
    const flow = input.oddsFlow?.races?.[raceNo];
    if (decision === undefined) {
      return { context: input.context, flowRunners: flow?.runners || {}, flowQin: flow?.quinellaQuotes, flowQpl: flow?.qplQuotes };
    }
    const requested = typeof decision === "string" ? decision : decision?.[raceNo];
    const decisionAt = typeof requested === "string" ? requested : null;
    const cutoff = adviceInstant(decisionAt);
    const maxAgeSeconds = CALIBRATION_V2.maxQuoteAgeSeconds;
    const maxAge = BigInt(maxAgeSeconds) * 1000000000n;
    let start = raceStart(input, raceNo);
    let next = null;
    const expireAt = t => { if (next === null || t < next) next = t; };
    const report = {
      decisionAt, maxAgeSeconds, invalidDecision: Number(cutoff === null),
      stale: 0, invalidTime: 0, future: 0, unavailable: 0, accepted: 0,
      pools: Object.fromEntries(["WIN", "PLA", "QIN", "QPL"].map(pool => [pool,
        { accepted: 0, stale: 0, invalidTime: 0, future: 0, unavailable: 0 }])),
    };
    const latest = new Map();
    const seen = new Set();
    const snaps = input.context?.snapshots;
    for (const snap of snapshotsForRace(snaps, raceNo)) {
      if (Number(snap?.raceNo) !== raceNo || !["WIN", "PLA", "QIN", "QPL"].includes(snap.pool)) continue;
      const key = snap.pool === "WIN" || snap.pool === "PLA"
        ? /^horse-(\d+)$/.exec(snap.selectionKey)?.[1] : parsePairSelectionKey(snap.selectionKey);
      if (!key || cutoff === null) continue;
      const id = `${snap.pool}:${key}`;
      seen.add(id);
      const { capturedAt = snap.asOf, asOf = capturedAt } = snap;
      const at = adviceInstant(capturedAt);
      const effective = asOf === capturedAt ? at : adviceInstant(asOf);
      const clocks = [at, effective];
      for (const clock of [snap.receivedAt, snap.generatedAt]) {
        if (clock !== undefined) clocks.push(adviceInstant(clock));
      }
      if (clocks.some(t => t !== null && t > cutoff)) {
        report.future++;
        report.pools[snap.pool].future++;
        continue;
      }
      const event = adviceInstant(snap.eventAt);
      if (event !== null && (start === null || event < start)) start = event;
      // A stale/closed latest observation supersedes earlier prices. An
      // unorderable observation cannot safely be replaced by an older tick.
      const order = at ?? cutoff;
      const prev = latest.get(id);
      if (prev && (prev.order > order || (prev.order === order && prev.reason))) continue;
      let reason = null;
      if (clocks.includes(null)) reason = "invalidTime";
      else if (cutoff - at > maxAge || cutoff - effective > maxAge) reason = "stale";
      else if (snap.status !== "available" || (snap.quote?.status != null && snap.quote.status !== "available") ||
          (snap.quote?.value?.status != null && !["available", "official"].includes(snap.quote.value.status)) ||
          extractMarketOdds(snap, { allowFloor1x: snap.pool === "PLA" }) === null) reason = "unavailable";
      latest.set(id, { order, snap, reason, oldest: effective < at ? effective : at });
    }
    report.closed = Number(start !== null && cutoff !== null && cutoff >= start);
    report.unknownStart = Number(start === null && cutoff !== null);
    const open = cutoff !== null && start !== null && cutoff < start;
    const snapshots = [];
    for (const { snap, reason, oldest } of latest.values()) {
      const poolReport = report.pools[snap.pool];
      if (reason) {
        report[reason]++;
        poolReport[reason]++;
      }
      else if (open) {
        snapshots.push(snap);
        poolReport.accepted++;
        expireAt(oldest + maxAge + 1n);
      }
    }
    for (const [pool, quotes] of [["QIN", flow?.quinellaQuotes], ["QPL", flow?.qplQuotes]]) {
      for (const raw of Object.keys(quotes || {})) {
        const key = parsePairSelectionKey(raw);
        if (key && !seen.has(`${pool}:${key}`)) report.invalidTime++;
      }
    }
    const flowRunners = open ? currentFlow(input, raceNo, cutoff, expireAt) : {};
    if (next !== null) {
      expireAt(start);
      // First browser millisecond strictly after quote TTL, or at post time.
      report.nextReviewAtMs = Number((next + 999999n) / 1000000n);
    }
    report.accepted = snapshots.length;
    report.notice = quoteNotice([report]);
    return { context: { snapshots }, flowRunners, quoteFreshness: report };
  }

  function knownAtDecision(record, cutoff, { includeWithdrawal = true } = {}) {
    // Adapters enforce required timestamps. Legacy fixtures may omit them,
    // but an explicitly invalid generation or receipt time is never trusted.
    if (record?.generatedAt === null || record?.receivedAt === null ||
        record?.capturedAt === null || record?.asOf === null) return false;
    const clocks = [record?.generatedAt, record?.receivedAt, record?.capturedAt, record?.asOf, record?.knownAt];
    if (includeWithdrawal) clocks.push(record?.scratchAt, record?.scratchedAt, record?.withdrawnAt);
    return clocks.every((value) => {
      if (value == null) return true;
      const at = adviceInstant(value);
      return at !== null && at <= cutoff;
    });
  }

  function adviceRaceAt(registry, raceNo, cutoff) {
    if (!registry || !knownAtDecision(registry, cutoff)) return null;
    const races = registry.races;
    const row = Array.isArray(races)
      ? races.find((r) => Number(r.raceNo ?? r.no) === raceNo)
      : races?.[raceNo];
    return row && knownAtDecision(row, cutoff) ? row : null;
  }

  function isWithdrawal(record) {
    return record?.scratched === true || record?.withdrawn === true ||
      /^(scratched|withdrawn|scr|wd)$/i.test(record?.entryStatus ?? record?.status);
  }

  function adviceProbabilities(record) {
    const prob = (p) => finite(p) && p >= 0 && p <= 1 ? p : null;
    return { pWin: prob(record?.pWin), pPlace: prob(record?.pPlace) };
  }

  function adviceField(input, race, raceNo, cutoff, scratched) {
    const live = adviceRaceAt(input.liveAdjust, raceNo, cutoff);
    const v9 = adviceRaceAt(input.v9, raceNo, cutoff)?.probabilities;
    const v10 = adviceRaceAt(input.v10Shadow, raceNo, cutoff)?.probabilities;
    const prepRace = adviceRaceAt(input.conditionPrep, raceNo, cutoff);
    const known = (row) => row && knownAtDecision(row, cutoff) ? row : null;
    const entries = new Map();
    for (const no of live?.scratchedHorseNos || []) scratched.add(Number(no));
    for (const entry of race.entries || []) {
      // A later withdrawal does not hide an already known racecard entry.
      if (!knownAtDecision(entry, cutoff, { includeWithdrawal: false })) continue;
      const no = runnerNoOf(entry);
      if (!Number.isSafeInteger(no) || no <= 0) continue;
      if (isWithdrawal(entry) && knownAtDecision(entry, cutoff)) scratched.add(no);
      if (!entries.has(no)) entries.set(no, entry);
    }
    const runners = [];
    for (const no of [...entries.keys()].sort((a, b) => a - b)) {
      const adjustments = [live?.runners?.[no], live?.probabilities?.[no]].filter(known);
      if (adjustments.some(isWithdrawal)) scratched.add(no);
      if (scratched.has(no)) continue;
      const [primary, alternate] = adjustments.map(adviceProbabilities);
      const base = adviceProbabilities(known(v9?.[no]));
      const prep = known(prepRace?.runners?.[no]);
      runners.push({
        horseNo: no, name: runnerNameOf(entries.get(no)),
        v9: {
          pWin: primary?.pWin ?? alternate?.pWin ?? base.pWin,
          pPlace: primary?.pPlace ?? alternate?.pPlace ?? base.pPlace,
        },
        v10Shadow: adviceProbabilities(known(v10?.[no])),
        readiness: prep?.hasSwitch && typeof prep.readiness === "string" ? prep.readiness : null,
      });
    }
    return runners;
  }

  function isPackagedMarket(record) {
    return !!record && ["meetingId", "schemaVersion", "sourceRefs", "id", "artifactId",
      "importedAt", "sourceAuthorizationStatus", "methodologyVersion"].some(key => Object.hasOwn(record, key));
  }

  // Keep invalid observations in the same timeline as prices. Filtering them
  // before choosing the latest observation would silently reopen a closed book.
  function adviceTick(snap, cutoff, maxAgeSeconds, source, diagnostics, packagedBatch) {
    const { capturedAt = snap.asOf, asOf = capturedAt } = snap;
    const at = adviceInstant(capturedAt);
    const effective = asOf === capturedAt ? at : adviceInstant(asOf);
    // Only direct observations can equate capture with receipt. Neither an
    // archive import time nor a batch receipt verifies individual quotes.
    const packaged = packagedBatch || isPackagedMarket(snap) ||
      isPackagedMarket(snap.quote) || isPackagedMarket(snap.quote?.value);
    const received = !packaged && snap.receivedAt === undefined ? at : adviceInstant(snap.receivedAt);
    const generated = snap.generatedAt === undefined ? at : adviceInstant(snap.generatedAt);
    const times = [at, effective, received, generated];
    // A provably future event must never close the current market.
    if (times.some((time) => time !== null && time > cutoff)) {
      diagnostics.future++;
      return null;
    }
    const valueStatus = snap.quote?.value?.status;
    const available = snap.status === "available" &&
      (snap.quote?.status == null || snap.quote.status === "available") &&
      (valueStatus == null || valueStatus === "official" || valueStatus === "available");
    const odds = available ? extractSnapshotOdds(snap) : null;
    const invalidReceipt = packaged && (received === null || (effective !== null && received < effective));
    if (times.includes(null) || invalidReceipt) {
      diagnostics.invalidTime++;
      // An unorderable closure blocks this selection, including flow fallback.
      // cutoff is an internal barrier, not a fabricated capture timestamp.
      if (odds === null) {
        return { at: cutoff, reason: "invalidTime", meta: { source, ageSeconds: null }, quote: null };
      }
      if (invalidReceipt || at === null || received === null || generated === null) return null;
      return { at, reason: "invalidTime", meta: { capturedAt, source, ageSeconds: null }, quote: null };
    }
    const ageSeconds = Number(cutoff - (effective < at ? effective : at)) / 1e9;
    const stale = ageSeconds > maxAgeSeconds;
    const reason = stale ? "stale" : odds === null ? "invalidQuote" : null;
    if (reason) diagnostics[reason]++;
    const sourceLabel = snap.source ?? snap.sourceRefs?.[0]?.sourceLabel;
    const meta = { capturedAt, asOf, source, sourceLabel: typeof sourceLabel === "string" ? sourceLabel : null, ageSeconds };
    if (snap.receivedAt !== undefined) meta.receivedAt = snap.receivedAt;
    if (snap.generatedAt !== undefined) meta.generatedAt = snap.generatedAt;
    return { at, effective, reason, meta, quote: reason ? null : { ...meta, odds, implied: null } };
  }

  function preferAdviceTick(candidate, current) {
    if (!current) return true;
    if (!!candidate.reason !== !!current.reason) return !!candidate.reason;
    if (!candidate.reason) {
      if (candidate.quote.odds !== current.quote.odds) return candidate.quote.odds < current.quote.odds;
      if (candidate.effective !== current.effective) return candidate.effective < current.effective;
    }
    // adviceTick projects metadata in fixed key order; never use feed order to break ties.
    return JSON.stringify([candidate.reason, candidate.meta]) < JSON.stringify([current.reason, current.meta]);
  }

  function advicePool(keys, mass, observations) {
    const selections = {};
    let quoted = 0;
    let references = 0;
    for (const key of keys) {
      const ticks = observations.get(key) || [];
      // At one instant, invalidation wins; otherwise use the lowest payout.
      // A duplicate cannot supply a second, independent reference.
      const history = new Map();
      for (const tick of ticks) {
        if (preferAdviceTick(tick, history.get(tick.at))) history.set(tick.at, tick);
      }
      const timeline = [...history.values()].sort((a, b) => a.at < b.at ? -1 : 1);
      const latest = timeline.at(-1);
      const decisionQuote = latest?.quote ?? null;
      // Polls of the same effective price are not independent observations.
      // Never search past a suspension, even after the market has reopened.
      let referenceQuote = null;
      if (decisionQuote) {
        for (let i = timeline.length - 2; i >= 0 && timeline[i].quote; i--) {
          if (timeline[i].effective < latest.effective) {
            referenceQuote = timeline[i].quote;
            break;
          }
        }
      }
      if (decisionQuote) quoted++;
      if (referenceQuote) references++;
      selections[key] = {
        referenceQuote, decisionQuote, marketReuse: !!decisionQuote && !referenceQuote,
        rejection: latest?.reason ? { ...latest.meta, reason: latest.reason } : null,
      };
    }
    const expected = keys.length;
    const coverage = expected ? quoted / expected : 0;
    const status = coverage === 1 ? "complete" : coverage >= 0.8 ? "partial" : "missing";
    // The earlier book must independently be complete. Never treat raw inverse
    // odds or a mix of reference and decision prices as de-vigged probabilities.
    function devig(field) {
      let remaining = mass;
      let quotes = Object.values(selections).map((item) => item[field]);
      // Redistribute excess from a capped favourite in multi-winner pools.
      while (quotes.length) {
        const sum = quotes.reduce((total, q) => total + 1 / q.odds, 0);
        for (const q of quotes) q.implied = Math.min(1, remaining * (1 / q.odds) / sum);
        const uncapped = quotes.filter((q) => q.implied < 1);
        if (uncapped.length === quotes.length) break;
        remaining -= quotes.length - uncapped.length;
        quotes = uncapped;
      }
    }
    if (status === "complete") {
      devig("decisionQuote");
      if (references === expected) devig("referenceQuote");
    }
    return { expected, quoted, coverage, status, selections };
  }

  /**
   * v3 pre-decision boundary. decisionAt is a zoned ISO string or a raceNo
   * dictionary. Only explicitly projected pre-race fields cross this boundary.
   * Selection keys are horse numbers or ascending "a-b" pairs.
   */
  function normalizeAdviceInput(input = {}, opts = {}) {
    const decision = opts.decisionAt ?? input.decisionAt;
    const { maxQuoteAgeSeconds: maxAgeSeconds = CALIBRATION_V3.maxQuoteAgeSeconds } = opts;
    if (![600, 900, 1800, 3600].includes(maxAgeSeconds)) throw new RangeError("Invalid maxQuoteAgeSeconds");
    const packagedContext = isPackagedMarket(input.context);
    const byRace = new Map();
    for (const snap of input.context?.snapshots || []) {
      const no = Number(snap?.raceNo);
      if (!byRace.has(no)) byRace.set(no, []);
      byRace.get(no).push(snap);
    }
    const races = (input.meeting?.races || []).map((race) => {
      const raceNo = Number(race.no ?? race.raceNo);
      const decisionAt = typeof decision === "string" ? decision : decision?.[raceNo];
      const cutoff = adviceInstant(decisionAt);
      if (cutoff === null) throw new RangeError(`Invalid or missing zoned decisionAt for R${raceNo}`);
      const diagnostics = { invalidTime: 0, future: 0, stale: 0, invalidQuote: 0 };
      const markets = { WIN: new Map(), PLA: new Map(), QIN: new Map(), QPL: new Map() };
      const scratched = new Set();
      // Context is one batch. Historical adapters must pass per-tick times,
      // not an archive's later compilation timestamp.
      const snapshots = knownAtDecision(input.context, cutoff) ? byRace.get(raceNo) : null;
      for (const snap of snapshots || []) {
        if (!Object.hasOwn(markets, snap.pool)) continue;
        const single = snap.pool === "WIN" || snap.pool === "PLA";
        const horse = single && /^horse-(\d+)$/.exec(snap.selectionKey);
        const key = single ? horse && String(Number(horse[1])) : parsePairSelectionKey(snap.selectionKey);
        if (!key) continue;
        const tick = adviceTick(snap, cutoff, maxAgeSeconds, "context", diagnostics, packagedContext);
        if (!tick) continue;
        if (single && tick.reason !== "invalidTime" && isWithdrawal(snap) && knownAtDecision(snap, cutoff)) scratched.add(Number(key));
        const book = markets[snap.pool];
        if (!book.has(key)) book.set(key, []);
        book.get(key).push(tick);
      }
      // As in v2, flow is a pair fallback only. Never override a context
      // suspension or infer quote time from the asset generation time.
      const flow = adviceRaceAt(input.oddsFlow, raceNo, cutoff);
      const packagedFlow = isPackagedMarket(input.oddsFlow) || isPackagedMarket(flow);
      for (const [pool, prices] of [["QIN", flow?.quinellaQuotes], ["QPL", flow?.qplQuotes]]) {
        if (!prices) continue;
        const book = markets[pool];
        const contextKeys = new Set(book.keys());
        for (const [rawKey, odds] of Object.entries(prices)) {
          const key = parsePairSelectionKey(rawKey);
          if (!key || contextKeys.has(key)) continue;
          const snap = { status: "available", odds, capturedAt: flow.lastCapturedAt ?? flow.capturedAt, asOf: flow.asOf };
          const tick = adviceTick(snap, cutoff, maxAgeSeconds, "oddsFlow", diagnostics, packagedFlow);
          if (!tick) continue;
          if (!book.has(key)) book.set(key, []);
          book.get(key).push(tick);
        }
      }
      const runners = adviceField(input, race, raceNo, cutoff, scratched);
      const activeHorseNos = runners.map((r) => r.horseNo);
      const singles = activeHorseNos.map(String);
      const pairs = activeHorseNos.flatMap((a, i) => activeHorseNos.slice(i + 1).map((b) => `${a}-${b}`));
      const placeSlots = singles.length >= 7 ? 3 : Math.min(2, singles.length);
      const pick = adviceRaceAt(input.v991, raceNo, cutoff)?.pick || [];
      const v10Pairs = new Set();
      const quinella = adviceRaceAt(input.v10Shadow, raceNo, cutoff)?.quinellaPairs;
      for (const [raw, p] of Object.entries(quinella || {})) {
        const key = parsePairSelectionKey(raw);
        if (key && finite(p) && p > 0 && p <= 1) v10Pairs.add(key);
      }
      const driftHorseNos = activeHorseNos.filter((no) => {
        const row = flow?.runners?.[no];
        return row?.signal === "drift" && knownAtDecision(row, cutoff) &&
          [flow.lastCapturedAt, row.lastCapturedAt].every((value) =>
            value === undefined || knownAtDecision({ capturedAt: value }, cutoff));
      });
      return {
        raceNo, decisionAt, activeHorseNos, runners, placeSlots, diagnostics,
        scratchedHorseNos: [...scratched].sort((a, b) => a - b),
        v991Pick: pick.map(Number).filter((no) => activeHorseNos.includes(no)),
        driftHorseNos, v10PairKeys: pairs.filter((key) => v10Pairs.has(key)),
        pools: {
          WIN: advicePool(singles, 1, markets.WIN),
          PLA: advicePool(singles, placeSlots, markets.PLA),
          QIN: advicePool(pairs, 1, markets.QIN),
          QPL: advicePool(pairs, placeSlots === 3 ? 3 : 1, markets.QPL),
        },
      };
    });
    const date = input.date ?? input.meeting?.source?.meetingDate;
    const venue = input.meeting?.source?.venue;
    return {
      version: "v3", date: typeof date === "string" ? date : null,
      venue: typeof venue === "string" ? venue : null, maxQuoteAgeSeconds: maxAgeSeconds, races,
    };
  }

  const SHADOW_POOLS = {
    WIN: { label: "獨贏", minProb: 0.08, minOdds: CALIBRATION_V2_LEGACY.winMinOdds, maxOdds: CALIBRATION_V2_LEGACY.winMaxOdds, limit: 2 },
    PLA: { label: "位置", minProb: CALIBRATION_V2_LEGACY.plaMinProb, minOdds: CALIBRATION_V2_LEGACY.plaMinOdds, maxOdds: CALIBRATION_V2_LEGACY.plaMaxOdds, limit: 1 },
    QIN: { label: "連贏", minProb: 0.055, minOdds: 1, maxOdds: CALIBRATION_V2_LEGACY.qinMaxOdds, limit: 2 },
    QPL: { label: "位置Q", minProb: 0.14, minOdds: 1, maxOdds: CALIBRATION_V2_LEGACY.qplMaxOdds, limit: 1 },
  };

  const SHADOW_REASONS = {
    QUALIFIED: "點估及折扣後 EV、去水優勢均達標",
    SINGLE_MODEL: "只有 V9／臨場模型",
    MODEL_GAP: "雙核機率有分歧",
    PREP_RED: "條件切換紅燈",
    PREP_AMBER: "條件切換黃燈",
    QUOTE_AGE: "報價時間折扣",
    RESONANCE: "V10 與 V9.9.1 配對共振",
    INCOMPLETE_MODEL: "全場模型機率不足",
    NO_RESONANCE: "缺少配對共振",
    LOW_PROB: "機率低於彩池下限",
    DUAL_FLOOR: "未過雙核底線",
    ODDS_RANGE: "賠率超出範圍",
    LOW_COVERAGE: "決策盤覆蓋不足",
    NO_QUOTE: "缺少決策報價",
    STALE_QUOTE: "決策報價過期",
    INVALID_QUOTE: "報價無效或已暫停",
    MARKET_REUSE: "無獨立較早報價，不可復用決策盤",
    INCOMPLETE_REFERENCE: "較早參考盤不完整",
    DRIFT: "臨場急冷避險",
    LOW_EV: "EV 未達 5%",
    LOW_DEVIG: "去水優勢未達 3%",
    LOW_EV_BOUND: "折扣後 EV 未達 5%",
    LOW_DEVIG_BOUND: "折扣後去水優勢未達 3%",
    POOL_LIMIT: "超出本場彩池名額",
    NO_CANDIDATE: "本場沒有達標候選",
  };

  function completeReference(book) {
    return book.status === "complete" &&
      Object.values(book.selections).every((s) => finite(s.referenceQuote?.implied));
  }

  // Never normalise a surviving subset of model rows as if it were the field.
  // A wholly absent challenger permits V9-only scoring; a hole does not.
  function shadowModel(runners, field) {
    if (runners.length < 2) return null;
    const dual = runners.some((r) => finite(r.v10Shadow[field]));
    let mass9 = 0, mass10 = 0;
    for (const r of runners) {
      const p9 = r.v9[field];
      const p10 = r.v10Shadow[field];
      if (!finite(p9) || (dual && !finite(p10))) return null;
      mass9 += p9;
      if (dual) mass10 += p10;
    }
    if (mass9 <= 0 || (dual && mass10 <= 0)) return null;
    // Condition each WIN distribution on the active field before equal weighting.
    const rows = new Map();
    for (const r of runners) {
      const p9 = r.v9[field] / (field === "pWin" ? mass9 : 1);
      const p10 = dual ? r.v10Shadow[field] / (field === "pWin" ? mass10 : 1) : null;
      rows.set(r.horseNo, dual ? (p9 + p10) / 2 : p9);
    }
    return rows;
  }

  function shadowProbabilities(race) {
    const { runners, pools, placeSlots } = race;
    const raw = shadowModel(runners, "pWin");
    const place = shadowModel(runners, "pPlace");
    const winRef = completeReference(pools.WIN);
    const plaRef = completeReference(pools.PLA);
    // Model-only values are diagnostic previews, never a substitute market.
    const win = raw && winRef ? shrinkRaceWinProbs(raw,
      new Map(runners.map(({ horseNo: no }) => [no, pools.WIN.selections[no].referenceQuote])),
      CALIBRATION_V3.winModelShrinkAlpha) : raw;
    const gamma = CALIBRATION_V3.harvillePlaceGamma;
    // With two paid places, QPL is a top-two event under Stern weights.
    let stern = null;
    if (win && placeSlots === 2) {
      const weights = Array.from(win, ([no, p]) => [no, p ** gamma]);
      const sum = weights.reduce((s, [, p]) => s + p, 0);
      stern = new Map(weights.map(([no, p]) => [no, p / sum]));
    }
    return {
      WIN: (no) => win?.get(no) ?? null,
      PLA: (no) => place && plaRef
        ? shrinkBinaryProb(place.get(no), pools.PLA.selections[no].referenceQuote.implied, CALIBRATION_V3.plaModelShrinkAlpha)
        : place?.get(no) ?? null,
      QIN: (a, b) => win && computeHarvilleQinProb(win, a, b),
      QPL: (a, b) => win && (stern
        ? computeHarvilleQinProb(stern, a, b)
        : computeHarvilleQplProb(win, a, b, gamma)),
    };
  }

  function shadowConfidence(legs, field, quote, coverage, maxAge, marketReuse) {
    const dual = legs.every((r) => finite(r.v9[field]) && finite(r.v10Shadow[field]));
    const hModel = dual
      ? Math.min(0.20, Math.max(...legs.map((r) => Math.abs(r.v9[field] - r.v10Shadow[field]))))
      : 0.10;
    const age = quote?.ageSeconds ?? maxAge;
    const hQuote = 0.15 * Math.min(1, age / maxAge) + 0.15 * (1 - coverage);
    const hPrep = Math.max(...legs.map(({ readiness }) =>
      readiness === "red" ? 0.15 : readiness === "amber" || readiness === "yellow" ? 0.07 : 0));
    const confidenceScore = clamp(1 - hModel - hQuote - hPrep, 0, 1) * (marketReuse ? 0.85 : 1);
    const risks = [];
    if (!dual) risks.push("SINGLE_MODEL");
    else if (hModel) risks.push("MODEL_GAP");
    if (hPrep) risks.push(hPrep === 0.15 ? "PREP_RED" : "PREP_AMBER");
    if (quote && age > 0) risks.push("QUOTE_AGE");
    return { confidenceScore, hModel, hQuote, hPrep, risks };
  }

  function shadowRank(a, b) {
    return (b.evLowerBound ?? -Infinity) - (a.evLowerBound ?? -Infinity) ||
      b.confidenceScore - a.confidenceScore || b.pCal - a.pCal ||
      a.raceNo - b.raceNo || a.horses[0] - b.horses[0] || (a.horses[1] || 0) - (b.horses[1] || 0);
  }

  // Read the actual gate decisions before ranking: a clipped watchlist is
  // neither the population nor the denominator for a discount study.
  function researchGate(reject, hold, missingResonanceInput) {
    const blockers = [...reject, ...hold];
    const basic = ["NO_RESONANCE", "LOW_PROB", "DUAL_FLOOR", "ODDS_RANGE", "DRIFT"];
    const raw = ["LOW_EV", "LOW_DEVIG"];
    const bounds = ["LOW_EV_BOUND", "LOW_DEVIG_BOUND"];
    const unknown = blockers.filter(code => !Object.hasOwn(SHADOW_REASONS, code));
    const missing = missingResonanceInput ||
      blockers.some(code => !basic.includes(code) && !raw.includes(code) && !bounds.includes(code));
    const basicPass = !missing && !basic.some(code => blockers.includes(code));
    const rawPass = basicPass && !raw.some(code => blockers.includes(code));
    const [ev, devig] = bounds.map(code => blockers.includes(code));
    const block = !rawPass ? null : ev && devig ? "both" : ev ? "ev" : devig ? "devig" : null;
    const category = missing ? "missing" : !basicPass ? "basic" : !rawPass ? "raw" : block ? "blocked" : "passed";
    return { category, block, basicPass, rawPass, discountedPass: category === "passed",
      missingResonanceInput, unknown };
  }

  function shadowPool(race, pool, probability, runners, maxAge, research) {
    const book = race.pools[pool];
    const rule = SHADOW_POOLS[pool];
    const field = pool === "PLA" ? "pPlace" : "pWin";
    const pair = pool === "QIN" || pool === "QPL";
    const referenceComplete = completeReference(book);
    const calibrated = pair ? completeReference(race.pools.WIN) : referenceComplete;
    const items = [];
    const watchlist = [];
    const probabilities = {};
    const minEv = CALIBRATION_V3.minEv - 1e-12;
    const minDevigEdge = CALIBRATION_V3.minDevigEdge - 1e-12;
    for (const [key, selection] of Object.entries(book.selections)) {
      const horses = key.split("-").map(Number);
      const legs = horses.map((no) => runners.get(no));
      const { decisionQuote, referenceQuote, marketReuse, rejection } = selection;
      const odds = decisionQuote?.odds ?? null;
      const implied = decisionQuote?.implied ?? null;
      const pCal = probability(...horses);
      const resonant = pair && race.v10PairKeys.includes(key) && horses.every((no) => race.v991Pick.includes(no));
      const driftGuarded = horses.some((no) => race.driftHorseNos.includes(no));
      const { risks, ...confidence } = shadowConfidence(legs, field, decisionQuote, book.coverage, maxAge, marketReuse);
      if (research?.noDiscount) {
        confidence.confidenceScore = 1;
        confidence.hPrep = 0;
      }
      // Deterministic risk discount, not a statistical confidence interval.
      const pLow = finite(pCal) ? pCal * confidence.confidenceScore : null;
      const ev = finite(pCal) && odds !== null ? pCal * odds - 1 : null;
      const devigEdge = finite(pCal) && implied !== null ? pCal - implied : null;
      const evLowerBound = ev !== null ? pLow * odds - 1 : null;
      const devigLowerBound = devigEdge !== null ? pLow - implied : null;

      const reject = [];
      const hold = [];
      if (!finite(pCal)) reject.push("INCOMPLETE_MODEL");
      else if (pCal < rule.minProb) reject.push("LOW_PROB");
      if (pair && !resonant) reject.push("NO_RESONANCE");
      if (pool === "WIN" && finite(legs[0].v9.pWin) && finite(legs[0].v10Shadow.pWin) &&
          Math.min(legs[0].v9.pWin, legs[0].v10Shadow.pWin) < DEFAULT_OPTIONS.winDualFloor) reject.push("DUAL_FLOOR");
      if (odds !== null && (odds < rule.minOdds || odds > rule.maxOdds)) reject.push("ODDS_RANGE");
      if (!decisionQuote) hold.push(rejection?.reason === "stale" ? "STALE_QUOTE" : rejection ? "INVALID_QUOTE" : "NO_QUOTE");
      if (book.status !== "complete") hold.push("LOW_COVERAGE");
      if (marketReuse) hold.push("MARKET_REUSE");
      if (!referenceComplete || !calibrated) hold.push("INCOMPLETE_REFERENCE");
      if (driftGuarded) hold.push("DRIFT");
      if (ev !== null && ev < minEv) reject.push("LOW_EV");
      if (devigEdge !== null && devigEdge < minDevigEdge) reject.push("LOW_DEVIG");
      if (evLowerBound !== null && evLowerBound < minEv) hold.push("LOW_EV_BOUND");
      if (devigLowerBound !== null && devigLowerBound < minDevigEdge) hold.push("LOW_DEVIG_BOUND");

      const reasonCodes = [...reject, ...hold];
      if (finite(pCal)) reasonCodes.push(...risks);
      if (resonant) reasonCodes.push("RESONANCE");
      // Retain every legal selection, not just those surviving the betting gates.
      probabilities[key] = {
        pCal, pLow, implied, odds, calibrated: calibrated && finite(pCal), reasonCodes,
        confidenceScore: finite(pCal) ? confidence.confidenceScore : null,
      };
      if (research) {
        const gate = researchGate(reject, hold, pair && research.missingResonanceInput);
        research.rows.push({
          id: `R${race.raceNo}-${pool}-${key}`, raceNo: race.raceNo, decisionAt: race.decisionAt,
          pool, selectionKey: key, horses, ...probabilities[key], ...gate,
          ev, devigEdge, evLowerBound, devigLowerBound, ageSeconds: decisionQuote?.ageSeconds ?? null,
          hModel: finite(pCal) ? confidence.hModel : null, hQuote: confidence.hQuote, hPrep: confidence.hPrep,
          stakeHkd: 0, shadowOnly: true, enabled: false,
        });
        if (gate.unknown.length) throw new Error(`Unclassified shadow gate: ${gate.unknown.join(",")}`);
      }
      if (reject.length) continue;
      const row = {
        id: `R${race.raceNo}-${pool}-${key}`, raceNo: race.raceNo, decisionAt: race.decisionAt,
        pool, poolLabel: rule.label, horses, selectionText: `#${key} ${legs.map((r) => r.name).join(" × ")}`,
        shadowOnly: true, enabled: false, stakeHkd: 0, simulatedStakeHkd: 0,
        pModel: pCal, pCal, pLow, ...confidence, odds, implied, ev, devigEdge, evLowerBound, devigLowerBound,
        decisionQuote, referenceQuote, marketReuse, coverage: book.coverage, calibrated,
        resonant, driftGuarded, reasonCodes, isWatchlist: hold.length > 0,
        pendingOddsVerify: !referenceComplete || !calibrated,
      };
      (row.isWatchlist ? watchlist : items).push(row);
    }
    for (const list of [items, watchlist]) {
      list.sort(shadowRank);
      for (const row of list.splice(rule.limit)) row.reasonCodes.push("POOL_LIMIT");
      for (const row of list) {
        if (!row.isWatchlist) row.reasonCodes.unshift("QUALIFIED");
        row.reasons = row.reasonCodes.map((code) => SHADOW_REASONS[code]);
        row.reasons.push("影子研究，正式金額 $0；下界僅為風險折扣，並非統計信賴區間");
      }
    }
    const reasonCounts = {};
    for (const { reasonCodes } of Object.values(probabilities)) {
      for (const code of reasonCodes) reasonCounts[code] = (reasonCounts[code] || 0) + 1;
    }
    const { status, expected, quoted, coverage } = book;
    return {
      items, watchlist, probabilities,
      summary: { status, expected, quoted, coverage, referenceComplete, reasonCounts,
        itemCount: items.length, watchlistCount: watchlist.length },
    };
  }

  // Only normalized fields may reach shadow diagnostics. No cal-v2 fallback.
  function buildMeetingAdviceShadow(input = {}, opts = {}) {
    return buildShadow(input, opts);
  }

  function buildShadowResearch(input, { noDiscount = false } = {}) {
    const research = { rows: [], noDiscount };
    const plan = buildShadow(input, {}, research);
    return { ...plan, researchRows: research.rows, researchArm: noDiscount ? "B" : "A" };
  }

  function buildShadow(input, opts, research) {
    const { date, venue, maxQuoteAgeSeconds, races } = normalizeAdviceInput(input, opts);
    const items = [];
    const watchlist = [];
    const raceSummaries = races.map((race) => {
      const { raceNo, decisionAt, diagnostics, activeHorseNos, scratchedHorseNos, placeSlots } = race;
      const runners = new Map(race.runners.map((r) => [r.horseNo, r]));
      if (research) {
        const at = adviceInstant(decisionAt);
        const pairs = adviceRaceAt(input.v10Shadow, raceNo, at)?.quinellaPairs;
        const pick = adviceRaceAt(input.v991, raceNo, at)?.pick;
        research.missingResonanceInput = !pairs || !Object.keys(pairs).length ||
          !Array.isArray(pick) || pick.length < 2;
      }
      const evaluate = shadowProbabilities(race);
      const pools = {};
      const probabilities = {};
      const reasonCounts = {};
      let itemCount = 0;
      let watchlistCount = 0;
      for (const pool of Object.keys(SHADOW_POOLS)) {
        const result = shadowPool(race, pool, evaluate[pool], runners, maxQuoteAgeSeconds, research);
        pools[pool] = result.summary;
        probabilities[pool] = result.probabilities;
        for (const [code, count] of Object.entries(result.summary.reasonCounts)) {
          reasonCounts[code] = (reasonCounts[code] || 0) + count;
        }
        items.push(...result.items);
        watchlist.push(...result.watchlist);
        itemCount += result.items.length;
        watchlistCount += result.watchlist.length;
      }
      const reasonCodes = Object.keys(reasonCounts);
      if (!itemCount) reasonCodes.unshift("NO_CANDIDATE");
      const skipReasons = ["NO_CANDIDATE", "INCOMPLETE_MODEL", "LOW_COVERAGE", "MARKET_REUSE",
        "INCOMPLETE_REFERENCE", "DRIFT", "LOW_EV_BOUND", "LOW_DEVIG_BOUND"];
      return {
        raceNo, decisionAt, diagnostics: { ...diagnostics, reasonCounts }, pools, probabilities,
        activeHorseNos, scratchedHorseNos, placeSlots,
        itemCount, watchlistCount, reasonCodes, status: itemCount ? "bet" : "skip",
        skipReason: itemCount ? null : skipReasons.filter((code) => reasonCodes.includes(code))
          .map((code) => SHADOW_REASONS[code]).join("；"),
      };
    });
    const betRaceCount = raceSummaries.filter((r) => r.itemCount > 0).length;
    return {
      schemaVersion: SHADOW_SCHEMA,
      shadowOnly: true,
      strategyVersion: CALIBRATION_V3.version,
      calibration: CALIBRATION_V3,
      date, venue, maxQuoteAgeSeconds, raceSummaries,
      items: items.sort(shadowRank), watchlist: watchlist.sort(shadowRank), steamHighlights: [],
      totalStakedHkd: 0, simulatedStakeHkd: 0,
      betRaceCount, skipRaceCount: raceSummaries.length - betRaceCount,
    };
  }

  function isShadowItem(item) {
    return item?.shadowOnly === true || item?.strategyVersion === CALIBRATION_V3.version
      || item?.simulatedStakeHkd !== undefined;
  }

  // Fail closed even if a caller copied only the simulated rows into a new plan.
  function isShadowPlan(plan) {
    return isShadowItem(plan) || plan?.schemaVersion === SHADOW_SCHEMA
      || plan?.calibration?.version === CALIBRATION_V3.version
      || plan?.items?.some(isShadowItem) || plan?.watchlist?.some(isShadowItem);
  }

  function parsePostraceMap(postrace) {
    const map = new Map();
    if (!Array.isArray(postrace?.races)) return map;
    for (const r of postrace.races) {
      const rno = Number(r.raceNo);
      const status = r.resultSnapshot?.status || "";
      const isFinal = status === "final";
      const divs = { WIN: {}, PLA: {}, QIN: {}, QPL: {} };
      for (const d of (r.dividendRows || [])) {
        if (!d.settlementReady || d.status !== "paid" || !divs[d.pool]) continue;
        const base = Number(d.baseStakeCents) > 0 ? Number(d.baseStakeCents) : 1000;
        const mult = Number(d.dividendCents) / base;
        if (Number.isFinite(mult) && mult > 0) {
          divs[d.pool][String(d.combination)] = mult;
        }
      }
      const withdrawals = new Set((r.resultSnapshot?.withdrawals || []).map((w) => Number(w.horseNo ?? w)));
      map.set(rno, { raceNo: rno, isFinal, divs, withdrawals });
    }
    return map;
  }

  /**
   * 建構全站統一「雙核收縮校準＋穩健 ~3x 正 EV 閘門＋觀察候補分流」建議計劃。
   * 預設採用 cal-v2.1-steady3x；顯式傳入 strategyVersion: "cal-v2" 時沿用凍結的 cal-v2-2026-12-26 供歷史審計回放。
   */
  function buildMeetingAdvicePlan(input = {}, userOpts = {}) {
    const { strategyVersion = "cal-v2.1" } = userOpts;
    const isLegacyV2 = strategyVersion === "cal-v2" || strategyVersion === CALIBRATION_V2_LEGACY.version;
    const isCurrentV21 = strategyVersion === "cal-v2.1" || strategyVersion === CALIBRATION_V2.version;
    const isV22 = strategyVersion === "cal-v2.2" || strategyVersion === CALIBRATION_V2_2.version;
    if (!isLegacyV2 && !isCurrentV21 && !isV22) {
      throw new RangeError("Official advice requires cal-v2.2, cal-v2.1 or cal-v2; use buildMeetingAdviceShadow for v3-shadow");
    }
    const activeCal = isLegacyV2 ? CALIBRATION_V2_LEGACY : (isV22 ? CALIBRATION_V2_2 : CALIBRATION_V2);
    const floors = optionsForCalibration(activeCal);
    const opts = { ...floors, ...userOpts };
    if (!isLegacyV2) {
      for (const key of ["winMinEv", "plaMinEv", "qinMinEvEdge", "qplMinEvEdge",
        "winMinDevigEdge", "plaMinDevigEdge", "qinMinDevigEdge", "qplMinDevigEdge"]) {
        if (!finite(opts[key]) || opts[key] < floors[key]) opts[key] = floors[key];
      }
    }
    const v22Validated = isV22 ? validatePayoutModel(userOpts.payoutModel ?? input.payoutModel ?? null) : null;
    const v22Cutoffs = isV22 ? (userOpts.cutoffs || v22Validated?.model?.cutoffs || CALIBRATION_V2_2.defaultCutoffs) : null;
    const v22UseConfDiscount = userOpts.useConfidenceDiscount !== false;
    const meeting = input.meeting || null;
    const races = Array.isArray(meeting?.races) ? meeting.races : [];
    const v9Reg = input.v9 || null;
    const v10Reg = input.v10Shadow || null;
    const v991Reg = input.v991 || null;
    const decision = isLegacyV2 ? undefined : officialDecision(input);
    const liveAdjust = input.liveAdjust || null;
    const conditionPrep = input.conditionPrep || null;

    function attachPrep(item, rno) {
      const prepRace = conditionPrep?.races?.[String(rno)]?.runners || {};
      const matched = [];
      for (const h of item.horses || []) {
        const p = prepRace[String(h)];
        if (p && p.hasSwitch) matched.push({ horseNo: h, ...p });
      }
      if (!matched.length) {
        item.prepAlert = null;
        return item;
      }
      const rank = { red: 3, amber: 2, green: 1, none: 0 };
      matched.sort((a, b) => (rank[b.readiness] || 0) - (rank[a.readiness] || 0));
      const worst = matched[0];
      const swLabels = [];
      for (const m of matched) {
        for (const s of (m.switches || [])) {
          if (s.label && !swLabels.includes(s.label)) swLabels.push(s.label);
        }
      }
      item.prepAlert = {
        readiness: worst.readiness,
        readinessLabel: worst.readinessLabel,
        switches: swLabels.slice(0, 3),
        summary: worst.summary,
        trialCount60d: worst.trial?.count60d ?? 0,
        gallops21d: worst.trackwork?.gallops21d ?? 0,
      };
      if (worst.readiness === "red") {
        item.tier = Math.min(item.tier || 1.0, 1.0);
        item.reasons.push("🔴 條件切換欠對應操試（鎖 1u）");
      } else if (worst.readiness === "amber") {
        item.reasons.push(`🟡 切換局部驗證（${swLabels.slice(0, 2).join("／")}）`);
      } else if (worst.readiness === "green") {
        item.reasons.push(`🟢 切換操試充足（${swLabels.slice(0, 2).join("／")}）`);
      }
      return item;
    }

    const items = [];
    const watchlist = [];
    const raceSummaries = [];
    const steamHighlights = [];
    const unfilledRaceBestFill = new Map();
    const fillObservation = {
      tier: 0, adviceTier: "fill", isPlayableFill: false, isWatchlist: true,
      enabled: false, stakeHkd: 0, pendingOddsVerify: false,
    };

    for (const race of races) {
      const rno = Number(race.no ?? race.raceNo);
      const entries = Array.isArray(race.entries) ? race.entries : [];
      const liveCtx = resolveLiveRaceAdjust(liveAdjust, rno);
      const liveRace = liveCtx.runnersMap;
      const { context, flowRunners, flowQin, flowQpl, quoteFreshness } = raceMarketAt(input, rno, decision);
      const v9Probs = raceProbMap(v9Reg, rno) || {};
      const v10Probs = raceProbMap(v10Reg, rno) || {};
      const hasV10 = Object.keys(v10Probs).length > 0;
      const v9Top1 = top1HorseNo(v9Reg, rno);
      const v10Top1 = top1HorseNo(v10Reg, rno);

      const activeEntries = entries.filter((e) => isActiveRaceEntry(e, liveCtx));
      const placeSlots = activeEntries.length >= 7 ? 3 : 2;
      const winMkt = buildPoolMarketMap(context, rno, "WIN", 1, { allowFloor1x: false });
      const plaMkt = buildPoolMarketMap(context, rno, "PLA", placeSlots, { allowFloor1x: !isLegacyV2 });
      const entryByNo = new Map(activeEntries.map((e) => [runnerNoOf(e), e]));
      const v22Timeline = isV22
        ? buildV22SnapshotTimeline(input, rno, {
          activeCount: activeEntries.length,
          decisionAt: decision,
          maxQuoteAgeSeconds: CALIBRATION_V2_2.maxQuoteAgeSeconds,
        })
        : null;

      function evalV22Quote(pool, selKey, rawOdds, pCal, implied) {
        const latestInfo = v22Timeline.latestByPool[pool]?.get(selKey) || null;
        const series = v22Timeline.seriesByPool[pool]?.get(selKey) || [];
        const refNs = latestInfo?.atNs ?? v22Timeline.cutoffNs;
        const minutesToOff = v22Timeline.eventNs !== null && refNs !== null
          ? Number(v22Timeline.eventNs - refNs) / 60e9
          : v22Timeline.minutesToOff;
        const flowInfo = resolveFlowRegime({
          pool,
          selectionKey: selKey,
          raceNo: rno,
          currentOdds: rawOdds,
          snapshots: series,
          refAt: refNs,
          cutoffs: v22Cutoffs,
        });
        const payout = estimateFinalPayout({
          pool,
          odds: rawOdds,
          minutesToOff,
          flowRegime: flowInfo.flowRegime,
          payoutModel: v22Validated.model,
          cutoffs: v22Cutoffs,
        });
        const drift = adjustProbForDrift({
          pCal,
          implied,
          pool,
          flowRegime: payout.flowRegime,
          payoutModel: v22Validated.model,
          modelMode: payout.modelMode,
        });
        const sizing = computeV22Sizing({
          adjustedOdds: payout.adjustedOdds,
          relVar: payout.relVar,
          coverage: v22Timeline.coverageByPool[pool],
          ageSeconds: latestInfo?.ageSeconds ?? null,
          maxQuoteAgeSeconds: CALIBRATION_V2_2.maxQuoteAgeSeconds,
          fallbackUsed: payout.fallbackUsed,
          useConfidenceDiscount: v22UseConfDiscount,
        });
        const evalP = drift.pAdj;
        const evalOdds = payout.adjustedOdds;
        const evAdj = evalP * evalOdds - 1;
        const devigEdge = evalP - implied;
        const breakEvenProb = 1 / evalOdds;
        const probCushion = evalP - breakEvenProb;
        const v22Audit = {
          rawOdds,
          adjustedOdds: evalOdds,
          pCalBeforeDrift: pCal,
          pAdj: evalP,
          haircut: payout.haircut,
          relVar: payout.relVar,
          timeBucket: payout.timeBucket,
          oddsBand: payout.oddsBand,
          flowRegime: payout.flowRegime,
          logRatio: flowInfo.logRatio,
          prevOdds: flowInfo.prevOdds,
          cellKey: payout.cellKey,
          fallbackUsed: payout.fallbackUsed,
          modelMode: payout.modelMode,
          lambdaDrift: drift.lambdaDrift,
          kappaOdds: sizing.kappaOdds,
          confFactor: sizing.confFactor,
          v22SizingMultiplier: sizing.v22SizingMultiplier,
          coverage: sizing.coverage,
          ageSeconds: latestInfo?.ageSeconds ?? null,
        };
        return {
          evalP,
          evalOdds,
          evAdj,
          devigEdge,
          breakEvenProb,
          probCushion,
          v22Extra: {
            strategyVersion: "cal-v2.2",
            rawOdds,
            pCalBeforeDrift: pCal,
            v22SizingMultiplier: sizing.v22SizingMultiplier,
            v22Audit,
          },
        };
      }

      // 建立全場雙核共識勝率與收縮校準勝率（場內歸一化）
      const rawWinMap = new Map();
      const v9WinMap = new Map();
      const v10WinMap = new Map();
      for (const entry of activeEntries) {
        const no = runnerNoOf(entry);
        const live = liveRace[String(no)] || null;
        const p9Raw = finite(live?.pWin) ? live.pWin : Number(v9Probs[String(no)]?.pWin);
        const p10Raw = hasV10 ? Number(v10Probs[String(no)]?.pWin) : NaN;
        if (!finite(p9Raw)) continue;
        if (hasV10 && !finite(p10Raw)) continue;
        const pCons = hasV10 ? (p9Raw + p10Raw) / 2 : p9Raw;
        rawWinMap.set(no, pCons);
        v9WinMap.set(no, p9Raw);
        if (hasV10) v10WinMap.set(no, p10Raw);
      }
      const calWinMap = shrinkRaceWinProbs(rawWinMap, winMkt, opts.winModelShrinkAlpha);

      const raceItems = [];
      const raceWatch = [];
      const raceFillCands = [];

      // 1. 獨贏 WIN：雙核收縮校準 + Chapman 濾網 + 雙重正 EV 硬閘門（絕無負 EV 滲漏）
      const winCandidates = [];
      for (const entry of activeEntries) {
        const no = runnerNoOf(entry);
        const pCons = rawWinMap.get(no);
        const pCal = calWinMap.get(no);
        const p9Raw = v9WinMap.get(no);
        const p10Raw = v10WinMap.get(no);
        if (!finite(pCons) || !finite(pCal)) continue;

        const flow = flowRunners[String(no)] || null;
        if (flow?.signal === "steam" && pCal >= 0.06) {
          steamHighlights.push({
            raceNo: rno,
            horseNo: no,
            selectionText: `#${no} ${runnerNameOf(entry)}`,
            pModel: pCal,
            odds: winMkt.get(no)?.odds ?? null,
            badgeText: flow.badgeText || "熱捧",
          });
        }

        if (pCal < opts.winMinProb) continue;
        if (hasV10 && Math.min(p9Raw, p10Raw) < opts.winDualFloor) continue;

        const mkt = winMkt.get(no);
        if (!mkt || !finite(mkt.odds) || !finite(mkt.implied)) continue;
        const rawOdds = mkt.odds;
        if (rawOdds <= 1.0 || rawOdds >= MAX_VALID_ODDS || rawOdds < opts.winMinOdds || rawOdds > opts.winMaxOdds) continue;

        let evalP = pCal;
        let evalOdds = rawOdds;
        let devigEdge = pCal - mkt.implied;
        let ev = pCal * rawOdds - 1;
        let breakEvenProb = 1 / rawOdds;
        let probCushion = pCal - breakEvenProb;
        let v22Extra = null;
        if (isV22) {
          const v22 = evalV22Quote("WIN", String(no), rawOdds, pCal, mkt.implied);
          evalP = v22.evalP;
          evalOdds = v22.evalOdds;
          devigEdge = v22.devigEdge;
          ev = v22.evAdj;
          breakEvenProb = v22.breakEvenProb;
          probCushion = v22.probCushion;
          v22Extra = v22.v22Extra;
        }
        if (evalP < opts.winMinProb) continue;

        if (ev < opts.winMinEv || devigEdge < opts.winMinDevigEdge) {
          if (!isLegacyV2 && flow?.signal !== "drift" && devigEdge >= opts.fillMinDevigEdge && ev >= opts.fillMinEv) {
            raceFillCands.push({
              id: `R${rno}-WIN-${no}`,
              raceNo: rno,
              pool: "WIN",
              poolLabel: "獨贏",
              horses: [no],
              selectionText: `#${no} ${runnerNameOf(entry)}`,
              pModel: evalP,
              pRaw: pCons,
              pV9: p9Raw,
              pV10: hasV10 ? p10Raw : null,
              odds: evalOdds,
              implied: mkt.implied,
              breakEvenProb,
              probCushion,
              devigEdge,
              ev,
              edge: ev,
              ...(v22Extra || {}),
              ...fillObservation,
              flowSignal: flow?.signal || null,
              dualConsensus: hasV10,
              reasons: [
                "補位觀察（$0，不屬正式注項）",
                `校準勝率 ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}%`,
                `真實 EV ${formatSignedPct(ev)} · 去水 ${formatSignedPct(devigEdge)}`,
              ],
            });
          }
          continue;
        }
        const bothTop1 = hasV10 ? (v9Top1 === no && v10Top1 === no) : (v9Top1 === no);
        const reasons = isLegacyV2
          ? [
            `校準勝率 ${(evalP * 100).toFixed(1)}%（雙核 ${(pCons * 100).toFixed(1)}% · α=${opts.winModelShrinkAlpha.toFixed(2)}）`,
            `真實 EV +${(ev * 100).toFixed(1)}% · 去水 +${(devigEdge * 100).toFixed(1)}%`,
          ]
          : [
            `校準勝率 ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}%（安全邊際 +${(probCushion * 100).toFixed(1)}%）`,
            `真實 EV +${(ev * 100).toFixed(1)}% · 去水 +${(devigEdge * 100).toFixed(1)}%`,
          ];
        if (bothTop1) reasons.push("雙核同首選");
        if (flow?.signal === "steam") reasons.push("熱捧共振");

        // 臨場急冷避險（不逆市對撞資金外流馬）：降級為 $0 觀察候補
        if (opts.guardDrift && flow?.signal === "drift") {
          reasons.push("⚠️ 賠率急冷避險（轉觀察 $0）");
          raceWatch.push(attachPrep({
            id: `R${rno}-WIN-${no}`,
            raceNo: rno,
            pool: "WIN",
            poolLabel: "獨贏",
            horses: [no],
            selectionText: `#${no} ${runnerNameOf(entry)}`,
            pModel: evalP,
            pRaw: pCons,
            pV9: p9Raw,
            pV10: hasV10 ? p10Raw : null,
            odds: evalOdds,
            implied: mkt.implied,
            ...(v22Extra ? { breakEvenProb, probCushion, ...v22Extra } : {}),
            devigEdge,
            ev,
            edge: ev,
            tier: 0,
            flowSignal: "drift",
            driftGuarded: true,
            dualConsensus: hasV10,
            reasons,
            isWatchlist: true,
            pendingOddsVerify: false,
          }, rno));
          continue;
        }
        if (flow?.signal === "drift") reasons.push("賠率走冷警示");

        let tier = 1.0;
        if (flow?.signal !== "drift" && (ev >= 0.20 || (bothTop1 && ev >= 0.10))) {
          tier = 2.0;
        } else if (flow?.signal !== "drift" && ev >= 0.12) {
          tier = 1.5;
        }

        winCandidates.push({
          id: `R${rno}-WIN-${no}`,
          raceNo: rno,
          pool: "WIN",
          poolLabel: "獨贏",
          horses: [no],
          selectionText: `#${no} ${runnerNameOf(entry)}`,
          pModel: evalP,
          pRaw: pCons,
          pV9: p9Raw,
          pV10: hasV10 ? p10Raw : null,
          odds: evalOdds,
          implied: mkt.implied,
          ...(isLegacyV2 ? {} : { breakEvenProb, probCushion, adviceTier: "core", isPlayableFill: false }),
          ...(v22Extra || {}),
          devigEdge,
          ev,
          edge: ev, // 統一以真實彩池 EV 為主要排序與顯示口徑
          tier,
          flowSignal: flow?.signal || null,
          dualConsensus: hasV10,
          reasons,
          isWatchlist: false,
          pendingOddsVerify: false,
        });
      }
      winCandidates.sort((a, b) => b.ev - a.ev);
      raceItems.push(...winCandidates.slice(0, 2).map((it) => attachPrep(it, rno)));

      // 2. 位置 PLA：對數勝算市場收縮 + 雙重正 EV 硬閘門 + 臨場急冷避險
      const plaCandidates = [];
      for (const entry of activeEntries) {
        const no = runnerNoOf(entry);
        const live = liveRace[String(no)] || null;
        const p9Pla = finite(live?.pPlace) ? live.pPlace : Number(v9Probs[String(no)]?.pPlace);
        const p10Pla = hasV10 ? Number(v10Probs[String(no)]?.pPlace) : NaN;
        if (!finite(p9Pla)) continue;
        const pPlaRaw = hasV10 && finite(p10Pla) ? (p9Pla + p10Pla) / 2 : p9Pla;

        const mkt = plaMkt.get(no);
        if (!mkt || !finite(mkt.odds) || !finite(mkt.implied)) continue;
        const rawOdds = mkt.odds;
        // 合法 1.0x 下限報價已納入上方 plaMkt 去水分母，候選下注層仍嚴格禁止 <=1.0x 與 >=999 出擊
        if (rawOdds <= 1.0 || rawOdds >= MAX_VALID_ODDS || rawOdds < opts.plaMinOdds || rawOdds > opts.plaMaxOdds) continue;

        const pPlaCal = shrinkBinaryProb(pPlaRaw, mkt.implied, opts.plaModelShrinkAlpha);
        if (pPlaCal < opts.plaMinProb) continue;

        let evalP = pPlaCal;
        let evalOdds = rawOdds;
        let devigEdge = pPlaCal - mkt.implied;
        let ev = pPlaCal * rawOdds - 1;
        let breakEvenProb = 1 / rawOdds;
        let probCushion = pPlaCal - breakEvenProb;
        let v22Extra = null;
        if (isV22) {
          const v22 = evalV22Quote("PLA", String(no), rawOdds, pPlaCal, mkt.implied);
          evalP = v22.evalP;
          evalOdds = v22.evalOdds;
          devigEdge = v22.devigEdge;
          ev = v22.evAdj;
          breakEvenProb = v22.breakEvenProb;
          probCushion = v22.probCushion;
          v22Extra = v22.v22Extra;
        }
        if (evalP < opts.plaMinProb) continue;

        const flow = flowRunners[String(no)] || null;
        if (ev < opts.plaMinEv || devigEdge < opts.plaMinDevigEdge) {
          if (!isLegacyV2 && flow?.signal !== "drift" && devigEdge >= opts.fillMinDevigEdge && ev >= opts.fillMinEv) {
            raceFillCands.push({
              id: `R${rno}-PLA-${no}`,
              raceNo: rno,
              pool: "PLA",
              poolLabel: "位置",
              horses: [no],
              selectionText: `#${no} ${runnerNameOf(entry)}`,
              pModel: evalP,
              pRaw: pPlaRaw,
              pV9: p9Pla,
              pV10: hasV10 && finite(p10Pla) ? p10Pla : null,
              odds: evalOdds,
              implied: mkt.implied,
              breakEvenProb,
              probCushion,
              devigEdge,
              ev,
              edge: ev,
              ...(v22Extra || {}),
              ...fillObservation,
              flowSignal: flow?.signal || null,
              dualConsensus: hasV10 && finite(p10Pla),
              reasons: [
                "補位觀察（$0，不屬正式注項）",
                `校準位置 ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}%`,
                `真實 EV ${formatSignedPct(ev)} · 去水 ${formatSignedPct(devigEdge)}`,
              ],
            });
          }
          continue;
        }
        const reasons = isLegacyV2
          ? [
            `校準位置 ${(evalP * 100).toFixed(1)}%（原始 ${(pPlaRaw * 100).toFixed(1)}%）`,
            `真實 EV +${(ev * 100).toFixed(1)}% · 去水 +${(devigEdge * 100).toFixed(1)}%`,
          ]
          : [
            `校準位置 ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}%（安全邊際 +${(probCushion * 100).toFixed(1)}%）`,
            `真實 EV +${(ev * 100).toFixed(1)}% · 去水 +${(devigEdge * 100).toFixed(1)}%`,
          ];
        if (flow?.signal === "steam") reasons.push("熱捧共振");

        if (opts.guardDrift && flow?.signal === "drift") {
          reasons.push("⚠️ 賠率急冷避險（轉觀察 $0）");
          raceWatch.push(attachPrep({
            id: `R${rno}-PLA-${no}`,
            raceNo: rno,
            pool: "PLA",
            poolLabel: "位置",
            horses: [no],
            selectionText: `#${no} ${runnerNameOf(entry)}`,
            pModel: evalP,
            pRaw: pPlaRaw,
            pV9: p9Pla,
            pV10: hasV10 && finite(p10Pla) ? p10Pla : null,
            odds: evalOdds,
            implied: mkt.implied,
            ...(v22Extra ? { breakEvenProb, probCushion, ...v22Extra } : {}),
            devigEdge,
            ev,
            edge: ev,
            tier: 0,
            flowSignal: "drift",
            driftGuarded: true,
            dualConsensus: hasV10 && finite(p10Pla),
            reasons,
            isWatchlist: true,
            pendingOddsVerify: false,
          }, rno));
          continue;
        }
        if (flow?.signal === "drift") reasons.push("賠率走冷警示");

        plaCandidates.push({
          id: `R${rno}-PLA-${no}`,
          raceNo: rno,
          pool: "PLA",
          poolLabel: "位置",
          horses: [no],
          selectionText: `#${no} ${runnerNameOf(entry)}`,
          pModel: evalP,
          pRaw: pPlaRaw,
          pV9: p9Pla,
          pV10: hasV10 && finite(p10Pla) ? p10Pla : null,
          odds: evalOdds,
          implied: mkt.implied,
          ...(isLegacyV2 ? {} : { breakEvenProb, probCushion, adviceTier: "core", isPlayableFill: false }),
          ...(v22Extra || {}),
          devigEdge,
          ev,
          edge: ev,
          tier: flow?.signal !== "drift" && ev >= 0.12 ? 1.5 : 1.0,
          flowSignal: flow?.signal || null,
          dualConsensus: hasV10 && finite(p10Pla),
          reasons,
          isWatchlist: false,
          pendingOddsVerify: false,
        });
      }
      plaCandidates.sort((a, b) => b.ev - a.ev);
      if (plaCandidates.length) raceItems.push(attachPrep(plaCandidates[0], rno));

      // 3. 連贏 QIN & 位置 Q QPL：V10.1 × V9.9.1 共振 + 四池統一收縮 Harville 精算 + 直讀官方 combo-a-b 賠率
      const probSrc = v10Reg || v9Reg;
      const pr = probSrc?.races?.find((r) => Number(r.raceNo) === rno);
      const qinObj = pr?.quinellaPairs || null;
      const v991Race = v991Reg?.races?.find((r) => Number(r.raceNo) === rno);
      const v991Picks = new Set((v991Race?.pick || []).map(Number));
      const qinMkt = buildPairMarketMap(context, rno, "QIN", flowQin, placeSlots);
      const qplMkt = buildPairMarketMap(context, rno, "QPL", flowQpl, placeSlots);

      if (qinObj && typeof qinObj === "object") {
        const qinBetCands = [];
        const qinWatchCands = [];
        const qplBetCands = [];
        const qplWatchCands = [];

        for (const [key, pVal] of Object.entries(qinObj)) {
          const pQinRaw = Number(pVal);
          if (!finite(pQinRaw) || pQinRaw <= 0) continue;
          const parts = key.split(/[-,]/).map(Number).filter(Number.isInteger);
          if (parts.length !== 2) continue;
          const [a, b] = parts[0] < parts[1] ? parts : [parts[1], parts[0]];
          if (!entryByNo.has(a) || !entryByNo.has(b)) continue;
          const resonant = v991Picks.has(a) && v991Picks.has(b);
          if (!resonant) continue;

          const pairKey = `${a}-${b}`;
          const qinEntry = qinMkt.get(pairKey) || null;
          const qinOdds = qinEntry && finite(qinEntry.odds) && qinEntry.odds > 1 ? qinEntry.odds : null;
          const qplEntry = qplMkt.get(pairKey) || null;
          const qplOdds = qplEntry && finite(qplEntry.odds) && qplEntry.odds > 1 ? qplEntry.odds : null;
          const nameA = runnerNameOf(entryByNo.get(a));
          const nameB = runnerNameOf(entryByNo.get(b));
          const selText = `#${a}-${b} ${nameA} × ${nameB}`;

          // 連贏強制以已收縮 calWinMap 計算 Harville 機率（修正繞過 α=0.40 漏洞）
          const pQinCal = calWinMap.size >= 2
            ? computeHarvilleQinProb(calWinMap, a, b)
            : pQinRaw;

          if (pQinCal >= opts.qinMinProb) {
            if (qinOdds !== null) {
              let evalP = pQinCal;
              let evalOdds = qinOdds;
              let ev = pQinCal * qinOdds - 1;
              let devigEdge = pQinCal - qinEntry.implied;
              let breakEvenProb = 1 / qinOdds;
              let probCushion = pQinCal - breakEvenProb;
              let v22Extra = null;
              if (isV22) {
                const v22 = evalV22Quote("QIN", pairKey, qinOdds, pQinCal, qinEntry.implied);
                evalP = v22.evalP;
                evalOdds = v22.evalOdds;
                ev = v22.evAdj;
                devigEdge = v22.devigEdge;
                breakEvenProb = v22.breakEvenProb;
                probCushion = v22.probCushion;
                v22Extra = v22.v22Extra;
              }
              const passDevig = !qinEntry.hasFullMarket || devigEdge >= opts.qinMinDevigEdge;
              if (evalP >= opts.qinMinProb && qinOdds > 1.0 && qinOdds < MAX_VALID_ODDS && qinOdds >= (opts.qinMinOdds ?? 1.0) && qinOdds <= opts.qinMaxOdds && ev >= opts.qinMinEvEdge && passDevig) {
                qinBetCands.push({
                  id: `R${rno}-QIN-${a}-${b}`,
                  raceNo: rno,
                  pool: "QIN",
                  poolLabel: "連贏",
                  horses: [a, b],
                  selectionText: selText,
                  pModel: evalP,
                  pRaw: pQinRaw,
                  pV9: null,
                  pV10: pQinRaw,
                  odds: evalOdds,
                  implied: qinEntry.implied,
                  ...(isLegacyV2 ? {} : { breakEvenProb, probCushion, adviceTier: "core", isPlayableFill: false, hasFullMarket: qinEntry.hasFullMarket }),
                  ...(v22Extra || {}),
                  devigEdge,
                  ev,
                  edge: ev,
                  tier: ev >= 0.15 ? 1.5 : 1.0,
                  flowSignal: null,
                  dualConsensus: true,
                  resonant: true,
                  reasons: isLegacyV2
                    ? [
                      "V10×V9.9.1 ★共振",
                      `校準連贏 ${(evalP * 100).toFixed(1)}%（原始 ${(pQinRaw * 100).toFixed(1)}%）`,
                      `真實 EV +${(ev * 100).toFixed(1)}%`,
                    ]
                    : [
                      "V10×V9.9.1 ★共振",
                      `校準連贏 ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}%`,
                      `真實 EV +${(ev * 100).toFixed(1)}%`,
                    ],
                  isWatchlist: false,
                  pendingOddsVerify: false,
                });
              } else if (!isLegacyV2 && evalP >= opts.qinMinProb && qinOdds > opts.qinMaxOdds && ev >= opts.qinMinEvEdge && passDevig) {
                qinWatchCands.push({
                  id: `R${rno}-QIN-${a}-${b}`,
                  raceNo: rno,
                  pool: "QIN",
                  poolLabel: "連贏",
                  horses: [a, b],
                  selectionText: selText,
                  pModel: evalP,
                  pRaw: pQinRaw,
                  odds: evalOdds,
                  implied: qinEntry.implied,
                  breakEvenProb,
                  probCushion,
                  ...(v22Extra || {}),
                  devigEdge,
                  ev,
                  edge: ev,
                  tier: 0,
                  resonant: true,
                  oddsCapped: true,
                  reasons: [
                    "V10×V9.9.1 ★共振",
                    `🎯 連贏 >${opts.qinMaxOdds}x 不追高（改看同組位置Q／觀察 $0）`,
                    `校準 ${(evalP * 100).toFixed(1)}% · ${qinOdds.toFixed(1)}x · EV +${(ev * 100).toFixed(1)}%`,
                  ],
                  isWatchlist: true,
                  pendingOddsVerify: false,
                });
              } else if (!isLegacyV2 && evalP >= opts.qinMinProb && qinOdds > 1.0 && qinOdds < MAX_VALID_ODDS && qinOdds >= (opts.qinMinOdds ?? 2.0) && qinOdds <= opts.qinMaxOdds && ev >= opts.fillMinEv && (!qinEntry.hasFullMarket || devigEdge >= opts.fillMinDevigEdge)) {
                raceFillCands.push({
                  id: `R${rno}-QIN-${a}-${b}`,
                  raceNo: rno,
                  pool: "QIN",
                  poolLabel: "連贏",
                  horses: [a, b],
                  selectionText: selText,
                  pModel: evalP,
                  pRaw: pQinRaw,
                  pV9: null,
                  pV10: pQinRaw,
                  odds: evalOdds,
                  implied: qinEntry.implied,
                  breakEvenProb,
                  probCushion,
                  ...(v22Extra || {}),
                  devigEdge,
                  ev,
                  edge: ev,
                  ...fillObservation,
                  flowSignal: null,
                  dualConsensus: true,
                  resonant: true,
                  reasons: [
                    "補位觀察（$0，不屬正式注項）",
                    "V10×V9.9.1 ★共振",
                    `校準連贏 ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}% · EV ${formatSignedPct(ev)}`,
                  ],
                });
              }
            } else {
              const pendingQuoteState = pendingPairQuoteState("QIN", quoteFreshness);
              if (pendingQuoteState !== "closed") qinWatchCands.push({
                id: `R${rno}-QIN-${a}-${b}`,
                raceNo: rno,
                pool: "QIN",
                poolLabel: "連贏",
                horses: [a, b],
                selectionText: selText,
                pModel: pQinCal,
                pRaw: pQinRaw,
                odds: null,
                ev: null,
                edge: pQinCal,
                tier: 0,
                resonant: true,
                reasons: ["V10×V9.9.1 ★共振", `校準連贏 ${(pQinCal * 100).toFixed(1)}%`, pendingPairReason("連贏", pendingQuoteState)],
                isWatchlist: true,
                pendingOddsVerify: true,
                pendingQuoteState,
              });
            }
          }

          // 精算 Harville 位置 Q 機率（γ=0.95）+ 直讀官方 QPL 賠率與去水校驗
          const pQpl = calWinMap.size >= 3
            ? computeHarvilleQplProb(calWinMap, a, b, opts.harvillePlaceGamma)
            : Math.min(0.65, pQinCal * 2.4);
          if (pQpl >= opts.qplMinProb) {
            if (qplOdds !== null) {
              let evalP = pQpl;
              let evalOdds = qplOdds;
              let ev = pQpl * qplOdds - 1;
              let devigEdge = pQpl - qplEntry.implied;
              let breakEvenProb = 1 / qplOdds;
              let probCushion = pQpl - breakEvenProb;
              let v22Extra = null;
              if (isV22) {
                const v22 = evalV22Quote("QPL", pairKey, qplOdds, pQpl, qplEntry.implied);
                evalP = v22.evalP;
                evalOdds = v22.evalOdds;
                ev = v22.evAdj;
                devigEdge = v22.devigEdge;
                breakEvenProb = v22.breakEvenProb;
                probCushion = v22.probCushion;
                v22Extra = v22.v22Extra;
              }
              const passDevig = !qplEntry.hasFullMarket || devigEdge >= opts.qplMinDevigEdge;
              if (evalP >= opts.qplMinProb && qplOdds > 1.0 && qplOdds < MAX_VALID_ODDS && qplOdds >= (opts.qplMinOdds ?? 1.0) && qplOdds <= opts.qplMaxOdds && ev >= opts.qplMinEvEdge && passDevig) {
                qplBetCands.push({
                  id: `R${rno}-QPL-${a}-${b}`,
                  raceNo: rno,
                  pool: "QPL",
                  poolLabel: "位置Q",
                  horses: [a, b],
                  selectionText: selText,
                  pModel: evalP,
                  pRaw: pQpl,
                  pV9: null,
                  pV10: pQpl,
                  odds: evalOdds,
                  implied: qplEntry.implied,
                  ...(isLegacyV2 ? {} : { breakEvenProb, probCushion, adviceTier: "core", isPlayableFill: false, hasFullMarket: qplEntry.hasFullMarket }),
                  ...(v22Extra || {}),
                  devigEdge,
                  ev,
                  edge: ev,
                  tier: ev >= 0.12 ? 1.5 : 1.0,
                  flowSignal: null,
                  dualConsensus: true,
                  resonant: true,
                  reasons: isLegacyV2
                    ? ["V10×V9.9.1 ★共振", `Harville 位置Q ${(evalP * 100).toFixed(1)}%`, `真實 EV +${(ev * 100).toFixed(1)}%`]
                    : ["V10×V9.9.1 ★共振", `Harville 位置Q ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}%`, `真實 EV +${(ev * 100).toFixed(1)}%`],
                  isWatchlist: false,
                  pendingOddsVerify: false,
                });
              } else if (!isLegacyV2 && evalP >= opts.qplMinProb && qplOdds > 1.0 && qplOdds < MAX_VALID_ODDS && qplOdds >= (opts.qplMinOdds ?? 2.0) && qplOdds <= opts.qplMaxOdds && ev >= opts.fillMinEv && (!qplEntry.hasFullMarket || devigEdge >= opts.fillMinDevigEdge)) {
                raceFillCands.push({
                  id: `R${rno}-QPL-${a}-${b}`,
                  raceNo: rno,
                  pool: "QPL",
                  poolLabel: "位置Q",
                  horses: [a, b],
                  selectionText: selText,
                  pModel: evalP,
                  pRaw: pQpl,
                  pV9: null,
                  pV10: pQpl,
                  odds: evalOdds,
                  implied: qplEntry.implied,
                  breakEvenProb,
                  probCushion,
                  ...(v22Extra || {}),
                  devigEdge,
                  ev,
                  edge: ev,
                  ...fillObservation,
                  flowSignal: null,
                  dualConsensus: true,
                  resonant: true,
                  reasons: [
                    "補位觀察（$0，不屬正式注項）",
                    "V10×V9.9.1 ★共振",
                    `Harville 位置Q ${(evalP * 100).toFixed(1)}% vs 打和 ${(breakEvenProb * 100).toFixed(1)}% · EV ${formatSignedPct(ev)}`,
                  ],
                });
              }
            } else {
              const pendingQuoteState = pendingPairQuoteState("QPL", quoteFreshness);
              if (pendingQuoteState !== "closed") qplWatchCands.push({
                id: `R${rno}-QPL-${a}-${b}`,
                raceNo: rno,
                pool: "QPL",
                poolLabel: "位置Q",
                horses: [a, b],
                selectionText: selText,
                pModel: pQpl,
                pRaw: pQpl,
                odds: null,
                ev: null,
                edge: pQpl,
                tier: 0,
                resonant: true,
                reasons: ["V10×V9.9.1 ★共振", `Harville 位置Q ${(pQpl * 100).toFixed(1)}%`, pendingPairReason("位置Q", pendingQuoteState)],
                isWatchlist: true,
                pendingOddsVerify: true,
                pendingQuoteState,
              });
            }
          }
        }

        qinBetCands.sort((a, b) => b.ev - a.ev);
        qplBetCands.sort((a, b) => b.ev - a.ev);
        qinWatchCands.sort((a, b) => b.pModel - a.pModel);
        qplWatchCands.sort((a, b) => b.pModel - a.pModel);

        raceItems.push(...qinBetCands.slice(0, 2).map((it) => attachPrep(it, rno)));
        if (qplBetCands.length) raceItems.push(attachPrep(qplBetCands[0], rno));
        raceWatch.push(...qinWatchCands.slice(0, 2).map((it) => attachPrep(it, rno)));
        if (qplWatchCands.length) raceWatch.push(attachPrep(qplWatchCands[0], rno));
      }

      if (!isLegacyV2 && !raceItems.length && raceFillCands.length) {
        const cleanFills = raceFillCands
          .map((cand) => attachPrep(cand, rno))
          .filter((cand) => cand.prepAlert?.readiness !== "red")
          .sort((a, b) => (b.ev - a.ev) || (b.devigEdge - a.devigEdge));
        if (cleanFills.length) unfilledRaceBestFill.set(rno, cleanFills[0]);
      }

      const skipReason = raceItems.length
        ? null
        : quoteFreshness?.closed ? "已開跑，停止提供正式注碼"
        : quoteFreshness?.unknownStart ? "未能確認開跑時間，暫列觀望"
        : (!winMkt.size
          ? "尚無官方獨贏賠率，暫列觀望（共振連贏列於觀察候補）"
          : (isLegacyV2
            ? `無達標正 EV 馬（需校準真實 EV ≥ +${Math.round(opts.winMinEv * 100)}% 且去水優勢 ≥ +${Math.round(opts.winMinDevigEdge * 100)}%，賠率 ≤ ${opts.winMaxOdds}x）`
            : `無達標穩健 ~3x 正 EV 馬（獨贏 ${opts.winMinOdds}–${opts.winMaxOdds}x / 位置 ${opts.plaMinOdds}–${opts.plaMaxOdds}x 需 EV ≥ +${Math.round(opts.winMinEv * 100)}%；位置Q/連贏 ≤${opts.qplMaxOdds}x 需 EV ≥ +${Math.round(opts.qplMinEvEdge * 100)}%）`));

      raceSummaries.push({
        raceNo: rno,
        status: raceItems.length ? "bet" : "skip",
        ...(isLegacyV2 ? {} : { betTier: raceItems.length ? "core" : null }),
        ...(quoteFreshness && { quoteFreshness }),
        hasMarketQuotes: hasActiveQuotes(entryByNo, winMkt, plaMkt, qinMkt, qplMkt),
        itemCount: raceItems.length,
        watchlistCount: raceWatch.length,
        skipReason,
      });
      items.push(...raceItems);
      watchlist.push(...raceWatch);
    }

    const coreRaceCount = raceSummaries.filter((r) => r.status === "bet").length;
    const rawMinRaces = opts.minPlayableRaces ?? DEFAULT_OPTIONS.minPlayableRaces;
    const targetMinRaces = isLegacyV2 ? 0 : clamp(Math.floor(Number(rawMinRaces) || 0), 0, races.length);
    let fillRaceCount = 0;

    if (!isLegacyV2 && targetMinRaces > 0 && coreRaceCount < targetMinRaces && unfilledRaceBestFill.size) {
      const need = targetMinRaces - coreRaceCount;
      const selectedFills = [...unfilledRaceBestFill.values()]
        .sort((a, b) => (b.ev - a.ev) || (b.devigEdge - a.devigEdge))
        .slice(0, need);
      const summaryByRace = new Map(raceSummaries.map((rs) => [rs.raceNo, rs]));
      for (const fillItem of selectedFills) {
        watchlist.push(fillItem);
        const rs = summaryByRace.get(fillItem.raceNo);
        rs.watchlistCount++;
        rs.hasFillObservation = true;
        fillRaceCount += 1;
      }
    }

    const liveClockMs = typeof decision === "string" ? Date.parse(decision) : NaN;
    const liveHkDate = finite(liveClockMs) ? new Date(liveClockMs + 8 * 3600000).toISOString().slice(0, 10) : null;
    const liveWallClock = !isLegacyV2 && input.decisionAt === undefined &&
      (input.date || meeting?.source?.meetingDate) === liveHkDate;
    const liveQuoteStalled = raceSummaries.some(({ quoteFreshness: q }) => q && !q.closed && !q.unknownStart &&
      (q.stale > 0 || q.unavailable > 0 || q.invalidTime > 0 || q.future > 0));

    return {
      schemaVersion: "guayan-betting-advice-v2",
      calibration: activeCal,
      date: input.date || meeting?.source?.meetingDate || "",
      venue: meeting?.source?.venue || "",
      items,
      watchlist,
      steamHighlights,
      raceSummaries,
      betRaceCount: raceSummaries.filter((r) => r.status === "bet").length,
      skipRaceCount: raceSummaries.filter((r) => r.status === "skip").length,
      ...(isLegacyV2 ? {} : {
        minPlayableRaces: targetMinRaces,
        coreRaceCount,
        fillRaceCount,
        coreItemCount: items.length,
        fillItemCount: fillRaceCount,
        quoteNotice: quoteNotice(raceSummaries.map(r => r.quoteFreshness).filter(Boolean)),
        ...(liveWallClock && liveQuoteStalled ? { liveRefreshAtMs: liveClockMs + LIVE_MARKET_REFRESH_RETRY_MS } : {}),
      }),
    };
  }

  // Also reject old, previously playable fill rows and read-only snapshot previews.
  function isOfficialItem(item) {
    return !!item && !isShadowItem(item) && !item.isSnapshotPreview && !item.isWatchlist && !item.isPlayableFill &&
      (item.adviceTier == null || item.adviceTier === "core") &&
      (item.adviceTier !== "core" || passesCoreFloor(item, true));
  }

  function passesCoreFloor(item, strict) {
    const { pool, odds, pModel, implied, ev, devigEdge } = item;
    const pair = pool === "QIN" || pool === "QPL";
    const cal = (item.strategyVersion === "cal-v2.2" || item.strategyVersion === CALIBRATION_V2_2.version)
      ? CALIBRATION_V2_2
      : CALIBRATION_V2;
    const minEv = pair ? cal[`${pool.toLowerCase()}MinEvEdge`] : cal.minEv;
    const minEdge = pair ? cal[`${pool.toLowerCase()}MinDevigEdge`] : cal.minDevigEdge;
    // Older unversioned sizing fixtures may omit price/edge fields. Never
    // accept a supplied sub-floor metric or rely solely on a cached EV.
    if (strict && (!finite(pModel) || !finite(odds) || odds <= 1 || !finite(ev))) return false;
    if (ev !== undefined && (!finite(ev) || ev < minEv)) return false;
    if (finite(pModel) && finite(odds) && pModel * odds - 1 < minEv) return false;
    if (pair && item.hasFullMarket === false) return true; // no devig on sparse pair books
    if (strict && (!finite(implied) || !finite(devigEdge))) return false;
    if (devigEdge !== undefined && (!finite(devigEdge) || devigEdge < minEdge)) return false;
    return !finite(implied) || !finite(pModel) || pModel - implied >= minEdge;
  }

  /**
   * 單注風險封頂：取 min(彩池單注上限, 0.25 × Kelly 建議額 × v2.2 縮減乘數)，杜絕少機會日把日預算 20% 重壓單張冷門票。
   */
  function computeSingleBetCapHkd(item, totalBudget, opts = DEFAULT_OPTIONS) {
    if (!isOfficialItem(item)) return 0;
    const minUnit = opts.minUnitHkd || 10;
    const poolShares = opts.singleBetMaxShare || CALIBRATION_V2.singleBetMaxShare;
    const poolShare = poolShares[item.pool] ?? 0.1;
    const poolCap = Math.max(minUnit, Math.floor((totalBudget * poolShare) / minUnit) * minUnit);
    const ev = finite(item.ev) ? item.ev : (finite(item.pModel) && finite(item.odds) ? item.pModel * item.odds - 1 : null);
    if (finite(ev) && ev > 0 && finite(item.odds) && item.odds > 1.0) {
      const fullKelly = ev / (item.odds - 1);
      const v22Mult = finite(item.v22SizingMultiplier) ? clamp(item.v22SizingMultiplier, 0, 1) : 1;
      const fracKellyAmt = totalBudget * (opts.kellyFractionCap ?? CALIBRATION_V2.kellyFractionCap) * fullKelly * v22Mult;
      const kellyCap = roundTo10(Math.max(minUnit, fracKellyAmt), minUnit);
      return Math.min(poolCap, kellyCap);
    }
    return poolCap;
  }

  function shadowRiskProfile(requested) {
    const profile = { ...CALIBRATION_V3.riskProfile };
    for (const key of Object.keys(profile)) {
      const value = requested?.[key];
      if (!finite(value)) continue;
      profile[key] = key.startsWith("max")
        ? clamp(value, 0, profile[key]) : clamp(value, profile[key], 1);
    }
    return profile;
  }

  function resetShadowStake(item) {
    return {
      ...item, shadowOnly: true, enabled: false, stakeHkd: 0, simulatedStakeHkd: 0,
      theoreticalStakeHkd: 0, discountedStakeHkd: 0,
      exposureKeys: [], horseExposureCapped: false, uncertaintyCapped: false,
      poolCapped: false, raceCapped: false, horseCapped: false,
      crossPoolCapped: false, reserveCapped: false,
    };
  }

  function floorShadowUnit(amount) {
    if (!finite(amount) || amount <= 0) return 0;
    // Allow accumulated EV, Kelly and discount rounding near a $10 boundary.
    const next = Math.ceil(amount / 10) * 10;
    return next - amount <= 32 * Number.EPSILON * amount ? next : next - 10;
  }

  // All tickets in one decision use the same opening balance. Only the cash
  // floor is fixed at meeting start. Rows are private copies, not plan inputs.
  function allocateShadowRace(items, bankroll, reserveFloorHkd, risk) {
    const horseExposure = new Map();
    const pairExposure = new Map();
    let spent = 0;
    for (const row of items.sort(shadowRank)) {
      const { raceNo, horses, pool, odds, evLowerBound, confidenceScore, hPrep } = row;
      const horseKeys = horses.map((no) => `${raceNo}:${no}`);
      const pairKey = horses.length === 2 ? `${raceNo}:${parsePairSelectionKey(horses.join("-"))}` : null;
      const theoretical = bankroll * CALIBRATION_V3.kellyFractionCap * evLowerBound / (odds - 1);
      if (!finite(theoretical)) continue;
      row.exposureKeys = pairKey ? [...horseKeys, pairKey] : horseKeys;
      row.theoreticalStakeHkd = theoretical;
      row.discountedStakeHkd = row.theoreticalStakeHkd * confidenceScore * (1 - hPrep) * (1 - risk.uncertaintyHaircut);
      row.uncertaintyCapped = row.discountedStakeHkd < theoretical;

      const caps = {
        poolCapped: bankroll * CALIBRATION_V3.singleBetMaxShare[pool],
        raceCapped: bankroll * risk.maxRaceShare - spent,
        horseExposureCapped: bankroll * risk.maxHorseExposureShare - Math.max(...horseKeys.map((k) => horseExposure.get(k) || 0)),
        crossPoolCapped: pairKey ? bankroll * risk.maxCrossPoolExposureShare - (pairExposure.get(pairKey) || 0) : Infinity,
        reserveCapped: bankroll - reserveFloorHkd - spent,
      };
      const limit = Math.min(row.discountedStakeHkd, ...Object.values(caps));
      // Mark all jointly binding constraints, not the subsequent $10 rounding.
      for (const [flag, cap] of Object.entries(caps)) row[flag] = cap === limit && limit < row.discountedStakeHkd;
      row.horseCapped = row.horseExposureCapped;
      const amount = floorShadowUnit(limit);
      row.simulatedStakeHkd = amount;
      spent += amount;
      // A pair costs cash once but exposes each leg to the full amount.
      for (const key of horseKeys) horseExposure.set(key, (horseExposure.get(key) || 0) + amount);
      if (pairKey) pairExposure.set(pairKey, (pairExposure.get(pairKey) || 0) + amount);
    }
    return spent;
  }

  function shadowBankroll(opts) {
    const requestedBudget = Number(opts.totalBudget);
    const initialBudget = finite(requestedBudget) ? clamp(Math.floor(requestedBudget), 0, 50000) : 0;
    const riskProfile = shadowRiskProfile(opts.riskProfile);
    return { initialBudget, riskProfile, reserveFloorHkd: initialBudget * riskProfile.reserveFloorShare };
  }

  function compareDecisions(a, b) {
    return a.at === b.at ? a.raceNo - b.raceNo : a.at < b.at ? -1 : 1;
  }

  function allocateShadowStakes(plan, opts, account = shadowBankroll(opts), budget = account.initialBudget) {
    const { riskProfile, reserveFloorHkd } = account;
    const mode = ["flat", "tiered", "capped"].includes(opts.mode) ? opts.mode : "tiered";
    const races = new Map();
    const inactive = [];
    for (const item of plan.items || []) {
      const row = resetShadowStake(item);
      const { raceNo, pool, horses, odds, evLowerBound, confidenceScore, hPrep } = row;
      const at = adviceInstant(row.decisionAt);
      const legs = pool === "QIN" || pool === "QPL" ? 2 : 1;
      // Task 3 sets enabled=false on every shadow row to block official bets.
      if (row.isWatchlist || row.disabled || opts.disabledIds?.[row.id] ||
          at === null || !Number.isSafeInteger(raceNo) || raceNo <= 0 ||
          !Object.hasOwn(CALIBRATION_V3.singleBetMaxShare, pool) ||
          !Array.isArray(horses) || horses.length !== legs || horses.includes(undefined) || new Set(horses).size !== legs ||
          !horses.every((n) => Number.isSafeInteger(n) && n > 0) ||
          !finite(odds) || odds <= 1 || !finite(evLowerBound) || evLowerBound <= 0 ||
          !finite(confidenceScore) || confidenceScore <= 0 || confidenceScore > 1 ||
          !finite(hPrep) || hPrep < 0 || hPrep > 1) {
        inactive.push(row);
        continue;
      }
      if (!races.has(raceNo)) races.set(raceNo, { raceNo, at, items: [] });
      const race = races.get(raceNo);
      if (at !== race.at) throw new RangeError(`Conflicting decisionAt for R${raceNo}`);
      race.items.push(row);
    }
    const ordered = [...races.values()].sort(compareDecisions);
    let remaining = budget;
    for (const race of ordered) {
      remaining -= allocateShadowRace(race.items, remaining, reserveFloorHkd, riskProfile);
    }
    return {
      ...plan, shadowOnly: true, strategyVersion: CALIBRATION_V3.version,
      budget, mode, riskProfile, reserveFloorHkd,
      maxRaceBudget: floorShadowUnit(budget * riskProfile.maxRaceShare),
      stopLossHkd: Math.round(budget * opts.stopLossPct / 10) * 10,
      totalStakedHkd: 0, maxRaceStakedHkd: 0, activeCount: 0, unspentReserveHkd: budget,
      simulatedStakeHkd: budget - remaining, simulatedRemainingHkd: remaining,
      items: ordered.flatMap((race) => race.items).concat(inactive),
      watchlist: (plan.watchlist || []).map(resetShadowStake),
    };
  }

  // isShadowPlan is deliberately permissive for blocking official bets.
  // Research entry points, in contrast, require an identified v3 meeting.
  function requireShadowMeeting(plan) {
    if (plan?.shadowOnly !== true || plan.strategyVersion !== CALIBRATION_V3.version ||
        (plan.schemaVersion !== undefined && plan.schemaVersion !== SHADOW_SCHEMA) ||
        !Array.isArray(plan.items) || !Array.isArray(plan.watchlist ?? [])) {
      throw new TypeError("Expected a v3 shadow plan");
    }
    const midnight = typeof plan.date === "string" ? adviceInstant(`${plan.date}T00:00:00+08:00`) : null;
    if (midnight === null) throw new RangeError("Invalid shadow meeting date");
    return midnight;
  }

  function allocateStakesChronological(decisions, options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const account = shadowBankroll(opts);
    const seen = new Set();
    const ordered = decisions.map(({ decisionAt, plan }) => {
      const midnight = requireShadowMeeting(plan);
      const first = decisions[0].plan;
      if (plan.date !== first.date || plan.venue !== first.venue) {
        throw new RangeError("Mixed meeting date or venue");
      }
      const at = adviceInstant(decisionAt);
      if (at === null || at < midnight || at >= midnight + 86_400_000_000_000n) {
        throw new RangeError("Invalid decisionAt for Hong Kong meeting date");
      }
      const summaries = plan.raceSummaries;
      const raceNo = summaries?.[0]?.raceNo;
      if (!Array.isArray(summaries) || summaries.length !== 1 || !Number.isSafeInteger(raceNo) || raceNo <= 0) {
        throw new RangeError("Expected one race per shadow decision");
      }
      if (seen.has(raceNo)) throw new RangeError(`Duplicate race R${raceNo}`);
      seen.add(raceNo);
      if (plan.decisionAt !== undefined && adviceInstant(plan.decisionAt) !== at) {
        throw new RangeError(`Conflicting plan decisionAt for R${raceNo}`);
      }
      for (const row of [...summaries, ...plan.items, ...(plan.watchlist ?? [])]) {
        if (row?.raceNo !== raceNo || adviceInstant(row.decisionAt) !== at) {
          throw new RangeError(`Conflicting race or decisionAt for R${raceNo}`);
        }
      }
      return { at, raceNo, decisionAt, plan };
    }).sort(compareDecisions);

    // Only debits cross the decision boundary; neither later rows nor results
    // participate in sizing a locked race, including a zero-stake skip.
    let remainingBudget = account.initialBudget;
    const plans = ordered.map(({ decisionAt, plan }) => {
      const locked = allocateShadowStakes(plan, opts, account, remainingBudget);
      remainingBudget = locked.simulatedRemainingHkd;
      return { plan: locked, lockedAt: decisionAt, simulatedStakeHkd: locked.simulatedStakeHkd };
    });
    const causalDiagnostics = {
      initialBudget: account.initialBudget, reserveFloorHkd: account.reserveFloorHkd,
      raceOrder: ordered.map((r) => r.raceNo), usesPostrace: false,
    };
    return { plans, remainingBudget, causalDiagnostics };
  }

  /**
   * 預算與注碼分配（影子計劃僅模擬；watchlist 永為 $0 預算）。
   * 採「基準單位 × 分數 Kelly 與彩池單注封頂」，少機會日自動保留未動用資金（unspentReserveHkd）。
   */
  function allocateStakes(plan, options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    if (isShadowPlan(plan)) return allocateShadowStakes(plan, opts);
    const mode = ["flat", "tiered", "capped"].includes(opts.mode) ? opts.mode : "tiered";

    const totalBudget = clamp(Math.floor(Number(opts.totalBudget) || DEFAULT_OPTIONS.totalBudget), 50, 50000);
    const isLegacyPlan = plan?.calibration?.version === CALIBRATION_V2_LEGACY.version;
    const minUnit = isLegacyPlan ? opts.minUnitHkd : DEFAULT_OPTIONS.minUnitHkd;
    opts.minUnitHkd = minUnit;
    const disabledIds = options.disabledIds || {};
    const share = finite(opts.maxRaceShare) ? clamp(opts.maxRaceShare, 0, DEFAULT_OPTIONS.maxRaceShare) : DEFAULT_OPTIONS.maxRaceShare;
    const maxRaceBudget = isLegacyPlan ? Math.max(minUnit, Math.floor((totalBudget * opts.maxRaceShare) / minUnit) * minUnit)
      : Math.floor(totalBudget * share / minUnit) * minUnit;
    const stopLossHkd = Math.round((totalBudget * opts.stopLossPct) / minUnit) * minUnit;
    const baseUnit = Math.max(minUnit, Math.floor(Math.min(maxRaceBudget / 2, totalBudget / 10) / minUnit) * minUnit);

    const strict = plan?.calibration?.version === CALIBRATION_V2.version
      || plan?.calibration?.version === CALIBRATION_V2_2.version;
    const items = (plan?.items || []).filter(item => isOfficialItem(item) &&
      (isLegacyPlan || item.adviceTier === "core" || passesCoreFloor(item, strict))).map((item) => ({
      ...item,
      enabled: !disabledIds[item.id],
      stakeHkd: 0,
      raceCapped: false,
      kellyCapped: false,
      ...(!isLegacyPlan && { budgetCapped: false }),
    }));

    function fundingCounts(funded) {
      if (isLegacyPlan) return {};
      const fundedRaces = new Set(funded.map(it => Number(it.raceNo)));
      const counts = { activeCoreCount: funded.length, activeFillCount: 0, betRaceCount: fundedRaces.size };
      if (!plan?.raceSummaries) return counts;
      const summaries = plan.raceSummaries.map(r => {
        if (fundedRaces.has(r.raceNo)) return { ...r, status: "bet", skipReason: null };
        const rows = items.filter(i => i.raceNo === r.raceNo);
        if (rows.some(i => i.budgetCapped)) return { ...r, status: "skip", skipReason: "預算上限，未分配注碼" };
        if (r.status === "bet" && !rows.length) return { ...r, status: "skip", skipReason: "無達標正式注項" };
        return r;
      });
      return { ...counts, raceSummaries: summaries, skipRaceCount: summaries.filter(r => r.status === "skip").length };
    }

    const active = items.filter((it) => it.enabled);
    if (!active.length) {
      return {
        ...plan,
        budget: totalBudget,
        mode,
        maxRaceBudget,
        stopLossHkd,
        totalStakedHkd: 0,
        unspentReserveHkd: totalBudget,
        activeCount: 0,
        ...fundingCounts([]),
        maxRaceStakedHkd: 0,
        items,
      };
    }

    const coreWeights = active.map((it) => {
      if (mode === "flat") return 1.0;
      if (mode === "capped") {
        const e = finite(it.ev) ? Math.max(0.02, it.ev) : 0.04;
        return clamp(e * 0.35, 0.02, 0.06);
      }
      return finite(it.tier) ? it.tier : 1.0;
    });

    const sumCoreW = coreWeights.reduce((a, b) => a + b, 0) || 1;
    for (let i = 0; i < active.length; i++) {
      const it = active[i];
      let rawAmt;
      if (mode === "capped") {
        rawAmt = totalBudget * coreWeights[i];
      } else if (mode === "flat") {
        rawAmt = Math.min(baseUnit, totalBudget / active.length);
      } else {
        rawAmt = Math.min(baseUnit * coreWeights[i], (totalBudget * coreWeights[i]) / sumCoreW);
      }
      const rounded = roundTo10(rawAmt, minUnit);
      const singleCap = computeSingleBetCapHkd(it, totalBudget, opts);
      if (rounded > singleCap) {
        it.stakeHkd = singleCap;
        it.kellyCapped = true;
      } else {
        it.stakeHkd = rounded;
      }
    }

    // 強制單場總注額 ≤ 20% 全日預算
    const byRace = new Map();
    for (const it of active) {
      const key = Number(it.raceNo);
      if (!byRace.has(key)) byRace.set(key, []);
      byRace.get(key).push(it);
    }
    // Once all remaining stakes are one unit, release entire low-EV
    // tickets instead of forcing a minimum bet above either limit.
    function dropExcess(group, sum, limit) {
      if (isLegacyPlan || sum <= limit) return sum;
      const ranked = [...group].reverse().sort((a, b) => (a.ev ?? 0) - (b.ev ?? 0));
      for (const it of ranked) {
        if (sum <= limit) break;
        sum -= it.stakeHkd;
        it.stakeHkd = 0;
        it.enabled = false;
        it.budgetCapped = true;
      }
      return sum;
    }
    for (const group of byRace.values()) {
      let raceSum = group.reduce((s, it) => s + it.stakeHkd, 0);
      if (raceSum > maxRaceBudget) {
        const scale = maxRaceBudget / raceSum;
        for (const it of group) {
          it.stakeHkd = Math.max(minUnit, Math.floor((it.stakeHkd * scale) / minUnit) * minUnit);
          it.raceCapped = true;
        }
        raceSum = group.reduce((s, it) => s + it.stakeHkd, 0);
        for (let idx = group.length - 1; idx >= 0 && raceSum > maxRaceBudget; idx--) {
          const reducible = group[idx].stakeHkd - minUnit;
          if (reducible > 0) {
            const cut = Math.min(reducible, raceSum - maxRaceBudget);
            group[idx].stakeHkd -= cut;
            raceSum -= cut;
          }
        }
        dropExcess(group, raceSum, maxRaceBudget);
      }
    }

    // 強制總注額不超過 totalBudget
    let totalStaked = active.reduce((s, it) => s + it.stakeHkd, 0);
    if (totalStaked > totalBudget) {
      const sorted = [...active].sort((a, b) => (a.ev || 0) - (b.ev || 0));
      let guard = 0;
      while (totalStaked > totalBudget && guard < 1000) {
        guard += 1;
        let reduced = false;
        for (const it of sorted) {
          if (totalStaked <= totalBudget) break;
          if (it.stakeHkd > minUnit) {
            it.stakeHkd -= minUnit;
            totalStaked -= minUnit;
            reduced = true;
          }
        }
        if (!reduced) break;
      }
      totalStaked = dropExcess(active, totalStaked, totalBudget);
    }

    const funded = isLegacyPlan ? active : active.filter(it => it.stakeHkd > 0);
    let maxRaceStakedHkd = 0;
    for (const group of byRace.values()) {
      const s = group.reduce((acc, it) => acc + it.stakeHkd, 0);
      if (s > maxRaceStakedHkd) maxRaceStakedHkd = s;
    }

    return {
      ...plan,
      budget: totalBudget,
      mode,
      maxRaceBudget,
      stopLossHkd,
      totalStakedHkd: totalStaked,
      unspentReserveHkd: Math.max(0, totalBudget - totalStaked),
      activeCount: funded.length,
      ...fundingCounts(funded),
      maxRaceStakedHkd,
      items,
    };
  }

  function simulationKey(pool, combination) {
    const text = String(combination).trim().replace(/\s*([,-])\s*/g, "$1");
    if (pool === "WIN" || pool === "PLA") return /^\d+$/.test(text) && Number(text) > 0 ? String(Number(text)) : null;
    if (pool !== "QIN" && pool !== "QPL") return null;
    const key = parsePairSelectionKey(text);
    return key && !key.startsWith("0-") ? key : null;
  }

  function simulationVenue(value) {
    return value === "沙田" ? "ST" : value === "跑馬地" ? "HV" : value;
  }

  // Check every supplied identifier, without requiring optional legacy fields.
  function matchesSimulationIdentity(records, item, meeting) {
    const { raceNo, pool } = item;
    const { date } = meeting;
    const sameRace = (no) => no === raceNo || no === String(raceNo);
    for (const record of records) {
      if (record == null) continue;
      // One private context per ticket: an ID can establish a missing venue,
      // but a later row cannot silently switch it.
      meeting.venue ??= simulationVenue(record.venue) ??
        /^\d{4}-\d\d-\d\d-(ST|HV)(?:-R\d+)?$/.exec(record.meetingId ?? record.raceId)?.[1];
      const { venue } = meeting;
      const meetingId = `${date}-${venue}`;
      if (typeof record !== "object" || Array.isArray(record) ||
          (record.date != null && record.date !== date) ||
          (record.meetingDate != null && record.meetingDate !== date) ||
          (venue != null && venue !== "ST" && venue !== "HV") ||
          (record.venue != null && simulationVenue(record.venue) !== venue) ||
          (record.meetingId != null && (!venue || record.meetingId !== meetingId)) ||
          (record.raceId != null && (!venue || record.raceId !== `${meetingId}-R${raceNo}`)) ||
          (record.raceNo != null && !sameRace(record.raceNo)) ||
          (record.pool != null && record.pool !== pool)) return false;
      for (const nos of [record.raceNos, record.sequence]) {
        if (nos != null && (!Array.isArray(nos) || nos.length !== 1 || !sameRace(nos[0]))) return false;
      }
    }
    return true;
  }

  function matchesSimulationScope(row, item, meeting, combination) {
    const { selection } = row;
    const scope = selection?.scope;
    const legs = selection?.legs;
    if (legs != null && (!Array.isArray(legs) || legs.length !== 1 || !legs[0])) return false;
    const leg = legs?.[0];
    if (!matchesSimulationIdentity([row, selection, scope, leg], item, meeting)) return false;
    if (scope?.poolDefinition != null && scope.poolDefinition !== "single_race") return false;
    const keys = [row.selectionKey, selection?.selectionKey, selection?.id].filter((key) => key != null);
    if (new Set(keys).size > 1) return false;
    return leg?.slots == null || (Array.isArray(leg.slots) &&
      simulationKey(item.pool, leg.slots.map((slot) => slot?.horseNo)) === combination);
  }

  // An official matching dividend proves a win. Absence proves a loss only
  // with a complete pool, not just a final race or a paid neighbouring pool.
  function simulationOutcome(item, stake, race, placeSlots, meeting) {
    const pending = { status: "pending", returnHkd: null, profitHkd: null, dividendPer10: null };
    if (!stake) return { ...pending, status: "disabled" };
    const result = race?.resultSnapshot;
    if (result?.status !== "final") return pending;
    const { pool, horses } = item;
    const key = simulationKey(pool, horses);
    if (!key || !Array.isArray(horses)) return pending;
    if (result.withdrawals?.some((w) => horses.includes(Number(w?.horseNo ?? w)))) {
      return { status: "refund", returnHkd: stake, profitHkd: 0, dividendPer10: 10 };
    }
    const paid = new Map();
    let complete = true;
    for (const row of race.dividendRows ?? []) {
      if (row?.pool !== pool) continue;
      const selection = simulationKey(pool, row.combination);
      // Skipping a foreign row could still let the rest of the pool prove a loss.
      if (!matchesSimulationScope(row, item, meeting, selection)) return pending;
      const { dividendCents, baseStakeCents } = row;
      if (!selection || row.settlementReady !== true || row.status !== "paid" || row.includesStake === false ||
          !Number.isSafeInteger(dividendCents) || dividendCents <= 0 ||
          !Number.isSafeInteger(baseStakeCents) || baseStakeCents <= 0) {
        complete = false;
        continue;
      }
      const mult = dividendCents / baseStakeCents;
      if (paid.has(selection) && paid.get(selection) !== mult) return pending;
      paid.set(selection, mult);
    }
    const mult = paid.get(key);
    if (mult) {
      const cents = Math.round(stake * 100 * mult);
      return { status: "won", returnHkd: cents / 100, profitHkd: (cents - stake * 100) / 100,
        dividendPer10: Math.round(mult * 1000) / 100 };
    }
    const expected = pool === "PLA" ? placeSlots : pool === "QPL" && placeSlots === 3 ? 3 : 1;
    if (!complete || paid.size < expected) return pending;
    // Dead heats can require additional dividends beyond the usual row count.
    // Placings may veto a loss, but never substitute for a paid dividend.
    const cutoff = pool === "WIN" ? 1 : pool === "QIN" ? 2 : placeSlots;
    if (horses.every((no) => result.placings?.some((p) =>
      p.horseNo === no && p.position > 0 && p.position <= cutoff))) return pending;
    return { status: "lost", returnHkd: 0, profitHkd: -stake, dividendPer10: null };
  }

  // A separate research report, never an official settlement or ledger entry.
  function settleAdviceSimulation(shadowPlan, postrace) {
    requireShadowMeeting(shadowPlan);
    const { date, raceSummaries = [] } = shadowPlan;
    const venue = simulationVenue(shadowPlan.venue ?? postrace?.venue);
    const races = new Map();
    function checkMeeting(record) {
      if ((record?.date != null && record.date !== date) ||
          (venue && record?.venue != null && simulationVenue(record.venue) !== venue)) {
        throw new RangeError("Postrace date or venue mismatch");
      }
    }
    checkMeeting(postrace);
    for (const race of postrace?.races ?? []) {
      checkMeeting(race);
      const no = Number(race.raceNo);
      if (races.has(no)) throw new RangeError(`Duplicate postrace R${no}`);
      if (race.date || postrace.date) races.set(no, race);
    }

    let settledCount = 0, wonCount = 0, refundCount = 0, pendingCount = 0;
    let settledStakedHkd = 0, returnedCents = 0;
    const items = shadowPlan.items.map((item) => {
      const { id, raceNo, pool, horses, simulatedStakeHkd } = item;
      const stake = !item.isWatchlist && !item.disabled && finite(simulatedStakeHkd) && simulatedStakeHkd > 0
        ? simulatedStakeHkd : 0;
      const slots = raceSummaries.find((r) => r.raceNo === raceNo)?.placeSlots ?? 3;
      const race = races.get(raceNo);
      const meeting = { date, venue };
      const valid = matchesSimulationIdentity([shadowPlan, postrace, race, race?.resultSnapshot], item, meeting);
      const simulationSettlement = simulationOutcome(item, stake, valid ? race : null, slots, meeting);
      const { status, returnHkd } = simulationSettlement;
      if (status === "pending") pendingCount++;
      if (returnHkd !== null) {
        settledCount++;
        if (status === "won") wonCount++;
        if (status === "refund") refundCount++;
        settledStakedHkd += stake;
        returnedCents += Math.round(returnHkd * 100);
      }
      return { id, raceNo, pool, horses, shadowOnly: true, enabled: false, stakeHkd: 0,
        simulatedStakeHkd: stake, simulationSettlement };
    });
    const netProfitHkd = (returnedCents - settledStakedHkd * 100) / 100;
    const simulationSummary = {
      settledCount, wonCount, refundCount, pendingCount, insufficient: !settledCount || pendingCount > 0,
      settledStakedHkd, settledReturnHkd: returnedCents / 100, netProfitHkd,
      roiPct: settledStakedHkd ? Math.round(netProfitHkd / settledStakedHkd * 10000) / 100 : null,
    };
    return { shadowOnly: true, items, simulationSummary };
  }

  /**
   * 賽後自動結算：對接 POSTRACE_DATA 計算各注命中、派彩與淨盈虧 ROI。
   */
  function settleAdvicePlan(allocatedPlan, postrace) {
    if (isShadowPlan(allocatedPlan)) throw new TypeError("Cannot settle a shadow plan as official advice");
    const postMap = parsePostraceMap(postrace);
    let settledCount = 0;
    let wonCount = 0;
    let settledStakedHkd = 0;
    let settledReturnHkd = 0;

    const items = (allocatedPlan?.items || []).filter(isOfficialItem).map((it) => {
      const pr = postMap.get(Number(it.raceNo));
      if (!pr || !pr.isFinal || !it.enabled || it.stakeHkd <= 0) {
        return {
          ...it,
          settlement: { status: !it.enabled ? "disabled" : "pending", returnHkd: 0, profitHkd: 0, dividendPer10: null },
        };
      }
      if (it.horses.some((h) => pr.withdrawals.has(Number(h)))) {
        settledCount += 1;
        settledStakedHkd += it.stakeHkd;
        settledReturnHkd += it.stakeHkd;
        return {
          ...it,
          settlement: { status: "refund", returnHkd: it.stakeHkd, profitHkd: 0, dividendPer10: 10 },
        };
      }
      const poolDivs = pr.divs[it.pool] || {};
      const key = it.horses.length === 2 ? `${it.horses[0]},${it.horses[1]}` : String(it.horses[0]);
      const keyRev = it.horses.length === 2 ? `${it.horses[1]},${it.horses[0]}` : key;
      const mult = poolDivs[key] ?? poolDivs[keyRev] ?? 0;
      const returnHkd = mult > 0 ? Math.round(it.stakeHkd * mult * 10) / 10 : 0;
      const profitHkd = Math.round((returnHkd - it.stakeHkd) * 10) / 10;

      settledCount += 1;
      settledStakedHkd += it.stakeHkd;
      settledReturnHkd += returnHkd;
      if (mult > 0) wonCount += 1;

      return {
        ...it,
        settlement: {
          status: mult > 0 ? "won" : "lost",
          returnHkd,
          profitHkd,
          dividendPer10: mult > 0 ? Math.round(mult * 100) / 10 : null,
        },
      };
    });

    const netProfitHkd = Math.round((settledReturnHkd - settledStakedHkd) * 10) / 10;
    const roiPct = settledStakedHkd > 0 ? (netProfitHkd / settledStakedHkd) * 100 : null;

    return {
      ...allocatedPlan,
      items,
      settlementSummary: {
        settledCount,
        wonCount,
        settledStakedHkd,
        settledReturnHkd: Math.round(settledReturnHkd * 10) / 10,
        netProfitHkd,
        roiPct: roiPct !== null ? Math.round(roiPct * 100) / 100 : null,
      },
    };
  }

  function hasActiveQuotes(active, win, pla, qin, qpl) {
    for (const no of active.keys()) {
      if (win.has(no) || pla.has(no)) return true;
    }
    for (const market of [qin, qpl]) {
      for (const key of market.keys()) {
        if (key.split("-").every(no => active.has(Number(no)))) return true;
      }
    }
    return false;
  }

  // For races omitted by prepareUiAdviceInput, check prices without requiring a prediction.
  function hasUnmodelledQuotes(input, summaries = []) {
    const { meeting, context, liveAdjust } = input;
    if (!context?.snapshots?.length || context.meetingId !== meeting?.source?.meetingId) return false;
    const covered = new Set(summaries.map(r => r.raceNo));
    return meeting.races.some(race => {
      const rno = race.no;
      if (covered.has(rno)) return false;
      const liveCtx = resolveLiveRaceAdjust(liveAdjust, rno);
      const active = new Set(race.entries.filter(e => isActiveRaceEntry(e, liveCtx)).map(runnerNoOf));
      const book = adviceMarketForRace(input, rno).context;
      return hasActiveQuotes(active, buildPoolMarketMap(book, rno, "WIN"), buildPoolMarketMap(book, rno, "PLA"),
        buildPairMarketMap(book, rno, "QIN"), buildPairMarketMap(book, rno, "QPL"));
    });
  }

  /**
   * 派生全站統一「重點馬清單」（供主工作台頂部重點條共用，100% 同源、零矛盾）。
   * 優先列示正式獨贏／位置達標馬；若尚有空位（或全日僅連贏／位置Q 達標），補入正式組合池達標共振馬。
   */
  function deriveFocusRunners(plan, { maxItems = 5 } = {}) {
    if (!plan || isShadowPlan(plan)) return [];
    const seen = new Set();
    const out = [];
    const official = (plan.items || []).filter(it => isOfficialItem(it) && !it.budgetCapped);
    const singleItems = official
      .filter((it) => it.pool === "WIN" || it.pool === "PLA")
      .sort((a, b) => (b.ev || 0) - (a.ev || 0));

    for (const it of singleItems) {
      const h = it.horses[0];
      const key = `${it.raceNo}-${h}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const reasons = [`${it.poolLabel}真實 EV ${formatSignedPct(it.ev)}`];
      if (it.flowSignal === "steam") reasons.push("🔥熱捧");
      if (it.prepAlert?.readiness === "red") reasons.push("🔴操試警示");
      else if (it.prepAlert?.readiness === "green") reasons.push("🟢操試充足");
      out.push({
        raceNo: it.raceNo,
        horseNo: h,
        selectionText: it.selectionText,
        pool: it.pool,
        pModel: it.pModel,
        odds: it.odds,
        ev: it.ev,
        adviceTier: it.adviceTier || "core",
        isPlayableFill: Boolean(it.isPlayableFill),
        prepAlert: it.prepAlert || null,
        reasons,
        fromOfficialAdvice: true,
      });
      if (out.length >= maxItems) return out;
    }

    const comboItems = official
      .filter((it) => it.pool === "QIN" || it.pool === "QPL")
      .sort((a, b) => (b.ev || 0) - (a.ev || 0));
    for (const it of comboItems) {
      for (const h of (it.horses || [])) {
        const key = `${it.raceNo}-${h}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const reasons = [`${it.poolLabel}組合 ${it.selectionText.split(" ")[0]} · 真實 EV ${formatSignedPct(it.ev)}`];
        if (it.prepAlert?.readiness === "red") reasons.push("🔴操試警示");
        else if (it.prepAlert?.readiness === "green") reasons.push("🟢操試充足");
        out.push({
          raceNo: it.raceNo,
          horseNo: h,
          selectionText: `#${h}`,
          pool: it.pool,
          pModel: it.pModel,
          odds: it.odds,
          ev: it.ev,
          adviceTier: it.adviceTier || "core",
          isPlayableFill: Boolean(it.isPlayableFill),
          prepAlert: it.prepAlert || null,
          reasons,
          fromOfficialAdvice: true,
        });
        if (out.length >= maxItems) return out;
      }
    }
    return out;
  }

  /**
   * 派生單場「cal-v2 賠率與值博速覽榜」（SSOT）：供工作台「賠率與值博」分頁直接取用，
   * 杜絕 UI 層自算未收縮 V9 - implied 與主引擎矛盾。
   */
  function deriveRaceMarketBoard(input = {}, raceNo, advicePlan = null, userOpts = {}) {
    if (isShadowPlan(advicePlan)) return [];
    const baseOpts = advicePlan?.calibration?.version === CALIBRATION_V2_LEGACY.version
      ? optionsForCalibration(CALIBRATION_V2_LEGACY)
      : DEFAULT_OPTIONS;
    const opts = { ...baseOpts, ...userOpts };
    const topK = Number.isInteger(userOpts.topK) ? userOpts.topK : 4;
    const rno = Number(raceNo);
    const race = (input.meeting?.races || []).find((r) => Number(r.no ?? r.raceNo) === rno);
    if (!race) return [];
    const entries = Array.isArray(race.entries) ? race.entries : [];
    const liveCtx = resolveLiveRaceAdjust(input.liveAdjust, rno);
    const liveRace = liveCtx.runnersMap;
    const v9Probs = raceProbMap(input.v9, rno) || {};
    const v10Probs = raceProbMap(input.v10Shadow, rno) || {};
    const hasV10 = Object.keys(v10Probs).length > 0;
    const activeEntries = entries.filter((e) => isActiveRaceEntry(e, liveCtx));
    const book = adviceMarketForRace(input, rno, advicePlan);
    const flowRunners = book.flowRunners;
    const winMkt = buildPoolMarketMap(book.context, rno, 'WIN', 1, {includeQuoteTime: opts.includeQuoteTime});

    const rawWinMap = new Map();
    for (const entry of activeEntries) {
      const no = runnerNoOf(entry);
      const live = liveRace[String(no)] || null;
      const p9Raw = finite(live?.pWin) ? live.pWin : Number(v9Probs[String(no)]?.pWin);
      const p10Raw = hasV10 ? Number(v10Probs[String(no)]?.pWin) : NaN;
      if (!finite(p9Raw) || (hasV10 && !finite(p10Raw))) continue;
      rawWinMap.set(no, hasV10 ? (p9Raw + p10Raw) / 2 : p9Raw);
    }
    const calWinMap = shrinkRaceWinProbs(rawWinMap, winMkt, opts.winModelShrinkAlpha);

    const betByHorse = new Map();
    for (const it of (advicePlan?.items || [])) {
      if (Number(it.raceNo) !== rno || !isOfficialItem(it) || it.budgetCapped) continue;
      for (const h of (it.horses || [])) {
        const cur = betByHorse.get(h) || { pools: [], maxEv: -Infinity };
        if (!cur.pools.includes(it.poolLabel)) cur.pools.push(it.poolLabel);
        if (finite(it.ev) && it.ev > cur.maxEv) cur.maxEv = it.ev;
        betByHorse.set(h, cur);
      }
    }
    const driftByHorse = new Set();
    const fillByHorse = new Set();
    for (const w of (advicePlan?.watchlist || [])) {
      if (Number(w.raceNo) === rno && w.adviceTier === "fill") {
        for (const h of w.horses) fillByHorse.add(h);
      }
      if (Number(w.raceNo) === rno && w.driftGuarded) {
        for (const h of (w.horses || [])) driftByHorse.add(h);
      }
    }

    const rows = activeEntries.map((entry) => {
      const no = runnerNoOf(entry);
      const pCal = calWinMap.get(no) ?? null;
      const pRaw = rawWinMap.get(no) ?? null;
      const mkt = winMkt.get(no) || null;
      const odds = mkt && finite(mkt.odds) ? mkt.odds : null;
      const implied = mkt && finite(mkt.implied) ? mkt.implied : null;
      const ev = finite(pCal) && finite(odds) ? pCal * odds - 1 : null;
      const flow = flowRunners[String(no)] || null;
      const betInfo = betByHorse.get(no) || null;
      const live = liveRace[String(no)] || null;
      const hasLiveAdjust = finite(live?.pWin);
      const sourceMode = hasV10
        ? (hasLiveAdjust ? "dual_live" : "dual")
        : (hasLiveAdjust ? "single_live" : "single");

      let status = "skip";
      let statusLabel = "觀望";
      let rankGroup = 3;
      if (betInfo) {
        status = "bet";
        statusLabel = `✓核心·${betInfo.pools.join("/")}`;
        rankGroup = 0;
      } else if (driftByHorse.has(no)) {
        status = "drift_guarded";
        statusLabel = "❄急冷避險";
        rankGroup = 1;
      } else if (finite(pCal) && finite(ev) && finite(odds) && pCal >= opts.winMinProb && ev >= opts.winMinEv && odds > opts.winMaxOdds) {
        status = "odds_capped";
        statusLabel = `>${opts.winMaxOdds}x攔截`;
        rankGroup = 2;
      } else if (fillByHorse.has(no)) {
        statusLabel = "觀望 · 補位觀察 $0";
      }

      return {
        raceNo: rno,
        horseNo: no,
        name: runnerNameOf(entry),
        pCal,
        pRaw,
        odds,
        implied,
        breakEvenProb: finite(odds) && odds > 1 ? 1 / odds : null,
        ...(opts.includeQuoteTime && {quoteTime: mkt?.quoteTime ?? null}),
        ev: betInfo && finite(betInfo.maxEv) && (!finite(ev) || betInfo.maxEv > ev) ? betInfo.maxEv : ev,
        winEv: ev,
        sourceMode,
        hasLiveAdjust,
        flowSignal: flow?.signal || null,
        flowBadge: flow?.badgeText || null,
        status,
        statusLabel,
        betPools: betInfo ? betInfo.pools : [],
        rankGroup,
      };
    });

    rows.sort((a, b) => {
      if (a.rankGroup !== b.rankGroup) return a.rankGroup - b.rankGroup;
      if (a.rankGroup === 0) return (b.ev ?? -99) - (a.ev ?? -99);
      return (b.pCal ?? -1) - (a.pCal ?? -1) || a.horseNo - b.horseNo;
    });
    return rows.slice(0, topK);
  }

  /**
   * 派生單場「連贏／位置Q 狀態對照」（正式出擊 vs 觀察候補），供卡片共振框同步顯示。
   */
  function deriveRaceQuinellaView(plan, raceNo, { topK = 3 } = {}) {
    if (!plan || isShadowPlan(plan)) return [];
    const rno = Number(raceNo);
    const bets = (plan.items || [])
      .filter((it) => isOfficialItem(it) && !it.budgetCapped && Number(it.raceNo) === rno && (it.pool === "QIN" || it.pool === "QPL"))
      .map((it) => ({ ...it, status: "bet" }));
    const watch = (plan.watchlist || [])
      .filter((it) => Number(it.raceNo) === rno && (it.pool === "QIN" || it.pool === "QPL"))
      .map((it) => ({ ...it, status: "watchlist" }));
    return [...bets, ...watch].slice(0, topK);
  }

  /**
   * 統一校準口徑摘要文字（供新版與經典工作台共用，避免任何頁面硬編碼舊門檻）。
   */
  function formatCalibrationSummaryText(cal = CALIBRATION_V2) {
    const c = cal || CALIBRATION_V2;
    const winLo = c.winMinOdds ?? DEFAULT_OPTIONS.winMinOdds;
    const winHi = c.winMaxOdds ?? DEFAULT_OPTIONS.winMaxOdds;
    const plaLo = c.plaMinOdds ?? DEFAULT_OPTIONS.plaMinOdds;
    const plaHi = c.plaMaxOdds ?? DEFAULT_OPTIONS.plaMaxOdds;
    const pairHi = c.qplMaxOdds ?? DEFAULT_OPTIONS.qplMaxOdds;
    const evPct = Math.round((c.minEv ?? DEFAULT_OPTIONS.winMinEv) * 100);
    const pairEvPct = Math.round((c.qplMinEvEdge ?? c.minEv ?? DEFAULT_OPTIONS.qplMinEvEdge) * 100);
    return `四池收縮 α=${(c.winModelShrinkAlpha ?? 0.4).toFixed(2)}（Harville γ=${(c.harvillePlaceGamma ?? 0.95).toFixed(2)}）· 獨贏 ${winLo}–${winHi}x · 位置 ${plaLo}–${plaHi}x · 位置Q/連贏 ≤${pairHi}x（連贏 >${c.qinMaxOdds ?? pairHi}x 不追高轉位置Q／$0觀察）· 真實 EV ≥ +${evPct}%／+${pairEvPct}%（0 負 EV 滲漏）`;
  }

  /**
   * 派生單匹馬在當場之統一 SSOT 投注建議狀態（供馬簿詳情彈窗與卡片徽章使用）。
   */
  function deriveRunnerAdviceStatus(input = {}, advicePlan = null, raceNo, horseNo) {
    if (!advicePlan || isShadowPlan(advicePlan)) return null;
    const rno = Number(raceNo);
    const hno = Number(horseNo);
    const items = (advicePlan.items || []).filter((it) => isOfficialItem(it) && Number(it.raceNo) === rno && (it.horses || []).includes(hno));
    const watch = (advicePlan.watchlist || []).filter((w) => Number(w.raceNo) === rno && (w.horses || []).includes(hno));
    const board = deriveRaceMarketBoard(input, rno, advicePlan, { topK: 30 });
    const row = board.find((r) => Number(r.horseNo) === hno) || null;
    const activeItems = items.filter((it) => it.enabled && it.stakeHkd > 0);
    const totalStakeHkd = activeItems.reduce((s, it) => s + it.stakeHkd, 0);
    const hasFill = watch.some((it) => it.adviceTier === "fill");
    const oddsCapped = row?.status === "odds_capped" || watch.some((w) => w.oddsCapped);
    const driftGuarded = row?.status === "drift_guarded" || watch.some((w) => w.driftGuarded);
    const status = items.length ? "bet" : (driftGuarded ? "drift_guarded" : (oddsCapped ? "odds_capped" : "skip"));
    return {
      raceNo: rno,
      horseNo: hno,
      status,
      adviceTier: items.length ? "core" : (hasFill ? "fill" : null),
      items,
      activeItems,
      totalStakeHkd,
      watch,
      pCal: row?.pCal ?? null,
      odds: row?.odds ?? null,
      breakEvenProb: row?.breakEvenProb ?? (finite(row?.odds) && row.odds > 1 ? 1 / row.odds : null),
      winEv: row?.winEv ?? null,
      oddsCapped,
      driftGuarded,
      calibration: advicePlan.calibration || CALIBRATION_V2,
    };
  }

  // V10.2 P3: compare complete raw fields, never live-adjusted or market-shrunk scores.
  function deriveV102Diagnostics({ date, meeting, v9, v10Shadow, postrace } = {}, raceNo) {
    const source = meeting?.source;
    const raceId = `${source?.meetingId}-R${raceNo}`;
    const unique = (rows, key) => {
      const found = Array.isArray(rows) ? rows.filter(r => Number(r?.[key]) === raceNo) : [];
      return found.length === 1 ? found[0] : null;
    };
    const race = unique(meeting?.races, "no");
    const venue = ({ HAPPY_VALLEY: "HV", SHA_TIN: "ST" })[race?.venue] ?? race?.venue;
    const aligned = (...rows) => matchesSimulationIdentity([source, ...rows], { raceNo }, { date });
    if (!date || source?.meetingDate !== date || !source.meetingId || !Number.isInteger(raceNo) || raceNo < 1 ||
        !Array.isArray(race?.entries) || (race.id && race.id !== raceId) || !aligned({ ...race, venue })) return null;
    const field = race.entries.filter(e => !isWithdrawal(e)).map(runnerNoOf);
    if (field.length < 4 || new Set(field).size !== field.length ||
        field.some(no => !Number.isSafeInteger(no) || no < 1)) return null;

    function rank(model, version) {
      const row = unique(model?.races, "raceNo");
      const probs = row?.probabilities;
      if (model?.meetingDate !== date || !version.test(model.modelShort) || row?.raceId !== raceId ||
          !aligned(model, row) || !probs || Array.isArray(probs) || Object.keys(probs).length !== field.length ||
          (row.starterCount != null && row.starterCount !== field.length) ||
          field.some(no => !Object.hasOwn(probs, no) || adviceProbabilities(probs[no]).pWin === null ||
            (probs[no].horseNo != null && Number(probs[no].horseNo) !== no))) return null;
      const total = field.reduce((sum, no) => sum + probs[no].pWin, 0);
      if (!(total > 0)) return null;
      const compare = (a, b) => probs[b].pWin - probs[a].pWin || a - b;
      const order = field.toSorted ? field.toSorted(compare) : [...field].sort(compare);
      return { order, gap: (probs[order[2]].pWin - probs[order[3]].pWin) / total };
    }
    const base = rank(v9, /^V9(?:\.0)?$/i);
    if (!base) return null;
    const shadow = rank(v10Shadow, /^V10\.1(?:-full)?$/i);
    const fourth = base.order[3];
    const close = base.gap <= 0.01 + Number.EPSILON;
    const supported = shadow ? shadow.order.slice(0, 3).includes(fourth) : null;
    const triggered = close || supported; // Unknown, not a negative, when the shadow is missing.
    const candidates = triggered === null ? null : base.order.slice(0, triggered ? 4 : 3);
    const ranks = base.order.map((horseNo, i) => ({
      horseNo, v9: i + 1, v101: shadow ? shadow.order.indexOf(horseNo) + 1 : null,
    }));
    const report = {
      raceNo, ranks, fourth, gap: base.gap, close, supported, triggered, candidates,
      adviceTier: "research", stakeHkd: 0, result: null,
    };

    // Only attach outcomes after selection. Never infer a runner-up from array order.
    const record = unique(postrace?.races, "raceNo");
    const snapshot = record?.resultSnapshot;
    if (postrace?.date !== date || snapshot?.raceId !== raceId || !aligned(postrace, record, snapshot) ||
        !["final", "dead_heat"].includes(snapshot.status) || !Array.isArray(snapshot.placings)) return report;
    const placed = position => snapshot.placings.filter(p => p?.position === position).map(p => p.horseNo);
    const winners = placed(1);
    const seconds = placed(2);
    const top = [...winners, ...seconds];
    if (!winners.length || top.some(no => !field.includes(no)) || new Set(top).size !== top.length ||
        (winners.length > 1 && seconds.length)) return report;
    function coverage(picks) {
      if (!picks) return null;
      const winCount = winners.filter(no => picks.includes(no)).length;
      const second = seconds.length ? seconds.some(no => picks.includes(no)) : null;
      return { win: winCount > 0, second, qin: winners.length > 1 ? winCount >= 2
        : second === null ? null : winCount > 0 && second };
    }
    report.result = {
      winners, seconds, capturedAt: record.capturedAt,
      top3: coverage(base.order.slice(0, 3)), plus: coverage(candidates),
    };
    return report;
  }

  // Return plain text for both workbenches; the UI escapes each line.
  function formatV102Diagnostics(input, { raceNo, horseNo, confirmation } = {}) {
    const races = input?.meeting?.races;
    if (!Array.isArray(races)) return [];
    const reports = races.filter(r => r && (raceNo == null || r.no === raceNo))
      .map(r => deriveV102Diagnostics(input, r.no)).filter(Boolean);
    if (!reports.length) return [];
    const lines = ["只比較原始勝率排名與候選覆蓋，不代表賽前鎖定或實際投注。"];
    if (raceNo == null && confirmation?.schemaVersion === "prospective-confirmation-v1") {
      const { cleanProgress, targets, shadowSummary, retroactiveSummary } = confirmation;
      const groups = [];
      function progress(label, days, count, target) {
        if (![days, count].every(n => Number.isInteger(n) && n >= 0)) return;
        const goal = key => Number.isInteger(target?.[key]) ? `/${target[key]}` : "";
        groups.push(`${label} ${days}${goal("meetings")} 日 · ${count}${goal("races")} 場`);
      }
      progress("乾淨前瞻", cleanProgress?.meetings, cleanProgress?.races, targets);
      const paired = shadowSummary?.clean?.v10_1_trial_v3;
      progress("V10.1 配對", paired?.meetingCount, paired?.raceCount, targets);
      progress("回溯（不計確認）", retroactiveSummary?.meetingCount, retroactiveSummary?.raceCount);
      if (groups.length) lines.push(groups.join("｜") + (confirmation.generatedAt ? ` · 更新 ${confirmation.generatedAt}` : ""));
    }
    for (const d of reports) {
      const { ranks, fourth, supported, triggered, result } = d;
      const rankText = r => `#${r.horseNo} V9 第${r.v9}${r.v101 ? ` → V10.1 第${r.v101}` : ""}`;
      const focus = ranks.find(r => r.horseNo === Number(horseNo));
      const changes = ranks.filter(r => r.v101 && r.v101 !== r.v9 && Math.min(r.v101, r.v9) <= 3);
      const diff = supported === null ? "V10.1 缺失或不匹配" :
        changes.length ? `前三分歧：${changes.map(rankText).join("、")}` : "兩模型前三同序";
      const reason = `第三、四差 ${(d.gap * 100).toFixed(3)} 個百分點（${d.close ? "≤" : ">"} 1）` +
        (supported === null ? "" : `，${supported ? "獲" : "未獲"}影子前三支持`);
      const status = triggered === null ? "3+1 待確認" : triggered ? "3+1 觀察 $0" : "未觸發 3+1";
      const heading = [`R${d.raceNo}`, focus && rankText(focus),
        `V9 前三 ${ranks.slice(0, 3).map(r => `#${r.horseNo}`).join("、")}`, diff];
      const parts = [heading.filter(Boolean).join("｜"), `第四 #${fourth}：${status}，${reason}`];
      if (result) {
        const { winners, seconds, top3, plus } = result;
        const describe = no => rankText(ranks.find(r => r.horseNo === no));
        const outcome = c => [
          c.win ? "覆蓋頭馬" : "漏選頭馬",
          c.second == null ? "" : c.second ? "覆蓋亞軍" : "漏選亞軍",
          c.qin == null ? "" : c.qin ? "覆蓋連贏" : "漏選連贏",
        ].filter(Boolean).join("、");
        const finish = [`賽後${winners.length > 1 ? "平頭" : ""}頭馬 ${winners.map(describe).join("、")}`];
        if (winners.length > 1) finish.push("無獨立亞軍");
        else if (seconds.length) finish.push(`亞軍 ${seconds.map(describe).join("、")}`);
        parts.push(finish.join("｜"), `V9 前三：${outcome(top3)}` + (triggered ? `｜3+1：${outcome(plus)}` : ""));
        if (raceNo != null && result.capturedAt) parts.push(`賽果擷取 ${result.capturedAt}`);
      }
      lines.push(parts.join("\n"));
    }
    const times = [input.v9.generatedAt && `V9 ${input.v9.generatedAt}`,
      reports.some(d => d.supported !== null) && input.v10Shadow.generatedAt && `V10.1 ${input.v10Shadow.generatedAt}`];
    if (times.some(Boolean)) lines.push(`模型產生時間：${times.filter(Boolean).join(" · ")}`);
    return lines;
  }

  /**
   * 靜態頁／開跑前數小時專用「最新快照基準預覽（唯讀參考，非即時下單價）」。
   * 僅於即時瀏覽當日或未來賽日（`input.decisionAt === undefined`）且至少有一場未開跑賽事
   * 因 180 秒保護排除過期報價時啟用；100% 複用 `buildMeetingAdvicePlan`（cal-v2.1-steady3x、V9.0 主力鎖定），
   * 所有回傳項目皆標註 `isSnapshotPreview: true` 與 `readOnly: true`，絕不計入正式注單。
   */
  function buildSnapshotPreviewPlan(input = {}, userOpts = {}) {
    if (!input || input.decisionAt !== undefined) return null;
    const liveDecision = officialDecision(input);
    if (typeof liveDecision !== "string") return null;
    const nowCutoff = adviceInstant(liveDecision);
    if (nowCutoff === null) return null;
    const meeting = input.meeting;
    const races = Array.isArray(meeting?.races) ? meeting.races : [];
    const snaps = input.context?.snapshots;
    if (!races.length || !Array.isArray(snaps) || !snaps.length) return null;

    const maxAgeNs = BigInt(CALIBRATION_V2.maxQuoteAgeSeconds) * 1000000000n;
    const decisionByRace = {};
    const raceSnapshotAt = {};
    let staleRaceCount = 0;
    let staleExcludedCount = 0;
    let earliestSnapMs = Infinity;
    let latestSnapMs = -Infinity;

    for (const race of races) {
      const rno = Number(race?.no ?? race?.raceNo);
      if (!Number.isInteger(rno) || rno < 1) continue;
      let start = raceStart(input, rno);
      const rSnaps = snapshotsForRace(snaps, rno);
      for (const snap of rSnaps) {
        if (Number(snap?.raceNo) !== rno || !["WIN", "PLA", "QIN", "QPL"].includes(snap.pool)) continue;
        const ev = adviceInstant(snap.eventAt);
        if (ev !== null && (start === null || ev < start)) start = ev;
      }
      if (start === null || nowCutoff >= start) continue;

      const latestPerSel = new Map();
      for (const snap of rSnaps) {
        if (Number(snap?.raceNo) !== rno || !["WIN", "PLA", "QIN", "QPL"].includes(snap.pool)) continue;
        const key = snap.pool === "WIN" || snap.pool === "PLA"
          ? /^horse-(\d+)$/.exec(snap.selectionKey)?.[1] : parsePairSelectionKey(snap.selectionKey);
        if (!key) continue;
        const { capturedAt = snap.asOf, asOf = capturedAt } = snap;
        const at = adviceInstant(capturedAt);
        const eff = asOf === capturedAt ? at : adviceInstant(asOf);
        if (at === null || eff === null) continue;
        const clocks = [at, eff];
        for (const clock of [snap.receivedAt, snap.generatedAt]) {
          if (clock !== undefined) clocks.push(adviceInstant(clock));
        }
        if (clocks.includes(null) || clocks.some(t => t > nowCutoff || t >= start)) continue;
        if (snap.status !== "available" || (snap.quote?.status != null && snap.quote.status !== "available") ||
            (snap.quote?.value?.status != null && !["available", "official"].includes(snap.quote.value.status)) ||
            extractSnapshotOdds(snap) === null) continue;
        const id = `${snap.pool}:${key}`;
        const prev = latestPerSel.get(id);
        if (prev && prev.at >= at) continue;
        const maxClock = clocks.reduce((m, t) => (t > m ? t : m), at);
        const minPriceClock = eff < at ? eff : at;
        if (maxClock - minPriceClock > maxAgeNs) continue;
        const iso = snap.receivedAt && adviceInstant(snap.receivedAt) === maxClock
          ? snap.receivedAt
          : (snap.generatedAt && adviceInstant(snap.generatedAt) === maxClock ? snap.generatedAt : capturedAt);
        latestPerSel.set(id, { at, maxClock, iso, priceIso: capturedAt, pool: snap.pool });
      }

      let latestEligibleNs = null;
      let latestEligibleIso = null;
      let latestPriceIso = null;
      let raceHasFresh = false;
      let raceStaleCount = 0;
      for (const entry of latestPerSel.values()) {
        if (nowCutoff - entry.at <= maxAgeNs) raceHasFresh = true;
        else raceStaleCount++;
        if (entry.pool === "WIN" || entry.pool === "PLA") {
          if (latestEligibleNs === null || entry.maxClock > latestEligibleNs) {
            latestEligibleNs = entry.maxClock;
            latestEligibleIso = entry.iso;
            latestPriceIso = entry.priceIso;
          }
        }
      }
      if (!latestEligibleIso) continue;
      if (raceStaleCount > 0 && !raceHasFresh) {
        staleRaceCount++;
        staleExcludedCount += raceStaleCount;
      }
      decisionByRace[rno] = latestEligibleIso;
      raceSnapshotAt[rno] = latestPriceIso || latestEligibleIso;
      const ms = Date.parse(raceSnapshotAt[rno]);
      if (finite(ms)) {
        if (ms < earliestSnapMs) earliestSnapMs = ms;
        if (ms > latestSnapMs) latestSnapMs = ms;
      }
    }

    if (staleRaceCount === 0 || !Object.keys(decisionByRace).length) return null;

    const previewOpts = { ...userOpts, minPlayableRaces: 0 };
    const rawPreview = buildMeetingAdvicePlan({ ...input, decisionAt: decisionByRace }, previewOpts);
    const allocated = allocateStakes(rawPreview, {
      totalBudget: userOpts.totalBudget ?? DEFAULT_OPTIONS.totalBudget,
      mode: userOpts.mode ?? DEFAULT_OPTIONS.mode,
      disabledIds: [],
    });
    const markReadOnly = row => ({
      ...row,
      isSnapshotPreview: true,
      readOnly: true,
      snapshotAt: raceSnapshotAt[row.raceNo] || null,
    });
    return {
      ...allocated,
      isSnapshotPreview: true,
      readOnly: true,
      generatedAt: liveDecision,
      staleRaceCount,
      staleExcludedCount,
      raceSnapshotAt,
      snapshotRange: {
        earliest: finite(earliestSnapMs) ? new Date(earliestSnapMs).toISOString() : null,
        latest: finite(latestSnapMs) ? new Date(latestSnapMs).toISOString() : null,
      },
      items: (allocated.items || []).map(markReadOnly),
      watchlist: (allocated.watchlist || []).map(markReadOnly),
    };
  }

  /**
   * 輸出可一鍵複製之純文字注單。
   */
  function formatAdviceSlipText(plan) {
    if (isShadowPlan(plan) || plan?.isSnapshotPreview) return "";
    const modeNames = { flat: "平注 1u", tiered: "信心分級 1u–2u", capped: "保守比例封頂" };
    const cal = plan.calibration || CALIBRATION_V2;
    const reserveHkd = finite(plan.unspentReserveHkd) ? plan.unspentReserveHkd : Math.max(0, (plan.budget || 0) - (plan.totalStakedHkd || 0));
    const lines = [
      `【谷研統一校準模擬注單】${plan.date || ""} ${plan.venue || ""}`.trim(),
      `校準口徑：${formatCalibrationSummaryText(cal)}`,
      `預算：HK$${plan.budget}｜模式：${modeNames[plan.mode] || plan.mode}｜正式出擊：${plan.betRaceCount} 場 / ${plan.activeCount} 注（投入 HK$${plan.totalStakedHkd} · 保留現金 HK$${reserveHkd}）｜觀望：${plan.skipRaceCount} 場｜停損提醒：HK$${plan.stopLossHkd}`,
      "",
    ];
    const activeByRace = new Map();
    for (const it of (plan.items || [])) {
      if (!isOfficialItem(it) || !it.enabled || it.stakeHkd <= 0) continue;
      if (!activeByRace.has(it.raceNo)) activeByRace.set(it.raceNo, []);
      activeByRace.get(it.raceNo).push(it);
    }
    for (const rs of (plan.raceSummaries || [])) {
      const list = activeByRace.get(rs.raceNo) || [];
      if (!list.length) {
        lines.push(`第 ${String(rs.raceNo).padStart(2, "0")} 場：觀望／棄場`);
        continue;
      }
      const rSum = list.reduce((s, it) => s + it.stakeHkd, 0);
      lines.push(`第 ${String(rs.raceNo).padStart(2, "0")} 場（小計 HK$${rSum}）：`);
      for (const it of list) {
        const oddsTxt = finite(it.odds) ? ` @${it.odds.toFixed(1)}` : "";
        const beTxt = finite(it.odds) && it.odds > 1 ? ` [校準 ${(it.pModel * 100).toFixed(1)}% vs 打和 ${(100 / it.odds).toFixed(1)}%]` : "";
        const evTxt = finite(it.ev) ? ` [真實EV ${formatSignedPct(it.ev)}]` : "";
        lines.push(`  - [${it.poolLabel}] ${it.selectionText}${oddsTxt}${beTxt}${evTxt} → HK$${it.stakeHkd}`);
      }
    }
    const watch = (plan.watchlist || []).filter(w => w.adviceTier !== "fill" && !w.isPlayableFill);
    if (watch.length) {
      lines.push("");
      lines.push(`待核驗／避險候補（$0 預算，共 ${watch.length} 組）：`);
      for (const w of watch.slice(0, 6)) {
        const tag = w.oddsCapped ? ` >${cal.qinMaxOdds ?? 6.5}x不追高 @${finite(w.odds) ? w.odds.toFixed(1) : "—"}` : (w.driftGuarded ? " 急冷避險" : "");
        lines.push(`  · R${String(w.raceNo).padStart(2, "0")} [${w.poolLabel}] ${w.selectionText} (${(w.pModel * 100).toFixed(1)}%${tag})`);
      }
    }
    if (plan.settlementSummary?.settledCount > 0) {
      const ss = plan.settlementSummary;
      lines.push("");
      lines.push(`賽後模擬結算：已結算 ${ss.settledCount} 注（中 ${ss.wonCount} 注）｜投入 HK$${ss.settledStakedHkd}｜派彩 HK$${ss.settledReturnHkd}｜淨盈虧 ${ss.netProfitHkd >= 0 ? "+" : ""}HK$${ss.netProfitHkd}（ROI ${ss.roiPct >= 0 ? "+" : ""}${ss.roiPct}%）`);
    }
    lines.push("");
    lines.push("※ 研究模擬與自訂預算分配工具；2,543 場歷史回測尚未證明穩定正報酬，不構成保證盈利建議。");
    return lines.join("\n");
  }

  return {
    ...(typeof module === "object" && module.exports ? { buildShadowResearch } : {}),
    CALIBRATION_V3,
    CALIBRATION_V2_2,
    CALIBRATION_V2,
    CALIBRATION_V2_LEGACY,
    CALIBRATION_V1,
    DEFAULT_OPTIONS,
    isAvailableSnapshotQuote,
    validatePayoutModel,
    resolveTimeBucket,
    resolveOddsBand,
    resolveFlowRegime,
    estimateFinalPayout,
    adjustProbForDrift,
    computeV22Sizing,
    buildV22SnapshotTimeline,
    formatSignedPct,
    formatCalibrationSummaryText,
    deriveRunnerAdviceStatus,
    normalizeAdviceInput,
    buildPoolMarketMap,
    buildPairMarketMap,
    shrinkRaceWinProbs,
    shrinkBinaryProb,
    computeHarvilleQinProb,
    computeHarvilleQplProb,
    computeSingleBetCapHkd,
    prepareUiAdviceInput,
    adviceMarketForRace,
    adviceFlowForRace,
    createAdviceRefresh,
    isOfficialItem,
    buildMeetingAdvicePlan,
    buildMeetingAdviceShadow,
    buildSnapshotPreviewPlan,
    allocateStakes,
    allocateStakesChronological,
    settleAdvicePlan,
    settleAdviceSimulation,
    deriveFocusRunners,
    hasUnmodelledQuotes,
    deriveRaceMarketBoard,
    deriveRaceQuinellaView,
    deriveV102Diagnostics,
    formatV102Diagnostics,
    formatAdviceSlipText,
  };
});
