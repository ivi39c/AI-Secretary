/**
 * AI Secretary Backend PoC B
 * v4.4.1 STAGING Candidate: Auth Diagnostics + Team Onboarding
 *
 * 基礎：保留 v4.2 Permissions_權限表強制授權邏輯。
 * 新增：AI 配對碼、連線註冊、連線查詢、撤銷、輪替及 Token 身份解析。
 *
 * 功能：
 * 1. 驗證 Google ID Token 並解析可信任 Member_ID。
 * 2. 保留 Google 身份綁定與既有角色／權限表授權。
 * 3. 建立 10 分鐘一次性 AI 配對碼，只保存 SHA-256 雜湊。
 * 4. 建立 90 天 AI Connection，只保存 Token SHA-256 雜湊。
 * 5. 提供連線清單、撤銷、輪替及內部 Token 身份解析。
 *
 * 安全提醒：
 * - 此版本是 PoC 修正版，尚未完成部署後的真實瀏覽器/CORS 測試。
 * - Apps Script ContentService 無法自行設定任意 HTTP status 或 CORS response headers。
 * - 不可因為靜態檢查通過，就將正式前端 apiEnabled 設為 true。
 * - AI Connection 尚未開放 CRM 讀取路由；Gateway 也尚未部署。
 * - Gateway shared secret 必須先設定於 Script Properties，名稱為 AI_GATEWAY_SHARED_SECRET。
 */

// ============================================================
// 01. 共用設定與回應工具
// ============================================================

/**
 * 從 Script Properties 讀取必要設定。
 * @param {string} key Script Properties 欄位名稱
 * @return {string} 設定值
 */
function getRequiredConfig_(key) {
  var value = PropertiesService.getScriptProperties().getProperty(key);
  value = String(value || '').trim();

  if (!value) {
    throw new Error('500: Missing required config: ' + key);
  }

  return value;
}

/**
 * 將 API 回應統一輸出為 JSON。
 * 注意：ContentService 無法設定真正的 HTTP status code。
 * body.code 僅為應用層代碼。
 *
 * @param {Object} payload 回應資料
 * @return {TextOutput}
 */
function jsonOutput_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * 將錯誤轉換為應用層代碼。
 * @param {Error|string} err 錯誤
 * @return {number}
 */
function getApplicationErrorCode_(err) {
  var message = String(err && err.message ? err.message : err);

  if (message.indexOf('400:') === 0) return 400;
  if (message.indexOf('401:') === 0) return 401;
  if (message.indexOf('403:') === 0) return 403;
  if (message.indexOf('404:') === 0) return 404;
  if (message.indexOf('409:') === 0) return 409;
  if (message.indexOf('429:') === 0) return 429;
  if (message.indexOf('503:') === 0) return 503;

  return 500;
}

/**
 * 將錯誤訊息整理成可回傳給前端的文字。
 * 未知的 500 錯誤不回傳內部堆疊或試算表資訊。
 *
 * @param {Error|string} err 錯誤
 * @return {string}
 */
function getSafeErrorMessage_(err) {
  var message = String(err && err.message ? err.message : err);
  var code = getApplicationErrorCode_(err);

  if (code === 500) {
    // 內部詳細錯誤留在 Apps Script 執行記錄，不暴露給 API 呼叫者。
    Logger.log('Internal API error: details withheld; see AUTH_DIAGNOSTIC when available.');
    return 'Internal server error';
  }

  return message.replace(/^\d+:\s*/, '');
}


/**
 * 將診斷錯誤訊息中的憑證與識別資訊遮蔽。
 * 只供伺服器內部診斷日誌使用，絕不回傳原始錯誤內容給前端。
 *
 * @param {Error|string} err 原始錯誤
 * @return {string} 已遮蔽且限制長度的訊息
 */
function getDiagnosticSafeMessage_(err) {
  var message = String(err && err.message ? err.message : err);

  // 先遮蔽 URL 與 Email，再遮蔽可能是 Token、ID 或 Secret 的長字串。
  message = message.replace(/https?:\/\/[^\s]+/gi, '[redacted-url]');
  message = message.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]');
  message = message.replace(/\b[A-Za-z0-9_-]{20,}\b/g, '[redacted-value]');

  return message.substring(0, 240);
}

/**
 * 記錄 auth_test 診斷資訊，不記錄任何登入憑證或身份識別值。
 *
 * @param {Object} diagnostic 診斷上下文
 * @param {Error|string} err 原始錯誤
 */
function logAuthDiagnostic_(diagnostic, err) {
  if (!diagnostic || diagnostic.logged) return;

  diagnostic.logged = true;

  var errorName = String(err && err.name ? err.name : 'Error')
    .replace(/[^A-Za-z0-9_]/g, '')
    .substring(0, 80);

  Logger.log('AUTH_DIAGNOSTIC ' + JSON.stringify({
    diagnosticId: diagnostic.id,
    stage: diagnostic.stage || 'unknown',
    applicationCode: getApplicationErrorCode_(err),
    errorName: errorName,
    message: getDiagnosticSafeMessage_(err)
  }));
}

/**
 * 執行一個可追蹤的身份驗證步驟。
 * 發生錯誤時先寫入安全診斷日誌，再保留原始錯誤供既有 API 流程處理。
 *
 * @param {Object|null} diagnostic 診斷上下文
 * @param {string} stage 階段名稱
 * @param {Function} callback 要執行的步驟
 * @return {*} callback 的回傳值
 */
function runAuthDiagnosticStep_(diagnostic, stage, callback) {
  if (diagnostic) diagnostic.stage = stage;

  try {
    return callback();
  } catch (err) {
    logAuthDiagnostic_(diagnostic, err);
    throw err;
  }
}


// ============================================================
// 02. Google ID Token 驗證
// ============================================================

/**
 * 使用 Google tokeninfo endpoint 驗證 ID Token。
 *
 * PoC 使用 Google tokeninfo endpoint。
 * 正式環境需評估驗證服務可用性、請求頻率及官方建議的驗證方式。
 *
 * @param {string} idToken Google Identity Services 回傳的 credential
 * @return {Object} 經驗證的 Token 摘要
 */
function verifyProviderToken(idToken, diagnostic) {
  // 第一階段：確認 Token。
  if (diagnostic) diagnostic.stage = 'token_input';
  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw new Error('401: Missing ID token');
  }

  // 第二階段：讀取 OAuth Client ID。
  var clientId;
  try {
    if (diagnostic) diagnostic.stage = 'config_read';
    clientId = getRequiredConfig_('GOOGLE_OAUTH_CLIENT_ID');
  } catch (err) {
    // 僅記錄固定錯誤代碼，不回傳設定值或原始錯誤訊息。
    if (diagnostic) {
      var configErrorMessage = String(err && err.message ? err.message : err);
      diagnostic.stage = 'config_read_failed';
      diagnostic.errorCode =
        configErrorMessage.indexOf('500: Missing required config:') === 0
          ? 'MISSING_CONFIG'
          : 'CONFIG_READ_RUNTIME_ERROR';
    }
    throw new Error('500: OAuth client configuration read failed');
  }

  // 第三階段：呼叫 Google Tokeninfo。
  var response;
  try {
    if (diagnostic) diagnostic.stage = 'google_fetch';
    var url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' +
      encodeURIComponent(idToken.trim());
    response = UrlFetchApp.fetch(url, {
      method: 'get',
      muteHttpExceptions: true
    });
  } catch (err) {
    throw new Error('503: Google tokeninfo request failed');
  }

  // 第四階段：檢查 HTTP 回應。
  if (diagnostic) diagnostic.stage = 'http_response';
  if (response.getResponseCode() !== 200) {
    throw new Error('401: Token verification failed');
  }

  // 第五階段：解析 Google 回應。
  var info;
  try {
    if (diagnostic) diagnostic.stage = 'json_parse';
    info = JSON.parse(response.getContentText());
  } catch (err) {
    throw new Error('401: Invalid token verification response');
  }

  // 第六階段：驗證 Token Claims。
  if (diagnostic) diagnostic.stage = 'claims_validation';
  if (
    info.iss !== 'https://accounts.google.com' &&
    info.iss !== 'accounts.google.com'
  ) {
    throw new Error('401: Invalid token issuer');
  }
  if (String(info.aud || '') !== clientId) {
    throw new Error('401: Invalid token audience');
  }

  var expiration = Number(info.exp);
  var now = Math.floor(Date.now() / 1000);
  if (!info.exp || !isFinite(expiration) || expiration <= now) {
    throw new Error('401: Token is expired or has no valid expiration');
  }

  var subject = String(info.sub || '').trim();
  if (!subject) throw new Error('401: Missing token subject');

  if (info.iat) {
    var issuedAt = Number(info.iat);
    if (!isFinite(issuedAt) || issuedAt > now + 60) {
      throw new Error('401: Invalid token issue time');
    }
  }

  if (diagnostic) diagnostic.stage = 'token_verified';
  return {
    sub: subject,
    email: String(info.email || '').trim().toLowerCase(),
    emailVerified: info.email_verified === true ||
      String(info.email_verified || '').toLowerCase() === 'true',
    aud: String(info.aud || ''),
    iss: String(info.iss || ''),
    exp: expiration,
    iat: Number(info.iat || 0)
  };
}

// ============================================================
// 03. Google 身份綁定與成員資料
// ============================================================

/**
 * 依欄位別名尋找欄位索引。
 * 支援「成員編號 (Member_ID)」這類中英文混合欄名。
 *
 * @param {Array} header 欄位標題
 * @param {Array} names 欄位別名
 * @return {number} 找不到時回傳 -1
 */
function findColumn_(header, names) {
  var normalizedHeader = header.map(function(value) {
    return String(value || '').trim().toLowerCase();
  });

  var normalizedNames = names.map(function(value) {
    return String(value || '').trim().toLowerCase();
  });

  // 優先完全相等，避免不必要的部分比對。
  for (var i = 0; i < normalizedNames.length; i++) {
    var exactIndex = normalizedHeader.indexOf(normalizedNames[i]);

    if (exactIndex >= 0) {
      return exactIndex;
    }
  }

  // 再支援中英文混合欄名，例如「角色權限 (Role)」。
  for (var h = 0; h < normalizedHeader.length; h++) {
    for (var n = 0; n < normalizedNames.length; n++) {
      if (
        normalizedNames[n] &&
        normalizedHeader[h].indexOf(normalizedNames[n]) >= 0
      ) {
        return h;
      }
    }
  }

  return -1;
}

/**
 * 尋找已綁定的 Google 身份。
 *
 * 安全規則：
 * 1. 使用 Member_ID 對應成員。
 * 2. 必須找到唯一的身份紀錄。
 * 3. 欄位缺失或身份重複時停止處理。
 * 4. 身份狀態由 authenticate() 嚴格要求 ACTIVE。
 *
 * @param {string} provider 身份提供者，例如 GOOGLE
 * @param {string} subject Google ID Token 的 sub
 * @return {Object|null} 身份資料
 */
function findIdentity(provider, subject) {
  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var sheet = spreadsheet.getSheetByName('UserIdentities_身份表');

  if (!sheet) {
    throw new Error('500: UserIdentities sheet not found');
  }

  var rows = sheet.getDataRange().getValues();

  if (rows.length < 2) {
    return null;
  }

  var header = rows[0].map(function(value) {
    return String(value || '').trim();
  });

  var iMember = findColumn_(header, ['Member_ID']);

  // Provider 欄位不可誤抓到 Provider_Subject 欄位。
  var iProvider = header.findIndex(function(value) {
    var normalized = String(value || '').trim().toLowerCase();
    return normalized.indexOf('provider') >= 0 &&
      normalized.indexOf('provider_subject') < 0;
  });

  var iSubject = findColumn_(header, ['Provider_Subject']);
  var iStatus = findColumn_(header, ['Status']);

  if (
    iMember < 0 ||
    iProvider < 0 ||
    iSubject < 0 ||
    iStatus < 0
  ) {
    throw new Error('500: Identity table columns are incomplete');
  }

  var targetProvider = String(provider || '').trim().toUpperCase();
  var targetSubject = String(subject || '').trim();

  if (!targetProvider || !targetSubject) {
    throw new Error('400: Provider or subject is missing');
  }

  var matchedIdentity = null;

  for (var r = 1; r < rows.length; r++) {
    var rowProvider = String(rows[r][iProvider] || '')
      .trim()
      .toUpperCase();

    var rowSubject = String(rows[r][iSubject] || '').trim();

    if (
      rowProvider === targetProvider &&
      rowSubject === targetSubject
    ) {
      // 同一 Provider + Subject 出現多筆時拒絕授權。
      if (matchedIdentity !== null) {
        throw new Error('500: Duplicate identity records detected');
      }

      matchedIdentity = {
        userId: String(rows[r][iMember] || '').trim(),
        status: String(rows[r][iStatus] || '').trim().toUpperCase(),
        row: r + 1
      };
    }
  }

  if (!matchedIdentity) {
    return null;
  }

  if (!matchedIdentity.userId) {
    throw new Error('403: Identity has no member binding');
  }

  return matchedIdentity;
}

/**
 * 依 Member_ID 取得成員資料。
 *
 * @param {string} userId 成員編號
 * @return {Object|null} 成員資料
 */
function getUserById(userId) {
  var targetUserId = String(userId || '').trim();

  if (!targetUserId) {
    throw new Error('400: Member_ID is required');
  }

  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var sheet = spreadsheet.getSheetByName('Users_成員總表');

  if (!sheet) {
    throw new Error('500: Users sheet not found');
  }

  var rows = sheet.getDataRange().getValues();

  if (rows.length < 2) {
    return null;
  }

  var header = rows[0].map(function(value) {
    return String(value || '').trim();
  });

  var iId = findColumn_(header, ['Member_ID']);
  var iRole = findColumn_(header, ['Role']);
  var iStatus = findColumn_(header, ['Status']);
  var iTeam = findColumn_(header, ['Team_ID']);
  var iCrm = findColumn_(header, ['CRM_Sheet_ID']);
  var iUpline = findColumn_(header, ['Upline_ID']);
  var iViewScope = findColumn_(header, ['View_Scope']);

  // 這些欄位是身份及授權判斷的必要資料。
  if (
    iId < 0 ||
    iRole < 0 ||
    iStatus < 0 ||
    iTeam < 0
  ) {
    throw new Error('500: Users table columns are incomplete');
  }

  var matchedUser = null;

  for (var r = 1; r < rows.length; r++) {
    var rowUserId = String(rows[r][iId] || '').trim();

    if (rowUserId === targetUserId) {
      // 重複 Member_ID 可能造成身份映射不確定，必須停止。
      if (matchedUser !== null) {
        throw new Error('500: Duplicate Member_ID records detected');
      }

      matchedUser = {
        userId: targetUserId,
        role: String(rows[r][iRole] || '').trim().toUpperCase(),
        status: String(rows[r][iStatus] || '').trim().toUpperCase(),
        teamId: String(rows[r][iTeam] || '').trim(),
        crmSheetId: iCrm >= 0
          ? String(rows[r][iCrm] || '').trim()
          : '',
        uplineId: iUpline >= 0
          ? String(rows[r][iUpline] || '').trim()
          : '',
        viewScope: iViewScope >= 0
          ? String(rows[r][iViewScope] || '').trim().toUpperCase()
          : ''
      };
    }
  }

  return matchedUser;
}


