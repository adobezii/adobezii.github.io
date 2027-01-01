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
    ticketError: "", ticketBusy: false, ticketRevision: 0, ticketValues: {}, focusAfterRender: "", raceColumnsExpanded: false,
    raceInfoExpanded: false, badgeLegendOpen: false, probabilityLegendOpen: false, expandedRunners: new Set(), selectedBreakdownKey: "",
    analysisTab: "prep",
    modelChoice: "auto",
    overviewFilter: "all",
    adviceTab: "picks",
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
    trialWindowDays: 60,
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

  const hasCustomWeights = () => false;
  const activeChampionShort = () => {
    const raw = window.MODEL_BENCHMARK_V1?.activeChampion?.shortLabel || "V9.0";
    return /^V9$/i.test(raw) ? "V9.0" : raw;
  };
  const activeShadowShort = () => {
    const art = window.V10_SHADOW_REGISTRY?.[meetingDate];
    return window.GuayanModelView?.resolveModelShort
      ? window.GuayanModelView.resolveModelShort(art, "V10.1")
      : "V10.1";
  };
  const modelShortLabel = (modelOrKey) => {
    if (modelOrKey && typeof modelOrKey === "object") {
      if (modelOrKey.artifact && window.GuayanModelView?.resolveModelShort) {
        return window.GuayanModelView.resolveModelShort(modelOrKey.artifact, modelOrKey.modelKey === "v991" ? "V9.9.1" : modelOrKey.modelKey === "v10" ? "V10.1" : activeChampionShort());
      }
      if (modelOrKey.modelShort) return /^V9$/i.test(modelOrKey.modelShort) ? "V9.0" : modelOrKey.modelShort.replace(/-full$/i, "");
      if (modelOrKey.modelKey === "v10") return activeShadowShort();
      if (modelOrKey.modelKey === "v8" || modelOrKey.modelKey === "v9") return activeChampionShort();
      if (modelOrKey.modelKey === "dual") return "雙核等權";
    }
    const key = typeof modelOrKey === "string" ? modelOrKey : modelOrKey?.modelKey;
    if (key === "v10") return activeShadowShort();
    if (key === "dual") return "雙核等權";
    if (key === "v991") return window.MODEL_BENCHMARK_V1?.latestResearch?.shortLabel || "V9.9.1";
    return activeChampionShort();
  };
  function getRaceModelTable(race) {
    if (!window.GuayanModelView?.buildRaceModelTable || !race) return null;
    return window.GuayanModelView.buildRaceModelTable({
      meetingDate,
      meeting: data,
      v9: window.V8_PROSPECTIVE_REGISTRY?.[meetingDate] || null,
      v10Shadow: window.V10_SHADOW_REGISTRY?.[meetingDate] || null,
      v991: window.V991_PROSPECTIVE_REGISTRY?.[meetingDate] || null,
      liveAdjust: window.LIVE_ADJUST_REGISTRY?.[meetingDate] || null,
      officialGear: window.OFFICIAL_GEAR_REGISTRY?.[meetingDate] || null,
      rankingEngine: engine,
    }, race);
  }
  function getConditionPrep(raceNo, horseNo) {
    const reg = window.CONDITION_PREP_REGISTRY?.[meetingDate];
    if (!reg || reg.date !== meetingDate) return null;
    return reg.races?.[String(raceNo)]?.runners?.[String(horseNo)] || null;
  }
  function prepEmoji(readiness) {
    return readiness === "green" ? "🟢" : readiness === "amber" ? "🟡" : readiness === "red" ? "🔴" : "⚪";
  }
  function prepLabel(readiness) {
    return readiness === "green" ? "準備充足" : readiness === "amber" ? "局部驗證" : readiness === "red" ? "欠缺操試" : "條件連貫";
  }
  function getOfficialGearRunner(race, entry) {
    const reg = window.OFFICIAL_GEAR_REGISTRY?.[meetingDate];
    if (!reg || (reg.meetingId && reg.meetingId !== meetingId)) return null;
    const runners = reg.runners || {};
    const no = engine.fact(entry, "no");
    return (entry.id && runners[entry.id]) || runners[`${meetingId}-R${race.no}-${no}`] || runners[`R${race.no}-${no}`] || null;
  }
  function getLiveAdjustRace(raceNo) {
    const reg = window.LIVE_ADJUST_REGISTRY?.[meetingDate];
    if (!reg) return null;
    return reg.races?.[String(raceNo)] || null;
  }
  function getOddsFlowRace(raceNo) {
    const reg = window.ODDS_FLOW_REGISTRY?.[meetingDate];
    if (!reg) return null;
    const races = reg.races;
    if (Array.isArray(races)) return races.find((r) => Number(r.raceNo) === Number(raceNo)) || null;
    return races?.[String(raceNo)] || null;
  }
  function resolveDualViewMode(mvTable) {
    const hasV10 = Boolean(mvTable?.models?.v10?.ok);
    const hasV9 = Boolean(mvTable?.models?.v9?.ok);
    if (state.modelChoice === "dual" && hasV10 && hasV9) return "dual";
    if (state.modelChoice === "v9" && hasV9) return "v9";
    if (state.modelChoice === "v10" && hasV10) return "v10";
    if (hasV10) return "v10";
    if (hasV9) return "v9";
    return "none";
  }
  function dualViewMetric(mvRow, mode) {
    if (!mvRow) return { pWin: null, rank: null, label: "—" };
    if (mode === "v10" && Number.isFinite(mvRow.pV10Raw)) {
      return { pWin: mvRow.pV10Raw, rank: mvRow.v10Rank, label: activeShadowShort() };
    }
    if (mode === "dual" && Number.isFinite(mvRow.dualConsensus)) {
      return { pWin: mvRow.dualConsensus, rank: mvRow.dualRank, label: "雙核等權" };
    }
    if (Number.isFinite(mvRow.pV9Raw)) {
      return { pWin: mvRow.pV9Raw, rank: mvRow.v9Rank, label: activeChampionShort() };
    }
    if (Number.isFinite(mvRow.pV10Raw)) {
      return { pWin: mvRow.pV10Raw, rank: mvRow.v10Rank, label: activeShadowShort() };
    }
    return { pWin: null, rank: null, label: "—" };
  }
  function consensusBadgeHtml(mvRow) {
    if (!mvRow || !Number.isFinite(mvRow.pV10Raw) || !Number.isFinite(mvRow.pV9Raw)) return "";
    const signed = mvRow.dualSignedPp;
    const diffStr = Number.isFinite(signed) ? `Δ${signed >= 0 ? "+" : ""}${signed.toFixed(1)}pp` : "";
    if (mvRow.consensusState === "agree_top1") {
      return `<span class="dual-badge is-agree" title="V10.1 與 V9.0 雙核首選一致">雙核首選${diffStr ? ` · ${diffStr}` : ""}</span>`;
    }
    if (mvRow.consensusState === "agree_top3") {
      return `<span class="dual-badge is-top3" title="同入 V10.1 與 V9.0 前三">雙核前三${diffStr ? ` · ${diffStr}` : ""}</span>`;
    }
    if (mvRow.consensusState === "diverge") {
      return `<span class="dual-badge is-div" title="V10.1 與 V9.0 排名相差 ≥ 3 位">分歧 ${diffStr}</span>`;
    }
    return diffStr ? `<span class="dual-badge is-neutral">${diffStr}</span>` : "";
  }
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
    const mvTable = getRaceModelTable(race);
    const viewMode = resolveDualViewMode(mvTable);
    const model = activeModel || getActiveModelView(race);
    const baseByNo = new Map((analysis?.allResults || []).map((item) => [String(engine.fact(item.entry, "no")), item]));
    if (mvTable && viewMode !== "none") {
      return [...(analysis?.allResults || [])]
        .map((item) => {
          const no = String(engine.fact(item.entry, "no"));
          const mvRow = mvTable.byNo.get(Number(no)) || null;
          const m = dualViewMetric(mvRow, viewMode);
          const v9Prob = model?.status === "validated" ? (model.probabilities?.[no] || null) : null;
          return {
            item,
            no,
            name: engine.fact(item.entry, "name"),
            mvRow,
            viewMode,
            modelRow: Number.isFinite(m.pWin) ? { pWin: m.pWin, pPlace: v9Prob?.pPlace ?? null } : v9Prob,
            modelRank: m.rank,
          };
        })
        .sort((a, b) => ((b.modelRow?.pWin ?? -Infinity) - (a.modelRow?.pWin ?? -Infinity))
          || ((a.mvRow?.v9Rank ?? 999) - (b.mvRow?.v9Rank ?? 999))
          || (Number(a.no) - Number(b.no)));
    }
    if (model?.status === "top3") {
      const pickOrder = (no) => {
        const index = model.pick?.indexOf(Number(no));
        return index == null || index < 0 ? 3 : index;
      };
      return [...(analysis?.allResults || [])]
        .map((item) => {
          const no = String(engine.fact(item.entry, "no"));
          const pTop3 = model.inclusion?.[no];
          return { item, no, name: engine.fact(item.entry, "name"), mvRow: mvTable?.byNo?.get(Number(no)) || null, viewMode: "v991", modelRow: Number.isFinite(pTop3) ? { pTop3 } : null, modelRank: model.rankByNo?.get(no) ?? null };
        })
        .sort((a, b) => (pickOrder(a.no) - pickOrder(b.no))
          || ((b.modelRow?.pTop3 ?? -Infinity) - (a.modelRow?.pTop3 ?? -Infinity))
          || (Number(a.no) - Number(b.no)));
    }
    return (analysis?.allResults || []).map((item) => {
      const no = String(engine.fact(item.entry, "no"));
      return {
        item: baseByNo.get(no) || item,
        no,
        name: engine.fact(item.entry, "name"),
        mvRow: mvTable?.byNo?.get(Number(no)) || null,
        viewMode: "none",
        modelRow: null,
        modelRank: null,
      };
    }).sort((a, b) => Number(a.no) - Number(b.no));
  }
  function renderProspectiveBanner() {
    const pc = window.PROSPECTIVE_CONFIRMATION;
    if (!pc?.cleanProgress) return "";
    const cp = pc.cleanProgress;
    const t = pc.targets || { meetings: 30, races: 300 };
    const cs = pc.cleanSummary || {};
    const v10Clean = pc.shadowSummary?.clean?.v10_1_trial_v3 || null;
    const pct = Math.min(100, Math.round((cp.races / Math.max(1, t.races)) * 100));
    return `<section class="panel prospective-strip" aria-label="乾淨前瞻確認進度">
      <div class="prospective-strip-head">
        <div>
          <span class="eyebrow">CLEAN PROSPECTIVE LEDGER</span>
          <strong>乾淨前瞻進度：${cp.meetings}/${t.meetings} 賽日 · ${cp.races}/${t.races} 場（${pct}%）</strong>
        </div>
        <span class="tag">${cp.readyForPromotionCheck ? "達換冠審核門檻" : "累積確認中 · 正式建議鎖定 V9.0"}</span>
      </div>
      <div class="prospective-metrics">
        ${v10Clean ? `<span class="dual-kpi is-v10"><strong>V10.1 影子（${v10Clean.raceCount}場）</strong> LL ${Number(v10Clean.winLogLoss).toFixed(4)}（Δ ${Number(v10Clean.deltaWinLogLoss) >= 0 ? "+" : ""}${Number(v10Clean.deltaWinLogLoss).toFixed(4)}）· Top1 ${(v10Clean.top1 * 100).toFixed(1)}% · Top3 ${(v10Clean.top3 * 100).toFixed(1)}%</span>` : ""}
        ${Number.isFinite(cs.winLogLoss) ? `<span class="dual-kpi"><strong>V9.0 主力（${cs.raceCount}場）</strong> LL ${Number(cs.winLogLoss).toFixed(4)} · Top1 ${(cs.top1 * 100).toFixed(1)}% · Top3 ${(cs.top3 * 100).toFixed(1)}%</span>` : ""}
      </div>
    </section>`;
  }
  function renderOverviewDualTable(meetingAdvice) {
    const mv = window.GuayanModelView;
    if (!mv?.buildMeetingOverview || !data.races?.length) return "";
    const v9Art = window.V8_PROSPECTIVE_REGISTRY?.[meetingDate] || null;
    const v10Art = window.V10_SHADOW_REGISTRY?.[meetingDate] || null;
    const v991Art = window.V991_PROSPECTIVE_REGISTRY?.[meetingDate] || null;
    if (!v9Art && !v10Art && !v991Art) return "";
    const ov = mv.buildMeetingOverview({
      meetingDate,
      meeting: data,
      v9: v9Art,
      v10Shadow: v10Art,
      v991: v991Art,
      liveAdjust: window.LIVE_ADJUST_REGISTRY?.[meetingDate] || null,
      officialGear: window.OFFICIAL_GEAR_REGISTRY?.[meetingDate] || null,
      rankingEngine: engine,
    });
    if (!ov.races.length) return "";
    const filter = state.overviewFilter || "all";
    const visible = ov.races.filter((r) => {
      if (filter === "dual_agree") return r.isDualAgree;
      if (filter === "dual_div") return r.isDualDivergent;
      return true;
    });
    const ag = ov.agreement.dual;
    const v10Lbl = activeShadowShort();
    const v9Lbl = activeChampionShort();
    const filterBtns = [
      ["all", `全部 (${ov.races.length})`],
      ["dual_agree", `雙核一致 (${ag.agree})`],
      ["dual_div", `雙核分歧 (${Math.max(0, ag.eligible - ag.agree)})`],
    ];
    const v991Rows = ov.races.filter((r) => r.v991Pick1);
    const hasDual = Boolean(v9Art || v10Art);
    return `<section class="panel dual-overview-panel" aria-label="全日雙核首選概覽">
      <div class="panel-head">
        <div>
          <h3>全日雙核首選概覽（${esc(v10Lbl)} × ${esc(v9Lbl)}）</h3>
          <p class="panel-note">${ag.eligible ? `雙核首選一致 ${ag.agree}/${ag.eligible} 場 · 分歧 ${ag.eligible - ag.agree} 場（一致度非命中率）` : "顯示本賽日可用之因果模型首選"}</p>
        </div>
        <div class="advice-tabs" role="group" aria-label="雙核一致篩選">
          ${filterBtns.map(([k, lbl]) => `<button type="button" class="advice-tab-btn${filter === k ? " active" : ""}" data-action="overview-filter" data-filter="${k}" aria-pressed="${filter === k}">${esc(lbl)}</button>`).join("")}
        </div>
      </div>
      <div class="table-wrap">
        <table class="dual-overview-table">
          <thead><tr>
            <th>場次</th>
            <th class="dual-v10-th">${esc(v10Lbl)} 首選（最強影子）</th>
            <th>${esc(v9Lbl)} 首選（正式主力）</th>
            <th>雙核狀態</th>
            <th>操試紅燈</th>
            <th>cal-v2.1 建議</th>
          </tr></thead>
          <tbody>${visible.map((r) => {
            const v10Txt = r.v10Top1 ? `#${r.v10Top1.no} ${r.v10Top1.name} (${(r.v10Top1.pWin * 100).toFixed(1)}%)` : "未提供";
            const v9Txt = r.v9Top1 ? `#${r.v9Top1.no} ${r.v9Top1.name} (${(r.v9Top1.pWin * 100).toFixed(1)}%)` : "未提供";
            const badge = r.isDualAgree
              ? '<span class="dual-badge is-agree">雙核一致</span>'
              : r.isDualDivergent
                ? '<span class="dual-badge is-div">雙核分歧</span>'
                : '<span class="dual-badge is-neutral">單模型</span>';
            const prepRace = window.CONDITION_PREP_REGISTRY?.[meetingDate]?.races?.[String(r.raceNo)]?.runners || {};
            const reds = Object.entries(prepRace).filter(([, v]) => v?.readiness === "red").map(([no]) => `#${no}`);
            const rItems = meetingAdvice ? meetingAdvice.items.filter((i) => Number(i.raceNo) === Number(r.raceNo) && i.enabled && i.stakeHkd > 0) : [];
            const advTxt = meetingAdvice
              ? (rItems.length ? `✓ ${rItems.length} 注 · HK$${rItems.reduce((s, i) => s + i.stakeHkd, 0)}` : "觀望")
              : "—";
            return `<tr>
              <td><a class="horse-link" href="#${home}/races/${r.raceNo}">第 ${r.raceNo} 場</a></td>
              <td class="dual-v10-cell"><strong>${esc(v10Txt)}</strong></td>
              <td>${esc(v9Txt)}</td>
              <td>${badge}</td>
              <td>${reds.length ? `<span class="sig-badge rose">🔴 ${esc(reds.join(" "))}</span>` : '<span class="table-secondary">無</span>'}</td>
              <td>${esc(advTxt)}</td>
            </tr>`;
          }).join("") || '<tr><td colspan="6">此篩選下沒有場次。</td></tr>'}</tbody>
        </table>
      </div>
      ${v991Rows.length ? `<details class="gy-v991-fold"${hasDual ? "" : " open"}><summary>展開 V9.9.1 三駒輔助首選對照（折疊 · ${v991Rows.length} 場）</summary>
        <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>場次</th><th>V9.9.1 推薦三駒</th><th>第一選入前三率</th></tr></thead><tbody>
          ${v991Rows.map((r) => `<tr><td>第 ${r.raceNo} 場</td><td><strong>${esc((r.v991Pick1.pick || []).map((n) => `#${n}`).join(" · "))}</strong></td><td>#${r.v991Pick1.no} ${esc(r.v991Pick1.name)} (${(r.v991Pick1.pTop3 * 100).toFixed(1)}%)</td></tr>`).join("")}
        </tbody></table></div>
      </details>` : ""}
    </section>`;
  }
  function renderOverview() {
    const bench = getBenchmarkSummary();
    const firstRaceTable = data.races?.[0] ? getRaceModelTable(data.races[0]) : null;
    const hasV10 = Boolean(firstRaceTable?.models?.v10?.ok);
    const hasV9 = Boolean(firstRaceTable?.models?.v9?.ok);
    const v10Lbl = activeShadowShort();
    const v9Lbl = activeChampionShort();
    const overviewModelLabel = hasV10 && hasV9
      ? `${v10Lbl}（最強影子）× ${v9Lbl}（正式主力）雙核`
      : hasV9
      ? `${v9Lbl} 正式主力模型`
      : firstRaceTable?.models?.v991?.ok
      ? "V9.9.1 三駒研究視圖"
      : "排位資料與觀測權重";
    const latestBench = bench.latest;
    const meetingAdvice = computeMeetingAdviceForClassic();
    return `<section class="hero">
      <div class="hero-copy"><div class="hero-kicker">${esc(venue)} · ${esc(data.source.course)} · ${esc(meetingDate)}</div>
        <h2>雙核對照，<br>每一個訊號都有依據。</h2>
        <p>以實測最強影子 ${esc(v10Lbl)} 並列正式冠軍 ${esc(v9Lbl)}，結合操試紅綠燈、首次配備、官方試閘與盤口去水檢驗。</p>
        <div class="notice">資料截點：${esc(data.source.capturedAt)}。${esc(researchNotice())}</div>
      </div>
      <div class="hero-side"><div class="eyebrow">DUAL-CORE RESEARCH DESK</div><div class="hero-counts"><div><strong>${data.races.length}</strong><span>場${esc(venue)}賽事</span></div><div><strong>${entryCount}</strong><span>匹正選馬快照</span></div></div><p class="panel-note">可外部請求 · 但不連接真實投注<br>${data.source.status === "public_racecard_html_imported" ? "公開排位表 HTML 本機快取 · 無分段明細" : "PDF 文字層核對 · 圖像跑法待覆核"}</p></div>
      </section>
      ${renderProspectiveBanner()}
      <div class="toolbar"><div><div class="eyebrow">MEETING OVERVIEW</div><h3>${esc(meetingDate)} · ${esc(venue)} · ${data.races.length} 場</h3></div><span class="toolbar-label">${esc(overviewModelLabel)}</span></div>
      ${renderClassicOverviewAdvicePanel(meetingAdvice)}
      ${renderOverviewDualTable(meetingAdvice)}
      <div data-v102>${classicDiagnostics()}</div>
      ${renderWetRunnersFinder()}
      <section class="race-grid">${data.races.map((race) => {
        const result = engine.analyze(race, "normal", { asOf: data.source.capturedAt });
        const activeModel = getActiveModelView(race);
        const mvTable = getRaceModelTable(race);
        const viewMode = resolveDualViewMode(mvTable);
        const isTop3Model = viewMode === "none" && activeModel.status === "top3";
        const topRows = getPrimaryRunnerRows(race, result, activeModel).slice(0, 3);
        const usingModel = viewMode !== "none" || isTop3Model;
        const latest = latestMarketQuotes(race);
        const nameNorm = String(race.name || "").replace(/\s+/g, "");
        const hasClassAndDistInTitle = race.className && nameNorm.includes(String(race.className).replace(/\s+/g, "")) && nameNorm.includes(`${race.distance}米`);
        const metaTags = hasClassAndDistInTitle
          ? `<span class="tag muted">${esc(race.track || data.source.course || venue)}</span><span class="tag muted">${race.entries.length} 匹</span>`
          : `<span class="tag">${esc(race.className)}</span><span class="tag muted">${race.distance} 米</span>`;
        const raceAdviceItems = meetingAdvice ? meetingAdvice.items.filter((i) => Number(i.raceNo) === Number(race.no) && i.enabled && i.stakeHkd > 0) : [];
        const raceAdviceStake = raceAdviceItems.reduce((s, i) => s + i.stakeHkd, 0);
        const hasFill = meetingAdvice?.raceSummaries.find(r => r.raceNo === race.no)?.hasFillObservation;
        const raceAdviceStrip = meetingAdvice
          ? (raceAdviceItems.length
            ? `<div class="classic-race-advice-strip is-bet"><strong>✓ 核心出擊 ${raceAdviceItems.length} 注 · HK$${raceAdviceStake}</strong><span>${esc(raceAdviceItems.map((i) => `[${i.poolLabel}] ${i.selectionText}`).join(" · "))}</span></div>`
            : `<div class="classic-race-advice-strip is-skip"><span>cal-v2.1 觀望${hasFill ? ' · <b class="classic-tier-badge is-fill">補位觀察 $0</b>' : ""}</span></div>`)
          : "";
        const dualTag = mvTable?.models?.v10?.ok && mvTable?.models?.v9?.ok
          ? (mvTable.models.v10.top1No === mvTable.models.v9.top1No ? `${v10Lbl}×${v9Lbl} 共識` : `${v10Lbl}×${v9Lbl} 分歧`)
          : mvTable?.models?.v9?.ok ? `${v9Lbl} 齊備` : isTop3Model ? "V9.9.1 三駒" : "僅排位資料";
        return `<article class="race-card"><div class="race-head"><div class="race-no">${String(race.no).padStart(2, "0")}</div><span class="race-time">${esc(race.time)}</span></div>
          <h3 class="race-name">${esc(race.name)}</h3><div class="race-meta">${metaTags}<span class="tag ${usingModel ? "" : "muted"}">${esc(dualTag)}</span></div>
          <hr class="card-rule"><div class="mini-list">${topRows.map((row, i) => {
            const badge = (label, value) => `<span class="odds-badge"><b>${label}</b> ${Number.isFinite(value) ? Number(value).toFixed(2) : "—"}</span>`;
            const rankNum = usingModel ? (row.modelRank || i + 1) : (i + 1);
            const rightMetric = usingModel && row.modelRow
              ? isTop3Model ? `${(row.modelRow.pTop3 * 100).toFixed(1)}%` : `${(row.modelRow.pWin * 100).toFixed(1)}%`
              : `${scoreText(row.item.observedWeight)}%`;
            const subPair = row.mvRow && Number.isFinite(row.mvRow.pV10Raw) && Number.isFinite(row.mvRow.pV9Raw)
              ? `<span class="odds-badge is-v9-sub"><b>${esc(v9Lbl)}</b> ${(row.mvRow.pV9Raw * 100).toFixed(1)}%</span>`
              : "";
            return `<div class="mini-row"><span class="rank-pill ${i ? "alt" : ""}" title="第 ${rankNum} 選">${rankNum}</span><div class="mini-runner"><div class="mini-runner-title"><span class="mini-saddle-no">#${row.no}</span><span class="mini-horse-name">${esc(row.name)}</span></div><div class="odds-badges">${badge("獨贏", latest[`WIN:${row.no}`]?.quote?.value?.value)}${badge("位置", latest[`PLA:${row.no}`]?.quote?.value?.value)}${subPair}</div></div><span class="mini-score">${rightMetric}</span></div>`;
          }).join("") || '<p class="panel-note">暫無可用預測資料。</p>'}</div>
          ${raceAdviceStrip}
          <a class="card-action" href="#${racePath(race)}">開啟第 ${race.no} 場雙核工作台 <span aria-hidden="true">↗</span></a></article>`;
      }).join("")}</section>
      <details class="panel benchmark-panel benchmark-drawer">
        <summary class="benchmark-summary">
          <div class="benchmark-summary-left">
            <span class="eyebrow">MODEL BENCHMARK</span>
            <strong>最強影子 V10.1（LL 2.1257）· 正式冠軍 ${esc(v9Lbl)}（LL ${bench.v8.winLogLoss.toFixed(4)}）</strong>
          </div>
          <span class="tag muted">展開驗證明細 ▾</span>
        </summary>
        <div class="benchmark-drawer-body">
          <div class="panel-head"><div><div class="eyebrow">WALK-FORWARD OOS BENCHMARK</div><h3>雙核彩池模型驗證摘要（${esc(bench.raceCount)} 場滾動樣本外）</h3></div><span class="tag">${esc(bench.protocol)}</span></div>
          <div class="context-strip">${[
            ["最強影子 V10.1 TrialV3", "WIN LL 2.1257（vs V9.0 -0.0204, Holm p=0.0005）· Top-1 27.84% / Top-3 55.17%"],
            [`正式主力 ${v9Lbl}`, `WIN LL ${bench.v8.winLogLoss.toFixed(4)} · Top-1 ${(bench.v8.top1 * 100).toFixed(1)}% / Top-3 ${(bench.v8.top3 * 100).toFixed(1)}%`],
            [`${v9Lbl} 連贏 Top-6 覆蓋`, `${(bench.v8.qinTop6 * 100).toFixed(2)}%`],
            [`${v9Lbl} WIN / PLA 平注對 17.5% 抽水`, `WIN +${(bench.v8.flatWinTop1LiftVsTakeout * 100).toFixed(2)}% · PLA +${(bench.v8.flatPlaTop1LiftVsTakeout * 100).toFixed(2)}%`],
            ["換冠紀律門檻", "V10.1 須累積 30 賽日 / 300 場乾淨賽前鎖定方切換 cal-v2.1 正式依據"],
          ].map(([k, v]) => `<div class="context-item"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}</div>
          <details class="gy-v991-fold" style="margin-top:10px"><summary>檢視折疊輔助模型 V9.9.1 三駒驗證（${latestBench.n.toLocaleString("en-US")} 場）</summary>
            <p class="panel-note" style="margin-top:6px">V9.9.1 專職排位三駒組合：全中三甲 ${latestBench.allThree} 場（${(latestBench.allThreeRate * 100).toFixed(2)}%）、至少中兩匹 ${latestBench.atLeastTwo.toLocaleString("en-US")} 場（${(latestBench.atLeastTwoRate * 100).toFixed(2)}%）。${esc(latestBench.caveat)}</p>
          </details>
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
  function adviceComboKey(pool, horses) {
    const ordered = ["FCT", "TCE"].includes(pool);
    const numbers = ordered ? horses.map((item) => item.entry.no) : horses.map((item) => item.entry.no).sort((a, b) => a - b);
    return `${ordered ? "ordered" : "combo"}-${numbers.join("-")}`;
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
  // The classic selector loads the card, V9, V9.9.1 and context. Resolve only
  // the additional packaged overlays used by the workbench, never another day.
  let adviceReady = false;
  let classicMarketReloadPromise = null, classicMarketReloadCounter = 0;
  function loadFreshClassicMarketScript(src) {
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
  function reloadClassicMarketAssets(date) {
    if (classicMarketReloadPromise) return classicMarketReloadPromise;
    const stamp = `${Date.now()}-${++classicMarketReloadCounter}`;
    const targets = [
      `assets/data/context-${date}.js?live=${stamp}`,
      `assets/data/odds-flow-${date}.js?live=${stamp}`,
      `assets/data/live-adjust-${date}.js?live=${stamp}`,
    ];
    classicMarketReloadPromise = Promise.all(targets.map(loadFreshClassicMarketScript))
      .then((results) => results.some(Boolean) && window.MeetingSelector?.requestedDate?.() === date)
      .catch(() => false)
      .finally(() => { classicMarketReloadPromise = null; });
    return classicMarketReloadPromise;
  }
  async function refreshLiveSavedAdvice() {
    if (adviceReady && window.MeetingSelector?.requestedDate?.() === meetingDate) {
      await reloadClassicMarketAssets(meetingDate);
    }
    refreshSavedAdvice();
  }
  const liveAssetRefresh = typeof location !== "undefined" && /^https?:$/.test(location.protocol);
  const scheduleAdvice = window.GuayanBettingAdvice?.createAdviceRefresh?.(window, liveAssetRefresh ? refreshLiveSavedAdvice : refreshSavedAdvice, liveAssetRefresh
    ? { retryMs: 15000, enabled: () => adviceReady && window.MeetingSelector?.requestedDate?.() === meetingDate }
    : undefined);
  async function loadAdviceOverlays() {
    const meta = window.MeetingSelector?.getMeeting?.(meetingDate);
    if (!meta?.hasV8Prospective || !window.GuayanBettingAdvice ||
        window.MeetingSelector.requestedDate?.() !== meetingDate) return;
    const load = (prefix, suffix = meetingDate) => new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = `assets/data/${prefix}-${suffix}.js`;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
    // Optional research data must not delay formal advice or reset a ticket draft.
    const refreshDiagnostics = () => {
      if (window.MeetingSelector.requestedDate() !== meetingDate) return;
      const slot = root.querySelector?.("[data-v102]");
      if (!slot) return;
      const open = slot.firstElementChild?.open;
      slot.innerHTML = classicDiagnostics(currentRace()?.no);
      if (open && slot.firstElementChild) slot.firstElementChild.open = true;
    };
    if (!window.PROSPECTIVE_CONFIRMATION) load("prospective-confirmation", "v1").then(refreshDiagnostics);
    const shadow = load("v10-full-shadow").then((ok) => ok || load("v10-shadow"));
    const overlays = meta.hasContext ? [
      load("live-adjust"), load("odds-flow"), load("condition-prep"),
      window.BARRIER_TRIALS_REGISTRY?.[meetingDate] ? Promise.resolve(true) : load("barrier-trials"),
    ] : [];
    await Promise.all([shadow, ...overlays]);
    adviceReady = Boolean(meta.hasContext);
    if (window.MeetingSelector.requestedDate() === meetingDate) {
      refreshDiagnostics();
      if (route().path === "/research/tickets" || dialog.open) return refreshSavedAdvice();
      if (!adviceReady) return;
      const race = currentRace();
      if (race) refreshAdviceCard(race);
      else render();
    }
  }

  function classicDiagnostics(raceNo, horseNo) {
    const lines = window.GuayanBettingAdvice?.formatV102Diagnostics?.({
      date: meetingDate, meeting: data, postrace: state.postrace.snapshot,
      v9: window.V8_PROSPECTIVE_REGISTRY?.[meetingDate],
      v10Shadow: window.V10_SHADOW_REGISTRY?.[meetingDate],
    }, { raceNo, horseNo, confirmation: window.PROSPECTIVE_CONFIRMATION });
    return lines?.length ? `<details class="v102-diagnostics">
      <summary>V10.2 研究診斷 · 唯讀 $0 · 不納入正式計劃</summary>
      ${lines.map(line => `<p>${esc(line)}</p>`).join("")}</details>` : "";
  }

  const advicePrefsKey = `guayan_advice_v1_${meetingDate}`;
  function classicAdvicePrefs() {
    const prefs = { totalBudget: 500, mode: "tiered", minRaces: 5, disabledIds: {} };
    try {
      const saved = JSON.parse(window.localStorage?.getItem(advicePrefsKey) || "{}");
      if (Number.isFinite(Number(saved.budget)) && Number(saved.budget) >= 50)
        prefs.totalBudget = Math.min(50000, Math.floor(Number(saved.budget)));
      if (["flat", "tiered", "capped"].includes(saved.mode)) prefs.mode = saved.mode;
      if ([0, 3, 5, 7].includes(Number(saved.minRaces))) prefs.minRaces = Number(saved.minRaces);
      if (!saved.inherited && saved.disabledIds && typeof saved.disabledIds === "object") prefs.disabledIds = saved.disabledIds;
    } catch { /* Storage is optional on file://. */ }
    return prefs;
  }
  function saveClassicAdvicePrefs(patch = {}) {
    const cur = classicAdvicePrefs();
    const nextBudget = patch.totalBudget != null
      ? Math.min(50000, Math.max(50, Math.floor(Number(patch.totalBudget) || cur.totalBudget)))
      : cur.totalBudget;
    const nextMode = ["flat", "tiered", "capped"].includes(patch.mode) ? patch.mode : cur.mode;
    const nextMinRaces = [0, 3, 5, 7].includes(Number(patch.minRaces)) ? Number(patch.minRaces) : cur.minRaces;
    const nextDisabled = patch.disabledIds != null ? patch.disabledIds : cur.disabledIds;
    try {
      window.localStorage?.setItem(advicePrefsKey, JSON.stringify({
        budget: nextBudget,
        mode: nextMode,
        minRaces: nextMinRaces,
        disabledIds: nextDisabled,
        inherited: false,
      }));
    } catch { /* Storage is optional on file://. */ }
  }
  function formatClassicSignedEv(ev) {
    if (!Number.isFinite(ev)) return "—";
    const pct = ev * 100;
    return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
  }
  function computeMeetingAdviceForClassic() {
    const eng = window.GuayanBettingAdvice;
    if (!adviceReady || !eng?.prepareUiAdviceInput || window.MeetingSelector.requestedDate() !== meetingDate) return null;
    const input = eng.prepareUiAdviceInput({
      date: meetingDate, meeting: data, context: window.MARKET_CONTEXT,
      v9: window.V8_PROSPECTIVE_REGISTRY?.[meetingDate],
      v10Shadow: window.V10_SHADOW_REGISTRY?.[meetingDate] ?? null,
      v991: window.V991_PROSPECTIVE_REGISTRY?.[meetingDate] ?? null,
      liveAdjust: window.LIVE_ADJUST_REGISTRY?.[meetingDate] ?? null,
      oddsFlow: window.ODDS_FLOW_REGISTRY?.[meetingDate] ?? null,
      conditionPrep: window.CONDITION_PREP_REGISTRY?.[meetingDate] ?? null,
    });
    if (!input) {
      scheduleAdvice?.(null);
      return null;
    }
    try {
      const prefs = classicAdvicePrefs();
      const raw = eng.buildMeetingAdvicePlan(input, { minPlayableRaces: prefs.minRaces });
      scheduleAdvice?.(raw);
      if (raw.date !== meetingDate || raw.shadowOnly || raw.calibration?.version !== eng.CALIBRATION_V2.version) return null;
      let plan = eng.allocateStakes(raw, prefs);
      const post = window.POSTRACE_DATA && window.POSTRACE_DATA.date === meetingDate ? window.POSTRACE_DATA : null;
      if (post && typeof eng.settleAdvicePlan === "function") {
        plan = eng.settleAdvicePlan(plan, post);
      }
      const snapshotPreview = typeof eng.buildSnapshotPreviewPlan === "function"
        ? eng.buildSnapshotPreviewPlan(input, { totalBudget: prefs.totalBudget, mode: prefs.mode })
        : null;
      if (snapshotPreview) plan = { ...plan, snapshotPreview };
      return plan;
    } catch { return null; }
  }
  function classicQuoteNotice(text) {
    return text ? `<p class="panel-note" role="status">${esc(text)}</p>` : "";
  }
  function formatClassicSnapshotHkTime(iso) {
    if (!iso) return "—";
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "—";
    const d = new Date(ms + 8 * 3600000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }
  function formatClassicSnapshotRange(preview) {
    const e = formatClassicSnapshotHkTime(preview?.snapshotRange?.earliest);
    const l = formatClassicSnapshotHkTime(preview?.snapshotRange?.latest);
    if (e === "—" && l === "—") return "最新快照";
    return e === l ? e : `${e}–${l}`;
  }
  function renderClassicSnapshotPreview(plan, raceNo = null) {
    const preview = plan?.snapshotPreview;
    if (!preview || !preview.isSnapshotPreview) return "";
    const items = raceNo == null
      ? (preview.items || [])
      : (preview.items || []).filter((row) => Number(row.raceNo) === Number(raceNo));
    if (raceNo != null && !items.length) return "";
    const rangeTxt = raceNo == null
      ? formatClassicSnapshotRange(preview)
      : formatClassicSnapshotHkTime(preview.raceSnapshotAt?.[raceNo]);
    const openAttr = (raceNo == null ? !(plan.items || []).length : true) ? " open" : "";
    const summaryLabel = raceNo == null
      ? `最新快照基準預覽（唯讀參考 · 非即時下單價 · 快照 ${rangeTxt} · ${preview.betRaceCount} 場 / ${preview.items.length} 注達標）`
      : `本場最新快照基準預覽（唯讀參考 · 快照 ${rangeTxt} · 非即時下單價）`;
    const listHtml = items.length
      ? `<div class="classic-preview-list">${items.map((row) => {
          const beTxt = Number.isFinite(row.odds) && row.odds > 1 ? ` · 打和 ${(100 / row.odds).toFixed(1)}%` : "";
          return `<div class="classic-preview-row">
            <span class="tag">R${String(row.raceNo).padStart(2, "0")} ${esc(row.poolLabel)}</span>
            <span class="classic-advice-main"><strong>${esc(row.selectionText)} <span class="classic-tier-badge is-preview">快照預覽</span></strong><small>快照 ${esc(formatClassicSnapshotHkTime(row.snapshotAt))} · ${Number.isFinite(row.odds) ? `${row.odds.toFixed(1)}x` : "—"} · 校準 ${(row.pModel * 100).toFixed(1)}%${beTxt} · EV ${formatClassicSignedEv(row.ev)}</small></span>
            <strong class="classic-preview-amt">參考 HK$${row.stakeHkd}</strong>
          </div>`;
        }).join("")}</div>`
      : `<p class="panel-note">依最新快照（${esc(rangeTxt)}）試算，目前亦無達標 ~3x 正 EV 參考注項。</p>`;
    return `<details class="advice-preview-details"${openAttr} aria-label="最新快照基準預覽（唯讀參考）">
      <summary>${esc(summaryLabel)}</summary>
      <p class="panel-note">因即時報價超過 180 秒，正式區已暫停；以下以最新快照沿用相同 cal-v2.1 引擎（V9.0 主力鎖定）試算（參考投入 HK$${preview.totalStakedHkd}／預算 HK$${preview.budget}），僅供盤前參考、不計入正式注單。開跑前請重整確認 180 秒內即時賠率。</p>
      ${listHtml}
    </details>`;
  }
  function classicFillControls() {
    const current = classicAdvicePrefs().minRaces;
    return `<div class="advice-tabs" role="group" aria-label="核心及補位觀察目標場次，補位不佔預算">${[0, 3, 5, 7].map(n =>
      `<button type="button" class="advice-tab-btn ${current === n ? "active" : ""}" aria-pressed="${current === n}" data-action="classic-advice-min-races" data-min-races="${n}">${n ? `觀察補至 ${n} 場` : "純嚴選"}</button>`).join("")}</div>`;
  }
  function activeClassicAdvice(row) {
    return window.GuayanBettingAdvice?.isOfficialItem?.(row) && row.enabled && row.stakeHkd > 0;
  }
  function renderClassicOverviewAdvicePanel(plan) {
    if (!plan) return "";
    const eng = window.GuayanBettingAdvice;
    const cal = plan.calibration || eng?.CALIBRATION_V2 || { shortLabel: "cal-v2.1 穩健 ~3x", qinMaxOdds: 6.5 };
    const calLabel = cal.shortLabel || "cal-v2.1 穩健 ~3x";
    const calSummary = eng?.formatCalibrationSummaryText ? eng.formatCalibrationSummaryText(cal) : "";
    const modeDefs = [["flat", "平注 1u"], ["tiered", "信心分級 1u–2u"], ["capped", "保守封頂"]];
    const itemsHtml = plan.items.length
      ? `<div class="classic-advice-list">${plan.items.map((row) => {
        const beTxt = Number.isFinite(row.odds) && row.odds > 1 ? ` · 打和 ${(100 / row.odds).toFixed(1)}%` : "";
        const tierBadge = '<span class="classic-tier-badge is-core">核心正EV</span>';
        return `<label class="classic-advice-row${row.enabled ? "" : " is-disabled"}">
          <input type="checkbox" data-classic-advice-toggle="${esc(row.id)}" ${row.enabled ? "checked" : ""}>
          <span class="tag">R${String(row.raceNo).padStart(2, "0")} ${esc(row.poolLabel)}</span>
          <span class="classic-advice-main"><strong>${esc(row.selectionText)} ${tierBadge}</strong><small>${Number.isFinite(row.odds) ? `${row.odds.toFixed(1)}x` : "—"} · 校準 ${(row.pModel * 100).toFixed(1)}%${beTxt} · EV ${formatClassicSignedEv(row.ev)}</small></span>
          <strong class="advice-stake-amt">${row.enabled ? `HK$${row.stakeHkd}` : "$0"}</strong>
        </label>`;
      }).join("")}</div>`
      : `<p class="panel-note">目前全日無達標 ~3x 正 EV 注項（嚴守風控：寧缺勿濫，建議觀望）。</p>`;
    const watch = Array.isArray(plan.watchlist) ? plan.watchlist : [];
    const ss = plan.settlementSummary;
    const settledHtml = ss?.settledCount > 0
      ? `<span class="tag">賽後實績 ${ss.wonCount}/${ss.settledCount} 中 · ${ss.netProfitHkd >= 0 ? "+" : ""}HK$${ss.netProfitHkd}（ROI ${ss.roiPct >= 0 ? "+" : ""}${ss.roiPct}%）</span>`
      : "";
    const tierCountsTxt = plan.fillRaceCount > 0 ? `<span class="classic-tier-badge is-fill">另有 ${plan.fillRaceCount} 場補位觀察 $0</span>` : "";
    return `<section class="panel advice-studio classic-overview-advice" id="classic-overview-advice" aria-label="全日正式投注建議">
      <div class="advice-studio-inner">
        <div class="advice-head-row">
          <div>
            <h3>全日正式投注建議 · ${esc(calLabel)}</h3>
            ${calSummary ? `<p class="panel-note">${esc(calSummary)}</p>` : ""}
            ${classicQuoteNotice(plan.quoteNotice)}
          </div>
          <div class="classic-advice-actions">
            <button type="button" class="primary-btn" data-action="copy-full-advice-slip">複製全日注單</button>
            <button type="button" class="ghost-btn" data-action="reset-classic-advice">重設勾選</button>
            <a class="ghost-btn" href="workbench.html?meeting=${encodeURIComponent(meetingDate)}">新版工作台 ↗</a>
          </div>
        </div>
        <div class="classic-advice-controls">
          <label class="advice-ctrl">總預算 HK$ <input type="number" id="classic-advice-budget" class="select" min="50" max="50000" step="50" value="${plan.budget}" style="width:96px"></label>
          <div class="advice-tabs" role="group" aria-label="注碼分配模式">${modeDefs.map(([m, label]) => `<button type="button" class="advice-tab-btn ${plan.mode === m ? "active" : ""}" aria-pressed="${plan.mode === m}" data-action="classic-advice-mode" data-mode="${m}">${label}</button>`).join("")}</div>
          ${classicFillControls()}
          <span class="tag">出擊 ${plan.betRaceCount} 場 / ${plan.activeCount} 注（投入 HK$${plan.totalStakedHkd} · 保留 HK$${plan.unspentReserveHkd}）</span>${tierCountsTxt}
          ${settledHtml}
        </div>
        ${itemsHtml}
        ${renderClassicSnapshotPreview(plan)}
        ${watch.length ? `<details class="advice-watch-details"><summary>待核驗／避險候補（HK$0 · 共 ${watch.length} 組）</summary>
          <ul>${watch.map((w) => `<li>R${String(w.raceNo).padStart(2, "0")} [${esc(w.poolLabel)}] ${esc(w.selectionText)} · ${esc(w.reasons.join(" · "))}</li>`).join("")}</ul></details>` : ""}
      </div>
    </section>`;
  }

  function computeRaceAdviceSummary(race) {
    const plan = computeMeetingAdviceForClassic();
    if (!plan) return null;
    const here = row => Number(row.raceNo) === Number(race.no);
    const summary = plan.raceSummaries.find(here);
    if (!summary) return null;
    const items = plan.items.filter(row => here(row));
    return { plan, summary, items, watch: plan.watchlist.filter(here) };
  }

  function renderModelResearch(race) {
    const mvTable = getRaceModelTable(race);
    const model = getActiveModelView(race);
    const entryByNo = new Map(race.entries.map((e) => [String(engine.fact(e, "no")), e]));
    const v10Lbl = activeShadowShort();
    const v9Lbl = activeChampionShort();
    const hasV10 = Boolean(mvTable?.models?.v10?.ok);
    const hasV9 = Boolean(mvTable?.models?.v9?.ok);
    const hasDual = hasV10 && hasV9;
    const v991 = mvTable?.models?.v991;
    const v991FoldHtml = v991?.ok ? (() => {
      const picks = (v991.pick || []).map((no, idx) => {
        const entry = entryByNo.get(String(no));
        const name = entry ? engine.fact(entry, "name") : `#${no}`;
        const p = v991.pTop3ByNo.get(no) ?? 0;
        return `<div class="advice-focus-item">三駒 #${idx + 1} · ${no}號 ${esc(name)} · 入前三 ${(p * 100).toFixed(1)}%</div>`;
      }).join("");
      return `<details class="gy-v991-fold"${hasV10 || hasV9 ? "" : " open"}>
        <summary>展開 V9.9.1 三駒輔助參考（折疊 · 推薦 ${(v991.pick || []).map((n) => `#${n}`).join(" · ")}）</summary>
        <div class="gy-v991-fold-body">
          <p class="panel-note">V9.9.1 專職排位三駒聯合覆蓋（不計算獨贏勝率或 Kelly 注碼），僅供連贏／位置 Q 共振對照。</p>
          <div class="advice-focus-grid">${picks}</div>
        </div>
      </details>`;
    })() : "";

    if (!hasV10 && !hasV9) {
      if (v991FoldHtml) {
        return `<section class="panel" aria-label="輔助三駒參考"><div class="advice-studio-inner">${v991FoldHtml}</div></section>`;
      }
      return `<p class="blocked">研究模型未就緒：${esc(model.reason || "缺少當日資料")}</p>`;
    }

    const viewMode = resolveDualViewMode(mvTable);
    const switchDefs = [
      ...(hasV10 ? [["v10", `${v10Lbl} 最強影子 · 2.1257`]] : []),
      ...(hasV9 ? [["v9", `${v9Lbl} 正式主力 · 2.1461`]] : []),
      ...(hasDual ? [["dual", "雙核等權參考"]] : []),
    ];
    const switcher = switchDefs.length > 1
      ? `<div class="model-switch" role="group" aria-label="雙核模型視角切換">${switchDefs.map(([k, lbl]) => (
          `<button type="button" class="model-switch-btn ${k === viewMode ? "active" : ""}" data-action="switch-model" data-model="${k}" aria-pressed="${k === viewMode}">${esc(lbl)}</button>`
        )).join("")}</div>`
      : "";
    const quoteTimes = Object.values(latestMarketQuotes(race)).map((q) => Date.parse(q?.asOf || "")).filter(Number.isFinite);
    const freshText = quoteTimes.length
      ? `賠率 ${new Date(Math.max(...quoteTimes)).toLocaleTimeString("zh-HK", { hour: "2-digit", minute: "2-digit", hour12: false })}`
      : "尚無即時賠率";
    const cutoffText = mvTable?.models?.v10?.trainingCutoff || mvTable?.models?.v9?.trainingCutoff || "—";
    const metaTitle = [
      hasV10 ? `${v10Lbl}: ${mvTable.models.v10.modelVersion || ""}` : null,
      hasV9 ? `${v9Lbl}: ${mvTable.models.v9.modelVersion || ""}` : null,
    ].filter(Boolean).join(" | ");
    const v10Top3 = hasV10 ? [...mvTable.rows].filter((r) => Number.isFinite(r.pV10Raw)).sort((a, b) => (a.v10Rank - b.v10Rank)).slice(0, 3) : [];
    const v9Top3 = hasV9 ? [...mvTable.rows].filter((r) => Number.isFinite(r.pV9Raw)).sort((a, b) => (a.v9Rank - b.v9Rank)).slice(0, 3) : [];
    const agreeCount = hasDual ? v10Top3.filter((r) => v9Top3.some((x) => x.horseNo === r.horseNo)).length : 0;
    const focusCols = [
      hasV10 ? `<div class="dual-focus-col is-v10"><h4>${esc(v10Lbl)} 前三焦點 <span class="dual-badge is-agree">最強影子</span></h4>${v10Top3.map((r) => `<div class="advice-focus-item is-v10">#${r.v10Rank} ${r.horseNo}號 ${esc(r.name)} · <strong>${(r.pV10Raw * 100).toFixed(1)}%</strong>${Number.isFinite(r.pV9Raw) ? ` <small>(${esc(v9Lbl)} ${(r.pV9Raw * 100).toFixed(1)}%)</small>` : ""}</div>`).join("")}</div>` : "",
      hasV9 ? `<div class="dual-focus-col"><h4>${esc(v9Lbl)} 前三焦點 <span class="tag muted">正式主力</span></h4>${v9Top3.map((r) => `<div class="advice-focus-item">#${r.v9Rank} ${r.horseNo}號 ${esc(r.name)} · <strong>${(r.pV9Raw * 100).toFixed(1)}%</strong>${Number.isFinite(r.pV10Raw) ? ` <small>(${esc(v10Lbl)} ${(r.pV10Raw * 100).toFixed(1)}%)</small>` : ""}</div>`).join("")}</div>` : "",
    ].filter(Boolean).join("");
    return `<section class="panel dual-research-panel"><div class="advice-head-row">
        <div><h3>雙核實力焦點 · ${esc(hasDual ? `${v10Lbl} × ${v9Lbl}` : (hasV10 ? v10Lbl : v9Lbl))}</h3><div class="advice-model-meta" title="${esc(metaTitle)}">${hasV10 ? `<span class="tag is-v10-tag">${esc(v10Lbl)} · OOS LL 2.1257</span>` : ""}${hasV9 ? `<span class="tag">${esc(v9Lbl)} · OOS LL 2.1461</span>` : ""}<span class="tag muted">cutoff ${esc(cutoffText)}</span>${hasDual ? `<span class="tag muted">前三交集 ${agreeCount}/3</span>` : ""}<span class="tag muted">${esc(freshText)}</span></div></div>
        <div class="advice-head-actions">${renderAutoWatchPill()}${switcher}</div>
      </div>
      <div class="dual-focus-grid">${focusCols}</div>
      <p class="panel-note">切換視角僅供雙核排序與檢視對照；上方 cal-v2.1 正式投注建議與注碼在 V10.1 滿 30/300 乾淨前瞻前，嚴格維持以主力冠軍 ${esc(v9Lbl)} 計算。</p>
      ${v991FoldHtml}
    </section>`;
  }

  function renderBettingAdvice(race) {
    const result = computeRaceAdviceSummary(race);
    const eng = window.GuayanBettingAdvice;
    const cal = result?.plan?.calibration || eng?.CALIBRATION_V2 || { shortLabel: "cal-v2.1 穩健 ~3x" };
    const calLabel = cal.shortLabel || "cal-v2.1 穩健 ~3x";
    const calSummary = eng?.formatCalibrationSummaryText ? eng.formatCalibrationSummaryText(cal) : "";
    const link = `<a href="workbench.html?meeting=${encodeURIComponent(meetingDate)}">新版工作台 ↗</a>`;
    const head = `<section class="panel advice-studio" id="advice-studio" aria-label="正式投注建議">
      <div class="advice-studio-inner"><div class="advice-head-row"><div><h3>正式投注建議 · ${esc(calLabel)}</h3>${calSummary ? `<p class="panel-note">${esc(calSummary)}</p>` : ""}</div>${link}</div>`;
    if (!result) return `${head}<p class="blocked">本賽日資料不齊或尚未載入，不提供正式注碼。</p></div></section>`;
    const { plan, summary, items, watch } = result;
    const activeItems = items.filter(activeClassicAdvice);
    const modeDefs = [["flat", "平注 1u"], ["tiered", "信心分級"], ["capped", "保守封頂"]];
    const heatStrip = `<nav class="meeting-heat-strip" aria-label="全日正式建議">${plan.raceSummaries.map(r => {
      const current = r.raceNo === race.no;
      const raceActive = plan.items.filter(i => i.raceNo === r.raceNo && i.enabled && i.stakeHkd > 0);
      const count = raceActive.length;
      return `<button type="button" class="heat-pill ${count ? "ready" : r.hasFillObservation ? "fill" : "hold"}${current ? " current" : ""}" data-action="jump-race" data-race="${r.raceNo}" aria-current="${current ? "page" : "false"}"><strong>R${r.raceNo}</strong><span>${count ? `${count} 注` : r.hasFillObservation ? "觀望 $0" : r.status === "skip" ? "觀望" : "未分配"}</span></button>`;
    }).join("")}</nav>`;
    const tabsHtml = `<div class="advice-tabs" role="group" aria-label="彩池篩選">${["picks", "WIN", "PLA", "QIN", "QPL"].map(key =>
      `<button type="button" class="advice-tab-btn ${key === state.adviceTab ? "active" : ""}" aria-pressed="${key === state.adviceTab}" data-action="select-advice-tab" data-advice-tab="${key}">${key === "picks" ? "全部" : key}</button>`
    ).join("")}</div>`;
    const visible = row => state.adviceTab === "picks" || row.pool === state.adviceTab;

    const cards = items.filter(visible).map(row => {
      const beTxt = Number.isFinite(row.odds) && row.odds > 1 ? ` vs 打和 ${(100 / row.odds).toFixed(1)}%` : "";
      const tierBadge = '<span class="classic-tier-badge is-core">核心正EV</span>';
      return `<article class="advice-pick-card${row.enabled ? "" : " is-disabled"}">
      <div class="advice-pick-top">
        <label class="classic-advice-check"><input type="checkbox" data-classic-advice-toggle="${esc(row.id)}" ${row.enabled ? "checked" : ""}> <strong>${esc(row.poolLabel)} ${esc(row.selectionText)} ${tierBadge}</strong></label>
        <strong class="advice-stake-amt">${row.enabled ? `HK$${row.stakeHkd}` : "$0"}</strong>
      </div>
      <div class="advice-pick-metrics">校準機率 ${(row.pModel * 100).toFixed(1)}%${beTxt} · 賠率 ${row.odds.toFixed(1)}x · 真實 EV ${formatClassicSignedEv(row.ev)}</div>
      <div class="advice-pick-foot">${esc(row.reasons.join(" · "))}${activeClassicAdvice(row) ? `
        <button type="button" class="sig-action-btn" data-action="advice-to-ticket" data-item-id="${esc(row.id)}">帶入模擬注單</button>` : ""}</div>
    </article>`;
    }).join("");
    const pending = watch.filter(visible);
    return `${head}<div class="classic-advice-controls">
      <label class="advice-ctrl">研究本金 HK$ <input type="number" id="classic-advice-budget" class="select" min="50" max="50000" step="50" value="${plan.budget}" style="width:96px"></label>
      <div class="advice-tabs" role="group" aria-label="注碼分配模式">${modeDefs.map(([m, label]) => `<button type="button" class="advice-tab-btn ${plan.mode === m ? "active" : ""}" aria-pressed="${plan.mode === m}" data-action="classic-advice-mode" data-mode="${m}">${label}</button>`).join("")}</div>
      ${classicFillControls()}
      <span>全日研究本金 HK$${plan.budget} · 已分配 HK$${plan.totalStakedHkd} · 保留 HK$${plan.unspentReserveHkd}</span>
    </div>
      ${classicQuoteNotice(summary.quoteFreshness?.notice)}
      ${heatStrip}<div class="advice-head-row"><strong>${activeItems.length ? `本場已分配 ${activeItems.length} 注（小計 HK$${activeItems.reduce((s, r) => s + r.stakeHkd, 0)}）` : esc(summary.skipReason || "本場未分配注碼")}</strong>
      <button type="button" class="ghost-btn" data-action="copy-advice-summary">複製本場策略摘要</button></div>
      ${tabsHtml}<div class="advice-pick-list">${cards || "此篩選下沒有正式注項"}</div>
      ${!items.length ? renderClassicSnapshotPreview(plan, race.no) : ""}
      ${pending.length ? `<details class="advice-watch-details"><summary>待核驗／避險候補（HK$0 · ${pending.length} 組）${pending.some(w => w.adviceTier === "fill") ? '<span class="classic-tier-badge is-fill">補位觀察 $0</span>' : ""}</summary>
        <ul>${pending.map(w => `<li>${esc(w.poolLabel)} ${esc(w.selectionText)} · ${esc(w.reasons.join(" · "))}</li>`).join("")}</ul></details>` : ""}
      </div></section>`;
  }
  function refreshAdviceCard(race) {
    const studio = document.querySelector?.("#advice-studio");
    if (!studio) {
      render();
      return;
    }
    const restoreFilter = document.activeElement?.dataset?.action === "select-advice-tab";
    studio.outerHTML = renderBettingAdvice(race);
    if (restoreFilter) document.querySelector('.advice-tab-btn[aria-pressed="true"]')?.focus();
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
    const mvTable = getRaceModelTable(race);
    const viewMode = resolveDualViewMode(mvTable);
    const hasV10 = Boolean(mvTable?.models?.v10?.ok);
    const hasV9 = Boolean(mvTable?.models?.v9?.ok);
    const hasDual = hasV10 && hasV9;
    const isTop3Model = viewMode === "none" && activeModel.status === "top3";
    const useModelPrimary = viewMode !== "none" || isTop3Model;
    const v10Lbl = activeShadowShort();
    const v9Lbl = activeChampionShort();
    const defaultSort = viewMode !== "none" ? viewMode : (isTop3Model ? "model" : "no");
    const rawSort = route().params.get("sort");
    const sort = rawSort && rawSort !== "score" ? rawSort : defaultSort;
    let rows = [...analysis.allResults];
    const mvRowOf = (item) => mvTable?.byNo?.get(Number(engine.fact(item.entry, "no"))) || null;
    const sortFns = {
      v10: (a, b) => ((mvRowOf(b)?.pV10Raw ?? -Infinity) - (mvRowOf(a)?.pV10Raw ?? -Infinity)) || ((mvRowOf(b)?.pV9Raw ?? -Infinity) - (mvRowOf(a)?.pV9Raw ?? -Infinity)),
      v9: (a, b) => ((mvRowOf(b)?.pV9Raw ?? -Infinity) - (mvRowOf(a)?.pV9Raw ?? -Infinity)),
      dual: (a, b) => ((mvRowOf(b)?.dualConsensus ?? -Infinity) - (mvRowOf(a)?.dualConsensus ?? -Infinity)),
      model: (a, b) => {
        if (viewMode !== "none") {
          return (dualViewMetric(mvRowOf(b), viewMode).pWin ?? -Infinity) - (dualViewMetric(mvRowOf(a), viewMode).pWin ?? -Infinity);
        }
        if (isTop3Model) {
          const aNo = String(engine.fact(a.entry, "no"));
          const bNo = String(engine.fact(b.entry, "no"));
          return (activeModel.inclusion?.[bNo] ?? -Infinity) - (activeModel.inclusion?.[aNo] ?? -Infinity);
        }
        return (engine.fact(a.entry, "no") ?? Infinity) - (engine.fact(b.entry, "no") ?? Infinity);
      },
      weighting: (a, b) => (b.observedWeight ?? -Infinity) - (a.observedWeight ?? -Infinity),
      rating: (a, b) => (engine.fact(b.entry, "rating") ?? -Infinity) - (engine.fact(a.entry, "rating") ?? -Infinity),
      draw: (a, b) => (engine.fact(a.entry, "draw") ?? Infinity) - (engine.fact(b.entry, "draw") ?? Infinity),
      weight: (a, b) => (engine.fact(b.entry, "weight") ?? -Infinity) - (engine.fact(a.entry, "weight") ?? -Infinity),
      no: (a, b) => (engine.fact(a.entry, "no") ?? Infinity) - (engine.fact(b.entry, "no") ?? Infinity),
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
    const infoItems = [["場地", venueLabel(race.venue) || venue], ["跑道", `${surfaceLabel(race.surface) || "—"} ${race.course || ""}`], ["途程", `${race.distance} 米`], ["班次", race.className || "—"], ["開跑", race.time || "—"], ["正選", `${race.entries.length} 匹`], ["雙核覆蓋", hasDual ? `${v10Lbl} × ${v9Lbl}` : (hasV10 ? v10Lbl : hasV9 ? v9Lbl : "未齊備")], ["評分範圍", race.ratingBand == null ? "未提供" : String(race.ratingBand)], ["場地狀況", weatherForRace(race)?.officialGoing?.value || "未提供"]];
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
    const tableCols = [
      ["select", "比較"],
      ["horse", "馬號／馬名"],
      ["draw", "檔"],
      ["weight", "負磅"],
      ["rating", "評分"],
      ["form", "近績（新→舊）"],
      ["win", "獨贏"],
      ["place", "位置"],
      ["v10", `${v10Lbl} 勝率`],
      ["v9", `${v9Lbl} 勝率`],
      ["weighting", "觀測權重 / 操試"],
    ];
    const colSpanAll = tableCols.length;
    const sortOptions = [
      ...(hasV10 ? [["v10", `${v10Lbl} 勝率（最強影子）`]] : []),
      ...(hasV9 ? [["v9", `${v9Lbl} 勝率（正式主力）`]] : []),
      ...(hasDual ? [["dual", "雙核等權參考"]] : []),
      ...(isTop3Model ? [["model", "V9.9.1 入前三機率"]] : []),
      ["no", "馬號"],
      ["rating", "評分"],
      ["draw", "檔位"],
      ["weight", "負磅"],
      ["weighting", "觀測權重"],
    ];
    const activeEntries = race.entries.filter((e) => e.entryStatus !== "withdrawn");
    const debutCount = activeEntries.filter((e) => !String(engine.fact(e, "form") || "").replace(/[^0-9]/g, "").length).length;
    const redPrepCount = activeEntries.filter((e) => getConditionPrep(race.no, engine.fact(e, "no"))?.readiness === "red").length;
    const firstGearCount = activeEntries.filter((e) => /1/.test(String(getOfficialGearRunner(race, e)?.gear || e.gear || ""))).length;
    const v10Top1No = mvTable?.models?.v10?.top1No ?? null;
    const v9Top1No = mvTable?.models?.v9?.top1No ?? null;
    const dualAgreeText = hasDual
      ? (v10Top1No === v9Top1No ? `首選一致 (#${v10Top1No})` : `首選分歧 (${v10Lbl} #${v10Top1No} vs ${v9Lbl} #${v9Top1No})`)
      : (hasV10 ? `${v10Lbl} 單核` : hasV9 ? `${v9Lbl} 單核` : "待載入");
    const sidebarTagLabel = hasDual ? `${v10Lbl} × ${v9Lbl} 雙核` : (hasV10 ? v10Lbl : hasV9 ? v9Lbl : (isTop3Model ? "V9.9.1 輔助" : "排位快照"));
    const sidebarTagTitle = [
      hasV10 ? `${v10Lbl}: ${mvTable.models.v10.modelVersion || ""}` : null,
      hasV9 ? `${v9Lbl}: ${mvTable.models.v9.modelVersion || ""}` : null,
    ].filter(Boolean).join(" | ");
    const viewSwitchDefs = [
      ...(hasV10 ? [["v10", v10Lbl]] : []),
      ...(hasV9 ? [["v9", v9Lbl]] : []),
      ...(hasDual ? [["dual", "雙核等權"]] : []),
    ];
    const cutoffDisplay = mvTable?.models?.v10?.trainingCutoff || mvTable?.models?.v9?.trainingCutoff || activeModel.trainingCutoff || "—";
    return `<a class="back-link" href="#${home}">← 返回賽日總覽</a>
      ${heading(`RACE ${String(race.no).padStart(2, "0")}${race.index == null ? "" : ` · INDEX ${race.index}`}`, race.name, `${race.time} · ${race.className}${race.ratingBand == null ? "" : ` · 評分 ${race.ratingBand}`}`)}
      ${rainWarningBanner}
      <nav class="race-tabs" aria-label="場次">${data.races.map((r) => `<a href="#${racePath(r)}" ${r.no === race.no ? 'aria-current="page"' : ""}>第 ${r.no} 場</a>`).join("")}</nav>
      <div class="context-bar">
        <div class="context-pills">
          <span class="tag">${esc(venueLabel(race.venue) || venue)}</span>
          <span class="tag">${esc(`${surfaceLabel(race.surface) || "—"} ${race.course || ""}`.trim())}</span>
          <span class="tag">${esc(`${race.distance} 米`)}</span>
          <span class="tag muted">正選 ${race.entries.length} 匹</span>
          ${hasDual ? `<span class="tag ${v10Top1No === v9Top1No ? "is-v10-tag" : "muted"}">${esc(dualAgreeText)}</span>` : ""}
        </div>
        <button type="button" class="ghost-btn context-toggle" data-action="toggle-race-info" aria-expanded="${state.raceInfoExpanded ? "true" : "false"}">${state.raceInfoExpanded ? "收合賽事資訊" : "展開賽事資訊"}</button>
      </div>
      ${state.raceInfoExpanded ? `<div class="context-strip">${infoItems.map(([k, v]) => `<div class="context-item"><span>${k}</span><strong>${esc(v)}</strong></div>`).join("")}</div>` : ""}
      <div class="workspace"><section class="panel race-table-panel ${state.raceColumnsExpanded ? "columns-expanded" : ""}">
        <div class="panel-head"><div><h3>出賽表</h3><p class="panel-note">近績由新至舊；勾選 2–4 匹並列比較 · 主表以 ${esc(v10Lbl)}（最強影子）× ${esc(v9Lbl)}（正式主力）雙核並列並保留觀測權重</p></div><div class="race-controls"><button type="button" class="ghost-btn context-toggle" popovertarget="badge-legend-popover">呢啲 badge 代表咩？</button><label class="wet-check"><input type="checkbox" id="race-wet-only" ${state.raceWetOnly ? "checked" : ""}> 只看落雨經驗</label><label class="sort-label">找馬<input class="select runner-filter" id="runner-filter" type="search" value="${esc(state.runnerFilter)}" placeholder="馬號／馬名" aria-label="篩選馬匹"></label><label class="sort-label">排序<select class="select" id="sort-select">${sortOptions.map(([v, t]) => `<option value="${v}" ${sort === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label></div></div>
        <div id="badge-legend-popover" class="badge-legend" popover><span class="sig-badge green">雙核首選共識 / 減磅 / 落飛 ≥20% / 🟢 操試充足 / 快操Q5 / 新配備已試</span><span class="sig-badge amber">客串騎師 / 🟡 局部驗證 / 短途首眼罩</span><span class="sig-badge rose">▲加磅 / 🔴 欠缺對應操試 / 新配備未試警示</span><span class="sig-badge brown">落飛 ≥50%</span><span class="sig-badge blue">首距 / 🌧 濕地佳績</span><span class="sig-badge muted">觀測權重為欄位覆蓋度，非勝率</span></div>
        ${renderTwgAuditBar()}
        <div class="table-wrap" tabindex="0" role="region" aria-labelledby="race-table-caption"><table class="runner-table" id="runner-table" aria-labelledby="race-table-caption"><caption id="race-table-caption" class="sr-only">第 ${race.no} 場出賽及雙核模型評估</caption><thead><tr>${tableCols.map(([key, label], index) => {
          const sortable = ["draw", "weight", "rating", "form", "win", "place", "v10", "v9", "weighting"].includes(key);
          const effectiveSort = sort === "model" ? (hasV10 ? "v10" : "v9") : sort;
          const sortDirection = effectiveSort === key ? (["draw", "no"].includes(key) ? "ascending" : "descending") : "";
          const extraClass = [
            index < 2 ? `sticky-col sticky-${index + 1}` : "",
            key === "v10" ? "dual-v10-th" : "",
          ].filter(Boolean).join(" ");
          return `<th scope="col" data-column="${key}" data-sort-key="${key}"${sortDirection ? ` aria-sort="${sortDirection}"` : ""}${priorityColumns.has(key) ? " data-priority-column=\"true\"" : ""}${extraClass ? ` class="${extraClass}"` : ""}>${sortable ? `<button type="button" class="sort-button" data-action="sort-column" data-sort-key="${key}" aria-description="Sortable">${esc(label)}<span class="sort-indicator" aria-hidden="true"></span></button>` : esc(label)}</th>`;
        }).join("")}</tr></thead><tbody>
        ${displayRows.map((item, runnerIdx) => {
          const groupAlt = runnerIdx % 2 === 1 ? "runner-group-odd" : "runner-group-even";
          const e = item.entry;
          const rowId = eid(race, e);
          const no = engine.fact(e, "no"), name = engine.fact(e, "name"), draw = engine.fact(e, "draw"), weight = engine.fact(e, "weight"), rating = engine.fact(e, "rating"), form = engine.fact(e, "form");
          const mvRow = mvTable?.byNo?.get(Number(no)) || null;
          const prep = getConditionPrep(race.no, no);
          const officialGear = getOfficialGearRunner(race, e);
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
          const rawBadges = signals ? signals.computeRunnerBadges(race, item, { wetSummary, winSeries, trackworkGear }) : [];
          const badges = rawBadges.filter((b) => !/^(研究|結構)/.test(String(b.text || "")));
          if (officialGear?.gear && /1/.test(String(officialGear.gear))) {
            badges.unshift({ tone: "blue", text: `首佩 ${officialGear.gear}`, title: `官方配備首次變動：${officialGear.gear}` });
          }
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
          const trialView = window.GuayanBarrierTrials?.getRunnerTrials
            ? window.GuayanBarrierTrials.getRunnerTrials(window.BARRIER_TRIALS_REGISTRY?.[meetingDate], race, e, {
                meetingDate,
                windowDays: state.trialWindowDays || 60,
                venueCode: data.source?.venue || race.venue,
                gear: e.gear || "",
              })
            : null;
          const trialCount = Array.isArray(e.sameDistanceTrialWins) ? e.sameDistanceTrialWins.length : 0;
          const trialBtnLabel = trialView && trialView.status !== "unavailable"
            ? trialView.buttonLabel
            : `試閘${trialCount ? ` ${trialCount}` : ""}`;
          const trialBtn = `<button type="button" class="sig-action-btn" data-action="trial-modal" data-race="${race.no}" data-horse="${no}">${esc(trialBtnLabel)}</button>`;

          const pV10 = mvRow?.pV10Raw;
          const pV9 = mvRow?.pV9Raw;
          const v10Cell = Number.isFinite(pV10)
            ? `<strong class="dual-v10-pct">${(pV10 * 100).toFixed(1)}%</strong><span class="racecard-model-line ${mvRow.v10Rank <= 3 ? "top" : ""}">${esc(v10Lbl)} #${mvRow.v10Rank} · 公允 ${(1 / Math.max(pV10, 1e-6)).toFixed(1)}x</span>${consensusBadgeHtml(mvRow)}`
            : `<span class="table-secondary">未提供</span>`;
          const liveDeltaHtml = Number.isFinite(mvRow?.liveDeltaPp) && Math.abs(mvRow.liveDeltaPp) >= 0.05
            ? `<span class="table-secondary">臨場 ${mvRow.liveDeltaPp >= 0 ? "+" : ""}${mvRow.liveDeltaPp.toFixed(1)}pp</span>`
            : "";
          const v9Cell = Number.isFinite(pV9)
            ? `<strong>${(pV9 * 100).toFixed(1)}%</strong><span class="racecard-model-line ${mvRow.v9Rank <= 3 ? "top" : ""}">${esc(v9Lbl)} #${mvRow.v9Rank} · 公允 ${(1 / Math.max(pV9, 1e-6)).toFixed(1)}x</span>${liveDeltaHtml}`
            : `<span class="table-secondary">未提供</span>`;
          const prepHtml = prep
            ? `<span class="prep-chip is-${esc(prep.readiness || "none")}" title="${esc(prep.summary || prepLabel(prep.readiness))}">${prepEmoji(prep.readiness)} ${esc(prep.hasSwitch && prep.switches?.length ? prep.switches.slice(0, 1).map((s) => s.label).join("") : prepLabel(prep.readiness))}</span>`
            : "";
          const mainRow = `<tr class="runner-row-main ${groupAlt} ${badges.length ? "has-subrow" : ""}" data-runner-group="${esc(rowId)}"><td class="sticky-col sticky-1" data-column="select"><input type="checkbox" class="compare-check" data-id="${esc(rowId)}" aria-label="比較 ${esc(name)}" ${selection.includes(rowId) ? "checked" : ""}></td><td class="sticky-col sticky-2" data-column="horse"><button class="horse-link" data-action="horse" data-race="${race.no}" data-horse="${no}"><span class="horse-no">${esc(no)}</span> ${esc(name)}</button><span class="table-secondary"><button type="button" class="person-link" data-action="person" data-role="jockey" data-name="${esc(jName)}">${esc(jName)}</button> · <button type="button" class="person-link" data-action="person" data-role="trainer" data-name="${esc(tName)}">${esc(tName)}</button>${wetBadge ? ` · <em class="wet-tag">${esc(wetBadge)}</em>` : ""}</span></td><td data-column="draw" data-sort-value="${esc(draw)}">${esc(draw)}</td><td data-column="weight" data-sort-value="${esc(weight)}">${esc(weight)}</td><td data-column="rating" data-sort-value="${esc(rating)}">${esc(rating)}</td><td class="form" data-column="form" data-sort-value="${esc(form)}">${esc(form)}</td><td class="odds-cell" data-column="win" data-sort-value="${esc(Number(quotes[`WIN:${no}`]?.at(-1)?.quote?.value?.value ?? ""))}">${quoteCell("WIN")}</td><td class="odds-cell" data-column="place" data-sort-value="${esc(Number(quotes[`PLA:${no}`]?.at(-1)?.quote?.value?.value ?? ""))}">${quoteCell("PLA")}</td><td class="score-cell dual-v10-cell" data-column="v10" data-sort-value="${Number.isFinite(pV10) ? pV10 : ""}">${v10Cell}</td><td class="score-cell dual-v9-cell" data-column="v9" data-sort-value="${Number.isFinite(pV9) ? pV9 : ""}">${v9Cell}</td><td class="obs-prep-cell" data-column="weighting" data-sort-value="${esc(item.observedWeight ?? "")}"><span class="data-chip ${item.confidence !== "高" ? "warn" : ""}" title="排位基礎特徵欄位觀測覆蓋度（非勝率）">${scoreText(item.observedWeight)}%</span>${prepHtml}</td></tr>`;
          const recStyle = manualRunningStyles[rowId];
          const currentStyle = (typeof recStyle === "string" ? recStyle : recStyle?.value) || (e.features?.runningStyle?.status === "manual_verified" ? e.features.runningStyle.value : "");
          const styleSelect = `<select class="style-select" data-id="${esc(rowId)}" aria-label="${esc(name)} 跑法覆核">${[["", "跑法：未覆核"], ["front", "領放"], ["prominent", "前置"], ["midfield", "居中"], ["closer", "後上"]].map(([v, t]) => `<option value="${v}" ${currentStyle === v ? "selected" : ""}>${t}</option>`).join("")}</select>`;
          const subRow = `<tr class="runner-row-sub ${groupAlt}" data-runner-group="${esc(rowId)}"><td colspan="${colSpanAll}"><div class="badge-subrow">${badges.map((b) => `<span class="sig-badge ${esc(b.tone)}" title="${esc(b.title)}">${esc(b.text)}</span>`).join("")}${groupBtn}${trialBtn}${styleSelect}<button type="button" class="drawer-toggle-btn" data-action="toggle-runner-drawer" data-id="${esc(rowId)}" aria-expanded="${isDrawerOpen ? "true" : "false"}">${isDrawerOpen ? "收合上場 ▲" : "上場摘要 ▼"}</button></div></td></tr>`;
          const drawerRow = `<tr class="inline-drawer-row ${groupAlt}" data-runner-group="${esc(rowId)}"${isDrawerOpen ? "" : " hidden"}><td colspan="${colSpanAll}"><div class="inline-drawer-box">${twgDrawerHtml}${lastStart ? `<div class="inline-drawer-meta"><span><strong>上場：</strong>${esc(lastStart.date)} ${esc(venueLabel(lastStart.venue))} ${esc(lastStart.distanceM ? `${lastStart.distanceM}米` : "")}</span><span><strong>名次：</strong>${esc(lastStart.placing ?? "—")}/${esc(lastStart.fieldSize ?? "—")}</span><span><strong>負磅：</strong>${esc(lastStart.carriedWeightLb ?? "—")} 磅 · 檔位 ${esc(lastStart.draw ?? "—")}</span><span><strong>場地：</strong>${esc(lastStart.going)} · 時間 ${esc(lastStart.finishTime)} · 末段 ${esc(lastStart.sectionalTime)}</span></div>${lastStart.rawText ? `<div class="inline-drawer-raw">${esc(lastStart.rawText)}</div>` : ""}` : `<span>尚無上場近績紀錄。</span>`}</div></td></tr>`;
          return mainRow + subRow + drawerRow;
        }).join("") || `<tr><td colspan="${colSpanAll}">本場沒有符合篩選條件的馬匹。</td></tr>`}</tbody></table></div>
        <div class="panel-foot"><span id="compare-count">已選 ${selection.length}／4 匹</span><button class="ghost-btn column-toggle" id="column-toggle" type="button" data-action="toggle-columns" aria-expanded="${state.raceColumnsExpanded ? "true" : "false"}">${state.raceColumnsExpanded ? "收回其餘欄位" : "顯示其餘欄位"}</button><button class="primary-btn" id="compare-button" data-action="compare" ${selection.length < 2 ? "disabled" : ""}>並列比較 →</button></div>
      </section>      <aside class="panel analysis-panel"><div class="panel-head"><h3>訊號解讀</h3><span class="tag is-v10-tag" title="${esc(sidebarTagTitle)}">${esc(sidebarTagLabel)}</span></div><div class="analysis-body">
        ${viewSwitchDefs.length > 1 ? `<div class="dual-view-switch" role="group" aria-label="雙核檢視視角">${viewSwitchDefs.map(([k, lbl]) => `<button type="button" class="model-switch-btn${viewMode === k ? " active" : ""}" data-action="switch-model" data-model="${k}" aria-pressed="${viewMode === k}">${esc(lbl)}</button>`).join("")}</div>` : ""}
        <div class="race-signal-summary">
          <div><span>雙核共識</span><strong>${esc(dualAgreeText)}</strong></div>
          <div><span>初出 / 紅燈 / 首佩</span><strong>${debutCount} / ${redPrepCount} / ${firstGearCount}</strong></div>
        </div>
        <div class="analysis-rank">${(() => {
          const topRows = getPrimaryRunnerRows(race, analysis, activeModel).slice(0, 5);
          const metricOf = (x) => isTop3Model ? (x.modelRow?.pTop3 || 0) : (x.modelRow?.pWin || 0);
          const maxP = useModelPrimary ? Math.max(...topRows.map(metricOf), 1e-6) : 100;
          return topRows.map((row, idx) => {
            if (useModelPrimary && row.modelRow) {
              if (isTop3Model) {
                const pPct = (row.modelRow.pTop3 * 100).toFixed(1);
                const barPct = Math.max(4, Math.min(100, (row.modelRow.pTop3 / maxP) * 100));
                return `<div class="analysis-row"><span class="number">${idx + 1}</span><div class="label"><strong>#${row.no} ${esc(row.name)}</strong><span>V9.9.1 入前三機率 · 觀測權重 ${scoreText(row.item.observedWeight)}%</span><div class="bar"><i style="width:${barPct.toFixed(1)}%"></i></div></div><span class="analysis-score">${pPct}%</span></div>`;
              }
              const pPct = (row.modelRow.pWin * 100).toFixed(1);
              const fair = (1 / Math.max(row.modelRow.pWin, 1e-6)).toFixed(1);
              const barPct = Math.max(4, Math.min(100, (row.modelRow.pWin / maxP) * 100));
              const mv = row.mvRow;
              const subDual = mv && Number.isFinite(mv.pV10Raw) && Number.isFinite(mv.pV9Raw)
                ? `${v10Lbl} ${(mv.pV10Raw * 100).toFixed(1)}% · ${v9Lbl} ${(mv.pV9Raw * 100).toFixed(1)}% · 公允 ${fair}x`
                : `公允 ${fair}x · 觀測權重 ${scoreText(row.item.observedWeight)}%`;
              return `<div class="analysis-row"><span class="number">${row.modelRank || idx + 1}</span><div class="label"><strong>#${row.no} ${esc(row.name)}</strong><span>${esc(subDual)}</span><div class="bar"><i style="width:${barPct.toFixed(1)}%"></i></div></div><span class="analysis-score">${pPct}%</span></div>`;
            }
            return `<div class="analysis-row"><span class="number">${idx + 1}</span><div class="label"><strong>#${row.no} ${esc(row.name)}</strong><span>觀測權重 ${scoreText(row.item.observedWeight)}%（完整度${row.item.confidence}）</span><div class="bar"><i style="width:${row.item.observedWeight ?? 0}%"></i></div></div><span class="analysis-score">${scoreText(row.item.observedWeight)}%</span></div>`;
          }).join("");
        })()}</div>
        ${renderProbabilityComparison(race, analysis)}
        ${analysis.warnings.map((w) => `<div class="notice">${esc(w)}</div>`).join("")}
        <div class="notice">${hasDual
          ? `主表與解讀採用純因果雙核 ${esc(v10Lbl)}（最強影子）× ${esc(v9Lbl)}（正式主力，cutoff ${esc(cutoffDisplay)}，不滲入當日賠率）；下方 cal-v2.1 正式建議維持以 ${esc(v9Lbl)} 計算。`
          : hasV9
          ? `採用純因果 ${esc(v9Lbl)} 主力模型（cutoff ${esc(cutoffDisplay)}，不滲入當日賠率）。`
          : isTop3Model
          ? `此賽日僅提供 V9.9.1 三駒輔助模型（不提供獨贏／位置／連贏機率或 Kelly 注碼）。`
          : `此賽日尚無雙核模型推理資產，僅顯示官方排位資料與觀測權重。`}</div>
        <div class="explain"><strong>觀測權重 ≠ 模型勝率</strong><br>「觀測權重（%）」與高／中／低僅反映馬簿基礎欄位覆蓋度（如初出馬歷史欄位缺失）；缺值不補零。</div>

        <button class="ghost-btn full-width" data-action="export-analysis">匯出本場研究 JSON</button>
        <button class="ghost-btn full-width" style="margin-top:8px" data-action="export-running-styles">匯出人工跑法覆核包 JSON（${Object.keys(manualRunningStyles).length} 匹）</button>
        ${storageRestricted ? `<div class="notice">本瀏覽器限制離線本地儲存，跑法覆核僅暫存本次分頁；離線前請務必點擊上方「匯出人工跑法覆核包 JSON」。</div>` : ""}
      </div></aside></div>
      ${renderBettingAdvice(race)}
      <div data-v102>${classicDiagnostics(race.no)}</div>
      ${renderModelResearch(race)}
      <div data-pool-panel></div>
      ${renderAnalysisDeck(race, analysis)}
      <p class="footnote">${data.source.status === "public_racecard_html_imported"
        ? `來源：香港賽馬會公開排位表 HTML 本機快取（第 ${esc(race.no)} 場）；未含逐仗分段及晨操明細。`
        : `來源：官方馬簿 PDF 第 ${esc(race.page)} 頁及統計頁；文字層已核對，未作整份獨立人工視覺覆核。基準資料不含賽果。`}</p>`;
  }
  function renderConditionPrepGearPanel(race) {
    const prepRace = window.CONDITION_PREP_REGISTRY?.[meetingDate]?.races?.[String(race.no)]?.runners || null;
    const rows = race.entries.filter((e) => e.entryStatus !== "withdrawn").map((e) => {
      const no = engine.fact(e, "no");
      const name = engine.fact(e, "name");
      const prep = prepRace?.[String(no)] || null;
      const g = getOfficialGearRunner(race, e);
      const gearText = g?.gear || e.gear || "—";
      const isFirstGear = /1/.test(String(gearText));
      const swText = prep?.switches?.length ? prep.switches.map((s) => s.label).join(" · ") : "條件連貫";
      const rd = prep?.readiness || "none";
      return `<tr>
        <td><strong>#${no} ${esc(name)}</strong></td>
        <td><span class="prep-chip is-${esc(rd)}">${prepEmoji(rd)} ${esc(prepLabel(rd))}</span></td>
        <td>${esc(swText)}</td>
        <td>${isFirstGear ? `<span class="sig-badge blue">${esc(gearText)}</span>` : esc(gearText)}</td>
        <td><small>${esc(prep?.summary || "—")}</small></td>
      </tr>`;
    }).join("");
    return `<section class="panel"><div class="panel-head"><div><h3>操試就緒與配備變動</h3><p class="panel-note">整合 condition-prep 條件轉換紅綠燈與 official-gear 首次配備紀錄，協助避開未試裝備或欠操試紅燈馬。</p></div><span class="tag">${prepRace ? "操試齊備" : "僅排位配備"}</span></div>
      <div class="table-wrap"><table><thead><tr><th>馬匹</th><th>操試燈號</th><th>條件轉換</th><th>配備</th><th>備註摘要</th></tr></thead><tbody>${rows}</tbody></table></div>
    </section>`;
  }
  function renderLiveFlowPanel(race) {
    const liveR = getLiveAdjustRace(race.no);
    const flowR = getOddsFlowRace(race.no);
    const mvTable = getRaceModelTable(race);
    const byNo = new Map(race.entries.map((e) => [Number(engine.fact(e, "no")), e]));
    const liveRows = liveR?.runners
      ? Object.entries(liveR.runners).map(([noStr, info]) => {
          const no = Number(noStr);
          const mv = mvTable?.byNo?.get(no);
          const baseP = mv?.pV9Raw;
          const liveP = Number(info?.pWin);
          const delta = Number.isFinite(liveP) && Number.isFinite(baseP) ? (liveP - baseP) * 100 : null;
          return { no, name: engine.fact(byNo.get(no) || {}, "name") || `#${no}`, baseP, liveP, delta, reason: (info?.reasons || []).join(" · ") || "—" };
        }).sort((a, b) => (Math.abs(b.delta || 0) - Math.abs(a.delta || 0)))
      : [];
    const flowRunners = Array.isArray(flowR?.runners) ? flowR.runners : Object.values(flowR?.runners || {});
    const hasData = liveRows.length > 0 || flowRunners.length > 0;
    if (!hasData) {
      return `<div class="blocked">此賽日尚無盤中微調（live-adjust）或資金流（odds-flow）資料。</div>`;
    }
    return `<section class="panel"><div class="panel-head"><div><h3>盤中微調與資金流向</h3><p class="panel-note">對照同日跑道／天氣微調（live-adjust）與開盤至臨場資金變動（odds-flow）。</p></div><span class="tag">${esc(liveR ? "live-adjust" : "odds-flow")}</span></div>
      ${liveRows.length ? `<div class="table-wrap"><table><thead><tr><th>馬匹</th><th>V9.0 原勝率</th><th>臨場微調勝率</th><th>變動</th><th>調整說明</th></tr></thead><tbody>
        ${liveRows.slice(0, 8).map((r) => `<tr><td><strong>#${r.no} ${esc(r.name)}</strong></td><td>${Number.isFinite(r.baseP) ? `${(r.baseP * 100).toFixed(1)}%` : "—"}</td><td>${Number.isFinite(r.liveP) ? `${(r.liveP * 100).toFixed(1)}%` : "—"}</td><td>${Number.isFinite(r.delta) ? `${r.delta >= 0 ? "+" : ""}${r.delta.toFixed(2)}pp` : "—"}</td><td><small>${esc(r.reason)}</small></td></tr>`).join("")}
      </tbody></table></div>` : ""}
      ${flowRunners.length ? `<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>馬匹</th><th>開盤</th><th>最新</th><th>跌幅 / 資金訊號</th></tr></thead><tbody>
        ${flowRunners.slice(0, 8).map((f) => {
          const no = Number(f.horseNo ?? f.no ?? 0);
          const open = Number(f.openOdds ?? f.firstWinOdds ?? f.open);
          const cur = Number(f.latestOdds ?? f.lastWinOdds ?? f.current);
          const drop = Number.isFinite(open) && Number.isFinite(cur) && open > 0 ? ((open - cur) / open) * 100 : null;
          return `<tr><td><strong>#${no} ${esc(f.horseName || engine.fact(byNo.get(no) || {}, "name") || "")}</strong></td><td>${Number.isFinite(open) ? open.toFixed(1) : "—"}</td><td>${Number.isFinite(cur) ? cur.toFixed(1) : "—"}</td><td>${Number.isFinite(drop) ? `${drop >= 0 ? "落飛 " : "回飛 "}${Math.abs(drop).toFixed(1)}%` : esc(f.signal || "—")}</td></tr>`;
        }).join("")}
      </tbody></table></div>` : ""}
    </section>`;
  }
  function renderAnalysisDeck(race, analysis) {
    const panels = [
      ["prep", "操試與配備", renderConditionPrepGearPanel(race)],
      ["flow", "盤中微調／資金流", renderLiveFlowPanel(race)],
      ["pairs", "連贏研究", renderPairResearch(race)],
      ["context", "天氣與來源", `${renderWeatherContext(race, analysis)}${renderOfficialTurf(race)}${renderMeetingContext(race)}`],
      ["sheet", "排位／歷史", renderSheet(race, analysis)],
    ];
    const active = panels.some(([key]) => key === state.analysisTab) ? state.analysisTab : "prep";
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
    const mvTable = getRaceModelTable(race);
    const research = getActiveModelView(race);
    const hasV10 = Boolean(mvTable?.models?.v10?.ok);
    const hasV9 = Boolean(mvTable?.models?.v9?.ok);
    const v10Lbl = activeShadowShort();
    const v9Lbl = activeChampionShort();
    if (!hasV10 && !hasV9 && research.status === "top3") {
      const rows = analysis.allResults.map((item) => {
        const no = String(engine.fact(item.entry, "no"));
        return { no, name: engine.fact(item.entry, "name"), v10: null, research: research.inclusion?.[no], market: null, blend: null };
      }).filter((row) => Number.isFinite(row.research)).toSorted((a, b) => b.research - a.research || Number(a.no) - Number(b.no));
      return { status: rows.length ? "available" : "unavailable", marketReady: false, hasV10: false, hasV9: false, rows, modelLabel: "V9.9.1", v10Label: v10Lbl, v9Label: v9Lbl, metricLabel: "入前三機率", metricShort: "入前三" };
    }
    if (!hasV10 && !hasV9) return { status: "unavailable", reason: research.reason, modelLabel: v9Lbl };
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
    const viewMode = resolveDualViewMode(mvTable);
    const rows = analysis.allResults.map((item) => {
      const no = String(engine.fact(item.entry, "no"));
      const mv = mvTable?.byNo?.get(Number(no)) || null;
      return {
        no, name: engine.fact(item.entry, "name"),
        v10: hasV10 ? mv?.pV10Raw : null,
        research: hasV9 ? mv?.pV9Raw : (hasV10 ? mv?.pV10Raw : null),
        market: marketReady ? devig.probs[no] : null,
        blend: null,
      };
    }).filter((row) => Number.isFinite(row.v10) || Number.isFinite(row.research))
      .toSorted((a, b) => {
        const key = viewMode === "v10" && hasV10 ? "v10" : "research";
        return ((b[key] ?? -Infinity) - (a[key] ?? -Infinity)) || Number(a.no) - Number(b.no);
      });
    return { status: rows.length ? "available" : "unavailable", marketReady, hasV10, hasV9, rows, modelLabel: hasV10 && hasV9 ? `${v10Lbl} × ${v9Lbl}` : (hasV10 ? v10Lbl : v9Lbl), v10Label: v10Lbl, v9Label: v9Lbl, metricLabel: "機率", metricShort: "" };
  }
  function renderProbabilityComparison(race, analysis) {
    const series = probabilitySeries(race, analysis);
    const modelLabel = series.modelLabel || activeChampionShort();
    const metricShort = series.metricShort || "";
    const metricLabel = series.metricLabel || "機率";
    if (series.status !== "available") return `<section class="probability-chart"><h4>${metricShort === "入前三" ? "入前三機率對照" : "雙核機率對照"}</h4><p>市場未齊；${esc(modelLabel)} 當日推論不可用</p></section>`;
    const scale = (key) => Math.max(...series.rows.map((row) => row[key]).filter(Number.isFinite), 0);
    const scales = { v10: scale("v10"), research: scale("research"), market: scale("market"), blend: scale("blend") };
    const tracks = [
      ...(series.hasV10 ? [["v10", series.v10Label || "V10.1"]] : []),
      ...(series.hasV9 || !series.hasV10 ? [["research", metricShort ? `${modelLabel} ${metricShort}` : (series.v9Label || "V9.0")]] : []),
      ...(series.marketReady ? [["market", "市場"]] : []),
    ];
    const percent = (value) => `${(value * 100).toFixed(1)}%`;
    const legend = state.probabilityLegendOpen ? `<div class="probability-legend">${series.hasV10 ? `<span><i class="v10"></i>${esc(series.v10Label || "V10.1")} 最強影子</span>` : ""}<span><i class="research"></i>${esc(series.v9Label || modelLabel)} ${esc(metricLabel)}</span>${series.marketReady ? "<span><i class=\"market\"></i>去水獨贏</span>" : ""}<small>每條按該組最高值縮放，文字是實際百分比。</small></div>` : "";
    return `<section class="probability-chart"><div class="probability-head"><h4>${metricShort === "入前三" ? "入前三機率對照" : "雙核機率對照"}</h4><button type="button" data-action="toggle-probability-legend" aria-expanded="${state.probabilityLegendOpen ? "true" : "false"}">${state.probabilityLegendOpen ? "收合圖例" : "顯示圖例"}</button></div>${legend}${series.marketReady ? "" : "<p>市場未齊</p>"}
      ${series.rows.map((row) => `<div class="probability-row"><strong>${esc(row.no)} ${esc(row.name)}</strong>${tracks.map(([key, label]) => `<span class="probability-track"><b>${esc(label)}</b><i class="${key}" style="width:${scales[key] > 0 && Number.isFinite(row[key]) ? row[key] / scales[key] * 100 : 0}%"></i><em>${Number.isFinite(row[key]) ? percent(row[key]) : "—"}</em></span>`).join("")}</div>`).join("")}</section>`;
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
    const totals = { v10: { top1: 0, top3: 0 }, model: { top1: 0, top3: 0 }, market: { top1: 0, top3: 0 } };
    const v10Label = activeShadowShort();
    const v9Label = activeChampionShort();
    let v10RacesCount = 0;
    let v9RacesCount = 0;
    let marketRacesCount = 0;
    const races = data.races.flatMap((race) => {
      const result = records.get(race.no)?.resultSnapshot;
      const winners = (result?.placings || []).filter((row) => row.position === 1);
      if (!["final", "dead_heat"].includes(result?.status) || !winners.length) return [];
      const ranked = analyze(race);
      const mvTable = getRaceModelTable(race);
      const series = probabilitySeries(race, ranked);
      const winnerNos = new Set(winners.map((row) => Number(row.horseNo)));
      const hasV10 = Boolean(mvTable?.models?.v10?.ok);
      const hasV9 = Boolean(mvTable?.models?.v9?.ok);
      const hasMarket = Boolean(series.marketReady);
      if (!hasV10 && !hasV9 && !hasMarket) return [];
      if (hasV10) v10RacesCount += 1;
      if (hasV9) v9RacesCount += 1;
      if (hasMarket) marketRacesCount += 1;
      const v10Probs = hasV10 ? Object.fromEntries([...mvTable.models.v10.probsByNo.entries()].map(([no, row]) => [String(no), row.pWin])) : null;
      const v9Probs = hasV9 ? Object.fromEntries([...mvTable.models.v9.probsByNo.entries()].map(([no, row]) => [String(no), row.pWin])) : null;
      const hits = {
        v10: hasV10 ? rankingHits(v10Probs, winnerNos) : null,
        model: hasV9 ? rankingHits(v9Probs, winnerNos) : null,
        market: hasMarket ? rankingHits(Object.fromEntries(series.rows.map((row) => [row.no, row.market])), winnerNos) : null,
      };
      if ((hasV10 && !hits.v10) || (hasV9 && !hits.model) || (hasMarket && !hits.market)) return [];
      if (hits.v10) {
        totals.v10.top1 += hits.v10.top1 ? 1 : 0;
        totals.v10.top3 += hits.v10.top3 ? 1 : 0;
      }
      if (hits.model) {
        totals.model.top1 += hits.model.top1 ? 1 : 0;
        totals.model.top3 += hits.model.top3 ? 1 : 0;
      }
      if (hits.market) {
        totals.market.top1 += hits.market.top1 ? 1 : 0;
        totals.market.top3 += hits.market.top3 ? 1 : 0;
      }
      return [{ raceNo: race.no, hits }];
    });
    if (races.length < 2) return { status: "insufficient" };
    const candidates = [
      ...(v10RacesCount === races.length ? ["v10"] : []),
      ...(v9RacesCount === races.length ? ["model"] : []),
      ...(marketRacesCount === races.length ? ["market"] : []),
    ];
    if (!candidates.length) return { status: "insufficient" };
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
      hasV10: v10RacesCount === races.length,
      hasMarket: marketRacesCount === races.length,
      labels: { v10: v10Label, model: v9Label, market: "去水市場" },
    };
  }
  function renderReviewTrend(records) {
    const trend = savedReviewTrend(records);
    if (trend.status !== "available") return `<section class="panel"><div class="panel-head"><h3>本賽日逐場累計</h3></div><div class="analysis-body"><p>不足以繪圖</p></div></section>`;
    const x = (index) => trend.points.length === 1 ? 160 : 16 + index * (288 / (trend.points.length - 1));
    const y = (rate) => 92 - rate * 76;
    const line = (key) => trend.points.map((point, index) => `${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(" ");
    const mark = (value) => value ? "命中" : "未中";
    const table = trend.points.map((point) => `<tr><td>第 ${point.raceNo} 場</td><td>${point.hits.v10 ? mark(point.hits.v10.top3) : "—"}</td><td>${point.hits.model ? mark(point.hits.model.top3) : "—"}</td><td>${point.hits.market ? mark(point.hits.market.top3) : "—"}</td><td>${esc(trend.labels[trend.selected])}</td><td>${mark(point.hits[trend.selected].top1)}</td><td>${(point.top1Rate * 100).toFixed(1)}%</td><td>${mark(point.hits[trend.selected].top3)}</td><td>${(point.top3Rate * 100).toFixed(1)}%</td></tr>`).join("");
    return `<section class="panel"><div class="panel-head"><div><h3>本賽日逐場累計（雙核 vs 市場）</h3><p class="panel-note">描述性覆盤：對照 ${esc(trend.labels.v10)} 最強影子、${esc(trend.labels.model)} 主力模型與去水市場（目前採用 ${esc(trend.labels[trend.selected])} 累計線；不改寫離線權重）。</p></div></div><div class="analysis-body">
      <svg class="trend-chart" viewBox="0 0 320 110" role="img" aria-label="逐場累計首選及前三命中比例"><polyline class="top1" points="${line("top1Rate")}"></polyline><polyline class="top3" points="${line("top3Rate")}"></polyline>${trend.points.map((point, index) => `<circle cx="${x(index).toFixed(1)}" cy="${y(point.top1Rate).toFixed(1)}" r="2.5"></circle>`).join("")}</svg>
      <div class="probability-legend"><span><i class="research"></i>首選累計</span><span><i class="blend"></i>前三累計</span></div>
      <div class="table-wrap"><table><caption class="sr-only">逐場各模型前三命中及採用排名累計比例</caption><thead><tr><th>場次</th><th>${esc(trend.labels.v10)} 前三</th><th>${esc(trend.labels.model)} 前三</th><th>市場前三</th><th>採用來源</th><th>採用首選</th><th>累計</th><th>採用前三</th><th>累計</th></tr></thead><tbody>${table}</tbody></table></div></div></section>`;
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
    const calV2 = activeResearchView(race);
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
  function renderPairResearch(race) {
    const latest = latestMarketQuotes(race);
    const raceQinOddsMap = {};
    for (const [key, snapshot] of Object.entries(latest)) {
      if (!key.startsWith("QIN:combo-")) continue;
      const qv = snapshot?.quote?.value?.value;
      if (Number.isFinite(qv)) raceQinOddsMap[key.slice("QIN:combo-".length)] = qv;
    }
    const calV2 = activeResearchView(race);
    const validated = calV2?.calibrationStatus === "validated";
    const topQin = validated && calV2.quinellaProbabilities?.status === "validated"
      ? (calV2.quinellaProbabilities.topPairs || []).slice(0, 6) : [];
    if (!validated) return getActiveModelView(race).status === "top3"
      ? `<div class="blocked">排位階段三駒研究模型，未提供獨贏／位置／連贏機率或派彩校準。</div>`
      : `<div class="blocked">本場未有連贏研究資料。</div>`;
    const advicePlan = computeMeetingAdviceForClassic();
    const pairStatusText = (pairKey) => {
      if (!advicePlan) return "—";
      const matchKey = (arr) => (arr || []).join("-") === pairKey;
      const hitQin = advicePlan.items.find((it) => Number(it.raceNo) === Number(race.no) && it.pool === "QIN" && matchKey(it.horses));
      const hitQpl = advicePlan.items.find((it) => Number(it.raceNo) === Number(race.no) && it.pool === "QPL" && matchKey(it.horses));
      const cappedQin = advicePlan.watchlist.some((w) => Number(w.raceNo) === Number(race.no) && w.pool === "QIN" && w.oddsCapped && matchKey(w.horses));
      const watchAny = advicePlan.watchlist.some((w) => Number(w.raceNo) === Number(race.no) && (w.pool === "QIN" || w.pool === "QPL") && matchKey(w.horses));
      if (hitQin && hitQpl) return "✓ 連贏+位置Q出擊";
      if (hitQin) return "✓ 連贏出擊 (≤6.5x)";
      if (hitQpl && cappedQin) return "✓ 降維位置Q出擊 (Q>6.5x)";
      if (hitQpl) return "✓ 位置Q出擊";
      if (cappedQin) return "🎯 連贏>6.5x 觀察 ($0)";
      if (watchAny) return "◎ 共振觀察 ($0)";
      return "觀望";
    };
    return `<section class="panel">
      <div class="panel-head"><h3>連贏聯合機率 · 獨立研究，不分配注碼</h3><span class="tag" title="${esc(calV2.modelVersion)}">${esc(activeChampionShort())}</span></div>
      ${topQin.length ? `<div class="dim-cards-wrap"><div class="dim-cards-head"><strong>連贏（QIN）模型機率前 6 組合</strong><span class="tag">聯合機率 method=joint · 位置名額 ${esc(calV2.placeSlots)} 位</span></div><div class="table-wrap"><table><thead><tr><th>排名</th><th>連贏組合</th><th>聯合機率</th><th>公平賠率</th><th>目前賠率</th><th>cal-v2.1 狀態</th></tr></thead><tbody>
        ${topQin.map((pair, idx) => `<tr><td>#${idx + 1}</td><td><strong>${esc(pair.horses[0])} ${esc(pair.names[0])} × ${esc(pair.horses[1])} ${esc(pair.names[1])}</strong></td><td>${(pair.probability * 100).toFixed(2)}%</td><td>${pair.fairOdds ? pair.fairOdds.toFixed(1) : "—"}</td><td>${raceQinOddsMap[pair.pairKey] ? raceQinOddsMap[pair.pairKey].toFixed(1) : "未提供"}</td><td>${esc(pairStatusText(pair.pairKey))}</td></tr>`).join("")}
      </tbody></table></div></div>` : ""}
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
      return `<section class="panel"><div class="panel-head"><div><h3>電子排位</h3><p class="panel-note">sheet-analysis-v1 · 僅供歷史對照，不參與模型預測</p></div><span class="data-chip warn">未提供</span></div><div class="blocked">此賽日未有本地電子排位表。不會用其他日期補值，亦不會改變雙核模型勝率。</div></section>`;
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
      return `<tr><td>${esc(engine.fact(item.entry, "no"))} ${esc(engine.fact(item.entry, "name"))}</td><td>${scoreText(item.observedWeight)}%</td><td>${odds ? esc(odds.open) : "—"}</td><td>${odds ? esc(odds.fiveMinutes) : "—"}</td><td>${odds ? esc(odds.final) : "—"}</td><td>${odds ? esc(odds.trend) : "—"}</td><td>${esc(symbol)}</td><td>${esc(roles || "—")}</td><td>${esc(finish)}</td></tr>`;
    }).join("");
    return `<section class="panel"><div class="panel-head"><div><h3>電子排位</h3><p class="panel-note">賽後資料，不參與 ranking-v1 或雙核模型。賠率來源未核實，貼士是填入判斷。</p></div><span class="data-chip warn">sheet-analysis-v1</span></div>
      <div class="table-wrap" tabindex="0"><table><caption class="sr-only">電子排位與觀測權重並列</caption><thead><tr>${["馬匹", "觀測權重", "賠率", "5分鐘", "最終賠", "走勢", "符號", "貼士角色", "名次"].map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }
  function renderCompare() {
    const p = route().params;
    const race = data.races.find((r) => r.no === Number(p.get("raceNo")));
    const ids = (p.get("entries") || "").split(",").filter(Boolean);
    if (!race || p.get("meetingId") !== meetingId || ids.length < 2 || ids.length > 4 || new Set(ids).size !== ids.length) {
      return invalid("比較連結無效；請在單場勾選 2–4 匹馬。");
    }
    const analysis = analyze(race);
    const mvTable = getRaceModelTable(race);
    const v10Lbl = activeShadowShort();
    const v9Lbl = activeChampionShort();
    const hasV10 = Boolean(mvTable?.models?.v10?.ok);
    const hasV9 = Boolean(mvTable?.models?.v9?.ok);
    const activeModel = getActiveModelView(race);
    const horses = ids.map((id) => analysis.allResults.find((item) => eid(race, item.entry) === id));
    if (horses.some((h) => !h)) return invalid("比較快照不存在，請重新選擇。");
    const mvOf = (h) => mvTable?.byNo?.get(Number(engine.fact(h.entry, "no"))) || null;
    const fixedFacts = [["近績（新→舊）", (h) => engine.fact(h.entry, "form")], ["檔位", (h) => engine.fact(h.entry, "draw")], ["負磅（磅）", (h) => engine.fact(h.entry, "weight")], ["官方評分", (h) => engine.fact(h.entry, "rating")], ["騎師", (h) => engine.fact(h.entry, "jockey")], ["練馬師", (h) => engine.fact(h.entry, "trainer")]];
    const modelFacts = [
      ...(hasV10 ? [
        [`${v10Lbl} 排名（最強影子）`, (h) => { const r = mvOf(h)?.v10Rank; return r ? `#${r}` : "—"; }],
        [`${v10Lbl} 獨贏勝率`, (h) => { const pVal = mvOf(h)?.pV10Raw; return Number.isFinite(pVal) ? `${(pVal * 100).toFixed(1)}%` : "—"; }],
      ] : []),
      ...(hasV9 ? [
        [`${v9Lbl} 排名（正式主力）`, (h) => { const r = mvOf(h)?.v9Rank; return r ? `#${r}` : "—"; }],
        [`${v9Lbl} 獨贏勝率`, (h) => { const pVal = mvOf(h)?.pV9Raw; return Number.isFinite(pVal) ? `${(pVal * 100).toFixed(1)}%` : "—"; }],
        [`${v9Lbl} 位置機率`, (h) => { const pVal = activeModel.probabilities?.[String(engine.fact(h.entry, "no"))]?.pPlace; return Number.isFinite(pVal) ? `${(pVal * 100).toFixed(1)}%` : "—"; }],
      ] : []),
      ...(hasV10 && hasV9 ? [
        ["雙核差（V10.1 − V9.0）", (h) => { const d = mvOf(h)?.dualSignedPp; return Number.isFinite(d) ? `${d >= 0 ? "+" : ""}${d.toFixed(1)}pp` : "—"; }],
      ] : []),
      ...(!hasV10 && !hasV9 && activeModel.status === "top3" ? [
        ["V9.9.1 入前三排名", (h) => { const r = activeModel.rankByNo?.get(String(engine.fact(h.entry, "no"))); return r ? `#${r}` : "—"; }],
        ["V9.9.1 入前三機率", (h) => { const pVal = activeModel.inclusion?.[String(engine.fact(h.entry, "no"))]; return Number.isFinite(pVal) ? `${(pVal * 100).toFixed(1)}%` : "—"; }],
        ["V9.9.1 三駒入選", (h) => activeModel.pickSet?.has(Number(engine.fact(h.entry, "no"))) ? "★ 入選" : "—"],
      ] : []),
      ["操試紅綠燈", (h) => { const pr = getConditionPrep(race.no, engine.fact(h.entry, "no")); return pr ? `${prepEmoji(pr.readiness)} ${prepLabel(pr.readiness)}` : "—"; }],
      ["配備", (h) => getOfficialGearRunner(race, h.entry)?.gear || h.entry.gear || "—"],
      ["觀測權重", (h) => `${scoreText(h.observedWeight)}%`],
    ];
    const returnPath = p.get("return") || racePath(race);
    const factRows = (items) => items.map((item) => `<tr><th scope="row">${esc(item.name || item[0])}</th>${horses.map((h) => `<td>${esc((item.fn || item[1])(h))}</td>`).join("")}</tr>`).join("");
    const headerModel = hasV10 && hasV9 ? `${v10Lbl} × ${v9Lbl} 雙核` : (hasV10 ? v10Lbl : hasV9 ? v9Lbl : "排位快照");
    return `<a class="back-link" href="#${returnPath}">← 返回第 ${race.no} 場</a>${heading("SIDE BY SIDE", "把雙核差異放在一起看", `${race.name} · 同場同一快照 · ${headerModel}`)}
      <section class="panel compare-layout"><p class="compare-summary">已並列 ${esc(headerModel)} 核心勝率、操試燈號、配備與觀測權重</p><div class="table-wrap"><table class="compare-table"><thead><tr><th scope="col">比較項目</th>${horses.map((h) => `<th scope="col"><button class="horse-link" data-action="horse" data-race="${race.no}" data-horse="${h.entry.no}">${h.entry.no} ${esc(h.entry.name)}</button></th>`).join("")}</tr></thead><tbody>${factRows(fixedFacts)}${factRows(modelFacts)}</tbody></table></div></section>
      <div class="notice">「—」表示缺失或樣本不足，不代表零分；觀測權重僅反映欄位覆蓋度，非模型權重或勝率。</div>`;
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
  function showTrials(race, no, windowDays = state.trialWindowDays || 60) {
    const e = race.entries.find((x) => x.no === Number(no));
    if (!e) return;
    const bt = window.GuayanBarrierTrials;
    const winDays = bt?.normalizeWindowDays ? bt.normalizeWindowDays(windowDays) : ([60, 90, 180].includes(Number(windowDays)) ? Number(windowDays) : 60);
    state.trialWindowDays = winDays;
    const view = bt?.getRunnerTrials
      ? bt.getRunnerTrials(window.BARRIER_TRIALS_REGISTRY?.[meetingDate], race, e, {
          meetingDate,
          windowDays: winDays,
          venueCode: data.source?.venue || race.venue,
          gear: e.gear || "",
        })
      : null;
    if (view) {
      const windows = bt.VALID_WINDOWS || [60, 90, 180];
      const tabsHtml = `<div class="classic-trial-tabs" role="tablist" aria-label="試閘時間窗">${windows.map((d) => `<button type="button" role="tab" class="classic-trial-tab" aria-selected="${view.windowDays === d}" data-action="trial-window" data-race="${race.no}" data-horse="${e.no}" data-window="${d}">近 ${d} 日</button>`).join("")}</div>`;
      const statusHtml = `<div class="classic-trial-status is-${esc(view.status)}"><strong>${esc(view.statusLabel)}</strong>${view.coverageStart && view.coverageEnd ? `<small>涵蓋期：${esc(view.coverageStart)} 至 ${esc(view.coverageEnd)}${view.retrospective ? " · 回溯封存" : ""}</small>` : ""}${view.identityNote ? `<small>${esc(view.identityNote)}</small>` : ""}</div>`;
      const recentHtml = view.recentTwo.length ? `<div class="drawer-section"><h4>最近試閘摘要（近 ${view.windowDays} 日共 ${esc(view.countDisplay)}）</h4><div class="classic-trial-cards">${view.recentTwo.map((t) => `<article class="classic-trial-card${t.withdrawn ? " is-withdrawn" : ""}">
        <div class="classic-trial-head"><strong>${esc(t.trialDate)}（賽前 ${t.daysBeforeMeeting} 日 · 第${esc(t.batchNo ?? "?")}組）</strong><span>${esc(t.displayPlacing)}${t.displayMargin && t.displayMargin !== "—" ? ` · ${esc(t.displayMargin)}` : ""}</span></div>
        <div class="classic-trial-meta">${esc(t.displayTrack)} ${esc(t.displayDistance)} · ${esc(t.displayGoing)} · 檔 ${esc(t.displayDraw)} · 騎師 ${esc(t.displayJockey)} · 配備 ${esc(t.displayGear)} · 走位 ${esc(t.displayPositions)}${t.positionGainLabel ? `（${esc(t.positionGainLabel)}）` : ""} · 時間 ${esc(t.displayTime)}</div>
        ${t.batchWinnerName ? `<div class="classic-trial-sub">同組頭馬：${esc(t.batchWinnerName)}${t.batchWinnerTime ? `（${esc(t.batchWinnerTime)}）` : ""}</div>` : ""}
        ${t.tags.length ? `<div class="classic-trial-tags">${t.tags.map((tag) => `<span class="sig-badge blue">${esc(tag)}</span>`).join("")}</div>` : ""}
        ${t.comment ? `<p class="panel-note">${esc(t.comment)}</p>` : ""}
        ${t.officialUrl ? `<a class="classic-trial-link" href="${esc(t.officialUrl)}" target="_blank" rel="noopener noreferrer">查看馬會官方試閘頁 ↗</a>` : ""}
      </article>`).join("")}</div></div>` : "";
      const tableHtml = view.trials.length ? `<div class="drawer-section"><h4>完整試閘明細（近 ${view.windowDays} 日）</h4><div class="table-wrap"><table><thead><tr><th>日期／組別</th><th>場地／途程</th><th>名次／距離</th><th>走位／進退</th><th>時間</th><th>騎師／配備</th><th>組別頭馬與分段</th><th>評語</th></tr></thead><tbody>
        ${view.trials.map((t) => `<tr${t.withdrawn ? ' class="is-withdrawn"' : ""}><td>${esc(t.trialDate)}<br><small>賽前${t.daysBeforeMeeting}日·第${esc(t.batchNo ?? "?")}組</small></td><td>${esc(t.displayTrack)} ${esc(t.displayDistance)}<br><small>${esc(t.displayGoing)}</small></td><td>${esc(t.displayPlacing)}<br><small>${esc(t.displayMargin)}</small></td><td>${esc(t.displayPositions)}${t.positionGainLabel ? `<br><small>${esc(t.positionGainLabel)}</small>` : ""}</td><td>${esc(t.displayTime)}</td><td>${esc(t.displayJockey)}<br><small>${esc(t.displayGear)}${t.gearDiff?.changed && t.gearDiff.label ? ` · ${esc(t.gearDiff.label)}` : ""}</small></td><td>${t.batchWinnerName ? `${esc(t.batchWinnerName)} ${esc(t.batchWinnerTime || "")}` : "—"}${Array.isArray(t.batchSectionals) && t.batchSectionals.length ? `<br><small>組別分段（非單駒）：${esc(t.batchSectionals.join(" / "))}</small>` : ""}</td><td>${esc(t.displayComment)}${t.officialUrl ? `<br><a href="${esc(t.officialUrl)}" target="_blank" rel="noopener noreferrer">官方頁 ↗</a>` : ""}</td></tr>`).join("")}
      </tbody></table></div></div>` : "";
      const pdfSupp = view.pdfSameDistanceWins.length ? `<div class="drawer-section"><h4>PDF 馬簿同程試閘勝出紀錄（獨立補充，不併入官方總次數）</h4><div class="table-wrap"><table><thead><tr><th>日期</th><th>途程</th><th>走位</th><th>時間</th><th>場地</th><th>騎師</th></tr></thead><tbody>
        ${view.pdfSameDistanceWins.map((p) => `<tr><td>${esc(p.date)}</td><td>${esc(p.distanceM)}m</td><td>${esc(p.runningPos)}</td><td>${esc(p.time)}</td><td>${esc(p.going)}</td><td>${esc(p.jockey)}</td></tr>`).join("")}
      </tbody></table></div></div>` : "";
      dialog.innerHTML = `<div class="drawer-card"><button class="drawer-close" data-action="close-dialog" aria-label="關閉試閘明細">×</button>
        <div class="eyebrow">OFFICIAL BARRIER TRIALS · RACE ${race.no}</div><h1 id="horse-title" class="drawer-title">${e.no}號 ${esc(e.name)} · 官方試閘明細</h1>
        ${tabsHtml}
        ${statusHtml}
        ${recentHtml}
        ${tableHtml}
        ${pdfSupp}
      </div>`;
      if (!dialog.open) dialog.showModal();
      dialog.querySelector(".classic-trial-tab[aria-selected='true']")?.focus?.() || dialog.querySelector("button")?.focus?.();
      return;
    }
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
  function horseAdviceHtml(race, no) {
    const advice = computeRaceAdviceSummary(race);
    const onHorse = row => row.horses.includes(Number(no));
    const picks = advice?.items.filter(row => onHorse(row) && activeClassicAdvice(row)) || [];
    const fill = advice?.watch.find(row => row.adviceTier === "fill" && onHorse(row));
    const adviceText = picks.length ? picks.map(row => `${row.poolLabel} HK$${row.stakeHkd}`).join(" · ")
      : fill ? `${fill.poolLabel} 補位觀察 $0` : "觀望";
    const formal = advice ? `<p class="panel-note">cal-v2.1 · ${esc(adviceText)}</p>${classicQuoteNotice(advice.summary.quoteFreshness?.notice)}` : "";
    return formal + classicDiagnostics(race.no, no);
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
      <div data-horse-advice="${e.no}" data-race="${race.no}">${horseAdviceHtml(race, e.no)}</div>
      ${profHtml}
      <div class="drawer-section"><h4>雙核模型預測與觀測權重</h4>${(() => {
        const mvRow = getRaceModelTable(race)?.byNo?.get(Number(e.no)) || null;
        const prep = getConditionPrep(race.no, e.no);
        const v10Lbl = activeShadowShort();
        const v9Lbl = activeChampionShort();
        const kpis = [
          [`${v10Lbl}（最強影子）`, Number.isFinite(mvRow?.pV10Raw) ? `${(mvRow.pV10Raw * 100).toFixed(1)}%（#${mvRow.v10Rank}）` : "未提供"],
          [`${v9Lbl}（正式主力）`, Number.isFinite(mvRow?.pV9Raw) ? `${(mvRow.pV9Raw * 100).toFixed(1)}%（#${mvRow.v9Rank}）` : "未提供"],
          ["雙核差", Number.isFinite(mvRow?.dualSignedPp) ? `${mvRow.dualSignedPp >= 0 ? "+" : ""}${mvRow.dualSignedPp.toFixed(1)}pp` : "—"],
          ["觀測權重", `${scoreText(item.observedWeight)}%（完整度${item.confidence}）`],
          ["操試燈號", prep ? `${prepEmoji(prep.readiness)} ${prepLabel(prep.readiness)}` : "未提供"],
        ];
        const v991Fold = Number.isFinite(mvRow?.pTop3)
          ? `<details class="gy-v991-fold" style="margin-top:8px"><summary>V9.9.1 輔助入前三（折疊）</summary><p class="panel-note" style="margin-top:6px">入前三 ${(mvRow.pTop3 * 100).toFixed(1)}%${mvRow.pickOrder ? ` · ★ 選入三駒 #${mvRow.pickOrder}` : ""}</p></details>`
          : "";
        return `<div class="kpi-mini-grid">${kpis.map(([k, v]) => `<div class="kpi-mini-card"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join("")}</div>
          ${prep?.summary ? `<p class="panel-note" style="margin-top:6px">${esc(prep.summary)}</p>` : ""}
          <p class="panel-note" style="margin-top:6px">觀測權重反映基礎排位欄位覆蓋度（已觀測 ${Object.keys(labels).filter((k) => item.features[k]?.value != null).length}/${Object.keys(labels).length} 項基礎特徵），不代表模型勝率。</p>${v991Fold}`;
      })()}</div>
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
  const advicePools = new Set(["WIN", "PLA", "QIN", "QPL"]);
  function classicMarketSnapshots(raceNo) {
    const context = marketContext();
    const raw = Array.isArray(context.snapshots) ? context.snapshots : [];
    const book = window.GuayanBettingAdvice?.adviceMarketForRace?.({ date: meetingDate, meeting: data, context }, raceNo);
    if (book && !book.quoteFreshness) return raw;
    if (!book && meetingDate < new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)) return raw;
    const otherPools = raw.filter(s => s.raceNo === raceNo && !advicePools.has(s.pool));
    return book ? book.context.snapshots.concat(otherPools) : otherPools;
  }
  function latestMarketQuotes(race) {
    const snapshots = classicMarketSnapshots(race.no);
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
    const raceArtifact = artifact?.races?.find((item) => item.raceId === rid(race) || Number(item.raceNo) === Number(race.no));
    if (window.GuayanModelView?.validateV991Artifact) {
      const checked = window.GuayanModelView.validateV991Artifact(race, artifact, meetingDate);
      if (!checked.ok) {
        return { status: "unavailable", reason: checked.reason, artifact: artifact || null, modelKey: "v991" };
      }
      const inclusionByNo = Object.fromEntries([...checked.pTop3ByNo.entries()].map(([no, p]) => [String(no), p]));
      const rankByNo = new Map([...checked.rankByNo.entries()].map(([no, rk]) => [String(no), rk]));
      return {
        status: "top3",
        modelKey: "v991",
        artifact,
        raceArtifact,
        modelVersion: checked.modelVersion || "V9.9.1-joint-form96",
        modelShort: checked.label || "V9.9.1",
        inclusion: inclusionByNo,
        pick: checked.pick,
        pickSet: new Set(checked.pick),
        rankByNo,
        setScore: Number(checked.setScore),
        validation: artifact.validation || {},
        trainingCutoff: checked.trainingCutoff || "2026-12-13",
        calibrationStatus: "research_top3",
        probabilities: {},
        availableModels: ["v991"],
        modelLossByKey: {},
        oosWinLogLoss: null,
      };
    }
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
    const v9 = validateProspectiveArtifact(race, window.V8_PROSPECTIVE_REGISTRY?.[meetingDate], "v8");
    const v991 = validateTop3Artifact(race, window.V991_PROSPECTIVE_REGISTRY?.[meetingDate]);
    const availableModels = [v9.status === "validated" ? "v9" : null].filter(Boolean);
    let chosen = null;
    if (v9.status === "validated") chosen = v9;
    else if (v991.status === "top3") chosen = v991;
    else chosen = v9;
    return {
      ...chosen,
      modelShort: chosen?.status === "validated" ? activeChampionShort() : (chosen?.modelShort || "V9.9.1"),
      probabilityLock: chosen?.probabilityLock || null,
      availableModels: chosen?.modelKey === "v991" ? v991.availableModels : availableModels,
      modelLossByKey: { v9: v9.oosWinLogLoss, v8: v9.oosWinLogLoss },
    };
  }
  function activeResearchView(race) {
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
    computeMeetingAdviceForClassic();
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
      <div class="table-wrap"><table><thead><tr><th>場次</th><th>馬匹</th><th>最新獨贏</th><th>最新位置</th><th>截止時間</th><th>狀態</th><th>本次顯示快照</th></tr></thead><tbody data-market-quotes>${quoteRows || '<tr><td colspan="7">目前沒有已匯入賠率；不會把缺失轉成 0。</td></tr>'}</tbody></table></div>
      <div class="table-wrap"><table><thead><tr><th>彩池</th><th>狀態</th><th>代理分數</th><th>可觀察份額</th><th>賠率變化</th><th>限制</th></tr></thead><tbody>${marketRows || '<tr><td colspan="6">目前沒有獲批准的市場快照；不會把缺失轉成 0，也不會計算 EV／ROI。</td></tr>'}</tbody></table></div></section>
      ${importPanel}<section class="panel"><div class="panel-head"><div><h3>歷史天氣資料</h3><p class="panel-note">HKO 日雨量、日平均氣溫、風速及相對濕度；整日統計只作歷史觀測。</p></div>${historicalAction}</div>${historicalJob?.status === "running" ? `<div class="sync-progress">已處理 ${historicalJob.completed || 0}／${historicalJob.total || 5} 個歷史資料源</div>` : ""}${state.historicalWeather.error ? `<div class="form-error">${esc(state.historicalWeather.error)}</div>` : ""}${historicalSummary}</section><div class="explain"><strong>來源版本</strong><br>資料截點 ${esc(data.source.capturedAt)}<br>PDF SHA-256：<code class="hash">${esc(data.source.sha256)}</code><br>市場時間線：${esc(context.timelineStatus || "unavailable")}；未有多個實際時間快照時不補造開盤至臨場變化。<br>天氣狀態：${esc(weatherStatus)}；current weather 不會改寫歷史賽前 ranking-v1。</div>`;
  }
  function toTicketMarketSnapshots(plan) {
    // Strictly preserves TicketEngine's price-quote-v1 & ["official", "manual_verified"] gate.
    const raceNos = plan.legs.map((l) => l.raceNo);
    const rawSnaps = advicePools.has(plan.poolCode) && raceNos.length === 1
      ? classicMarketSnapshots(Number(raceNos[0])) : marketContext().snapshots || [];
    const matched = rawSnaps.filter((s) => s.meetingId === meetingId && s.pool === plan.poolCode && raceNos.includes(s.raceNo));
    if (!matched.length) return [];
    const latestAsOf = matched.reduce((acc, s) => {
      const time = s.asOf ?? s.capturedAt;
      return Date.parse(time) > (acc ? Date.parse(acc) : -Infinity) ? time : acc;
    }, "");
    if (!latestAsOf) return [];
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
      asOf: latestAsOf,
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
    const meetingAdvice = computeMeetingAdviceForClassic();
    const adviceQuickItems = (meetingAdvice?.items || []).filter(activeClassicAdvice);
    const previewQuickItems = !adviceQuickItems.length ? (meetingAdvice?.snapshotPreview?.items || []) : [];
    const previewQuickHtml = previewQuickItems.length
      ? `<div class="classic-ticket-preview">
          <p class="panel-note" style="margin:6px 0 4px"><strong>最新快照預覽（唯讀參考 · 快照 ${esc(formatClassicSnapshotRange(meetingAdvice.snapshotPreview))}，非即時下單價）</strong></p>
          <div class="classic-ticket-advice-list">${previewQuickItems.map((it) => `<div class="classic-ticket-advice-row"><span>R${String(it.raceNo).padStart(2, "0")} [${esc(it.poolLabel)}] ${esc(it.selectionText)} @${it.odds.toFixed(1)}x · EV ${formatClassicSignedEv(it.ev)}（參考 HK$${it.stakeHkd}）</span></div>`).join("")}</div>
        </div>`
      : "";
    const adviceQuickHtml = `<div class="explain classic-ticket-advice">
      <strong>今日 cal-v2.1 穩健 ~3x 正式建議快捷帶入</strong>
      ${classicQuoteNotice(meetingAdvice?.quoteNotice)}
      ${adviceQuickItems.length
        ? `<div class="classic-ticket-advice-list">${adviceQuickItems.map((it) => `<div class="classic-ticket-advice-row"><span>R${String(it.raceNo).padStart(2, "0")} [${esc(it.poolLabel)}] ${esc(it.selectionText)} @${it.odds.toFixed(1)}x（HK$${it.stakeHkd}）</span><button type="button" class="sig-action-btn" data-action="advice-to-ticket" data-item-id="${esc(it.id)}">帶入</button></div>`).join("")}</div>`
        : `<p class="panel-note" style="margin:6px 0 0">今日目前無達標 ~3x 正式注項；仍可於左側手動試算任意彩池組合。</p>${previewQuickHtml}`}
    </div>`;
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
      <aside>${adviceQuickHtml}<div data-v102>${classicDiagnostics()}</div>
      <div class="explain"><strong>四連環與四重彩有甚麼分別？</strong><br>四匹指定馬：四連環 FF 只有 1 個無序組合；四重彩 QTT 有 24 個有序排列。總額也會跟隨選項數量改變。</div></aside></div>${preview}`;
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
    const v10EvalSpan = (() => {
      const mvTable = getRaceModelTable(race);
      if (!mvTable?.models?.v10?.ok || !result || !["final", "dead_heat"].includes(result.status)) return "";
      const winners = new Set((result.placings || []).filter((r) => r.position === 1).map((r) => Number(r.horseNo)));
      if (!winners.size) return "";
      const ordered = [...mvTable.models.v10.probsByNo.entries()].sort((a, b) => (b[1].pWin - a[1].pWin) || (a[0] - b[0]));
      const t1 = ordered[0] && winners.has(ordered[0][0]);
      const t3 = ordered.slice(0, 3).some(([no]) => winners.has(no));
      const ll = [...winners].reduce((sum, w) => sum - Math.log(Math.max(mvTable.models.v10.probsByNo.get(w)?.pWin ?? 1e-9, 1e-9)), 0) / winners.size;
      return `<span>${esc(activeShadowShort())} 首選：${t1 ? "命中" : "未中"} · 前三：${t3 ? "命中" : "未中"} · LL ${ll.toFixed(3)}</span>`;
    })();
    const modelMetricSpan = evObj
      ? `<span>${esc(evObj.label)} 首選：${evObj.top1.denominator ? (evObj.top1.value ? "命中" : "未中") : "—"} · 前三：${evObj.top3.denominator ? (evObj.top3.value ? "命中" : "未中") : "—"}${Number.isFinite(evObj.logLoss?.value) ? ` · LL ${evObj.logLoss.value.toFixed(3)}` : ""}${Number.isFinite(evObj.brier?.value) ? ` · Brier ${evObj.brier.value.toFixed(3)}` : ""}${esc(winNetText)}${esc(winEvText)}</span>`
      : "";
    const metricText = (v10EvalSpan || modelMetricSpan)
      ? `<div class="review-metrics">${v10EvalSpan}${modelMetricSpan}</div>`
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
    const v10Stats = (() => {
      let n = 0, t1 = 0, t3 = 0, llSum = 0;
      for (const race of data.races) {
        const res = records.get(race.no)?.resultSnapshot;
        if (!res || !["final", "dead_heat"].includes(res.status)) continue;
        const mvTable = getRaceModelTable(race);
        if (!mvTable?.models?.v10?.ok) continue;
        const winners = new Set((res.placings || []).filter((r) => r.position === 1).map((r) => Number(r.horseNo)));
        if (!winners.size) continue;
        const ordered = [...mvTable.models.v10.probsByNo.entries()].sort((a, b) => (b[1].pWin - a[1].pWin) || (a[0] - b[0]));
        n += 1;
        if (ordered[0] && winners.has(ordered[0][0])) t1 += 1;
        if (ordered.slice(0, 3).some(([no]) => winners.has(no))) t3 += 1;
        llSum += [...winners].reduce((sum, w) => sum - Math.log(Math.max(mvTable.models.v10.probsByNo.get(w)?.pWin ?? 1e-9, 1e-9)), 0) / winners.size;
      }
      return { n, t1, t3, ll: n ? llSum / n : null };
    })();
    const rows = [
      ...(v10Stats.n ? [
        [`${activeShadowShort()} 首選 / 前三命中（最強影子）`, `${v10Stats.t1}/${v10Stats.n} (${((v10Stats.t1 / v10Stats.n) * 100).toFixed(1)}%) · 前三 ${v10Stats.t3}/${v10Stats.n} (${((v10Stats.t3 / v10Stats.n) * 100).toFixed(1)}%)`, "影子雙核實測"],
        [`${activeShadowShort()} WIN Log Loss`, `${v10Stats.ll.toFixed(4)}（${v10Stats.n} 場）`, "影子雙核實測"],
      ] : []),
      [`${s.modelLabel} 首選 / 前三命中（正式主力）`, s.modelTop1Count ? `${s.modelTop1Hits}/${s.modelTop1Count} (${((s.modelTop1Hits / s.modelTop1Count) * 100).toFixed(1)}%) · 前三 ${s.modelTop3Hits}/${s.modelTop3Count} (${((s.modelTop3Hits / s.modelTop3Count) * 100).toFixed(1)}%)` : "待正式賽果", "正式主力回查"],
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
        1. <strong>方法一（推薦 · 終端一鍵抓取並支援離線檢視）</strong>：於本機終端執行 <code>node scripts/fetch-postrace.cjs --date ${esc(meetingDate)} --venue ${esc(data.source.venueCode || "HV")}</code>，系統會逐場讀取馬會公開賽果頁並自動生成 <code>assets/data/postrace-${esc(meetingDate)}.js</code>，完成後重新整理此頁即可檢視名次、派彩與 ${esc(activeShadowShort())} × ${esc(activeChampionShort())} 雙核覆盤。<br>
        2. <strong>方法二（併入十三季歷史研究庫並重產推論資產）</strong>：抓完賽果後執行 <code>.venv-research/bin/python -B research_py/build_v8_prospective_asset.py</code> 即可將嚴格截止前瞻推論與歷史統計同步對齊。</div>` : ""}
      ${serviceEligible && !localServiceMode() ? '<p class="footnote">目前為離線模式。請雙擊「啟動賽馬研究.command」，再在 localhost 頁面按更新；此頁不會直接出網路請求。</p>' : ""}</div></section>
      ${renderReviewTrend(records)}
      <section class="review-grid">${data.races.map((race) => renderRacePostrace(race, records.get(race.no), statuses.get(race.no))).join("")}</section>
      ${renderReviewStatusPanel(records)}`;
  }
  function invalid(message) { return `<div class="notice">${esc(message)}</div>${renderOverview()}`; }
  function render(keepDialog = false) {
    if (window.MeetingSelector?.ensureSelection()) return;
    if (dialog.open && keepDialog !== true) dialog.close();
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
    const wbLink = document.getElementById("classic-workbench-link");
    if (wbLink) {
      wbLink.href = `workbench.html?meeting=${encodeURIComponent(meetingDate)}${race ? `#race/${race.no}` : ""}`;
    }
    const mktLink = document.getElementById("classic-market-link");
    if (mktLink) {
      mktLink.href = `workbench.html?meeting=${encodeURIComponent(meetingDate)}#market`;
    }
    const cleanSourceFile = String(data.source.file || "").split(/[\\/]/).pop() || String(data.source.file || "");
    document.getElementById("source-footer").textContent = `資料截點：${data.source.capturedAt} · 來源：${cleanSourceFile}`;
  }
  root.addEventListener("change", (event) => {
    const race = currentRace(), target = event.target;
    if (target.id === "classic-advice-budget") {
      const val = Math.min(50000, Math.max(50, Math.floor(Number(target.value) || 500)));
      saveClassicAdvicePrefs({ totalBudget: val });
      if (race) refreshAdviceCard(race);
      else render();
      notify(`已同步更新全日預算為 HK$${val}。`);
      return;
    }
    if (target.matches?.("[data-classic-advice-toggle]")) {
      const id = target.getAttribute("data-classic-advice-toggle");
      const cur = classicAdvicePrefs();
      const nextDisabled = { ...cur.disabledIds };
      if (target.checked) delete nextDisabled[id];
      else nextDisabled[id] = true;
      saveClassicAdvicePrefs({ disabledIds: nextDisabled });
      if (race) refreshAdviceCard(race);
      else render();
      return;
    }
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
    if (!["prep", "flow", "pairs", "context", "sheet"].includes(key)) return;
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
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    const race = currentRace();
    if (action === "overview-filter") {
      const next = target.dataset.filter;
      if (["all", "dual_agree", "dual_div"].includes(next)) {
        state.overviewFilter = next;
        render();
      }
      return;
    }
    if (action === "switch-model") {
      const next = target.dataset.model;
      if (next === "v10" || next === "v9" || next === "dual" || next === "v8") {
        state.modelChoice = next === "v8" ? "v9" : next;
        render();
        notify(`已切換雙核檢視視角至 ${modelShortLabel(state.modelChoice)}（正式 cal-v2.1 建議維持鎖定 ${activeChampionShort()}）。`);
      }
      return;
    }
    if (action === "jump-race") {
      const raceNo = Number(target.dataset.race);
      const next = data.races.find((item) => item.no === raceNo);
      if (next) goto(racePath(next));
      return;
    }
    if (action === "classic-advice-mode") {
      const mode = target.dataset.mode;
      if (["flat", "tiered", "capped"].includes(mode)) {
        saveClassicAdvicePrefs({ mode });
        if (race) refreshAdviceCard(race);
        else render();
      }
      return;
    }
    if (action === "classic-advice-min-races") {
      const n = Number(target.dataset.minRaces);
      if ([0, 3, 5, 7].includes(n)) {
        saveClassicAdvicePrefs({ minRaces: n });
        if (race) refreshAdviceCard(race);
        else render();
      }
      return;
    }
    if (action === "reset-classic-advice") {
      saveClassicAdvicePrefs({ disabledIds: {} });
      if (race) refreshAdviceCard(race);
      else render();
      notify("已重設全部建議勾選。");
      return;
    }
    if (action === "copy-full-advice-slip") {
      const plan = computeMeetingAdviceForClassic();
      const eng = window.GuayanBettingAdvice;
      if (!plan || !eng?.formatAdviceSlipText) return notify("正式建議暫不可用。");
      const text = eng.formatAdviceSlipText(plan);
      state.lastCopiedSummary = text;
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        Promise.resolve(navigator.clipboard.writeText(text)).catch(() => {});
      }
      notify("已複製全日 cal-v2.1 穩健 ~3x 模擬注單。");
      return;
    }
    if (action === "copy-advice-summary" && race) {
      const result = computeRaceAdviceSummary(race);
      if (!result) return notify("正式建議暫不可用。");
      const active = result.items.filter(activeClassicAdvice);
      const lines = active.map(i => `[${i.poolLabel}] ${i.selectionText} HK$${i.stakeHkd}`);
      const text = `${meetingDate} R${race.no} cal-v2.1｜${lines.join(" · ") || result.summary.skipReason || "本場未分配注碼"}`;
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
      const plan = computeMeetingAdviceForClassic();
      const item = plan?.items?.find(i => i.id === target.dataset.itemId && activeClassicAdvice(i));
      if (!item) return notify("此項已不在正式建議內。");
      const { pool, raceNo, stakeHkd: stake } = item;
      const horses = item.horses.join(",");
      state.pool = pool;
      state.ticketValues = {
        pool,
        "race-0": String(raceNo),
        "horses-0": horses,
        "bankers-0": "",
        stake: String(Math.max(10, stake || 10)),
        units: "1",
        budget: String(plan.budget),
      };
      state.plan = null;
      state.ticketError = "";
      goto("/research/tickets");
      notify(`已將第 ${raceNo} 場 ${item.selectionText} ${pool}（HK$${Math.max(10, stake || 10)}）帶入模擬注單試算。`);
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
    if (action === "trial-window") {
      const selected = data.races.find((r) => r.no === Number(target.dataset.race));
      if (selected) showTrials(selected, target.dataset.horse, Number(target.dataset.window));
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
  dialog.addEventListener("close", () => {
    dialog.returnValue = "";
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
  function refreshSavedAdvice() {
    const slot = dialog.open && dialog.querySelector("[data-horse-advice]");
    const detailRace = slot && data.races.find(r => r.no === Number(slot.dataset?.race));
    if (detailRace) slot.innerHTML = horseAdviceHtml(detailRace, slot.dataset.horseAdvice);
    if (!adviceReady) return;
    const path = route().path;
    if (path === "/research/tickets" || path === "/markets") {
      // Refresh both market simulation and shortcuts without replacing the
      // live form, including partially typed numbers and the caret.
      const template = document.createElement("template");
      if (template.content) {
        const tickets = path === "/research/tickets";
        template.innerHTML = tickets ? renderTickets() : renderMarkets();
        for (const selector of tickets ? [".classic-ticket-advice", ".ticket-preview"] : ["[data-market-quotes]"]) {
          const next = template.content.querySelector(selector);
          if (next) root.querySelector(selector)?.replaceWith(next);
        }
        return;
      }
    }
    const race = currentRace();
    if (!race && ![home, "/markets", "/research/tickets"].includes(path)) return;
    const edit = document.activeElement;
    const draft = edit?.id === "classic-advice-budget" ? edit.value : null;
    if (race && root.querySelector("#advice-studio")?.replaceWith) {
      refreshAdviceCard(race);
      const pairs = root.querySelector("#analysis-panel-pairs .tabpanel-inner");
      if (pairs) pairs.innerHTML = renderPairResearch(race);
    } else render(true);
    if (draft !== null) {
      const field = document.getElementById("classic-advice-budget");
      if (field) {
        field.value = draft;
        field.focus({ preventScroll: true });
      }
    }
  }
  window.addEventListener("storage", event => {
    if (event.key === advicePrefsKey || event.key === null) refreshSavedAdvice();
  });
  window.HORSE_RACING_RANKING = { weights: engine.WEIGHTS, analyze: engine.analyze };
  window.reviewComparisonForTest = reviewComparisonForTest;
  render();
  void loadAdviceOverlays();
  void initPostrace();
})();
