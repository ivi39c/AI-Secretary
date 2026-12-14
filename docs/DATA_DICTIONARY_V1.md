# AI Secretary Data Dictionary v1.0

> 文件狀態：Draft，待資料擁有者確認  
> 建立日期：2026-12-14  
> 適用範圍：AI Secretary System、Staging System、個人 CRM Template v1.0  
> 本文件用途：作為資料表、欄位、資料責任及後續 API 設計的共同基準。  
> 本版僅記錄盤點結果與建議型別，不代表已完成資料遷移或程式實作。

---

## 1. 文件治理與判讀方式

### 1.1 欄位狀態標記

| 標記 | 意義 |
|---|---|
| Confirmed | 已從目前試算表標題或程式碼確認存在 |
| Proposed | 建議採用的邏輯型別、限制或規則，尚未視為已實作 |
| Pending decision | 需要產品／管理者確認 |
| Deprecated candidate | 暫不新增使用，待依賴盤點後退場 |

Google Sheets 本身沒有嚴格的資料庫型別系統。本文件的型別是**邏輯資料型別**，供 API、驗證及未來資料遷移使用。不得因本文件列出型別就直接批次改寫現有儲存格。

### 1.2 核心原則

1. 不新增資料表或欄位，直到本文件及相關決策完成審核。
2. `Users_成員總表` 是成員主檔，也是唯一組織直接上線關係來源。
3. `UserIdentities_身份表` 管理外部登入身份；Email 僅供顯示與稽核，穩定身份鍵為 Provider Subject。
4. `Permissions_權限表` 管理資源與動作授權；角色上限、組織範圍與 DENY 優先規則共同決定授權。
5. L1 組織名單可見範圍與 L2 CRM 詳細資料讀取權限分離。
6. 個人 CRM 是成員人脈資料的資料擁有者；系統管理中心保存身份、組織、授權、連線及稽核資料。
7. AI Provider 是操作介面。身份與授權判斷必須由後端執行。
8. Staging 與正式環境資料隔離，不得將正式 CRM Sheet ID 複製到 Staging。

### 1.3 目前已知環境

| 環境 | 試算表 | 分頁數 | 備註 |
|---|---|---:|---|
| Production | AI Secretary System | 11 | 正式系統管理中心 |
| Staging | AI Secretary System｜STAGING | 12 | 比正式多 Identity_Onboarding_Requests |
| CRM Template | CRM_Template_v1.0 | 5 | 正式 Config 已設定 Template ID；Staging 尚未設定 |
| 個人 CRM | M001、M002、M003 | 各 5 | 已讀取現有分頁及標題；M004 尚未建立 CRM |

---

## 2. 系統管理中心資料表總覽

| 分頁 | Production | Staging | 資料責任 | 本版決策 |
|---|---|---|---|---|
| Users_成員總表 | 有 | 有 | 成員主檔、角色、狀態、組織直接上線、CRM 對應 | 保留，唯一組織關係來源 |
| UserIdentities_身份表 | 有 | 有 | Google 等外部登入身份 | 保留 |
| Permissions_權限表 | 有 | 有 | 資源、範圍、動作授權 | 保留，需重整規則語意 |
| Identity_Onboarding_Requests | 無 | 有 | 邀請、身份綁定申請及審核 | 保留；正式環境啟用前需遷移 |
| AI_Connections | 有 | 有 | AI 工具連線與 Token Hash | 保留 |
| AI_Binding_Codes | 有 | 有 | 一次性 AI Connection 配對碼 | 保留 |
| AI_Connection_Logs | 有 | 有 | AI Connection 事件稽核 | 保留 |
| Config_系統設定 | 有 | 有 | 環境設定 | 保留 |
| Logs_稽核日誌 | 有 | 有 | 系統管理操作稽核 | 保留 |
| Summary_團隊動態彙總 | 有 | 有 | 團隊摘要資料投影 | 保留，但逐筆套用資料權限 |
| 說明_欄位與使用方式 | 有 | 有 | 試算表內欄位說明 | 保留，待補齊 |
| Organization_組織表 | 有 | 有 | 與 Users 重複的組織欄位 | Deprecated candidate，先不刪除 |

> 盤點時 Production 有 11 張分頁，Staging 有 12 張。兩邊共同有 11 張，Staging 額外有 Identity_Onboarding_Requests。

---

## 3. 共用識別、狀態與型別規則

### 3.1 識別碼

