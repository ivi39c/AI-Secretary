/* AI Secretary Team Portal：成員身份申請與管理員審核。 */
(function () {
  "use strict";

  // Google ID Token 僅保存在目前頁面的記憶體，不寫入瀏覽器儲存空間。
  let idToken = "";
  let principal = null;

  const config = window.AI_SECRETARY_CONFIG;
  const $ = (id) => document.getElementById(id);

  const statusEl = $("status");
  const accountPanel = $("account-panel");
  const accountEmail = $("account-email");
  const adminPanel = $("admin-panel");
  const memberPanel = $("member-panel");
  const memberCode = $("member-invite-code");
  const memberSubmit = $("member-submit");
  const memberStatus = $("member-status");
  const adminStatus = $("admin-status");
  const requestList = $("request-list");
  const memberSelect = $("member-select");
  const invitePanel = $("invite-panel");
  const inviteCode = $("invite-code");

  // 安全顯示文字，避免將 API 回傳內容當成 HTML 執行。
  function setText(element, message, state) {
    element.textContent = message || "";
    if (state) element.dataset.state = state;
  }

  // 呼叫 Staging API；所有身份與權限仍由 Apps Script 後端判定。
  async function callApi(action, extra) {
    if (!config || !config.apiUrl || !config.identityOnboardingEnabled) {
      throw new Error("身份 onboarding 尚未啟用，請確認 Staging 設定。");
    }
    const response = await fetch(config.apiUrl, {
      method: "POST",
      mode: "cors",
      redirect: "follow",
      cache: "no-store",
      credentials: "omit",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({ action, idToken }, extra || {}))
    });

    const raw = await response.text();
    let result;
    try {
      result = JSON.parse(raw);
    } catch (error) {
      throw new Error("後端回應格式異常，請檢查 Apps Script 執行紀錄。");
    }
    if (!response.ok || !result || result.ok !== true) {
      throw new Error((result && (result.error || result.message || result.code)) ||
        ("HTTP " + response.status));
    }
    return result;
  }

  // 讀取管理員可邀請名單。
  async function loadBindableMembers() {
    memberSelect.disabled = true;
    memberSelect.replaceChildren(new Option("正在載入成員…", ""));
    try {
      const result = await callApi("list_bindable_members");
      const members = result.result && result.result.members;
      memberSelect.replaceChildren();
      if (!Array.isArray(members) || members.length === 0) {
        memberSelect.add(new Option("目前沒有可邀請的成員", ""));
        return;
      }
      members.forEach((member) => {
        memberSelect.add(new Option(
          member.name + "（" + member.memberId + "）",
          member.memberId
        ));
      });
      memberSelect.disabled = false;
    } catch (error) {
      memberSelect.replaceChildren(new Option("成員清單讀取失敗", ""));
      setText(adminStatus, "讀取成員清單失敗：" + error.message, "error");
    }
  }

  // 建立一次性邀請碼，明文只在此次回應與頁面記憶體中短暫顯示。
  async function createInvite() {
    if (!principal || principal.role !== "ADMIN" || principal.status !== "ACTIVE") {
      setText(adminStatus, "管理員身份尚未確認。", "error");
      return;
    }
    const targetMemberId = memberSelect.value;
    if (!targetMemberId) {
      setText(adminStatus, "請先選擇要邀請的成員。", "error");
      return;
    }

    $("create-invite").disabled = true;
    invitePanel.hidden = true;
    inviteCode.value = "";
    try {
      const result = await callApi("create_member_binding_code", {
        memberId: targetMemberId
      });
      const invitation = result.invitation || {};
      if (!invitation.inviteCode) throw new Error("後端沒有回傳邀請碼。");
      inviteCode.value = invitation.inviteCode;
      invitePanel.hidden = false;
      setText(adminStatus,
        "已為 " + (invitation.memberName || targetMemberId) +
        " 建立邀請碼，有效期限 10 分鐘。請私下交給該成員。",
        "success");
      await loadBindableMembers();
    } catch (error) {
      setText(adminStatus, "建立邀請碼失敗：" + error.message, "error");
    } finally {
      $("create-invite").disabled = false;
    }
  }

  // 讀取待審核申請。Email 由 Google 後端驗證後提供，管理員可用於線下核對。
  async function loadPendingRequests() {
    requestList.replaceChildren();
    setText(adminStatus, "正在讀取待審核申請…");
    try {
      const result = await callApi("list_pending_identity_requests");
      const requests = result.result && result.result.requests;
      if (!Array.isArray(requests) || requests.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = "目前沒有待審核申請。";
        requestList.appendChild(empty);
        setText(adminStatus, "待審核清單已更新。", "success");
        return;
      }

      requests.forEach((request) => {
        const card = document.createElement("article");
        card.className = "request-card";

        const title = document.createElement("h3");
        title.textContent = request.memberId + " 身份綁定申請";
        const email = document.createElement("p");
        email.textContent = "Google 帳號：" + request.verifiedEmail;
        const time = document.createElement("p");
        time.className = "hint";
        time.textContent = "申請時間：" + (request.createdAt || "未提供");

        const noteLabel = document.createElement("label");
        noteLabel.textContent = "審核備註（核准必填）";
        const note = document.createElement("input");
        note.type = "text";
        note.maxLength = 300;
        note.placeholder = "例如：已透過團隊既有聯絡方式確認本人身份";

        const confirmationLabel = document.createElement("label");
        confirmationLabel.className = "confirm-row";
        const confirmation = document.createElement("input");
        confirmation.type = "checkbox";
        const confirmationText = document.createElement("span");
        confirmationText.textContent = "我已透過可信管道確認申請者本人身份";
        confirmationLabel.append(confirmation, confirmationText);

        const actions = document.createElement("div");
        actions.className = "action-row";
        const approve = document.createElement("button");
        approve.type = "button";
        approve.className = "primary";
        approve.textContent = "核准綁定";
        const reject = document.createElement("button");
        reject.type = "button";
        reject.className = "secondary";
        reject.textContent = "拒絕申請";

        approve.addEventListener("click", () => reviewRequest(
          request.requestId, "APPROVE", note.value, confirmation.checked, approve, reject
        ));
        reject.addEventListener("click", () => reviewRequest(
          request.requestId, "REJECT", note.value, false, approve, reject
        ));

        actions.append(approve, reject);
        card.append(title, email, time, noteLabel, note, confirmationLabel, actions);
        requestList.appendChild(card);
      });
      setText(adminStatus, "目前有 " + requests.length + " 筆待審核申請。", "success");
    } catch (error) {
      setText(adminStatus, "讀取待審核申請失敗：" + error.message, "error");
    }
  }

  // 核准時強制要求管理員確認線下身份，並留下稽核備註。
  async function reviewRequest(requestId, decision, reviewNote, confirmed, approve, reject) {
    if (decision === "APPROVE" && (!confirmed || !reviewNote.trim())) {
      setText(adminStatus, "核准前請勾選身份確認，並填寫審核備註。", "error");
      return;
    }
    approve.disabled = true;
    reject.disabled = true;
    try {
      await callApi("review_identity_request", {
        requestId,
        decision,
        reviewNote: reviewNote.trim(),
        confirmedOutOfBand: decision === "APPROVE" ? confirmed : false
      });
      setText(adminStatus,
        decision === "APPROVE"
          ? "身份已核准並完成 Google 身份綁定。CRM 尚需確認初始化狀態。"
          : "已拒絕此身份申請。",
        "success");
      await loadPendingRequests();
      await loadBindableMembers();
    } catch (error) {
      setText(adminStatus, "審核操作失敗：" + error.message, "error");
      approve.disabled = false;
      reject.disabled = false;
    }
  }

  // 成員端不呼叫 auth_test，因為尚未綁定的成員預期會驗證失敗。
  // 後端以 Google ID Token 和邀請碼決定 Member_ID，不接受前端指定身份。
  async function submitMemberRequest() {
    const code = memberCode.value.trim();
    if (!code) {
      setText(memberStatus, "請輸入管理員提供的一次性邀請碼。", "error");
      return;
    }
    memberSubmit.disabled = true;
    setText(memberStatus, "正在驗證邀請碼並提交身份申請…");
    try {
      const result = await callApi("submit_member_identity_request", {
        inviteCode: code
      });
      const request = result.request || {};
      memberCode.value = "";
      setText(memberStatus,
        "申請已送出！目標成員：" + (request.memberId || "已由系統辨識") +
        "。目前狀態：等待管理員審核。核准後即可再次登入。",
        "success");
    } catch (error) {
      setText(memberStatus, "申請失敗：" + error.message, "error");
    } finally {
      memberSubmit.disabled = false;
    }
  }

  // 管理員與成員共用 Google 登入。是否具管理權限只由後端 principal 決定。
  async function verifyAdmin() {
    $("auth-test").disabled = true;
    try {
      const result = await callApi("auth_test");
      principal = result.principal || null;
      if (!principal || principal.role !== "ADMIN" || principal.status !== "ACTIVE") {
        throw new Error("目前登入者沒有 ACTIVE ADMIN 權限。");
      }
      adminPanel.hidden = false;
      setText(statusEl, "已確認管理員身份。", "success");
      await Promise.all([loadBindableMembers(), loadPendingRequests()]);
    } catch (error) {
      principal = null;
      adminPanel.hidden = true;
      // 未綁定成員的 auth_test 失敗屬預期情況，仍可使用成員申請區。
      setText(statusEl, "管理員驗證未通過。若您是新成員，請在下方輸入邀請碼。", "info");
    } finally {
      $("auth-test").disabled = false;
    }
  }

  function signOut() {
    idToken = "";
    principal = null;
    accountPanel.hidden = true;
    adminPanel.hidden = true;
    memberPanel.hidden = true;
    invitePanel.hidden = true;
    inviteCode.value = "";
    memberCode.value = "";
    $("auth-test").disabled = true;
    $("google-signin").hidden = false;
    setText(statusEl, "已登出，請重新登入。");
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.disableAutoSelect();
    }
  }

  function initializeGoogleSignIn() {
    if (!config || !config.googleClientId || !config.identityOnboardingEnabled) {
      setText(statusEl, "Google 登入或身份 onboarding 設定尚未啟用。", "error");
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setText(statusEl, "Google 登入服務尚未載入，請重新整理頁面。", "error");
      return;
    }

    window.google.accounts.id.initialize({
      client_id: config.googleClientId,
      callback: function (response) {
        if (!response || !response.credential) {
          setText(statusEl, "Google 未回傳有效登入憑證。", "error");
          return;
        }
        idToken = response.credential;
        try {
          const payload = JSON.parse(atob(idToken.split(".")[1]
            .replace(/-/g, "+").replace(/_/g, "/")));
          accountEmail.textContent = payload.email || "Google 帳號已登入";
        } catch (error) {
          accountEmail.textContent = "Google 帳號已登入";
        }
        accountPanel.hidden = false;
        memberPanel.hidden = false;
        $("google-signin").hidden = true;
        $("auth-test").disabled = false;
        setText(statusEl, "Google 登入成功。若您是新成員，請輸入邀請碼；管理員可驗證管理權限。", "success");
      },
      auto_select: false,
      cancel_on_tap_outside: true
    });

    window.google.accounts.id.renderButton(
      $("google-signin"),
      { type: "standard", theme: "outline", size: "large", text: "signin_with", shape: "rectangular", width: 280 }
    );
  }

  $("auth-test").addEventListener("click", verifyAdmin);
  $("create-invite").addEventListener("click", createInvite);
  $("member-submit").addEventListener("click", submitMemberRequest);
  $("refresh-requests").addEventListener("click", loadPendingRequests);
  $("signout").addEventListener("click", signOut);
  $("copy-invite").addEventListener("click", async function () {
    if (!inviteCode.value) return;
    try {
      await navigator.clipboard.writeText(inviteCode.value);
      setText(adminStatus, "邀請碼已複製，請私下提供給指定成員。", "success");
    } catch (error) {
      setText(adminStatus, "剪貼簿無法使用，請手動選取邀請碼。", "error");
    }
  });

  // 等待 Google SDK 載入，不使用瀏覽器儲存空間或背景追蹤。
  let attempts = 0;
  const timer = window.setInterval(function () {
    attempts += 1;
    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.clearInterval(timer);
      initializeGoogleSignIn();
    } else if (attempts >= 30) {
      window.clearInterval(timer);
      setText(statusEl, "Google 登入服務載入逾時，請重新整理頁面。", "error");
    }
  }, 200);
})();
