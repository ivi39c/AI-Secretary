/* 前端公開設定。OAuth Client ID 可公開，任何 Secret 都不可放在此檔案。 */
window.AI_SECRETARY_CONFIG = Object.freeze({
  // Google Cloud OAuth 2.0 Web application Client ID
  googleClientId: "997347364990-casj81nmebojmpo2fvhfgdqsn1dpah38.apps.googleusercontent.com",

  // 目前仍指向正式 v4.3 API。Team Portal onboarding 旗標關閉，禁止呼叫尚未部署的 onboarding actions。
  apiUrl: "https://script.google.com/macros/s/AKfycbwuNJhXrEGawST2Io7zIMLudkwkTrqDwvC3EuYWCmRaGipSDvrE7f_yhxUZ922G7jiwog/exec",

  // CRM 讀寫仍關閉；手動 auth_test 僅用於驗證身份，不讀取名單。
  apiEnabled: false,

  // Gateway 尚未部署前維持 false，前端不提供 Token 輪替操作。
  gatewayEnabled: false,

  // 身份 onboarding API 尚未部署到獨立 Staging，預設關閉，避免誤打正式 v4.3。
  identityOnboardingEnabled: false
});