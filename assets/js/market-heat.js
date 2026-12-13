/* Deterministic market-funds heat proxy. No network, fetch or settlement side effects. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MarketHeatEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VERSION = "market-funds-heat-proxy-v1";
  const MAX_PAIR_GAP_MS = 6 * 60 * 60 * 1000;
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  const statusValue = (field) => {
    if (!field || typeof field !== "object" || !Object.hasOwn(field, "value")) return null;
    return ["official", "manual_verified", "estimated"].includes(field.status) ? field.value : null;
  };
  const unavailable = (reason, extra = {}) => ({
    status: "unavailable",
    heatScore: null,
    methodologyVersion: VERSION,
    methodologyNote: reason,
    ...extra,
  });

  function scopeKey(snapshot) {
    return [
      snapshot?.meetingId || snapshot?.scope?.meetingId,
      snapshot?.raceNo ?? snapshot?.scope?.raceNos?.join(","),
      snapshot?.pool,
      snapshot?.selectionKey || "",
    ].join("|");
  }

  function validateSnapshot(snapshot, options = {}) {
    if (!snapshot || typeof snapshot !== "object") return { ok: false, reason: "missing_snapshot" };
    if (snapshot.status === "blocked_by_terms") return { ok: false, reason: "blocked_by_terms" };
    if (snapshot.status !== "available") return { ok: false, reason: snapshot.status || "unavailable" };
    if (!["approved", "manual_only"].includes(snapshot.sourceAuthorizationStatus)) {
      return { ok: false, reason: "source_not_approved" };
    }
    if (!snapshot.meetingId || !snapshot.pool || !snapshot.capturedAt) return { ok: false, reason: "invalid_identity" };
    const eventAt = Date.parse(snapshot.eventAt || "");
    const asOf = Date.parse(snapshot.asOf || "");
    const capturedAt = Date.parse(snapshot.capturedAt || "");
    if (![eventAt, asOf, capturedAt].every(Number.isFinite)) return { ok: false, reason: "invalid_timing" };
    if (capturedAt > asOf || asOf >= eventAt) return { ok: false, reason: "timing_outside_pre_event_window" };
    if (options.meetingId && snapshot.meetingId !== options.meetingId) return { ok: false, reason: "meeting_mismatch" };
    if (options.raceNo != null && snapshot.raceNo !== options.raceNo) return { ok: false, reason: "race_mismatch" };
    if (options.pool && snapshot.pool !== options.pool) return { ok: false, reason: "pool_mismatch" };
    return { ok: true };
  }

  function quoteValue(snapshot) {
    const quote = snapshot?.quote;
    const value = statusValue(quote?.value);
    return finite(value) && value >= 0 ? value : null;
  }

  function percentageChange(current, previous) {
    if (!finite(current) || !finite(previous) || previous <= 0) return null;
    return ((current - previous) / previous) * 100;
  }

  function derive(current, previous = null) {
    const currentCheck = validateSnapshot(current);
    if (!currentCheck.ok) return unavailable(`市場快照不可用：${currentCheck.reason}`, { reason: currentCheck.reason });
    const total = statusValue(current.totalPoolAmount);
    const selection = statusValue(current.selectionPoolAmount);
    if ((total != null && (!finite(total) || total < 0))
      || (selection != null && (!finite(selection) || selection < 0))) {
      return unavailable("彩池金額格式不合規。", { reason: "invalid_amount" });
    }
    const previousCheck = previous ? validateSnapshot(previous) : { ok: false, reason: "missing_previous_snapshot" };
    if (previous && (!previousCheck.ok || scopeKey(previous) !== scopeKey(current)
      || previous.eventAt !== current.eventAt
      || Date.parse(previous.capturedAt) >= Date.parse(current.capturedAt)
      || Date.parse(previous.asOf) > Date.parse(current.asOf)
      || Date.parse(current.capturedAt) - Date.parse(previous.capturedAt) > MAX_PAIR_GAP_MS)) {
      return unavailable("前後快照 scope 或時間不一致，不能計算市場變化。", { reason: "snapshot_pair_mismatch" });
    }
    const previousTotal = previousCheck.ok ? statusValue(previous.totalPoolAmount) : null;
    const previousSelection = previousCheck.ok ? statusValue(previous.selectionPoolAmount) : null;
    const currentQuote = quoteValue(current);
    const previousQuote = previousCheck.ok ? quoteValue(previous) : null;
    const share = finite(total) && total > 0 && finite(selection) ? (selection / total) * 100 : null;
    const totalGrowth = percentageChange(total, previousTotal);
    const quoteChange = percentageChange(currentQuote, previousQuote);
    const observed = [share, totalGrowth, quoteChange].filter(finite);
    if (!observed.length) {
      return unavailable("沒有足夠的彩池份額或前後價格資料；只保留原始快照。", {
        reason: "insufficient_observations",
        totalPoolAmount: total,
        selectionPoolAmount: selection,
      });
    }
    // This is a display-only proxy, intentionally capped and not a probability.
    const components = [];
    if (finite(share)) components.push(Math.min(100, Math.max(0, share)));
    if (finite(totalGrowth)) components.push(Math.min(100, Math.max(0, 50 + totalGrowth)));
    if (finite(quoteChange)) components.push(Math.min(100, Math.max(0, 50 - quoteChange)));
    const heatScore = components.reduce((sum, value) => sum + value, 0) / components.length;
    return {
      status: "available",
      heatScore,
      selectionSharePct: share,
      totalPoolGrowthPct: totalGrowth,
      quoteChangePct: quoteChange,
      totalPoolAmount: total,
      selectionPoolAmount: selection,
      methodologyVersion: VERSION,
      methodologyNote: "市場資金熱度代理；不代表單一大額投注、投注者身份或因果資金流向。",
      sourceRefs: [...(current.sourceRefs || [])],
    };
  }

  function summarize(context, options = {}) {
    if (!["available", "manual_only"].includes(context?.status)) {
      return [unavailable(context?.status === "blocked_by_terms"
        ? "市場來源未獲批准；保留未接入狀態，不作任何市場推斷。"
        : "市場 context 尚未通過來源閘門，不作市場推斷。", {
        reason: context?.status || "missing_context",
      })];
    }
    const snapshots = Array.isArray(context?.snapshots) ? context.snapshots : [];
    const filtered = snapshots.filter((snapshot) => validateSnapshot(snapshot, options).ok);
    return filtered.length
      ? filtered.map((snapshot) => derive(snapshot, snapshots
        .filter((other) => scopeKey(other) === scopeKey(snapshot))
        .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt))
        .find((other) => Date.parse(other.capturedAt) < Date.parse(snapshot.capturedAt))))
      : [unavailable(context?.status === "blocked_by_terms"
        ? "市場來源未獲批准；保留未接入狀態，不作任何市場推斷。"
        : "目前沒有符合時間及 scope 的市場快照。", {
        reason: context?.status || "missing_snapshot",
      })];
  }

  const O_FLOOR = 1.05;
  const CLIP_LO = 1e-6;
  const CLIP_HI = 1 - 1e-6;
  const clipProb = (p) => Math.max(CLIP_LO, Math.min(CLIP_HI, p));
  const logit = (p) => { const c = clipProb(p); return Math.log(c / (1 - c)); };

  function devigWinPower(oddsMap, oFloor = O_FLOOR) {
    const active = [];
    for (const [key, raw] of Object.entries(oddsMap || {})) {
      const num = Number(raw);
      if (raw == null || !Number.isFinite(num) || num < 1) continue;
      active.push({ key, eff: Math.max(num, oFloor), clamped: num < oFloor });
    }
    if (!active.length) return { status: "unavailable", probs: {}, k: null, gamma: null, floorClampedCount: 0 };
    if (active.length === 1) {
      return {
        status: "available", method: "single",
        probs: { [active[0].key]: 1 }, k: 1 / active[0].eff, gamma: 1,
        floorClampedCount: active[0].clamped ? 1 : 0,
      };
    }
    const qs = active.map((a) => 1 / a.eff);
    const kVal = qs.reduce((s, q) => s + q, 0);
    const clampedCount = active.filter((a) => a.clamped).length;
    const fn = (gamma) => qs.reduce((s, q) => s + Math.pow(q, gamma), 0) - 1;
    let lo = 0.2, hi = 5.0;
    if (fn(lo) >= 0 && fn(hi) <= 0) {
      for (let i = 0; i < 60; i++) {
        const mid = 0.5 * (lo + hi);
        if (fn(mid) > 0) lo = mid; else hi = mid;
      }
      const gamma = 0.5 * (lo + hi);
      const rawPs = qs.map((q) => Math.pow(q, gamma));
      const sum = rawPs.reduce((s, p) => s + p, 0);
      const probs = Object.fromEntries(active.map((a, i) => [a.key, rawPs[i] / sum]));
      return { status: "available", method: "power", probs, k: kVal, gamma, floorClampedCount: clampedCount };
    }
    const probs = Object.fromEntries(active.map((a, i) => [a.key, qs[i] / kVal]));
    return { status: "available", method: "proportional_fallback", probs, k: kVal, gamma: null, floorClampedCount: clampedCount };
  }

  function devigPlaceBox(oddsMap, places = 3, oFloor = O_FLOOR) {
    const active = [];
    for (const [key, raw] of Object.entries(oddsMap || {})) {
      const num = Number(raw);
      if (raw == null || !Number.isFinite(num) || num < 1) continue;
      active.push({ key, q: 1 / Math.max(num, oFloor) });
    }
    const n = active.length;
    if (!n) return { status: "unavailable", probs: {} };
    const m = Math.min(places, n);
    if (n <= m) {
      return { status: "available", probs: Object.fromEntries(active.map((a) => [a.key, CLIP_HI])) };
    }
    let lo = 0, hi = 1e6;
    for (let i = 0; i < 70; i++) {
      const mid = 0.5 * (lo + hi);
      const sum = active.reduce((s, a) => s + clipProb(mid * a.q), 0);
      if (sum < m) lo = mid; else hi = mid;
    }
    const lam = 0.5 * (lo + hi);
    return { status: "available", probs: Object.fromEntries(active.map((a) => [a.key, clipProb(lam * a.q)])) };
  }

  function computeLateSteamSignals(earlyOddsMap, lateOddsMap) {
    // Intersection of active runners present in BOTH snapshots to avoid false steam on late withdrawals.
    const commonEarly = {}, commonLate = {};
    for (const key of Object.keys(earlyOddsMap || {})) {
      const e = Number(earlyOddsMap[key]);
      const l = Number((lateOddsMap || {})[key]);
      if (earlyOddsMap[key] != null && lateOddsMap?.[key] != null && Number.isFinite(e) && e >= 1 && Number.isFinite(l) && l >= 1) {
        commonEarly[key] = e;
        commonLate[key] = l;
      }
    }
    const keys = Object.keys(commonEarly);
    if (keys.length < 2) return { status: "unavailable", commonCount: keys.length, steam: {} };
    const dEarly = devigWinPower(commonEarly);
    const dLate = devigWinPower(commonLate);
    const steam = {};
    for (const key of keys) {
      steam[key] = Math.log(clipProb(dLate.probs[key])) - Math.log(clipProb(dEarly.probs[key]));
    }
    return { status: "available", commonCount: keys.length, steam };
  }

  function hkjcPlaceSlots(fieldSize) {
    const n = Number(fieldSize) || 0;
    if (n >= 7) return 3;
    if (n >= 4) return 2;
    return Math.max(1, n);
  }

  function plackettLucePlaceProbs(winProbsMap, places = 3, gammas = [1.0, 1.0, 1.0]) {
    // Exact Discounted Plackett-Luce / Harville marginal top-M place probability
    const keys = Object.keys(winProbsMap || {});
    if (!keys.length) return {};
    const m = Math.max(1, Math.min(Number(places) || 3, keys.length));
    if (keys.length <= m) return Object.fromEntries(keys.map((k) => [k, CLIP_HI]));
    const rawP = Object.fromEntries(keys.map((k) => [k, clipProb(winProbsMap[k])]));
    const pSum = keys.reduce((s, k) => s + rawP[k], 0);
    const p = Object.fromEntries(keys.map((k) => [k, pSum > 0 ? rawP[k] / pSum : 1 / keys.length]));
    if (m === 1) return Object.fromEntries(keys.map((k) => [k, clipProb(p[k])]));

    const g2 = Math.max(Number(gammas?.[1] ?? 1.0), 1e-4);
    const g3 = Math.max(Number(gammas?.[2] ?? g2), 1e-4);
    const w2 = Object.fromEntries(keys.map((k) => [k, Math.pow(p[k], g2)]));
    const sumW2 = keys.reduce((s, k) => s + w2[k], 0);
    const w3 = Object.fromEntries(keys.map((k) => [k, Math.pow(p[k], g3)]));
    const sumW3 = keys.reduce((s, k) => s + w3[k], 0);

    const p2 = Object.fromEntries(keys.map((k) => [k, 0]));
    const p3 = Object.fromEntries(keys.map((k) => [k, 0]));
    for (const j of keys) {
      const denom1 = Math.max(sumW2 - w2[j], 1e-12);
      for (const k of keys) {
        if (k === j) continue;
        const pjk = p[j] * (w2[k] / denom1);
        p2[k] += pjk;
        if (m >= 3) {
          const denom2 = Math.max(sumW3 - w3[j] - w3[k], 1e-12);
          const factor = pjk / denom2;
          for (const i of keys) {
            if (i === j || i === k) continue;
            p3[i] += factor * w3[i];
          }
        }
      }
    }
    const out = {};
    for (const k of keys) {
      out[k] = clipProb(p[k] + p2[k] + (m >= 3 ? p3[k] : 0));
    }
    return out;
  }

  function plackettLuceQuinellaProbs(winProbsMap, gamma2 = 0.85) {
    // Exact Discounted Plackett-Luce unordered top-2 (Quinella) joint probability matrix
    const keys = Object.keys(winProbsMap || {}).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
    if (keys.length < 2) return {};
    const rawP = Object.fromEntries(keys.map((k) => [k, clipProb(winProbsMap[k])]));
    const pSum = keys.reduce((s, k) => s + rawP[k], 0);
    const p = Object.fromEntries(keys.map((k) => [k, pSum > 0 ? rawP[k] / pSum : 1 / keys.length]));
    const g2 = Math.max(Number(gamma2 ?? 0.85), 1e-4);
    const w2 = Object.fromEntries(keys.map((k) => [k, Math.pow(p[k], g2)]));
    const sumW2 = keys.reduce((s, k) => s + w2[k], 0);

    const ordered = (i, j) => p[i] * (w2[j] / Math.max(sumW2 - w2[i], 1e-12));
    const pairs = {};
    for (let a = 0; a < keys.length; a++) {
      for (let b = a + 1; b < keys.length; b++) {
        const ka = keys[a], kb = keys[b];
        pairs[`${ka}-${kb}`] = ordered(ka, kb) + ordered(kb, ka);
      }
    }
    return pairs;
  }

  function winPlaceDivergence(winOddsMap, placeOddsMap, places = 3) {
    const winD = devigWinPower(winOddsMap);
    const plaD = devigPlaceBox(placeOddsMap, places);
    if (winD.status !== "available" || plaD.status !== "available") return { status: "unavailable", divergence: {} };
    const plPlace = plackettLucePlaceProbs(winD.probs, places);
    const divergence = {};
    for (const key of Object.keys(plaD.probs)) {
      if (key in plPlace) divergence[key] = plaD.probs[key] - plPlace[key];
    }
    return { status: "available", winProbs: winD.probs, placeProbs: plaD.probs, plPlaceProbs: plPlace, divergence };
  }

  function blendLogOdds(modelProbsMap, mktProbsMap, alpha = 0.5, tau = 1.0) {
    const keys = Object.keys(modelProbsMap || {});
    if (!keys.length) return {};
    if (!mktProbsMap || !Object.keys(mktProbsMap).length || !(alpha > 0)) return { ...modelProbsMap };
    const t = Math.max(tau, 1e-6);
    const etas = keys.map((k) => {
      const pm = modelProbsMap[k];
      const pk = mktProbsMap[k] ?? pm;
      return ((1 - alpha) * logit(pm) + alpha * logit(pk)) / t;
    });
    const m = Math.max(...etas);
    const exps = etas.map((x) => Math.exp(x - m));
    const sum = exps.reduce((s, e) => s + e, 0);
    return Object.fromEntries(keys.map((k, i) => [k, exps[i] / sum]));
  }

  return Object.freeze({
    VERSION, scopeKey, validateSnapshot, derive, summarize,
    devigWinPower, devigPlaceBox, computeLateSteamSignals,
    hkjcPlaceSlots, plackettLucePlaceProbs, plackettLuceQuinellaProbs, winPlaceDivergence, blendLogOdds,
  });
});
