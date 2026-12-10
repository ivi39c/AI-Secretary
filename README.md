# AI Secretary｜登入入口

本 Repository 是 AI Secretary 的前端登入入口。第一階段完成 Google Identity Services 登入畫面與前端登入狀態呈現。

## 專案結構

- `index.html`：登入入口頁面
- `styles.css`：桌面與手機版樣式
- `app.js`：Google 登入初始化、憑證暫存與登出
- `config.js`：公開前端設定

## GitHub Pages 部署

1. 開啟 Repository 的 **Settings**。
2. 進入 **Pages**。
3. 在 **Build and deployment** 選擇 **Deploy from a branch**。
4. Branch 選擇 `main`，資料夾選擇 `/ (root)`。
5. 儲存並等待 GitHub Pages 完成部署。

預期網址：`https://ivi39c.github.io/AI-Secretary/`

## Google OAuth 設定

Google Cloud Console 的 OAuth 2.0 Client ID 類型需為 **Web application**。

在 **Authorized JavaScript origins** 加入：

`https://ivi39c.github.io`

Origin 只包含協定與網域，不包含 `/AI-Secretary/` 路徑。

請確認 OAuth 同意畫面、測試使用者或正式發布狀態符合實際帳號使用情境。

## 目前功能與限制

- 已建立 Google Identity Services 登入入口。
- ID Token 僅保存在目前頁面的 JavaScript 記憶體中。
- 前端解析 Email 只用於顯示，不能取代後端 Token 驗證。
- 尚未呼叫 Apps Script API，也尚未讀取 CRM 名單。
- `apiEnabled` 設定為 `false`，避免後端請求介面與 CORS 尚未修正前發出不完整請求。

## 下一階段：後端安全串接

目前 Apps Script 後端原始設計從 `doPost(e)` 的 `e.headers.Authorization` 讀取 Bearer Token。Apps Script Web App 事件物件並未提供一般 HTTP headers 欄位，因此需要先設計可由 Apps Script 正確接收與驗證的 Token 傳遞方式。

完成後端介面前，請勿將 `apiEnabled` 改為 `true`。

## 安全注意事項

- Google OAuth Client ID 是公開識別碼，可放在前端。
- 不可將 Client Secret、API Token、服務帳號私鑰或其他秘密憑證提交至此 Repository。
- 前端不得自行判定使用者是否有 CRM 權限。
- 每次資料請求都必須由後端驗證 ID Token，並依系統權限表執行授權。
- 公開 Repository 不應包含個人名單、CRM 資料或測試用 ID Token。
