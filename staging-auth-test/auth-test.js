/* AI Secretary v4.4 Staging 專用前端，只執行 Google 登入與 auth_test。 */
(function () {
  "use strict";

  const config = window.AI_SECRETARY_STAGING_CONFIG;

  const signInContainer = document.getElementById("google-signin");
  const statusElement = document.getElementById("status");
  const accountPanel = document.getElementById("account-panel");
  const accountName = document.getElementById("account-name");
  const accountEmail = document.getElementById("account-email");
  const signOutButton = document.getElementById("signout-button");
  const authTestPanel = document.getElementById("auth-test-panel");
  const authTestButton = document.getElementById("auth-test-button");
  const authTestStatus = document.getElementById("auth-test-status");
  const authTestOutput = document.getElementById("auth-test-output");

  // ID Token 僅保存在本頁記憶體，不寫入任何瀏覽器儲存空間。
  let idToken = null;

  // 統一更新畫面狀態，避免將 API 回應插入 HTML。
  function setStatus(element, message, state) {
    element.textContent = message;
    element.dataset.state = state || "info";
  }

  // 僅解析 Token payload 供 Email 顯示，身份判定一律交由後端完成。
  function readDisplayEmail(token) {
    try {
      const payloadPart = token.split(".")[1];
      const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
      const payload = JSON.parse(atob(normalized));
      return typeof payload.email === "string" ? payload.email : "";
    } catch (error) {
      return "";
    }
  }

  // 清除目前頁面的登入狀態與驗證結果。
  function clearSession() {
    idToken = null;
    accountPanel.hidden = true;
    authTestPanel.hidden = true;
    authTestButton.disabled = false;
    authTestOutput.textContent = "";
    setStatus(authTestStatus, "登入後可執行身份驗證。", "info");
  }

  // Google 登入成功後只保留記憶體中的 ID Token。
  function handleCredentialResponse(response) {
    if (!response || typeof response.credential !== "string") {
      clearSession();
      setStatus(statusElement, "Google 未回傳有效登入憑證，請重新嘗試。", "error");
      return;
    }

    idToken = response.credential;
    accountEmail.textContent = readDisplayEmail(idToken);
    accountName.textContent = "Google 帳號已登入";
    accountPanel.hidden = false;
    authTestPanel.hidden = false;
    authTestOutput.textContent = "";
    setStatus(authTestStatus, "尚未呼叫後端。按下按鈕後才會送出 ID Token。", "info");
    setStatus(statusElement, "Google 登入成功，可以執行 Staging 身份驗證。", "success");
  }

  // 僅向 v4.4 Staging 送出 auth_test，不接受前端指定其他 action。
  async function runAuthTest() {
    if (!idToken) {
      setStatus(authTestStatus, "目前沒有有效登入憑證，請重新登入。", "error");
      return;
    }

    if (!config || config.authTestOnly !== true || !config.apiUrl) {
      setStatus(authTestStatus, "Staging 測試設定不完整，已停止請求。", "error");
      return;
    }

    authTestButton.disabled = true;
    authTestOutput.textContent = "";
    setStatus(authTestStatus, "正在向 v4.4 Staging 驗證 Google 身份……", "info");

    try {
      // 使用 text/plain，避免 application/json 觸發一般 CORS preflight。
      const response = await fetch(config.apiUrl, {
        method: "POST",
        mode: "cors",
        redirect: "follow",
        cache: "no-store",
        credentials: "omit",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify({
          action: "auth_test",
          idToken: idToken
        })
      });

      const responseText = await response.text();
      let result;

      try {
        result = JSON.parse(responseText);
      } catch (parseError) {
        setStatus(authTestStatus, "後端有回應，但內容不是可解析的 JSON。", "error");
        authTestOutput.textContent = responseText.slice(0, 2000);
        return;
      }

      // 只顯示必要的身份欄位，不顯示或記錄任何 Token。
      if (response.ok && result && result.ok === true && result.principal) {
        const principal = result.principal;
        const summary = {
          userId: principal.userId || null,
          role: principal.role || null,
          status: principal.status || null,
          teamId: principal.teamId || null,
          email: principal.email || null
        };

        authTestOutput.textContent = JSON.stringify(summary, null, 2);
        setStatus(authTestStatus, "後端身份驗證成功。此測試沒有讀取或修改 CRM。", "success");
      } else {
        authTestOutput.textContent = JSON.stringify(result, null, 2);
        setStatus(
          authTestStatus,
          "身份驗證未通過：" + ((result && (result.error || result.code)) || "未知錯誤"),
          "error"
        );
      }
    } catch (error) {
      // 不輸出 Token；瀏覽器錯誤可能與 CORS、重新導向或網路有關。
      setStatus(
        authTestStatus,
        "瀏覽器無法讀取後端回應，請檢查 CORS 與 Apps Script 執行項目。",
        "error"
      );
      authTestOutput.textContent = error && error.message ? error.message : String(error);
    } finally {
      authTestButton.disabled = false;
    }
  }

  // Google Identity Services 可能晚於頁面載入，有限次等待 SDK 就緒。
  function waitForGoogleSdk(attempt) {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.initialize({
        client_id: config.googleClientId,
        callback: handleCredentialResponse,
        auto_select: false,
        cancel_on_tap_outside: true
      });

      window.google.accounts.id.renderButton(signInContainer, {
        type: "standard",
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "rectangular",
        width: 280,
        logo_alignment: "left"
      });

      setStatus(statusElement, "請使用已授權的 Google 帳號登入。", "info");
      return;
    }

    if (attempt >= 30) {
      setStatus(statusElement, "Google 登入服務載入逾時，請重新整理頁面。", "error");
      return;
    }

    window.setTimeout(function () {
      waitForGoogleSdk(attempt + 1);
    }, 200);
  }

  // 綁定唯一可執行的後端操作。
  authTestButton.addEventListener("click", runAuthTest);

  // 登出時清除記憶體憑證，並停用 Google 自動選取。
  signOutButton.addEventListener("click", function () {
    clearSession();

    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }

    setStatus(statusElement, "已登出。", "info");
  });

  // 預設先隱藏測試面板，必須完成 Google 登入才能顯示。
  clearSession();
  waitForGoogleSdk(0);
})();
