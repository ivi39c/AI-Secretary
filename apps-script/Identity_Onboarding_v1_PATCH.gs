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
 * 注意：此檔案是 v4.3 的候選增量模組，必須依文件整合 doPost routing，
 * 完成測試後才能部署。單獨加入 Apps Script 不會自動啟用 API。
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
