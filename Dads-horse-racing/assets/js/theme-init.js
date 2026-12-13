(function () {
  "use strict";

  var key = "color-scheme";
  var fontKey = "font-scale";
  var meta = document.querySelector('meta[name="color-scheme"]');
  var root = document.documentElement || {};

  function applyTheme(value, persist) {
    var choice = value === "light" || value === "dark" ? value : "light dark";
    if (meta) meta.content = choice;
    if (root.dataset) root.dataset.theme = choice === "light dark" ? "system" : choice;
    if (!persist) return;
    try {
      if (choice === "light dark") localStorage.setItem(key, "system");
      else localStorage.setItem(key, choice);
    } catch (_) {
      /* Private browsing may block storage; the current document still works. */
    }
  }

  function applyFontScale(value, persist) {
    var scale = value === "large" ? "large" : "normal";
    if (root.dataset) root.dataset.fontScale = scale;
    var btn = document.getElementById("font-scale-btn");
    if (btn) {
      if (btn.setAttribute) btn.setAttribute("aria-pressed", String(scale === "large"));
      btn.textContent = scale === "large" ? "標準字" : "大字";
    }
    if (!persist) return;
    try {
      if (scale === "normal") localStorage.removeItem(fontKey);
      else localStorage.setItem(fontKey, scale);
    } catch (_) {
      /* Ignore storage failure */
    }
  }

  try {
    var saved = localStorage.getItem(key);
    if (saved === "dark" || saved === "light") applyTheme(saved, false);
    else if (saved === "system") applyTheme("light dark", false);
    else applyTheme("light", false);
    applyFontScale(localStorage.getItem(fontKey) || "normal", false);
  } catch (_) {
    applyTheme("light", false);
    applyFontScale("normal", false);
  }

  window.addEventListener("storage", function (event) {
    if (event.key === key) applyTheme(event.newValue || "light", false);
    if (event.key === fontKey) applyFontScale(event.newValue || "normal", false);
  });

  window.__setColorScheme = function (value) { applyTheme(value, true); };
  window.__setFontScale = function (value) { applyFontScale(value, true); };
})();
