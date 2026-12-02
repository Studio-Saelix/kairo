# KC-A9 — Skill sharing: the cloud contract, reconstructed from the client

Read-only reconstruction. Every client request below is reachable code in this tree; none of it can run today, because three gates throw before `fetch` (`src/main/skills/cloud/orca-hosted-cloud-boundary.test.ts:13-35`). `[U]` marks inference where the client only implies server behaviour.

**Verdict.** Complete enough to implement without guessing: 13 routes, one archive format, one signed-policy upload, one signed-URL download. It is *not* an artifacts clone — skills add versions, pins, shares-as-capabilities, and a full manifest in every anonymous response.

## 1. Wire contract

**Common envelope** (`src/main/skills/cloud/skill-cloud-request.ts`)

| Concern | Behaviour | Cite |
|---|---|---|
| Base URL | must be the Kairo Cloud origin; Orca hosts are rejected | `:23-27`; `src/main/artifacts/artifact-cloud-config.ts:29-31` |
| Path rule | absolute, must start `/v1/`, same origin | `skill-cloud-request.ts:25` |
| Headers | `authorization: Bearer <token>` (owner routes only), `accept: application/json`, `content-type: application/json` when a body exists, optional `idempotency-key` | `:36-41` |
| Redirects | `redirect: 'error'` — a redirect is a failure | `:44` |
| Timeout | 60 s default, abort-linked | `:28-32`, `skill-cloud-deadline.ts:1` |
| Success | `204` → `undefined`; else JSON | `:46-58` |
| Error | `{code?, message?}`; client keeps `statusCode`, `code` (default `skill_cloud_request_failed`), `message` | `:50-56`, `skill-cloud-request-error.ts:4-13` |
| Retry | none except the publish fallback below | `skill-cloud-package-service.ts:76-92` |

**Requests** (`skill-cloud-package-service.ts` unless noted; A = bearer, Ø = anonymous)

| # | Method + path | Auth | Body | Success | Notes |
|---|---|---|---|---|---|
| 1 | `POST /v1/skill-packages/uploads` | A | `{expectedArchiveSha256, expectedCompressedBytes}` | `{upload:{id, policy:{url, fields, expiresAt}}}` | `:64-75`; key = `sha256(packageId\0sha256)` `:23-28` |
| 2 | `POST <policy.url>` (off-origin) | Ø (signed fields) | multipart: every `fields` entry + part `file`, filename `package.tar.gz`, type `application/vnd.orca.skill+tar+gzip` | 200/201/204 | `skill-cloud-direct-upload.ts:60-121` |
| 3 | `POST /v1/skill-packages/uploads/{uploadId}/finalize` | A | `{releaseNotes}` | `{version}` | `:129-140`; `idempotency-key: uploadId`; client asserts `version.packageId` |
| 4 | `POST /v1/skill-packages/{packageId}/shares` | A | `{pinnedVersionId?}` | `{share:{id,url}}` | `:159-171`; key = caller's or `randomUUID()`; the UI passes `<preparationId>_share` (`skill-share-preparation.ts:30-32`) |
| 5 | `GET /v1/skill-packages/{packageId}` | A | — | `{package: SkillCloudPackageDetails}` | `:219-231` |
| 6 | `GET /v1/skill-packages/by-name/{name}` | A | — | `{package:{id}}`; any 404 ⇒ name free | `:234-249` |
| 7 | `POST /v1/skill-packages/{packageId}/versions/{versionId}/download-grants` | A | `{installTarget?}` | `SkillCloudDownloadGrant` | `:203-217`; owner re-install path |
| 8 | `GET /v1/skill-shares/{shareId}` | Ø | — | `{share:{id,version}}` | `:174-184`; install preview |
| 9 | `POST /v1/skill-shares/{shareId}/download-grants` | Ø | `{versionId?, installTarget?}` | `SkillCloudDownloadGrant` | `:186-201` |
| 10 | `GET /v1/skill-shares` | A | — | `{shares: SkillCloudOwnedShare[]}` | `:251-262` |
| 11 | `DELETE /v1/skill-shares/{shareId}` | A | — | 204 | `:264-273` |
| 12 | `DELETE /v1/skill-packages/{packageId}` | A | — | 204 | `:275-284` |
| 13 | `GET <grant.url>` (signed, off-origin) | Ø | — | bytes | `src/main/skills/package-download/skill-package-download.ts:70-127` |

