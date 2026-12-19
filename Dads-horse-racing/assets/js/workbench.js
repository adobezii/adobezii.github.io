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
    raceMode: "cards",
    sort: "model",
    picksOnly: false,
    tab: "profile",
    lastError: null,
  };

  const main = document.getElementById("workbench-main");
  const select = document.getElementById("wb-meeting-select");
  const runnerDialog = document.getElementById("wb-runner-dialog");
  const importDialog = document.getElementById("wb-import-dialog");
  const toast = document.getElementById("wb-toast");
  let toastTimer = null;
  let dbPromise = null;
  let modelCache = new Map();
  let lastFocus = null;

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

  function normalizeImportedMeeting(raw) {
    const meeting = structuredClone(raw);
    meeting.races = (meeting.races || []).map((race) => {
      const nextRace = {
        ...race,
        no: fieldValue(race.fields?.no) ?? race.no,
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
    if (registry?.races?.length) return `${registry.modelShort || "V9.9.1"} 模型三駒`;
    return "研究評分前三";
  }

  function modelForRace(race) {
    if (modelCache.has(race.no)) return modelCache.get(race.no);
    const byNo = new Map(race.entries.map((entry) => [runnerNumber(entry), entry]));
    const projected = window.V991_PROSPECTIVE_REGISTRY?.[state.date]?.races?.find((item) => item.raceNo === race.no);
    let result;
    if (projected?.pick?.length) {
      result = {
        kind: "top3",
        label: `${window.V991_PROSPECTIVE_REGISTRY[state.date].modelShort || "V9.9.1"} · 模型三駒`,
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
    modelCache.set(race.no, result);
    return result;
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
    try { localStorage.setItem(THEME_KEY, document.documentElement.dataset.theme); } catch (_) {}
  }

  function saveText() {
    try { localStorage.setItem(TEXT_KEY, document.documentElement.dataset.text || "normal"); } catch (_) {}
  }

  function applyPreferences() {
    let theme = "light";
    let text = "normal";
    try {
      theme = localStorage.getItem(THEME_KEY) || "light";
      text = localStorage.getItem(TEXT_KEY) || "normal";
    } catch (_) {}
    document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.text = text === "large" ? "large" : "normal";
  }

  function notify(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("wb-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("wb-show"), 2800);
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

  async function optionalScript(src) {
    try {
      await loadScript(`${src}?v=${Date.now()}`);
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
      `<option value="${esc(date)}"${date === state.date ? " selected" : ""}>${esc(date)}${state.importedDates.includes(date) ? " · 已匯入" : ""}</option>`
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
    render();
    if (route.runnerNo) openRunner(route.raceNo, route.runnerNo, route.tab);
  }

  async function loadMeeting(date) {
    state.lastError = null;
    renderLoading("正在整理馬簿資料…");
    modelCache = new Map();
    const imported = await getImported(date);
    if (imported) {
      state.date = date;
      state.meeting = normalizeImportedMeeting(imported.meeting);
      state.officialGear = null;
      state.racebook = imported.racebook || null;
      state.sourceKind = "imported";
      const route = routeFromHash();
      state.view = route.view;
      state.raceNo = route.raceNo || null;
      fillSelect();
      rememberDate(date);
      render();
      if (route.runnerNo) openRunner(route.raceNo, route.runnerNo, route.tab);
      return;
    }
    const manifest = (window.MEETINGS_MANIFEST?.meetings || []).find((item) => item.date === date);
    if (!manifest) throw new Error("找不到這個賽日的本地資料。");
    await loadScript(`assets/data/meeting-${date}.js?v=${Date.now()}`);
    const meeting = window.MEETING_REGISTRY?.[date];
    if (!meeting || meeting.source?.meetingDate !== date) throw new Error("賽日資料不符，已停止載入。");
    delete window.RACEBOOK_REGISTRY?.[date];
    delete window.V991_PROSPECTIVE_REGISTRY?.[date];
    await optionalScript(`assets/data/racebook-${date}.js`);
    delete window.OFFICIAL_GEAR_REGISTRY?.[date];
    if (manifest.hasOfficialGear) await optionalScript(`assets/data/official-gear-${date}.js`);
    if (manifest.hasV991Prospective || date === DEFAULT_DATE) {
      await optionalScript(`assets/data/v991-prospective-${date}.js`);
    }
    state.date = date;
    state.meeting = meeting;
    state.racebook = window.RACEBOOK_REGISTRY?.[date] || null;
    state.officialGear = window.OFFICIAL_GEAR_REGISTRY?.[date] || null;
    state.sourceKind = "packaged";
    const route = routeFromHash();
    state.view = route.view;
    state.raceNo = route.raceNo || null;
    fillSelect();
    rememberDate(date);
    render();
    if (route.runnerNo) openRunner(route.raceNo, route.runnerNo, route.tab);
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
    main.innerHTML = `<div class="wb-loading" role="status"><span class="wb-spinner" aria-hidden="true"></span><p>${esc(message)}</p></div>`;
  }

  function silkMarkup(entry, raceNo, context) {
    const enrichment = enrichmentFor(raceNo, runnerNumber(entry));
    if (enrichment?.silk) {
      return `<img src="${esc(enrichment.silk)}" alt="${esc(runnerName(entry))} 綵衣" loading="${context === "pick" ? "eager" : "lazy"}" decoding="async">`;
    }
    return `<span class="wb-silk-missing" aria-label="未有 PDF 綵衣">未匯入<br>PDF 綵衣</span>`;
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
      ? `待結算賽前鎖定：${pending.map((p) => `${p.meetingId} (${p.raceCount}場)`).join("、")}`
      : "";

    return `
      <section class="wb-confirmation-panel" aria-label="前瞻確認進度">
        <div class="wb-confirmation-head">
          <strong>前瞻確認進度（乾淨前瞻帳本）</strong>
          <span class="wb-model-pill">${esc(`${prog.meetings}/${targets.meetings} 賽日 · ${prog.races}/${targets.races} 場`)}</span>
        </div>
        <p class="wb-confirmation-meta">${esc(metricsText)}</p>
        ${pendingText ? `<p class="wb-confirmation-pending">${esc(pendingText)}</p>` : ""}
      </section>`;
  }

  function overview() {
    const meeting = state.meeting;
    if (!meeting) return renderFailure(new Error("沒有可顯示的賽日資料。"));
    const date = state.date;
    const venue = venueName(meeting);
    const races = meeting.races || [];
    const modelText = modelLabel();
    const hasSilks = Boolean(state.racebook?.runners);
    const modelNotice = modelText.startsWith("V9.9.1")
      ? "每場固定展示模型首選三匹。點開馬匹，可查看綵衣、詳細往績、步速走位圖和原始馬簿。"
      : "此賽日尚未有對應的 V9.9.1 投影，先以現有研究評分排前三；分數不是勝率。";
    const silkNotice = hasSilks
      ? `已載入 ${state.racebook.coverage?.silks || 0} 匹正選馬的原始綵衣。`
      : "此賽日尚未匯入 PDF 排位馬簿，首頁先顯示馬號與馬名；匯入後會自動補上真實綵衣及詳細資料。";

    main.innerHTML = `
      <section class="wb-page-head">
        <div>
          <p class="wb-eyebrow">${esc(venue)} · ${esc(meeting.source?.course || "")}</p>
          <h1>${esc(shortDate(date))} · 全日賽事一覽</h1>
          <p class="wb-page-summary">先看每場三匹重點，再用綵衣認馬，點一下即可翻閱完整馬簿。</p>
        </div>
        <div class="wb-head-actions">
          <button class="wb-button" type="button" data-wb-action="open-import">取得／匯入馬簿</button>
          <a class="wb-button wb-button-gold" href="classic.html?meeting=${encodeURIComponent(date)}">進階研究工具</a>
        </div>
      </section>
      <div class="wb-model-banner">
        <div class="wb-model-banner-copy">
          <strong>${esc(modelNotice)}</strong>
          <span>${esc(silkNotice)}</span>
        </div>
        <span class="wb-model-pill">${esc(modelText)}</span>
      </div>
      ${renderConfirmationPanel()}
      ${hasSilks ? "" : `<div class="wb-notice wb-notice-gold"><span aria-hidden="true">ⓘ</span><span><strong>尚未包含綵衣及分段往績。</strong> 可按「取得／匯入馬簿」加入此賽日的 PDF；現有模型三駒保持不變。</span></div>`}
      <section class="wb-race-grid" aria-label="${esc(date)} 全日賽事">
        ${races.map((race) => renderRaceCard(race)).join("")}
      </section>
      ${state.officialGear ? `<p class="wb-panel-note" role="note">官方配備擷取時間：${esc(new Date(state.officialGear.capturedAt).toLocaleString("zh-HK", {timeZone: "Asia/Hong_Kong"}))}（香港時間）。V9 Base／Gear 獨贏率：${pairStatus()}。三駒研究候選獨立顯示。</p>` : ""}
      <div class="wb-section-nav">
        <a class="wb-button" href="classic.html?meeting=${encodeURIComponent(date)}">開啟原有研究、賠率與賽後覆盤</a>
      </div>`;
  }

  function renderRaceCard(race) {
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
    return `<article class="wb-race-card" data-race-card="${race.no}">
      <div class="wb-race-card-head">
        <span class="wb-race-number">${String(race.no).padStart(2, "0")}</span>
        <div class="wb-race-card-title">
          <h2>${esc(raceTitle(race))}</h2>
          <div class="wb-race-card-meta">
            <span class="wb-time">${esc(raceTime(race))}</span>
            <span>${esc(raceClass(race))}</span>
            <span>${esc(raceDistance(race) || "—")} 米</span>
            <span>${esc(surfaceName(race))}${courseName(state.meeting, race) ? ` ${esc(courseName(state.meeting, race))}` : ""}</span>
          </div>
        </div>
      </div>
      <div class="wb-picks">
        ${picks.map((entry, index) => renderPick(race, entry, index)).join("")}
      </div>
      <details class="wb-card-details">
        <summary>展開分數及模型說明</summary>
        <div class="wb-detail-picks">${detailRows}</div>
        <p class="wb-panel-note">${esc(model.caveat)}</p>
      </details>
      <div class="wb-card-footer">
        <button class="wb-button" type="button" data-wb-action="compare-picks" data-race="${race.no}">比較三駒</button>
        <button class="wb-button wb-button-primary" type="button" data-wb-action="open-race" data-race="${race.no}">查看全場 ${race.entries.length} 匹</button>
      </div>
    </article>`;
  }

  function renderPick(race, entry, index) {
    const no = runnerNumber(entry);
    return `<button class="wb-pick" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}" aria-label="查看 ${runnerName(entry)}">
      <span class="wb-pick-rank" aria-hidden="true">${index + 1}</span>
      <span class="wb-silk-stage">${silkMarkup(entry, race.no, "pick")}</span>
      <span class="wb-pick-number"><b>${no}</b> 號</span>
      <span class="wb-pick-name">${esc(runnerName(entry))}</span>
      <span class="wb-pick-jockey">${esc(runnerValue(entry, "jockey"))}</span>
    </button>`;
  }

  function renderRace(raceNo) {
    const race = raceByNo(raceNo);
    if (!race) {
      renderOverviewWithNotice("找不到所選場次，已返回全日賽事。");
      return;
    }
    const model = modelForRace(race);
    const entries = [...race.entries];
    if (state.sort === "number") entries.sort((a, b) => runnerNumber(a) - runnerNumber(b));
    else entries.sort((a, b) => {
      const rankA = modelForRunner(race, a).rank || 999;
      const rankB = modelForRunner(race, b).rank || 999;
      return rankA - rankB || runnerNumber(a) - runnerNumber(b);
    });
    const visible = state.picksOnly ? entries.filter((entry) => modelForRunner(race, entry).picked) : entries;
    main.innerHTML = `
      <button class="wb-button wb-back-button" type="button" data-wb-action="home">← 返回全日賽事</button>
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
        </div>
        <span class="wb-compare-count">已選 ${state.compare.length}／${MAX_COMPARE} 匹比較</span>
      </div>
      ${state.raceMode === "cards" ? renderRunnerCards(race, visible) : renderRunnerTable(race, visible)}
      <div class="wb-compare-floating"${state.compare.length ? "" : " hidden"}>
        <span>已選 ${state.compare.length} 匹馬</span>
        <div class="wb-toolbar-group">
          <button class="wb-button wb-button-small" type="button" data-wb-action="clear-compare">清除</button>
          <button class="wb-button wb-button-primary wb-button-small" type="button" data-wb-action="open-compare" data-race="${race.no}"${state.compare.length < 2 ? " disabled" : ""}>並排比較</button>
        </div>
      </div>`;
  }

  function renderRunnerCards(race, entries) {
    if (!entries.length) return `<div class="wb-empty"><p>沒有符合條件的馬匹。</p></div>`;
    return `<section class="wb-runner-grid" aria-label="第 ${race.no} 場出賽馬">${entries.map((entry) => {
      const no = runnerNumber(entry);
      const info = modelForRunner(race, entry);
      const checked = state.compare.includes(no);
      const metric = info.pTop3 != null ? `入前三 ${formatPercent(info.pTop3)}` : (info.score != null ? `研究評分 ${formatScore(info.score)}` : "");
      return `<article class="wb-runner-card${info.picked ? " wb-is-pick" : ""}">
        <button class="wb-runner-silk" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}" aria-label="查看 ${esc(runnerName(entry))}">${silkMarkup(entry, race.no, "runner")}</button>
        <div class="wb-runner-main">
          <div class="wb-runner-topline">
            <span class="wb-horse-no">${no}</span>
            ${info.picked ? `<span class="wb-pill">${info.rank} · ${info.model.kind === "top3" ? "模型三駒" : "評分前三"}</span>` : ""}
          </div>
          <button class="wb-runner-name" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}">${esc(runnerName(entry))}</button>
          <div class="wb-runner-meta">
            <span>騎師 ${esc(runnerValue(entry, "jockey"))}</span>
            <span>練馬師 ${esc(runnerValue(entry, "trainer"))}</span>
            <span>檔 ${esc(runnerValue(entry, "draw") ?? "—")}</span>
            <span>${esc(runnerValue(entry, "weight") ?? "—")} 磅</span>
            <span>配備 ${esc(gearLabel(entry).text)}${gearLabel(entry).official ? " · 官方" : ""}</span>
            ${state.officialGear ? `<span>V9 獨贏率 ${esc(pairedWinLabel(entry))}</span>` : ""}
            ${metric ? `<span>${esc(metric)}</span>` : ""}
          </div>
        </div>
        <div class="wb-runner-actions">
          <label class="wb-check"><input type="checkbox" data-wb-compare="${no}"${checked ? " checked" : ""}${!checked && state.compare.length >= MAX_COMPARE ? " disabled" : ""}> 比較</label>
          <button class="wb-button wb-button-small" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}">馬簿詳情 →</button>
        </div>
      </article>`;
    }).join("")}</section>`;
  }

  function renderRunnerTable(race, entries) {
    return `<div class="wb-table-wrap" role="region" aria-label="第 ${race.no} 場出賽馬資料" tabindex="0"><table class="wb-table">
      <thead><tr><th scope="col">比較</th><th scope="col">馬匹</th><th scope="col">騎師／練馬師</th><th scope="col">檔位</th><th scope="col">負磅</th><th scope="col">配備</th><th scope="col">V9 獨贏率 Base／Gear</th><th scope="col">評分</th><th scope="col">近績</th><th scope="col">模型</th></tr></thead>
      <tbody>${entries.map((entry) => {
        const no = runnerNumber(entry);
        const info = modelForRunner(race, entry);
        const checked = state.compare.includes(no);
        return `<tr>
          <td><label class="wb-check"><input type="checkbox" data-wb-compare="${no}"${checked ? " checked" : ""}${!checked && state.compare.length >= MAX_COMPARE ? " disabled" : ""} aria-label="比較 ${esc(runnerName(entry))}"></label></td>
          <td><div class="wb-table-horse">${silkMarkup(entry, race.no, "table")}<button class="wb-table-link" type="button" data-wb-action="open-runner" data-race="${race.no}" data-no="${no}">${no} 號 · ${esc(runnerName(entry))}</button></div></td>
          <td>${esc(runnerValue(entry, "jockey"))}<br><small>${esc(runnerValue(entry, "trainer"))}</small></td>
          <td>${esc(runnerValue(entry, "draw") ?? "—")}</td><td>${esc(runnerValue(entry, "weight") ?? "—")}</td>
          <td>${esc(gearLabel(entry).text)}${gearLabel(entry).official ? " · 官方" : ""}</td><td>${esc(pairedWinLabel(entry))}</td>
          <td>${esc(runnerValue(entry, "rating") ?? "—")}</td><td>${esc(runnerValue(entry, "form") || "—")}</td>
          <td>${info.picked ? `${info.rank} · ${info.pTop3 != null ? formatPercent(info.pTop3) : formatScore(info.score)}` : "—"}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>`;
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
      ["馬主", profile.owner || "未提供"],
      ["父系", profile.sire || "未提供"],
      ["母系", profile.dam ? `${profile.dam}${profile.damOrigin ? `（${profile.damOrigin}）` : ""}` : "未提供"],
      ["外祖父", profile.damsire || "未提供"],
      ["累積獎金", finite(profile.prizeMoneyHkd) ? `HK$ ${profile.prizeMoneyHkd.toLocaleString("en-US")}` : "未提供"],
      [officialGearFor(entry) ? "官方配備" : "配備", gearLabel(entry, enrichment).text],
      ...(state.officialGear ? [["V9 獨贏率 Base／Gear", pairedWinLabel(entry)]] : []),
    ];
    return `<section class="wb-panel"><h3>馬匹檔案</h3>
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

  function renderRunnerDialog() {
    const race = raceByNo(state.raceNo);
    const entry = runnerByNo(race, state.runnerNo);
    if (!race || !entry) return;
    const no = runnerNumber(entry);
    const enrichment = enrichmentFor(race.no, no);
    const info = modelForRunner(race, entry);
    const tabs = [
      ["profile", "馬匹檔案"], ["form", "詳細往績"], ["stats", "場地騎練"], ["pace", "預計走位"], ["original", "原始馬簿"],
    ];
    runnerDialog.innerHTML = `<div class="wb-runner-sheet">
      <div class="wb-sheet-top">
        <strong>第 ${race.no} 場 · ${esc(runnerName(entry))}</strong>
        <button class="wb-icon-button" type="button" data-wb-action="close-runner" aria-label="關閉馬匹詳情">×</button>
      </div>
      <div class="wb-sheet-scroll" tabindex="-1">
        <section class="wb-horse-hero">
          <div class="wb-horse-hero-silk">${silkMarkup(entry, race.no, "hero")}</div>
          <div class="wb-horse-hero-copy">
            <p class="wb-eyebrow">${no} 號 · ${esc(runnerValue(entry, "code") || "")}</p>
            <h2 id="wb-runner-title">${esc(runnerName(entry))}</h2>
            <p>${esc(runnerValue(entry, "jockey"))} · ${esc(runnerValue(entry, "trainer"))}</p>
            <div class="wb-horse-tags">
              <span class="wb-pill">檔 ${esc(runnerValue(entry, "draw") ?? "—")}</span>
              <span class="wb-pill">${esc(runnerValue(entry, "weight") ?? "—")} 磅</span>
              <span class="wb-pill">評分 ${esc(runnerValue(entry, "rating") ?? "—")}</span>
              ${info.picked ? `<span class="wb-pill">${info.rank} · ${esc(info.model.kind === "top3" ? "模型三駒" : "評分前三")}</span>` : ""}
            </div>
          </div>
        </section>
        <div class="wb-tabs" role="tablist" aria-label="馬匹資料分類">
          ${tabs.map(([key, label]) => `<button type="button" role="tab" aria-selected="${state.tab === key}" data-wb-action="set-tab" data-tab="${key}">${label}</button>`).join("")}
        </div>
        <div role="tabpanel">${renderRunnerTab(race, entry, enrichment)}</div>
      </div>
    </div>`;
    if (!runnerDialog.open) {
      lastFocus = document.activeElement;
      runnerDialog.showModal();
      runnerDialog.querySelector(".wb-sheet-scroll")?.focus({ preventScroll: true });
    }
  }

  function openRunner(raceNo, no, tab = "profile") {
    state.raceNo = Number(raceNo);
    state.runnerNo = Number(no);
    state.tab = tab || "profile";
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

  function render() {
    if (!state.meeting) return;
    if (state.view === "race") renderRace(state.raceNo);
    else if (state.view === "compare") renderCompare(state.raceNo);
    else overview();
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
      loadMeeting(state.date || DEFAULT_DATE).catch(renderFailure);
    } else if (action === "open-import") {
      renderImportDialog().catch(renderFailure);
    } else if (action === "close-import") {
      importDialog.close();
    } else if (action === "toggle-theme") {
      document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      saveTheme();
    } else if (action === "toggle-text") {
      const large = document.documentElement.dataset.text !== "large";
      document.documentElement.dataset.text = large ? "large" : "normal";
      document.querySelector('[data-wb-action="toggle-text"]')?.setAttribute("aria-pressed", String(large));
      saveText();
    } else if (action === "open-race") {
      state.view = "race";
      state.raceNo = Number(button.dataset.race);
      state.compare = [];
      state.picksOnly = false;
      setHash(`#race/${state.raceNo}`);
      render();
      main.focus({ preventScroll: true });
    } else if (action === "open-runner") {
      openRunner(button.dataset.race, button.dataset.no);
    } else if (action === "close-runner") {
      closeRunner();
    } else if (action === "set-tab") {
      state.tab = button.dataset.tab;
      renderRunnerDialog();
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
    } else if (target.id === "wb-sort") {
      state.sort = target.value;
      render();
    } else if (target.id === "wb-picks-only") {
      state.picksOnly = target.checked;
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
    } else if (target.id === "wb-pdf-file" && target.files?.[0]) {
      importPdf(target.files[0]);
    }
  }

  function boot() {
    applyPreferences();
    state.manifest = window.MEETINGS_MANIFEST?.meetings || [];
    document.addEventListener("click", handleClick);
    document.addEventListener("change", handleChange);
    window.addEventListener("popstate", syncRoute);
    window.addEventListener("hashchange", syncRoute);
    runnerDialog.addEventListener("click", (event) => {
      if (event.target === runnerDialog) closeRunner();
    });
    importDialog.addEventListener("click", (event) => {
      if (event.target === importDialog) importDialog.close();
    });
    const urlDate = new URL(location.href).searchParams.get("meeting");
    const routeDate = location.hash.match(/^#\/meetings\/(\d{4}-\d{2}-\d{2})/)?.[1];
    const initialDate = [urlDate, routeDate].find((date) => /^\d{4}-\d{2}-\d{2}$/.test(date || ""))
      || [...packageDates()].sort().at(-1)
      || DEFAULT_DATE;
    state.view = routeFromHash().view;
    state.raceNo = routeFromHash().raceNo || null;
    state.runnerNo = routeFromHash().runnerNo || null;
    loadMeeting(initialDate).catch(renderFailure);
    listImported().then((records) => {
      state.importedDates = records.map((item) => item.date);
      if ((state.view === "overview" || !state.meeting) && records.some((item) => item.date === initialDate)) {
        return loadMeeting(initialDate);
      }
    }).catch(() => {});
  }

  window.GuayanWorkbench = Object.freeze({
    state,
    normalizeImportedMeeting,
    modelForRace,
    officialGearFor,
    pairedWinLabel,
    gearLabel,
    renderRunnerTable,
    renderConfirmationPanel,
    getImported,
    saveImported,
    removeImported,
    listImported,
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