// ============================================================
// 03A. M001 首次 Google 身份安全綁定
// ============================================================

/**
 * 將一次性綁定碼轉成 SHA-256 雜湊。
 * Script Properties 只保存雜湊，不保存可直接使用的明文綁定碼。
 *
 * @param {string} code 一次性綁定碼
 * @return {string} Base64 編碼的 SHA-256 雜湊
 */
function hashBindingCode_(code) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(code || ''),
    Utilities.Charset.UTF_8
  );
  return Utilities.base64Encode(digest);
}

/**
 * 由 Apps Script 專案擁有者手動執行，產生 M001 一次性綁定碼。
 *
 * 安全條件：
 * 1. M001 必須仍是 ACTIVE 的 ADMIN。
 * 2. 綁定 Email 固定為管理員預先核准的帳號。
 * 3. 綁定碼有效期 10 分鐘，只能成功使用一次。
 * 4. Script Properties 只保存雜湊及必要 metadata。
 *
 * 執行方式：在 Apps Script 編輯器選取此函式並手動執行，
 * 授權後從執行結果複製一次性綁定碼。不要貼到公開文件或聊天室。
 *
 * @return {string} 僅本次顯示的一次性綁定碼
 */
function createM001BindingCode_() {
  var memberId = 'M001';
  var approvedEmail = 'tz85595369193@gmail.com';
  var member = getUserById(memberId);

  if (!member || member.status !== 'ACTIVE' || member.role !== 'ADMIN') {
    throw new Error('M001 必須是 ACTIVE ADMIN，停止建立綁定碼。');
  }

  // 使用兩組 UUID 增加一次性憑證的隨機長度。
  var code = (Utilities.getUuid() + Utilities.getUuid())
    .replace(/-/g, '')
    .toUpperCase();
  var now = Date.now();
  var expiresAt = now + (10 * 60 * 1000);
  var properties = PropertiesService.getScriptProperties();

  // 清除可能存在的舊碼，避免同時存在多組有效綁定碼。
  properties.setProperties({
    M001_BINDING_CODE_HASH: hashBindingCode_(code),
    M001_BINDING_MEMBER_ID: memberId,
    M001_BINDING_EMAIL: approvedEmail,
    M001_BINDING_EXPIRES_AT: String(expiresAt)
  }, false);

  // 明文綁定碼只透過函式回傳值顯示，不寫入 Logger。
  return 'M001 一次性綁定碼（10 分鐘內有效，僅能使用一次）：' + code;
}

/**
 * 確認 Google sub 尚未綁定到其他成員。
 * 若同一個 sub 已存在於其他 Member_ID，拒絕綁定。
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet 身份表
 * @param {number} subjectColumn Provider_Subject 欄索引
 * @param {number} memberColumn Member_ID 欄索引
 * @param {string} subject Google ID Token sub
 * @param {string} targetMemberId 目標 Member_ID
 */
function assertSubjectNotBoundElsewhere_(sheet, subjectColumn, memberColumn, subject, targetMemberId) {
  var rows = sheet.getDataRange().getValues();
  for (var r = 1; r < rows.length; r++) {
    var existingSubject = String(rows[r][subjectColumn] || '').trim();
    var existingMemberId = String(rows[r][memberColumn] || '').trim();

    if (existingSubject === subject && existingMemberId !== targetMemberId) {
      throw new Error('403: Google identity is already bound to another member');
    }
  }
}

/**
 * 使用一次性綁定碼，將已驗證的 Google sub 綁定至 M001。
 *
 * 這是首次綁定專用流程，不接受前端傳入 Member_ID 或 Role。
 * 目標成員、核准 Email 與有效期限全部由後端 Script Properties 決定。
 *
 * @param {string} idToken Google Identity Services ID Token
 * @param {string} bindingCode 一次性綁定碼
 * @return {Object} 綁定成功摘要
 */
function bindM001GoogleIdentity_(idToken, bindingCode) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);

  try {
    var properties = PropertiesService.getScriptProperties();
    var expectedHash = properties.getProperty('M001_BINDING_CODE_HASH') || '';
    var expectedMemberId = properties.getProperty('M001_BINDING_MEMBER_ID') || '';
    var expectedEmail = String(properties.getProperty('M001_BINDING_EMAIL') || '')
      .trim().toLowerCase();
    var expiresAt = Number(properties.getProperty('M001_BINDING_EXPIRES_AT') || 0);

    if (!expectedHash || !expectedMemberId || !expectedEmail || !expiresAt) {
      throw new Error('403: No active identity binding session');
    }

    if (Date.now() > expiresAt) {
      properties.deleteProperty('M001_BINDING_CODE_HASH');
      properties.deleteProperty('M001_BINDING_MEMBER_ID');
      properties.deleteProperty('M001_BINDING_EMAIL');
      properties.deleteProperty('M001_BINDING_EXPIRES_AT');
      throw new Error('403: Identity binding code has expired');
    }

    if (!bindingCode || hashBindingCode_(bindingCode) !== expectedHash) {
      throw new Error('403: Invalid identity binding code');
    }

    // 必須由 Google 後端驗證 Token，不能信任瀏覽器自行解碼的欄位。
    var verified = verifyProviderToken(idToken);

    if (!verified.emailVerified) {
      throw new Error('403: Google account email is not verified');
    }

    if (verified.email !== expectedEmail) {
      throw new Error('403: Google account does not match the pre-approved email');
    }

    var member = getUserById(expectedMemberId);
    if (!member || member.status !== 'ACTIVE' || member.role !== 'ADMIN') {
      throw new Error('403: Target member is not an active administrator');
    }

    var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
    var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
    var sheet = spreadsheet.getSheetByName('UserIdentities_身份表');

    if (!sheet) {
      throw new Error('500: UserIdentities sheet not found');
    }

    var rows = sheet.getDataRange().getValues();
    if (rows.length < 2) {
      throw new Error('404: M001 identity record not found');
    }

    var header = rows[0].map(function(value) {
      return String(value || '').trim();
    });
    var iMember = findColumn_(header, ['Member_ID']);
    var iProvider = header.findIndex(function(value) {
      var normalized = String(value || '').trim().toLowerCase();
      return normalized.indexOf('provider') >= 0 &&
        normalized.indexOf('provider_subject') < 0;
    });
    var iSubject = findColumn_(header, ['Provider_Subject']);
    var iStatus = findColumn_(header, ['Status']);

    if (iMember < 0 || iProvider < 0 || iSubject < 0 || iStatus < 0) {
      throw new Error('500: Identity table columns are incomplete');
    }

    var targetRow = -1;
    for (var r = 1; r < rows.length; r++) {
      var rowMember = String(rows[r][iMember] || '').trim();
      var rowProvider = String(rows[r][iProvider] || '').trim().toUpperCase();
      if (rowMember === expectedMemberId && rowProvider === 'GOOGLE') {
        if (targetRow !== -1) {
          throw new Error('500: Duplicate Google identity records for M001');
        }
        targetRow = r + 1;

        // 只允許替換已知錯誤的舊 Email 值，避免覆蓋其他有效 sub。
        var oldSubject = String(rows[r][iSubject] || '').trim();
        if (oldSubject && oldSubject.toLowerCase() !== expectedEmail) {
          throw new Error('409: Existing identity subject is not the expected legacy email');
        }
        if (String(rows[r][iStatus] || '').trim().toUpperCase() !== 'ACTIVE') {
          throw new Error('403: Existing M001 identity record is not active');
        }
      }
    }

    if (targetRow < 0) {
      throw new Error('404: Active Google identity row for M001 not found');
    }

    assertSubjectNotBoundElsewhere_(sheet, iSubject, iMember, verified.sub, expectedMemberId);

    // 僅更新 Provider_Subject 欄位，不修改 Member_ID、Role 或 Status。
    sheet.getRange(targetRow, iSubject + 1).setValue(verified.sub);
    SpreadsheetApp.flush();

    // 成功寫入後立即消耗一次性綁定碼，防止重放。
    properties.deleteProperty('M001_BINDING_CODE_HASH');
    properties.deleteProperty('M001_BINDING_MEMBER_ID');
    properties.deleteProperty('M001_BINDING_EMAIL');
    properties.deleteProperty('M001_BINDING_EXPIRES_AT');

    Logger.log('Google identity bound successfully for M001. Email: ' + verified.email);

    return {
      memberId: expectedMemberId,
      email: verified.email,
      role: member.role,
      status: member.status,
      binding: 'completed'
    };
  } finally {
    lock.releaseLock();
  }
}


// ============================================================
// 04. 角色映射與登入者驗證
// ============================================================

/**
 * 將成員表業務角色轉換成系統權限角色。
 *
 * ADMIN   -> ADMIN
 * MANAGER -> MANAGER
 * PARTNER -> MEMBER
 *
 * 未知角色一律拒絕。
 *
 * @param {string} role Users_成員總表 中的 Role
 * @return {string} 系統權限角色，未知角色回傳空字串
 */
function getAccessRole_(role) {
  var roleMap = {
    ADMIN: 'ADMIN',
    MANAGER: 'MANAGER',
    PARTNER: 'MEMBER'
  };

  return roleMap[String(role || '').trim().toUpperCase()] || '';
}

/**
 * 驗證登入者並建立可信任的 principal。
 *
 * 此函式接收已解析的 POST JSON body，
 * 不從 Apps Script event object 讀取 HTTP headers。
 *
 * 前端傳入的 userId、role、teamId 一律不可信，
 * 所有權限資料都從後端試算表重新取得。
 *
 * @param {Object} body POST JSON body
 * @return {Object} 後端驗證後的 principal
 */
function authenticate(body, diagnostic) {
  var idToken = body && body.idToken;

  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw new Error('401: Missing ID token');
  }

  // 每個步驟分開標記，讓後端日誌能精準指出失敗位置。
  var verified = runAuthDiagnosticStep_(
    diagnostic,
    'google_token_verification',
    function() {
      return verifyProviderToken(idToken, diagnostic);
    }
  );

  var identity = runAuthDiagnosticStep_(
    diagnostic,
    'google_identity_lookup',
    function() {
      var result = findIdentity('GOOGLE', verified.sub);

      if (!result) {
        throw new Error('401: Identity is not bound to a member');
      }

      // 身份狀態必須明確為 ACTIVE，空白及其他語系值均拒絕。
      if (result.status !== 'ACTIVE') {
        throw new Error('403: Identity is not active');
      }

      return result;
    }
  );

  var user = runAuthDiagnosticStep_(
    diagnostic,
    'member_record_lookup',
    function() {
      var result = getUserById(identity.userId);

      if (!result) {
        throw new Error('403: Member record not found');
      }

      if (result.status !== 'ACTIVE') {
        throw new Error('403: Member is not active');
      }

      return result;
    }
  );

  var accessRole = runAuthDiagnosticStep_(
    diagnostic,
    'role_resolution',
    function() {
      var result = getAccessRole_(user.role);

      if (!result) {
        throw new Error('403: Unsupported member role');
      }

      return result;
    }
  );

  return {
    userId: user.userId,
    role: user.role,
    accessRole: accessRole,
    status: user.status,
    teamId: user.teamId,
    crmSheetId: user.crmSheetId,
    email: verified.email,
    provider: 'GOOGLE',
    subject: verified.sub
  };
}

/**
 * 僅回傳可提供給前端的登入者資訊。
 * 避免暴露 CRM_Sheet_ID 與 Google subject。
 *
 * @param {Object} principal 後端 principal
 * @return {Object} 公開資訊
 */
function getPublicPrincipal_(principal) {
  return {
    userId: principal.userId,
    role: principal.role,
    accessRole: principal.accessRole,
    status: principal.status,
    teamId: principal.teamId,
    email: principal.email
  };
}


// ============================================================
// 05. CRM 讀取權限
// ============================================================

/**
 * 以目標成員資料進行純權限判斷。
 * 此函式不讀取試算表，方便單元測試。
 *
 * @param {Object} principal 已驗證的登入者
 * @param {Object} owner CRM 所屬成員
 * @return {boolean} 是否允許讀取
 */
function canReadOwnerRecord_(principal, owner) {
  if (!principal || !owner) return false;
  if (principal.status !== 'ACTIVE') return false;
  if (owner.status !== 'ACTIVE') return false;

  var currentId = String(principal.userId || '').trim();
  var ownerId = String(owner.userId || '').trim();

  if (!currentId || !ownerId) return false;

  // MEMBER 只能讀取自己的 CRM。
  if (principal.accessRole === 'MEMBER') {
    return currentId === ownerId;
  }

  // ADMIN 可以讀取所有 ACTIVE 成員的 CRM。
  if (principal.accessRole === 'ADMIN') {
    return true;
  }

  // MANAGER 只能讀取相同且非空 Team_ID 的成員。
  if (principal.accessRole === 'MANAGER') {
    var managerTeam = String(principal.teamId || '').trim();
    var ownerTeam = String(owner.teamId || '').trim();

    return managerTeam !== '' &&
      ownerTeam !== '' &&
      managerTeam === ownerTeam;
  }

  // 未知角色一律拒絕。
  return false;
}

/**
 * 讀取系統管理中心的有效權限規則。
 * 權限表只負責收窄角色上限，缺表、缺欄或資料異常時一律停止授權。
 *
 * @return {Array<Object>} 正規化後的權限規則
 */
function getActivePermissionRows_() {
  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var sheet = spreadsheet.getSheetByName('Permissions_權限表');

  if (!sheet) {
    throw new Error('500: Permissions sheet not found');
  }

  var values = sheet.getDataRange().getValues();
  if (!values || values.length < 2) return [];

  var header = values[0].map(function(value) {
    return String(value || '').trim();
  });
  var indexes = {
    userId: findColumn_(header, ['User_ID', 'Member_ID']),
    role: findColumn_(header, ['Role']),
    teamId: findColumn_(header, ['Team_ID']),
    resource: findColumn_(header, ['Resource']),
    scope: findColumn_(header, ['Scope']),
    action: findColumn_(header, ['Action']),
    allow: findColumn_(header, ['Allow']),
    status: findColumn_(header, ['Status'])
  };

  var required = Object.keys(indexes);
  for (var i = 0; i < required.length; i++) {
    if (indexes[required[i]] < 0) {
      throw new Error('500: Permissions table columns are incomplete');
    }
  }

  var result = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    result.push({
      userId: String(row[indexes.userId] || '').trim(),
      role: String(row[indexes.role] || '').trim().toUpperCase(),
      teamId: String(row[indexes.teamId] || '').trim(),
      resource: String(row[indexes.resource] || '').trim().toUpperCase(),
      scope: String(row[indexes.scope] || '').trim().toUpperCase(),
      action: String(row[indexes.action] || '').trim().toUpperCase(),
      allow: row[indexes.allow] === true ||
        String(row[indexes.allow] || '').trim().toUpperCase() === 'TRUE',
      status: String(row[indexes.status] || '').trim().toUpperCase()
    });
  }

  return result;
}

