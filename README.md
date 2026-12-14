# AI Secretary｜登入入口

本 Repository 是 AI Secretary 的前端登入入口，包含 Google Identity Services 登入、記憶體中的 ID Token 暫存，以及獨立的 Staging 身份驗證測試。

## 專案結構

- `index.html`：登入入口與後端測試介面
- `styles.css`：桌面與手機版樣式
- `app.js`：Google 登入、憑證暫存、後端 auth_test 與登出
- `config.js`：公開前端設定

## GitHub Pages 部署

1. 開啟 Repository 的 **Settings**。
2. 進入 **Pages**。
3. 在 **Build and deployment** 選擇 **Deploy from a branch**。
4. Branch 選擇 `main`，資料夾選擇 `/ (root)`。
5. 儲存並等待 GitHub Pages 完成部署。

預期網址：`https://ivi39i.github.io/AI-Secretary/`

## Google OAuth 設定

Google Cloud Console 的 OAuth 2.0 Client ID 類型需為 **Web application**。

在 **Authorized JavaScript origins** 加入：

`https://ivi39i.github.io`

Origin 只包含協定與網域，不包含 `/AI-Secretary/` 路徑。

請確認 OAuth 同意畫面、測試使用者或正式發布狀態符合實際帳號使用情境。

## 前端測試入口原則

GitHub Pages 是本專案唯一的主要前端登入與測試入口：

`https://ivi39i.github.io/AI-Secretary/`

過去 Apps Script 的 `?page=test` 內嵌測試頁曾發生 Google OAuth 登入失敗，因此改由 GitHub Pages 負責 Google 登入與前端操作，再透過 HTTPS API 呼叫 Apps Script。後續前端介面、登入流程、身份綁定與測試工具都應優先在此 Repository 開發。

Apps Script 專注提供後端 API、驗證 Token、判斷權限與執行資料操作。Apps Script 內嵌測試頁僅保留為歷史除錯工具，不作為日常登入或主要驗收入口。

## Staging 身份驗證測試

1. 使用已授權的 Google 帳號登入 GitHub Pages。
2. 登入成功後，畫面會顯示「後端身份驗證」測試區。
3. 手動點擊「測試後端身份驗證」。
4. 前端將以下 JSON 傳送到 `config.js` 設定的 Apps Script Web App：
   - `action: "auth_test"`
   - `idToken: <Google ID Token>`
5. 畫面顯示後端回傳的 JSON，供確認 Google 身份與系統成員身份是否成功對應。

傳輸使用 `text/plain;charset=utf-8`，目的是避免一般 `application/json` 請求觸發 CORS preflight。Apps Script ContentService 的重新導向與瀏覽器 CORS 行為仍需在實際環境驗證。若瀏覽器顯示無法讀取回應，請同時檢查 Apps Script「執行項目」，確認後端是否收到 `doPost`。

此測試只呼叫 `auth_test`，不呼叫 `listPeople`，不讀取或修改 CRM。

## 目前功能與限制

- Google ID Token 僅保存在目前頁面的 JavaScript 記憶體中，不寫入 Local Storage、Cookie 或網址。
- 前端解析 Email 只用於顯示，不能取代後端簽章與 claims 驗證。
- `apiEnabled` 維持 `false`；手動 `auth_test` 是獨立的 Staging 測試入口。
- CRM 名單讀取與寫入功能尚未開放。
- Apps Script API 的瀏覽器 CORS 與重新導向相容性尚待實測。

## 安全注意事項

- Google OAuth Client ID 是公開識別碼，可放在前端。
- 不可將 Client Secret、API Token、服務帳號私鑰或其他秘密憑證提交至此 Repository。
- 前端不得自行判定使用者是否有 CRM 權限。
- 每次資料請求都必須由後端驗證 ID Token，並依系統權限表執行授權。
- 公開 Repository 不應包含個人名單、CRM 資料或測試用 ID Token。
- Staging Web App 即使設定為任何人可存取，也必須由後端驗證 ID Token；在完成安全驗收前不得用於正式 CRM 操作。

## v4.4 Staging 專用身份驗證入口

為避免 Staging 測試誤連正式 v4.3，新增獨立子路徑：

`https://ivi39i.github.io/AI-Secretary/staging-auth-test/`

- `staging-auth-test/index.html`：獨立測試畫面。
- `staging-auth-test/config.js`：只指向 v4.4 Staging Web App。
- `staging-auth-test/auth-test.js`：只允許呼叫 `auth_test`。
- 此入口不提供 CRM、身份邀請、AI Connection 或 Gateway 操作。
- 原本根目錄的 `config.js` 未修改，正式入口設定保持原樣。
- Google OAuth Authorized JavaScript Origin 沿用 `https://ivi39i.github.io`。

此子路徑隨 GitHub Pages 的 `main / root` 部署。部署完成後，先以已綁定的 M001 Google 帳號登入，再手動執行 auth_test。

