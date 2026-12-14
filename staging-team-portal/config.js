/* v4.4 Staging Team Portal 公開設定，不包含任何 Secret。 */
window.AI_SECRETARY_CONFIG = Object.freeze({
  // Google OAuth Web Client ID，僅供 Google Identity Services 前端登入使用。
  googleClientId: "997347364990-casj81nmebojmpo2fvhfgdqsn1dpah38.apps.googleusercontent.com",

  // 僅指向獨立 v4.4 Staging Apps Script Web App。
  apiUrl: "https://script.google.com/macros/s/AKfycbxEdSrr6X0z2Xcstr8i213NjFUZeuokB7N73M_rsj7gAtgJffY7M589f6upWCcw-BR0/exec",

  // 此入口僅提供身份驗證與身份邀請管理，不提供 CRM 或 Gateway 操作。
  apiEnabled: false,
  gatewayEnabled: false,
  identityOnboardingEnabled: true
});
