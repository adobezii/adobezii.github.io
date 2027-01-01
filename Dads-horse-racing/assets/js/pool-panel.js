(function () {
  "use strict";

  const labels = {
    WIN: "獨贏", PLA: "位置", QIN: "連贏", QPL: "位置Q",
    FCT: "二重彩", TRI: "單T", TCE: "三重彩",
  };
  const statuses = {
    available: "可用", partial: "部分", stale: "過舊", not_due: "未到",
    unavailable: "不可用", missing: "缺少", fetch_error: "查詢失敗",
    invalid_time: "時間無效", no_template: "缺樣板", cutoff: "已截止",
    wrong_race: "場次不符", starter_change: "出馬名單變更",
  };
  const esc = (value) => String(value ?? "—").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  const clock = (value) => {
    const timestamp = Date.parse(value || "");
    return Number.isFinite(timestamp)
      ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Hong_Kong", hour: "2-digit", minute: "2-digit",
        second: "2-digit", hourCycle: "h23",
      }).format(timestamp)
      : "—";
  };

  function mount(host, options) {
    if (!host || !options) return () => {};
    let config = { ...options };
    const choices = { pool: "WIN", mark: "live", search: "", selection: "" };
    let disposed = false;
    let timer = null;
    let requestSequence = 0;
    const raceNo = Number(config.raceNo);
    const local = ["localhost", "127.0.0.1", "::1"].includes(window.location?.hostname);
    let signals = config.poolSignals || null;

    function point(mark) {
      const race = signals?.races?.[String(raceNo)];
      return mark === "live" ? race?.live || null : race?.marks?.[mark] || null;
    }
    function latestMark() {
      return ["2", "5", "10", "15", "30"].find((mark) => point(mark)) || "live";
    }
    if (!point("live")) choices.mark = latestMark();

    function supportHtml(current) {
      const support = Array.isArray(current?.support) ? current.support : [];
      return support.length ? `<div class="pool-panel-support">${support.map((horse) => {
        const ranks = Object.entries(horse.ranks || {}).filter(([, rank]) => finite(rank))
          .map(([pool, rank]) => `${esc(labels[pool] || pool)} #${esc(rank)}`).join(" · ");
        return `<span>${esc(config.horseName?.(horse.horse) || `${horse.horse}號`)} · WIN #${esc(horse.winRank ?? "—")}${ranks ? ` · ${ranks}` : ""}${finite(horse.gap) ? ` · 差 ${horse.gap.toFixed(2)}` : ""}${horse.flag ? " · 留意" : ""}</span>`;
      }).join("")}</div>` : "";
    }
    function pointHtml(current, mark) {
      if (!current) return `<p class="pool-panel-empty">${esc(mark === "live" ? "即時" : `T-${mark}`)} · —</p>`;
      const pools = Object.entries(current.pools || {});
      const available = pools.filter(([, pool]) => ["available", "partial"].includes(pool.status)).length;
      const coverage = pools.map(([poolKey, pool]) =>
        `${esc(labels[poolKey] || poolKey)} ${esc(statuses[pool.status] || pool.status || "—")} ${finite(pool.count) ? `${pool.count}/${finite(pool.expected) ? pool.expected : "?"}` : "—"} · 報價 ${clock(pool.asOf)} · 收取 ${clock(pool.receivedAt)}`).join("　");
      const modelLabel = current.modelVersion
        ? (globalThis.GuayanModelView?.resolveModelShort
          ? globalThis.GuayanModelView.resolveModelShort({ modelVersion: current.modelVersion }, current.modelVersion)
          : (/^Hybrid67_V8GroupRoute_33_GBDTv81/i.test(current.modelVersion) ? "V9.0" : current.modelVersion))
        : "";
      return `<div class="pool-panel-point">
        <div class="pool-panel-point-head"><strong>${esc(mark === "live" ? "即時" : `T-${mark}`)}</strong><span>${available}/${pools.length || "?"} 池</span></div>
        <small>開跑 ${clock(current.eventAt)} · 截止 ${clock(current.cutoff)} · ${current.eligible && !current.exploratory ? "已鎖定" : "探索"}${modelLabel ? ` · ${esc(modelLabel)}` : ""}</small>
        <p>${coverage || "—"}</p>${supportHtml(current)}${current.modelReason ? `<small>${esc(current.modelReason)}</small>` : ""}
        ${relationHtml(current)}
      </div>`;
    }
    function relationHtml(current) {
      const pairs = (current?.pairs || []).slice(0, 5).map((pair) => {
        const reverse = pair.key.split("-").reverse().join("-");
        return `<span>${esc(pair.key)} ${formatShare(pair.share)} · ${esc(reverse)} ${formatShare(1 - pair.share)}${pair.reversed ? " · 方向逆轉" : ""}</span>`;
      }).join("");
      const triples = (current?.triples || []).slice(0, 5).map((item) =>
        `<span>${esc(item.key)} · 最熱次序 ${esc(item.topOrder)}（${formatShare(item.concentration)}）${finite(item.triShare) ? ` · 單T ${formatShare(item.triShare)}` : ""}${finite(item.tceShare) ? ` · 三重彩 ${formatShare(item.tceShare)}` : ""}</span>`).join("");
      return pairs || triples ? `<div class="pool-panel-relations">${pairs ? `<div><strong>二重彩</strong>${pairs}</div>` : ""}${triples ? `<div><strong>單T／三重彩</strong>${triples}</div>` : ""}</div>` : "";
    }
    function formatShare(value) { return `${(value * 100).toFixed(1)}%`; }
    function allSelections() {
      const race = signals?.races?.[String(raceNo)];
      const points = [race?.marks?.["30"], race?.marks?.["15"], race?.marks?.["10"], race?.marks?.["5"], race?.marks?.["2"], race?.live];
      const rows = new Map();
      for (const snapshot of points) {
        for (const [pool, data] of Object.entries(snapshot?.pools || {})) {
          for (const row of data.rows || []) {
            const key = `${pool}:${row.key}`;
            if (!rows.has(key)) rows.set(key, { key, pool, row });
          }
        }
      }
      return [...rows.values()];
    }
    function renderTrend(selection) {
      if (!selection) return `<tr><td colspan="6">—</td></tr>`;
      const race = signals?.races?.[String(raceNo)];
      const points = ["30", "15", "10", "5", "2"].map((mark) => [mark, race?.marks?.[mark] || null])
        .concat([["live", race?.live || null]]);
      return points.map(([mark, snapshot]) => {
        const row = snapshot?.pools?.[selection.pool]?.rows?.find((item) => item.key === selection.row.key);
        return `<tr><th scope="row">${mark === "live" ? "即時" : `T-${mark}`}</th>
          <td>${finite(row?.quote) ? `${row.quote.toFixed(1)}倍` : "—"}</td>
          <td>${finite(row?.p) ? `${(row.p * 100).toFixed(1)}%` : "—"}</td>
          <td>${finite(row?.ev) ? `${row.ev >= 0 ? "+" : ""}${(row.ev * 100).toFixed(1)}%` : "—"}</td>
          <td>${finite(row?.change) ? `${row.change >= 0 ? "+" : ""}${(row.change * 100).toFixed(1)}%` : "—"}</td>
          <td>${finite(row?.rank) ? `#${row.rank}` : "—"}${finite(row?.rankChange) ? ` · ${row.rankChange > 0 ? "+" : ""}${row.rankChange}` : ""}</td></tr>`;
      }).join("");
    }
    function render() {
      if (disposed) return;
      const all = allSelections();
      const selectionText = (item) => (item.row.key.match(/\d+/g) || [])
        .map((number) => `${number}號 ${config.horseName?.(Number(number)) || ""}`).join(" ");
      const matching = all.filter((item) => item.pool === choices.pool
        && `${item.row.key} ${selectionText(item)}`.toLocaleLowerCase().includes(choices.search.trim().toLocaleLowerCase()));
      const displayed = matching.slice(0, 40);
      let selected = displayed.find((item) => item.key === choices.selection) || displayed[0] || null;
      choices.selection = selected?.key || "";
      const points = ["30", "15", "10", "5", "2", "live"];
      if (!points.includes(choices.mark)) choices.mark = "live";
      const selectedPoint = point(choices.mark);
      host.innerHTML = `<section class="pool-panel" aria-label="彩池對照">
        <div class="pool-panel-head"><h2>彩池對照</h2><span>研究對照 · 不影響注碼</span></div>
        <div class="pool-panel-marks" role="group" aria-label="時間界碑">${points.map((mark) => `<button type="button" data-pool-mark="${mark}" aria-pressed="${choices.mark === mark}">${mark === "live" ? "即時" : `T-${mark}`}</button>`).join("")}</div>
        ${pointHtml(selectedPoint, choices.mark)}
        <div class="pool-panel-selectors"><label>彩池<select data-pool-filter>${Object.entries(labels).map(([key, label]) => `<option value="${key}"${choices.pool === key ? " selected" : ""}>${label}</option>`).join("")}</select></label>
          <label>搜尋<input type="search" data-pool-search maxlength="60" value="${esc(choices.search)}" placeholder="馬號／組合"></label></div>
        <label class="pool-panel-selection-label">組合<select data-pool-selection>${displayed.map((item) => `<option value="${esc(item.key)}"${item.key === selected?.key ? " selected" : ""}>${esc(item.row.key)} ${esc(selectionText(item))}</option>`).join("")}</select></label>
        <div class="pool-panel-table-wrap" role="region" aria-label="組合六點走勢" tabindex="0"><table><thead><tr><th scope="col">界碑</th><th scope="col">賠率</th><th scope="col">模型概率（未校準）</th><th scope="col">EV（未校準）</th><th scope="col">賠率變化</th><th scope="col">排名變化</th></tr></thead><tbody>${renderTrend(selected)}</tbody></table></div>
        <small>${displayed.length} / ${matching.length} 個組合 · 排名反映相對支持度，並非實際投注額。</small></section>`;
    }
    function update(next) {
      if (!next || next.schemaVersion !== "pool-signals-v1" || next.meetingId !== config.meetingId) return;
      if (signals?.version === next.version) return;
      signals = next;
      if (!point(choices.mark)) choices.mark = latestMark();
      render();
    }
    function onClick(event) {
      const button = event.target.closest?.("[data-pool-mark]");
      if (!button || !host.contains(button)) return;
      choices.mark = button.dataset.poolMark;
      render();
    }
    function onInput(event) {
      if (event.target.matches?.("[data-pool-search]")) {
        choices.search = event.target.value;
        render();
        const input = host.querySelector("[data-pool-search]");
        input?.focus();
        input?.setSelectionRange?.(choices.search.length, choices.search.length);
      }
    }
    function onChange(event) {
      if (event.target.matches?.("[data-pool-filter]")) {
        choices.pool = event.target.value;
        choices.selection = "";
        render();
      } else if (event.target.matches?.("[data-pool-selection]")) {
        choices.selection = event.target.value;
        render();
      }
    }
    host.addEventListener("click", onClick);
    host.addEventListener("input", onInput);
    host.addEventListener("change", onChange);
    render();

    if (config.poll && local) {
      timer = window.setInterval(async () => {
        if (disposed || document.visibilityState === "hidden") return;
        const sequence = ++requestSequence;
        const date = config.date;
        const meetingId = config.meetingId;
        try {
          const response = await fetch(`/api/pool-signals?raceNo=${encodeURIComponent(raceNo)}`, {
            headers: { "X-Meeting-Id": meetingId },
            cache: "no-store",
          });
          if (!response.ok) return;
          const payload = await response.json();
          if (disposed || sequence !== requestSequence || config.date !== date || config.meetingId !== meetingId) return;
          update(payload);
        } catch (_) { /* Keep the static snapshot available while local polling is unavailable. */ }
      }, 30000);
    }
    return {
      update,
      dispose() {
        disposed = true;
        requestSequence++;
        if (timer) window.clearInterval(timer);
        host.removeEventListener("click", onClick);
        host.removeEventListener("input", onInput);
        host.removeEventListener("change", onChange);
      },
    };
  }

  window.PoolPanel = { mount };
})();
