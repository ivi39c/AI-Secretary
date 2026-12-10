/* AI Secretary 前端入口：負責 Google 登入狀態與基本畫面互動。 */
(function () {
  "use strict";

  // ID Token 僅保存在本頁記憶體，不寫入 Local Storage 或 Cookie。
  let idToken = "";
  let accountEmail = "";

  const statusElement = document.getElementById("status");
  const accountPanel = document.getElementById("account-panel");
  const accountEmailElement = document.getElementById("account-email");
  const signOutButton = document.getElementById("signout-button");

  // 統一更新登入狀態文字與狀態樣式。
  function setStatus(message, state) {
    statusElement.textContent = message;
    statusElement.dataset.state = state || "info";
  }

  // 清除目前頁面記憶體中的登入憑證與帳號資訊。
  function clearSession() {
    idToken = "";
    accountEmail = "";
    accountEmailElement.textContent = "";
    accountPanel.hidden = true;
  }

  // 接收 Google 登入回傳的 ID Token，僅解析 Email 用於畫面顯示。
  function handleCredentialResponse(response) {
    if (!response || !response.credential) {
      setStatus("Google 未回傳有效的登入憑證，請重新嘗試。", "error");
      return;
    }

    idToken = response.credential;

    try {
      // 前端解碼僅供顯示，不能取代後端簽章與 claims 驗證。
      const payloadPart = idToken.split(".")[1];
      const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
      const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
      const payload = JSON.parse(atob(padded));

      accountEmail = typeof payload.email === "string" ? payload.email : "";
      accountEmailElement.textContent = accountEmail;
      document.getElementById("account-name").textContent = "Google 帳號已登入";
      accountPanel.hidden = false;
      setStatus("Google 登入成功。後端身份驗證尚待串接測試。", "success");
    } catch (error) {
      clearSession();
      setStatus("無法讀取登入資訊，請重新嘗試。", "error");
    }
  }

  // 初始化 Google Identity Services。
  function initializeGoogleSignIn() {
    const config = window.AI_SECRETARY_CONFIG;

    if (!config || !config.googleClientId) {
      setStatus("缺少 Google OAuth Client ID 設定。", "error");
      return;
    }

    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setStatus("Google 登入服務尚未載入，請重新整理頁面。", "error");
      return;
    }

    window.google.accounts.id.initialize({
      client_id: config.googleClientId,
      callback: handleCredentialResponse,
      auto_select: false,
      cancel_on_tap_outside: true
    });

    window.google.accounts.id.renderButton(
      document.getElementById("google-signin"),
      {
        type: "standard",
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "rectangular",
        width: 280,
        logo_alignment: "left"
      }
    );

    setStatus("請使用已授權的 Google 帳號登入。", "info");
  }

  // 登出時清除本頁憑證，並停用 Google 自動選取。
  signOutButton.addEventListener("click", function () {
    clearSession();

    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }

    setStatus("已登出。", "info");
  });

  // Google SDK 以 async 載入，等待 SDK 就緒後再初始化。
  let attempts = 0;
  const maxAttempts = 30;

  function waitForGoogleSdk() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      initializeGoogleSignIn();
      return;
    }

    attempts += 1;
    if (attempts >= maxAttempts) {
      setStatus("Google 登入服務載入逾時，請重新整理頁面。", "error");
      return;
    }

    window.setTimeout(waitForGoogleSdk, 200);
  }

  waitForGoogleSdk();
})();