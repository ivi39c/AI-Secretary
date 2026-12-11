# AI Secretary AI Connection Identity v1.0

**Status:** Implementation specification  
**Depends on:** Backend v4.2 permission enforcement and AI Connector v1.0 contract  
**Current state:** Data tabs created with headers only. No credentials or connection rows exist. No connection endpoint is deployed.

## 1. Goal

Give each team member an independent, revocable AI connection for each provider while keeping the CRM member identity and authorization rules under AI Secretary control.

One connection maps to exactly one `Member_ID`. A provider/model cannot supply or override the member, role, team, or permission scope.

## 2. Identity chain

```text
Google ID Token (GitHub Pages control panel)
        |
        v
Member_ID (resolved by Apps Script)
        |
        v
Connection_ID (one provider connection)
        |
        v
SHA-256(Token) lookup (Apps Script)
        |
        v
Current member status + role + Team_ID + Permissions policy
        |
        v
Authorized CRM operation
```

- `Member_ID` is the organization identity.
- Google `sub` is the human login identity.
- `Connection_ID` is one AI provider connection.
- The raw connection token is a bearer credential and must be shown only once.
- Email is display/audit metadata, never the connection authorization key.

## 3. System tables created

The following three tabs were created in `AI Secretary System｜系統管理中心` on 2026-12-11. Each currently contains only its header row.

### `AI_Connections`

`Connection_ID, Member_ID, Provider, External_Account_ID, Token_Hash, Status, Scopes, Created_At, Last_Used_At, Expires_At, Revoked_At, Rotated_From_Connection_ID`

### `AI_Binding_Codes`

`Code_Hash, Member_ID, Provider, Expires_At, Used_At, Created_By, Status`

### `AI_Connection_Logs`

`Event_ID, Connection_ID, Member_ID, Provider, Event_Type, Request_ID, Result, Created_At`

No raw token, pairing code, Google ID Token, or secret may be stored in these sheets. `Token_Hash` and `Code_Hash` contain SHA-256 digests only.

The later R1/R2/R3 approval workflow may add `AI_Operations` and `AI_Approvals`. They are intentionally out of scope for this identity-only increment.

## 4. Connection setup lifecycle

1. A member signs in on the existing GitHub Pages control panel with their Google identity.
2. The member selects a provider and requests a one-time setup code.
3. The browser generates a high-entropy setup code with the Web Crypto API. The raw code stays in memory and is shown once; Apps Script stores only its SHA-256 hash, the authenticated Member_ID, provider, expiry, and status.
4. The member opens the trusted AI Secretary connection setup page and redeems the setup code. The setup service verifies a server-to-server shared secret, generates a high-entropy connection token with Web Crypto, and sends the token to Apps Script for hashing and registration.
5. Apps Script consumes the setup code exactly once under a ScriptLock, creates a Connection_ID, stores the token hash and metadata, and returns a success result. It never returns or logs the raw token.
6. The setup service shows the raw connection token once. The member copies it into the AI provider's secure API-key/credential field.
7. The provider sends the token as an Authorization Bearer credential to the HTTPS gateway. The gateway forwards it to Apps Script in a POST JSON body field named `connectionToken`, never in a URL.
8. Apps Script hashes the presented token, finds exactly one ACTIVE connection, resolves its Member_ID, reloads the member's current role/status/team, and enforces the v4.2 permission policy.

The exact provider setup UX depends on each provider's supported credential mechanism. Do not claim that every consumer AI app supports the same connector protocol.

## 5. Credential and security rules