Ids must match `^[A-Za-z0-9_-]{1,128}$` (`:21-35`). `installTarget` is `'local' | 'remote'` (`src/shared/skills/sharing/skill-cloud-contract.ts:9`); no client code consumes the response to it `[U]`.

**Errors the client distinguishes**

| Condition | Client reaction | Cite |
|---|---|---|
| `404` on route 6 | name is free; publish proceeds | `skill-cloud-package-service.ts:240-246` |
| `code === 'skill_package_name_taken'` | mapped at prepare time to `skill-share-name-taken` → “rename your skill” | `src/main/skills/sharing/skill-share-preparation.ts:221-226`; `SkillShareDialog.tsx:45-54` |
| any failure on 8 or 9 (404/410 included) | “link may be invalid, expired or revoked” | `src/renderer/src/components/skills/installation/SkillInstallDialog.tsx:99-119` |
| 401/403 anywhere owner-side | `reconnect-required` → “Reconnect your Kairo account” | `skill-cloud-auth.ts:67-69`; `SkillShareDialog.tsx:33-43` |
| every other refusal | generic “could not publish”; the server `message` is logged, never shown (`:218-232`) | `SkillShareDialog.tsx:218-232` |

Bots share these routes and also map `skill_package_compressed_size_limit`, `…_expanded_size_limit`, `…_total_size_limit`, `…_storage_quota_exceeded`, `…_bot_sharing_disabled`, `…_bot_avatar_invalid` (`src/main/bots/sharing/bot-share-client.ts:80-102`). Skills should adopt the same names: an *unnamed* 404 there means “routes missing” (`:92-97`), so every 404 must carry a code.

**Transport.** One deterministic `tar.gz` (`src/main/skills/bundle-archive/skill-bundle-creation.ts:211-242`): `plugin.json` (Agent Plugins 1.0.0), `dev.orca.skill-sharing/manifest.json` (`skill-bundle-manifest.ts:15-16`), then `skills/<name>/<path>`. No zip, no base64, no per-file API. The archive is built and re-extracted locally before upload to prove round-trip (`skill-bundle-creation.ts:234-242`).

**Limits** (`src/shared/skills/packages/skill-package-manifest.ts:6-8,43,120-125`; Orca checklist §“Package limits”)

| Limit | Value |
|---|---|
| Compressed bytes | 40 MiB (also the grant identity max, `skill-install-contract.ts:12-17`) |
| Expanded total | 32 MiB; per file 4 MiB; 512 files (2048 entries) |
| Path | ≤1024 B, depth ≤16, no `..`/absolute/NUL/backslash, NFC, no case-fold collisions |
| Manifest | 1 MiB; `SKILL.md` mandatory; digest must equal recomputed digest |
| Upload policy | 15 min; download grant 5 min (Orca checklist §“Download grants”) |
| Preparation TTL | 30 min, 8 concurrent (`skill-share-preparation.ts:20-21`) |

**Pagination:** none. Route 10 returns every owned share (`skill-cloud-package-service.ts:255-260`). **Ordering:** implied newest-first — `versions[0]` is used as latest and `management.shares[0]` as the active link (`SkillInstallManagementDialog.tsx:127`, `SkillSharedLinkRow.tsx:53`, `SkillManagedInstallRow.tsx:82`).

## 2. Identity and authorization

| Actor | Credential | Where |
|---|---|---|
| Publisher / owner | Kairo Cloud access token, `aud: kai-cloud-api`, `purpose: session`, live `jti` session row | `skill-cloud-auth.ts:57-66`; `cloud/apps/kairo-cloud/src/auth/jwt.ts:40-99`, `signing-keys.ts:5` |
| Installer | none — routes 8, 9, 13 | `skill-cloud-package-service.ts:297-303` |
| Dev override | `ORCA_CLOUD_AUTH_TOKEN`, unpackaged builds only | `skill-cloud-auth.ts:44-52`; `artifact-cloud-config.ts:38-43` |

