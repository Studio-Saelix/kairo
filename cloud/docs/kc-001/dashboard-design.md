# KC-A8: Kairo Cloud console, discovery and design

Status: design only, 2026-12-01. Nothing here is built. Decision record: [ADR-0011](./adr/0011-cloud-dashboard.md).

Paths are relative to `cloud/apps/kairo-cloud/` unless they start with `cloud/` or `src/main/`. Migration line numbers are per file.

## Headline

- The cloud owns identity, machines, GitHub bindings, the delivery queue, artifacts and the audit log. A console can **show** all of it and **act** on the parts the cloud is the source of truth for.
- The cloud only sees a copy of each host's bots and event rules, refreshed by every hello. Automations, schedules, chats, agents, runs and permission modes never reach it, so "manage bots and agents" cannot be built without a new cloud→host command channel (option C).
- **Owner decision (2026-12-01): the recommended scope.** A read-only console on the identity origin, signed in through the existing authorize page and TOTP, with a revocable server-side browser session, plus exactly two cloud-side actions (delete an artifact, revoke a machine), both audited and behind a fresh TOTP. Option C stays out of scope.

## 1. What the cloud owns

| Domain | Table, key columns | Source |
| --- | --- | --- |
| Accounts | `accounts`: `email` (citext), `display_name`, `password_hash`, `totp_secret` (encrypted), `disabled_at`, `last_login_at`, `totp_last_step`. No role column. | `migrations/0001_init.sql:9-20`, `0005_identity_hardening.sql:5` |
| Desktop sessions | `session_families` (`revoked_at`, `revoked_reason`), `refresh_tokens`, `sessions` (`access_jti`, `user_agent`, `ip`, `family_id`) | `0002_identity_families.sql:5-32`, `0001_init.sql:23-37` |
| Machines | `machines`: `machine_id`, `name`, `platform`, `last_seen_at`, `revoked_at` | `0001_init.sql:62-73` |
| Host keys | `host_keys`: Ed25519 `public_key`, `last_used_at`, `revoked_at` (TOFU per machine) | `0003_host_keys.sql:6-19` |
| Hello snapshot | `connector_hosts`: `hello_rev`, `hello_received_at`, `hello` jsonb, `last_poll_at`, `events_seq` | `0001_init.sql:76-86`, `0004_connector_queue.sql:5` |
| Bots and rules (copies) | `host_bots.record` jsonb; `host_triggers`: `automation_id`, `source`, `event`, `rule` | `0001_init.sql:89-112` |
| Delivery queue | `deliveries`: `conversation_key`, `seq`, `kind`, `payload`, `state` (`queued/received/done/expired`), `lease_until`, `expires_at`, `result`, `settled_at` | `0001_init.sql:115-148` |
| Webhook dedupe | `webhook_deliveries`: `content_key`, `delivery_id`, `account_id` (NULL for unknown installation), `outcome`; pruned after 30 days | `0001_init.sql:153-165`, `src/maintenance/retention.ts:50` |
| GitHub | `github_links` (`github_user_id`, `login`, `email`, `name`, `default_bot_id`), `github_installations` (`target_login`, `suspended_at`, `repositories`, `installation_updated_at`), `github_pending_links`, `github_app_settings` | `0001_init.sql:170-190`, `0007_github_links.sql:7-56`, `0008_release_hardening.sql:7` |
| Artifacts | `artifacts`: `slug`, `title`, `original_file_name`, `byte_size`, `current_version`, `expires_at`, `deleted_at` (soft delete); blobs on a volume | `0010_artifacts.sql:7-28` |
| Audit | `audit_events`: `account_id`, `machine_id`, `kind`, `detail` jsonb; no foreign keys; 90-day prune by the owner role | `0001_init.sql:194-202`, `src/maintenance/retention.ts:64-67` |

The runtime role can only `INSERT` into `audit_events`; `SELECT` is revoked (`0008_release_hardening.sql:63-68`). A console cannot read the audit log without a new grant (see §7).