| 識別碼 | 用途 | 建議規則 |
|---|---|---|
| Member_ID | 系統成員識別 | 不可重複、建立後不變，例如 M001 |
| Identity_ID | 外部登入身份記錄識別 | 不可重複 |
| Permission_ID | 權限規則識別 | 不可重複 |
| Request_ID | 身份申請識別 | 不可重複 |
| Connection_ID | AI 連線識別 | 不可重複 |
| Event_ID | AI Connection 事件識別 | 不可重複 |
| Code_Hash | 配對碼雜湊值 | 不保存明文配對碼 |
| Person_ID / person_id | CRM 人脈識別 | 在同一成員 CRM 內不可重複 |
| interaction_id | CRM 互動識別 | 在同一成員 CRM 內不可重複 |
| followup_id | CRM 跟進識別 | 在同一成員 CRM 內不可重複 |

### 3.2 通用邏輯型別

| 型別 | 說明 | 建議儲存格式 |
|---|---|---|
| ID | 系統識別字串 | 純文字 |
| String | 一般文字 | 純文字 |
| Enum | 限定選項文字 | 純文字，需由後端驗證 |
| Boolean | 是／否 | TRUE / FALSE |
| Integer | 整數 | 數值 |
| Number | 數值 | 數值 |
| DateTime | 日期時間 | ISO 8601 或一致的試算表日期時間 |
| Date | 日期 | YYYY-MM-DD 或一致的試算表日期 |
| JSON | 結構化內容 | JSON 字串；使用前需解析及驗證 |
| Hash | 單向雜湊 | 固定格式字串，不可還原明文 |
| Text | 長文字 | 純文字 |

### 3.3 狀態值原則

下列狀態是建議的標準字典。只有標示為「已觀察」的值，才代表盤點時實際看過。

| 欄位 | 已觀察值 | 建議標準值 | 備註 |
|---|---|---|---|
| Users.Status | ACTIVE | ACTIVE、PENDING、DISABLED | 後兩者需依實際生命週期確認 |
| UserIdentities.Status | ACTIVE、PENDING | ACTIVE、PENDING、REVOKED | REVOKED 為建議 |
| Identity request Status | INVITED | INVITED、PENDING、APPROVED、REJECTED、EXPIRED | INVITED、PENDING 已在流程中使用 |
| AI_Connections.Status | 尚無資料列 | ACTIVE、REVOKED、EXPIRED | 建議 |
| AI_Binding_Codes.Status | 尚無資料列 | ACTIVE、USED、EXPIRED、REVOKED | 建議 |
| AI_Connection_Logs.Result | 尚無資料列 | SUCCESS、DENIED、FAILED | 建議 |

---

## 4. Users_成員總表

**資料責任：** 成員主檔、角色、狀態、Team 邊界、直接上線關係及個人 CRM 對應。  
**唯一性：** Member_ID 必須唯一。  
**讀取權限：** 由後端依呼叫者身份與 L1/L2 規則決定。  
**寫入權限：** 成員新增、角色、狀態、組織關係及 CRM 對應屬管理操作，必須受管理員授權與稽核。

| 欄位 | 邏輯型別 | 必填 | 說明／規則 | 狀態 |
|---|---|---:|---|---|
| Member_ID | ID | 是 | 成員唯一識別，不可重複、不可任意變更 | Confirmed |
| Name | String | 是 | 成員顯示名稱 | Confirmed |
| Role | Enum | 是 | 已觀察 ADMIN、PARTNER；程式將 PARTNER 映射為 MEMBER。MANAGER 有程式角色支援但目前沒有實際成員 | Confirmed / Pending decision |
| Status | Enum | 是 | 成員狀態；僅 ACTIVE 成員可作為有效操作者或被納入有效資料範圍 | Confirmed |
| CRM_Sheet_ID | String | 否 | 個人 CRM Google Spreadsheet ID；尚未建立 CRM 時可空白 | Confirmed |
| Upline_ID | ID | 是 | 直接上線 Member_ID；最上層使用 ROOT。必須驗證目標存在、同一組織邊界且不得形成循環 | Confirmed |
| View_Scope | Enum | 否 | 現有值 ALL、OWN。用途與 Permissions 重疊，暫保留為相容欄位，權責待決 | Confirmed / Pending decision |
| Team_ID | ID | 是 | 組織／租戶邊界；非空且一致才可用於 Team 範圍判斷 | Confirmed |

### 4.1 已盤點資料

| Member_ID | Name | Role | Status | Upline_ID | View_Scope | 環境 |
|---|---|---|---|---|---|---|
| M001 | meg | ADMIN | ACTIVE | ROOT | ALL | Production、Staging |
| M002 | 昕芮 | PARTNER | ACTIVE | M001 | OWN | Production、Staging |
| M003 | 書維 | PARTNER | ACTIVE | M001 | OWN | Production、Staging |
| M004 | M004 Test | PARTNER | ACTIVE | M001 | OWN | Staging only |

CRM_Sheet_ID 在 Staging 全部空白。M004 尚未有個人 CRM。Production M001 至 M003 已有個人 CRM 對應。

### 4.2 完整性規則