/**
 * 純邏輯判斷單筆權限規則是否適用於目前請求。
 * TEMPLATE-MANAGER 僅供 MANAGER 角色套用，且必須符合相同 Team_ID。
 *
 * @param {Object} rule 權限表規則
 * @param {Object} principal 已驗證的登入者
 * @param {Object} owner CRM 所屬成員
 * @param {string} resource 資源名稱，例如 People
 * @param {string} action 操作名稱，例如 READ
 * @return {boolean} 規則是否符合請求範圍
 */
function permissionRuleMatches_(rule, principal, owner, resource, action) {
  if (!rule || !principal || !owner) return false;
  if (rule.status !== 'ACTIVE') return false;
  if (rule.role !== String(principal.role || '').trim().toUpperCase()) return false;

  var ruleUserId = String(rule.userId || '').trim();
  var principalId = String(principal.userId || '').trim();
  var isManagerTemplate = ruleUserId === 'TEMPLATE-MANAGER' &&
    principal.accessRole === 'MANAGER';

  if (ruleUserId !== principalId && !isManagerTemplate) return false;

  var principalTeam = String(principal.teamId || '').trim();
  var ruleTeam = String(rule.teamId || '').trim();
  if (ruleTeam && (!principalTeam || ruleTeam !== principalTeam)) return false;

  var requestedResource = String(resource || '').trim().toUpperCase();
  if (rule.resource !== requestedResource && rule.resource !== 'ALL') return false;

  var actions = String(rule.action || '').split(/[\/,]+/).map(function(value) {
    return String(value || '').trim().toUpperCase();
  });
  if (actions.indexOf(String(action || '').trim().toUpperCase()) < 0) return false;

  var scope = String(rule.scope || '').trim().toUpperCase();
  var ownerId = String(owner.userId || '').trim();
  var ownerTeam = String(owner.teamId || '').trim();

  if (scope === 'ALL') return true;
  if (scope === 'OWN') return !!principalId && principalId === ownerId;
  if (scope === 'TEAM') {
    return !!principalTeam && !!ownerTeam && principalTeam === ownerTeam;
  }
  if (scope === 'DOWNLINE') {
    return String(owner.uplineId || '').trim() === principalId;
  }

  return false;
}

/**
 * 在角色權限上限內，再套用 Permissions_權限表的收窄規則。
 * 若同時存在適用的拒絕規則，拒絕規則優先。
 *
 * @param {Array<Object>} rules 正規化權限規則
 * @param {Object} principal 已驗證的登入者
 * @param {Object} owner CRM 所屬成員
 * @param {string} resource 資源名稱
 * @param {string} action 操作名稱
 * @return {boolean} 是否允許
 */
function hasPermissionGrant_(rules, principal, owner, resource, action) {
  var matchedAllow = false;

  for (var i = 0; i < rules.length; i++) {
    var rule = rules[i];
    if (!permissionRuleMatches_(rule, principal, owner, resource, action)) {
      continue;
    }

    if (rule.allow !== true) return false;
    matchedAllow = true;
  }

  return matchedAllow;
}

/**
 * 判斷登入者是否能讀取指定成員 CRM。
 * 先套用角色上限，再套用權限表；Upline_ID 單獨不會授予權限。
 *
 * @param {Object} principal 已驗證的登入者
 * @param {string} ownerId CRM 所屬成員編號
 * @return {boolean} 是否允許讀取
 */
function canReadPeople_(principal, ownerId) {
  if (!principal || !ownerId) return false;

  var targetId = String(ownerId).trim();
  if (!targetId || principal.status !== 'ACTIVE') return false;

  var owner = getUserById(targetId);
  if (!owner || owner.status !== 'ACTIVE') return false;

  // 第一層：角色與團隊規則決定權限上限，不允許權限表越權。
  if (!canReadOwnerRecord_(principal, owner)) return false;

  // 第二層：權限表必須有明確的 ACTIVE READ 授權，否則拒絕。
  var rules = getActivePermissionRows_();
  return hasPermissionGrant_(rules, principal, owner, 'People', 'READ');
}


// ============================================================
// 06. CRM 名單讀取
// ============================================================

/**
 * 將儲存格值安全轉成字串。
 * 日期使用 ISO 格式，避免依執行環境產生不一致文字。
 *
 * @param {*} value 試算表儲存格值
 * @return {string}
 */
function cellToString_(value) {
  if (value === null || value === undefined) return '';

  if (Object.prototype.toString.call(value) === '[object Date]') {
    return isNaN(value.getTime()) ? '' : value.toISOString();
  }

  return String(value);
}

/**
 * 讀取指定成員的 CRM 客戶名單。
 *
 * 權限檢查必須在開啟 CRM 試算表前完成。
 * 預設每頁最多 50 筆，可透過 limit / offset 分頁。
 *
 * @param {Object} principal 已驗證的登入者
 * @param {string} ownerId CRM 所屬成員編號
 * @param {Object} options 分頁選項
 * @return {Object} 名單資料
 */
function listPeople_(principal, ownerId, options) {
  var targetOwnerId = String(ownerId || '').trim();

  if (!targetOwnerId) {
    throw new Error('400: ownerId is required');
  }

  // 第一個資料庫操作是權限判斷，未授權不得開啟 CRM。
  if (!canReadPeople_(principal, targetOwnerId)) {
    throw new Error('403: Forbidden: cannot read this member people list');
  }

  // 重新取得目標成員資料，以取得 CRM 試算表 ID。
  var owner = getUserById(targetOwnerId);

  if (!owner || owner.status !== 'ACTIVE') {
    throw new Error('404: Active CRM owner not found');
  }

  if (!owner.crmSheetId) {
    throw new Error('404: CRM sheet ID is not configured');
  }

  var spreadsheet;

  try {
    spreadsheet = SpreadsheetApp.openById(owner.crmSheetId);
  } catch (err) {
    Logger.log('Unable to open CRM spreadsheet for ' + targetOwnerId + ': ' + String(err));
    throw new Error('500: Unable to open CRM spreadsheet');
  }

  var sheet = spreadsheet.getSheetByName('客戶名單');

  if (!sheet) {
    throw new Error('500: 客戶名單 sheet not found');
  }

  var rows = sheet.getDataRange().getValues();

  if (!rows || rows.length === 0) {
    return {
      ownerId: targetOwnerId,
      count: 0,
      totalCount: 0,
      offset: 0,
      limit: 50,
      hasMore: false,
      people: []
    };
  }

  var header = rows[0].map(function(value) {
    return String(value || '').trim();
  });

  var iId = findColumn_(header, [
    'Person_ID', 'person_id', 'personId', '客戶ID', 'ID'
  ]);
  var iName = findColumn_(header, [
    'Name', 'name', '姓名'
  ]);
  var iStage = findColumn_(header, [
    'Stage', 'stage', '階段'
  ]);
  var iContact = findColumn_(header, [
    'Contact', 'contact', '聯絡方式', '聯絡'
  ]);
  var iNote = findColumn_(header, [
    'Note', 'note', '備註'
  ]);

  // ID 與姓名是辨識名單資料的必要欄位。
  if (iId < 0 || iName < 0) {
    throw new Error('500: CRM people table is missing required columns');
  }

  var allPeople = [];

  for (var r = 1; r < rows.length; r++) {
    var personId = cellToString_(rows[r][iId]).trim();
    var name = cellToString_(rows[r][iName]).trim();

    // 跳過完全空白的資料列。
    if (!personId && !name) continue;

    allPeople.push({
      person_id: personId,
      name: name,
      stage: iStage >= 0 ? cellToString_(rows[r][iStage]) : '',
      contact: iContact >= 0 ? cellToString_(rows[r][iContact]) : '',
      note: iNote >= 0 ? cellToString_(rows[r][iNote]) : ''
    });
  }

  var requestOptions = options || {};
  var requestedLimit = Number(requestOptions.limit);
  var requestedOffset = Number(requestOptions.offset);

  // limit 限制在 1 至 100，避免單次回傳過量資料。
  var limit = isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(Math.floor(requestedLimit), 100)
    : 50;

  var offset = isFinite(requestedOffset) && requestedOffset >= 0
    ? Math.min(Math.floor(requestedOffset), 100000)
    : 0;

  var people = allPeople.slice(offset, offset + limit);
  var totalCount = allPeople.length;

  return {
    ownerId: targetOwnerId,
    count: people.length,
    totalCount: totalCount,
    offset: offset,
    limit: limit,
    hasMore: offset + people.length < totalCount,
    people: people
  };
}


// ============================================================
// 06A. AI Connection Identity v1.0
// ============================================================

/**
 * AI Connection v1.0 固定政策與允許的 Provider。
 * 90 天有效期已由產品決策確認，不接受請求端覆寫。
 */
var AI_CONNECTION_POLICY_ = {
  TOKEN_LIFETIME_DAYS: 90,
  BINDING_CODE_LIFETIME_MINUTES: 10,
  ALLOWED_PROVIDERS: [
    'GPT_ACTIONS',
    'MUSE_CUSTOM_CONNECTOR',
    'CLAUDE_CONNECTOR',
    'MCP_GENERIC'
  ],
  CONNECTION_SHEET: 'AI_Connections',
  BINDING_SHEET: 'AI_Binding_Codes',
  LOG_SHEET: 'AI_Connection_Logs'
};

/**
 * 將文字轉成 SHA-256 Base64URL 雜湊，不含 padding。
 * 雜湊只用於高熵的一次性碼與連線 Token。
 * @param {string} value 原始憑證
 * @return {string} SHA-256 Base64URL 雜湊
 */
function sha256Base64Url_(value) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(value || ''),
    Utilities.Charset.UTF_8
  );
  return Utilities.base64EncodeWebSafe(digest).replace(/=+$/g, '');
}

/**
 * 驗證瀏覽器或 Gateway 產生的 32-byte 隨機憑證格式。
 * 32 bytes 的 Base64URL 無 padding 字串長度應為 43。
 * @param {string} value 憑證
 * @param {string} prefix 固定版本前綴
 * @return {boolean}
 */
function isHighEntropyCredential_(value, prefix) {
  var text = String(value || '');
  if (text.indexOf(prefix) !== 0) return false;
  var payload = text.substring(prefix.length);
  return /^[A-Za-z0-9_-]{43}$/.test(payload);
}

/**
 * 將時間轉為 ISO 8601 UTC 字串。
 * @param {number} timestamp 毫秒時間戳
 * @return {string}
 */
function toIsoDate_(timestamp) {
  return new Date(timestamp).toISOString();
}

/**
 * 取得系統管理中心中的指定資料表，並建立欄位索引。
 * 欄位標題不符時 fail closed，避免寫錯欄位。
 * @param {string} sheetName 工作表名稱
 * @param {Array<string>} requiredHeaders 必要欄位
 * @return {Object} sheet、rows、header、index
 */
function getAiTable_(sheetName, requiredHeaders) {
  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw new Error('500: AI registry sheet not found: ' + sheetName);

  var rows = sheet.getDataRange().getValues();
  if (!rows || rows.length < 1) {
    throw new Error('500: AI registry header is missing: ' + sheetName);
  }

  var header = rows[0].map(function(value) {
    return String(value || '').trim();
  });
  var index = {};
  requiredHeaders.forEach(function(name) {
    var column = header.indexOf(name);
    if (column < 0) {
      throw new Error('500: Required AI registry column missing: ' + name);
    }
    index[name] = column;
  });

  return { sheet: sheet, rows: rows, header: header, index: index };
}

/**
 * 依表頭順序組成一列資料，避免依賴固定欄位位置。
 * @param {Array<string>} header 欄位標題
 * @param {Object} values 欄位名稱與值
 * @return {Array<*>}
 */
function buildAiRow_(header, values) {
  return header.map(function(name) {
    return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : '';
  });
}

/**
 * 驗證 Provider allowlist。
 * @param {string} provider Provider 名稱
 * @return {string} 正規化 Provider
 */
function validateAiProvider_(provider) {
  var value = String(provider || '').trim().toUpperCase();
  if (AI_CONNECTION_POLICY_.ALLOWED_PROVIDERS.indexOf(value) < 0) {
    throw new Error('400: Unsupported AI provider');
  }
  return value;
}

/**
 * 以 XOR 累積差異，避免直接使用一般字串相等比較 Gateway secret。
 * Apps Script 執行環境無法提供正式 constant-time primitive，
 * 此函式僅降低明顯的逐字元提早返回風險，仍須搭配高熵長密鑰與 HTTPS。
 * @param {string} supplied 呼叫端提供的 secret
 * @param {string} expected Script Properties 中的 secret
 * @return {boolean}
 */
