/* Deterministic local review metrics. No network, result fetching or persistence. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const EPSILON = 1e-12;
  const METRIC_DEFINITIONS_V1 = Object.freeze([
    { id: "top_k_hit", version: "metric-v1", parameters: { k: 3 }, eligibility: "final_race_with_declared_field", denominator: "eligible finalized races", tieRule: "ranking-v1 deterministic tie-break", deadHeatRule: "finisher position <= k counts as hit", withdrawalRule: "exclude withdrawn horses" },
    { id: "spearman_rank", version: "metric-v1", eligibility: "final_race_with_declared_field", denominator: "eligible races with at least 3 finishers", tieRule: "average predicted ranks", deadHeatRule: "average official ranks", withdrawalRule: "exclude withdrawn/cancelled/void entries" },
    { id: "brier_multiclass", version: "metric-v1", eligibility: "final_race_with_validated_probability", denominator: "eligible finalized races with probabilities summing to 1", tieRule: "fractional dead-heat target", deadHeatRule: "y_i=1/m for tied winners", withdrawalRule: "locked declared field must equal final valid field; no renormalization" },
    { id: "log_loss_multiclass", version: "metric-v1", eligibility: "final_race_with_validated_probability", denominator: "eligible finalized races with probabilities summing to 1", tieRule: "fractional dead-heat target", deadHeatRule: "y_i=1/m for tied winners", withdrawalRule: "locked declared field must equal final valid field; no renormalization" },
  ]);
  const ids = (values) => new Set((values || []).map(String));
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  const averageRank = (rows, value) => {
    const ordered = [...rows].sort((a, b) => value(a) - value(b));
    return new Map(ordered.map((row, i) => {
      const same = ordered.filter((other) => value(other) === value(row));
      const first = ordered.findIndex((other) => value(other) === value(row));
      return [row, first + (same.length + 1) / 2];
    }));
  };
  const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
  function validFinalResult(result) {
    return result && ["final", "dead_heat"].includes(result.status)
      && Array.isArray(result.placings) && !result.placings.some((p) => !Number.isInteger(p.horseNo) || !Number.isInteger(p.position));
  }
  function finalField(result) {
    const out = new Set((result.placings || []).map((p) => String(p.horseNo)));
    // Include started non-finishers (DNF/PU/FE/UR/DISQ) in I_r so they count as y=0 without mismatch.
    for (const nf of result.nonFinishers || []) {
      const id = typeof nf === "object" && nf !== null ? nf.horseNo : nf;
      if (id != null) out.add(String(id));
    }
    return out;
  }
  function ndcg3(predictions, result) {
    const eligible = (predictions || []).filter((p) => !p.withdrawn && finite(p.relativeRank));
    if (!eligible.length) return null;
    const posByNo = new Map((result.placings || []).map((p) => [String(p.horseNo), p.position]));
    const rel = (hno) => {
      const pos = posByNo.get(String(hno));
      return Number.isInteger(pos) && pos >= 1 ? Math.max(0, 4 - pos) : 0;
    };
    const ordered = [...eligible].sort((a, b) => a.relativeRank - b.relativeRank);
    const dcg = ordered.slice(0, 3).reduce((s, p, idx) => s + rel(p.horseNo ?? p.entrySnapshotId) / Math.log2(idx + 2), 0);
    const idealRels = eligible.map((p) => rel(p.horseNo ?? p.entrySnapshotId)).sort((a, b) => b - a);
    const idcg = idealRels.slice(0, 3).reduce((s, r, idx) => s + r / Math.log2(idx + 2), 0);
    return idcg > EPSILON ? dcg / idcg : 0;
  }
  function lockedField(predictions) {
    return new Set((predictions || []).map((p) => String(p.horseNo ?? p.entrySnapshotId)));
  }
  function topK(predictions, result, k = 3) {
    const eligible = (predictions || []).filter((p) => !p.withdrawn && finite(p.relativeRank));
    const top = new Set(eligible.sort((a, b) => a.relativeRank - b.relativeRank).slice(0, k).map((p) => String(p.horseNo ?? p.entrySnapshotId)));
    return (result.placings || []).some((p) => p.position <= k && top.has(String(p.horseNo))) ? 1 : 0;
  }
  function rankResult(predictions, result) {
    const finishers = new Set((result.placings || []).map((p) => String(p.horseNo)));
    const eligible = (predictions || []).filter((p) => !p.withdrawn && finishers.has(String(p.horseNo)) && finite(p.relativeRank));
    if (eligible.length < 3) return null;
    const predicted = averageRank(eligible, (p) => p.relativeRank);
    const official = averageRank(eligible, (p) => {
      const placement = result.placings.find((item) => String(item.horseNo) === String(p.horseNo));
      return placement.position;
    });
    const xs = eligible.map((p) => predicted.get(p)), ys = eligible.map((p) => official.get(p));
    const mx = mean(xs), my = mean(ys);
    const numerator = xs.reduce((sum, x, i) => sum + (x - mx) * (ys[i] - my), 0);
    const dx = Math.sqrt(xs.reduce((sum, x) => sum + (x - mx) ** 2, 0));
    const dy = Math.sqrt(ys.reduce((sum, y) => sum + (y - my) ** 2, 0));
    return dx && dy ? numerator / (dx * dy) : 0;
  }
  function probabilityMetric(predictions, result, kind) {
    if (!validFinalResult(result)) return { value: undefined, reason: "missing_snapshot" };
    const declared = lockedField(predictions);
    const final = finalField(result);
    if (declared.size !== final.size || [...declared].some((id) => !final.has(id))) return { value: undefined, reason: "withdrawal_field_mismatch" };
    const rows = (predictions || []).filter((p) => !p.withdrawn);
    if (!rows.length || rows.some((p) => p.calibrationStatus !== "validated" || !finite(p.pWin) || p.pWin < 0 || p.pWin > 1)) return { value: undefined, reason: "invalid_probability" };
    const sum = rows.reduce((s, p) => s + p.pWin, 0);
    if (Math.abs(sum - 1) > 1e-9) return { value: undefined, reason: "invalid_probability" };
    const winners = new Set((result.placings || []).filter((p) => p.position === 1).map((p) => String(p.horseNo)));
    const target = rows.map((p) => winners.has(String(p.horseNo)) ? 1 / winners.size : 0);
    if (kind === "brier_multiclass") return { value: rows.reduce((s, p, i) => s + (p.pWin - target[i]) ** 2, 0), reason: null };
    return { value: -rows.reduce((s, p, i) => s + target[i] * Math.log(Math.max(p.pWin, 1e-15)), 0), reason: null };
  }
  function metric(id, rows, parameters = {}) {
    const definition = METRIC_DEFINITIONS_V1.find((item) => item.id === id);
    if (!definition) throw new Error(`Unknown metric: ${id}`);
    const k = parameters.k ?? definition.parameters?.k ?? 3;
    const values = [], exclusionReasons = [];
    for (const row of rows || []) {
      if (!validFinalResult(row.result)) { exclusionReasons.push("missing_snapshot"); continue; }
      if (id === "top_k_hit") values.push(topK(row.predictions, row.result, k));
      else if (id === "spearman_rank") {
        const value = rankResult(row.predictions, row.result);
        if (value == null) exclusionReasons.push("dead_heat_ineligible"); else values.push(value);
      } else {
        const result = probabilityMetric(row.predictions, row.result, id);
        if (result.reason) exclusionReasons.push(result.reason); else values.push(result.value);
      }
    }
    return { id, version: "metric-v1", parameters: { k: id === "top_k_hit" ? k : undefined }, value: mean(values), denominator: values.length, includedRaceCount: values.length, exclusionReasons };
  }
  function review(input) {
    const rows = (input.rows || []).map((row) => ({
      kind: "analysis_only", analysisRunId: row.analysisRunId, ticketPlanId: null,
      dataState: row.dataState || "partial", predictionCount: (row.predictions || []).length,
      metricResults: [], metricDefinitions: METRIC_DEFINITIONS_V1.map((d) => d.id),
      sourceArtifactIds: row.sourceArtifactIds || [], includedInAggregate: false,
    }));
    const metrics = ["top_k_hit", "spearman_rank", "brier_multiclass", "log_loss_multiclass"]
      .map((id) => metric(id, input.races || []));
    return { version: "review-v1", meetingId: input.meetingId, rows, metricDefinitions: METRIC_DEFINITIONS_V1, metrics };
  }
  function evaluateTopPickSettlement({ pool = "WIN", horseNo, stakeCents = 10000, dividendRows = [], result }) {
    if (!result || result.status !== "final") {
      return { status: "unavailable", reason: result?.status === "dead_heat" ? "dead_heat_unsplit" : "missing_or_non_final_result" };
    }
    const poolRows = (dividendRows || []).filter((r) => r && r.pool === pool && r.settlementReady === true
      && Number.isSafeInteger(r.baseStakeCents) && r.baseStakeCents > 0
      && Number.isSafeInteger(r.dividendCents) && r.dividendCents >= 0);
    if (!poolRows.length) {
      return { status: "unavailable", reason: "unverified_dividend_unit" };
    }
    const hit = poolRows.find((r) => {
      const slotHorse = r.selection?.legs?.[0]?.slots?.[0]?.horseNo;
      if (Number.isInteger(slotHorse)) return slotHorse === Number(horseNo);
      return String(r.combination || "").trim() === String(horseNo);
    });
    const grossReturnCents = hit ? Math.floor((hit.dividendCents * stakeCents) / hit.baseStakeCents) : 0;
    return {
      status: hit ? "won" : "lost",
      pool,
      horseNo: Number(horseNo),
      stakeCents,
      grossReturnCents,
      netProfitCents: grossReturnCents - stakeCents,
      unitVerification: hit?.unitVerification || poolRows[0]?.unitVerification || "verified",
    };
  }

  function evaluateTopPickEv({ horseNo, prob, quoteSnapshot, stakeCents = 10000 }) {
    if (!Number.isFinite(prob) || prob < 0 || prob > 1) {
      return { status: "unavailable", reason: "missing_validated_probability" };
    }
    const qField = quoteSnapshot?.quote?.value;
    if (!qField || !["official", "manual_verified"].includes(qField.status) || !Number.isFinite(qField.value) || qField.value < 1) {
      return { status: "unavailable", reason: "missing_verified_market_quote" };
    }
    const expectedGrossCents = Math.round(prob * qField.value * stakeCents);
    return {
      status: "available",
      horseNo: Number(horseNo),
      prob,
      quote: qField.value,
      quoteStatus: qField.status,
      stakeCents,
      expectedGrossCents,
      expectedEvCents: expectedGrossCents - stakeCents,
      expectedEvPct: (prob * qField.value) - 1,
    };
  }

  return Object.freeze({
    METRIC_DEFINITIONS_V1,
    metric,
    review,
    validFinalResult,
    ndcg3,
    evaluateTopPickSettlement,
    evaluateTopPickEv,
  });
});