1. Member_ID 不可重複。
2. Upline_ID 必須為 ROOT 或存在的有效成員。
3. Upline_ID 不可指向自己。
4. 組織圖不得有循環。
5. Team_ID 不可為空值而仍被視為跨成員授權依據。
6. DISABLED / PENDING 成員不得成為有效資料讀取者。
7. 停用成員是否仍保留於歷史組織圖，需與即時授權範圍分開處理。
8. CRM_Sheet_ID 可空白，但空白時 CRM 操作必須 fail closed。

---

## 5. Organization_組織表

**目前欄位：**

| 欄位 | 邏輯型別 | 說明 |
|---|---|---|
| Member_ID | ID | 與 Users.Member_ID 重複 |
| Name | String | 與 Users.Name 重複 |
| Team_ID | ID | 與 Users.Team_ID 重複 |
| Upline_ID | ID | 與 Users.Upline_ID 重複 |
| Role | Enum | 與 Users.Role 重複 |
| Note | Text | 額外備註 |

**判斷：** 本表與 Users 重複保存組織主資料。Staging 已出現 Users 有 M004、Organization 沒有 M004 的不一致。盤點的 v4.4.2 Apps Script 未引用此表。

**本版決策：** Deprecated candidate。不得新增依賴，不得直接刪除。完成所有程式、報表、公式及人工流程依賴盤點後，再決定封存或移除。

---

## 6. UserIdentities_身份表

**資料責任：** 將系統 Member_ID 對應至 Google 等外部登入身份。  
**身份鍵：** Provider + Provider_Subject。Email 不作穩定身份鍵。

| 欄位 | 邏輯型別 | 必填 | 說明／規則 | 狀態 |
|---|---|---:|---|---|
| Identity_ID | ID | 是 | 身份記錄唯一識別 | Confirmed |
| Member_ID | ID | 是 | 對應 Users.Member_ID | Confirmed |
| Provider | Enum | 是 | 身份提供者，例如 GOOGLE；正式允許值需統一 | Confirmed / Proposed |
| Provider_Subject | String | 是 | Provider 提供的穩定唯一 subject；Google 使用 sub。不得以 Email 代替 | Confirmed |
| Status | Enum | 是 | 已觀察 ACTIVE、PENDING；建議補上 REVOKED | Confirmed / Proposed |
| Note | Text | 否 | 管理備註，不得存放秘密憑證 | Confirmed |

### 6.1 完整性與安全規則

1. 同一 Provider + Provider_Subject 不得綁定到不同 Member_ID。
2. 一個 Member_ID 可有多個經核准的 Google subject，前提是有管理員核准及稽核。
3. Email 僅作顯示與稽核。
4. Google ID Token 必須由後端驗證簽章、issuer、audience、expiry 及 email_verified 等必要 claims。
5. 不可將 ID Token、OAuth Secret 或其他秘密寫入 Note。
6. 身份綁定、撤銷、重新綁定必須留下稽核紀錄。

---

## 7. Permissions_權限表

**資料責任：** 定義主體可對哪些資源執行哪些動作，以及適用範圍。  
**重要：** 權限表只能收窄角色上限，不能突破角色上限。DENY 優先，無有效授權預設拒絕。

| 欄位 | 邏輯型別 | 必填 | 說明／規則 | 狀態 |
|---|---|---:|---|---|
| Permission_ID | ID | 是 | 權限規則唯一識別 | Confirmed |
| User_ID | ID / Enum | 是 | 成員 Member_ID，或經明確定義的角色範本主體 | Confirmed / Pending decision |
| Role | Enum | 是 | ADMIN、MANAGER、PARTNER；PARTNER 在程式中映射 MEMBER | Confirmed |
| Team_ID | ID | 否 | 規則適用的 Team 邊界 | Confirmed |
| Resource | Enum | 是 | 已觀察 People、Interactions、Followups | Confirmed |
| Scope | Enum | 是 | 已觀察 ALL、OWN、TEAM、DOWNLINE；其正式語意需統一 | Confirmed / Pending decision |
| Action | Enum | 是 | 動作，例如 READ；完整動作字典尚未凍結 | Confirmed / Pending decision |
| Allow | Boolean | 是 | TRUE 允許、FALSE 拒絕；需統一儲存值 | Confirmed / Proposed |
| Status | Enum | 是 | 規則是否有效；正式值字典待確認 | Confirmed / Pending decision |
| Note | Text | 否 | 規則說明，不作為程式授權依據 | Confirmed |

### 7.1 Resource 字典

| Resource | 資料範圍 |
|---|---|
| People | CRM 客戶名單 |
| Interactions | CRM 互動紀錄 |
| Followups | CRM 跟進提醒 |

### 7.2 Scope 字典與缺口

