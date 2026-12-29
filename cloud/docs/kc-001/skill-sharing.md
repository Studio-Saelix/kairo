# Skill sharing for Kairo Cloud

Reconstructed from the client at `eacc4ba` (`cloud/docs/kc-001/discovery/` holds the study and its review). This document is the contract implementation is reviewed against. Where the study and the review disagree, the review wins.

## Verdict

The client is complete: 13 routes, one archive format, signed-policy upload, signed-URL download. Kairo Cloud mounts none of it. It is not an artifacts clone: skills add immutable versions, pins, and shares whose id is the capability.

## Transport

One deterministic `tar.gz`, built and re-extracted locally before upload:

1. `plugin.json`, Agent Plugins 1.0.0, `$schema` and name/version must match at extraction.
2. `dev.orca.skill-sharing/manifest.json`, strict schema: `schemaVersion: 1`, `packageId`, `versionId`, `bundleName`, `description`, `createdAt`, `skills[]`, `bundleDigest`. Each skill has `id`, `name`, `description`, `digest`, `files[]`; each file `path`, `size`, `executable`, `classification` (`text` or `binary`), `sha256`, `identitySha256`.
3. `skills/<name>/<path>`, sorted, no directory entries.

The installer also accepts a legacy `manifest.json` plus `skill/<path>`, so both layouts must install. Text identity normalizes newlines for non-executable files; digests must be recomputed and matched. `SKILL.md` is mandatory per skill, and ids, names and case-folded paths must be unique.

## Limits

| Limit                           | Value              | Enforced                   |
| ------------------------------- | ------------------ | -------------------------- |
| Compressed bytes                | 40 MiB             | upload, finalize, download |
| Decompressed tar stream         | 40 MiB             | finalize, streaming        |
| Bundle payload after extraction | 32 MiB             | finalize                   |
| Per file                        | 4 MiB              | finalize                   |
| Files across skills             | 512                | finalize                   |
| Manifest JSON                   | 1 MiB              | finalize                   |
| Upload policy                   | 15 min, single use | mint and finalize          |
| Download grant                  | 5 min, one object  | mint                       |

2,048 is an observation limit on source trees, not an install limit. The server enforces every number independently while streaming; it never trusts the client's counts or digest.

## Routes

Owner routes carry the Cloud access token. Ids match `^[A-Za-z0-9_-]{1,128}$`. JSON bodies answer 2xx other than 204; `204` means no body.

| #   | Method and path                                                            | Auth          | Body                                                                                          | Response                                         |
| --- | -------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1   | `POST /v1/skill-packages/uploads`                                          | owner         | `{expectedArchiveSha256, expectedCompressedBytes}`                                            | `{upload:{id, policy:{url, fields, expiresAt}}}` |
| 2   | `POST <policy.url>`                                                        | signed fields | multipart, `file` last, filename `package.tar.gz`, type `application/vnd.orca.skill+tar+gzip` | 2xx                                              |
| 3   | `POST /v1/skill-packages/uploads/{uploadId}/finalize`                      | owner         | `{releaseNotes}` (10,000 chars)                                                               | `{version}`                                      |
| 4   | `POST /v1/skill-packages/{packageId}/shares`                               | owner         | `{pinnedVersionId?}`                                                                          | `{share:{id,url}}`                               |
| 5   | `GET /v1/skill-packages/{packageId}`                                       | owner         | none                                                                                          | `{package}`                                      |
| 6   | `GET /v1/skill-packages/by-name/{name}`                                    | owner         | none                                                                                          | `{package:{id}}`; 404 means free                 |
| 7   | `POST /v1/skill-packages/{packageId}/versions/{versionId}/download-grants` | owner         | `{installTarget?}`                                                                            | `{grant:{url,expiresAt}, version}`               |
| 8   | `GET /v1/skill-shares/{shareId}`                                           | anonymous     | none                                                                                          | `{share:{id,version}}`                           |
| 9   | `POST /v1/skill-shares/{shareId}/download-grants`                          | anonymous     | `{versionId?, installTarget?}`                                                                | same as 7                                        |
| 10  | `GET /v1/skill-shares`                                                     | owner         | none                                                                                          | `{shares[]}`                                     |
| 11  | `DELETE /v1/skill-shares/{shareId}`                                        | owner         | none                                                                                          | 204                                              |
| 12  | `DELETE /v1/skill-packages/{packageId}`                                    | owner         | none                                                                                          | 204                                              |
| 13  | `GET <grant.url>`                                                          | signed        | none                                                                                          | archive bytes                                    |

