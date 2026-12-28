(function () {
  "use strict";

  var THEME_KEY = "color-scheme";
  var FONT_KEY = "font-scale";
  var LEGACY_THEME_KEY = "guayan-workbench-theme";
  var LEGACY_FONT_KEY = "guayan-workbench-text";
  var meta = document.querySelector && document.querySelector('meta[name="color-scheme"]');
  var root = document.documentElement || {};
  var currentTheme = "light";
  var currentFontScale = "normal";

  function normalizeTheme(value) {
    if (value === "dark") return "dark";
    if (value === "system" || value === "light dark") return "system";
    return "light";
  }

  function resolvedThemeOf(mode) {
    if (mode === "dark") return "dark";
    if (mode === "light") return "light";
    try {
      if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
        return "dark";
      }
    } catch (_) {}
    return "light";
  }

  function syncThemeControls() {
    if (typeof document.querySelectorAll !== "function") return;
    var themeBtns = document.querySelectorAll("[data-theme-choice]");
    for (var i = 0; i < themeBtns.length; i += 1) {
      var btn = themeBtns[i];
      if (btn.setAttribute) {
        btn.setAttribute("aria-pressed", String(btn.dataset && btn.dataset.themeChoice === currentTheme));
      }
    }
    var fontBtns = document.querySelectorAll("[data-font-scale-choice]");
    for (var j = 0; j < fontBtns.length; j += 1) {
      var fbtn = fontBtns[j];
      if (fbtn.setAttribute) {
        fbtn.setAttribute("aria-pressed", String(fbtn.dataset && fbtn.dataset.fontScaleChoice === currentFontScale));
      }
    }
    var wbTextBtn = document.querySelector('[data-wb-action="toggle-text"]');
    if (wbTextBtn && wbTextBtn.setAttribute) {
      wbTextBtn.setAttribute("aria-pressed", String(currentFontScale === "large"));
    }
  }

  function applyTheme(value, persist) {
    var mode = normalizeTheme(value);
    currentTheme = mode;
    if (meta) meta.content = mode === "system" ? "light dark" : mode;
    if (root.dataset) root.dataset.theme = mode;
    syncThemeControls();
    if (!persist) return;
    try {
      localStorage.setItem(THEME_KEY, mode);
      localStorage.setItem(LEGACY_THEME_KEY, resolvedThemeOf(mode));
    } catch (_) {
      /* Private browsing may block storage; the current document still works. */
    }
  }

  function applyFontScale(value, persist) {
    var scale = value === "large" ? "large" : "normal";
    currentFontScale = scale;
    if (root.dataset) {
      root.dataset.fontScale = scale;
      root.dataset.text = scale;
    }
    var btn = document.getElementById && document.getElementById("font-scale-btn");
    if (btn) {
      if (btn.setAttribute) btn.setAttribute("aria-pressed", String(scale === "large"));
      btn.textContent = scale === "large" ? "標準字" : "大字";
    }
    syncThemeControls();
    if (!persist) return;
    try {
      if (scale === "normal") {
        localStorage.removeItem(FONT_KEY);
        localStorage.setItem(LEGACY_FONT_KEY, "normal");
      } else {
        localStorage.setItem(FONT_KEY, scale);
        localStorage.setItem(LEGACY_FONT_KEY, scale);
      }
    } catch (_) {
      /* Ignore storage failure */
    }
  }

  function readInitialTheme() {
    try {
      var saved = localStorage.getItem(THEME_KEY);
      if (saved === "dark" || saved === "light" || saved === "system") return saved;
      var legacy = localStorage.getItem(LEGACY_THEME_KEY);
      if (legacy === "dark" || legacy === "light") {
        localStorage.setItem(THEME_KEY, legacy);
        return legacy;
      }
    } catch (_) {}
    return "light";
  }

  function readInitialFontScale() {
    try {
      var saved = localStorage.getItem(FONT_KEY);
      if (saved === "large" || saved === "normal") return saved;
      var legacy = localStorage.getItem(LEGACY_FONT_KEY);
      if (legacy === "large") {
        localStorage.setItem(FONT_KEY, "large");
        return "large";
      }
    } catch (_) {}
    return "normal";
  }

  applyTheme(readInitialTheme(), false);
  applyFontScale(readInitialFontScale(), false);

  if (typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", function () {
      applyFontScale(currentFontScale, false);
      syncThemeControls();
    });
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("storage", function (event) {
      if (event.key === THEME_KEY) applyTheme(event.newValue || "light", false);
      if (event.key === FONT_KEY) applyFontScale(event.newValue || "normal", false);
    });
  }

  window.__setColorScheme = function (value) { applyTheme(value, true); };
  window.__setFontScale = function (value) { applyFontScale(value, true); };
  window.__getThemeState = function () {
    return {
      theme: currentTheme,
      resolvedTheme: resolvedThemeOf(currentTheme),
      fontScale: currentFontScale,
    };
  };
})();
