# Identity Onboarding v1.0 整合指南

> 本文件記錄 v4.4 Staging 候選整合。完整來源為 `AI_Secretary_Backend_v4_4_Identity_Onboarding_Staging.gs`，由 v4.3 基底與 onboarding 模組整合而成。尚未部署至獨立 Apps Script Staging 專案，也尚未通過 Apps Script 執行環境測試。

## 1. v4.4 Staging 候選來源

使用完整整合檔：
`apps-script/AI_Secretary_Backend_v4_4_Identity_Onboarding_Staging.gs`

這份檔案已包含：
- v4.3 原有 Google 身份驗證、權限表授權與 AI Connection 管理功能。
- 五個 Identity Onboarding API actions。
- M001 原有身份綁定流程與紀錄。
- Staging 不掛接任何 CRM HTTP route；CRM 權限與讀取 helper 僅保留作內部邏輯測試。
- 前端 `apiEnabled` 與 `identityOnboardingEnabled` 旗標維持關閉，直到 Staging 驗收完成。
- 單一 `doPost(e)` 與單一 `doGet(e)`。

請在**獨立 Apps Script Staging 專案**建立空白專案後，將完整檔案內容貼入單一 `.gs` 檔案。不要貼回目前正式 v4.3 專案，也不要覆蓋正式部署。

## 2. doPost 路由設計

五個 onboarding actions 已整合進 v4.4 候選檔：
- `submit_member_identity_request` 在 `authenticate(body)` 前執行，因為申請人尚未綁定正式身份。
- `list_bindable_members`、`create_member_binding_code`、`list_pending_identity_requests`、`review_identity_request` 在 `authenticate(body)` 後執行，並由後端再次確認 ADMIN。
- 前端無法指定 Member_ID、Role、Team_ID 或 Google sub。
- M001 既有 identity row 不會由 onboarding 流程覆寫。

不要再將 PATCH 檔單獨複製到正式 Apps Script。PATCH 僅作為差異審查來源，完整部署候選以 v4.4 Staging 檔為準。

## 3. Staging 專案設定

**重要：Staging 不可直接連接正式系統管理中心試算表。** onboarding 會新增申請紀錄，核准時也會寫入 `UserIdentities_身份表`。若沿用正式 Spreadsheet，測試資料可能污染正式身份資料。

設定順序：
1. 在 Google Drive 將「AI Secretary System｜系統管理中心」建立一份獨立副本，作為 Staging 試算表。
2. 確認副本包含 `Users_成員總表`、`UserIdentities_身份表`、`Logs_稽核日誌`、`Permissions_權限表` 等必要工作表。
3. 在新 Apps Script 專案的 Script Properties 手動設定 `SYSTEM_SPREADSHEET_ID`，值必須是 Staging 副本 ID。
4. 在 Script Properties 手動設定 `GOOGLE_OAUTH_CLIENT_ID`。目前候選原始碼沒有 `setupStagingProperties_()` 初始化函式，因此不需要執行初始化函式。
5. 確認 `SYSTEM_SPREADSHEET_ID` 指向副本後，才開始部署與測試。

候選程式的初始化函式刻意不再硬編碼正式 Spreadsheet ID。若尚未設定 `SYSTEM_SPREADSHEET_ID`，API 會 fail closed。

不要在 GitHub Pages 的 `config.js` 放入任何 Script Properties、Gateway shared secret 或 Token。

Staging Web App 部署後，才將 Staging URL 設定到獨立測試前端。現有 `config.js` 仍指向正式 v4.3，且 `identityOnboardingEnabled: false`，不可在 Staging 驗收前打開。

## 3A. CRM API 關閉界線

v4.4 Staging 的 HTTP API 僅提供身份驗證、身份 onboarding 與 AI Connection 管理相關 actions。`listPeople` 與 `redeem_ai_binding_code` 已從 POST action allowlist、POST handler 與 GET health actions 移除；`doGet` 不再提供 Apps Script 內嵌測試頁。`listPeople_` 等 CRM 內部 helper 可保留供權限邏輯測試，但不會由 HTTP action 呼叫。

目前不可將此狀態解讀為完整 CRM 功能已通過安全驗證。部署後仍須以實際 HTTP 請求確認未知 CRM actions 一律被拒絕，並確認 GitHub Pages 前端旗標維持關閉。

## 4. GitHub Pages Team Portal 前端現況

目前 `index.html` 與 `app.js` 已加入候選介面與 API 呼叫：
- 未綁定 Google 帳號可輸入一次性邀請碼，呼叫 `submit_member_identity_request`。
- 已驗證 ADMIN 可讀取可邀請成員、建立邀請碼、查看待審核申請、核准或拒絕。
- 所有敏感憑證只保留在頁面記憶體或使用者主動複製，不寫入 Local Storage / Session Storage / Cookie。
- API 回傳資料以 DOM `textContent` 呈現，避免插入不可信 HTML。
- 舊版 M001 綁定面板不再作為一般登入者的入口。

**重要：**前端已接上 v4.4 action contract，但公開頁面的 feature flag 仍為 `identityOnboardingEnabled: false`，且 API URL 仍指向正式 v4.3。只有獨立 Staging 部署、瀏覽器與試算表驗收完成後，才可在測試分支調整 Staging URL 與旗標。

### 後端資料一致性補強

