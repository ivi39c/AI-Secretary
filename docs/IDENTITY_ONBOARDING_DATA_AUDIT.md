# Identity Onboarding 資料稽核紀錄

日期：2026-12-14  
資料來源：AI Secretary System｜系統管理中心的即時唯讀讀取，以及 Apps Script v4.3 原始碼。

## 1. 試算表現況

### Users_成員總表

目前欄位：
- Member_ID
- Name
- Role
- Status
- CRM_Sheet_ID
- Upline_ID
- View_Scope
- Team_ID

目前成員：
- M001：meg，ADMIN，ACTIVE，T001
- M002：昕芮，PARTNER，ACTIVE，T001
- M003：書維，PARTNER，ACTIVE，T001

此表沒有核准 Google Email 欄位。

### UserIdentities_身份表

目前欄位：
- Identity_ID
- Member_ID
- Provider
- Provider_Subject
- Status
- Note

目前資料：
- M001：GOOGLE identity，ACTIVE，Provider_Subject 為既有數字型 subject。
- M002：Provider 待決定、Provider_Subject 待綁定、PENDING。
- M003：Provider 待決定、Provider_Subject 待綁定、PENDING。

此表沒有 Approved_Email 欄位。M001 的既有 subject 必須保留。M001 Note 文字提到 email，但實際 Provider_Subject 是既有 subject 值，不能把 Note 當成身份識別依據。

### Config_系統設定

目前僅有一般系統設定，未發現 M002/M003 的預先核准 Google Email 或身份 onboarding allowlist。

## 2. v4.3 程式現況

- `bind_google_identity` routing 固定呼叫 `bindM001GoogleIdentity_`。
- `createM001BindingCode_` 固定 M001 與管理員 Email。
- `bindM001GoogleIdentity_` 要求目標成員為 ACTIVE ADMIN，因此 M002/M003 不可能透過現有 action 完成綁定。
- Google token 驗證包含 issuer、audience、expiry、sub、email_verified。
- 現有綁定碼流程使用 ScriptLock，且成功後消耗一次性綁定碼。
- `findIdentity` 以 Provider + Provider_Subject 尋找登入身份，並要求唯一紀錄。

## 3. 安全設計決策

目前資料沒有 M002/M003 的預先核准 Email，因此不可直接假設或自動建立 email allowlist，也不可只憑一個可轉傳的邀請碼就立即將任何 Google 帳號綁定到指定成員。

建議採兩階段核准：

1. **管理員建立邀請**：ADMIN 從既有 ACTIVE 成員清單選擇 Member_ID。後端產生一次性 10 分鐘邀請碼，只存 hash，並記錄目標 Member_ID、建立者、到期時間與狀態。
2. **成員提出綁定申請**：成員以自己的 Google 帳號登入，輸入邀請碼。後端驗證 Google ID Token，從邀請紀錄決定 Member_ID，檢查 sub 未綁定其他成員，將申請存為 PENDING。此時不建立 ACTIVE identity，不開放 CRM。
3. **管理員核准**：管理員查看待核准申請的成員目標、Google verified email 與申請時間，透過團隊既有可信管道確認帳號持有人，明確核准後才將 Google sub 寫入 UserIdentities 並啟用 identity。
4. **成員重新登入驗證**：成員重新執行 auth_test，確認自己的 Member_ID 與 ACTIVE 身份。

核准操作必須由 ADMIN 身份驗證，並記錄操作者、時間、申請 ID、核准/拒絕結果。管理員核准時後端必須再次確認目標 Member ACTIVE、申請未過期、sub 未被其他 Member_ID 使用，並使用 ScriptLock 防止競態與重放。

## 4. 後續資料模型建議

新增獨立的 `Identity_Onboarding_Requests` 工作表，不把待審核申請混入正式 UserIdentities。建議欄位：
- Request_ID
- Member_ID
- Provider
- Provider_Subject
- Verified_Email
- Email_Verified
- Invite_Code_Hash
- Created_By
- Created_At
- Expires_At
- Status（PENDING / APPROVED / REJECTED / EXPIRED）
- Reviewed_By
- Reviewed_At
- Review_Note

安全注意：
- 不儲存 Google ID Token 原文。
- 不將邀請碼明文寫入 Sheet 或 Logger。
- Provider_Subject 是穩定身份鍵；Email 只供人工核准與稽核。
- 不向前端暴露完整 Google subject。
- 不允許使用者提交 Member_ID、Role、Team_ID 作為身份依據。
- M001 現有 ACTIVE identity 不修改、不重建。

## 5. 本稽核結論

目前不能安全地直接完成 M002/M003 自助式身份綁定，因為缺少預先核准 Email 或其他已確認的身份核准資料。應先實作 PENDING claim + ADMIN explicit approval 的兩階段流程，再進行真實身份綁定。此設計可避免猜測成員 Email，也避免可轉傳邀請碼直接造成帳號認領。