No OAuth scope gates skills: the client requests only `openid profile email offline_access` with client id `orca-desktop` (`src/shared/kairo-cloud-policy.ts:10-12`). Authority is **account + resource ownership**. The client re-stamps the profile around every authenticated call and aborts if the signed-in account changed mid-flight (`skill-cloud-auth.ts:27-43`); the server must bind each write to the token subject on its own.

The share id is the capability: unlisted, unguessable, revocable, and all an installer needs. Client-assumed server rules `[U]` (Orca checklist §“Authorization and lifecycle model”): identical non-disclosing 404 for missing/expired/revoked/deleted; revocation blocks *new* grants only; owner checks on 1, 3, 4, 5, 6, 7, 10, 11, 12; grant URLs are single-object GETs with no list/write capability.

## 3. What the server must store and serve

| Resource | Fields the client reads | Immutability / lifecycle |
|---|---|---|
| Package | `id`, `name`, `description`, `createdAt`, `canManage`, `versions[]`, `management.shares[]` (`skill-cloud-contract.ts:47-63`) | one live package per (account, name) — route 6 exists precisely for that (`skill-cloud-package-service.ts:233-249`); soft-delete, never reuse ids |
| Version | `packageId`, `versionId`, `name`, `description`, `packageDigest`, `archiveSha256`, `compressedBytes`, `createdAt`, `releaseNotes`, full `manifest` (`:16-27`) | immutable; a change is a new version; `archiveSha256`+`compressedBytes` identify a duplicate publish (`:83-90`) |
| Share | `id`, `url`, `packageId`, `name`, `description`, `createdAt`, `expiresAt?` (`:29-40`) | revocable; optional pin; client never sets `expiresAt` (route 4 body is pin-only) so any expiry is server policy |
| Upload | `id`, `policy.{url,fields,expiresAt}` (`skill-cloud-package-service.ts:57-62`) | single-use, 15 min, quarantine |
| Blob | the exact `tar.gz` bytes, `Content-Type: application/vnd.orca.skill+tar+gzip`, `Content-Length` (checked when present) | content-addressed; deletion only when no version references it |

Counts (`skillCount`, `fileCount`, `totalBytes`, `scriptPaths`, `executablePaths`) are **not** returned; the client derives them from the manifest (`skill-share-preparation.ts:34-65`, `skill-package-checklist-items.ts:20-38`). The manifest is the review surface, so it must arrive intact on preview (8, 9) and owner detail (5). `canManage` is declared but unused by the renderer — stubbable `[U]`.

**Deletion semantics** (`SkillSharedLinkRow.tsx:85-96`, Orca checklist §“Authorization”): package delete revokes its shares first, then drops unreferenced blobs; a removed version must leave a tombstone, never a reused id.

## 4. Untrusted content

What the client already does:

| Control | Cite |
|---|---|
| Nothing installs on link open; explicit review step | `SkillInstallDialog.tsx:84-137`; hint `SkillInstallReviewContent.tsx:52-57` |
| Per-skill checklist: name, description, every path, size, executable/classification | `skill-package-checklist-items.ts:20-38`, `SkillPackageChecklist.tsx:105` |
| Risk summary: runnable extensions, `bin/|hooks/|scripts/`, binaries ⇒ required acknowledgement | `skill-package-install-risk.ts:1-29,74-114`; `SkillInstallRiskNotice.tsx:166-219` |
| Literal warning that skills are instructions the agent may follow | `SkillInstallRiskNotice.tsx:86-87` |
| Archive verified end-to-end: size, `sha256`, manifest paths, bundle digest, package/version identity | `skill-package-download.ts:210-276`; extraction rejects escapes/collisions |
| Version pinning enforced after grant | `skill-cloud-grant-version.ts:7-9` |
| Install never executes package scripts; provenance receipt stored per path | `skill-install-provenance.ts:12-29` |
| Local edits protected on update/removal | `SkillInstallReviewContent.tsx:169-198` |

