/* AI Secretary v4.4 Staging Team Portal 前端流程。 */
(function () {
  "use strict";

  // Google ID Token 僅保存在目前頁面的記憶體，不寫入瀏覽器儲存空間。
  let idToken = "";
  let principal = null;

  const config = window.AI_SECRETARY_CONFIG;
  const statusEl = document.getElementById("status");
  const accountEl = document.getElementById("account");
  const accountEmailEl = document.getElementById("account-email");
  const authButton = document.getElementById("auth-test");
  const authResult = document.getElementById("auth-result");
  const adminPanel = document.getElementById("admin-panel");
  const memberSelect = document.getElementById("member-select");
  const createInviteButton = document.getElementById("create-invite");
  const adminStatus = document.getElementById("admin-status");
  const invitePanel = document.getElementById("invite-panel");
  const inviteCodeEl = document.getElementById("invite-code");

  // 統一更新狀態訊息。
  function setStatus(element, message, state) {
    element.textContent = message;
    element.dataset.state = state || "info";
  }

  // 呼叫 Staging API。只傳送本流程需要的 action 與 Google ID Token。
  async function callApi(action, extra) {
    if (!config || !config.apiUrl) {
      throw new Error("缺少 Staging API URL 設定。");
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

    const raw = await response.text();
    let result;
    try {
      result = JSON.parse(raw);
    } catch (error) {
      throw new Error("後端回應不是有效 JSON，請檢查 Apps Script 執行項目。");
    }
    if (!response.ok || !result || result.ok !== true) {
      throw new Error((result && (result.error || result.message || result.code)) ||
        ("HTTP " + response.status));
    }
    return result;
  }

  // 使用後端驗證結果確認目前登入者是否為 ACTIVE ADMIN。
  async function runAuthTest() {
    if (!idToken) {
      setStatus(statusEl, "請先使用管理員 Google 帳號登入。", "error");
      return;
    }
    authButton.disabled = true;
    adminPanel.hidden = true;
    principal = null;
    setStatus(statusEl, "正在驗證後端身份…", "info");
    authResult.hidden = true;

    try {
      const result = await callApi("auth_test");
      principal = result.principal || null;
      authResult.textContent = JSON.stringify(principal, null, 2);
      authResult.hidden = false;

      if (!principal || principal.role !== "ADMIN" || principal.status !== "ACTIVE") {
        setStatus(statusEl, "身份驗證成功，但目前帳號沒有 ACTIVE ADMIN 權限。", "error");
        return;
      }

      setStatus(statusEl, "後端身份驗證成功，已確認 ACTIVE ADMIN。", "success");
      adminPanel.hidden = false;
      await loadBindableMembers();
    } catch (error) {
      setStatus(statusEl, "後端身份驗證失敗：" + error.message, "error");
    } finally {
      authButton.disabled = false;
    }
  }

  // 由後端回傳可邀請名單，前端不自行建立或猜測 Member_ID。
  async function loadBindableMembers() {
    memberSelect.disabled = true;
    createInviteButton.disabled = true;
    memberSelect.innerHTML = '<option value="">正在載入成員清單…</option>';
    setStatus(adminStatus, "正在讀取可邀請成員…", "info");

    try {
      const result = await callApi("list_bindable_members");
      const members = result.result && result.result.members;
      memberSelect.textContent = "";

      if (!Array.isArray(members) || members.length === 0) {
        memberSelect.add(new Option("目前沒有可邀請的成員", ""));
        setStatus(adminStatus, "後端沒有回傳可邀請成員。", "info");
        return;
      }

      members.forEach(function (member) {
        // Option 的文字與 value 分開設定，避免將 API 內容當成 HTML。
        const label = member.name + "（" + member.memberId + "）";
        memberSelect.add(new Option(label, member.memberId));
      });

      memberSelect.disabled = false;
      createInviteButton.disabled = false;
      setStatus(adminStatus, "已載入 " + members.length + " 位可邀請成員。", "success");
    } catch (error) {
      memberSelect.textContent = "";
      memberSelect.add(new Option("成員清單載入失敗", ""));
      setStatus(adminStatus, "讀取成員清單失敗：" + error.message, "error");
    }
  }

  // 為目前選取的既有成員建立一次性邀請碼，明文只顯示一次。
  async function createInvite() {
    const memberId = memberSelect.value;
    if (!principal || principal.role !== "ADMIN" || principal.status !== "ACTIVE") {
      setStatus(adminStatus, "管理員身份未確認，拒絕建立邀請。", "error");
      return;
    }
    if (!memberId) {
      setStatus(adminStatus, "請先選擇一位成員。", "error");
      return;
    }

    createInviteButton.disabled = true;
    invitePanel.hidden = true;
    inviteCodeEl.value = "";
    setStatus(adminStatus, "正在建立一次性邀請碼…", "info");

    try {
      const result = await callApi("create_member_binding_code", {
        memberId: memberId
      });
      const invitation = result.invitation || {};
      if (!invitation.inviteCode) {
        throw new Error("後端未回傳邀請碼，請檢查執行紀錄。");
      }
      inviteCodeEl.value = invitation.inviteCode;
      invitePanel.hidden = false;
      setStatus(
        adminStatus,
        "已為 " + memberId + " 建立邀請碼。有效期限：" +
          (invitation.expiresAt || "建立後 10 分鐘") + "。",
        "success"
      );
    } catch (error) {
      setStatus(adminStatus, "邀請碼建立失敗：" + error.message, "error");
    } finally {
      createInviteButton.disabled = false;
    }
  }

  // 清除頁面記憶體中的 Token 與已顯示的邀請碼。
  function signOut() {
    idToken = "";
    principal = null;
    accountEl.hidden = true;
    adminPanel.hidden = true;
    authResult.hidden = true;
    invitePanel.hidden = true;
    inviteCodeEl.value = "";
    authButton.disabled = true;
    setStatus(statusEl, "已登出。", "info");
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
  }

  // 初始化 Google Identity Services，僅接收登入憑證並供後端驗證。
  function initializeGoogleSignIn() {
    if (!config || !config.googleClientId) {
      setStatus(statusEl, "缺少 Google OAuth Client ID。", "error");
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setStatus(statusEl, "Google 登入服務尚未載入，請重新整理頁面。", "error");
      return;
    }

    window.google.accounts.id.initialize({
      client_id: config.googleClientId,
      callback: function (response) {
        if (!response || !response.credential) {
          setStatus(statusEl, "Google 未回傳有效登入憑證。", "error");
          return;
        }
        idToken = response.credential;
        // 僅解碼 Email 供畫面辨識，後端仍負責驗證 Token 簽章與 claims。
        try {
          const payload = JSON.parse(atob(idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
          accountEmailEl.textContent = payload.email || "Google 帳號已登入";
        } catch (error) {
          accountEmailEl.textContent = "Google 帳號已登入";
        }
        accountEl.hidden = false;
        authButton.disabled = false;
        adminPanel.hidden = true;
        setStatus(statusEl, "Google 登入成功，請執行後端身份驗證。", "success");
      },
      auto_select: false,
      cancel_on_tap_outside: true
    });

    window.google.accounts.id.renderButton(
      document.getElementById("google-signin"),
      { type: "standard", theme: "outline", size: "large", text: "signin_with", shape: "rectangular", width: 280 }
    );
  }

  authButton.addEventListener("click", runAuthTest);
  createInviteButton.addEventListener("click", createInvite);
  document.getElementById("signout").addEventListener("click", signOut);
  document.getElementById("copy-invite").addEventListener("click", async function () {
    if (!inviteCodeEl.value) return;
    try {
      await navigator.clipboard.writeText(inviteCodeEl.value);
      setStatus(adminStatus, "邀請碼已複製，請私下提供給指定成員。", "success");
    } catch (error) {
      setStatus(adminStatus, "無法使用剪貼簿，請手動選取邀請碼複製。", "error");
    }
  });

  // 等待 Google SDK 載入完成。
  let attempts = 0;
  const timer = window.setInterval(function () {
    attempts += 1;
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.clearInterval(timer);
      initializeGoogleSignIn();
    } else if (attempts >= 30) {
      window.clearInterval(timer);
      setStatus(statusEl, "Google 登入服務載入逾時，請重新整理頁面。", "error");
    }
  }, 200);
})();
