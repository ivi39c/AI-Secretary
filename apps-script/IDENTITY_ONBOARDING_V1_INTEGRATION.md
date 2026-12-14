# Identity Onboarding v1.0 整合指南

> 本文件與 `Identity_Onboarding_v1_PATCH.gs` 是候選整合材料。尚未整合到正式 Apps Script、尚未部署、尚未通過 Apps Script 執行環境測試。

## 1. 加入程式碼

將 `Identity_Onboarding_v1_PATCH.gs` 的函式加入目前 v4.3 Apps Script 專案。此增量模組依賴 v4.3 既有函式：

- `getRequiredConfig_`
- `verifyProviderToken`
- `findColumn_`
- `getUserById`
- `getAccessRole_`
- `hashBindingCode_`
- `jsonOutput_`
- `authenticate`

不要刪除或改寫既有 `bindM001GoogleIdentity_`。M001 現有身份紀錄必須保留。

## 2. 更新 doPost action allowlist

在 v4.3 `doPost(e)` 的 `allowedActions` 陣列加入：

```javascript
// 新增成員身份 onboarding actions。
'list_bindable_members',
'create_member_binding_code',
'submit_member_identity_request',
'list_pending_identity_requests',
'review_identity_request'
```

## 3. 在 authenticate(body) 之前加入成員申請路由

放在既有 `bind_google_identity` 與 `redeem_ai_binding_code` 路由附近。這個 action 的使用者尚未完成身份綁定，所以不能先呼叫 `authenticate(body)`。

```javascript
// 未綁定成員以自己的 Google ID Token 提出 PENDING 申請。
if (action === 'submit_member_identity_request') {
  var identityRequest = submitMemberIdentityRequest_(body);
  return jsonOutput_({ ok: true, request: identityRequest });
}
```

## 4. 在 authenticate(body) 之後加入 ADMIN 管理路由

放在既有 `auth_test` 路由之後、`create_ai_binding_code` 路由之前。

```javascript
// ADMIN 讀取可邀請成員清單。
if (action === 'list_bindable_members') {
  return jsonOutput_({ ok: true, result: listBindableMembers_(principal) });
}

// ADMIN 為指定的既有 ACTIVE 成員建立一次性邀請碼。
if (action === 'create_member_binding_code') {
  var memberInvite = createMemberBindingCode_(principal, body);
  return jsonOutput_({ ok: true, invitation: memberInvite });
}

// ADMIN 讀取待核准身份申請。
if (action === 'list_pending_identity_requests') {
  return jsonOutput_({ ok: true, result: listPendingIdentityRequests_(principal) });
}

// ADMIN 核准或拒絕身份申請。
if (action === 'review_identity_request') {
  var reviewResult = reviewIdentityRequest_(principal, body);
  return jsonOutput_({ ok: true, review: reviewResult });
}
```

## 5. GitHub Pages Team Portal 前端現況

目前 `index.html` 與 `app.js` 已加入候選介面與 API 呼叫：
- 未綁定 Google 帳號可輸入一次性邀請碼，呼叫 `submit_member_identity_request`。
- 已驗證 ADMIN 可讀取可邀請成員、建立邀請碼、查看待審核申請、核准或拒絕。
- 所有敏感憑證只保留在頁面記憶體或使用者主動複製，不寫入 Local Storage / Session Storage / Cookie。
- API 回傳資料以 DOM `textContent` 呈現，避免插入不可信 HTML。
- 舊版 M001 綁定面板不再作為一般登入者的入口。

**重要：**前端已接上預定 action 名稱，但 Apps Script v4.3 的 `doPost` action allowlist 與 routing 尚未整合這些 action。因此目前公開頁面不能完成新成員身份申請。必須完成後端整合、獨立測試部署與驗收後才能啟用。

### 後端資料一致性補強

最近一次 code review 已補上以下保護：
- 同一 Member_ID 可經 ADMIN 核准綁定多個 Google sub；管理員成員清單會顯示目前已核准的 Google 帳號數。
- 核准流程若遇到同一 Member_ID、同一 Google sub 已寫入但 Status 尚未更新的部分成功狀態，可在重試時補齊 ACTIVE。
- Placeholder 更新改為單列 read-modify-write，降低多次欄位寫入造成的部分成功風險。
- 稽核事件依 Request_ID、Action、Actor、Target 去重。
- 成員提出申請時，必須同時具備 email_verified 與非空 verified email。

這些屬於靜態程式碼層級的防護設計，仍需在 Apps Script 真實環境測試 Spreadsheet 寫入失敗、重試及併發情境。

## 6. 預期流程

1. ADMIN 登入 GitHub Pages，呼叫 `list_bindable_members`。
2. ADMIN 選擇既有 ACTIVE Member_ID，呼叫 `create_member_binding_code`。
3. 後端回傳一次性邀請碼明文一次；前端只在記憶體與當前畫面顯示。
4. 成員以自己的 Google 帳號登入 GitHub Pages，輸入邀請碼，呼叫 `submit_member_identity_request`。
5. 後端驗證 Google ID Token，消耗邀請碼，建立 PENDING request。此時不建立 ACTIVE identity。
6. ADMIN 從管理頁查看待審核申請，透過團隊既有可信管道確認帳號持有人，再呼叫 `review_identity_request`。
7. APPROVE 必須送出 `confirmedOutOfBand: true` 與非空 `reviewNote`，作為管理員明確確認與稽核紀錄。
8. 成功核准後，成員重新登入並執行 `auth_test`。

## 7. API payload 範例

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

## 8. 必要測試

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

## 9. 部署界線

- 先在獨立測試版本整合並執行上述測試。
- 不直接覆蓋目前線上 v4.3。
- 不修改 `apiEnabled=false` 或 `gatewayEnabled=false`。
- 身份綁定成功不代表 AI Connector 或 CRM API 已啟用。
- 必須在真實 Apps Script 環境完成測試後，才能考慮部署新版本。