| Scope | 建議語意 | 目前程式狀態 |
|---|---|---|
| OWN | 僅自己的資料 | 已有基本判斷 |
| ALL | 角色授權範圍內的全部資料 | 有基本判斷；仍須受角色上限及 Team 邊界限制 |
| TEAM | 同 Team_ID 的資料 | 目前僅判斷 Team_ID 相同 |
| DOWNLINE | 組織樹中的全部下線 | 現有程式只判斷直接下線，與目標語意不符 |

### 7.3 必須另外定義的 L1 與 L2

**L1：組織名單可見範圍**

依 Users.Upline_ID 推導組織樹，決定成員可查看哪些成員的基本資料。這個範圍依已確認的分支政策計算，不能直接由 TEAM 或 DOWNLINE 的舊程式語意推論。

**L2：CRM 詳細資料權限**

People、Interactions、Followups 必須逐一依角色上限、Permissions、Team 邊界及資料擁有者判斷。L1 看得到某位成員，不代表 L2 可以讀取該成員 CRM。

### 7.4 建議動作字典

以下是待核准的初始字典，不代表現有程式已全部實作：

| Action | 意義 |
|---|---|
| READ | 讀取 |
| CREATE | 新增 |
| UPDATE | 修改 |
| DELETE | 刪除 |
| EXPORT | 匯出 |
| REVIEW | 審核 |
| MANAGE | 管理設定或連線 |

### 7.5 權限決策順序

1. 驗證登入身份及 Member 狀態。
2. 驗證角色是否允許該 Resource + Action。
3. 驗證 Team 邊界。
4. 計算 Scope 所指向的資料範圍。
5. 檢查 DENY 規則，DENY 優先。
6. 必須存在有效 Allow 才可執行。
7. 對修改、刪除、匯出及管理動作執行相應確認與稽核。

### 7.6 現有規則盤點

Production 與 Staging 均讀取到 15 筆規則：

- M001 ADMIN：People、Interactions、Followups 的 ALL 規則及 DOWNLINE READ 規則。
- M002 PARTNER：People、Interactions、Followups 的 OWN 規則。
- M003 PARTNER：People、Interactions、Followups 的 OWN 規則。
- TEMPLATE-MANAGER：People、Interactions、Followups 的 TEAM READ 範本規則。

M004 目前沒有個人 Permission rows。現有規則沒有實際 DENY 測試資料。TEMPLATE-MANAGER 尚需確認 User_ID 欄位是否正式允許角色範本主體，以及其匹配優先序。

---

## 8. Identity_Onboarding_Requests

**存在環境：** Staging 有；Production 尚無。  
**資料責任：** 記錄成員邀請、身份綁定申請及管理員審核。

| 欄位 | 邏輯型別 | 必填 | 說明／規則 | 狀態 |
|---|---|---:|---|---|
| Request_ID | ID | 是 | 申請唯一識別 | Confirmed |
| Member_ID | ID | 是 | 由後端根據邀請碼映射，不接受前端自行指定 | Confirmed |
| Provider | Enum | 是 | 身份提供者 | Confirmed |
| Provider_Subject | String | 是 | 經後端驗證的 Provider Subject；需限制讀取及顯示 | Confirmed |
| Verified_Email | String | 是 | 後端驗證後的 Email，僅供核對及稽核 | Confirmed |
| Email_Verified | Boolean | 是 | Email 是否由 Provider 驗證 | Confirmed |
| Invite_Code_Hash | Hash | 是 | 邀請碼雜湊，不存明文 | Confirmed |
| Created_By | ID | 是 | 建立邀請的管理員或系統主體 | Confirmed |
| Created_At | DateTime | 是 | 建立時間 | Confirmed |
| Expires_At | DateTime | 是 | 邀請有效期限；後端必須檢查 | Confirmed |
| Status | Enum | 是 | 已觀察 INVITED；流程另有 PENDING、核准及拒絕狀態 | Confirmed |
| Reviewed_By | ID | 否 | 審核者 Member_ID | Confirmed |
| Reviewed_At | DateTime | 否 | 審核時間 | Confirmed |
| Review_Note | Text | 否 | 管理員審核理由 | Confirmed |

### 8.1 生命週期規則

- 邀請碼有效期目前為 10 分鐘。
- 邀請碼只保存 Hash，明文只顯示一次。
- 邀請碼必須一次性使用，並防止 replay 與 race condition。
- 申請提交後進入待審核狀態。
- 核准必須由 ADMIN 執行，且需有可信管道身份確認及非空審核理由。
- 過期邀請即使 Status 仍是 INVITED，也必須視為無效。
- 本次盤點的兩筆 Staging 邀請已超過 Expires_At，Status 仍為 INVITED。後續需決定是否排程收斂為 EXPIRED；授權判斷不得依賴 Status 單獨決定。

