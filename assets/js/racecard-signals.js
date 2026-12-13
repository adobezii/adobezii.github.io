/* Pure, deterministic helpers for double-row racecard badges, last-start drawer summary,
   and 7-dimension score breakdown cards. Works in browser and Node CommonJS. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RacecardSignals = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VALID = new Set(["official", "manual_verified"]);

  function unwrap(x) {
    if (x && typeof x === "object" && Object.hasOwn(x, "value")) {
      return VALID.has(x.status) ? x.value : null;
    }
    return x ?? null;
  }

  function fact(obj, key) {
    if (!obj) return null;
    return unwrap(obj.fields?.[key] ?? obj[key]);
  }

  function scoreTier(score) {
    if (!Number.isFinite(score)) return { key: "insufficient", label: "資料不足", stars: 0 };
    if (score >= 70) return { key: "high", label: "高", stars: score >= 82 ? 5 : 4 };
    if (score >= 40) return { key: "mid", label: "中", stars: score >= 55 ? 3 : 2 };
    return { key: "low", label: "低", stars: 1 };
  }

  function levelFromValue(v) {
    if (!Number.isFinite(v)) return { key: "unavailable", label: "未提供" };
    if (v >= 70) return { key: "high", label: "高" };
    if (v >= 40) return { key: "mid", label: "中" };
    return { key: "low", label: "低" };
  }

  function sortedFormsDesc(entry) {
    const forms = Array.isArray(entry?.formLines) ? entry.formLines : [];
    return [...forms].sort((a, b) => String(unwrap(b.date) || "").localeCompare(String(unwrap(a.date) || "")));
  }

  function computeRunnerBadges(race, item, opts = {}) {
    const entry = item.entry || {};
    const badges = [];
    const tier = scoreTier(item.score);
    if (Number.isFinite(item.score)) {
      badges.push({
        key: "score",
        tone: tier.key === "high" ? "green" : tier.key === "mid" ? "amber" : "muted",
        text: `研究 ${item.score.toFixed(1)}`,
        title: `研究訊號總分 ${item.score.toFixed(1)}（${tier.label}）`,
      });
    } else {
      badges.push({ key: "score", tone: "muted", text: "研究 —", title: "可觀測維度不足" });
    }

    const forms = sortedFormsDesc(entry);
    const lastForm = forms[0] || null;

    // Weight delta vs last race carried weight
    const rawCurrentWt = fact(entry, "weight");
    const rawLastWt = lastForm ? unwrap(lastForm.carriedWeightLb) : null;
    const currentWt = rawCurrentWt == null ? NaN : Number(rawCurrentWt);
    const lastWt = rawLastWt == null ? NaN : Number(rawLastWt);
    if (Number.isFinite(currentWt) && Number.isFinite(lastWt) && currentWt > 0 && lastWt > 0) {
      const delta = Math.round((currentWt - lastWt) * 10) / 10;
      if (delta > 0) {
        badges.push({ key: "weight-up", tone: "rose", text: `▲${delta}磅`, title: `較上仗（${lastWt}磅）加磅 ${delta} 磅` });
      } else if (delta < 0) {
        badges.push({ key: "weight-down", tone: "green", text: `▼${Math.abs(delta)}磅`, title: `較上仗（${lastWt}磅）減磅 ${Math.abs(delta)} 磅` });
      }
    }

    // First time at this distance
    const raceDist = Number(fact(race, "distance"));
    if (Number.isFinite(raceDist) && forms.length > 0) {
      const seenDistances = forms.map((f) => Number(unwrap(f.distanceM))).filter(Number.isFinite);
      if (seenDistances.length > 0 && !seenDistances.includes(raceDist)) {
        badges.push({ key: "first-dist", tone: "blue", text: "首距", title: `近績未曾出戰 ${raceDist} 米` });
      }
    }

    // Wet track top-4 / top-3 badge
    const wetSummary = opts.wetSummary || null;
    if (wetSummary && (wetSummary.top3 > 0 || wetSummary.top4 > 0)) {
      const count = wetSummary.top4 ?? wetSummary.top3;
      badges.push({ key: "wet-king", tone: "blue", text: "🌧 濕地佳績", title: `濕地曾 ${count} 次入前列` });
    }

    // Odds drop signal from market quote series
    const winSeries = opts.winSeries || [];
    if (winSeries.length >= 2) {
      const curr = winSeries[winSeries.length - 1]?.quote?.value?.value;
      const prev = [...winSeries].reverse().find((s) => Date.parse(s.asOf) < Date.parse(winSeries[winSeries.length - 1]?.asOf || ""))?.quote?.value?.value;
      if (Number.isFinite(curr) && Number.isFinite(prev) && prev > 0) {
        const drop = (prev - curr) / prev;
        if (drop >= 0.5) {
          badges.push({ key: "odds-drop", tone: "brown", text: `▼ 落飛 ${(drop * 100).toFixed(0)}%`, title: `獨贏賠率較前值下跌 ${(drop * 100).toFixed(1)}%` });
        } else if (drop >= 0.2) {
          badges.push({ key: "odds-drop", tone: "green", text: `▼ 落飛 ${(drop * 100).toFixed(0)}%`, title: `獨贏賠率較前值下跌 ${(drop * 100).toFixed(1)}%` });
        }
      }
    }

    // Visiting jockey indicator
    if (item.features?.connections?.visitingJockey) {
      badges.push({ key: "visiting", tone: "amber", text: "客串騎師", title: "客串騎師統計樣本較少" });
    }

    // Empirical Morning Trackwork × Gear Pre-Race Traffic-Light badges (advisory only)
    const twg = opts.trackworkGear || null;
    if (twg && Array.isArray(twg.lights)) {
      for (const light of twg.lights) {
        if (light && light.text) {
          badges.push({
            key: light.key || "twg",
            tone: light.tone || "muted",
            text: light.text,
            title: light.title || "",
          });
        }
      }
    }

    return badges;
  }

  function getTrackworkGearSignal(meetingDate, raceNo, horseNo, registry) {
    const reg = registry || (typeof root !== "undefined" ? root.TRACKWORK_GEAR_SIGNALS : null);
    if (!reg || !meetingDate) return null;
    const race = reg[String(meetingDate)]?.races?.[String(raceNo)];
    return race?.runners?.[String(horseNo)] || null;
  }

  function summarizeRaceTrackworkGear(meetingDate, raceNo, registry) {
    const reg = registry || (typeof root !== "undefined" ? root.TRACKWORK_GEAR_SIGNALS : null);
    const race = reg?.[String(meetingDate)]?.races?.[String(raceNo)];
    if (!race || !race.runners) return null;
    const greens = [];
    const reds = [];
    const ambers = [];
    let gearKnown = 0;
    let twKnown = 0;
    const runners = Object.values(race.runners).sort((a, b) => Number(a.no) - Number(b.no));
    for (const r of runners) {
      if (r.gearKnown) gearKnown += 1;
      if (r.twKnown) twKnown += 1;
      for (const l of (r.lights || [])) {
        const entry = { no: r.no, name: r.name, text: l.text, title: l.title || "" };
        if (l.tone === "green") greens.push(entry);
        else if (l.tone === "rose") reds.push(entry);
        else if (l.tone === "amber") ambers.push(entry);
      }
    }
    return {
      total: runners.length,
      gearKnown,
      twKnown,
      greens,
      reds,
      ambers,
    };
  }

  function buildLastStartSummary(entry) {
    const forms = sortedFormsDesc(entry);
    const last = forms[0];
    if (!last) return null;
    return {
      date: unwrap(last.date) || "—",
      venue: unwrap(last.venue) || "—",
      distanceM: unwrap(last.distanceM),
      classBand: unwrap(last.classBand) || "—",
      going: unwrap(last.going) || "—",
      placing: unwrap(last.placing),
      fieldSize: unwrap(last.fieldSize),
      carriedWeightLb: unwrap(last.carriedWeightLb),
      draw: unwrap(last.draw),
      finishTime: unwrap(last.finishTime) || "—",
      sectionalTime: unwrap(last.sectionalTime) || "—",
      beatenLengths: unwrap(last.beatenLengths) || "—",
      rawText: unwrap(last.rawText) || "",
    };
  }

  function buildSevenDimensions(race, item, opts = {}) {
    const f = item.features || {};
    const paceLabel = { fast: "前置步速偏快", slow: "步速偏慢", normal: "基準／平均步速" }[opts.scenario || "normal"] || "基準／平均步速";
    const winSeries = opts.winSeries || [];
    const latestQuote = winSeries.at(-1)?.quote?.value?.value;

    let marketDim;
    const marketHeat = opts.marketHeat || (typeof globalThis !== "undefined" ? globalThis.MarketHeatEngine : null);
    const raceWinOddsMap = opts.raceWinOddsMap || null;
    const hnoKey = String(fact(item.entry, "no"));
    const devig = raceWinOddsMap && marketHeat ? marketHeat.devigWinPower(raceWinOddsMap) : null;
    const impliedP = devig?.status === "available" ? devig.probs[hnoKey] : null;
    const steamVal = opts.steamMap && Number.isFinite(opts.steamMap[hnoKey]) ? opts.steamMap[hnoKey] : null;
    const wpDivVal = opts.wpDivergenceMap && Number.isFinite(opts.wpDivergenceMap[hnoKey]) ? opts.wpDivergenceMap[hnoKey] : null;

    if (Number.isFinite(impliedP)) {
      const mScore = Math.max(0, Math.min(100, Math.round(impliedP * 320)));
      const extras = [];
      if (steamVal != null) extras.push(`Steam ${steamVal >= 0 ? "+" : ""}${steamVal.toFixed(2)}`);
      if (wpDivVal != null) extras.push(`位置偏離 ${wpDivVal >= 0 ? "+" : ""}${(wpDivVal * 100).toFixed(1)}%`);
      marketDim = {
        key: "marketMomentum",
        icon: "💰",
        label: "市場分",
        value: mScore,
        level: levelFromValue(mScore),
        summary: `去抽水隱含勝率 ${(impliedP * 100).toFixed(1)}%（最新賠率 ${Number(latestQuote).toFixed(2)}${extras.length ? ` · ${extras.join(" · ")}` : ""}；前瞻動態 β=0 僅作診斷）`,
        sampleSize: winSeries.length,
      };
    } else if (Number.isFinite(latestQuote)) {
      const mScore = latestQuote <= 4 ? 82 : latestQuote <= 9 ? 62 : 35;
      marketDim = {
        key: "marketMomentum",
        icon: "💰",
        label: "市場分",
        value: mScore,
        level: levelFromValue(mScore),
        summary: `最新獨贏賠率 ${Number(latestQuote).toFixed(2)}（${latestQuote <= 4 ? "熱門關注" : latestQuote <= 9 ? "中游賠率" : "冷門賠率"}）`,
        sampleSize: winSeries.length,
      };
    } else {
      marketDim = {
        key: "marketMomentum",
        icon: "💰",
        label: "市場分",
        value: null,
        level: { key: "unavailable", label: "未提供" },
        summary: "尚無本場即時賠率快照，不參與基準排名",
        sampleSize: 0,
      };
    }

    const paceVal = Number.isFinite(item.scenarioScore) && Number.isFinite(item.baselineScore)
      ? Math.max(0, Math.min(100, 50 + (item.scenarioScore - item.baselineScore) * 3))
      : null;

    const dims = [
      {
        key: "conditionFit",
        icon: "🎯",
        label: "條件匹配",
        value: f.conditionFit?.value ?? null,
        level: levelFromValue(f.conditionFit?.value),
        summary: f.conditionFit?.note || "缺同條件樣本",
        sampleSize: f.conditionFit?.sampleSize ?? 0,
      },
      {
        key: "recentForm",
        icon: "📊",
        label: "近績表現",
        value: f.recentForm?.value ?? null,
        level: levelFromValue(f.recentForm?.value),
        summary: f.recentForm?.note || "缺近期賽績",
        sampleSize: f.recentForm?.sampleSize ?? 0,
      },
      {
        key: "ratingWeightBalance",
        icon: "⚖️",
        label: "評分負磅",
        value: f.ratingWeightBalance?.value ?? null,
        level: levelFromValue(f.ratingWeightBalance?.value),
        summary: f.ratingWeightBalance?.note || "缺評分或負磅資料",
        sampleSize: f.ratingWeightBalance?.sampleSize ?? 0,
      },
      {
        key: "drawCourseFit",
        icon: "🚪",
        label: "檔位統計",
        value: f.drawCourseFit?.value ?? null,
        level: levelFromValue(f.drawCourseFit?.value),
        summary: f.drawCourseFit?.note || "缺場地檔位統計",
        sampleSize: f.drawCourseFit?.sampleSize ?? 0,
      },
      {
        key: "connections",
        icon: "🏇",
        label: "騎練配搭",
        value: f.connections?.value ?? null,
        level: levelFromValue(f.connections?.value),
        summary: f.connections?.note || "缺騎練統計",
        sampleSize: f.connections?.sampleSize ?? 0,
      },
      {
        key: "paceScenario",
        icon: "🏃",
        label: "步速走位",
        value: paceVal,
        level: paceVal == null ? { key: "unavailable", label: "基準" } : levelFromValue(paceVal),
        summary: `情境：${paceLabel}${paceVal == null ? "（未作跑法人工覆核，不額外調整）" : ""}`,
        sampleSize: paceVal == null ? 0 : 1,
      },
      marketDim,
    ];

    return {
      tier: scoreTier(item.score),
      dimensions: dims,
    };
  }

  return {
    scoreTier,
    levelFromValue,
    computeRunnerBadges,
    getTrackworkGearSignal,
    summarizeRaceTrackworkGear,
    buildLastStartSummary,
    buildSevenDimensions,
  };
});