Version fields the client reads: `packageId`, `versionId`, `name`, `description`, `packageDigest`, `archiveSha256`, `compressedBytes`, `createdAt`, `releaseNotes`, and the **full manifest**. Package fields: `id`, `name`, `description`, `createdAt`, `canManage`, `versions[]`, and optional `management.shares[]`. Share fields: `id`, `url`, `packageId`, `name`, `description`, `createdAt`, optional `expiresAt`.

Versions are ordered newest first with a stable tie-break; the newest active share is listed first. Route 10 returns every live owned share, no paging. The client's owned-share type has no revoked field, so a revoked share is omitted rather than shown as a live link; the revoked row is kept for the audit trail.

### Errors

| Condition                             | Code the client understands                                |
| ------------------------------------- | ---------------------------------------------------------- |
| Name taken                            | `skill_package_name_taken` (mapped to "rename your skill") |
| Compressed size                       | `skill_package_compressed_size_limit`                      |
| Expanded size                         | `skill_package_expanded_size_limit`                        |
| Total size                            | `skill_package_total_size_limit`                           |
| Storage quota                         | `skill_package_storage_quota_exceeded`                     |
| Grant target moved                    | `409` with a code, client re-previews                      |
| Any inactive share or missing package | identical `404` with a code                                |

Every 404 carries a code. Route 6 is the one place a 404 is a normal answer and means the name is free. Owner routes answer 401 or 403; the client maps those to "reconnect your account". Anything else becomes "could not publish", so a refusal without a code is a support ticket.

## Identity

The share id is the whole capability: at least 128 random bits, unlisted, revocable, never logged or indexed. Routes 8, 9 and 13 take no token. The client does not send an install id and no server decision may depend on one.

Consequences: identical 404 for missing, revoked, deleted and expired; `no-store` on anonymous responses; redacted request logs; anonymous grant throttling per source without persisting raw addresses; grants are single-object GETs to the exact blob generation, so a later rewrite cannot swap bytes under a pinned version.

Publication is bound to the token subject. No `relayHostId`-style client claim is trusted. `canManage` is returned but unused, so it may be `true` on owner responses only.

## Storage

New `skill_*` tables; the artifacts table is the wrong shape (one blob, fixed slug, mandatory expiry).

