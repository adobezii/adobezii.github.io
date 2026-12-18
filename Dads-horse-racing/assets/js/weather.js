/* Historical wet-going observation and weather scenario engine. No network. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WeatherEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VERSION = "wet-going-fit-v1";
  const RANKING_VERSION = "ranking-v1-weather-v1";
  const MIN_SAMPLE = 3;
  const GOING_MAPPING_VERSION = "hk-going-map-v1";
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  const value = (field) => field && typeof field === "object" && Object.hasOwn(field, "value")
    && ["official", "manual_verified"].includes(field.status) ? field.value : null;
  const refs = (...fields) => fields.flatMap((field) => field?.sourceRefs || []);
  const clamp = (number) => Math.max(0, Math.min(100, number));
  const VENUES = new Set(["HAPPY_VALLEY", "SHA_TIN", "CONGHUA"]);
  const VENUE_DISPLAY_MAP = Object.freeze({
    ST: { code: "ST", key: "SHA_TIN", zh: "沙田", shortZh: "田", en: "Sha Tin" },
    HV: { code: "HV", key: "HAPPY_VALLEY", zh: "跑馬地", shortZh: "谷", en: "Happy Valley" },
    CH: { code: "CH", key: "CONGHUA", zh: "從化", shortZh: "從", en: "Conghua" },
  });
  const GOING_GROUPS = Object.freeze({
    G: "dry", GF: "dry", GD: "dry", F: "dry", FT: "dry", ST: "dry", NW: "dry",
    Y: "yielding_or_slow", GY: "yielding_or_slow", YG: "yielding_or_slow",
    SY: "yielding_or_slow", YS: "yielding_or_slow", GS: "yielding_or_slow",
    SL: "yielding_or_slow", SS: "yielding_or_slow",
    S: "wet", H: "wet", SH: "wet", VS: "wet", WS: "wet", WF: "wet", MY: "wet", RA: "wet",
    SE: "heavy_or_unknown",
  });
  const TURF_WET_CODES = new Set(["GY", "Y", "SY", "S", "H", "GS", "YS", "SH", "VS", "RA"]);
  const ALL_WEATHER_WET_CODES = new Set(["WS", "WF", "SE", "SS", "MY"]);
  const WET_GOING_CODES = new Set([...TURF_WET_CODES, ...ALL_WEATHER_WET_CODES]);
  const CHINESE_GOING_TO_CODE = Object.freeze({
    "快地": "F",
    "好地至快地": "GF",
    "好地": "G",
    "好地至黏地": "GY",
    "黏地至好地": "YG",
    "黏地": "Y",
    "黏地至軟地": "YS",
    "軟地至黏地": "SY",
    "好地至軟地": "GS",
    "軟地": "S",
    "爛地": "SH",
    "重地": "H",
    "大爛地": "H",
    "慢地": "SL",
    "標準": "ST",
    "標準至慢地": "SS",
    "濕慢地": "WS",
    "濕快地": "WF",
    "例常灑水": "NW",
    "泥濘": "MY",
    "受天雨影響": "RA",
    "封地": "SE",
  });

  function normalizeGoingCode(rawGoing) {
    const raw = String(rawGoing || "").trim();
    if (!raw) return "";
    return CHINESE_GOING_TO_CODE[raw] || raw.toUpperCase();
  }

  function mapGoing(rawGoing) {
    const raw = normalizeGoingCode(rawGoing);
    const group = GOING_GROUPS[raw] || "unknown";
    return {
      rawGoingCode: raw || null,
      goingGroup: group,
      goingMappingVersion: GOING_MAPPING_VERSION,
      mappingNote: group === "unknown"
        ? "未有安全的 going mapping；不把未知代碼當成雨戰。"
        : "以版本化香港場地狀況代碼映射；這是條件分類，不是降雨量量測。",
    };
  }

  function rawOrField(input) {
    if (input != null && typeof input === "object" && Object.hasOwn(input, "value")) {
      return value(input);
    }
    return input ?? null;
  }

  function surfaceCategory(surface, goingCode) {
    const s = String(surface || "").trim().toUpperCase();
    if (s === "TURF" || s === "GRASS" || s === "草地") return "TURF";
    if (s === "ALL_WEATHER" || s === "AWT" || s === "ALL" || s === "SAND" || s === "EQUI" || s === "EQUITRACK"
      || s === "全天候" || s === "全天候跑道" || s === "全天候賽道" || s === "沙地跑道" || s === "安妥膠跑道") {
      return "ALL_WEATHER";
    }
    if (TURF_WET_CODES.has(goingCode)) return "TURF";
    if (ALL_WEATHER_WET_CODES.has(goingCode)) return "ALL_WEATHER";
    return "UNKNOWN";
  }

  /**
   * 抽取單匹馬的可核對濕地／落雨往績（區分草地濕地與全天候濕地，並支援合併歷史上下文明細）。
   */
  function extractWetRecords(entry, options = {}) {
    const race = options.race || null;
    const targetVenue = race ? rawOrField(race.fields?.venue ?? race.venue) : null;
    const targetSurface = race ? rawOrField(race.fields?.surface ?? race.surface) : null;
    const targetDistance = race ? rawOrField(race.fields?.distance ?? race.distance) : null;
    const asOfMs = options.asOf ? Date.parse(options.asOf) : null;
    const extraRecords = Array.isArray(options.extraRecords) ? options.extraRecords : [];

    const dedup = new Map();
    const pushRecord = (rec) => {
      if (!rec || !WET_GOING_CODES.has(rec.going)) return;
      if (asOfMs != null && Number.isFinite(asOfMs) && rec.date) {
        const dMs = Date.parse(rec.date);
        if (Number.isFinite(dMs) && dMs >= asOfMs) return;
      }
      const key = `${rec.date || ""}|${rec.venue || ""}|${rec.distanceM || ""}|${rec.going}|${rec.placing ?? ""}`;
      if (!dedup.has(key)) dedup.set(key, rec);
    };

    for (const line of (entry?.formLines || [])) {
      const date = rawOrField(line.date);
      const lineVenue = rawOrField(line.venue);
      const lineSurface = rawOrField(line.surface);
      const lineDistance = rawOrField(line.distanceM);
      const going = normalizeGoingCode(rawOrField(line.going));
      const placing = rawOrField(line.placing);
      const fieldSize = rawOrField(line.fieldSize);
      const draw = rawOrField(line.draw);
      const classBand = rawOrField(line.classBand);
      if (!WET_GOING_CODES.has(going)) continue;
      if (!Number.isInteger(placing) || !Number.isInteger(fieldSize) || placing < 1 || fieldSize < 1 || placing > fieldSize) {
        continue;
      }
      const surfCat = surfaceCategory(lineSurface, going);
      const perfScore = fieldSize === 1 ? 50 : 100 * (fieldSize - placing) / (fieldSize - 1);
      pushRecord({
        date: typeof date === "string" ? date : null,
        venue: lineVenue,
        surface: surfCat,
        distanceM: Number.isInteger(lineDistance) ? lineDistance : null,
        going,
        goingGroup: GOING_GROUPS[going] || "unknown",
        placing,
        fieldSize,
        draw: Number.isInteger(draw) ? draw : null,
        classBand: classBand || null,
        perfScore,
        isTop3: placing <= 3,
        isWin: placing === 1,
        source: "formLines",
        venueMatch: Boolean(targetVenue && lineVenue === targetVenue),
        surfaceMatch: Boolean(targetSurface ? surfCat === targetSurface : surfCat === "TURF"),
        distanceDiff: Number.isInteger(targetDistance) && Number.isInteger(lineDistance)
          ? Math.abs(lineDistance - targetDistance) : null,
      });
    }

    for (const extra of extraRecords) {
      const going = normalizeGoingCode(extra.going);
      if (!WET_GOING_CODES.has(going)) continue;
      const placing = extra.placing;
      const fieldSize = extra.fieldSize;
      if (!Number.isInteger(placing) || !Number.isInteger(fieldSize) || placing < 1 || fieldSize < 1 || placing > fieldSize) {
        continue;
      }
      const surfCat = surfaceCategory(extra.surface, going);
      const perfScore = fieldSize === 1 ? 50 : 100 * (fieldSize - placing) / (fieldSize - 1);
      pushRecord({
        date: extra.date || null,
        venue: extra.venue || null,
        surface: surfCat,
        distanceM: Number.isInteger(extra.distanceM) ? extra.distanceM : null,
        going,
        goingGroup: GOING_GROUPS[going] || "unknown",
        placing,
        fieldSize,
        draw: Number.isInteger(extra.draw) ? extra.draw : null,
        classBand: extra.classBand || null,
        perfScore,
        isTop3: placing <= 3,
        isWin: placing === 1,
        source: extra.source || "official_db",
        venueMatch: Boolean(targetVenue && extra.venue === targetVenue),
        surfaceMatch: Boolean(targetSurface ? surfCat === targetSurface : surfCat === "TURF"),
        distanceDiff: Number.isInteger(targetDistance) && Number.isInteger(extra.distanceM)
          ? Math.abs(extra.distanceM - targetDistance) : null,
      });
    }

    const records = [...dedup.values()].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const turfRecords = records.filter((r) => r.surface === "TURF");
    const allWeatherRecords = records.filter((r) => r.surface === "ALL_WEATHER");
    const sameDistanceTurf = turfRecords.filter((r) => r.distanceDiff != null && r.distanceDiff <= 200);
    const avgScore = (list) => (list.length ? list.reduce((s, r) => s + r.perfScore, 0) / list.length : null);

    let experienceTier = "none";
    if (turfRecords.length >= 2) experienceTier = "turf_multi";
    else if (turfRecords.length === 1) experienceTier = "turf_single";
    else if (allWeatherRecords.length >= 1) experienceTier = "all_weather_only";

    return {
      records,
      totalSample: records.length,
      totalTop3: records.filter((r) => r.isTop3).length,
      totalWins: records.filter((r) => r.isWin).length,
      turfSample: turfRecords.length,
      turfTop3: turfRecords.filter((r) => r.isTop3).length,
      turfWins: turfRecords.filter((r) => r.isWin).length,
      allWeatherSample: allWeatherRecords.length,
      allWeatherTop3: allWeatherRecords.filter((r) => r.isTop3).length,
      sameVenueTurfSample: turfRecords.filter((r) => r.venueMatch).length,
      sameDistanceTurfSample: sameDistanceTurf.length,
      avgPerfScore: avgScore(records),
      turfAvgPerfScore: avgScore(turfRecords),
      experienceTier,
    };
  }

  /**
   * 彙整全賽日所有具備落雨／濕地經驗的參賽馬，便於前端一鍵調取與篩選。
   */
  function collectMeetingWetRunners(meetingData, options = {}) {
    if (!meetingData || !Array.isArray(meetingData.races)) return [];
    const contextRows = Array.isArray(options.contextRows) ? options.contextRows : [];
    const byKey = new Map();
    for (const row of contextRows) {
      if (row && row.raceNo != null && row.horseNo != null) {
        byKey.set(`${row.raceNo}:${row.horseNo}`, row);
      }
    }
    const asOf = options.asOf || meetingData.source?.capturedAt || null;
    const runners = [];
    for (const race of meetingData.races) {
      for (const entry of (race.entries || [])) {
        const no = rawOrField(entry.no ?? entry.fields?.no);
        const name = rawOrField(entry.name ?? entry.fields?.name);
        const jockey = rawOrField(entry.jockey ?? entry.fields?.jockey);
        const trainer = rawOrField(entry.trainer ?? entry.fields?.trainer);
        const ctxRow = byKey.get(`${race.no}:${no}`);
        const summary = extractWetRecords(entry, {
          race,
          asOf,
          extraRecords: ctxRow?.records || [],
        });
        if (summary.totalSample === 0) continue;
        runners.push({
          raceNo: race.no,
          raceName: race.name,
          raceTime: race.time,
          raceDistance: rawOrField(race.distance ?? race.fields?.distance),
          raceVenue: rawOrField(race.venue ?? race.fields?.venue),
          horseNo: no,
          horseName: name,
          jockey,
          trainer,
          entry,
          race,
          ...summary,
        });
      }
    }
    return runners.sort((a, b) =>
      (b.turfSample > 0 ? 1 : 0) - (a.turfSample > 0 ? 1 : 0)
      || (b.turfTop3 - a.turfTop3)
      || ((b.turfAvgPerfScore ?? b.avgPerfScore ?? -1) - (a.turfAvgPerfScore ?? a.avgPerfScore ?? -1))
      || (a.raceNo - b.raceNo)
      || (a.horseNo - b.horseNo)
    );
  }

  function validateSnapshot(snapshot, target = {}) {
    if (!snapshot || typeof snapshot !== "object") return { ok: false, reason: "missing_snapshot" };
    if (!VENUES.has(snapshot.venue)) return { ok: false, reason: "venue_not_supported" };
    if (snapshot.status !== "available") return { ok: false, reason: snapshot.status || "unavailable" };
    if (!["official", "manual_verified"].includes(snapshot.verificationStatus)) {
      return { ok: false, reason: "verification_required" };
    }
    if (!["forecast", "observed", "official_going"].includes(snapshot.observationType)) {
      return { ok: false, reason: "observation_type_required" };
    }
    if (snapshot.observationType === "official_going"
      && (!snapshot.officialGoing || value(snapshot.officialGoing) == null)) {
      return { ok: false, reason: "official_going_required" };
    }
    const eventAt = Date.parse(snapshot.eventAt || "");
    const asOf = Date.parse(snapshot.asOf || "");
    const capturedAt = Date.parse(snapshot.capturedAt || "");
    if (![eventAt, asOf, capturedAt].every(Number.isFinite)) return { ok: false, reason: "invalid_timing" };
    if (capturedAt > asOf || asOf >= eventAt) return { ok: false, reason: "timing_outside_pre_event_window" };
    if (target.meetingId && snapshot.meetingId !== target.meetingId) return { ok: false, reason: "meeting_mismatch" };
    if (target.venue && snapshot.venue !== target.venue) return { ok: false, reason: "venue_mismatch" };
    return { ok: true };
  }

  function distanceBand(distance) {
    if (!Number.isInteger(distance)) return null;
    return `${Math.round(distance / 200) * 200}m`;
  }

  function matchingHistory(entry, race, goingGroup, asOf) {
    const venue = value(race.fields?.venue ?? race.venue);
    const surface = value(race.fields?.surface ?? race.surface);
    const distance = value(race.fields?.distance ?? race.distance);
    if (!VENUES.has(venue) || !surface || !Number.isInteger(distance)) return [];
    const lines = (entry.formLines || []).filter((line) => {
      const date = value(line.date);
      const lineVenue = value(line.venue);
      const lineSurface = value(line.surface);
      const lineDistance = value(line.distanceM);
      const lineGoing = mapGoing(value(line.going));
      const placing = value(line.placing);
      const fieldSize = value(line.fieldSize);
      return typeof date === "string" && Number.isFinite(Date.parse(date))
        && Date.parse(date) < Date.parse(asOf)
        && lineVenue === venue && lineSurface === surface
        && Number.isInteger(lineDistance) && Math.abs(lineDistance - distance) <= 200
        && lineGoing.goingGroup === goingGroup
        && Number.isInteger(placing) && Number.isInteger(fieldSize)
        && placing >= 1 && fieldSize >= 1 && placing <= fieldSize;
    });
    return lines;
  }

  function wetGoingFit(entry, race, goingGroup, asOf) {
    if (!["yielding_or_slow", "wet", "heavy_or_unknown"].includes(goingGroup)) {
      return {
        value: null, status: "not_comparable", sampleSize: 0,
        fallbackLevel: "insufficient_data", venue: value(race.fields?.venue ?? race.venue),
        goingGroup, goingMappingVersion: GOING_MAPPING_VERSION,
        mappingNote: "乾地情境不套用雨戰適性；保留為不適用。",
        sourceRefs: [],
        note: "目前情境不是濕地／慢地，不計算雨戰樣本。",
      };
    }
    const rows = matchingHistory(entry, race, goingGroup, asOf);
    if (rows.length < MIN_SAMPLE) {
      return {
        value: null, status: "missing", sampleSize: rows.length,
        fallbackLevel: "insufficient_data", venue: value(race.fields?.venue ?? race.venue),
        goingGroup, goingMappingVersion: GOING_MAPPING_VERSION,
        mappingNote: "同場地、草地及相近途程樣本不足，不跨場地補值。",
        sourceRefs: rows.flatMap((line) => refs(line.going, line.venue, line.surface, line.distanceM)),
        note: `跑馬地／沙田分開計算；目前只有 ${rows.length} 個可核對樣本，最低需要 ${MIN_SAMPLE} 個。`,
      };
    }
    const scores = rows.map((line) => {
      const placing = value(line.placing);
      const fieldSize = value(line.fieldSize);
      return fieldSize === 1 ? 50 : 100 * (fieldSize - placing) / (fieldSize - 1);
    });
    return {
      value: scores.reduce((sum, score) => sum + score, 0) / scores.length,
      status: "estimated",
      sampleSize: rows.length,
      fallbackLevel: "exact_sample",
      venue: value(race.fields?.venue ?? race.venue),
      surface: value(race.fields?.surface ?? race.surface),
      distanceBand: distanceBand(value(race.fields?.distance ?? race.distance)),
      goingGroup, goingMappingVersion: GOING_MAPPING_VERSION,
      mappingNote: "只使用目標賽事前、同場地／草地／相近途程的歷史 going。",
      sourceRefs: rows.flatMap((line) => refs(line.going, line.venue, line.surface, line.distanceM)),
      note: `歷史條件觀察；N=${rows.length}。不代表雨水造成表現改變的因果效果。`,
    };
  }

  function adjustRanking(race, analysis, snapshot, options = {}) {
    const raceVenue = value(race.fields?.venue ?? race.venue);
    const check = validateSnapshot(snapshot, {
      meetingId: race.id?.slice(0, 13) || options.meetingId,
      venue: raceVenue,
    });
    if (!check.ok) {
      return {
        modelVersion: RANKING_VERSION, featureSetVersion: VERSION, applied: false,
        reason: check.reason, adjustmentReason: check.reason,
        results: analysis.allResults.map((row) => ({
          ...row, adjustedScore: row.score, adjustedRank: row.rank, weatherSnapshotId: null,
        })),
      };
    }
    const scenario = snapshot.observationType === "official_going"
      ? mapGoing(value(snapshot.officialGoing)).goingGroup
      : snapshot.scenario?.value || "unknown";
    const rows = analysis.allResults.map((row) => {
      const feature = wetGoingFit(row.entry, race, scenario === "showers" ? "yielding_or_slow" : scenario, snapshot.asOf);
      const adjustment = finite(feature.value) ? (feature.value - 50) * 0.1 : 0;
      return {
        ...row, weatherFeature: feature,
        adjustedScore: feature.status === "estimated" ? clamp(row.score + adjustment) : row.score,
        weatherAdjustment: feature.status === "estimated" ? adjustment : 0,
        weatherSnapshotId: snapshot.id,
      };
    });
    const sorted = [...rows].sort((a, b) => (b.adjustedScore ?? -Infinity) - (a.adjustedScore ?? -Infinity)
      || (a.rank ?? Infinity) - (b.rank ?? Infinity));
    const ranks = new Map(sorted.map((row, index) => [row.entry, index + 1]));
    return {
      modelVersion: RANKING_VERSION, featureSetVersion: VERSION,
      applied: rows.some((row) => row.weatherFeature?.status === "estimated"),
      reason: rows.some((row) => row.weatherFeature?.status === "estimated") ? null : "insufficient_data",
      adjustmentReason: rows.some((row) => row.weatherFeature?.status === "estimated")
        ? "同場地／草地／相近途程的賽前歷史 going 樣本達最低門檻。"
        : "沒有足夠的目標時間前雨／濕地樣本；保留 baseline。",
      results: rows.map((row) => ({ ...row, adjustedRank: ranks.get(row.entry) })),
    };
  }

  function wetGoingScoreBayesian(wetTop3, wetStarts, priorRate = 0.25, alpha0 = 4) {
    const starts = Number.isInteger(wetStarts) && wetStarts >= 0 ? wetStarts : 0;
    const hits = Number.isInteger(wetTop3) && wetTop3 >= 0 ? Math.min(wetTop3, starts) : 0;
    const ebRate = (hits + alpha0 * priorRate) / (starts + alpha0);
    return {
      rate: ebRate,
      score: clamp(ebRate * 100),
      sampleSize: starts,
      priorWeight: alpha0,
      status: starts > 0 ? "estimated" : "prior_only",
    };
  }

  function decayedRainfall3h(hourlyMmList, halfLifeHours = 1.5) {
    if (!Array.isArray(hourlyMmList) || !hourlyMmList.length) return { effectiveMm: 0, wetnessIndex: 0 };
    const ln2 = Math.log(2);
    let eff = 0;
    // hourlyMmList ordered newest-first [t-0h, t-1h, t-2h, ...]
    for (let h = 0; h < Math.min(hourlyMmList.length, 6); h++) {
      const mm = Number(hourlyMmList[h]);
      if (Number.isFinite(mm) && mm > 0) eff += mm * Math.exp((-h * ln2) / halfLifeHours);
    }
    const wetnessIndex = Math.max(0, Math.min(1, eff / 20));
    return { effectiveMm: Math.round(eff * 100) / 100, wetnessIndex: Math.round(wetnessIndex * 1000) / 1000 };
  }

  return Object.freeze({
    VERSION,
    RANKING_VERSION,
    GOING_MAPPING_VERSION,
    GOING_GROUPS,
    CHINESE_GOING_TO_CODE,
    VENUE_DISPLAY_MAP,
    TURF_WET_CODES,
    ALL_WEATHER_WET_CODES,
    WET_GOING_CODES,
    surfaceCategory,
    mapGoing,
    validateSnapshot,
    wetGoingFit,
    wetGoingScoreBayesian,
    decayedRainfall3h,
    adjustRanking,
    extractWetRecords,
    collectMeetingWetRunners,
  });
});