---

## 9. AI_Connections

**資料責任：** 記錄每個 AI Provider 的獨立連線身份。  
**安全原則：** Token 僅保存 Hash；明文只在建立或輪替時顯示一次。

| 欄位 | 邏輯型別 | 必填 | 說明／規則 |
|---|---|---:|---|
| Connection_ID | ID | 是 | AI 連線唯一識別 |
| Member_ID | ID | 是 | 對應一位系統成員 |
| Provider | Enum | 是 | AI 工具提供者 |
| External_Account_ID | String | 否 | Provider 帳號識別；須確認是否必要及可否取得 |
| Token_Hash | Hash | 是 | Connection Token 的 SHA-256 Hash，不存明文 |
| Status | Enum | 是 | 建議 ACTIVE、REVOKED、EXPIRED |
| Scopes | JSON / Text | 是 | 此連線可用權限範圍；需後端白名單驗證 |
| Created_At | DateTime | 是 | 建立時間 |
| Last_Used_At | DateTime | 否 | 最近使用時間 |
| Expires_At | DateTime | 是 | 目前產品政策為建立後 90 天 |
| Revoked_At | DateTime | 否 | 撤銷時間 |
| Rotated_From_Connection_ID | ID | 否 | 若由舊連線輪替而來，記錄來源 Connection_ID |

**連線規則：**

1. 一個 Connection_ID 只映射一個 Member_ID。
2. 每個 AI Provider 各自授權、各自撤銷。
3. Token 至少 32 bytes 密碼學安全亂數。
4. Token Hash 以 SHA-256 保存。
5. Token 有效期固定 90 天。
6. 撤銷及輪替均需留下稽核事件。
7. Gateway 尚未部署，CRM API 與 Gateway redemption 不可視為已啟用。

---

## 10. AI_Binding_Codes

**資料責任：** AI 工具與成員完成配對時的一次性驗證碼資料。

| 欄位 | 邏輯型別 | 必填 | 說明／規則 |
|---|---|---:|---|
| Code_Hash | Hash | 是 | 配對碼 Hash，不保存明文 |
| Member_ID | ID | 是 | 配對碼所屬成員 |
| Provider | Enum | 是 | 預定連線的 AI Provider |
| Expires_At | DateTime | 是 | 有效期限 |
| Used_At | DateTime | 否 | 使用時間 |
| Created_By | ID | 是 | 建立者 |
| Status | Enum | 是 | 建議 ACTIVE、USED、EXPIRED、REVOKED |

配對碼有效期限、消耗時機、重試及失敗補償規則必須與 Gateway redemption 規格一致。配對碼不得在瀏覽器長期儲存。

---

## 11. AI_Connection_Logs

**資料責任：** 記錄 AI Connection 生命週期及使用事件。

| 欄位 | 邏輯型別 | 必填 | 說明／規則 |
|---|---|---:|---|
| Event_ID | ID | 是 | 事件唯一識別 |
| Connection_ID | ID | 否 | 關聯 AI Connection；建立失敗事件可無 |
| Member_ID | ID | 是 | 事件所屬成員 |
| Provider | Enum | 是 | AI Provider |
| Event_Type | Enum / String | 是 | 例如 CREATE、REVOKE、ROTATE、REDEEM、AUTHENTICATE |
| Request_ID | ID | 否 | 關聯請求追蹤 ID |
| Result | Enum | 是 | 建議 SUCCESS、DENIED、FAILED |
| Created_At | DateTime | 是 | 事件時間 |

不得將 Token 明文、完整 ID Token、Gateway Secret 或其他秘密憑證寫入 Log。

---

## 12. Config_系統設定

| 欄位 | 邏輯型別 | 必填 | 說明 |
|---|---|---:|---|
| Config_Key | String | 是 | 設定鍵，必須唯一 |
| Config_Value | String | 是 | 設定值；由程式依 Config_Key 解析及驗證 |
| Description | Text | 否 | 設定用途說明 |

### 12.1 已盤點設定

| Config_Key | Production | Staging | 備註 |
|---|---|---|---|
| ALLOW_UPLINE_EDIT | FALSE | FALSE | 禁止一般成員自行修改上線關係 |
| MAX_QUERY_ROWS | 50 | 50 | 查詢筆數上限 |
| CRM_TEMPLATE_VERSION | v1.0 | v1.0 | CRM Template 版本 |
| API_TOKEN_STORAGE | Script Properties | Script Properties | 憑證儲存位置描述 |
| CRM_TEMPLATE_SHEET_ID | 已設定 | 空白 | Staging 尚無法完成 CRM provisioning |

敏感設定值，例如 OAuth Client Secret、Gateway Shared Secret，不得存入公開前端設定或 Git Repository。是否使用 Script Properties 或其他 Secret Store，應依部署架構管理。