The process also holds state that lives in no table: per-reason webhook counters, in memory since start (`src/webhooks/github-webhook-service.ts:36-46`), and the readiness result with its reason and versions, which `/readyz` deliberately does not return (`src/server.ts:63-96`, `:165-171`).

## 2. What the cloud only sees

A hello carries `hostName`, `platform`, `runtime`, `orcaVersion`, `ownerName` (`cloud/packages/connector-contract/src/connector-wire-scalars.ts:10-18`). Each bot has `id`, `name`, `agent`, `members`, `paused`, `handle`, `sharedAppWorkspaces`, `sharedWith`, `botPurpose` and `agentCard` (`cloud/packages/connector-contract/src/hello-messages.ts:89-112`). Every hello that lists bots deletes and rewrites the host's bot rows (`src/connector/connector-service.ts:299-311`). A removed rule expires its queued deliveries (`:349-356`).

| Owner's wish | Possible from the cloud today? | Why |
| --- | --- | --- |
| See bots per host, paused flag, agent kind, who may ask | Yes, read-only | `host_bots.record` |
| See a bot's event rules (GitHub, Slack, Linear, webhook) | Yes, read-only | `host_triggers` |
| See schedule, Gmail or Calendar automations | **No** | They are matched on the host and never sent (`cloud/docs/kc-001/discovery/kc-a4-bot-automation.md:16,19`) |
| Pause or resume a bot | **No** | `paused` comes from the host; the next hello overwrites any cloud write (`connector-service.ts:299-311`) |
| Edit an automation or rule | **No** | The rule is a copy; its owner is the host's automation store |
| See agents, chats, runs, permission modes | **No** | No table or hello field carries them |
| Start or stop a run | **No** | No cloud→host verb exists; deliveries are event-driven, not commands |
| See whether an event reached its bot | Partly | `deliveries.state`, `result`, `settled_at`. The host's run outcome is not reported. |

## 3. What an operator needs on day one

Each row is an incident this deployment has had or a failure its runbook already names.

| Incident | Evidence today | Console shows | Console does (B) |
| --- | --- | --- | --- |
| Webhook signature mismatch | 401 `invalid_signature`, counted and logged per interval, not audited (`src/webhooks/github-webhook-service.ts:127-137,173-174`); runbook row `cloud/docs/deployment.md:417` | Counter snapshot per reason since process start, with start time | none (fix is the secret in `.env`) |
| Unknown installation | Counter plus `github_webhook_rejected` audit row with `account_id` NULL (`github-webhook-service.ts:108-120,217-221`; `github-webhook-store.ts:40`) | Recent rejections by reason and event | none |
| Suspended installation | `github_installations.suspended_at`, set by the signed lifecycle webhook (`github-webhook-store.ts:405-412`) | Installations with target, selection, suspended state | none (GitHub stays the source of truth) |
| Delivery backed up | `deliveries` open rows; `deliveries_open_created_idx` (`0004_connector_queue.sql:8-9`) | Per machine: open count, oldest `created_at`, `expired` in the last 24 h | Expire one open delivery (later) |
| Host offline | `connector_hosts.last_poll_at` (`src/connector/connector-queue.ts:247`), `machines.last_seen_at` (`src/identity/identity-store.ts:454-458`); a held poll lasts `pollTimeoutMs` 70 s (`cloud/packages/connector-contract/src/connector-limits.ts:11`) | Online when last poll < 2 × 70 s, else offline with age | Revoke the machine |
| Artifacts volume permissions | First upload failed `EACCES` as a 500 (commit `3a4858977c3`); fixed with `artifacts-init` (`compose.yaml:133-135`) | A write probe of the blob directory on the readiness card; total `byte_size` | Delete an artifact |
| Migration mismatch | `migrations_pending`, `database_ahead_of_build`, `schema_incomplete` (`src/server.ts:76-89`; `cloud/docs/deployment.md:408-412`) | Readiness reason, `current`, `expected`, missing tables | none (migrate is a shell step) |

## 4. Authentication

