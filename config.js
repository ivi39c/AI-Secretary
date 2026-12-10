/* 前端公開設定。OAuth Client ID 可公開，任何 Secret 都不可放在此檔案。 */
window.AI_SECRETARY_CONFIG = Object.freeze({
  // Google Cloud OAuth 2.0 Web application Client ID
  googleClientId: "997347364990-casj81nmebojmpo2fvhfgdqsn1dpah38.apps.googleusercontent.com",

  // Apps Script Web App URL。後端介面完成前不發送 API 請求。
  apiUrl: "https://script.google.com/macros/s/AKfycbwuNJhXrEGawST2Io7zIMLudkwkTrqDwvC3EuYWCmRaGipSDvrE7f_yhxUZ922G7jiwog/exec",

  // 第一階段只啟用登入，不開放 CRM 資料讀寫。
  apiEnabled: false
});