/* v4.4 Staging 測試設定。此檔不含任何 Secret。 */
window.AI_SECRETARY_STAGING_CONFIG = Object.freeze({
  // Google OAuth Web Client ID，與既有 GitHub Pages 網域授權共用。
  googleClientId: "997347364990-casj81nmebojmpo2fvhfgdqsn1dpah38.apps.googleusercontent.com",

  // 僅指向獨立的 v4.4 Staging Apps Script Web App。
  apiUrl: "https://script.google.com/macros/s/AKfycbxEdSrr6X0z2Xcstr8i213NjFUZeuokB7N73M_rsj7gAtgJffY7M589f6upWCcw-BR0/exec",

  // 此入口只允許執行 auth_test，不開放其他 API 操作。
  authTestOnly: true
});