---

## 13. Logs_稽核日誌

| 欄位 | 邏輯型別 | 必填 | 說明 |
|---|---|---:|---|
| Timestamp | DateTime | 是 | 事件時間 |
| Actor_ID | ID | 是 | 操作者 Member_ID 或系統主體 |
| Target_Member_ID | ID | 否 | 操作目標成員 |
| Action | Enum / String | 是 | 操作動作 |
| Status | Enum | 是 | SUCCESS、DENIED、FAILED 等結果 |
| Detail | Text / JSON | 否 | 經遮蔽的補充資訊，不得包含秘密憑證 |

目前 Production 與 Staging 均只有標題列，尚無實際資料列。需要建立稽核事件字典、Request_ID 關聯策略、保留期限及防止重複寫入規則。若未來需關聯大量資料操作，應評估是否在既有 Detail 或其他既有追蹤欄位承載 Request_ID；本版不新增欄位。

---

## 14. Summary_團隊動態彙總

**資料責任：** 團隊成員 CRM 資料的摘要投影。此表不是獨立授權來源，也不是所有成員都能讀取的公共名單。

| 欄位 | 邏輯型別 | 必填 | 說明 |
|---|---|---:|---|
| Updated_At | DateTime | 是 | 摘要資料最後更新時間 |
| Owner_ID | ID | 是 | CRM 資料擁有者 Member_ID |
| Owner_Name | String | 是 | 擁有者顯示名稱 |
| Customer_ID | ID | 是 | CRM Person_ID |
| Customer_Name | String | 是 | 客戶姓名 |
| Stage | Enum / String | 否 | 客戶階段 |
| Last_Contact_Date | DateTime | 否 | 最近聯絡時間 |
| Next_Followup_Date | DateTime | 否 | 下次跟進時間 |
| Latest_Summary | Text | 否 | 最新互動摘要 |

**存取規則：**

1. 必須先驗證呼叫者對 Owner_ID 所有者 CRM 資料的 L2 權限。
2. 不可因 L1 可見成員名單，就自動允許讀取 Summary。
3. Summary 必須有來源資料與更新時間。
4. 本次盤點兩個環境均只有標題列，尚未驗證同步程序。
5. 客戶姓名與互動摘要屬個人 CRM 資料，應採最小揭露原則。

---

## 15. CRM Template 與個人 CRM

### 15.1 CRM 分頁總覽

| 分頁 | 用途 |
|---|---|
| 總覽 | 個人 CRM 統計及摘要 |
| 客戶名單 | 人脈主檔 |
| 互動紀錄 | 與人脈的互動歷史 |
| 跟進提醒 | 後續行動 |
| 設定 | 下拉選項及分類定義 |

### 15.2 客戶名單

目前 Template 欄位：

| 欄位 | 邏輯型別 | 必填建議 | 說明 |
|---|---|---:|---|
| person_id | ID | 是 | 人脈唯一識別 |
| 姓名 | String | 是 | 人脈姓名 |
| 稱呼／暱稱 | String | 否 | 慣用稱呼 |
| 聯絡方式 | Text | 否 | 電話、Email、社群帳號等；需避免過度收集 |
| 認識來源 | String / Enum | 否 | 認識來源 |
| 關係類型 | Enum | 否 | 目前設定有 5 個選項 |
| 事業角色 | Enum | 否 | 目前設定有 3 個選項 |
| 目前階段 | Enum | 否 | 目前設定有 5 個選項 |
| 興趣／關注主題 | Text | 否 | 對方自述或可合理記錄的主題 |
| 需求／目標 | Text | 否 | 對方明確表達的需求或目標 |
| 聯絡同意狀態 | Enum | 否 | 目前設定有 3 個選項 |
| 最近聯絡時間 | DateTime | 否 | 最近互動時間 |
| 下次追蹤時間 | DateTime | 否 | 預計跟進時間 |
| 備註 | Text | 否 | 必須遵守資料最小化及隱私原則 |

**已發現差異：** M001 客戶名單比 Template 多一欄「職業」。M002、M003 與 Template 的欄位數一致。

**待決策：** 是否將「職業」納入下一版 Template。決策前不可刪除 M001 現有欄位。

### 15.3 互動紀錄

目前 Template 欄位：

| 欄位 | 邏輯型別 | 必填建議 | 說明 |
|---|---|---:|---|
| interaction_id | ID | 是 | 互動唯一識別 |
| person_id | ID | 是 | 關聯客戶名單 person_id |
| 互動時間 | DateTime | 是 | 互動發生時間 |
| 互動管道 | Enum / String | 否 | 例如面談、電話、訊息等 |
| 互動類型 | Enum / String | 否 | 互動類型 |
| 互動摘要 | Text | 否 | 互動內容摘要 |
| 對方回饋 | Text | 否 | 對方實際回饋 |
| 表達需求 | Text | 否 | 對方表達的需求 |
| 後續行動 | Text | 否 | 後續行動 |
| 資料來源 | String | 否 | 資料來源或記錄者 |