**What exists.** The authorize page checks password, TOTP and replay (`src/identity/identity-service.ts:372-508`), then sets `__Host-kairo_auth` (`:515-519`). That cookie is a stateless hash of account id and expiry (`:308-335`). It has no server row and cannot be revoked, and it only pre-fills the email (`:360-365`). **It must not authorize the console.** Redirects accept loopback only (`src/identity/authorize-request.ts:5,96-100`). Client ids come from config (`src/config.ts:307`).

**Design.** The console is a second OAuth client of the same identity service. It adds no new identity system.

| Step | Route | Behaviour |
| --- | --- | --- |
| Start | `GET /admin/sign-in` | Makes a PKCE verifier and state, stores them in `__Host-kairo_console_login` (HttpOnly, Secure, SameSite=Lax, 10 min), then 302s to `/v1/desktop/auth/authorize?client_id=kairo-console&redirect_uri=<PUBLIC_BASE_URL>/admin/callback…` |
| Sign in | `GET/POST /v1/desktop/auth/authorize` | Unchanged page, CSRF and TOTP. Allows **exactly** `<PUBLIC_BASE_URL>/admin/callback` for `kairo-console`, and loopback for `orca-desktop` only. |
| Callback | `GET /admin/callback` | Checks state against the login cookie, redeems the code through the same function as `POST /v1/desktop/auth/session` (`identity-service.ts:525`), opens a `session_families` row, inserts `console_sessions`, sets `__Host-kairo_console`, 303 to `/admin` |
| Use | `/admin/*` | Middleware: hash the cookie token, join to a live family and an enabled account, slide `last_used_at`, cap absolute age at 12 h. The token rotates on a schedule (`CONSOLE_TOKEN_ROTATE_AFTER_MS`, 10 min by default), not on every request: between rotations the same cookie is accepted and no `Set-Cookie` is sent, so a page may load several endpoints in parallel. A replaced hash stays accepted for 60 s and is stored with its deadline on the row; a replay after that is refused, and a second one revokes the session. |
| Sign out | `POST /admin/sign-out` | Revokes the family and clears the cookie |

New table: `console_sessions(token_hash bytea PK, family_id → session_families ON DELETE CASCADE, created_at, last_used_at, expires_at, user_agent, token_issued_at, previous_token_hash, previous_token_valid_until, previous_replay_count)`. Disabling an account already revokes its families (`src/cli/account.ts:154-160`), so console sessions die with desktop ones. One revocation path stays.

**Cookie and CSRF.** `__Host-kairo_console`: opaque 32-byte token, HttpOnly, Secure, `Path=/`, SameSite=Strict. CSRF is a token derived from the session token by HMAC. The page embeds it, and every non-GET must send it in `X-Kairo-CSRF` together with an `Origin` equal to `PUBLIC_BASE_URL`. GET never mutates. Option B actions also need a TOTP code entered in the last 5 minutes. That reuses `verifyTotpStep` and `advanceTotpStep`, so a stolen cookie alone cannot delete or revoke.

**Unauthenticated `/admin`.**

| Request | Answer |
| --- | --- |
| Any host other than the identity host | 404 from the existing host guard (`src/server.ts:146-161`) |
| `GET /admin` or `/admin/<page>` with no or dead session | 302 to `/admin/sign-in`, `Cache-Control: no-store` |
| `/admin/api/*` with no or dead session | 401 `{"error":"unauthorized"}`, no-store, no redirect |
| Signed in, but not an operator, on an operator page | 404, so operator pages are not advertised |
| Non-GET with a bad CSRF token or Origin | 403 `{"error":"csrf"}`, audited as `console_csrf_rejected` |

**Two audiences.** The account owner sees only rows with their own `account_id`. Some day-one data has no account: webhook counters, rejections with NULL `account_id`, readiness. That is operator-only. `accounts` has no role column (`0001_init.sql:9-20`), so operators come from config (`KAIRO_CONSOLE_OPERATOR_ACCOUNT_IDS`), which keeps schema and sign-up unchanged. Owner question Q1.