最近一次 code review 已補上以下保護：
- 同一 Member_ID 可經 ADMIN 核准綁定多個 Google sub；管理員成員清單會顯示目前已核准的 Google 帳號數。
- 核准流程若遇到同一 Member_ID、同一 Google sub 已寫入但 Status 尚未更新的部分成功狀態，可在重試時補齊 ACTIVE。
- Placeholder 更新改為單列 read-modify-write，降低多次欄位寫入造成的部分成功風險。
- 稽核事件依 Request_ID、Action、Actor、Target 去重。
- 成員提出申請時，必須同時具備 email_verified 與非空 verified email。
- Google sub 唯一性檢查會限定 GOOGLE provider，並拒絕正式身份表中同一 Google sub 的重複列。
- 若前一次核准已將身份寫入正式表，但申請狀態尚未收斂，管理員只能重試 APPROVE 完成核准，不允許改判 REJECT 造成 ACTIVE identity 與 REJECTED request 不一致。
- 若前次審核已寫入稽核紀錄但申請狀態更新失敗，後續只能重試同一決策，避免同一 Request_ID 出現互相矛盾的 APPROVE/REJECT 紀錄。

這些屬於靜態程式碼層級的防護設計，仍需在 Apps Script 真實環境測試 Spreadsheet 寫入失敗、重試及併發情境。

## 5. 預期流程

1. ADMIN 登入 GitHub Pages，呼叫 `list_bindable_members`。
2. ADMIN 選擇既有 ACTIVE Member_ID，呼叫 `create_member_binding_code`。
3. 後端回傳一次性邀請碼明文一次；前端只在記憶體與當前畫面顯示。
4. 成員以自己的 Google 帳號登入 GitHub Pages，輸入邀請碼，呼叫 `submit_member_identity_request`。
5. 後端驗證 Google ID Token，消耗邀請碼，建立 PENDING request。此時不建立 ACTIVE identity。
6. ADMIN 從管理頁查看待審核申請，透過團隊既有可信管道確認帳號持有人，再呼叫 `review_identity_request`。
7. APPROVE 必須送出 `confirmedOutOfBand: true` 與非空 `reviewNote`，作為管理員明確確認與稽核紀錄。
8. 成功核准後，成員重新登入並執行 `auth_test`。

## 6. API payload 範例

### 建立邀請

```javascript
{
  action: 'create_member_binding_code',
  idToken: '<管理員目前記憶體中的 Google ID Token>',
  memberId: 'M002'
}
```

### 成員提出申請

```javascript
{
  action: 'submit_member_identity_request',
  idToken: '<成員目前記憶體中的 Google ID Token>',
  inviteCode: '<管理員一次性提供的邀請碼>'
}
```

### 管理員核准

```javascript
{
  action: 'review_identity_request',
  idToken: '<管理員目前記憶體中的 Google ID Token>',
  requestId: '<PENDING request ID>',
  decision: 'APPROVE',
  confirmedOutOfBand: true,
  reviewNote: '已透過團隊既有可信管道確認此 Google 帳號由該成員本人持有。'
}
```

以上 payload 僅為 API contract 範例。實際前端不得把 Token 寫入 Local Storage、Session Storage、Cookie、URL 或日誌。

## 7. 必要測試

### 權限與成員範圍
- 未登入或未綁定身份呼叫 ADMIN actions：拒絕。
- MEMBER 呼叫 `list_bindable_members`、`create_member_binding_code`、`list_pending_identity_requests`、`review_identity_request`：拒絕。
- Unknown / PENDING / DISABLED member 建立邀請：拒絕。
- 前端竄改 Role、Team_ID、目標 email：後端忽略或拒絕。
- M001 不得被新 onboarding 流程覆蓋。

### 邀請與申請
- 無效邀請碼、過期邀請碼、已使用邀請碼：拒絕。
- 同一成員已有未過期邀請或 PENDING request：拒絕重複建立。
- Google email 未驗證：拒絕。
- Google sub 已綁定任何 Member_ID：拒絕。
- 同一 sub 已有 PENDING request：拒絕。
- 兩個並發請求競爭同一邀請碼：只能一個成功。
- 成員提交的 payload 偽造 Member_ID：不影響後端邀請指定的 Member_ID。

### 管理員審核
- 非 ADMIN 核准或拒絕：拒絕。
- 未帶 `confirmedOutOfBand: true` 或空白 reviewNote 的 APPROVE：拒絕。
- 已審核 request 重放：拒絕。
- 審核時目標成員已非 ACTIVE：拒絕。
- 審核前 subject 被其他 Member_ID 綁定：拒絕。
- 同一 request 在部分成功後重試：不建立重複 identity，且可完成 request 狀態收斂。

### 真實環境驗收
- Apps Script lock、Spreadsheet 寫入與 tokeninfo 驗證整合。
- GitHub Pages 真實瀏覽器 CORS/redirect。
- M002、M003 各自登入、綁定、auth_test。
- 驗證 M002 無法讀取 M003 CRM，M003 無法讀取 M002 CRM。

## 8. 部署界線

- 先在獨立測試版本整合並執行上述測試。
- 不直接覆蓋目前線上 v4.3。
- 不修改前端 `apiEnabled=false`、`identityOnboardingEnabled=false`；Staging 不提供 CRM HTTP route，也不提供 Gateway redemption route。
- 不建立或設定 Gateway shared secret；`redeem_ai_binding_code` 未經 Gateway 與 secret 安全驗收前不得啟用。
- 身份綁定成功不代表 AI Connector 或 CRM API 已啟用。
- 必須在真實 Apps Script 環境完成測試後，才能考慮部署新版本。
