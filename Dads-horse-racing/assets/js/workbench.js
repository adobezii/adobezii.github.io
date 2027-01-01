(function () {
  "use strict";

  const DEFAULT_DATE = "2026-12-16";
  const DB_NAME = "guayan-racebook-workbench";
  const DB_STORE = "meetings";
  const MAX_COMPARE = 4;
  const THEME_KEY = "guayan-workbench-theme";
  const TEXT_KEY = "guayan-workbench-text";
  const API_KEY = "guayan-workbench-api";
  const SERVICE_KEY = "guayan-workbench-service-key";
  const memoryImports = new Map();

  const state = {
    manifest: [],
    importedDates: [],
    date: null,
    meeting: null,
    racebook: null,
    sourceKind: "packaged",
    view: "overview",
    raceNo: null,
    runnerNo: null,
    compare: [],
    officialGear: null,
    v9: null,
    v10Shadow: null,
    liveAdjust: null,
    oddsFlow: null,
    poolSignals: null,
    conditionPrep: null,
    barrierTrials: null,
    postrace: null,
    context: null,
    raceMode: "cards",
    sort: "model",
    picksOnly: false,
    starredOnly: false,
    tab: "profile",
    trialWindowDays: 60,
    overviewFilter: "all",
    overviewTab: "races",
    raceFilter: "all",
    hasMarketLatest: false,
    lastMarketRefreshAt: null,
    shortlist: {},
    shortlistLoadedDate: null,
    lastError: null,
    advice: {
      budget: 500,
      mode: "tiered",
      minRaces: 5,
      poolFilter: "ALL",
      viewMode: "grouped",
      selectedOnly: false,
      switchOnly: false,
      disabledIds: {},
      loadedDate: null,
    },
  };

  const main = document.getElementById("workbench-main");
  const select = document.getElementById("wb-meeting-select");
  const rawRaceRail = document.getElementById("wb-race-rail");
  const raceRail = rawRaceRail && rawRaceRail !== main ? rawRaceRail : null;
  const runnerDialog = document.getElementById("wb-runner-dialog");
  const importDialog = document.getElementById("wb-import-dialog");
  const rawSearchDialog = document.getElementById("wb-search-dialog");
  const searchDialog = rawSearchDialog && rawSearchDialog !== main && rawSearchDialog !== runnerDialog ? rawSearchDialog : null;
  const rawPersonDialog = document.getElementById("wb-person-dialog");
  const personDialog = rawPersonDialog && rawPersonDialog !== main && rawPersonDialog !== runnerDialog ? rawPersonDialog : null;
  const toast = document.getElementById("wb-toast");
  let toastTimer = null;
  let dbPromise = null;
  let modelCache = new Map();
  let adviceRawCache = null;
  let adviceSettledCache = null;
  let marketWinCache = new WeakMap();
  let searchIndexCache = new WeakMap();
  let lazyAssetPromises = new Map();
  let countdownTimer = null;
  let lastFocus = null;
  let meetingLoadSequence = 0;
  let requestedDate = DEFAULT_DATE;
  let poolPanelHandle = null;
  let shareSelection = null;
  let numbersOnly = false;

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
  }

  function fieldValue(field) {
    if (field && typeof field === "object" && Object.prototype.hasOwnProperty.call(field, "value")) {
      if (["official", "manual_verified"].includes(field.status)) return field.value;
      return null;
    }
    return field ?? null;
  }

  function finite(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function formatScore(value) {
    return finite(value) ? value.toFixed(1) : "—";
  }

  function formatPercent(value) {
    return finite(value) ? `${(value * 100).toFixed(1)}%` : "—";
  }

  function formatSignedEv(value) {
    if (!finite(value)) return "—";
    const pct = value * 100;
    return `EV ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
  }

  function titleDate(value) {
    if (!value) return "";
    const [year, month, day] = value.split("-");
    return `${year} 年 ${Number(month)} 月 ${Number(day)} 日`;
  }

  function shortDate(value) {
    if (!value) return "";
    const [year, month, day] = value.split("-");
    return `${Number(month)} 月 ${Number(day)} 日`;
  }

  function venueName(meeting) {
    const raw = meeting?.source?.venue || meeting?.venue || "";
    if (raw === "HAPPY_VALLEY" || raw === "HV" || raw === "跑馬地") return "跑馬地";
    if (raw === "SHA_TIN" || raw === "ST" || raw === "沙田") return "沙田";
    return raw || "香港";
  }

  function surfaceName(race) {
    const surface = fieldValue(race?.fields?.surface) || race?.surface || "";
    if (surface === "ALL_WEATHER") return "全天候";
    if (surface === "TURF" || !surface) return "草地";
    return surface;
  }

  function courseName(meeting, race) {
    if ((fieldValue(race?.fields?.surface) || race?.surface || "") === "ALL_WEATHER") return "";
    return fieldValue(race?.fields?.course) || race?.course || meeting?.source?.course || "";
  }

  function raceDistance(race) {
    return fieldValue(race?.fields?.distance) || race?.distance || null;
  }

  function raceClass(race) {
    return fieldValue(race?.fields?.className) || race?.className || "";
  }

  function raceTime(race) {
    return fieldValue(race?.fields?.time) || race?.time || "";
  }

  function raceTitle(race) {
    return fieldValue(race?.fields?.name) || race?.name || `${raceClass(race)} ${raceDistance(race) || ""}米`;
  }

  function runnerNumber(entry) {
    return Number(fieldValue(entry?.fields?.no) ?? entry?.no);
  }

  function runnerName(entry) {
    return fieldValue(entry?.fields?.name) || entry?.name || "";
  }

  function runnerValue(entry, key) {
    return fieldValue(entry?.fields?.[key]) ?? entry?.[key] ?? null;
  }

  function runnerId(entry) {
    return entry?.id || `${runnerNumber(entry)}-${runnerValue(entry, "code") || ""}`;
  }

  function v9For(raceNo, horseNo) {
    const races = state.v9?.races;
    if (!Array.isArray(races)) return null;
    const race = races.find((r) => Number(r.raceNo) === Number(raceNo));
    const entry = race?.probabilities?.[String(horseNo)];
    return entry && finite(entry.pWin) ? entry : null;
  }

  function v10For(raceNo, horseNo) {
    const races = state.v10Shadow?.races;
    if (!Array.isArray(races)) return null;
    const race = races.find((r) => Number(r.raceNo) === Number(raceNo));
    const entry = race?.probabilities?.[String(horseNo)];
    return entry && finite(entry.pWin) ? entry : null;
  }

  function v10Label() {
    const raw = String(state.v10Shadow?.modelShort || "").trim();
    if (/^V10\.1\b/i.test(raw)) return "V10.1";
    if (/^V10\.0\b/i.test(raw)) return "V10.0";
    return raw ? raw.replace(/-full$/i, "") : "V10.0";
  }

  function top1HorseNoFromRegistry(registryObj, raceNo) {
    const races = registryObj?.races;
    if (!Array.isArray(races)) return null;
    const race = races.find((r) => Number(r.raceNo) === Number(raceNo));
    if (!race?.probabilities) return null;
    let bestNo = null;
    let bestP = -1;
    for (const [k, v] of Object.entries(race.probabilities)) {
      if (v && finite(v.pWin) && v.pWin > bestP) {
        bestP = v.pWin;
        bestNo = Number(k);
      }
    }
    return bestNo;
  }

  function liveAdjustFor(raceNo, horseNo) {
    const r = state.liveAdjust?.races?.[String(raceNo)];
    if (!r) return null;
    const entry = r.probabilities?.[String(horseNo)] || null;
    const bw = r.bodyWeightAlerts?.[String(horseNo)] || null;
    if (!entry && !bw) return null;
    return {
      ...(entry || {}),
      bodyWeightAlert: bw,
      intradayBias: r.intradayBias || null,
    };
  }

  function oddsFlowFor(raceNo, horseNo) {
    const r = state.oddsFlow?.races?.[String(raceNo)];
    const engine = window.GuayanBettingAdvice;
    const runners = engine?.adviceFlowForRace ? engine.adviceFlowForRace(state, raceNo) : r?.runners;
    const item = runners?.[String(horseNo)];
    if (!item || !finite(item.openOdds) || !finite(item.latestOdds)) return null;
    const isSteam = (finite(item.deltaImplied) && item.deltaImplied >= 0.035) || (finite(item.dropPct) && item.dropPct >= 0.20);
    const isDrift = !isSteam && finite(item.deltaImplied) && item.deltaImplied <= -0.04 && finite(item.dropPct) && item.dropPct <= -0.20;
    const pct = finite(item.dropPct) ? Math.round(Math.abs(item.dropPct) * 100) : 0;
    const badgeText = isSteam
      ? `落飛 ${item.openOdds.toFixed(1)}→${item.latestOdds.toFixed(1)} (⬇${pct}%)`
      : (isDrift ? `走冷 ${item.openOdds.toFixed(1)}→${item.latestOdds.toFixed(1)}` : "");
    return {
      ...item,
      signal: isSteam ? "steam" : (isDrift ? "drift" : null),
      badgeText,
    };
  }

  function postraceForRace(raceNo) {
    const races = state.postrace?.races;
    if (!Array.isArray(races)) return null;
    const r = races.find((x) => Number(x.raceNo) === Number(raceNo));
    if (!r || r.resultSnapshot?.status !== "final") return null;
    const placings = r.resultSnapshot.placings || [];
    const posByNo = new Map(placings.map((p) => [Number(p.horseNo), Number(p.position)]));
    const top3 = placings.filter((p) => Number(p.position) >= 1 && Number(p.position) <= 3).sort((a, b) => a.position - b.position).map((p) => Number(p.horseNo));
    const winners = placings.filter((p) => Number(p.position) === 1).map((p) => Number(p.horseNo));
    const divs = { WIN: {}, PLA: {}, QIN: {}, QPL: {} };
    for (const d of (r.dividendRows || [])) {
      if (d.status !== "paid" || !d.baseStakeCents || !d.dividendCents) continue;
      if (divs[d.pool]) {
        divs[d.pool][String(d.combination).replace(/\s+/g, "")] = d.dividendCents / d.baseStakeCents;
      }
    }
    return { raceNo: Number(raceNo), posByNo, top3, winners, divs };
  }

  function computeQuinellaSynergy(raceNo, { topK = 3, advicePlan = null } = {}) {
    const race = raceByNo(raceNo);
    if (!race) return [];
    const probSrc = state.v10Shadow || state.v9;
    const pr = probSrc?.races?.find((r) => Number(r.raceNo) === Number(raceNo));
    const qinObj = pr?.quinellaPairs || null;
    if (!qinObj || typeof qinObj !== "object") return [];
    const v991Race = window.V991_PROSPECTIVE_REGISTRY?.[state.date]?.races?.find((r) => Number(r.raceNo) === Number(raceNo));
    const v991Picks = new Set((v991Race?.pick || []).map(Number));
    const eng = window.GuayanBettingAdvice || null;
    const book = eng?.adviceMarketForRace?.(state, raceNo, advicePlan);
    const placeSlots = (race.entries?.length || 0) >= 7 ? 3 : 2;
    const qinMkt = eng?.buildPairMarketMap
      ? eng.buildPairMarketMap(book?.context, raceNo, "QIN", book?.flowQin, placeSlots)
      : new Map();
    const qplMkt = eng?.buildPairMarketMap
      ? eng.buildPairMarketMap(book?.context, raceNo, "QPL", book?.flowQpl, placeSlots)
      : new Map();

    // 與 cal-v2 一致：用已收縮 α=0.40 之場內勝率重算 Harville 連贏率
    let calWinMap = null;
    if (eng?.buildPoolMarketMap && eng?.shrinkRaceWinProbs) {
      const winMkt = eng.buildPoolMarketMap(book?.context, raceNo, "WIN", 1);
      const rawMap = new Map();
      const hasV10 = Boolean(state.v10Shadow?.races?.some((r) => Number(r.raceNo) === Number(raceNo)));
      for (const e of (race.entries || [])) {
        const no = runnerNumber(e);
        const live = liveAdjustFor(raceNo, no);
        if (live?.scratched) continue;
        const p9 = finite(live?.pWin) ? live.pWin : v9For(raceNo, no)?.pWin;
        const p10 = hasV10 ? v10For(raceNo, no)?.pWin : null;
        if (!finite(p9) || (hasV10 && !finite(p10))) continue;
        rawMap.set(no, hasV10 ? (p9 + p10) / 2 : p9);
      }
      if (rawMap.size >= 2) {
        calWinMap = eng.shrinkRaceWinProbs(rawMap, winMkt, eng.CALIBRATION_V2?.winModelShrinkAlpha ?? 0.4);
      }
    }
    const post = postraceForRace(raceNo);

    const pairs = [];
    for (const [key, pVal] of Object.entries(qinObj)) {
      const pQinRaw = Number(pVal);
      if (!Number.isFinite(pQinRaw) || pQinRaw <= 0) continue;
      const parts = key.split(/[-,]/).map(Number).filter(Number.isInteger);
      if (parts.length !== 2) continue;
      const [a, b] = parts[0] < parts[1] ? parts : [parts[1], parts[0]];
      const pKey = `${a}-${b}`;
      const resonant = v991Picks.has(a) && v991Picks.has(b);
      const pQin = (calWinMap && eng?.computeHarvilleQinProb)
        ? eng.computeHarvilleQinProb(calWinMap, a, b)
        : pQinRaw;
      const qinOdds = qinMkt.get(pKey)?.odds ?? null;
      const qplOdds = qplMkt.get(pKey)?.odds ?? null;
      const betQin = Boolean(advicePlan?.items?.some((x) => Number(x.raceNo) === Number(raceNo) && x.pool === "QIN" && x.horses.join("-") === pKey));
      const betQpl = Boolean(advicePlan?.items?.some((x) => Number(x.raceNo) === Number(raceNo) && x.pool === "QPL" && x.horses.join("-") === pKey));
      const cappedQin = Boolean(advicePlan?.watchlist?.some((x) => Number(x.raceNo) === Number(raceNo) && x.pool === "QIN" && x.oddsCapped && x.horses.join("-") === pKey));
      const watchAny = Boolean(advicePlan?.watchlist?.some((x) => Number(x.raceNo) === Number(raceNo) && (x.pool === "QIN" || x.pool === "QPL") && x.horses.join("-") === pKey));
      const score = pQin * (resonant ? 1.25 : 1.0) + (betQin || betQpl ? 1.0 : 0);
      const comb = `${a},${b}`;
      const combRev = `${b},${a}`;
      const winQinDiv = post ? (post.divs.QIN[comb] ?? post.divs.QIN[combRev] ?? null) : null;
      const winQplDiv = post ? (post.divs.QPL[comb] ?? post.divs.QPL[combRev] ?? null) : null;
      pairs.push({
        pair: [a, b],
        names: [runnerName(runnerByNo(race, a)) || `#${a}`, runnerName(runnerByNo(race, b)) || `#${b}`],
        pQuinella: pQin,
        resonant,
        qinOdds,
        qplOdds,
        betQin,
        betQpl,
        cappedQin,
        watchAny,
        hitQin: winQinDiv,
        hitQpl: winQplDiv,
        score,
      });
    }
    pairs.sort((a, b) => b.score - a.score);
    return pairs.slice(0, topK);
  }

  function renderPostraceScorecard() {
    if (!state.postrace?.races?.length || !state.meeting?.races?.length) return "";
    let finished = 0;
    let v9Top1 = 0, v9Top3 = 0, v10Top1 = 0, v10Top3 = 0, v991Top3 = 0, v991Qin = 0, v991Trio = 0;
    for (const race of state.meeting.races) {
      const post = postraceForRace(race.no);
      if (!post || !post.winners.length) continue;
      finished += 1;
      const wSet = new Set(post.winners);
      const t3Set = new Set(post.top3);
      const rankOf = (reg) => {
        const rr = reg?.races?.find((x) => Number(x.raceNo) === Number(race.no));
        if (!rr?.probabilities) return [];
        return Object.entries(rr.probabilities).sort((a, b) => (b[1]?.pWin ?? 0) - (a[1]?.pWin ?? 0)).map(([k]) => Number(k));
      };
      const r9 = rankOf(state.v9);
      if (r9.length && wSet.has(r9[0])) v9Top1 += 1;
      if (r9.slice(0, 3).some((h) => wSet.has(h))) v9Top3 += 1;
      const r10 = rankOf(state.v10Shadow);
      if (r10.length && wSet.has(r10[0])) v10Top1 += 1;
      if (r10.slice(0, 3).some((h) => wSet.has(h))) v10Top3 += 1;
      const r991 = window.V991_PROSPECTIVE_REGISTRY?.[state.date]?.races?.find((x) => Number(x.raceNo) === Number(race.no))?.pick || [];
      if (r991.length) {
        const p991 = r991.map(Number);
        if (p991.some((h) => wSet.has(h))) v991Top3 += 1;
        if (post.top3.length >= 2 && p991.includes(post.top3[0]) && p991.includes(post.top3[1])) v991Qin += 1;
        if (post.top3.length >= 3 && post.top3.every((h) => p991.includes(h))) v991Trio += 1;
      }
    }
    if (!finished) return "";
    const parts = [`V9 頭馬 ${v9Top1}/${finished} · 入三 ${v9Top3}/${finished}`];
    if (state.v10Shadow) parts.push(`${v10Label()} 頭馬 ${v10Top1}/${finished} · 入三 ${v10Top3}/${finished}`);
    if (window.V991_PROSPECTIVE_REGISTRY?.[state.date]) parts.push(`V9.9.1 入三 ${v991Top3}/${finished} · 連贏 ${v991Qin} · 全中三甲 ${v991Trio}`);
    return `
      <section class="wb-scorecard-banner" aria-label="本日實戰對帳單">
        <div class="wb-scorecard-head">
          <strong>本日賽果對帳單（已完賽 ${finished}/${state.meeting.races.length} 場）</strong>
          <span>${esc(parts.join(" ｜ "))}</span>
        </div>
      </section>`;
  }

  function computeObservationRunners({ exclude = new Set(), maxItems = 5 } = {}) {
    const races = state.meeting?.races;
    if (!Array.isArray(races) || !races.length) return [];
    const candidates = [];
    for (const race of races) {
      const v9Top1 = top1HorseNoFromRegistry(state.v9, race.no);
      const v10Top1 = top1HorseNoFromRegistry(state.v10Shadow, race.no);
      const post = postraceForRace(race.no);
      for (const entry of (race.entries || [])) {
        const no = runnerNumber(entry);
        if (exclude.has(`${race.no}-${no}`)) continue;
        const live = liveAdjustFor(race.no, no);
        if (live?.scratched) continue;
        const v9 = v9For(race.no, no);
        const v10 = v10For(race.no, no);
        const effWin = finite(live?.pWin) ? live.pWin : (v9 ? v9.pWin : null);
        const isV10DivergentPick = Boolean(v10 && v9Top1 != null && v10Top1 === no && v10Top1 !== v9Top1);
        const flow = oddsFlowFor(race.no, no);
        const gearObj = officialGearFor(entry);
        const newGear = Boolean(gearObj?.gear && /(?:^|\/)(?:B|BL|BO|CP|E|H|P|PC|SR|TT|V|XB)1(?:\b|\/|$)/.test(gearObj.gear));
        const bwAlert = live?.bodyWeightAlert || null;
        const reasons = [];
        let score = 0;

        if (flow?.signal === "steam" && finite(effWin) && effWin >= 0.06) {
          reasons.push(flow.badgeText || "熱捧");
          score += 65 + (flow.deltaImplied || 0) * 120;
        }
        if (isV10DivergentPick) {
          reasons.push(`${v10Label()} 首選 ${formatPercent(v10.pWin)}`);
          score += 55 + v10.pWin * 60;
        }
        if (newGear && finite(effWin) && effWin >= 0.08) {
          reasons.push(`新配備 ${gearObj.gear}`);
          score += 35 + effWin * 40;
        }
        if (bwAlert) {
          const sign = bwAlert.deltaLbs > 0 ? "+" : "";
          reasons.push(`體重 ${sign}${bwAlert.deltaLbs} 磅`);
          score += 25;
        }
        if (!reasons.length) continue;

        let resultTag = "";
        if (post) {
          const pos = post.posByNo.get(no);
          if (pos === 1) {
            const pay = post.divs.WIN[String(no)];
            resultTag = pay ? `✓ 頭馬 ${pay.toFixed(1)}倍` : "✓ 頭馬";
          } else if (pos === 2 || pos === 3) {
            resultTag = `第${pos}名`;
          }
        }

        candidates.push({
          raceNo: race.no,
          horseNo: no,
          name: runnerName(entry),
          reasons,
          resultTag,
          score,
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score || a.raceNo - b.raceNo || a.horseNo - b.horseNo);
    return candidates.slice(0, maxItems);
  }

  function conditionPrepFor(raceNo, horseNo) {
    return state.conditionPrep?.races?.[String(raceNo)]?.runners?.[String(horseNo)] || null;
  }

  function prepDotEmoji(readiness) {
    if (readiness === "green") return "🟢";
    if (readiness === "amber") return "🟡";
    if (readiness === "red") return "🔴";
    return "";
  }

  function renderConditionPrepCard(race, entry) {
    const no = runnerNumber(entry);
    const prep = conditionPrepFor(race.no, no);
    if (!prep) return "";
    const prev = prep.prevRun;
    const tw = prep.trackwork || {};
    const tr = prep.trial || {};
    const officialTrials = runnerTrialsFor(race, entry, 60);
    const useOfficial = Boolean(officialTrials && officialTrials.status !== "unavailable");
    const swHtml = prep.hasSwitch
      ? prep.switches.map((s) => `<span class="wb-prep-tag${s.major ? " is-major" : ""}">${esc(s.label)}</span>`).join("")
      : '<span class="wb-prep-tag is-steady">條件連貫（與前仗一致）</span>';
    const trialHeaderText = useOfficial
      ? `近 60 日官方試閘（${officialTrials.countDisplay}）`
      : `近 60 天試閘表現（${tr.count60d || 0} 次）`;
    let trialRows;
    if (useOfficial) {
      if (officialTrials.recentTwo.length) {
        trialRows = officialTrials.recentTwo.map((t) => `<div class="wb-prep-trial-row">
          <strong>${esc(t.trialDate)}（${t.daysBeforeMeeting}日前 · 第${t.batchNo || "?"}組）</strong>
          <span>${esc(t.displayTrack)} ${esc(t.displayDistance)}${t.sameSurface ? " ✓同場地" : ""}${t.sameDistance ? " ✓同程" : ""}</span>
          <span>${esc(t.displayPlacing)}${t.displayMargin && t.displayMargin !== "—" ? `（${esc(t.displayMargin)}）` : ""} · 走位 ${esc(t.displayPositions)}${t.positionGainLabel ? `（${esc(t.positionGainLabel)}）` : ""}</span>
          ${t.comment ? `<small>${esc(t.comment)}</small>` : ""}
        </div>`).join("");
      } else {
        trialRows = `<p class="wb-panel-note">${esc(officialTrials.statusLabel)}</p>`;
      }
    } else {
      trialRows = (tr.recent || []).length
        ? tr.recent.map((t) => `<div class="wb-prep-trial-row">
            <strong>${esc(t.date)}（${t.daysAgo}日前）</strong>
            <span>${esc(t.venue)} · ${esc(t.surface)} ${t.distance}m${t.matchesSurface ? " ✓同場地" : ""}</span>
            <span>第 ${t.placing}/${t.fieldSize} 名${t.margin ? `（${esc(t.margin)}）` : ""}</span>
            ${t.comment ? `<small>${esc(t.comment)}</small>` : ""}
          </div>`).join("")
        : '<p class="wb-panel-note">近 60 天無試閘紀錄。</p>';
    }
    const zTxt = finite(tw.bestLast400Z) ? `（速度 Z ${tw.bestLast400Z >= 0 ? "+" : ""}${tw.bestLast400Z.toFixed(2)}）` : "";
    const l400Txt = finite(tw.bestLast400Sec) ? `${tw.bestLast400Sec.toFixed(1)}s${zTxt}` : "未見分段";
    return `<section class="wb-panel wb-prep-card is-${esc(prep.readiness || "none")}">
      <div class="wb-prep-card-head">
        <h3>條件切換 × 晨課與試閘對照</h3>
        <span class="wb-prep-pill is-${esc(prep.readiness || "none")}">${prepDotEmoji(prep.readiness)} ${esc(prep.readinessLabel || "條件連貫")}</span>
      </div>
      <div class="wb-prep-tags">${swHtml}</div>
      <p class="wb-prep-summary">${esc(prep.summary || "")}${prev ? ` ｜ 前仗：${esc(prev.date)} ${esc(prev.venue)} ${esc(prev.surface)} ${prev.distance}m` : ""}</p>
      <div class="wb-prep-grid">
        <div class="wb-prep-col">
          <h4>${esc(trialHeaderText)}</h4>
          ${trialRows}
        </div>
        <div class="wb-prep-col">
          <h4>近 21 天晨課快跳（${tw.gallops21d || 0} 次）</h4>
          <div class="wb-prep-metrics">
            <div><span>最近快跳</span><strong>${tw.daysSinceLastGallop != null ? `${tw.daysSinceLastGallop} 天前` : "無"}</strong></div>
            <div><span>最快末段 400m</span><strong>${esc(l400Txt)}</strong></div>
            <div><span>出賽騎師親操／親試</span><strong>${tw.jockeyGalloped21d ? "✓ 親操" : "—"} / ${(useOfficial ? officialTrials.trials.some((t) => t.sameJockey) : tr.jockeyTrialed) ? "✓ 親試" : "—"}</strong></div>
            <div><span>試閘後快跳收操</span><strong>${tw.postTrialGallops || 0} 次</strong></div>
          </div>
        </div>
      </div>
    </section>`;
  }

  function adviceStorageKey(date) {
    return `guayan_advice_v1_${date || state.date || "default"}`;
  }

  function ensureAdvicePrefsLoaded() {
    const date = state.date;
    if (!date || state.advice.loadedDate === date) return;
    const switching = state.advice.loadedDate !== null;
    state.advice.loadedDate = date;
    state.advice.disabledIds = {};
    try {
      const raw = window.localStorage?.getItem(adviceStorageKey(date));
      const parsed = raw ? JSON.parse(raw) : null;
      // A new date inherits the current allocation settings, not the bets.
      // Keep a snapshot for classic/reload, but don't pin it until the user edits it.
      if (switching && (!parsed || parsed.inherited === true)) {
        const { budget, mode, minRaces } = state.advice;
        window.localStorage?.setItem(adviceStorageKey(date), JSON.stringify({
          budget, mode, minRaces, disabledIds: {}, inherited: true,
        }));
        return;
      }
      if (!parsed) return;
      if (Number.isFinite(Number(parsed.budget)) && Number(parsed.budget) >= 50) {
        state.advice.budget = Math.min(50000, Math.floor(Number(parsed.budget)));
      }
      if (["flat", "tiered", "capped"].includes(parsed.mode)) state.advice.mode = parsed.mode;
      if ([0, 3, 5, 7].includes(Number(parsed.minRaces))) state.advice.minRaces = Number(parsed.minRaces);
      if (["ALL", "WIN", "PLA", "QIN", "QPL"].includes(parsed.poolFilter)) state.advice.poolFilter = parsed.poolFilter;
      if (["grouped", "table"].includes(parsed.viewMode)) state.advice.viewMode = parsed.viewMode;
      if (typeof parsed.selectedOnly === "boolean") state.advice.selectedOnly = parsed.selectedOnly;
      if (typeof parsed.switchOnly === "boolean") state.advice.switchOnly = parsed.switchOnly;
      if (!parsed.inherited && parsed.disabledIds && typeof parsed.disabledIds === "object") state.advice.disabledIds = parsed.disabledIds;
    } catch (_) {}
  }

  function saveAdvicePrefs() {
    if (state.advice.loadedDate !== state.date) return;
    try {
      window.localStorage?.setItem(adviceStorageKey(state.date), JSON.stringify({
        budget: state.advice.budget,
        mode: state.advice.mode,
        minRaces: state.advice.minRaces,
        poolFilter: state.advice.poolFilter,
        viewMode: state.advice.viewMode,
        selectedOnly: state.advice.selectedOnly,
        switchOnly: state.advice.switchOnly,
        disabledIds: state.advice.disabledIds,
      }));
    } catch (_) {}
  }

  let scheduleAdvice, liveMarketReloadPromise = null, liveMarketReloadCounter = 0;
  function invalidateAdviceCache() {
    adviceRawCache = null;
    adviceSettledCache = null;
    marketWinCache = new WeakMap();
  }
  function isMeetingFullySettled() {
    const races = state.meeting?.races;
    if (!Array.isArray(races) || !races.length) return false;
    return races.every((r) => Boolean(postraceForRace(r.no)));
  }
  function loadFreshMarketScript(src) {
    return new Promise((resolve) => {
      let script;
      try {
        script = document.createElement("script");
        script.src = src;
        script.async = true;
        script.onload = () => { script.remove?.(); resolve(true); };
        script.onerror = () => { script.remove?.(); resolve(false); };
        document.head.appendChild(script);
      } catch (_) {
        script?.remove?.();
        resolve(false);
      }
    });
  }
  function reloadLiveMarketAssets(date, sequence) {
    if (liveMarketReloadPromise) return liveMarketReloadPromise;
    const stamp = `${Date.now()}-${++liveMarketReloadCounter}`;
    const useLatest = Boolean(state.hasMarketLatest);
    const targets = {
      context: useLatest
        ? `assets/data/market-latest-${date}.js?live=${stamp}`
        : `assets/data/context-${date}.js?live=${stamp}`,
      oddsFlow: `assets/data/odds-flow-${date}.js?live=${stamp}`,
      liveAdjust: `assets/data/live-adjust-${date}.js?live=${stamp}`,
    };
    liveMarketReloadPromise = Promise.all(Object.entries(targets).map(async ([key, src]) => [key, await loadFreshMarketScript(src)]))
      .then((results) => {
        if (sequence !== meetingLoadSequence || state.date !== date || state.sourceKind !== "packaged") return false;
        const loaded = Object.fromEntries(results);
        let applied = false;
        const expectedId = state.meeting?.source?.meetingId;
        if (loaded.context) {
          const nextCtx = useLatest
            ? window.MARKET_LATEST_REGISTRY?.[date]?.marketContext
            : window.MARKET_CONTEXT;
          if (nextCtx?.meetingId === expectedId) {
            state.context = nextCtx;
            applied = true;
          }
        }
        const nextFlow = window.ODDS_FLOW_REGISTRY?.[date];
        if (loaded.oddsFlow && nextFlow) { state.oddsFlow = nextFlow; applied = true; }
        const nextAdjust = window.LIVE_ADJUST_REGISTRY?.[date];
        if (loaded.liveAdjust && nextAdjust) { state.liveAdjust = nextAdjust; applied = true; }
        if (applied) {
          state.lastMarketRefreshAt = Date.now();
          invalidateAdviceCache();
        }
        return applied;
      })
      .catch(() => false)
      .finally(() => { liveMarketReloadPromise = null; });
    return liveMarketReloadPromise;
  }
  function refreshLiveAdvice({ force = false } = {}) {
    if (!state.meeting) return;
    const sequence = meetingLoadSequence, date = state.date;
    const reload = state.sourceKind === "packaged"
      && typeof location !== "undefined"
      && /^https?:$/.test(location.protocol)
      && (force || !isMeetingFullySettled());
    const paint = () => {
      if (sequence !== meetingLoadSequence || state.date !== date || !state.meeting) return;
      invalidateAdviceCache();
      const edit = document.activeElement;
      const draft = edit?.id === "wb-advice-budget" ? edit.value : null;
      if (state.view === "overview" && main?.querySelector?.("[data-wb-advice-slot]")) {
        refreshAdviceInPlace();
      } else {
        render();
      }
      if (draft !== null) {
        const field = document.getElementById("wb-advice-budget");
        if (field) {
          field.value = draft;
          field.focus({ preventScroll: true });
        }
      }
      if (runnerDialog?.open) renderRunnerDialog(true);
    };
    if (!reload) { paint(); return; }
    return reloadLiveMarketAssets(date, sequence).then(paint);
  }

  function disabledIdsSignature(map) {
    if (!map || typeof map !== "object") return "";
    const keys = Object.keys(map).filter((k) => map[k]).sort();
    return keys.join(",");
  }

  function computeBettingAdvice() {
    const engine = window.GuayanBettingAdvice;
    const liveReload = typeof location !== "undefined" && /^https?:$/.test(location.protocol);
    scheduleAdvice ??= engine?.createAdviceRefresh?.(window, refreshLiveAdvice, liveReload
      ? { retryMs: 15000, enabled: () => state.sourceKind === "packaged" && state.date === todayHkDate() && !isMeetingFullySettled() }
      : undefined);
    if (!engine?.prepareUiAdviceInput || !state.meeting?.races?.length || state.meeting.source?.meetingDate !== state.date) return null;
    ensureAdvicePrefsLoaded();
    const v991 = window.V991_PROSPECTIVE_REGISTRY?.[state.date] || null;
    const nowMs = Date.now();
    const isLiveClock = state.decisionAt === undefined && state.date >= todayHkDate();
    const snapsArr = state.context?.snapshots;
    const snapsLen = Array.isArray(snapsArr) ? snapsArr.length : -1;
    const snapsFirst = snapsLen > 0 ? snapsArr[0] : null;
    const snapsLast = snapsLen > 0 ? snapsArr[snapsLen - 1] : null;
    const snapsFirstOdds = snapsFirst ? (snapsFirst.odds ?? snapsFirst.decimalOdds ?? snapsFirst.quote?.priceQuote?.dividendCents ?? null) : null;
    const v9ProbSig = Array.isArray(state.v9?.races)
      ? state.v9.races.map((r) => (r?.probabilities ? Object.keys(r.probabilities).length : 0)).join(",")
      : "";
    const rawKeyMatches = Boolean(
      adviceRawCache
      && adviceRawCache.date === state.date
      && adviceRawCache.decisionAt === state.decisionAt
      && adviceRawCache.meeting === state.meeting
      && adviceRawCache.v9 === state.v9
      && adviceRawCache.v9ProbSig === v9ProbSig
      && adviceRawCache.v10Shadow === state.v10Shadow
      && adviceRawCache.v991 === v991
      && adviceRawCache.context === state.context
      && adviceRawCache.snapsArr === snapsArr
      && adviceRawCache.snapsLen === snapsLen
      && adviceRawCache.snapsFirst === snapsFirst
      && adviceRawCache.snapsLast === snapsLast
      && adviceRawCache.snapsFirstOdds === snapsFirstOdds
      && adviceRawCache.liveAdjust === state.liveAdjust
      && adviceRawCache.oddsFlow === state.oddsFlow
      && adviceRawCache.conditionPrep === state.conditionPrep
      && adviceRawCache.minRaces === state.advice.minRaces
      && (!isLiveClock || (nowMs >= adviceRawCache.cachedAtMs && nowMs < adviceRawCache.validUntilMs))
    );

    let input, rawPlan, previewBase;
    if (rawKeyMatches) {
      ({ input, rawPlan, previewBase } = adviceRawCache);
    } else {
      input = engine.prepareUiAdviceInput({
        date: state.date,
        decisionAt: state.decisionAt,
        meeting: state.meeting,
        v9: state.v9,
        v10Shadow: state.v10Shadow,
        v991,
        context: state.context,
        liveAdjust: state.liveAdjust,
        oddsFlow: state.oddsFlow,
        conditionPrep: state.conditionPrep,
      });
      if (!input) {
        adviceRawCache = null;
        adviceSettledCache = null;
        scheduleAdvice?.(null);
        return null;
      }
      rawPlan = engine.buildMeetingAdvicePlan(input, { minPlayableRaces: state.advice.minRaces });
      scheduleAdvice?.(input.decisionAt === undefined ? rawPlan : null);
      let validUntilMs = Infinity;
      if (isLiveClock) {
        const nextRefreshIso = rawPlan?.quoteFreshness?.nextRefreshAt || rawPlan?.nextRefreshAt;
        const nextRefreshMs = nextRefreshIso ? Date.parse(nextRefreshIso) : NaN;
        validUntilMs = Number.isFinite(nextRefreshMs)
          ? Math.max(nowMs + 50, Math.min(nextRefreshMs, nowMs + 5000))
          : nowMs + 1000;
      }
      previewBase = null;
      adviceRawCache = {
        date: state.date,
        decisionAt: state.decisionAt,
        meeting: state.meeting,
        v9: state.v9,
        v9ProbSig,
        v10Shadow: state.v10Shadow,
        v991,
        context: state.context,
        snapsArr,
        snapsLen,
        snapsFirst,
        snapsLast,
        snapsFirstOdds,
        liveAdjust: state.liveAdjust,
        oddsFlow: state.oddsFlow,
        conditionPrep: state.conditionPrep,
        minRaces: state.advice.minRaces,
        cachedAtMs: nowMs,
        validUntilMs,
        input,
        rawPlan,
        previewBase,
      };
      adviceSettledCache = null;
    }

    const disabledSig = disabledIdsSignature(state.advice.disabledIds);
    if (
      adviceSettledCache
      && adviceSettledCache.rawPlan === rawPlan
      && adviceSettledCache.budget === state.advice.budget
      && adviceSettledCache.mode === state.advice.mode
      && adviceSettledCache.disabledSig === disabledSig
      && adviceSettledCache.postrace === state.postrace
    ) {
      return adviceSettledCache.settled;
    }

    const allocated = engine.allocateStakes(rawPlan, {
      totalBudget: state.advice.budget,
      mode: state.advice.mode,
      disabledIds: state.advice.disabledIds,
    });
    const settled = engine.settleAdvicePlan(allocated, state.postrace);
    let snapshotPreview = null;
    if (typeof engine.buildSnapshotPreviewPlan === "function") {
      if (
        adviceRawCache?.previewCache
        && adviceRawCache.previewCache.budget === state.advice.budget
        && adviceRawCache.previewCache.mode === state.advice.mode
      ) {
        snapshotPreview = adviceRawCache.previewCache.result;
      } else {
        snapshotPreview = engine.buildSnapshotPreviewPlan(input, {
          totalBudget: state.advice.budget,
          mode: state.advice.mode,
        });
        if (adviceRawCache) {
          adviceRawCache.previewCache = {
            budget: state.advice.budget,
            mode: state.advice.mode,
            result: snapshotPreview,
          };
        }
      }
    }
    if (snapshotPreview) settled.snapshotPreview = snapshotPreview;
    adviceSettledCache = {
      rawPlan,
      budget: state.advice.budget,
      mode: state.advice.mode,
      disabledSig,
      postrace: state.postrace,
      settled,
    };
    return settled;
  }

  // Presentation only: never attach research rows to the official plan.
  function renderShadowDiagnostics(plan) {
    const { date, meeting, sourceKind } = state;
    const report = window.ADVICE_SHADOW_REGISTRY?.[date];
    const title = "v3 影子研究診斷 · 開跑前 5 分鐘歷史模擬";
    const unavailable = `<p class="wb-advice-sub">${title}：本賽日暫無可用資料。</p>`;
    if (sourceKind !== "packaged" || plan.date !== date || meeting?.source?.meetingDate !== date ||
        report?.date !== date || !report?.meetingId || report.meetingId !== meeting.source.meetingId ||
        report.shadowOnly !== true || report.strategyVersion !== "v3-shadow" ||
        !Array.isArray(report.races)) return unavailable;
    const rows = meeting.races.map(({ no }) => {
      const row = report.races.find(r => r?.raceNo === no);
      if (!row || !["觀望", "模擬入選", "未分配"].includes(row.status) ||
          typeof row.reason !== "string" || !row.reason.trim() ||
          typeof row.decisionAt !== "string" || !row.decisionAt.startsWith(`${date}T`) ||
          !Number.isFinite(Date.parse(row.decisionAt))) return "";
      const official = plan.raceSummaries.find(r => r.raceNo === no);
      const bets = plan.items.filter(item => item.raceNo === no);
      const label = !official ? "未提供" : official.status === "skip" ? "觀望"
        : bets.some(item => item.enabled && item.stakeHkd > 0) ? "出擊"
        : bets.length && bets.every(item => !item.enabled) ? "已停用" : "未分配";
      return `<li><strong>第 ${esc(no)} 場 · 正式 ${label} ｜ 影子 ${esc(row.status)}</strong>：${esc(row.reason)}</li>`;
    }).filter(Boolean);
    if (!rows.length) return unavailable;
    return `<details class="wb-advice-watchlist">
      <summary>${title}（${rows.length}／${meeting.races.length} 場）</summary>
      <p class="wb-advice-sub">只列有資料場次，獨立模擬，不計入正式預算、重點馬、觀望場次、結算或複製注單。</p>
      <ul>${rows.join("")}</ul>
    </details>`;
  }

  function quoteNoticeHtml(text) {
    return text ? `<p class="wb-advice-sub" role="status">${esc(text)}</p>` : "";
  }

  function formatSnapshotHkTime(iso) {
    if (!iso) return "—";
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "—";
    const d = new Date(ms + 8 * 3600000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }

  function formatSnapshotRangeHk(preview) {
    const e = formatSnapshotHkTime(preview?.snapshotRange?.earliest);
    const l = formatSnapshotHkTime(preview?.snapshotRange?.latest);
    if (e === "—" && l === "—") return "最新快照";
    return e === l ? e : `${e}–${l}`;
  }

  function renderSnapshotPreviewPanel(plan, filter = "ALL") {
    const preview = plan?.snapshotPreview;
    if (!preview || !preview.isSnapshotPreview) return "";
    const rangeTxt = formatSnapshotRangeHk(preview);
    const items = (preview.items || []).filter((it) => filter === "ALL" || it.pool === filter);
    const openAttr = (plan.items || []).length === 0 ? " open" : "";
    const rowsHtml = items.length
      ? `<div class="wb-advice-preview-list">${items.map((it) => {
          const beTxt = finite(it.odds) && it.odds > 1 ? ` · 打和 ${(100 / it.odds).toFixed(1)}%` : "";
          const prepTag = it.prepAlert
            ? ` <span class="wb-prep-badge is-${esc(it.prepAlert.readiness)}">${it.prepAlert.readiness === "red" ? "🔴" : it.prepAlert.readiness === "amber" ? "🟡" : "🟢"} ${esc((it.prepAlert.switches || []).slice(0, 2).join("／"))}</span>`
            : "";
          const snapTxt = formatSnapshotHkTime(it.snapshotAt);
          return `<div class="wb-advice-preview-row">
            <span class="wb-advice-preview-race">R${String(it.raceNo).padStart(2, "0")}</span>
            <span class="wb-advice-pool is-${it.pool.toLowerCase()}">${esc(it.poolLabel)}</span>
            <span class="wb-advice-preview-main">
              <strong>${esc(it.selectionText)}</strong> <span class="wb-preview-badge">快照預覽</span>${prepTag}
              <small>快照 ${esc(snapTxt)} · ${finite(it.odds) ? `${it.odds.toFixed(1)}x` : "—"} · 校準 ${(it.pModel * 100).toFixed(1)}%${beTxt} · ${finite(it.ev) ? `真實 ${formatSignedEv(it.ev)}` : "—"}${finite(it.devigEdge) ? ` · 去水 ${it.devigEdge >= 0 ? "+" : ""}${(it.devigEdge * 100).toFixed(1)}%` : ""}</small>
            </span>
            <span class="wb-advice-preview-stake">參考 HK$${it.stakeHkd}</span>
          </div>`;
        }).join("")}</div>`
      : `<p class="wb-advice-sub">依最新快照（${esc(rangeTxt)}）試算，目前篩選條件下無達標 ~3x 正 EV 參考注項。</p>`;
    return `<details class="wb-advice-preview"${openAttr} aria-label="最新快照基準預覽（唯讀參考）">
      <summary>最新快照基準預覽（唯讀參考 · 非即時下單價 · 快照 ${esc(rangeTxt)} · ${preview.betRaceCount} 場 / ${preview.items.length} 注達標）</summary>
      <p class="wb-advice-sub">因即時報價超過 180 秒，正式出擊區依風控暫停；以下以最新已擷取盤口沿用相同 cal-v2.1 引擎（V9.0 主力鎖定）試算，參考投入 HK$${preview.totalStakedHkd}／預算 HK$${preview.budget}，僅供盤前參考、不計入正式注單。開跑前請重整核對 180 秒內即時賠率。</p>
      ${rowsHtml}
    </details>`;
  }

  function pendingWatchNote(w) {
    const pct = `${(w.pModel * 100).toFixed(1)}%`;
    if (w.pendingQuoteState === "stale") return `${pct}% · 即時賠率已過期 · 更新中`;
    if (w.pendingQuoteState === "missing_pair") return `${pct}% · 即時賠率暫缺 · 更新中`;
    if (w.pendingQuoteState === "unavailable" || w.pendingQuoteState === "updating") return `${pct}% · 即時賠率更新中`;
    return `${pct}% · 尚未取得即時賠率 · 待核驗 EV`;
  }

  function renderBettingAdvicePanel(plan = computeBettingAdvice()) {
    if (!plan) return "";
    const filter = state.advice.poolFilter || "ALL";
    const viewMode = state.advice.viewMode || "grouped";
    const selectedOnly = Boolean(state.advice.selectedOnly);
    const switchOnly = Boolean(state.advice.switchOnly);

    const visibleItems = plan.items.filter((it) => {
      if (filter !== "ALL" && it.pool !== filter) return false;
      if (selectedOnly && !it.enabled) return false;
      if (switchOnly && !it.prepAlert) return false;
      return true;
    });

    const modeDefs = [
      ["flat", "平注 1u"],
      ["tiered", "信心分級 1u–2u"],
      ["capped", "保守封頂"],
    ];
    const minRaceDefs = [
      [0, "純嚴選"],
      [3, "觀察補至 3 場"],
      [5, "觀察補至 5 場"],
      [7, "觀察補至 7 場"],
    ];
    const currentMinRaces = [0, 3, 5, 7].includes(Number(state.advice.minRaces)) ? Number(state.advice.minRaces) : 5;
    const poolDefs = [
      ["ALL", `全部 (${plan.items.length})`],
      ["WIN", `獨贏 (${plan.items.filter((i) => i.pool === "WIN").length})`],
      ["PLA", `位置 (${plan.items.filter((i) => i.pool === "PLA").length})`],
      ["QIN", `連贏 (${plan.items.filter((i) => i.pool === "QIN").length})`],
      ["QPL", `位置Q (${plan.items.filter((i) => i.pool === "QPL").length})`],
    ];
    const ss = plan.settlementSummary;
    const hasSettled = ss && ss.settledCount > 0;
    const skipRaces = plan.raceSummaries.filter((r) => r.status === "skip").map((r) => `R${String(r.raceNo).padStart(2, "0")}`);
    const switchCount = plan.items.filter((i) => i.prepAlert).length;

    const prepBadgeHtml = (it) => {
      if (!it.prepAlert) return "";
      const p = it.prepAlert;
      return `<span class="wb-prep-mini is-${esc(p.readiness)}" title="${esc(p.summary)}">${prepDotEmoji(p.readiness)} ${esc(p.switches.slice(0, 2).join("／") || p.readinessLabel)}</span>`;
    };

    const settleBadgeHtml = (it) => {
      const st = it.settlement || { status: "pending" };
      if (!it.enabled) return '<span class="wb-advice-st is-off">未選</span>';
      if (st.status === "won") return `<span class="wb-advice-st is-won">命中 +$${st.profitHkd.toFixed(1)}</span>`;
      if (st.status === "lost") return `<span class="wb-advice-st is-lost">未中 -$${it.stakeHkd}</span>`;
      if (st.status === "refund") return '<span class="wb-advice-st is-pending">退賽退款</span>';
      return '<span class="wb-advice-st is-pending">待賽</span>';
    };

    let bodyHtml = "";
    if (viewMode === "grouped") {
      const byRace = new Map();
      for (const it of visibleItems) {
        if (!byRace.has(it.raceNo)) byRace.set(it.raceNo, []);
        byRace.get(it.raceNo).push(it);
      }
      if (!byRace.size) {
        bodyHtml = '<div class="wb-advice-empty">目前篩選條件下無達標注項（嚴守風控：寧缺勿濫，建議觀望）。</div>';
      } else {
        const cards = [...byRace.entries()].sort((a, b) => a[0] - b[0]).map(([rno, list]) => {
          const allItemsInRace = plan.items.filter((x) => x.raceNo === rno);
          const allEnabled = allItemsInRace.some((x) => x.enabled);
          const raceStake = allItemsInRace.filter((x) => x.enabled).reduce((s, x) => s + x.stakeHkd, 0);
          const pct = plan.maxRaceBudget > 0 ? Math.min(100, Math.round((raceStake / plan.maxRaceBudget) * 100)) : 0;
          const rows = list.map((it) => {
            const oddsTxt = finite(it.odds) ? `${it.odds.toFixed(1)}x` : (it.pendingOddsVerify ? "待開盤" : "—");
            const beTxt = finite(it.odds) && it.odds > 1 ? `校準 ${(it.pModel * 100).toFixed(1)}% / 打和 ${(100 / it.odds).toFixed(1)}%` : "";
            const edgeTxt = finite(it.ev)
              ? formatSignedEv(it.ev)
              : (it.resonant ? "★共振" : "—");
            const tierChip = '<span class="wb-tier-badge is-core" title="核心正 EV 嚴選">核心正EV</span>';
            const flowChip = it.flowSignal === "steam"
              ? '<span class="wb-flow-chip is-steam">🔥</span>'
              : (it.flowSignal === "drift" ? '<span class="wb-flow-chip is-drift">❄</span>' : "");
            return `<label class="wb-advice-item${it.enabled ? "" : " is-disabled"}">
              <input type="checkbox" data-wb-advice-toggle="${esc(it.id)}" ${it.enabled ? "checked" : ""}>
              <span class="wb-advice-pool is-${it.pool.toLowerCase()}">${esc(it.poolLabel)}</span>
              <span class="wb-advice-item-main">
                <strong>${esc(it.selectionText)}</strong> ${tierChip} ${flowChip} ${prepBadgeHtml(it)}
                <small>${esc(oddsTxt)}${beTxt ? ` · ${esc(beTxt)}` : ""} · ${esc(edgeTxt)}</small>
              </span>
              <span class="wb-advice-item-right">
                <b>${it.enabled ? `$${it.stakeHkd}` : "$0"}</b>
                ${it.enabled && it.kellyCapped ? '<small class="wb-kelly-tag">Kelly封頂</small>' : (it.enabled && it.raceCapped ? '<small class="wb-cap-note">限20%</small>' : "")}
                ${hasSettled ? settleBadgeHtml(it) : ""}
              </span>
            </label>`;
          }).join("");
          return `<div class="wb-advice-race-group">
            <div class="wb-advice-rg-head">
              <label class="wb-advice-rg-toggle">
                <input type="checkbox" data-wb-advice-race-toggle="${rno}" ${allEnabled ? "checked" : ""}>
                <strong>第 ${String(rno).padStart(2, "0")} 場</strong>
              </label>
              <span class="wb-advice-rg-sub">${list.length} 注 · <b>HK$${raceStake}</b></span>
            </div>
            <div class="wb-advice-cap-bar" title="單場 20% 上限使用率：${pct}%"><span style="width:${pct}%"></span></div>
            <div class="wb-advice-rg-list">${rows}</div>
          </div>`;
        }).join("");
        bodyHtml = `<div class="wb-advice-group-grid">${cards}</div>`;
      }
    } else {
      const rowsHtml = visibleItems.length ? visibleItems.map((it) => {
        const oddsTxt = finite(it.odds) ? `${it.odds.toFixed(2)}倍` : (it.pendingOddsVerify ? "待開盤" : "—");
        const edgeTxt = finite(it.ev)
          ? formatSignedEv(it.ev)
          : (it.resonant ? "★共振" : "—");
        const tierChip = '<span class="wb-tier-badge is-core">核心正EV</span>';
        const flowChip = it.flowSignal === "steam"
          ? '<span class="wb-flow-chip is-steam">🔥熱捧</span>'
          : (it.flowSignal === "drift" ? '<span class="wb-flow-chip is-drift">❄走冷</span>' : "");
        return `<tr class="${it.enabled ? "" : "is-disabled"}">
          <td data-label="選"><input type="checkbox" data-wb-advice-toggle="${esc(it.id)}" ${it.enabled ? "checked" : ""} aria-label="勾選 ${esc(it.selectionText)}"></td>
          <td data-label="場"><strong>R${String(it.raceNo).padStart(2, "0")}</strong></td>
          <td data-label="彩池"><span class="wb-advice-pool is-${it.pool.toLowerCase()}">${esc(it.poolLabel)}</span></td>
          <td data-label="組合"><strong>${esc(it.selectionText)}</strong> ${tierChip} ${flowChip} ${prepBadgeHtml(it)}<div class="wb-advice-reasons">${esc(it.reasons.join(" · "))}</div></td>
          <td data-label="模型率" class="wb-num">${(it.pModel * 100).toFixed(1)}%${finite(it.odds) && it.odds > 1 ? `<br><small>打和 ${(100 / it.odds).toFixed(1)}%</small>` : ""}</td>
          <td data-label="賠率" class="wb-num">${esc(oddsTxt)}</td>
          <td data-label="優勢" class="wb-num"><strong>${esc(edgeTxt)}</strong></td>
          <td data-label="注額" class="wb-num"><strong>${it.enabled ? `$${it.stakeHkd}` : "$0"}</strong>${it.enabled && it.kellyCapped ? '<small class="wb-kelly-tag">Kelly封頂</small>' : ""}${it.enabled && it.raceCapped ? '<small class="wb-cap-note">限20%</small>' : ""}</td>
          <td data-label="結算">${settleBadgeHtml(it)}</td>
        </tr>`;
      }).join("") : `<tr><td colspan="9" class="wb-advice-empty">目前篩選條件下無達標注項（嚴守風控：寧缺勿濫，建議觀望）。</td></tr>`;
      bodyHtml = `<div class="wb-advice-table-wrap">
        <table class="wb-advice-table">
          <thead>
            <tr><th>選</th><th>場</th><th>彩池</th><th>組合與依據</th><th class="wb-num">模型率</th><th class="wb-num">賠率</th><th class="wb-num">優勢</th><th class="wb-num">注額</th><th>結算</th></tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
    }

    const eng = window.GuayanBettingAdvice;
    const cal = plan.calibration || eng?.CALIBRATION_V2 || eng?.CALIBRATION_V1 || { shortLabel: "cal-v2.1 穩健 ~3x", winModelShrinkAlpha: 0.4, minEv: 0.02, harvillePlaceGamma: 0.95, winMinOdds: 1.8, winMaxOdds: 5, plaMinOdds: 1.5, plaMaxOdds: 3.8, qplMaxOdds: 6.5, qinMaxOdds: 6.5 };
    const calLabel = cal.shortLabel || "cal-v2.1 穩健 ~3x";
    const calSummary = eng?.formatCalibrationSummaryText
      ? eng.formatCalibrationSummaryText(cal)
      : `四池收縮 α=${cal.winModelShrinkAlpha.toFixed(2)} · 獨贏 ${cal.winMinOdds ?? 1.8}–${cal.winMaxOdds ?? 5}x · 位置 ${cal.plaMinOdds ?? 1.5}–${cal.plaMaxOdds ?? 3.8}x · 位置Q/連贏 ≤${cal.qplMaxOdds ?? 6.5}x · 真實 EV ≥ +${Math.round(cal.minEv * 100)}%`;
    const watchList = Array.isArray(plan.watchlist) ? plan.watchlist : [];
    const driftCount = watchList.filter((w) => w.driftGuarded).length;
    const cappedCount = watchList.filter((w) => w.oddsCapped).length;
    const pendingRows = watchList.filter(w => w.pendingOddsVerify);
    const pendingUpdating = pendingRows.filter(w => w.pendingQuoteState && w.pendingQuoteState !== "unquoted").length;
    const pendingUnquoted = pendingRows.length - pendingUpdating;
    const watchParts = [];
    if (cappedCount) watchParts.push(`${cappedCount} 組 >${cal.qinMaxOdds ?? 6.5}x 不追高`);
    if (driftCount) watchParts.push(`${driftCount} 筆急冷避險`);
    if (pendingUpdating) watchParts.push(`${pendingUpdating} 組賠率更新中`);
    if (pendingUnquoted) watchParts.push(`${pendingUnquoted} 組尚未取得賠率`);
    if (plan.fillItemCount) watchParts.push(`${plan.fillItemCount} 組補位觀察 $0`);
    const watchHtml = watchList.length ? `
      <details class="wb-advice-watchlist">
        <summary>待核驗／避險候補（$0 預算 · 共 ${watchList.length} 筆${watchParts.length ? `：${watchParts.join("、")}` : ""}）</summary>
        <div class="wb-advice-wl-grid">${watchList.map((w) => {
          const note = w.adviceTier === "fill" ? `補位觀察 $0 · ${formatSignedEv(w.ev)}` : w.oddsCapped
            ? `🎯 >${cal.qinMaxOdds ?? 6.5}x 不追高 · ${finite(w.odds) ? `${w.odds.toFixed(1)}x` : "—"} · ${finite(w.ev) ? `EV +${(w.ev * 100).toFixed(1)}%` : "改看位置Q"}`
            : (w.driftGuarded
              ? `❄ 急冷避險 · ${finite(w.odds) ? `${w.odds.toFixed(1)}x` : "—"} · ${finite(w.ev) ? `EV +${(w.ev * 100).toFixed(1)}%` : "不逆市"}`
              : pendingWatchNote(w));
          return `
          <div class="wb-advice-wl-item${w.driftGuarded ? " is-drift" : ""}${w.oddsCapped ? " is-capped" : ""}">
            <strong>R${String(w.raceNo).padStart(2, "0")}</strong>
            <span class="wb-advice-pool is-${w.pool.toLowerCase()}">${esc(w.poolLabel)}</span>
            <span>${esc(w.selectionText)}</span>
            <small>${esc(note)}</small>
          </div>`;
        }).join("")}
        </div>
      </details>` : "";

    return `
      <section class="wb-advice-panel" aria-label="全日投注建議總表">
        <div class="wb-advice-head">
          <div>
            <strong>全日投注建議（${esc(calLabel)}＋分數 Kelly 風控）</strong>
            <p class="wb-advice-sub">統一校準口徑：${esc(calSummary)} · 單注 0.25×Kelly 封頂、單場 ≤20%，未用預算留存保留現金。</p>
            ${quoteNoticeHtml(plan.quoteNotice)}
          </div>
          <div class="wb-advice-actions">
            <button type="button" class="wb-chip${viewMode === "grouped" ? " is-active" : ""}" data-wb-action="advice-view" data-view="grouped">按場次精簡</button>
            <button type="button" class="wb-chip${viewMode === "table" ? " is-active" : ""}" data-wb-action="advice-view" data-view="table">完整明細表</button>
            <button type="button" class="wb-button wb-button-primary" data-wb-action="advice-copy">一鍵複製注單</button>
            <button type="button" class="wb-button" data-wb-action="advice-reset">重設勾選</button>
          </div>
        </div>
        <div class="wb-advice-controls">
          <div class="wb-advice-ctrl-row">
            <label class="wb-advice-budget-field">
              <span>總預算 (HK$)</span>
              <input type="number" id="wb-advice-budget" min="50" max="50000" step="50" value="${plan.budget}">
            </label>
            <div class="wb-advice-pills" role="group" aria-label="注碼分配模式">
              ${modeDefs.map(([m, label]) => `<button type="button" class="wb-chip${plan.mode === m ? " is-active" : ""}" data-wb-action="advice-mode" data-mode="${m}">${label}</button>`).join("")}
            </div>
            <div class="wb-advice-pills" role="group" aria-label="核心及補位觀察目標場次，補位不佔預算">
              ${minRaceDefs.map(([n, label]) => `<button type="button" class="wb-chip${currentMinRaces === n ? " is-active" : ""}" data-wb-action="advice-min-races" data-min-races="${n}">${label}</button>`).join("")}
            </div>
          </div>
          <div class="wb-advice-ctrl-row">
            <div class="wb-advice-pills" role="group" aria-label="彩池篩選">
              ${poolDefs.map(([p, label]) => `<button type="button" class="wb-chip${filter === p ? " is-active" : ""}" data-wb-action="advice-pool" data-pool="${p}">${label}</button>`).join("")}
            </div>
            <div class="wb-advice-pills" role="group" aria-label="快速過濾">
              <button type="button" class="wb-chip${selectedOnly ? " is-active" : ""}" data-wb-action="advice-selected-only">只看已選</button>
              <button type="button" class="wb-chip${switchOnly ? " is-active" : ""}" data-wb-action="advice-switch-only">條件切換 / 警示 (${switchCount})</button>
            </div>
          </div>
        </div>
        <div class="wb-advice-kpis">
          <div class="wb-advice-kpi"><span>出擊 / 觀望</span><strong>${plan.betRaceCount} 場出擊 · ${plan.skipRaceCount} 場觀望</strong>${plan.fillRaceCount ? `<span class="wb-tier-badge is-fill">觀望中 ${plan.fillRaceCount} 場補位觀察 $0</span>` : ""}</div>
          <div class="wb-advice-kpi"><span>已選注數 / 投入 / 保留現金</span><strong>${plan.activeCount} 注 · HK$${plan.totalStakedHkd}（留 HK$${plan.unspentReserveHkd ?? Math.max(0, plan.budget - plan.totalStakedHkd)}）</strong></div>
          <div class="wb-advice-kpi"><span>單場最高 / 上限 (20%)</span><strong>HK$${plan.maxRaceStakedHkd} / HK$${plan.maxRaceBudget}</strong></div>
          <div class="wb-advice-kpi"><span>單日停損提醒線 (60%)</span><strong>HK$${plan.stopLossHkd}</strong></div>
          ${hasSettled ? `<div class="wb-advice-kpi is-settled"><span>賽後模擬實績（中 ${ss.wonCount}/${ss.settledCount} 注）</span><strong class="${ss.netProfitHkd >= 0 ? "is-pos" : "is-neg"}">派彩 $${ss.settledReturnHkd} · ${ss.netProfitHkd >= 0 ? "+" : ""}$${ss.netProfitHkd}（ROI ${ss.roiPct >= 0 ? "+" : ""}${ss.roiPct}%）</strong></div>` : ""}
        </div>
        ${skipRaces.length ? `<div class="wb-advice-skip-strip"><strong>觀望／棄場（${skipRaces.length} 場）：</strong><span>${esc(skipRaces.join("、"))}（無達標正 EV 馬，不強行下單）</span></div>` : ""}
        ${renderInlineFocusBar(plan)}
        ${bodyHtml}
        ${renderSnapshotPreviewPanel(plan, filter)}
        ${watchHtml}
        ${renderObservationRadar(plan)}
        ${renderShadowDiagnostics(plan)}
        <p class="wb-advice-disclaimer" role="note">※ 聲明：此面板為研究模擬與自訂預算分配工具；2,543 場歷史校準回測尚未證明穩定正報酬（kelly.js 維持凍結零異動），不構成保證盈利或投注勸誘。</p>
      </section>`;
  }

  function isCurrentFocusPlan(plan) {
    const engine = window.GuayanBettingAdvice;
    return engine?.deriveFocusRunners && engine.CALIBRATION_V2 && plan && plan.date === state.date &&
      plan.calibration?.version === engine.CALIBRATION_V2.version && !plan.shadowOnly;
  }

  function computeFocusRunners({ plan = computeBettingAdvice(), maxItems = 5 } = {}) {
    if (!isCurrentFocusPlan(plan)) return [];
    return window.GuayanBettingAdvice.deriveFocusRunners(plan, { maxItems }).map((item) => {
      const entry = runnerByNo(raceByNo(item.raceNo), item.horseNo);
      const post = postraceForRace(item.raceNo);
      const resultTag = post?.winners.includes(item.horseNo) ? "🥇頭馬" : (post?.top3.includes(item.horseNo) ? "入三" : null);
      return { ...item, name: entry ? runnerName(entry) : item.selectionText, resultTag };
    });
  }

  function renderFocusGroup(title, subtitle, items, official) {
    return `
      <section class="${official ? "wb-focus-strip" : "wb-observation-strip"}" aria-label="${esc(title)}">
        <div class="wb-focus-head">
          <h2>${esc(title)} · ${official ? '正式焦點' : '僅供觀察'}</h2>
          <span>${esc(subtitle)}</span>
        </div>
        ${items.length ? `<div class="wb-focus-items">
          ${items.map((item) => `
            <button class="wb-focus-chip${official ? " is-advice" : ""}" type="button" data-wb-action="open-runner" data-race="${item.raceNo}" data-no="${item.horseNo}">
              <span class="wb-focus-race">R${item.raceNo} · ${item.horseNo}號 · <b>${official ? '核心' : '觀察'}</b>${item.resultTag ? ` · <b>${esc(item.resultTag)}</b>` : ''}</span>
              <strong>${esc(item.name)}</strong>
              <span class="wb-focus-reason">${esc(item.reasons.join(" · "))}${item.odds ? ` · ${item.odds.toFixed(1)}倍` : ""}</span>
            </button>`).join("")}
        </div>` : ""}
      </section>`;
  }

  function renderInlineFocusBar(plan) {
    const focus = computeFocusRunners({ plan });
    if (!focus.length) return "";
    return `<div class="wb-inline-focus-bar" role="region" aria-label="正式達標重點馬速覽">
      <strong class="wb-inline-focus-label">核心達標速覽（${focus.length} 匹）</strong>
      <div class="wb-inline-focus-chips">${focus.map((item) => `
        <button class="wb-inline-focus-chip" type="button" data-wb-action="open-runner" data-race="${item.raceNo}" data-no="${item.horseNo}">
          <span>R${item.raceNo} #${item.horseNo}</span>
          <strong>${esc(item.name)}</strong>
          <small>${esc(item.reasons[0] || "")}${item.odds ? ` · ${item.odds.toFixed(1)}x` : ""}</small>
        </button>`).join("")}</div>
    </div>`;
  }

  function renderObservationRadar(plan = null) {
    const focus = plan ? computeFocusRunners({ plan }) : [];
    const exclude = new Set(focus.map((item) => `${item.raceNo}-${item.horseNo}`));
    const observations = computeObservationRunners({ exclude });
    if (!observations.length) return "";
    const previewNames = observations.slice(0, 3).map((item) => `R${String(item.raceNo).padStart(2, "0")} #${item.horseNo}${item.name}`).join("、");
    const more = observations.length > 3 ? ` 等` : "";
    return `<details class="wb-radar-details" aria-label="場邊異動雷達（不計注碼）">
      <summary>場邊異動雷達 · 不計注碼（${observations.length} 匹：${esc(previewNames)}${more} · 落飛／雙核分歧／初戴配備／體重警示）</summary>
      <div class="wb-observation-strip is-embedded">
        <p class="wb-advice-sub">僅追蹤盤面落飛、V10.1×V9.0 首選分歧、初戴關鍵配備或體重異動之賽前情報，未經正 EV 門檻篩選，絕不影響正式注碼。</p>
        <div class="wb-focus-items">
          ${observations.map((item) => `
            <button class="wb-focus-chip" type="button" data-wb-action="open-runner" data-race="${item.raceNo}" data-no="${item.horseNo}">
              <span class="wb-focus-race">R${item.raceNo} · ${item.horseNo}號 · <b>異動</b>${item.resultTag ? ` · <b>${esc(item.resultTag)}</b>` : ""}</span>
              <strong>${esc(item.name)}</strong>
              <span class="wb-focus-reason">${esc(item.reasons.join(" · "))}</span>
            </button>`).join("")}
        </div>
      </div>
    </details>`;
  }

  function renderFocusStrip(plan = computeBettingAdvice()) {
    const focus = computeFocusRunners({ plan });
    const exclude = new Set(focus.map((item) => `${item.raceNo}-${item.horseNo}`));
    const observations = computeObservationRunners({ exclude });
    const summaries = isCurrentFocusPlan(plan) ? plan.raceSummaries : [];
    const calShort = plan?.calibration?.shortLabel || window.GuayanBettingAdvice?.CALIBRATION_V2?.shortLabel || "cal-v2.1 穩健 ~3x";
    let status = "待賠率";
    if (focus.length) status = `${calShort} 達標馬 · 最多顯示 5 匹`;
    else if (summaries?.some(r => r.hasMarketQuotes)) status = "暫無達標馬";
    else if (window.GuayanBettingAdvice?.hasUnmodelledQuotes?.(state, summaries)) status = "校準資料不足";
    return renderFocusGroup("今日焦點訊號", status, focus, true)
      + (observations.length ? renderFocusGroup("場邊異動雷達", "落飛 · 雙核分歧 · 初戴配備 · 不影響注碼", observations, false) : "");
  }

  function marketWinMapForRace(raceNo, advicePlan) {
    const cacheKey = advicePlan || state.context;
    if (cacheKey && typeof cacheKey === "object") {
      let byRace = marketWinCache.get(cacheKey);
      if (byRace?.has(Number(raceNo))) return byRace.get(Number(raceNo));
    }
    const storeResult = (result) => {
      if (cacheKey && typeof cacheKey === "object") {
        let byRace = marketWinCache.get(cacheKey);
        if (!byRace) {
          byRace = new Map();
          marketWinCache.set(cacheKey, byRace);
        }
        byRace.set(Number(raceNo), result);
      }
      return result;
    };
    const eng = window.GuayanBettingAdvice;
    const book = eng?.adviceMarketForRace?.(state, raceNo, advicePlan);
    if (book) return storeResult(eng.buildPoolMarketMap(book.context, raceNo, "WIN", 1));
    // Standalone archive view without the engine: display only, never a live fallback.
    if (state.decisionAt !== undefined || !state.date ||
        state.date >= new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)) return storeResult(null);
    const quotes = new Map();
    for (const snap of state.context?.snapshots || []) {
      if (Number(snap.raceNo) !== raceNo || snap.pool !== "WIN" || snap.status !== "available") continue;
      const no = Number(/^horse-(\d+)$/.exec(snap.selectionKey)?.[1]);
      const pq = snap.quote?.priceQuote;
      const odds = [Number(pq?.dividendCents) / Number(pq?.baseStakeCents), snap.decimalOdds,
        snap.quote?.value?.value, snap.quote?.value, snap.quote].map(Number).find(n => finite(n) && n > 1);
      if (!Number.isInteger(no) || !odds) continue;
      const ts = snap.capturedAt || snap.asOf || "";
      if (!quotes.has(no) || ts >= quotes.get(no).ts) quotes.set(no, { ts, odds });
    }
    const sum = [...quotes.values()].reduce((total, q) => total + 1 / q.odds, 0);
    return storeResult(new Map([...quotes].map(([no, { odds }]) => [no, { odds, implied: (1 / odds) / sum }])));
  }

  function marketWinFor(raceNo, horseNo) {
    return marketWinMapForRace(Number(raceNo))?.get(Number(horseNo)) || null;
  }

  function weatherSummaryText() {
    const w = state.context?.weather || (window.WEATHER_CONTEXT?.meetingId === state.meeting?.source?.meetingId ? window.WEATHER_CONTEXT : null);
    if (!w) return "";
    const parts = [];
    if (w.scenario) parts.push(w.scenario === "wet" ? "濕地警戒" : "乾快");
    if (finite(w.tempC)) parts.push(`${w.tempC}°C`);
    if (finite(w.humPct)) parts.push(`濕度 ${w.humPct}%`);
    if (Array.isArray(w.warnings) && w.warnings.length) parts.push(w.warnings.join("、"));
    return parts.join(" · ");
  }

  function officialGearFor(entry) {
    if (!state.officialGear || state.officialGear.meetingId !== state.meeting?.source?.meetingId) return null;
    const item = state.officialGear.runners?.[entry?.id];
    if (!item || item.no !== runnerNumber(entry) || item.code !== runnerValue(entry, "code")) return null;
    return item;
  }

  function gearLabel(entry, enrichment = null) {
    const official = officialGearFor(entry);
    if (official) return { text: official.gear === "" ? "無配備" : official.gear, official: true };
    return { text: entry?.gear || enrichment?.profile?.gear || "未提供", official: false };
  }

  function pairStatus() {
    const gear = state.officialGear;
    if (!gear || state.sourceKind !== "packaged" || gear.meetingId !== state.meeting?.source?.meetingId) return "未提供";
    const meeting = window.MEETINGS_MANIFEST?.meetings?.find(m => m.meetingId === gear.meetingId);
    const off = Date.parse(meeting?.firstRaceEventAt);
    const sealed = Date.parse(gear.sealedAt);
    if (gear.sealedAt) {
      return sealed >= Date.parse(gear.capturedAt) && sealed < off && sealed <= Date.now() ? "已封存" : "封存時間無效";
    }
    return Date.now() >= off ? "賽前未封存" : "待封存";
  }

  function pairedWinLabel(entry) {
    const item = officialGearFor(entry);
    if (!item) return "未提供";
    const status = pairStatus();
    if (status !== "已封存") return status;
    if (![item.base, item.gearWin].every(p => finite(p) && p >= 0 && p <= 1)) return "未提供";
    return `Base ${formatPercent(item.base)} · Gear ${formatPercent(item.gearWin)}`;
  }

  class InvalidRacebookError extends Error {}

  function importedRaceNumber(race) {
    const no = fieldValue(race?.fields?.no) ?? race?.no;
    const number = typeof no === 'string' && /^\d+$/.test(no) ? Number(no) : no;
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new InvalidRacebookError('匯入馬簿的場次編號必須是正整數');
    }
    return no;
  }

  function importedRaces(meeting) {
    if (!Array.isArray(meeting?.races) || !meeting.races.length) {
      throw new InvalidRacebookError('匯入馬簿沒有場次資料');
    }
    return meeting.races;
  }

  function normalizeImportedMeeting(raw) {
    const meeting = structuredClone(raw);
    meeting.races = importedRaces(meeting).map(race => {
      const nextRace = {
        ...race,
        no: importedRaceNumber(race),
        time: fieldValue(race.fields?.time) ?? race.time ?? "",
        name: fieldValue(race.fields?.name) ?? race.name ?? "",
        className: fieldValue(race.fields?.className) ?? race.className ?? "",
        distance: fieldValue(race.fields?.distance) ?? race.distance ?? null,
        course: fieldValue(race.fields?.course) ?? race.course ?? "",
        surface: fieldValue(race.fields?.surface) ?? race.surface ?? "",
      };
      nextRace.entries = (race.entries || []).map((entry) => ({
        ...entry,
        no: runnerNumber(entry),
        name: runnerName(entry),
        code: fieldValue(entry.fields?.code) ?? entry.code ?? "",
        draw: fieldValue(entry.fields?.draw) ?? entry.draw ?? null,
        weight: fieldValue(entry.fields?.weight) ?? entry.weight ?? null,
        jockey: fieldValue(entry.fields?.jockey) ?? entry.jockey ?? "",
        trainer: fieldValue(entry.fields?.trainer) ?? entry.trainer ?? "",
        rating: fieldValue(entry.fields?.rating) ?? entry.rating ?? null,
        form: fieldValue(entry.fields?.form) ?? entry.form ?? "",
      }));
      return nextRace;
    });
    return meeting;
  }

  function modelLabel() {
    const registry = window.V991_PROSPECTIVE_REGISTRY?.[state.date];
    if (registry?.races?.length) {
      const short = window.GuayanModelView?.resolveModelShort
        ? window.GuayanModelView.resolveModelShort(registry, "V9.9.1")
        : (registry.modelShort || "V9.9.1");
      return `${short} 模型三駒`;
    }
    return "研究評分前三";
  }

  function modelForRace(race) {
    if (modelCache.has(race.no)) return modelCache.get(race.no);
    const byNo = new Map(race.entries.map((entry) => [runnerNumber(entry), entry]));
    const registry = window.V991_PROSPECTIVE_REGISTRY?.[state.date] || null;
    const mv = window.GuayanModelView;
    let result;
    if (mv?.validateV991Artifact && registry) {
      const validated = mv.validateV991Artifact(race, registry, state.date);
      if (validated.ok) {
        result = {
          kind: "top3",
          label: `${validated.label} · 模型三駒`,
          title: "排位階段三駒研究模型",
          caveat: "固定選三匹；入前三百分比屬研究模型輸出，不代表獨贏、位置或連贏賠率。",
          picks: validated.pick.map((no) => byNo.get(Number(no))).filter(Boolean),
          rankByNo: validated.pickOrderByNo,
          probabilityByNo: validated.pTop3ByNo,
          highestPTop3No: validated.highestPTop3No,
          highestPTop3: validated.highestPTop3,
        };
      }
    }
    if (!result) {
      const projected = !mv?.validateV991Artifact
        ? registry?.races?.find((item) => item.raceNo === race.no)
        : null;
      if (projected?.pick?.length) {
        result = {
          kind: "top3",
          label: `${registry.modelShort || "V9.9.1"} · 模型三駒`,
          title: "排位階段三駒研究模型",
          caveat: "固定選三匹；入前三百分比屬研究模型輸出，不代表獨贏、位置或連贏賠率。",
          picks: projected.pick.map((no) => byNo.get(Number(no))).filter(Boolean),
          rankByNo: new Map(projected.pick.map((no, index) => [Number(no), index + 1])),
          probabilityByNo: new Map(Object.entries(projected.inclusion || {}).map(([no, value]) => [Number(no), Number(value)])),
        };
      } else {
        const analysis = window.RankingEngine.analyze(race, "normal", { asOf: state.meeting?.source?.capturedAt });
        const rows = analysis?.results || [];
        result = {
          kind: "ranking",
          label: "ranking-v1 · 研究評分前三",
          title: "研究評分前三（尚未有當日 V9.9.1 投影）",
          caveat: "此處為既有研究訊號的相對評分，分數不是勝率，也不能與 V9.9.1 入前三百分比直接比較。",
          picks: rows.slice(0, 3).map((row) => row.entry),
          rankByNo: new Map(rows.map((row, index) => [runnerNumber(row.entry), row.modelRank || index + 1])),
          scoreByNo: new Map(rows.map((row) => [runnerNumber(row.entry), row.score])),
          probabilityByNo: new Map(),
        };
      }
    }
    modelCache.set(race.no, result);
    return result;
  }

  function raceModelTableFor(race) {
    const mv = window.GuayanModelView;
    if (!mv?.buildRaceModelTable || !race) return null;
    return mv.buildRaceModelTable({
      meetingDate: state.date,
      meeting: state.meeting,
      v9: state.v9,
      v10Shadow: state.v10Shadow,
      v991: window.V991_PROSPECTIVE_REGISTRY?.[state.date] || null,
      liveAdjust: state.liveAdjust,
      officialGear: state.officialGear,
    }, race);
  }

  function runnerTrialsFor(race, entry, windowDays = state.trialWindowDays) {
    const bt = window.GuayanBarrierTrials;
    if (!bt?.getRunnerTrials || !race || !entry) return null;
    return bt.getRunnerTrials(state.barrierTrials, race, entry, {
      meetingDate: state.date,
      windowDays,
      venueCode: state.meeting?.source?.venue || state.meeting?.venue || race.venue,
      gear: gearLabel(entry, enrichmentFor(race.no, runnerNumber(entry))).text,
    });
  }

  function ownerOfRunner(raceNo, entry) {
    const raw = runnerValue(entry, "owner") || enrichmentFor(raceNo, runnerNumber(entry))?.profile?.owner || "";
    return String(raw).trim();
  }

  function sameOwnerRunnersFor(race, entry) {
    const owner = ownerOfRunner(race?.no, entry);
    if (!owner || owner === "未提供" || owner === "—") return { owner: "", peers: [] };
    const selfRaceNo = Number(race?.no);
    const selfNo = runnerNumber(entry);
    const peers = [];
    for (const r of (state.meeting?.races || [])) {
      for (const e of (r.entries || [])) {
        const no = runnerNumber(e);
        if (Number(r.no) === selfRaceNo && no === selfNo) continue;
        if (ownerOfRunner(r.no, e) === owner) {
          peers.push({ raceNo: Number(r.no), horseNo: no, name: runnerName(e), jockey: runnerValue(e, "jockey") || "" });
        }
      }
    }
    return { owner, peers };
  }

  function sourceModeLabel(mode) {
    if (mode === "dual_live") return "雙核+臨場";
    if (mode === "dual") return "雙核";
    if (mode === "single_live") return "單模型+臨場";
    if (mode === "single") return "單模型";
    return "";
  }

  function modelForRunner(race, entry) {
    const model = modelForRace(race);
    const no = runnerNumber(entry);
    const rank = model.rankByNo.get(no) || null;
    return {
      model,
      rank,
      picked: Boolean(rank && rank <= 3),
      pTop3: model.probabilityByNo.get(no),
      score: model.scoreByNo?.get(no),
    };
  }

  function raceByNo(raceNo) {
    return state.meeting?.races?.find((race) => Number(race.no) === Number(raceNo)) || null;
  }

  function runnerByNo(race, no) {
    return race?.entries?.find((entry) => runnerNumber(entry) === Number(no)) || null;
  }

  function enrichmentFor(raceNo, no) {
    return state.racebook?.runners?.[`${raceNo}-${no}`] || null;
  }

  function saveTheme() {
    const mode = document.documentElement.dataset.theme || "light";
    if (typeof window.__setColorScheme === "function") {
      window.__setColorScheme(mode);
      return;
    }
    try {
      localStorage.setItem("color-scheme", mode);
      localStorage.setItem(THEME_KEY, mode);
    } catch (_) {}
  }

  function saveText() {
    const scale = document.documentElement.dataset.text === "large" ? "large" : "normal";
    if (typeof window.__setFontScale === "function") {
      window.__setFontScale(scale);
      return;
    }
    try {
      if (scale === "normal") localStorage.removeItem("font-scale");
      else localStorage.setItem("font-scale", scale);
      localStorage.setItem(TEXT_KEY, scale);
    } catch (_) {}
  }

  function applyPreferences() {
    if (typeof window.__getThemeState === "function") {
      const current = window.__getThemeState();
      document.documentElement.dataset.theme = current.theme || "light";
      document.documentElement.dataset.text = current.fontScale === "large" ? "large" : "normal";
      document.documentElement.dataset.fontScale = current.fontScale === "large" ? "large" : "normal";
      document.querySelector?.('[data-wb-action="toggle-text"]')?.setAttribute("aria-pressed", String(current.fontScale === "large"));
      return;
    }
    let theme = "light";
    let text = "normal";
    try {
      theme = localStorage.getItem("color-scheme") || localStorage.getItem(THEME_KEY) || "light";
      text = localStorage.getItem("font-scale") || localStorage.getItem(TEXT_KEY) || "normal";
    } catch (_) {}
    document.documentElement.dataset.theme = ["dark", "light", "system"].includes(theme) ? theme : "light";
    document.documentElement.dataset.text = text === "large" ? "large" : "normal";
    document.documentElement.dataset.fontScale = text === "large" ? "large" : "normal";
  }

  function notify(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("wb-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("wb-show"), 2800);
  }

  function todayHkDate() {
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  }

  function scriptUrl(src, { live = false, date = "" } = {}) {
    if (!live || location.protocol === "file:" || !date || date < todayHkDate()) {
      return src;
    }
    // 當日或未來開賽日之即時動態檔採 5 分鐘版本桶，兼顧新鮮度與快取命中
    return `${src}?v=${Math.floor(Date.now() / 300000)}`;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(new Error(`未能載入 ${src}`));
      };
      document.head.appendChild(script);
    });
  }

  async function optionalScript(src, opts = {}) {
    try {
      await loadScript(scriptUrl(src, opts));
      return true;
    } catch (_) {
      return false;
    }
  }

  function openDb() {
    if (!("indexedDB" in window)) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      let request;
      try {
        request = indexedDB.open(DB_NAME, 1);
      } catch (_) {
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: "date" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    return dbPromise;
  }

  function idbRequest(mode, operation) {
    return openDb().then((db) => new Promise((resolve, reject) => {
      if (!db) {
        resolve(operation(null));
        return;
      }
      const tx = db.transaction(DB_STORE, mode);
      const request = operation(tx.objectStore(DB_STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => reject(tx.error || new Error("本機儲存失敗"));
      tx.onabort = () => reject(tx.error || new Error("本機儲存已中止"));
    }));
  }

  function timely(promise, fallback, milliseconds = 800) {
    return Promise.race([
      promise,
      new Promise((resolve) => setTimeout(() => resolve(fallback), milliseconds)),
    ]);
  }

  async function getImported(date) {
    if (memoryImports.has(date)) return memoryImports.get(date);
    const db = await timely(openDb(), null);
    if (!db) return null;
    return timely(new Promise((resolve) => {
      const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(date);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => resolve(null);
    }), null);
  }

  async function listImported() {
    const db = await timely(openDb(), null);
    if (!db) return [...memoryImports.values()];
    return timely(new Promise((resolve) => {
      const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => resolve([...memoryImports.values()]);
    }), [...memoryImports.values()]);
  }

  async function saveImported(record) {
    memoryImports.set(record.date, record);
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("未能保存已匯入馬簿"));
      tx.onabort = () => reject(tx.error || new Error("本機儲存空間不足"));
    });
  }

  async function removeImported(date) {
    memoryImports.delete(date);
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).delete(date);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("未能刪除已匯入馬簿"));
    });
  }

  function packageDates() {
    return (window.MEETINGS_MANIFEST?.meetings || []).map((meeting) => meeting.date).filter(Boolean);
  }

  function allDates() {
    return [...new Set([...packageDates(), ...state.importedDates])].sort();
  }

  function fillSelect() {
    if (!select) return;
    const dates = allDates().sort((a, b) => b.localeCompare(a));
    select.innerHTML = dates.map((date) => (
      `<option value="${esc(date)}"${date === requestedDate ? ' selected' : ''}>${esc(date)}${state.importedDates.includes(date) ? ' · 已匯入' : ''}</option>`
    )).join("");
  }

  function routeFromHash() {
    const hash = location.hash || "";
    let match = hash.match(/^#runner\/(\d+)\/(\d+)(?:\/(profile|form|stats|pace|original))?/);
    if (match) return { view: "race", raceNo: Number(match[1]), runnerNo: Number(match[2]), tab: match[3] || "profile" };
    match = hash.match(/^#\/meetings\/[^/]+\/races\/(\d+)/);
    if (match) return { view: "race", raceNo: Number(match[1]) };
    match = hash.match(/^#race\/(\d+)/);
    if (match) return { view: "race", raceNo: Number(match[1]) };
    match = hash.match(/^#compare\/(\d+)/);
    if (match) return { view: "compare", raceNo: Number(match[1]) };
    if (hash === "#market") return { view: "market" };
    if (/^#\/research\//.test(hash)) return { redirectClassic: true, hash };
    return { view: "overview" };
  }

  function setHash(hash) {
    try {
      if (location.hash !== hash) history.pushState(null, "", hash || "#overview");
    } catch (_) {
      location.hash = hash;
    }
  }

  function syncRoute() {
    const route = routeFromHash();
    if (route.redirectClassic) {
      location.href = `classic.html?meeting=${encodeURIComponent(state.date)}${route.hash}`;
      return;
    }
    state.view = route.view;
    state.raceNo = route.raceNo || null;
    if (state.view !== "compare") state.compare = [];
    const navMenu = document.getElementById("wb-site-menu");
    if (navMenu?.matches?.(":popover-open") && typeof navMenu.hidePopover === "function") {
      try { navMenu.hidePopover(); } catch (_) {}
    }
    if (!state.meeting) {
      return;
    }
    render();
    if (route.runnerNo) openRunner(route.raceNo, route.runnerNo, route.tab);
  }

  function ensureLazyAsset(kind, date, sequence) {
    if (!date) return Promise.resolve(false);
    const cacheKey = `${kind}:${date}`;
    if (lazyAssetPromises.has(cacheKey)) return lazyAssetPromises.get(cacheKey);
    const src = kind === "poolSignals"
      ? `assets/data/pool-signals-${date}.js`
      : `assets/data/barrier-trials-${date}.js`;
    const opts = kind === "poolSignals" ? { live: true, date } : { live: false, date };
    const promise = optionalScript(src, opts).then((loaded) => {
      if (sequence !== meetingLoadSequence || state.date !== date) return false;
      if (kind === "poolSignals") {
        const next = window.POOL_SIGNALS_REGISTRY?.[date] || null;
        if (next && next !== state.poolSignals) {
          state.poolSignals = next;
          if (state.view === "race" && poolPanelHandle?.update) poolPanelHandle.update(next);
          else if (state.view === "race") mountPoolPanelForCurrentRace();
        }
      } else if (kind === "barrierTrials") {
        const next = window.BARRIER_TRIALS_REGISTRY?.[date] || null;
        if (next && next !== state.barrierTrials) {
          state.barrierTrials = next;
          if (runnerDialog?.open) renderRunnerDialog();
          else if (state.view === "race") render();
        }
      }
      return loaded;
    });
    lazyAssetPromises.set(cacheKey, promise);
    return promise;
  }

  function scheduleIdlePrefetch(date, sequence) {
    const run = () => {
      if (sequence !== meetingLoadSequence || state.date !== date) return;
      ensureLazyAsset("poolSignals", date, sequence);
    };
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(run, { timeout: 2500 });
    } else if (typeof setTimeout === "function") {
      setTimeout(run, 1200);
    }
  }

  async function loadMeeting(date) {
    const loadSequence = ++meetingLoadSequence;
    requestedDate = date;
    // Navigation during loading must not repopulate the cache from the previous card.
    state.meeting = null;
    state.barrierTrials = null;
    state.v9 = null;
    state.v10Shadow = null;
    state.liveAdjust = null;
    state.oddsFlow = null;
    state.poolSignals = null;
    state.conditionPrep = null;
    state.postrace = null;
    state.context = null;
    state.hasMarketLatest = false;
    state.lastMarketRefreshAt = null;
    state.overviewTab = "races";
    state.raceFilter = "all";
    state.starredOnly = false;
    state.shortlistLoadedDate = null;
    shareSelection = null;
    numbersOnly = false;
    state.overviewFilter = "all";
    state.lastError = null;
    renderLoading("正在整理馬簿資料…");
    modelCache = new Map();
    lazyAssetPromises = new Map();
    invalidateAdviceCache();
    if (raceRail) raceRail.hidden = true;
    delete window.POOL_SIGNALS_REGISTRY?.[date];
    const imported = await getImported(date);
    if (loadSequence !== meetingLoadSequence) return;
    const manifest = window.MEETINGS_MANIFEST?.meetings?.find(item => (item.date === date));
    let importedMeeting;
    if (imported) {
      try {
        importedMeeting = normalizeImportedMeeting(imported.meeting);
      } catch (error) {
        if (!(error instanceof InvalidRacebookError) || !manifest) {
          throw error;
        }
      }
    }
    if (importedMeeting) {
      state.date = date;
      state.meeting = importedMeeting;
      state.officialGear = null;
      state.barrierTrials = null;
      state.poolSignals = window.POOL_SIGNALS_REGISTRY?.[date] || null;
      state.racebook = imported.racebook || null;
      state.sourceKind = "imported";
      ensureShortlistLoaded();
      const route = routeFromHash();
      state.view = route.view;
      state.raceNo = route.raceNo || null;
      fillSelect();
      rememberDate(date);
      render();
      if (route.view === "race") ensureLazyAsset("poolSignals", date, loadSequence);
      if (route.runnerNo) openRunner(route.raceNo, route.runnerNo, route.tab);
      return;
    }
    if (!manifest) throw new Error("找不到這個賽日的本地資料。");

    delete window.RACEBOOK_REGISTRY?.[date];
    delete window.V991_PROSPECTIVE_REGISTRY?.[date];
    delete window.OFFICIAL_GEAR_REGISTRY?.[date];
    delete window.V8_PROSPECTIVE_REGISTRY?.[date];
    delete window.V10_SHADOW_REGISTRY?.[date];
    delete window.LIVE_ADJUST_REGISTRY?.[date];
    delete window.ODDS_FLOW_REGISTRY?.[date];
    delete window.CONDITION_PREP_REGISTRY?.[date];
    delete window.BARRIER_TRIALS_REGISTRY?.[date];
    delete window.ADVICE_SHADOW_REGISTRY?.[date];
    delete window.MARKET_LATEST_REGISTRY?.[date];
    if (window.MARKET_CONTEXT?.meetingId?.startsWith(`${date}-`) === false) {
      delete window.MARKET_CONTEXT;
    }

    // 階段 1：優先載入輕量 market-latest-<date>.js（僅數百 KB，零阻塞首屏）；無輕量檔才背景下載完整 context-<date>.js
    const wantMarketLatest = Boolean(manifest.hasMarketLatest);
    let contextSettled = !manifest.hasContext || wantMarketLatest;
    let contextPromise = Promise.resolve(false);
    if (manifest.hasContext && !wantMarketLatest) {
      contextPromise = optionalScript(`assets/data/context-${date}.js`, { live: true, date }).finally(() => {
        contextSettled = true;
      });
    }

    const stage1Tasks = [
      loadScript(scriptUrl(`assets/data/meeting-${date}.js`, { live: false, date })),
      optionalScript(`assets/data/racebook-${date}.js`, { live: false, date }),
      optionalScript(`assets/data/condition-prep-${date}.js`, { live: false, date }),
      optionalScript(`assets/data/barrier-trials-${date}.js`, { live: false, date }),
      optionalScript(`assets/data/postrace-${date}.js`, { live: true, date }),
    ];
    if (wantMarketLatest) {
      stage1Tasks.push(
        optionalScript(`assets/data/market-latest-${date}.js`, { live: true, date }).then((ok) => {
          if (ok && window.MARKET_LATEST_REGISTRY?.[date]?.marketContext) return true;
          contextSettled = false;
          contextPromise = optionalScript(`assets/data/context-${date}.js`, { live: true, date }).finally(() => {
            contextSettled = true;
          });
          return false;
        }),
      );
    }
    if (manifest.hasOfficialGear) {
      stage1Tasks.push(optionalScript(`assets/data/official-gear-${date}.js`, { live: false, date }));
    }
    if (manifest.hasV991Prospective || date === DEFAULT_DATE) {
      stage1Tasks.push(optionalScript(`assets/data/v991-prospective-${date}.js`, { live: false, date }));
    }
    if (manifest.hasV8Prospective) {
      stage1Tasks.push(
        optionalScript(`assets/data/v8-prospective-${date}.js`, { live: false, date }),
        optionalScript(`assets/data/v10-full-shadow-${date}.js`, { live: false, date }).then((loadedFull) => (
          loadedFull ? true : optionalScript(`assets/data/v10-shadow-${date}.js`, { live: false, date })
        )),
        optionalScript(`assets/data/live-adjust-${date}.js`, { live: true, date }),
      );
    }
    if (manifest.hasContext) {
      stage1Tasks.push(
        optionalScript(`assets/data/odds-flow-${date}.js`, { live: true, date }),
        optionalScript(`assets/data/advice-shadow-${date}.js`, { live: false, date }),
      );
    }

    await Promise.all(stage1Tasks);
    if (loadSequence !== meetingLoadSequence) return;
    const meeting = window.MEETING_REGISTRY?.[date];
    if (!meeting || meeting.source?.meetingDate !== date) throw new Error("賽日資料不符，已停止載入。");

    if (contextSettled && !wantMarketLatest) {
      await contextPromise;
      if (loadSequence !== meetingLoadSequence) return;
    }

    const latestPack = window.MARKET_LATEST_REGISTRY?.[date];
    const latestMarket = latestPack?.marketContext?.meetingId === meeting.source?.meetingId
      ? latestPack.marketContext
      : null;

    state.date = date;
    state.meeting = meeting;
    state.racebook = window.RACEBOOK_REGISTRY?.[date] || null;
    state.officialGear = window.OFFICIAL_GEAR_REGISTRY?.[date] || null;
    state.v9 = window.V8_PROSPECTIVE_REGISTRY?.[date] || null;
    state.v10Shadow = window.V10_SHADOW_REGISTRY?.[date] || null;
    state.liveAdjust = window.LIVE_ADJUST_REGISTRY?.[date] || null;
    state.oddsFlow = window.ODDS_FLOW_REGISTRY?.[date] || null;
    state.poolSignals = window.POOL_SIGNALS_REGISTRY?.[date] || null;
    state.conditionPrep = window.CONDITION_PREP_REGISTRY?.[date] || null;
    state.barrierTrials = window.BARRIER_TRIALS_REGISTRY?.[date] || null;
    state.postrace = window.POSTRACE_DATA?.date === date ? window.POSTRACE_DATA : null;
    state.hasMarketLatest = Boolean(latestMarket);
    state.context = latestMarket
      || (window.MARKET_CONTEXT?.meetingId === meeting.source?.meetingId ? window.MARKET_CONTEXT : null);
    state.lastMarketRefreshAt = state.context ? Date.now() : null;
    state.sourceKind = "packaged";
    ensureShortlistLoaded();
    if (imported) {
      notify('匯入馬簿的場次資料無效，已改用同日內建資料。原記錄已保留。');
    }
    const route = routeFromHash();
    state.view = route.view;
    state.raceNo = route.raceNo || null;
    fillSelect();
    rememberDate(date);
    render();
    if (route.view === "race" || route.runnerNo) {
      ensureLazyAsset("barrierTrials", date, loadSequence);
      if (route.view === "race") ensureLazyAsset("poolSignals", date, loadSequence);
    } else {
      scheduleIdlePrefetch(date, loadSequence);
    }
    if (route.runnerNo) openRunner(route.raceNo, route.runnerNo, route.tab);

    // 階段 2：若無輕量檔且完整 context-*.js 仍在背景下載，完成後即時補繪盤口與投注建議
    if (!contextSettled) {
      contextPromise.then(() => {
        if (loadSequence !== meetingLoadSequence || state.date !== date) return;
        const nextContext = window.MARKET_CONTEXT?.meetingId === meeting.source?.meetingId ? window.MARKET_CONTEXT : null;
        if (nextContext && nextContext !== state.context) {
          state.context = nextContext;
          state.lastMarketRefreshAt = Date.now();
          invalidateAdviceCache();
          render();
        }
      });
    }
  }

  function rememberDate(date) {
    try {
      const url = new URL(location.href);
      if (url.searchParams.get("meeting") !== date) {
        url.searchParams.set("meeting", date);
        history.replaceState(null, "", url.href);
      }
    } catch (_) {}
  }

  function renderLoading(message) {
    if (!main) return;
    poolPanelHandle?.dispose?.();
    poolPanelHandle = null;
    main.innerHTML = `<div class="wb-loading" role="status"><span class="wb-spinner" aria-hidden="true"></span><p>${esc(message)}</p></div>`;
  }

  function silkMarkup(entry, raceNo, context) {
    const enrichment = enrichmentFor(raceNo, runnerNumber(entry));
    if (enrichment?.silk) {
      return `<img src="${esc(enrichment.silk)}" alt="${esc(runnerName(entry))} 綵衣" loading="${context === "pick" ? "eager" : "lazy"}" decoding="async">`;
    }
    return `<span class="wb-silk-missing" aria-label="未有 PDF 綵衣">未匯入<br>PDF 綵衣</span>`;
  }

  function renderV102Diagnostics(raceNo, horseNo) {
    const lines = window.GuayanBettingAdvice?.formatV102Diagnostics?.(state, {
      raceNo, horseNo, confirmation: window.PROSPECTIVE_CONFIRMATION,
    });
    return lines?.length ? `<details class="v102-diagnostics">
      <summary>V10.2 研究診斷 · 唯讀 $0 · 不納入正式計劃</summary>
      ${lines.map(line => `<p>${esc(line)}</p>`).join("")}</details>` : "";
  }

  function renderConfirmationPanel() {
    const conf = window.PROSPECTIVE_CONFIRMATION;
    if (!conf || !conf.cleanProgress) return "";
    const prog = conf.cleanProgress;
    const targets = conf.targets || { meetings: 30, races: 300 };
    const clean = conf.cleanSummary;
    const pending = Array.isArray(conf.pendingLockedMeetings) ? conf.pendingLockedMeetings : [];
    const retro = conf.retroactiveSummary;

    let metricsText = "等待首場乾淨前瞻結算中。";
    if (clean && clean.raceCount > 0) {
      const mkt = clean.marketWinLogLoss != null ? `｜市場 ${Number(clean.marketWinLogLoss).toFixed(4)}` : "";
      const roi = clean.flatWin1Roi != null ? `｜平注 ROI ${(Number(clean.flatWin1Roi) * 100).toFixed(1)}%` : "";
      metricsText = `已結算實績：WIN LL ${Number(clean.winLogLoss).toFixed(4)}${mkt}｜頭馬 ${(Number(clean.top1) * 100).toFixed(1)}%｜前三 ${(Number(clean.top3) * 100).toFixed(1)}%${roi}`;
    } else if (retro && retro.raceCount > 0) {
      metricsText = `回溯對照（${retro.raceCount} 場）：WIN LL ${Number(retro.winLogLoss).toFixed(4)}｜頭馬入三 ${(Number(retro.top3) * 100).toFixed(1)}%（不計入確認門檻）`;
    }
    const pendingText = pending.length
      ? `待結算賽前鎖定：${pending.map((p) => {
        const sTag = Array.isArray(p.shadowLabels) && p.shadowLabels.length ? ` + 影子 ${p.shadowLabels.join("/")}` : "";
        return `${p.meetingId} (${p.raceCount}場${sTag})`;
      }).join("、")}`
      : "";
    const shadowClean = conf.shadowSummary?.clean || {};
    const shadowEntries = Object.entries(shadowClean)
      .filter(([key, s]) => !/^v10_0_|^v10_trial_v2/i.test(key) && !/^V10\.0|^V10-v2/i.test(String(s?.modelShort || "")))
      .map(([, s]) => s);
    const shadowText = shadowEntries.length
      ? `最強影子配對：${shadowEntries.map((s) => `${String(s.modelShort || s.label).replace(/-full$/i, "")} ΔLL ${Number(s.deltaWinLogLoss) >= 0 ? "+" : ""}${Number(s.deltaWinLogLoss).toFixed(4)} (${s.raceCount}場 · Top1 ${(Number(s.top1 || 0) * 100).toFixed(1)}%)`).join("；")}`
      : "";

    return `
      <section class="wb-confirmation-panel" aria-label="前瞻確認進度">
        <div class="wb-confirmation-head">
          <strong>前瞻確認進度（乾淨前瞻帳本）</strong>
          <span class="wb-model-pill">${esc(`${prog.meetings}/${targets.meetings} 賽日 · ${prog.races}/${targets.races} 場`)}</span>
        </div>
        <details class="wb-confirmation-details">
          <summary>${esc(pendingText || metricsText)}</summary>
          <p class="wb-confirmation-meta">${esc(metricsText)}</p>
          ${pendingText ? `<p class="wb-confirmation-pending">${esc(pendingText)}</p>` : ""}
          ${shadowText ? `<p class="wb-confirmation-meta">${esc(shadowText)}</p>` : ""}
        </details>
      </section>`;
  }

  function racePicksText(race, compact) {
    const live = state.sourceKind === 'packaged' ? state.liveAdjust?.races?.[race.no] : null;
    return modelForRace(race).picks.slice(0, 3).map(entry => {
      const no = runnerNumber(entry);
      const withdrawn = live?.scratchedHorseNos?.some(n => (Number(n) === no))
        || [entry, live?.runners?.[no], live?.probabilities?.[no]].some(row =>
          row?.scratched === true || row?.withdrawn === true
          || /^(scratched|withdrawn|scr|wd)$/i.test(row?.entryStatus ?? row?.status));
      const name = compact ? '' : ` ${String(runnerName(entry)).replace(/\s+/g, ' ').trim()}`;
      return `${no}${name}${withdrawn ? '（退出）' : ''}`;
    }).join('、') || '暫無資料';
  }

  function formatMeetingPicks() {
    const { date, meeting } = state;
    const meetingDate = meeting?.source?.meetingDate || (state.sourceKind === "imported" && state.racebook?.meetingDate);
    if (!meeting?.races?.length || meetingDate !== date) return "";
    const lines = [`${date} ${String(venueName(meeting)).replace(/\s+/g, ' ').trim()}`];
    for (const race of meeting.races) {
      if (shareSelection && !shareSelection.has(String(race.no))) {
        continue;
      }
      lines.push(`R${race.no}：${racePicksText(race, numbersOnly)}`);
    }
    return lines.length > 1 ? lines.join('\n') : '';
  }

  /* Lucide v0.468.0 (ISC), embedded for offline racebooks.
   * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of
   * Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
   * Permission to use, copy, modify, and/or distribute this software for any
   * purpose with or without fee is hereby granted, provided that the above
   * copyright notice and this permission notice appear in all copies.
   * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
   * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
   * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
   * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
   * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
   * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
   * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
   */
  const pickIcons = {
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" x2="12" y1="2" y2="15"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  };

  function pickIcon(name) {
    return `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${pickIcons[name]}</svg>`;
  }

  function shareSummary(count) {
    return `已選 ${count}／${state.meeting.races.length} 場 · ${numbersOnly ? '只顯示馬號' : '馬號＋馬名'}`;
  }

  function renderPicksShare() {
    const text = formatMeetingPicks();
    const { races } = state.meeting;
    const count = shareSelection?.size ?? races.length;
    if (!text && count) {
      return '';
    }
    const disabled = text ? '' : ' disabled';
    return `
      <details class="wb-share-settings">
        <summary>選場及格式 <span id="wb-share-count" role="status">${shareSummary(count)}</span></summary>
        <fieldset>
          <legend>分享場次</legend>
          <div class="wb-share-options">
            <button type="button" class="wb-button" data-wb-action="all-picks">全選</button>
            <button type="button" class="wb-button" data-wb-action="clear-picks">清除</button>
            ${races.map(r => `<label><input type="checkbox" name="share-race" value="${esc(r.no)}"${!shareSelection || shareSelection.has(String(r.no)) ? ' checked' : ''}>R${esc(r.no)}</label>`).join('')}
          </div>
        </fieldset>
        <fieldset>
          <legend>文字格式</legend>
          <div class="wb-share-options">
            <label><input type="radio" name="share-format" value="names"${numbersOnly ? '' : ' checked'}>馬號＋馬名</label>
            <label><input type="radio" name="share-format" value="numbers"${numbersOnly ? ' checked' : ''}>只顯示馬號</label>
          </div>
        </fieldset>
      </details>
      <div class="wb-share-actions">
        <button type="button" class="wb-button wb-button-primary" data-wb-action="copy-picks"${disabled}>${pickIcon('copy')}<b>${count === races.length ? '複製全日三駒' : '複製所選場次'}</b></button>
        <button type="button" class="wb-button" data-wb-action="share-picks"${disabled}>${pickIcon('share')}分享</button>
        <button type="button" class="wb-button" data-wb-action="preview-picks" aria-controls="wb-picks-text" aria-expanded="false">${pickIcon('eye')}<b>預覽純文字</b></button>
      </div>
      <textarea id="wb-picks-text" aria-label="所選場次三駒純文字" placeholder="尚未選擇場次" rows="${Math.max(2, count + 1)}" readonly hidden>${esc(text)}</textarea>
      <button type="button" class="wb-button" data-wb-action="select-picks-text" hidden${disabled}>全選文字</button>`;
  }

  function updateShareSelection(all) {
    const boxes = main.querySelectorAll('input[name="share-race"]');
    shareSelection = new Set();
    for (const box of boxes) {
      if (typeof all === 'boolean') {
        box.checked = all;
      }
      if (box.checked) {
        shareSelection.add(box.value);
      }
    }
    const count = shareSelection.size;
    const field = document.getElementById('wb-picks-text');
    field.value = formatMeetingPicks();
    field.rows = Math.max(2, count + 1);
    document.getElementById('wb-share-count').textContent = shareSummary(count);
    main.querySelector('[data-wb-action="copy-picks"] b').textContent = count === boxes.length ? '複製全日三駒' : '複製所選場次';
    for (const action of ['copy-picks', 'share-picks', 'select-picks-text']) {
      main.querySelector(`[data-wb-action="${action}"]`).disabled = !field.value;
    }
  }

  function showPicksPreview(field, open) {
    field.hidden = !open;
    const toggle = main.querySelector('[data-wb-action="preview-picks"]');
    toggle.setAttribute("aria-expanded", String(open));
    toggle.querySelector('b').textContent = open ? '收起純文字' : '預覽純文字';
    main.querySelector('[data-wb-action="select-picks-text"]').hidden = !open;
  }

  async function sharePicks(field) {
    const text = field.value;
    try {
      if (typeof window.navigator?.share === 'function') {
        await window.navigator.share({text});
        return;
      }
    } catch (error) {
      if (error?.name === 'AbortError') {
        return;
      }
    }
    if (!field.isConnected || field.value !== text) {
      return;
    }
    showPicksPreview(field, true);
    notify('未能開啟分享，請複製文字');
  }

  async function copyPlainText(text, successMessage, preview = null) {
    const clipboard = window.navigator?.clipboard;
    try {
      await clipboard.writeText(text);
    } catch {
      if (!preview) return notify(clipboard?.writeText ? "無法寫入剪貼簿" : "此瀏覽器不支援自動複製");
      if (!preview.isConnected || preview.value !== text) {
        return;
      }
      showPicksPreview(preview, true);
      preview.focus();
      preview.select();
      return notify("無法自動複製，請手動複製已選取的文字");
    }
    if (!preview || (preview.isConnected && preview.value === text)) {
      notify(successMessage);
    }
  }

  function renderRaceIndex(races) {
    return `<details class="wb-race-index">
      <summary>場次索引 · ${races.length} 場</summary>
      ${races.map(race => `<button type="button" data-wb-action="jump-race" data-race="${esc(race.no)}">
        <b>R${esc(race.no)}</b><time>${esc(raceTime(race) || '待定')}</time>
        <span>${esc(racePicksText(race, false))}</span>${pickIcon('down')}
      </button>`).join('')}
    </details>`;
  }

  function renderModelOverviewPanel() {
    const mv = window.GuayanModelView;
    if (!mv?.buildMeetingOverview || !state.meeting?.races?.length) return "";
    if (!state.v9 && !state.v10Shadow && !window.V991_PROSPECTIVE_REGISTRY?.[state.date]) return "";
    const ov = mv.buildMeetingOverview({
      meetingDate: state.date,
      meeting: state.meeting,
      v9: state.v9,
      v10Shadow: state.v10Shadow,
      v991: window.V991_PROSPECTIVE_REGISTRY?.[state.date] || null,
      liveAdjust: state.liveAdjust,
      officialGear: state.officialGear,
    });
    if (!ov.races.length) return "";
    const filter = state.overviewFilter || "all";
    const visible = ov.races.filter((r) => {
      if (filter === "dual_agree") return r.isDualAgree;
      if (filter === "dual_div") return r.isDualDivergent;
      return true;
    });
    const ag = ov.agreement;
    const summaryPills = [
      ag.dual.eligible ? `雙核一致 ${ag.dual.agree}/${ag.dual.eligible}` : null,
      ag.dual.eligible ? `雙核分歧 ${Math.max(0, ag.dual.eligible - ag.dual.agree)}/${ag.dual.eligible}` : null,
    ].filter(Boolean);
    const filterDefs = [
      ["all", `全部 (${ov.races.length})`],
      ["dual_agree", `雙核一致 (${ag.dual.agree})`],
      ["dual_div", `雙核分歧 (${Math.max(0, ag.dual.eligible - ag.dual.agree)})`],
    ];
    const v10Short = mv.resolveModelShort(state.v10Shadow, "V10.1");
    const v9Short = mv.resolveModelShort(state.v9, "V9.0");
    const hasDual = Boolean(state.v9 || state.v10Shadow);
    const v991Rows = visible.filter((r) => r.v991Pick1);
    return `<section class="wb-model-overview" aria-label="全日雙核首選概覽">
      <div class="wb-model-overview-head">
        <div>
          <strong>全日雙核首選概覽（${esc(v10Short)} × ${esc(v9Short)}）</strong>
          <small class="wb-model-overview-note">拉高 ${esc(v10Short)}（最強影子）視覺焦點並對照 ${esc(v9Short)}（正式主力）；一致度非命中率，缺模型場次不計入分母。</small>
        </div>
        <div class="wb-model-overview-stats">
          ${summaryPills.map((txt) => `<span class="wb-model-pill">${esc(txt)}</span>`).join("")}
        </div>
      </div>
      <div class="wb-filter-chips" role="group" aria-label="篩選場次一致狀態">
        ${filterDefs.map(([key, label]) => `<button type="button" class="wb-filter-chip${filter === key ? " is-active" : ""}" data-wb-action="overview-filter" data-filter="${key}" aria-pressed="${filter === key}">${esc(label)}</button>`).join("")}
      </div>
      <div class="wb-table-wrap wb-overview-table-wrap" role="region" aria-label="全日雙核首選比較表" tabindex="0">
        <table class="wb-table wb-overview-table">
          <thead><tr>
            <th scope="col">場次</th>
            <th scope="col" class="wb-v10-th">${esc(v10Short)} 首選（最強影子）</th>
            <th scope="col">${esc(v9Short)} 首選（正式主力）</th>
            <th scope="col">雙核狀態</th>
          </tr></thead>
          <tbody>
            ${visible.length ? visible.map((r) => {
              const v10Txt = r.v10Top1 ? `#${r.v10Top1.no} ${r.v10Top1.name} (${formatPercent(r.v10Top1.pWin)})` : "未提供";
              const v9Txt = r.v9Top1 ? `#${r.v9Top1.no} ${r.v9Top1.name} (${formatPercent(r.v9Top1.pWin)})` : "未提供";
              const badge = r.isDualAgree
                ? '<span class="wb-ov-badge is-agree">雙核一致</span>'
                : r.isDualDivergent
                  ? '<span class="wb-ov-badge is-div">雙核分歧</span>'
                  : '<span class="wb-ov-badge is-partial">單模型</span>';
              return `<tr>
                <th scope="row"><button type="button" class="wb-table-link" data-wb-action="open-race" data-race="${r.raceNo}">第 ${r.raceNo} 場</button></th>
                <td class="wb-v10-cell" data-label="${esc(v10Short)} 首選"><strong>${esc(v10Txt)}</strong></td>
                <td data-label="${esc(v9Short)} 首選">${esc(v9Txt)}</td>
                <td data-label="雙核狀態">${badge}</td>
              </tr>`;
            }).join("") : `<tr><td colspan="4">此篩選條件下沒有符合的場次。</td></tr>`}
          </tbody>
        </table>
      </div>
      ${v991Rows.length ? `<details class="wb-v991-fold"${hasDual ? "" : " open"}><summary>展開 V9.9.1 三駒輔助首選對照（折疊 · ${v991Rows.length} 場）</summary>
        <div class="wb-table-wrap wb-overview-table-wrap" style="margin-top:8px"><table class="wb-table"><thead><tr><th scope="col">場次</th><th scope="col">V9.9.1 三駒首選</th></tr></thead><tbody>
          ${v991Rows.map((r) => {
            const v991Txt = `#${r.v991Pick1.no} ${r.v991Pick1.name} (${formatPercent(r.v991Pick1.pTop3)})${r.v991Pick1.differsFromHighest ? ` · 最高入三 #${r.v991Pick1.highestNo} ${r.v991Pick1.highestName} (${formatPercent(r.v991Pick1.highestPTop3)})` : ""}`;
            return `<tr><th scope="row"><button type="button" class="wb-table-link" data-wb-action="open-race" data-race="${r.raceNo}">第 ${r.raceNo} 場</button></th><td data-label="V9.9.1 三駒首選">${esc(v991Txt)}</td></tr>`;
          }).join("")}
        </tbody></table></div>
      </details>` : ""}
    </section>`;
  }

  /* ── 個人心水星標與賽日筆記（localStorage，純本機輔助，不影響正式注碼） ── */
  function shortlistStorageKey(date) {
    return `guayan-shortlist-v1:${date || ""}`;
  }

  function shortlistKey(raceNo, horseNo) {
    return `${Number(raceNo)}-${Number(horseNo)}`;
  }

  function ensureShortlistLoaded() {
    if (!state.date || state.shortlistLoadedDate === state.date) return;
    state.shortlistLoadedDate = state.date;
    state.shortlist = {};
    try {
      const raw = localStorage.getItem(shortlistStorageKey(state.date));
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed)) {
          if (!/^\d+-\d+$/.test(k) || !v || typeof v !== "object") continue;
          const starred = Boolean(v.starred);
          const note = typeof v.note === "string" ? v.note.slice(0, 300) : "";
          if (starred || note.trim()) {
            state.shortlist[k] = { starred, note, updatedAt: Number(v.updatedAt) || Date.now() };
          }
        }
      }
    } catch (_) {}
  }

  function saveShortlist() {
    if (!state.date) return;
    try {
      const clean = {};
      for (const [k, v] of Object.entries(state.shortlist || {})) {
        if (v && (v.starred || String(v.note || "").trim())) clean[k] = v;
      }
      if (Object.keys(clean).length) {
        localStorage.setItem(shortlistStorageKey(state.date), JSON.stringify(clean));
      } else {
        localStorage.removeItem(shortlistStorageKey(state.date));
      }
    } catch (_) {}
  }

  function isRunnerStarred(raceNo, horseNo) {
    ensureShortlistLoaded();
    return Boolean(state.shortlist?.[shortlistKey(raceNo, horseNo)]?.starred);
  }

  function runnerNoteFor(raceNo, horseNo) {
    ensureShortlistLoaded();
    return String(state.shortlist?.[shortlistKey(raceNo, horseNo)]?.note || "");
  }

  function starredRunnerCount() {
    ensureShortlistLoaded();
    return Object.values(state.shortlist || {}).filter((item) => item?.starred).length;
  }

  function toggleRunnerStar(raceNo, horseNo) {
    ensureShortlistLoaded();
    const key = shortlistKey(raceNo, horseNo);
    const prev = state.shortlist[key] || { starred: false, note: "" };
    const nextStarred = !prev.starred;
    if (nextStarred || String(prev.note || "").trim()) {
      state.shortlist[key] = { ...prev, starred: nextStarred, updatedAt: Date.now() };
    } else {
      delete state.shortlist[key];
    }
    saveShortlist();
    return nextStarred;
  }

  function setRunnerNote(raceNo, horseNo, rawText) {
    ensureShortlistLoaded();
    const key = shortlistKey(raceNo, horseNo);
    const note = String(rawText ?? "").slice(0, 300);
    const prev = state.shortlist[key] || { starred: false, note: "" };
    if (prev.starred || note.trim()) {
      state.shortlist[key] = { ...prev, note, updatedAt: Date.now() };
    } else {
      delete state.shortlist[key];
    }
    saveShortlist();
    return note;
  }

  function formatShortlistText({ includeAdvice = false } = {}) {
    ensureShortlistLoaded();
    const meeting = state.meeting;
    if (!meeting?.races?.length) return "";
    const lines = [`★ ${state.date} ${venueName(meeting)} · 個人心水筆記`];
    let count = 0;
    for (const race of meeting.races) {
      const items = [];
      for (const entry of (race.entries || [])) {
        const no = runnerNumber(entry);
        const rec = state.shortlist[shortlistKey(race.no, no)];
        if (!rec || (!rec.starred && !String(rec.note || "").trim())) continue;
        count += 1;
        const v10 = v10For(race.no, no);
        const v9 = v9For(race.no, no);
        const probs = [];
        if (v10) probs.push(`${v10Label()} ${formatPercent(v10.pWin)}`);
        if (v9) probs.push(`V9.0 ${formatPercent(v9.pWin)}`);
        const noteTxt = String(rec.note || "").trim();
        items.push(`  ${rec.starred ? "★" : "✎"} #${no} ${runnerName(entry)}${probs.length ? `（${probs.join(" / ")}）` : ""}${noteTxt ? ` — ${noteTxt}` : ""}`);
      }
      if (items.length) {
        lines.push(`R${race.no} ${raceTime(race) || ""}`.trim());
        lines.push(...items);
      }
    }
    if (!count) return "";
    if (includeAdvice) {
      const plan = computeBettingAdvice();
      const slip = plan && window.GuayanBettingAdvice?.formatAdviceSlipText
        ? window.GuayanBettingAdvice.formatAdviceSlipText(plan)
        : "";
      if (slip) lines.push("", "──────────", slip);
    }
    return lines.join("\n");
  }

  function starButtonHtml(raceNo, horseNo, { floating = false, label = false } = {}) {
    const starred = isRunnerStarred(raceNo, horseNo);
    const key = shortlistKey(raceNo, horseNo);
    return `<button type="button" class="wb-star-btn${floating ? " is-floating" : ""}" data-wb-action="toggle-star" data-wb-star="${key}" data-race="${raceNo}" data-no="${horseNo}" aria-pressed="${starred}" aria-label="${starred ? "取消心水星標" : "加入個人心水"}">${starred ? "★" : "☆"}${label ? `<span>${starred ? "已加心水" : "加心水"}</span>` : ""}</button>`;
  }

  function personLinkHtml(role, name) {
    const clean = String(name || "").trim();
    if (!clean || clean === "—" || clean === "未提供") return esc(clean || "—");
    return `<button type="button" class="wb-person-link" data-wb-action="open-person" data-role="${esc(role)}" data-name="${esc(clean)}" title="查看${role === "jockey" ? "騎師" : "練馬師"}今日全部出賽">${esc(clean)}</button>`;
  }

  /* ── 賽日節奏與固定指揮條（R1–R11 狀態燈、下一場倒數、快捷鍵） ── */
  function raceEventTimestampMs(race) {
    if (!race || !state.date) return null;
    const raw = String(race.eventAt || "").trim();
    if (raw) {
      const ms = Date.parse(raw);
      if (Number.isFinite(ms)) return ms;
    }
    const time = String(raceTime(race) || "").trim();
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
    if (!m) return null;
    const ms = Date.parse(`${state.date}T${m[1].padStart(2, "0")}:${m[2]}:${m[3] || "00"}+08:00`);
    return Number.isFinite(ms) ? ms : null;
  }

  function formatCountdownLabel(eventMs, nowMs) {
    if (!Number.isFinite(eventMs)) return "";
    const diffMin = Math.round((eventMs - nowMs) / 60000);
    if (diffMin <= -15) return "待賽果";
    if (diffMin <= 0) return "即將開跑";
    if (diffMin < 60) return `${diffMin} 分鐘後`;
    const hrs = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    return mins ? `${hrs} 小時 ${mins} 分` : `${hrs} 小時後`;
  }

  function computeMeetingSchedule(advicePlan = null, nowMs = Date.now()) {
    const races = state.meeting?.races || [];
    const items = [];
    let finishedCount = 0;
    let nextRace = null;
    for (const race of races) {
      const no = Number(race.no);
      const post = postraceForRace(no);
      const finished = Boolean(post && post.top3.length);
      if (finished) finishedCount += 1;
      const eventMs = raceEventTimestampMs(race);
      const raceBets = advicePlan?.items
        ? advicePlan.items.filter((x) => Number(x.raceNo) === no && x.enabled && x.stakeHkd > 0)
        : [];
      const betStake = raceBets.reduce((s, x) => s + x.stakeHkd, 0);
      const v9Top1 = top1HorseNoFromRegistry(state.v9, no);
      const v10Top1 = top1HorseNoFromRegistry(state.v10Shadow, no);
      const isDivergent = v9Top1 != null && v10Top1 != null && v9Top1 !== v10Top1;
      const entry = {
        raceNo: no,
        timeStr: raceTime(race) || "",
        eventMs,
        finished,
        hasBet: raceBets.length > 0,
        betCount: raceBets.length,
        betStake,
        isDivergent,
        status: finished ? "finished" : "upcoming",
      };
      if (!finished && !nextRace) {
        nextRace = entry;
      }
      items.push(entry);
    }
    if (nextRace) nextRace.status = "next";
    const isToday = state.date === todayHkDate();
    const countdownText = nextRace
      ? (isToday && Number.isFinite(nextRace.eventMs) ? formatCountdownLabel(nextRace.eventMs, nowMs) : (nextRace.timeStr || ""))
      : "全日完賽";
    return {
      items,
      totalCount: items.length,
      finishedCount,
      nextRaceNo: nextRace ? nextRace.raceNo : null,
      nextEventMs: nextRace ? nextRace.eventMs : null,
      nextCountdownText: countdownText,
      allFinished: items.length > 0 && finishedCount === items.length,
    };
  }

  function renderRaceRail(advicePlan = null) {
    if (!raceRail) return;
    if (!state.meeting?.races?.length) {
      raceRail.hidden = true;
      return;
    }
    const sched = computeMeetingSchedule(advicePlan);
    const activeRaceNo = (state.view === "race" || state.view === "compare") ? Number(state.raceNo) : null;
    const pillsHtml = sched.items.map((item) => {
      const isActive = activeRaceNo === item.raceNo;
      const dotCls = item.hasBet ? "is-bet" : (item.status === "next" ? "is-next" : (item.finished ? "is-finished" : ""));
      const cls = [
        "wb-rail-pill",
        isActive ? "is-active" : "",
        item.finished ? "is-finished" : "",
        item.status === "next" ? "is-next" : "",
      ].filter(Boolean).join(" ");
      const titleParts = [`第 ${item.raceNo} 場`, item.timeStr || "待定"];
      if (item.finished) titleParts.push("已完場");
      else if (item.status === "next") titleParts.push("下一場");
      if (item.hasBet) titleParts.push(`正式出擊 HK$${item.betStake}`);
      return `<button type="button" class="${cls}" data-wb-action="open-race" data-race="${item.raceNo}" title="${esc(titleParts.join(" · "))}" aria-current="${isActive ? "true" : "false"}">
        <span class="wb-rail-dot ${dotCls}" aria-hidden="true"></span>
        <span>R${item.raceNo}</span>${item.finished ? '<span aria-hidden="true">✓</span>' : ""}
      </button>`;
    }).join("");

    const nextBtnHtml = sched.nextRaceNo
      ? `<button type="button" class="wb-rail-next-btn" data-wb-action="jump-next-race" title="快捷鍵 n：跳至下一場">
          <span>下一場 R${sched.nextRaceNo}</span>
          ${sched.nextCountdownText ? `<span class="wb-rail-countdown" data-wb-countdown>${esc(sched.nextCountdownText)}</span>` : ""}
        </button>`
      : `<span class="wb-rail-next-btn" role="status">全日 ${sched.finishedCount}/${sched.totalCount} 完賽</span>`;

    const refreshLabel = state.lastMarketRefreshAt
      ? formatSnapshotHkTime(new Date(state.lastMarketRefreshAt).toISOString())
      : (state.hasMarketLatest ? "輕量盤" : "更新");

    raceRail.hidden = false;
    raceRail.innerHTML = `<div class="wb-race-rail-inner">
      <div class="wb-rail-pills" role="list">${pillsHtml}</div>
      <div class="wb-rail-meta">
        ${nextBtnHtml}
        ${state.sourceKind === "packaged" && state.context ? `<button type="button" class="wb-rail-refresh-btn" data-wb-action="manual-refresh" title="立即重新拉取最新賠率與臨場異動">↻ <span>${esc(refreshLabel)}</span></button>` : ""}
      </div>
    </div>`;

    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    if (sched.nextRaceNo && state.date === todayHkDate() && typeof setInterval === "function") {
      countdownTimer = setInterval(() => {
        if (document.visibilityState === "hidden") return;
        const node = raceRail?.querySelector?.("[data-wb-countdown]");
        if (!node || !Number.isFinite(sched.nextEventMs)) return;
        node.textContent = formatCountdownLabel(sched.nextEventMs, Date.now());
      }, 30000);
    }
  }

  function jumpToNextRace() {
    const plan = computeBettingAdvice();
    const sched = computeMeetingSchedule(plan);
    const targetNo = sched.nextRaceNo || state.meeting?.races?.[0]?.no;
    if (!targetNo) return;
    state.view = "race";
    state.raceNo = Number(targetNo);
    state.compare = [];
    setHash(`#race/${state.raceNo}`);
    render();
    main?.focus?.({ preventScroll: true });
  }

  function stepRace(delta) {
    const races = state.meeting?.races || [];
    if (!races.length) return;
    const idx = races.findIndex((r) => Number(r.no) === Number(state.raceNo));
    const nextIdx = idx < 0 ? 0 : (idx + delta + races.length) % races.length;
    state.view = "race";
    state.raceNo = Number(races[nextIdx].no);
    state.compare = [];
    setHash(`#race/${state.raceNo}`);
    render();
    main?.focus?.({ preventScroll: true });
  }

  function orderedEntriesForRace(race) {
    const entries = [...(race?.entries || [])];
    if (state.sort === "number") entries.sort((a, b) => runnerNumber(a) - runnerNumber(b));
    else entries.sort((a, b) => {
      const rankA = modelForRunner(race, a).rank || 999;
      const rankB = modelForRunner(race, b).rank || 999;
      return rankA - rankB || runnerNumber(a) - runnerNumber(b);
    });
    return entries;
  }

  function stepRunnerInDialog(delta) {
    const race = raceByNo(state.raceNo);
    if (!race) return;
    const entries = orderedEntriesForRace(race);
    if (!entries.length) return;
    const idx = entries.findIndex((e) => runnerNumber(e) === Number(state.runnerNo));
    const nextIdx = idx < 0 ? 0 : (idx + delta + entries.length) % entries.length;
    state.runnerNo = runnerNumber(entries[nextIdx]);
    renderRunnerDialog();
  }

  /* ── 全日即時搜尋與騎師／練馬師全日出賽卡 ── */
  function buildMeetingSearchIndex(meeting) {
    if (!meeting?.races?.length) return { runners: [], jockeys: new Map(), trainers: new Map() };
    const cached = searchIndexCache.get(meeting);
    if (cached) return cached;
    const runners = [];
    const jockeys = new Map();
    const trainers = new Map();
    for (const race of meeting.races) {
      const rno = Number(race.no);
      for (const entry of (race.entries || [])) {
        const no = runnerNumber(entry);
        const name = String(runnerName(entry) || "");
        const code = String(runnerValue(entry, "code") || "");
        const jockey = String(runnerValue(entry, "jockey") || "").trim();
        const trainer = String(runnerValue(entry, "trainer") || "").trim();
        const owner = ownerOfRunner(rno, entry);
        const haystack = `${rno} R${rno} ${no} ${name} ${code} ${jockey} ${trainer} ${owner}`.toLocaleLowerCase();
        const row = { raceNo: rno, horseNo: no, name, code, jockey, trainer, owner, race, entry, haystack };
        runners.push(row);
        if (jockey && jockey !== "—") {
          if (!jockeys.has(jockey)) jockeys.set(jockey, []);
          jockeys.get(jockey).push(row);
        }
        if (trainer && trainer !== "—") {
          if (!trainers.has(trainer)) trainers.set(trainer, []);
          trainers.get(trainer).push(row);
        }
      }
    }
    const index = { runners, jockeys, trainers };
    searchIndexCache.set(meeting, index);
    return index;
  }

  function searchMeeting(rawQuery) {
    const index = buildMeetingSearchIndex(state.meeting);
    const q = String(rawQuery || "").trim().toLocaleLowerCase();
    if (!q) {
      const topJockeys = [...index.jockeys.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 6)
        .map(([name, rides]) => ({ role: "jockey", name, count: rides.length }));
      const topTrainers = [...index.trainers.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 6)
        .map(([name, rides]) => ({ role: "trainer", name, count: rides.length }));
      return { query: "", runners: [], people: [...topJockeys, ...topTrainers] };
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    const matches = (text) => tokens.every((tok) => text.includes(tok));
    const runners = index.runners.filter((r) => matches(r.haystack)).slice(0, 24);
    const people = [];
    for (const [name, rides] of index.jockeys.entries()) {
      if (matches(name.toLocaleLowerCase())) people.push({ role: "jockey", name, count: rides.length });
    }
    for (const [name, rides] of index.trainers.entries()) {
      if (matches(name.toLocaleLowerCase())) people.push({ role: "trainer", name, count: rides.length });
    }
    people.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-HK"));
    return { query: q, runners, people: people.slice(0, 12) };
  }

  function personMeetingSummary(role, personName, advicePlan = null) {
    const index = buildMeetingSearchIndex(state.meeting);
    const map = role === "trainer" ? index.trainers : index.jockeys;
    const rawRides = map.get(String(personName || "").trim()) || [];
    let dualTop1Count = 0;
    let betCount = 0;
    let top3HitCount = 0;
    let winHitCount = 0;
    const rides = rawRides.map((r) => {
      const v10 = v10For(r.raceNo, r.horseNo);
      const v9 = v9For(r.raceNo, r.horseNo);
      const v10Top1 = top1HorseNoFromRegistry(state.v10Shadow, r.raceNo) === r.horseNo;
      const v9Top1 = top1HorseNoFromRegistry(state.v9, r.raceNo) === r.horseNo;
      if (v10Top1 || v9Top1) dualTop1Count += 1;
      const mkt = marketWinMapForRace(r.raceNo, advicePlan)?.get(r.horseNo) || null;
      const betItems = advicePlan?.items
        ? advicePlan.items.filter((it) => Number(it.raceNo) === r.raceNo && (it.horses || []).includes(r.horseNo) && it.enabled && it.stakeHkd > 0)
        : [];
      if (betItems.length) betCount += 1;
      const post = postraceForRace(r.raceNo);
      const pos = post?.posByNo?.get(r.horseNo) || null;
      if (pos === 1) winHitCount += 1;
      if (pos && pos <= 3) top3HitCount += 1;
      return {
        ...r,
        timeStr: raceTime(r.race) || "",
        distance: raceDistance(r.race),
        draw: runnerValue(r.entry, "draw"),
        weight: runnerValue(r.entry, "weight"),
        v10PWin: v10?.pWin ?? null,
        v9PWin: v9?.pWin ?? null,
        v10Top1,
        v9Top1,
        odds: mkt?.odds ?? null,
        betItems,
        pos,
        starred: isRunnerStarred(r.raceNo, r.horseNo),
      };
    });
    return {
      role,
      roleLabel: role === "trainer" ? "練馬師" : "騎師",
      name: personName,
      rides,
      totalRides: rides.length,
      dualTop1Count,
      betCount,
      winHitCount,
      top3HitCount,
    };
  }

  function renderSearchResultsHtml(query) {
    const res = searchMeeting(query);
    const plan = computeBettingAdvice();
    const parts = [];
    if (res.people.length) {
      parts.push(`<h3 class="wb-search-group-title">${res.query ? "騎師／練馬師" : "今日出賽最多騎練（點擊看全日座騎）"}</h3>
        <div class="wb-search-list">${res.people.map((p) => `
          <button type="button" class="wb-search-row" data-wb-action="open-person" data-role="${esc(p.role)}" data-name="${esc(p.name)}">
            <span class="wb-search-row-main"><strong>${esc(p.name)}</strong><small>${p.role === "jockey" ? "騎師" : "練馬師"} · 查看全日出賽卡</small></span>
            <span class="wb-search-row-meta"><span class="wb-model-pill">${p.count} 匹</span></span>
          </button>`).join("")}</div>`);
    }
    if (res.query) {
      parts.push(`<h3 class="wb-search-group-title">符合馬匹（${res.runners.length}）</h3>`);
      if (!res.runners.length) {
        parts.push(`<p class="wb-panel-note">找不到「${esc(query)}」相關馬匹，請嘗試馬名關鍵字、馬號或騎練姓名。</p>`);
      } else {
        parts.push(`<div class="wb-search-list">${res.runners.map((r) => {
          const v10 = v10For(r.raceNo, r.horseNo);
          const v9 = v9For(r.raceNo, r.horseNo);
          const mkt = marketWinMapForRace(r.raceNo, plan)?.get(r.horseNo);
          const starMark = isRunnerStarred(r.raceNo, r.horseNo) ? "★ " : "";
          return `<button type="button" class="wb-search-row" data-wb-action="open-runner-from-search" data-race="${r.raceNo}" data-no="${r.horseNo}">
            <span class="wb-search-row-main">
              <strong>${starMark}R${r.raceNo} #${r.horseNo} ${esc(r.name)}</strong>
              <small>${esc(r.jockey || "—")} / ${esc(r.trainer || "—")}${r.code ? ` · ${esc(r.code)}` : ""}</small>
            </span>
            <span class="wb-search-row-meta wb-num">
              ${v10 ? `<span style="color:var(--gy-v10-accent)">${esc(v10Label())} ${formatPercent(v10.pWin)}</span>` : ""}
              ${v9 ? `<span>V9 ${formatPercent(v9.pWin)}</span>` : ""}
              ${mkt ? `<span>${mkt.odds.toFixed(1)}x</span>` : ""}
            </span>
          </button>`;
        }).join("")}</div>`);
      }
    }
    return parts.join("");
  }

  function openSearchDialog(initialQuery = "") {
    if (!searchDialog || !state.meeting) return;
    searchDialog.innerHTML = `<div class="wb-modal-sheet">
      <div class="wb-modal-head">
        <h2 id="wb-search-title">全日快速搜尋 · ${esc(shortDate(state.date))}</h2>
        <button class="wb-icon-button" type="button" data-wb-action="close-search" aria-label="關閉搜尋">×</button>
      </div>
      <div class="wb-search-input-wrap">
        <input id="wb-search-input" class="wb-search-input" type="search" value="${esc(initialQuery)}" placeholder="輸入馬名、馬號、騎師、練馬師或馬主…" autocomplete="off" aria-label="搜尋全日賽事">
      </div>
      <div class="wb-modal-body" id="wb-search-results">${renderSearchResultsHtml(initialQuery)}</div>
    </div>`;
    if (!searchDialog.open) {
      lastFocus = document.activeElement;
      searchDialog.showModal();
    }
    const input = document.getElementById("wb-search-input");
    input?.focus();
    input?.select?.();
  }

  function openPersonDialog(role, name) {
    if (!personDialog || !state.meeting) return;
    if (searchDialog?.open) searchDialog.close();
    const plan = computeBettingAdvice();
    const summary = personMeetingSummary(role, name, plan);
    const medals = { 1: "🥇", 2: "🥈", 3: "🥉" };
    personDialog.innerHTML = `<div class="wb-modal-sheet">
      <div class="wb-modal-head">
        <div>
          <p class="wb-eyebrow">${esc(summary.roleLabel)} · 全日出賽卡</p>
          <h2 id="wb-person-title">${esc(summary.name)}（${summary.totalRides} 匹）</h2>
        </div>
        <button class="wb-icon-button" type="button" data-wb-action="close-person" aria-label="關閉">×</button>
      </div>
      <div class="wb-modal-body">
        <div class="wb-person-kpis">
          <div class="wb-person-kpi"><span>今日出賽</span><strong class="wb-num">${summary.totalRides}</strong></div>
          <div class="wb-person-kpi"><span>雙核首選</span><strong class="wb-num">${summary.dualTop1Count}</strong></div>
          <div class="wb-person-kpi"><span>正式出擊</span><strong class="wb-num">${summary.betCount}</strong></div>
          <div class="wb-person-kpi"><span>今日三甲</span><strong class="wb-num">${summary.top3HitCount}${summary.winHitCount ? `（${summary.winHitCount}冠）` : ""}</strong></div>
        </div>
        <div class="wb-search-list">${summary.rides.map((r) => {
          const otherLabel = role === "jockey" ? `練：${r.trainer || "—"}` : `騎：${r.jockey || "—"}`;
          const betTag = r.betItems.length
            ? `<span class="wb-advice-status is-bet">✓ ${esc(r.betItems.map((b) => b.poolLabel).join("/"))}</span>`
            : "";
          const posTag = r.pos ? `<span class="wb-model-pill">${medals[r.pos] || `第${r.pos}`}</span>` : "";
          return `<button type="button" class="wb-search-row" data-wb-action="open-runner-from-person" data-race="${r.raceNo}" data-no="${r.horseNo}">
            <span class="wb-search-row-main">
              <strong>${r.starred ? "★ " : ""}R${r.raceNo} #${r.horseNo} ${esc(r.name)} ${posTag} ${betTag}</strong>
              <small>${esc(r.timeStr)} · ${esc(r.distance || "—")}米 · 檔 ${esc(r.draw ?? "—")} · ${esc(r.weight ?? "—")}磅 · ${esc(otherLabel)}</small>
            </span>
            <span class="wb-search-row-meta wb-num">
              ${finite(r.v10PWin) ? `<span style="color:var(--gy-v10-accent)">${esc(v10Label())} ${formatPercent(r.v10PWin)}${r.v10Top1 ? "★" : ""}</span>` : ""}
              ${finite(r.v9PWin) ? `<span>V9 ${formatPercent(r.v9PWin)}${r.v9Top1 ? "★" : ""}</span>` : ""}
              ${finite(r.odds) ? `<span>${r.odds.toFixed(1)}x</span>` : ""}
            </span>
          </button>`;
        }).join("") || `<p class="wb-panel-note">此賽日未找到相關出賽紀錄。</p>`}</div>
      </div>
    </div>`;
    if (!personDialog.open) {
      lastFocus = document.activeElement;
      personDialog.showModal();
    }
  }

  /* ── 首屏精簡決策條與局部 DOM 更新引擎 ── */
  function renderCommandHero(advicePlan) {
    const sched = computeMeetingSchedule(advicePlan);
    const mv = window.GuayanModelView;
    const ov = mv?.buildMeetingOverview && (state.v9 || state.v10Shadow)
      ? mv.buildMeetingOverview({
        meetingDate: state.date,
        meeting: state.meeting,
        v9: state.v9,
        v10Shadow: state.v10Shadow,
        v991: window.V991_PROSPECTIVE_REGISTRY?.[state.date] || null,
        liveAdjust: state.liveAdjust,
        officialGear: state.officialGear,
      })
      : null;
    const ag = ov?.agreement?.dual;
    const dualTxt = ag?.eligible ? `一致 ${ag.agree}/${ag.eligible} 場` : "待雙核模型";
    const dualSub = ag?.eligible ? `分歧 ${Math.max(0, ag.eligible - ag.agree)} 場 · ${v10Label()} × V9.0` : modelLabel();
    const betTxt = advicePlan ? `${advicePlan.betRaceCount} 場出擊 · ${advicePlan.skipRaceCount} 場觀望` : "待盤口校準";
    const betSub = advicePlan ? `已選 ${advicePlan.activeCount} 注 · 單場限 20%` : "尚未取得足夠報價";
    const stakeTxt = advicePlan ? `HK$${advicePlan.totalStakedHkd} / 預算 $${advicePlan.budget}` : "—";
    const stakeSub = advicePlan
      ? `保留現金 HK$${advicePlan.unspentReserveHkd ?? Math.max(0, advicePlan.budget - advicePlan.totalStakedHkd)}`
      : "cal-v2.1 穩健 ~3x";
    const schedTxt = sched.nextRaceNo ? `下一場 R${sched.nextRaceNo} · ${sched.nextCountdownText || "待開跑"}` : `全日 ${sched.finishedCount}/${sched.totalCount} 完賽`;
    const schedSub = `已完賽 ${sched.finishedCount}/${sched.totalCount} 場 · 心水 ${starredRunnerCount()} 匹`;
    return `<section class="wb-command-hero" aria-label="全日決策摘要">
      <div class="wb-command-kpi is-highlight"><span>賽程節奏</span><strong class="wb-kpi-val">${esc(schedTxt)}</strong><small>${esc(schedSub)}</small></div>
      <div class="wb-command-kpi"><span>出擊／觀望</span><strong class="wb-kpi-val">${esc(betTxt)}</strong><small>${esc(betSub)}</small></div>
      <div class="wb-command-kpi"><span>建議投入／保留</span><strong class="wb-kpi-val">${esc(stakeTxt)}</strong><small>${esc(stakeSub)}</small></div>
      <div class="wb-command-kpi"><span>雙核共識度</span><strong class="wb-kpi-val">${esc(dualTxt)}</strong><small>${esc(dualSub)}</small></div>
    </section>`;
  }

  function filteredOverviewRaces(advicePlan) {
    const races = state.meeting?.races || [];
    const filter = state.raceFilter || "all";
    if (filter === "all") return races;
    return races.filter((race) => {
      const no = Number(race.no);
      if (filter === "bet") {
        return Boolean(advicePlan?.items?.some((x) => Number(x.raceNo) === no && x.enabled && x.stakeHkd > 0));
      }
      if (filter === "div") {
        const v9Top1 = top1HorseNoFromRegistry(state.v9, no);
        const v10Top1 = top1HorseNoFromRegistry(state.v10Shadow, no);
        return v9Top1 != null && v10Top1 != null && v9Top1 !== v10Top1;
      }
      if (filter === "starred") {
        return (race.entries || []).some((e) => isRunnerStarred(no, runnerNumber(e)));
      }
      return true;
    });
  }

  function renderRaceFilterBar(advicePlan) {
    const races = state.meeting?.races || [];
    const filter = state.raceFilter || "all";
    const betCount = races.filter((r) => advicePlan?.items?.some((x) => Number(x.raceNo) === Number(r.no) && x.enabled && x.stakeHkd > 0)).length;
    const divCount = races.filter((r) => {
      const a = top1HorseNoFromRegistry(state.v9, r.no);
      const b = top1HorseNoFromRegistry(state.v10Shadow, r.no);
      return a != null && b != null && a !== b;
    }).length;
    const starCount = starredRunnerCount();
    const defs = [
      ["all", `全部 (${races.length})`],
      ["bet", `有正式建議 (${betCount})`],
      ["div", `雙核分歧 (${divCount})`],
      ["starred", `★ 我的心水 (${starCount})`],
    ];
    return `<div class="wb-race-filter-bar">
      <div class="wb-race-filter-group" role="group" aria-label="篩選賽事卡片">
        ${defs.map(([k, label]) => `<button type="button" class="wb-filter-chip${filter === k ? " is-active" : ""}" data-wb-action="race-filter" data-filter="${k}" aria-pressed="${filter === k}">${esc(label)}</button>`).join("")}
      </div>
      <div class="wb-race-filter-group">
        ${starCount ? `<button type="button" class="wb-button wb-button-small" data-wb-action="copy-shortlist">複製心水筆記 (${starCount})</button>` : ""}
        ${starCount && advicePlan ? `<button type="button" class="wb-button wb-button-small" data-wb-action="copy-shortlist-combined">合併模型建議複製</button>` : ""}
      </div>
    </div>`;
  }

  function renderOverviewRaceGridHtml(advicePlan) {
    const visibleRaces = filteredOverviewRaces(advicePlan);
    return `${renderRaceFilterBar(advicePlan)}
      <section class="wb-race-grid" aria-label="${esc(state.date)} 全日賽事">
        ${visibleRaces.length ? visibleRaces.map((race, idx) => renderRaceCard(race, idx, advicePlan)).join("") : `<div class="wb-empty"><p>目前篩選條件下沒有符合的場次。</p></div>`}
      </section>`;
  }

  function switchOverviewTab(tabKey) {
    const next = ["races", "advice", "models"].includes(tabKey) ? tabKey : "races";
    state.overviewTab = next;
    if (!main?.querySelectorAll) return;
    for (const btn of main.querySelectorAll('[data-wb-action="set-overview-tab"]')) {
      btn.setAttribute("aria-selected", String(btn.dataset.overviewTab === next));
    }
    for (const panel of main.querySelectorAll("[data-wb-overview-panel]")) {
      if (panel.dataset.wbOverviewPanel === next) {
        panel.removeAttribute("hidden");
      } else {
        panel.setAttribute("hidden", "until-found");
      }
    }
  }

  function refreshAdviceInPlace() {
    const advicePlan = computeBettingAdvice();
    const heroSlot = main?.querySelector?.("[data-wb-command-hero-slot]");
    const adviceSlot = main?.querySelector?.("[data-wb-advice-slot]");
    const raceAdviceSlot = main?.querySelector?.("[data-wb-race-advice-slot]");
    const focusSlot = main?.querySelector?.("[data-wb-inline-focus-slot]");
    if (heroSlot) heroSlot.innerHTML = renderCommandHero(advicePlan);
    if (focusSlot) focusSlot.innerHTML = advicePlan ? renderInlineFocusBar(advicePlan) : "";
    if (adviceSlot) adviceSlot.innerHTML = advicePlan ? renderBettingAdvicePanel(advicePlan) : renderObservationRadar(null);
    if (raceAdviceSlot && state.raceNo) raceAdviceSlot.innerHTML = renderRaceAdviceCard(state.raceNo, advicePlan);
    const tabBadge = main?.querySelector?.("[data-wb-advice-tab-badge]");
    if (tabBadge && advicePlan) tabBadge.textContent = `${advicePlan.activeCount} 注`;
    renderRaceRail(advicePlan);
    if (!adviceSlot && !raceAdviceSlot) render();
  }

  function refreshModelOverviewInPlace() {
    const slot = main?.querySelector?.("[data-wb-model-overview-slot]");
    if (slot) slot.innerHTML = renderModelOverviewPanel();
    else render();
  }

  function refreshRaceGridInPlace() {
    const slot = main?.querySelector?.("[data-wb-race-grid-slot]");
    if (!slot) { render(); return; }
    const advicePlan = computeBettingAdvice();
    slot.innerHTML = renderOverviewRaceGridHtml(advicePlan);
    const heroSlot = main?.querySelector?.("[data-wb-command-hero-slot]");
    if (heroSlot) heroSlot.innerHTML = renderCommandHero(advicePlan);
  }

  function updateStarButtonsInPlace(raceNo, horseNo, starred) {
    const key = shortlistKey(raceNo, horseNo);
    const nodes = document.querySelectorAll?.(`[data-wb-star="${key}"]`) || [];
    for (const btn of nodes) {
      btn.setAttribute("aria-pressed", String(starred));
      const span = btn.querySelector?.("span");
      if (span) {
        btn.firstChild.nodeValue = starred ? "★" : "☆";
        span.textContent = starred ? "已加心水" : "加心水";
      } else {
        btn.textContent = starred ? "★" : "☆";
      }
      btn.setAttribute("aria-label", starred ? "取消心水星標" : "加入個人心水");
    }
    if (state.view === "overview") {
      if (state.raceFilter === "starred") {
        refreshRaceGridInPlace();
      } else {
        const heroSlot = main?.querySelector?.("[data-wb-command-hero-slot]");
        if (heroSlot) heroSlot.innerHTML = renderCommandHero(computeBettingAdvice());
        const filterBtn = main?.querySelector?.('[data-wb-action="race-filter"][data-filter="starred"]');
        if (filterBtn) filterBtn.textContent = `★ 我的心水 (${starredRunnerCount()})`;
      }
    } else if (state.view === "race" && state.starredOnly) {
      render();
    }
  }

  function overview() {
    const meeting = state.meeting;
    if (!meeting) return renderFailure(new Error("沒有可顯示的賽日資料。"));
    ensureShortlistLoaded();
    const date = state.date;
    const venue = venueName(meeting);
    const races = meeting.races || [];
    const modelText = modelLabel();
    const hasSilks = Boolean(state.racebook?.runners);
    const weatherText = weatherSummaryText();
    const advicePlan = computeBettingAdvice();
    const activeTab = ["races", "advice", "models"].includes(state.overviewTab) ? state.overviewTab : "races";
    const modelNotice = modelText.startsWith("V9.9.1")
      ? "主視圖聚焦 V10.1（最強影子）× V9.0（正式主力）雙核對照，點開馬匹可查閱綵衣、往績、試閘與原始馬簿。"
      : "此賽日尚未有對應的 V9.9.1 投影，先以現有研究評分排前三；分數不是勝率。";
    const silkNotice = hasSilks
      ? `已載入 ${state.racebook.coverage?.silks || 0} 匹正選馬的原始綵衣。`
      : "此賽日尚未匯入 PDF 排位馬簿，首頁先顯示馬號與馬名；匯入後會自動補上真實綵衣及詳細資料。";

    main.innerHTML = `
      <section class="wb-page-head">
        <div>
          <p class="wb-eyebrow">${esc(venue)} · ${esc(meeting.source?.course || "")}${weatherText ? ` · ${esc(weatherText)}` : ""}</p>
          <h1>${esc(shortDate(date))} · 全日賽事工作台</h1>
          <p class="wb-page-summary">雙核模型置前對照，用頂部 R1–R11 指揮條與快捷鍵 <code>/</code> 搜尋、<code>n</code> 直達下一場。</p>
        </div>
        <div class="wb-head-actions">
          <button class="wb-button" type="button" data-wb-action="open-import">取得／匯入馬簿</button>
          <a class="wb-button wb-button-gold" href="classic.html?meeting=${encodeURIComponent(date)}">進階研究工具</a>
        </div>
      </section>
      <div data-wb-command-hero-slot>${renderCommandHero(advicePlan)}</div>
      <div data-wb-inline-focus-slot>${advicePlan ? renderInlineFocusBar(advicePlan) : ""}</div>
      <div class="wb-overview-tabs" role="tablist" aria-label="工作台焦點分區">
        <button type="button" role="tab" class="wb-overview-tab" id="wb-ov-tab-races" data-wb-action="set-overview-tab" data-overview-tab="races" aria-controls="wb-ov-panel-races" aria-selected="${activeTab === "races"}">
          賽事馬簿 <span class="wb-tab-badge">${races.length} 場</span>
        </button>
        <button type="button" role="tab" class="wb-overview-tab" id="wb-ov-tab-advice" data-wb-action="set-overview-tab" data-overview-tab="advice" aria-controls="wb-ov-panel-advice" aria-selected="${activeTab === "advice"}">
          投注建議 <span class="wb-tab-badge" data-wb-advice-tab-badge>${advicePlan ? `${advicePlan.activeCount} 注` : "待賠率"}</span>
        </button>
        <button type="button" role="tab" class="wb-overview-tab" id="wb-ov-tab-models" data-wb-action="set-overview-tab" data-overview-tab="models" aria-controls="wb-ov-panel-models" aria-selected="${activeTab === "models"}">
          雙核與覆盤 <span class="wb-tab-badge">${esc(v10Label())}×V9.0</span>
        </button>
      </div>
      <div class="wb-overview-panel" id="wb-ov-panel-races" role="tabpanel" aria-labelledby="wb-ov-tab-races" data-wb-overview-panel="races"${activeTab === "races" ? "" : ' hidden="until-found"'}>
        ${hasSilks ? "" : `<div class="wb-notice wb-notice-gold"><span aria-hidden="true">ⓘ</span><span><strong>尚未包含綵衣及分段往績。</strong> 可按「取得／匯入馬簿」加入此賽日的 PDF；現有模型三駒保持不變。</span></div>`}
        <div data-wb-race-grid-slot>${renderOverviewRaceGridHtml(advicePlan)}</div>
      </div>
      <div class="wb-overview-panel" id="wb-ov-panel-advice" role="tabpanel" aria-labelledby="wb-ov-tab-advice" data-wb-overview-panel="advice"${activeTab === "advice" ? "" : ' hidden="until-found"'}>
        <div data-wb-advice-slot>${advicePlan ? renderBettingAdvicePanel(advicePlan) : renderObservationRadar(null)}</div>
        ${renderV102Diagnostics()}
      </div>
      <div class="wb-overview-panel" id="wb-ov-panel-models" role="tabpanel" aria-labelledby="wb-ov-tab-models" data-wb-overview-panel="models"${activeTab === "models" ? "" : ' hidden="until-found"'}>
        <div data-wb-model-overview-slot>${renderModelOverviewPanel()}</div>
        ${renderPostraceScorecard()}
        ${renderConfirmationPanel()}
        <div class="wb-model-banner">
          <div class="wb-model-banner-copy">
            <strong>${esc(modelNotice)}</strong>
            <span>${esc(silkNotice)}</span>
            ${renderPicksShare()}
          </div>
          <span class="wb-model-pill">${esc(modelText)}</span>
        </div>
        ${renderRaceIndex(races)}
      </div>
      ${state.officialGear ? `<p class="wb-panel-note" role="note">官方配備擷取時間：${esc(new Date(state.officialGear.capturedAt).toLocaleString("zh-HK", {timeZone: "Asia/Hong_Kong"}))}（香港時間）。V9 Base／Gear 獨贏率：${pairStatus()}。三駒研究候選獨立顯示。</p>` : ""}
      <div class="wb-section-nav">
        <a class="wb-button" href="classic.html?meeting=${encodeURIComponent(date)}">開啟原有研究、賠率與賽後覆盤</a>
      </div>`;
  }

  function renderRaceCard(race, cardIndex = 0, advicePlan = null) {
    const model = modelForRace(race);
    const picks = model.picks;
    const detailRows = picks.map((entry, index) => {
      const info = modelForRunner(race, entry);
      const metric = info.pTop3 != null
        ? `入前三 ${formatPercent(info.pTop3)}`
        : `研究評分 ${formatScore(info.score)}`;
      return `<div class="wb-detail-pick">
        <strong>${index + 1}. ${esc(runnerName(entry))}</strong>${info.pTop3 != null ? `<b>${esc(formatPercent(info.pTop3))}</b>` : ""}
        <small>${esc(runnerValue(entry, "jockey"))} · ${esc(metric)}</small>
      </div>`;
    }).join("");
    const v9Top1 = top1HorseNoFromRegistry(state.v9, race.no);
    const v10Top1 = top1HorseNoFromRegistry(state.v10Shadow, race.no);
    const v10DivEntry = (v9Top1 != null && v10Top1 != null && v10Top1 !== v9Top1) ? runnerByNo(race, v10Top1) : null;
    const v10DivProb = v10DivEntry ? v10For(race.no, v10Top1) : null;
    const post = postraceForRace(race.no);
    const winMarket = marketWinMapForRace(race.no, advicePlan);
    const qinPairs = computeQuinellaSynergy(race.no, { topK: 3, advicePlan });
    const qinCalShort = advicePlan?.calibration?.shortLabel || window.GuayanBettingAdvice?.CALIBRATION_V2?.shortLabel || "cal-v2.1 穩健 ~3x";
    const qinMaxCap = advicePlan?.calibration?.qinMaxOdds ?? 6.5;
    const qinBoxHtml = qinPairs.length ? `
      <div class="wb-qin-synergy">
        <strong>連贏／位置Q 共振焦點（${esc(qinCalShort)} 收縮 · ${state.v10Shadow ? v10Label() : "V9"} × V9.9.1）</strong>
        <div class="wb-qin-list">${qinPairs.map((q) => {
          const hitTag = q.hitQin ? ` · ✓連贏 $${(q.hitQin * 10).toFixed(0)}` : (q.hitQpl ? ` · ✓位置Q $${(q.hitQpl * 10).toFixed(0)}` : "");
          let syncTag = "";
          if (q.betQin && q.betQpl) syncTag = " · ✓連贏+位置Q";
          else if (q.betQin) syncTag = " · ✓連贏出擊";
          else if (q.betQpl && q.cappedQin) syncTag = ` · ✓位置Q出擊 (Q>${qinMaxCap}x不追高)`;
          else if (q.betQpl) syncTag = " · ✓位置Q出擊";
          else if (q.cappedQin) syncTag = ` · 🎯Q>${qinMaxCap}x不追高`;
          else if (q.watchAny) syncTag = " · 觀察 $0";
          const oddsParts = [];
          if (finite(q.qinOdds)) oddsParts.push(`Q ${q.qinOdds.toFixed(1)}倍`);
          if (q.betQpl && finite(q.qplOdds)) oddsParts.push(`PQ ${q.qplOdds.toFixed(1)}倍`);
          const oddsTxt = oddsParts.length ? ` (${oddsParts.join(" / ")})` : "";
          return `<span class="wb-qin-pill${q.resonant ? " is-resonant" : ""}${q.hitQin || q.hitQpl ? " is-hit" : ""}">#${q.pair[0]}-${q.pair[1]} ${esc(formatPercent(q.pQuinella))}${esc(oddsTxt)}${q.resonant ? " ★共振" : ""}${esc(syncTag)}${esc(hitTag)}</span>`;
        }).join("")}</div>
      </div>` : "";
    let raceAdviceHtml = "";
    if (advicePlan) {
      const rSummary = advicePlan.raceSummaries.find((x) => Number(x.raceNo) === Number(race.no));
      const rBets = advicePlan.items.filter((x) => Number(x.raceNo) === Number(race.no) && x.enabled && x.stakeHkd > 0);
      if (rBets.length) {
        const subTotal = rBets.reduce((s, x) => s + x.stakeHkd, 0);
        raceAdviceHtml = `<div class="wb-advice-race-bar is-bet"><strong>本場建議（HK$${subTotal}）</strong><span>${esc(rBets.map((x) => `[${x.poolLabel}] ${x.selectionText} $${x.stakeHkd}`).join(" · "))}</span></div>`;
      } else if (rSummary) {
        raceAdviceHtml = `<div class="wb-advice-race-bar is-skip"><strong>本場觀望${rSummary.hasFillObservation ? " · 補位觀察 $0" : ""}</strong><span>${esc(rSummary.skipReason || "已取消本場勾選或無達標優勢")}</span></div>`;
      } else {
        raceAdviceHtml = `<div class="wb-advice-race-bar is-skip">資料不齊，不提供正式注碼。</div>`;
      }
    }
    let postStripHtml = "";
    if (post && post.top3.length) {
      const medals = ["🥇", "🥈", "🥉"];
      const top3Txt = post.top3.map((h, i) => {
        const e = runnerByNo(race, h);
        const wDiv = i === 0 && post.divs.WIN[String(h)] ? ` $${(post.divs.WIN[String(h)] * 10).toFixed(1)}` : "";
        return `${medals[i] || ""}#${h} ${runnerName(e)}${wDiv}`;
      }).join(" · ");
      const hitBadges = [];
      if (v9Top1 != null && post.winners.includes(v9Top1)) hitBadges.push("V9中頭馬");
      if (v10Top1 != null && post.winners.includes(v10Top1)) hitBadges.push("V10中頭馬");
      const pickNos = picks.map((e) => runnerNumber(e));
      if (post.top3.length >= 3 && post.top3.every((h) => pickNos.includes(h))) hitBadges.push("V9.9.1全中三甲");
      else if (post.top3.length >= 2 && pickNos.includes(post.top3[0]) && pickNos.includes(post.top3[1])) hitBadges.push("V9.9.1中連贏");
      postStripHtml = `<div class="wb-postrace-strip"><span>${esc(top3Txt)}</span>${hitBadges.length ? `<b class="wb-hit-badge">${esc(hitBadges.join(" · "))}</b>` : ""}</div>`;
    }
    const deferClass = cardIndex >= 3 ? " wb-race-card-deferred" : "";
    const cardNo = esc(race.no);
    return `<article class="wb-race-card${deferClass}" data-race-card="${cardNo}" tabindex="-1" aria-label="第 ${cardNo} 場">
      <div class="wb-race-card-head">
        <span class="wb-race-number">${String(race.no).padStart(2, "0")}</span>
        <div class="wb-race-card-title">
          <h2>${esc(raceTitle(race))}</h2>
          <div class="wb-race-card-meta">
            <span class="wb-time">${esc(raceTime(race))}</span>
            <span>${esc(raceClass(race))}</span>
            <span>${esc(raceDistance(race) || "—")} 米</span>
            <span>${esc(surfaceName(race))}${courseName(state.meeting, race) ? ` ${esc(courseName(state.meeting, race))}` : ""}</span>
            ${v10DivEntry ? `<span class="wb-shadow-badge">${esc(v10Label())} 首選 #${v10Top1} ${esc(runnerName(v10DivEntry))}${v10DivProb ? ` ${formatPercent(v10DivProb.pWin)}` : ""}</span>` : ""}
          </div>
        </div>
      </div>
      <div class="wb-picks">
        ${picks.map((entry, index) => renderPick(race, entry, index, winMarket, cardIndex < 3)).join("")}
      </div>
      ${postStripHtml}
      ${raceAdviceHtml}
      <details class="wb-card-details">
        <summary>展開分數、連贏共振及模型說明</summary>
        <div class="wb-detail-picks">${detailRows}</div>
        ${qinBoxHtml}
        <p class="wb-panel-note">${esc(model.caveat)}</p>
      </details>
      <div class="wb-card-footer">
        <button class="wb-button" type="button" data-wb-action="compare-picks" data-race="${race.no}">比較三駒</button>
        <button class="wb-button wb-button-primary" type="button" data-wb-action="open-race" data-race="${race.no}">查看全場 ${race.entries.length} 匹</button>
      </div>
    </article>`;
  }

  function renderPick(race, entry, index, winMarket, eager = true) {
    const no = runnerNumber(entry);
    const v9 = v9For(race.no, no);
    const v10 = v10For(race.no, no);
    const mkt = winMarket?.get(Number(no));
    const flow = oddsFlowFor(race.no, no);
    const barPct = (p) => Math.max(4, Math.min(100, Math.round((p || 0) * 240)));
    const dualRows = [];
    if (v10) {
      dualRows.push(`<span class="wb-pick-dual-row is-v10"><b>${esc(v10Label())}</b><span class="wb-prob-track"><span class="wb-prob-fill" style="width:${barPct(v10.pWin)}%"></span></span><b class="wb-prob-val">${formatPercent(v10.pWin)}</b></span>`);
    }
    if (v9) {
      dualRows.push(`<span class="wb-pick-dual-row is-v9"><b>V9.0</b><span class="wb-prob-track"><span class="wb-prob-fill" style="width:${barPct(v9.pWin)}%"></span></span><b class="wb-prob-val">${formatPercent(v9.pWin)}</b></span>`);
    }
    const oddsBits = [];
    if (mkt) oddsBits.push(`${mkt.odds.toFixed(1)}倍`);
    if (flow?.signal === "steam") oddsBits.push(`🔥⬇${Math.round(Math.abs(flow.dropPct || 0) * 100)}%`);
    else if (flow?.signal === "drift") oddsBits.push("❄走冷");
    return `<div class="wb-pick-card-wrap">
      ${starButtonHtml(race.no, no, { floating: true })}
      <button class="wb-pick" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}" aria-label="查看 ${runnerName(entry)}">
        <span class="wb-pick-rank" aria-hidden="true">${index + 1}</span>
        <span class="wb-silk-stage">${silkMarkup(entry, race.no, eager ? "pick" : "lazy")}</span>
        <span class="wb-pick-number"><b>${no}</b> 號</span>
        <span class="wb-pick-name">${esc(runnerName(entry))}</span>
        <span class="wb-pick-jockey">${esc(runnerValue(entry, "jockey"))}</span>
        ${dualRows.length || oddsBits.length ? `<span class="wb-pick-dual">${dualRows.join("")}${oddsBits.length ? `<span class="wb-pick-odds-line"><span>${esc(oddsBits.join(" · "))}</span></span>` : ""}</span>` : ""}
      </button>
    </div>`;
  }

  function renderRaceAdviceCard(raceNo, advicePlan) {
    if (!advicePlan) return "";
    const rno = Number(raceNo);
    const rItems = (advicePlan.items || []).filter((x) => Number(x.raceNo) === rno);
    const rWatch = (advicePlan.watchlist || []).filter((x) => Number(x.raceNo) === rno);
    const rSum = (advicePlan.raceSummaries || []).find((x) => Number(x.raceNo) === rno);
    if (!rSum) return `<p class="wb-advice-sub">資料不齊，不提供正式注碼。</p>`;
    const reserveHkd = advicePlan.unspentReserveHkd ?? Math.max(0, (advicePlan.budget || 0) - (advicePlan.totalStakedHkd || 0));
    const hasSettled = Boolean(advicePlan.settlementSummary?.settledCount > 0);

    const cal = advicePlan.calibration || window.GuayanBettingAdvice?.CALIBRATION_V2 || { shortLabel: "cal-v2.1 穩健 ~3x", qinMaxOdds: 6.5 };
    const calShort = cal.shortLabel || "cal-v2.1 穩健 ~3x";

    if (!rItems.length) {
      const watchChips = rWatch.length ? `<div class="wb-race-advice-watch">${rWatch.map((w) => {
        const tag = w.adviceTier === "fill" ? `補位觀察 $0 · ${formatSignedEv(w.ev)}` : w.oddsCapped
          ? `🎯 >${cal.qinMaxOdds ?? 6.5}x 不追高 ${finite(w.odds) ? `${w.odds.toFixed(1)}x` : ""}`
          : (w.driftGuarded ? `❄急冷避險 ${finite(w.odds) ? `${w.odds.toFixed(1)}x` : ""}`
            : (w.pendingQuoteState === "stale" ? `◎共振賠率更新中 ${(w.pModel * 100).toFixed(1)}%`
              : (w.pendingQuoteState === "missing_pair" || w.pendingQuoteState === "unavailable" || w.pendingQuoteState === "updating"
                ? `◎共振賠率暫缺 ${(w.pModel * 100).toFixed(1)}%` : `◎共振尚未取得賠率 ${(w.pModel * 100).toFixed(1)}%`)));
        const cls = w.adviceTier === "fill" ? "is-fill" : w.oddsCapped ? "is-capped" : (w.driftGuarded ? "is-drift" : "is-skip");
        return `<span class="wb-advice-status ${cls}">[${esc(w.poolLabel)}] ${esc(w.selectionText)} · ${esc(tag)}</span>`;
      }).join("")}</div>` : "";
      const previewItems = (advicePlan.snapshotPreview?.items || []).filter((it) => Number(it.raceNo) === rno);
      const previewRaceHtml = previewItems.length ? `<details class="wb-advice-preview is-compact" open>
        <summary>本場最新快照基準預覽（唯讀參考 · 快照 ${esc(formatSnapshotHkTime(advicePlan.snapshotPreview?.raceSnapshotAt?.[rno]))} · 非即時下單價）</summary>
        <div class="wb-advice-preview-list">${previewItems.map((it) => {
          const beTxt = finite(it.odds) && it.odds > 1 ? ` · 打和 ${(100 / it.odds).toFixed(1)}%` : "";
          return `<div class="wb-advice-preview-row">
            <span class="wb-advice-pool is-${it.pool.toLowerCase()}">${esc(it.poolLabel)}</span>
            <span class="wb-advice-preview-main"><strong>${esc(it.selectionText)}</strong><small>${finite(it.odds) ? `${it.odds.toFixed(1)}x` : "—"} · 校準 ${(it.pModel * 100).toFixed(1)}%${beTxt} · 真實 ${formatSignedEv(it.ev)}</small></span>
            <span class="wb-advice-preview-stake">參考 HK$${it.stakeHkd}</span>
          </div>`;
        }).join("")}</div>
      </details>` : "";
      return `<section class="wb-race-advice-card is-skip" aria-label="本場 ${esc(calShort)} 投注建議">
        <div class="wb-race-advice-head">
          <strong>本場 ${esc(calShort)} 建議：觀望／棄場</strong>
          <span>全日投入 HK$${advicePlan.totalStakedHkd} · 保留現金 HK$${reserveHkd}</span>
        </div>
        <p class="wb-race-advice-reason">${esc(rSum?.skipReason || "無達標正 EV 馬，嚴守風控不強行下單。")}</p>
        ${quoteNoticeHtml(rSum?.quoteFreshness?.notice)}
        ${previewRaceHtml}
        ${watchChips}
      </section>`;
    }

    const raceStake = rItems.filter((x) => x.enabled).reduce((s, x) => s + x.stakeHkd, 0);
    const allEnabled = rItems.some((x) => x.enabled);
    const rows = rItems.map((it) => {
      const st = it.settlement || { status: "pending" };
      const stHtml = !hasSettled ? "" : (
        !it.enabled ? '<span class="wb-advice-st is-off">未選</span>'
        : st.status === "won" ? `<span class="wb-advice-st is-won">命中 +$${st.profitHkd.toFixed(1)}</span>`
        : st.status === "lost" ? `<span class="wb-advice-st is-lost">未中 -$${it.stakeHkd}</span>`
        : st.status === "refund" ? '<span class="wb-advice-st is-pending">退賽退款</span>'
        : '<span class="wb-advice-st is-pending">待賽</span>'
      );
      const beTxt = finite(it.odds) && it.odds > 1 ? ` · 打和 ${(100 / it.odds).toFixed(1)}%` : "";
      const tierChip = '<span class="wb-tier-badge is-core">核心正EV</span>';
      return `<label class="wb-advice-item${it.enabled ? "" : " is-disabled"}">
        <input type="checkbox" data-wb-advice-toggle="${esc(it.id)}" ${it.enabled ? "checked" : ""}>
        <span class="wb-advice-pool is-${it.pool.toLowerCase()}">${esc(it.poolLabel)}</span>
        <span class="wb-advice-item-main">
          <strong>${esc(it.selectionText)}</strong> ${tierChip}
          <small>${finite(it.odds) ? `${it.odds.toFixed(1)}x` : "—"} · 校準 ${(it.pModel * 100).toFixed(1)}%${beTxt} · ${finite(it.ev) ? `真實 ${formatSignedEv(it.ev)}` : "—"}</small>
        </span>
        <span class="wb-advice-item-right">
          <b>${it.enabled ? `$${it.stakeHkd}` : "$0"}</b>
          ${it.enabled && it.kellyCapped ? '<small class="wb-kelly-tag">Kelly封頂</small>' : ""}
          ${stHtml}
        </span>
      </label>`;
    }).join("");

    return `<section class="wb-race-advice-card is-bet" aria-label="本場 ${esc(calShort)} 投注建議">
      <div class="wb-race-advice-head">
        <label class="wb-advice-rg-toggle">
          <input type="checkbox" data-wb-advice-race-toggle="${rno}" ${allEnabled ? "checked" : ""}>
          <strong>本場 ${esc(calShort)} 出擊建議（小計 HK$${raceStake}）</strong>
        </label>
        <span>全日投入 HK$${advicePlan.totalStakedHkd} · 保留現金 HK$${reserveHkd}</span>
      </div>
      ${quoteNoticeHtml(rSum?.quoteFreshness?.notice)}
      <div class="wb-advice-rg-list">${rows}</div>
    </section>`;
  }

  function runnerAdviceBadgesHtml(raceNo, horseNo, advicePlan) {
    if (!advicePlan) return "";
    const rno = Number(raceNo);
    const hno = Number(horseNo);
    const corePools = [];
    const fillPools = [];
    for (const it of [...advicePlan.items, ...advicePlan.watchlist.filter(w => w.adviceTier === "fill")]) {
      if (Number(it.raceNo) === rno && (it.horses || []).includes(hno)) {
        const target = it.adviceTier === "fill" ? fillPools : corePools;
        if (!target.includes(it.poolLabel)) target.push(it.poolLabel);
      }
    }
    const isDrift = (advicePlan.watchlist || []).some((w) => Number(w.raceNo) === rno && w.driftGuarded && (w.horses || []).includes(hno));
    const isCapped = (advicePlan.watchlist || []).some((w) => Number(w.raceNo) === rno && w.oddsCapped && (w.horses || []).includes(hno));
    const chips = [];
    if (corePools.length) chips.push(`<span class="wb-advice-status is-bet">✓核心·${esc(corePools.join("/"))}</span>`);
    if (fillPools.length) chips.push(`<span class="wb-advice-status is-fill">補位觀察 $0 · ${esc(fillPools.join("/"))}</span>`);
    if (isDrift) chips.push('<span class="wb-advice-status is-drift">❄急冷避險</span>');
    if (isCapped && !corePools.length && !fillPools.length) chips.push(`<span class="wb-advice-status is-capped">🎯>${advicePlan.calibration?.qinMaxOdds ?? 6.5}x不追高</span>`);
    return chips.length ? `<span class="wb-runner-advice-badges">${chips.join("")}</span>` : "";
  }

  function renderRace(raceNo) {
    const race = raceByNo(raceNo);
    if (!race) {
      renderOverviewWithNotice("找不到所選場次，已返回全日賽事。");
      return;
    }
    ensureShortlistLoaded();
    const races = state.meeting?.races || [];
    const raceIdx = races.findIndex((r) => Number(r.no) === Number(race.no));
    const prevRaceNo = raceIdx > 0 ? races[raceIdx - 1].no : null;
    const nextRaceNo = raceIdx >= 0 && raceIdx < races.length - 1 ? races[raceIdx + 1].no : null;
    const model = modelForRace(race);
    const advicePlan = computeBettingAdvice();
    const entries = orderedEntriesForRace(race);
    const visible = entries.filter((entry) => {
      if (state.picksOnly && !modelForRunner(race, entry).picked) return false;
      if (state.starredOnly && !isRunnerStarred(race.no, runnerNumber(entry))) return false;
      return true;
    });
    main.innerHTML = `
      <div class="wb-race-nav-bar">
        <button class="wb-button wb-back-button" type="button" data-wb-action="home">← 返回全日賽事</button>
        <div class="wb-step-group" aria-label="切換上或下一場">
          <button class="wb-button wb-button-small" type="button" data-wb-action="step-race" data-delta="-1"${prevRaceNo ? "" : " disabled"}>← ${prevRaceNo ? `第 ${prevRaceNo} 場` : "首場"}</button>
          <button class="wb-button wb-button-small" type="button" data-wb-action="step-race" data-delta="1"${nextRaceNo ? "" : " disabled"}>${nextRaceNo ? `第 ${nextRaceNo} 場` : "尾場"} →</button>
        </div>
      </div>
      <section class="wb-race-heading">
        <div class="wb-race-heading-copy">
          <p class="wb-eyebrow">第 ${race.no} 場 · ${esc(raceTime(race))}</p>
          <h1>${esc(raceTitle(race))}</h1>
          <div class="wb-race-sub">
            <span>${esc(raceClass(race))}</span><span>${esc(raceDistance(race) || "—")} 米</span>
            <span>${esc(surfaceName(race))}${courseName(state.meeting, race) ? ` ${esc(courseName(state.meeting, race))}` : ""}</span>
            <span>${race.entries.length} 匹正選</span>
            <span class="wb-pill">${esc(model.label)}</span>
          </div>
        </div>
        <div class="wb-mode-switch" role="group" aria-label="出賽馬顯示方式">
          <button type="button" data-wb-action="set-race-mode" data-mode="cards" aria-pressed="${state.raceMode === "cards"}">綵衣卡片</button>
          <button type="button" data-wb-action="set-race-mode" data-mode="table" aria-pressed="${state.raceMode === "table"}">詳細出賽表</button>
        </div>
      </section>
      <div class="wb-toolbar">
        <div class="wb-toolbar-group">
          <label for="wb-sort">排列</label>
          <select id="wb-sort">
            <option value="model"${state.sort === "model" ? " selected" : ""}>${model.kind === "top3" ? "模型排名" : "研究評分"}</option>
            <option value="number"${state.sort === "number" ? " selected" : ""}>馬號由小至大</option>
          </select>
          <label class="wb-check"><input id="wb-picks-only" type="checkbox"${state.picksOnly ? " checked" : ""}> 只顯示三駒</label>
          <label class="wb-check"><input id="wb-starred-only" type="checkbox"${state.starredOnly ? " checked" : ""}> ★ 只看心水</label>
        </div>
        <span class="wb-compare-count">已選 ${state.compare.length}／${MAX_COMPARE} 匹比較</span>
      </div>
      <div data-wb-race-advice-slot>${renderRaceAdviceCard(race.no, advicePlan)}</div>
      ${renderV102Diagnostics(race.no)}
      <div data-pool-panel></div>
      ${state.raceMode === "cards" ? renderRunnerCards(race, visible, advicePlan) : renderRunnerTable(race, visible, advicePlan)}
      <div class="wb-compare-floating"${state.compare.length ? "" : " hidden"}>
        <span>已選 ${state.compare.length} 匹馬</span>
        <div class="wb-toolbar-group">
          <button class="wb-button wb-button-small" type="button" data-wb-action="clear-compare">清除</button>
          <button class="wb-button wb-button-primary wb-button-small" type="button" data-wb-action="open-compare" data-race="${race.no}"${state.compare.length < 2 ? " disabled" : ""}>並排比較</button>
        </div>
      </div>`;
  }

  function renderRunnerCards(race, entries, advicePlan = null) {
    if (!entries.length) return `<div class="wb-empty"><p>沒有符合條件的馬匹。</p></div>`;
    const winMarket = marketWinMapForRace(race.no, advicePlan);
    const barPct = (p) => Math.max(4, Math.min(100, Math.round((p || 0) * 240)));
    return `<section class="wb-runner-grid" aria-label="第 ${race.no} 場出賽馬">${entries.map((entry) => {
      const no = runnerNumber(entry);
      const info = modelForRunner(race, entry);
      const checked = state.compare.includes(no);
      const v10 = v10For(race.no, no);
      const v9 = v9For(race.no, no);
      const mkt = winMarket?.get(no);
      const note = runnerNoteFor(race.no, no).trim();
      const trialView = runnerTrialsFor(race, entry, state.trialWindowDays);
      const dualStripHtml = (v10 || v9 || mkt) ? `<div class="wb-runner-dual-strip wb-num">
        ${v10 ? `<span class="wb-runner-dual-item is-v10"><strong>${esc(v10Label())} ${formatPercent(v10.pWin)}</strong><span class="wb-prob-track"><span class="wb-prob-fill" style="width:${barPct(v10.pWin)}%;background:var(--gy-v10-accent)"></span></span></span>` : ""}
        ${v9 ? `<span class="wb-runner-dual-item"><span>V9.0 ${formatPercent(v9.pWin)}</span><span class="wb-prob-track"><span class="wb-prob-fill" style="width:${barPct(v9.pWin)}%;background:var(--gy-gold)"></span></span></span>` : ""}
        ${mkt ? `<span>獨贏 ${mkt.odds.toFixed(1)}倍</span>` : ""}
      </div>` : "";
      return `<article class="wb-runner-card${info.picked ? " wb-is-pick" : ""}">
        <button class="wb-runner-silk" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}" aria-label="查看 ${esc(runnerName(entry))}">${silkMarkup(entry, race.no, "runner")}</button>
        <div class="wb-runner-main">
          <div class="wb-runner-topline">
            <span class="wb-horse-no">${no}</span>
            ${info.picked ? `<span class="wb-pill">${info.rank} · ${info.model.kind === "top3" ? "模型三駒" : "評分前三"}</span>` : ""}
            ${runnerAdviceBadgesHtml(race.no, no, advicePlan)}
            ${note ? `<span class="wb-note-badge" title="${esc(note)}">✎ 有筆記</span>` : ""}
          </div>
          <button class="wb-runner-name" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}">${esc(runnerName(entry))}</button>
          <div class="wb-runner-meta">
            <span>騎師 ${personLinkHtml("jockey", runnerValue(entry, "jockey"))}</span>
            <span>練馬師 ${personLinkHtml("trainer", runnerValue(entry, "trainer"))}</span>
            <span>檔 ${esc(runnerValue(entry, "draw") ?? "—")}</span>
            <span>${esc(runnerValue(entry, "weight") ?? "—")} 磅</span>
            <span>配備 ${esc(gearLabel(entry).text)}${gearLabel(entry).official ? " · 官方" : ""}</span>
            ${state.officialGear ? `<span>V9 獨贏率 ${esc(pairedWinLabel(entry))}</span>` : ""}
          </div>
          ${dualStripHtml}
        </div>
        <div class="wb-runner-actions">
          ${starButtonHtml(race.no, no)}
          <label class="wb-check"><input type="checkbox" data-wb-compare="${no}"${checked ? " checked" : ""}${!checked && state.compare.length >= MAX_COMPARE ? " disabled" : ""}> 比較</label>
          ${trialView ? `<button class="wb-button wb-button-small" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}" data-focus-trials="1">${esc(trialView.buttonLabel)}</button>` : ""}
          <button class="wb-button wb-button-small" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}">馬簿詳情 →</button>
        </div>
      </article>`;
    }).join("")}</section>`;
  }

  function sortRunnerTableInPlace(button) {
    const th = button?.closest?.("th");
    const table = button?.closest?.("table");
    const tbody = table?.querySelector?.("tbody");
    if (!th || !table || !tbody) return;
    const colKey = button.dataset.sortCol;
    const defaultDir = button.dataset.defaultDir === "ascending" ? "ascending" : "descending";
    const current = th.getAttribute("aria-sort");
    const nextDir = current === "ascending"
      ? "descending"
      : current === "descending"
        ? "ascending"
        : defaultDir;

    for (const header of table.querySelectorAll("thead th[aria-sort]")) {
      if (header !== th) header.removeAttribute("aria-sort");
    }
    th.setAttribute("aria-sort", nextDir);

    const rows = [...tbody.querySelectorAll("tr")];
    const readVal = (row) => {
      const cell = row.querySelector(`[data-sort-key="${colKey}"]`);
      const raw = cell?.dataset?.value ?? "";
      if (raw === "") return null;
      const num = Number(raw);
      return Number.isFinite(num) ? num : null;
    };
    const horseNoOfRow = (row) => Number(row.dataset.horseNo || 0);
    rows.sort((a, b) => {
      const va = readVal(a);
      const vb = readVal(b);
      if (va == null && vb == null) return horseNoOfRow(a) - horseNoOfRow(b);
      if (va == null) return 1;
      if (vb == null) return -1;
      const diff = nextDir === "ascending" ? (va - vb) : (vb - va);
      return diff !== 0 ? diff : (horseNoOfRow(a) - horseNoOfRow(b));
    });

    for (const row of rows) {
      if (typeof tbody.moveBefore === "function") {
        tbody.moveBefore(row, null);
      } else {
        tbody.appendChild(row);
      }
    }
    const status = table.closest(".wb-table-wrap")?.querySelector("[data-wb-sort-status]");
    if (status) {
      const dirLabel = nextDir === "ascending" ? "由小至大" : "由大至小";
      status.textContent = `已依「${button.textContent.trim()}」${dirLabel}排序（缺值固定置尾）`;
    }
  }

  function renderRunnerTable(race, entries, advicePlan = null) {
    const winMarket = marketWinMapForRace(race.no, advicePlan);
    const captionId = `wb-table-caption-${race.no}`;
    const mvTable = raceModelTableFor(race);
    const v9Header = state.officialGear
      ? "V9 獨贏率 Base／Gear"
      : `${mvTable?.models?.v9?.label || "V9.0"} 原始勝率`;
    const v10Header = `${mvTable?.models?.v10?.label || v10Label()} 勝率`;
    const sortTh = (col, label, defaultDir = "descending", extraClass = "") => (
      `<th scope="col" data-type="number"${extraClass ? ` class="${extraClass}"` : ""}><button type="button" class="wb-sort-btn" data-wb-action="sort-table" data-sort-col="${col}" data-default-dir="${defaultDir}" aria-description="可點擊排序">${esc(label)}</button></th>`
    );
    const hasDual = Boolean(mvTable?.models?.v10?.ok || mvTable?.models?.v9?.ok);
    const v991Ok = Boolean(mvTable?.models?.v991?.ok);
    const v991FoldHtml = v991Ok ? (() => {
      const picks = mvTable.models.v991.pick || [];
      const v991List = entries.map((entry) => {
        const no = runnerNumber(entry);
        const rm = mvTable.byNo.get(no);
        return { no, name: runnerName(entry), pTop3: rm?.pTop3 ?? null, pickOrder: rm?.pickOrder ?? null, isHighest: Boolean(rm?.isHighestPTop3) };
      }).sort((a, b) => ((b.pTop3 ?? -1) - (a.pTop3 ?? -1)) || (a.no - b.no));
      return `<details class="wb-v991-fold"${hasDual ? "" : " open"}>
        <summary>展開 V9.9.1 三駒輔助參考（折疊 · 推薦 ${picks.map((n) => `#${n}`).join(" · ")}）</summary>
        <div class="wb-table-wrap" style="margin-top:8px"><table class="wb-table"><thead><tr><th scope="col">馬匹</th><th scope="col">V9.9.1 入三</th></tr></thead><tbody>
          ${v991List.map((r) => `<tr><th scope="row">${r.no} 號 · ${esc(r.name)}</th><td>${finite(r.pTop3) ? `${formatPercent(r.pTop3)}${r.pickOrder ? ` <span class="wb-pick-chip">三駒#${r.pickOrder}</span>` : ""}${r.isHighest && r.pickOrder !== 1 ? ' <span class="wb-high-chip">最高</span>' : ""}` : "—"}</td></tr>`).join("")}
        </tbody></table></div>
      </details>`;
    })() : "";
    return `<div class="wb-table-wrap" role="region" aria-labelledby="${captionId}" tabindex="0">
      <div class="wb-sr-only" role="status" data-wb-sort-status></div>
      <table class="wb-table wb-detailed-table">
      <caption id="${captionId}" class="skip-link">第 ${race.no} 場出賽馬雙核模型詳細比較表</caption>
      <thead><tr>
        <th scope="col">馬匹</th>
        <th scope="col">比較</th>
        <th scope="col">騎師／練馬師</th>
        ${sortTh("draw", "檔位", "ascending")}
        ${sortTh("wt", "負磅", "ascending")}
        <th scope="col">配備</th>
        ${sortTh("v10", v10Header, "descending", "wb-v10-th")}
        ${sortTh("v9", v9Header, "descending")}
        ${sortTh("dual", "雙核共識", "descending")}
        ${sortTh("obs", "觀測權重", "descending")}
        ${sortTh("odds", "獨贏賠率", "ascending")}
        ${sortTh("rtg", "評分", "descending")}
        <th scope="col">近績</th>
      </tr></thead>
      <tbody>${entries.map((entry) => {
        const no = runnerNumber(entry);
        const rowModel = mvTable?.byNo?.get(no) || null;
        const checked = state.compare.includes(no);
        const v9 = v9For(race.no, no);
        const v10 = v10For(race.no, no);
        const mkt = winMarket?.get(Number(no));
        const pV9Raw = rowModel?.pV9Raw ?? v9?.pWin ?? null;
        const pV10Raw = rowModel?.pV10Raw ?? v10?.pWin ?? null;
        const dualVal = rowModel?.dualConsensus ?? (finite(pV9Raw) && finite(pV10Raw) ? (pV9Raw + pV10Raw) / 2 : null);
        const diffPp = rowModel?.dualDiffPp ?? (finite(pV9Raw) && finite(pV10Raw) ? Math.abs(pV10Raw - pV9Raw) * 100 : null);
        const obsWeight = rowModel?.observedWeight ?? rowModel?.structural?.observedWeight ?? null;
        const liveDeltaTxt = finite(rowModel?.liveDeltaPp) && Math.abs(rowModel.liveDeltaPp) >= 0.05
          ? `<small class="wb-live-delta">臨場 ${rowModel.liveDeltaPp >= 0 ? "+" : ""}${rowModel.liveDeltaPp.toFixed(1)}pp</small>`
          : "";
        const v9CellHtml = state.officialGear
          ? `${esc(pairedWinLabel(entry))}${finite(pV9Raw) ? `<small>原 ${formatPercent(pV9Raw)}</small>` : ""}${liveDeltaTxt}`
          : `${finite(pV9Raw) ? `${formatPercent(pV9Raw)}${rowModel?.v9Rank ? ` <small>#${rowModel.v9Rank}</small>` : ""}` : "—"}${liveDeltaTxt}`;
        const v10CellHtml = finite(pV10Raw)
          ? `<strong>${formatPercent(pV10Raw)}</strong>${rowModel?.v10Rank ? ` <small>#${rowModel.v10Rank}</small>` : ""}`
          : "—";
        const dualCellHtml = finite(dualVal)
          ? `${formatPercent(dualVal)}${finite(diffPp) ? `<small>差 ${diffPp.toFixed(1)}pp</small>` : ""}`
          : "—";
        const obsCellHtml = finite(obsWeight)
          ? `${obsWeight.toFixed(0)}%${rowModel?.confidence ? ` <small>${esc(rowModel.confidence)}</small>` : ""}`
          : "—";
        const oddsCell = mkt ? `${mkt.odds.toFixed(1)} (${formatPercent(mkt.implied)})` : "—";
        const prep = conditionPrepFor(race.no, no);
        const prepHtml = prep?.hasSwitch
          ? `<div class="wb-table-prep"><span class="wb-prep-mini is-${esc(prep.readiness)}" title="${esc(prep.summary)}">${prepDotEmoji(prep.readiness)} ${esc(prep.switches.slice(0, 2).map((s) => s.label).join(" · "))}</span></div>`
          : "";
        const trialView = runnerTrialsFor(race, entry, state.trialWindowDays);
        const trialBtnHtml = trialView
          ? `<button type="button" class="wb-trial-inline-btn" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}" data-focus-trials="1">${esc(trialView.buttonLabel)}</button>`
          : "";
        const advBadge = runnerAdviceBadgesHtml(race.no, no, advicePlan);
        const drawVal = runnerValue(entry, "draw");
        const wtVal = runnerValue(entry, "weight");
        const rtgVal = runnerValue(entry, "rating");
        return `<tr data-horse-no="${no}">
          <th scope="row"><div class="wb-table-horse">${silkMarkup(entry, race.no, "table")}<div>${starButtonHtml(race.no, no)} <button class="wb-table-link" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}">${no} 號 · ${esc(runnerName(entry))}</button>${advBadge}${trialBtnHtml}${prepHtml}</div></div></th>
          <td data-col="cmp" data-label="比較"><label class="wb-check"><input type="checkbox" data-wb-compare="${no}"${checked ? " checked" : ""}${!checked && state.compare.length >= MAX_COMPARE ? " disabled" : ""} aria-label="比較 ${esc(runnerName(entry))}"></label></td>
          <td data-col="jt" data-label="騎練">${personLinkHtml("jockey", runnerValue(entry, "jockey"))}<br><small>${personLinkHtml("trainer", runnerValue(entry, "trainer"))}</small></td>
          <td data-col="draw" data-label="檔位" data-sort-key="draw" data-value="${finite(Number(drawVal)) ? Number(drawVal) : ""}">${esc(drawVal ?? "—")}</td>
          <td data-col="wt" data-label="負磅" data-sort-key="wt" data-value="${finite(Number(wtVal)) ? Number(wtVal) : ""}">${esc(wtVal ?? "—")}</td>
          <td data-col="gear" data-label="配備">${esc(gearLabel(entry).text)}${gearLabel(entry).official ? " · 官方" : ""}</td>
          <td class="wb-v10-cell" data-col="v10" data-label="${esc(v10Header)}" data-sort-key="v10" data-value="${finite(pV10Raw) ? pV10Raw : ""}">${v10CellHtml}</td>
          <td data-col="v9" data-label="${esc(v9Header)}" data-sort-key="v9" data-value="${finite(pV9Raw) ? pV9Raw : ""}">${v9CellHtml}</td>
          <td data-col="dual" data-label="雙核共識" data-sort-key="dual" data-value="${finite(dualVal) ? dualVal : ""}">${dualCellHtml}</td>
          <td data-col="obs" data-label="觀測權重" data-sort-key="obs" data-value="${finite(obsWeight) ? obsWeight : ""}">${obsCellHtml}</td>
          <td data-col="odds" data-label="獨贏賠率" data-sort-key="odds" data-value="${mkt && finite(mkt.odds) ? mkt.odds : ""}">${esc(oddsCell)}</td>
          <td data-col="rtg" data-label="評分" data-sort-key="rtg" data-value="${finite(Number(rtgVal)) ? Number(rtgVal) : ""}">${esc(rtgVal ?? "—")}</td>
          <td data-col="form" data-label="近績">${esc(runnerValue(entry, "form") || "—")}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>${v991FoldHtml}`;
  }

  const quoteClock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });

  function marketTimeLabel({ quoteTime }) {
    if (!quoteTime) {
      return '時間不詳';
    }
    return `${quoteTime.source === 'asOf' ? '報價' : '擷取'} ${quoteClock.format(quoteTime.ms)}`;
  }

  function renderMarketView() {
    const meeting = state.meeting;
    const races = meeting?.races || [];
    const weatherText = weatherSummaryText();
    const advicePlan = computeBettingAdvice();
    const eng = window.GuayanBettingAdvice;
    const cal = advicePlan?.calibration || eng?.CALIBRATION_V2 || { shortLabel: "cal-v2.1 穩健 ~3x", winModelShrinkAlpha: 0.4, winMinOdds: 1.8, winMaxOdds: 5, minEv: 0.02 };
    const calShort = cal.shortLabel || "cal-v2.1 穩健 ~3x";
    const calSummary = eng?.formatCalibrationSummaryText
      ? eng.formatCalibrationSummaryText(cal)
      : `四池收縮 α=${cal.winModelShrinkAlpha.toFixed(2)} · 獨贏 ${cal.winMinOdds ?? 1.8}–${cal.winMaxOdds ?? 5}x · 真實 EV ≥ +${Math.round(cal.minEv * 100)}%`;
    const boardInput = {
      meeting: state.meeting,
      v9: state.v9,
      v10Shadow: state.v10Shadow,
      context: state.context,
      liveAdjust: state.liveAdjust,
      oddsFlow: state.oddsFlow,
    };
    const statusClassMap = {
      bet: "is-bet",
      fill: "is-fill",
      drift_guarded: "is-drift",
      odds_capped: "is-capped",
      skip: "is-skip",
    };
    const cards = races.map((race, idx) => {
      const rows = eng?.deriveRaceMarketBoard && advicePlan?.raceSummaries.some(r => r.raceNo === race.no)
        ? eng.deriveRaceMarketBoard(boardInput, race.no, advicePlan, {topK: 4, includeQuoteTime: true})
        : [];
      const unmodelled = !rows.length && eng?.hasUnmodelledQuotes?.({
        ...boardInput, meeting: {...meeting, races: [race]},
      });
      const deferClass = idx >= 3 ? " wb-race-card-deferred" : "";
      return `<article class="wb-market-card${deferClass}">
        <div class="wb-race-card-head">
          <span class="wb-race-number">${String(race.no).padStart(2, "0")}</span>
          <div class="wb-race-card-title">
            <h2>${esc(raceTitle(race))}</h2>
            <div class="wb-race-card-meta">
              <span class="wb-time">${esc(raceTime(race))}</span>
              <span>${esc(raceDistance(race) || "—")} 米</span>
              <span>${esc(surfaceName(race))}</span>
            </div>
          </div>
        </div>
        <div class="wb-market-rows">
          ${rows.length ? '' : `<small>${unmodelled ? '校準資料不足' : '暫無報價'}</small>`}
          ${rows.map((row) => {
            const hasOdds = finite(row.odds);
            const pRawTxt = finite(row.pRaw) ? formatPercent(row.pRaw) : "—";
            const pCalTxt = finite(row.pCal) ? formatPercent(row.pCal) : "—";
            const oddsTxt = hasOdds ? `${row.odds.toFixed(1)}倍` : '暫無報價';
            const beTxt = hasOdds && finite(row.breakEvenProb) ? ` · 打和 ${formatPercent(row.breakEvenProb)}` : "";
            const evTxt = hasOdds && finite(row.winEv) ? `獨贏 EV ${row.winEv >= 0 ? '+' : ''}${(row.winEv * 100).toFixed(1)}%` : '—';
            const evClass = hasOdds && row.status === 'bet' && row.winEv > 0 ? 'wb-edge-pos' : '';
            const stCls = statusClassMap[row.status] || "is-skip";
            const srcTag = sourceModeLabel(row.sourceMode);
            const flowTag = row.flowSignal === "steam"
              ? ` <b class="wb-steam-tag">${esc(row.flowBadge || "熱捧")}</b>`
              : (row.flowSignal === "drift" && row.status !== "drift_guarded" ? ` <b class="wb-drift-tag">${esc(row.flowBadge || "走冷")}</b>` : "");
            return `<button class="wb-market-row" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${row.horseNo}">
              <span><strong>${row.horseNo} 號 ${esc(row.name)}</strong> <span class="wb-advice-status ${stCls}">${esc(row.statusLabel)}</span>${srcTag ? ` <span class="wb-src-mode">${esc(srcTag)}</span>` : ""}${flowTag}</span>
              <span>${hasOdds ? `原 ${esc(pRawTxt)} → 校準 ${esc(pCalTxt)}${esc(beTxt)} · ${esc(oddsTxt)} · <b class="${evClass}">${esc(evTxt)}</b>` : `原 ${esc(pRawTxt)} · ${esc(oddsTxt)}`}</span>
              ${hasOdds ? `<small>${esc(marketTimeLabel(row))}</small>` : ''}
              ${hasOdds && finite(row.ev) && row.ev !== row.winEv ? `<small>建議最高 EV ${esc(formatPercent(row.ev))}</small>` : ''}
            </button>`;
          }).join("")}
        </div>
      </article>`;
    }).join("");
    main.innerHTML = `
      <section class="wb-page-head">
        <div>
          <p class="wb-eyebrow">${esc(venueName(meeting))}${weatherText ? ` · ${esc(weatherText)}` : ""}</p>
          <h1>${esc(shortDate(state.date))} · 賠率與 ${esc(calShort)} 值博速覽</h1>
          <p class="wb-page-summary">對齊統一引擎（${esc(calSummary)}）；優先列示達標出擊、急冷避險與超上限攔截馬。</p>
          ${quoteNoticeHtml(advicePlan?.quoteNotice)}
        </div>
        <div class="wb-head-actions">
          <button class="wb-button" type="button" data-wb-action="home">← 返回全日速覽</button>
          <a class="wb-button wb-button-gold" href="classic.html?meeting=${encodeURIComponent(state.date)}">開啟過關與覆盤</a>
        </div>
      </section>
      <p class="wb-panel-note">獨贏賠率快照 · 香港時間（日／月／年）· 非即時盤</p>
      <section class="wb-market-grid" aria-label="各場賠率與值博對照">${cards}</section>`;
  }

  function renderCompare(raceNo) {
    const race = raceByNo(raceNo);
    const entries = state.compare.map((no) => runnerByNo(race, no)).filter(Boolean);
    if (!race || entries.length < 2) {
      renderOverviewWithNotice("請先選擇 2 至 4 匹馬，再開啟並排比較。");
      return;
    }
    main.innerHTML = `
      <button class="wb-button wb-back-button" type="button" data-wb-action="open-race" data-race="${race.no}">← 返回第 ${race.no} 場</button>
      <section class="wb-page-head">
        <div><p class="wb-eyebrow">第 ${race.no} 場 · 並排比較</p><h1>${entries.map((entry) => esc(runnerName(entry))).join("、")}</h1>
        <p class="wb-page-summary">比較騎練、檔位、負磅、近績及場地紀錄。不同模型的百分比及評分不作直接換算。</p></div>
      </section>
      <section class="wb-compare-grid" style="--wb-cols:${entries.length}">
        ${entries.map((entry) => renderCompareCard(race, entry)).join("")}
      </section>`;
  }

  function renderCompareCard(race, entry) {
    const no = runnerNumber(entry);
    const info = modelForRunner(race, entry);
    const pool = entry.features?.conditionStats || {};
    const venueDistance = fieldValue(pool.venueDistance);
    const recent = fieldValue(pool.happyValley);
    return `<article class="wb-compare-card">
      <div class="wb-runner-silk">${silkMarkup(entry, race.no, "compare")}</div>
      <h3>${no} 號 · ${esc(runnerName(entry))}</h3>
      <p>${esc(runnerValue(entry, "jockey"))} / ${esc(runnerValue(entry, "trainer"))}</p>
      <dl>
        <dt>模型位置</dt><dd>${info.picked ? `${info.rank} · ${info.pTop3 != null ? formatPercent(info.pTop3) : formatScore(info.score)}` : "未入前三"}</dd>
        <dt>檔位</dt><dd>${esc(runnerValue(entry, "draw") ?? "—")}</dd>
        <dt>負磅</dt><dd>${esc(runnerValue(entry, "weight") ?? "—")} 磅</dd>
        <dt>評分</dt><dd>${esc(runnerValue(entry, "rating") ?? "—")}</dd>
        <dt>近績</dt><dd>${esc(runnerValue(entry, "form") || "—")}</dd>
        <dt>同場同程</dt><dd>${venueDistance ? `${venueDistance.starts} 戰 ${venueDistance.wins} 冠` : "未提供"}</dd>
        <dt>跑馬地</dt><dd>${recent ? `${recent.starts} 戰 ${recent.wins} 冠` : "未提供"}</dd>
      </dl>
    </article>`;
  }

  function statSummary(stat) {
    const value = fieldValue(stat);
    if (!value || !finite(value.starts)) return "未提供";
    return `${value.starts} 戰 · ${value.wins || 0} 冠 ${value.seconds || 0} 亞 ${value.thirds || 0} 季`;
  }

  function renderStatPanel(entry) {
    const features = entry.features || {};
    const conditions = features.conditionStats || {};
    const jockey = features.jockeyStats || {};
    const trainer = features.trainerStats || {};
    return `<section class="wb-panel"><h3>場地及路程</h3>
      <div class="wb-profile-grid">
        ${[
          ["同場同程", statSummary(conditions.venueDistance)],
          ["跑馬地草地", statSummary(conditions.happyValley)],
          ["沙田草地", statSummary(conditions.shaTinTurf)],
          ["沙田全天候", statSummary(conditions.shaTinAllWeather)],
        ].map(([label, value]) => `<div class="wb-profile-field"><span>${label}</span><strong>${esc(value)}</strong></div>`).join("")}
      </div></section>
      <section class="wb-panel"><h3>騎師今季紀錄</h3>
        <div class="wb-profile-grid">
          <div class="wb-profile-field"><span>全季</span><strong>${esc(statSummary(jockey.season))}</strong></div>
          <div class="wb-profile-field"><span>跑馬地草地</span><strong>${esc(statSummary(jockey.happyValleyTurf))}</strong></div>
          <div class="wb-profile-field"><span>沙田草地</span><strong>${esc(statSummary(jockey.shaTinTurf))}</strong></div>
          <div class="wb-profile-field"><span>沙田全天候</span><strong>${esc(statSummary(jockey.shaTinAllWeather))}</strong></div>
        </div></section>
      <section class="wb-panel"><h3>練馬師今季紀錄</h3>
        <div class="wb-profile-grid">
          <div class="wb-profile-field"><span>全季</span><strong>${esc(statSummary(trainer.season))}</strong></div>
          <div class="wb-profile-field"><span>跑馬地草地</span><strong>${esc(statSummary(trainer.happyValleyTurf))}</strong></div>
          <div class="wb-profile-field"><span>沙田草地</span><strong>${esc(statSummary(trainer.shaTinTurf))}</strong></div>
          <div class="wb-profile-field"><span>沙田全天候</span><strong>${esc(statSummary(trainer.shaTinAllWeather))}</strong></div>
        </div></section>`;
  }

  function renderRunnerModelCard(race, entry) {
    const mvTable = raceModelTableFor(race);
    const no = runnerNumber(entry);
    const row = mvTable?.byNo?.get(no);
    if (!row) return "";
    const { v9, v10, v991 } = mvTable.models;
    const cells = [
      [`${v10.label} 原始勝率（最強影子）`, finite(row.pV10Raw) ? `${formatPercent(row.pV10Raw)}${row.v10Rank ? `（全場 #${row.v10Rank}）` : ""}` : "未提供"],
      [`${v9.label} 原始勝率（正式主力）`, finite(row.pV9Raw) ? `${formatPercent(row.pV9Raw)}${row.v9Rank ? `（全場 #${row.v9Rank}）` : ""}` : "未提供"],
      ["雙核共識 / 差值", finite(row.dualConsensus) ? `${formatPercent(row.dualConsensus)}（差 ${row.dualDiffPp.toFixed(1)}pp${row.dualRank ? ` · #${row.dualRank}` : ""}）` : "單模型／未齊備"],
      ["觀測權重", finite(row.observedWeight) ? `${row.observedWeight.toFixed(0)}%（覆蓋度${row.confidence || "—"}）` : "未提供"],
    ];
    if (finite(row.livePWin)) {
      cells.push(["臨場調整勝率", `${formatPercent(row.livePWin)}${finite(row.liveDeltaPp) ? `（Δ ${row.liveDeltaPp >= 0 ? "+" : ""}${row.liveDeltaPp.toFixed(1)}pp）` : ""}`]);
    }
    const v991Fold = finite(row.pTop3)
      ? `<details class="wb-v991-fold" style="margin-top:10px"><summary>${esc(v991.label)} 輔助入前三（折疊）</summary><p class="wb-panel-note" style="margin-top:6px">入前三 ${formatPercent(row.pTop3)}${row.pickOrder ? ` · 三駒 #${row.pickOrder}` : ""}${row.v991Rank ? `（入三 #${row.v991Rank}）` : ""}</p></details>`
      : "";
    return `<section class="wb-panel wb-runner-model-card">
      <h3>雙核模型評估與全場排名</h3>
      <div class="wb-profile-grid">${cells.map(([k, v]) => `<div class="wb-profile-field"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join("")}</div>
      ${v991Fold}
    </section>`;
  }

  function renderStructuralScoreCard(race, entry) {
    const mvTable = raceModelTableFor(race);
    const st = mvTable?.byNo?.get(runnerNumber(entry))?.structural;
    if (!st) return "";
    return `<section class="wb-panel wb-obs-card">
      <div class="wb-prep-card-head">
        <h3>資料觀測權重摘要</h3>
        <span class="wb-model-pill">觀測權重 ${st.observedWeight}%（${st.observedDims}/5 項欄位已觀測）</span>
      </div>
      <div class="wb-profile-grid">
        ${st.dims.map((d) => `<div class="wb-profile-field">
          <span>${esc(d.label)}（權重 ${d.weight}%）</span>
          <strong>${d.subScore != null ? "已觀測" : "缺值"}</strong>
        </div>`).join("")}
      </div>
      <p class="wb-panel-note">觀測權重僅反映馬簿基礎欄位完整度（缺值不補零），不是勝率，亦不是模型權重。</p>
    </section>`;
  }

  function renderOfficialTrialsPanel(race, entry) {
    const view = runnerTrialsFor(race, entry, state.trialWindowDays);
    if (!view) return "";
    const windows = window.GuayanBarrierTrials?.VALID_WINDOWS || [60, 90, 180];
    const recentCards = view.recentTwo.length ? `<div class="wb-trial-recent-grid">${view.recentTwo.map((t) => `<article class="wb-trial-card${t.withdrawn ? " is-withdrawn" : ""}">
      <div class="wb-trial-card-head">
        <strong>${esc(t.trialDate)}（賽前 ${t.daysBeforeMeeting} 日 · 第 ${esc(t.batchNo ?? "?")} 組）</strong>
        <span class="wb-trial-placing">${esc(t.displayPlacing)}${t.displayMargin && t.displayMargin !== "—" ? ` · ${esc(t.displayMargin)}` : ""}</span>
      </div>
      <div class="wb-trial-meta">
        <span>${esc(t.displayTrack)}</span>
        <span>${esc(t.displayDistance)}</span>
        <span>${esc(t.displayGoing)}</span>
        <span>檔 ${esc(t.displayDraw)}</span>
        <span>騎師 ${esc(t.displayJockey)}</span>
        <span>配備 ${esc(t.displayGear)}</span>
        <span>走位 ${esc(t.displayPositions)}${t.positionGainLabel ? `（${esc(t.positionGainLabel)}）` : ""}</span>
        <span>時間 ${esc(t.displayTime)}</span>
      </div>
      ${t.batchWinnerName ? `<div class="wb-trial-winner">同組頭馬：${esc(t.batchWinnerName)}${t.batchWinnerTime ? `（${esc(t.batchWinnerTime)}）` : ""}</div>` : ""}
      ${t.tags.length ? `<div class="wb-trial-tags">${t.tags.map((tag) => `<span class="wb-trial-tag">${esc(tag)}</span>`).join("")}</div>` : ""}
      ${t.comment ? `<p class="wb-trial-comment">${esc(t.comment)}</p>` : ""}
      ${t.officialUrl ? `<a class="wb-zoom-link" href="${esc(t.officialUrl)}" target="_blank" rel="noopener noreferrer">查看馬會官方試閘頁 ↗</a>` : ""}
    </article>`).join("")}</div>` : "";

    const fullTable = view.trials.length ? `<details class="wb-trial-details"${view.trials.length <= 4 ? " open" : ""}>
      <summary>展開近 ${view.windowDays} 日完整試閘明細（共 ${view.countDisplay}）</summary>
      <div class="wb-table-wrap wb-trial-table-wrap" role="region" aria-label="官方試閘明細表" tabindex="0">
        <table class="wb-table wb-trial-table">
          <thead><tr>
            <th scope="col">日期／組別</th>
            <th scope="col">場地／途程／場況</th>
            <th scope="col">名次／距離</th>
            <th scope="col">走位／進退</th>
            <th scope="col">完成時間</th>
            <th scope="col">騎師／配備</th>
            <th scope="col">同組頭馬與組別分段</th>
            <th scope="col">評語／來源</th>
          </tr></thead>
          <tbody>${view.trials.map((t) => `<tr${t.withdrawn ? ' class="is-withdrawn"' : ""}>
            <th scope="row">${esc(t.trialDate)}<br><small>賽前 ${t.daysBeforeMeeting} 日 · 第${esc(t.batchNo ?? "?")}組</small></th>
            <td data-label="場地途程">${esc(t.displayTrack)} ${esc(t.displayDistance)}<br><small>${esc(t.displayGoing)}</small></td>
            <td data-label="名次">${esc(t.displayPlacing)}<br><small>${esc(t.displayMargin)}</small></td>
            <td data-label="走位">${esc(t.displayPositions)}${t.positionGainLabel ? `<br><small>${esc(t.positionGainLabel)}</small>` : ""}</td>
            <td data-label="時間">${esc(t.displayTime)}</td>
            <td data-label="騎師配備">${esc(t.displayJockey)}<br><small>${esc(t.displayGear)}${t.gearDiff?.changed && t.gearDiff.label ? ` · ${esc(t.gearDiff.label)}` : ""}</small></td>
            <td data-label="組別參考">${t.batchWinnerName ? `頭馬 ${esc(t.batchWinnerName)} ${esc(t.batchWinnerTime || "")}` : "—"}${Array.isArray(t.batchSectionals) && t.batchSectionals.length ? `<br><small>組別分段（非單駒分段）：${esc(t.batchSectionals.join(" / "))}</small>` : ""}</td>
            <td data-label="評語">${esc(t.displayComment)}${t.officialUrl ? `<br><a href="${esc(t.officialUrl)}" target="_blank" rel="noopener noreferrer">官方頁 ↗</a>` : ""}</td>
          </tr>`).join("")}</tbody>
        </table>
      </div>
    </details>` : "";

    const pdfSupp = view.pdfSameDistanceWins.length ? `<div class="wb-trial-pdf-supp">
      <h4>PDF 馬簿同程試閘勝出紀錄（獨立補充，不併入官方總次數）</h4>
      <ul>${view.pdfSameDistanceWins.map((p) => `<li>${esc(p.date || "—")} · ${esc(p.distanceM || "—")}m · 走位 ${esc(p.runningPos || "—")} · 時間 ${esc(p.time || "—")} · ${esc(p.jockey || "—")}</li>`).join("")}</ul>
    </div>` : "";

    return `<section class="wb-panel wb-trials-panel" id="wb-runner-trials-section" aria-label="官方試閘明細">
      <div class="wb-prep-card-head">
        <h3>官方試閘明細（${esc(view.countDisplay)}）</h3>
        <div class="wb-trial-tabs" role="tablist" aria-label="試閘時間窗">
          ${windows.map((days) => `<button type="button" role="tab" class="wb-trial-tab" aria-selected="${view.windowDays === days}" data-wb-action="set-trial-window" data-window="${days}">近 ${days} 日</button>`).join("")}
        </div>
      </div>
      <div class="wb-trial-status is-${esc(view.status)}">
        <strong>${esc(view.statusLabel)}</strong>
        ${view.coverageStart && view.coverageEnd ? `<small>涵蓋期：${esc(view.coverageStart)} 至 ${esc(view.coverageEnd)}${view.retrospective ? " · 回溯封存" : ""}</small>` : ""}
        ${view.identityNote ? `<small>${esc(view.identityNote)}</small>` : ""}
      </div>
      ${recentCards}
      ${fullTable}
      ${pdfSupp}
    </section>`;
  }

  function renderSameOwnerPanel(race, entry) {
    const { owner, peers } = sameOwnerRunnersFor(race, entry);
    if (!owner || !peers.length) return "";
    return `<section class="wb-panel wb-same-owner-panel">
      <h3>今日同主出賽（${esc(owner)} · 另有 ${peers.length} 匹）</h3>
      <div class="wb-owner-pills">
        ${peers.map((p) => `<button type="button" class="wb-owner-pill" data-wb-action="open-runner" data-race="${p.raceNo}" data-no="${p.horseNo}">第 ${p.raceNo} 場 #${p.horseNo} ${esc(p.name)}${p.jockey ? `（${esc(p.jockey)}）` : ""}</button>`).join("")}
      </div>
    </section>`;
  }

  function renderProfilePanel(race, entry, enrichment) {
    const profile = enrichment?.profile || {};
    const pool = enrichment?.stats || {};
    const career = fieldValue(entry.features?.conditionStats?.venueDistance);
    const hkjc = pool.hkjcCareer || {};
    const stats = enrichment ? hkjc : null;
    const fields = [
      ["烙印編號", runnerValue(entry, "code") || "未提供"],
      ["英文名", profile.englishName || "未提供"],
      ["出生地", profile.origin || "未提供"],
      ["年齡／性別／毛色", profile.age ? `${profile.age} 歲 · ${profile.sexColor || ""}` : "未提供"],
      ["馬主", profile.owner || runnerValue(entry, "owner") || "未提供"],
      ["父系", profile.sire || "未提供"],
      ["母系", profile.dam ? `${profile.dam}${profile.damOrigin ? `（${profile.damOrigin}）` : ""}` : "未提供"],
      ["外祖父", profile.damsire || "未提供"],
      ["累積獎金", finite(profile.prizeMoneyHkd) ? `HK$ ${profile.prizeMoneyHkd.toLocaleString("en-US")}` : "未提供"],
      [officialGearFor(entry) ? "官方配備" : "配備", gearLabel(entry, enrichment).text],
      ...(state.officialGear ? [["V9 獨贏率 Base／Gear", pairedWinLabel(entry)]] : []),
    ];
    return `${renderRunnerModelCard(race, entry)}
      ${renderStructuralScoreCard(race, entry)}
      ${renderOfficialTrialsPanel(race, entry)}
      ${renderConditionPrepCard(race, entry)}
      ${renderSameOwnerPanel(race, entry)}
      <section class="wb-panel"><h3>馬匹檔案</h3>
      <div class="wb-profile-grid">${fields.map(([label, value]) => `<div class="wb-profile-field"><span>${label}</span><strong>${esc(value)}</strong></div>`).join("")}</div>
      </section>
      <section class="wb-panel"><h3>本會賽績</h3>
        <div class="wb-stat-row">
          <div class="wb-stat"><strong>${esc(stats?.starts ?? career?.starts ?? "—")}</strong><span>出賽</span></div>
          <div class="wb-stat"><strong>${esc(stats?.wins ?? career?.wins ?? "—")}</strong><span>冠軍</span></div>
          <div class="wb-stat"><strong>${esc(stats?.seconds ?? career?.seconds ?? "—")}</strong><span>亞軍</span></div>
          <div class="wb-stat"><strong>${esc(stats?.thirds ?? career?.thirds ?? "—")}</strong><span>季軍</span></div>
          <div class="wb-stat"><strong>${esc(stats?.fourths ?? career?.fourths ?? "—")}</strong><span>殿軍</span></div>
          <div class="wb-stat"><strong>${esc(stats?.top3 ?? career?.top3 ?? "—")}</strong><span>前三名</span></div>
        </div>
        <p class="wb-panel-note">${enrichment ? `資料擷取自第 ${enrichment.page} 頁官方馬簿。` : "此賽日尚未匯入 PDF 詳細馬簿，僅顯示排位表已有資料。"}</p>
      </section>
      ${profile.careerRecord ? `<div class="wb-notice"><span>官方英文紀錄：<strong>${esc(profile.careerRecord)}</strong></span></div>` : ""}`;
  }

  function normalizedPastRuns(entry) {
    return (entry.formLines || []).map((line) => ({
      date: fieldValue(line.date),
      placing: fieldValue(line.placing),
      fieldSize: fieldValue(line.fieldSize),
      distanceM: fieldValue(line.distanceM),
      going: fieldValue(line.going),
      venueCode: fieldValue(line.venue),
      carriedWeightLb: fieldValue(line.carriedWeightLb),
      draw: fieldValue(line.draw),
      raw: null,
    })).filter((row) => row.date || row.placing != null);
  }

  function renderPastRun(run) {
    const going = run.going || "—";
    const venue = run.venueCode === "HAPPY_VALLEY" ? "跑馬地" : run.venueCode === "SHA_TIN" ? "沙田" : (run.venueCode || "—");
    return `<article class="wb-form-run">
      <div class="wb-form-run-head">
        <span class="wb-placing"><b>${esc(run.placing ?? "—")}</b><span>／ ${esc(run.fieldSize ?? "—")} 匹</span></span>
        <div class="wb-form-meta">
          <span>${esc(run.date || "日期未提供")}</span>
          <span>${esc(venue)}</span><span>${esc(run.distanceM || "—")} 米</span>
          <span>${esc(going)}</span>
          ${run.carriedWeightLb ? `<span>負磅 ${esc(run.carriedWeightLb)}</span>` : ""}
          ${run.draw != null ? `<span>檔 ${esc(run.draw)}</span>` : ""}
        </div>
      </div>
      ${(run.sectionals || []).length ? `<div class="wb-splits">${run.sectionals.map((time) => `<span>${esc(time)}</span>`).join("")}</div>` : ""}
      ${run.finishTime || run.finalTime ? `<div class="wb-splits">${run.finishTime ? `<span>分段累計 ${esc(run.finishTime)}</span>` : ""}${run.finalTime ? `<span>終點時間 ${esc(run.finalTime)}</span>` : ""}</div>` : ""}
      ${run.raw ? `<details><summary>查看這仗官方原文</summary><p class="wb-form-raw">${esc(run.raw)}</p></details>` : ""}
    </article>`;
  }

  function renderFormPanel(entry, enrichment) {
    const rows = enrichment?.pastRuns?.length ? enrichment.pastRuns : normalizedPastRuns(entry);
    if (!rows.length) return `<section class="wb-panel"><h3>詳細往績</h3><p class="wb-panel-note">此匹馬暫無可顯示的往績。你可以在「原始馬簿」查看 PDF 對應頁。</p></section>`;
    const enriched = Boolean(enrichment?.pastRuns?.length);
    return `<section class="wb-panel"><h3>詳細往績</h3>
      <p class="wb-panel-note">${enriched ? "分段、完成時間及官方原文均由 PDF 馬簿擷取。未能可靠拆分的欄位保留原文供覆核。" : "此賽日尚未匯入 PDF 詳細馬簿，以下為排位表基本往績。"}</p>
      <div class="wb-form-list">${rows.map(renderPastRun).join("")}</div>
    </section>`;
  }

  function renderPacePanel(enrichment) {
    const pace = state.racebook?.paceMap;
    if (!pace?.image) {
      return `<section class="wb-panel"><h3>預計走位圖</h3><p class="wb-panel-note">此賽日尚未提供官方走位圖。匯入包含附錄的完整 PDF 馬簿後便會顯示。</p></section>`;
    }
    return `<section class="wb-panel"><h3>官方預計走位圖</h3>
      <p class="wb-panel-note">原圖位於馬簿第 ${pace.page} 頁，涵蓋當日各場預計跑法。可點開放大閱讀。</p>
      <a href="${esc(pace.image)}" target="_blank" rel="noopener"><img class="wb-original-page" src="${esc(pace.image)}" alt="第 ${pace.page} 頁預計走位圖" loading="lazy"></a>
      <a class="wb-zoom-link" href="${esc(pace.image)}" target="_blank" rel="noopener">開啟原圖放大 ↗</a>
    </section>`;
  }

  function renderOriginalPanel(enrichment) {
    if (!state.racebook?.pages) {
      return `<section class="wb-panel"><h3>原始馬簿</h3><p class="wb-panel-note">此賽日尚未匯入 PDF，未有可核對的原頁。</p></section>`;
    }
    const page = enrichment?.page;
    const image = page ? state.racebook.pages[String(page)] : null;
    if (!image) return `<section class="wb-panel"><h3>原始馬簿</h3><p class="wb-panel-note">此匹馬的原頁影像暫時未能載入。</p></section>`;
    return `<section class="wb-panel"><h3>原始馬簿 · 第 ${page} 頁</h3>
      <p class="wb-panel-note">此頁由官方 PDF 原頁渲染，可核對綵衣、往績及各項標記。</p>
      <a href="${esc(image)}" target="_blank" rel="noopener"><img class="wb-original-page" src="${esc(image)}" alt="第 ${page} 頁原始馬簿" loading="lazy"></a>
      <a class="wb-zoom-link" href="${esc(image)}" target="_blank" rel="noopener">開啟整頁放大 ↗</a>
    </section>`;
  }

  function renderRunnerTab(race, entry, enrichment) {
    if (state.tab === "form") return renderFormPanel(entry, enrichment);
    if (state.tab === "stats") return renderStatPanel(entry);
    if (state.tab === "pace") return renderPacePanel(enrichment);
    if (state.tab === "original") return renderOriginalPanel(enrichment);
    return renderProfilePanel(race, entry, enrichment);
  }

  function renderRunnerDialog(adviceOnly = false) {
    const race = raceByNo(state.raceNo);
    const entry = runnerByNo(race, state.runnerNo);
    if (!race || !entry) return;
    const no = runnerNumber(entry);
    const advicePlan = computeBettingAdvice();
    const eng = window.GuayanBettingAdvice;
    const runnerAdvice = (eng?.deriveRunnerAdviceStatus && advicePlan)
      ? eng.deriveRunnerAdviceStatus({
        meeting: state.meeting,
        v9: state.v9,
        v10Shadow: state.v10Shadow,
        context: state.context,
        liveAdjust: state.liveAdjust,
        oddsFlow: state.oddsFlow,
      }, advicePlan, race.no, no)
      : null;
    const runnerAdviceHtml = (() => {
      if (!runnerAdvice) return "";
      const calShort = runnerAdvice.calibration?.shortLabel || "cal-v2.1 穩健 ~3x";
      if (runnerAdvice.activeItems.length) {
        const lines = runnerAdvice.items.map((it) => {
          const be = finite(it.odds) && it.odds > 1 ? ` · 打和 ${(100 / it.odds).toFixed(1)}%` : "";
          return `[${it.poolLabel}] ${it.selectionText} ${finite(it.odds) ? `@${it.odds.toFixed(1)}x` : ""}（校準 ${(it.pModel * 100).toFixed(1)}%${be} · ${formatSignedEv(it.ev)} → ${it.enabled ? `HK$${it.stakeHkd}` : "$0 已停用"}）`;
        }).join(" ｜ ");
        return `<div class="wb-runner-advice-strip is-bet" role="region" aria-label="單駒投注建議"><strong>${esc(calShort)} 核心正式出擊（HK$${runnerAdvice.totalStakeHkd}）</strong><span>${esc(lines)}</span></div>`;
      }
      if (runnerAdvice.adviceTier === "fill") {
        const fill = runnerAdvice.watch.find(w => w.adviceTier === "fill");
        return `<div class="wb-runner-advice-strip is-fill" role="region" aria-label="單駒投注建議"><strong>觀望 · 補位觀察 $0</strong><span>${esc(fill.poolLabel)} · ${esc(fill.selectionText)} · ${formatSignedEv(fill.ev)}</span></div>`;
      }
      if (runnerAdvice.driftGuarded) {
        return `<div class="wb-runner-advice-strip is-drift" role="region" aria-label="單駒投注建議"><strong>❄ ${esc(calShort)} 急冷避險（$0 觀察）</strong><span>臨場資金外流走冷，不逆市對撞。</span></div>`;
      }
      if (runnerAdvice.oddsCapped) {
        const capTxt = runnerAdvice.watch.find((w) => w.oddsCapped)?.reasons?.[1] || `賠率超出穩健 ~3x 上限（>${runnerAdvice.calibration?.winMaxOdds ?? 5}x 不追高）`;
        return `<div class="wb-runner-advice-strip is-capped" role="region" aria-label="單駒投注建議"><strong>🎯 ${esc(calShort)} 不追高攔截（$0）</strong><span>${esc(capTxt)}</span></div>`;
      }
      if (finite(runnerAdvice.odds) && finite(runnerAdvice.pCal)) {
        const be = finite(runnerAdvice.breakEvenProb) ? ` vs 打和 ${(runnerAdvice.breakEvenProb * 100).toFixed(1)}%` : "";
        const evTxt = finite(runnerAdvice.winEv) ? ` · 獨贏 EV ${runnerAdvice.winEv >= 0 ? "+" : ""}${(runnerAdvice.winEv * 100).toFixed(1)}%` : "";
        return `<div class="wb-runner-advice-strip is-skip" role="region" aria-label="單駒投注建議"><strong>${esc(calShort)} 觀望</strong><span>獨贏 ${runnerAdvice.odds.toFixed(1)}x · 校準 ${(runnerAdvice.pCal * 100).toFixed(1)}%${esc(be)}${esc(evTxt)}</span></div>`;
      }
      return "";
    })();
    const previewRunnerItems = !runnerAdvice?.items?.length
      ? (advicePlan?.snapshotPreview?.items || []).filter((it) => Number(it.raceNo) === Number(race.no) && (it.horses || []).includes(Number(no)))
      : [];
    const previewRunnerHtml = previewRunnerItems.length
      ? `<div class="wb-runner-advice-strip is-preview" role="region" aria-label="單駒最新快照預覽（唯讀參考）"><strong>最新快照基準預覽（唯讀 · 快照 ${esc(formatSnapshotHkTime(advicePlan?.snapshotPreview?.raceSnapshotAt?.[race.no]))}，非即時下單價）</strong><span>${esc(previewRunnerItems.map((it) => `${it.poolLabel} @${finite(it.odds) ? it.odds.toFixed(1) : "—"}x · 校準 ${(it.pModel * 100).toFixed(1)}% · ${formatSignedEv(it.ev)}（參考 HK$${it.stakeHkd}）`).join(" ｜ "))}</span></div>`
      : "";
    const liveHtml = runnerAdviceHtml + previewRunnerHtml + quoteNoticeHtml(advicePlan?.raceSummaries.find(r => r.raceNo === race.no)?.quoteFreshness?.notice);
    const liveSlot = adviceOnly && runnerDialog.querySelector("[data-runner-advice]");
    if (liveSlot) {
      liveSlot.innerHTML = liveHtml;
      return;
    }
    const enrichment = enrichmentFor(race.no, no);
    const info = modelForRunner(race, entry);
    const currentNote = runnerNoteFor(race.no, no);
    const tabs = [
      ["profile", "馬匹檔案"], ["form", "詳細往績"], ["stats", "場地騎練"], ["pace", "預計走位"], ["original", "原始馬簿"],
    ];
    runnerDialog.innerHTML = `<div class="wb-runner-sheet">
      <div class="wb-sheet-top">
        <strong>第 ${race.no} 場 · ${esc(runnerName(entry))}</strong>
        <div class="wb-sheet-top-actions">
          <button class="wb-button wb-button-small" type="button" data-wb-action="step-runner" data-delta="-1" title="快捷鍵 ←：上一匹">‹ 上一匹</button>
          <button class="wb-button wb-button-small" type="button" data-wb-action="step-runner" data-delta="1" title="快捷鍵 →：下一匹">下一匹 ›</button>
          <button class="wb-icon-button" type="button" data-wb-action="close-runner" aria-label="關閉馬匹詳情">×</button>
        </div>
      </div>
      <div class="wb-sheet-scroll" tabindex="-1">
        <section class="wb-horse-hero">
          <div class="wb-horse-hero-silk">${silkMarkup(entry, race.no, "hero")}</div>
          <div class="wb-horse-hero-copy">
            <p class="wb-eyebrow">${no} 號 · ${esc(runnerValue(entry, "code") || "")}</p>
            <h2 id="wb-runner-title">${esc(runnerName(entry))}</h2>
            <p>${personLinkHtml("jockey", runnerValue(entry, "jockey"))} · ${personLinkHtml("trainer", runnerValue(entry, "trainer"))}</p>
            <div class="wb-horse-tags">
              ${starButtonHtml(race.no, no, { label: true })}
              <span class="wb-pill">檔 ${esc(runnerValue(entry, "draw") ?? "—")}</span>
              <span class="wb-pill">${esc(runnerValue(entry, "weight") ?? "—")} 磅</span>
              <span class="wb-pill">評分 ${esc(runnerValue(entry, "rating") ?? "—")}</span>
              ${info.picked ? `<span class="wb-pill">${info.rank} · ${esc(info.model.kind === "top3" ? "模型三駒" : "評分前三")}</span>` : ""}
            </div>
          </div>
        </section>
        <div data-runner-advice>${liveHtml}</div>
        <div class="wb-note-box">
          <div class="wb-note-box-head">
            <strong>✎ 個人賽日筆記（僅存於本機）</strong>
            <span class="wb-note-status" id="wb-runner-note-status">${currentNote.trim() ? "已儲存" : "未填寫"}</span>
          </div>
          <textarea id="wb-runner-note" class="wb-note-input" data-race="${race.no}" data-no="${no}" maxlength="300" placeholder="記下試閘印象、走位預期或臨場觀察…">${esc(currentNote)}</textarea>
        </div>
        ${renderV102Diagnostics(race.no, no)}
        <div class="wb-tabs" role="tablist" aria-label="馬匹資料分類">
          ${tabs.map(([key, label]) => `<button type="button" id="wb-tab-${key}" role="tab" aria-selected="${state.tab === key}" data-wb-action="set-tab" data-tab="${key}">${label}</button>`).join("")}
        </div>
        ${tabs.map(([key]) => {
          const isActive = state.tab === key;
          const panelHtml = isActive
            ? (key === "form" ? renderFormPanel(entry, enrichment)
              : key === "stats" ? renderStatPanel(entry)
              : key === "pace" ? renderPacePanel(enrichment)
              : key === "original" ? renderOriginalPanel(enrichment)
              : renderProfilePanel(race, entry, enrichment))
            : "";
          return `<div class="wb-tabpanel" role="tabpanel" aria-labelledby="wb-tab-${key}" data-wb-panel="${key}" data-rendered="${isActive ? "1" : "0"}"${isActive ? ' tabindex="0"' : ' hidden="until-found"'}><div class="wb-tabpanel-body">${panelHtml}</div></div>`;
        }).join("")}
      </div>
    </div>`;
    const activeTabBtn = runnerDialog.querySelector(`[data-wb-action="set-tab"][data-tab="${state.tab}"]`);
    if (activeTabBtn && typeof activeTabBtn.scrollIntoView === "function") {
      try {
        activeTabBtn.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" });
      } catch (_) {}
    }
    if (!runnerDialog.open) {
      lastFocus = document.activeElement;
      runnerDialog.showModal();
      runnerDialog.querySelector(".wb-sheet-scroll")?.focus({ preventScroll: true });
    }
  }

  function switchRunnerDialogTab(tabKey) {
    const race = raceByNo(state.raceNo);
    const entry = runnerByNo(race, state.runnerNo);
    if (!race || !entry || !runnerDialog?.querySelectorAll) {
      state.tab = tabKey;
      renderRunnerDialog();
      return;
    }
    state.tab = tabKey;
    const enrichment = enrichmentFor(race.no, runnerNumber(entry));
    for (const btn of runnerDialog.querySelectorAll('[data-wb-action="set-tab"]')) {
      btn.setAttribute("aria-selected", String(btn.dataset.tab === tabKey));
    }
    for (const panel of runnerDialog.querySelectorAll("[data-wb-panel]")) {
      const key = panel.dataset.wbPanel;
      if (key === tabKey) {
        if (panel.dataset.rendered !== "1") {
          const body = panel.querySelector(".wb-tabpanel-body");
          if (body) {
            body.innerHTML = key === "form" ? renderFormPanel(entry, enrichment)
              : key === "stats" ? renderStatPanel(entry)
              : key === "pace" ? renderPacePanel(enrichment)
              : key === "original" ? renderOriginalPanel(enrichment)
              : renderProfilePanel(race, entry, enrichment);
          }
          panel.dataset.rendered = "1";
        }
        panel.removeAttribute("hidden");
        panel.setAttribute("tabindex", "0");
      } else {
        panel.setAttribute("hidden", "until-found");
        panel.removeAttribute("tabindex");
      }
    }
  }

  function openRunner(raceNo, no, tab = "profile") {
    state.raceNo = Number(raceNo);
    state.runnerNo = Number(no);
    state.tab = tab || "profile";
    if (!state.barrierTrials && state.sourceKind === "packaged" && state.date) {
      ensureLazyAsset("barrierTrials", state.date, meetingLoadSequence);
    }
    renderRunnerDialog();
  }

  function closeRunner() {
    if (runnerDialog.open) runnerDialog.close();
    lastFocus?.focus?.();
  }

  function renderFailure(error) {
    state.lastError = error;
    main.innerHTML = `<div class="wb-empty">
      <p class="wb-eyebrow">未能開啟工作台</p>
      <h1>資料暫時未能載入</h1>
      <p>${esc(error?.message || "未知錯誤")}</p>
      <button class="wb-button wb-button-primary" type="button" data-wb-action="reload">再試一次</button>
    </div>`;
  }

  function renderOverviewWithNotice(message) {
    state.view = "overview";
    state.raceNo = null;
    overview();
    const notice = document.createElement("div");
    notice.className = "wb-notice wb-notice-gold";
    notice.textContent = message;
    main.querySelector(".wb-page-head")?.after(notice);
  }

  function syncNavCurrent() {
    const links = document.querySelectorAll?.("[data-wb-nav]") || [];
    for (const link of links) {
      const targetView = link.dataset?.wbNav;
      const active = (targetView === "market" && state.view === "market")
        || (targetView === "overview" && state.view !== "market");
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute?.("aria-current");
    }
    const classicLink = document.getElementById("wb-classic-nav-link");
    if (classicLink && state.date) {
      const raceHash = state.view === "race" && state.raceNo
        ? `#/meetings/${encodeURIComponent(state.date)}/races/${encodeURIComponent(state.raceNo)}`
        : "";
      classicLink.href = `classic.html?meeting=${encodeURIComponent(state.date)}${raceHash}`;
    }
  }

  function mountPoolPanelForCurrentRace() {
    if (state.view !== "race" || !window.PoolPanel) return;
    const race = raceByNo(state.raceNo);
    const host = main?.querySelector?.("[data-pool-panel]");
    if (!race || !host) return;
    poolPanelHandle?.dispose?.();
    poolPanelHandle = window.PoolPanel.mount(host, {
      date: state.date,
      meetingId: state.meeting?.source?.meetingId,
      raceNo: race.no,
      race,
      poolSignals: state.poolSignals,
      poll: true,
      horseName: (no) => {
        const entry = race.entries.find((item) => runnerNumber(item) === Number(no));
        return entry ? runnerName(entry) : "";
      },
    });
  }

  function render() {
    if (!state.meeting) return;
    poolPanelHandle?.dispose?.();
    poolPanelHandle = null;
    if (state.view === "race") {
      if (state.sourceKind === "packaged" && state.date) {
        if (!state.poolSignals) ensureLazyAsset("poolSignals", state.date, meetingLoadSequence);
        if (!state.barrierTrials) ensureLazyAsset("barrierTrials", state.date, meetingLoadSequence);
      }
      renderRace(state.raceNo);
    } else if (state.view === "compare") renderCompare(state.raceNo);
    else if (state.view === "market") renderMarketView();
    else overview();
    mountPoolPanelForCurrentRace();
    renderRaceRail(computeBettingAdvice());
    syncNavCurrent();
    updateDocumentTitle();
  }

  function updateDocumentTitle() {
    const title = state.view === "race" && raceByNo(state.raceNo)
      ? `第 ${state.raceNo} 場 · ${raceTitle(raceByNo(state.raceNo))}`
      : `${shortDate(state.date)} 全日賽事`;
    document.title = `${title} · 谷研`;
  }

  function apiBase() {
    let configured = "";
    try { configured = localStorage.getItem(API_KEY) || ""; } catch (_) {}
    if (!configured) configured = window.GUAYAN_CONFIG?.apiBase || "";
    if (!configured && ["127.0.0.1", "localhost"].includes(location.hostname)) return "";
    return String(configured).replace(/\/+$/, "");
  }

  function explainMissingApi() {
    if (!apiBase() && location.protocol === "file:") {
      return "離線直接開啟時不能下載或解析新 PDF。請雙擊「啟動賽馬研究.command」開啟本機服務，或到「進階設定」填入已部署的 Cloud Run 網址。";
    }
    return "此網站尚未連接雲端解析服務。請到下方「進階設定」填入 Cloud Run 網址；已內置的賽日仍可離線查閱。";
  }

  function apiKey() {
    try { return localStorage.getItem(SERVICE_KEY) || window.GUAYAN_CONFIG?.apiKey || ""; } catch (_) {
      return window.GUAYAN_CONFIG?.apiKey || "";
    }
  }

  async function renderImportDialog() {
    const imports = await listImported();
    const currentDate = state.date || DEFAULT_DATE;
    importDialog.innerHTML = `<div class="wb-import-sheet">
      <div class="wb-import-title-row">
        <div><p class="wb-eyebrow">PDF 馬簿</p><h2 id="wb-import-title">取得或匯入馬簿</h2></div>
        <button class="wb-icon-button" type="button" data-wb-action="close-import" aria-label="關閉">×</button>
      </div>
      <p class="wb-sub">取得公開馬簿或選擇手機、電腦內的 PDF。完成後會自動加入賽日選單，並把已解析結果保存在這部裝置。</p>
      <div class="wb-import-method">
        <section class="wb-import-box">
          <h3>一鍵取得公開馬簿</h3>
          <p>從馬會公開網址取得中文版 PDF，交由解析服務整理。</p>
          <div class="wb-inline-form">
            <input id="wb-fetch-date" type="date" value="${esc(currentDate)}" aria-label="馬簿賽日">
            <button class="wb-button wb-button-primary" type="button" data-wb-action="fetch-racebook">取得並匯入</button>
          </div>
        </section>
        <section class="wb-import-box">
          <h3>手動選擇 PDF</h3>
          <p>適合已從馬會下載的排位馬簿。PDF 只在解析期間傳到服務，完成後暫存會清除。</p>
          <button class="wb-button wb-file-button" type="button">
            選擇 PDF 檔案
            <input id="wb-pdf-file" type="file" accept="application/pdf,.pdf" aria-label="選擇 PDF 馬簿">
          </button>
        </section>
      </div>
      <p id="wb-import-status" class="wb-import-status" role="status"></p>
      <section class="wb-import-box">
        <h3>本機已匯入</h3>
        <div class="wb-import-list">${imports.length ? imports.sort((a, b) => b.date.localeCompare(a.date)).map((item) => `
          <div class="wb-import-row">
            <div><strong>${esc(item.date)} · ${esc(venueName(item.meeting))}</strong><small>${esc(item.racebook?.coverage?.silks || 0)} 匹綵衣 · ${esc(item.sourceLabel || "本機匯入")}</small></div>
            <div class="wb-toolbar-group">
              <button class="wb-button wb-button-small" type="button" data-wb-action="open-imported" data-date="${esc(item.date)}">開啟</button>
              <button class="wb-button wb-button-small wb-button-danger" type="button" data-wb-action="delete-imported" data-date="${esc(item.date)}">刪除</button>
            </div>
          </div>`).join("") : `<p class="wb-panel-note">這部裝置尚未儲存其他匯入馬簿。</p>`}</div>
      </section>
      <details class="wb-advanced">
        <summary>進階設定 · 雲端解析服務</summary>
        <p>如工作台由 GitHub Pages 開啟，請填入 Cloud Run 的服務網址。留空則使用目前網站的同源服務。</p>
        <div class="wb-inline-form">
          <input id="wb-api-input" class="wb-field-input" type="url" inputmode="url" placeholder="https://your-service.run.app" value="${esc(apiBase())}">
          <button class="wb-button wb-button-small" type="button" data-wb-action="save-api">儲存網址</button>
        </div>
        <div class="wb-inline-form" style="margin-top:8px">
          <input id="wb-service-key" class="wb-field-input" type="password" autocomplete="off" placeholder="存取金鑰（服務未設定可留空）" value="${esc(apiKey())}">
        </div>
      </details>
    </div>`;
    if (!importDialog.open) importDialog.showModal();
  }

  function setImportStatus(message, error = false) {
    const node = document.getElementById("wb-import-status");
    if (node) {
      node.textContent = message;
      node.classList.toggle("wb-error", Boolean(error));
    }
  }

  async function apiRequest(path, options) {
    const base = apiBase();
    if (!base && location.protocol === "file:") throw new Error(explainMissingApi());
    let response;
    try {
      const headers = new Headers(options.headers || {});
      if (apiKey()) headers.set("X-Guayan-Api-Key", apiKey());
      response = await fetch(`${base}${path}`, { ...options, headers });
    } catch (_) {
      throw new Error("解析服務未能連接。請確認網路、服務網址，或改用本機啟動器開啟。");
    }
    let body = null;
    try { body = await response.json(); } catch (_) {}
    if (!response.ok || !body?.ok) throw new Error(body?.error || `解析服務回覆 HTTP ${response.status}`);
    return body;
  }

  async function persistImported(result, sourceLabel) {
    if (!result?.meeting || !result?.racebook) throw new Error("解析服務回傳的資料不完整。");
    const date = result.meeting.source?.meetingDate || result.racebook.meetingDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) throw new Error("未能識別馬簿賽日。");
    importedRaces(result.meeting).forEach(importedRaceNumber);
    await saveImported({
      date,
      savedAt: new Date().toISOString(),
      sourceLabel,
      meeting: result.meeting,
      racebook: result.racebook,
    });
    state.importedDates = (await listImported()).map((item) => item.date);
    fillSelect();
    setImportStatus(`已匯入 ${date}：${result.racebook.coverage?.silks || 0} 匹綵衣。`);
    notify(`${date} 馬簿已加入本機`);
    importDialog.close();
    await loadMeeting(date);
  }

  async function fetchRacebook() {
    const dateInput = document.getElementById("wb-fetch-date");
    const date = dateInput?.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) {
      setImportStatus("請先選擇賽日。", true);
      return;
    }
    const base = apiBase();
    if (!base && location.protocol === "file:") {
      setImportStatus(explainMissingApi(), true);
      return;
    }
    setImportStatus("正在取得公開馬簿並整理資料，請稍候…");
    try {
      const result = await apiRequest("/api/racebook/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date }),
      });
      await persistImported(result, "馬會公開 PDF");
    } catch (error) {
      setImportStatus(error.message || String(error), true);
    }
  }

  async function importPdf(file) {
    if (!file) return;
    if (file.size > 32 * 1024 * 1024) {
      setImportStatus("PDF 超過 32MB 上限。請確認選擇了完整的中文排位馬簿。", true);
      return;
    }
    const base = apiBase();
    if (!base && location.protocol === "file:") {
      setImportStatus(explainMissingApi(), true);
      return;
    }
    setImportStatus(`正在上傳及解析「${file.name}」…`);
    try {
      const result = await apiRequest("/api/racebook/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/pdf",
          "X-Racebook-Filename": encodeURIComponent(file.name),
        },
        body: await file.arrayBuffer(),
      });
      await persistImported(result, file.name);
    } catch (error) {
      setImportStatus(error.message || String(error), true);
    }
  }

  function handleClick(event) {
    const themeChoice = event.target?.closest?.("[data-theme-choice]");
    if (themeChoice?.dataset?.themeChoice) {
      const choice = themeChoice.dataset.themeChoice;
      if (typeof window.__setColorScheme === "function") window.__setColorScheme(choice);
      else {
        document.documentElement.dataset.theme = choice;
        saveTheme();
      }
      themeChoice.closest?.("[popover]")?.hidePopover?.();
      notify(choice === "system" ? "外觀已跟隨系統" : `外觀已切換為${choice === "dark" ? "護眼深色" : "清晰淺色"}`);
      return;
    }
    const fontChoice = event.target?.closest?.("[data-font-scale-choice]");
    if (fontChoice?.dataset?.fontScaleChoice) {
      const choice = fontChoice.dataset.fontScaleChoice === "large" ? "large" : "normal";
      if (typeof window.__setFontScale === "function") window.__setFontScale(choice);
      else {
        document.documentElement.dataset.text = choice;
        document.documentElement.dataset.fontScale = choice;
        saveText();
      }
      fontChoice.closest?.("[popover]")?.hidePopover?.();
      notify(`字級已切換為${choice === "large" ? "大字舒適" : "標準字級"}`);
      return;
    }
    const button = event.target.closest("[data-wb-action]");
    if (!button) return;
    const action = button.dataset.wbAction;
    if (action === "home") {
      state.view = "overview";
      state.raceNo = null;
      state.compare = [];
      setHash("#overview");
      render();
    } else if (action === "reload") {
      loadMeeting(requestedDate).catch(renderFailure);
    } else if (action === "open-import") {
      renderImportDialog().catch(renderFailure);
    } else if (action === "close-import") {
      importDialog.close();
    } else if (action === "toggle-theme") {
      const resolved = typeof window.__getThemeState === "function"
        ? window.__getThemeState().resolvedTheme
        : document.documentElement.dataset.theme;
      const next = resolved === "dark" ? "light" : "dark";
      if (typeof window.__setColorScheme === "function") window.__setColorScheme(next);
      else {
        document.documentElement.dataset.theme = next;
        saveTheme();
      }
    } else if (action === "toggle-text") {
      const large = document.documentElement.dataset.text !== "large";
      const next = large ? "large" : "normal";
      if (typeof window.__setFontScale === "function") window.__setFontScale(next);
      else {
        document.documentElement.dataset.text = next;
        document.documentElement.dataset.fontScale = next;
        saveText();
      }
      document.querySelector('[data-wb-action="toggle-text"]')?.setAttribute("aria-pressed", String(large));
    } else if (action === "open-search") {
      openSearchDialog("");
    } else if (action === "close-search") {
      searchDialog?.close?.();
    } else if (action === "open-person") {
      if (runnerDialog?.open) runnerDialog.close();
      openPersonDialog(button.dataset.role || "jockey", button.dataset.name || "");
    } else if (action === "close-person") {
      personDialog?.close?.();
    } else if (action === "open-runner-from-search") {
      searchDialog?.close?.();
      openRunner(button.dataset.race, button.dataset.no, "profile");
    } else if (action === "open-runner-from-person") {
      personDialog?.close?.();
      openRunner(button.dataset.race, button.dataset.no, "profile");
    } else if (action === "jump-next-race") {
      jumpToNextRace();
    } else if (action === "step-race") {
      stepRace(Number(button.dataset.delta) || 1);
    } else if (action === "step-runner") {
      stepRunnerInDialog(Number(button.dataset.delta) || 1);
    } else if (action === "manual-refresh") {
      button.classList?.add?.("is-busy");
      Promise.resolve(refreshLiveAdvice({ force: true }))
        .then(() => notify("已更新最新盤口與建議"))
        .finally(() => button.classList?.remove?.("is-busy"));
    } else if (action === "set-overview-tab") {
      switchOverviewTab(button.dataset.overviewTab);
    } else if (action === "race-filter") {
      state.raceFilter = button.dataset.filter || "all";
      refreshRaceGridInPlace();
    } else if (action === "toggle-star") {
      event.stopPropagation?.();
      const rno = Number(button.dataset.race);
      const hno = Number(button.dataset.no);
      const starred = toggleRunnerStar(rno, hno);
      updateStarButtonsInPlace(rno, hno, starred);
      notify(starred ? `已將 R${rno} #${hno} 加入心水` : `已取消 R${rno} #${hno} 心水標記`);
    } else if (action === "copy-shortlist" || action === "copy-shortlist-combined") {
      const text = formatShortlistText({ includeAdvice: action === "copy-shortlist-combined" });
      if (!text) return notify("尚未標記任何心水馬或筆記");
      return copyPlainText(text, action === "copy-shortlist-combined" ? "已複製心水筆記＋模型建議" : "已複製個人心水筆記");
    } else if (action === 'jump-race') {
      switchOverviewTab("races");
      const card = main.querySelector(`[data-race-card="${CSS.escape(button.dataset.race)}"]`);
      card?.focus({preventScroll: true});
      card?.scrollIntoView({block: 'start'});
    } else if (action === "open-race") {
      state.view = "race";
      state.raceNo = Number(button.dataset.race);
      state.compare = [];
      state.picksOnly = false;
      state.starredOnly = false;
      setHash(`#race/${state.raceNo}`);
      render();
      main.focus({ preventScroll: true });
    } else if (action === "open-runner") {
      openRunner(button.dataset.race, button.dataset.no, button.dataset.tab || "profile");
      if (button.dataset.focusTrials === "1") {
        runnerDialog.querySelector("#wb-runner-trials-section")?.scrollIntoView?.({ block: "start" });
      }
    } else if (action === "close-runner") {
      closeRunner();
    } else if (action === "set-tab") {
      switchRunnerDialogTab(button.dataset.tab);
    } else if (action === "set-trial-window") {
      const days = Number(button.dataset.window);
      state.trialWindowDays = window.GuayanBarrierTrials?.normalizeWindowDays
        ? window.GuayanBarrierTrials.normalizeWindowDays(days)
        : ([60, 90, 180].includes(days) ? days : 60);
      renderRunnerDialog();
      runnerDialog.querySelector("#wb-runner-trials-section")?.scrollIntoView?.({ block: "nearest" });
    } else if (action === "overview-filter") {
      state.overviewFilter = button.dataset.filter || "all";
      refreshModelOverviewInPlace();
    } else if (action === "sort-table") {
      sortRunnerTableInPlace(button);
    } else if (action === "set-race-mode") {
      state.raceMode = button.dataset.mode;
      render();
    } else if (action === "compare-picks") {
      const race = raceByNo(button.dataset.race);
      state.raceNo = race?.no || Number(button.dataset.race);
      state.compare = modelForRace(race).picks.map(runnerNumber).slice(0, MAX_COMPARE);
      state.view = "compare";
      setHash(`#compare/${state.raceNo}`);
      render();
    } else if (action === "open-compare") {
      state.raceNo = Number(button.dataset.race);
      state.view = "compare";
      setHash(`#compare/${state.raceNo}`);
      render();
    } else if (action === "clear-compare") {
      state.compare = [];
      render();
    } else if (action === "fetch-racebook") {
      fetchRacebook();
    } else if (action === "save-api") {
      const value = document.getElementById("wb-api-input")?.value.trim() || "";
      const serviceKey = document.getElementById("wb-service-key")?.value.trim() || "";
      try {
        localStorage.setItem(API_KEY, value);
        localStorage.setItem(SERVICE_KEY, serviceKey);
      } catch (_) {}
      setImportStatus(value ? "已儲存解析服務網址。" : "已清除自訂網址，將使用預設服務。");
    } else if (action === "open-imported") {
      const date = button.dataset.date;
      importDialog.close();
      loadMeeting(date).catch(renderFailure);
    } else if (action === "advice-mode") {
      state.advice.mode = button.dataset.mode;
      saveAdvicePrefs();
      refreshAdviceInPlace();
    } else if (action === "advice-min-races") {
      const n = Number(button.dataset.minRaces);
      if ([0, 3, 5, 7].includes(n)) {
        state.advice.minRaces = n;
        saveAdvicePrefs();
        refreshAdviceInPlace();
      }
    } else if (action === "advice-pool") {
      state.advice.poolFilter = button.dataset.pool;
      saveAdvicePrefs();
      refreshAdviceInPlace();
    } else if (action === "advice-view") {
      state.advice.viewMode = button.dataset.view === "table" ? "table" : "grouped";
      saveAdvicePrefs();
      refreshAdviceInPlace();
    } else if (action === "advice-selected-only") {
      state.advice.selectedOnly = !state.advice.selectedOnly;
      saveAdvicePrefs();
      refreshAdviceInPlace();
    } else if (action === "advice-switch-only") {
      state.advice.switchOnly = !state.advice.switchOnly;
      saveAdvicePrefs();
      refreshAdviceInPlace();
    } else if (action === "advice-reset") {
      state.advice.disabledIds = {};
      saveAdvicePrefs();
      refreshAdviceInPlace();
      notify("已重設全部建議勾選");
    } else if (action === 'all-picks' || action === 'clear-picks') {
      updateShareSelection(action === 'all-picks');
    } else if (action === "preview-picks") {
      const field = document.getElementById("wb-picks-text");
      showPicksPreview(field, field.hidden);
    } else if (action === 'copy-picks' || action === 'share-picks' || action === 'select-picks-text') {
      const field = document.getElementById("wb-picks-text");
      if (!field?.value) {
        return;
      }
      if (action === 'share-picks') {
        return sharePicks(field);
      }
      if (action === 'copy-picks') {
        const partial = shareSelection && shareSelection.size !== state.meeting.races.length;
        return copyPlainText(field.value, partial ? '已複製所選場次' : '已複製全日三駒', field);
      }
      field.focus();
      field.select();
    } else if (action === "advice-copy") {
      const plan = computeBettingAdvice();
      if (plan && window.GuayanBettingAdvice) {
        const text = window.GuayanBettingAdvice.formatAdviceSlipText(plan);
        return copyPlainText(text, "已複製純文字注單");
      }
    } else if (action === "delete-imported") {
      const date = button.dataset.date;
      if (!window.confirm(`確定刪除本機已儲存的 ${date} 馬簿嗎？`)) return;
      removeImported(date).then(async () => {
        state.importedDates = (await listImported()).map((item) => item.date);
        fillSelect();
        await renderImportDialog();
        setImportStatus(`${date} 已從本機刪除。`);
        if (state.date === date && state.sourceKind === "imported") {
          importDialog.close();
          await loadMeeting(packageDates().includes(date) ? date : DEFAULT_DATE);
        }
      }).catch((error) => setImportStatus(error.message, true));
    }
  }

  function handleChange(event) {
    const target = event.target;
    if (target === select) {
      const date = target.value;
      state.date = date;
      state.view = "overview";
      state.raceNo = null;
      setHash("#overview");
      loadMeeting(date).catch(renderFailure);
    } else if (target.name === 'share-race' || target.name === 'share-format') {
      if (target.name === 'share-format') {
        numbersOnly = target.value === 'numbers';
      }
      updateShareSelection();
    } else if (target.id === "wb-sort") {
      state.sort = target.value;
      render();
    } else if (target.id === "wb-picks-only") {
      state.picksOnly = target.checked;
      render();
    } else if (target.id === "wb-starred-only") {
      state.starredOnly = target.checked;
      render();
    } else if (target.matches?.("[data-wb-compare]")) {
      const no = Number(target.dataset.wbCompare);
      if (target.checked) {
        if (state.compare.length >= MAX_COMPARE) {
          target.checked = false;
          notify(`最多比較 ${MAX_COMPARE} 匹馬`);
        } else if (!state.compare.includes(no)) state.compare.push(no);
      } else {
        state.compare = state.compare.filter((item) => item !== no);
      }
      render();
    } else if (target.id === "wb-advice-budget") {
      const val = Math.max(50, Math.min(50000, Math.floor(Number(target.value) || 500)));
      state.advice.budget = val;
      saveAdvicePrefs();
      refreshAdviceInPlace();
    } else if (target.matches?.("[data-wb-advice-toggle]")) {
      const id = target.dataset.wbAdviceToggle;
      if (target.checked) delete state.advice.disabledIds[id];
      else state.advice.disabledIds[id] = true;
      saveAdvicePrefs();
      refreshAdviceInPlace();
    } else if (target.matches?.("[data-wb-advice-race-toggle]")) {
      const rno = Number(target.dataset.wbAdviceRaceToggle);
      const plan = computeBettingAdvice();
      if (plan) {
        for (const it of plan.items) {
          if (Number(it.raceNo) !== rno) continue;
          if (target.checked) delete state.advice.disabledIds[it.id];
          else state.advice.disabledIds[it.id] = true;
        }
        saveAdvicePrefs();
        refreshAdviceInPlace();
      }
    } else if (target.id === "wb-pdf-file" && target.files?.[0]) {
      importPdf(target.files[0]);
    }
  }

  let noteSaveTimer = null;
  function handleInput(event) {
    const target = event.target;
    if (!target) return;
    if (target.id === "wb-search-input") {
      const results = document.getElementById("wb-search-results");
      if (results) results.innerHTML = renderSearchResultsHtml(target.value);
    } else if (target.id === "wb-runner-note") {
      const rno = Number(target.dataset.race);
      const hno = Number(target.dataset.no);
      const status = document.getElementById("wb-runner-note-status");
      if (status) status.textContent = "儲存中…";
      clearTimeout(noteSaveTimer);
      noteSaveTimer = setTimeout(() => {
        const saved = setRunnerNote(rno, hno, target.value);
        if (status) status.textContent = saved.trim() ? "已儲存" : "未填寫";
      }, 220);
    }
  }

  function isEditableTarget(el) {
    if (!el) return false;
    const tag = String(el.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  }

  function handleKeydown(event) {
    if (!state.meeting) return;
    if ((event.metaKey || event.ctrlKey) && String(event.key || "").toLowerCase() === "k") {
      event.preventDefault();
      openSearchDialog("");
      return;
    }
    if (isEditableTarget(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "/") {
      event.preventDefault();
      openSearchDialog("");
    } else if (event.key === "n" || event.key === "N") {
      if (!runnerDialog?.open && !searchDialog?.open && !personDialog?.open && !importDialog?.open) {
        event.preventDefault();
        jumpToNextRace();
      }
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const delta = event.key === "ArrowRight" ? 1 : -1;
      if (runnerDialog?.open) {
        if (!event.target?.closest?.('[role="tab"]')) {
          event.preventDefault();
          stepRunnerInDialog(delta);
        }
      } else if (state.view === "race" && !searchDialog?.open && !personDialog?.open && !importDialog?.open) {
        event.preventDefault();
        stepRace(delta);
      }
    } else if (state.view === "overview" && !runnerDialog?.open && !searchDialog?.open && !personDialog?.open && !importDialog?.open) {
      if (event.key === "1") switchOverviewTab("races");
      else if (event.key === "2") switchOverviewTab("advice");
      else if (event.key === "3") switchOverviewTab("models");
    }
  }

  function attachDialogBackdropFallback(dialogEl, onClose) {
    if (!dialogEl) return;
    const hasNativeClosedBy = typeof window.HTMLDialogElement !== "undefined"
      && "closedBy" in window.HTMLDialogElement.prototype;
    if (hasNativeClosedBy) return;
    dialogEl.addEventListener("click", (event) => {
      if (event.target !== dialogEl) return;
      if (typeof dialogEl.getBoundingClientRect === "function") {
        const rect = dialogEl.getBoundingClientRect();
        const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height
          && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
        if (inside) return;
      }
      onClose();
    });
  }

  function initResponsiveChrome() {
    const header = document.getElementById("wb-topbar");
    const inner = document.getElementById("wb-topbar-inner");
    const menu = document.getElementById("wb-site-menu");
    if (header && inner && menu && typeof window.ResizeObserver === "function") {
      let lastCollapsedWidth = 0;
      const syncNavLayout = () => {
        const isWideNow = header.classList.contains("is-wide");
        if (!isWideNow && inner.clientWidth <= lastCollapsedWidth) return;
        const wasOpen = Boolean(menu.matches?.(":popover-open"));
        header.classList.add("is-measuring", "is-wide");
        const fits = header.clientWidth >= 900 && inner.scrollWidth <= inner.clientWidth + 1;
        header.classList.toggle("is-wide", fits);
        if (fits) {
          menu.removeAttribute("popover");
        } else {
          lastCollapsedWidth = inner.clientWidth;
          menu.setAttribute("popover", "auto");
          if (wasOpen && typeof menu.showPopover === "function") {
            try { menu.showPopover(); } catch (_) {}
          }
        }
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => header.classList.remove("is-measuring"));
        } else {
          header.classList.remove("is-measuring");
        }
      };
      const ro = new window.ResizeObserver(syncNavLayout);
      ro.observe(header);
      syncNavLayout();
    }

    const supportsScrollState = Boolean(window.CSS?.supports?.("container-type", "scroll-state"));
    if (header && !supportsScrollState) {
      let lastY = window.scrollY || 0;
      window.addEventListener("scroll", () => {
        const maxScroll = Math.max(0, (document.documentElement?.scrollHeight || 0) - (window.innerHeight || 0));
        const y = Math.max(0, Math.min(window.scrollY || 0, maxScroll));
        if (y === lastY) return;
        header.classList.toggle("is-hidden", y > lastY && y > (header.offsetHeight || 56));
        lastY = y;
      }, { passive: true });
    }
  }

  function boot() {
    applyPreferences();
    initResponsiveChrome();
    state.manifest = window.MEETINGS_MANIFEST?.meetings || [];
    document.addEventListener("click", handleClick);
    document.addEventListener("change", handleChange);
    document.addEventListener("input", handleInput);
    document.addEventListener("keydown", handleKeydown);
    window.addEventListener("popstate", syncRoute);
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("storage", event => {
      if (!state.date) return;
      if (event.key === adviceStorageKey(state.date)) {
        state.advice.loadedDate = null;
        invalidateAdviceCache();
        refreshAdviceInPlace();
      } else if (event.key === shortlistStorageKey(state.date)) {
        state.shortlistLoadedDate = null;
        ensureShortlistLoaded();
        render();
      }
    });
    main?.addEventListener?.("beforematch", (event) => {
      const ovPanel = event.target?.closest?.("[data-wb-overview-panel]");
      if (ovPanel?.dataset?.wbOverviewPanel && ovPanel.dataset.wbOverviewPanel !== state.overviewTab) {
        switchOverviewTab(ovPanel.dataset.wbOverviewPanel);
      }
    });
    attachDialogBackdropFallback(runnerDialog, closeRunner);
    attachDialogBackdropFallback(importDialog, () => importDialog.close());
    attachDialogBackdropFallback(searchDialog, () => searchDialog.close());
    attachDialogBackdropFallback(personDialog, () => personDialog.close());
    runnerDialog.addEventListener("close", () => {
      runnerDialog.returnValue = "";
    });
    importDialog.addEventListener("close", () => {
      importDialog.returnValue = "";
    });
    searchDialog?.addEventListener?.("close", () => {
      searchDialog.returnValue = "";
      lastFocus?.focus?.();
    });
    personDialog?.addEventListener?.("close", () => {
      personDialog.returnValue = "";
      lastFocus?.focus?.();
    });
    runnerDialog.addEventListener("keydown", (event) => {
      const tab = event.target?.closest?.('[role="tab"]');
      if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const list = tab.closest('[role="tablist"]');
      const tabs = [...(list?.querySelectorAll?.('[role="tab"]') || [])];
      if (!tabs.length) return;
      event.preventDefault();
      const idx = tabs.indexOf(tab);
      const next = event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (idx + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      tabs[next]?.click?.();
      const selector = tabs[next]?.dataset?.tab
        ? `[data-wb-action="set-tab"][data-tab="${tabs[next].dataset.tab}"]`
        : (tabs[next]?.dataset?.window ? `[data-wb-action="set-trial-window"][data-window="${tabs[next].dataset.window}"]` : null);
      if (selector) runnerDialog.querySelector(selector)?.focus?.();
    });
    runnerDialog.addEventListener("beforematch", (event) => {
      const panel = event.target?.closest?.("[data-wb-panel]");
      if (panel?.dataset?.wbPanel && panel.dataset.wbPanel !== state.tab) {
        switchRunnerDialogTab(panel.dataset.wbPanel);
      }
    });
    const urlDate = new URL(location.href).searchParams.get("meeting");
    const routeDate = location.hash.match(/^#\/meetings\/(\d{4}-\d{2}-\d{2})/)?.[1];
    const initialDate = [urlDate, routeDate].find((date) => /^\d{4}-\d{2}-\d{2}$/.test(date || ""))
      || [...packageDates()].sort().at(-1)
      || DEFAULT_DATE;
    state.view = routeFromHash().view;
    state.raceNo = routeFromHash().raceNo || null;
    state.runnerNo = routeFromHash().runnerNo || null;
    const startLoading = () => {
      loadMeeting(initialDate).catch(renderFailure);
      // loadMeeting already reads the requested import. The index only populates the selector.
      listImported().catch(() => []).then(records => {
        state.importedDates = records.map(item => item.date);
        fillSelect();
      });
    };
    const isLoginLocked = () => Boolean(
      document.documentElement?.classList?.contains?.("dhr-locked")
    );
    if (!isLoginLocked()) {
      startLoading();
    } else {
      let started = false;
      let observer = null;
      const tryStart = () => {
        if (started || isLoginLocked()) return;
        started = true;
        window.removeEventListener?.("dhr-unlocked", tryStart);
        observer?.disconnect?.();
        observer = null;
        startLoading();
      };
      window.addEventListener?.("dhr-unlocked", tryStart);
      if (typeof window.MutationObserver === "function" && document.documentElement) {
        observer = new window.MutationObserver(tryStart);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      }
    }
  }

  window.GuayanWorkbench = Object.freeze({
    state,
    normalizeImportedMeeting,
    modelForRace,
    officialGearFor,
    pairedWinLabel,
    gearLabel,
    renderRunnerTable,
    sortRunnerTableInPlace,
    renderModelOverviewPanel,
    renderRunnerModelCard,
    renderStructuralScoreCard,
    renderOfficialTrialsPanel,
    renderSameOwnerPanel,
    runnerTrialsFor,
    raceModelTableFor,
    renderConfirmationPanel,
    renderPostraceScorecard,
    renderFocusStrip,
    computeBettingAdvice,
    renderBettingAdvicePanel,
    conditionPrepFor,
    renderConditionPrepCard,
    computeFocusRunners,
    computeQuinellaSynergy,
    postraceForRace,
    oddsFlowFor,
    liveAdjustFor,
    renderMarketView,
    v9For,
    v10For,
    marketWinFor,
    getImported,
    saveImported,
    removeImported,
    listImported,
    invalidateAdviceCache,
    computeMeetingSchedule,
    searchMeeting,
    personMeetingSummary,
    toggleRunnerStar,
    setRunnerNote,
    isRunnerStarred,
    runnerNoteFor,
    formatShortlistText,
    switchOverviewTab,
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