| Table                    | Core columns                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skill_packages`         | `id`, `account_id`, `name`, `description`, `created_at`, `deleted_at`; at most one live row per `(account_id, name)`                                                              |
| `skill_package_versions` | `id`, `package_id`, `archive_sha256`, `compressed_bytes`, `package_digest`, `manifest jsonb`, `release_notes`, `storage_key`, `created_at`; unique `(package_id, archive_sha256)` |
| `skill_package_uploads`  | `id`, `account_id`, `expected_sha256`, `expected_bytes`, `quarantine_key`, `expires_at`, `state`, `failure_code`                                                                  |
| `skill_shares`           | `id`, `package_id`, `pinned_version_id`, `created_at`, `revoked_at`, `url`                                                                                                        |
| `skill_idempotency`      | `(account_id, key)` to request hash and resource ref                                                                                                                              |

Blobs live under a dedicated prefix of the existing artifacts volume, content-addressed by `archive_sha256`, with a quarantine prefix for pending uploads. A blob is deleted only when no live version references it. Package delete revokes its shares first, then sweeps the blob. Removed ids are tombstoned and never reused.

Uploads and finalize are transactional: reserve pending count and bytes against the quota at mint, then check package ownership, live-name uniqueness and id reuse at finalize before committing. The archive is authoritative for `packageId` and `versionId`: route 1 carries no ids, so the server cannot bind them at mint. At finalize the ids come from the archive; a package that already exists must be owned by the caller, the name must be unique among live packages, and neither id may be reused. A competing package id returns a coded conflict. A lost finalize response must replay to the same version.

## Untrusted content

The client already: shows a review screen before anything installs, lists every path with size and type, flags scripts, executables and binaries with a required acknowledgement, verifies size, sha256, manifest paths, bundle digest and package identity on download, and never executes package scripts.

There is no signature scheme. Integrity is transport plus digest, and publisher identity is absent from anonymous responses. The server does not pretend otherwise.

The server must add, at finalize:

- parse the tar itself, rejecting absolute paths, `..`, NUL, backslashes, depth over 16, path over 1024 bytes, case-fold collisions, and any entry that is not a regular file (no symlinks, hardlinks or devices);
- reject non-zero bytes after the NUL in a tar name or prefix field, OS metadata entries the installer would skip, and reserved skill names;
- require the tar entries to match the manifest exactly, with no extras and no missing files;
- recompute every sha256 and the bundle digest, and check declared sizes against actual;
- require each `SKILL.md` frontmatter name to equal the manifest's skill name, in both layouts;
- apply the decompressed and file caps to the real stream;
- store bytes verbatim and never execute or transform them.

Immutability is the core promise: a published version never changes. "A shared skill changed after install" can only mean a newer version exists, and the client applies that only on explicit user action.

### Decisions taken

- **API-host downloads**, not an object store. One origin, one allow-list entry, signed GETs stream from the blob store.
- **No share expiry in V1.** Owners revoke; the client never sets `expiresAt`, and revocation already blocks new grants.
- **No publisher names in V1.** Anonymous responses disclose no account identity; the owner is bound privately.
- **Keep wire names.** `application/vnd.orca.skill+tar+gzip` and `dev.orca.skill-sharing/` stay, because the archive must also install on a stock client.

## Client changes

Required:

1. Gate the skill cloud on Kairo Cloud: `src/main/skills/cloud/skill-cloud-request.ts:20`, `skill-cloud-auth.ts:22`, `skill-cloud-direct-upload.ts:57`. Bot sharing stays gated separately.
2. Allow the Kairo host in both download paths: `src/main/skills/runtime-transfer/skill-client-mediated-transfer.ts:19-28` and `src/main/runtime/integrations/skill/runtime-skill-install-commands.ts:89,157`.
3. Accept the Kairo share host: `src/shared/skills/sharing/skill-share-link.ts:4`.
4. Fix the link builder: `SkillsPage.tsx:170` builds an Orca URL from an id that is only available after publish. Pass `share.url` through.

Optional, not in this phase: resolver split in `artifact-cloud-config.ts`, env renames (`KAIRO_CLOUD_API_URL`, `KAIRO_CLOUD_AUTH_TOKEN`), `orca:` to `kairo:` scheme cleanup, placeholder strings.

## Deferred

Pagination on route 10, share expiry, publisher names, version diffing, rollback, team or org audiences, bot package routes, and any signature scheme.

## Test plan

- Route tests: each route's success and each coded refusal, owner checks on 1, 3, 4, 5, 6, 7, 10, 11 and 12, and that 8, 9 and 13 work with no token.
- Hostile archives, parameterized: path escape, symlink, decompression bomb, manifest size lie, extra entry, missing `SKILL.md`, digest mismatch, duplicate case-folded path. Each must be refused with no write outside the blob root.
- Concurrency: two publishes of the same name, one lost finalize response; assert one live package and a stable replay.
- Lifecycle: revoke while a grant is outstanding (new grants refused, original bytes served until grant expiry), delete a package with an install, tombstoned id, quota release.
- Anonymity: identical 404 bodies across states, no share ids or grant URLs in logs, no raw addresses stored.
- End to end on a disposable stack: prepare a bundle with the real client code, publish through the API, install from the share link anonymously, verify the extracted tree and receipt.