function safeSecretEquals_(supplied, expected) {
  var a = String(supplied || '');
  var b = String(expected || '');
  if (!a || !b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * 寫入不含憑證內容的連線稽核事件。
 * 不可傳入 Token、配對碼、雜湊或 Google ID Token。
 * @param {Object} event 稽核 metadata
 */
function appendAiConnectionLog_(event) {
  var table = getAiTable_(AI_CONNECTION_POLICY_.LOG_SHEET, [
    'Event_ID', 'Connection_ID', 'Member_ID', 'Provider',
    'Event_Type', 'Request_ID', 'Result', 'Created_At'
  ]);
  var row = buildAiRow_(table.header, {
    Event_ID: Utilities.getUuid(),
    Connection_ID: String(event.connectionId || ''),
    Member_ID: String(event.memberId || ''),
    Provider: String(event.provider || ''),
    Event_Type: String(event.eventType || ''),
    Request_ID: String(event.requestId || Utilities.getUuid()),
    Result: String(event.result || ''),
    Created_At: toIsoDate_(Date.now())
  });
  table.sheet.appendRow(row);
}

/**
 * 建立 Google 登入者自己的配對碼紀錄。
 * setupCode 必須由 GitHub Pages 使用 crypto.getRandomValues() 產生，
 * 此 API 只接收一次性明文並立即雜湊，絕不回傳或記錄明文。
 * @param {Object} principal authenticate() 回傳的可信任身份
 * @param {Object} body POST JSON body
 * @return {Object} 配對碼建立摘要
 */
function createAiBindingCode_(principal, body) {
  var provider = validateAiProvider_(body.provider);
  var setupCode = String(body.setupCode || '').trim();
  if (!isHighEntropyCredential_(setupCode, 'koto_setup_v1_')) {
    throw new Error('400: setupCode must contain 32 bytes of secure randomness');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var table = getAiTable_(AI_CONNECTION_POLICY_.BINDING_SHEET, [
      'Code_Hash', 'Member_ID', 'Provider', 'Expires_At',
      'Used_At', 'Created_By', 'Status'
    ]);
    var hash = sha256Base64Url_(setupCode);

    // 相同雜湊若已存在，拒絕覆寫或重複建立。
    for (var i = 1; i < table.rows.length; i++) {
      if (String(table.rows[i][table.index.Code_Hash] || '') === hash) {
        throw new Error('409: Duplicate setup code');
      }
    }

    var now = Date.now();
    var expiresAt = now + AI_CONNECTION_POLICY_.BINDING_CODE_LIFETIME_MINUTES * 60 * 1000;
    table.sheet.appendRow(buildAiRow_(table.header, {
      Code_Hash: hash,
      Member_ID: principal.userId,
      Provider: provider,
      Expires_At: toIsoDate_(expiresAt),
      Used_At: '',
      Created_By: principal.userId,
      Status: 'ACTIVE'
    }));

    appendAiConnectionLog_({
      memberId: principal.userId,
      provider: provider,
      eventType: 'BINDING_CODE_CREATED',
      result: 'SUCCESS'
    });

    return {
      provider: provider,
      expiresAt: toIsoDate_(expiresAt),
      status: 'ACTIVE',
      note: '配對碼只顯示於目前瀏覽器記憶體，請勿保存至日誌或網址。'
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Gateway 專用：消耗一次性配對碼並註冊 Connection。
 * Gateway 先產生 32-byte token，Apps Script 只保存 Token_Hash。
 * 原始 token 由 Gateway 保留並只向使用者顯示一次。
 * @param {Object} body POST JSON body
 * @return {Object} 不含 Token_Hash 的連線摘要
 */
function redeemAiBindingCode_(body) {
  var expectedSecret = getRequiredConfig_('AI_GATEWAY_SHARED_SECRET');
  // Gateway shared secret 至少需 32-byte Base64URL 隨機值，避免弱密鑰設定。
  if (!/^[A-Za-z0-9_-]{43,}$/.test(expectedSecret)) {
    throw new Error('500: Gateway shared secret configuration is too weak');
  }
  if (!safeSecretEquals_(body.gatewaySecret, expectedSecret)) {
    throw new Error('401: Gateway authentication failed');
  }

  var setupCode = String(body.setupCode || '').trim();
  var connectionToken = String(body.connectionToken || '').trim();
  if (!isHighEntropyCredential_(setupCode, 'koto_setup_v1_')) {
    throw new Error('400: Invalid setup code format');
  }
  if (!isHighEntropyCredential_(connectionToken, 'koto_ai_v1_')) {
    throw new Error('400: Invalid connection token format');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var codeTable = getAiTable_(AI_CONNECTION_POLICY_.BINDING_SHEET, [
      'Code_Hash', 'Member_ID', 'Provider', 'Expires_At',
      'Used_At', 'Created_By', 'Status'
    ]);
    var connectionTable = getAiTable_(AI_CONNECTION_POLICY_.CONNECTION_SHEET, [
      'Connection_ID', 'Member_ID', 'Provider', 'External_Account_ID',
      'Token_Hash', 'Status', 'Scopes', 'Created_At', 'Last_Used_At',
      'Expires_At', 'Revoked_At', 'Rotated_From_Connection_ID'
    ]);

    var codeHash = sha256Base64Url_(setupCode);
    var matchedRow = -1;
    for (var i = 1; i < codeTable.rows.length; i++) {
      if (String(codeTable.rows[i][codeTable.index.Code_Hash] || '') === codeHash) {
        if (matchedRow !== -1) throw new Error('409: Ambiguous setup code');
        matchedRow = i;
      }
    }
    if (matchedRow < 0) throw new Error('403: Unknown setup code');

    var codeRow = codeTable.rows[matchedRow];
    var codeStatus = String(codeRow[codeTable.index.Status] || '').trim().toUpperCase();
    var expiresAt = new Date(codeRow[codeTable.index.Expires_At]).getTime();
    if (codeStatus !== 'ACTIVE' || !isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new Error('403: Setup code is inactive or expired');
    }

    var memberId = String(codeRow[codeTable.index.Member_ID] || '').trim();
    var provider = validateAiProvider_(codeRow[codeTable.index.Provider]);
    var member = getUserById(memberId);
    if (!member || member.status !== 'ACTIVE' || !getAccessRole_(member.role)) {
      throw new Error('403: Bound member is not active');
    }

    var tokenHash = sha256Base64Url_(connectionToken);
    for (var c = 1; c < connectionTable.rows.length; c++) {
      if (String(connectionTable.rows[c][connectionTable.index.Token_Hash] || '') === tokenHash) {
        throw new Error('409: Duplicate connection token hash');
      }
    }

    var now = Date.now();
    var connectionId = 'CONN_' + Utilities.getUuid().replace(/-/g, '').toUpperCase();
    var connectionExpiresAt = now + AI_CONNECTION_POLICY_.TOKEN_LIFETIME_DAYS * 24 * 60 * 60 * 1000;

    // 先消耗配對碼，再建立連線。若建立連線失敗，配對碼仍不可重放。
    var codeSheetRow = matchedRow + 1;
    codeTable.sheet.getRange(codeSheetRow, codeTable.index.Used_At + 1).setValue(toIsoDate_(now));
    codeTable.sheet.getRange(codeSheetRow, codeTable.index.Status + 1).setValue('USED');
    SpreadsheetApp.flush();

    connectionTable.sheet.appendRow(buildAiRow_(connectionTable.header, {
      Connection_ID: connectionId,
      Member_ID: memberId,
      Provider: provider,
      External_Account_ID: String(body.externalAccountId || '').slice(0, 200),
      Token_Hash: tokenHash,
      Status: 'ACTIVE',
      Scopes: '',
      Created_At: toIsoDate_(now),
      Last_Used_At: '',
      Expires_At: toIsoDate_(connectionExpiresAt),
      Revoked_At: '',
      Rotated_From_Connection_ID: ''
    }));
    SpreadsheetApp.flush();

    appendAiConnectionLog_({
      connectionId: connectionId,
      memberId: memberId,
      provider: provider,
      eventType: 'CONNECTION_CREATED',
      result: 'SUCCESS'
    });

    return {
      connectionId: connectionId,
      memberId: memberId,
      provider: provider,
      status: 'ACTIVE',
      createdAt: toIsoDate_(now),
      expiresAt: toIsoDate_(connectionExpiresAt)
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 回傳登入者自己的連線 metadata，不暴露 Token_Hash。
 * @param {Object} principal 已驗證 Google principal
 * @return {Object} 連線清單
 */
function listAiConnections_(principal) {
  var table = getAiTable_(AI_CONNECTION_POLICY_.CONNECTION_SHEET, [
    'Connection_ID', 'Member_ID', 'Provider', 'External_Account_ID',
    'Token_Hash', 'Status', 'Scopes', 'Created_At', 'Last_Used_At',
    'Expires_At', 'Revoked_At', 'Rotated_From_Connection_ID'
  ]);
  var items = [];
  for (var i = 1; i < table.rows.length; i++) {
    var row = table.rows[i];
    if (String(row[table.index.Member_ID] || '').trim() !== principal.userId) continue;
    items.push({
      connectionId: String(row[table.index.Connection_ID] || ''),
      provider: String(row[table.index.Provider] || ''),
      externalAccountId: String(row[table.index.External_Account_ID] || ''),
      status: String(row[table.index.Status] || ''),
      scopes: String(row[table.index.Scopes] || ''),
      createdAt: cellToString_(row[table.index.Created_At]),
      lastUsedAt: cellToString_(row[table.index.Last_Used_At]),
      expiresAt: cellToString_(row[table.index.Expires_At]),
      revokedAt: cellToString_(row[table.index.Revoked_At]),
      rotatedFromConnectionId: String(row[table.index.Rotated_From_Connection_ID] || '')
    });
  }
  return { count: items.length, connections: items };
}

/**
 * 撤銷登入者自己的指定連線。
 * @param {Object} principal 已驗證 Google principal
 * @param {string} connectionId 連線編號
 * @return {Object} 撤銷摘要
 */
function revokeAiConnection_(principal, connectionId) {
  var targetId = String(connectionId || '').trim();
  if (!targetId) throw new Error('400: connectionId is required');

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var table = getAiTable_(AI_CONNECTION_POLICY_.CONNECTION_SHEET, [
      'Connection_ID', 'Member_ID', 'Provider', 'External_Account_ID',
      'Token_Hash', 'Status', 'Scopes', 'Created_At', 'Last_Used_At',
      'Expires_At', 'Revoked_At', 'Rotated_From_Connection_ID'
    ]);
    var found = -1;
    for (var i = 1; i < table.rows.length; i++) {
      if (String(table.rows[i][table.index.Connection_ID] || '').trim() === targetId) {
        if (found !== -1) throw new Error('409: Duplicate Connection_ID');
        found = i;
      }
    }
    if (found < 0) throw new Error('404: Connection not found');

    var row = table.rows[found];
    if (String(row[table.index.Member_ID] || '').trim() !== principal.userId) {
      throw new Error('403: Cannot revoke another member connection');
    }
    if (String(row[table.index.Status] || '').trim().toUpperCase() !== 'ACTIVE') {
      throw new Error('409: Connection is not active');
    }

    var now = toIsoDate_(Date.now());
    table.sheet.getRange(found + 1, table.index.Status + 1).setValue('REVOKED');
    table.sheet.getRange(found + 1, table.index.Revoked_At + 1).setValue(now);
    SpreadsheetApp.flush();

    appendAiConnectionLog_({
      connectionId: targetId,
      memberId: principal.userId,
      provider: String(row[table.index.Provider] || ''),
      eventType: 'CONNECTION_REVOKED',
      result: 'SUCCESS'
    });
    return { connectionId: targetId, status: 'REVOKED', revokedAt: now };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 輪替登入者自己的連線。
 * 新 Token 必須由 GitHub Pages Web Crypto 產生並只在記憶體中處理。
 * 先撤銷舊連線再建立新連線，任何中途錯誤都採 fail-closed。
 * @param {Object} principal 已驗證 Google principal
 * @param {string} connectionId 舊連線編號
 * @param {string} newToken 新的 32-byte 隨機 Token
 * @return {Object} 新連線 metadata 與舊連線狀態
 */
function rotateAiConnection_(principal, connectionId, newToken) {
  var targetId = String(connectionId || '').trim();
  if (!targetId) throw new Error('400: connectionId is required');
  if (!isHighEntropyCredential_(newToken, 'koto_ai_v1_')) {
    throw new Error('400: newConnectionToken must contain 32 bytes of secure randomness');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var table = getAiTable_(AI_CONNECTION_POLICY_.CONNECTION_SHEET, [
      'Connection_ID', 'Member_ID', 'Provider', 'External_Account_ID',
      'Token_Hash', 'Status', 'Scopes', 'Created_At', 'Last_Used_At',
      'Expires_At', 'Revoked_At', 'Rotated_From_Connection_ID'
    ]);
    var found = -1;
    for (var i = 1; i < table.rows.length; i++) {
      if (String(table.rows[i][table.index.Connection_ID] || '').trim() === targetId) {
        if (found !== -1) throw new Error('409: Duplicate Connection_ID');
        found = i;
      }
    }
    if (found < 0) throw new Error('404: Connection not found');

    var oldRow = table.rows[found];
    if (String(oldRow[table.index.Member_ID] || '').trim() !== principal.userId) {
      throw new Error('403: Cannot rotate another member connection');
    }
    if (String(oldRow[table.index.Status] || '').trim().toUpperCase() !== 'ACTIVE') {
      throw new Error('409: Connection is not active');
    }
    var oldExpiry = new Date(oldRow[table.index.Expires_At]).getTime();
    if (!isFinite(oldExpiry) || oldExpiry <= Date.now()) {
      throw new Error('409: Expired connection cannot be rotated');
    }

    var tokenHash = sha256Base64Url_(newToken);
    for (var j = 1; j < table.rows.length; j++) {
      if (String(table.rows[j][table.index.Token_Hash] || '') === tokenHash) {
        throw new Error('409: Duplicate connection token hash');
      }
    }

    var nowMs = Date.now();
    var now = toIsoDate_(nowMs);
    var newId = 'CONN_' + Utilities.getUuid().replace(/-/g, '').toUpperCase();
    var newExpiry = toIsoDate_(nowMs + AI_CONNECTION_POLICY_.TOKEN_LIFETIME_DAYS * 24 * 60 * 60 * 1000);

    // 先撤銷舊 Token，再寫入新連線。若後續失敗，舊 Token 仍維持撤銷狀態。
    table.sheet.getRange(found + 1, table.index.Status + 1).setValue('REVOKED');
    table.sheet.getRange(found + 1, table.index.Revoked_At + 1).setValue(now);
    SpreadsheetApp.flush();

    table.sheet.appendRow(buildAiRow_(table.header, {
      Connection_ID: newId,
      Member_ID: principal.userId,
      Provider: String(oldRow[table.index.Provider] || ''),
      External_Account_ID: String(oldRow[table.index.External_Account_ID] || ''),
      Token_Hash: tokenHash,
      Status: 'ACTIVE',
      Scopes: String(oldRow[table.index.Scopes] || ''),
      Created_At: now,
      Last_Used_At: '',
      Expires_At: newExpiry,
      Revoked_At: '',
      Rotated_From_Connection_ID: targetId
    }));
    SpreadsheetApp.flush();

    appendAiConnectionLog_({
      connectionId: targetId,
      memberId: principal.userId,
      provider: String(oldRow[table.index.Provider] || ''),
      eventType: 'CONNECTION_ROTATED_OLD_REVOKED',
      result: 'SUCCESS'
    });
    appendAiConnectionLog_({
      connectionId: newId,
      memberId: principal.userId,
      provider: String(oldRow[table.index.Provider] || ''),
      eventType: 'CONNECTION_ROTATED_NEW_CREATED',
      result: 'SUCCESS'
    });

    return {
      oldConnectionId: targetId,
      oldStatus: 'REVOKED',
      connectionId: newId,
      provider: String(oldRow[table.index.Provider] || ''),
      status: 'ACTIVE',
      createdAt: now,
      expiresAt: newExpiry
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 由 AI Connection Token 解析身份，供未來 Gateway API 使用。
 * 此函式目前不掛接 CRM 讀取路由，避免提前開放 AI 資料存取。
 * @param {string} connectionToken Gateway 傳入的 Bearer Token
 * @return {Object} 後端重新載入的可信任 principal
 */
function authenticateConnection_(connectionToken) {
  var token = String(connectionToken || '').trim();
  if (!isHighEntropyCredential_(token, 'koto_ai_v1_')) {
    throw new Error('401: Invalid connection credential');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var table = getAiTable_(AI_CONNECTION_POLICY_.CONNECTION_SHEET, [
      'Connection_ID', 'Member_ID', 'Provider', 'External_Account_ID',
      'Token_Hash', 'Status', 'Scopes', 'Created_At', 'Last_Used_At',
      'Expires_At', 'Revoked_At', 'Rotated_From_Connection_ID'
    ]);
    var hash = sha256Base64Url_(token);
    var match = null;
    for (var i = 1; i < table.rows.length; i++) {
      if (String(table.rows[i][table.index.Token_Hash] || '') === hash) {
        if (match !== null) throw new Error('401: Ambiguous connection credential');
        match = { rowIndex: i, row: table.rows[i] };
      }
    }
    if (!match) throw new Error('401: Unknown connection credential');

    var row = match.row;
    validateAiProvider_(row[table.index.Provider]);
    if (String(row[table.index.Status] || '').trim().toUpperCase() !== 'ACTIVE') {
      throw new Error('401: Connection is inactive');
    }
    var expiry = new Date(row[table.index.Expires_At]).getTime();
    if (!isFinite(expiry) || expiry <= Date.now()) {
      throw new Error('401: Connection is expired');
    }

    var memberId = String(row[table.index.Member_ID] || '').trim();
    var member = getUserById(memberId);
    if (!member || member.status !== 'ACTIVE') throw new Error('403: Member is inactive');
    var accessRole = getAccessRole_(member.role);
    if (!accessRole) throw new Error('403: Unsupported member role');

    var now = toIsoDate_(Date.now());
    table.sheet.getRange(match.rowIndex + 1, table.index.Last_Used_At + 1).setValue(now);

    return {
      connectionId: String(row[table.index.Connection_ID] || ''),
      provider: String(row[table.index.Provider] || ''),
      userId: member.userId,
      role: member.role,
      accessRole: accessRole,
      status: member.status,
      teamId: member.teamId,
      crmSheetId: member.crmSheetId
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * AI Connection 純邏輯安全測試，不讀取 CRM，也不輸出憑證內容。
 * @return {Object} 測試摘要
 */
function runAiConnectionSecurityTests() {
  var tests = [];
  function check(name, actual, expected) {
    tests.push({ name: name, pass: actual === expected });
  }
  check('setup token prefix and 32-byte payload accepted',
    isHighEntropyCredential_('koto_setup_v1_' + 'A'.repeat(43), 'koto_setup_v1_'), true);
  check('connection token prefix and 32-byte payload accepted',
    isHighEntropyCredential_('koto_ai_v1_' + 'B'.repeat(43), 'koto_ai_v1_'), true);
  check('wrong prefix rejected',
    isHighEntropyCredential_('bad_prefix_' + 'B'.repeat(43), 'koto_ai_v1_'), false);
  check('short random payload rejected',
    isHighEntropyCredential_('koto_ai_v1_short', 'koto_ai_v1_'), false);
  check('invalid payload characters rejected',
    isHighEntropyCredential_('koto_ai_v1_' + '!'.repeat(43), 'koto_ai_v1_'), false);
  check('provider allowlist accepts GPT_ACTIONS',
    AI_CONNECTION_POLICY_.ALLOWED_PROVIDERS.indexOf('GPT_ACTIONS') >= 0, true);
  check('provider allowlist rejects arbitrary provider',
    AI_CONNECTION_POLICY_.ALLOWED_PROVIDERS.indexOf('UNKNOWN') >= 0, false);
  check('90-day token lifetime fixed', AI_CONNECTION_POLICY_.TOKEN_LIFETIME_DAYS, 90);
  check('10-minute setup code lifetime fixed', AI_CONNECTION_POLICY_.BINDING_CODE_LIFETIME_MINUTES, 10);
  check('same credential hashes consistently',
    sha256Base64Url_('test-value') === sha256Base64Url_('test-value'), true);
  check('different credentials hash differently',
    sha256Base64Url_('test-value-a') !== sha256Base64Url_('test-value-b'), true);
  check('gateway secret exact match accepted', safeSecretEquals_('secret-A', 'secret-A'), true);
  check('gateway secret mismatch rejected', safeSecretEquals_('secret-A', 'secret-B'), false);

  var passed = tests.filter(function(test) { return test.pass; }).length;
  var result = { passed: passed, total: tests.length, failed: tests.length - passed, tests: tests };
  Logger.log(JSON.stringify(result));
  return result;
}

/**
 * AI Secretary Identity Onboarding v1.0
 *
 * 用途：
 * 1. 由 ADMIN 為既有 ACTIVE 成員建立一次性邀請碼。
 * 2. 成員使用自己的 Google ID Token + 邀請碼提出 PENDING 身份申請。
 * 3. ADMIN 透過可信管道確認帳號持有人後，核准或拒絕申請。
 *
 * 安全原則：
 * - 不接受前端指定 Role / Team_ID。
 * - Member_ID 僅從後端邀請紀錄取得。
 * - Google sub 是身份鍵，Email 僅供人工核准與稽核。
 * - 邀請碼只存 SHA-256 hash，10 分鐘有效且只能使用一次。
 * - 所有邀請消耗、審核與身份寫入均使用 ScriptLock。
 * - 不修改既有 M001 identity。
 *
 * 注意：此檔案是獨立 v4.4 Staging 候選版，尚未通過 Apps Script runtime 驗收，
 * 不可覆蓋正式 v4.3。必須在獨立 Apps Script Staging 專案完成測試後才能考慮部署。
 */

var IDENTITY_ONBOARDING_SHEET_NAME_ = 'Identity_Onboarding_Requests';
var IDENTITY_ONBOARDING_HEADERS_ = [
  'Request_ID',
  'Member_ID',
  'Provider',
  'Provider_Subject',
  'Verified_Email',
  'Email_Verified',
  'Invite_Code_Hash',
  'Created_By',
  'Created_At',
  'Expires_At',
  'Status',
  'Reviewed_By',
  'Reviewed_At',
  'Review_Note'
];

/** 取得身份申請工作表；首次使用時建立並寫入欄位標題。 */
function getIdentityOnboardingSheet_() {
  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var sheet = spreadsheet.getSheetByName(IDENTITY_ONBOARDING_SHEET_NAME_);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(IDENTITY_ONBOARDING_SHEET_NAME_);
    sheet.getRange(1, 1, 1, IDENTITY_ONBOARDING_HEADERS_.length)
      .setValues([IDENTITY_ONBOARDING_HEADERS_]);
    sheet.setFrozenRows(1);
    SpreadsheetApp.flush();
  }

  var actualHeaders = sheet.getRange(
    1, 1, 1, Math.max(sheet.getLastColumn(), IDENTITY_ONBOARDING_HEADERS_.length)
  ).getValues()[0].map(function(value) {
    return String(value || '').trim();
  });

  IDENTITY_ONBOARDING_HEADERS_.forEach(function(requiredHeader) {
    if (actualHeaders.indexOf(requiredHeader) < 0) {
      throw new Error('500: Identity onboarding sheet schema mismatch: ' + requiredHeader);
    }
  });

  return sheet;
}

/** 取得欄位索引，欄位不存在時立即停止，避免寫錯欄。 */
function getIdentityOnboardingColumnMap_(sheet) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
    .map(function(value) { return String(value || '').trim(); });
  var map = {};

  IDENTITY_ONBOARDING_HEADERS_.forEach(function(name) {
    var index = headers.indexOf(name);
    if (index < 0) {
      throw new Error('500: Missing identity onboarding column: ' + name);
    }
    map[name] = index;
  });

  return map;
}

/** 僅允許 ADMIN 使用身份邀請管理功能。 */
function assertIdentityOnboardingAdmin_(principal) {
  if (!principal || principal.accessRole !== 'ADMIN' ||
      principal.status !== 'ACTIVE') {
    throw new Error('403: Administrator permission required');
  }
}

/** 列出可進行首次 Google 身份綁定的 ACTIVE 成員，不回傳 CRM 或身份 subject。 */
function listBindableMembers_(principal) {
  assertIdentityOnboardingAdmin_(principal);

  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var usersSheet = spreadsheet.getSheetByName('Users_成員總表');
  var identitiesSheet = spreadsheet.getSheetByName('UserIdentities_身份表');

  if (!usersSheet || !identitiesSheet) {
    throw new Error('500: Required identity sheets not found');
  }

  var userRows = usersSheet.getDataRange().getValues();
  var identityRows = identitiesSheet.getDataRange().getValues();

  if (userRows.length < 2) {
    return { members: [], count: 0 };
  }

  var userHeaders = userRows[0].map(function(v) { return String(v || '').trim(); });
  var iMember = findColumn_(userHeaders, ['Member_ID']);
  var iName = findColumn_(userHeaders, ['Name']);
  var iRole = findColumn_(userHeaders, ['Role']);
  var iStatus = findColumn_(userHeaders, ['Status']);

  if (iMember < 0 || iName < 0 || iRole < 0 || iStatus < 0) {
    throw new Error('500: Users table columns are incomplete');
  }

  var identityHeaders = identityRows.length
    ? identityRows[0].map(function(v) { return String(v || '').trim(); })
    : [];
  var iiMember = findColumn_(identityHeaders, ['Member_ID']);
  var iiProvider = findColumn_(identityHeaders, ['Provider']);
  var iiSubject = findColumn_(identityHeaders, ['Provider_Subject']);
  var iiStatus = findColumn_(identityHeaders, ['Status']);

  if (iiMember < 0 || iiProvider < 0 || iiSubject < 0 || iiStatus < 0) {
    throw new Error('500: Identity table columns are incomplete');
  }

  var activeGoogleIdentityCount = {};
  for (var ir = 1; ir < identityRows.length; ir++) {
    var provider = String(identityRows[ir][iiProvider] || '').trim().toUpperCase();
    var subject = String(identityRows[ir][iiSubject] || '').trim();
    var status = String(identityRows[ir][iiStatus] || '').trim().toUpperCase();
    var memberId = String(identityRows[ir][iiMember] || '').trim();

    if (provider === 'GOOGLE' && subject && subject !== '待綁定' &&
        status === 'ACTIVE' && memberId) {
      activeGoogleIdentityCount[memberId] =
        (activeGoogleIdentityCount[memberId] || 0) + 1;
    }
  }

  // 一個 Member_ID 可經管理員核准綁定多個 Google sub，因此保留已有身份的成員。
  // 僅排除目前登入的 ADMIN 自己，以及已有有效邀請或待審核申請的成員。
  var onboardingSheet = getIdentityOnboardingSheet_();
  var onboardingColumns = getIdentityOnboardingColumnMap_(onboardingSheet);
  var onboardingRows = onboardingSheet.getDataRange().getValues();
  var unavailableMembers = {};
  var now = Date.now();

  for (var or = 1; or < onboardingRows.length; or++) {
    var onboardingMember = String(
      onboardingRows[or][onboardingColumns.Member_ID] || ''
    ).trim();
    var onboardingStatus = String(
      onboardingRows[or][onboardingColumns.Status] || ''
    ).trim().toUpperCase();
    var onboardingExpiry = new Date(
      onboardingRows[or][onboardingColumns.Expires_At]
    ).getTime();

    if (onboardingStatus === 'PENDING' ||
        (onboardingStatus === 'INVITED' && onboardingExpiry > now)) {
      unavailableMembers[onboardingMember] = true;
    }
  }

  var members = [];
  for (var r = 1; r < userRows.length; r++) {
    var id = String(userRows[r][iMember] || '').trim();
    var status = String(userRows[r][iStatus] || '').trim().toUpperCase();

    if (id && id !== principal.userId && status === 'ACTIVE' &&
        getAccessRole_(userRows[r][iRole]) && !unavailableMembers[id]) {
      members.push({
        memberId: id,
        name: String(userRows[r][iName] || '').trim(),
        role: String(userRows[r][iRole] || '').trim().toUpperCase(),
        activeGoogleIdentityCount: activeGoogleIdentityCount[id] || 0
      });
    }
  }

  return { members: members, count: members.length };
}

/** ADMIN 為既有 ACTIVE 成員建立一次性邀請碼。 */
function createMemberBindingCode_(principal, body) {
  assertIdentityOnboardingAdmin_(principal);

  var memberId = String(body && body.memberId || '').trim();
  if (!memberId) {
    throw new Error('400: Member_ID is required');
  }

  // Member_ID 必須存在且 ACTIVE，角色一律由後端讀取。
  var member = getUserById(memberId);
  if (!member || member.status !== 'ACTIVE' || !getAccessRole_(member.role)) {
    throw new Error('403: Target member is not an active supported member');
  }

  // 不允許建立邀請給自己，避免管理員誤操作自己的既有身份。
  if (memberId === principal.userId) {
    throw new Error('400: Administrator cannot invite their own member identity');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);

  try {
    var sheet = getIdentityOnboardingSheet_();
    var columns = getIdentityOnboardingColumnMap_(sheet);
    var rows = sheet.getDataRange().getValues();
    var now = Date.now();

    // 同一成員若已有未過期邀請或待審核申請，拒絕重複建立。
    for (var r = 1; r < rows.length; r++) {
      var rowMember = String(rows[r][columns.Member_ID] || '').trim();
      var rowStatus = String(rows[r][columns.Status] || '').trim().toUpperCase();
      var rowExpiry = new Date(rows[r][columns.Expires_At]).getTime();

      if (rowMember === memberId &&
          (rowStatus === 'INVITED' && rowExpiry > now || rowStatus === 'PENDING')) {
        throw new Error('409: Member already has an active invitation or pending request');
      }
    }

    // 兩組 UUID v4 組成高熵邀請碼；明文只回傳本次 API response。
    var inviteCode = (Utilities.getUuid() + Utilities.getUuid())
      .replace(/-/g, '').toUpperCase();
    var requestId = Utilities.getUuid();
    var createdAt = new Date(now);
    var expiresAt = new Date(now + 10 * 60 * 1000);

    var row = new Array(sheet.getLastColumn()).fill('');
    row[columns.Request_ID] = requestId;
    row[columns.Member_ID] = memberId;
    row[columns.Provider] = 'GOOGLE';
    row[columns.Invite_Code_Hash] = hashBindingCode_(inviteCode);
    row[columns.Created_By] = principal.userId;
    row[columns.Created_At] = createdAt;
    row[columns.Expires_At] = expiresAt;
    row[columns.Status] = 'INVITED';

    sheet.appendRow(row);
    SpreadsheetApp.flush();

    return {
      requestId: requestId,
      memberId: memberId,
      memberName: member.name || '',
      inviteCode: inviteCode,
      expiresAt: expiresAt.toISOString(),
      status: 'INVITED'
    };
  } finally {
    lock.releaseLock();
  }
}

/** 成員用自己的 Google ID Token 與邀請碼提出待核准身份申請。 */
function submitMemberIdentityRequest_(body) {
  var idToken = body && body.idToken;
  var inviteCode = String(body && body.inviteCode || '').trim();

  if (typeof idToken !== 'string' || !idToken.trim() || !inviteCode) {
    throw new Error('400: Google ID token and invitation code are required');
  }

  // 先向 Google 驗證 Token；不信任瀏覽器傳來的 email 或 sub。
  var verified = verifyProviderToken(idToken);
  if (!verified.emailVerified) {
    throw new Error('403: Google account email is not verified');
  }
  if (!verified.email) {
    throw new Error('403: Verified Google account email is missing');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);

  try {
    var sheet = getIdentityOnboardingSheet_();
    var columns = getIdentityOnboardingColumnMap_(sheet);
    var rows = sheet.getDataRange().getValues();
    var inviteHash = hashBindingCode_(inviteCode);
    var matchedRow = -1;
    var now = Date.now();

    for (var r = 1; r < rows.length; r++) {
      var rowHash = String(rows[r][columns.Invite_Code_Hash] || '').trim();
      if (rowHash && rowHash === inviteHash) {
        if (matchedRow >= 0) {
          throw new Error('500: Duplicate invitation hashes detected');
        }
        matchedRow = r + 1;
      }
    }

    if (matchedRow < 0) {
      throw new Error('403: Invalid or already used invitation code');
    }

    var values = sheet.getRange(matchedRow, 1, 1, sheet.getLastColumn()).getValues()[0];
    var status = String(values[columns.Status] || '').trim().toUpperCase();
    var expiresAt = new Date(values[columns.Expires_At]).getTime();
    var memberId = String(values[columns.Member_ID] || '').trim();

    if (status !== 'INVITED') {
      throw new Error('403: Invitation is not available');
    }
    if (!expiresAt || expiresAt <= now) {
      values[columns.Status] = 'EXPIRED';
      values[columns.Invite_Code_Hash] = '';
      sheet.getRange(matchedRow, 1, 1, values.length).setValues([values]);
      SpreadsheetApp.flush();
      throw new Error('403: Invitation code has expired');
    }

    var member = getUserById(memberId);
    if (!member || member.status !== 'ACTIVE' || !getAccessRole_(member.role)) {
      throw new Error('403: Target member is no longer active');
    }

    // Google sub 不可已經綁到其他成員；同一人也不可重複提出待審核申請。
    var identitySheet = SpreadsheetApp.openById(
      getRequiredConfig_('SYSTEM_SPREADSHEET_ID')
    ).getSheetByName('UserIdentities_身份表');
    if (!identitySheet) {
      throw new Error('500: UserIdentities sheet not found');
    }

    var identityRows = identitySheet.getDataRange().getValues();
    var identityHeaders = identityRows[0].map(function(v) { return String(v || '').trim(); });
    var iiMember = findColumn_(identityHeaders, ['Member_ID']);
    var iiProvider = findColumn_(identityHeaders, ['Provider']);
    var iiSubject = findColumn_(identityHeaders, ['Provider_Subject']);

    if (iiMember < 0 || iiProvider < 0 || iiSubject < 0) {
      throw new Error('500: Identity table columns are incomplete');
    }

    for (var ir = 1; ir < identityRows.length; ir++) {
      var existingProvider = String(identityRows[ir][iiProvider] || '')
        .trim().toUpperCase();
      var existingSubject = String(identityRows[ir][iiSubject] || '').trim();
      if (existingProvider === 'GOOGLE' &&
          existingSubject && existingSubject === verified.sub) {
        throw new Error('409: Google identity is already registered');
      }
    }

    for (var pr = 1; pr < rows.length; pr++) {
      var pendingSubject = String(rows[pr][columns.Provider_Subject] || '').trim();
      var pendingStatus = String(rows[pr][columns.Status] || '').trim().toUpperCase();
      if (pendingSubject === verified.sub && pendingStatus === 'PENDING') {
        throw new Error('409: Google identity already has a pending request');
      }
    }

    // 消耗邀請碼並保存 PENDING 申請；此時尚未寫入正式身份表。
    values[columns.Provider] = 'GOOGLE';
    values[columns.Provider_Subject] = verified.sub;
    values[columns.Verified_Email] = verified.email;
    values[columns.Email_Verified] = true;
    values[columns.Invite_Code_Hash] = '';
    values[columns.Status] = 'PENDING';
    sheet.getRange(matchedRow, 1, 1, values.length).setValues([values]);
    SpreadsheetApp.flush();

    return {
      requestId: String(values[columns.Request_ID] || ''),
      memberId: memberId,
      email: verified.email,
      status: 'PENDING_APPROVAL'
    };
  } finally {
    lock.releaseLock();
  }
}

/** ADMIN 讀取待核准申請；不向前端回傳完整 Google sub。 */
function listPendingIdentityRequests_(principal) {
  assertIdentityOnboardingAdmin_(principal);

  var sheet = getIdentityOnboardingSheet_();
  var columns = getIdentityOnboardingColumnMap_(sheet);
  var rows = sheet.getDataRange().getValues();
  var requests = [];

  for (var r = 1; r < rows.length; r++) {
    if (String(rows[r][columns.Status] || '').trim().toUpperCase() !== 'PENDING') {
      continue;
    }

    requests.push({
      requestId: String(rows[r][columns.Request_ID] || ''),
      memberId: String(rows[r][columns.Member_ID] || ''),
      provider: String(rows[r][columns.Provider] || ''),
      verifiedEmail: String(rows[r][columns.Verified_Email] || ''),
      emailVerified: rows[r][columns.Email_Verified] === true ||
        String(rows[r][columns.Email_Verified]).toLowerCase() === 'true',
      createdAt: rows[r][columns.Created_At] instanceof Date
        ? rows[r][columns.Created_At].toISOString()
        : String(rows[r][columns.Created_At] || '')
    });
  }

  return { requests: requests, count: requests.length };
}

/** 將身份申請事件寫入既有 Logs_稽核日誌。 */
function appendIdentityOnboardingAudit_(actorId, memberId, action, status, detail) {
  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var sheet = spreadsheet.getSheetByName('Logs_稽核日誌');
  if (!sheet) {
    throw new Error('500: Audit log sheet not found');
  }

  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
    .map(function(v) { return String(v || '').trim(); });
  var iTime = findColumn_(headers, ['Timestamp']);
  var iActor = findColumn_(headers, ['Actor_ID']);
  var iTarget = findColumn_(headers, ['Target_Member_ID']);
  var iAction = findColumn_(headers, ['Action']);
  var iStatus = findColumn_(headers, ['Status']);
  var iDetail = findColumn_(headers, ['Detail']);

  if ([iTime, iActor, iTarget, iAction, iStatus, iDetail].some(function(i) { return i < 0; })) {
    throw new Error('500: Audit log columns are incomplete');
  }

  var safeDetail = String(detail || '').slice(0, 500);
  var requestMatch = safeDetail.match(/Request_ID=([^;]+)/);
  var requestMarker = requestMatch ? 'Request_ID=' + requestMatch[1] + ';' : '';
  var existingRows = sheet.getDataRange().getValues();

  // 以 Request_ID + Action + Actor + Target 去重，避免重試產生重複稽核事件。
  for (var r = 1; r < existingRows.length; r++) {
    var existingDetail = String(existingRows[r][iDetail] || '');
    var sameAuditIdentity =
      String(existingRows[r][iAction] || '') === action &&
      String(existingRows[r][iActor] || '') === actorId &&
      String(existingRows[r][iTarget] || '') === memberId;

    if (sameAuditIdentity && requestMarker &&
        existingDetail.indexOf(requestMarker) >= 0) {
      return;
    }
  }

  var row = new Array(sheet.getLastColumn()).fill('');
  row[iTime] = new Date();
  row[iActor] = actorId;
  row[iTarget] = memberId;
  row[iAction] = action;
  row[iStatus] = status;
  row[iDetail] = safeDetail;
  sheet.appendRow(row);
}

/**
 * 確認同一 Request_ID 不會因前次部分失敗而被改成相反審核決策。
 * 若稽核紀錄已寫入，重試只能沿用相同決策，讓申請狀態安全收斂。
 */
function assertIdentityReviewDecisionConsistent_(requestId, decision) {
  var spreadsheetId = getRequiredConfig_('SYSTEM_SPREADSHEET_ID');
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var sheet = spreadsheet.getSheetByName('Logs_稽核日誌');
  if (!sheet) {
    throw new Error('500: Audit log sheet not found');
  }

  var rows = sheet.getDataRange().getValues();
  if (!rows.length) {
    throw new Error('500: Audit log header is missing');
  }

  var headers = rows[0].map(function(value) {
    return String(value || '').trim();
  });
  var actionColumn = findColumn_(headers, ['Action']);
  var detailColumn = findColumn_(headers, ['Detail']);
  if (actionColumn < 0 || detailColumn < 0) {
    throw new Error('500: Audit log columns are incomplete');
  }

  var marker = 'Request_ID=' + requestId + ';';
  var existingDecision = '';

  for (var r = 1; r < rows.length; r++) {
    var detail = String(rows[r][detailColumn] || '');
    var action = String(rows[r][actionColumn] || '').trim().toUpperCase();
    if (detail.indexOf(marker) < 0 ||
        action.indexOf('IDENTITY_ONBOARDING_') !== 0) {
      continue;
    }

    var recordedDecision = action.slice('IDENTITY_ONBOARDING_'.length);
    if (recordedDecision !== 'APPROVE' && recordedDecision !== 'REJECT') {
      throw new Error('500: Invalid identity review audit action');
    }
    if (existingDecision && existingDecision !== recordedDecision) {
      throw new Error('500: Conflicting identity review audit events detected');
    }
    existingDecision = recordedDecision;
  }

  if (existingDecision && existingDecision !== decision) {
    throw new Error('409: A previous review decision is being retried; use ' +
      existingDecision + ' to complete the request');
  }
}

/** ADMIN 核准或拒絕身份申請；核准時才寫入正式 UserIdentities。 */
function reviewIdentityRequest_(principal, body) {
  assertIdentityOnboardingAdmin_(principal);

  var requestId = String(body && body.requestId || '').trim();
  var decision = String(body && body.decision || '').trim().toUpperCase();
  var reviewNote = String(body && body.reviewNote || '').trim().slice(0, 300);
  var confirmedOutOfBand = body && body.confirmedOutOfBand === true;

  if (!requestId || ['APPROVE', 'REJECT'].indexOf(decision) < 0) {
    throw new Error('400: Request_ID and APPROVE/REJECT decision are required');
  }
  if (decision === 'APPROVE' && (!confirmedOutOfBand || !reviewNote)) {
    throw new Error('400: Approval requires out-of-band identity confirmation and an audit note');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);

  try {
    var onboardingSheet = getIdentityOnboardingSheet_();
    var columns = getIdentityOnboardingColumnMap_(onboardingSheet);
    var rows = onboardingSheet.getDataRange().getValues();
    var targetRow = -1;

    for (var r = 1; r < rows.length; r++) {
      if (String(rows[r][columns.Request_ID] || '').trim() === requestId) {
        if (targetRow >= 0) {
          throw new Error('500: Duplicate onboarding request IDs detected');
        }
        targetRow = r + 1;
      }
    }

    if (targetRow < 0) {
      throw new Error('404: Identity onboarding request not found');
    }

    var request = onboardingSheet.getRange(
      targetRow, 1, 1, onboardingSheet.getLastColumn()
    ).getValues()[0];

    if (String(request[columns.Status] || '').trim().toUpperCase() !== 'PENDING') {
      throw new Error('409: Identity request is not pending review');
    }

    // 若前次審核已留下稽核紀錄但未完成狀態更新，只能重試原本決策。
    assertIdentityReviewDecisionConsistent_(requestId, decision);

    var memberId = String(request[columns.Member_ID] || '').trim();
    var subject = String(request[columns.Provider_Subject] || '').trim();
    var email = String(request[columns.Verified_Email] || '').trim().toLowerCase();
    var emailVerified = request[columns.Email_Verified] === true ||
      String(request[columns.Email_Verified]).toLowerCase() === 'true';

    if (!memberId || !subject || !email || !emailVerified) {
      throw new Error('500: Identity request data is incomplete');
    }

    var member = getUserById(memberId);
    if (!member || member.status !== 'ACTIVE' || !getAccessRole_(member.role)) {
      throw new Error('403: Target member is no longer active');
    }

    if (decision === 'APPROVE') {
      // 再次檢查 subject 唯一性，避免申請後到核准前被其他流程綁定。
      var identitySheet = SpreadsheetApp.openById(
        getRequiredConfig_('SYSTEM_SPREADSHEET_ID')
      ).getSheetByName('UserIdentities_身份表');
      if (!identitySheet) {
        throw new Error('500: UserIdentities sheet not found');
      }

      var identityRows = identitySheet.getDataRange().getValues();
      var identityHeaders = identityRows[0].map(function(v) { return String(v || '').trim(); });
      var iiId = findColumn_(identityHeaders, ['Identity_ID']);
      var iiMember = findColumn_(identityHeaders, ['Member_ID']);
      var iiProvider = findColumn_(identityHeaders, ['Provider']);
      var iiSubject = findColumn_(identityHeaders, ['Provider_Subject']);
      var iiStatus = findColumn_(identityHeaders, ['Status']);
      var iiNote = findColumn_(identityHeaders, ['Note']);

      if ([iiId, iiMember, iiProvider, iiSubject, iiStatus].some(function(i) { return i < 0; })) {
        throw new Error('500: Identity table columns are incomplete');
      }

      var placeholderRow = -1;
      var partialApprovalRow = -1;
      var subjectMatchCount = 0;
      var activeSubjectMatchCount = 0;
      var identityAlreadyWritten = false;

      for (var ir = 1; ir < identityRows.length; ir++) {
        var existingSubject = String(identityRows[ir][iiSubject] || '').trim();
        var existingMember = String(identityRows[ir][iiMember] || '').trim();
        var existingProvider = String(identityRows[ir][iiProvider] || '').trim().toUpperCase();
        var existingStatus = String(identityRows[ir][iiStatus] || '').trim().toUpperCase();

        if (existingProvider === 'GOOGLE' && existingSubject === subject) {
          // 同一 Google sub 在正式身份表只能有一筆，無論狀態為何都拒絕重複資料。
          subjectMatchCount++;
          if (subjectMatchCount > 1) {
            throw new Error('500: Duplicate Google subject rows detected');
          }

          // 同一 Member 的相同 Google sub 若已部分寫入，可在重試時完成 ACTIVE 狀態。
          if (existingMember === memberId && existingProvider === 'GOOGLE' &&
              existingStatus === 'ACTIVE') {
            activeSubjectMatchCount++;
            identityAlreadyWritten = true;
            continue;
          }
          if (existingMember === memberId && existingProvider === 'GOOGLE' &&
              existingStatus === 'PENDING') {
            if (partialApprovalRow >= 0) {
              throw new Error('500: Duplicate partial identity approval rows detected');
            }
            partialApprovalRow = ir + 1;
            continue;
          }
          throw new Error('409: Google identity is already registered');
        }

        // 僅更新此 Member_ID 的未綁定 placeholder，不碰其他成員或 ACTIVE identity。
        if (existingMember === memberId &&
            (existingProvider === '待決定' || existingSubject === '待綁定') &&
            existingStatus === 'PENDING') {
          if (placeholderRow >= 0) {
            throw new Error('500: Multiple pending identity placeholders for member');
          }
          placeholderRow = ir + 1;
        }
      }

      if (activeSubjectMatchCount > 1) {
        throw new Error('500: Duplicate active Google identity rows detected');
      }

      if (!identityAlreadyWritten && partialApprovalRow >= 0) {
        // 上次可能已寫入 Provider 與 Subject，僅 Status 尚未成功，這次補齊即可。
        identitySheet.getRange(partialApprovalRow, iiStatus + 1).setValue('ACTIVE');
        if (iiNote >= 0) {
          identitySheet.getRange(partialApprovalRow, iiNote + 1).setValue(
            'Approved via onboarding request ' + requestId +
            ' by ' + principal.userId + ' at ' + new Date().toISOString()
          );
        }
      } else if (!identityAlreadyWritten && placeholderRow >= 0) {
        // 使用單列 read-modify-write，降低多次 setValue 造成的部分成功風險。
        var placeholderValues = identitySheet.getRange(
          placeholderRow, 1, 1, identitySheet.getLastColumn()
        ).getValues()[0];
        placeholderValues[iiProvider] = 'GOOGLE';
        placeholderValues[iiSubject] = subject;
        placeholderValues[iiStatus] = 'ACTIVE';
        if (iiNote >= 0) {
          placeholderValues[iiNote] = 'Approved via onboarding request ' + requestId +
            ' by ' + principal.userId + ' at ' + new Date().toISOString();
        }
        identitySheet.getRange(
          placeholderRow, 1, 1, placeholderValues.length
        ).setValues([placeholderValues]);
      } else if (!identityAlreadyWritten) {
        var newIdentityRow = new Array(identitySheet.getLastColumn()).fill('');
        newIdentityRow[iiId] = 'ID-' + Utilities.getUuid();
        newIdentityRow[iiMember] = memberId;
        newIdentityRow[iiProvider] = 'GOOGLE';
        newIdentityRow[iiSubject] = subject;
        newIdentityRow[iiStatus] = 'ACTIVE';
        if (iiNote >= 0) {
          newIdentityRow[iiNote] = 'Approved via onboarding request ' + requestId +
            ' by ' + principal.userId + ' at ' + new Date().toISOString();
        }
        identitySheet.appendRow(newIdentityRow);
      }
    } else if (decision === 'REJECT') {
      // 若前一次核准已部分寫入正式身份，禁止改判拒絕造成 ACTIVE identity 與 REJECTED request 不一致。
      var rejectIdentitySheet = SpreadsheetApp.openById(
        getRequiredConfig_('SYSTEM_SPREADSHEET_ID')
      ).getSheetByName('UserIdentities_身份表');
      if (!rejectIdentitySheet) {
        throw new Error('500: UserIdentities sheet not found');
      }

      var rejectRows = rejectIdentitySheet.getDataRange().getValues();
      var rejectHeaders = rejectRows[0].map(function(v) { return String(v || '').trim(); });
      var rejectMemberColumn = findColumn_(rejectHeaders, ['Member_ID']);
      var rejectProviderColumn = findColumn_(rejectHeaders, ['Provider']);
      var rejectSubjectColumn = findColumn_(rejectHeaders, ['Provider_Subject']);
      var rejectStatusColumn = findColumn_(rejectHeaders, ['Status']);

      if ([rejectMemberColumn, rejectProviderColumn, rejectSubjectColumn, rejectStatusColumn]
          .some(function(i) { return i < 0; })) {
        throw new Error('500: Identity table columns are incomplete');
      }

      for (var rr = 1; rr < rejectRows.length; rr++) {
        var rejectMember = String(rejectRows[rr][rejectMemberColumn] || '').trim();
        var rejectProvider = String(rejectRows[rr][rejectProviderColumn] || '')
          .trim().toUpperCase();
        var rejectSubject = String(rejectRows[rr][rejectSubjectColumn] || '').trim();
        var rejectStatus = String(rejectRows[rr][rejectStatusColumn] || '')
          .trim().toUpperCase();

        if (rejectMember === memberId && rejectProvider === 'GOOGLE' &&
            rejectSubject === subject &&
            (rejectStatus === 'ACTIVE' || rejectStatus === 'PENDING')) {
          throw new Error(
            '409: Identity has already been written; retry APPROVE to complete the request'
          );
        }
      }
    }

    // 先寫稽核，再將申請標記完成。若身份寫入後稽核或狀態更新失敗，
    // 相同核准可安全重試，前面的 subject uniqueness check 會辨識已完成的同人綁定。
    appendIdentityOnboardingAudit_(
      principal.userId,
      memberId,
      'IDENTITY_ONBOARDING_' + decision,
      'SUCCESS',
      'Request_ID=' + requestId + '; verifiedEmail=' + email + '; note=' + reviewNote
    );

    request[columns.Status] = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    request[columns.Reviewed_By] = principal.userId;
    request[columns.Reviewed_At] = new Date();
    request[columns.Review_Note] = reviewNote;
    onboardingSheet.getRange(targetRow, 1, 1, request.length).setValues([request]);
    SpreadsheetApp.flush();

    return {
      requestId: requestId,
      memberId: memberId,
      decision: decision,
      status: decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED'
    };
  } finally {
    lock.releaseLock();
  }
}


// ============================================================
// 07. API 入口
// ============================================================

/**
 * Apps Script Web App POST 入口。
 *
 * 前端應將 JSON 字串放在 request body，
 * Content-Type 使用 text/plain;charset=utf-8，
 * 避免 application/json 造成額外的 CORS preflight。
 *
 * 注意：
 * 1. text/plain 只能降低 preflight 機率，不能保證跨網域回應可讀。
 * 2. ContentService 無法自訂 Access-Control-Allow-Origin。
 * 3. 必須以實際部署網址在瀏覽器驗證 redirect/CORS 行為。
 *
 * @param {Object} e Apps Script event object
 * @return {TextOutput} JSON response
 */
function doPost(e) {
  // 只為 auth_test 建立診斷識別碼，避免影響其他 API 行為。
  var authDiagnostic = null;

  try {
    var rawBody = e && e.postData && e.postData.contents
      ? String(e.postData.contents)
      : '';

    if (!rawBody) {
      throw new Error('400: Request body is empty');
    }

    // 限制請求本文大小，避免不必要的大型輸入。
    if (rawBody.length > 20000) {
      throw new Error('400: Request body is too large');
    }

    var body;

    try {
      body = JSON.parse(rawBody);
    } catch (err) {
      throw new Error('400: Request body must be valid JSON');
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('400: Request body must be a JSON object');
    }

    var action = String(body.action || '').trim();

    // 診斷識別碼只用來對照 Apps Script 執行記錄，不包含任何使用者資料。
    if (action === 'auth_test') {
      authDiagnostic = {
        id: Utilities.getUuid(),
        stage: 'request_dispatch',
        logged: false
      };
    }

    // 先確認 action 白名單，再進行昂貴的 Token 驗證。
    var allowedActions = [
      'auth_test', 'bind_google_identity',
      'create_ai_binding_code',
      'list_ai_connections', 'revoke_ai_connection', 'rotate_ai_connection',
      'list_bindable_members', 'create_member_binding_code',
      'submit_member_identity_request', 'list_pending_identity_requests',
      'review_identity_request'
    ];
    if (allowedActions.indexOf(action) < 0) {
      throw new Error('400: Unknown or unsupported action');
    }

    // 首次身份綁定使用獨立流程，因為此時使用者尚未完成 authenticate()。
    // 綁定目標由後端一次性憑證決定，前端不得指定 Member_ID 或 Role。
    if (action === 'bind_google_identity') {
      var bindingResult = bindM001GoogleIdentity_(
        body.idToken,
        String(body.bindingCode || '').trim()
      );
      return jsonOutput_({ ok: true, binding: bindingResult });
    }

    // 新成員尚未有正式 Member Identity，因此先以 Google ID Token + 一次性邀請碼申請。
    if (action === 'submit_member_identity_request') {
      var identityRequest = submitMemberIdentityRequest_(body);
      return jsonOutput_({ ok: true, request: identityRequest });
    }

    // 其他管理動作必須以已綁定 Google 身份驗證。
    var principal = authenticate(body, authDiagnostic);

    if (action === 'auth_test') {
      return jsonOutput_({
        ok: true,
        principal: getPublicPrincipal_(principal)
      });
    }

    if (action === 'list_bindable_members') {
      return jsonOutput_({ ok: true, result: listBindableMembers_(principal) });
    }

    if (action === 'create_member_binding_code') {
      return jsonOutput_({
        ok: true,
        invitation: createMemberBindingCode_(principal, body)
      });
    }

    if (action === 'list_pending_identity_requests') {
      return jsonOutput_({ ok: true, result: listPendingIdentityRequests_(principal) });
    }

    if (action === 'review_identity_request') {
      return jsonOutput_({
        ok: true,
        review: reviewIdentityRequest_(principal, body)
      });
    }

    if (action === 'create_ai_binding_code') {
      var createdCode = createAiBindingCode_(principal, body);
      return jsonOutput_({ ok: true, binding: createdCode });
    }

    if (action === 'list_ai_connections') {
      return jsonOutput_({ ok: true, result: listAiConnections_(principal) });
    }

    if (action === 'revoke_ai_connection') {
      var revoked = revokeAiConnection_(principal, body.connectionId);
      return jsonOutput_({ ok: true, connection: revoked });
    }

    if (action === 'rotate_ai_connection') {
      var rotated = rotateAiConnection_(
        principal,
        body.connectionId,
        String(body.newConnectionToken || '').trim()
      );
      return jsonOutput_({ ok: true, connection: rotated });
    }

    // 理論上不會抵達此處，保留 fail-closed 防線。
    throw new Error('400: Unsupported action');

  } catch (err) {
    // 若錯誤發生於驗證步驟之外，也留下同一組診斷識別碼。
    if (authDiagnostic && !authDiagnostic.logged) {
      authDiagnostic.stage = authDiagnostic.stage || 'request_dispatch';
      logAuthDiagnostic_(authDiagnostic, err);
    }

    var code = getApplicationErrorCode_(err);
    var safeMessage = getSafeErrorMessage_(err);
    var response = {
      ok: false,
      code: code,
      error: safeMessage
    };

    // 僅回傳診斷 ID、階段及固定錯誤代碼，不暴露 Token 或設定值。
    if (authDiagnostic) {
      response.diagnosticId = authDiagnostic.id;
      response.diagnosticStage = authDiagnostic.stage;
      if (authDiagnostic.errorCode) {
        response.diagnosticErrorCode = authDiagnostic.errorCode;
      }
    }

    return jsonOutput_(response);
  }
}

/**
 * Apps Script Web App GET 入口。
 * 僅保留一個 doGet，避免重複宣告互相覆蓋。
 *
 * @param {Object} e Apps Script event object
 * @return {HtmlOutput|TextOutput}
 */
function doGet(e) {
  // Staging 僅提供 JSON health response；登入與測試入口統一使用 GitHub Pages。

  return jsonOutput_({
    ok: true,
    service: 'AI Secretary Backend PoC B',
    version: 'v4.4.2-staging',
    actions: [
      'auth_test', 'bind_google_identity',
      'create_ai_binding_code',
      'list_ai_connections', 'revoke_ai_connection', 'rotate_ai_connection',
      'list_bindable_members', 'create_member_binding_code',
      'submit_member_identity_request', 'list_pending_identity_requests',
      'review_identity_request'
    ],
    note: 'POST JSON body. AI CRM routes remain disabled; gateway must be configured before redemption.'
  });
}


// ============================================================
// 08. Apps Script 測試頁
// ============================================================

/**
 * 測試頁僅供 PoC 使用。
 * ID Token 只存在頁面記憶體，不寫入 localStorage。
 * 不顯示完整 Token，也不將 Token 寫入 console。
 *
 * 使用 text/plain 傳送 JSON，降低 CORS preflight 機率。
 * 實際 response CORS 仍須部署後以瀏覽器驗證。
 */
const TEST_PAGE_HTML = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>AI Secretary Backend Test</title>
  <script src="https://accounts.google.com/gsi/client" async defer></script>
  <style>
    body {
      max-width: 760px;
      margin: 40px auto;
      padding: 0 18px;
      font-family: Arial, "Noto Sans TC", sans-serif;
      line-height: 1.6;
      color: #26332d;
      background: #f7f8f5;
    }
    button {
      margin: 8px 8px 8px 0;
      padding: 10px 14px;
      border: 1px solid #87958a;
      border-radius: 8px;
      background: #fff;
      cursor: pointer;
    }
    button:disabled {
      opacity: .45;
      cursor: not-allowed;
    }
    pre {
      padding: 14px;
      overflow-wrap: anywhere;
      white-space: pre-wrap;
      border-radius: 8px;
      background: #eef1ec;
    }
    .muted { color: #68756c; font-size: 13px; }
  </style>
</head>
<body>
  <h1>AI Secretary Backend PoC B</h1>
  <p class="muted">測試頁只用於驗證 PoC。請勿在共用或公開電腦測試。</p>

  <div id="g_id_onload"
       data-client_id="997347364990-casj81nmebojmpo2fvhfgdqsn1dpah38.apps.googleusercontent.com"
       data-callback="onSignIn">
  </div>
  <div class="g_id_signin" data-type="standard"></div>

  <p>頁面 Origin：<span id="origin"></span></p>
  <p>登入 Email：<span id="email">尚未登入</span></p>

  <p>
    <label for="bindingCode">管理員一次性綁定碼：</label>
    <input id="bindingCode" type="password" autocomplete="off" spellcheck="false">
    <button id="btnBind" type="button" disabled>綁定 M001 Google 身份</button>
  </p>
  <button id="btnAuth" type="button" disabled>測試 auth_test</button>
  <button id="btnList" type="button" disabled>測試讀取 M002 CRM</button>
  <button id="btnLogout" type="button" disabled>清除本頁登入狀態</button>

  <pre id="out">等待 Google 登入…</pre>

  <script>
    // Token 僅保存在此頁面的 JavaScript 記憶體。
    var idToken = '';
    var apiUrl = '__API_URL__';

    document.getElementById('origin').textContent = window.location.origin;

    /**
     * Google Identity Services 登入回呼。
     * 僅解析顯示必要欄位，不以解碼結果作為後端驗證依據。
     */
    function onSignIn(response) {
      idToken = response && response.credential ? response.credential : '';

      if (!idToken) {
        document.getElementById('out').textContent = 'Google 未回傳 ID Token。';
        return;
      }

      // JWT payload 僅供測試頁顯示，真正驗證由後端執行。
      var payloadPart = idToken.split('.')[1];
      var normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');

      while (normalized.length % 4) {
        normalized += '=';
      }

      var payload = JSON.parse(atob(normalized));

      document.getElementById('email').textContent = payload.email || '';

      document.getElementById('btnBind').disabled = false;
      document.getElementById('btnAuth').disabled = false;
      document.getElementById('btnList').disabled = false;
      document.getElementById('btnLogout').disabled = false;
      document.getElementById('out').textContent =
        '已取得 Google credential。請執行後端 auth_test。';
    }

    /**
     * 呼叫 Apps Script API。
     * 使用 text/plain，避免 application/json 預檢請求。
     * 這不保證 Apps Script redirect 後的 CORS 一定成功。
     */
    function callApi(payload) {
      if (!idToken) {
        document.getElementById('out').textContent = '請先登入 Google 帳號。';
        return;
      }

      payload.idToken = idToken;
      document.getElementById('out').textContent = 'API 請求中…';

      fetch(apiUrl, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8'
        },
        body: JSON.stringify(payload)
      })
      .then(function(response) {
        return response.text();
      })
      .then(function(text) {
        document.getElementById('out').textContent = text;
      })
      .catch(function(error) {
        document.getElementById('out').textContent =
          '瀏覽器無法讀取 API 回應。可能涉及 Apps Script redirect/CORS。\\n' +
          '請查看 DevTools Network 與 Console。\\n' +
          '錯誤：' + String(error);
      });
    }

    // 以一次性綁定碼啟動 M001 首次 Google 身份綁定。
    document.getElementById('btnBind').addEventListener('click', function() {
      var code = document.getElementById('bindingCode').value.trim();
      if (!code) {
        document.getElementById('out').textContent = '請先輸入管理員一次性綁定碼。';
        return;
      }
      callApi({ action: 'bind_google_identity', bindingCode: code });
    });

    document.getElementById('btnAuth').addEventListener('click', function() {
      callApi({ action: 'auth_test' });
    });

    document.getElementById('btnList').addEventListener('click', function() {
      callApi({
        action: 'listPeople',
        ownerId: 'M002',
        limit: 50,
        offset: 0
      });
    });

    document.getElementById('btnLogout').addEventListener('click', function() {
      // 清除頁面記憶體中的 Token 與顯示資訊。
      idToken = '';
      document.getElementById('email').textContent = '尚未登入';
      document.getElementById('out').textContent = '本頁登入狀態已清除。';

      document.getElementById('btnBind').disabled = true;
      document.getElementById('btnAuth').disabled = true;
      document.getElementById('btnList').disabled = true;
      document.getElementById('btnLogout').disabled = true;
    });
  </script>
</body>
</html>`;


/**
 * v4.4 Staging 專用設定初始化。
 *
 * 安全原則：
 * - 只設定 OAuth Client ID。
 * - 絕不自動指向正式系統管理中心 Spreadsheet。
 * - SYSTEM_SPREADSHEET_ID 必須由管理員手動設定為「Staging 試算表副本」。
 * - 不建立或設定 Gateway shared secret。
 * - 本函式不會啟用任何 CRM 或 Gateway 功能。
 *
 * @return {string} 設定結果
 */
function setupStagingProperties_() {
  var properties = PropertiesService.getScriptProperties();

  properties.setProperty(
    'GOOGLE_OAUTH_CLIENT_ID',
    '997347364990-casj81nmebojmpo2fvhfgdqsn1dpah38.apps.googleusercontent.com'
  );

  var stagingSpreadsheetId = String(
    properties.getProperty('SYSTEM_SPREADSHEET_ID') || ''
  ).trim();

  if (!stagingSpreadsheetId) {
    return '已設定 GOOGLE_OAUTH_CLIENT_ID。請先建立系統管理中心試算表副本，再手動設定 SYSTEM_SPREADSHEET_ID；尚未連接任何試算表。';
  }

  return '已設定 GOOGLE_OAUTH_CLIENT_ID。SYSTEM_SPREADSHEET_ID 已存在，請確認其指向 Staging 試算表副本。';
}


// ============================================================
// 09. 純邏輯權限測試
// ============================================================

/**
 * 執行不連接試算表的權限規則測試。
 * 在 Apps Script 編輯器手動執行 testAccessRules_()。
 *
 * 此測試只驗證角色判斷邏輯，不代表真實 Sheets/API 已通過測試。
 *
 * @return {Object} 測試結果
 */
function testAccessRules_() {
  var admin = {
    userId: 'M001',
    accessRole: 'ADMIN',
    status: 'ACTIVE',
    teamId: 'T001'
  };

  var memberM002 = {
    userId: 'M002',
    accessRole: 'MEMBER',
    status: 'ACTIVE',
    teamId: 'T001'
  };

  var managerT001 = {
    userId: 'M010',
    accessRole: 'MANAGER',
    status: 'ACTIVE',
    teamId: 'T001'
  };

  var ownerM002 = {
    userId: 'M002',
    status: 'ACTIVE',
    teamId: 'T001',
    uplineId: 'M001'
  };

  var ownerM003 = {
    userId: 'M003',
    status: 'ACTIVE',
    teamId: 'T001',
    uplineId: 'M001'
  };

  var ownerOtherTeam = {
    userId: 'M020',
    status: 'ACTIVE',
    teamId: 'T002',
    uplineId: 'M010'
  };

  var disabledOwner = {
    userId: 'M030',
    status: 'DISABLED',
    teamId: 'T001'
  };

  var cases = [
    {
      name: 'ADMIN 可讀取同公司 ACTIVE 成員',
      actual: canReadOwnerRecord_(admin, ownerM002),
      expected: true
    },
    {
      name: 'ADMIN 不可讀取 DISABLED 成員',
      actual: canReadOwnerRecord_(admin, disabledOwner),
      expected: false
    },
    {
      name: 'MEMBER 可讀取自己的 CRM',
      actual: canReadOwnerRecord_(memberM002, ownerM002),
      expected: true
    },
    {
      name: 'MEMBER 不可讀取其他成員 CRM',
      actual: canReadOwnerRecord_(memberM002, ownerM003),
      expected: false
    },
    {
      name: 'MANAGER 可讀取相同 Team_ID',
      actual: canReadOwnerRecord_(managerT001, ownerM002),
      expected: true
    },
    {
      name: 'MANAGER 不可讀取其他 Team_ID',
      actual: canReadOwnerRecord_(managerT001, ownerOtherTeam),
      expected: false
    },
    {
      name: 'Upline_ID 不會單獨授予讀取權限',
      actual: canReadOwnerRecord_(memberM002, ownerM003),
      expected: false
    },
    {
      name: 'MANAGER Team_ID 空白時拒絕',
      actual: canReadOwnerRecord_({
        userId: 'M010',
        accessRole: 'MANAGER',
        status: 'ACTIVE',
        teamId: ''
      }, ownerM002),
      expected: false
    }
  ];

  var failed = [];

  cases.forEach(function(testCase) {
    var passed = testCase.actual === testCase.expected;

    Logger.log(
      (passed ? 'PASS: ' : 'FAIL: ') +
      testCase.name +
      ' | actual=' + testCase.actual +
      ' | expected=' + testCase.expected
    );

    if (!passed) {
      failed.push(testCase.name);
    }
  });

  var result = {
    total: cases.length,
    passed: cases.length - failed.length,
    failed: failed.length,
    failures: failed
  };

  Logger.log(JSON.stringify(result));

  if (failed.length > 0) {
    throw new Error('權限測試失敗：' + failed.join('；'));
  }

  return result;
}

/**
 * 純邏輯測試：確認權限表規則只能收窄角色上限。
 * 不連接 Google Sheets，也不讀取任何 CRM 個資。
 *
 * @return {Object} 測試結果
 */
function testPermissionRuleLogic_() {
  var rules = [
    { userId: 'M001', role: 'ADMIN', teamId: 'T001', resource: 'PEOPLE', scope: 'ALL', action: 'READ/CREATE/UPDATE', allow: true, status: 'ACTIVE' },
    { userId: 'M002', role: 'PARTNER', teamId: 'T001', resource: 'PEOPLE', scope: 'OWN', action: 'READ/CREATE/UPDATE', allow: true, status: 'ACTIVE' },
    { userId: 'TEMPLATE-MANAGER', role: 'MANAGER', teamId: 'T001', resource: 'PEOPLE', scope: 'TEAM', action: 'READ', allow: true, status: 'ACTIVE' }
  ];
  var admin = { userId: 'M001', role: 'ADMIN', accessRole: 'ADMIN', status: 'ACTIVE', teamId: 'T001' };
  var member = { userId: 'M002', role: 'PARTNER', accessRole: 'MEMBER', status: 'ACTIVE', teamId: 'T001' };
  var manager = { userId: 'M010', role: 'MANAGER', accessRole: 'MANAGER', status: 'ACTIVE', teamId: 'T001' };
  var own = { userId: 'M002', status: 'ACTIVE', teamId: 'T001', uplineId: 'M001' };
  var teammate = { userId: 'M003', status: 'ACTIVE', teamId: 'T001', uplineId: 'M001' };
  var otherTeam = { userId: 'M020', status: 'ACTIVE', teamId: 'T002' };

  var cases = [
    { name: 'ADMIN 依 ALL 規則讀取同公司成員', actual: hasPermissionGrant_(rules, admin, own, 'People', 'READ'), expected: true },
    { name: 'MEMBER 依 OWN 規則讀取本人', actual: hasPermissionGrant_(rules, member, own, 'People', 'READ'), expected: true },
    { name: 'MEMBER 的 OWN 規則不允許讀取他人', actual: hasPermissionGrant_(rules, member, teammate, 'People', 'READ'), expected: false },
    { name: 'MANAGER 範本只允許同團隊 READ', actual: hasPermissionGrant_(rules, manager, own, 'People', 'READ'), expected: true },
    { name: 'MANAGER 範本不允許跨團隊', actual: hasPermissionGrant_(rules, manager, otherTeam, 'People', 'READ'), expected: false },
    { name: 'MANAGER 範本不允許 CREATE', actual: hasPermissionGrant_(rules, manager, own, 'People', 'CREATE'), expected: false },
    { name: '沒有匹配規則時預設拒絕', actual: hasPermissionGrant_([], admin, own, 'People', 'READ'), expected: false },
    { name: '適用的 DENY 規則優先', actual: hasPermissionGrant_(rules.concat([{ userId: 'M002', role: 'PARTNER', teamId: 'T001', resource: 'PEOPLE', scope: 'OWN', action: 'READ', allow: false, status: 'ACTIVE' }]), member, own, 'People', 'READ'), expected: false }
  ];

  var failed = [];
  cases.forEach(function(testCase) {
    var passed = testCase.actual === testCase.expected;
    Logger.log((passed ? 'PASS: ' : 'FAIL: ') + testCase.name);
    if (!passed) failed.push(testCase.name);
  });

  var result = { total: cases.length, passed: cases.length - failed.length, failed: failed.length, failures: failed };
  Logger.log('Permission logic result: ' + JSON.stringify(result));
  if (failed.length) throw new Error('Permission logic tests failed: ' + failed.join('; '));
  return result;
}

/**
 * 讀取目前正式權限表，使用合成 principal 執行無個資政策稽核。
 * 這只驗證政策規則與表格設定，不代表 Google 身份驗證或 API 端點已通過。
 *
 * @return {Object} 不含 CRM 名單的測試摘要
 */
function runPermissionPolicyAudit_() {
  var rules = getActivePermissionRows_();
  var m001 = { userId: 'M001', role: 'ADMIN', accessRole: 'ADMIN', status: 'ACTIVE', teamId: 'T001' };
  var m002 = { userId: 'M002', role: 'PARTNER', accessRole: 'MEMBER', status: 'ACTIVE', teamId: 'T001' };
  var manager = { userId: 'M010', role: 'MANAGER', accessRole: 'MANAGER', status: 'ACTIVE', teamId: 'T001' };
  var ownerM002 = getUserById('M002');
  var ownerM003 = getUserById('M003');
  var ownerOtherTeam = { userId: 'M020', status: 'ACTIVE', teamId: 'T002' };
  var disabledOwner = { userId: 'M099', status: 'DISABLED', teamId: 'T001' };

  var cases = [
    { name: 'M001 ADMIN 可讀取 M002', actual: canReadOwnerRecord_(m001, ownerM002) && hasPermissionGrant_(rules, m001, ownerM002, 'People', 'READ'), expected: true },
    { name: 'M002 MEMBER 可讀取本人', actual: canReadOwnerRecord_(m002, ownerM002) && hasPermissionGrant_(rules, m002, ownerM002, 'People', 'READ'), expected: true },
    { name: 'M002 MEMBER 不可讀取 M003', actual: canReadOwnerRecord_(m002, ownerM003) && hasPermissionGrant_(rules, m002, ownerM003, 'People', 'READ'), expected: false },
    { name: 'MANAGER 僅可讀取同團隊', actual: canReadOwnerRecord_(manager, ownerM002) && hasPermissionGrant_(rules, manager, ownerM002, 'People', 'READ'), expected: true },
    { name: 'MANAGER 不可跨團隊讀取', actual: canReadOwnerRecord_(manager, ownerOtherTeam) && hasPermissionGrant_(rules, manager, ownerOtherTeam, 'People', 'READ'), expected: false },
    { name: 'DISABLED 成員拒絕讀取', actual: canReadOwnerRecord_(m001, disabledOwner) && hasPermissionGrant_(rules, m001, disabledOwner, 'People', 'READ'), expected: false }
  ];

  var failed = [];
  cases.forEach(function(testCase) {
    var passed = testCase.actual === testCase.expected;
    Logger.log((passed ? 'PASS: ' : 'FAIL: ') + testCase.name);
    if (!passed) failed.push(testCase.name);
  });

  var result = { total: cases.length, passed: cases.length - failed.length, failed: failed.length, failures: failed, permissionRuleCount: rules.length };
  Logger.log('Live permission table audit: ' + JSON.stringify(result));
  if (failed.length) throw new Error('Permission table audit failed: ' + failed.join('; '));
  return result;
}

/**
 * Apps Script 編輯器公開執行入口。
 * 執行純邏輯權限測試，不存取 CRM 個資。
 *
 * @return {Object} 測試摘要
 */
function runAccessRulesTest() {
  var roleResult = testAccessRules_();
  var permissionResult = testPermissionRuleLogic_();
  return {
    rolePolicy: roleResult,
    permissionPolicy: permissionResult
  };
}

/**
 * Apps Script 編輯器公開執行入口。
 * 使用目前 Permissions_權限表資料執行不回傳個資的政策稽核。
 *
 * @return {Object} 測試摘要
 */
function runPermissionPolicyAudit() {
  return runPermissionPolicyAudit_();
}


/**
 * 安全檢查 OAuth 設定是否能從目前 Script Properties 讀取。
 * 不輸出 Client ID、Token 或其他敏感資料。
 */
function testOAuthConfigAccess() {
  var result;
  try {
    var properties = PropertiesService.getScriptProperties();
    var clientId = String(properties.getProperty('GOOGLE_OAUTH_CLIENT_ID') || '').trim();
    var spreadsheetId = String(properties.getProperty('SYSTEM_SPREADSHEET_ID') || '').trim();
    result = {
      ok: true,
      oauthClientIdExists: Boolean(clientId),
      spreadsheetIdExists: Boolean(spreadsheetId),
      oauthClientIdLength: clientId.length
    };
  } catch (err) {
    result = {
      ok: false,
      errorType: String(err && err.name ? err.name : 'UnknownError')
    };
  }
  // 只輸出安全摘要，不輸出設定值或憑證。
  console.log('OAUTH_CONFIG_ACCESS ' + JSON.stringify(result));
  return result;
}