- Generate setup codes and connection tokens with browser/server Web Crypto `crypto.getRandomValues()`; do not use `Math.random()`, timestamps, sequential IDs, or spreadsheet row numbers as secrets.
- Use at least 32 random bytes for each connection token. Encode as base64url and add a non-secret version prefix such as `koto_ai_v1_`.
- Hash tokens and setup codes with SHA-256 before storage. Compare hashes without logging either input.
- Setup codes expire after 10 minutes and can be redeemed once.
- Connection tokens have a fixed 90-day lifetime by default. Members can revoke a connection at any time and rotate it before expiry. Any future change to the default lifetime requires an explicit policy revision.
- A connection is valid only when exactly one matching hash exists, the connection is ACTIVE and unexpired, and its member is ACTIVE.
- Use ScriptLock around setup-code consumption, token registration, revoke, and rotate to prevent concurrent replay.
- Never put secrets in query strings, GitHub source, browser localStorage/sessionStorage, analytics, console output, execution logs, or normal sheet cells.
- The gateway shared secret is stored only in gateway environment secrets and Apps Script Script Properties. It is never sent to the browser or AI provider.
- The gateway is transport only. Apps Script remains the final identity and permission authority.
- Return connection metadata without Token_Hash or Code_Hash. The raw token is returned only once to the trusted setup page.

## 6. Provider and scope model

Provider values are backend allowlisted identifiers, for example:

- `GPT_ACTIONS`
- `MUSE_CUSTOM_CONNECTOR`
- `CLAUDE_CONNECTOR`
- `MCP_GENERIC`

The initial scope vocabulary is descriptive and read-only:

- `crm.people.read.own`
- `crm.people.read.team`

A scope string never grants access by itself. Each request must still pass current role ceilings, Team_ID rules, and `Permissions_權限表`. The client cannot request a wider scope or supply a Member_ID.

## 7. Planned backend actions

### Google-authenticated control-panel actions

- `create_ai_binding_code`: requires a valid Google ID Token and provider; binds the code to the authenticated member.
- `list_ai_connections`: returns the caller's connection metadata only.
- `revoke_ai_connection`: revokes a connection owned by the caller. Revoking another member's connection is an R3 administrator operation.
- `rotate_ai_connection`: issues a replacement credential and revokes the old one with a safe, atomic lifecycle.

### Gateway-only action

- `redeem_ai_binding_code`: requires a server-to-server gateway secret, a valid unexpired unused code, and a high-entropy token generated by the gateway. It consumes the code once and stores only the token hash.

### AI request authentication

- `authenticateConnection_`: accepts only `connectionToken`, hashes it, resolves one active connection and member, and then passes the resolved principal into existing permission checks.
- No AI-facing action accepts `Member_ID`, `role`, `teamId`, or `riskLevel` as authority.

## 8. Implementation boundaries

This increment does not yet enable CRM reads from AI tools. The following remain separate tasks:

1. Select and deploy the HTTPS gateway. Cloudflare Workers is a candidate, subject to current free-tier limits and a security review.
2. Implement the Apps Script connection lifecycle and non-PII tests.
3. Add a GitHub Pages connection-management panel.
4. Implement gateway transport and the provider-specific credential setup instructions.
5. Add AI-facing read-only routes only after connection identity, revoke, expiry, and isolation tests pass.
6. Add write/approval workflows only after read-only isolation is verified.

Do not turn on the existing frontend `apiEnabled` flag as part of this increment.

## 9. Acceptance tests

- A valid M001 Google identity can create a setup code only for M001.
- A setup code cannot be redeemed twice.
- An expired, malformed, unknown, or wrong-provider setup code is rejected.
- The same setup code cannot be raced into two connections.
- A token hash maps to exactly one Connection_ID and one Member_ID.
- Unknown, duplicated, expired, or revoked token hashes fail closed.
- Revoking one connection does not revoke another connection owned by the same member.
- Rotating a connection invalidates the old token and preserves an auditable link to the replacement.
- A client-supplied Member_ID, role, Team_ID, scope, or risk level never changes the resolved identity or permission decision.
- Logs and responses never contain raw tokens, setup codes, or token hashes.
- No test returns CRM rows or personal contact data.

## 10. Current delivery status

- [x] AI Connector v1.0 provider-neutral contract merged in GitHub PR #4.
- [x] `AI_Connections` sheet created with header row.
- [x] `AI_Binding_Codes` sheet created with header row.
- [x] `AI_Connection_Logs` sheet created with header row.
- [ ] Apps Script connection actions implemented.
- [ ] Gateway secret and HTTPS gateway configured.
- [ ] GitHub Pages connection management UI implemented.
- [ ] Token lifecycle and isolation acceptance tests passed.

**Important:** Creating the tabs establishes the data structure only. It does not create, authorize, or activate any AI connection.