**已發現差異：** M001 互動紀錄比 Template 多一欄「建立時間」。M002、M003 與 Template 一致。

**待決策：** 是否將「建立時間」納入下一版 Template。不可在決策前刪除 M001 欄位。

### 15.4 跟進提醒

| 欄位 | 邏輯型別 | 必填建議 | 說明 |
|---|---|---:|---|
| followup_id | ID | 是 | 跟進事項唯一識別 |
| person_id | ID | 是 | 關聯客戶名單 person_id |
| interaction_id | ID | 否 | 關聯互動紀錄 interaction_id |
| 追蹤事項 | String | 是 | 待完成事項 |
| 詳細說明 | Text | 否 | 補充內容 |
| 到期時間 | DateTime | 是 | 預計完成時間 |
| 優先級 | Enum | 否 | 優先級選項需由設定表確認 |
| 狀態 | Enum | 是 | 進行中、完成等狀態需由設定表確認 |
| 完成時間 | DateTime | 否 | 完成時間 |
| 建立時間 | DateTime | 是 | 建立時間 |
| 提醒狀態 | Enum | 否 | 提醒是否已處理 |

目前 Template、M001、M002、M003 的跟進提醒欄位一致，共 11 欄。

### 15.5 總覽

目前盤點到的欄位：

| 欄位 | 邏輯型別 | 說明 |
|---|---|---|
| 核心指標 | String | 指標名稱 |
| 目前數值 | Number / String | 指標值，需依指標定義解析 |
| 統計說明 | Text | 指標說明 |

總覽屬呈現頁，並非主資料表。公式、計算口徑及更新頻率需另立規格。

### 15.6 設定

| 欄位 | 邏輯型別 | 說明 |
|---|---|---|
| 設定類別 | Enum / String | 分類名稱 |
| 設定值 | String | 下拉選項值 |
| 說明 | Text | 選項說明 |

目前 Template 與 M001、M002、M003 的設定內容一致。已觀察分類包含關係類型 5 個選項、事業角色 3 個選項、階段 5 個選項、聯絡同意狀態 3 個選項。完整選項文字應以 Template 實際設定為準，不在本文件重複維護另一份清單。

---

## 16. CRM Schema 版本差異

| CRM | 客戶名單 | 互動紀錄 | 跟進提醒 |
|---|---:|---:|---:|
| Template v1.0 | 14 欄 | 10 欄 | 11 欄 |
| M001 | 15 欄 | 11 欄 | 11 欄 |
| M002 | 14 欄 | 10 欄 | 11 欄 |
| M003 | 14 欄 | 10 欄 | 11 欄 |

M001 額外欄位：
- 客戶名單：職業
- 互動紀錄：建立時間

**本版不執行欄位新增、刪除或改名。** 後續需決定是否升級 Template 至 v1.1，並建立現有 CRM 的相容及遷移方式。CRM_TEMPLATE_VERSION 目前在 Production 與 Staging 均為 v1.0。

---

## 17. API 與資料欄位對應注意事項

1. Apps Script `listPeople_()` 目前以 `Person_ID`、`person_id`、`personId`、`客戶ID`、`ID` 尋找人脈 ID；現有 Template 使用 `person_id`，可匹配。
2. `listPeople_()` 目前以 `Stage`、`stage`、`階段` 尋找階段欄位；現有 CRM 使用 `目前階段`，名稱不匹配，需修正欄位映射或採集中式 Schema mapping。
3. `listPeople_()` 目前回傳的欄位集合有限，尚未完整映射客戶名單 14 個欄位。
4. 本次檢查的 v4.4.2 Staging 後端尚未找到完整的 `listInteractions_()`、`listFollowups_()` helper。
5. CRM HTTP routes 在 Staging 保持關閉；本文件不授權開啟任何 CRM API。
6. 所有 API 必須從已驗證的 principal 推導 Member_ID、Role、Team_ID，不接受前端或 AI 自行指定可信身份欄位。
7. API 欄位名稱與 Sheet header 不一致時，應由後端集中映射，不應要求使用者手動改 Sheet header 來配合單一 API。

---

## 18. 權限範圍參考案例

已確認的組織樹政策範例：

```text
A
├── a
│   ├── aa
│   ├── ab
│   └── ac
├── b
│   └── bb
└── c
```

L1 組織名單可見範圍：

| 操作者 | 可見成員 |
|---|---|
| A | A、a、aa、ab、ac、b、bb、c |
| a | a、aa、ab、ac |
| aa | aa、ab、ac |
| ab | aa、ab、ac |
| ac | aa、ab、ac |
| b | b、bb |
| bb | bb |
| c | c |

