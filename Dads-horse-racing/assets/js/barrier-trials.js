/* Pure, deterministic official barrier-trial view engine shared by workbench.html & classic.html. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.GuayanBarrierTrials = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VALID_WINDOWS = Object.freeze([60, 90, 180]);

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

  function normBrand(code) {
    if (!code) return null;
    const s = String(code).trim().toUpperCase();
    const m = s.match(/([A-Z]\d{3})$/);
    return m ? m[1] : (s || null);
  }

  function normSurface(raw) {
    const t = String(raw || "").trim().toUpperCase();
    if (!t) return null;
    if (t.includes("AWT") || t.includes("ALL_WEATHER") || t.includes("全天候") || t.includes("泥")) return "AWT";
    if (t.includes("TURF") || t.includes("草")) return "TURF";
    return null;
  }

  function normVenue(raw) {
    const t = String(raw || "").trim().toUpperCase();
    if (!t) return null;
    if (t === "ST" || t.includes("沙田")) return "ST";
    if (t === "HV" || t.includes("跑馬地") || t.includes("快活谷")) return "HV";
    if (t === "CH" || t.includes("從化")) return "CH";
    return null;
  }

  function parseGearActive(raw) {
    if (!raw) return [];
    if (typeof raw === "object" && Array.isArray(raw.active)) {
      return raw.active.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
    }
    const s = String(raw).trim();
    if (!s || s === "-" || s === "—" || s === "無配備" || s === "未提供") return [];
    return [...new Set(
      s.split(/[\s/,+]+/)
        .map((tok) => tok.replace(/[0-9]+$/g, "").trim().toUpperCase())
        .filter((tok) => tok && tok !== "-" && !tok.endsWith("-"))
    )];
  }

  function computeGearDiff(trialGear, raceGear) {
    const a = new Set(parseGearActive(trialGear));
    const b = new Set(parseGearActive(raceGear));
    if (!a.size && !b.size) return { changed: false, label: null, added: [], removed: [] };
    const added = [...b].filter((x) => !a.has(x));
    const removed = [...a].filter((x) => !b.has(x));
    if (!added.length && !removed.length) return { changed: false, label: "配備相同", added: [], removed: [] };
    const parts = [];
    if (added.length) parts.push(`今加 ${added.join("/")}`);
    if (removed.length) parts.push(`今除 ${removed.join("/")}`);
    return { changed: true, label: parts.join(" · "), added, removed };
  }

  function formatPositionGain(gain) {
    if (!finite(gain)) return null;
    if (gain > 0) return `追進 +${gain}`;
    if (gain < 0) return `退後 ${gain}`;
    return "守位 0";
  }

  function normalizeWindowDays(days) {
    const n = Number(days);
    return VALID_WINDOWS.includes(n) ? n : 60;
  }

  /**
   * 單一真實來源：供新工作台與經典頁共用。
   * 確保按鈕次數、最近兩次摘要、完整試閘列表完全共用同一篩選與五態狀態機。
   */
  function getRunnerTrials(registry, race, entry, opts = {}) {
    const windowDays = normalizeWindowDays(opts.windowDays ?? 60);
    const meetingDate = String(opts.meetingDate || registry?.meetingDate || "");
    const raceNo = Number(race?.no ?? race?.raceNo ?? opts.raceNo ?? 0);
    const horseNo = Number(fieldVal(entry, "no") ?? entry?.no ?? opts.horseNo ?? 0);
    const entryBrand = normBrand(fieldVal(entry, "code") ?? entry?.code ?? opts.brand);
    const raceVenue = normVenue(opts.venueCode || opts.venue || race?.venue);
    const raceSurface = normSurface(opts.surface || fieldVal(race, "surface") || race?.surface || race?.track);
    const raceDistance = Number(opts.distanceM || fieldVal(race, "distanceM") || race?.distanceM || race?.distance || 0) || null;
    const raceJockey = String(opts.jockey || fieldVal(entry, "jockey") || entry?.jockey || "").trim();
    const raceGear = opts.gear ?? fieldVal(entry, "gear") ?? entry?.gear ?? null;

    const pdfSameDistanceWins = Array.isArray(entry?.sameDistanceTrialWins) ? entry.sameDistanceTrialWins : [];

    if (!registry || !meetingDate || registry.meetingDate !== meetingDate) {
      return {
        status: "unavailable",
        statusLabel: "未載入官方試閘資料",
        countDisplay: "—",
        buttonLabel: "試閘 —",
        windowDays,
        completedCount: 0,
        withdrawnCount: 0,
        totalShownCount: 0,
        horseId: null,
        identityStatus: "unavailable",
        identityNote: "此賽日尚未載入官方試閘明細資產",
        coverageStart: null,
        coverageEnd: null,
        coverageComplete: false,
        retrospective: false,
        trials: [],
        recentTwo: [],
        pdfSameDistanceWins,
      };
    }

    const src = registry.source || {};
    const coverageStart = src.coverageStart || null;
    const coverageEnd = src.coverageEnd || null;
    const coverageComplete = Boolean(src.coverageComplete);
    const runner = registry.races?.[String(raceNo)]?.runners?.[String(horseNo)] || null;
    const runnerBrand = normBrand(runner?.brand);
    const brandConflict = Boolean(entryBrand && runnerBrand && entryBrand !== runnerBrand);

    if (!runner || runner.identityStatus !== "verified" || !runner.horseId || brandConflict) {
      const note = brandConflict
        ? `排位烙號（${entryBrand}）與試閘快取（${runnerBrand}）不符，不套用同號馬資料`
        : (runner?.identityNote || "排位表未核實完整馬匹 ID，不依馬名猜配試閘紀錄");
      return {
        status: "identity_unverified",
        statusLabel: "馬匹身份待核實",
        countDisplay: "身份待核實",
        buttonLabel: "試閘 待核實",
        windowDays,
        completedCount: 0,
        withdrawnCount: 0,
        totalShownCount: 0,
        horseId: null,
        identityStatus: brandConflict ? "mismatch" : (runner?.identityStatus || "unverified"),
        identityNote: note,
        coverageStart,
        coverageEnd,
        coverageComplete,
        retrospective: Boolean(registry.retrospective),
        trials: [],
        recentTwo: [],
        pdfSameDistanceWins,
      };
    }

    const rawTrials = Array.isArray(runner.trials) ? runner.trials : [];
    const filtered = rawTrials
      .filter((t) => {
        if (!t || !t.trialDate || t.trialDate >= meetingDate) return false;
        const d = Number(t.daysBeforeMeeting);
        return Number.isFinite(d) && d >= 1 && d <= windowDays;
      })
      .sort((a, b) => String(b.trialDate).localeCompare(String(a.trialDate)) || Number(b.batchNo || 0) - Number(a.batchNo || 0))
      .map((t) => {
        const withdrawn = Boolean(t.withdrawn);
        const tVenue = normVenue(t.venueCode || t.track);
        const tSurface = normSurface(t.surface || t.track);
        const tDist = Number(t.distanceM || 0) || null;
        const tJockey = String(t.jockey || "").trim();
        const sameVenue = Boolean(raceVenue && tVenue && raceVenue === tVenue);
        const sameSurface = Boolean(raceSurface && tSurface && raceSurface === tSurface);
        const sameDistance = Boolean(raceDistance && tDist && raceDistance === tDist);
        const sameJockey = Boolean(raceJockey && tJockey && raceJockey === tJockey);
        const gearDiff = computeGearDiff(t.gearTokens || t.gear, raceGear);
        const posArr = Array.isArray(t.runningPositions) ? t.runningPositions : [];
        const posGain = finite(t.positionGain) ? t.positionGain : (posArr.length >= 2 ? posArr[0] - posArr[posArr.length - 1] : null);
        const tags = [];
        if (sameSurface) tags.push("同場地");
        if (sameDistance) tags.push("同程");
        if (sameJockey) tags.push("同騎師");
        if (t.postLastRun === true) tags.push("上仗後新試");
        if (t.daysBeforeMeeting >= 7 && t.daysBeforeMeeting <= 21) tags.push("賽前黃金窗");
        if (gearDiff.changed && gearDiff.label) tags.push(gearDiff.label);

        return {
          ...t,
          withdrawn,
          sameVenue,
          sameSurface,
          sameDistance,
          sameJockey,
          gearDiff,
          positionGain: posGain,
          positionGainLabel: formatPositionGain(posGain),
          tags,
          displayTrack: t.track || "欄位未提供",
          displayDistance: tDist ? `${tDist}米` : "欄位未提供",
          displayGoing: t.going || "欄位未提供",
          displayJockey: tJockey || "欄位未提供",
          displayTrainer: t.trainer || "欄位未提供",
          displayDraw: t.draw != null ? String(t.draw) : "欄位未提供",
          displayGear: t.gear ? String(t.gear) : "無／未提供",
          displayPositions: posArr.length ? posArr.join("→") : (withdrawn ? "—" : "欄位未提供"),
          displayPlacing: withdrawn
            ? "試閘退出"
            : (t.placing != null ? `第 ${t.placing}/${t.fieldSize || "?"} 名` : "欄位未提供"),
          displayTime: t.finishTime || (withdrawn ? "—" : "欄位未提供"),
          displayMargin: t.margin || (t.placing === 1 ? "頭馬" : "—"),
          displayComment: t.comment || "欄位未提供",
        };
      });

    const completed = filtered.filter((t) => !t.withdrawn && t.placing != null);
    const withdrawn = filtered.filter((t) => t.withdrawn);
    const recentTwo = filtered.slice(0, 2);

    let status;
    let statusLabel;
    let countDisplay;
    let buttonLabel;
    if (completed.length > 0 || withdrawn.length > 0) {
      status = "verified_records";
      statusLabel = coverageComplete
        ? `已核實官方紀錄（涵蓋至 ${coverageEnd || "最新"}）`
        : `資料只更新至 ${coverageEnd || "未知"}`;
      countDisplay = withdrawn.length
        ? `${completed.length} 次（另 ${withdrawn.length} 退）`
        : `${completed.length} 次`;
      buttonLabel = `試閘 ${completed.length}次`;
    } else if (coverageComplete) {
      status = "verified_zero";
      statusLabel = `已核實無紀錄（近 ${windowDays} 日 0 次，涵蓋至 ${coverageEnd}）`;
      countDisplay = "0 次";
      buttonLabel = "試閘 0次";
    } else {
      status = "partial_coverage";
      statusLabel = `資料只更新至 ${coverageEnd || "未知"}（未見紀錄，不等於零次）`;
      countDisplay = `至 ${coverageEnd || "—"} 未見`;
      buttonLabel = "試閘 待更新";
    }

    return {
      status,
      statusLabel,
      countDisplay,
      buttonLabel,
      windowDays,
      completedCount: completed.length,
      withdrawnCount: withdrawn.length,
      totalShownCount: filtered.length,
      horseId: runner.horseId,
      brand: runner.brand,
      identityStatus: "verified",
      identityNote: null,
      prevRaceDate: runner.prevRaceDate || null,
      coverageStart,
      coverageEnd,
      coverageComplete,
      retrospective: Boolean(registry.retrospective),
      trials: filtered,
      recentTwo,
      pdfSameDistanceWins,
    };
  }

  return {
    VALID_WINDOWS,
    normalizeWindowDays,
    getRunnerTrials,
    computeGearDiff,
  };
});
