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
   * 2,543 場歷史校準鎖定參數（僅於 Seasons A+B 1,678 場選定，Season C 865 場 + Window D 187 場樣本外驗證）
   * cal-v2 升級：四池統一 α=0.40 市場收縮（含連贏 Harville）、直讀官方 combo-a-b 賠率、winMaxOdds=10x、
   * 臨場 drift 急冷避險、單注 0.25×Kelly＋彩池上限風險封頂與保留現金機制。
   * 詳見 docs/betting-advice-calibration.md
   */
  const CALIBRATION_V2 = Object.freeze({
    version: "cal-v2-2026-12-26",
    winModelShrinkAlpha: 0.4,
    plaModelShrinkAlpha: 0.4,
    qinModelShrinkAlpha: 0.4,
    harvillePlaceGamma: 0.95,
    minEv: 0.05,
    minDevigEdge: 0.03,
    qinMinDevigEdge: 0.01,
    qplMinDevigEdge: 0.015,
    winMaxOdds: 10.0,
    qinMaxOdds: 20.0,
    qplMaxOdds: 12.0,
    kellyFractionCap: 0.25,
    singleBetMaxShare: Object.freeze({ WIN: 0.1, PLA: 0.1, QPL: 0.08, QIN: 0.06 }),
    seasonCWinLl: 2.2441,
    seasonCQplEce: 0.00105,
  });
  const CALIBRATION_V1 = CALIBRATION_V2;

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
    winMinOdds: 1.4,
    winMaxOdds: CALIBRATION_V2.winMaxOdds,
    plaMinProb: 0.32,
    plaMinEv: CALIBRATION_V2.minEv,
    plaMinDevigEdge: CALIBRATION_V2.minDevigEdge,
    plaMinOdds: 1.3,
    plaMaxOdds: 8.0,
    qinMinProb: 0.055,
    qinMinEvEdge: CALIBRATION_V2.minEv,
    qinMinDevigEdge: CALIBRATION_V2.qinMinDevigEdge,
    qinMaxOdds: CALIBRATION_V2.qinMaxOdds,
    qplMinProb: 0.14,
    qplMinEvEdge: CALIBRATION_V2.minEv,
    qplMinDevigEdge: CALIBRATION_V2.qplMinDevigEdge,
    qplMaxOdds: CALIBRATION_V2.qplMaxOdds,
    guardDrift: true,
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
      if (!Number.isInteger(hno)) continue;
      const ts = String(snap.capturedAt || snap.asOf || "");
      const prev = quotes.get(hno);
      if (!prev || ts >= prev.ts) {
        quotes.set(hno, { ts, odds });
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
        implied: sumInv > 0 ? clamp((mass * (1 / entry.odds)) / sumInv, 0.001, 0.999) : null,
      });
    }
    return out;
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
      for (const snap of snaps) {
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
   * 建構全站統一「雙核收縮校準＋雙重正 EV 閘門＋觀察候補分流」建議計劃。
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
    const watchlist = [];
    const raceSummaries = [];
    const steamHighlights = [];

    for (const race of races) {
      const rno = Number(race.no ?? race.raceNo);
      const entries = Array.isArray(race.entries) ? race.entries : [];
      const liveRace = liveAdjust?.races?.[String(rno)]?.runners || {};
      const flowRace = oddsFlow?.races?.[String(rno)] || {};
      const flowRunners = flowRace.runners || {};
      const flowQin = flowRace.quinellaQuotes || {};
      const flowQpl = flowRace.qplQuotes || {};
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
        if (mkt.odds < opts.winMinOdds || mkt.odds > opts.winMaxOdds) continue;

        const devigEdge = pCal - mkt.implied;
        const ev = pCal * mkt.odds - 1;
        if (ev < opts.winMinEv || devigEdge < opts.winMinDevigEdge) continue;

        const bothTop1 = hasV10 ? (v9Top1 === no && v10Top1 === no) : (v9Top1 === no);
        const reasons = [
          `校準勝率 ${(pCal * 100).toFixed(1)}%（雙核 ${(pCons * 100).toFixed(1)}% · α=${opts.winModelShrinkAlpha.toFixed(2)}）`,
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
            pModel: pCal,
            pRaw: pCons,
            pV9: p9Raw,
            pV10: hasV10 ? p10Raw : null,
            odds: mkt.odds,
            implied: mkt.implied,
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
          pModel: pCal,
          pRaw: pCons,
          pV9: p9Raw,
          pV10: hasV10 ? p10Raw : null,
          odds: mkt.odds,
          implied: mkt.implied,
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
        if (mkt.odds < opts.plaMinOdds || mkt.odds > opts.plaMaxOdds) continue;

        const pPlaCal = shrinkBinaryProb(pPlaRaw, mkt.implied, opts.plaModelShrinkAlpha);
        if (pPlaCal < opts.plaMinProb) continue;

        const devigEdge = pPlaCal - mkt.implied;
        const ev = pPlaCal * mkt.odds - 1;
        if (ev < opts.plaMinEv || devigEdge < opts.plaMinDevigEdge) continue;

        const flow = flowRunners[String(no)] || null;
        const reasons = [
          `校準位置 ${(pPlaCal * 100).toFixed(1)}%（原始 ${(pPlaRaw * 100).toFixed(1)}%）`,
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
            pModel: pPlaCal,
            pRaw: pPlaRaw,
            pV9: p9Pla,
            pV10: hasV10 && finite(p10Pla) ? p10Pla : null,
            odds: mkt.odds,
            implied: mkt.implied,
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
          pModel: pPlaCal,
          pRaw: pPlaRaw,
          pV9: p9Pla,
          pV10: hasV10 && finite(p10Pla) ? p10Pla : null,
          odds: mkt.odds,
          implied: mkt.implied,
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
              const ev = pQinCal * qinOdds - 1;
              const devigEdge = pQinCal - qinEntry.implied;
              const passDevig = !qinEntry.hasFullMarket || devigEdge >= opts.qinMinDevigEdge;
              if (qinOdds <= opts.qinMaxOdds && ev >= opts.qinMinEvEdge && passDevig) {
                qinBetCands.push({
                  id: `R${rno}-QIN-${a}-${b}`,
                  raceNo: rno,
                  pool: "QIN",
                  poolLabel: "連贏",
                  horses: [a, b],
                  selectionText: selText,
                  pModel: pQinCal,
                  pRaw: pQinRaw,
                  pV9: null,
                  pV10: pQinRaw,
                  odds: qinOdds,
                  implied: qinEntry.implied,
                  devigEdge,
                  ev,
                  edge: ev,
                  tier: ev >= 0.15 ? 1.5 : 1.0,
                  flowSignal: null,
                  dualConsensus: true,
                  resonant: true,
                  reasons: [
                    "V10×V9.9.1 ★共振",
                    `校準連贏 ${(pQinCal * 100).toFixed(1)}%（原始 ${(pQinRaw * 100).toFixed(1)}%）`,
                    `真實 EV +${(ev * 100).toFixed(1)}%`,
                  ],
                  isWatchlist: false,
                  pendingOddsVerify: false,
                });
              }
            } else {
              qinWatchCands.push({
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
                reasons: ["V10×V9.9.1 ★共振", `校準連贏 ${(pQinCal * 100).toFixed(1)}%`, "尚無即時連贏賠率（觀察候補 $0）"],
                isWatchlist: true,
                pendingOddsVerify: true,
              });
            }
          }

          // 精算 Harville 位置 Q 機率（γ=0.95）+ 直讀官方 QPL 賠率與去水校驗
          const pQpl = calWinMap.size >= 3
            ? computeHarvilleQplProb(calWinMap, a, b, opts.harvillePlaceGamma)
            : Math.min(0.65, pQinCal * 2.4);
          if (pQpl >= opts.qplMinProb) {
            if (qplOdds !== null) {
              const ev = pQpl * qplOdds - 1;
              const devigEdge = pQpl - qplEntry.implied;
              const passDevig = !qplEntry.hasFullMarket || devigEdge >= opts.qplMinDevigEdge;
              if (qplOdds <= opts.qplMaxOdds && ev >= opts.qplMinEvEdge && passDevig) {
                qplBetCands.push({
                  id: `R${rno}-QPL-${a}-${b}`,
                  raceNo: rno,
                  pool: "QPL",
                  poolLabel: "位置Q",
                  horses: [a, b],
                  selectionText: selText,
                  pModel: pQpl,
                  pRaw: pQpl,
                  pV9: null,
                  pV10: pQpl,
                  odds: qplOdds,
                  implied: qplEntry.implied,
                  devigEdge,
                  ev,
                  edge: ev,
                  tier: ev >= 0.12 ? 1.5 : 1.0,
                  flowSignal: null,
                  dualConsensus: true,
                  resonant: true,
                  reasons: ["V10×V9.9.1 ★共振", `Harville 位置Q ${(pQpl * 100).toFixed(1)}%`, `真實 EV +${(ev * 100).toFixed(1)}%`],
                  isWatchlist: false,
                  pendingOddsVerify: false,
                });
              }
            } else {
              qplWatchCands.push({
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
                reasons: ["V10×V9.9.1 ★共振", `Harville 位置Q ${(pQpl * 100).toFixed(1)}%`, "尚無即時位置Q賠率（觀察候補 $0）"],
                isWatchlist: true,
                pendingOddsVerify: true,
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

      const skipReason = raceItems.length
        ? null
        : (!winMkt.size
          ? "尚無官方獨贏賠率，暫列觀望（共振連贏列於觀察候補）"
          : `無達標正 EV 馬（需校準真實 EV ≥ +${Math.round(opts.winMinEv * 100)}% 且去水優勢 ≥ +${Math.round(opts.winMinDevigEdge * 100)}%，賠率 ≤ ${opts.winMaxOdds}x）`);

      raceSummaries.push({
        raceNo: rno,
        status: raceItems.length ? "bet" : "skip",
        itemCount: raceItems.length,
        watchlistCount: raceWatch.length,
        skipReason,
      });
      items.push(...raceItems);
      watchlist.push(...raceWatch);
    }

    return {
      schemaVersion: "guayan-betting-advice-v2",
      calibration: CALIBRATION_V1,
      date: input.date || meeting?.source?.meetingDate || "",
      venue: meeting?.source?.venue || "",
      items,
      watchlist,
      steamHighlights,
      raceSummaries,
      betRaceCount: raceSummaries.filter((r) => r.status === "bet").length,
      skipRaceCount: raceSummaries.filter((r) => r.status === "skip").length,
    };
  }

  /**
   * 單注風險封頂：取 min(彩池單注上限, 0.25 × Kelly 建議額)，杜絕少機會日把日預算 20% 重壓單張冷門票。
   */
  function computeSingleBetCapHkd(item, totalBudget, opts = DEFAULT_OPTIONS) {
    const minUnit = opts.minUnitHkd || 10;
    const poolShares = opts.singleBetMaxShare || CALIBRATION_V2.singleBetMaxShare;
    const poolShare = poolShares[item.pool] ?? 0.1;
    const poolCap = Math.max(minUnit, Math.floor((totalBudget * poolShare) / minUnit) * minUnit);
    const ev = finite(item.ev) ? item.ev : (finite(item.pModel) && finite(item.odds) ? item.pModel * item.odds - 1 : null);
    if (finite(ev) && ev > 0 && finite(item.odds) && item.odds > 1.0) {
      const fullKelly = ev / (item.odds - 1);
      const fracKellyAmt = totalBudget * (opts.kellyFractionCap ?? CALIBRATION_V2.kellyFractionCap) * fullKelly;
      const kellyCap = roundTo10(Math.max(minUnit, fracKellyAmt), minUnit);
      return Math.min(poolCap, kellyCap);
    }
    return poolCap;
  }

  /**
   * 預算與注碼分配（僅分配正式有賠率正 EV 注項 items；watchlist 永為 $0 預算）。
   * 採「基準單位 × 分數 Kelly 與彩池單注封頂」，少機會日自動保留未動用資金（unspentReserveHkd）。
   */
  function allocateStakes(plan, options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const totalBudget = clamp(Math.floor(Number(opts.totalBudget) || DEFAULT_OPTIONS.totalBudget), 50, 50000);
    const minUnit = opts.minUnitHkd;
    const mode = ["flat", "tiered", "capped"].includes(opts.mode) ? opts.mode : "tiered";
    const disabledIds = options.disabledIds || {};
    const maxRaceBudget = Math.max(minUnit, Math.floor((totalBudget * opts.maxRaceShare) / minUnit) * minUnit);
    const stopLossHkd = Math.round((totalBudget * opts.stopLossPct) / minUnit) * minUnit;
    const baseUnit = Math.max(minUnit, Math.floor(Math.min(maxRaceBudget / 2, totalBudget / 10) / minUnit) * minUnit);

    const items = (plan?.items || []).map((item) => ({
      ...item,
      enabled: !disabledIds[item.id],
      stakeHkd: 0,
      raceCapped: false,
      kellyCapped: false,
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
        unspentReserveHkd: totalBudget,
        activeCount: 0,
        maxRaceStakedHkd: 0,
        items,
      };
    }

    const rawWeights = active.map((it) => {
      if (mode === "flat") return 1.0;
      if (mode === "capped") {
        const e = finite(it.ev) ? Math.max(0.02, it.ev) : 0.04;
        return clamp(e * 0.35, 0.02, 0.06);
      }
      return finite(it.tier) ? it.tier : 1.0;
    });

    const sumW = rawWeights.reduce((a, b) => a + b, 0) || 1;
    for (let i = 0; i < active.length; i++) {
      const it = active[i];
      let rawAmt;
      if (mode === "capped") {
        rawAmt = totalBudget * rawWeights[i];
      } else if (mode === "flat") {
        rawAmt = Math.min(baseUnit, totalBudget / active.length);
      } else {
        rawAmt = Math.min(baseUnit * rawWeights[i], (totalBudget * rawWeights[i]) / sumW);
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
      unspentReserveHkd: Math.max(0, totalBudget - totalStaked),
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
   * 派生全站統一「重點馬清單」（供主工作台頂部重點條共用，100% 同源、零矛盾）。
   * 優先列示正式獨贏／位置達標馬；若尚有空位（或全日僅連贏／位置Q 達標），補入正式組合池達標共振馬。
   */
  function deriveFocusRunners(plan, { maxItems = 5 } = {}) {
    if (!plan) return [];
    const seen = new Set();
    const out = [];
    const singleItems = [...(plan.items || [])]
      .filter((it) => it.pool === "WIN" || it.pool === "PLA")
      .sort((a, b) => (b.ev || 0) - (a.ev || 0));

    for (const it of singleItems) {
      const h = it.horses[0];
      const key = `${it.raceNo}-${h}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const reasons = [`${it.poolLabel}真實 EV +${(it.ev * 100).toFixed(1)}%`];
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
        prepAlert: it.prepAlert || null,
        reasons,
        fromOfficialAdvice: true,
      });
      if (out.length >= maxItems) return out;
    }

    const comboItems = [...(plan.items || [])]
      .filter((it) => it.pool === "QIN" || it.pool === "QPL")
      .sort((a, b) => (b.ev || 0) - (a.ev || 0));
    for (const it of comboItems) {
      for (const h of (it.horses || [])) {
        const key = `${it.raceNo}-${h}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const reasons = [`${it.poolLabel}組合 ${it.selectionText.split(" ")[0]} · 真實 EV +${(it.ev * 100).toFixed(1)}%`];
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
    const opts = { ...DEFAULT_OPTIONS, ...userOpts };
    const topK = Number.isInteger(userOpts.topK) ? userOpts.topK : 4;
    const rno = Number(raceNo);
    const race = (input.meeting?.races || []).find((r) => Number(r.no ?? r.raceNo) === rno);
    if (!race) return [];
    const entries = Array.isArray(race.entries) ? race.entries : [];
    const liveRace = input.liveAdjust?.races?.[String(rno)]?.runners || {};
    const flowRunners = input.oddsFlow?.races?.[String(rno)]?.runners || {};
    const v9Probs = raceProbMap(input.v9, rno) || {};
    const v10Probs = raceProbMap(input.v10Shadow, rno) || {};
    const hasV10 = Object.keys(v10Probs).length > 0;
    const activeEntries = entries.filter((e) => !liveRace[String(runnerNoOf(e))]?.scratched);
    const winMkt = buildPoolMarketMap(input.context, rno, "WIN", 1);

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
      if (Number(it.raceNo) !== rno) continue;
      for (const h of (it.horses || [])) {
        const cur = betByHorse.get(h) || { pools: [], maxEv: -Infinity };
        if (!cur.pools.includes(it.poolLabel)) cur.pools.push(it.poolLabel);
        if (finite(it.ev) && it.ev > cur.maxEv) cur.maxEv = it.ev;
        betByHorse.set(h, cur);
      }
    }
    const driftByHorse = new Set();
    for (const w of (advicePlan?.watchlist || [])) {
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

      let status = "skip";
      let statusLabel = "觀望";
      let rankGroup = 3;
      if (betInfo) {
        status = "bet";
        statusLabel = `✓出擊·${betInfo.pools.join("/")}`;
        rankGroup = 0;
      } else if (driftByHorse.has(no)) {
        status = "drift_guarded";
        statusLabel = "❄急冷避險";
        rankGroup = 1;
      } else if (finite(pCal) && finite(ev) && finite(odds) && pCal >= opts.winMinProb && ev >= opts.winMinEv && odds > opts.winMaxOdds) {
        status = "odds_capped";
        statusLabel = `>${opts.winMaxOdds}x攔截`;
        rankGroup = 2;
      }

      return {
        raceNo: rno,
        horseNo: no,
        name: runnerNameOf(entry),
        pCal,
        pRaw,
        odds,
        implied,
        ev: betInfo && finite(betInfo.maxEv) && (!finite(ev) || betInfo.maxEv > ev) ? betInfo.maxEv : ev,
        winEv: ev,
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
    if (!plan) return [];
    const rno = Number(raceNo);
    const bets = (plan.items || [])
      .filter((it) => Number(it.raceNo) === rno && (it.pool === "QIN" || it.pool === "QPL"))
      .map((it) => ({ ...it, status: "bet" }));
    const watch = (plan.watchlist || [])
      .filter((it) => Number(it.raceNo) === rno && (it.pool === "QIN" || it.pool === "QPL"))
      .map((it) => ({ ...it, status: "watchlist" }));
    return [...bets, ...watch].slice(0, topK);
  }

  /**
   * 輸出可一鍵複製之純文字注單。
   */
  function formatAdviceSlipText(plan) {
    const modeNames = { flat: "平注 1u", tiered: "信心分級 1u–2u", capped: "保守比例封頂" };
    const cal = plan.calibration || CALIBRATION_V2;
    const reserveHkd = finite(plan.unspentReserveHkd) ? plan.unspentReserveHkd : Math.max(0, (plan.budget || 0) - (plan.totalStakedHkd || 0));
    const lines = [
      `【谷研統一校準模擬注單】${plan.date || ""} ${plan.venue || ""}`.trim(),
      `校準口徑：四池收縮 α=${cal.winModelShrinkAlpha.toFixed(2)} · 獨贏上限 ${cal.winMaxOdds ?? DEFAULT_OPTIONS.winMaxOdds}x · 真實 EV ≥ +${Math.round(cal.minEv * 100)}% · Harville QPL γ=${cal.harvillePlaceGamma.toFixed(2)}`,
      `預算：HK$${plan.budget}｜模式：${modeNames[plan.mode] || plan.mode}｜正式出擊：${plan.betRaceCount} 場 / ${plan.activeCount} 注（投入 HK$${plan.totalStakedHkd} · 保留現金 HK$${reserveHkd}）｜觀望：${plan.skipRaceCount} 場｜停損提醒：HK$${plan.stopLossHkd}`,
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
        const evTxt = finite(it.ev) ? ` [真實EV +${(it.ev * 100).toFixed(1)}%]` : "";
        lines.push(`  - [${it.poolLabel}] ${it.selectionText}${oddsTxt}${evTxt} → HK$${it.stakeHkd}`);
      }
    }
    if ((plan.watchlist || []).length) {
      lines.push("");
      lines.push(`觀察／共振候補（尚無即時連贏賠率，$0 預算，共 ${plan.watchlist.length} 組）：`);
      for (const w of plan.watchlist.slice(0, 6)) {
        lines.push(`  · R${String(w.raceNo).padStart(2, "0")} [${w.poolLabel}] ${w.selectionText} (${(w.pModel * 100).toFixed(1)}%)`);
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
    CALIBRATION_V2,
    CALIBRATION_V1,
    DEFAULT_OPTIONS,
    buildPoolMarketMap,
    buildPairMarketMap,
    shrinkRaceWinProbs,
    shrinkBinaryProb,
    computeHarvilleQinProb,
    computeHarvilleQplProb,
    computeSingleBetCapHkd,
    buildMeetingAdvicePlan,
    allocateStakes,
    settleAdvicePlan,
    deriveFocusRunners,
    deriveRaceMarketBoard,
    deriveRaceQuinellaView,
    formatAdviceSlipText,
  };
});
