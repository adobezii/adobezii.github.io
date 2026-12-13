(function () {
  "use strict";

  var key = "color-scheme";
  var meta = document.querySelector('meta[name="color-scheme"]');
  var root = document.documentElement || {};

  function apply(value) {
    var choice = value === "light" || value === "dark" ? value : "light dark";
    if (meta) meta.content = choice;
    if (root.dataset) root.dataset.theme = choice === "light dark" ? "system" : choice;
    try {
      if (choice === "light dark") localStorage.removeItem(key);
      else localStorage.setItem(key, choice);
    } catch (_) {
      /* Private browsing may block storage; the current document still works. */
    }
  }

  try {
    var saved = localStorage.getItem(key);
    if (saved === "light" || saved === "dark") apply(saved);
    else if (root.dataset) root.dataset.theme = "system";
  } catch (_) {
    if (root.dataset) root.dataset.theme = "system";
  }

  window.addEventListener("storage", function (event) {
    if (event.key === key) apply(event.newValue || "system");
  });

  window.__setColorScheme = apply;
})();
