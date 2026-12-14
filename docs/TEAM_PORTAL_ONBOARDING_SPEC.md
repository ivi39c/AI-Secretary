# AI Secretary Team Portal 與成員 AI 接入流程規格

> 文件狀態：Draft / Engineering Proposal  
> 依據：Apps Script v4.3、GitHub Pages 現況與 PR #6 前端檢視  
> 安全預設：`apiEnabled=false`、`gatewayEnabled=false`，不得因本文件或 UI 完成而開啟 CRM API。

## 1. 產品目標

建立單一公開入口 **AI Secretary Team Portal**，讓團隊成員依序完成：

1. 使用自己的 Google 帳號登入。
2. 透過管理員核准的一次性邀請完成 Member Identity 與 Google Login Identity 綁定。
3. 選擇自己要使用的 AI Provider。
4. 取得該 Provider 專屬的初始化指令。
5. 依照該 Provider 實際支援的 Connector / MCP / GPT Actions 能力完成獨立授權。
6. 驗證 AI Connection 與個人 CRM 的唯讀存取範圍。

核心原則：**One CRM, Multiple AI Interfaces**。每位成員使用自己的 AI 帳號與方案；AI Secretary 不代付、不共用管理員的模型 API Key。

## 2. 使用者旅程

### 2.1 公開入口

GitHub Pages 可公開瀏覽產品介紹、操作步驟與支援工具說明。公開頁面不得輸出任何配對碼、Connection Token、Gateway Secret、Google ID Token 或個人 CRM 資料。

### 2.2 Google 登入與身份綁定

- 成員以自己的 Google 帳號登入 GitHub Pages。
- 後端以 Google ID Token 驗證 `iss`、`aud`、`exp`、`sub`、`email_verified`。
- Google `sub` 是 Login Identity 的穩定識別；Email 僅作核准比對與稽核資訊。
- 成員不得自行輸入 Member_ID、Role 或 Team_ID。
- 管理員先選取已存在且 ACTIVE 的 Member_ID，建立一次性邀請。
- 成員以自己的 Google 帳號登入並提交邀請碼。後端從邀請紀錄決定 Member_ID，驗證 Google ID Token，確認 Google `sub` 未綁定其他 Member_ID，並建立 PENDING onboarding request。
- 因目前系統資料沒有 M002/M003 的預先核准 Email，邀請碼不能直接授予 ACTIVE 身份。管理員必須透過團隊既有可信管道確認帳號持有人，再明確核准 PENDING request。
- 管理員核准後，後端才將 Google `sub` 寫入正式身份表並啟用身份。
- 邀請碼效期 10 分鐘、只能使用一次，後端只儲存雜湊；關鍵檢查與消耗必須在 ScriptLock 內完成。
- 保留 M001 現有身份紀錄，不可覆蓋或重置。

**資料稽核結果（2026-12-14）：**`Users_成員總表` 沒有核准 Email 欄位；`UserIdentities_身份表` 目前只有 Identity_ID、Member_ID、Provider、Provider_Subject、Status、Note，M002/M003 的身份列均為 PENDING 且尚無 Google subject。故採「成員提出申請、管理員明確核准」兩階段流程，不猜測或自動補入成員 Email。詳細紀錄見 `docs/IDENTITY_ONBOARDING_DATA_AUDIT.md`。

### 2.3 Provider 選擇與指令生成

登入與身份綁定完成後，頁面顯示 Provider 卡片。點選 Provider 後，頁面顯示：

- Provider 名稱與目前支援狀態。
- 該 Provider 的官方連線設定說明。
- 可複製的初始化 Prompt。
- 尚未支援時的明確限制與替代步驟。

初始化 Prompt 只描述 AI Secretary 的角色、資料處理規則、確認政策與連線檢查步驟。Prompt 不包含任何秘密憑證，也不能自行建立身份或授權。

Provider 名稱只代表使用者的選擇，不代表 Connector 已完成。每個 Provider 必須有獨立的端到端驗收紀錄。初始 Provider 狀態建議：

| Provider | UI 可列出 | 真正可連線 |
|---|---:|---|
| ChatGPT / GPT Actions | 是 | 待 Connector、Gateway 與端到端驗收 |
| Muse | 是 | 待確認 Muse 實際支援的授權協定與接入方式 |
| Claude | 是 | 待 Connector、Gateway 與端到端驗收 |
| Generic MCP | 是 | 待 MCP Gateway 與客戶端相容性驗收 |

不得將「複製 Prompt 成功」顯示成「AI 已連線」。

## 3. 頁面資訊架構

### A. 公開首頁
- AI Secretary 品牌與一句話定位。
- 說明「使用自己的 AI 帳號，連接自己的 CRM」。
- 「開始設定」入口。
- 支援 Provider 與目前狀態。

