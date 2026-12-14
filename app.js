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
  const aiConnectionPanel = document.getElementById("ai-connection-panel");
  const aiProviderSelect = document.getElementById("ai-provider");
  const aiCreateCodeButton = document.getElementById("ai-create-code-button");
  const aiConnectionStatus = document.getElementById("ai-connection-status");
  const aiSetupCodeWrap = document.getElementById("ai-setup-code-wrap");
  const aiSetupCodeOutput = document.getElementById("ai-setup-code");
  const aiCopySetupCodeButton = document.getElementById("ai-copy-setup-code");
  const aiRefreshConnectionsButton = document.getElementById("ai-refresh-connections");
  const aiConnectionsList = document.getElementById("ai-connections-list");
  const aiRotatedTokenWrap = document.getElementById("ai-rotated-token-wrap");
  const aiRotatedTokenOutput = document.getElementById("ai-rotated-token");
  const aiCopyRotatedTokenButton = document.getElementById("ai-copy-rotated-token");
  // Team Portal 身份 onboarding 介面元素。
  const identityClaimPanel = document.getElementById("identity-claim-panel");
  const identityInviteCodeInput = document.getElementById("identity-invite-code");
  const identitySubmitButton = document.getElementById("identity-submit-button");
  const identityClaimStatus = document.getElementById("identity-claim-status");
  const identityClaimOutput = document.getElementById("identity-claim-output");
  const identityAdminPanel = document.getElementById("identity-admin-panel");
  const identityMemberSelect = document.getElementById("identity-member-select");
  const identityCreateInviteButton = document.getElementById("identity-create-invite-button");
  const identityInviteWrap = document.getElementById("identity-invite-wrap");
  const identityInviteOutput = document.getElementById("identity-invite-output");
  const identityCopyInviteButton = document.getElementById("identity-copy-invite-button");
  const identityRefreshRequestsButton = document.getElementById("identity-refresh-requests-button");
  const identityPendingList = document.getElementById("identity-pending-list");
  const identityAdminStatus = document.getElementById("identity-admin-status");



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
    aiConnectionPanel.hidden = true;
    identityClaimPanel.hidden = true;
    identityAdminPanel.hidden = true;
    identityInviteWrap.hidden = true;
    identityInviteOutput.value = "";
    identityInviteCodeInput.value = "";
    identityPendingList.textContent = "尚未載入申請資料。";
    aiSetupCodeWrap.hidden = true;
    aiSetupCodeOutput.value = "";
    aiRotatedTokenWrap.hidden = true;
    aiRotatedTokenOutput.value = "";
    aiConnectionsList.textContent = "尚未載入連線資料。";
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
      bindingPanel.hidden = true;
      identityClaimPanel.hidden = false;
      identityAdminPanel.hidden = true;
      const onboardingEnabled = Boolean(
        window.AI_SECRETARY_CONFIG &&
        window.AI_SECRETARY_CONFIG.identityOnboardingEnabled === true
      );
      identityInviteCodeInput.disabled = !onboardingEnabled;
      identitySubmitButton.disabled = !onboardingEnabled;
      identityClaimStatus.textContent = onboardingEnabled
        ? "登入後輸入管理員提供的邀請碼即可提出申請。"
        : "團隊身份申請功能正在 Staging 驗收，尚未開放使用。請先保留管理員提供的邀請資訊。";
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
    aiConnectionPanel.hidden = true;
    aiSetupCodeWrap.hidden = true;
    aiRotatedTokenWrap.hidden = true;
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
        aiConnectionPanel.hidden = true;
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
        aiConnectionPanel.hidden = false;
        identityClaimPanel.hidden = true;
        const isAdmin = authenticatedPrincipal.role === "ADMIN" &&
          authenticatedPrincipal.status === "ACTIVE";
        const onboardingEnabled = Boolean(
          window.AI_SECRETARY_CONFIG &&
          window.AI_SECRETARY_CONFIG.identityOnboardingEnabled === true
        );
        identityAdminPanel.hidden = !isAdmin || !onboardingEnabled;
        if (isAdmin && onboardingEnabled) {
          loadBindableMembers();
          loadPendingIdentityRequests();
        }
        aiSetupCodeWrap.hidden = true;
        aiSetupCodeOutput.value = "";
        aiRotatedTokenWrap.hidden = true;
        aiRotatedTokenOutput.value = "";
        setAiConnectionStatus("身份已驗證。可建立配對碼或查看自己的連線。", "success");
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
        loadAiConnections();
        setBackendTestResult(
          "後端身份驗證成功。這次測試沒有讀取或修改 CRM。",
          "success",
          output
        );
      } else {
        aiConnectionPanel.hidden = true;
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
      aiConnectionPanel.hidden = true;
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


  // 統一更新 AI Connection 管理區的狀態訊息。
  function setAiConnectionStatus(message, state) {
    aiConnectionStatus.textContent = message;
    aiConnectionStatus.dataset.state = state || "info";
  }

  // 以 Web Crypto 產生 32 bytes 安全亂數，並編碼為 Base64URL。
  function createSecureCredential(prefix) {
    if (!window.crypto || !window.crypto.getRandomValues) {
      throw new Error("目前瀏覽器不支援安全亂數，請使用 HTTPS 的現代瀏覽器。");
    }
    const bytes = new Uint8Array(32);
    window.crypto.getRandomValues(bytes);
    let binary = "";
    bytes.forEach(function (byte) {
      binary += String.fromCharCode(byte);
    });
    const base64Url = btoa(binary)
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/g, "");
    return prefix + base64Url;
  }

  // 所有 AI Connection 管理請求都使用目前頁面記憶體中的 Google ID Token。
  async function callAiConnectionApi(action, extra) {
    const config = window.AI_SECRETARY_CONFIG;
    const onboardingActions = [
      "list_bindable_members",
      "create_member_binding_code",
      "list_pending_identity_requests",
      "review_identity_request"
    ];
    if (onboardingActions.includes(action) &&
        (!config || config.identityOnboardingEnabled !== true)) {
      throw new Error("團隊身份管理功能尚未在 Staging 完成驗收。");
    }
    if (!idToken || !authenticatedPrincipal) {
      throw new Error("登入身份尚未通過後端驗證，請重新執行 auth_test。");
    }
    if (!config || !config.apiUrl) {
      throw new Error("缺少 Apps Script API URL 設定。");
    }

    const response = await fetch(config.apiUrl, {
      method: "POST",
      mode: "cors",
      redirect: "follow",
      cache: "no-store",
      credentials: "omit",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({
        action: action,
        idToken: idToken
      }, extra || {}))
    });

    const responseText = await response.text();
    let result;
    try {
      result = JSON.parse(responseText);
    } catch (error) {
      throw new Error("後端回應不是可解析的 JSON，請檢查 Apps Script 執行項目。");
    }
    if (!response.ok || !result || result.ok !== true) {
      const safeMessage = result && (result.error || result.code);
      throw new Error(safeMessage || ("HTTP " + response.status));
    }
    return result;
  }

  // 建立一次性配對碼。明文只在記憶體與畫面中短暫存在，後端只儲存 SHA-256。
  async function createAiSetupCode() {
    aiCreateCodeButton.disabled = true;
    aiSetupCodeWrap.hidden = true;
    aiSetupCodeOutput.value = "";
    aiRotatedTokenWrap.hidden = true;
    aiRotatedTokenOutput.value = "";
    setAiConnectionStatus("正在產生安全配對碼並向後端註冊……", "info");

    try {
      const setupCode = createSecureCredential("koto_setup_v1_");
      const provider = aiProviderSelect.value;
      const result = await callAiConnectionApi("create_ai_binding_code", {
        provider: provider,
        setupCode: setupCode
      });

      // 後端成功寫入雜湊後，才將原始配對碼顯示一次。
      aiSetupCodeOutput.value = setupCode;
      aiSetupCodeWrap.hidden = false;
      setAiConnectionStatus(
        "配對碼已建立，有效期限至 " + result.binding.expiresAt + "。請在 10 分鐘內使用。",
        "success"
      );
    } catch (error) {
      // 若發生 CORS 或網路錯誤，後端可能已完成寫入但瀏覽器讀不到回應。
      setAiConnectionStatus(
        "配對碼建立結果未能確認：" + error.message + "。若後端可能已收到請求，請重新建立新配對碼。",
        "error"
      );
    } finally {
      aiCreateCodeButton.disabled = false;
    }
  }

  // 將自己的連線資料以 DOM 純文字建立，避免把 API 資料插入 HTML。
  function renderAiConnections(connections) {
    aiConnectionsList.textContent = "";
    if (!Array.isArray(connections) || connections.length === 0) {
      const empty = document.createElement("p");
      empty.className = "backend-test-note";
      empty.textContent = "目前沒有 AI 工具連線。";
      aiConnectionsList.appendChild(empty);
      return;
    }

    const config = window.AI_SECRETARY_CONFIG || {};
    const gatewayReady = config.gatewayEnabled === true;

    connections.forEach(function (connection) {
      const item = document.createElement("article");
      item.className = "connection-item";

      const details = document.createElement("div");
      details.className = "connection-details";

      const title = document.createElement("strong");
      title.textContent = connection.provider + " · " + connection.connectionId;
      const meta = document.createElement("span");
      meta.textContent = "狀態：" + connection.status +
        "｜建立：" + (connection.createdAt || "未知") +
        "｜到期：" + (connection.expiresAt || "未知");
      details.appendChild(title);
      details.appendChild(meta);
      item.appendChild(details);

      const actions = document.createElement("div");
      actions.className = "connection-actions";

      if (String(connection.status).toUpperCase() === "ACTIVE") {
        const rotateButton = document.createElement("button");
        rotateButton.type = "button";
        rotateButton.className = "secondary-button";
        rotateButton.textContent = gatewayReady ? "輪替 Token" : "輪替（Gateway 尚未就緒）";
        rotateButton.disabled = !gatewayReady;
        rotateButton.addEventListener("click", function () {
          rotateAiConnection(connection.connectionId, connection.provider);
        });
        actions.appendChild(rotateButton);

        const revokeButton = document.createElement("button");
        revokeButton.type = "button";
        revokeButton.className = "danger-button";
        revokeButton.textContent = "撤銷連線";
        revokeButton.addEventListener("click", function () {
          revokeAiConnection(connection.connectionId);
        });
        actions.appendChild(revokeButton);
      }

      item.appendChild(actions);
      aiConnectionsList.appendChild(item);
    });
  }

  // 從後端取得目前 Google 身份自己的連線清單。
  async function loadAiConnections() {
    aiRefreshConnectionsButton.disabled = true;
    aiConnectionsList.textContent = "正在載入連線資料……";
    try {
      const result = await callAiConnectionApi("list_ai_connections");
      renderAiConnections(result.result && result.result.connections);
      setAiConnectionStatus("已載入 " + ((result.result && result.result.count) || 0) + " 條連線。", "success");
    } catch (error) {
      aiConnectionsList.textContent = "無法載入連線資料：" + error.message;
      setAiConnectionStatus("連線清單讀取失敗。", "error");
    } finally {
      aiRefreshConnectionsButton.disabled = false;
    }
  }

  // 撤銷前要求使用者確認，避免誤操作。
  async function revokeAiConnection(connectionId) {
    if (!window.confirm("確定要撤銷這條 AI 連線嗎？撤銷後，該 Token 將無法再通過驗證。")) {
      return;
    }
    setAiConnectionStatus("正在撤銷連線……", "info");
    try {
      await callAiConnectionApi("revoke_ai_connection", { connectionId: connectionId });
      setAiConnectionStatus("連線已撤銷。", "success");
      await loadAiConnections();
    } catch (error) {
      setAiConnectionStatus("撤銷失敗：" + error.message, "error");
    }
  }

  // Gateway 尚未部署前不允許輪替，避免產生目前無法交付給 Connector 的 Token。
  async function rotateAiConnection(connectionId, provider) {
    const config = window.AI_SECRETARY_CONFIG || {};
    if (config.gatewayEnabled !== true) {
      setAiConnectionStatus("Gateway 尚未部署，目前暫停 Token 輪替。", "error");
      return;
    }
    if (!window.confirm("確定要輪替這條連線的 Token 嗎？舊 Token 會立即撤銷。")) {
      return;
    }

    setAiConnectionStatus("正在產生新 Token 並執行輪替……", "info");
    aiRotatedTokenWrap.hidden = true;
    aiRotatedTokenOutput.value = "";
    try {
      const newToken = createSecureCredential("koto_ai_v1_");
      const result = await callAiConnectionApi("rotate_ai_connection", {
        connectionId: connectionId,
        newConnectionToken: newToken
      });
      aiRotatedTokenOutput.value = newToken;
      aiRotatedTokenWrap.hidden = false;
      setAiConnectionStatus(
        provider + " 連線已輪替。新 Token 僅顯示一次，請立即安全保存。",
        "success"
      );
      await loadAiConnections();
    } catch (error) {
      setAiConnectionStatus("Token 輪替結果未能確認：" + error.message, "error");
    }
  }

  // 複製憑證只在使用者明確操作時執行，不寫入瀏覽器儲存空間。
  async function copyAiCredential(value, label) {
    if (!value) {
      setAiConnectionStatus("目前沒有可複製的" + label + "。", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setAiConnectionStatus(label + "已複製。請避免將內容貼入公開位置。", "success");
    } catch (error) {
      setAiConnectionStatus("瀏覽器拒絕剪貼簿存取，請手動選取文字複製。", "error");
    }
  }


  // 身份申請不需要既有 Member Identity，因此使用 Google ID Token 直接呼叫公開 onboarding action。
  async function callIdentityOnboardingApi(action, extra) {
    const config = window.AI_SECRETARY_CONFIG;
    if (!config || config.identityOnboardingEnabled !== true) {
      throw new Error("團隊身份申請功能尚未在 Staging 完成驗收。");
    }
    if (!idToken) {
      throw new Error("請先使用自己的 Google 帳號登入。");
    }
    if (!config || !config.apiUrl) {
      throw new Error("缺少 Apps Script API URL 設定。");
    }

    const response = await fetch(config.apiUrl, {
      method: "POST",
      mode: "cors",
      redirect: "follow",
      cache: "no-store",
      credentials: "omit",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({
        action: action,
        idToken: idToken
      }, extra || {}))
    });

    const responseText = await response.text();
    let result;
    try {
      result = JSON.parse(responseText);
    } catch (error) {
      throw new Error("後端回應不是可解析的 JSON，請檢查 Apps Script 執行項目。");
    }
    if (!response.ok || !result || result.ok !== true) {
      throw new Error((result && (result.error || result.code || result.message)) ||
        ("HTTP " + response.status));
    }
    return result;
  }

  // 未綁定成員提交一次性邀請碼，建立待管理員核准的身份申請。
  async function submitIdentityRequest() {
    const inviteCode = identityInviteCodeInput.value.trim();
    if (!idToken || !inviteCode) {
      identityClaimStatus.textContent = "請先登入並輸入管理員提供的邀請碼。";
      identityClaimStatus.dataset.state = "error";
      return;
    }

    identitySubmitButton.disabled = true;
    identityClaimStatus.textContent = "正在驗證 Google 身份與邀請碼……";
    identityClaimStatus.dataset.state = "info";
    identityClaimOutput.textContent = "";

    try {
      const result = await callIdentityOnboardingApi("submit_member_identity_request", {
        inviteCode: inviteCode
      });
      const request = result.request || {};
      identityClaimStatus.textContent = "申請已送出，等待管理員核准。核准前不會開放 CRM。";
      identityClaimStatus.dataset.state = "success";
      identityClaimOutput.textContent = JSON.stringify({
        requestId: request.requestId,
        memberId: request.memberId,
        email: request.email,
        status: request.status
      }, null, 2);
    } catch (error) {
      identityClaimStatus.textContent = "身份申請未完成：" + error.message;
      identityClaimStatus.dataset.state = "error";
    } finally {
      // 邀請碼只在本次送出時使用，無論結果如何都清除。
      identityInviteCodeInput.value = "";
      identitySubmitButton.disabled = false;
    }
  }

  // 載入後端依真實成員表產生的可邀請名單，不由前端自訂 Member_ID。
  async function loadBindableMembers() {
    identityMemberSelect.textContent = "";
    const loadingOption = document.createElement("option");
    loadingOption.value = "";
    loadingOption.textContent = "正在載入可邀請成員…";
    identityMemberSelect.appendChild(loadingOption);

    try {
      const result = await callAiConnectionApi("list_bindable_members");
      const members = result.result && result.result.members;
      identityMemberSelect.textContent = "";
      if (!Array.isArray(members) || members.length === 0) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "目前沒有可邀請的成員";
        identityMemberSelect.appendChild(option);
        identityCreateInviteButton.disabled = true;
        return;
      }

      members.forEach(function (member) {
        const option = document.createElement("option");
        option.value = member.memberId;
        const identityCount = Number(member.activeGoogleIdentityCount || 0);
        option.textContent = member.name + "（" + member.memberId + "）" +
          (identityCount > 0 ? " · 已有 " + identityCount + " 個核准 Google 帳號" : " · 尚未綁定");
        identityMemberSelect.appendChild(option);
      });
      identityCreateInviteButton.disabled = false;
    } catch (error) {
      identityMemberSelect.textContent = "";
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "名單載入失敗：" + error.message;
      identityMemberSelect.appendChild(option);
      identityCreateInviteButton.disabled = true;
      identityAdminStatus.textContent = "無法載入可邀請成員。";
      identityAdminStatus.dataset.state = "error";
    }
  }

  // ADMIN 為選定的既有成員建立一次性邀請碼，明文只顯示本次。
  async function createMemberIdentityInvite() {
    const memberId = identityMemberSelect.value;
    if (!memberId) {
      identityAdminStatus.textContent = "請先選擇一位成員。";
      identityAdminStatus.dataset.state = "error";
      return;
    }

    identityCreateInviteButton.disabled = true;
    identityInviteWrap.hidden = true;
    identityInviteOutput.value = "";
    identityAdminStatus.textContent = "正在建立一次性邀請碼……";
    identityAdminStatus.dataset.state = "info";

    try {
      const result = await callAiConnectionApi("create_member_binding_code", {
        memberId: memberId
      });
      const invite = result.invitation || {};
      identityInviteOutput.value = invite.inviteCode || "";
      identityInviteWrap.hidden = !invite.inviteCode;
      identityAdminStatus.textContent = "已為 " + memberId +
        " 建立邀請碼，有效期限至 " + (invite.expiresAt || "10 分鐘內") + "。";
      identityAdminStatus.dataset.state = "success";
    } catch (error) {
      identityAdminStatus.textContent = "邀請碼建立失敗：" + error.message;
      identityAdminStatus.dataset.state = "error";
    } finally {
      identityCreateInviteButton.disabled = false;
    }
  }

  // 以 DOM textContent 呈現待審核申請，避免將 API 內容插入 HTML。
  function renderPendingIdentityRequests(requests) {
    identityPendingList.textContent = "";
    if (!Array.isArray(requests) || requests.length === 0) {
      const empty = document.createElement("p");
      empty.className = "backend-test-note";
      empty.textContent = "目前沒有待審核申請。";
      identityPendingList.appendChild(empty);
      return;
    }

    requests.forEach(function (request) {
      const item = document.createElement("article");
      item.className = "connection-item";

      const details = document.createElement("div");
      details.className = "connection-details";

      const title = document.createElement("strong");
      title.textContent = request.memberId + " · " + request.verifiedEmail;
      const meta = document.createElement("span");
      meta.textContent = "Google Email 已驗證：" +
        (request.emailVerified ? "是" : "否") +
        "｜申請時間：" + (request.createdAt || "未知");
      details.appendChild(title);
      details.appendChild(meta);
      item.appendChild(details);

      const actions = document.createElement("div");
      actions.className = "connection-actions";

      const approveButton = document.createElement("button");
      approveButton.type = "button";
      approveButton.className = "secondary-button";
      approveButton.textContent = "核准身份";
      approveButton.addEventListener("click", function () {
        reviewIdentityRequest(request, "APPROVE");
      });

      const rejectButton = document.createElement("button");
      rejectButton.type = "button";
      rejectButton.className = "danger-button";
      rejectButton.textContent = "拒絕申請";
      rejectButton.addEventListener("click", function () {
        reviewIdentityRequest(request, "REJECT");
      });

      actions.appendChild(approveButton);
      actions.appendChild(rejectButton);
      item.appendChild(actions);
      identityPendingList.appendChild(item);
    });
  }

  // 管理員核准前必須先透過可信管道確認帳號持有人，並留下稽核說明。
  async function reviewIdentityRequest(request, decision) {
    const promptText = decision === "APPROVE"
      ? "請先透過團隊既有可信管道確認此帳號由指定成員本人持有。請輸入核對方式與結果，作為稽核紀錄："
      : "請輸入拒絕原因：";
    const note = window.prompt(promptText);
    if (note === null) return;
    if (!note.trim()) {
      identityAdminStatus.textContent = "請填寫審核紀錄後再繼續。";
      identityAdminStatus.dataset.state = "error";
      return;
    }

    if (decision === "APPROVE" &&
        !window.confirm("確認已核對 " + request.verifiedEmail +
          " 的帳號持有人，確定核准綁定到 " + request.memberId + "？")) {
      return;
    }

    identityAdminStatus.textContent = "正在送出審核結果……";
    identityAdminStatus.dataset.state = "info";

    try {
      await callAiConnectionApi("review_identity_request", {
        requestId: request.requestId,
        decision: decision,
        confirmedOutOfBand: decision === "APPROVE",
        reviewNote: note.trim()
      });
      identityAdminStatus.textContent = decision === "APPROVE"
        ? "身份已核准。請該成員重新登入並執行 auth_test。"
        : "申請已拒絕。";
      identityAdminStatus.dataset.state = "success";
      await loadPendingIdentityRequests();
      await loadBindableMembers();
    } catch (error) {
      identityAdminStatus.textContent = "審核未完成：" + error.message;
      identityAdminStatus.dataset.state = "error";
    }
  }

  // 管理員查看待審核身份申請。
  async function loadPendingIdentityRequests() {
    identityPendingList.textContent = "正在載入待審核申請……";
    try {
      const result = await callAiConnectionApi("list_pending_identity_requests");
      renderPendingIdentityRequests(result.result && result.result.requests);
    } catch (error) {
      identityPendingList.textContent = "申請清單讀取失敗：" + error.message;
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

  // Team Portal 身份 onboarding 操作。
  identitySubmitButton.addEventListener("click", submitIdentityRequest);
  identityCreateInviteButton.addEventListener("click", createMemberIdentityInvite);
  identityRefreshRequestsButton.addEventListener("click", loadPendingIdentityRequests);
  identityCopyInviteButton.addEventListener("click", async function () {
    if (!identityInviteOutput.value) {
      identityAdminStatus.textContent = "目前沒有可複製的身份邀請碼。";
      identityAdminStatus.dataset.state = "error";
      return;
    }
    try {
      await navigator.clipboard.writeText(identityInviteOutput.value);
      identityAdminStatus.textContent = "身份邀請碼已複製，請私下提供給指定成員。";
      identityAdminStatus.dataset.state = "success";
    } catch (error) {
      identityAdminStatus.textContent = "瀏覽器拒絕剪貼簿存取，請手動選取邀請碼複製。";
      identityAdminStatus.dataset.state = "error";
    }
  });

  // 保留舊版 M001 綁定事件，僅供既有回溯頁面使用。
  bindingButton.addEventListener("click", runM001Binding);

  // 手動觸發 AI Connection 配對碼與連線管理。
  aiCreateCodeButton.addEventListener("click", createAiSetupCode);
  aiRefreshConnectionsButton.addEventListener("click", loadAiConnections);
  aiCopySetupCodeButton.addEventListener("click", function () {
    copyAiCredential(aiSetupCodeOutput.value, "配對碼");
  });
  aiCopyRotatedTokenButton.addEventListener("click", function () {
    copyAiCredential(aiRotatedTokenOutput.value, "新 Token");
  });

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
