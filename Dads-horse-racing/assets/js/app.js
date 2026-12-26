(function () {
  "use strict";
  const data = window.MEETING_DATA;
  const engine = window.RankingEngine;
  const root = document.getElementById("app");
  const dialog = document.getElementById("horse-dialog");
  const meetingDate = data.source.meetingDate;
  const meetingId = data.source.meetingId;
  const home = `/meetings/${meetingDate}`;
  const venueLabel = (value) => ({ HV: "跑馬地", HAPPY_VALLEY: "跑馬地", ST: "沙田", SHA_TIN: "沙田" })[value] || value;
  const surfaceLabel = (value) => ({ TURF: "草地", AWT: "全天候", turf: "草地", awt: "全天候", dirt: "泥地" })[value] || value;
  const venue = venueLabel(data.source.venue);
  const entryCount = data.races.reduce((n, race) => n + race.entries.length, 0);
  const weightsKey = `guyan-weights-v1:${meetingDate}`;
  const serviceEligible = meetingDate === "2026-10-07" && meetingId === "2026-10-07-HV";
  const importEligible = Boolean(window.MeetingSelector?.importEnabled?.(meetingDate) ?? serviceEligible);
  const pdfOnlyMessage = "此賽日目前只有 PDF 資料，市場、天氣及賽果同步與匯入尚未提供。";
  const importOnlyMessage = "此賽日支援下方快速貼上賠率及 CSV／JSON 本地匯入；自動網路同步目前僅限 2026-10-07。";
  if (!serviceEligible) {
    const removable = ["HISTORICAL_WEATHER"];
    if (!importEligible) removable.push("POSTRACE_DATA", "MARKET_CONTEXT", "WEATHER_CONTEXT");
    else if (window.POSTRACE_DATA && window.POSTRACE_DATA.meetingId && window.POSTRACE_DATA.meetingId !== meetingId) {
      removable.push("POSTRACE_DATA");
    }
    for (const key of removable) delete window[key];
  }
  const signals = window.RacecardSignals;
  const labels = engine.LABELS;
  const state = {
    compare: new Map(), notice: "", plan: null, review: null, pool: "QIN",
    ticketError: "", ticketBusy: false, ticketRevision: 0, ticketValues: {},     focusAfterRender: "", raceColumnsExpanded: false,
    raceInfoExpanded: false,     badgeLegendOpen: false, probabilityLegendOpen: false, expandedRunners: new Set(), selectedBreakdownKey: "",
    analysisTab: "blend",
    modelChoice: "auto",
    adviceTab: "picks",
    adviceMode: "guarded",
    adviceBankroll: 100, adviceSplit: "equal", advicePool: "WIN",
    kelly: { bankroll: 10000, fraction: 0.25, minEdge: 0.05, maxSingle: 0.02, maxRace: 0.05, pool: "WIN" },
    adviceCustomPercent: { WIN: 16, PLA: 14, QIN: 14, QPL: 14, FCT: 14, TCE: 14, TRI: 14 },
    adviceCustomDraft: { WIN: 16, PLA: 14, QIN: 14, QPL: 14, FCT: 14, TCE: 14, TRI: 14 },
    weatherScenario: "unknown",
    raceWetOnly: false,
    runnerFilter: "",
    wetFinder: {
      open: false,
      surface: "all",
      placedOnly: false,
      sameVenue: false,
      sameDistance: false,
      raceNo: "all",
    },
    postrace: {
      api: false, token: "", snapshot: window.POSTRACE_DATA || null, job: null,
      error: "", polling: false, initialized: false,
    },
    contextSync: {
      context: null, job: null, error: "", polling: false, importing: false,
    },
    historicalWeather: {
      data: window.HISTORICAL_WEATHER || null, job: null, error: "", polling: false,
    },
    autoWatch: {
      status: null, versionHash: "", busy: false, polling: false, timerId: null,
      includeQin: true, pushPages: false, going: "", error: "", lastAlert: "",
    },
    poolSignals: window.POOL_SIGNALS_REGISTRY?.[meetingDate] || null,
    poolPanelHandle: null,
  };
  const esc = (x) => String(x ?? "—").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const scoreText = (x) => Number.isFinite(x) ? x.toFixed(1) : "—";
  function numericSpread(values) {
    const finite = values.filter((value) => Number.isFinite(value));
    if (finite.length < 2) return null;
    return Math.max(...finite) - Math.min(...finite);
  }
  function rankBySpread(items) {
    return items.map((item, index) => ({ ...item, index })).sort((a, b) => {
      if (a.spread == null && b.spread == null) return a.index - b.index;
      if (a.spread == null) return 1;
      if (b.spread == null) return -1;
      return b.spread - a.spread || a.index - b.index;
    });
  }
  const money = (cents) => Number.isSafeInteger(cents) ? `HK$ ${(cents / 100).toFixed(2)}` : "未可用";
  const eid = (race, entry) => entry.id || `${meetingId}-R${race.no}-${entry.code}`;
  const rid = (race) => race.id || `${meetingId}-R${race.no}`;
  const racePath = (race) => `${home}/races/${race.no}`;
  const baseWeights = { ...engine.WEIGHTS };
  let customWeights = { ...baseWeights };
  try {
    const saved = JSON.parse(localStorage.getItem(weightsKey) || "null");
    if (saved) { engine.normalizeWeights(saved); customWeights = saved; }
  } catch { /* Private/file storage may be unavailable. Defaults remain usable. */ }
  const styleStorageKey = `guyan-running-style-v1:${meetingDate}`;
  let manualRunningStyles = {};
  let storageRestricted = false;
  function loadReconciledStyles() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(styleStorageKey) || "null"); } catch { storageRestricted = true; return {}; }
    if (!raw || typeof raw !== "object") return {};
    const draftStyles = raw.styles && typeof raw.styles === "object" ? raw.styles : raw;
    const diskExtractedAt = Date.parse(data.source?.extractedAt || "");
    const diskSha = data.source?.sha256 || "";
    const diskEntries = new Map();
    for (const r of data.races || []) {
      for (const e of r.entries || []) diskEntries.set(eid(r, e), e);
    }
    const reconciled = {};
    let pruned = false;
    for (const [id, entryVal] of Object.entries(draftStyles)) {
      const value = typeof entryVal === "string" ? entryVal : entryVal?.value;
      const reviewedAt = typeof entryVal === "object" ? entryVal?.reviewedAt : raw.draftUpdatedAt;
      if (!["front", "prominent", "midfield", "closer"].includes(value)) { pruned = true; continue; }
      const diskEntry = diskEntries.get(id);
      const diskStyle = diskEntry?.features?.runningStyle;
      const draftTime = Date.parse(reviewedAt || "");
      const diskTime = Date.parse(diskStyle?.reviewedAt || "");
      // Prune stale local draft when disk asset already contains a newer manual_verified review
      if (diskStyle?.status === "manual_verified" && Number.isFinite(diskTime) && (!Number.isFinite(draftTime) || diskTime >= draftTime)) {
        pruned = true;
        continue;
      }
      if (raw.baseAssetSha256 && diskSha && raw.baseAssetSha256 !== diskSha && Number.isFinite(diskExtractedAt) && Number.isFinite(draftTime) && diskExtractedAt > draftTime) {
        pruned = true;
        continue;
      }
      reconciled[id] = {
        value,
        reviewAction: typeof entryVal === "object" && entryVal?.reviewAction ? entryVal.reviewAction : "user_confirmed",
        reviewedAt: reviewedAt || new Date().toISOString(),
      };
    }
    if (pruned) {
      try {
        if (Object.keys(reconciled).length) {
          localStorage.setItem(styleStorageKey, JSON.stringify({ baseAssetSha256: diskSha, draftUpdatedAt: new Date().toISOString(), styles: reconciled }));
        } else {
          localStorage.removeItem(styleStorageKey);
        }
      } catch { storageRestricted = true; }
    }
    return reconciled;
  }
  manualRunningStyles = loadReconciledStyles();
  function route() {
    const raw = location.hash.slice(1) || home;
    const at = raw.indexOf("?");
    return { path: at < 0 ? raw : raw.slice(0, at), params: new URLSearchParams(at < 0 ? "" : raw.slice(at + 1)) };
  }
  const currentRace = () => {
    const match = route().path.match(/^\/meetings\/(\d{4}-\d{2}-\d{2})\/races\/([1-9]\d*)$/);
    return match && match[1] === meetingDate ? data.races.find((r) => r.no === Number(match[2])) : null;
  };
  function scenario() {
    const value = route().params.get("scenario") || "normal";
    return Object.hasOwn(engine.PACE, value) ? value : "normal";
  }
  function analyze(race) {
    const hasOverrides = race.entries.some((e) => Object.hasOwn(manualRunningStyles, eid(race, e)));
    const targetRace = hasOverrides
      ? {
          ...race,
          entries: race.entries.map((e) => {
            const rec = manualRunningStyles[eid(race, e)];
            const style = typeof rec === "string" ? rec : rec?.value;
            if (!style) return e;
            return {
              ...e,
              features: {
                ...(e.features || {}),
                runningStyle: {
                  value: style,
                  status: "manual_verified",
                  reviewAction: rec?.reviewAction || "user_confirmed",
                  reviewedAt: rec?.reviewedAt || new Date().toISOString(),
                  sourceRefs: ["manual-pace-review"],
                },
              },
            };
          }),
        }
      : race;
    const base = engine.analyze(targetRace, scenario(), { weights: customWeights, asOf: data.source.capturedAt });
    if (customWeights || !engine.analyzeV2 || !window.MarketHeatEngine) return base;
    const quotes = latestMarketQuotes(targetRace);
    const winOddsMap = {};
    for (const item of base.allResults) {
      const no = engine.fact(item.entry, "no");
      const quote = quotes[`WIN:${no}`]?.quote?.value?.value;
      if (Number.isFinite(quote)) winOddsMap[String(no)] = quote;
    }
    const blended = Object.keys(winOddsMap).length === base.allResults.length
      ? engine.analyzeV2(targetRace, { scenario: scenario(), asOf: data.source.capturedAt, winOddsMap }) : null;
    if (!blended?.blendApplied) return base;
    const rescored = base.allResults.map((item) => ({ ...item, score: (blended.probabilities[String(engine.fact(item.entry, "no"))]?.pWin || 0) * 100 }));
    rescored.sort((a, b) => b.score - a.score);
    const ranked = rescored.filter((item) => Number.isFinite(item.score));
    ranked.forEach((item, index) => { item.rank = index + 1; });
    return { ...base, allResults: rescored, results: ranked, modelVersion: blended.modelVersion };
  }
  function paramsUrl(path, changes = {}) {
    const p = route().params;
    Object.entries(changes).forEach(([key, value]) => value == null ? p.delete(key) : p.set(key, value));
    return `${path}${p.size ? `?${p}` : ""}`;
  }
  function goto(path) {
    if (location.hash.slice(1) === path) render();
    else location.hash = path;
  }
  function notify(text) {
    state.notice = text;
    document.getElementById("live-status").textContent = text;
  }
  const localServiceMode = () => serviceEligible && window.MeetingSelector?.serviceEnabled(meetingDate)
    && location.protocol === "http:"
    && location.hostname === "127.0.0.1";
  const localImportMode = () => importEligible && location.protocol === "http:" && location.hostname === "127.0.0.1";
  const marketContext = () => (importEligible && window.MARKET_CONTEXT && (!window.MARKET_CONTEXT.meetingId || window.MARKET_CONTEXT.meetingId === meetingId) && window.MARKET_CONTEXT)
    || { status: "unavailable", snapshots: [] };
  const weatherContext = () => (importEligible && window.WEATHER_CONTEXT && (!window.WEATHER_CONTEXT.meetingId || window.WEATHER_CONTEXT.meetingId === meetingId) && window.WEATHER_CONTEXT)
    || { status: "unavailable", snapshots: [] };
  function weatherForRace(race) {
    const snapshots = Array.isArray(weatherContext().snapshots) ? weatherContext().snapshots : [];
    const raceEventAt = Date.parse(`${meetingDate}T${race.time}:00+08:00`);
    return snapshots
      .filter((snapshot) => snapshot.meetingId === meetingId
        && snapshot.venue === engine.fact(race, "venue")
        && Number.isFinite(raceEventAt)
        && Date.parse(snapshot.asOf || "") < raceEventAt)
      .sort((a, b) => Date.parse(b.asOf) - Date.parse(a.asOf))[0] || null;
  }
  function weatherScenarioOptions() {
    return [["unknown", "未有天氣快照"], ["dry", "乾地情境"], ["showers", "陣雨／慢地情境"], ["wet", "濕地情境"]];
  }
  function renderWeatherContext(race, analysis = null) {
    const snapshot = weatherForRace(race);
    const weather = window.WeatherEngine;
    if (!weather) return `<div class="blocked">天氣引擎未載入；不改變基準排名。</div>`;
    const scenario = state.weatherScenario !== "unknown"
      ? state.weatherScenario
      : snapshot?.scenario?.value || "unknown";
    const features = analysis
      ? analysis.allResults.slice(0, 5).map((row) => {
        const feature = weather.wetGoingFit(row.entry, race,
          scenario === "showers" ? "yielding_or_slow" : scenario, data.source.capturedAt);
        return { name: row.entry.name, feature };
      })
      : [];
    const adjusted = snapshot && analysis ? weather.adjustRanking(race, analysis, snapshot) : null;
    const featureRows = features.map(({ name, feature }) =>
      `<div class="weather-feature-row"><span>${esc(name)}</span><strong>${feature.value == null ? "—" : scoreText(feature.value)}</strong><small>${esc(feature.note)}</small></div>`).join("");
    return `<section class="weather-context">
      <div class="weather-context-head"><div><strong>天氣／雨戰適性</strong><span>獨立於步速情境；不代表因果效果</span></div><span class="data-chip warn">${esc(snapshot ? (snapshot.status || "available") : "未提供")}</span></div>
      <label class="toolbar-label" for="weather-scenario">研究情境</label>
      <select class="select scenario-select" id="weather-scenario">${weatherScenarioOptions().map(([value, label]) =>
        `<option value="${value}" ${scenario === value ? "selected" : ""}>${label}</option>`).join("")}</select>
      ${snapshot ? `<p class="panel-note">來源：${esc(snapshot.provider || "—")} · 類型：${esc(snapshot.observationType || "—")} · 截止：${esc(snapshot.asOf || "—")} · ${esc(snapshot.verificationStatus || "未核實")}${Number.isFinite(snapshot.precipitationMm?.value) ? ` · 雨量 ${snapshot.precipitationMm.value}mm` : ""}${Number.isFinite(snapshot.temperatureC?.value) ? ` · ${snapshot.temperatureC.value}°C` : ""}${Number.isFinite(snapshot.humidityPct?.value) ? ` · 濕度 ${snapshot.humidityPct.value}%` : ""}</p>` :
        `<div class="blocked">目前沒有獲批准的跑馬地／沙田天氣快照。預報、實況及官方 going 不會互相代替；這次不會改變 ranking-v1。</div>`}
      ${adjusted?.applied ? `<div class="explain">已建立 <code>${esc(adjusted.modelVersion)}</code> 調整版；基準排名仍保留。${esc(adjusted.adjustmentReason || "")}</div>` : ""}
      ${!snapshot && ["wet", "showers"].includes(scenario) ? '<div class="notice">假設敏感度：目前沒有天氣來源快照；以下濕地樣本只作歷史情境參考，未套用到排名。</div>' : ""}
      ${featureRows || '<p class="panel-note">選擇有效天氣快照後顯示歷史雨／濕地樣本。</p>'}
    </section>`;
  }
  async function localJson(path, options = {}) {
    if (!localServiceMode() && !localImportMode()) throw new Error(serviceEligible || importEligible ? "本機服務未啟用。" : pdfOnlyMessage);
    const response = await fetch(path, {
      cache: "no-store",
      ...options,
      headers: { Accept: "application/json", ...(options.headers || {}) },
    });
    if (response.status === 204) return null;
    let body = null;
    try { body = await response.json(); } catch { /* Error body may be unavailable. */ }
    if (!response.ok) throw new Error(body?.message || `本機服務回覆 HTTP ${response.status}`);
    return body;
  }
  function updatePostraceState(payload) {
    if (!payload) return;
    if (payload.snapshot) state.postrace.snapshot = payload.snapshot;
    if (payload.job) state.postrace.job = payload.job;
    if (payload.error) state.postrace.error = payload.error;
  }
  function schedulePostracePoll() {
    if (!localServiceMode() || state.postrace.polling || state.postrace.job?.status !== "running") return;
    state.postrace.polling = true;
    window.setTimeout(async () => {
      state.postrace.polling = false;
      try {
        updatePostraceState(await localJson("/api/postrace"));
        if (state.postrace.job?.status === "running") schedulePostracePoll();
        else {
          render();
          notify(state.postrace.job?.status === "complete"
            ? "賽果及派彩更新完成。"
            : "同步已結束；請查看各場保留及失敗狀態。");
        }
      } catch (error) {
        state.postrace.error = error.message;
        render();
      }
    }, 900);
  }
  function updateContextState(payload) {
    if (!payload) return;
    if (payload.context) {
      state.contextSync.context = payload.context;
      if (payload.context.marketContext) window.MARKET_CONTEXT = payload.context.marketContext;
      if (payload.context.weatherContext) window.WEATHER_CONTEXT = payload.context.weatherContext;
    }
    if (payload.job) state.contextSync.job = payload.job;
    if (payload.error) state.contextSync.error = payload.error;
  }
  function scheduleContextPoll() {
    if (!localServiceMode() || state.contextSync.polling || state.contextSync.job?.status !== "running") return;
    state.contextSync.polling = true;
    window.setTimeout(async () => {
      state.contextSync.polling = false;
      try {
        updateContextState(await localJson("/api/context"));
        if (state.contextSync.job?.status === "running") scheduleContextPoll();
        else {
          render();
          notify(state.contextSync.job?.status === "complete"
            ? "市場及天氣更新完成。"
            : "市場及天氣同步已結束；請查看來源狀態及時間限制。");
        }
      } catch (error) {
        state.contextSync.error = error.message;
        render();
      }
    }, 900);
  }
  function updateHistoricalWeatherState(payload) {
    if (!payload) return;
    if (payload.historicalWeather) {
      state.historicalWeather.data = payload.historicalWeather;
      window.HISTORICAL_WEATHER = payload.historicalWeather;
    }
    if (payload.job) state.historicalWeather.job = payload.job;
    if (payload.error) state.historicalWeather.error = payload.error;
  }
  function scheduleHistoricalWeatherPoll() {
    if (!localServiceMode() || state.historicalWeather.polling || state.historicalWeather.job?.status !== "running") return;
    state.historicalWeather.polling = true;
    window.setTimeout(async () => {
      state.historicalWeather.polling = false;
      try {
        updateHistoricalWeatherState(await localJson("/api/historical-weather"));
        if (state.historicalWeather.job?.status === "running") scheduleHistoricalWeatherPoll();
        else {
          render();
          notify("歷史天氣資料同步完成；只作覆盤及研究標籤，不改動 ranking-v1。");
        }
      } catch (error) {
        state.historicalWeather.error = error.message;
        render();
      }
    }, 900);
  }
  function contextDigest() {
    const mSnaps = Array.isArray(window.MARKET_CONTEXT?.snapshots) ? window.MARKET_CONTEXT.snapshots : [];
    const wSnaps = Array.isArray(window.WEATHER_CONTEXT?.snapshots) ? window.WEATHER_CONTEXT.snapshots : [];
    const mLast = mSnaps.length ? (mSnaps[mSnaps.length - 1]?.asOf || "") : "";
    const wLast = wSnaps.length ? (wSnaps[wSnaps.length - 1]?.asOf || "") : "";
    return `${mSnaps.length}:${mLast}:${window.MARKET_CONTEXT?.importedAt || ""}|${wSnaps.length}:${wLast}`;
  }
  function autoWatchPillText(status = state.autoWatch.status) {
    if (!importEligible) return "";
    if (!localImportMode()) return "📡 僅限本機追盤";
    if (state.autoWatch.busy) return "⏳ 切換追盤中…";
    if (status?.running) {
      const next = Number.isFinite(status.nextIntervalSec) ? ` · ${status.nextIntervalSec}s` : "";
      const race = status.races?.[0];
      const due = Object.values(race?.poolStatus || {}).filter((s) => s !== "not_due");
      const coverage = due.length ? ` · R${race.raceNo} ${due.filter((s) => s === "available").length}/${due.length} 池` : "";
      return `🟢 追盤中${coverage}${next}`;
    }
    if (status?.state === "finished") return "✅ 今日賽程完結";
    return "🔄 開啟自動追盤";
  }
  function autoWatchDescription(status) {
    if (!status?.running) return "獨贏、位置、連贏、位置 Q、二重彩；每場開跑前 30 分鐘加單 T、三重彩";
    const race = status.races?.[0];
    const labels = { not_due: "未到時間", available: "有報價", unavailable: "無報價", fetch_error: "查詢失敗", no_template: "缺查詢樣板", invalid_time: "時間無效", wrong_race: "場次不符", cutoff: "已截止" };
    const detail = Object.entries(race?.poolStatus || {}).map(([type, s]) =>
      `${type} ${s === "available" ? `${race[type.toLowerCase()]} 組` : labels[s] || s}`);
    return detail.length ? `第 ${race.raceNo} 場：${detail.join("，")}` : "等待首輪報價";
  }
  function renderAutoWatchPill() {
    if (!importEligible || !localImportMode()) return "";
    const status = state.autoWatch.status;
    const running = Boolean(status?.running);
    const description = esc(autoWatchDescription(status));
    return `<button type="button" class="auto-watch-pill ${running ? "running" : ""}" data-action="toggle-auto-watch" data-auto-watch-pill title="${description}" aria-description="${description}" aria-pressed="${running}">${esc(autoWatchPillText(status))}</button>`;
  }
  function syncAutoWatchDomInPlace() {
    if (typeof document.querySelectorAll === "function") {
      for (const pill of document.querySelectorAll("[data-auto-watch-pill]")) {
        const running = Boolean(state.autoWatch.status?.running);
        pill.classList.toggle("running", running);
        pill.setAttribute("aria-pressed", String(running));
        pill.title = autoWatchDescription(state.autoWatch.status);
        pill.setAttribute("aria-description", pill.title);
        pill.textContent = autoWatchPillText(state.autoWatch.status);
      }
    }
  }
  function renderWithFocusPreserved() {
    const activeId = document.activeElement?.id || "";
    const activeEl = activeId ? document.getElementById(activeId) : null;
    const start = activeEl && typeof activeEl.selectionStart === "number" ? activeEl.selectionStart : null;
    const end = activeEl && typeof activeEl.selectionEnd === "number" ? activeEl.selectionEnd : null;
    const scrollPos = typeof window.scrollY === "number" ? window.scrollY : null;
    render();
    const restored = activeId ? document.getElementById(activeId) : null;
    if (restored) {
      restored.focus?.();
      if (Number.isInteger(start) && Number.isInteger(end) && typeof restored.setSelectionRange === "function") {
        restored.setSelectionRange(start, end);
      }
    }
    if (Number.isFinite(scrollPos) && typeof window.scrollTo === "function") {
      window.scrollTo(0, scrollPos);
    }
  }
  function applyLiveContextPayload(payload) {
    if (!payload) return false;
    if (payload.meetingId && payload.meetingId !== meetingId) return false;
    const before = contextDigest();
    const incomingPoolSignals = payload.poolSignals;
    const poolSignalsChanged = incomingPoolSignals?.schemaVersion === "pool-signals-v1"
      && incomingPoolSignals.meetingId === meetingId
      && incomingPoolSignals.version !== state.poolSignals?.version;
    if (poolSignalsChanged) state.poolSignals = incomingPoolSignals;
    if (payload.versionHash) state.autoWatch.versionHash = payload.versionHash;
    if (payload.watchStatus) {
      state.autoWatch.status = payload.watchStatus;
      state.autoWatch.error = payload.watchStatus.lastError || "";
      if (payload.watchStatus.weatherEscalated && payload.watchStatus.weatherAlertMessage && payload.watchStatus.weatherAlertMessage !== state.autoWatch.lastAlert) {
        state.autoWatch.lastAlert = payload.watchStatus.weatherAlertMessage;
        notify(payload.watchStatus.weatherAlertMessage);
      }
    }
    if (importEligible && payload.marketContext && (!payload.marketContext.meetingId || payload.marketContext.meetingId === meetingId)) {
      window.MARKET_CONTEXT = payload.marketContext;
    }
    if (importEligible && payload.weatherContext && (!payload.weatherContext.meetingId || payload.weatherContext.meetingId === meetingId)) {
      window.WEATHER_CONTEXT = payload.weatherContext;
    }
    const after = contextDigest();
    const dataChanged = after !== before;
    if (dataChanged) {
      const path = route().path;
      if (path.includes("/races/") || path === "/markets" || path === home || path === "/") {
        renderWithFocusPreserved();
      } else {
        syncAutoWatchDomInPlace();
      }
      if (!payload.watchStatus?.weatherEscalated) {
        notify("即時賠率與天氣已自動熱更新（無需重整頁面）。");
      }
    } else {
      if (poolSignalsChanged) state.poolPanelHandle?.update?.(incomingPoolSignals);
      syncAutoWatchDomInPlace();
    }
    return dataChanged;
  }
  async function fetchAutoWatchStatus() {
    if (!localImportMode()) return null;
    const status = await localJson("/api/auto-watch/status", {
      headers: { "X-Meeting-Id": meetingId },
    });
    if (status && typeof status === "object") {
      state.autoWatch.status = status;
      state.autoWatch.error = status.lastError || "";
      syncAutoWatchDomInPlace();
      if (status.running) scheduleAutoWatchPoll();
    }
    return status;
  }
  async function pollLiveContextOnce() {
    if (!localImportMode()) return null;
    const headers = { "X-Meeting-Id": meetingId };
    if (state.autoWatch.versionHash) headers["If-None-Match"] = state.autoWatch.versionHash;
    const payload = await localJson("/api/live-context", { headers });
    if (payload) applyLiveContextPayload(payload);
    return payload;
  }
  function scheduleAutoWatchPoll() {
    if (!localImportMode() || state.autoWatch.polling || state.autoWatch.timerId || !state.autoWatch.status?.running) return;
    const nextSec = Number(state.autoWatch.status?.nextIntervalSec);
    const delayMs = Number.isFinite(nextSec) && nextSec > 0
      ? Math.min(15000, Math.max(4000, Math.round((nextSec * 1000) / 3)))
      : 8000;
    state.autoWatch.timerId = window.setTimeout(async () => {
      state.autoWatch.timerId = null;
      if (!localImportMode() || !state.autoWatch.status?.running) return;
      state.autoWatch.polling = true;
      try {
        await pollLiveContextOnce();
      } catch (error) {
        state.autoWatch.error = error.message;
      } finally {
        state.autoWatch.polling = false;
        if (state.autoWatch.status?.running) scheduleAutoWatchPoll();
        else syncAutoWatchDomInPlace();
      }
    }, delayMs);
  }
  async function toggleAutoWatch() {
    if (!importEligible) { notify(pdfOnlyMessage); return; }
    if (!localImportMode()) {
      notify("請用「啟動賽馬研究.command」開啟本機服務後，再一鍵啟用自動追盤。");
      return;
    }
    if (state.autoWatch.busy) return;
    const currentlyRunning = Boolean(state.autoWatch.status?.running);
    state.autoWatch.busy = true;
    state.autoWatch.error = "";
    syncAutoWatchDomInPlace();
    try {
      const token = await ensureImportToken();
      if (currentlyRunning) {
        const res = await localJson("/api/auto-watch/stop", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Local-Token": token, "X-Meeting-Id": meetingId },
          body: JSON.stringify({ meetingId }),
        });
        state.autoWatch.status = res?.status || (res && typeof res.running === "boolean" ? res : { ...(state.autoWatch.status || {}), running: false, state: "stopped" });
        if (state.autoWatch.timerId && typeof window.clearTimeout === "function") {
          window.clearTimeout(state.autoWatch.timerId);
          state.autoWatch.timerId = null;
        }
        notify("已停止自動追盤。");
      } else {
        const goingEl = document.getElementById("auto-watch-going");
        const going = (goingEl ? goingEl.value : state.autoWatch.going || "").trim();
        state.autoWatch.going = going;
        const res = await localJson("/api/auto-watch/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Local-Token": token, "X-Meeting-Id": meetingId },
          body: JSON.stringify({
            meetingId,
            date: meetingDate,
            venue: data.source.venueCode || (venue === "沙田" ? "ST" : "HV"),
            includeQin: state.autoWatch.includeQin,
            pushPages: state.autoWatch.pushPages,
            going,
          }),
        });
        state.autoWatch.status = res?.status || (res && typeof res.running === "boolean" ? res : { running: true, state: "running", includeQin: state.autoWatch.includeQin });
        const prevAlert = state.autoWatch.lastAlert;
        await pollLiveContextOnce();
        scheduleAutoWatchPoll();
        if (!state.autoWatch.lastAlert || state.autoWatch.lastAlert === prevAlert) {
          notify(`已啟動自動追盤（${state.autoWatch.includeQin ? autoWatchDescription(null) : "獨贏、位置"}${state.autoWatch.pushPages ? " · 含 GitHub Pages 節流推盤" : ""}）。`);
        }
      }
      state.autoWatch.busy = false;
      if (route().path === "/markets" || route().path.includes("/races/")) renderWithFocusPreserved();
    } catch (error) {
      state.autoWatch.error = error.message;
      notify(`自動追盤操作失敗：${error.message}`);
    } finally {
      state.autoWatch.busy = false;
      syncAutoWatchDomInPlace();
    }
  }
  async function initPostrace() {
    if (state.postrace.initialized) return;
    state.postrace.initialized = true;
    if (!localServiceMode() && !localImportMode()) return;
    try {
      if (localServiceMode()) {
        const session = await localJson("/api/session");
        state.postrace.api = true;
        state.postrace.token = session.token || "";
        updatePostraceState(await localJson("/api/postrace"));
        if (state.postrace.job?.status === "running") schedulePostracePoll();
        if (route().path === "/research/review") render();
        updateContextState(await localJson("/api/context"));
        if (state.contextSync.job?.status === "running") scheduleContextPoll();
        if (route().path === "/markets") render();
        updateHistoricalWeatherState(await localJson("/api/historical-weather"));
        if (state.historicalWeather.job?.status === "running") scheduleHistoricalWeatherPoll();
      } else if (localImportMode()) {
        const status = await fetchAutoWatchStatus();
        if (status?.running) {
          await pollLiveContextOnce();
          scheduleAutoWatchPoll();
        }
      }
    } catch (error) {
      state.postrace.error = error.message;
      if (route().path === "/research/review") render();
    }
  }
  async function syncContext() {
    if (!serviceEligible) { notify(pdfOnlyMessage); return; }
    if (!localServiceMode() || !state.postrace.api || !state.postrace.token) {
      notify("請用「啟動賽馬研究.command」開啟本機服務後更新；file:// 模式不會直接出網路請求。");
      return;
    }
    if (state.contextSync.job?.status === "running") {
      notify("市場及天氣同步正在進行，請稍候。");
      return;
    }
    state.contextSync.error = "";
    state.contextSync.job = { status: "running", completed: 0, total: 10 };
    render();
    notify("已開始讀取固定公開市場頁及天文台 current weather；GraphQL 若回 WHITELIST_ERROR 會停止，不會重試或繞過，亦不會提交投注。");
    try {
      updateContextState(await localJson("/api/context/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Local-Token": state.postrace.token },
        body: JSON.stringify({ date: meetingDate, venue: data.source.venueCode }),
      }));
      scheduleContextPoll();
    } catch (error) {
      state.contextSync.job = { status: "failed", completed: 0, total: 10 };
      state.contextSync.error = error.message;
      render();
      notify(`未能開始市場及天氣同步：${error.message}`);
    }
  }
  async function ensureImportToken() {
    if (!localImportMode()) return null;
    if (state.postrace.token) return state.postrace.token;
    const session = await localJson("/api/session");
    state.postrace.api = true;
    state.postrace.token = session.token;
    return session.token;
  }
  async function importContextFiles() {
    if (!importEligible) { notify(pdfOnlyMessage); return; }
    if (!localImportMode()) {
      notify("請用「啟動賽馬研究.command」開啟本機服務後匯入；file:// 模式不會直接寫入本機資料。");
      return;
    }
    if (state.contextSync.importing) return;
    const marketFile = document.getElementById("market-import-file")?.files?.[0] || null;
    const weatherFile = document.getElementById("weather-import-file")?.files?.[0] || null;
    if (!marketFile && !weatherFile) {
      notify("請先選擇市場或天氣 CSV／JSON 檔案。");
      return;
    }
    const read = async (file) => {
      if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} 超過 10MB。`);
      return { name: file.name, content: await file.text() };
    };
    state.contextSync.importing = true;
    state.contextSync.error = "";
    render();
    try {
      const token = await ensureImportToken();
      const body = {
        meetingId,
        ...(marketFile ? { market: await read(marketFile) } : {}),
        ...(weatherFile ? { weather: await read(weatherFile) } : {}),
      };
      const payload = await localJson("/api/context/import", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Local-Token": token },
        body: JSON.stringify(body),
      });
      updateContextState({ context: payload.context });
      notify("本地市場／天氣資料已匯入；只有通過時間及來源狀態的快照才會進分析。");
    } catch (error) {
      state.contextSync.error = error.message;
      notify(`匯入失敗：${error.message}`);
    } finally {
      state.contextSync.importing = false;
      render();
    }
  }
  function buildQuickOddsCsv() {
    const raceNo = Number(document.getElementById("quick-odds-race")?.value || 1);
    const pool = document.getElementById("quick-odds-pool")?.value || "WIN";
    const text = document.getElementById("quick-odds-text")?.value || "";
    const race = data.races.find((r) => r.no === raceNo);
    if (!race) throw new Error("找不到所選場次。");
    const eventAt = `${meetingDate}T${race.time}:00+08:00`;
    const eventMs = Date.parse(eventAt);
    const nowMs = Date.now();
    const asOfDate = Number.isFinite(eventMs) && nowMs < eventMs - 60000
      ? new Date(nowMs) : new Date(eventMs - 5 * 60000);
    const asOf = asOfDate.toISOString();
    const rows = [];
    const seen = new Set();
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = line.match(/^(\d{1,2})\s*(?:號)?[\s,:\t]+(\d+(?:\.\d{1,2})?)\s*(?:倍)?$/);
      if (!match) throw new Error(`無法解析賠率列：「${line}」（請用「馬號 賠率」，例如：1 4.5）`);
      const horseNo = Number(match[1]);
      const quote = Number(match[2]);
      if (horseNo < 1 || horseNo > 14 || !(quote > 1)) throw new Error(`無效馬號或賠率：「${line}」`);
      if (seen.has(horseNo)) throw new Error(`同一批出現重複馬號：「${line}」`);
      seen.add(horseNo);
      rows.push([meetingId, raceNo, pool, `horse-${horseNo}`, eventAt, asOf, asOf, "", "", quote, "manual_quick_paste", ""].join(","));
    }
    if (!rows.length) throw new Error("請先貼上至少一筆賠率（每行「馬號 賠率」，例如：1 4.5）。");
    const header = "meetingId,raceNo,pool,selectionKey,eventAt,capturedAt,asOf,totalPoolAmount,selectionPoolAmount,quote,sourceLabel,sourceUrl";
    return { raceNo, pool, count: rows.length, csv: `${header}\n${rows.join("\n")}\n` };
  }
  async function quickImportOdds(downloadOnly = false) {
    if (!importEligible) { notify(pdfOnlyMessage); return; }
    state.contextSync.error = "";
    try {
      const built = buildQuickOddsCsv();
      if (downloadOnly || !localImportMode()) {
        const blob = new Blob([built.csv], { type: "text/csv;charset=utf-8" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `market-odds-${meetingDate}-R${built.raceNo}-${built.pool}-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
        notify(`已匯出第 ${built.raceNo} 場 ${built.pool} 共 ${built.count} 筆標準賠率 CSV；若要直接寫入本機 context，請用「啟動賽馬研究.command」開啟。`);
        return;
      }
      state.contextSync.importing = true;
      render();
      const token = await ensureImportToken();
      const payload = await localJson("/api/context/import", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Local-Token": token },
        body: JSON.stringify({
          meetingId,
          merge: true,
          market: { name: `quick-odds-R${built.raceNo}-${built.pool}.csv`, content: built.csv },
        }),
      });
      updateContextState({ context: payload.context });
      notify(`已寫入第 ${built.raceNo} 場 ${built.pool} 共 ${built.count} 筆賠率快照；重複在不同時間貼上會自動累積時間線。`);
    } catch (error) {
      state.contextSync.error = error.message;
      notify(`快速錄入失敗：${error.message}`);
    } finally {
      state.contextSync.importing = false;
      render();
    }
  }
  async function syncHistoricalWeather() {
    if (!serviceEligible) { notify(pdfOnlyMessage); return; }
    if (!localServiceMode() || !state.postrace.api || !state.postrace.token) {
      notify("請用「啟動賽馬研究.command」開啟本機服務後更新；file:// 模式不會直接出網路請求。");
      return;
    }
    if (state.historicalWeather.job?.status === "running") {
      notify("歷史天氣同步正在進行，請稍候。");
      return;
    }
    state.historicalWeather.error = "";
    state.historicalWeather.job = { status: "running", completed: 0, total: 5 };
    render();
    try {
      updateHistoricalWeatherState(await localJson("/api/historical-weather/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Local-Token": state.postrace.token },
        body: JSON.stringify({ date: meetingDate, venue: data.source.venueCode }),
      }));
      scheduleHistoricalWeatherPoll();
    } catch (error) {
      state.historicalWeather.job = { status: "failed", completed: 0, total: 5 };
      state.historicalWeather.error = error.message;
      render();
      notify(`未能開始歷史天氣同步：${error.message}`);
    }
  }
  async function syncPostrace() {
    if (!serviceEligible) { notify(pdfOnlyMessage); return; }
    if (!localServiceMode() || !state.postrace.api || !state.postrace.token) {
      notify("請用「啟動賽馬研究.command」開啟本機服務後更新；file:// 模式不會直接出網路請求。");
      return;
    }
    if (state.postrace.job?.status === "running") {
      notify("同步正在進行，請稍候。");
      return;
    }
    state.postrace.error = "";
    state.postrace.job = { status: "running", completed: 0, total: data.races.length };
    render();
    notify("已開始逐場讀取官方公開賽果頁；不會自動重試或提交投注。");
    try {
      updatePostraceState(await localJson("/api/postrace/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Local-Token": state.postrace.token },
        body: JSON.stringify({ date: meetingDate, venue: data.source.venueCode }),
      }));
      schedulePostracePoll();
    } catch (error) {
      state.postrace.job = { status: "failed", completed: 0, total: data.races.length };
      state.postrace.error = error.message;
      render();
      notify(`未能開始同步：${error.message}`);
    }
  }
  function download(filename, contents, type = "application/json") {
    const blob = new Blob([contents], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`已在本機匯出 ${filename}，沒有上傳。`);
  }
  function nav() {
    const items = [[home, "賽日總覽"], ["/markets", "市場／來源"], ["/research/tickets", "注項試算"], ["/research/review", "賽後覆盤"]];
    return `<nav class="section-nav" aria-label="工作區">${items.map(([url, text]) =>
      `<a href="#${url}" ${route().path === url ? 'aria-current="page"' : ""}>${text}</a>`).join("")}</nav>`;
  }
  function retrospectiveBanner() {
    const htmlSnapshot = data.source.status === "public_racecard_html_imported";
    return `<div class="retrospective-banner"><strong>${htmlSnapshot ? "排位表快照提示" : data.source.retrospective === true ? "事後重算提示" : "PDF 研究提示"}：</strong>${esc(researchNotice())}</div>`;
  }
  function researchNotice() {
    if (data.source.status === "public_racecard_html_imported") {
      return `${meetingDate} 的排位表 HTML 快照研究，未鎖定為正式賽前預測；最新 V9.9.1 只作排位三駒研究候選，研究分數不是勝率。`;
    }
    return data.source.retrospective === true
      ? `${meetingDate} 賽前快照於賽後擷取重算，並非當時已鎖定的預測；研究分數不是勝率。`
      : `${meetingDate} 的 PDF 快照研究，未鎖定為正式賽前預測；研究分數不是勝率。`;
  }
  function heading(kicker, title, subtitle) {
    return `<div class="race-view-top"><div><div class="eyebrow">${esc(kicker)}</div><h2>${esc(title)}</h2><p class="race-subtitle">${esc(subtitle)}</p></div></div>`;
  }
  let wetRunnersMemo = null;
  function allWetRunners() {
    if (wetRunnersMemo) return wetRunnersMemo;
    const weather = window.WeatherEngine;
    if (!weather?.collectMeetingWetRunners) return [];
    const ctx = window.MEETING_CONTEXT;
    const contextRows = ctx?.meetingDate === meetingDate && ctx?.rankingEligible === false
      ? (ctx.rainExperience?.rows || []) : [];
    wetRunnersMemo = weather.collectMeetingWetRunners(data, {
      contextRows,
      asOf: data.source.capturedAt,
    });
    return wetRunnersMemo;
  }
  function wetSummaryForEntry(race, entry) {
    const no = engine.fact(entry, "no");
    const found = allWetRunners().find((row) => row.raceNo === race.no && row.horseNo === no);
    if (found) return found;
    const weather = window.WeatherEngine;
    if (!weather?.extractWetRecords) return null;
    return weather.extractWetRecords(entry, { race, asOf: data.source.capturedAt });
  }
  function wetBadgeText(summary) {
    if (!summary || !summary.totalSample) return "";
    const parts = [];
    if (summary.turfSample > 0) {
      parts.push(`草濕 ${summary.turfTop3}/${summary.turfSample}${summary.turfWins > 0 ? ` · ${summary.turfWins}W` : ""}`);
    }
    if (summary.allWeatherSample > 0) {
      parts.push(`泥濕 ${summary.allWeatherTop3}/${summary.allWeatherSample}`);
    }
    return parts.join(" / ");
  }
  function formatWetRecordLine(rec) {
    const vLabel = venueLabel(rec.venue) || "—";
    const sLabel = rec.surface === "TURF" ? "草地" : rec.surface === "ALL_WEATHER" ? "全天候" : "—";
    const dist = rec.distanceM ? `${rec.distanceM}m` : "—";
    return `${rec.date || "—"} ${vLabel}${sLabel} ${dist} ${rec.going} 第${rec.placing}/${rec.fieldSize}`;
  }
  function renderWetRunnersFinder() {
    const all = allWetRunners();
    const turfCount = all.filter((r) => r.turfSample > 0).length;
    const turfTop3Count = all.filter((r) => r.turfTop3 > 0).length;
    const f = state.wetFinder;
    const filtered = all.filter((row) => {
      if (f.surface === "turf" && row.turfSample === 0) return false;
      if (f.surface === "aw" && row.allWeatherSample === 0) return false;
      if (f.raceNo !== "all" && row.raceNo !== Number(f.raceNo)) return false;
      if (f.placedOnly) {
        const hit = f.surface === "turf" ? row.turfTop3 > 0 : f.surface === "aw" ? row.allWeatherTop3 > 0 : row.totalTop3 > 0;
        if (!hit) return false;
      }
      if (f.sameVenue && row.sameVenueTurfSample === 0) return false;
      if (f.sameDistance && row.sameDistanceTurfSample === 0) return false;
      return true;
    });
    const ctx = window.MEETING_CONTEXT;
    const weatherNote = ctx?.meetingDate === meetingDate && ctx?.weather?.warnings?.length
      ? ` · 現時警告：${ctx.weather.warnings.join("、")}`
      : "";
    return `<section class="panel wet-finder-panel">
      <div class="wet-finder-head">
        <div>
          <div class="eyebrow">WET-GOING FINDER · 獨立於 RANKING-V1</div>
          <h3>調取有落雨／濕地經驗的馬匹</h3>
          <p class="panel-note">全賽日共 <strong>${all.length}</strong> 匹有濕地往績（草地濕地 <strong>${turfCount}</strong> 匹、曾於草地濕地上名 <strong>${turfTop3Count}</strong> 匹）${esc(weatherNote)}</p>
        </div>
        <button class="primary-btn" id="toggle-wet-finder" type="button" data-action="toggle-wet-finder" aria-expanded="${f.open ? "true" : "false"}">${f.open ? "收合調取清單" : "一鍵調取落雨馬"}</button>
      </div>
      ${f.open ? `<div class="wet-finder-body">
        <div class="wet-filter-bar">
          <label class="sort-label">場地表面
            <select class="select" id="wet-filter-surface">
              <option value="all" ${f.surface === "all" ? "selected" : ""}>全部濕地 (${all.length})</option>
              <option value="turf" ${f.surface === "turf" ? "selected" : ""}>只看草地濕地 (${turfCount})</option>
              <option value="aw" ${f.surface === "aw" ? "selected" : ""}>僅含全天候濕地</option>
            </select>
          </label>
          <label class="sort-label">場次
            <select class="select" id="wet-filter-race">
              <option value="all" ${f.raceNo === "all" ? "selected" : ""}>全部場次</option>
              ${data.races.map((r) => `<option value="${r.no}" ${String(f.raceNo) === String(r.no) ? "selected" : ""}>第 ${r.no} 場</option>`).join("")}
            </select>
          </label>
          <label class="wet-check"><input type="checkbox" id="wet-filter-placed" ${f.placedOnly ? "checked" : ""}> 只看濕地上名（前三）</label>
          <label class="wet-check"><input type="checkbox" id="wet-filter-venue" ${f.sameVenue ? "checked" : ""}> 同場地草地（${esc(venue)}）</label>
          <label class="wet-check"><input type="checkbox" id="wet-filter-distance" ${f.sameDistance ? "checked" : ""}> 相近途程草地（±200m）</label>
        </div>
        <div class="table-wrap"><table class="wet-table">
          <thead><tr><th>場次／馬匹</th><th>草地濕地（前3/賽）</th><th>全天候濕地</th><th>濕地均分</th><th>濕地往績明細（新→舊）</th></tr></thead>
          <tbody>${filtered.map((row) => {
            const turfLabel = row.turfSample ? `${row.turfTop3}/${row.turfSample}${row.turfWins ? ` (${row.turfWins}W)` : ""}` : "—";
            const awLabel = row.allWeatherSample ? `${row.allWeatherTop3}/${row.allWeatherSample}` : "—";
            const avg = row.turfAvgPerfScore ?? row.avgPerfScore;
            return `<tr>
              <td><a class="wet-race-link" href="#${racePath(row.race)}">R${row.raceNo}</a> <button class="horse-link" data-action="horse" data-race="${row.raceNo}" data-horse="${row.horseNo}"><span class="horse-no">${row.horseNo}</span> ${esc(row.horseName)}</button><span class="table-secondary">${esc(row.jockey)} · ${esc(row.trainer)}</span></td>
              <td><strong class="${row.turfTop3 > 0 ? "wet-hit" : ""}">${esc(turfLabel)}</strong></td>
              <td>${esc(awLabel)}</td>
              <td>${avg == null ? "—" : scoreText(avg)}</td>
              <td><div class="wet-record-list">${row.records.map((rec) => `<span class="wet-pill ${rec.surface === "TURF" ? "turf" : "aw"} ${rec.isTop3 ? "top3" : ""}">${esc(formatWetRecordLine(rec))}</span>`).join("")}</div></td>
            </tr>`;
          }).join("") || '<tr><td colspan="5">沒有符合篩選條件的落雨／濕地經驗馬匹。</td></tr>'}</tbody>
        </table></div>
        <p class="panel-note">說明：草地濕地代碼為 GY（好至黏）、Y（黏）、SY（黏至軟）、S（軟）、H（重／大爛）；全天候濕地為 WS（濕慢）、WF（濕快）、SE（封地）。已自動合併本機保存的賽前官方賽果庫。</p>
      </div>` : ""}
    </section>`;
  }

  const hasCustomWeights = () => Object.keys(baseWeights).some((k) => Number(customWeights[k]) !== Number(baseWeights[k]));
  const activeChampionShort = () => window.MODEL_BENCHMARK_V1?.activeChampion?.shortLabel || "V9";
  const modelShortLabel = (modelOrKey) => {
    if (modelOrKey && typeof modelOrKey === "object" && modelOrKey.modelShort) return modelOrKey.modelShort;
    const key = typeof modelOrKey === "string" ? modelOrKey : modelOrKey?.modelKey;
    if (key === "v991") return window.MODEL_BENCHMARK_V1?.latestResearch?.shortLabel || "V9.9.1";
    return key === "v8" ? activeChampionShort() : "V7";
  };
  function getBenchmarkSummary() {
    const b = window.MODEL_BENCHMARK_V1;
    const latest = b?.latestResearch || {};
    const v8 = b?.activeChampion || {};
    const v8b = b?.v8Baseline || {};
    const v7 = b?.previousChampion || {};
    return {
      raceCount: Number(b?.raceCount) || 2543,
      protocol: b?.protocol || "2023/24–2025/26 嚴格滾動樣本外 (Seasons A/B/C)",
      latest: {
        shortLabel: latest.shortLabel || "V9.9.1",
        modelVersion: latest.modelVersion || "V9.9.1-joint-form96",
        status: latest.status || "research_candidate",
        task: latest.task || "pre_odds_top3",
        protocol: latest.protocol || "11 季主驗證 2015/16–2025/26（9,002 場）",
        n: Number(latest.n) || 9002,
        allThree: Number(latest.allThree) || 466,
        atLeastTwo: Number(latest.atLeastTwo) || 3892,
        ordered: Number(latest.ordered) || 113,
        winnerInThree: Number(latest.winnerInThree) || 4893,
        allThreeRate: Number(latest.allThreeRate) || 0.051766,
        atLeastTwoRate: Number(latest.atLeastTwoRate) || 0.432348,
        round1: {
          allThree: Number(latest.round1?.allThree) || 456,
          atLeastTwo: Number(latest.round1?.atLeastTwo) || 3933,
          ordered: Number(latest.round1?.ordered) || 107,
        },
        deltaAllThree: Number(latest.deltaAllThree ?? 10),
        deltaAllThreePp: Number(latest.deltaAllThreePp ?? 0.111),
        ci95AllThreePp: Array.isArray(latest.ci95AllThreePp) ? latest.ci95AllThreePp : [-0.183, 0.405],
        deltaAtLeastTwo: Number(latest.deltaAtLeastTwo ?? -41),
        marketTop3: latest.marketTop3 || { allThree: 662, atLeastTwo: 4637 },
        v98Top3: latest.v98Top3 || { allThree: 656, atLeastTwo: 4635 },
        seasons: latest.seasons || { up: 5, same: 2, down: 4 },
        trainingCutoff: latest.trainingCutoff || "2026-12-13",
        caveat: latest.caveat || "研究候選；未證實優於終盤市場或 V9.8，亦未通過正式升級門檻；不提供獨贏／位置／連贏機率或 Kelly 注碼。",
      },
      v8: {
        shortLabel: v8.shortLabel || "V9",
        modelVersion: v8.modelVersion || "Hybrid67_V8GroupRoute_33_GBDTv81",
        winLogLoss: Number(v8.winLogLoss) || 2.1461,
        plaLogLoss: Number(v8.plaLogLoss) || 0.4866,
        qinLogLoss: Number(v8.qinLogLoss) || 3.6256,
        top1: Number(v8.top1) || 0.2729,
        top3: Number(v8.top3) || 0.5419,
        qinTop6: Number(v8.qinTop6) || 0.3800,
        flatWinTop1Roi: Number(v8.flatWinTop1Roi ?? -0.1295),
        flatWinTop1LiftVsTakeout: Number(v8.flatWinTop1LiftVsTakeout ?? 0.0455),
        flatPlaTop1LiftVsTakeout: Number(v8.flatPlaTop1LiftVsTakeout ?? 0.0474),
      },
      v8Baseline: {
        modelVersion: v8b.modelVersion || "V8_DeepGRU_H10H12_5seed",
        winLogLoss: Number(v8b.winLogLoss) || 2.1515,
        deltaVsV8: Number(v8b.deltaVsV8 ?? -0.005358),
        pValueVsV8: Number(v8b.pValueVsV8 ?? 0.0036),
      },
      v7: {
        modelVersion: v7.modelVersion || "V7_SeqTx85_V44_15",
        winLogLoss: Number(v7.winLogLoss) || 2.1628,
        top1: Number(v7.top1) || 0.2595,
        top3: Number(v7.top3) || 0.5285,
        qinTop6: Number(v7.qinTop6) || 0.3721,
        flatWinTop1Roi: Number(v7.flatWinTop1Roi ?? -0.1708),
        flatWinTop1LiftVsTakeout: Number(v7.flatWinTop1LiftVsTakeout ?? 0.0042),
      },
      deltaVsV7: Number(b?.deltaVsV7 ?? -0.0167),
      pValueVsV7: Number(b?.pValueVsV7 ?? 0.0008),
    };
  }
  function getPrimaryRunnerRows(race, analysis, activeModel = null) {
    const model = activeModel || getActiveModelView(race);
    const baseByNo = new Map((analysis?.allResults || []).map((item) => [String(engine.fact(item.entry, "no")), item]));
    if (!hasCustomWeights() && model?.status === "validated") {
      return [...(analysis?.allResults || [])]
        .map((item) => {
          const no = String(engine.fact(item.entry, "no"));
          const modelRow = model.probabilities?.[no] || null;
          const modelRank = model.rankByNo?.get(no) ?? null;
          return { item, no, name: engine.fact(item.entry, "name"), modelRow, modelRank };
        })
        .sort((a, b) => ((b.modelRow?.pWin ?? -Infinity) - (a.modelRow?.pWin ?? -Infinity))
          || ((a.item.rank ?? 999) - (b.item.rank ?? 999))
          || (Number(a.no) - Number(b.no)));
    }
    if (!hasCustomWeights() && model?.status === "top3") {
      const pickOrder = (no) => {
        const index = model.pick?.indexOf(Number(no));
        return index == null || index < 0 ? 3 : index;
      };
      return [...(analysis?.allResults || [])]
        .map((item) => {
          const no = String(engine.fact(item.entry, "no"));
          const pTop3 = model.inclusion?.[no];
          return { item, no, name: engine.fact(item.entry, "name"), modelRow: Number.isFinite(pTop3) ? { pTop3 } : null, modelRank: model.rankByNo?.get(no) ?? null };
        })
        .sort((a, b) => (pickOrder(a.no) - pickOrder(b.no))
          || ((b.modelRow?.pTop3 ?? -Infinity) - (a.modelRow?.pTop3 ?? -Infinity))
          || (Number(a.no) - Number(b.no)));
    }
    return (analysis?.results || []).map((item) => {
      const no = String(engine.fact(item.entry, "no"));
      const top3 = model?.status === "top3" ? model.inclusion?.[no] : null;
      return {
        item: baseByNo.get(no) || item,
        no,
        name: engine.fact(item.entry, "name"),
        modelRow: model?.status === "validated" ? (model.probabilities?.[no] || null) : Number.isFinite(top3) ? { pTop3: top3 } : null,
        modelRank: model?.status === "validated" || model?.status === "top3" ? (model.rankByNo?.get(no) ?? null) : null,
      };
    });
  }
  function renderOverview() {
    const bench = getBenchmarkSummary();
    const legacyDetails = window.BACKTEST_SUMMARY_V1 ? `<details class="advice-watch-details" style="margin-top:10px"><summary>檢視早期 ${esc(window.BACKTEST_SUMMARY_V1.protocol?.oosRaceCount ?? 187)} 場線性／邏輯基準（B0 / v1 / v2）</summary><div class="context-strip" style="margin-top:8px">${[
      ["基準 B0 LogLoss", String(window.BACKTEST_SUMMARY_V1.fullOos178?.B0_uniform?.log_loss_multiclass ?? "—")],
      ["v1 校準 LogLoss", String(window.BACKTEST_SUMMARY_V1.fullOos178?.B2_v1_fixed_cal?.log_loss_multiclass ?? "—")],
      ["v2 Logit LogLoss", String(window.BACKTEST_SUMMARY_V1.fullOos178?.U1_v2_logit?.log_loss_multiclass ?? "—")],
      ["v2+市場 Blending", `${window.BACKTEST_SUMMARY_V1.fullOos178?.U2_blend_open_fallback?.log_loss_multiclass ?? "—"} (Top3 ${(Number(window.BACKTEST_SUMMARY_V1.fullOos178?.U2_blend_open_fallback?.top3_win_hit || 0) * 100).toFixed(1)}%)`],
      ["5分鐘子集 Top3", `${(Number(window.BACKTEST_SUMMARY_V1.fiveMinSubset119?.U2_blend_5m?.top3_win_hit || 0) * 100).toFixed(1)}% (119場)`],
      ["前瞻 β (Steam/WP)", "0（診斷模式）"],
    ].map(([k, v]) => `<div class="context-item"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}</div></details>` : "";
    const firstRaceModel = data.races?.[0] ? getActiveModelView(data.races[0]) : null;
    const isCustom = hasCustomWeights();
    const overviewModelLabel = isCustom
      ? `${customLabel()} · 結構模擬`
      : firstRaceModel?.status === "validated"
      ? `${firstRaceModel.modelVersion} · 對照 ranking-v1`
      : firstRaceModel?.status === "top3"
      ? `${modelShortLabel(firstRaceModel)} 最新排位三駒模型 · 對照 ranking-v1`
      : `${customLabel()} · 相對研究訊號`;
    const latestBench = bench.latest;
    const v991Overlay = window.V991_PROSPECTIVE_REGISTRY?.[meetingDate] || null;
    const v991Cutoff = v991Overlay?.trainingCutoff || v991Overlay?.cutoff || latestBench.trainingCutoff;
    const v991StatusText = v991Overlay
      ? `${meetingDate} ${venue}排位快照已套用此模型。cutoff ${v991Cutoff}。`
      : `${meetingDate} ${venue}排位快照尚未載入此模型。`;
    return `<section class="hero">
      <div class="hero-copy"><div class="hero-kicker">${esc(venue)} · ${esc(data.source.course)} · ${esc(meetingDate)}</div>
        <h2>每一個排名，<br>都看得到依據。</h2>
        <p>從官方馬簿拆解近績、條件、檔位與人馬統計。比較訊號、調整權重，再追溯原始資料。</p>
        <div class="notice">資料截點：${esc(data.source.capturedAt)}。${esc(researchNotice())}</div>
      </div>
      <div class="hero-side"><div class="eyebrow">YOUR LOCAL RESEARCH DESK</div><div class="hero-counts"><div><strong>${data.races.length}</strong><span>場${esc(venue)}賽事</span></div><div><strong>${entryCount}</strong><span>匹正選馬快照</span></div></div><p class="panel-note">可外部請求 · 但不連接真實投注<br>${data.source.status === "public_racecard_html_imported" ? "公開排位表 HTML 本機快取 · 無分段明細" : "PDF 文字層核對 · 圖像跑法待覆核"}</p></div>
      </section>
      <div class="toolbar"><div><div class="eyebrow">MEETING OVERVIEW</div><h3>${esc(meetingDate)} · ${esc(venue)} · ${data.races.length} 場</h3></div><span class="toolbar-label">${esc(overviewModelLabel)}</span></div>
      ${renderWetRunnersFinder()}
      <section class="race-grid">${data.races.map((race) => {
        const result = engine.analyze(race, "normal", { weights: customWeights, asOf: data.source.capturedAt });
        const activeModel = getActiveModelView(race);
        const isTop3Model = activeModel.status === "top3";
        const topRows = getPrimaryRunnerRows(race, result, activeModel).slice(0, 3);
        const usingModel = !hasCustomWeights() && (activeModel.status === "validated" || isTop3Model);
        const modelShort = modelShortLabel(activeModel);
        const latest = latestMarketQuotes(race);
        const nameNorm = String(race.name || "").replace(/\s+/g, "");
        const hasClassAndDistInTitle = race.className && nameNorm.includes(String(race.className).replace(/\s+/g, "")) && nameNorm.includes(`${race.distance}米`);
        const metaTags = hasClassAndDistInTitle
          ? `<span class="tag muted">${esc(race.track || data.source.course || venue)}</span><span class="tag muted">${race.entries.length} 匹</span>`
          : `<span class="tag">${esc(race.className)}</span><span class="tag muted">${race.distance} 米</span>`;
        return `<article class="race-card"><div class="race-head"><div class="race-no">${String(race.no).padStart(2, "0")}</div><span class="race-time">${esc(race.time)}</span></div>
          <h3 class="race-name">${esc(race.name)}</h3><div class="race-meta">${metaTags}<span class="tag ${usingModel ? "" : "muted"}">${usingModel ? (isTop3Model ? `${modelShort} 三駒模型` : `${modelShort} 模型齊備`) : `${result.results.length}／${race.entries.length} 匹可分析`}</span></div>
          <hr class="card-rule"><div class="mini-list">${topRows.map((row, i) => {
            const badge = (label, value) => `<span class="odds-badge"><b>${label}</b> ${Number.isFinite(value) ? Number(value).toFixed(2) : "—"}</span>`;
            const rankNum = usingModel ? (isTop3Model ? i + 1 : (row.modelRank || i + 1)) : row.item.rank;
            const rightMetric = usingModel && row.modelRow
              ? isTop3Model ? `${(row.modelRow.pTop3 * 100).toFixed(1)}%` : `${(row.modelRow.pWin * 100).toFixed(1)}%`
              : scoreText(row.item.score);
            return `<div class="mini-row"><span class="rank-pill ${i ? "alt" : ""}" title="模型第 ${rankNum} 選">${rankNum}</span><div class="mini-runner"><div class="mini-runner-title"><span class="mini-saddle-no">#${row.no}</span><span class="mini-horse-name">${esc(row.name)}</span></div><div class="odds-badges">${badge("獨贏", latest[`WIN:${row.no}`]?.quote?.value?.value)}${badge("位置", latest[`PLA:${row.no}`]?.quote?.value?.value)}</div></div><span class="mini-score">${rightMetric}</span></div>`;
          }).join("") || '<p class="panel-note">資料不足，未有有效排名。</p>'}</div>
          <a class="card-action" href="#${racePath(race)}">開啟第 ${race.no} 場研究工作台 <span aria-hidden="true">↗</span></a></article>`;
      }).join("")}</section>
      <details class="panel benchmark-panel benchmark-drawer">
        <summary class="benchmark-summary">
          <div class="benchmark-summary-left">
            <span class="eyebrow">MODEL BENCHMARK</span>
            <strong>正式冠軍 ${esc(bench.v8.shortLabel)}（LL ${bench.v8.winLogLoss.toFixed(4)}）· 研究模型 ${esc(latestBench.shortLabel)}（三駒全中 ${(latestBench.allThreeRate * 100).toFixed(2)}%）</strong>
          </div>
          <span class="tag muted">展開驗證明細 ▾</span>
        </summary>
        <div class="benchmark-drawer-body">
          <div class="panel-head"><div><div class="eyebrow">LATEST MODEL · ${esc(latestBench.shortLabel)} 排位三駒</div><h3>最新模型 ${esc(latestBench.shortLabel)}（每場固定選三匹・不用當場賠率）</h3></div><span class="tag">${esc(latestBench.protocol)}</span></div>
          <div class="context-strip">${[
            [`最新模型版本`, `${latestBench.modelVersion} · 研究候選`],
            [`${latestBench.shortLabel} 主驗證`, `${latestBench.n.toLocaleString("en-US")} 場（11 季）`],
            [`${latestBench.shortLabel} 三匹全中（不計次序）`, `${latestBench.allThree} 場（${(latestBench.allThreeRate * 100).toFixed(2)}%）`],
            [`${latestBench.shortLabel} 至少中兩匹`, `${latestBench.atLeastTwo.toLocaleString("en-US")} 場（${(latestBench.atLeastTwoRate * 100).toFixed(2)}%）`],
            [`${latestBench.shortLabel} 次序全中`, `${latestBench.ordered} 場`],
            [`對第一版全中`, `${latestBench.round1.allThree} → ${latestBench.allThree}（+${latestBench.deltaAllThree} 場 / +${latestBench.deltaAllThreePp.toFixed(3)}pp，95% CI ${latestBench.ci95AllThreePp[0].toFixed(3)} 至 ${latestBench.ci95AllThreePp[1].toFixed(3)}）`],
            [`對終盤賠率三匹（僅對照）`, `全中 ${latestBench.marketTop3.allThree} 場 · 至少兩匹 ${latestBench.marketTop3.atLeastTwo.toLocaleString("en-US")} 場`],
            [`季度方向（全中）`, `${latestBench.seasons.up} 升 / ${latestBench.seasons.same} 同 / ${latestBench.seasons.down} 跌`],
          ].map(([k, v]) => `<div class="context-item"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}</div>
          <p class="panel-note">${esc(latestBench.caveat)} ${esc(v991StatusText)}</p>
          <hr class="card-rule">
          <div class="panel-head"><div><div class="eyebrow">WALK-FORWARD OOS BENCHMARK</div><h3>正式彩池模型驗證摘要（${esc(bench.raceCount)} 場滾動樣本外）</h3></div><span class="tag">${esc(bench.protocol)}</span></div><div class="context-strip">${[
          [`現行冠軍 ${bench.v8.shortLabel} (跨家族混合)`, `${bench.v8.winLogLoss.toFixed(4)}（${bench.v8.modelVersion}）`],
          [`${bench.v8.shortLabel} WIN 首選 / 前三`, `${(bench.v8.top1 * 100).toFixed(1)}% / ${(bench.v8.top3 * 100).toFixed(1)}%`],
          [`${bench.v8.shortLabel} 連贏 Top-6 覆蓋`, `${(bench.v8.qinTop6 * 100).toFixed(2)}%`],
          [`${bench.v8.shortLabel} WIN 平注 vs 17.5%抽水`, `+${(bench.v8.flatWinTop1LiftVsTakeout * 100).toFixed(2)}%（ROI ${(bench.v8.flatWinTop1Roi * 100).toFixed(2)}%）`],
          [`${bench.v8.shortLabel} PLA 平注 vs 17.5%抽水`, `+${(bench.v8.flatPlaTop1LiftVsTakeout * 100).toFixed(2)}%`],
          ["前代 V8.0 / V7 基準", `V8 ${bench.v8Baseline.winLogLoss.toFixed(4)}（p=${bench.v8Baseline.pValueVsV8.toFixed(4)}）· V7 ${bench.v7.winLogLoss.toFixed(4)}`],
        ].map(([k, v]) => `<div class="context-item"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}</div>${legacyDetails}
        </div>
      </details>`;
  }
  const customLabel = () => Object.keys(baseWeights).every((k) => customWeights[k] === baseWeights[k]) ? "ranking-v1" : "自訂權重情境";
  function renderOfficialTurf(race) {
    const data = window.OFFICIAL_TURF;
    const meeting = data?.meetings?.find((item) => item.meetingDate === meetingDate);
    const matched = meeting?.races?.find((item) => item.raceNo === race.no);
    if (!matched) return "";
    return `<div class="explain"><strong>官方草地資料</strong><br>${esc(matched.course)} · ${esc(matched.going)} · ${esc(matched.distance)} 米<br><small>來自已保存官方賽果；風速頁沒有直接提供草地風速，因此沒有加入風向或風速。</small></div>`;
  }
  function renderMeetingContext(race) {
    const context = window.MEETING_CONTEXT;
    const weatherBlock = (() => {
      if (!context || context.meetingDate !== meetingDate || context.rankingEligible !== false) return "";
      const weather = context.weather || {};
      const stations = (weather.stations || []).map((station) => {
        const rain = station.rainfallMinMm == null ? "雨量未提供" : `${station.rainfallMinMm}–${station.rainfallMaxMm} mm`;
        return `<div class="context-item"><span>${esc(station.place)}${station.rainfallProxy ? "（雨量用灣仔）" : ""}</span><strong>${esc(station.temperatureC)}°C · ${esc(rain)}</strong></div>`;
      }).join("");
      return `<strong>地區天氣 · ${esc(weather.updateTime || "未提供")}</strong><br>${stations}<br>${(weather.warnings || []).map(esc).join("；") || "沒有天氣警告"}<br>`;
    })();
    const raceWet = allWetRunners().filter((row) => row.raceNo === race.no);
    const turfWet = raceWet.filter((row) => row.turfSample > 0);
    const awOnly = raceWet.filter((row) => row.turfSample === 0 && row.allWeatherSample > 0);
    const formatItem = (row) => `<button class="horse-link inline-wet-link" data-action="horse" data-race="${race.no}" data-horse="${row.horseNo}">${row.horseNo} ${esc(row.horseName)}</button> (${row.turfSample ? `草濕${row.turfTop3}/${row.turfSample}` : `泥濕${row.allWeatherTop3}/${row.allWeatherSample}`})`;
    const rainSummary = raceWet.length
      ? `${turfWet.length ? `草地濕地（${turfWet.length} 匹）：${turfWet.map(formatItem).join("、")}` : "本場無草地濕地往績"}${awOnly.length ? `<br>僅全天候濕地（${awOnly.length} 匹）：${awOnly.map(formatItem).join("、")}` : ""}`
      : "本場近五仗及已保存官方賽果均無濕地樣本";
    return `<div class="explain">${weatherBlock}<strong>本場落雨／濕地經驗（點擊查看明細）</strong><br>${rainSummary}<br><small>區分草地與全天候濕地，只供對照，不改變 ranking-v1。</small></div>`;
  }
  function weightControls() {
    return `<details class="weight-controls"><summary>自訂訊號權重 · ${customLabel()}</summary><form id="weight-form">
      ${Object.keys(labels).map((key) => `<label class="weight-row" for="weight-${key}"><span>${labels[key]}</span><input id="weight-${key}" name="${key}" type="number" min="0" max="100" step="1" value="${customWeights[key]}" required></label>`).join("")}
      <p class="panel-note">按比例正規化至 100%；零權重不參與計算。儲存於本機瀏覽器，不上傳。</p>
      <div class="button-row"><button class="primary-btn" type="submit">套用權重</button><button class="ghost-btn" type="button" data-action="reset-weights">重設</button></div></form></details>`;
  }
  const ADVICE_POOLS = [
    ["WIN", "獨贏", 1, false], ["PLA", "位置", 1, false], ["QIN", "連贏", 2, false],
    ["QPL", "位置Q", 2, false], ["FCT", "二重彩", 2, true], ["TCE", "三重彩", 3, true], ["TRI", "單T", 3, false],
  ];
  function adviceBankrollValue(value = state.adviceBankroll) {
    const amount = Number(value);
    return Number.isInteger(amount) && amount >= 10 && amount <= 100000 ? amount : null;
  }
  function allocateIntegerWeights(items, weights, bankroll) {
    const safeWeights = weights.map((weight) => Math.max(0, weight));
    const weightTotal = safeWeights.reduce((sum, weight) => sum + weight, 0);
    const usable = weightTotal > 0 ? safeWeights : items.map(() => 1);
    const usableTotal = usable.reduce((sum, weight) => sum + weight, 0);
    let remainder = bankroll;
    return items.map((item, index) => {
      const stake = index === items.length - 1 ? remainder : Math.min(Math.round(usable[index] / usableTotal * bankroll), Math.max(0, remainder));
      remainder -= stake;
      return { item, stake };
    });
  }
  function adviceSplitPercents() {
    if (state.adviceSplit === "weighted") return [25, 25, 10, 10, 10, 10, 10];
    if (state.adviceSplit === "custom") return ADVICE_POOLS.map(([code]) => state.adviceCustomDraft[code]);
    return [16, 14, 14, 14, 14, 14, 14];
  }
  function adviceComboKey(pool, horses) {
    const ordered = ["FCT", "TCE"].includes(pool);
    const numbers = ordered ? horses.map((item) => item.entry.no) : horses.map((item) => item.entry.no).sort((a, b) => a - b);
    return `${ordered ? "ordered" : "combo"}-${numbers.join("-")}`;
  }
  function adviceSingleOptions(rows, quotes, pool) {
    const eligible = rows.filter((item) => item.rank && Number.isFinite(item.score) && Number.isFinite(quotes[`${pool}:${item.entry.no}`]?.quote?.value?.value));
    if (!eligible.length) return [];
    const marketRank = new Map(eligible.toSorted((a, b) => quotes[`${pool}:${a.entry.no}`].quote.value.value - quotes[`${pool}:${b.entry.no}`].quote.value.value).map((item, index) => [item.entry.no, index + 1]));
    const ranked = eligible.map((item) => ({ item, gap: marketRank.get(item.entry.no) - item.rank }));
    const selected = [
      ...ranked.filter((item) => item.gap >= 3).sort((a, b) => b.gap - a.gap || a.item.rank - b.item.rank).slice(0, 3),
      ...ranked.filter((item) => item.gap <= -3).sort((a, b) => a.gap - b.gap || a.item.rank - b.item.rank).slice(0, 3),
    ];
    return [...new Map(selected.map((item) => [item.item.entry.no, item])).values()].map((item) => ({
      horses: [item.item], score: item.item.score, gap: item.gap, marketRank: marketRank.get(item.item.entry.no),
      quote: quotes[`${pool}:${item.item.entry.no}`].quote.value.value,
    }));
  }
  function adviceComboOption(rows, quotes, pool, count, ordered) {
    const ranked = rows.filter((item) => item.rank && Number.isFinite(item.score)).sort((a, b) => a.rank - b.rank);
    if (ranked.length < count || ranked[count - 1].rank !== count) return [];
    const horses = ranked.slice(0, count);
    const key = adviceComboKey(pool, horses);
    const quote = quotes[`${pool}:${key}`]?.quote?.value?.value;
    return [{ horses, score: horses.reduce((sum, item) => sum + item.score, 0), quote: Number.isFinite(quote) && quote > 1 ? quote : null, ordered }];
  }
  function normalizedClass(value) {
    const named = { 第一班: "1", 第二班: "2", 第三班: "3", 第四班: "4", 第五班: "5" };
    return named[value] || (value == null ? null : String(value));
  }
  function placeHistoryFor(entry) {
    const cutoff = Date.parse(data.source.capturedAt);
    const lines = [];
    for (const meeting of window.SHEET_HISTORY?.meetings || []) {
      const date = Date.parse(`${meeting.date}T00:00:00+08:00`);
      if (!(date < cutoff)) continue;
      for (const race of meeting.races) {
        const runner = race.runners.find((item) => item.name === entry.name);
        if (!runner || runner.finish < 1 || runner.finish > runner.fieldSize) continue;
        lines.push({ date: meeting.date, venue: null, distance: race.distance, classBand: normalizedClass(race.classBand), finish: runner.finish, fieldSize: runner.fieldSize });
      }
    }
    for (const line of entry.formLines || []) {
      const date = Date.parse(line.date?.value || line.date);
      const finish = Number(line.placing?.value ?? line.placing);
      const fieldSize = Number(line.fieldSize?.value ?? line.fieldSize);
      if (!(date < cutoff) || !Number.isInteger(finish) || finish < 1 || finish > fieldSize) continue;
      const key = `${new Date(date).toISOString().slice(0, 10)}:${finish}:${fieldSize}`;
      if (lines.some((item) => `${item.date}:${item.finish}:${item.fieldSize}` === key)) continue;
      lines.push({ date: new Date(date).toISOString().slice(0, 10), venue: line.venue?.value ?? line.venue ?? null, distance: Number(line.distanceM?.value ?? line.distanceM), classBand: normalizedClass(line.classBand?.value ?? line.classBand), finish, fieldSize });
    }
    return lines;
  }
  function advicePlaceOptions(race, rows, quotes) {
    const raceClass = normalizedClass(engine.fact(race, "classBand") || engine.fact(race, "className"));
    const profiles = rows.filter((item) => item.rank).map((item) => {
      const history = placeHistoryFor(item.entry);
      const conditional = history.filter((line) => line.venue === race.venue && line.distance === race.distance && line.classBand === raceClass);
      const selected = conditional.length ? conditional : history;
      const top3 = selected.filter((line) => line.finish <= 3).length;
      return { item, sample: selected.length, top3, conditional: conditional.length > 0 };
    }).filter((profile) => profile.top3 > 0);
    if (profiles.length < 2) return [];
    const pairs = [];
    for (let left = 0; left < profiles.length; left += 1) {
      for (let right = left + 1; right < profiles.length; right += 1) {
        const horses = [profiles[left], profiles[right]].sort((a, b) => a.item.entry.no - b.item.entry.no);
        pairs.push({ horses: horses.map((profile) => profile.item), profiles: horses, score: horses[0].top3 + horses[1].top3, quote: null });
      }
    }
    pairs.sort((a, b) => Math.min(b.profiles[0].top3, b.profiles[1].top3) - Math.min(a.profiles[0].top3, a.profiles[1].top3)
      || b.score - a.score
      || (b.profiles[0].top3 / b.profiles[0].sample + b.profiles[1].top3 / b.profiles[1].sample) - (a.profiles[0].top3 / a.profiles[0].sample + a.profiles[1].top3 / a.profiles[1].sample)
      || (a.profiles[0].item.rank + a.profiles[1].item.rank) - (b.profiles[0].item.rank + b.profiles[1].item.rank)
      || a.profiles[0].item.entry.no - b.profiles[0].item.entry.no);
    return pairs.slice(0, 3).map((pair) => {
      const key = adviceComboKey("QPL", pair.horses);
      const quote = quotes[`QPL:${key}`]?.quote?.value?.value;
      return { ...pair, ordered: false, quote: Number.isFinite(quote) && quote > 1 ? quote : null };
    });
  }
  function advicePoolOptions(race, rows, quotes, pool) {
    if (pool === "QPL") return advicePlaceOptions(race, rows, quotes);
    if (pool === "WIN" || pool === "PLA") return adviceSingleOptions(rows, quotes, pool);
    const definition = ADVICE_POOLS.find(([code]) => code === pool);
    return adviceComboOption(rows, quotes, pool, definition[2], definition[3]);
  }
  function isLongshotAdviceOption(row, model) {
    if (!row || row.pool === "QIN") return false;
    const hno = String(row.key).split(":")[0];
    const rank = model.rankByNo.get(hno) ?? 99;
    return row.decimalOdds > 20 || rank > 4;
  }
  function formatAdviceCopyText(race, summary) {
    const modelShort = modelShortLabel(summary.model);
    const modeLabel = summary.mode === "kelly" ? "理論Kelly" : summary.mode === "flat_ref" ? "平注參考" : "主力護欄";
    const head = `${meetingDate} ${venueLabel(race.venue)} R${race.no}｜${modelShort} (${modeLabel})`;
    if (summary.status === "unready") return `${head}｜模型未就緒`;
    if (summary.mode === "flat_ref") {
      const topWin = summary.topWinEntries.slice(0, 2).map((x) => `#${x.no}${x.name}(${(x.pWin * 100).toFixed(1)}%)`).join("、");
      const topQin = summary.model.topPairs.slice(0, 2).map((p) => `${p.horses[0]}×${p.horses[1]}`).join("、");
      return `${head}｜WIN平注焦點 ${topWin}｜QIN焦點 ${topQin}`;
    }
    if (!summary.activeRows.length) {
      return `${head}｜嚴控空倉 HK$0（最高Edge ${summary.maxEdge == null ? "未報價" : `${(summary.maxEdge * 100).toFixed(1)}%`}）`;
    }
    const items = summary.activeRows.map((row) => {
      const tag = row.pool === "QIN" ? row.key.replace("-", "×") : `#${String(row.key).split(":")[0]}`;
      return `${row.pool} ${tag} HK$${Math.round(row.stakeCents / 100)} (+${(row.edge * 100).toFixed(1)}%)`;
    });
    return `${head}｜共 HK$${Math.round(summary.activeStakeCents / 100)}｜${items.join(" · ")}`;
  }
  function computeRaceAdviceSummary(race, modeOverride = null) {
    const model = getActiveModelView(race);
    const mode = ["guarded", "kelly", "flat_ref"].includes(modeOverride || state.adviceMode)
      ? (modeOverride || state.adviceMode) : "guarded";
    const bankroll = Math.max(100, Math.round(Number(state.kelly.bankroll) || 10000));
    const activeStarters = race.entries.filter((e) => e.entryStatus !== "withdrawn");
    const entryByNo = new Map(activeStarters.map((e) => [String(engine.fact(e, "no")), e]));
    const latestQuotes = latestMarketQuotes(race);
    if (model.status !== "validated") {
      return { status: "unready", mode, model, bankroll, entryByNo, latestQuotes, activeRows: [], activeStakeCents: 0, guardedRows: [], longshotRows: [], positiveRows: [], quotedRows: [], topWinEntries: [], crossPoolHorses: new Set(), hasOdds: false, maxEdge: null, copyText: `${meetingDate} R${race.no}｜模型未就緒` };
    }
    const built = v7ModelOptions(race, model);
    const alloc = window.KellyEngine?.allocateRace({
      bankrollCents: Math.round(bankroll * 100),
      calibrationStatus: "validated",
      config: {
        fraction: state.kelly.fraction,
        minEdge: state.kelly.minEdge,
        maxSingleFraction: state.kelly.maxSingle,
        maxRaceFraction: state.kelly.maxRace,
        unitCents: 1000,
      },
      options: built.options,
    });
    if (!alloc) {
      return { status: "unready", mode, model, bankroll, entryByNo, latestQuotes, activeRows: [], activeStakeCents: 0, guardedRows: [], longshotRows: [], positiveRows: [], quotedRows: [], topWinEntries: [], crossPoolHorses: new Set(), hasOdds: false, maxEdge: null, copyText: `${meetingDate} R${race.no}｜KellyEngine 未載入` };
    }
    const positiveRows = alloc.allocations
      .filter((r) => r.stakeCents > 0)
      .toSorted((a, b) => (b.edge ?? -9) - (a.edge ?? -9) || (b.probability ?? 0) - (a.probability ?? 0));
    const quotedRows = alloc.allocations
      .filter((r) => Number.isFinite(r.probability) && Number.isFinite(r.decimalOdds))
      .toSorted((a, b) => (b.edge ?? -9) - (a.edge ?? -9) || (b.probability ?? 0) - (a.probability ?? 0));
    const guardedRows = positiveRows.filter((r) => !isLongshotAdviceOption(r, model));
    const longshotRows = positiveRows.filter((r) => isLongshotAdviceOption(r, model));
    const activeRows = mode === "guarded" ? guardedRows : mode === "kelly" ? positiveRows : [];
    const activeStakeCents = activeRows.reduce((sum, r) => sum + r.stakeCents, 0);
    const activeEvCents = activeRows.reduce((sum, r) => sum + (Number.isFinite(r.edge) ? r.stakeCents * r.edge : 0), 0);
    const maxEdge = quotedRows.length && Number.isFinite(quotedRows[0].edge) ? quotedRows[0].edge : null;
    const positivePoolsByHorse = new Map();
    for (const r of positiveRows) {
      if (r.pool === "WIN" || r.pool === "PLA") {
        const hno = String(r.key).split(":")[0];
        if (!positivePoolsByHorse.has(hno)) positivePoolsByHorse.set(hno, new Set());
        positivePoolsByHorse.get(hno).add(r.pool);
      }
    }
    const crossPoolHorses = new Set([...positivePoolsByHorse.entries()].filter(([, s]) => s.size > 1).map(([h]) => h));
    const topWinEntries = [...model.rankByNo.entries()]
      .toSorted((a, b) => a[1] - b[1])
      .slice(0, 3)
      .map(([no, rank]) => {
        const p = model.probabilities[no];
        const e = entryByNo.get(no);
        const name = e ? engine.fact(e, "name") : `#${no}`;
        const winOdds = latestQuotes[`WIN:${no}`]?.quote?.value?.value;
        const fairOdds = p?.pWin > 1e-12 ? 1 / p.pWin : null;
        const edge = Number.isFinite(winOdds) && p ? (p.pWin * winOdds - 1) : null;
        return { no, rank, name, pWin: p?.pWin || 0, pPlace: p?.pPlace || 0, fairOdds, winOdds, edge };
      });
    const status = !quotedRows.length ? "no_odds"
      : activeRows.length ? "ready"
      : (mode === "guarded" && longshotRows.length) ? "guarded_hold"
      : "hold";
    const summary = {
      status, mode, model, alloc, bankroll, entryByNo, latestQuotes,
      positiveRows, quotedRows, guardedRows, longshotRows, activeRows,
      activeStakeCents, activeExposureFraction: bankroll > 0 ? activeStakeCents / (bankroll * 100) : 0,
      activeEvCents, maxEdge, crossPoolHorses, topWinEntries, hasOdds: quotedRows.length > 0,
    };
    summary.copyText = formatAdviceCopyText(race, summary);
    return summary;
  }
  function computeMeetingAdviceOverview() {
    return (data.races || []).map((r) => {
      const s = computeRaceAdviceSummary(r);
      return {
        raceNo: r.no,
        status: s.status,
        activeCount: s.activeRows.length,
        rawCount: s.positiveRows.length,
        longshotCount: s.longshotRows.length,
        activeStakeCents: s.activeStakeCents,
        maxEdge: s.maxEdge,
        hasOdds: s.hasOdds,
      };
    });
  }
  function renderBettingAdvice(race) {
    const summary = computeRaceAdviceSummary(race);
    const { model, bankroll, latestQuotes, entryByNo } = summary;
    const overview = computeMeetingAdviceOverview();
    const controls = `<div class="advice-controls-bar">
      <div class="advice-mode-group" role="group" aria-label="實戰策略模式">
        ${[
          ["guarded", "🎯 精選主力護欄"],
          ["kelly", "📐 理論分數 Kelly"],
          ["flat_ref", "⚖️ 模型平注參考"],
        ].map(([m, lbl]) => `<button type="button" class="advice-mode-btn ${summary.mode === m ? "active" : ""}" data-action="select-advice-mode" data-advice-mode="${m}" aria-pressed="${summary.mode === m}">${lbl}</button>`).join("")}
      </div>
      <div class="advice-ctrl-inputs">
        <label class="advice-bankroll" for="advice-bankroll">研究本金 HK$<input id="advice-bankroll" type="number" inputmode="numeric" min="100" step="100" value="${bankroll}"></label>
        <label class="advice-ctrl">凱利<select id="advice-fraction" class="select">${[[0.125, "1/8 保守"], [0.25, "1/4 預設"], [0.5, "1/2 進取"]].map(([v, t]) => `<option value="${v}" ${Math.abs(state.kelly.fraction - v) < 1e-6 ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="advice-ctrl">Edge 門檻<select id="advice-min-edge" class="select">${[[0, "0%"], [0.05, "+5%"], [0.1, "+10%"], [0.15, "+15%"]].map(([v, t]) => `<option value="${v}" ${Math.abs(state.kelly.minEdge - v) < 1e-6 ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="advice-ctrl">單場上限<select id="advice-max-race" class="select">${[[0.05, "5%"], [0.1, "10%"]].map(([v, t]) => `<option value="${v}" ${Math.abs(state.kelly.maxRace - v) < 1e-6 ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      </div>
    </div>`;
    const heatStrip = `<div class="meeting-heat-strip" role="navigation" aria-label="全賽日 R1–R${overview.length} 資金熱力導覽">
      ${overview.map((ov) => {
        const current = ov.raceNo === race.no;
        const tone = ov.status === "ready" ? "ready" : ov.status === "guarded_hold" ? "warn" : ov.hasOdds ? "hold" : "no-odds";
        const sub = ov.activeCount ? `${money(ov.activeStakeCents).replace("HK$ ", "$")}`
          : ov.longshotCount ? "攔截冷門"
          : ov.hasOdds ? "空倉" : "待賠率";
        const edgeTxt = ov.maxEdge != null && ov.maxEdge > 0 ? `+${(ov.maxEdge * 100).toFixed(0)}%` : "";
        return `<button type="button" class="heat-pill ${tone}${current ? " current" : ""}" data-action="jump-race" data-race="${ov.raceNo}" aria-current="${current ? "page" : "false"}" title="第 ${ov.raceNo} 場：${sub}${edgeTxt ? ` · 最高 Edge ${edgeTxt}` : ""}"><strong>R${ov.raceNo}</strong><span>${esc(sub)}</span>${edgeTxt ? `<em class="heat-edge">${esc(edgeTxt)}</em>` : ""}</button>`;
      }).join("")}
    </div>`;

    if (model.status === "top3") {
      const modelShort = modelShortLabel(model);
      const bench = getBenchmarkSummary();
      const picks = model.pick.map((no) => {
        const entry = entryByNo.get(String(no));
        const name = entry ? engine.fact(entry, "name") : (model.raceArtifact?.names?.[no - 1] || `#${no}`);
        return { no, name, inclusion: model.inclusion?.[String(no)] ?? 0 };
      });
      const top3Heat = `<div class="meeting-heat-strip" role="navigation" aria-label="全賽日 ${esc(modelShort)} 三駒導覽">${data.races.map((item) => {
        const view = item.no === race.no ? model : getActiveModelView(item);
        const pickText = view.status === "top3" ? view.pick.join("·") : "—";
        const current = item.no === race.no;
        return `<button type="button" class="heat-pill ready${current ? " current" : ""}" data-action="jump-race" data-race="${item.no}" aria-current="${current ? "page" : "false"}" title="第 ${item.no} 場 ${esc(modelShort)} 三駒：${esc(pickText)}"><strong>R${item.no}</strong><span>${esc(pickText)}</span></button>`;
      }).join("")}</div>`;
      const firstRound = Array.isArray(model.raceArtifact?.round1Pick) ? model.raceArtifact.round1Pick.join("·") : "—";
      const pickCards = picks.map((pick, index) => `<article class="advice-pick-card">
        <div class="advice-pick-top"><div><span class="tag">${esc(modelShort)} 第 ${index + 1} 選</span> <strong>${esc(pick.no)}號 ${esc(pick.name)}</strong></div><strong class="advice-stake-amt">入前三 ${(pick.inclusion * 100).toFixed(1)}%</strong></div>
        <div class="advice-pick-metrics"><span>模型排名 <b>#${model.rankByNo?.get(String(pick.no)) ?? index + 1}</b></span><span>三駒組合分數 <b>${(model.setScore * 100).toFixed(2)}%</b></span><span>模型 <b>${esc(model.modelVersion)}</b></span></div>
        <div class="advice-pick-foot"><div class="advice-pick-flags"><span class="sig-badge blue">★ 選入三駒</span></div></div>
      </article>`).join("");
      return `<section class="panel advice-studio" id="advice-studio" aria-label="最新模型決策台">
        <div class="advice-studio-inner">
          <div class="advice-head-row"><div><h3>最新模型 · ${esc(modelShort)} 排位三駒</h3><div class="advice-model-meta"><span class="tag">${esc(model.modelVersion)}</span><span class="tag muted">cutoff ${esc(model.trainingCutoff)}</span><span class="tag muted">${esc(modelShort)} research overlay</span><span class="tag muted">研究候選 · 未升級正式彩池模型</span></div></div></div>
          ${top3Heat}
          <div class="advice-verdict no-odds"><strong>🎯 第 ${race.no} 場 ${esc(modelShort)} 三駒：${picks.map((pick) => `${pick.no} ${pick.name}`).join(" → ")}</strong><span>排位階段不用當場賠率；入前三機率由完整三駒組合分布邊際化。第一輪版本：${esc(firstRound)}。</span></div>
          <div class="advice-pick-list">${pickCards}</div>
          <p class="panel-note">此模型每場固定選三匹並估算入前三機率，不提供獨贏／位置／連贏機率或派彩校準，因此不計算 Kelly 注碼或真實投注建議。主驗證 11 季 ${bench.latest.n.toLocaleString("en-US")} 場：三匹全中 ${(bench.latest.allThreeRate * 100).toFixed(2)}%、至少中兩匹 ${(bench.latest.atLeastTwoRate * 100).toFixed(2)}%；未證實優於終盤市場或 V9.8。</p>
        </div>
      </section>`;
    }

    if (model.status !== "validated") {
      return `<section class="panel advice-studio" id="advice-studio" aria-label="投注決策指揮台"><div class="advice-studio-inner"><div class="advice-head-row"><div><h3>投注決策指揮台 · 模型未就緒</h3></div></div>${heatStrip}${controls}<div class="blocked">當日嚴格因果模型推論不可用（${esc(model.reason || "missing_artifact")}）；為免誤導，不提供 heuristic 替代或注碼。</div></div></section>`;
    }

    const bench = getBenchmarkSummary();
    const modelShort = modelShortLabel(model);
    const switcher = model.availableModels.length > 1
      ? `<div class="model-switch" role="group" aria-label="模型版本切換">${model.availableModels.map((k) => {
          const ll = model.modelLossByKey?.[k] ?? (k === "v8" ? bench.v8.winLogLoss : bench.v7.winLogLoss);
          return `<button type="button" class="model-switch-btn ${k === model.modelKey ? "active" : ""}" data-action="switch-model" data-model="${k}" aria-pressed="${k === model.modelKey}">${esc(modelShortLabel(k))} · ${ll.toFixed(4)}</button>`;
        }).join("")}</div>`
      : "";
    const quoteTimes = Object.values(latestQuotes).map((q) => Date.parse(q?.asOf || "")).filter(Number.isFinite);
    const freshText = quoteTimes.length
      ? `賠率 ${new Date(Math.max(...quoteTimes)).toLocaleTimeString("zh-HK", { hour: "2-digit", minute: "2-digit", hour12: false })}`
      : "尚無即時賠率";
    const modelHeader = `<div class="advice-head-row">
        <div><h3>投注決策指揮台 · ${esc(modelShort)}</h3><div class="advice-model-meta"><span class="tag">${esc(model.modelVersion)}</span>${model.oosWinLogLoss ? `<span class="tag muted">OOS LL ${model.oosWinLogLoss.toFixed(4)}</span>` : ""}<span class="tag muted">cutoff ${esc(model.trainingCutoff)}</span><span class="tag muted">${esc(modelShort)} research overlay</span><span class="tag muted">${esc(freshText)}</span></div></div>
        <div class="advice-head-actions">${renderAutoWatchPill()}${switcher}<button type="button" class="ghost-btn advice-copy-btn" data-action="copy-advice-summary">📋 複製本場策略摘要</button></div>
      </div>`;

    const { alloc, positiveRows, quotedRows, guardedRows, longshotRows, activeRows, maxEdge, crossPoolHorses, topWinEntries } = summary;
    const benchComp = model.modelKey === "v8" ? bench.v8 : bench.v7;
    const verdictClass = summary.mode === "flat_ref" ? "flat"
      : summary.status === "ready" ? "ready"
      : (summary.status === "guarded_hold" || summary.status === "hold") ? "hold"
      : "no-odds";
    const verdictHtml = summary.mode === "flat_ref"
      ? `<div class="advice-verdict ${verdictClass}"><strong>⚖️ 模型平注研究模式（不依賴高冷分歧 Edge）</strong><span>${bench.raceCount.toLocaleString("en-US")} 場實證顯示 ${esc(modelShort)}（${esc(benchComp.modelVersion)}）首選平注優於 17.5% 抽水基準（WIN Top-1 勝率 ${(benchComp.top1 * 100).toFixed(1)}%、跑贏抽水 +${(benchComp.flatWinTop1LiftVsTakeout * 100).toFixed(2)}%）；下表列出建議對焦馬匹及合理賠率。</span></div>`
      : summary.status === "ready"
      ? `<div class="advice-verdict ${verdictClass}"><strong>🟢 本場具值博注項（${activeRows.length} 注 · 共 ${money(summary.activeStakeCents)}）</strong><span>佔本金 ${(summary.activeExposureFraction * 100).toFixed(2)}% · 理論預期 EV +${money(Math.round(summary.activeEvCents))}${summary.mode === "guarded" && longshotRows.length ? ` · 🛡️ 已自動護欄過濾 ${longshotRows.length} 注大冷分歧` : ""}${summary.mode === "kelly" && longshotRows.length ? ` · ⚠️ 含 ${longshotRows.length} 注大冷門分歧` : ""}</span></div>`
      : summary.status === "guarded_hold"
      ? `<div class="advice-verdict ${verdictClass}"><strong>🟠 主力區空倉（HK$0）— 已自動攔截 ${longshotRows.length} 注大冷分歧</strong><span>模型主力 Top-4 賠率目前無明顯溢價；右側「大冷門分歧攔截」可查看被過濾的 ${longshotRows.length} 個非主力高賠選項。</span></div>`
      : quotedRows.length
      ? `<div class="advice-verdict ${verdictClass}"><strong>🟡 嚴控空倉（HK$0）— 保護本金</strong><span>本場賠率未達 +${(state.kelly.minEdge * 100).toFixed(0)}% Edge 門檻（全場最高 Edge ${maxEdge == null ? "—" : `${maxEdge >= 0 ? "+" : ""}${(maxEdge * 100).toFixed(1)}%`}）。</span></div>`
      : `<div class="advice-verdict ${verdictClass}"><strong>⚪ 尚無核實即時賠率（注碼維持 HK$0）</strong><span>先參考右側「模型實力焦點」與「公允賠率門檻」；匯入賠率後自動啟用 Kelly 試算。</span></div>`;

    const runnerCheckBadges = (hno) => {
      const bits = [];
      const twg = signals?.getTrackworkGearSignal ? signals.getTrackworkGearSignal(meetingDate, race.no, Number(hno)) : null;
      for (const l of (twg?.lights || []).slice(0, 2)) {
        bits.push(`<span class="sig-badge ${esc(l.tone || "muted")}" title="${esc(l.title || "")}">${esc(l.text)}</span>`);
      }
      const entry = entryByNo.get(String(hno));
      const wet = entry ? wetSummaryForEntry(race, entry) : null;
      if (wet && (wet.top3 > 0 || wet.top4 > 0)) {
        bits.push(`<span class="sig-badge blue">🌧 濕地佳績</span>`);
      }
      return bits.join("");
    };

    const ticketBtn = (pool, horsesCsv, stakeCents, label) => {
      const stakeHkd = Math.max(10, Math.round((stakeCents || 1000) / 100));
      return `<button type="button" class="sig-action-btn advice-ticket-btn" data-action="advice-to-ticket" data-pool="${esc(pool)}" data-race="${race.no}" data-horses="${esc(horsesCsv)}" data-stake="${stakeHkd}" data-label="${esc(label)}">＋模擬注單</button>`;
    };

    const renderPickCard = (row) => {
      const isQin = row.pool === "QIN";
      const hno = isQin ? "" : String(row.key).split(":")[0];
      const horsesCsv = isQin ? String(row.key).replace("-", ",") : hno;
      const fairOdds = row.probability > 1e-12 ? 1 / row.probability : null;
      const rank = isQin ? null : (model.rankByNo.get(hno) ?? 99);
      const isLongshotDisagree = isLongshotAdviceOption(row, model);
      const isCrossPool = !isQin && crossPoolHorses.has(hno);
      const checks = isQin ? "" : runnerCheckBadges(hno);
      return `<article class="advice-pick-card ${isLongshotDisagree ? "warn-longshot" : ""}">
        <div class="advice-pick-top">
          <div><span class="tag">${esc(row.pool)}</span> <strong>${esc(row.label.replace(` · ${row.pool}`, ""))}</strong>${rank ? ` <small class="muted-inline">模型 #${rank}</small>` : ""}</div>
          <strong class="advice-stake-amt">${money(row.stakeCents)}</strong>
        </div>
        <div class="advice-pick-metrics">
          <span>模型 <b>${(row.probability * 100).toFixed(1)}%</b>（公允 ${fairOdds ? fairOdds.toFixed(1) : "—"}倍）</span>
          <span>現賠 <b>${row.decimalOdds.toFixed(2)}</b>（隱含 ${(row.impliedProb * 100).toFixed(1)}%）</span>
          <span class="edge-pos">Edge <b>+${(row.edge * 100).toFixed(1)}%</b></span>
        </div>
        <div class="advice-pick-foot">
          <div class="advice-pick-flags">
            ${checks}
            ${isCrossPool ? `<span class="advice-warn-chip" title="同匹馬同時在獨贏與位置觸發，兩注高度正相關，建議二擇一或減半注碼">⚠️ 同馬 WIN+PLA 關聯</span>` : ""}
            ${isLongshotDisagree ? `<span class="advice-warn-chip danger" title="2,543 場回測顯示無賠率模型於大冷門／非主力馬觸發的高 Edge 多屬市場內幕分歧（盲追 ROI -32.9%），請慎審晨操與臨場狀態">⚠️ 大冷分歧風險</span>` : ""}
          </div>
          ${ticketBtn(row.pool, horsesCsv, row.stakeCents, row.label)}
        </div>
      </article>`;
    };

    const tab = ["picks", "WIN", "PLA", "QIN"].includes(state.adviceTab) ? state.adviceTab : "picks";
    const picksBadgeCount = summary.mode === "flat_ref" ? (topWinEntries.length + Math.min(3, model.topPairs.length)) : activeRows.length;
    const tabsHtml = `<div class="advice-tabs" role="tablist" aria-label="投注建議彩池檢視">
      ${[
        ["picks", `${summary.mode === "flat_ref" ? "平注參考" : "值博推薦"} (${picksBadgeCount})`],
        ["WIN", "獨贏 WIN"],
        ["PLA", "位置 PLA"],
        ["QIN", "連贏 QIN"],
      ].map(([k, lbl]) => `<button type="button" role="tab" class="advice-tab-btn ${tab === k ? "active" : ""}" aria-selected="${tab === k}" data-action="select-advice-tab" data-advice-tab="${k}">${lbl}</button>`).join("")}
    </div>`;

    let tabBody = "";
    if (tab === "picks") {
      if (summary.mode === "flat_ref") {
        const refUnit = Math.max(10, Math.round(bankroll * 0.01 / 10) * 10) * 100;
        const winCards = topWinEntries.slice(0, 2).map((x) => {
          const edgeStr = x.edge != null ? `${x.edge >= 0 ? "+" : ""}${(x.edge * 100).toFixed(1)}%` : "未報價";
          return `<article class="advice-pick-card">
            <div class="advice-pick-top"><div><span class="tag">WIN 首選 #${x.rank}</span> <strong>${esc(x.no)}號 ${esc(x.name)}</strong></div><strong class="advice-stake-amt">建議 1 單位 (${money(refUnit)})</strong></div>
            <div class="advice-pick-metrics"><span>模型 <b>${(x.pWin * 100).toFixed(1)}%</b>（公允 ${x.fairOdds ? `${x.fairOdds.toFixed(1)}倍` : "—"}）</span><span>現賠 <b>${Number.isFinite(x.winOdds) ? x.winOdds.toFixed(1) : "—"}</b>（Edge ${edgeStr}）</span></div>
            <div class="advice-pick-foot"><div class="advice-pick-flags">${runnerCheckBadges(x.no)}</div>${ticketBtn("WIN", x.no, refUnit, `${x.no}號 ${x.name} · WIN平注`)}</div>
          </article>`;
        }).join("");
        const qinCards = model.topPairs.slice(0, 3).map((p, idx) => {
          const qOdds = latestQuotes[`QIN:combo-${p.pairKey}`]?.quote?.value?.value;
          return `<article class="advice-pick-card">
            <div class="advice-pick-top"><div><span class="tag">QIN #${idx + 1}</span> <strong>${esc(p.horses[0])} × ${esc(p.horses[1])}</strong> <small class="muted-inline">${esc(p.names[0])} / ${esc(p.names[1])}</small></div><strong class="advice-stake-amt">${money(Math.max(1000, Math.round(refUnit / 2)))}</strong></div>
            <div class="advice-pick-metrics"><span>聯合機率 <b>${(p.probability * 100).toFixed(1)}%</b></span><span>公允 <b>${p.fairOdds ? `${p.fairOdds.toFixed(1)}倍` : "—"}</b></span><span>現賠 <b>${Number.isFinite(qOdds) ? qOdds.toFixed(1) : "未匯入"}</b></span></div>
            <div class="advice-pick-foot"><div class="advice-pick-flags"></div>${ticketBtn("QIN", `${p.horses[0]},${p.horses[1]}`, Math.max(1000, Math.round(refUnit / 2)), `${p.horses[0]} × ${p.horses[1]} · QIN`)}</div>
          </article>`;
        }).join("");
        tabBody = `<div class="advice-pick-list">${winCards}${qinCards}</div>`;
      } else {
        const pickCards = activeRows.length
          ? `<div class="advice-pick-list">${activeRows.map(renderPickCard).join("")}</div>`
          : "";
        const guardedLongshotDrawer = (summary.mode === "guarded" && longshotRows.length)
          ? `<details class="advice-longshot-details"><summary>🛡️ 已攔截 ${longshotRows.length} 注大冷門分歧（模型 #5+ 或賠率 &gt;20 倍 · 若切換「理論分數 Kelly」會計入）</summary><div class="advice-pick-list" style="margin-top:8px">${longshotRows.map(renderPickCard).join("")}</div></details>`
          : "";
        const nonPos = quotedRows.filter((r) => !(r.stakeCents > 0));
        const watchDetails = nonPos.length
          ? `<details class="advice-watch-details"><summary>檢視未達門檻／觀望選項（${nonPos.length} 項）</summary><div class="table-wrap"><table class="advice-model-table"><caption class="sr-only">觀望選項明細</caption><thead><tr><th>選項</th><th>機率</th><th>公允</th><th>現賠</th><th>Edge</th><th>狀態</th></tr></thead><tbody>${nonPos.slice(0, 20).map((row) => `<tr><td>${esc(row.label)}</td><td>${(row.probability * 100).toFixed(1)}%</td><td>${row.probability > 1e-12 ? (1 / row.probability).toFixed(1) : "—"}</td><td>${row.decimalOdds.toFixed(2)}</td><td>${row.edge == null ? "—" : `${row.edge >= 0 ? "+" : ""}${(row.edge * 100).toFixed(1)}%`}</td><td>${esc(kellyReasonLabel(row.reason))}</td></tr>`).join("")}</tbody></table></div></details>`
          : "";
        tabBody = `${pickCards || `<p class="panel-note">目前策略模式下沒有主推注項；可點擊上方 R1–R10 綠色膠囊跳轉至具值博機會場次，或檢視右側模型焦點。</p>`}${guardedLongshotDrawer}${watchDetails}`;
      }
    } else if (tab === "WIN" || tab === "PLA") {
      const poolRows = alloc.allocations
        .filter((r) => r.pool === tab && Number.isFinite(r.probability))
        .toSorted((a, b) => (b.probability ?? 0) - (a.probability ?? 0));
      tabBody = `<div class="table-wrap"><table class="advice-model-table"><caption class="sr-only">${tab} 模型機率與 Kelly 試算</caption><thead><tr><th>馬匹</th><th>機率</th><th>公允</th><th>現賠</th><th>Edge</th><th>注碼</th><th>操作</th></tr></thead><tbody>${poolRows.map((row) => {
        const hno = String(row.key).split(":")[0];
        const fair = row.probability > 1e-12 ? (1 / row.probability).toFixed(1) : "—";
        const rank = model.rankByNo.get(hno) ?? "—";
        const guardedOut = summary.mode === "guarded" && row.stakeCents > 0 && isLongshotAdviceOption(row, model);
        return `<tr class="${row.stakeCents > 0 && !guardedOut ? "advice-row-hit" : ""}"><td>#${rank} ${esc(row.label.replace(` · ${tab}`, ""))}</td><td>${(row.probability * 100).toFixed(1)}%</td><td>${fair}</td><td>${Number.isFinite(row.decimalOdds) ? row.decimalOdds.toFixed(2) : "—"}</td><td>${row.edge == null ? "—" : `${row.edge >= 0 ? "+" : ""}${(row.edge * 100).toFixed(1)}%`}</td><td>${row.stakeCents > 0 ? (guardedOut ? `<span title="已被主力護欄攔截">🛡️ ${money(row.stakeCents)}</span>` : `<strong>${money(row.stakeCents)}</strong>`) : "HK$0"}</td><td>${ticketBtn(tab, hno, row.stakeCents || 1000, row.label)}</td></tr>`;
      }).join("")}</tbody></table></div>`;
    } else {
      const qinAllocMap = new Map(alloc.allocations.filter((r) => r.pool === "QIN").map((r) => [r.key, r]));
      const topQin = model.topPairs.slice(0, 6);
      const hasQinQuotes = topQin.some((p) => Number.isFinite(qinAllocMap.get(p.pairKey)?.decimalOdds));
      tabBody = `<p class="panel-note">${hasQinQuotes ? "已載入連贏即時賠率，自動計算 Edge 與 Kelly 注碼。" : `目前未匯入連贏 QIN 即時賠率（可用 \`node scripts/auto-import-odds.cjs\` 同步）；以下列出 ${esc(modelShort)} Top-6 組合（${(benchComp.qinTop6 * 100).toFixed(2)}% 歷史覆蓋）與值博倍數門檻。`}</p>
      <div class="table-wrap"><table class="advice-model-table"><caption class="sr-only">連贏 Top-6 公允賠率與 Kelly 試算</caption><thead><tr><th>組合</th><th>聯合機率</th><th>公允</th><th>+${(state.kelly.minEdge * 100).toFixed(0)}%門檻</th><th>現賠</th><th>注碼</th><th>操作</th></tr></thead><tbody>${topQin.map((p) => {
        const a = qinAllocMap.get(p.pairKey);
        const minOdds = p.fairOdds ? (p.fairOdds * (1 + state.kelly.minEdge)).toFixed(1) : "—";
        const label = `${p.horses[0]} × ${p.horses[1]} · QIN`;
        return `<tr class="${a?.stakeCents > 0 ? "advice-row-hit" : ""}"><td><strong>${p.horses[0]} × ${p.horses[1]}</strong><small class="table-secondary">${esc(p.names[0])} / ${esc(p.names[1])}</small></td><td>${(p.probability * 100).toFixed(1)}%</td><td>${p.fairOdds ? p.fairOdds.toFixed(1) : "—"}</td><td>&gt;${minOdds}</td><td>${Number.isFinite(a?.decimalOdds) ? a.decimalOdds.toFixed(1) : "—"}</td><td>${a?.stakeCents > 0 ? `<strong>${money(a.stakeCents)}</strong>` : "HK$0"}</td><td>${ticketBtn("QIN", `${p.horses[0]},${p.horses[1]}`, a?.stakeCents || 1000, label)}</td></tr>`;
      }).join("")}</tbody></table></div>`;
    }

    const modelFocusBox = `<div class="advice-model-picks">
      <div class="advice-subhead"><strong>🎯 ${esc(modelShort)} 模型實力焦點（不受大冷門高 Edge 干擾）</strong><small>${bench.raceCount.toLocaleString("en-US")} 場實證：${esc(modelShort)} 首選平注勝率 ${(benchComp.top1 * 100).toFixed(1)}%（跑贏 17.5% 抽水 +${(benchComp.flatWinTop1LiftVsTakeout * 100).toFixed(2)}%）</small></div>
      <div class="advice-focus-grid">
        ${topWinEntries.map((x) => `<div class="advice-focus-item">
          <span class="advice-rank-pill">#${x.rank}</span>
          <div><strong>${esc(x.no)}號 ${esc(x.name)}</strong><small>勝率 ${(x.pWin * 100).toFixed(1)}% · 公允 ${x.fairOdds ? `${x.fairOdds.toFixed(1)}倍` : "—"}${Number.isFinite(x.winOdds) ? ` · 現賠 ${x.winOdds.toFixed(1)} (${x.edge >= 0 ? "+" : ""}${(x.edge * 100).toFixed(0)}%)` : ""}</small></div>
        </div>`).join("")}
      </div>
      <div class="advice-qin-mini"><span>連贏 Top-3 公允：</span>${model.topPairs.slice(0, 3).map((p) => `<span class="tag muted">${p.horses[0]}×${p.horses[1]} ${(p.probability * 100).toFixed(1)}% (&gt;${p.fairOdds ? (p.fairOdds * (1 + state.kelly.minEdge)).toFixed(1) : "—"}倍值博)</span>`).join("")}</div>
    </div>`;

    const riskMatrix = `<div class="advice-risk-matrix">
      <div class="advice-subhead"><strong>🛡️ 風險護欄與執行檢查</strong><small>不取代模型排序，僅控管注碼噪訊</small></div>
      <div class="advice-risk-grid">
        <div class="advice-risk-cell"><span>主力護欄過濾</span><strong>${guardedRows.length} 保留 / ${longshotRows.length} 攔截</strong></div>
        <div class="advice-risk-cell"><span>同馬 WIN+PLA</span><strong>${crossPoolHorses.size ? `${crossPoolHorses.size} 匹雙重觸發` : "無重疊"}</strong></div>
        <div class="advice-risk-cell"><span>原始理論 Kelly</span><strong>${money(alloc.totalStakeCents)}</strong></div>
        <div class="advice-risk-cell"><span>單場上限縮放</span><strong>${alloc.raceCapScaled ? "已觸發縮放" : `${(state.kelly.maxRace * 100).toFixed(0)}% 內`}</strong></div>
      </div>
    </div>`;

    const unifiedBannerHtml = (() => {
      const eng = window.GuayanBettingAdvice;
      if (!eng) return "";
      const rawPlan = eng.buildMeetingAdvicePlan({
        date: meetingDate,
        meeting: data,
        v9: window.V8_PROSPECTIVE_REGISTRY?.[meetingDate] || null,
        v10Shadow: window.V10_SHADOW_REGISTRY?.[meetingDate] || null,
        v991: window.V991_PROSPECTIVE_REGISTRY?.[meetingDate] || null,
        context: window.MARKET_CONTEXT?.meetingId === data.source?.meetingId ? window.MARKET_CONTEXT : null,
        liveAdjust: window.LIVE_ADJUST_REGISTRY?.[meetingDate] || null,
        oddsFlow: window.ODDS_FLOW_REGISTRY?.[meetingDate] || null,
        conditionPrep: window.CONDITION_PREP_REGISTRY?.[meetingDate] || null,
      });
      const allocPlan = eng.allocateStakes(rawPlan, { totalBudget: 500, mode: "tiered" });
      const rBets = allocPlan.items.filter((x) => Number(x.raceNo) === Number(race.no));
      const rWatch = (allocPlan.watchlist || []).filter((x) => Number(x.raceNo) === Number(race.no));
      const rSum = allocPlan.raceSummaries.find((x) => Number(x.raceNo) === Number(race.no));
      const cal = allocPlan.calibration || eng.CALIBRATION_V1;
      const body = rBets.length
        ? rBets.map((b) => `[${b.poolLabel}] ${b.selectionText} @${b.odds.toFixed(1)}（真實EV +${(b.ev * 100).toFixed(1)}%）→ HK$${b.stakeHkd}`).join(" ｜ ")
        : `本場觀望（${rSum?.skipReason || "無達標正 EV 馬"}）`;
      return `<div class="postrace-guide" style="margin-bottom:12px">
        <strong>全站統一校準摘要（對齊主工作台 · α=${cal.winModelShrinkAlpha.toFixed(2)} · 獨贏≤${cal.winMaxOdds ?? 10}x · EV≥+${Math.round(cal.minEv * 100)}%）：</strong>
        <span>${esc(body)}</span>${rWatch.length ? ` · <small>觀察候補 ${rWatch.length} 組 ($0)</small>` : ""} · <small>全日投入 HK$${allocPlan.totalStakedHkd} / 保留現金 HK$${allocPlan.unspentReserveHkd ?? Math.max(0, allocPlan.budget - allocPlan.totalStakedHkd)}</small>
        · <a href="workbench.html?meeting=${encodeURIComponent(meetingDate)}">前往主工作台調整預算與勾選 ↗</a>
      </div>`;
    })();

    return `<section class="panel advice-studio" id="advice-studio" aria-label="投注決策指揮台">
      <div class="advice-studio-inner">
        ${modelHeader}
        ${unifiedBannerHtml}
        ${heatStrip}
        ${controls}
        ${verdictHtml}
        <div class="advice-studio-grid">
          <div class="advice-studio-main">${tabsHtml}<div class="advice-tab-body">${tabBody}</div></div>
          <aside class="advice-studio-side">${modelFocusBox}${riskMatrix}</aside>
        </div>
        <p class="panel-note">單一 ${esc(modelShort)} pWin head 經 Plackett-Luce 推導 PLA／QIN，嚴格經 KellyEngine 風控（單注 ≤2%、單場 ≤5%）。QPL／FCT／TCE／TRI／FF／QTT 暫無合法概率；研究用途不提交投注。</p>
      </div>
    </section>`;
  }
  function kellyReasonLabel(reason) {
    return ({
      invalid_or_missing_odds: "缺少核實賠率",
      below_min_edge: "低於 Edge 門檻",
      negative_ev: "負期望值",
      no_option_meets_edge_threshold: "沒有正 Edge 選項",
      missing_verified_odds: "沒有核實賠率",
      below_min_unit: "低於最小注碼單位",
      uncalibrated_model: "模型未校準",
      single_cap_applied: "單注上限",
      race_cap_scaled: "單場上限縮放",
      eligible: "符合條件",
    })[reason] || reason || "不可用";
  }
  function refreshAdviceCard(race) {
    const studio = typeof document.querySelector === "function" ? document.querySelector(".advice-studio, .advice-card") : null;
    if (!studio) {
      render();
      return;
    }
    const activeId = document.activeElement?.id || "";
    const input = document.getElementById("advice-bankroll");
    const start = activeId === "advice-bankroll" ? input?.selectionStart : null;
    const end = activeId === "advice-bankroll" ? input?.selectionEnd : null;
    studio.outerHTML = renderBettingAdvice(race);
    const kellyPanel = document.querySelector(".kelly-panel");
    if (kellyPanel) {
      kellyPanel.outerHTML = renderMultiPoolAndKellyPanel(race, analyze(race));
    }
    const next = activeId ? document.getElementById(activeId) : null;
    if (next) {
      next.focus();
      if (activeId === "advice-bankroll" && Number.isInteger(start) && Number.isInteger(end)) next.setSelectionRange(start, end);
    }
  }
  function orderedLabel(plan) {
    return plan.code === "FCT" || plan.code === "TCE" ? "研究名次順序" : "研究排名組合";
  }
  function renderRace(race) {
    const analysis = analyze(race);
    const routeSelection = (route().params.get("entries") || "").split(",").filter(Boolean);
    const validIds = new Set(race.entries.map((entry) => eid(race, entry)));
    const selection = (state.compare.get(race.no) || routeSelection).filter((id) => validIds.has(id)).slice(0, 4);
    state.compare.set(race.no, selection);
    const activeModel = getActiveModelView(race);
    const isCustom = hasCustomWeights();
    const isTop3Model = activeModel.status === "top3";
    const useModelPrimary = !isCustom && (activeModel.status === "validated" || isTop3Model);
    const sort = route().params.get("sort") || (useModelPrimary ? "model" : "score");
    let rows = [...analysis.allResults];
    const sortFns = {
      model: (a, b) => {
        const scoreOf = (item) => {
          const no = String(engine.fact(item.entry, "no"));
          if (isTop3Model) return activeModel.inclusion?.[no] ?? -Infinity;
          if (activeModel.status === "validated") return activeModel.probabilities[no]?.pWin ?? -Infinity;
          return -Infinity;
        };
        return scoreOf(b) - scoreOf(a);
      },
      rating: (a, b) => (engine.fact(b.entry, "rating") ?? -Infinity) - (engine.fact(a.entry, "rating") ?? -Infinity),
      draw: (a, b) => (engine.fact(a.entry, "draw") ?? Infinity) - (engine.fact(b.entry, "draw") ?? Infinity),
      weight: (a, b) => (engine.fact(b.entry, "weight") ?? -Infinity) - (engine.fact(a.entry, "weight") ?? -Infinity),
      no: (a, b) => (engine.fact(a.entry, "no") ?? Infinity) - (engine.fact(b.entry, "no") ?? Infinity),
      recent: (a, b) => (b.features.recentForm.value ?? -Infinity) - (a.features.recentForm.value ?? -Infinity),
    };
    if (sortFns[sort]) rows.sort(sortFns[sort]);
    const wetRows = state.raceWetOnly
      ? rows.filter((item) => (wetSummaryForEntry(race, item.entry)?.totalSample || 0) > 0)
      : rows;
    const needle = state.runnerFilter.trim().toLocaleLowerCase("zh-Hant-HK");
    const displayRows = needle
      ? wetRows.filter((item) => `${engine.fact(item.entry, "no")} ${engine.fact(item.entry, "name")} ${engine.fact(item.entry, "jockey")} ${engine.fact(item.entry, "trainer")}`.toLocaleLowerCase("zh-Hant-HK").includes(needle))
      : wetRows;
    const raceQuotes = latestMarketQuotes(race);
    const flexibleColumns = [
      ["draw", rows.map((item) => Number(engine.fact(item.entry, "draw")))],
      ["weight", rows.map((item) => Number(engine.fact(item.entry, "weight")))],
      ["rating", rows.map((item) => Number(engine.fact(item.entry, "rating")))],
      ["win", rows.map((item) => Number(raceQuotes[`WIN:${item.entry.no}`]?.quote?.value?.value))],
      ["place", rows.map((item) => Number(raceQuotes[`PLA:${item.entry.no}`]?.quote?.value?.value))],
      ["weighting", rows.map((item) => Number(item.observedWeight))],
    ].map(([key, values]) => ({ key, spread: numericSpread(values) }));
    const rankedColumns = rankBySpread(flexibleColumns);
    const bestSpread = rankedColumns.find((item) => item.spread != null)?.spread;
    const priorityColumns = new Set(rankedColumns.filter((item) => item.spread != null && item.spread === bestSpread).map((item) => item.key));
    const infoItems = [["場地", venueLabel(race.venue) || venue], ["跑道", `${surfaceLabel(race.surface) || "—"} ${race.course || ""}`], ["途程", `${race.distance} 米`], ["班次", race.className || "—"], ["開跑", race.time || "—"], ["正選", `${race.entries.length} 匹`], ["可分析", `${analysis.results.length} 匹`], ["評分範圍", race.ratingBand == null ? "未提供" : String(race.ratingBand)], ["場地狀況", "未提供"]];
    const twgRaceSummary = signals?.summarizeRaceTrackworkGear ? signals.summarizeRaceTrackworkGear(meetingDate, race.no) : null;
    const renderTwgAuditBar = () => {
      if (!twgRaceSummary) return "";
      const pill = (item, tone) => `<span class="sig-badge ${tone}" title="${esc(item.title)}">#${esc(item.no)} ${esc(item.name)} · ${esc(item.text)}</span>`;
      const allPills = [
        ...twgRaceSummary.greens.map((x) => pill(x, "green")),
        ...twgRaceSummary.reds.map((x) => pill(x, "rose")),
        ...twgRaceSummary.ambers.map((x) => pill(x, "amber")),
      ];
      return `<div class="twg-audit-bar" role="region" aria-label="晨操與裝備賽前紅綠燈摘要"><div class="twg-audit-head"><strong>晨操 × 裝備賽前紅綠燈（裝備 ${twgRaceSummary.gearKnown}/${twgRaceSummary.total} · 晨操 ${twgRaceSummary.twKnown}/${twgRaceSummary.total}）</strong><small>僅作賽前輔助質檢，不修改正式模型排名與 Kelly 計算</small></div><div class="twg-audit-groups">${allPills.length ? allPills.join("") : '<span class="twg-audit-empty">本場無觸發紅綠燈之異動配備或前 20% 快操末段；可展開各駒「上場摘要」檢視完整晨操與配備明細。</span>'}</div></div>`;
    };
    const rainWarningBanner = (() => {
      const snap = weatherForRace(race);
      if (!snap) return "";
      const prov = String(snap.provider || "");
      const rainMm = snap.precipitationMm?.value;
      const tempC = snap.temperatureC?.value;
      const humPct = snap.humidityPct?.value;
      const sc = snap.scenario?.value || "unknown";
      const isAlert = /暴雨|雷暴|風球/.test(prov) || sc === "wet" || (Number.isFinite(rainMm) && rainMm >= 5);
      if (!isAlert) return "";
      const bits = [
        prov || "即時天氣警示",
        Number.isFinite(rainMm) ? `實測雨量 ${rainMm} mm` : null,
        Number.isFinite(tempC) ? `${tempC}°C` : null,
        Number.isFinite(humPct) ? `濕度 ${humPct}%` : null,
        snap.officialGoing?.value ? `官方掛牌 ${snap.officialGoing.value}` : "草地極可能轉黏／軟",
        `情境：${sc === "wet" ? "濕地" : sc}`,
      ].filter(Boolean);
      return `<div class="rain-alert-banner" role="alert"><strong>🌧 ${esc(bits[0])}</strong><span>${esc(bits.slice(1).join(" · "))} — 13季沙田濕地統計：內檔 1–4 檔與前置 1–3 位明顯佔優，請配合「只看落雨經驗」篩選。</span></div>`;
    })();
    return `<a class="back-link" href="#${home}">← 返回賽日總覽</a>
      ${heading(`RACE ${String(race.no).padStart(2, "0")}${race.index == null ? "" : ` · INDEX ${race.index}`}`, race.name, `${race.time} · ${race.className}${race.ratingBand == null ? "" : ` · 評分 ${race.ratingBand}`}`)}
      ${rainWarningBanner}
      <nav class="race-tabs" aria-label="場次">${data.races.map((r) => `<a href="#${racePath(r)}" ${r.no === race.no ? 'aria-current="page"' : ""}>第 ${r.no} 場</a>`).join("")}</nav>
      <div class="context-bar">
        <div class="context-pills">
          <span class="tag">${esc(venueLabel(race.venue) || venue)}</span>
          <span class="tag">${esc(`${surfaceLabel(race.surface) || "—"} ${race.course || ""}`.trim())}</span>
          <span class="tag">${esc(`${race.distance} 米`)}</span>
          <span class="tag muted">正選 ${race.entries.length} 匹 · 可分析 ${analysis.results.length} 匹</span>
        </div>
        <button type="button" class="ghost-btn context-toggle" data-action="toggle-race-info" aria-expanded="${state.raceInfoExpanded ? "true" : "false"}">${state.raceInfoExpanded ? "收合賽事資訊" : "展開賽事資訊"}</button>
      </div>
      ${state.raceInfoExpanded ? `<div class="context-strip">${infoItems.map(([k, v]) => `<div class="context-item"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}</div>` : ""}
      <div class="workspace"><section class="panel race-table-panel ${state.raceColumnsExpanded ? "columns-expanded" : ""}">
        <div class="panel-head"><div><h3>出賽表</h3><p class="panel-note">近績由新至舊；勾選 2–4 匹並列比較 · 雙層列顯示研究訊號、晨操與裝備紅綠燈</p></div><div class="race-controls"><button type="button" class="ghost-btn context-toggle" popovertarget="badge-legend-popover">呢啲 badge 代表咩？</button><label class="wet-check"><input type="checkbox" id="race-wet-only" ${state.raceWetOnly ? "checked" : ""}> 只看落雨經驗</label><label class="sort-label">找馬<input class="select runner-filter" id="runner-filter" type="search" value="${esc(state.runnerFilter)}" placeholder="馬號／馬名" aria-label="篩選馬匹"></label><label class="sort-label">排序<select class="select" id="sort-select">${[["score", "研究訊號"], ...(useModelPrimary ? [["model", isTop3Model ? `${modelShortLabel(activeModel)} 入前三機率` : `${modelShortLabel(activeModel)} 模型勝率`]] : []), ["no", "馬號"], ["rating", "評分"], ["draw", "檔位"], ["weight", "負磅"], ["recent", "近績分數"]].map(([v, t]) => `<option value="${v}" ${sort === v ? "selected" : ""}>${t}</option>`).join("")}</select></label></div></div>
        <div id="badge-legend-popover" class="badge-legend" popover><span class="sig-badge green">研究 ≥70 / 減磅 / 落飛 ≥20% / 🟢 ≥1400首眼罩 / 快操Q5 / 新配備已試</span><span class="sig-badge amber">研究 40–69.9 / 客串騎師 / 🟡 短途首眼罩</span><span class="sig-badge rose">▲加磅 / 🔴 新配備未試（4.14% 勝率警示）/ 首半掩面箍</span><span class="sig-badge brown">落飛 ≥50%</span><span class="sig-badge blue">首距 / 🌧 濕地佳績</span><span class="sig-badge muted">資料不足 / 騎師親試（賠率已消化）</span></div>
        ${renderTwgAuditBar()}
        <div class="table-wrap" tabindex="0" role="region" aria-labelledby="race-table-caption"><table class="runner-table" id="runner-table" aria-labelledby="race-table-caption"><caption id="race-table-caption" class="sr-only">第 ${race.no} 場出賽及模型評估</caption><thead><tr>${[["select", "比較"], ["horse", "馬號／馬名"], ["draw", "檔"], ["weight", "負磅"], ["rating", "評分"], ["form", "近績（新→舊）"], ["win", "獨贏"], ["place", "位置"], ["score", activeModel.status === "validated" ? `${activeModel.modelKey.toUpperCase()} 勝率 / 結構分` : isTop3Model ? `${modelShortLabel(activeModel)} 入前三 / 結構分` : "研究分數"], ["weighting", "觀測權重"]].map(([key, label], index) => {
          const sortable = ["draw", "weight", "rating", "form", "win", "place", "score", "weighting"].includes(key);
          const effectiveSort = sort === "model" ? "score" : sort;
          const sortDirection = effectiveSort === key ? (["draw", "no"].includes(key) ? "ascending" : "descending") : "";
          return `<th scope="col" data-column="${key}" data-sort-key="${key}"${sortDirection ? ` aria-sort="${sortDirection}"` : ""}${priorityColumns.has(key) ? " data-priority-column=\"true\"" : ""}${index < 2 ? ` class="sticky-col sticky-${index + 1}"` : ""}>${sortable ? `<button type="button" class="sort-button" data-action="sort-column" data-sort-key="${key}" aria-description="Sortable">${label}<span class="sort-indicator" aria-hidden="true"></span></button>` : label}</th>`;
        }).join("")}</tr></thead><tbody>
        ${displayRows.map((item, runnerIdx) => {
          const groupAlt = runnerIdx % 2 === 1 ? "runner-group-odd" : "runner-group-even";
          const e = item.entry;
          const rowId = eid(race, e);
          const no = engine.fact(e, "no"), name = engine.fact(e, "name"), draw = engine.fact(e, "draw"), weight = engine.fact(e, "weight"), rating = engine.fact(e, "rating"), form = engine.fact(e, "form");
          const wetSummary = wetSummaryForEntry(race, e);
          const wetBadge = wetBadgeText(wetSummary);
          const quotes = marketQuoteSeries(race);
          const winSeries = quotes[`WIN:${no}`] || [];
          const quoteCell = (pool) => {
            const series = quotes[`${pool}:${no}`] || [];
            const current = series.at(-1);
            const previous = series.findLast((snapshot) => Date.parse(snapshot.asOf) < Date.parse(current?.asOf || ""));
            const value = current?.quote?.value?.value;
            const previousValue = previous?.quote?.value?.value;
            if (!Number.isFinite(value)) return `<span class="odds-quote"><strong>未提供</strong></span>`;
            if (!Number.isFinite(previousValue) || !(previousValue > 0)) return `<span class="odds-quote"><strong>${Number(value).toFixed(2)}</strong><small>待比較</small></span>`;
            const drop = (previousValue - value) / previousValue;
            const lamp = drop >= 0.5 ? "啡燈" : drop >= 0.2 ? "綠燈" : "";
            const stateClass = lamp === "啡燈" ? "brown" : lamp === "綠燈" ? "green" : "";
            const movement = lamp
              ? `<em class="odds-lamp ${stateClass}" title="較前一快照下跌 ${(drop * 100).toFixed(1)}%"><i></i>${lamp}</em>`
              : `<small>前值 ${Number(previousValue).toFixed(2)} · 跌 ${(drop * 100).toFixed(1)}%</small>`;
            return `<span class="odds-quote ${stateClass}"><strong>${Number(value).toFixed(2)}</strong>${movement}</span>`;
          };
          const trackworkGear = signals?.getTrackworkGearSignal ? signals.getTrackworkGearSignal(meetingDate, race.no, no) : null;
          const badges = signals ? signals.computeRunnerBadges(race, item, { wetSummary, winSeries, trackworkGear }) : [];
          const isDrawerOpen = state.expandedRunners.has(rowId);
          const lastStart = signals ? signals.buildLastStartSummary(e) : null;
          const twgDrawerHtml = trackworkGear ? (() => {
            const gearDesc = (tok) => window.APK_DOMAIN_CATALOG?.gearCodes?.[tok]?.zh || "";
            const formatTokens = (tokens) => (tokens || []).map((t) => {
              const zh = gearDesc(t.replace(/[12\-]+$/, ""));
              return zh ? `${t}(${zh})` : t;
            }).join("/");
            const gearLabel = trackworkGear.gearKnown ? (trackworkGear.gearRaw || "無配備") : "未提供";
            const newTag = trackworkGear.gearNewTokens?.length ? `（新增 ${formatTokens(trackworkGear.gearNewTokens)} · ${trackworkGear.gearRehearsedInTw21d ? "晨操已試戴" : "晨操未試戴"}）` : "";
            const remTag = trackworkGear.gearRemovedTokens?.length ? `（除 ${formatTokens(trackworkGear.gearRemovedTokens)}）` : "";
            const gallopLabel = trackworkGear.twKnown
              ? `近14日快操 ${trackworkGear.gallopCount14d} 課${trackworkGear.daysSinceLastGallop != null ? `（距今 ${trackworkGear.daysSinceLastGallop} 日）` : ""}`
              : "無晨操快取";
            const fastLabel = trackworkGear.fastestLast400Sec != null
              ? `${trackworkGear.fastestLast400Sec.toFixed(1)}秒（${trackworkGear.fastestLast400Meta || ""} · z=${trackworkGear.last400FastestZ >= 0 ? "+" : ""}${trackworkGear.last400FastestZ.toFixed(2)}${trackworkGear.isFast400Top20 ? " · Q5前20%" : ""}）`
              : "—";
            const trialLabel = trackworkGear.latestTrial
              ? `${trackworkGear.latestTrial.date} ${trackworkGear.latestTrial.loc}${trackworkGear.latestTrial.surf} ${trackworkGear.latestTrial.dist || ""}米 ${trackworkGear.latestTrial.sec ? `${trackworkGear.latestTrial.sec}秒` : ""}`
              : "28日內無試閘";
            return `<div class="inline-drawer-twg"><span><strong>配備：</strong>${esc(gearLabel)}${esc(newTag)}${esc(remTag)}</span><span><strong>晨操：</strong>${esc(gallopLabel)}</span><span><strong>21日最快末段400m：</strong>${esc(fastLabel)}</span><span><strong>試閘：</strong>${esc(trialLabel)}</span><span><strong>騎師親試：</strong>${trackworkGear.raceJockeyGalloped14d ? "是（賠率多已反映）" : "否"}</span></div>`;
          })() : "";
          const jName = engine.fact(e, "jockey");
          const tName = engine.fact(e, "trainer");
          const ownerName = engine.fact(e, "owner");
          const groupInfo = sameDayGroups();
          const ownerRunners = ownerName ? (groupInfo.owners.get(ownerName) || []) : [];
          const trainerRunners = tName ? (groupInfo.trainers.get(tName) || []) : [];
          const groupBtn = ownerRunners.length >= 2
            ? `<button type="button" class="sig-action-btn" data-action="owner-modal" data-name="${esc(ownerName)}">🔍 同主 ${ownerRunners.length} 匹</button>`
            : trainerRunners.length >= 2
            ? `<button type="button" class="sig-action-btn" data-action="stable-modal" data-name="${esc(tName)}">🔍 同倉 ${trainerRunners.length} 匹</button>`
            : "";
          const trialCount = Array.isArray(e.sameDistanceTrialWins) ? e.sameDistanceTrialWins.length : 0;
          const trialBtn = `<button type="button" class="sig-action-btn" data-action="trial-modal" data-race="${race.no}" data-horse="${no}">試閘${trialCount ? ` ${trialCount}` : ""}</button>`;
          const pTop3 = isTop3Model ? activeModel.inclusion?.[String(no)] : null;
          const modelRow = activeModel.status === "validated"
            ? activeModel.probabilities[String(no)]
            : Number.isFinite(pTop3) ? { pTop3 } : null;
          const modelRank = activeModel.status === "validated" || isTop3Model ? (activeModel.rankByNo?.get(String(no)) ?? null) : null;
          const curWinQuote = Number(quotes[`WIN:${no}`]?.at(-1)?.quote?.value?.value);
          const modelEdge = modelRow?.pWin != null && Number.isFinite(curWinQuote) && curWinQuote > 1 ? (modelRow.pWin * curWinQuote - 1) : null;
          const pickedInTop3 = isTop3Model && activeModel.pickSet?.has(Number(no));
          const modelLine = !isTop3Model && modelRow
            ? `<span class="racecard-model-line ${modelRank <= 3 ? "top" : ""}">${esc(activeModel.modelKey.toUpperCase())} #${modelRank} · ${(modelRow.pWin * 100).toFixed(1)}% (公允 ${(1 / Math.max(modelRow.pWin, 1e-6)).toFixed(1)})${modelEdge != null ? ` · <b class="${modelEdge >= state.kelly.minEdge ? "edge-pos" : ""}">${modelEdge >= 0 ? "+" : ""}${(modelEdge * 100).toFixed(0)}%</b>` : ""}</span>`
            : "";
          const primaryScore = isTop3Model && modelRow ? `${(modelRow.pTop3 * 100).toFixed(1)}%` : scoreText(item.score);
          const primarySub = isTop3Model
            ? `入前三 #${modelRank ?? "—"} · 結構分 ${scoreText(item.score)}${pickedInTop3 ? " · ★ 三駒入選" : ""}`
            : `${item.rank ? `研究 #${item.rank}` : "資料不足"}${item.features.connections.visitingJockey ? " · 客串騎師" : ""}`;
          const scoreSortValue = modelRow ? (isTop3Model ? modelRow.pTop3 : modelRow.pWin) : (item.score ?? "");
          const mainRow = `<tr class="runner-row-main ${groupAlt} ${badges.length ? "has-subrow" : ""}" data-runner-group="${esc(rowId)}"><td class="sticky-col sticky-1" data-column="select"><input type="checkbox" class="compare-check" data-id="${esc(rowId)}" aria-label="比較 ${esc(name)}" ${selection.includes(rowId) ? "checked" : ""}></td><td class="sticky-col sticky-2" data-column="horse"><button class="horse-link" data-action="horse" data-race="${race.no}" data-horse="${no}"><span class="horse-no">${esc(no)}</span> ${esc(name)}</button><span class="table-secondary"><button type="button" class="person-link" data-action="person" data-role="jockey" data-name="${esc(jName)}">${esc(jName)}</button> · <button type="button" class="person-link" data-action="person" data-role="trainer" data-name="${esc(tName)}">${esc(tName)}</button>${wetBadge ? ` · <em class="wet-tag">${esc(wetBadge)}</em>` : ""}</span></td><td data-column="draw" data-sort-value="${esc(draw)}">${esc(draw)}</td><td data-column="weight" data-sort-value="${esc(weight)}">${esc(weight)}</td><td data-column="rating" data-sort-value="${esc(rating)}">${esc(rating)}</td><td class="form" data-column="form" data-sort-value="${esc(form)}">${esc(form)}</td><td class="odds-cell" data-column="win" data-sort-value="${esc(Number(quotes[`WIN:${no}`]?.at(-1)?.quote?.value?.value ?? ""))}">${quoteCell("WIN")}</td><td class="odds-cell" data-column="place" data-sort-value="${esc(Number(quotes[`PLA:${no}`]?.at(-1)?.quote?.value?.value ?? ""))}">${quoteCell("PLA")}</td><td class="score-cell" data-column="score" data-sort-value="${esc(scoreSortValue)}">${primaryScore}<span class="table-secondary">${primarySub}</span>${modelLine}</td><td data-column="weighting" data-sort-value="${esc(item.observedWeight ?? "")}"><span class="data-chip ${item.confidence !== "高" ? "warn" : ""}">${scoreText(item.observedWeight)}%</span></td></tr>`;
          const recStyle = manualRunningStyles[rowId];
          const currentStyle = (typeof recStyle === "string" ? recStyle : recStyle?.value) || (e.features?.runningStyle?.status === "manual_verified" ? e.features.runningStyle.value : "");
          const styleSelect = `<select class="style-select" data-id="${esc(rowId)}" aria-label="${esc(name)} 跑法覆核">${[["", "跑法：未覆核"], ["front", "領放"], ["prominent", "前置"], ["midfield", "居中"], ["closer", "後上"]].map(([v, t]) => `<option value="${v}" ${currentStyle === v ? "selected" : ""}>${t}</option>`).join("")}</select>`;
          const subRow = `<tr class="runner-row-sub ${groupAlt}" data-runner-group="${esc(rowId)}"><td colspan="10"><div class="badge-subrow">${badges.map((b) => `<span class="sig-badge ${esc(b.tone)}" title="${esc(b.title)}">${esc(b.text)}</span>`).join("")}${groupBtn}${trialBtn}${styleSelect}<button type="button" class="drawer-toggle-btn" data-action="toggle-runner-drawer" data-id="${esc(rowId)}" aria-expanded="${isDrawerOpen ? "true" : "false"}">${isDrawerOpen ? "收合上場 ▲" : "上場摘要 ▼"}</button></div></td></tr>`;
          const drawerRow = `<tr class="inline-drawer-row ${groupAlt}" data-runner-group="${esc(rowId)}"${isDrawerOpen ? "" : " hidden"}><td colspan="10"><div class="inline-drawer-box">${twgDrawerHtml}${lastStart ? `<div class="inline-drawer-meta"><span><strong>上場：</strong>${esc(lastStart.date)} ${esc(venueLabel(lastStart.venue))} ${esc(lastStart.distanceM ? `${lastStart.distanceM}米` : "")}</span><span><strong>名次：</strong>${esc(lastStart.placing ?? "—")}/${esc(lastStart.fieldSize ?? "—")}</span><span><strong>負磅：</strong>${esc(lastStart.carriedWeightLb ?? "—")} 磅 · 檔位 ${esc(lastStart.draw ?? "—")}</span><span><strong>場地：</strong>${esc(lastStart.going)} · 時間 ${esc(lastStart.finishTime)} · 末段 ${esc(lastStart.sectionalTime)}</span></div>${lastStart.rawText ? `<div class="inline-drawer-raw">${esc(lastStart.rawText)}</div>` : ""}` : `<span>尚無上場近績紀錄。</span>`}</div></td></tr>`;
          return mainRow + subRow + drawerRow;
        }).join("") || '<tr><td colspan="10">本場沒有符合篩選條件的濕地經驗馬匹。</td></tr>'}</tbody></table></div>
        <div class="panel-foot"><span id="compare-count">已選 ${selection.length}／4 匹</span><button class="ghost-btn column-toggle" id="column-toggle" type="button" data-action="toggle-columns" aria-expanded="${state.raceColumnsExpanded ? "true" : "false"}">${state.raceColumnsExpanded ? "收回其餘欄位" : "顯示其餘欄位"}</button><button class="primary-btn" id="compare-button" data-action="compare" ${selection.length < 2 ? "disabled" : ""}>並列比較 →</button></div>
      </section>      <aside class="panel analysis-panel"><div class="panel-head"><h3>訊號解讀</h3><span class="tag">${esc(useModelPrimary ? activeModel.modelVersion : analysis.modelVersion)}</span></div><div class="analysis-body">
        <label for="scenario-select" class="toolbar-label">步速情境</label><select class="select scenario-select" id="scenario-select">${[["normal", "基準／平均步速"], ["fast", "前置步速偏快"], ["slow", "步速偏慢"]].map(([v, t]) => `<option value="${v}" ${scenario() === v ? "selected" : ""}>${t}</option>`).join("")}</select>
        <div class="analysis-rank">${(() => {
          const topRows = getPrimaryRunnerRows(race, analysis, activeModel).slice(0, 5);
          const metricOf = (x) => isTop3Model ? (x.modelRow?.pTop3 || 0) : (x.modelRow?.pWin || 0);
          const maxP = useModelPrimary ? Math.max(...topRows.map(metricOf), 1e-6) : 100;
          return topRows.map((row, idx) => {
            if (useModelPrimary && row.modelRow) {
              if (isTop3Model) {
                const pPct = (row.modelRow.pTop3 * 100).toFixed(1);
                const barPct = Math.max(4, Math.min(100, (row.modelRow.pTop3 / maxP) * 100));
                const modelShort = modelShortLabel(activeModel);
                return `<div class="analysis-row"><span class="number">${idx + 1}</span><div class="label"><strong>${esc(row.name)}</strong><span>${esc(modelShort)} 入前三機率 · 結構分 ${scoreText(row.item.score)}（完整度${row.item.confidence}）</span><div class="bar"><i style="width:${barPct.toFixed(1)}%"></i></div></div><span class="analysis-score">${pPct}%</span></div>`;
              }
              const pPct = (row.modelRow.pWin * 100).toFixed(1);
              const fair = (1 / Math.max(row.modelRow.pWin, 1e-6)).toFixed(1);
              const barPct = Math.max(4, Math.min(100, (row.modelRow.pWin / maxP) * 100));
              const modelShort = modelShortLabel(activeModel);
              return `<div class="analysis-row"><span class="number">${row.modelRank || idx + 1}</span><div class="label"><strong>${esc(row.name)}</strong><span>${esc(modelShort)} 公允 ${fair} 倍 · 結構分 ${scoreText(row.item.score)}（完整度${row.item.confidence}）</span><div class="bar"><i style="width:${barPct.toFixed(1)}%"></i></div></div><span class="analysis-score">${pPct}%</span></div>`;
            }
            return `<div class="analysis-row"><span class="number">${row.item.rank}</span><div class="label"><strong>${esc(row.item.entry.name)}</strong><span>第 ${row.item.percentile} 百分位 · 資料完整度${row.item.confidence}</span><div class="bar"><i style="width:${row.item.score}%"></i></div></div><span class="analysis-score">${scoreText(row.item.score)}</span></div>`;
          }).join("");
        })()}</div>
        ${renderProbabilityComparison(race, analysis)}
        ${analysis.warnings.map((w) => `<div class="notice">${esc(w)}</div>`).join("")}
        <div class="notice">${isTop3Model
          ? `主排名與機率採用最新研究候選 ${esc(activeModel.modelVersion)}（cutoff ${esc(activeModel.trainingCutoff)}，2026-12-16 排位快照，不用當場賠率）。此模型每場固定選三匹並估算入前三機率；未證實優於終盤市場或 V9.8，不提供獨贏／位置／連贏機率或 Kelly 注碼。`
          : useModelPrimary
          ? `主排名與機率採用純因果 ${esc(activeModel.modelVersion)}（cutoff ${esc(activeModel.trainingCutoff)}，不滲入當日賠率）；僅於賠率齊備時對照市場去水隱含機率。線性五維 ranking-v1 結構分保留於七維拆解作輔助參考。`
          : isCustom
          ? `目前已套用自訂權重（ranking-v1-custom）作結構模擬；${esc(activeChampionShort())}／V7 模型機率與 Kelly 試算維持獨立不受權重滑桿影響。`
          : `此賽日暫無已驗證 ${esc(activeChampionShort())}／V7 推理資產，回退顯示結構研究分 ${esc(analysis.modelVersion)}。分段時間、受阻紀錄及濕地表現經重跑回測後未達採用門檻，未納入正式模型。`}</div>
        <div class="explain"><strong>資料完整度不是預測準確度</strong><br>「高／中／低」僅反映馬簿結構欄位觀測覆蓋度；缺值不補零，至少兩個維度及 40% 權重才顯示結構分。</div>

        <button class="ghost-btn full-width" data-action="export-analysis">匯出本場研究 JSON</button>
        <button class="ghost-btn full-width" style="margin-top:8px" data-action="export-running-styles">匯出人工跑法覆核包 JSON（${Object.keys(manualRunningStyles).length} 匹）</button>
        ${storageRestricted ? `<div class="notice">本瀏覽器限制離線本地儲存，跑法覆核僅暫存本次分頁；離線前請務必點擊上方「匯出人工跑法覆核包 JSON」。</div>` : ""}
      </div></aside></div>
      ${renderBettingAdvice(race)}
      <div data-pool-panel></div>
      ${renderAnalysisDeck(race, analysis)}
      <p class="footnote">${data.source.status === "public_racecard_html_imported"
        ? `來源：香港賽馬會公開排位表 HTML 本機快取（第 ${esc(race.no)} 場）；未含逐仗分段及晨操明細。`
        : `來源：官方馬簿 PDF 第 ${esc(race.page)} 頁及統計頁；文字層已核對，未作整份獨立人工視覺覆核。基準資料不含賽果。`}</p>`;
  }
  function renderAnalysisDeck(race, analysis) {
    const panels = [
      ["blend", "50/50 對照", renderWeightedBlend(race, analysis) || '<div class="blocked">此場沒有可對照的第三方資料。</div>'],
      ["breakdown", "七維拆解", renderSevenDimBreakdown(race, analysis) || '<div class="blocked">此場沒有可用的七維拆解資料。</div>'],
      ["kelly", "多池 Kelly", renderMultiPoolAndKellyPanel(race, analysis) || '<div class="blocked">此場沒有可用的多彩池資料。</div>'],
      ["context", "天氣與來源", `${renderWeatherContext(race, analysis)}${renderOfficialTurf(race)}${renderMeetingContext(race)}${weightControls()}`],
      ["sheet", "排位／歷史", renderSheet(race, analysis)],
    ];
    const active = panels.some(([key]) => key === state.analysisTab) ? state.analysisTab : "blend";
    state.analysisTab = active;
    return `<section class="analysis-deck panel" aria-label="單場深度分析">
      <div class="analysis-tablist" role="tablist" aria-label="單場深度分析" focusgroup="tablist nomemory">
        ${panels.map(([key, label]) => `<button type="button" id="analysis-tab-${key}" class="analysis-tab" role="tab" aria-selected="${key === active}" tabindex="${key === active ? "0" : "-1"}" data-action="select-analysis-tab" data-tab="${key}">${label}</button>`).join("")}
      </div>
      ${panels.map(([key, label, body]) => `<div id="analysis-panel-${key}" class="analysis-tabpanel" role="tabpanel" aria-labelledby="analysis-tab-${key}" data-tab-panel="${key}"${key === active ? "" : ' hidden="until-found"'}> <div class="tabpanel-inner">${body}</div></div>`).join("")}
    </section>`;
  }
  function minMax100(values) {
    const finite = values.filter(Number.isFinite);
    const low = Math.min(...finite), high = Math.max(...finite);
    return values.map((value) => !Number.isFinite(value) ? null : high === low ? 50 : (value - low) / (high - low) * 100);
  }
  function renderWeightedBlend(race, analysis) {
    const reference = window.IHORSE_PUBLIC_REFERENCE;
    const raceReference = reference?.meetingDate === meetingDate ? reference.races?.find((item) => item.raceNo === race.no) : null;
    if (!raceReference) return "";
    const byBrand = new Map(raceReference.runners.map((runner) => [runner.brandNumber, runner]));
    const matched = analysis.allResults.flatMap((item) => {
      const runner = byBrand.get(item.entry.code);
      return runner && Number.isFinite(item.score) ? [{ item, runner }] : [];
    });
    if (matched.length < 2) return "";
    const localScaled = minMax100(matched.map((row) => row.item.score));
    const ihorseScaled = minMax100(matched.map((row) => row.runner.thirdParty.ihIndex));
    const rows = matched.map((row, index) => ({ ...row, localScaled: localScaled[index], ihorseScaled: ihorseScaled[index], blend: (localScaled[index] + ihorseScaled[index]) / 2 }))
      .sort((a, b) => b.blend - a.blend || a.item.entry.no - b.item.entry.no);
    return `<section class="panel"><div class="panel-head"><div><h3>五五加權對照</h3><p class="panel-note">研究分數同 IH 指數先按本場最低至最高轉成 0–100，再各佔 50%。這是獨立對照，不改變研究排名。</p></div><span class="tag">50/50</span></div><div class="table-wrap"><table><caption class="sr-only">研究分數與 iHorse 五五加權</caption><thead><tr><th>加權序</th><th>馬匹</th><th>研究分數</th><th>場內研究</th><th>IH 指數</th><th>場內 IH</th><th>五五加權</th></tr></thead><tbody>${rows.map((row, index) => `<tr><td>${index + 1}</td><td>${esc(row.item.entry.no)} ${esc(row.item.entry.name)}</td><td>${scoreText(row.item.score)}</td><td>${scoreText(row.localScaled)}</td><td>${esc(row.runner.thirdParty.ihIndex.toFixed(1))}</td><td>${scoreText(row.ihorseScaled)}</td><td>${scoreText(row.blend)}</td></tr>`).join("")}</tbody></table></div></section>`;
  }
  function renderIhorseReference(race) {
    const reference = window.IHORSE_PUBLIC_REFERENCE;
    const raceReference = reference?.meetingDate === meetingDate
      ? reference.races?.find((item) => item.raceNo === race.no) : null;
    if (!raceReference) return "";
    const rows = raceReference.runners.toSorted((a, b) => b.thirdParty.ihIndex - a.thirdParty.ihIndex);
    return `<section class="panel"><div class="panel-head"><div><h3>iHorse 公開頁對照</h3><p class="panel-note">第三方模型值，只供對照；不是官方資料，亦不會改變研究分數。</p></div><span class="tag">reference only</span></div><div class="table-wrap"><table><caption class="sr-only">iHorse 公開頁對照</caption><thead><tr><th>馬號</th><th>馬名</th><th>IH 指數</th><th>頁面顯示值</th><th>上仗獨贏落飛</th></tr></thead><tbody>${rows.map((runner) => `<tr><td>${esc(runner.horseNo)}</td><td>${esc(runner.name)}</td><td>${esc(runner.thirdParty.ihIndex.toFixed(1))}</td><td>${esc(runner.thirdParty.displayedWinProbability)}</td><td>${esc(runner.lastRace.win.changePct)}%</td></tr>`).join("")}</tbody></table></div></section>`;
  }
  let probabilitySeries = function probabilitySeries(race, analysis) {
    const research = getActiveModelView(race);
    const modelLabel = modelShortLabel(research);
    if (research.status === "top3") {
      const rows = analysis.allResults.map((item) => {
        const no = String(engine.fact(item.entry, "no"));
        return { no, name: engine.fact(item.entry, "name"), research: research.inclusion?.[no], market: null, blend: null };
      }).filter((row) => Number.isFinite(row.research)).toSorted((a, b) => b.research - a.research || Number(a.no) - Number(b.no));
      return { status: rows.length ? "available" : "unavailable", marketReady: false, rows, modelLabel, metricLabel: "入前三機率", metricShort: "入前三" };
    }
    if (research.status !== "validated") return { status: "unavailable", reason: research.reason, modelLabel };
    const quotes = latestMarketQuotes(race);
    const odds = {};
    for (const item of analysis.allResults) {
      const no = engine.fact(item.entry, "no");
      const quote = quotes[`WIN:${no}`]?.quote?.value?.value;
      if (Number.isFinite(quote)) odds[String(no)] = quote;
    }
    const complete = Object.keys(odds).length === analysis.allResults.length;
    const devig = complete ? window.MarketHeatEngine?.devigWinPower(odds) : null;
    const marketReady = devig?.status === "available" && Object.keys(devig.probs).length === analysis.allResults.length;
    const rows = analysis.allResults.map((item) => {
      const no = String(engine.fact(item.entry, "no"));
      return {
        no, name: engine.fact(item.entry, "name"),
        research: research.probabilities[no]?.pWin,
        market: marketReady ? devig.probs[no] : null,
        blend: null,
      };
    }).filter((row) => Number.isFinite(row.research));
    return { status: rows.length ? "available" : "unavailable", marketReady, rows, modelLabel, metricLabel: "機率", metricShort: "" };
  }
  function renderProbabilityComparison(race, analysis) {
    const series = probabilitySeries(race, analysis);
    const modelLabel = series.modelLabel || activeChampionShort();
    const metricShort = series.metricShort || "";
    const metricLabel = series.metricLabel || "機率";
    if (series.status !== "available") return `<section class="probability-chart"><h4>${metricShort === "入前三" ? "入前三機率對照" : "機率對照"}</h4><p>市場未齊；${esc(modelLabel)} 當日推論不可用</p></section>`;
    const scale = (key) => Math.max(...series.rows.map((row) => row[key]).filter(Number.isFinite), 0);
    const scales = { research: scale("research"), market: scale("market"), blend: scale("blend") };
    const tracks = [
      ["research", metricShort ? `${modelLabel} ${metricShort}` : modelLabel],
      ...(series.marketReady ? [["market", "市場"]] : []),
    ];
    const percent = (value) => `${(value * 100).toFixed(1)}%`;
    const legend = state.probabilityLegendOpen ? `<div class="probability-legend"><span><i class="research"></i>${esc(modelLabel)} ${esc(metricLabel)}</span>${series.marketReady ? "<span><i class=\"market\"></i>去水獨贏</span>" : ""}<small>每條按該組最高值縮放，文字是實際百分比。</small></div>` : "";
    return `<section class="probability-chart"><div class="probability-head"><h4>${metricShort === "入前三" ? "入前三機率對照" : "機率對照"}</h4><button type="button" data-action="toggle-probability-legend" aria-expanded="${state.probabilityLegendOpen ? "true" : "false"}">${state.probabilityLegendOpen ? "收合圖例" : "顯示圖例"}</button></div>${legend}${series.marketReady ? "" : "<p>市場未齊</p>"}
      ${series.rows.map((row) => `<div class="probability-row"><strong>${esc(row.no)} ${esc(row.name)}</strong>${tracks.map(([key, label]) => `<span class="probability-track"><b>${label}</b><i class="${key}" style="width:${scales[key] > 0 ? row[key] / scales[key] * 100 : 0}%"></i><em>${percent(row[key])}</em></span>`).join("")}</div>`).join("")}</section>`;
  }
  function rankingHits(probabilities, winnerNos) {
    const ranked = Object.entries(probabilities)
      .filter(([, value]) => Number.isFinite(value))
      .sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))
      .map(([no]) => Number(no));
    if (!ranked.length) return null;
    return {
      top1: winnerNos.has(ranked[0]),
      top3: ranked.slice(0, 3).some((no) => winnerNos.has(no)),
    };
  }
  function reviewComparisonForTest(races) {
    const totals = { research: { top1: 0, top3: 0 }, market: { top1: 0, top3: 0 }, blend: { top1: 0, top3: 0 } };
    const complete = races.filter((race) => race.complete !== false);
    for (const race of complete) for (const key of Object.keys(totals)) {
      totals[key].top1 += race.hits[key].top1 ? 1 : 0;
      totals[key].top3 += race.hits[key].top3 ? 1 : 0;
    }
    const score = (key) => totals[key].top3 * 1000 + totals[key].top1;
    return { status: complete.length < 2 ? "insufficient" : "available", selected: ["blend", "market", "research"].sort((a, b) => score(b) - score(a))[0], points: complete, totals };
  }
  function savedReviewTrend(records) {
    const totals = { model: { top1: 0, top3: 0 }, research: { top1: 0, top3: 0 }, market: { top1: 0, top3: 0 } };
    let activeModelLabel = activeChampionShort();
    let marketRacesCount = 0;
    const races = data.races.flatMap((race) => {
      const result = records.get(race.no)?.resultSnapshot;
      const winners = (result?.placings || []).filter((row) => row.position === 1);
      if (!["final", "dead_heat"].includes(result?.status) || !winners.length) return [];
      const ranked = analyze(race);
      const research = Object.fromEntries(ranked.results.map((item) => [item.entry.no, 1 / item.rank]));
      const activeModel = getActiveModelView(race);
      const series = probabilitySeries(race, ranked);
      const winnerNos = new Set(winners.map((row) => Number(row.horseNo)));
      const hasModel = activeModel.status === "validated";
      if (hasModel) activeModelLabel = modelShortLabel(activeModel);
      const hasMarket = Boolean(series.marketReady);
      if (!hasModel && !hasMarket) return [];
      if (hasMarket) marketRacesCount += 1;
      const modelProbs = hasModel
        ? Object.fromEntries(Object.entries(activeModel.probabilities || {}).map(([no, row]) => [no, row?.pWin]))
        : null;
      const hits = {
        model: hasModel ? rankingHits(modelProbs, winnerNos) : null,
        research: rankingHits(research, winnerNos),
        market: hasMarket ? rankingHits(Object.fromEntries(series.rows.map((row) => [row.no, row.market])), winnerNos) : null,
      };
      if (!hits.research || (hasModel && !hits.model) || (hasMarket && !hits.market)) return [];
      if (hits.model) {
        totals.model.top1 += hits.model.top1 ? 1 : 0;
        totals.model.top3 += hits.model.top3 ? 1 : 0;
      }
      totals.research.top1 += hits.research.top1 ? 1 : 0;
      totals.research.top3 += hits.research.top3 ? 1 : 0;
      if (hits.market) {
        totals.market.top1 += hits.market.top1 ? 1 : 0;
        totals.market.top3 += hits.market.top3 ? 1 : 0;
      }
      return [{ raceNo: race.no, hits }];
    });
    if (races.length < 2) return { status: "insufficient" };
    const candidates = [
      ...(races.every((r) => r.hits.model) ? ["model"] : []),
      ...(marketRacesCount === races.length ? ["market"] : []),
      "research",
    ];
    const score = (key) => totals[key].top3 * 1000 + totals[key].top1;
    const selected = candidates.sort((a, b) => score(b) - score(a))[0];
    let top1 = 0, top3 = 0;
    const points = races.map((race, index) => {
      top1 += race.hits[selected].top1 ? 1 : 0;
      top3 += race.hits[selected].top3 ? 1 : 0;
      return { ...race, count: index + 1, top1Rate: top1 / (index + 1), top3Rate: top3 / (index + 1) };
    });
    return {
      status: "available",
      points,
      selected,
      totals,
      hasMarket: marketRacesCount === races.length,
      labels: { model: activeModelLabel, research: "結構分 (v1)", market: "純市場" },
    };
  }
  function renderReviewTrend(records) {
    const trend = savedReviewTrend(records);
    if (trend.status !== "available") return `<section class="panel"><div class="panel-head"><h3>本賽日逐場累計</h3></div><div class="analysis-body"><p>不足以繪圖</p></div></section>`;
    const x = (index) => trend.points.length === 1 ? 160 : 16 + index * (288 / (trend.points.length - 1));
    const y = (rate) => 92 - rate * 76;
    const line = (key) => trend.points.map((point, index) => `${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(" ");
    const mark = (value) => value ? "命中" : "未中";
    const table = trend.points.map((point) => `<tr><td>第 ${point.raceNo} 場</td><td>${point.hits.model ? mark(point.hits.model.top3) : "—"}</td><td>${mark(point.hits.research.top3)}</td><td>${point.hits.market ? mark(point.hits.market.top3) : "—"}</td><td>${trend.labels[trend.selected]}</td><td>${mark(point.hits[trend.selected].top1)}</td><td>${(point.top1Rate * 100).toFixed(1)}%</td><td>${mark(point.hits[trend.selected].top3)}</td><td>${(point.top3Rate * 100).toFixed(1)}%</td></tr>`).join("");
    return `<section class="panel"><div class="panel-head"><div><h3>本賽日逐場累計</h3><p class="panel-note">描述性覆盤：對照 ${esc(trend.labels.model)} 主力模型、ranking-v1 結構分與去水市場（目前採用 ${esc(trend.labels[trend.selected])} 累計線；不改寫離線權重）。</p></div></div><div class="analysis-body">
      <svg class="trend-chart" viewBox="0 0 320 110" role="img" aria-label="逐場累計首選及前三命中比例"><polyline class="top1" points="${line("top1Rate")}"></polyline><polyline class="top3" points="${line("top3Rate")}"></polyline>${trend.points.map((point, index) => `<circle cx="${x(index).toFixed(1)}" cy="${y(point.top1Rate).toFixed(1)}" r="2.5"></circle>`).join("")}</svg>
      <div class="probability-legend"><span><i class="research"></i>首選累計</span><span><i class="blend"></i>前三累計</span></div>
      <div class="table-wrap"><table><caption class="sr-only">逐場各模型前三命中及採用排名累計比例</caption><thead><tr><th>場次</th><th>${esc(trend.labels.model)} 前三</th><th>結構分前三</th><th>市場前三</th><th>採用來源</th><th>採用首選</th><th>累計</th><th>採用前三</th><th>累計</th></tr></thead><tbody>${table}</tbody></table></div></div></section>`;
  }
  function renderSevenDimBreakdown(race, analysis) {
    if (!signals) return "";
    const quotes = marketQuoteSeries(race);
    const raceWinOddsMap = {};
    const racePlaOddsMap = {};
    for (const r of analysis.allResults) {
      const n = engine.fact(r.entry, "no");
      const wq = (quotes[`WIN:${n}`] || []).at(-1)?.quote?.value?.value;
      const pq = (quotes[`PLA:${n}`] || []).at(-1)?.quote?.value?.value;
      if (Number.isFinite(wq)) raceWinOddsMap[String(n)] = wq;
      if (Number.isFinite(pq)) racePlaOddsMap[String(n)] = pq;
    }
    const wpDiv = window.MarketHeatEngine && Object.keys(raceWinOddsMap).length && Object.keys(racePlaOddsMap).length
      ? window.MarketHeatEngine.winPlaceDivergence(raceWinOddsMap, racePlaOddsMap, race.entries.length >= 8 ? 3 : 2)
      : null;
    const activeModel = getActiveModelView(race);
    const activeModelShort = modelShortLabel(activeModel);
    const calV2 = activeModelKellyView(race);
    const calV1 = engine.calibrateProbabilities ? engine.calibrateProbabilities(analysis, window.MODEL_CALIBRATION_V2) : null;
    const probMap = calV2?.calibrationStatus === "validated" ? calV2.probabilities
      : calV1?.calibrationStatus === "validated" ? calV1.probabilities : {};
    const items = analysis.allResults.map((item) => {
      const no = engine.fact(item.entry, "no");
      const bd = signals.buildSevenDimensions(race, item, {
        scenario: scenario(),
        winSeries: quotes[`WIN:${no}`] || [],
        raceWinOddsMap,
        wpDivergenceMap: wpDiv?.status === "available" ? wpDiv.divergence : null,
      });
      const calEntry = probMap[String(no)] || null;
      return { item, key: eid(race, item.entry), no, name: engine.fact(item.entry, "name"), calEntry, ...bd };
    });
    const selected = items.find((x) => x.key === state.selectedBreakdownKey) || items[0] || null;
    return `<section class="panel breakdown-panel"><div class="panel-head"><div><h3>七維度評分明細</h3><p class="panel-note">${calV2?.calibrationStatus === "validated" ? `獨贏／位置機率對齊現行 ${esc(calV2.modelVersion)}；結構總分保留線性 ranking-v1` : "主表僅顯示「高／中／低」等級與結構研究分"}；點擊任一馬匹展開 7 項文字診斷卡片</p></div><span class="tag">${esc(calV2?.calibrationStatus === "validated" ? calV2.modelVersion : analysis.modelVersion)}</span></div>
      <div class="table-wrap" tabindex="0"><table class="breakdown-table"><caption class="sr-only">第 ${race.no} 場七維度評分明細</caption><thead><tr><th>馬號</th><th>馬名</th><th>結構總分 (v1)</th><th>${esc(calV2?.calibrationStatus === "validated" ? `${activeModelShort} 獨贏 / 位置` : "校準獨贏 / 位置")}</th><th>評級</th><th>條件</th><th>近績</th><th>磅／分</th><th>檔位</th><th>騎練</th><th>步速</th><th>市場</th></tr></thead><tbody>
      ${items.map((row) => `<tr class="breakdown-row ${selected && selected.key === row.key ? "selected" : ""}" data-action="select-breakdown" data-id="${esc(row.key)}"><td>${esc(row.no)}</td><td><strong>${esc(row.name)}</strong></td><td>${scoreText(row.item.score)}</td><td>${row.calEntry ? `${(row.calEntry.pWin * 100).toFixed(1)}%${Number.isFinite(row.calEntry.pPlace) ? ` / ${(row.calEntry.pPlace * 100).toFixed(1)}%` : ""}` : "未校準"}</td><td>${row.tier.stars ? "★".repeat(row.tier.stars) : "—"}</td>${row.dimensions.map((d) => `<td><span class="level-chip ${esc(d.level.key)}" title="${esc(d.summary)}">${esc(d.level.label)}</span></td>`).join("")}</tr>`).join("")}
      </tbody></table></div>
      ${items.map((row) => `<div class="dim-cards-wrap" data-dim-cards="${esc(row.key)}"${selected?.key === row.key ? "" : " hidden"}><div class="dim-cards-head"><strong>${esc(row.no)}號 ${esc(row.name)} · 分項診斷明細</strong><span class="tag">總分 ${scoreText(row.item.score)} · ${esc(row.tier.label)}${row.calEntry ? ` · 校準獨贏 ${(row.calEntry.pWin * 100).toFixed(1)}%${Number.isFinite(row.calEntry.pPlace) ? ` · 位置 ${(row.calEntry.pPlace * 100).toFixed(1)}%` : ""}` : ""}</span></div><div class="dim-cards-grid">${row.dimensions.map((d) => `<div class="dim-card"><div class="dim-card-top"><span>${esc(d.icon)} ${esc(d.label)}</span><span class="level-chip ${esc(d.level.key)}">${esc(d.level.label)}</span></div><p>${esc(d.summary)}</p><small>樣本數：${esc(d.sampleSize)}</small></div>`).join("")}</div></div>`).join("")}
    </section>`;
  }
  function renderMultiPoolAndKellyPanel(race, analysis) {
    const kellyEngine = window.KellyEngine;
    const quotes = marketQuoteSeries(race);
    const latest = latestMarketQuotes(race);
    const raceWinOddsMap = {};
    const racePlaOddsMap = {};
    const raceQinOddsMap = {};
    for (const r of analysis.allResults) {
      const n = engine.fact(r.entry, "no");
      const wq = (quotes[`WIN:${n}`] || []).at(-1)?.quote?.value?.value;
      const pq = (quotes[`PLA:${n}`] || []).at(-1)?.quote?.value?.value;
      if (Number.isFinite(wq)) raceWinOddsMap[String(n)] = wq;
      if (Number.isFinite(pq)) racePlaOddsMap[String(n)] = pq;
    }
    for (const [key, snapshot] of Object.entries(latest)) {
      if (!key.startsWith("QIN:combo-")) continue;
      const qv = snapshot?.quote?.value?.value;
      if (Number.isFinite(qv)) raceQinOddsMap[key.slice("QIN:combo-".length)] = qv;
    }
    const calV2 = activeModelKellyView(race);
    const validated = calV2?.calibrationStatus === "validated";
    const topQin = validated && calV2.quinellaProbabilities?.status === "validated"
      ? (calV2.quinellaProbabilities.topPairs || []).slice(0, 6) : [];
    const kCfg = state.kelly;
    const pool = kCfg.pool || "WIN";
    const kellyOptions = [];
    if (validated) {
      if (pool === "WIN" || pool === "PLA") {
        const oMap = pool === "WIN" ? raceWinOddsMap : racePlaOddsMap;
        for (const r of analysis.allResults) {
          const no = String(engine.fact(r.entry, "no"));
          const name = engine.fact(r.entry, "name");
          const pRow = calV2.probabilities[no];
          const prob = pool === "WIN" ? pRow?.pWin : pRow?.pPlace;
          kellyOptions.push({
            key: no, label: `${no}號 ${name}`, pool,
            probability: prob, decimalOdds: oMap[no],
            calibrationStatus: calV2.calibrationStatus,
          });
        }
      } else if (pool === "QIN" && calV2.quinellaProbabilities?.pairs) {
        const entryByNo = new Map(analysis.allResults.map((r) => [String(engine.fact(r.entry, "no")), engine.fact(r.entry, "name")]));
        for (const [pairKey, prob] of Object.entries(calV2.quinellaProbabilities.pairs)) {
          const [a, b] = pairKey.split("-");
          kellyOptions.push({
            key: pairKey, label: `${a} ${entryByNo.get(a) || ""} × ${b} ${entryByNo.get(b) || ""}`,
            pool: "QIN", probability: prob, decimalOdds: raceQinOddsMap[pairKey],
            method: "joint", calibrationStatus: calV2.calibrationStatus,
          });
        }
      }
    }
    const alloc = kellyEngine ? kellyEngine.allocateRace({
      bankrollCents: Math.round(Number(kCfg.bankroll || 0) * 100),
      calibrationStatus: validated ? "validated" : "uncalibrated",
      config: {
        fraction: kCfg.fraction,
        minEdge: kCfg.minEdge,
        maxSingleFraction: kCfg.maxSingle,
        maxRaceFraction: kCfg.maxRace,
        unitCents: 1000,
      },
      options: kellyOptions,
    }) : null;
    const positiveRows = alloc ? alloc.allocations.filter((a) => a.stakeCents > 0 || (a.edge !== null && a.edge > 0)).sort((x, y) => (y.edge ?? -9) - (x.edge ?? -9)) : [];
    let kellyBody = "";
    if (!kellyEngine) {
      kellyBody = `<div class="blocked">凱利計算模組未載入。</div>`;
    } else if (!validated) {
      const activeModel = getActiveModelView(race);
      kellyBody = activeModel.status === "top3"
        ? `<div class="blocked">${esc(modelShortLabel(activeModel))} 為排位階段三駒研究模型，未提供獨贏／位置／連贏機率或派彩校準，因此不計算凱利注碼。</div>`
        : `<div class="blocked">自訂權重（ranking-v1-custom）或未校準模型不允許計算凱利注碼；請恢復預設權重以啟用。</div>`;
    } else if (alloc.status === "unavailable") {
      kellyBody = `<div class="blocked">此場尚未載入 ${esc(pool)} 核實賠率（狀態：${esc(alloc.reason)}）。請先於「市場／來源」頁貼上或匯入賠率快照後再試算，系統不會使用假賠率。</div>`;
    } else if (alloc.status === "no_positive_edge" || !positiveRows.length) {
      kellyBody = `<div class="blocked">依目前 ${esc(pool)} 賠率與門檻（Edge ≥ ${(kCfg.minEdge * 100).toFixed(0)}%），本場沒有具正期望值優勢之選項；凱利建議注碼為 HK$0（空倉風控）。</div>`;
    } else {
      kellyBody = `<div class="table-wrap" tabindex="0"><table><caption class="sr-only">凱利注碼試算結果</caption><thead><tr><th>選項</th><th>模型勝率</th><th>目前賠率</th><th>隱含機率</th><th>優勢 Edge</th><th>建議注碼</th><th>狀態</th></tr></thead><tbody>
        ${positiveRows.map((a) => `<tr><td><strong>${esc(a.label)}</strong></td><td>${(a.probability * 100).toFixed(1)}%</td><td>${a.decimalOdds.toFixed(2)}</td><td>${(a.impliedProb * 100).toFixed(1)}%</td><td>${a.edge >= 0 ? "+" : ""}${(a.edge * 100).toFixed(1)}%</td><td><strong>${a.stakeCents > 0 ? money(a.stakeCents) : "HK$0"}</strong></td><td>${esc(a.reason)}</td></tr>`).join("")}
      </tbody></table></div>
      <p class="panel-note">本場總建議注碼：<strong>${money(alloc.totalStakeCents)}</strong>（佔本金 ${(alloc.totalExposureFraction * 100).toFixed(2)}%${alloc.raceCapScaled ? "，已觸發單場上限縮放" : ""}）· 理論期望淨值：${alloc.expectedEvCents >= 0 ? "+" : ""}${money(Math.round(alloc.expectedEvCents))} · 僅供研究，不提交投注。</p>`;
    }
    return `<section class="panel kelly-panel">
      <div class="panel-head"><div><h3>多彩池聯合機率（QIN）與凱利準則注碼管理</h3><p class="panel-note">Plackett-Luce 折扣聯合機率（γ₂=${esc(calV2?.quinellaProbabilities?.gamma2 ?? 0.85)}）＋分數凱利風控（僅在模型勝算高於賠率隱含機率時配置注碼）</p></div><span class="tag">${esc(validated ? calV2.modelVersion : "uncalibrated")}</span></div>
      ${topQin.length ? `<div class="dim-cards-wrap"><div class="dim-cards-head"><strong>連贏（QIN）模型機率前 6 組合</strong><span class="tag">聯合機率 method=joint · 位置名額 ${esc(calV2.placeSlots)} 位</span></div><div class="table-wrap"><table><thead><tr><th>排名</th><th>連贏組合</th><th>聯合機率</th><th>公平賠率</th><th>目前賠率</th></tr></thead><tbody>
        ${topQin.map((pair, idx) => `<tr><td>#${idx + 1}</td><td><strong>${esc(pair.horses[0])} ${esc(pair.names[0])} × ${esc(pair.horses[1])} ${esc(pair.names[1])}</strong></td><td>${(pair.probability * 100).toFixed(2)}%</td><td>${pair.fairOdds ? pair.fairOdds.toFixed(1) : "—"}</td><td>${raceQinOddsMap[pair.pairKey] ? raceQinOddsMap[pair.pairKey].toFixed(1) : "未提供"}</td></tr>`).join("")}
      </tbody></table></div></div>` : ""}
      <div class="controls-row" style="margin-top:12px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
        <label>彩池 <select id="kelly-pool" class="select"><option value="WIN" ${pool === "WIN" ? "selected" : ""}>獨贏 WIN</option><option value="PLA" ${pool === "PLA" ? "selected" : ""}>位置 PLA</option><option value="QIN" ${pool === "QIN" ? "selected" : ""}>連贏 QIN</option></select></label>
        <label>研究本金 (HK$) <input id="kelly-bankroll" class="select" type="number" min="100" step="100" value="${esc(kCfg.bankroll)}" style="width:110px;"></label>
        <label>凱利倍數 <select id="kelly-fraction" class="select"><option value="0.125" ${kCfg.fraction === 0.125 ? "selected" : ""}>1/8 Kelly (保守)</option><option value="0.25" ${kCfg.fraction === 0.25 ? "selected" : ""}>1/4 Kelly (預設)</option><option value="0.5" ${kCfg.fraction === 0.5 ? "selected" : ""}>1/2 Kelly</option></select></label>
        <label>最低 Edge <select id="kelly-min-edge" class="select"><option value="0" ${kCfg.minEdge === 0 ? "selected" : ""}>0%</option><option value="0.05" ${kCfg.minEdge === 0.05 ? "selected" : ""}>+5% (預設)</option><option value="0.1" ${kCfg.minEdge === 0.1 ? "selected" : ""}>+10% (嚴格)</option></select></label>
        <label>單場上限 <select id="kelly-max-race" class="select"><option value="0.05" ${kCfg.maxRace === 0.05 ? "selected" : ""}>5% (預設)</option><option value="0.1" ${kCfg.maxRace === 0.1 ? "selected" : ""}>10%</option></select></label>
      </div>
      <div style="margin-top:10px;">${kellyBody}</div>
    </section>`;
  }
  function sheetFor(race) {
    const sheet = window.SHEET_DATA;
    if (!sheet || sheet.meetingDate !== meetingDate || sheet.rankingEligible !== false) return null;
    return (sheet.races || []).find((item) => item.raceNo === race.no) || null;
  }
  function renderSheet(race, analysis) {
    const sheetRace = sheetFor(race);
    if (!sheetRace) {
      return `<section class="panel"><div class="panel-head"><div><h3>電子排位</h3><p class="panel-note">sheet-analysis-v1 · 不參與 ranking-v1</p></div><span class="data-chip warn">未提供</span></div><div class="blocked">此賽日未有本地電子排位表。不會用其他日期補值，亦不會改變研究分數。</div></section>`;
    }
    const byNo = new Map(sheetRace.runners.map((runner) => [runner.horseNo, runner]));
    const rows = analysis.allResults.map((item) => {
      const runner = byNo.get(engine.fact(item.entry, "no"));
      const matched = runner && runner.name === engine.fact(item.entry, "name");
      const odds = matched ? runner.odds : null;
      const symbols = matched ? runner.symbols : null;
      const tips = matched ? runner.tips : {};
      const roles = ["免費貼士", "賠貼士", "臨場貼士", "1小時前貼士", "參考", "正列", "負列"]
        .filter((key) => tips[key] != null).map((key) => `${key} ${tips[key]}`).join(" · ");
      const symbol = symbols ? `${symbols.directionLabel || "—"} · ${symbols.iconLabel || "—"} · ${symbols.color || "—"}` : "馬號或馬名不符";
      const finish = matched ? (runner.finish ?? runner.finishText ?? "—") : "—";
      return `<tr><td>${esc(engine.fact(item.entry, "no"))} ${esc(engine.fact(item.entry, "name"))}</td><td>${scoreText(item.score)}</td><td>${odds ? esc(odds.open) : "—"}</td><td>${odds ? esc(odds.fiveMinutes) : "—"}</td><td>${odds ? esc(odds.final) : "—"}</td><td>${odds ? esc(odds.trend) : "—"}</td><td>${esc(symbol)}</td><td>${esc(roles || "—")}</td><td>${esc(finish)}</td></tr>`;
    }).join("");
    return `<section class="panel"><div class="panel-head"><div><h3>電子排位</h3><p class="panel-note">賽後資料，不參與 ranking-v1。賠率來源未核實，貼士是填入判斷。</p></div><span class="data-chip warn">sheet-analysis-v1</span></div>
      <div class="table-wrap" tabindex="0"><table><caption class="sr-only">電子排位同研究分數並列</caption><thead><tr>${["馬匹", "研究分數", "賠率", "5分鐘", "最終賠", "走勢", "符號", "貼士角色", "名次"].map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }
  function renderCompare() {
    const p = route().params;
    const race = data.races.find((r) => r.no === Number(p.get("raceNo")));
    const ids = (p.get("entries") || "").split(",").filter(Boolean);
    if (!race || p.get("meetingId") !== meetingId || ids.length < 2 || ids.length > 4 || new Set(ids).size !== ids.length) {
      return invalid("比較連結無效；請在單場勾選 2–4 匹馬。");
    }
    const analysis = analyze(race);
    const activeModel = getActiveModelView(race);
    const modelShort = modelShortLabel(activeModel);
    const isTop3Model = activeModel.status === "top3";
    const horses = ids.map((id) => analysis.allResults.find((item) => eid(race, item.entry) === id));
    if (horses.some((h) => !h)) return invalid("比較快照不存在，請重新選擇。");
    const fixedFacts = [["近績（新→舊）", (h) => engine.fact(h.entry, "form")], ["檔位", (h) => engine.fact(h.entry, "draw")], ["負磅（磅）", (h) => engine.fact(h.entry, "weight")], ["官方評分", (h) => engine.fact(h.entry, "rating")], ["騎師", (h) => engine.fact(h.entry, "jockey")], ["練馬師", (h) => engine.fact(h.entry, "trainer")]];
    const modelFacts = activeModel.status === "validated" ? [
      [`${modelShort} 模型排名`, (h) => { const r = activeModel.rankByNo?.get(String(engine.fact(h.entry, "no"))); return r ? `#${r}` : "—"; }],
      [`${modelShort} 獨贏勝率`, (h) => { const p = activeModel.probabilities?.[String(engine.fact(h.entry, "no"))]?.pWin; return Number.isFinite(p) ? `${(p * 100).toFixed(1)}%` : "—"; }],
      [`${modelShort} 位置機率`, (h) => { const p = activeModel.probabilities?.[String(engine.fact(h.entry, "no"))]?.pPlace; return Number.isFinite(p) ? `${(p * 100).toFixed(1)}%` : "—"; }],
      ["公允賠率", (h) => { const p = activeModel.probabilities?.[String(engine.fact(h.entry, "no"))]?.pWin; return Number.isFinite(p) && p > 1e-12 ? `${(1 / p).toFixed(1)} 倍` : "—"; }],
    ] : isTop3Model ? [
      [`${modelShort} 入前三排名`, (h) => { const r = activeModel.rankByNo?.get(String(engine.fact(h.entry, "no"))); return r ? `#${r}` : "—"; }],
      [`${modelShort} 入前三機率`, (h) => { const p = activeModel.inclusion?.[String(engine.fact(h.entry, "no"))]; return Number.isFinite(p) ? `${(p * 100).toFixed(1)}%` : "—"; }],
      [`${modelShort} 三駒入選`, (h) => activeModel.pickSet?.has(Number(engine.fact(h.entry, "no"))) ? "★ 入選" : "—"],
    ] : [];
    const researchFacts = rankBySpread([
      ["結構研究分 (v1)", horses.map((h) => h.score), (h) => scoreText(h.score)],
      ["結構排名", horses.map((h) => h.rank), (h) => h.rank || "資料不足"],
      ["觀測權重", horses.map((h) => h.observedWeight), (h) => `${scoreText(h.observedWeight)}%`],
      ...Object.keys(labels).map((key) => [labels[key], horses.map((h) => h.subs[key]), (h) => scoreText(h.subs[key])]),
    ].map(([name, values, fn]) => ({ name, fn, spread: numericSpread(values) })));
    const primaryFacts = [...modelFacts, ...researchFacts.slice(0, 5)];
    const moreFacts = researchFacts.slice(5);
    const returnPath = p.get("return") || racePath(race);
    const factRows = (items) => items.map((item) => `<tr><th scope="row">${esc(item.name || item[0])}</th>${horses.map((h) => `<td>${esc((item.fn || item[1])(h))}</td>`).join("")}</tr>`).join("");
    const headerModel = activeModel.status === "validated" || isTop3Model ? activeModel.modelVersion : analysis.modelVersion;
    return `<a class="back-link" href="#${returnPath}">← 返回第 ${race.no} 場</a>${heading("SIDE BY SIDE", "把差異放在一起看", `${race.name} · 同場同一快照 · ${headerModel}`)}
      <section class="panel compare-layout"><p class="compare-summary">已並列 ${modelFacts.length ? `${modelShort} ${isTop3Model ? "入前三" : "核心機率"}與` : ""}差異最大的 ${researchFacts.slice(0, 5).length} 個研究維度</p><div class="table-wrap"><table class="compare-table"><thead><tr><th scope="col">研究維度</th>${horses.map((h) => `<th scope="col"><button class="horse-link" data-action="horse" data-race="${race.no}" data-horse="${h.entry.no}">${h.entry.no} ${esc(h.entry.name)}</button></th>`).join("")}</tr></thead><tbody>${factRows(fixedFacts)}${factRows(primaryFacts)}</tbody></table></div>${moreFacts.length ? `<details class="compare-more"><summary>其他研究維度（${moreFacts.length}）</summary><div class="table-wrap"><table class="compare-table"><tbody>${factRows(moreFacts)}</tbody></table></div></details>` : ""}</section>
      <div class="notice">「—」表示缺失或樣本不足，不代表零分。研究分數只可在本場比較，不能跨場次直接排序。</div>`;
  }
  function normEntityName(x) {
    return String(x || "").replace(/[\s\u3000·•・\-_]/g, "").trim();
  }
  let cachedGroups = null;
  function sameDayGroups() {
    if (cachedGroups) return cachedGroups;
    const owners = new Map();
    const trainers = new Map();
    for (const r of data.races || []) {
      for (const e of r.entries || []) {
        const rec = { raceNo: r.no, raceName: r.name, distance: r.distance, horseNo: e.no, name: e.name, jockey: engine.fact(e, "jockey"), trainer: engine.fact(e, "trainer"), rating: engine.fact(e, "rating") };
        const owner = engine.fact(e, "owner");
        if (owner) {
          if (!owners.has(owner)) owners.set(owner, []);
          owners.get(owner).push(rec);
        }
        if (rec.trainer) {
          if (!trainers.has(rec.trainer)) trainers.set(rec.trainer, []);
          trainers.get(rec.trainer).push(rec);
        }
      }
    }
    cachedGroups = { owners, trainers };
    return cachedGroups;
  }
  function showPerson(role, name) {
    const profiles = window.ENTITY_PROFILES_V1;
    const bucket = role === "jockey" ? profiles?.jockeys : profiles?.trainers;
    const prof = bucket?.[name] || null;
    const roleLabel = role === "jockey" ? "騎師檔案" : "練馬師檔案";
    const partnerLabel = role === "jockey" ? "練馬師" : "騎師";
    dialog.innerHTML = `<div class="drawer-card"><button class="drawer-close" data-action="close-dialog" aria-label="關閉檔案">×</button>
      <div class="eyebrow">${esc(roleLabel)} · ENTITY PROFILES</div><h1 id="horse-title" class="drawer-title">${esc(name)}</h1>
      ${prof ? `
        <p class="race-subtitle">跨 ${esc(profiles.sourceMeetings)} 賽日官方賽果統計（截至 ${esc(profiles.latestMeetingDate)}）</p>
        <div class="kpi-mini-grid">
          ${[["出賽", prof.kpis.starts], ["冠軍", prof.kpis.wins], ["亞／季", `${prof.kpis.seconds}/${prof.kpis.thirds}`], ["勝率", `${prof.kpis.winRate}%`], ["上名率", `${prof.kpis.placeRate}%`], ["近10日勝", prof.kpis.recent10dWins]].map(([k, v]) => `<div class="kpi-mini-card"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}
        </div>
        <div class="drawer-section"><h4>騎練配對表現（Top 10）</h4><div class="table-wrap"><table><thead><tr><th>${partnerLabel}</th><th>出賽</th><th>冠-亞-季</th><th>勝率</th><th>上名率</th></tr></thead><tbody>
          ${prof.partners.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.starts}</td><td>${p.wins}-${p.seconds}-${p.thirds}</td><td>${p.winRate}%</td><td>${p.placeRate}%</td></tr>`).join("") || '<tr><td colspan="5">尚無配對記錄</td></tr>'}
        </tbody></table></div></div>
        <div class="drawer-section"><h4>最近出賽記錄</h4><div class="table-wrap"><table><thead><tr><th>日期</th><th>場次</th><th>馬名</th><th>${partnerLabel}</th><th>名次</th><th>賠率</th></tr></thead><tbody>
          ${prof.recentRides.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(venueLabel(r.venue))} R${r.raceNo}</td><td>${esc(r.horseName)}</td><td>${esc(r.partner)}</td><td>${esc(r.positionText)}</td><td>${r.winOdds ?? "—"}</td></tr>`).join("")}
        </tbody></table></div></div>
      ` : `<div class="blocked">官方賽果資料庫暫無「${esc(name)}」本季本地紀錄（可能為國際賽客串騎師或新練馬師）。</div>`}
    </div>`;
    dialog.showModal();
    dialog.querySelector("button").focus();
  }
  function showGroupModal(kind, name) {
    const groups = sameDayGroups();
    const list = (kind === "owner" ? groups.owners : groups.trainers).get(name) || [];
    const titlePrefix = kind === "owner" ? "馬主放大鏡" : "同倉出賽放大鏡";
    const prof = kind === "stable" ? window.ENTITY_PROFILES_V1?.trainers?.[name] : null;
    dialog.innerHTML = `<div class="drawer-card"><button class="drawer-close" data-action="close-dialog" aria-label="關閉放大鏡">×</button>
      <div class="eyebrow">${esc(titlePrefix)} · ${esc(meetingDate)}</div><h1 id="horse-title" class="drawer-title">${esc(name)}</h1>
      <p class="race-subtitle">同日共派出 ${list.length} 匹正選馬出賽</p>
      <div class="pill-links">${[...new Set(list.map((x) => x.raceNo))].map((rno) => `<a href="#${home}/races/${rno}" data-action="close-dialog">第 ${rno} 場</a>`).join("")}</div>
      ${prof ? `<div class="kpi-mini-grid">${[["本季出賽", prof.kpis.starts], ["本季冠軍", prof.kpis.wins], ["本季勝率", `${prof.kpis.winRate}%`]].map(([k, v]) => `<div class="kpi-mini-card"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}</div>` : ""}
      <div class="drawer-section"><h4>今日出賽名單</h4><div class="table-wrap"><table><thead><tr><th>場次</th><th>馬號／馬名</th><th>騎師</th><th>評分</th><th>途程</th></tr></thead><tbody>
        ${list.map((x) => `<tr><td>R${x.raceNo}</td><td><strong>${x.horseNo} ${esc(x.name)}</strong></td><td>${esc(x.jockey)}</td><td>${esc(x.rating)}</td><td>${x.distance}m</td></tr>`).join("")}
      </tbody></table></div></div>
    </div>`;
    dialog.showModal();
    dialog.querySelector("button").focus();
  }
  function showTrials(race, no) {
    const e = race.entries.find((x) => x.no === Number(no));
    if (!e) return;
    const trials = Array.isArray(e.sameDistanceTrialWins) ? e.sameDistanceTrialWins : (Array.isArray(e.trials) ? e.trials : []);
    dialog.innerHTML = `<div class="drawer-card"><button class="drawer-close" data-action="close-dialog" aria-label="關閉試閘明細">×</button>
      <div class="eyebrow">BARRIER TRIALS · RACE ${race.no}</div><h1 id="horse-title" class="drawer-title">${e.no}號 ${esc(e.name)} · 試閘明細</h1>
      ${trials.length ? `<div class="drawer-section"><div class="table-wrap"><table><thead><tr><th>日期</th><th>途程</th><th>走位</th><th>時間</th><th>場地</th><th>騎師</th></tr></thead><tbody>
        ${trials.map((t) => `<tr><td>${esc(t.date)}</td><td>${esc(t.distanceM)}m</td><td>${esc(t.runningPos)}</td><td>${esc(t.time)}</td><td>${esc(t.going)}</td><td>${esc(t.jockey)}</td></tr>`).join("")}
      </tbody></table></div></div>` : `<div class="blocked">此賽日官方馬簿 PDF 尚未結構化獨立試閘明細表；系統恪守零造假原則，不補造試閘數據。</div>`}
    </div>`;
    dialog.showModal();
    dialog.querySelector("button").focus();
  }
  function showHorse(race, no) {
    const item = analyze(race).allResults.find((r) => r.entry.no === Number(no));
    if (!item) return;
    const e = item.entry;
    const prof = window.ENTITY_PROFILES_V1?.horses?.[normEntityName(e.name)] || null;
    const profHtml = prof ? `
      <div class="drawer-section"><h4>本季檔案與馬匹簡評</h4>
        <div class="auto-summary-box">${esc(prof.autoSummary)}</div>
        <div class="kpi-mini-grid">
          ${[["出賽", prof.career.starts], ["冠軍", prof.career.wins], ["亞／季", `${prof.career.seconds}/${prof.career.thirds}`], ["勝率", `${prof.career.winRate}%`], ["上名率", `${prof.career.placeRate}%`], ["最新體重", prof.weightTrend.at(-1)?.bodyWeight ? `${prof.weightTrend.at(-1).bodyWeight}磅` : "—"]].map(([k, v]) => `<div class="kpi-mini-card"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}
        </div>
        <details class="payout-details" open><summary>場地 × 路程戰績（${prof.venueDistanceMatrix.length}）</summary><div class="table-wrap"><table><thead><tr><th>場地／路程</th><th>出賽</th><th>冠-亞-季</th></tr></thead><tbody>${prof.venueDistanceMatrix.map((v) => `<tr><td>${esc(v.label)}</td><td>${v.starts}</td><td>${v.wins}-${v.seconds}-${v.thirds}</td></tr>`).join("")}</tbody></table></div></details>
        <details class="payout-details"><summary>場地狀況與騎練配搭</summary><div class="table-wrap"><table><thead><tr><th>場地狀況</th><th>出賽</th><th>冠-亞-季</th></tr></thead><tbody>${prof.goingMatrix.map((g) => `<tr><td>${esc(g.going)}</td><td>${g.starts}</td><td>${g.wins}-${g.seconds}-${g.thirds}</td></tr>`).join("")}</tbody></table></div>
        <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>騎師</th><th>練馬師</th><th>出賽</th><th>勝率</th></tr></thead><tbody>${prof.jockeyTrainerPairs.map((p) => `<tr><td>${esc(p.jockey)}</td><td>${esc(p.trainer)}</td><td>${p.starts}</td><td>${p.winRate}%</td></tr>`).join("")}</tbody></table></div></details>
        ${prof.weightTrend.length ? `<details class="payout-details"><summary>排位體重變化（近 ${prof.weightTrend.length} 仗）</summary><div class="table-wrap"><table><thead><tr><th>日期</th><th>場次</th><th>排位體重</th><th>變化</th></tr></thead><tbody>${prof.weightTrend.map((w) => `<tr><td>${esc(w.date)}</td><td>R${w.raceNo}</td><td>${w.bodyWeight} 磅</td><td>${w.delta > 0 ? `▲ +${w.delta}` : w.delta < 0 ? `▼ ${w.delta}` : "—"}</td></tr>`).join("")}</tbody></table></div></details>` : ""}
        <details class="payout-details"><summary>本季官方賽果全紀錄（${prof.history.length}）</summary><div class="table-wrap"><table><thead><tr><th>日期</th><th>路程</th><th>名次</th><th>走位</th><th>時間</th><th>賠率</th></tr></thead><tbody>${prof.history.map((h) => `<tr><td>${esc(h.date)}</td><td>${esc(venueLabel(h.venue))} ${h.distance}m</td><td>${esc(h.positionText)}</td><td>${esc((h.runningPositions || []).join("-") || "—")}</td><td>${esc(h.finishTime)}</td><td>${h.winOdds ?? "—"}</td></tr>`).join("")}</tbody></table></div></details>
      </div>` : "";
    dialog.innerHTML = `<div class="drawer-card"><button class="drawer-close" data-action="close-dialog" aria-label="關閉馬匹詳情">×</button>
      <div class="eyebrow">RACE ${race.no} · HORSE ${e.no} · ${esc(e.code)}</div><h1 id="horse-title" class="drawer-title">${esc(e.name)}</h1><p class="race-subtitle">${esc(e.jockey)} · ${esc(e.trainer)}</p>
      ${profHtml}
      <div class="drawer-section"><h4>研究分數 ${scoreText(item.score)}</h4><p class="panel-note">基準 ${scoreText(item.baselineScore)}／情境 ${scoreText(item.scenarioScore)} · 觀測權重 ${scoreText(item.observedWeight)}%</p>
      ${Object.keys(labels).map((key) => { const f = item.features[key]; return `<div class="feature-row"><div><strong>${labels[key]}</strong><span>${scoreText(item.subs[key])}</span></div><div class="bar"><i style="width:${item.subs[key] ?? 0}%"></i></div><p>${esc(f.note)}</p><small>狀態：${f.value == null ? "缺失" : "由官方資料衍生的研究分數"} · PDF ${[...new Set(f.sourceRefs.map((r) => r.page).filter(Boolean))].join("、") || "—"} 頁</small></div>`; }).join("")}</div>
      <div class="drawer-section"><h4>落雨／濕地往績明細</h4>${(() => {
        const wet = wetSummaryForEntry(race, e);
        if (!wet || !wet.totalSample) return '<p class="panel-note">近五仗及已保存官方賽果未見濕地紀錄。</p>';
        return `<p class="panel-note">草地濕地：${wet.turfTop3}/${wet.turfSample}（${wet.turfWins} 勝） · 全天候濕地：${wet.allWeatherTop3}/${wet.allWeatherSample} · 平均表現分 ${wet.avgPerfScore == null ? "—" : scoreText(wet.avgPerfScore)}</p>
        <div class="table-wrap"><table><thead><tr><th>日期</th><th>場地／表面</th><th>途程</th><th>場地狀況</th><th>名次</th><th>來源</th></tr></thead><tbody>${wet.records.map((rec) => `<tr><td>${esc(rec.date || "—")}</td><td>${esc(venueLabel(rec.venue) || "—")} ${esc(rec.surface === "TURF" ? "草地" : "全天候")}</td><td>${esc(rec.distanceM ? `${rec.distanceM}m` : "—")}</td><td>${esc(rec.going)}</td><td>${rec.placing}／${rec.fieldSize}</td><td>${esc(rec.source === "official_db" ? "官方賽果庫" : "近五仗")}</td></tr>`).join("")}</tbody></table></div>`;
      })()}</div>
      <div class="drawer-section"><h4>近績 · 新至舊</h4><div class="table-wrap"><table><thead><tr><th>日期</th><th>名次／出馬數</th><th>途程</th></tr></thead><tbody>${(e.formLines || []).map((l) => `<tr><td>${esc(engine.value(l.date))}</td><td>${esc(engine.value(l.placing))}／${esc(engine.value(l.fieldSize))}</td><td>${esc(engine.value(l.distanceM))}m</td></tr>`).join("") || '<tr><td colspan="3">沒有可用本地往績</td></tr>'}</tbody></table></div></div>
      <div class="drawer-section"><h4>逐欄來源與狀態</h4><dl>${Object.entries(e.fields || {}).map(([key, f]) => `<dt>${esc(({ no: "馬號", name: "馬名", code: "烙印", draw: "檔位", weight: "負磅", rating: "評分", form: "近績", jockey: "騎師", trainer: "練馬師" })[key] || key)} · ${esc(f.status)}</dt><dd>${esc(f.value)}<small class="table-secondary">PDF 第 ${esc(f.sourceRefs?.[0]?.page)} 頁 · 原值：${esc(f.sourceRefs?.[0]?.rawValue)}</small></dd>`).join("")}</dl><p class="footnote">${(e.flags || []).map(esc).join("、") || "未擷取額外披露；不代表沒有傷患或其他提示。"}</p></div></div>`;
    dialog.showModal();
    dialog.querySelector("button").focus();
  }
  function latestMarketQuotes(race) {
    const snapshots = Array.isArray(marketContext().snapshots) ? marketContext().snapshots : [];
    const latest = {};
    const runners = new Set(race.entries.map((entry) => entry.no));
    const singles = new Set(race.entries.map((entry) => `horse-${entry.no}`));
    for (const snapshot of snapshots) {
      if (snapshot.meetingId !== meetingId || snapshot.raceNo !== race.no) continue;
      const { pool, selectionKey } = snapshot;
      const single = pool === "WIN" || pool === "PLA";
      if (single ? !singles.has(selectionKey) : !validComboSnapshot(snapshot, runners)) continue;
      if (!(Number(snapshot.quote?.value?.value) > 1)
        || !window.MarketHeatEngine?.validateSnapshot(snapshot, { meetingId, raceNo: race.no, pool }).ok) continue;
      const key = `${pool}:${single ? selectionKey.slice(6) : selectionKey}`;
      if (!latest[key] || Date.parse(snapshot.asOf) > Date.parse(latest[key].asOf)) latest[key] = snapshot;
    }
    return latest;
  }
  function validateProspectiveArtifact(race, artifact, modelKey) {
    const raceArtifact = artifact?.races?.find((item) => item.raceId === rid(race));
    const active = race.entries.filter((entry) => entry.entryStatus !== "withdrawn");
    const expected = new Set(active.map((entry) => String(engine.fact(entry, "no"))));
    if (!artifact || artifact.meetingDate !== meetingDate || !raceArtifact) {
      return { status: "unavailable", reason: `missing_${modelKey}_artifact`, artifact: null, modelKey };
    }
    const probabilities = raceArtifact.probabilities || {};
    const actual = new Set(Object.keys(probabilities));
    if (actual.size !== expected.size || [...expected].some((no) => !actual.has(no))) {
      return { status: "unavailable", reason: `${modelKey}_starter_mismatch`, artifact, modelKey };
    }
    const winTotal = [...expected].reduce((sum, no) => sum + Number(probabilities[no]?.pWin || 0), 0);
    const placeTotal = [...expected].reduce((sum, no) => sum + Number(probabilities[no]?.pPlace || 0), 0);
    const pairTotal = Object.values(raceArtifact.quinellaPairs || {}).reduce((sum, p) => sum + Number(p || 0), 0);
    const placeSlots = Number(raceArtifact.placeSlots) || (active.length >= 7 ? 3 : active.length >= 4 ? 2 : 1);
    if (!Number.isFinite(winTotal) || Math.abs(winTotal - 1) > 1e-6
      || !Number.isFinite(placeTotal) || Math.abs(placeTotal - placeSlots) > 1e-6
      || !Number.isFinite(pairTotal) || Math.abs(pairTotal - 1) > 1e-6) {
      return { status: "unavailable", reason: `${modelKey}_probability_mismatch`, artifact, modelKey };
    }
    const nameByNo = new Map(active.map((entry) => [String(engine.fact(entry, "no")), engine.fact(entry, "name")]));
    const rankByNo = new Map(
      [...expected]
        .toSorted((a, b) => Number(probabilities[b]?.pWin || 0) - Number(probabilities[a]?.pWin || 0) || Number(a) - Number(b))
        .map((no, idx) => [no, idx + 1]),
    );
    const topPairs = Object.entries(raceArtifact.quinellaPairs || {})
      .map(([pairKey, probability]) => {
        const [a, b] = pairKey.split("-");
        return {
          pairKey,
          horses: [Number(a), Number(b)],
          names: [nameByNo.get(a) || `#${a}`, nameByNo.get(b) || `#${b}`],
          probability: Number(probability),
          fairOdds: Number(probability) > 1e-12 ? 1 / Number(probability) : null,
          method: "joint",
        };
      })
      .toSorted((a, b) => b.probability - a.probability || a.pairKey.localeCompare(b.pairKey));
    return {
      status: "validated",
      modelKey,
      artifact,
      raceArtifact,
      probabilities,
      rankByNo,
      quinellaPairs: raceArtifact.quinellaPairs || {},
      topPairs,
      placeSlots,
      gammas: artifact.plackettLuceGammas || [1, 0.85, 0.78],
      modelVersion: artifact.modelVersion,
      oosWinLogLoss: Number.isFinite(Number(artifact.oosWinLogLoss))
        ? Number(artifact.oosWinLogLoss)
        : (modelKey === "v8" ? (window.MODEL_BENCHMARK_V1?.activeChampion?.winLogLoss ?? 2.1461) : (window.MODEL_BENCHMARK_V1?.previousChampion?.winLogLoss ?? 2.1628)),
      trainingCutoff: artifact.trainingCutoff,
      featureSnapshotSha256: artifact.featureSnapshotSha256,
      probabilityLock: artifact.probabilityLock || null,
      calibrationStatus: "validated",
    };
  }
  function validateTop3Artifact(race, artifact) {
    const raceArtifact = artifact?.races?.find((item) => item.raceId === rid(race));
    const active = race.entries.filter((entry) => entry.entryStatus !== "withdrawn");
    const expected = new Set(active.map((entry) => String(engine.fact(entry, "no"))));
    if (!artifact || artifact.meetingDate !== meetingDate || !raceArtifact) {
      return { status: "unavailable", reason: "missing_v991_artifact", artifact: null, modelKey: "v991" };
    }
    const inclusion = raceArtifact.inclusion || {};
    const actual = new Set(Object.keys(inclusion));
    if (actual.size !== expected.size || [...expected].some((no) => !actual.has(no))) {
      return { status: "unavailable", reason: "v991_starter_mismatch", artifact, modelKey: "v991" };
    }
    const values = Object.entries(inclusion).map(([no, p]) => [no, Number(p)]);
    if (values.some(([, p]) => !Number.isFinite(p) || p < 0 || p > 1)) {
      return { status: "unavailable", reason: "v991_inclusion_mismatch", artifact, modelKey: "v991" };
    }
    const pick = (raceArtifact.pick || []).map(Number);
    if (pick.length !== 3 || new Set(pick).size !== 3 || pick.some((no) => !expected.has(String(no)))) {
      return { status: "unavailable", reason: "v991_pick_mismatch", artifact, modelKey: "v991" };
    }
    const inclusionByNo = Object.fromEntries(values);
    const pickOrder = (no) => {
      const index = pick.indexOf(Number(no));
      return index < 0 ? 3 : index;
    };
    const rankByNo = new Map(
      [...expected]
        .toSorted((a, b) => (inclusionByNo[b] - inclusionByNo[a]) || (pickOrder(a) - pickOrder(b)) || (Number(a) - Number(b)))
        .map((no, index) => [no, index + 1]),
    );
    return {
      status: "top3",
      modelKey: "v991",
      artifact,
      raceArtifact,
      modelVersion: artifact.modelVersion || "V9.9.1-joint-form96",
      modelShort: artifact.modelShort || "V9.9.1",
      inclusion: inclusionByNo,
      pick,
      pickSet: new Set(pick),
      rankByNo,
      setScore: Number(raceArtifact.setScore),
      validation: artifact.validation || {},
      trainingCutoff: artifact.trainingCutoff || "2026-12-13",
      calibrationStatus: "research_top3",
      probabilities: {},
      availableModels: ["v991"],
      modelLossByKey: {},
      oosWinLogLoss: null,
    };
  }
  function getActiveModelView(race) {
    const v8 = validateProspectiveArtifact(race, window.V8_PROSPECTIVE_REGISTRY?.[meetingDate], "v8");
    const v7 = validateProspectiveArtifact(race, window.V7_PROSPECTIVE_REGISTRY?.[meetingDate], "v7");
    const v991 = validateTop3Artifact(race, window.V991_PROSPECTIVE_REGISTRY?.[meetingDate]);
    const availableModels = [v8.status === "validated" ? "v8" : null, v7.status === "validated" ? "v7" : null].filter(Boolean);
    let chosen = null;
    if (state.modelChoice === "v7" && v7.status === "validated") chosen = v7;
    else if (state.modelChoice === "v8" && v8.status === "validated") chosen = v8;
    else if (v8.status === "validated") chosen = v8;
    else if (v7.status === "validated") chosen = v7;
    else if (v991.status === "top3") chosen = v991;
    else chosen = v7.artifact ? v7 : v8;
    return {
      ...chosen,
      probabilityLock: chosen?.probabilityLock || null,
      availableModels: chosen?.modelKey === "v991" ? v991.availableModels : availableModels,
      modelLossByKey: { v8: v8.oosWinLogLoss, v7: v7.oosWinLogLoss },
    };
  }
  function activeModelKellyView(race) {
    const model = getActiveModelView(race);
    if (model.status !== "validated") return null;
    return {
      modelVersion: model.modelVersion,
      calibrationStatus: "validated",
      probabilities: model.probabilities,
      placeSlots: model.placeSlots,
      quinellaProbabilities: {
        status: "validated",
        method: "joint",
        gamma2: model.gammas[1] ?? 0.85,
        pairs: model.quinellaPairs,
        topPairs: model.topPairs,
      },
      trainingCutoff: model.trainingCutoff,
      featureSnapshotSha256: model.featureSnapshotSha256,
    };
  }
  function v7ModelOptions(race, preloadedModel = null) {
    const model = preloadedModel || getActiveModelView(race);
    if (model.status !== "validated") return { model, options: [] };
    const quotes = latestMarketQuotes(race);
    const options = [];
    for (const entry of race.entries.filter((item) => item.entryStatus !== "withdrawn")) {
      const no = String(engine.fact(entry, "no"));
      const row = model.probabilities[no];
      const name = engine.fact(entry, "name");
      if (row && Number.isFinite(row.pWin)) {
        options.push({
          key: `${no}:WIN`, label: `${no}號 ${name} · WIN`, pool: "WIN",
          probability: row.pWin, decimalOdds: quotes[`WIN:${no}`]?.quote?.value?.value,
          calibrationStatus: "validated",
        });
      }
      if (row && Number.isFinite(row.pPlace)) {
        options.push({
          key: `${no}:PLA`, label: `${no}號 ${name} · PLA`, pool: "PLA",
          probability: row.pPlace, decimalOdds: quotes[`PLA:${no}`]?.quote?.value?.value,
          calibrationStatus: "validated",
        });
      }
    }
    for (const pair of model.topPairs) {
      options.push({
        key: pair.pairKey, label: `${pair.horses[0]} × ${pair.horses[1]} · QIN`, pool: "QIN",
        probability: pair.probability,
        decimalOdds: quotes[`QIN:combo-${pair.pairKey}`]?.quote?.value?.value,
        method: "joint", calibrationStatus: "validated",
      });
    }
    return { model, options };
  }
  function validComboSnapshot(snapshot, runners) {
    const definition = ADVICE_POOLS.find(([code]) => code === snapshot.pool);
    if (!definition || ["WIN", "PLA"].includes(snapshot.pool)) return false;
    const ordered = definition[3];
    const match = new RegExp(`^${ordered ? "ordered" : "combo"}-(\\d+(?:-\\d+){${definition[2] - 1}})$`).exec(snapshot.selectionKey || "");
    if (!match) return false;
    const numbers = match[1].split("-").map(Number);
    const unique = new Set(numbers);
    return unique.size === numbers.length && numbers.every((number) => runners.has(number))
      && (ordered || numbers.every((number, index) => index === 0 || numbers[index - 1] < number));
  }
  function marketQuoteSeries(race) {
    const snapshots = Array.isArray(marketContext().snapshots) ? marketContext().snapshots : [];
    const series = {};
    for (const pool of ["WIN", "PLA"]) {
      for (const entry of race.entries) {
        series[`${pool}:${entry.no}`] = snapshots
          .filter((snapshot) => snapshot.meetingId === meetingId && snapshot.raceNo === race.no
            && snapshot.pool === pool && snapshot.selectionKey === `horse-${entry.no}`
            && window.MarketHeatEngine?.validateSnapshot(snapshot, { meetingId, raceNo: race.no, pool }).ok)
          .sort((a, b) => Date.parse(a.asOf) - Date.parse(b.asOf));
      }
    }
    return series;
  }
  function renderMarkets() {
    const context = marketContext();
    const summaries = window.MarketHeatEngine?.summarize(context, { meetingId });
    const marketRows = (summaries || []).map((item) => `<tr><td>${esc(item.pool || "—")}</td><td>${esc(item.status)}</td><td>${item.heatScore == null ? "—" : scoreText(item.heatScore)}</td><td>${item.selectionSharePct == null ? "—" : `${scoreText(item.selectionSharePct)}%`}</td><td>${item.quoteChangePct == null ? "—" : `${scoreText(item.quoteChangePct)}%`}</td><td>${esc(item.methodologyNote || "—")}</td></tr>`).join("");
    const quoteRows = data.races.map((race) => {
      const latest = latestMarketQuotes(race);
      return race.entries.map((entry) => {
        const win = latest[`WIN:${entry.no}`];
        const place = latest[`PLA:${entry.no}`];
        if (!win && !place) return "";
        const quoteText = (snapshot) => snapshot?.quote?.value?.value == null ? "未提供" : Number(snapshot.quote.value.value).toFixed(2);
        const statusText = (snapshot) => snapshot?.quote?.value?.status === "estimated" ? "手動貼上" : (snapshot ? "已匯入" : "未提供");
        return `<tr><td>第 ${race.no} 場</td><td>${entry.no} ${esc(entry.name)}</td><td>${quoteText(win)}</td><td>${quoteText(place)}</td><td>${esc(win?.asOf || place?.asOf || "—")}</td><td>${esc(statusText(win || place))}</td><td>${[win, place].filter(Boolean).length}</td></tr>`;
      }).join("");
    }).join("");
    const contextJob = state.contextSync.job;
    const contextAction = !serviceEligible
      ? `<button class="ghost-btn" data-action="sync-context" disabled>此賽日未提供同步</button>`
      : localServiceMode()
      ? `<button class="primary-btn" data-action="sync-context" ${contextJob?.status === "running" ? "disabled" : ""}>${contextJob?.status === "running" ? "正在更新…" : "更新市場及天氣"}</button>`
      : `<button class="ghost-btn" data-action="sync-context">啟動本機服務後更新</button>`;
    const contextProgress = contextJob?.status === "running"
      ? `<div class="sync-progress" role="status">已處理 ${contextJob.completed || 0}／${contextJob.total || 10} 個來源項目${contextJob.currentRace ? ` · 市場第 ${contextJob.currentRace} 場` : ""}</div>`
      : "";
    const watchStatus = state.autoWatch.status;
    const watchRunning = Boolean(watchStatus?.running);
    const watchCadenceText = watchStatus?.nextIntervalSec
      ? (watchStatus.nextIntervalSec <= 60 ? `臨場 ${watchStatus.nextIntervalSec} 秒/輪` : watchStatus.nextIntervalSec <= 240 ? `賽前 ${Math.round(watchStatus.nextIntervalSec / 60)} 分鐘/輪` : `早盤 ${Math.round(watchStatus.nextIntervalSec / 60)} 分鐘/輪`)
      : "動態頻率（臨場 45 秒 · 賽前 3 分鐘 · 早盤 10 分鐘）";
    const autoWatchPanel = !importEligible ? "" : `<section class="panel auto-watch-panel" aria-label="自動追盤與天氣實時監測">
      <div class="panel-head">
        <div>
          <div class="eyebrow">AUTO LIVE WATCH</div>
          <h3>自動追盤與天氣實時監測（WIN + PLA${state.autoWatch.includeQin ? " + QIN" : ""}）</h3>
          <p class="panel-note">賽前動態調整抓取頻率並於畫面零重整熱更新；無變動輪次自動節流寫入，降雨升級或暴雨警報時主動提示。</p>
        </div>
        <button class="${watchRunning ? "ghost-btn" : "primary-btn"}" data-action="toggle-auto-watch" data-auto-watch-pill ${state.autoWatch.busy ? "disabled" : ""}>${localImportMode() ? (watchRunning ? "⏹ 停止自動追盤" : "🔄 啟動自動追盤") : "啟動本機服務後啟用"}</button>
      </div>
      <div class="auto-watch-grid">
        <div><span>狀態</span><strong>${watchRunning ? `🟢 執行中（第 ${watchStatus?.cycle ?? 0} 輪）` : watchStatus?.state === "finished" ? "✅ 今日賽事已完結" : "⏸ 待機中"}</strong></div>
        <div><span>抓取頻率</span><strong>${esc(watchCadenceText)}</strong></div>
        <div><span>累計新增報價</span><strong>${watchStatus?.newQuotesImported ?? 0} 筆（總快照 ${watchStatus?.totalMarketSnapshots ?? (context.snapshots?.length || 0)}）</strong></div>
        <div><span>上次檢查</span><strong>${esc(watchStatus?.lastRunAt ? new Date(watchStatus.lastRunAt).toLocaleTimeString("zh-HK", { hour12: false }) : "尚未啟動")}</strong></div>
      </div>
      ${watchStatus?.weatherAlertMessage ? `<div class="notice" role="status">${esc(watchStatus.weatherAlertMessage)}</div>` : ""}
      ${state.autoWatch.error ? `<div class="form-error" role="alert">${esc(state.autoWatch.error)}</div>` : ""}
      <div class="auto-watch-options">
        <label class="toggle-chip"><input id="auto-watch-qin" type="checkbox" ${state.autoWatch.includeQin ? "checked" : ""}> 同時追蹤連贏 QIN（78 組合）</label>
        <label class="toggle-chip"><input id="auto-watch-pages" type="checkbox" ${state.autoWatch.pushPages ? "checked" : ""}> 變動後節流同步 GitHub Pages（至少間隔 3 分鐘）</label>
        <label class="advice-ctrl">場地 Going（可選）<input id="auto-watch-going" class="select" type="text" placeholder="好地／好至黏地" value="${esc(state.autoWatch.going)}" style="width:130px"></label>
      </div>
      <p class="footnote">背景無人值守排程（macOS launchd）：<code>node scripts/race-watch-launchd.cjs --install${state.autoWatch.pushPages ? " --push-pages" : ""}</code></p>
    </section>`;
    const importPanel = !importEligible ? `<div class="blocked">${pdfOnlyMessage}</div>` : `${autoWatchPanel}<section class="panel"><div class="panel-head"><div><h3>快速貼上／批次錄入賠率</h3><p class="panel-note">從公開網頁複製賠率後貼上（每行「馬號 賠率」，例如 <code>1 4.5</code>）。本機服務模式會自動累積時間線；離線模式可匯出標準 CSV。</p></div><div><button class="primary-btn" data-action="quick-import-odds" ${state.contextSync.importing ? "disabled" : ""}>${localImportMode() ? "寫入並累積快照" : "轉成標準 CSV 下載"}</button></div></div>
      <div class="form-columns"><label class="form-field">場次<select id="quick-odds-race" class="select">${data.races.map((r) => `<option value="${r.no}">第 ${r.no} 場 · ${esc(r.time)} · ${r.distance}m</option>`).join("")}</select></label><label class="form-field">彩池<select id="quick-odds-pool" class="select"><option value="WIN">獨贏 WIN</option><option value="PLA">位置 PLA</option></select></label></div>
      <label class="form-field">賠率內容（每行一匹：馬號 賠率）<textarea id="quick-odds-text" class="select" rows="5" placeholder="1 4.5&#10;2 12&#10;3 3.2"></textarea></label></section>
      <section class="panel"><div class="panel-head"><div><h3>匯入本地研究快照（CSV／JSON）</h3><p class="panel-note">支援 CSV／JSON；不會上傳。匯入資料會保留 SHA-256、來源列及時間狀態。</p></div><button class="primary-btn" data-action="import-context" ${state.contextSync.importing ? "disabled" : ""}>${state.contextSync.importing ? "正在匯入…" : "匯入至本機 context"}</button></div>
      <div class="form-columns"><label class="form-field">市場快照（可選）<input id="market-import-file" type="file" accept=".csv,.json,application/json,text/csv"></label><label class="form-field">天氣／官方 going（可選）<input id="weather-import-file" type="file" accept=".csv,.json,application/json,text/csv"></label></div>
      <p class="footnote">市場必須提供同一 scope 的多個時間快照，才會計算變化；天氣必須符合 capturedAt ≤ asOf &lt; eventAt。範本位於 data/import-templates/。</p></section>`;
    const weather = weatherContext();
    const weatherStatus = weather.status || "unavailable";
    const historical = state.historicalWeather.data;
    const historicalJob = state.historicalWeather.job;
    const historicalAction = !serviceEligible
      ? `<button class="ghost-btn" data-action="sync-historical-weather" disabled>此賽日未提供同步</button>`
      : localServiceMode()
      ? `<button class="ghost-btn" data-action="sync-historical-weather" ${historicalJob?.status === "running" ? "disabled" : ""}>${historicalJob?.status === "running" ? "正在更新歷史天氣…" : "同步歷史天氣資料"}</button>`
      : `<button class="ghost-btn" data-action="sync-historical-weather">啟動本機服務後更新</button>`;
    const historicalSummary = historical
      ? `<div class="explain"><strong>歷史天氣觀測</strong><br>日期：${esc(historical.date)} · 狀態：${esc(historical.status)} · ${esc(historical.rankingExclusionReason || "")}<br>${Object.values(historical.stations || []).map((station) => `${esc(station.station)}：${Object.entries(station.fields || {}).map(([key, value]) => `${esc(key)}=${esc(value.value == null ? "—" : value.value)}`).join(" · ")}`).join("<br>")}</div>`
      : `<p class="panel-note">${serviceEligible ? "尚未同步歷史天氣 CSV；資料會保存為覆盤觀測，不直接修改排名。" : importEligible ? "歷史天氣自動同步目前僅限 2026-10-07；本賽日可使用上方天氣／官方 going CSV／JSON 手動匯入。" : pdfOnlyMessage}</p>`;
    return `${heading("SOURCES & MARKET", "先知道資料來自哪裏", "全部只讀 · 無登入 · 無自動抓取 · 無雲端同步")}
      <section class="source-grid">${[
        ["官方馬簿 PDF", "文字層已核對", `${data.races.length} 場、${entryCount} 匹正選馬；逐欄頁碼及原值可追溯。近績已按實際日期轉為新至舊。`, "本機檔案"],
        ["馬會公開市場頁", serviceEligible ? (context.status === "available" ? "已取得公開快照" : "需按鈕讀取") : importEligible ? (context.status === "manual_only" ? "已匯入本地賠率" : "支援手動匯入") : "未提供", serviceEligible ? `只限固定 ${meetingDate}／${venue} R1–R${data.races.length} 公開頁；不使用 GraphQL、登入、Cookie 或投注功能。頁面外殼或缺少歷史時間線時會保持 unavailable。` : importEligible ? importOnlyMessage : pdfOnlyMessage, serviceEligible ? "loopback only" : importEligible ? "manual import" : "PDF only"],
        ["天文台 current weather", serviceEligible ? (weatherStatus === "available" ? "已取得 current snapshot" : "歷史賽日不可回填") : importEligible ? (weatherStatus === "manual_only" ? "已匯入天氣快照" : "支援手動匯入") : "未提供", serviceEligible ? `只讀 HKO rhrread；跑馬地／沙田分開保存。current 讀數不會冒充 ${meetingDate} 賽日天氣。` : importEligible ? importOnlyMessage : pdfOnlyMessage, serviceEligible ? "loopback only" : importEligible ? "manual import" : "PDF only"],
        ["iHorse 公開頁", "研究參考", "公開功能包括 IH 指數、賠率走勢、場地統計及過關試算；未複製私有模型或資料。/api/、/advapi/ 和登入頁封鎖。", "無第三方指標快照"],
      ].map(([title, status, text, tag]) => `<article class="panel source-card"><span class="tag">${esc(tag)}</span><h3>${esc(title)}</h3><strong>${esc(status)}</strong><p>${esc(text)}</p></article>`).join("")}</section>
      <section class="panel market-empty"><div class="panel-head"><div><div class="eyebrow">MARKET FUNDS HEAT PROXY</div><h3>市場資金熱度代理</h3></div>${contextAction}</div><p>彩池總額、可觀察份額及賠率變化只能作公開市場熱度代理，不能證明有單一大額投注或知道投注者身份。來源狀態：<span class="data-chip warn">${esc(context.status || "unavailable")}</span></p>
      <div class="blocked">${serviceEligible ? "合法賠率來源只有固定公開投注頁。頁面若只返回 SPA 空殼，就保持 unavailable，不會改用 App 私人接口。已核對的賠率可使用下方 CSV／JSON 手動匯入。" : importEligible ? "合法賠率來源為公開投注頁；由於馬會公開頁為 SPA 空殼，請直接於下方「快速貼上／批次錄入賠率」或匯入 CSV／JSON，即可建立本機多時間點賠率走勢。" : pdfOnlyMessage}</div>
      <div class="blocked">直播串流不在合法資料範圍：App 只接收由呼叫方傳入的 videoUrl，本項目不會抓取、轉載或播放直播。</div>
      ${contextProgress}${state.contextSync.error ? `<div class="form-error" role="alert">${esc(state.contextSync.error)}</div>` : ""}
      <div class="table-wrap"><table><thead><tr><th>場次</th><th>馬匹</th><th>最新獨贏</th><th>最新位置</th><th>截止時間</th><th>狀態</th><th>本次顯示快照</th></tr></thead><tbody>${quoteRows || '<tr><td colspan="7">目前沒有已匯入賠率；不會把缺失轉成 0。</td></tr>'}</tbody></table></div>
      <div class="table-wrap"><table><thead><tr><th>彩池</th><th>狀態</th><th>代理分數</th><th>可觀察份額</th><th>賠率變化</th><th>限制</th></tr></thead><tbody>${marketRows || '<tr><td colspan="6">目前沒有獲批准的市場快照；不會把缺失轉成 0，也不會計算 EV／ROI。</td></tr>'}</tbody></table></div></section>
      ${importPanel}<section class="panel"><div class="panel-head"><div><h3>歷史天氣資料</h3><p class="panel-note">HKO 日雨量、日平均氣溫、風速及相對濕度；整日統計只作歷史觀測。</p></div>${historicalAction}</div>${historicalJob?.status === "running" ? `<div class="sync-progress">已處理 ${historicalJob.completed || 0}／${historicalJob.total || 5} 個歷史資料源</div>` : ""}${state.historicalWeather.error ? `<div class="form-error">${esc(state.historicalWeather.error)}</div>` : ""}${historicalSummary}</section><div class="explain"><strong>來源版本</strong><br>資料截點 ${esc(data.source.capturedAt)}<br>PDF SHA-256：<code class="hash">${esc(data.source.sha256)}</code><br>市場時間線：${esc(context.timelineStatus || "unavailable")}；未有多個實際時間快照時不補造開盤至臨場變化。<br>天氣狀態：${esc(weatherStatus)}；current weather 不會改寫歷史賽前 ranking-v1。</div>`;
  }
  function toTicketMarketSnapshots(plan) {
    // Strictly preserves TicketEngine's price-quote-v1 & ["official", "manual_verified"] gate.
    const rawSnaps = Array.isArray(marketContext().snapshots) ? marketContext().snapshots : [];
    const raceNos = plan.legs.map((l) => l.raceNo);
    const matched = rawSnaps.filter((s) => s.meetingId === meetingId && s.pool === plan.poolCode && raceNos.includes(s.raceNo));
    if (!matched.length) return [];
    const latestAsOf = matched.reduce((acc, s) => (Date.parse(s.asOf || "") > Date.parse(acc || "") ? s.asOf : acc), "");
    const byKey = {};
    for (const s of matched) {
      const q = s.quote?.value?.value;
      const qStatus = s.quote?.value?.status || "estimated";
      if (!Number.isFinite(q) || q < 1) continue;
      const pq = s.quote?.priceQuote;
      // Preserve real verification status ("estimated" stays "estimated" and is safely rejected by simulate())
      byKey[s.selectionKey] = {
        version: "price-quote-v1",
        currency: "HKD",
        includesStake: true,
        semantics: "dividend_per_base_stake",
        baseStakeCents: Number.isSafeInteger(pq?.baseStakeCents) ? pq.baseStakeCents : 1000,
        dividendCents: Number.isSafeInteger(pq?.dividendCents) ? pq.dividendCents : Math.round(q * 1000),
        value: { value: q, status: qStatus },
      };
    }
    return [{
      id: `adapted-${meetingId}-${plan.poolCode}-${raceNos.join("-")}`,
      status: "open",
      asOf: latestAsOf || new Date().toISOString(),
      scope: { meetingId, raceNos, poolCode: plan.poolCode },
      quotes: byKey,
    }];
  }

  function renderTickets() {
    const ticket = window.TicketEngine;
    if (!ticket) return invalid("本機彩池引擎未載入。");
    const def = ticket.getPoolDefinition(state.pool);
    const draftValue = (name, fallback) => esc(state.ticketValues[name] ?? fallback);
    const poolNames = { WIN: "獨贏", PLA: "位置", QIN: "連贏", QPL: "位置 Q", FCT: "二重彩", TCE: "三重彩", TRI: "單 T", FF: "四連環", QTT: "四重彩", DBL: "孖寶", TBL: "三寶", DT: "孖 T", TT: "三 T", SixUP: "六環彩" };
    const plan = state.plan;
    let simNotice = "資料不足：沒有市場快照及校準機率。此清單只作組合／預算試算，不是可提交或可匯出的投注方案；EV 與回報未知。";
    if (plan && typeof ticket.simulate === "function") {
      try {
        const sim = ticket.simulate(plan, { marketSnapshots: toTicketMarketSnapshots(plan), probabilities: {} });
        if (sim?.status === "simulated") {
          simNotice = `研究模擬狀態：${sim.status} · 模擬預期毛回報 ${money(sim.expectedGrossReturnCents)}（僅供離線研究，不構成下注建議）。`;
        } else {
          simNotice = `模擬閘門狀態：${sim?.status || "insufficient_data"}（${sim?.reason || "需 official / manual_verified 報價與已校準聯合機率，未繞過安全閘門"}）。此清單只作組合／預算試算。`;
        }
      } catch {
        simNotice = "模擬閘門未開啟：需經核實之 price-quote-v1 市場報價與已校準機率，此清單僅作組合／預算試算。";
      }
    }
    const preview = plan ? `<section class="panel ticket-preview" aria-label="注項試算結果"><div class="panel-head"><div><h3>${plan.expandedLineCount} 個原子選項</h3><p class="panel-note">每行 ${money(plan.lines[0].stakeCents)} · 純研究組合</p></div><strong>${money(plan.totalStakeCents)}</strong></div>
      <div class="notice">${esc(simNotice)}</div>
      <div class="table-wrap"><table><thead><tr><th>行</th><th>選項${def.orderWithinLeg === "ordered" ? "（名次有序）" : "（無序）"}</th><th>金額</th><th>識別碼（SHA-256）</th></tr></thead><tbody>${plan.lines.slice(0, 100).map((line, i) => `<tr><td>${i + 1}</td><td>${line.selection.legs.map((leg) => `R${leg.raceNo}: ${leg.slots.map((slot) => slot.horseNo).join(def.orderWithinLeg === "ordered" ? " → " : " + ")}`).join(" / ")}</td><td>${money(line.stakeCents)}</td><td><code title="${esc(line.selectionKey)}">${esc(line.selectionKey.slice(0, 19))}…</code></td></tr>`).join("")}</tbody></table></div>
      <p class="footnote panel-padding">${plan.lines.length > 100 ? "畫面只顯示首 100 行；總數及總額涵蓋全部選項。" : "每行有獨立選項識別碼，可供未來正式派彩回查。"} 不包含官方最小投注單位或跨場開售安排的認證。</p></section>` : "";
    return `${heading("PAPER TICKETS", "只在本機，試算組合", "只生成研究草稿；不登入、不提交真實投注。")}
      <div class="ticket-layout"><section class="panel"><div class="analysis-body"><form id="ticket-form">
      <label class="form-field">彩池<select class="select" id="ticket-pool" name="pool">${ticket.registry.map((p) => `<option value="${p.canonicalCode}" ${p.canonicalCode === state.pool ? "selected" : ""} ${p.supportStatus !== "supported" ? "disabled" : ""}>${poolNames[p.canonicalCode]} ${p.canonicalCode}${p.supportStatus !== "supported" ? " · 需人工確認" : ""}</option>`).join("")}</select></label>
      <p class="panel-note">${def.raceLegCount} 腿 · 每腿 ${def.selectionSlotsPerLeg.join("／")} 匹 · ${def.orderWithinLeg === "ordered" ? "名次有序；所有排列" : "無序組合"}。膽馬必須入選，但不固定名次。</p>
      ${def.selectionSlotsPerLeg.map((slots, i) => `<fieldset class="ticket-leg"><legend>第 ${i + 1} 腿 · 選 ${slots} 匹</legend>
        <label class="form-field">場次<select name="race-${i}" class="select">${data.races.map((r) => `<option value="${r.no}" ${r.no === Number(state.ticketValues[`race-${i}`] ?? i + 1) ? "selected" : ""}>第 ${r.no} 場 · ${r.distance}m</option>`).join("")}</select></label>
        <label class="form-field">選馬／拖腳馬號（逗號分隔）<input name="horses-${i}" class="select" value="${draftValue(`horses-${i}`, slots === 4 ? "1,2,3,4" : "1,2,3")}" inputmode="numeric" autocomplete="off" required></label>
        ${slots > 1 ? `<label class="form-field">膽馬（可留空；拖腳欄位不要再填膽馬）<input name="bankers-${i}" class="select" value="${draftValue(`bankers-${i}`, "")}" placeholder="例如：2" inputmode="numeric" autocomplete="off"></label>` : ""}
      </fieldset>`).join("")}
      <div class="form-columns"><label class="form-field">每單位研究注額（HK$）<input name="stake" class="select" type="number" value="${draftValue("stake", "10")}" min=".01" max="1000000" step=".01" required></label><label class="form-field">每行單位數<input name="units" class="select" type="number" value="${draftValue("units", "1")}" min="1" max="1000" step="1" required></label><label class="form-field">預算硬上限（HK$）<input name="budget" class="select" type="number" value="${draftValue("budget", "1000")}" min=".01" max="1000000" step=".01" required></label></div>
      <button class="primary-btn" type="submit" ${state.ticketBusy ? "disabled" : ""}>${state.ticketBusy ? "正在計算…" : "試算組合與總額"}</button><p id="ticket-error" class="form-error" role="alert">${esc(state.ticketError || "")}</p>
      </form><div class="blocked">跨場次腿序由你指定，只作數學試算，不宣稱是馬會正式開售安排。系統最多展開 10,000 行，超出預算或重複馬號即拒絕。</div></div></section>
      <aside><div class="explain"><strong>四連環與四重彩有甚麼分別？</strong><br>四匹指定馬：四連環 FF 只有 1 個無序組合；四重彩 QTT 有 24 個有序排列。總額也會跟隨選項數量改變。</div><div class="explain">工作台會按同場研究分數分配 HK$100 參考注額；此處仍按你輸入的彩池預算試算。</div></aside></div>${preview}`;
  }
  function postraceStatusLabel(status) {
    return ({
      complete: "全部更新完成", partial: "部分更新", failed: "更新失敗",
      running: "正在更新", idle: "尚未更新", updated: "已更新",
      failed_race: "本場失敗", not_attempted: "未嘗試", retained: "沿用舊快照",
    })[status] || status || "未知";
  }
  function postraceStatusClass(status) {
    return ["complete", "updated"].includes(status) ? "" : "warn";
  }
  function resultHorseName(race, horseNo) {
    return race?.entries.find((entry) => Number(entry.no) === Number(horseNo))?.name || `馬號 ${horseNo}`;
  }
  function reviewRaceMetrics(race, record) {
    const result = record?.resultSnapshot;
    if (!result || !window.ReviewEngine) return null;
    const analysis = analyze(race);
    const activeModel = getActiveModelView(race);
    const predictions = analysis.allResults
      .filter((item) => Number.isInteger(item.rank))
      .map((item) => ({ horseNo: item.entry.no, relativeRank: item.rank, withdrawn: false }));
    const top = window.ReviewEngine.metric("top_k_hit", [{ predictions, result }]);
    const spearman = window.ReviewEngine.metric("spearman_rank", [{ predictions, result }]);
    let modelEval = null;
    if (activeModel.status === "validated") {
      const mPreds = race.entries
        .filter((e) => e.entryStatus !== "withdrawn")
        .map((e) => {
          const no = engine.fact(e, "no");
          const p = activeModel.probabilities?.[String(no)]?.pWin;
          const r = activeModel.rankByNo?.get(String(no));
          const validP = Number.isFinite(p);
          return {
            horseNo: no,
            relativeRank: Number.isInteger(r) ? r : 99,
            pWin: validP ? p : null,
            probability: validP ? p : null,
            calibrationStatus: validP ? "validated" : "uncalibrated",
            withdrawn: false,
          };
        });
      const mTop1 = window.ReviewEngine.metric("top_k_hit", [{ predictions: mPreds, result }], { k: 1 });
      const mTop3 = window.ReviewEngine.metric("top_k_hit", [{ predictions: mPreds, result }], { k: 3 });
      const mLogLoss = window.ReviewEngine.metric("log_loss_multiclass", [{ predictions: mPreds, result }]);
      const mBrier = window.ReviewEngine.metric("brier_multiclass", [{ predictions: mPreds, result }]);
      const sortedPreds = [...mPreds].sort((a, b) => a.relativeRank - b.relativeRank);
      const topHorseNo = sortedPreds[0]?.horseNo;
      const topProb = sortedPreds[0]?.pWin;
      const quotes = marketQuoteSeries(race);
      const latestWinQuote = topHorseNo != null ? (quotes[`WIN:${topHorseNo}`] || []).at(-1) : null;
      const winSettlement = topHorseNo != null && window.ReviewEngine.evaluateTopPickSettlement
        ? window.ReviewEngine.evaluateTopPickSettlement({ pool: "WIN", horseNo: topHorseNo, stakeCents: 10000, dividendRows: record?.dividendRows || [], result })
        : { status: "unavailable", reason: "missing_settlement_engine" };
      const plaSettlement = topHorseNo != null && window.ReviewEngine.evaluateTopPickSettlement
        ? window.ReviewEngine.evaluateTopPickSettlement({ pool: "PLA", horseNo: topHorseNo, stakeCents: 10000, dividendRows: record?.dividendRows || [], result })
        : { status: "unavailable", reason: "missing_settlement_engine" };
      const winEv = topHorseNo != null && window.ReviewEngine.evaluateTopPickEv
        ? window.ReviewEngine.evaluateTopPickEv({ horseNo: topHorseNo, prob: topProb, quoteSnapshot: latestWinQuote, stakeCents: 10000 })
        : { status: "unavailable", reason: "missing_ev_engine" };
      modelEval = {
        label: modelShortLabel(activeModel),
        probabilityLock: activeModel.probabilityLock || null,
        topHorseNo,
        top1: mTop1,
        top3: mTop3,
        logLoss: mLogLoss,
        brier: mBrier,
        winSettlement,
        plaSettlement,
        winEv,
      };
    }
    return { top, spearman, modelEval, modelStatus: activeModel.status };
  }
  function summarizeMeetingReview(records) {
    const out = {
      raceCount: data.races.length,
      finalRaces: 0,
      top3Count: 0, top3Hits: 0,
      spearmanVals: [],
      modelLabel: activeChampionShort(),
      hasValidatedModel: false,
      hasTop3OnlyModel: false,
      lockInfo: null,
      modelTop1Count: 0, modelTop1Hits: 0,
      modelTop3Count: 0, modelTop3Hits: 0,
      logLossVals: [],
      brierVals: [],
      winStakeCents: 0, winReturnCents: 0, winSettledCount: 0,
      plaStakeCents: 0, plaReturnCents: 0, plaSettledCount: 0,
      evStakeCents: 0, evCents: 0, evCount: 0,
      blockReasons: new Set(),
    };
    for (const race of data.races) {
      const rec = records.get(race.no);
      const activeModel = getActiveModelView(race);
      if (activeModel.status === "top3") out.hasTop3OnlyModel = true;
      if (!rec?.resultSnapshot) continue;
      if (["final", "dead_heat"].includes(rec.resultSnapshot.status)) out.finalRaces += 1;
      const m = reviewRaceMetrics(race, rec);
      if (!m) continue;
      if (m.top?.denominator) {
        out.top3Count += m.top.denominator;
        out.top3Hits += m.top.value ? 1 : 0;
      }
      if (Number.isFinite(m.spearman?.value)) out.spearmanVals.push(m.spearman.value);
      const ev = m.modelEval;
      if (!ev) continue;
      out.hasValidatedModel = true;
      out.modelLabel = ev.label || out.modelLabel;
      if (ev.probabilityLock && !out.lockInfo) out.lockInfo = ev.probabilityLock;
      if (ev.top1?.denominator) { out.modelTop1Count += ev.top1.denominator; out.modelTop1Hits += ev.top1.value ? 1 : 0; }
      if (ev.top3?.denominator) { out.modelTop3Count += ev.top3.denominator; out.modelTop3Hits += ev.top3.value ? 1 : 0; }
      if (Number.isFinite(ev.logLoss?.value)) out.logLossVals.push(ev.logLoss.value);
      else if (ev.logLoss?.exclusionReasons?.length) ev.logLoss.exclusionReasons.forEach((r) => out.blockReasons.add(r));
      if (Number.isFinite(ev.brier?.value)) out.brierVals.push(ev.brier.value);
      if (ev.winSettlement?.status === "won" || ev.winSettlement?.status === "lost") {
        out.winSettledCount += 1;
        out.winStakeCents += ev.winSettlement.stakeCents;
        out.winReturnCents += ev.winSettlement.grossReturnCents;
      } else if (ev.winSettlement?.reason) {
        out.blockReasons.add(ev.winSettlement.reason);
      }
      if (ev.plaSettlement?.status === "won" || ev.plaSettlement?.status === "lost") {
        out.plaSettledCount += 1;
        out.plaStakeCents += ev.plaSettlement.stakeCents;
        out.plaReturnCents += ev.plaSettlement.grossReturnCents;
      }
      if (ev.winEv?.status === "available") {
        out.evCount += 1;
        out.evStakeCents += ev.winEv.stakeCents;
        out.evCents += ev.winEv.expectedEvCents;
      } else if (ev.winEv?.reason) {
        out.blockReasons.add(ev.winEv.reason);
      }
    }
    return out;
  }
  function renderRacePostrace(race, record, statusRow) {
    const result = record?.resultSnapshot;
    const metrics = record ? reviewRaceMetrics(race, record) : null;
    const placings = (result?.placings || []).toSorted((a, b) => a.position - b.position);
    const specialDict = window.APK_DOMAIN_CATALOG?.specialRaceEvents || {};
    const rows = placings.length
      ? placings.slice(0, 4).map((placing) => `<span class="result-place"><b>${esc(placing.position)}</b>${esc(resultHorseName(race, placing.horseNo))} <small>(${esc(placing.horseNo)})</small></span>`).join("")
      : '<span class="panel-note">尚未有可顯示名次。</span>';
    const specialRunners = (record?.runners || []).filter((r) => r.specialCode);
    const specialHtml = specialRunners.length
      ? `<p class="panel-note">特別事件：${specialRunners.map((r) => `${r.horseNo}號 ${esc(r.specialCode)}${specialDict[r.specialCode] ? `（${esc(specialDict[r.specialCode])}）` : ""}`).join(" · ")}</p>`
      : "";
    const dividendRows = record?.dividendRows || [];
    const dividends = dividendRows.filter((row) => row.status !== "unavailable");
    const payoutRows = dividends.length
      ? dividends.map((row) => {
        const detailsOnly = row.status === "details_only" || row.rawDividend === "詳情";
        const amount = detailsOnly ? "官方僅列詳情，未列金額"
          : row.status === "reported_unit" || !Number.isSafeInteger(row.dividendCents)
            ? row.rawDividend || "未可用"
            : `${money(row.dividendCents)}${row.settlementReady ? "（HK$10已核實）" : ""}`;
        return `<tr><td>${esc(row.poolLabel || row.pool || "未識別")}</td><td>${esc(row.combination || "—")}</td><td>${esc(amount)}</td></tr>`;
      }).join("")
      : `<tr><td colspan="3">${dividendRows.length ? "原始派彩列未能正規化為可結算快照；請查看來源及警告。" : "尚未有官方派彩資料。"}</td></tr>`;
    const evObj = metrics?.modelEval;
    const winNetText = evObj?.winSettlement?.status === "won" || evObj?.winSettlement?.status === "lost"
      ? ` · 平注WIN ${evObj.winSettlement.netProfitCents >= 0 ? "+" : ""}${(evObj.winSettlement.netProfitCents / 100).toFixed(1)}`
      : "";
    const winEvText = evObj?.winEv?.status === "available"
      ? ` · EV ${(evObj.winEv.expectedEvPct * 100 >= 0 ? "+" : "")}${(evObj.winEv.expectedEvPct * 100).toFixed(1)}%`
      : "";
    const modelMetricSpan = evObj
      ? `<span>${esc(evObj.label)} 首選：${evObj.top1.denominator ? (evObj.top1.value ? "命中" : "未中") : "—"} · 前三：${evObj.top3.denominator ? (evObj.top3.value ? "命中" : "未中") : "—"}${Number.isFinite(evObj.logLoss?.value) ? ` · LL ${evObj.logLoss.value.toFixed(3)}` : ""}${Number.isFinite(evObj.brier?.value) ? ` · Brier ${evObj.brier.value.toFixed(3)}` : ""}${esc(winNetText)}${esc(winEvText)}</span>`
      : "";
    const metricText = metrics
      ? `<div class="review-metrics">${modelMetricSpan}<span>結構分(v1)前三：${metrics.top.denominator ? (metrics.top.value ? "命中" : "未命中") : "不適用"}</span><span>Spearman：${Number.isFinite(metrics.spearman.value) ? metrics.spearman.value.toFixed(3) : "不適用"}</span></div>`
      : "";
    const errorText = statusRow?.error ? `<p class="form-error">${esc(statusRow.error.message || statusRow.error)}</p>` : "";
    // Older saved snapshots recorded the official "details" label as a parse warning.
    const warnings = (record?.warnings || []).filter((warning) => warning !== "未能解析派彩金額：詳情");
    return `<article class="panel review-race">
      <div class="panel-head"><div><h3>第 ${race.no} 場 · ${esc(race.name)}</h3><p class="panel-note">${esc(race.time)} · ${esc(race.className)}</p></div><span class="data-chip ${postraceStatusClass(statusRow?.status)}">${esc(postraceStatusLabel(statusRow?.status || (record ? "updated" : "idle")))}</span></div>
      <div class="analysis-body"><div class="result-order">${rows}</div>${specialHtml}${metricText}${errorText}
      <details class="payout-details"><summary>官方派彩列（${dividends.length || dividendRows.length}）</summary><div class="table-wrap"><table><thead><tr><th>彩池</th><th>組合</th><th>官方金額</th></tr></thead><tbody>${payoutRows}</tbody></table></div></details>
      ${warnings.length ? `<div class="blocked">${warnings.map(esc).join("<br>")}</div>` : ""}</div>
    </article>`;
  }
  function renderReviewStatusPanel(records) {
    const s = summarizeMeetingReview(records);
    const mean = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    const avgLl = mean(s.logLossVals);
    const avgBrier = mean(s.brierVals);
    const avgSpear = mean(s.spearmanVals);
    const winRoiPct = s.winStakeCents > 0 ? ((s.winReturnCents - s.winStakeCents) / s.winStakeCents) * 100 : null;
    const plaRoiPct = s.plaStakeCents > 0 ? ((s.plaReturnCents - s.plaStakeCents) / s.plaStakeCents) * 100 : null;
    const evPct = s.evStakeCents > 0 ? (s.evCents / s.evStakeCents) * 100 : null;
    const lockNote = s.lockInfo
      ? (s.lockInfo.lockedBeforePost ? `賽前已鎖定（${s.lockInfo.lockedAt}）` : `事後嚴格截止重算（${s.lockInfo.lockBasis}）`)
      : (s.hasTop3OnlyModel ? "V9.9.1 三駒研究視圖（無全場校準 pWin）" : "未見賽前機率鎖");
    const reasonText = {
      missing_verified_market_quote: "部分或全部場次缺少 official / manual_verified 開跑前市場賠率快照",
      unverified_dividend_unit: "派彩列尚未通過 HK$10 標準單位或未具 settlementReady",
      dead_heat_unsplit: "含平頭馬場次不自動拆分派彩",
      withdrawal_field_mismatch: "開跑前後出賽馬名單不一致（拒絕強制重整）",
      missing_or_non_final_result: "賽事結果尚未定案",
    };
    const activeBlocks = [...s.blockReasons].map((k) => reasonText[k] || k);
    const apkCat = window.APK_DOMAIN_CATALOG?.sourceApk;
    const apkSummary = apkCat
      ? `HKJC App Build22009（${apkCat.versionName}，HBC v${apkCat.hbcVersion}）已離線接入靜態領域字典（${Object.keys(window.APK_DOMAIN_CATALOG.gearCodes || {}).length} 種配備／${Object.keys(window.APK_DOMAIN_CATALOG.specialRaceEvents || {}).length} 項特別事件／50 仙進位與海外場況；已攔截 ${apkCat.redactedCount} 筆敏感字樣）；登入、直播、私人接口及投注流程永久封鎖。`
      : "HKJC App 的 Hermes bytecode 96 僅作離線靜態領域字典參考；登入、直播、私人接口及投注流程永久封鎖。";
    const rows = [
      ["Top-3 命中（結構分 v1）", s.finalRaces ? `${s.top3Hits}／${s.finalRaces} 場（${((s.top3Hits / Math.max(1, s.finalRaces)) * 100).toFixed(1)}%）` : "待正式賽果", "描述性回查"],
      ["Spearman 秩相關", avgSpear != null ? `${avgSpear.toFixed(3)}（${s.spearmanVals.length} 場）` : "待正式賽果", "描述性回查"],
      [`${s.modelLabel} WIN Log Loss`, avgLl != null ? `${avgLl.toFixed(4)}（${s.logLossVals.length} 場）` : "未解鎖", avgLl != null ? `已解鎖 · ${lockNote}` : (s.hasTop3OnlyModel ? "V9.9.1 不適用" : "需鎖定機率＋對齊名單")],
      [`${s.modelLabel} Multiclass Brier`, avgBrier != null ? `${avgBrier.toFixed(4)}（${s.brierVals.length} 場）` : "未解鎖", avgBrier != null ? `已解鎖 · ${lockNote}` : (s.hasTop3OnlyModel ? "V9.9.1 不適用" : "需鎖定機率＋對齊名單")],
      ["平注 HK$100 獨贏實測 ROI", winRoiPct != null ? `${winRoiPct >= 0 ? "+" : ""}${winRoiPct.toFixed(2)}%（${s.winSettledCount} 場 · 淨 ${(s.winReturnCents - s.winStakeCents) / 100 >= 0 ? "+" : ""}${((s.winReturnCents - s.winStakeCents) / 100).toFixed(1)}）` : "未解鎖", winRoiPct != null ? "HK$10 官方派彩單位已核實" : "待派彩單位核實或完賽"],
      ["平注 HK$100 位置實測 ROI", plaRoiPct != null ? `${plaRoiPct >= 0 ? "+" : ""}${plaRoiPct.toFixed(2)}%（${s.plaSettledCount} 場 · 淨 ${(s.plaReturnCents - s.plaStakeCents) / 100 >= 0 ? "+" : ""}${((s.plaReturnCents - s.plaStakeCents) / 100).toFixed(1)}）` : "未解鎖", plaRoiPct != null ? "HK$10 官方派彩單位已核實" : "待派彩單位核實或完賽"],
      ["賽前市場快照理論 EV", evPct != null ? `${evPct >= 0 ? "+" : ""}${evPct.toFixed(2)}%（${s.evCount} 場）` : "未解鎖", evPct != null ? "official / manual_verified 開跑前報價已接入" : "需開跑前 official / manual_verified 市場報價"],
    ];
    return `<section class="panel"><div class="analysis-body"><h3>正式評估指標狀態</h3><p class="race-subtitle">${esc(researchNotice())} 本面板按本賽日實際見證資料動態解鎖。</p>
      <div class="table-wrap"><table><thead><tr><th>評估項目</th><th>實測數值</th><th>驗證狀態／依據</th></tr></thead><tbody>${rows.map(([k, v, st]) => `<tr><td>${esc(k)}</td><td><strong>${esc(v)}</strong></td><td>${esc(st)}</td></tr>`).join("")}</tbody></table></div>
      ${activeBlocks.length ? `<div class="blocked">尚餘排除／未解鎖原因：${esc(activeBlocks.join("；"))}。</div>` : ""}
      <div class="notice">${esc(apkSummary)}</div></div></section>`;
  }
  function renderReview() {
    const snapshot = state.postrace.snapshot;
    const job = state.postrace.job;
    const status = snapshot?.status || job?.status || "idle";
    const statuses = new Map((snapshot?.raceStatuses || []).map((item) => [item.raceNo, item]));
    const records = new Map((snapshot?.races || []).map((item) => [item.raceNo, item]));
    const progress = job?.status === "running"
      ? `<div class="sync-progress" role="status">已處理 ${job.completed || 0}／${job.total || data.races.length} 場${job.currentRace ? ` · 目前第 ${job.currentRace} 場` : ""}</div>`
      : "";
    const action = !serviceEligible
      ? `<button class="ghost-btn" data-action="sync-postrace" disabled>此賽日未提供同步</button>`
      : localServiceMode()
      ? `<button class="primary-btn" data-action="sync-postrace" ${job?.status === "running" ? "disabled" : ""}>${job?.status === "running" ? "正在更新…" : "更新賽果及派彩"}</button>`
      : `<button class="ghost-btn" data-action="sync-postrace">啟動本機服務後更新</button>`;
    const intro = snapshot
      ? `最後處理：${esc(snapshot.updatedAt || "—")} · 狀態：${esc(postraceStatusLabel(status))}`
      : serviceEligible ? "尚未有本地賽果快照；按鈕只在 loopback 本機服務模式下啟用網路讀取。" : pdfOnlyMessage;
    return `${heading("POST-RACE REVIEW", "讓結果能夠回查", intro)}
      <section class="panel review-control"><div class="panel-head"><div><h3>賽果及派彩同步</h3><p class="panel-note">${serviceEligible ? `固定讀取 ${esc(meetingDate)} ${esc(venue)} R1–R${data.races.length}；不登入、不帶 Cookie、不自動重試。` : pdfOnlyMessage}</p></div>${action}</div><div class="analysis-body">
      ${progress}${state.postrace.error ? `<div class="form-error" role="alert">${esc(state.postrace.error)}</div>` : ""}
      <div class="notice">單場 9 大彩池（WIN/PLA/QIN/QPL/FCT/TCE/TRI/FF/QTT）在正式定案且「派彩 (HK$)」表頭通過核對後，已按 HK$10 基本投注單位（含本金）啟用平注結算；平頭馬、詳情列及跨場多關彩池仍維持安全封鎖，不作猜測結算。</div>
      ${importEligible ? `<div class="postrace-guide"><strong>如何取得 ${esc(meetingDate)} 官方賽果與派彩？</strong><br>
        1. <strong>方法一（推薦 · 終端一鍵抓取並支援離線檢視）</strong>：於本機終端執行 <code>node scripts/fetch-postrace.cjs --date ${esc(meetingDate)} --venue ${esc(data.source.venueCode || "HV")}</code>，系統會逐場讀取馬會公開賽果頁並自動生成 <code>assets/data/postrace-${esc(meetingDate)}.js</code>，完成後重新整理此頁即可檢視名次、派彩與 ${esc(activeChampionShort())}／結構分覆盤。<br>
        2. <strong>方法二（併入十三季歷史研究庫並重產推論資產）</strong>：抓完賽果後執行 <code>.venv-research/bin/python -B research_py/build_v8_prospective_asset.py</code> 即可將嚴格截止前瞻推論與歷史統計同步對齊。</div>` : ""}
      ${serviceEligible && !localServiceMode() ? '<p class="footnote">目前為離線模式。請雙擊「啟動賽馬研究.command」，再在 localhost 頁面按更新；此頁不會直接出網路請求。</p>' : ""}</div></section>
      ${renderReviewTrend(records)}
      <section class="review-grid">${data.races.map((race) => renderRacePostrace(race, records.get(race.no), statuses.get(race.no))).join("")}</section>
      ${renderReviewStatusPanel(records)}`;
  }
  function invalid(message) { return `<div class="notice">${esc(message)}</div>${renderOverview()}`; }
  function render() {
    if (window.MeetingSelector?.ensureSelection()) return;
    if (dialog.open) dialog.close();
    const r = route(), race = currentRace();
    let content;
    if (race) content = renderRace(race);
    else if (r.path === home) content = renderOverview();
    else if (r.path === "/compare") content = renderCompare();
    else if (r.path === "/markets") content = renderMarkets();
    else if (r.path === "/research/tickets") content = renderTickets();
    else if (r.path === "/research/review") content = renderReview();
    else content = invalid("這個連結不存在，已顯示賽日總覽。");
    const focusId = state.focusAfterRender || document.activeElement?.id;
    state.poolPanelHandle?.dispose?.();
    state.poolPanelHandle = null;
    root.innerHTML = nav() + retrospectiveBanner() + content;
    if (race && window.PoolPanel) {
      const panel = root.querySelector("[data-pool-panel]");
      state.poolPanelHandle = window.PoolPanel.mount(panel, {
        date: meetingDate,
        meetingId,
        raceNo: race.no,
        race,
        poolSignals: state.poolSignals,
        horseName: (no) => {
          const entry = race.entries.find((item) => Number(item.no) === Number(no));
          return entry ? engine.fact(entry, "name") : "";
        },
      });
    }
    if (focusId) document.getElementById(focusId)?.focus();
    state.focusAfterRender = "";
    if (state.notice) document.getElementById("live-status").textContent = state.notice;
    document.title = `${race ? `第 ${race.no} 場 · ` : ""}${meetingDate} ${venue} · 谷研`;
    document.getElementById("meeting-meta").textContent = `${venue} · ${data.races.length} 場`;
    const cleanSourceFile = String(data.source.file || "").split(/[\\/]/).pop() || String(data.source.file || "");
    document.getElementById("source-footer").textContent = `資料截點：${data.source.capturedAt} · 來源：${cleanSourceFile}`;
  }
  root.addEventListener("change", (event) => {
    const race = currentRace(), target = event.target;
    if (target.id === "ticket-pool") {
      state.pool = target.value; state.plan = null; state.ticketError = "";
      state.ticketRevision++; state.ticketBusy = false; state.ticketValues = {}; render();
    }
    if (target.closest("#ticket-form") && target.id !== "ticket-pool") {
      state.ticketRevision++;
      state.ticketValues[target.name] = target.value;
      state.plan = null;
      document.querySelector(".ticket-preview")?.remove();
    }
    if (target.id === "auto-watch-qin") {
      state.autoWatch.includeQin = Boolean(target.checked);
      return;
    }
    if (target.id === "auto-watch-pages") {
      state.autoWatch.pushPages = Boolean(target.checked);
      return;
    }
    if (target.id === "auto-watch-going") {
      state.autoWatch.going = target.value || "";
      return;
    }
    if (target.id === "advice-split") {
      state.adviceSplit = target.value;
      state.focusAfterRender = "advice-split";
      render();
    }
    if (target.id === "advice-fraction" && race) {
      state.kelly.fraction = Number(target.value) || 0.25;
      refreshAdviceCard(race);
      return;
    }
    if (target.id === "advice-min-edge" && race) {
      state.kelly.minEdge = Number(target.value);
      refreshAdviceCard(race);
      return;
    }
    if (target.id === "advice-max-race" && race) {
      state.kelly.maxRace = Number(target.value) || 0.05;
      refreshAdviceCard(race);
      return;
    }
    if (target.id === "kelly-pool") {
      state.kelly.pool = target.value;
      state.focusAfterRender = "kelly-pool";
      render();
    }
    if (target.id === "kelly-bankroll") {
      const val = Math.max(100, Math.round(Number(target.value) || 10000));
      state.kelly.bankroll = val;
      if (race) refreshAdviceCard(race);
      else render();
    }
    if (target.id === "kelly-fraction") {
      state.kelly.fraction = Number(target.value) || 0.25;
      if (race) refreshAdviceCard(race);
      else render();
    }
    if (target.id === "kelly-min-edge") {
      state.kelly.minEdge = Number(target.value);
      if (race) refreshAdviceCard(race);
      else render();
    }
    if (target.id === "kelly-max-race") {
      state.kelly.maxRace = Number(target.value) || 0.05;
      if (race) refreshAdviceCard(race);
      else render();
    }
    if (target.classList.contains("style-select") && race) {
      const id = target.dataset.id;
      if (id) {
        const nowIso = new Date().toISOString();
        if (target.value) {
          manualRunningStyles[id] = { value: target.value, reviewAction: "user_overridden", reviewedAt: nowIso };
        } else {
          delete manualRunningStyles[id];
        }
        try {
          if (Object.keys(manualRunningStyles).length) {
            localStorage.setItem(styleStorageKey, JSON.stringify({
              baseAssetSha256: data.source?.sha256 || "",
              draftUpdatedAt: nowIso,
              styles: manualRunningStyles,
            }));
          } else {
            localStorage.removeItem(styleStorageKey);
          }
        } catch { storageRestricted = true; }
        render();
        notify(target.value ? "已記錄人工覆核跑法；切換步速情境時將套用調整。" : "已清除該馬人工覆核跑法。");
      }
      return;
    }
    if (target.id === "sort-select" && race) {
      state.focusAfterRender = "sort-select";
      goto(paramsUrl(racePath(race), { sort: target.value }));
    }
    if (target.id === "scenario-select" && race) {
      state.focusAfterRender = "scenario-select";
      goto(paramsUrl(racePath(race), { scenario: target.value }));
    }
    if (target.id === "race-wet-only") {
      state.raceWetOnly = Boolean(target.checked);
      state.focusAfterRender = "race-wet-only";
      render();
    }
    if (target.id === "wet-filter-surface") {
      state.wetFinder.surface = target.value;
      state.focusAfterRender = "wet-filter-surface";
      render();
    }
    if (target.id === "wet-filter-race") {
      state.wetFinder.raceNo = target.value;
      state.focusAfterRender = "wet-filter-race";
      render();
    }
    if (target.id === "wet-filter-placed") {
      state.wetFinder.placedOnly = Boolean(target.checked);
      state.focusAfterRender = "wet-filter-placed";
      render();
    }
    if (target.id === "wet-filter-venue") {
      state.wetFinder.sameVenue = Boolean(target.checked);
      state.focusAfterRender = "wet-filter-venue";
      render();
    }
    if (target.id === "wet-filter-distance") {
      state.wetFinder.sameDistance = Boolean(target.checked);
      state.focusAfterRender = "wet-filter-distance";
      render();
    }
    if (target.id === "weather-scenario" && race) {
      state.weatherScenario = target.value;
      state.focusAfterRender = "weather-scenario";
      render();
    }
    if (target.classList.contains("compare-check") && race) {
      let selected = [...(state.compare.get(race.no) || [])];
      if (target.checked && selected.length === 4) {
        target.checked = false; notify("最多只可比較 4 匹馬。"); return;
      }
      selected = target.checked ? [...selected, target.dataset.id] : selected.filter((id) => id !== target.dataset.id);
      state.compare.set(race.no, selected);
      location.hash = paramsUrl(racePath(race), { entries: selected.join(","), scenario: scenario(), sort: route().params.get("sort") || "score" });
      document.getElementById("compare-count").textContent = `已選 ${selected.length}／4 匹`;
      document.getElementById("compare-button").disabled = selected.length < 2;
    }
  });
  root.addEventListener("input", (event) => {
    const target = event.target;
    const race = currentRace();
    if (target.id === "advice-bankroll") {
      const bankroll = Math.round(Number(target.value));
      if (!Number.isFinite(bankroll) || bankroll < 100 || bankroll === state.kelly.bankroll) return;
      state.kelly.bankroll = bankroll;
      if (race) refreshAdviceCard(race);
      return;
    }
    if (target.id === "runner-filter") {
      state.runnerFilter = target.value || "";
      const needle = state.runnerFilter.trim().toLocaleLowerCase("zh-Hant-HK");
      const table = document.getElementById("runner-table");
      const groups = new Map();
      for (const row of table?.querySelectorAll?.("[data-runner-group]") || []) {
        if (!groups.has(row.dataset.runnerGroup)) groups.set(row.dataset.runnerGroup, []);
        groups.get(row.dataset.runnerGroup).push(row);
      }
      for (const rows of groups.values()) {
        const text = rows[0]?.textContent?.toLocaleLowerCase("zh-Hant-HK") || "";
        for (const row of rows) row.hidden = Boolean(needle) && !text.includes(needle);
      }
      return;
    }
    if (target.classList.contains("advice-percent")) {
      const percent = Number(target.value);
      if (!Number.isInteger(percent) || percent < 0 || percent > 100) return;
      state.adviceCustomDraft = { ...state.adviceCustomDraft, [target.dataset.pool]: percent };
      const total = Object.values(state.adviceCustomDraft).reduce((sum, value) => sum + value, 0);
      if (total === 100) state.adviceCustomPercent = { ...state.adviceCustomDraft };
      state.adviceSplit = "custom";
      if (race) refreshAdviceCard(race);
      return;
    }
    if (target.closest("#ticket-form") && target.name) {
      state.ticketValues[target.name] = target.value;
      state.ticketRevision++;
      state.plan = null;
      document.querySelector(".ticket-preview")?.remove();
    }
  });
  root.addEventListener("submit", (event) => {
    if (event.target.id === "ticket-form") {
      event.preventDefault();
      void calculateTickets(event.target);
      return;
    }
    if (event.target.id !== "weight-form") return;
    event.preventDefault();
    const input = new FormData(event.target);
    const weights = Object.fromEntries(Object.keys(labels).map((key) => [key, Number(input.get(key))]));
    try {
      engine.normalizeWeights(weights); customWeights = weights;
      let saved = true;
      try { localStorage.setItem(weightsKey, JSON.stringify(weights)); } catch { saved = false; }
      render(); notify(saved ? "自訂權重已套用並保存在本機；不代表模型獲得驗證。" : "自訂權重已套用，但瀏覽器未允許本機儲存，只在本次開啟期間保留。");
    } catch (error) { notify(error.message); }
  });
  async function calculateTickets(form) {
    if (state.ticketBusy) return;
    const revision = ++state.ticketRevision;
    const input = new FormData(form);
    state.ticketValues = Object.fromEntries(input);
    const parseHorses = (raw) => {
      const text = String(raw || "").trim();
      if (!text) return [];
      if (!/^\d+(?:\s*[,，]\s*\d+)*$/.test(text)) throw new Error("馬號請用逗號分隔的正整數，例如 1,2,3。");
      return text.split(/[,，]/).map(Number);
    };
    const cents = (name) => {
      const raw = String(input.get(name) || "");
      if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error("金額須為正數，最多兩位小數。");
      const [dollars, fraction = ""] = raw.split(".");
      const result = Number(dollars) * 100 + Number(fraction.padEnd(2, "0"));
      if (!Number.isSafeInteger(result) || result <= 0) throw new Error("金額超出範圍或不是正數。");
      return result;
    };
    try {
      const ticket = window.TicketEngine, def = ticket.getPoolDefinition(input.get("pool"));
      const legs = def.selectionSlotsPerLeg.map((_, i) => {
        const race = data.races.find((r) => r.no === Number(input.get(`race-${i}`)));
        if (!race) throw new Error("所選場次不存在。");
        const selectedHorseNos = parseHorses(input.get(`horses-${i}`));
        const bankers = parseHorses(input.get(`bankers-${i}`));
        if ([...selectedHorseNos, ...bankers].some((no) => !race.entries.some((e) => e.no === no))) throw new Error("馬號不在該場正選名單內。");
        return { raceId: rid(race), raceNo: race.no, selectedHorseNos, ...(bankers.length ? { bankers } : {}) };
      });
      state.ticketBusy = true; state.ticketError = "";
      const button = form.querySelector('[type="submit"]');
      button.disabled = true; button.textContent = "正在計算…";
      const plan = await ticket.createPlan({
        poolCode: def.canonicalCode, meetingId, legs,
        stakePerUnitCents: cents("stake"), unitCount: Number(input.get("units")), budgetCents: cents("budget"),
      });
      if (revision !== state.ticketRevision) return;
      state.plan = plan;
      notify(`已試算 ${plan.expandedLineCount} 行，總額 ${money(plan.totalStakeCents)}；未提交投注。`);
    } catch (error) {
      const messages = {
        BUDGET_EXCEEDED: "總額超出預算硬上限；請減少馬匹、排列或每注金額。",
        DUPLICATE_HORSE: "馬號重複，請移除重複項。",
        BANKER_FIELD_OVERLAP: "膽馬與拖腳馬不可重疊。",
        TOO_MANY_BANKERS: "膽馬數目超過此彩池所需名次數。",
        ZERO_EXPANSIONS: "選馬數目不足以填滿彩池名次。",
        EXPANSION_CAP: "展開後超過 10,000 行，請縮小選馬範圍。",
        DUPLICATE_RACE: "跨場次各腿不能選同一場。",
      };
      state.plan = null; state.ticketError = messages[error.code] || error.message;
      notify(state.ticketError);
    } finally {
      state.ticketBusy = false;
      if (route().path === "/research/tickets") render();
    }
  }
  function activateAnalysisTab(key, { focus = false } = {}) {
    if (!["blend", "breakdown", "kelly", "context", "sheet"].includes(key)) return;
    state.analysisTab = key;
    if (typeof document.querySelectorAll !== "function") {
      render();
      return;
    }
    for (const tab of document.querySelectorAll("[data-action='select-analysis-tab']")) {
      const active = tab.dataset.tab === key;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    }
    for (const panel of document.querySelectorAll("[data-tab-panel]")) {
      const active = panel.dataset.tabPanel === key;
      if (active) panel.removeAttribute("hidden");
      else panel.setAttribute("hidden", "until-found");
    }
  }

  function sortRunnerTable(key, button) {
    const table = document.getElementById("runner-table");
    const tbody = table?.querySelector?.("tbody");
    if (!tbody || typeof tbody.querySelectorAll !== "function") {
      render();
      return;
    }
    const th = table.querySelector(`th[data-sort-key="${key}"]`);
    const current = th?.getAttribute("aria-sort");
    const direction = current === "ascending" ? "descending" : "ascending";
    const collator = new Intl.Collator("zh-Hant-HK", { numeric: true, sensitivity: "base" });
    const groups = new Map();
    for (const row of tbody.querySelectorAll("[data-runner-group]")) {
      const id = row.dataset.runnerGroup;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
    }
    const ordered = [...groups.values()].toSorted((left, right) => {
      const a = left[0].querySelector?.(`[data-column="${key}"]`)?.dataset.sortValue ?? "";
      const b = right[0].querySelector?.(`[data-column="${key}"]`)?.dataset.sortValue ?? "";
      const aNum = Number(a), bNum = Number(b);
      const result = Number.isFinite(aNum) && Number.isFinite(bNum) ? aNum - bNum : collator.compare(String(a), String(b));
      return direction === "ascending" ? result : -result;
    });
    for (const [idx, group] of ordered.entries()) {
      for (const row of group) {
        row.classList.toggle("runner-group-odd", idx % 2 === 1);
        row.classList.toggle("runner-group-even", idx % 2 === 0);
        tbody.appendChild(row);
      }
    }
    for (const header of table.querySelectorAll("th[data-sort-key]")) header.removeAttribute("aria-sort");
    th?.setAttribute("aria-sort", direction);
    notify(`已按${th?.textContent?.trim() || key}${direction === "ascending" ? "遞增" : "遞減"}排序，共 ${groups.size} 匹。`);
  }

  function toggleRunnerDrawer(id) {
    if (state.expandedRunners.has(id)) state.expandedRunners.delete(id);
    else state.expandedRunners.add(id);
    const table = document.getElementById("runner-table");
    const rows = table?.querySelectorAll?.("[data-runner-group]");
    if (!rows) {
      render();
      return;
    }
    const group = [...rows].filter((row) => row.dataset.runnerGroup === id);
    const drawer = group.find((row) => row.classList.contains("inline-drawer-row"));
    const button = group.find((row) => row.classList.contains("runner-row-sub"))?.querySelector?.("[data-action='toggle-runner-drawer']");
    if (!drawer) {
      render();
      return;
    }
    const open = state.expandedRunners.has(id);
    drawer.hidden = !open;
    button?.setAttribute("aria-expanded", String(open));
    if (button) button.textContent = open ? "收合上場 ▲" : "上場摘要 ▼";
    notify(open ? "已展開該匹馬的上場摘要。" : "已收合上場摘要。");
  }

  function selectBreakdown(id) {
    state.selectedBreakdownKey = id || "";
    if (typeof document.querySelectorAll === "function") {
      for (const row of document.querySelectorAll("[data-action='select-breakdown']")) {
        row.classList.toggle("selected", row.dataset.id === state.selectedBreakdownKey);
      }
      for (const cards of document.querySelectorAll("[data-dim-cards]")) {
        cards.hidden = cards.dataset.dimCards !== state.selectedBreakdownKey;
      }
      notify("已更新七維拆解馬匹。");
      return;
    }
    render();
  }

  document.addEventListener("click", (event) => {
    const fontChoice = event.target.closest?.("[data-font-scale-choice]");
    if (fontChoice) {
      window.__setFontScale?.(fontChoice.dataset.fontScaleChoice);
      fontChoice.closest?.("[popover]")?.hidePopover?.();
      notify(`字級已切換為${fontChoice.dataset.fontScaleChoice === "large" ? "大字舒適" : "標準字級"}。`);
      return;
    }
    if (event.target.closest?.("[data-action='toggle-font-scale']")) {
      const next = document.documentElement?.dataset?.fontScale === "large" ? "normal" : "large";
      window.__setFontScale?.(next);
      notify(`字級已切換為${next === "large" ? "大字舒適" : "標準字級"}。`);
      return;
    }
    const themeChoice = event.target.closest?.("[data-theme-choice]");
    if (themeChoice) {
      window.__setColorScheme?.(themeChoice.dataset.themeChoice);
      themeChoice.closest?.("[popover]")?.hidePopover?.();
      notify(themeChoice.dataset.themeChoice === "system" ? "外觀已跟隨系統。" : `外觀已切換為${themeChoice.dataset.themeChoice === "dark" ? "深色" : "淺色"}。`);
      return;
    }
    const sortButton = event.target.closest?.("[data-action='sort-column']");
    if (sortButton) {
      sortRunnerTable(sortButton.dataset.sortKey, sortButton);
      return;
    }
    const analysisTab = event.target.closest?.("[data-action='select-analysis-tab']");
    if (analysisTab) {
      activateAnalysisTab(analysisTab.dataset.tab, { focus: true });
      return;
    }
    if (event.target.closest("[data-action='toggle-wet-finder']")) {
      state.wetFinder.open = !state.wetFinder.open;
      state.focusAfterRender = "toggle-wet-finder";
      render();
      return;
    }
    if (event.target.closest("[data-action='toggle-columns']")) {
      state.raceColumnsExpanded = !state.raceColumnsExpanded;
      state.focusAfterRender = "column-toggle";
      render();
      return;
    }
    const poolTab = event.target.closest("[data-advice-pool]");
    if (poolTab) {
      state.advicePool = poolTab.dataset.advicePool;
      poolTab.id = `advice-tab-${poolTab.dataset.advicePool}`;
      state.focusAfterRender = poolTab.id;
      render();
      return;
    }
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    const race = currentRace();
    if (action === "switch-model") {
      const next = target.dataset.model;
      if (next === "v8" || next === "v7") {
        state.modelChoice = next;
        render();
        notify(`已切換研究模型至 ${next.toUpperCase()}。`);
      }
      return;
    }
    if (action === "jump-race") {
      const raceNo = Number(target.dataset.race);
      const next = data.races.find((item) => item.no === raceNo);
      if (next) goto(racePath(next));
      return;
    }
    if (action === "select-advice-mode" && race) {
      const mode = target.dataset.adviceMode;
      if (["guarded", "kelly", "flat_ref"].includes(mode)) {
        state.adviceMode = mode;
        refreshAdviceCard(race);
        notify(`已切換策略模式：${mode === "guarded" ? "精選主力護欄" : mode === "kelly" ? "理論分數 Kelly" : "模型平注參考"}。`);
      }
      return;
    }
    if (action === "copy-advice-summary" && race) {
      const text = computeRaceAdviceSummary(race).copyText;
      state.lastCopiedSummary = text;
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        Promise.resolve(navigator.clipboard.writeText(text)).catch(() => {});
      }
      notify(`已複製本場策略摘要：${text}`);
      return;
    }
    if (action === "select-advice-tab" && race) {
      state.adviceTab = target.dataset.adviceTab || "picks";
      refreshAdviceCard(race);
      return;
    }
    if (action === "advice-to-ticket") {
      const pool = target.dataset.pool || "WIN";
      const raceNo = target.dataset.race || String(race?.no || 1);
      const horses = target.dataset.horses || "1";
      const stake = Math.max(10, Number(target.dataset.stake) || 10);
      state.pool = pool;
      state.ticketValues = {
        pool,
        "race-0": String(raceNo),
        "horses-0": horses,
        "bankers-0": "",
        stake: String(stake),
        units: "1",
        budget: String(Math.max(stake, 1000)),
      };
      state.plan = null;
      state.ticketError = "";
      goto("/research/tickets");
      notify(`已將第 ${raceNo} 場 ${target.dataset.label || `${horses} ${pool}`}（HK$${stake}）帶入模擬注單試算。`);
      return;
    }
    if (action === "toggle-race-info") {
      state.raceInfoExpanded = !state.raceInfoExpanded;
      render();
      return;
    }
    if (action === "toggle-probability-legend") {
      state.probabilityLegendOpen = !state.probabilityLegendOpen;
      render();
      return;
    }
    if (action === "toggle-badge-legend") {
      state.badgeLegendOpen = !state.badgeLegendOpen;
      render();
      return;
    }
    if (action === "toggle-runner-drawer") {
      const id = target.dataset.id;
      if (id) {
        toggleRunnerDrawer(id);
      }
      return;
    }
    if (action === "select-breakdown") {
      selectBreakdown(target.dataset.id || "");
      return;
    }
    if (action === "home") {
      event.preventDefault();
      goto(home);
    }
    if (action === "horse") {
      const selected = data.races.find((r) => r.no === Number(target.dataset.race));
      if (selected) showHorse(selected, target.dataset.horse);
    }
    if (action === "person") {
      if (target.dataset.role && target.dataset.name) showPerson(target.dataset.role, target.dataset.name);
    }
    if (action === "owner-modal") {
      if (target.dataset.name) showGroupModal("owner", target.dataset.name);
    }
    if (action === "stable-modal") {
      if (target.dataset.name) showGroupModal("stable", target.dataset.name);
    }
    if (action === "trial-modal") {
      const selected = data.races.find((r) => r.no === Number(target.dataset.race));
      if (selected) showTrials(selected, target.dataset.horse);
    }
    if (action === "close-dialog") dialog.close();
    if (action === "reset-weights") {
      customWeights = { ...baseWeights };
      try { localStorage.removeItem(weightsKey); } catch { /* Optional local persistence. */ }
      render(); notify("已恢復 ranking-v1 預設權重。");
    }
    if (action === "toggle-auto-watch") { void toggleAutoWatch(); return; }
    if (action === "sync-postrace") void syncPostrace();
    if (action === "sync-context") void syncContext();
    if (action === "import-context") void importContextFiles();
    if (action === "quick-import-odds") void quickImportOdds(false);
    if (action === "sync-historical-weather") void syncHistoricalWeather();
    if (action === "compare" && race) {
      const ids = state.compare.get(race.no) || [];
      if (ids.length >= 2 && ids.length <= 4) goto(`/compare?${new URLSearchParams({ meetingId, raceNo: race.no, entries: ids.join(","), scenario: scenario(), return: paramsUrl(racePath(race), { entries: ids.join(","), scenario: scenario(), sort: route().params.get("sort") || "score" }) })}`);
    }
    if (action === "export-running-styles") {
      const payload = {
        schemaVersion: "running-style-review-v1",
        meetingDate,
        meetingId,
        baseAssetSha256: data.source?.sha256 || "",
        exportedAt: new Date().toISOString(),
        styles: manualRunningStyles,
      };
      download(`running-style-review-${meetingDate}.json`, JSON.stringify(payload, null, 2));
      notify(`已匯出 ${Object.keys(manualRunningStyles).length} 匹人工跑法覆核包；可用 node scripts/apply-manual-review.cjs 寫回。`);
      return;
    }
    if (action === "export-analysis" && race) {
      const a = analyze(race);
      const generatedAt = new Date().toISOString();
      const out = {
        schemaVersion: "local-research-run-v1", meetingId, raceId: rid(race), generatedAt,
        asOf: data.source.capturedAt, sourcePdfHash: data.source.sha256,
        retrospective: data.source.retrospective, lockedBeforeRace: false, modelVersion: a.modelVersion,
        featureSetVersion: a.featureSetVersion, weights: a.weights, scenario: a.scenario,
        scenarioVersion: a.scenarioVersion, probabilityStatus: a.probabilityStatus,
        results: a.allResults.map((item) => ({
          entrySnapshotId: eid(race, item.entry), horseNo: item.entry.no, name: item.entry.name,
          score: item.score, rank: item.rank, percentile: item.percentile,
          baselineScore: item.baselineScore, baselineRank: item.baselineRank,
          scenarioScore: item.scenarioScore, scenarioRank: item.scenarioRank,
          observedWeight: item.observedWeight, missingFeatures: item.missingFeatures,
          contributions: item.contributions,
          featureProvenance: Object.fromEntries(Object.entries(item.features).filter(([key]) => key in labels).map(([key, feature]) => [key, {
            status: feature.status, note: feature.note, sampleSize: feature.sampleSize, scope: feature.scope, sourceRefs: feature.sourceRefs,
          }])),
        })),
        warnings: [researchNotice(), ...a.warnings],
      };
      download(`research-${meetingDate}-r${race.no}.json`, JSON.stringify(out, null, 2));
    }
  });
  let dialogPress = null;
  if (typeof HTMLDialogElement === "undefined" || !("closedBy" in HTMLDialogElement.prototype)) {
    dialog.addEventListener("pointerdown", (event) => {
      if (event.target === dialog) dialogPress = { x: event.clientX, y: event.clientY };
    });
    dialog.addEventListener("pointerup", (event) => {
      if (!dialogPress || event.target !== dialog) {
        dialogPress = null;
        return;
      }
      const moved = Math.abs(event.clientX - dialogPress.x) + Math.abs(event.clientY - dialogPress.y);
      if (moved < 8) dialog.close();
      dialogPress = null;
    });
  }
  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const tag = target?.tagName?.toLowerCase?.() || "";
    if (event.key === "Escape") {
      if (dialog.open) dialog.close();
      else if (state.raceWetOnly) {
        state.raceWetOnly = false;
        render();
      }
      return;
    }
    const tab = target?.closest?.("[role='tab']");
    if (tab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const tabs = [...document.querySelectorAll?.("[role='tab']") || []];
      const index = tabs.indexOf(tab);
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
        : tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      next?.click?.();
      return;
    }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag.toUpperCase()) || target?.isContentEditable || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "/") {
      event.preventDefault();
      document.getElementById("runner-filter")?.focus();
    } else if (event.key === "[" || event.key === "]") {
      const race = currentRace();
      if (!race) return;
      const index = data.races.findIndex((item) => item.no === race.no);
      const next = data.races[index + (event.key === "]" ? 1 : -1)];
      if (next) goto(racePath(next));
    }
  });
  const topbar = typeof document.querySelector === "function" ? document.querySelector(".topbar") : null;
  if (topbar && !window.CSS?.supports?.("container-type", "scroll-state")) {
    let lastScroll = window.scrollY || 0;
    window.addEventListener("scroll", () => {
      const current = window.scrollY || 0;
      topbar.classList.toggle("is-hidden", current > lastScroll && current > 96 && !topbar.contains(document.activeElement));
      lastScroll = current;
    }, { passive: true });
  }
  window.addEventListener("hashchange", render);
  window.HORSE_RACING_RANKING = { weights: engine.WEIGHTS, analyze: engine.analyze };
  window.reviewComparisonForTest = reviewComparisonForTest;
  render();
  void initPostrace();
})();