No signature scheme exists — integrity is transport+digest only, and publisher identity is deliberately absent from anonymous responses (Orca checklist §“Install experience”, Cloud PR #355).

What the server must add: immutable versions; `archiveSha256` re-verified during finalize (never trust the client's echo); publisher bound to the owning account so revocation has an owner; tombstones; and the promise that a published version never changes — “a shared skill changed after install” can only mean *a newer version exists*, which the client applies solely on explicit user action (`SkillInstallManagementDialog.tsx:111-133`). Rewriting bytes under a pinned version would defeat every client check.

## 5. Client-side assumptions that must change

| File:line | Today | Smallest change |
|---|---|---|
| `src/shared/orca-cloud-policy.ts:6` | hard `false`, “Orca Cloud is not available in Kairo.” | gate skills on `KAIRO_CLOUD_CONFIGURED` at `skill-cloud-request.ts:20`, `skill-cloud-auth.ts:22`, `skill-cloud-direct-upload.ts:57`; delete the Orca module once unused |
| `src/main/artifacts/artifact-cloud-config.ts:16-36` | skills resolve their API URL through the *artifacts* origin | add `resolveSkillCloudApiUrl` → `resolveKairoCloudApiUrl` (`kairo-cloud-policy.ts:113`), same loopback-only override rule |
| `artifact-cloud-config.ts:22` | override env `KAIRO_ARTIFACTS_API_URL` | `KAIRO_CLOUD_API_URL` |
| `skill-cloud-auth.ts:44` | `ORCA_CLOUD_AUTH_TOKEN` | `KAIRO_CLOUD_AUTH_TOKEN` |
| `src/main/skills/runtime-transfer/skill-client-mediated-transfer.ts:20` | download origins default to `https://storage.googleapis.com` + `ORCA_SKILL_PACKAGE_DOWNLOAD_ORIGINS` | add the Kairo object/API origin; rename env; keep GCS only if storage stays GCS |
| `src/shared/skills/sharing/skill-share-link.ts:4` | accept `app.orca.dev`, `share.orca.dev`, `share.onorca.dev` | Kairo share host; keep `orca:` scheme parsing for old links `[U]` |
| `src/renderer/src/components/skills/SkillsPage.tsx:170` | builds `https://app.orca.dev/skills/share/<id>` | use the host from `share.url` (route 4 already returns it) |
| `src/main/startup/deep-link-state.ts:136` | `orca://skills/share/<id>` | `kairo:` scheme (`URL_SCHEME`, `product-identity.ts:15`) |
| i18n ×11 locales, `SkillInstallReviewContent.tsx:47` | placeholder `https://app.orca.dev/skills/share/…` | regenerate |
| `skill-package-manifest.ts:6`, `skill-bundle-manifest.ts:15` | `application/vnd.orca.skill+tar+gzip`, `dev.orca.skill-sharing/` | keep on the wire in V1 (cross-client compat); rename only with a dual-read version bump |
| `SkillShareDialog.tsx:218-232` | no failure is actionable: every refusal collapses to “could not publish” | map the size/quota codes as bots do (`bot-share-client.ts:80-102`) so quota and size refusals explain themselves |

Persisted state needs no migration: the install receipt stores package/version/digest only (`skill-install-provenance.ts:12-29`), and shared links are fetched live rather than cached (`use-owned-skill-shares.ts:34-57`). Push, mobile relay and team capabilities also read the Orca gate (`src/main/runtime/push/push-gateway-origin.ts:5`, `relay-host-install.ts:39`, `initialize-team-capabilities.ts:11`); they are separate parity gaps and need the same swap, not part of this one.

## 6. Implementation proposal

**New `skill_*` tables, reusing artifacts' operational patterns — not its table.** `artifacts` is document-shaped: one blob, slug `^[a-z2-7]{26}$`, 10 MiB, mandatory 30-day expiry (`cloud/apps/kairo-cloud/migrations/0010_artifacts.sql:7-28`). Skills need version history, pins, and no expiry; forcing them into that row would corrupt both.

| Table | Core columns |
|---|---|
| `skill_packages` | `id`, `account_id`, `name` (unique per account where live), `description`, `created_at`, `deleted_at` |
| `skill_package_versions` | `id`, `package_id`, `archive_sha256`, `compressed_bytes`, `package_digest`, `manifest jsonb`, `release_notes`, `storage_key`, `created_at`; unique `(package_id, archive_sha256)` |
| `skill_package_uploads` | `id`, `account_id`, `expected_sha256`, `expected_bytes`, `quarantine_key`, `expires_at`, `state`, `failure_code` |
| `skill_shares` | `id` (unpredictable), `package_id`, `pinned_version_id?`, `created_at`, `expires_at?`, `revoked_at`, `url` |
| `skill_idempotency` | `(account_id, key)` → request hash + resource ref |

Blobs: `<root>/<account_id>/<package_id>/v<N>/package.tar.gz`, final key content-addressed by `archive_sha256`; quarantine prefix for pending uploads; key/generation recorded on the version so grants pin exact bytes.

Reuse from artifacts: host routing and the identity-vs-public origin split (`server.ts:107-124`), `verifyBearer` (`jwt.ts:40`), `HourlyRateLimiter` and the `{code, message}` posture (`artifact-service.ts:133-161`), content-free audit events, the sweep pattern, and `uploadSkillPackageToSignedPolicy` unchanged. Download grants: 5-minute signed GETs on the API host streaming from the blob store, `Content-Type`/length overrides only — an object-store URL instead needs the §5 allow-list entry.

Deferrable without breaking any UI: route-10 pagination, share expiry, org/ACL audiences, publisher names, rollback, `canManage`, version diffing. Not deferrable: route 6 (name uniqueness — publish depends on it), the full manifest in 5/8/9, and coded 404s.

## 7. Threats and tests

| Threat | Control | Test that must exist |
|---|---|---|
| Malicious skill instructs exfiltration | Server stores bytes verbatim and never executes; unlisted-only, no browse/index; review lists scripts/binaries and requires acknowledgement; install is explicit. Residual risk is post-install agent behaviour — document it, do not claim a sandbox | Opening a link yields review only; ack required when runnable files exist; no route returns more than the share's own package |
| Tampered bundle (in flight, at rest, or by a compromised upload) | `sha256` + size enforced on download; manifest digest/scheme re-verified at extraction; finalize re-hashes server-side; version pin asserted | Flip one byte in the stored blob ⇒ install fails before any destination write |
| Replayed install | Grants expire in 5 min and are version-pinned; installs are content-addressed and idempotent; reusing a grant yields identical bytes only | Reuse an expired grant ⇒ refusal; replay an identical install ⇒ `unchanged`, no second write |
| Publisher deletes a version others installed | Delete revokes shares first; tombstone ids; installed copies and receipts untouched; client surfaces “unavailable” on next resolve | Delete package ⇒ routes 8/9 404 with code; existing local install still discovered and removable |
| Size / quota abuse (zip bomb, 40 MiB spam, share-id enumeration) | Re-enforce every client limit at finalize while streaming; per-account package/byte quota; hourly publish + per-IP anonymous grant limits; no raw IP persisted | Bomb archive rejected mid-stream with `skill_package_expanded_size_limit`; quota exhaustion returns the coded refusal; N+1 anonymous grants rate-limit |
| Share-id enumeration / link leakage in logs | unpredictable ≥128-bit ids `[U]`; non-disclosing 404; never log paths with share ids or signed URLs | 404 body identical for missing/revoked/deleted; logs contain no `grant.url`/policy fields |

**Open questions for the owner:** API-host versus object-store downloads (one allow-list entry), whether shares may expire, and whether publisher names ship in V1 — routes 5/8/9 already tolerate their absence.