這是組織名單可見政策，不直接授權 CRM 詳細資料。L2 CRM 權限必須另外依 Role、Permissions、Team_ID、資料擁有者及 DENY 優先規則判斷。

---

## 19. 待確認事項與缺口清單

| ID | 項目 | 目前狀態 | 建議處理 |
|---|---|---|---|
| DD-001 | Users 是否為唯一組織關係來源 | 已有方向 | 正式確認；Organization 暫留 |
| DD-002 | View_Scope 與 Permissions 權責 | 未凍結 | 決定 View_Scope 保留相容或退場 |
| DD-003 | Role 正式值 | PARTNER 實際存在，程式映射 MEMBER | 決定資料層統一使用 MEMBER 或保留 PARTNER 映射 |
| DD-004 | TEMPLATE-MANAGER 主體規則 | 有 3 筆資料 | 定義範本規則如何匹配實際 MANAGER |
| DD-005 | Scope 正式語意 | DOWNLINE 程式僅直接下線 | 依組織樹定義遞迴範圍 |
| DD-006 | Action 完整字典 | 不完整 | 核准 READ、CREATE、UPDATE、DELETE、EXPORT、REVIEW、MANAGE |
| DD-007 | DENY 規則 | 欄位存在，尚無實際測試資料 | 建立測試案例 |
| DD-008 | M001 CRM 額外欄位 | 已存在 | 決定是否納入 Template v1.1 |
| DD-009 | CRM provisioning | 尚未完成 | 設計建立、綁定、驗證及失敗補償 |
| DD-010 | Identity request Production migration | Production 無此分頁 | 正式啟用前才遷移 |
| DD-011 | Summary 資料同步 | 只有標題列 | 定義來源、頻率及 L2 權限 |
| DD-012 | Logs 稽核事件規格 | 只有標題列 | 定義事件字典、Request_ID 關聯及保留政策 |
| DD-013 | AI Gateway | 尚未部署 | 另立部署及安全文件 |
| DD-014 | AI CRM API | 尚未開放 | 先完成 People、Interactions、Followups 欄位映射及權限測試 |
| DD-015 | Staging CRM Template | Config ID 空白 | 隔離建立 Staging Template 後再設定 |
| DD-016 | CRM 欄位型別及必填驗證 | Sheets 無嚴格型別 | 於 API 層建立驗證規則 |
| DD-017 | 個人資料保留與刪除 | 尚未完整定義 | 制定資料保留、匯出、刪除及撤回同意流程 |

---

## 20. 本文件核准前禁止事項

1. 不新增系統管理中心分頁。
2. 不新增或刪除現有系統欄位。
3. 不直接刪除 Organization_組織表。
4. 不直接刪除 M001 CRM 的額外欄位。
5. 不將 Production CRM Sheet ID 複製到 Staging。
6. 不開啟 CRM HTTP routes 或 Gateway redemption。
7. 不因 CI PASS 就宣稱 Apps Script runtime 或端到端流程通過。
8. 不將 L1 組織名單權限當成 L2 CRM 詳細資料授權。
9. 不將 Email 當成 Google 身份唯一鍵。
10. 不在前端或 AI 請求中信任 Member_ID、Role、Team_ID 或 riskLevel。

---

## 21. 來源與盤點限制

本文件依據 2026-12-14 可讀取的下列來源建立：

- Production 系統管理中心：AI Secretary System。
- Staging 系統管理中心：AI Secretary System｜STAGING。
- CRM_Template_v1.0。
- M001、M002、M003 個人 CRM 的現有分頁標題。
- GitHub Repository：`ivi39c/AI-Secretary`。
- AI Connector、AI Connection Identity、Identity Onboarding 相關規格及 Apps Script v4.4.2 Staging 候選程式。
- PR #5 至 #8 的候選變更與驗證說明。

限制：
- Google Sheets 的邏輯型別、資料驗證、公式、保護範圍及完整歷史版本不等同於本文件列出的欄位標題；若未列出，不能推論其不存在。
- 部分欄位的實際允許值尚未完整盤點，因此以 Pending decision 標示。
- GitHub Actions PASS 只代表該工作流程所執行的靜態檢查通過，不代表 Apps Script、Google Sheets、OAuth、瀏覽器 CORS 或 AI Provider 端到端測試通過。
- 本文件是資料字典草案，不代表已核准的正式資料庫遷移規格。

---

## 22. 版本紀錄

| 版本 | 日期 | 內容 |
|---|---|---|
| v1.0 Draft | 2026-12-14 | 首次彙整 Production、Staging、CRM Template、個人 CRM 欄位及已知資料責任；列出待確認項目 |