### B. 身份設定
- Google 登入狀態。
- 尚未綁定：一次性邀請碼輸入欄。
- 已綁定：顯示非敏感成員摘要與身份驗證狀態。
- 管理員專區：僅 ADMIN 可見，可從後端取得可邀請的 ACTIVE 成員清單並建立邀請。

### C. AI 工具選擇
- Provider 卡片。
- 支援狀態與官方設定說明。
- 選取後顯示專屬初始化 Prompt。

### D. 連線狀態
- Provider、Connection 狀態、建立時間、到期時間。
- 撤銷操作需二次確認。
- Token 只在建立或輪替時顯示一次，永不回傳既有 Token 明文。

## 4. 建議後端 API 契約

以下是待實作的 API 契約草案，並非目前 v4.3 已存在的 action。

### 管理員邀請流程

- `list_bindable_members`
  - ADMIN only。
  - 後端回傳可邀請的 ACTIVE 成員摘要。
  - 不回傳其他不必要的個人資料。

- `create_member_binding_code`
  - ADMIN only。
  - 請求只包含後端允許的既有 Member_ID 與一次性 challenge；不得接受前端提供的 Role、Team_ID 或任意核准 Email。
  - 後端重新讀取 member row，確認 ACTIVE，建立 10 分鐘有效、一次性、僅存 hash 的邀請紀錄。
  - 不接受前端傳入核准 Email；目前沒有 M002/M003 allowlist，因此邀請碼只用來提出 PENDING 申請。

### 成員完成綁定

- `bind_google_identity`
  - 接受 Google ID Token 與一次性邀請碼。
  - Member_ID 從邀請紀錄取得，不接受請求方指定。
  - 核對 Google `sub` 唯一性、邀請有效期與使用狀態。
  - 在 ScriptLock 內消耗邀請並建立 PENDING onboarding request，不立即啟用身份。
  - 新增 ADMIN-only `list_pending_identity_requests` 與 `review_identity_request`；管理員核准前須透過可信管道確認帳號持有人。
  - 管理員核准時再次檢查 member ACTIVE、sub 唯一性與申請狀態，才寫入正式 UserIdentities。
  - 保留既有 M001 identity，不允許覆蓋。

### AI Connection

沿用 v4.3 已有的個人連線管理概念：
- `create_ai_binding_code`
- `list_ai_connections`
- `revoke_ai_connection`
- `rotate_ai_connection`

但這些 action 必須在真實瀏覽器與後端環境完成整合測試後，才能標示為可用。Gateway redemption 只能由 Gateway server-side 執行，shared secret 不得送到 GitHub Pages。

## 5. Prompt 模板規範

所有 Provider 使用相同的產品政策，只允許連線說明有所差異。

初始化指令至少包含：
- AI Secretary 是個人 CRM 的操作入口。
- 事實、觀察、假設、待辦必須分開。
- 不得自行指定 Member_ID、Role、Team_ID。
- 不得嘗試讀取其他成員 CRM。
- 修改資料前先預覽並取得確認。
- 刪除、批次修改、匯出需額外確認。
- 不得要求使用者在聊天中貼上密碼、Google ID Token、Connection Token 或 Gateway Secret。
- 連線未驗證前，不得宣稱已連線或已讀取 CRM。

## 6. 安全與驗收門檻

身份綁定測試至少涵蓋：
- 非 ADMIN 無法建立成員邀請。
- Unknown / PENDING / DISABLED member 拒絕。
- 核准 Email 不符拒絕。
- Google `sub` 已綁定其他 Member_ID 拒絕。
- 邀請過期、重放與併發重放拒絕。
- 請求竄改 Member_ID 不影響後端邀請所指定的身份。
- M001 既有身份完整保留。

AI Connection 與 Gateway 測試至少涵蓋：
- 每位成員獨立 Connection_ID。
- Token hash 驗證、90 天期限、撤銷與輪替。
- Gateway Secret 僅存放在 server-side。
- 真實 Provider 端到端驗證。
- M001/M002/M003 交叉讀取拒絕。
- Google ID Token、Connection Token 不寫入瀏覽器持久儲存。

在所有驗收完成前：
- `apiEnabled=false`。
- `gatewayEnabled=false`。
- 不開放 CRM API。
- 不把 Staging UI 或 Prompt 複製成功描述成正式 AI 接入。

## 7. 實作切分

1. **Identity Onboarding Backend**：先完成管理員邀請與通用 Google 身份綁定。
2. **Team Portal UI**：公開首頁、登入狀態、邀請碼綁定、管理員邀請區。
3. **Provider Prompt Catalog**：Provider 選擇、狀態標籤、模板生成與複製。
4. **Gateway**：安全兌換配對碼、簽發/驗證 Connection Token、限流與稽核。
5. **First Provider E2E**：先完成 ChatGPT 端到端唯讀驗收，再擴充其他 Provider。

本文件僅建立產品與工程規格，不代表上述 API、Gateway 或 Provider Connector 已實作或部署。
