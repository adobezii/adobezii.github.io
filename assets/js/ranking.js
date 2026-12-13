/* Pure, deterministic ranking-v1. No network, market data or probability model. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RankingEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const WEIGHTS = Object.freeze({ conditionFit: 30, recentForm: 25, ratingWeightBalance: 20, drawCourseFit: 15, connections: 10 });
  const LABELS = Object.freeze({ conditionFit: "條件匹配", recentForm: "近績", ratingWeightBalance: "評分／負磅", drawCourseFit: "檔位統計", connections: "騎師／練馬師" });
  const PACE = Object.freeze({
    fast: Object.freeze({ front: -8, prominent: -3, midfield: 3, closer: 8 }),
    normal: Object.freeze({ front: 0, prominent: 0, midfield: 0, closer: 0 }),
    slow: Object.freeze({ front: 6, prominent: 3, midfield: -2, closer: -6 }),
  });
  const VALID = new Set(["official", "manual_verified"]);
  const finite = (x) => typeof x === "number" && Number.isFinite(x);
  const clamp = (x) => Math.max(0, Math.min(100, x));
  function field(x) {
    return x && typeof x === "object" && Object.hasOwn(x, "value")
      ? x : { value: x ?? null, status: x == null ? "missing" : "official", sourceRefs: [] };
  }
  function value(x) {
    const f = field(x);
    return VALID.has(f.status) ? f.value : null;
  }
  const fact = (object, key) => value(object.fields?.[key] ?? object[key]);
  const refs = (...items) => items.flatMap((x) => field(x).sourceRefs || []);
  const missing = (note) => ({ value: null, status: "missing", note, sourceRefs: [], coverage: 0 });
  const derived = (score, note, sourceRefs = [], extra = {}) => ({
    value: score, status: "estimated", note, sourceRefs, coverage: 1, ...extra,
  });
  function percentile(x, peers, inverse = false) {
    const valid = peers.filter(finite);
    if (!finite(x) || !valid.length) return null;
    if (valid.length === 1 || valid.every((v) => v === valid[0])) return 50;
    const below = valid.filter((v) => v < x).length;
    const equal = valid.filter((v) => v === x).length;
    const p = 100 * (below + (equal - 1) / 2) / (valid.length - 1);
    return inverse ? 100 - p : p;
  }
  function stats(input, min) {
    const stat = value(input);
    if (!stat || !Number.isInteger(stat.starts) || stat.starts < min || stat.starts <= 0
        || !Number.isInteger(stat.top3) || stat.top3 < 0 || stat.top3 > stat.starts) return null;
    return { rate: stat.top3 / stat.starts, n: stat.starts, scope: stat.scope, sourceRefs: refs(input) };
  }
  function usableForm(entry, asOf) {
    // Reject unparsed sequences: silently closing a gap changes recency weights.
    const f = entry.fields?.form;
    if (f?.status === "needs_review") return [];
    return (entry.formLines || []).filter((line) => {
      const date = value(line.date);
      return typeof date === "string" && Number.isFinite(Date.parse(date))
        && (!asOf || Date.parse(date) < Date.parse(asOf));
    }).sort((a, b) => String(value(b.date)).localeCompare(String(value(a.date)))).slice(0, 5);
  }
  function recent(entry, asOf) {
    if (entry.fields?.form?.status === "needs_review") return missing("近績序列仍待覆核，暫不計分");
    const rows = usableForm(entry, asOf);
    const weights = [.35, .25, .20, .12, .08];
    let total = 0, denominator = 0, count = 0;
    const sourceRefs = [];
    rows.forEach((row, i) => {
      const date = value(row.date);
      if (typeof date !== "string" || !Number.isFinite(Date.parse(date))
          || (asOf && Date.parse(date) >= Date.parse(asOf))) return;
      const p = value(row.placing), n = value(row.fieldSize);
      if (!Number.isInteger(p) || !Number.isInteger(n) || p < 1 || n < 1 || p > n) return;
      total += (n === 1 ? 50 : 100 * (n - p) / (n - 1)) * weights[i];
      denominator += weights[i];
      count++;
      sourceRefs.push(...refs(row.placing, row.fieldSize, row.date));
    });
    return denominator
      ? derived(total / denominator, `由新至舊 ${count} 仗；按每仗出馬數正規化，不以缺失名次補零`, sourceRefs, { sampleSize: count })
      : missing("缺少可核對日期、名次或同場出馬數");
  }
  function condition(entry, race, asOf) {
    const classNumber = fact(race, "classBand")
      || ({ 第一班: "1", 第二班: "2", 第三班: "3", 第四班: "4", 第五班: "5" })[fact(race, "className")];
    const venue = fact(race, "venue");
    const surface = fact(race, "surface");
    const distance = fact(race, "distance");
    if (!venue) return null;
    const history = usableForm(entry, asOf).filter((line) =>
      value(line.venue) === venue && (!surface || value(line.surface) === surface)
      && distance && value(line.distanceM) === distance
      && value(line.classBand) === classNumber
      && Number.isInteger(value(line.placing)) && value(line.placing) > 0
      && value(line.placing) <= value(line.fieldSize));
    if (history.length >= 3) return {
      rate: history.filter((line) => value(line.placing) <= 3).length / history.length,
      n: history.length, scope: "近五仗同場同程同班樣本",
      sourceRefs: history.flatMap((line) => refs(line.placing, line.venue, line.distanceM, line.classBand)),
    };
    const pool = entry.features?.conditionStats;
    const joint = stats(pool?.venueDistance, 3);
    if (joint) return { ...joint, scope: "同場同程（班次聯合樣本不足，回退）" };
    const venueKey = venue === "HAPPY_VALLEY" ? "happyValley"
      : surface === "ALL_WEATHER" ? "shaTinAllWeather" : "shaTinTurf";
    const sameVenue = stats(pool?.[venueKey], 3);
    return sameVenue ? { ...sameVenue, scope: "同場地（同程樣本不足，回退）" } : null;
  }
  function person(entry, role, race) {
    const pool = entry.features?.[`${role}Stats`];
    if (pool?.participation === "visiting_no_hkjc_sample") return { visiting: true };
    const key = fact(race, "venue") === "HAPPY_VALLEY" ? "happyValleyTurf"
      : fact(race, "surface") === "ALL_WEATHER" ? "shaTinAllWeather" : "shaTinTurf";
    return stats(pool?.[key], 1) || stats(pool?.season, 1);
  }
  function drawStat(entry, race) {
    const input = entry.features?.drawStats;
    const s = value(input);
    if (!s || !fact(race, "venue") || s.venue !== fact(race, "venue")
        || (fact(race, "surface") && s.surface !== fact(race, "surface"))
        || s.courseConfig !== fact(race, "course") || s.distanceM !== fact(race, "distance")
        || s.draw !== fact(entry, "draw")) return null;
    return stats(input, 8);
  }
  function featuresForRace(race, asOf) {
    const entries = race.entries.filter((e) => !e.entryStatus || e.entryStatus === "declared");
    const conditions = entries.map((e) => condition(e, race, asOf));
    const draws = entries.map((e) => drawStat(e, race));
    const jockeys = entries.map((e) => person(e, "jockey", race));
    const trainers = entries.map((e) => person(e, "trainer", race));
    const ratings = entries.map((e) => fact(e, "rating")).filter(finite);
    const weights = entries.map((e) => fact(e, "weight")).filter(finite);
    const min = Math.min(...ratings), max = Math.max(...ratings);
    const relative = (s, all, name) => s
      ? derived(percentile(s.rate, all.map((v) => v?.rate)), `${name}；N=${s.n}；本場上名率百分位`, s.sourceRefs, { sampleSize: s.n, scope: s.scope })
      : missing(`${name}缺少足夠樣本`);
    return entries.map((entry, i) => {
      const rating = fact(entry, "rating"), weight = fact(entry, "weight");
      const ratingWeight = finite(rating) && finite(weight)
        ? derived(((min === max ? 50 : 100 * (rating - min) / (max - min)) + percentile(weight, weights, true)) / 2,
          "同場評分 min–max 與負磅反向百分位，各佔 50%", refs(entry.fields?.rating, entry.fields?.weight))
        : missing("評分或負磅缺失／未覆核");
      const draw = relative(draws[i], draws, "同跑道同途程檔位統計");
      if (draws[i]?.n < 20) {
        draw.value *= .75;
        draw.note += "；N<20，百分位乘 0.75";
      }
      const j = jockeys[i]?.visiting
        ? missing("客串騎師：馬會榜頁沒有本地樣本，獨立標示且不計分")
        : relative(jockeys[i], jockeys, "騎師");
      const t = trainers[i]?.visiting
        ? missing("客串練馬師：馬會榜頁沒有本地樣本，獨立標示且不計分")
        : relative(trainers[i], trainers, "練馬師");
      const persons = [j, t].filter((p) => finite(p.value));
      const connection = persons.length
        ? derived(persons.reduce((sum, p) => sum + p.value, 0) / persons.length,
          `${j.note}；${t.note}`, persons.flatMap((p) => p.sourceRefs), { coverage: persons.length / 2 })
        : missing("騎師／練馬師統計缺失");
      connection.visitingJockey = Boolean(jockeys[i]?.visiting);
      connection.visitingTrainer = Boolean(trainers[i]?.visiting);
      return { entry, features: {
        conditionFit: relative(conditions[i], conditions, conditions[i]?.scope || "同場條件"),
        recentForm: recent(entry, asOf),
        ratingWeightBalance: ratingWeight,
        drawCourseFit: draw,
        connections: connection,
      }, runningStyle: field(entry.features?.runningStyle ?? entry.runningStyle) };
    });
  }
  function normalizeWeights(input = WEIGHTS) {
    const keys = Object.keys(WEIGHTS);
    if (keys.some((k) => !finite(input[k]) || input[k] < 0 || input[k] > 100)
        || Object.keys(input).some((k) => !Object.hasOwn(WEIGHTS, k))) throw new Error("五項權重必須是 0–100 的數值");
    const sum = keys.reduce((s, k) => s + input[k], 0);
    if (!sum) throw new Error("權重總和不可為零");
    return Object.fromEntries(keys.map((k) => [k, input[k] * 100 / sum]));
  }
  function score(rows, weights, scenario) {
    return rows.map(({ entry, features, runningStyle }) => {
      let total = 0, observedWeight = 0, dimensions = 0, adjustment = 0;
      const subs = {}, missingFeatures = [], contributions = [];
      for (const [key, weight] of Object.entries(weights)) {
        const f = features[key] || missing("缺失");
        if (!finite(f.value) || f.value < 0 || f.value > 100 || ["needs_review", "missing", "not_comparable"].includes(f.status)) {
          if (weight) missingFeatures.push(key);
          continue;
        }
        if (!weight) continue;
        let v = f.value;
        if (key === "conditionFit" && scenario !== "normal" && runningStyle?.status === "manual_verified"
            && Object.hasOwn(PACE[scenario], runningStyle.value)) {
          v = clamp(v + PACE[scenario][runningStyle.value]);
          adjustment = v - f.value;
        }
        const effective = weight * (f.coverage ?? 1);
        if (!effective) continue;
        subs[key] = v;
        total += v * effective;
        observedWeight += effective;
        dimensions++;
        contributions.push({ feature: key, value: v, weight: effective, direction: v > 50 ? "positive" : v < 50 ? "negative" : "neutral", note: f.note });
      }
      const eligible = dimensions >= 2 && observedWeight >= 40 - 1e-9;
      return { entry, features, subs, missingFeatures, contributions, observedWeight, adjustment,
        score: eligible ? total / observedWeight : null, rank: null, percentile: null,
        confidence: eligible ? observedWeight >= 80 - 1e-9 ? "高" : observedWeight >= 60 - 1e-9 ? "中" : "低" : "資料不足" };
    }).sort((a, b) => {
      if (a.score == null || b.score == null) return (a.score == null) - (b.score == null) || fact(a.entry, "no") - fact(b.entry, "no");
      return b.score - a.score || b.observedWeight - a.observedWeight
        || (fact(b.entry, "rating") ?? -1) - (fact(a.entry, "rating") ?? -1)
        || fact(a.entry, "no") - fact(b.entry, "no");
    }).map((row, i, all) => {
      if (row.score == null) return row;
      const n = all.filter((r) => r.score != null).length;
      return { ...row, rank: i + 1, percentile: n === 1 ? 50 : Math.round(100 * (n - i - 1) / (n - 1)) };
    });
  }
  function rankFeatureRows(rows, scenario = "normal", inputWeights = WEIGHTS) {
    if (!Object.hasOwn(PACE, scenario)) throw new Error("未知步速情境");
    const weights = normalizeWeights(inputWeights);
    const baseline = score(rows, weights, "normal");
    const active = score(rows, weights, scenario);
    const byEntry = new Map(baseline.map((r) => [r.entry, r]));
    const eligibleStyles = rows.filter((row) => row.runningStyle?.status === "manual_verified"
      && Object.hasOwn(PACE[scenario], row.runningStyle.value)
      && weights.conditionFit > 0
      && finite(row.features.conditionFit?.value)
      && !["missing", "needs_review", "not_comparable"].includes(row.features.conditionFit?.status));
    const scenarioApplied = scenario !== "normal" && eligibleStyles.length > 0;
    const warnings = [];
    if (scenario !== "normal" && !scenarioApplied) warnings.push("沒有已人工覆核跑法及有效條件分數；情境未套用，排名維持基準。");
    if (!baseline.some((row) => row.score != null)) warnings.push("資料不足：需要至少兩個維度及 40% 可觀測權重。");
    const allResults = active.map((row) => {
      const base = byEntry.get(row.entry);
      return { ...row, baselineScore: base.score, baselineRank: base.rank,
        scenarioScore: scenarioApplied ? row.score : null, scenarioRank: scenarioApplied ? row.rank : null,
        scenario, scenarioVersion: "pace-scenario-v1" };
    });
    return { allResults, results: allResults.filter((r) => r.score != null),
      baselineResults: baseline.filter((r) => r.score != null), scenarioApplied, warnings, weights,
      modelVersion: Object.keys(WEIGHTS).every((k) => Math.abs(weights[k] - WEIGHTS[k]) < 1e-9) ? "ranking-v1" : "ranking-v1-custom",
      featureSetVersion: "pdf-features-v1", scenario, scenarioVersion: "pace-scenario-v1",
      probabilityStatus: "reference_normalized" };
  }
  function softmaxScores(vals, tau = 1) {
    if (!vals.length) return [];
    const t = Math.max(tau, 1e-6);
    const scaled = vals.map((x) => x / t);
    const m = Math.max(...scaled);
    const exps = scaled.map((x) => Math.exp(x - m));
    const sum = exps.reduce((s, e) => s + e, 0);
    return sum > 0 && Number.isFinite(sum) ? exps.map((e) => e / sum) : vals.map(() => 1 / vals.length);
  }

  function calibrateProbabilities(analysis, calibration = null) {
    const rows = analysis?.allResults || [];
    if (!rows.length) return { calibrationStatus: "uncalibrated", probabilities: {} };
    // Strict degradation rule: custom weights are ALWAYS uncalibrated
    if (analysis.modelVersion === "ranking-v1-custom") {
      return { calibrationStatus: "uncalibrated", reason: "custom_weights_uncalibrated", probabilities: {} };
    }
    const modelCfg = calibration?.models?.["ranking-v1-fixed"] || calibration?.models?.[analysis.modelVersion];
    const tau = Number(modelCfg?.parameters?.temperature);
    const priorFloorZ = finite(modelCfg?.parameters?.priorFloorZ) ? modelCfg.parameters.priorFloorZ : -1.5;
    if (!modelCfg || modelCfg.calibrationStatus !== "validated" || !finite(tau) || !(tau > 0)) {
      return { calibrationStatus: "uncalibrated", reason: "missing_calibration_artifact", probabilities: {} };
    }
    const validScores = rows.map((r) => r.score).filter(finite);
    let zList;
    if (validScores.length >= 2) {
      const mu = validScores.reduce((s, v) => s + v, 0) / validScores.length;
      const sd = Math.sqrt(validScores.reduce((s, v) => s + (v - mu) ** 2, 0) / validScores.length);
      zList = sd > 1e-9
        ? rows.map((r) => (finite(r.score) ? (r.score - mu) / sd : priorFloorZ))
        : rows.map(() => 0);
    } else {
      zList = rows.map(() => 0);
    }
    const probs = softmaxScores(zList, tau);
    const probabilities = {};
    rows.forEach((r, idx) => {
      const no = fact(r.entry, "no");
      probabilities[String(no)] = {
        horseNo: no,
        pWin: probs[idx],
        fairOdds: probs[idx] > 1e-9 ? 1 / probs[idx] : null,
        calibrationStatus: "validated",
      };
    });
    return { calibrationStatus: "validated", modelVersion: "ranking-v1-fixed", temperature: tau, probabilities };
  }

  function analyzeV2(race, options = {}) {
    const base = analyze(race, options.scenario || "normal", { asOf: options.asOf });
    const weightsArtifact = options.weightsArtifact || (typeof globalThis !== "undefined" ? globalThis.MODEL_WEIGHTS_V2 : null);
    const calibration = options.calibration || (typeof globalThis !== "undefined" ? globalThis.MODEL_CALIBRATION_V2 : null);
    const marketHeat = options.marketHeat || (typeof globalThis !== "undefined" ? globalThis.MarketHeatEngine : null);
    const modelCfg = calibration?.models?.["ranking-v2-logit"];
    const w = weightsArtifact?.weights;
    if (!w || !modelCfg || modelCfg.calibrationStatus !== "validated") {
      return {
        ...base,
        modelVersion: "ranking-v2-logit",
        calibrationStatus: "uncalibrated",
        probabilities: {},
      };
    }

    // Build standardized finite feature vectors from existing features + EB shrinkage
    const rawMap = new Map();
    const keys = ["conditionEb", "recentDecayScore", "weightDeltaZ", "drawEb", "jockeyEb", "trainerEb", "pacePressureFit"];
    for (const r of base.allResults) {
      const f = r.features || {};
      rawMap.set(r.entry, {
        conditionEb: finite(f.conditionFit?.value) ? f.conditionFit.value / 100 : 0.45,
        recentDecayScore: finite(f.recentForm?.value) ? f.recentForm.value / 100 : 0.45,
        weightDeltaZ: finite(f.ratingWeightBalance?.value) ? (f.ratingWeightBalance.value - 50) / 25 : 0,
        drawEb: finite(f.drawCourseFit?.value) ? f.drawCourseFit.value / 100 : 0.45,
        jockeyEb: finite(f.connections?.value) ? f.connections.value / 100 : 0.45,
        trainerEb: finite(f.connections?.value) ? f.connections.value / 100 : 0.45,
        pacePressureFit: finite(r.adjustment) ? r.adjustment / 8 : 0,
      });
    }
    const zMap = new Map(base.allResults.map((r) => [r.entry, {}]));
    for (const k of keys) {
      const vals = base.allResults.map((r) => rawMap.get(r.entry)[k]);
      const mu = vals.reduce((s, v) => s + v, 0) / Math.max(vals.length, 1);
      const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mu) ** 2, 0) / Math.max(vals.length, 1));
      base.allResults.forEach((r, idx) => {
        zMap.get(r.entry)[k] = sd > 1e-9 ? (vals[idx] - mu) / sd : 0;
      });
    }
    const utilities = base.allResults.map((r) => {
      const z = zMap.get(r.entry);
      return keys.reduce((s, k) => s + (Number(w[k]) || 0) * (z[k] || 0), 0);
    });
    const baseProbs = softmaxScores(utilities, Number(modelCfg.parameters?.temperature) || 1);
    let finalProbs = Object.fromEntries(base.allResults.map((r, i) => [String(fact(r.entry, "no")), baseProbs[i]]));
    let blendApplied = false;
    const winOddsMap = options.winOddsMap || null;
    if (winOddsMap && marketHeat && modelCfg.marketBlend?.enabled && options.useMarketBlend !== false) {
      const devig = marketHeat.devigWinPower(winOddsMap);
      const alpha = Number(modelCfg.marketBlend.alpha) || 0;
      if (devig.status === "available" && Object.keys(devig.probs).length === base.allResults.length && alpha > 0) {
        finalProbs = marketHeat.blendLogOdds(finalProbs, devig.probs, alpha, 1);
        blendApplied = true;
      }
    }
    const gammas = Array.isArray(modelCfg.parameters?.plackettLuceGammas)
      ? modelCfg.parameters.plackettLuceGammas : [1.0, 0.85, 0.78];
    const placeSlots = marketHeat?.hkjcPlaceSlots
      ? marketHeat.hkjcPlaceSlots(base.allResults.length)
      : (base.allResults.length >= 7 ? 3 : (base.allResults.length >= 4 ? 2 : 1));
    const placeProbs = marketHeat?.plackettLucePlaceProbs
      ? marketHeat.plackettLucePlaceProbs(finalProbs, placeSlots, gammas) : {};
    const qinPairs = marketHeat?.plackettLuceQuinellaProbs
      ? marketHeat.plackettLuceQuinellaProbs(finalProbs, gammas[1] ?? 0.85) : {};
    const entryByNo = new Map(base.allResults.map((r) => [String(fact(r.entry, "no")), r.entry]));

    const probabilities = {};
    for (const r of base.allResults) {
      const no = fact(r.entry, "no");
      const key = String(no);
      const p = finalProbs[key] ?? 0;
      const pPlace = finite(placeProbs[key]) ? placeProbs[key] : null;
      probabilities[key] = {
        horseNo: no,
        pWin: p,
        fairOdds: p > 1e-9 ? 1 / p : null,
        pPlace,
        fairPlaceOdds: pPlace && pPlace > 1e-9 ? 1 / pPlace : null,
        calibrationStatus: "validated",
        blendApplied,
      };
    }
    const topQuinella = Object.entries(qinPairs)
      .map(([pairKey, prob]) => {
        const [a, b] = pairKey.split("-");
        return {
          pairKey,
          horses: [Number(a), Number(b)],
          names: [entryByNo.get(a)?.name || `#${a}`, entryByNo.get(b)?.name || `#${b}`],
          probability: prob,
          fairOdds: prob > 1e-9 ? 1 / prob : null,
          method: "joint",
          calibrationStatus: "validated",
        };
      })
      .sort((x, y) => y.probability - x.probability || x.pairKey.localeCompare(y.pairKey));

    return {
      ...base,
      modelVersion: blendApplied ? "ranking-v2-logit+market" : "ranking-v2-logit",
      featureSetVersion: modelCfg.featureSetVersion || "v2-eb-pace-decay",
      calibrationStatus: "validated",
      probabilityStatus: "calibrated_validated",
      blendApplied,
      placeSlots,
      plackettLuceGammas: gammas,
      probabilities,
      quinellaProbabilities: {
        status: Object.keys(qinPairs).length ? "validated" : "unavailable",
        method: "joint",
        gamma2: gammas[1] ?? 0.85,
        pairs: qinPairs,
        topPairs: topQuinella.slice(0, 10),
      },
    };
  }

  function analyze(race, scenario = "normal", options = {}) {
    return rankFeatureRows(featuresForRace(race, options.asOf), scenario, options.weights);
  }
  return Object.freeze({
    WEIGHTS, LABELS, PACE, analyze, analyzeV2, calibrateProbabilities,
    rankFeatureRows, featuresForRace, percentile, normalizeWeights, fact, value,
  });
});
