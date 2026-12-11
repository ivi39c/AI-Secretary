/* AI Secretary 前端入口：負責 Google 登入狀態與後端身份驗證測試。 */
(function () {
  "use strict";

  // ID Token 僅保存在本頁記憶體，不寫入 Local Storage、Cookie 或網址。
  let idToken = "";
  let accountEmail = "";

  const statusElement = document.getElementById("status");
  const accountPanel = document.getElementById("account-panel");
  const accountEmailElement = document.getElementById("account-email");
  const signOutButton = document.getElementById("signout-button");
  const backendTestPanel = document.getElementById("backend-test-panel");
  const backendTestButton = document.getElementById("backend-test-button");
  const backendTestStatus = document.getElementById("backend-test-status");
  const backendTestOutput = document.getElementById("backend-test-output");
  const bindingPanel = document.getElementById("binding-panel");
  const bindingCodeInput = document.getElementById("binding-code");
  const bindingButton = document.getElementById("binding-button");
  const bindingStatus = document.getElementById("binding-status");
  const bindingOutput = document.getElementById("binding-output");
  const crmSmokePanel = document.getElementById("crm-smoke-panel");
  const crmSmokeButton = document.getElementById("crm-smoke-button");
  const crmSmokeStatus = document.getElementById("crm-smoke-status");
  const crmSmokeOutput = document.getElementById("crm-smoke-output");

  // 只有最近一次 auth_test 成功確認的 principal 才能解鎖 CRM 測試。
  let authenticatedPrincipal = null;

  // 統一更新登入狀態文字與狀態樣式。
  function setStatus(message, state) {
    statusElement.textContent = message;
    statusElement.dataset.state = state || "info";
  }

  // 更新後端測試結果，所有內容都以純文字呈現，避免插入 HTML。
  function setBackendTestResult(message, state, output) {
    backendTestStatus.textContent = message;
    backendTestStatus.dataset.state = state || "info";
    backendTestOutput.textContent = output || "";
  }

  // 清除目前頁面記憶體中的登入憑證與測試結果。
  function clearSession() {
    idToken = "";
    accountEmail = "";
    accountEmailElement.textContent = "";
    accountPanel.hidden = true;
    backendTestPanel.hidden = true;
    bindingPanel.hidden = true;
    crmSmokePanel.hidden = true;
    crmSmokeButton.disabled = true;
    authenticatedPrincipal = null;
    setCrmSmokeResult("完成身份驗證後才能執行。", "info", "");
    bindingButton.disabled = false;
    bindingCodeInput.value = "";
    setBindingResult("登入核准的 Google 帳號後即可進行綁定。", "info", "");
    backendTestButton.disabled = false;
    setBackendTestResult("登入後可手動執行身份驗證測試。", "info", "");
  }

  // 更新 CRM 只讀測試結果，畫面以純文字呈現 API 回應。
  function setCrmSmokeResult(message, state, output) {
    crmSmokeStatus.textContent = message;
    crmSmokeStatus.dataset.state = state || "info";
    crmSmokeOutput.textContent = output || "";
  }

  // 更新身份綁定結果；刻意不顯示 Google sub 或任何 Token。
  function setBindingResult(message, state, output) {
    bindingStatus.textContent = message;
    bindingStatus.dataset.state = state || "info";
    bindingOutput.textContent = output || "";
  }

  // 呼叫後端 bind_google_identity，Member_ID 與 Role 完全由後端決定。
  async function runM001Binding() {
    const config = window.AI_SECRETARY_CONFIG;
    const bindingCode = bindingCodeInput.value.trim();

    if (!idToken) {
      setBindingResult("登入狀態已失效，請重新登入。", "error", "");
      return;
    }
    if (!bindingCode) {
      setBindingResult("請輸入一次性綁定碼。", "error", "");
      return;
    }
    if (!config || !config.apiUrl) {
      setBindingResult("缺少 Apps Script API URL 設定。", "error", "");
      return;
    }

    bindingButton.disabled = true;
    setBindingResult("正在向後端驗證 Google 身份與一次性綁定碼……", "info", "");

    try {
      // Token 與綁定碼只透過 HTTPS POST body 傳送，不放入網址或瀏覽器儲存空間。
      const response = await fetch(config.apiUrl, {
        method: "POST",
        mode: "cors",
        redirect: "follow",
        cache: "no-store",
        credentials: "omit",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "bind_google_identity",
          idToken: idToken,
          bindingCode: bindingCode
        })
      });

      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch (parseError) {
        setBindingResult("後端有回應，但內容不是可解析的 JSON。", "error", responseText.slice(0, 3000));
        return;
      }

      if (response.ok && result && result.ok === true && result.binding) {
        // 僅顯示非敏感摘要，不顯示 sub。
        const summary = {
          memberId: result.binding.memberId,
          email: result.binding.email,
          role: result.binding.role,
          status: result.binding.status,
          binding: result.binding.binding
        };
        setBindingResult("Google 身份綁定成功。請接著執行 auth_test 驗證。", "success", JSON.stringify(summary, null, 2));
      } else {
        const message = (result && (result.message || result.error || result.code)) || ("HTTP " + response.status);
        setBindingResult("身份綁定未完成：" + message, "error", JSON.stringify(result, null, 2));
      }
    } catch (error) {
      const detail = error && error.message ? error.message : String(error);
      setBindingResult("瀏覽器無法讀取後端回應，請同時檢查 Apps Script 執行項目。", "error", detail);
    } finally {
      // 不論成功或失敗，都清空輸入欄位，避免綁定碼留在頁面上。
      bindingCodeInput.value = "";
      bindingButton.disabled = false;
    }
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
      backendTestPanel.hidden = false;
      bindingPanel.hidden = false;
      crmSmokePanel.hidden = true;
      crmSmokeButton.disabled = true;
      authenticatedPrincipal = null;
      setCrmSmokeResult("完成身份驗證後才能執行。", "info", "");
      setBackendTestResult("尚未呼叫後端。按下按鈕後才會送出 ID Token。", "info", "");
      setStatus("Google 登入成功。可以進行後端身份驗證測試。", "success");
    } catch (error) {
      clearSession();
      setStatus("無法讀取登入資訊，請重新嘗試。", "error");
    }
  }

  // 呼叫 Apps Script 的 auth_test，只驗證身份，不讀取 CRM 名單。
  async function runBackendAuthTest() {
    const config = window.AI_SECRETARY_CONFIG;

    if (!idToken) {
      setBackendTestResult("目前沒有有效的登入憑證，請重新登入。", "error", "");
      return;
    }

    if (!config || !config.apiUrl) {
      setBackendTestResult("缺少 Apps Script API URL 設定。", "error", "");
      return;
    }

    // 每次重新驗證前先撤銷舊的前端測試資格，避免沿用過期 principal。
    authenticatedPrincipal = null;
    crmSmokePanel.hidden = true;
    crmSmokeButton.disabled = true;
    setCrmSmokeResult("等待本次身份驗證結果。", "info", "");

    backendTestButton.disabled = true;
    setBackendTestResult("正在將 ID Token 傳送至 Staging 後端驗證……", "info", "");

    try {
      // 使用 text/plain 避免 application/json 觸發一般 CORS preflight。
      // Apps Script 後端從 e.postData.contents 解析 JSON body。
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
        setBackendTestResult(
          "後端有回應，但內容不是可解析的 JSON。",
          "error",
          responseText.slice(0, 4000)
        );
        return;
      }

      // Apps Script 可能以 HTTP 200 回傳應用層錯誤，需同時檢查 JSON 的 ok。
      const output = JSON.stringify(result, null, 2);
      if (response.ok && result && result.ok === true && result.principal) {
        authenticatedPrincipal = result.principal;
        const isM001Admin =
          authenticatedPrincipal.userId === "M001" &&
          authenticatedPrincipal.role === "ADMIN" &&
          authenticatedPrincipal.status === "ACTIVE";

        crmSmokePanel.hidden = !isM001Admin;
        crmSmokeButton.disabled = !isM001Admin;
        setCrmSmokeResult(
          isM001Admin
            ? "身份確認為 M001 ADMIN。可手動執行自己的 CRM 只讀測試。"
            : "目前身份不是 M001 ACTIVE ADMIN，已停用此測試。",
          isM001Admin ? "success" : "error",
          ""
        );
        setBackendTestResult(
          "後端身份驗證成功。這次測試沒有讀取或修改 CRM。",
          "success",
          output
        );
      } else {
        const errorMessage =
          (result && (result.message || result.error || result.code)) ||
          ("HTTP " + response.status);
        setBackendTestResult(
          "後端收到請求，但身份驗證未通過：" + errorMessage,
          "error",
          output
        );
      }
    } catch (error) {
      // fetch 發生 TypeError 時，常見原因包含 CORS 或 ContentService 重新導向。
      // 此時無法單憑前端錯誤判斷後端是否已收到請求。
      const detail = error && error.message ? error.message : String(error);
      setBackendTestResult(
        "瀏覽器無法讀取後端回應。可能涉及 CORS、Apps Script 重新導向或網路錯誤。",
        "error",
        "瀏覽器訊息：" + detail +
          "\n\n請同時查看 Apps Script「執行項目」，確認 doPost 是否有收到這次請求。"
      );
    } finally {
      backendTestButton.disabled = false;
    }
  }

  // 僅允許已驗證的 M001 ADMIN 讀取自己的 CRM，最多 10 筆。
  async function runM001CrmSmokeTest() {
    const config = window.AI_SECRETARY_CONFIG;

    if (!idToken || !authenticatedPrincipal ||
        authenticatedPrincipal.userId !== "M001" ||
        authenticatedPrincipal.role !== "ADMIN" ||
        authenticatedPrincipal.status !== "ACTIVE") {
      setCrmSmokeResult("尚未確認 M001 ACTIVE ADMIN 身份，拒絕執行。", "error", "");
      return;
    }
    if (!config || !config.apiUrl) {
      setCrmSmokeResult("缺少 Apps Script API URL 設定。", "error", "");
      return;
    }

    crmSmokeButton.disabled = true;
    setCrmSmokeResult("正在讀取 M001 CRM，最多 10 筆……", "info", "");

    try {
      const response = await fetch(config.apiUrl, {
        method: "POST",
        mode: "cors",
        redirect: "follow",
        cache: "no-store",
        credentials: "omit",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "listPeople",
          idToken: idToken,
          ownerId: "M001",
          limit: 10,
          offset: 0
        })
      });

      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch (parseError) {
        setCrmSmokeResult("後端回應不是可解析的 JSON。", "error", responseText.slice(0, 3000));
        return;
      }

      if (response.ok && result && result.ok === true) {
        setCrmSmokeResult(
          "M001 CRM 讀取成功。此結果僅代表本人 CRM 的讀取路徑通過。",
          "success",
          JSON.stringify(result, null, 2)
        );
      } else {
        const message = (result && (result.error || result.code)) || ("HTTP " + response.status);
        setCrmSmokeResult("CRM 讀取未通過：" + message, "error", JSON.stringify(result, null, 2));
      }
    } catch (error) {
      const detail = error && error.message ? error.message : String(error);
      setCrmSmokeResult(
        "瀏覽器無法讀取後端回應，請檢查 CORS 與 Apps Script 執行項目。",
        "error",
        detail
      );
    } finally {
      crmSmokeButton.disabled = false;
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

  // 手動觸發後端身份驗證，不會呼叫 listPeople 或讀取 CRM。
  backendTestButton.addEventListener("click", runBackendAuthTest);

  // 手動觸發 M001 首次身份綁定。
  bindingButton.addEventListener("click", runM001Binding);

  // 手動觸發 M001 CRM 只讀驗收。
  crmSmokeButton.addEventListener("click", runM001CrmSmokeTest);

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
