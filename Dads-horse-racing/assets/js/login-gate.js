(function () {
  "use strict";

  const STORAGE_KEY = "dhr-auth-until";
  const PASSWORD_HASH = "673ee03be06558958a64b58c533dc6944327df287f1996c54cc9dedf8a196214";
  const SESSION_MS = 12 * 60 * 60 * 1000;
  const LOCK_STYLE_ID = "dhr-login-gate-style";

  function isUnlocked() {
    try {
      const until = Number(sessionStorage.getItem(STORAGE_KEY) || 0);
      return Number.isFinite(until) && until > Date.now();
    } catch (_) {
      return false;
    }
  }

  // 在 <head> 載入當下同步加上鎖定樣式，避免未登入前閃現背景載入畫面
  function prelock() {
    if (isUnlocked()) return false;
    document.documentElement.classList.add("dhr-locked");
    if (!document.getElementById(LOCK_STYLE_ID)) {
      const style = document.createElement("style");
      style.id = LOCK_STYLE_ID;
      style.textContent =
        "html.dhr-locked,html.dhr-locked body{overflow:hidden!important;background:#041010!important}" +
        "html.dhr-locked body>*:not(#dhr-login-gate){display:none!important}" +
        "#dhr-login-gate{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 50% 10%,#173f3a 0,#071b1c 55%,#041010 100%);color:#f4efe5;font-family:system-ui,-apple-system,'Noto Sans TC',sans-serif}" +
        ".dhr-login-card{width:min(100%,360px);padding:32px 28px;border:1px solid rgba(210,182,113,.4);border-radius:20px;background:rgba(8,28,28,.9);box-shadow:0 24px 80px rgba(0,0,0,.45)}" +
        ".dhr-login-mark{width:52px;height:52px;display:grid;place-items:center;margin-bottom:20px;border:1px solid #d2b671;border-radius:14px;color:#d2b671;font-size:26px;font-weight:700}" +
        ".dhr-login-eyebrow{color:#d2b671;font-size:11px;letter-spacing:.18em;margin-bottom:8px}" +
        ".dhr-login-card h2{margin:0 0 8px;font-size:24px}.dhr-login-card p{margin:0 0 22px;color:#b8c8c3;font-size:14px}" +
        ".dhr-login-card label{display:block;margin-bottom:8px;color:#d8e2de;font-size:13px}" +
        ".dhr-login-card input{box-sizing:border-box;width:100%;padding:13px 14px;border:1px solid #3e625c;border-radius:10px;background:#0d2928;color:#fff;font-size:18px;letter-spacing:.18em;outline:none}" +
        ".dhr-login-card input:focus{border-color:#d2b671;box-shadow:0 0 0 3px rgba(210,182,113,.15)}" +
        ".dhr-login-card button{width:100%;margin-top:14px;padding:13px;border:0;border-radius:10px;background:#d2b671;color:#10211f;font-size:15px;font-weight:700;cursor:pointer}" +
        ".dhr-login-card button:disabled{opacity:.6;cursor:wait}.dhr-login-error{min-height:20px;margin:12px 0 0!important;color:#ff9e91!important;font-size:13px!important}";
      (document.head || document.documentElement).appendChild(style);
    }
    return true;
  }

  function install() {
    // 跳轉頁無需掛載登入框，避免雙重閃爍
    if (document.documentElement?.dataset?.redirect === "workbench") return;
    if (isUnlocked()) {
      document.documentElement.classList.remove("dhr-locked");
      return;
    }
    if (document.getElementById("dhr-login-gate")) return;

    prelock();
    const gate = document.createElement("section");
    gate.id = "dhr-login-gate";
    gate.setAttribute("role", "dialog");
    gate.setAttribute("aria-modal", "true");
    gate.setAttribute("aria-labelledby", "dhr-login-title");
    gate.innerHTML =
      '<div class="dhr-login-card">' +
        '<div class="dhr-login-mark">谷</div>' +
        '<div class="dhr-login-eyebrow">DADS HORSE RACING</div>' +
        '<h2 id="dhr-login-title">研究資料登入</h2>' +
        '<p>請輸入存取密碼。</p>' +
        '<label for="dhr-password">密碼</label>' +
        '<input id="dhr-password" type="password" inputmode="numeric" autocomplete="current-password" autofocus>' +
        '<button id="dhr-login-submit" type="button">進入工作台</button>' +
        '<p id="dhr-login-error" class="dhr-login-error" role="alert"></p>' +
      '</div>';
    document.body.appendChild(gate);

    const input = gate.querySelector("#dhr-password");
    const button = gate.querySelector("#dhr-login-submit");
    const error = gate.querySelector("#dhr-login-error");

    async function digest(value) {
      const bytes = new TextEncoder().encode(value);
      const result = await crypto.subtle.digest("SHA-256", bytes);
      return [...new Uint8Array(result)].map((x) => x.toString(16).padStart(2, "0")).join("");
    }

    async function submit() {
      const value = input.value;
      if (!value) {
        error.textContent = "請輸入密碼。";
        input.focus();
        return;
      }
      button.disabled = true;
      error.textContent = "驗證中…";
      try {
        const actual = await digest(value);
        if (actual !== PASSWORD_HASH) {
          error.textContent = "密碼不正確，請再試一次。";
          input.value = "";
          input.focus();
          return;
        }
        try {
          sessionStorage.setItem(STORAGE_KEY, String(Date.now() + SESSION_MS));
        } catch (_) {}
        gate.remove();
        document.documentElement.classList.remove("dhr-locked");
        try {
          window.dispatchEvent(new Event("dhr-unlocked"));
        } catch (_) {}
      } catch (_) {
        error.textContent = "瀏覽器不支援安全驗證，請重新整理。";
      } finally {
        button.disabled = false;
      }
    }

    button.addEventListener("click", submit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") submit();
    });
    setTimeout(() => input.focus(), 0);
  }

  if (document.documentElement?.dataset?.redirect !== "workbench") {
    prelock();
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", install, { once: true });
    } else {
      install();
    }
  }
})();
