(function () {
  "use strict";
  // Redirect before classic bootstrap can rewrite the requested meeting.
  if (document.documentElement?.dataset?.redirect === "workbench") {
    location.replace(`workbench.html${location.search}${location.hash}`);
    return;
  }

  const manifestMeetings = Array.isArray(window.MEETINGS_MANIFEST?.meetings) && window.MEETINGS_MANIFEST.meetings.length
    ? window.MEETINGS_MANIFEST.meetings
    : [
        { date: "2026-10-07", serviceEnabled: true, importEnabled: true, hasPostrace: true, hasContext: true, hasSheet: true },
        { date: "2026-10-25", serviceEnabled: false, importEnabled: false, hasPostrace: false, hasContext: false, hasSheet: true },
        { date: "2026-12-09", serviceEnabled: false, importEnabled: true, hasPostrace: false, hasContext: true, hasSheet: false },
      ];
  const byDate = new Map(manifestMeetings.map((m) => [m.date, m]));
  const dates = manifestMeetings.map((m) => m.date);
  const latest = dates[dates.length - 1];
  const contextKeys = [
    "POSTRACE_DATA",
    "MARKET_CONTEXT",
    "WEATHER_CONTEXT",
    "HISTORICAL_WEATHER",
    "MEETING_CONTEXT",
    "V991_PROSPECTIVE_REGISTRY",
    "BARRIER_TRIALS_REGISTRY",
    "V10_SHADOW_REGISTRY",
    "CONDITION_PREP_REGISTRY",
    "OFFICIAL_GEAR_REGISTRY",
    "LIVE_ADJUST_REGISTRY",
    "ODDS_FLOW_REGISTRY",
  ];
  let activeDate = null, navigating = false;

  function requestedDate() {
    const url = new URL(location.href);
    const path = url.hash.slice(1).split("?")[0];
    const meeting = path.match(/^\/meetings\/([^/]+)(?:\/|$)/);
    // Old shared comparison links carry their meeting identity in the hash.
    const comparison = path === "/compare"
      ? new URLSearchParams(url.hash.split("?")[1] || "").get("meetingId")?.slice(0, 10) : null;
    return meeting ? meeting[1] : comparison || url.searchParams.get("meeting") || latest;
  }

  function remember(date) {
    const url = new URL(location.href);
    if (url.searchParams.get("meeting") === date) return;
    url.searchParams.set("meeting", date);
    history.replaceState(null, "", url.href);
  }

  function ensureSelection() {
    if (navigating) return true;
    const date = requestedDate();
    if (date === activeDate) return false;
    navigating = true;
    if (dates.includes(date)) remember(date);
    location.reload();
    return true;
  }

  function select(date) {
    if (!dates.includes(date) || date === activeDate) return;
    const url = new URL(location.href);
    const path = url.hash.slice(1).split("?")[0];
    url.searchParams.set("meeting", date);
    url.hash = ["/markets", "/research/tickets", "/research/review"].includes(path)
      ? path : `/meetings/${date}`;
    navigating = true;
    // A full navigation discards comparison, ticket and review state.
    location.assign(url.href);
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error("所選賽日的本地資料未能載入。"));
      document.head.appendChild(script);
    });
  }

  function tryLoadScript(src) {
    return loadScript(src).catch(() => null);
  }

  function isLoginLocked() {
    return Boolean(
      document.documentElement?.classList?.contains?.("dhr-locked")
    );
  }

  function waitForLoginUnlock() {
    if (!isLoginLocked()) return Promise.resolve();
    return new Promise((resolve) => {
      let observer = null;
      const done = () => {
        if (isLoginLocked()) return;
        window.removeEventListener?.("dhr-unlocked", done);
        observer?.disconnect?.();
        observer = null;
        resolve();
      };
      window.addEventListener?.("dhr-unlocked", done);
      if (typeof window.MutationObserver === "function" && document.documentElement) {
        observer = new window.MutationObserver(done);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      }
    });
  }

  window.MeetingSelector = {
    dates, requestedDate, ensureSelection, select,
    getMeeting: (date) => byDate.get(date) || null,
    serviceEnabled: (date) => !navigating && Boolean(byDate.get(date)?.serviceEnabled) && requestedDate() === date,
    importEnabled: (date) => !navigating && Boolean(byDate.get(date)?.importEnabled) && requestedDate() === date,
  };
  window.MEETING_READY = (async () => {
    const date = requestedDate();
    try {
      if (isLoginLocked()) await waitForLoginUnlock();
      contextKeys.forEach((key) => { delete window[key]; });
      delete window.MEETING_DATA;
      delete window.SHEET_DATA;
      if (!dates.includes(date)) throw new Error("這個賽日不存在，請選擇可用賽日。");
      remember(date);
      await loadScript(`assets/data/meeting-${date}.js`);
      const data = window.MEETING_REGISTRY?.[date];
      if (data?.source.meetingDate !== date) throw new Error("賽日資料不符，已停止載入。");
      window.MEETING_DATA = data;
      activeDate = date;
      const meta = byDate.get(date) || {};
      const overlayTasks = [];
      if (meta.hasPostrace) {
        overlayTasks.push(loadScript(`assets/data/postrace-${date}.js`));
      } else if (meta.importEnabled) {
        overlayTasks.push(tryLoadScript(`assets/data/postrace-${date}.js`));
      }
      if (meta.hasContext) {
        overlayTasks.push(
          tryLoadScript(`assets/data/pool-signals-${date}.js`),
          tryLoadScript(`assets/data/context-${date}.js`),
          tryLoadScript(`assets/data/live-adjust-${date}.js`),
          tryLoadScript(`assets/data/odds-flow-${date}.js`),
        );
      }
      if (meta.hasSheet !== false) {
        overlayTasks.push(tryLoadScript(`assets/data/sheet-${date}.js`));
      }
      if (meta.hasV8Prospective) {
        overlayTasks.push(
          tryLoadScript(`assets/data/v8-prospective-${date}.js`),
          tryLoadScript(`assets/data/v10-full-shadow-${date}.js`),
        );
      }
      if (meta.hasBarrierTrials !== false) {
        overlayTasks.push(tryLoadScript(`assets/data/barrier-trials-${date}.js`));
      }
      overlayTasks.push(
        tryLoadScript(`assets/data/condition-prep-${date}.js`),
        tryLoadScript(`assets/data/official-gear-${date}.js`),
      );
      if (meta.hasV991Prospective) {
        overlayTasks.push(tryLoadScript(`assets/data/v991-prospective-${date}.js`));
      }
      await Promise.all(overlayTasks);
      window.SHEET_DATA = window.SHEET_REGISTRY?.[date]?.meetingDate === date
        && window.SHEET_REGISTRY[date].rankingEligible === false
        ? window.SHEET_REGISTRY[date] : null;
      const selector = document.getElementById("meeting-select");
      if (selector) {
        const sortedDates = [...dates].sort((a, b) => b.localeCompare(a));
        if (typeof selector.innerHTML === "string") {
          selector.innerHTML = sortedDates
            .map((d) => `<option value="${d}"${d === date ? " selected" : ""}>${d}</option>`)
            .join("");
        }
        selector.value = date;
        selector.addEventListener("change", (event) => select(event.target.value));
      }
      await loadScript("assets/js/app.js?v=d2ed31094e");
    } catch (error) {
      document.getElementById("live-status").textContent = error.message;
      const app = document.getElementById("app");
      app.textContent = "請開啟已備妥的賽日：";
      dates.forEach((date) => {
        const link = document.createElement("a");
        const url = new URL(location.href);
        url.searchParams.set("meeting", date);
        url.hash = `/meetings/${date}`;
        link.href = url.href;
        link.textContent = ` ${date} `;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          // Bootstrap may have failed before app.js registered hashchange.
          // A hash-only destination must still load the selected data afresh.
          history.replaceState(null, "", url.href);
          location.reload();
        });
        app.appendChild(link);
      });
    }
  })();
})();
