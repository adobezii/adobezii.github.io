/* Unified model-reading & structural-score view engine shared by workbench.html & classic.html. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.GuayanModelView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const STRUCTURAL_WEIGHTS = Object.freeze({
    conditionFit: 30,
    recentForm: 25,
    ratingWeightBalance: 20,
    drawCourseFit: 15,
    connections: 10,
  });
  const STRUCTURAL_LABELS = Object.freeze({
    conditionFit: "條件匹配",
    recentForm: "近績",
    ratingWeightBalance: "評分與負磅",
    drawCourseFit: "檔位",
    connections: "騎練",
  });

  function finite(x) {
    return typeof x === "number" && Number.isFinite(x);
  }

  function fieldVal(obj, key) {
    if (!obj || typeof obj !== "object") return null;
    const f = obj.fields?.[key];
    if (f && typeof f === "object" && Object.hasOwn(f, "value")) {
      return (f.status === "official" || f.status === "manual_verified" || f.status == null) ? f.value : null;
    }
    return obj[key] ?? null;
  }

  function runnerNoOf(entry) {
    return Number(fieldVal(entry, "no") ?? entry?.no ?? entry?.horseNo ?? 0);
  }

  function runnerNameOf(entry) {
    return String(fieldVal(entry, "name") ?? entry?.name ?? entry?.horseName ?? `#${runnerNoOf(entry)}`).trim();
  }

  function activeEntriesOf(race) {
    return (race?.entries || []).filter((e) => e && e.entryStatus !== "withdrawn" && runnerNoOf(e) > 0);
  }

  /**
   * 依資產實際版本字串解析真實模型短名，絕不拿舊 `v8` 鍵名誤當版本號。
   */
  function resolveModelShort(artifact, fallback = "模型") {
    if (!artifact || typeof artifact !== "object") return fallback;
    if (typeof artifact.modelShort === "string" && artifact.modelShort.trim()) {
      const short = artifact.modelShort.trim().replace(/-full$/i, "");
      if (/^V9$/i.test(short)) return "V9.0";
      return short;
    }
    const ver = String(artifact.modelVersion || "").trim();
    if (!ver) return fallback;
    if (/^Hybrid67_V8GroupRoute_33_GBDTv81/i.test(ver) || /^V9(?:\.0)?\b/i.test(ver)) return "V9.0";
    if (/^V10_1_/i.test(ver) || /^V10\.1/i.test(ver)) return "V10.1";
    if (/^V10_0_/i.test(ver) || /^V10\.0/i.test(ver)) return "V10.0";
    if (/^V9\.9\.1/i.test(ver)) return "V9.9.1";
    if (/^V8/i.test(ver)) return "V8.0";
    if (/^V7/i.test(ver)) return "V7";
    return ver.slice(0, 20);
  }

  function validateWinArtifact(race, artifact, meetingDate, fallbackLabel = "模型") {
    const rno = Number(race?.no ?? race?.raceNo ?? 0);
    const active = activeEntriesOf(race);
    const expected = new Set(active.map((e) => runnerNoOf(e)));
    if (!artifact) {
      return { ok: false, reason: "missing_artifact", label: fallbackLabel, modelVersion: null, probsByNo: new Map(), rankByNo: new Map(), top1No: null, top1Prob: null };
    }
    if (meetingDate && artifact.meetingDate && artifact.meetingDate !== meetingDate) {
      return { ok: false, reason: "meeting_date_mismatch", label: resolveModelShort(artifact, fallbackLabel), modelVersion: artifact.modelVersion || null, probsByNo: new Map(), rankByNo: new Map(), top1No: null, top1Prob: null };
    }
    const rr = (artifact.races || []).find((item) => Number(item.raceNo) === rno);
    if (!rr || !rr.probabilities || typeof rr.probabilities !== "object") {
      return { ok: false, reason: "missing_race_probabilities", label: resolveModelShort(artifact, fallbackLabel), modelVersion: artifact.modelVersion || null, probsByNo: new Map(), rankByNo: new Map(), top1No: null, top1Prob: null };
    }
    const probsByNo = new Map();
    for (const [k, v] of Object.entries(rr.probabilities)) {
      const no = Number(k);
      const pWin = Number(v?.pWin);
      if (!Number.isInteger(no) || !finite(pWin) || pWin < 0 || pWin > 1) {
        return { ok: false, reason: "invalid_probability_value", label: resolveModelShort(artifact, fallbackLabel), modelVersion: artifact.modelVersion || null, probsByNo: new Map(), rankByNo: new Map(), top1No: null, top1Prob: null };
      }
      probsByNo.set(no, {
        pWin,
        pPlace: finite(Number(v?.pPlace)) ? Number(v.pPlace) : null,
        fairOdds: finite(Number(v?.fairOdds)) ? Number(v.fairOdds) : null,
      });
    }
    for (const no of expected) {
      if (!probsByNo.has(no)) {
        return { ok: false, reason: "starter_mismatch", label: resolveModelShort(artifact, fallbackLabel), modelVersion: artifact.modelVersion || null, probsByNo: new Map(), rankByNo: new Map(), top1No: null, top1Prob: null };
      }
    }
    const ranked = [...expected].sort((a, b) => (probsByNo.get(b).pWin - probsByNo.get(a).pWin) || (a - b));
    const rankByNo = new Map(ranked.map((no, idx) => [no, idx + 1]));
    const top1No = ranked[0] ?? null;
    return {
      ok: true,
      reason: null,
      label: resolveModelShort(artifact, fallbackLabel),
      modelVersion: artifact.modelVersion || null,
      trainingCutoff: artifact.trainingCutoff || null,
      probsByNo,
      rankByNo,
      top1No,
      top1Prob: top1No != null ? probsByNo.get(top1No).pWin : null,
    };
  }

  /**
   * 統一核驗 V9.9.1：同時兼容 `inclusion` 與 `runners[].pTop3` 兩種格式，
   * 若兩者同場皆存在則嚴格檢查每個馬號差值 ≤ 1e-4，衝突即報錯不補零。
   * 若排位 PDF 之後出現明確退賽（`rr.withdrawnHorseNos` 或 `opts.scratchedNos`），
   * 僅在實際出賽馬集合與機率總和守恆（≈3）皆通過時接受，未說明缺馬仍拒載。
   */
  function validateV991Artifact(race, artifact, meetingDate, opts = {}) {
    const rno = Number(race?.no ?? race?.raceNo ?? 0);
    const active = activeEntriesOf(race);
    const expectedAll = new Set(active.map((e) => runnerNoOf(e)));
    const fail = (reason, detail = null) => ({
      ok: false,
      reason,
      detail,
      label: resolveModelShort(artifact, "V9.9.1"),
      modelVersion: artifact?.modelVersion || null,
      pick: [],
      pickOrderByNo: new Map(),
      pTop3ByNo: new Map(),
      rankByNo: new Map(),
      withdrawnHorseNos: [],
      top1PickNo: null,
      highestPTop3No: null,
      highestPTop3: null,
    });
    if (!artifact) return fail("missing_v991_artifact");
    if (meetingDate && artifact.meetingDate && artifact.meetingDate !== meetingDate) {
      return fail("meeting_date_mismatch");
    }
    const rr = (artifact.races || []).find((item) => Number(item.raceNo) === rno);
    if (!rr) return fail("missing_v991_race");

    const hasInclusion = rr.inclusion && typeof rr.inclusion === "object" && Object.keys(rr.inclusion).length > 0;
    const hasRunners = Array.isArray(rr.runners) && rr.runners.length > 0;
    if (!hasInclusion && !hasRunners) return fail("missing_v991_probabilities");

    const incMap = new Map();
    if (hasInclusion) {
      for (const [k, v] of Object.entries(rr.inclusion)) {
        const no = Number(k);
        const p = Number(v);
        if (!Number.isInteger(no) || !finite(p) || p < 0 || p > 1) return fail("invalid_inclusion_value");
        incMap.set(no, p);
      }
    }

    const runMap = new Map();
    if (hasRunners) {
      for (const r of rr.runners) {
        const no = Number(r?.horseNo ?? r?.no);
        const p = Number(r?.pTop3);
        if (!Number.isInteger(no) || !finite(p) || p < 0 || p > 1) return fail("invalid_runner_ptop3_value");
        runMap.set(no, p);
      }
    }

    if (hasInclusion && hasRunners) {
      if (incMap.size !== runMap.size) {
        return fail("v991_format_mismatch", `inclusion(${incMap.size}) vs runners(${runMap.size})`);
      }
      for (const [no, pInc] of incMap.entries()) {
        if (!runMap.has(no) || Math.abs(pInc - runMap.get(no)) > 1e-4) {
          return fail("v991_format_mismatch", `horse #${no} inclusion=${pInc} vs runners.pTop3=${runMap.get(no)}`);
        }
      }
    }

    const pTop3ByNo = hasInclusion ? incMap : runMap;
    // Never accept unknown horse numbers outside declared starters
    if ([...pTop3ByNo.keys()].some((no) => !expectedAll.has(no))) {
      return fail("v991_starter_mismatch");
    }
    const withdrawnSet = new Set(
      [
        ...(Array.isArray(rr.withdrawnHorseNos) ? rr.withdrawnHorseNos : []),
        ...(Array.isArray(opts.scratchedNos) ? opts.scratchedNos : []),
      ]
        .map(Number)
        .filter((no) => Number.isInteger(no) && expectedAll.has(no) && !pTop3ByNo.has(no))
    );
    const expected = new Set([...expectedAll].filter((no) => !withdrawnSet.has(no)));
    if (pTop3ByNo.size !== expected.size || [...expected].some((no) => !pTop3ByNo.has(no))) {
      return fail("v991_starter_mismatch");
    }
    if (withdrawnSet.size > 0) {
      const pSum = [...pTop3ByNo.values()].reduce((s, p) => s + p, 0);
      const targetSum = Math.min(3, expected.size);
      if (!finite(pSum) || Math.abs(pSum - targetSum) > 1e-3) {
        return fail("v991_probability_sum_mismatch", `sum=${pSum}`);
      }
    }

    const pick = (Array.isArray(rr.pick) ? rr.pick : []).map(Number);
    if (pick.length !== 3 || new Set(pick).size !== 3 || pick.some((no) => !expected.has(no))) {
      return fail("v991_pick_mismatch");
    }
    const pickOrderByNo = new Map(pick.map((no, idx) => [no, idx + 1]));
    const ranked = [...expected].sort((a, b) => (pTop3ByNo.get(b) - pTop3ByNo.get(a)) || ((pickOrderByNo.get(a) || 99) - (pickOrderByNo.get(b) || 99)) || (a - b));
    const rankByNo = new Map(ranked.map((no, idx) => [no, idx + 1]));
    const highestPTop3No = ranked[0] ?? null;

    return {
      ok: true,
      reason: null,
      detail: null,
      label: resolveModelShort(artifact, "V9.9.1"),
      modelVersion: artifact.modelVersion || "V9.9.1-joint-form96",
      trainingCutoff: artifact.trainingCutoff || null,
      pick,
      pickOrderByNo,
      pTop3ByNo,
      rankByNo,
      withdrawnHorseNos: [...withdrawnSet].sort((a, b) => a - b),
      top1PickNo: pick[0] ?? null,
      highestPTop3No,
      highestPTop3: highestPTop3No != null ? pTop3ByNo.get(highestPTop3No) : null,
      setScore: finite(Number(rr.setScore)) ? Number(rr.setScore) : null,
    };
  }

  /**
   * 重用 `RankingEngine` 五維結構分（條件匹配 30%、近績 25%、評分負磅 20%、檔位 15%、騎練 10%），
   * 嚴格要求至少 2 維有效且有效權重 >= 40%，不足則不評分（絕不補零）。
   */
  function computeStructuralScores(race, opts = {}) {
    const engine = opts.rankingEngine || root?.RankingEngine || (typeof require === "function" ? require("./ranking.js") : null);
    if (!engine?.analyze || !race) {
      return { ok: false, reason: "missing_ranking_engine", byNo: new Map(), top1No: null, top1Score: null };
    }
    const analysis = engine.analyze(race, opts.pace || "normal", { asOf: opts.asOf || null });
    const allRows = Array.isArray(analysis?.allResults) ? analysis.allResults : (Array.isArray(analysis?.results) ? analysis.results : []);
    const byNo = new Map();
    const eligibleRows = [];

    for (const row of allRows) {
      const no = runnerNoOf(row.entry);
      if (no <= 0) continue;
      const dims = Object.entries(STRUCTURAL_WEIGHTS).map(([key, weight]) => {
        const sub = row.subs?.[key];
        const feat = row.features?.[key] || {};
        const hasVal = finite(sub);
        return {
          key,
          label: STRUCTURAL_LABELS[key] || key,
          weight,
          subScore: hasVal ? Math.round(sub * 10) / 10 : null,
          coverage: finite(feat.coverage) ? feat.coverage : (hasVal ? 1 : 0),
          note: feat.note || (hasVal ? "" : "欄位未提供"),
        };
      });
      const observedDims = dims.filter((d) => d.subScore != null).length;
      const observedWeight = finite(row.observedWeight)
        ? Math.round(row.observedWeight * 10) / 10
        : dims.reduce((sum, d) => sum + (d.subScore != null ? d.weight : 0), 0);
      const eligible = observedDims >= 2 && observedWeight >= 40 && finite(row.score);
      const score = eligible ? Math.round(row.score * 10) / 10 : null;
      const rec = {
        horseNo: no,
        eligible,
        score,
        rawScore: eligible ? row.score : null,
        rank: null,
        observedDims,
        observedWeight,
        dims,
        ineligibleReason: eligible ? null : `有效維度 ${observedDims}/5 · 有效權重 ${observedWeight}%（需 ≥2 維且 ≥40%）`,
      };
      byNo.set(no, rec);
      if (eligible) eligibleRows.push(rec);
    }

    eligibleRows.sort((a, b) => (b.rawScore - a.rawScore) || (a.horseNo - b.horseNo));
    eligibleRows.forEach((rec, idx) => { rec.rank = idx + 1; });
    const top1 = eligibleRows[0] || null;
    return {
      ok: eligibleRows.length > 0,
      reason: eligibleRows.length > 0 ? null : "insufficient_structural_coverage",
      byNo,
      top1No: top1 ? top1.horseNo : null,
      top1Score: top1 ? top1.score : null,
    };
  }

  /**
   * 單場多模型完整對照表：分開原始勝率、Base/Gear 配對與臨場修正，不混用、不補零。
   */
  function buildRaceModelTable(input = {}, race) {
    const meetingDate = String(input.meetingDate || input.meeting?.source?.meetingDate || "");
    const rno = Number(race?.no ?? race?.raceNo ?? 0);
    const v9 = validateWinArtifact(race, input.v9, meetingDate, "V9.0");
    const v10 = validateWinArtifact(race, input.v10Shadow, meetingDate, "V10.1");
    const v991 = validateV991Artifact(race, input.v991, meetingDate);
    const structural = computeStructuralScores(race, {
      pace: input.pace || "normal",
      asOf: input.meeting?.source?.capturedAt || null,
      rankingEngine: input.rankingEngine,
    });
    const liveRunners = input.liveAdjust?.races?.[String(rno)]?.runners || {};
    const gearRunners = input.officialGear?.meetingId === input.meeting?.source?.meetingId
      ? (input.officialGear?.runners || {})
      : {};

    const rows = activeEntriesOf(race).map((entry) => {
      const no = runnerNoOf(entry);
      const pV9Raw = v9.ok ? v9.probsByNo.get(no)?.pWin ?? null : null;
      const pV10Raw = v10.ok ? v10.probsByNo.get(no)?.pWin ?? null : null;
      const dualConsensus = (finite(pV9Raw) && finite(pV10Raw)) ? (pV9Raw + pV10Raw) / 2 : null;
      const dualDiffPp = (finite(pV9Raw) && finite(pV10Raw)) ? Math.abs(pV10Raw - pV9Raw) * 100 : null;
      const dualSignedPp = (finite(pV9Raw) && finite(pV10Raw)) ? (pV10Raw - pV9Raw) * 100 : null;
      const pTop3 = v991.ok ? v991.pTop3ByNo.get(no) ?? null : null;
      const pickOrder = v991.ok ? v991.pickOrderByNo.get(no) ?? null : null;
      const st = structural.byNo.get(no) || null;
      const live = liveRunners[String(no)] || null;
      const livePWin = finite(live?.pWin) ? live.pWin : null;
      const liveDeltaPp = (finite(livePWin) && finite(pV9Raw)) ? (livePWin - pV9Raw) * 100 : null;
      const gearItem = entry.id ? gearRunners[entry.id] : null;
      const gearPair = (gearItem && finite(gearItem.base) && finite(gearItem.gearWin))
        ? { base: gearItem.base, gearWin: gearItem.gearWin }
        : null;

      const v9Rank = v9.ok ? v9.rankByNo.get(no) ?? null : null;
      const v10Rank = v10.ok ? v10.rankByNo.get(no) ?? null : null;
      const rankDelta = (v9Rank != null && v10Rank != null) ? (v10Rank - v9Rank) : null;
      const consensusState = (v9Rank != null && v10Rank != null)
        ? (v9Rank === 1 && v10Rank === 1
          ? "agree_top1"
          : (v9Rank <= 3 && v10Rank <= 3 ? "agree_top3" : (Math.abs(rankDelta) >= 3 ? "diverge" : "near")))
        : "single_model";
      const observedWeight = finite(st?.observedWeight) ? st.observedWeight : null;
      const observedDims = Number.isInteger(st?.observedDims) ? st.observedDims : 0;
      const confidence = observedWeight == null ? "低" : (observedWeight >= 80 ? "高" : observedWeight >= 55 ? "中" : "低");

      return {
        raceNo: rno,
        horseNo: no,
        name: runnerNameOf(entry),
        entry,
        pV9Raw,
        v9Rank,
        pV10Raw,
        v10Rank,
        rankDelta,
        consensusState,
        dualConsensus,
        dualDiffPp,
        dualSignedPp,
        pTop3,
        v991Rank: v991.ok ? v991.rankByNo.get(no) ?? null : null,
        pickOrder,
        isHighestPTop3: v991.ok && v991.highestPTop3No === no,
        observedWeight,
        observedDims,
        confidence,
        structuralScore: st?.eligible ? st.score : null,
        structuralRank: st?.eligible ? st.rank : null,
        structural: st,
        livePWin,
        liveDeltaPp,
        gearPair,
      };
    });

    const dualRankOrdered = rows.filter((r) => finite(r.dualConsensus)).sort((a, b) => (b.dualConsensus - a.dualConsensus) || (a.horseNo - b.horseNo));
    const dualRankByNo = new Map(dualRankOrdered.map((r, idx) => [r.horseNo, idx + 1]));
    for (const r of rows) r.dualRank = dualRankByNo.get(r.horseNo) ?? null;

    return {
      raceNo: rno,
      models: { v9, v10, v991, structural },
      rows,
      byNo: new Map(rows.map((r) => [r.horseNo, r])),
    };
  }

  /**
   * 全日多模型首選概覽與一致／分歧計數（缺模型場次不計入對應分母，絕不把一致率稱為命中率）。
   */
  function buildMeetingOverview(input = {}) {
    const races = Array.isArray(input.meeting?.races) ? input.meeting.races : [];
    const items = [];
    let dualEligible = 0, dualAgree = 0;
    let triEligible = 0, triAgree = 0;
    let quadEligible = 0, quadAgree = 0;

    for (const race of races) {
      const tbl = buildRaceModelTable(input, race);
      const { v9, v10, v991, structural } = tbl.models;
      const byNo = tbl.byNo;
      const nameOf = (no) => (no != null ? (byNo.get(no)?.name || `#${no}`) : null);

      const hasDual = v9.ok && v10.ok && v9.top1No != null && v10.top1No != null;
      const isDualAgree = hasDual && v9.top1No === v10.top1No;
      if (hasDual) {
        dualEligible += 1;
        if (isDualAgree) dualAgree += 1;
      }

      const hasTri = hasDual && v991.ok && v991.top1PickNo != null;
      const isTriAgree = hasTri && isDualAgree && v991.top1PickNo === v9.top1No;
      if (hasTri) {
        triEligible += 1;
        if (isTriAgree) triAgree += 1;
      }

      const hasQuad = hasTri && structural.ok && structural.top1No != null;
      const isQuadAgree = hasQuad && isTriAgree && structural.top1No === v9.top1No;
      if (hasQuad) {
        quadEligible += 1;
        if (isQuadAgree) quadAgree += 1;
      }

      items.push({
        raceNo: tbl.raceNo,
        v9Top1: v9.ok ? { no: v9.top1No, name: nameOf(v9.top1No), pWin: v9.top1Prob, label: v9.label } : null,
        v10Top1: v10.ok ? { no: v10.top1No, name: nameOf(v10.top1No), pWin: v10.top1Prob, label: v10.label } : null,
        v991Pick1: v991.ok ? {
          no: v991.top1PickNo,
          name: nameOf(v991.top1PickNo),
          pTop3: v991.pTop3ByNo.get(v991.top1PickNo) ?? null,
          pick: v991.pick,
          highestNo: v991.highestPTop3No,
          highestName: nameOf(v991.highestPTop3No),
          highestPTop3: v991.highestPTop3,
          differsFromHighest: v991.top1PickNo !== v991.highestPTop3No,
        } : null,
        structuralTop1: structural.ok ? { no: structural.top1No, name: nameOf(structural.top1No), score: structural.top1Score } : null,
        hasDual,
        isDualAgree,
        isDualDivergent: hasDual && !isDualAgree,
        hasTri,
        isTriAgree,
        hasQuad,
        isQuadAgree,
        missingReasons: [
          !v9.ok ? `V9:${v9.reason}` : null,
          !v10.ok ? `V10:${v10.reason}` : null,
          !v991.ok ? `V9.9.1:${v991.reason}` : null,
          !structural.ok ? `結構分:${structural.reason}` : null,
        ].filter(Boolean),
      });
    }

    return {
      races: items,
      agreement: {
        dual: { agree: dualAgree, eligible: dualEligible },
        tri: { agree: triAgree, eligible: triEligible },
        quad: { agree: quadAgree, eligible: quadEligible },
      },
    };
  }

  return {
    STRUCTURAL_WEIGHTS,
    STRUCTURAL_LABELS,
    resolveModelShort,
    validateWinArtifact,
    validateV991Artifact,
    computeStructuralScores,
    buildRaceModelTable,
    buildMeetingOverview,
  };
});