## 5. Scope options

| | A. Read-only console | B. Cloud-side actions | C. Host control |
| --- | --- | --- | --- |
| Shows | Hosts with last poll, bots and rules (copies), links and installations, backlog and recent outcomes, artifacts with size and expiry, audit stream, readiness | same | same, plus live host state |
| Does | nothing | revoke machine, delete artifact, unlink GitHub identity, expire a delivery, (suspend installation) | start or stop bots, edit automations, trigger runs |
| New schema | `console_sessions`; column grant on `audit_events` | none beyond A | command table, per-command authorization, results |
| New host code | none | none | a host verb handler, its authorization and refusal paths |
| Risk | read leaks (§7) | a destructive click | the cloud becomes a remote executor of local agents |
| Cost | ~1.5 weeks | +3 days for the safe slice | weeks, plus a security review |

**Option B, item by item.**

| Action | Existing code | Verdict |
| --- | --- | --- |
| Delete an artifact | `DELETE /v1/artifacts/:slug` (`src/artifacts/artifact-service.ts:512-527`) | **Safe slice.** Reuse the same store and blob calls. |
| Revoke a machine | Only per account (`identity-store.ts:461`); per-machine host-key revoke exists (`:531`) | **Safe slice.** Add a per-machine variant that sets `machines.revoked_at` and revokes its keys. The host's next token mint fails, and the user re-pairs by signing in again. |
| Unlink a GitHub identity | `unlinkGitHub` (`src/github/github-store.ts:349`), route `github-service.ts:349-360` | Next. The desktop already offers it, so the console is a second path to it. |
| Expire a delivery | Expiry SQL already exists (`connector-service.ts:349-356`) | Next. It stops work and starts nothing. |
| Requeue a delivery | none | **Reject.** It runs an agent again on the host, which is host control. |
| Suspend an installation | `suspended_at` is written by the signed lifecycle webhook (`github-webhook-store.ts:405-412`) | **Reject.** A cloud-side flag becomes a second source of truth that the next webhook overwrites. Suspend in GitHub. |

**Option C prerequisites.** (1) A cloud→host command channel. The poll queue could carry it, but the host must authorize every command against its own policy and may refuse. (2) An authorization model: which account and which operator may command which host, and what step-up applies. (3) Revocation: a queued command dies when the session, machine or account is revoked. (4) The KC-A8 brief directs that the cloud must not become a central execution platform, and `AGENTS.md:9` gives each mission one lifecycle owner. The host stays that owner, so the cloud may only *ask*. The brief's directive has no copy in the repository yet; ADR-0011 records it.

## 6. Where it is served

| Option | For | Against |
| --- | --- | --- |
| **Same app, identity origin, `/admin`** (recommended) | `__Host-` cookies and CSRF work without a shared domain; reuses the host guard, readiness and in-memory counters; one deployable (ADR-0002) | Console HTML shares an origin with the token endpoints; needs a strict CSP |
| Separate host, same app | Origin isolation from the API | A third hostname is a miss by design (`src/server.ts:144-160`); sign-in would cross origins; counters need the same process anyway |
| Separate service | Independent deploys | A second database client and auth path, which goes against ADR-0002 |

Routing and middleware:

- `/admin/*` mounts after the host guard (`src/server.ts:146-161`), so it answers only on the identity host. The artifacts origin answers only `/a/*` (`Caddyfile:78-92`), and the app returns 404 for anything else there. **Console HTML is never served from the artifacts origin**, and artifact HTML is never served from the identity origin (`src/config.ts:180-188`; `Caddyfile:25-32`).
- Caddy needs no change: the identity site already proxies every other path (`Caddyfile:34-39`). The app sets `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, plus `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on every `/admin` response. Assets are served from the app; nothing loads from a CDN. The pages are a React client in `apps/kairo-cloud/console-client`, bundled by `pnpm build:console` into hashed files. Its styles live in the stylesheet or are set through the DOM, so the policy needs no inline exception.
- The request log already omits headers and query strings (`src/server.ts:128-142`), so the console cookie and CSRF header are never logged.
- `X-Forwarded-Host` is trusted only for the configured hops (`src/host-routing.ts:28-41`). The CSRF Origin check compares against `PUBLIC_BASE_URL`, never against a forwarded header.

