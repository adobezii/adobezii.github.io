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

  const DEFAULT_OPTIONS = {
    totalBudget: 500,
    mode: "tiered", // "flat" | "tiered" | "capped"
    stopLossPct: 0.6,
    maxRaceShare: 0.2,
    minUnitHkd: 10,
    winMinProb: 0.08,
    winDualFloor: 0.06,
    winMinEdge: 0.05,
    winMinOdds: 1.4,
    winMaxOdds: 25.0,
    plaMinProb: 0.32,
    plaMinEdge: 0.04,
    plaMinOdds: 1.3,
    plaMaxOdds: 8.0,
    qinMinProb: 0.055,
    qinMinEvEdge: 0.05,
    qplMinProb: 0.14,
  };

  function finite(v) {
    return typeof v === "number" && Number.isFinite(v);
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function roundTo10(amount, minUnit = 10) {
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    const rounded = Math.round(amount / minUnit) * minUnit;
    return Math.max(minUnit, rounded);
  }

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

  function buildPoolMarketMap(context, raceNo, pool, placeSlots = 3) {
    const snaps = context?.snapshots;
    if (!Array.isArray(snaps)) return new Map();
    const quotes = new Map();
    for (const snap of snaps) {
      if (Number(snap.raceNo) !== Number(raceNo) || snap.pool !== pool || snap.status !== "available") continue;
      const key = String(snap.selectionKey || "");
      const odds = extractSnapshotOdds(snap);
      if (!key.startsWith("horse-") || !Number.isFinite(odds) || odds <= 1.0) continue;
      const hno = Number(key.slice(6));
      if (Number.isInteger(hno)) quotes.set(hno, odds);
    }
    if (!quotes.size) return new Map();
    let sumInv = 0;
    for (const odds of quotes.values()) sumInv += 1 / odds;
    const mass = pool === "PLA" ? placeSlots : 1.0;
    const out = new Map();
    for (const [hno, odds] of quotes.entries()) {
      out.set(hno, {
        odds,
        implied: sumInv > 0 ? clamp((mass * (1 / odds)) / sumInv, 0.001, 0.999) : null,
      });
    }
    return out;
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
   * 建構全日雙核共識＋Chapman 風控投注建議清單（含每場觀望判定）。
   */
  function buildMeetingAdvicePlan(input = {}, userOpts = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...userOpts };
    const meeting = input.meeting || null;
    const races = Array.isArray(meeting?.races) ? meeting.races : [];
    const v9Reg = input.v9 || null;
    const v10Reg = input.v10Shadow || null;
    const v991Reg = input.v991 || null;
    const context = input.context || null;
    const liveAdjust = input.liveAdjust || null;
    const oddsFlow = input.oddsFlow || null;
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
    const raceSummaries = [];

    for (const race of races) {
      const rno = Number(race.no ?? race.raceNo);
      const entries = Array.isArray(race.entries) ? race.entries : [];
      const liveRace = liveAdjust?.races?.[String(rno)]?.runners || {};
      const flowRace = oddsFlow?.races?.[String(rno)] || {};
      const flowRunners = flowRace.runners || {};
      const flowQin = flowRace.quinellaQuotes || {};
      const v9Probs = raceProbMap(v9Reg, rno) || {};
      const v10Probs = raceProbMap(v10Reg, rno) || {};
      const hasV10 = Object.keys(v10Probs).length > 0;
      const v9Top1 = top1HorseNo(v9Reg, rno);
      const v10Top1 = top1HorseNo(v10Reg, rno);

      const activeEntries = entries.filter((e) => !liveRace[String(runnerNoOf(e))]?.scratched);
      const placeSlots = activeEntries.length >= 7 ? 3 : 2;
      const winMkt = buildPoolMarketMap(context, rno, "WIN", 1);
      const plaMkt = buildPoolMarketMap(context, rno, "PLA", placeSlots);
      const entryByNo = new Map(activeEntries.map((e) => [runnerNoOf(e), e]));

      const raceItems = [];

      // 1. 獨贏 WIN：雙核共識 + Chapman 濾網
      const winCandidates = [];
      for (const entry of activeEntries) {
        const no = runnerNoOf(entry);
        const live = liveRace[String(no)] || null;
        const p9Raw = finite(live?.pWin) ? live.pWin : Number(v9Probs[String(no)]?.pWin);
        const p10Raw = hasV10 ? Number(v10Probs[String(no)]?.pWin) : NaN;
        if (!finite(p9Raw)) continue;
        if (hasV10 && !finite(p10Raw)) continue;
        const pCons = hasV10 ? (p9Raw + p10Raw) / 2 : p9Raw;
        if (pCons < opts.winMinProb) continue;
        if (hasV10 && Math.min(p9Raw, p10Raw) < opts.winDualFloor) continue;

        const mkt = winMkt.get(no);
        if (!mkt || !finite(mkt.odds) || !finite(mkt.implied)) continue;
        if (mkt.odds < opts.winMinOdds || mkt.odds > opts.winMaxOdds) continue;

        const edge = pCons - mkt.implied;
        if (edge < opts.winMinEdge) continue;

        const flow = flowRunners[String(no)] || null;
        const bothTop1 = hasV10 ? (v9Top1 === no && v10Top1 === no) : (v9Top1 === no);
        const reasons = [
          hasV10
            ? `雙核共識 ${(pCons * 100).toFixed(1)}%（V9 ${(p9Raw * 100).toFixed(1)}% / V10 ${(p10Raw * 100).toFixed(1)}%）`
            : `V9 勝率 ${(p9Raw * 100).toFixed(1)}%`,
          `去水優勢 +${(edge * 100).toFixed(1)}%`,
        ];
        if (bothTop1) reasons.push("雙核同首選");
        if (flow?.signal === "steam") reasons.push("熱捧共振");
        if (flow?.signal === "drift") reasons.push("賠率走冷警示");

        let tier = 1.0;
        if (flow?.signal !== "drift" && (edge >= 0.10 || (bothTop1 && edge >= 0.06))) {
          tier = 2.0;
        } else if (flow?.signal !== "drift" && edge >= 0.075) {
          tier = 1.5;
        }

        winCandidates.push({
          id: `R${rno}-WIN-${no}`,
          raceNo: rno,
          pool: "WIN",
          poolLabel: "獨贏",
          horses: [no],
          selectionText: `#${no} ${runnerNameOf(entry)}`,
          pModel: pCons,
          pV9: p9Raw,
          pV10: hasV10 ? p10Raw : null,
          odds: mkt.odds,
          implied: mkt.implied,
          edge,
          tier,
          flowSignal: flow?.signal || null,
          dualConsensus: hasV10,
          reasons,
          pendingOddsVerify: false,
        });
      }
      winCandidates.sort((a, b) => b.edge - a.edge);
      raceItems.push(...winCandidates.slice(0, 2).map((it) => attachPrep(it, rno)));

      // 2. 位置 PLA：穩健位置值博
      const plaCandidates = [];
      for (const entry of activeEntries) {
        const no = runnerNoOf(entry);
        const live = liveRace[String(no)] || null;
        const p9Pla = finite(live?.pPlace) ? live.pPlace : Number(v9Probs[String(no)]?.pPlace);
        const p10Pla = hasV10 ? Number(v10Probs[String(no)]?.pPlace) : NaN;
        if (!finite(p9Pla)) continue;
        const pPlaCons = hasV10 && finite(p10Pla) ? (p9Pla + p10Pla) / 2 : p9Pla;
        if (pPlaCons < opts.plaMinProb) continue;

        const mkt = plaMkt.get(no);
        if (!mkt || !finite(mkt.odds) || !finite(mkt.implied)) continue;
        if (mkt.odds < opts.plaMinOdds || mkt.odds > opts.plaMaxOdds) continue;

        const plaEdge = pPlaCons - mkt.implied;
        if (plaEdge < opts.plaMinEdge) continue;

        const flow = flowRunners[String(no)] || null;
        const reasons = [
          `位置機率 ${(pPlaCons * 100).toFixed(1)}%`,
          `位置優勢 +${(plaEdge * 100).toFixed(1)}%`,
        ];
        if (flow?.signal === "steam") reasons.push("熱捧共振");
        if (flow?.signal === "drift") reasons.push("賠率走冷警示");

        plaCandidates.push({
          id: `R${rno}-PLA-${no}`,
          raceNo: rno,
          pool: "PLA",
          poolLabel: "位置",
          horses: [no],
          selectionText: `#${no} ${runnerNameOf(entry)}`,
          pModel: pPlaCons,
          pV9: p9Pla,
          pV10: hasV10 && finite(p10Pla) ? p10Pla : null,
          odds: mkt.odds,
          implied: mkt.implied,
          edge: plaEdge,
          tier: flow?.signal !== "drift" && plaEdge >= 0.08 ? 1.5 : 1.0,
          flowSignal: flow?.signal || null,
          dualConsensus: hasV10 && finite(p10Pla),
          reasons,
          pendingOddsVerify: false,
        });
      }
      plaCandidates.sort((a, b) => b.edge - a.edge);
      if (plaCandidates.length) raceItems.push(attachPrep(plaCandidates[0], rno));

      // 3. 連贏 QIN & 位置 Q QPL：V10.1 × V9.9.1 共振優先
      const probSrc = v10Reg || v9Reg;
      const pr = probSrc?.races?.find((r) => Number(r.raceNo) === rno);
      const qinObj = pr?.quinellaPairs || null;
      const v991Race = v991Reg?.races?.find((r) => Number(r.raceNo) === rno);
      const v991Picks = new Set((v991Race?.pick || []).map(Number));

      if (qinObj && typeof qinObj === "object") {
        const qinCands = [];
        const qplCands = [];
        for (const [key, pVal] of Object.entries(qinObj)) {
          const pQin = Number(pVal);
          if (!finite(pQin) || pQin <= 0) continue;
          const parts = key.split(/[-,]/).map(Number).filter(Number.isInteger);
          if (parts.length !== 2) continue;
          const [a, b] = parts[0] < parts[1] ? parts : [parts[1], parts[0]];
          if (!entryByNo.has(a) || !entryByNo.has(b)) continue;
          const resonant = v991Picks.has(a) && v991Picks.has(b);
          if (!resonant) continue; // 嚴格風控：僅取 V10 × V9.9.1 共振對

          const qinOddsRaw = flowQin[`${a}-${b}`] ?? flowQin[`${b}-${a}`] ?? null;
          const qinOdds = finite(Number(qinOddsRaw)) && Number(qinOddsRaw) > 1 ? Number(qinOddsRaw) : null;
          const nameA = runnerNameOf(entryByNo.get(a));
          const nameB = runnerNameOf(entryByNo.get(b));
          const selText = `#${a}-${b} ${nameA} × ${nameB}`;

          if (pQin >= opts.qinMinProb) {
            const evEdge = qinOdds ? (pQin * qinOdds - 1) : null;
            if (evEdge === null || evEdge >= opts.qinMinEvEdge) {
              const reasons = [
                `V10×V9.9.1 ★共振`,
                `連贏機率 ${(pQin * 100).toFixed(1)}%`,
                evEdge !== null ? `EV +${(evEdge * 100).toFixed(1)}%` : "待連贏開盤核對賠率",
              ];
              qinCands.push({
                id: `R${rno}-QIN-${a}-${b}`,
                raceNo: rno,
                pool: "QIN",
                poolLabel: "連贏",
                horses: [a, b],
                selectionText: selText,
                pModel: pQin,
                pV9: null,
                pV10: pQin,
                odds: qinOdds,
                implied: qinOdds ? (1 / qinOdds) : null,
                edge: evEdge !== null ? evEdge : pQin,
                tier: pQin >= 0.08 ? 1.5 : 1.0,
                flowSignal: null,
                dualConsensus: true,
                resonant: true,
                reasons,
                pendingOddsVerify: qinOdds === null,
              });
            }
          }

          const pQpl = Math.min(0.65, pQin * 2.4);
          if (pQpl >= opts.qplMinProb) {
            qplCands.push({
              id: `R${rno}-QPL-${a}-${b}`,
              raceNo: rno,
              pool: "QPL",
              poolLabel: "位置Q",
              horses: [a, b],
              selectionText: selText,
              pModel: pQpl,
              pV9: null,
              pV10: pQpl,
              odds: null,
              implied: null,
              edge: pQpl - 0.12,
              tier: 1.0,
              flowSignal: null,
              dualConsensus: true,
              resonant: true,
              reasons: [`V10×V9.9.1 ★共振`, `推算位置Q ${(pQpl * 100).toFixed(1)}%`],
              pendingOddsVerify: true,
            });
          }
        }
        qinCands.sort((a, b) => b.pModel - a.pModel);
        qplCands.sort((a, b) => b.pModel - a.pModel);
        raceItems.push(...qinCands.slice(0, 2).map((it) => attachPrep(it, rno)));
        if (qplCands.length) raceItems.push(attachPrep(qplCands[0], rno));
      }

      const skipReason = raceItems.length
        ? null
        : (!winMkt.size
          ? "尚無官方獨贏賠率且無達標共振連贏，暫列觀望"
          : `無達標優勢馬（需雙核勝率 ≥${Math.round(opts.winMinProb * 100)}%、賠率 ≤${opts.winMaxOdds}x、去水優勢 ≥+${Math.round(opts.winMinEdge * 100)}%）`);

      raceSummaries.push({
        raceNo: rno,
        status: raceItems.length ? "bet" : "skip",
        itemCount: raceItems.length,
        skipReason,
      });
      items.push(...raceItems);
    }

    return {
      schemaVersion: "guayan-betting-advice-v1",
      date: input.date || meeting?.source?.meetingDate || "",
      venue: meeting?.source?.venue || "",
      items,
      raceSummaries,
      betRaceCount: raceSummaries.filter((r) => r.status === "bet").length,
      skipRaceCount: raceSummaries.filter((r) => r.status === "skip").length,
    };
  }

  /**
   * 預算與注碼分配（平注 / 信心分級 / 保守封頂），強制 $10 整數、單場 ≤20% 預算與總預算護欄。
   */
  function allocateStakes(plan, options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const totalBudget = clamp(Math.floor(Number(opts.totalBudget) || DEFAULT_OPTIONS.totalBudget), 50, 50000);
    const minUnit = opts.minUnitHkd;
    const mode = ["flat", "tiered", "capped"].includes(opts.mode) ? opts.mode : "tiered";
    const disabledIds = options.disabledIds || {};
    const maxRaceBudget = Math.max(minUnit, Math.floor((totalBudget * opts.maxRaceShare) / minUnit) * minUnit);
    const stopLossHkd = Math.round((totalBudget * opts.stopLossPct) / minUnit) * minUnit;

    const items = (plan?.items || []).map((item) => ({
      ...item,
      enabled: !disabledIds[item.id],
      stakeHkd: 0,
      raceCapped: false,
    }));

    const active = items.filter((it) => it.enabled);
    if (!active.length) {
      return {
        ...plan,
        budget: totalBudget,
        mode,
        maxRaceBudget,
        stopLossHkd,
        totalStakedHkd: 0,
        activeCount: 0,
        maxRaceStakedHkd: 0,
        items,
      };
    }

    // 1. 計算各注初始權重與建議金額
    const rawWeights = active.map((it) => {
      if (mode === "flat") return 1.0;
      if (mode === "capped") {
        const e = finite(it.edge) ? Math.max(0.02, it.edge) : 0.04;
        return clamp(e * 0.4, 0.02, 0.06);
      }
      return finite(it.tier) ? it.tier : 1.0;
    });

    const sumW = rawWeights.reduce((a, b) => a + b, 0) || 1;
    for (let i = 0; i < active.length; i++) {
      let rawAmt;
      if (mode === "capped") {
        rawAmt = totalBudget * rawWeights[i];
      } else {
        rawAmt = (totalBudget * rawWeights[i]) / sumW;
      }
      active[i].stakeHkd = roundTo10(rawAmt, minUnit);
    }

    // 2. 強制單場總注額 ≤ 20% 全日預算
    const byRace = new Map();
    for (const it of active) {
      if (!byRace.has(it.raceNo)) byRace.set(it.raceNo, []);
      byRace.get(it.raceNo).push(it);
    }
    for (const group of byRace.values()) {
      let raceSum = group.reduce((s, it) => s + it.stakeHkd, 0);
      if (raceSum > maxRaceBudget) {
        const scale = maxRaceBudget / raceSum;
        for (const it of group) {
          it.stakeHkd = Math.max(minUnit, Math.floor((it.stakeHkd * scale) / minUnit) * minUnit);
          it.raceCapped = true;
        }
        // 若因最低 $10 仍超過單場上限，從最末注遞減（若每注皆 $10 則保留單注最低額或截斷多餘注項）
        raceSum = group.reduce((s, it) => s + it.stakeHkd, 0);
        for (let idx = group.length - 1; idx >= 0 && raceSum > maxRaceBudget; idx--) {
          const reducible = group[idx].stakeHkd - minUnit;
          if (reducible > 0) {
            const cut = Math.min(reducible, raceSum - maxRaceBudget);
            group[idx].stakeHkd -= cut;
            raceSum -= cut;
          }
        }
      }
    }

    // 3. 強制總注額不超過 totalBudget（由最低優先序注項逐 $10 扣減）
    let totalStaked = active.reduce((s, it) => s + it.stakeHkd, 0);
    if (totalStaked > totalBudget) {
      const sorted = [...active].sort((a, b) => (a.edge || 0) - (b.edge || 0));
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
    }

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
      activeCount: active.length,
      maxRaceStakedHkd,
      items,
    };
  }

  /**
   * 賽後自動結算：對接 POSTRACE_DATA 計算各注命中、派彩與淨盈虧 ROI。
   */
  function settleAdvicePlan(allocatedPlan, postrace) {
    const postMap = parsePostraceMap(postrace);
    let settledCount = 0;
    let wonCount = 0;
    let settledStakedHkd = 0;
    let settledReturnHkd = 0;

    const items = (allocatedPlan?.items || []).map((it) => {
      const pr = postMap.get(Number(it.raceNo));
      if (!pr || !pr.isFinal || !it.enabled || it.stakeHkd <= 0) {
        return {
          ...it,
          settlement: { status: !it.enabled ? "disabled" : "pending", returnHkd: 0, profitHkd: 0, dividendPer10: null },
        };
      }
      // 檢查退賽退款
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

  /**
   * 輸出可一鍵複製之純文字注單。
   */
  function formatAdviceSlipText(plan) {
    const modeNames = { flat: "平注 1u", tiered: "信心分級 1u–2u", capped: "保守比例封頂" };
    const lines = [
      `【谷研投注模擬注單】${plan.date || ""} ${plan.venue || ""}`.trim(),
      `預算：HK$${plan.budget}｜模式：${modeNames[plan.mode] || plan.mode}｜已選：${plan.activeCount} 注（合計 HK$${plan.totalStakedHkd}）｜單日停損提醒：HK$${plan.stopLossHkd}`,
      "",
    ];
    const activeByRace = new Map();
    for (const it of (plan.items || [])) {
      if (!it.enabled || it.stakeHkd <= 0) continue;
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
        const edgeTxt = it.pool === "WIN" || it.pool === "PLA" ? ` [優勢 +${(it.edge * 100).toFixed(1)}%]` : " [★共振]";
        lines.push(`  - [${it.poolLabel}] ${it.selectionText}${oddsTxt}${edgeTxt} → HK$${it.stakeHkd}`);
      }
    }
    if (plan.settlementSummary?.settledCount > 0) {
      const ss = plan.settlementSummary;
      lines.push("");
      lines.push(`賽後模擬結算：已結算 ${ss.settledCount} 注（中 ${ss.wonCount} 注）｜投入 HK$${ss.settledStakedHkd}｜派彩 HK$${ss.settledReturnHkd}｜淨盈虧 ${ss.netProfitHkd >= 0 ? "+" : ""}HK$${ss.netProfitHkd}（ROI ${ss.roiPct >= 0 ? "+" : ""}${ss.roiPct}%）`);
    }
    lines.push("");
    lines.push("※ 研究模擬與自訂預算分配工具；歷史平注回測尚未見正回報證據，不構成保證盈利建議。");
    return lines.join("\n");
  }

  return {
    DEFAULT_OPTIONS,
    buildPoolMarketMap,
    buildMeetingAdvicePlan,
    allocateStakes,
    settleAdvicePlan,
    formatAdviceSlipText,
  };
});
