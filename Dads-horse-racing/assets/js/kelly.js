/* Pure-JS Fractional Kelly Criterion staking engine (research-only, fail-closed).
 * Dual browser (window.KellyEngine) and CommonJS export, zero external dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.KellyEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  const VERSION = "kelly-engine-v1";
  const COMPOSITE_POOLS = new Set(["QIN", "QPL", "FCT", "TCE", "TRI", "FF", "QTT"]);
  const DEFAULT_CONFIG = Object.freeze({
    fraction: 0.25,          // 1/4 Kelly default
    minEdge: 0.05,           // Require >= +5% EV (p * odds - 1 >= 0.05)
    minProb: 0.03,           // Avoid extreme longshot estimation noise
    maxSingleFraction: 0.02, // Single bet cap: 2% of bankroll
    maxRaceFraction: 0.05,   // Total race exposure cap: 5% of bankroll
    unitCents: 1000,         // HK$10 minimum unit (1000 cents)
  });

  const finite = (v) => typeof v === "number" && Number.isFinite(v);

  function normalizeConfig(override = {}) {
    const pick = (key, lo, hi) => {
      const raw = override[key];
      const val = raw === undefined ? DEFAULT_CONFIG[key] : Number(raw);
      if (!Number.isFinite(val)) return DEFAULT_CONFIG[key];
      return Math.min(Math.max(val, lo), hi);
    };
    const maxSingleFraction = pick("maxSingleFraction", 0.001, 0.25);
    const maxRaceFraction = Math.max(maxSingleFraction, pick("maxRaceFraction", 0.001, 0.5));
    const unitRaw = override.unitCents === undefined ? DEFAULT_CONFIG.unitCents : Math.round(Number(override.unitCents));
    return Object.freeze({
      fraction: pick("fraction", 0.05, 1.0),
      minEdge: pick("minEdge", 0.0, 1.0),
      minProb: pick("minProb", 0.005, 0.5),
      maxSingleFraction,
      maxRaceFraction,
      unitCents: Number.isSafeInteger(unitRaw) && unitRaw >= 100 ? unitRaw : DEFAULT_CONFIG.unitCents,
    });
  }

  function evaluateOption(option = {}, configOverride = {}) {
    const cfg = normalizeConfig(configOverride);
    const pool = String(option.pool || "WIN").toUpperCase();
    const prob = Number(option.probability);
    const odds = Number(option.decimalOdds);
    const cal = option.calibrationStatus || "uncalibrated";
    const method = option.method || (COMPOSITE_POOLS.has(pool) ? "unknown" : "marginal");

    const base = {
      key: option.key ?? String(option.horseNo ?? ""),
      label: option.label || "",
      pool,
      probability: finite(prob) ? prob : null,
      decimalOdds: finite(odds) ? odds : null,
      impliedProb: finite(odds) && odds > 1 ? 1 / odds : null,
      edge: null,
      fullKelly: 0,
      fractionalKelly: 0,
      cappedFraction: 0,
      eligible: false,
      reason: null,
    };

    if (option.stale === true || cal === "stale") {
      return { ...base, reason: "stale_data" };
    }
    if (cal !== "validated") {
      return { ...base, reason: "uncalibrated_model" };
    }
    if (COMPOSITE_POOLS.has(pool) && !["joint", "monte_carlo"].includes(method)) {
      return { ...base, reason: "missing_joint_probability" };
    }
    if (!finite(odds) || odds <= 1.0) {
      return { ...base, reason: "invalid_or_missing_odds" };
    }
    if (!finite(prob) || prob <= 0 || prob >= 1) {
      return { ...base, reason: "invalid_probability" };
    }

    const impliedProb = 1 / odds;
    const edge = prob * odds - 1;
    const netOdds = odds - 1;
    const fullKelly = edge > 0 ? edge / netOdds : 0;
    const fractionalKelly = fullKelly * cfg.fraction;

    if (prob < cfg.minProb) {
      return { ...base, impliedProb, edge, fullKelly, fractionalKelly: 0, reason: "below_min_prob" };
    }
    if (edge < cfg.minEdge) {
      return {
        ...base,
        impliedProb,
        edge,
        fullKelly,
        fractionalKelly: 0,
        reason: edge <= 0 ? "negative_ev" : "below_min_edge",
      };
    }

    const cappedFraction = Math.min(fractionalKelly, cfg.maxSingleFraction);
    return {
      ...base,
      impliedProb,
      edge,
      fullKelly,
      fractionalKelly,
      cappedFraction,
      eligible: cappedFraction > 0,
      reason: cappedFraction < fractionalKelly ? "single_cap_applied" : "eligible",
    };
  }

  function allocateRace(input = {}) {
    const cfg = normalizeConfig(input.config || {});
    const bankrollCents = Math.round(Number(input.bankrollCents));
    const options = Array.isArray(input.options) ? input.options : [];
    const raceCal = input.calibrationStatus || "validated";

    const fail = (status, reason) => Object.freeze({
      version: VERSION,
      status,
      reason,
      config: cfg,
      bankrollCents: Number.isSafeInteger(bankrollCents) && bankrollCents > 0 ? bankrollCents : 0,
      totalStakeCents: 0,
      totalExposureFraction: 0,
      expectedEvCents: 0,
      raceCapScaled: false,
      allocations: [],
    });

    if (input.stale === true || raceCal === "stale") {
      return fail("unavailable", "stale_market_or_model");
    }
    if (raceCal !== "validated") {
      return fail("unavailable", "uncalibrated_model");
    }
    if (!Number.isSafeInteger(bankrollCents) || bankrollCents < cfg.unitCents) {
      return fail("unavailable", "invalid_bankroll");
    }
    if (!options.length) {
      return fail("unavailable", "no_options_or_odds");
    }

    const evaluated = options.map((opt) => evaluateOption(opt, cfg));
    const validOddsCount = evaluated.filter((e) => e.decimalOdds !== null && e.decimalOdds > 1).length;
    if (validOddsCount === 0) {
      return fail("unavailable", "missing_verified_odds");
    }

    const eligible = evaluated.filter((e) => e.eligible);
    if (!eligible.length) {
      return Object.freeze({
        version: VERSION,
        status: "no_positive_edge",
        reason: "no_option_meets_edge_threshold",
        config: cfg,
        bankrollCents,
        totalStakeCents: 0,
        totalExposureFraction: 0,
        expectedEvCents: 0,
        raceCapScaled: false,
        allocations: evaluated.map((e) => ({
          ...e,
          finalFraction: 0,
          stakeCents: 0,
          expectedEvCents: 0,
        })),
      });
    }

    const sumCapped = eligible.reduce((s, e) => s + e.cappedFraction, 0);
    const scale = sumCapped > cfg.maxRaceFraction ? cfg.maxRaceFraction / sumCapped : 1.0;
    const raceCapScaled = scale < 1.0 - 1e-12;
    const maxRaceStakeCents = Math.floor(bankrollCents * cfg.maxRaceFraction);

    let runningStake = 0;
    const allocations = evaluated.map((e) => {
      if (!e.eligible) {
        return { ...e, finalFraction: 0, stakeCents: 0, expectedEvCents: 0 };
      }
      const finalFraction = e.cappedFraction * scale;
      let stakeCents = Math.floor((bankrollCents * finalFraction) / cfg.unitCents) * cfg.unitCents;
      if (runningStake + stakeCents > maxRaceStakeCents) {
        stakeCents = Math.floor(Math.max(0, maxRaceStakeCents - runningStake) / cfg.unitCents) * cfg.unitCents;
      }
      runningStake += stakeCents;
      const expectedEvCents = stakeCents * e.edge;
      return {
        ...e,
        finalFraction,
        stakeCents,
        expectedEvCents,
        reason: stakeCents === 0 ? "below_min_unit" : (raceCapScaled ? "race_cap_scaled" : e.reason),
      };
    });

    const totalStakeCents = allocations.reduce((s, a) => s + a.stakeCents, 0);
    const expectedEvCents = allocations.reduce((s, a) => s + a.expectedEvCents, 0);
    const status = totalStakeCents > 0 ? "ready" : "no_positive_edge";
    const reason = totalStakeCents > 0 ? "ok" : "below_min_unit_after_rounding";

    return Object.freeze({
      version: VERSION,
      status,
      reason,
      config: cfg,
      bankrollCents,
      totalStakeCents,
      totalExposureFraction: bankrollCents > 0 ? totalStakeCents / bankrollCents : 0,
      expectedEvCents,
      raceCapScaled,
      allocations,
    });
  }

  return Object.freeze({
    VERSION,
    DEFAULT_CONFIG,
    normalizeConfig,
    evaluateOption,
    allocateRace,
  });
});