## 7. Data protection

| Data | Shown | Rule |
| --- | --- | --- |
| Account email, display name | Owner: own. Operator: all. | Never in logs or audit `detail` |
| Host name, owner name, platform, version (`hello`) | Yes | Owner-scoped. Render as text, never HTML. |
| Bot `members`, `sharedWith` emails, workspace ids | Counts only in v1 | They identify third parties (`hello-messages.ts:94,105`) |
| Installation id, target login, repositories | Yes | Owner-scoped |
| GitHub link email | No | Not needed for operations |
| Delivery `payload`, `result` | **No.** Kind, state, times and sizes only. | Payloads carry PR text and actor data from third parties |
| Audit rows | `id, kind, machine_id, created_at` | A column-level `GRANT SELECT` on those columns, so the app still cannot read `detail` (`0008_release_hardening.sql:63-68`) |
| Artifact title, file name, size, expiry | Yes | Owner-scoped |
| Artifact slug | Owner only, with a copy button | The slug is the public link (`0010_artifacts.sql:10-11`) |
| Webhook counters, readiness reason | Operator only | Already kept out of `/readyz` on purpose (`src/server.ts:168-170`) |

**Never displayed, never logged:** `password_hash`, `totp_secret`, any token or token hash, `token_ciphertext`, `refresh_tokens`, `artifact_edit_tokens`, host public keys, the PKCE verifier, the console cookie, the CSRF token, client IPs, user agents of other accounts, and the webhook secret. A pre-existing case to fix during the build: artifact deletion logs the slug on blob failure (`src/artifacts/artifact-service.ts:521-523`).

## 8. Minimal build plan (option A plus the two approved actions)

| # | Change | Proof |
| --- | --- | --- |
| 1 | Migration 0011: `console_sessions`; column grant on `audit_events`; add both to `REQUIRED_TABLES` (`src/server.ts:39-61`) | `db/app-role.postgres.test.ts`: the app can read `kind` but not `detail` |
| 2 | Console OAuth client: exact callback, login cookie, callback redemption shared with `/session`, session middleware, sign-out | Postgres test: revoking a family or disabling the account kills the console session; a forged or expired cookie gets 401 |
| 3 | CSRF and Origin middleware, TOTP step-up helper | Test: a non-GET without the token or with a foreign Origin gets 403 and writes nothing |
| 4 | Read API `GET /admin/api/{hosts,bots,installations,deliveries,artifacts,audit,readiness}`, owner-scoped; operator-only counters, rejections and readiness | Postgres test: account A cannot read account B's rows through any endpoint (one table-driven invariant) |
| 5 | Static console UI on the identity origin, with CSP | CDP screenshots of each page against seeded data; `/admin` on the artifacts host gets 404 |
| 6 | Two approved actions: delete an artifact, revoke a machine, CSRF plus fresh TOTP, both audited | Postgres test: a revoked machine cannot mint a connector token; a deleted slug answers 404; neither action works without step-up |
| 7 | Runbook rows in `cloud/docs/deployment.md` that point each §3 incident at its console card | Doc review |

Per `AGENTS.md`, tests cover only security boundaries and persistence; screenshots prove the UI.

## Open questions for the owner

1. **Operators.** Is a config list of operator account ids acceptable, or do you want a role column and a CLI command?
2. **Audience.** Is the console for you alone (one operator, one account), or will other account holders sign in to see their own hosts?
3. **Audit detail.** Is `kind` plus time enough, or should a reviewed allowlist of `detail` keys be shown (for example a rejection `reason`)?
4. **Step-up.** Should a fresh TOTP be required for every destructive action, or once per 5 minutes?
5. **Host control.** Is option C wanted at all? If so, which single verb first (pause a bot?), and do you accept that the host can refuse it?
