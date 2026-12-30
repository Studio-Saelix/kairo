# Kairo Cloud

The service that replaces the hosted Orca identity, connector and GitHub backends for Kairo
(design: [`cloud/docs/kc-001/architecture.md`](../../docs/kc-001/architecture.md)). It currently
ships the foundation, the identity surface (phase 2), the connector queue (phase 3) and the GitHub
App connect trips and webhook ingest (phase 4). OAuth2 +
PKCE sign-in for the desktop, session and refresh-token rotation, connector-token mint with Ed25519
host proofs, a JWKS, an operator CLI for accounts, and `/v1/connector/hello|poll|acks|events`.
The client seam that runs a matched trigger on the host is not built yet.

One image, one PostgreSQL database. Node 24, TypeScript, Hono, `pg`, `zod`, `jose`. No imports
from the desktop app (`src/`), so the service can be extracted to its own repository later.

## Endpoints

| Method | Path                               | Purpose                                              |
| ------ | ---------------------------------- | ---------------------------------------------------- |
| GET    | `/v1/desktop/auth/authorize`       | Sign-in and approval page (never redirects on error) |
| POST   | `/v1/desktop/auth/authorize`       | Approve or deny the request                          |
| POST   | `/v1/desktop/auth/session`         | Exchange the one-use code + PKCE verifier            |
| POST   | `/v1/desktop/auth/refresh`         | Rotate a refresh token (60 s replay grace)           |
| POST   | `/v1/desktop/auth/capabilities`    | Capability flags for a live access token             |
| POST   | `/v1/desktop/auth/profile`         | Profile/session refresh                              |
| POST   | `/v1/desktop/auth/org`             | Select the configured organization                   |
| POST   | `/v1/desktop/auth/logout`          | Revoke the refresh-token family (idempotent)         |
| POST   | `/v1/desktop/auth/connector-token` | Mint a 5-minute connector token (Ed25519 proof)      |
| GET    | `/.well-known/jwks.json`           | ES256 public keys, current and previous              |

Every auth response is `Cache-Control: no-store`; tokens, codes, passwords and TOTP secrets are
never logged. Errors use the desktop's vocabulary (`invalid_token`, `machine_mismatch`,
`invalid_refresh_token`, `host_proof_stale` + `serverTime`, and so on).

## Artifacts

Published documents. The API stays on the identity origin; `/a/{slug}` is only served on
`KAIRO_ARTIFACTS_PUBLIC_URL`, a distinct host, because the sign-in cookie is `Path=/` and uploader
HTML must never run beside it. Both directions are refused by the app itself, not only by Caddy.

| Method | Path                    | Auth                                  |
| ------ | ----------------------- | ------------------------------------- |
| GET    | `/v1/artifacts?cursor=` | Bearer session                        |
| POST   | `/v1/artifacts`         | Bearer session + `Idempotency-Key`    |
| PUT    | `/v1/artifacts/{slug}`  | Bearer session + `X-Kairo-Edit-Token` |
| DELETE | `/v1/artifacts/{slug}`  | Bearer session                        |
| GET    | `/a/{slug}`             | none (`?embed=1` accepted)            |

- List pages are 50 rows, ordered `created_at DESC, id DESC`, with an opaque base64url keyset cursor
  carrying Postgres' microsecond timestamp text so a burst of same-millisecond inserts cannot be
  skipped.
- Create is idempotent per `(account, Idempotency-Key)`: the same key and body return the same row
  and the same edit token; the same key with a different body is `409 idempotency_conflict`.
- The edit token is derived from `TOKEN_ENCRYPTION_KEY` and the artifact id, so only its SHA-256 is
  stored and a create replay can still hand back a working token.
- Markdown is rendered with `marked` and every page (Markdown or HTML) is passed through
  `sanitize-html`; the server never fetches a URL while rendering.
- `GET /a/{slug}` sends `Content-Security-Policy: sandbox allow-scripts`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: private,
  max-age=60` and no cookie.
- Limits: 10 MiB content / 11 MiB request, `text/html` or `text/markdown` only, 200 artifacts and
  256 MiB per account, 60 writes and 600 reads per hour (429 with `Retry-After`), 30-day lifetime.
  Expired links answer `410`, unknown, foreign and deleted ones `404`.
- Blobs live in the `artifacts` volume (`ARTIFACTS_DIR`, default `/var/lib/kairo/artifacts`) as
  `<account>/<slug>/v<N>/{source,page.html}`. Writes are temp + fsync + rename before the row
  commits; the daily sweep removes superseded versions, deleted artifacts and crash orphans after a
  7-day grace. Rows are soft-deleted so a slug is never reused.

## Skill sharing (KC-S1)

Immutable skill package versions with pins and share links. Off by default: `SKILL_SHARING_ENABLED`
must be `true` (or `1`), otherwise none of these routes exist and every one is a plain
`404 {error:'not_found'}` from the app's not-found handler — it fails closed and touches neither the
skill tables nor the storage volume.

| Method | Path                                                                  | Auth              |
| ------ | --------------------------------------------------------------------- | ----------------- |
| POST   | `/v1/skill-packages/uploads`                                          | owner + key       |
| POST   | `<policy.url>` (`/v1/skill-packages/uploads/{id}/archive`)            | signed policy     |
| POST   | `/v1/skill-packages/uploads/{uploadId}/finalize`                      | owner + key       |
| POST   | `/v1/skill-packages/{packageId}/shares`                               | owner + key       |
| GET    | `/v1/skill-packages/{packageId}`                                      | owner             |
| GET    | `/v1/skill-packages/by-name/{name}`                                   | owner             |
| POST   | `/v1/skill-packages/{packageId}/versions/{versionId}/download-grants` | owner             |
| GET    | `/v1/skill-shares/{shareId}`                                          | anonymous         |
| POST   | `/v1/skill-shares/{shareId}/download-grants`                          | anonymous         |
| GET    | `/v1/skill-shares`                                                    | owner             |
| DELETE | `/v1/skill-shares/{shareId}`                                          | owner             |
| DELETE | `/v1/skill-packages/{packageId}`                                      | owner             |
| GET    | `<grant.url>` (`/v1/skill-grants/{token}`)                            | signed grant, GET |

"owner + key" means a Cloud access token plus an `Idempotency-Key` header, scoped to the account.
Another account's id (or a tombstoned one) is an identical `404` with a code, never a `403`.

- **Transport.** One deterministic `tar.gz`. Both layouts install: the bundle layout
  (`plugin.json`, `dev.orca.skill-sharing/manifest.json`, `skills/<name>/…`) and the legacy layout
  (`manifest.json`, `skill/…`). `plugin.json` must exist and agree with the bundle manifest.
- **Upload.** The mint returns a signed policy URL on this origin, good for 15 minutes and one
  accepted body. The policy binds the upload id, the account, the expected sha256 and the expected
  compressed bytes. The body is strict `multipart/form-data` — exactly one `policy` field, then
  `file` last, filename `package.tar.gz`, type `application/vnd.orca.skill+tar+gzip`; fields after
  the file or a repeated file part are refused. The archive streams into `skills/quarantine/`; the
  actual size and sha256 are recomputed and a mismatch marks the upload failed
  (`skill_package_upload_mismatch`, or `skill_package_compressed_size_limit` past 40 MiB). The
  verified bytes are promoted to `quarantine/<uploadId>/<sha256>.tar.gz` _before_ the receipt
  commits and the promotion is idempotent by content hash, so a crash between the two leaves an
  upload that retries with the same policy, never a consumed receipt without bytes or an orphan. A
  replay of the same policy is verified and discarded (the stored quarantine is never rewritten or
  removed), so a client that lost the upload response can retry; mint replay returns the stored
  policy verbatim — same URL, same expiry — and re-checks the quota.
- **Finalize.** The server does not trust any client digest. It streams the quarantined archive,
  gunzips it under a 40 MiB output cap, parses the tar itself and refuses absolute paths, `..`, NUL,
  non-zero bytes after a name/prefix NUL, backslashes, over 1024 bytes, deeper than 16 segments,
  case-folded collisions, duplicate names, OS metadata entries and any entry that is not a regular
  file. Tar entries must match the manifest exactly (no extras, no missing files, equal sizes and
  mode bits); every file sha256, identity sha256, skill digest and the bundle digest are recomputed;
  `SKILL.md` is required per skill and its frontmatter name must equal the manifest name, resolved
  the way the installer's discovery resolves it (quoted values trimmed, an empty name falling back
  to the first heading), with duplicate `name:` keys refused outright; ids and names must be unique
  and not Windows-reserved, and the derived package name must satisfy the package grammar (so a
  legacy `legacy-` name is a coded 400, not a 500 at insert). Caps are applied to the real stream: 40 MiB
  compressed, 40 MiB decompressed, 32 MiB payload, 4 MiB per file, 512 files, 1 MiB per manifest
  JSON. The archive is authoritative for `packageId`/`versionId` (route 1 carries none): an existing
  package must be owned by the caller, the name must be unique among live packages, and neither id
  may be reused; anything else is a coded `409`. Every refusal that needs the package id is decided
  before the first write, so a refusal can never leave an empty live package. Bytes are hard-linked
  into a content-addressed key _before_ the version row commits, under an advisory lock shared with
  the blob sweeper, and the quarantine copy is removed only after the commit: a crash in between
  leaves the upload retryable, and a failure leaves no version and releases the reservation.
- **Storage.** `SKILL_STORAGE_ROOT` (default `skills/` under `ARTIFACTS_DIR`) holds
  `blobs/<first two hex>/<sha256>.tar.gz` and `quarantine/<uploadId>`. Version rows are immutable
  (a trigger rejects `UPDATE`; the runtime role also has no `UPDATE` grant). Blobs are swept only
  when no live version references them and every grant minted before the package's deletion has
  expired; the tombstone timestamp is taken after the delete commits and the unlink re-checks for a
  live version inside the same transaction that holds the publish's advisory lock, so a concurrent
  publish can never lose its blob. Upload expiry, quarantine cleanup and the blob sweep run hourly
  and daily; a refused upload's quarantine file is removed only by that sweep, never by another
  request.
- **Quota.** `SKILL_MAX_PACKAGES_PER_ACCOUNT` (100) and `SKILL_MAX_BYTES_PER_ACCOUNT` (1 GiB).
  Minting reserves the declared bytes and a package slot transactionally against the account row;
  finalize settles the actual bytes and releases on failure or expiry. Exceeding either answers
  `413 skill_package_storage_quota_exceeded`, never a 500.
- **Lifecycle.** Delete package = revoke its shares, tombstone the row, sweep unreferenced blobs.
  Delete share = set `revoked_at`; the row is never erased. Tombstoned package and share ids are
  never reused, and a deleted package's name becomes free again while its old id stays reserved.
- **Anonymity.** Share ids are 192 random bits; no token is accepted on routes 8, 9 and 13; those
  answers are `Cache-Control: no-store`. Missing, revoked, deleted and expired shares are one
  identical `404 {code:'skill_share_not_found'}`, and route 9 resolves the current target under
  shared locks taken in one order — account, then package, then share — so a stale `versionId` is
  `409 skill_grant_target_moved` instead of a grant for arbitrary bytes, grant issuance cannot
  deadlock with a package delete, and the grant is signed before its transaction commits, so a
  revocation that commits first can never be followed by a signature. Request logs keep only the
  path shape (`/v1/skill-shares/:id`, `/v1/skill-grants/:id`); the identity and artifact proxy logs
  rewrite capability segments and signed policy queries to a placeholder and drop credential
  headers, `Referer` and source addresses; anonymous throttling keys a memory-only salted hash of
  the source.
- **Route 10** lists live owned shares only, newest first. The client's owned-share type has no
  revoked field, so a revoked share is omitted rather than shown as a live link; the row stays for
  the audit trail. It is unpaged by contract.
- **Share links.** `GET /skills/share/{id}` serves a static page telling the reader to open the link
  in Kairo; it never resolves or echoes the capability.

Coded refusals the client understands: `skill_package_name_taken`, `skill_package_id_conflict`,
`skill_package_version_conflict`, `skill_package_compressed_size_limit`,
`skill_package_expanded_size_limit`, `skill_package_total_size_limit`,
`skill_package_file_size_limit`, `skill_package_storage_quota_exceeded`,
`skill_package_archive_invalid`, `skill_package_upload_mismatch`, `skill_grant_target_moved`,
`skill_version_not_found` (also for an inaccessible share pin, which is a `404`), `skill_upload_*`,
`skill_package_not_found`, `skill_share_not_found`, `skill_grant_not_found`, and
`skill_package_name_free` (route 6 only, where a 404 is a normal answer). An unmatched skill path
while the feature is on also answers a coded `404`, and an upload id that cannot be a UUID never
reaches the uuid column.

## Connector (phase 3)

All connector routes take `Authorization: Bearer <connector token>`, whose `(sub, mid)` scopes every
row. Request bodies are capped at 1 MiB with a `Content-Length` pre-check and a streaming limit, so
a chunked body is refused with `413` before it is buffered. `hello` and `poll` also have a small
per-machine token bucket and answer `429` with `Retry-After` when it is empty.

| Method | Path                    | Behaviour                                                        |
| ------ | ----------------------- | ---------------------------------------------------------------- |
| PUT    | `/v1/connector/hello`   | Replace the snapshot atomically; one `helloRev` bump per hello   |
| POST   | `/v1/connector/poll`    | Held poll; at most 20 deliveries and 8 MiB                       |
| POST   | `/v1/connector/acks`    | `received` stops the lease; `done` settles (first `done` wins)   |
| POST   | `/v1/connector/events`  | Keep only the `snapshot` high-water mark per `helloRev`          |
| POST   | `/v1/connector/replies` | Accept settlement fields only and answer `{status:'queued'}`     |
| POST   | `/v1/connector/actions` | `{ok:false, refusal:'unsupported', message}`                     |
| GET    | `/v1/connector/work`    | `{v:1}`: this cloud takes a host's work for the console          |
| PUT    | `/v1/connector/work`    | A host's work, whole or changed since the last report (ADR-0012) |
| POST   | `/v1/connector/chat`    | A chat someone has open, and each change to it; kept in memory   |

**Queue contract.** Per conversation the head is the lowest `queued` `seq`; a leased-but-unreceived
head hands out nothing, while `received` releases the next row and `done` settles. The head rule is
deliberate: the client never carries `seq`, so it relies on one outstanding delivery per
conversation. Rows the 8 MiB poll cap withholds are released immediately, and a payload the cloud
cannot parse is settled `expired` with `{refused:'unsupported'}` and audited. Enqueue and the lease
reject a source or trigger the machine's hello did not list. Idempotency is
`INSERT … ON CONFLICT DO NOTHING`, and a full queue is a distinct `full` outcome, not a duplicate.

**Console actions (ADR-0014).** `POST /admin/api/actions` queues one listed action for one of the
person's own hosts, and `GET /admin/api/actions` says how the latest ones went. The host takes them only while
their group's switch is on in its Kairo, under **Settings**, then **Bots**: **Allow changes from Kairo
Cloud** for bots and automations, **Allow pull requests and issues from Kairo Cloud** for the rest.

**Open chats.** `GET /admin/api/chat?machine=&bot=&chat=` streams one chat to a page. It asks the host
through the same queue, and the host answers on `POST /v1/connector/chat` until the cloud says that
nobody has the chat open any more. One process passes chats on in memory, so run one.

**Known limitation — stale hello.** Hellos have no client instance counter, so a retired process's
late hello can replace the current snapshot and force a `409`/re-hello cycle. `replaceHello` bumps
`helloRev` exactly once per accepted hello; the protocol has no field to fence the older snapshot,
and v1 accepts the risk rather than inventing one.

## GitHub webhook (phase 4b)

`POST /webhooks/github` takes GitHub's raw body with no bearer. It verifies `X-Hub-Signature-256`
(HMAC-SHA256, constant time) before parsing, refuses a body over 5 MiB with `413`, and answers `401`
for a bad signature. A per-IP token bucket (`429` + `Retry-After`) and a cap on concurrent body
buffers bound an unauthenticated flood; unsigned and oversized rejections are counted and logged at
most once per reason per interval, never written as an audit row per attempt. `ping` and
`installation`/`installation_repositories` lifecycle events answer `204`; lifecycle events only
update installations a connect trip already bound and never enqueue. An unknown or suspended
installation answers `204` with no row.

A signed event is reduced to the fields the contract needs, matched with the shared
`matchesTrigger` against the account's stored `host_triggers`, and queued as a `trigger` delivery
for each rule's host. The signed-content key (`<object id>:<action>:<sha or review/comment id>`, one
key per failing head SHA for CI) is the `event.key` and the `webhook_deliveries` primary key, so a
redelivery or a replayed body with a fresh `X-GitHub-Delivery` cannot enqueue twice. The dedupe row
and its deliveries commit in one transaction; a queue failure rolls both back and answers `503` so
GitHub retries. A sender who is neither the oldest linked user nor a member listed for the
installation in a hello may only reach a rule whose `from` names them.

## Accounts (operator CLI)

Accounts are created by an operator, never by public sign-up. Passwords and TOTP secrets are read
from stdin, never from argv:

```sh
node dist/cli/account.js create --email owner@example.test --password-stdin --totp-stdin
node dist/cli/account.js reset-password --email owner@example.test --password-stdin
node dist/cli/account.js disable --email owner@example.test
node dist/cli/account.js list
```

TOTP is mandatory. With `--totp-stdin` the first stdin line is the password and the second the
base32 secret; without it a secret is generated and printed once together with its `otpauth://`
URI. `reset-password` and `disable` revoke the account's refresh-token families; `disable` also
revokes its machines.

## Run locally

Commands run from `cloud/` unless noted.

```sh
pnpm install
pnpm --filter @kairo-cloud/app build

# A throwaway database:
docker run -d --rm --name kairo-pg -e POSTGRES_PASSWORD=dev -e POSTGRES_USER=kairo \
  -e POSTGRES_DB=kairo -p 127.0.0.1:5432:5432 postgres:17.12-alpine

export DATABASE_URL=postgres://kairo:dev@127.0.0.1:5432/kairo
export PUBLIC_BASE_URL=http://127.0.0.1:8080
export TRUSTED_PROXY_HOPS=0          # direct run: no proxy, ignore X-Forwarded-For
export SESSION_SIGNING_KEY_ID=dev-1
# Base64 PKCS8 DER of an EC P-256 key (the service refuses to boot on malformed material):
export SESSION_SIGNING_KEY="$(node -e "console.log(require('node:crypto').generateKeyPairSync('ec',{namedCurve:'P-256'}).privateKey.export({format:'der',type:'pkcs8'}).toString('base64'))")"
export TOKEN_ENCRYPTION_KEY="$(openssl rand -base64 32)"

pnpm --filter @kairo-cloud/app migrate          # apply migrations
pnpm --filter @kairo-cloud/app build            # dist/, including dist/cli/account.js
pnpm --filter @kairo-cloud/app dev              # tsx watch, or `start` for the built output
curl -s 127.0.0.1:8080/readyz
```

The signing key can also be rotated with an overlapping previous key
(`SESSION_SIGNING_KEY_PREVIOUS[_ID]`); retire the **previous** key with
`SESSION_SIGNING_KEY_PREVIOUS_NOT_AFTER`, and a retired key is never served again. The service
refuses to sign with a current key whose `not_after` has passed. A full manual sign-in → session → refresh → connector-token run is
documented in [`cloud/docs/kc-001/identity-manual-flow.md`](../../docs/kc-001/identity-manual-flow.md).

Every variable is listed with its rules in [`.env.example`](.env.example). Startup fails with the
full list of problems when the configuration is invalid; secret values are never printed, only
whether each is present.

## Migrations

```sh
pnpm --filter @kairo-cloud/app migrate --dry-run   # print the plan, change nothing
pnpm --filter @kairo-cloud/app migrate             # apply pending files
docker compose run --rm migrate node dist/db/migrate.js --dry-run   # same, inside Compose
```

- Files live in `migrations/` as `NNNN_lower_snake.sql`, applied in numeric order, each in its own
  transaction, and recorded in `schema_migrations(version, name, checksum, applied_at)`.
- **Forward-only.** Never edit a file that has been applied anywhere; add the next number. The
  runner refuses to continue when an applied file's SHA-256 changed, or when the database holds a
  version this build does not ship.
- Running it twice is safe: applied files are skipped, and concurrent runners serialize on an
  advisory lock.
- A file runs inside a transaction, so it cannot use `CREATE INDEX CONCURRENTLY` or its own
  `BEGIN`/`COMMIT`.

## Retention

Two sweeps with different privileges. The app's daily interval prunes expired authorization codes,
expired refresh tokens (including their encrypted grace value), expired host-key nonces, expired
GitHub pending links and webhook dedupe rows older than 30 days; it never touches `audit_events`.
The owner-run one-shot prunes `audit_events` older than 90 days (a fixed constant in
`src/maintenance/retention.ts`) and prints rows removed per table:

```sh
pnpm --filter @kairo-cloud/app build
DATABASE_URL=postgres://owner:...@127.0.0.1:5432/kairo \
  pnpm --filter @kairo-cloud/app maintenance
# or inside Compose, as the owner:
docker compose --profile maintenance run --rm maintenance
```

The runtime role has `INSERT` only on `audit_events` and no `EXECUTE` on any prune helper (migration
`0009` drops the `0008` function), so the app has no path to delete audit rows.

## Health

| Path       | Answers                                                                                                                                                                                                                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/healthz` | `200 {status:'ok'}` while the process serves requests. No database access.                                                                                                                                                                                                                                |
| `/readyz`  | `200 {ready:true}` when the database answers, its newest applied migration equals the newest file in the image and the core tables exist; otherwise `503 {ready:false}`. The reason, observed/expected migration versions and any missing tables are logged, never returned to an unauthenticated caller. |

The image's `HEALTHCHECK` uses `/healthz`. A reverse proxy or orchestrator should route traffic on
`/readyz`. Probe requests are logged at `debug`; all others at `info` with method, path (no query
string), status, duration, request id and `authorization: present|absent`. No other header is
logged.

## Test

```sh
pnpm --filter @kairo-cloud/app test
pnpm --filter @kairo-cloud/app typecheck
```

`src/db/migrate.postgres.test.ts`, `src/db/app-role.postgres.test.ts`,
`src/identity/identity.postgres.test.ts`, `src/connector/connector.postgres.test.ts`,
`src/github/github-service.postgres.test.ts`, `src/webhooks/github-webhook.postgres.test.ts`,
`src/artifacts/artifacts.postgres.test.ts` and `src/index.shutdown.postgres.test.ts` exercise the
real migrations, the restricted app role, identity endpoints, connector queue, GitHub links, webhook
ingest, artifact upload/paging/limits and a held-poll shutdown against PostgreSQL when
`TEST_DATABASE_URL` is set, inside throwaway schemas they drop afterwards; without the variable they
are skipped. The artifact suite writes blobs to a `mkdtemp` directory it removes afterwards.

```sh
TEST_DATABASE_URL=postgres://kairo:dev@127.0.0.1:5432/kairo pnpm --filter @kairo-cloud/app test
```

## Protocol end-to-end harness

`node scripts/e2e-protocol.mjs` (or `pnpm --filter @kairo-cloud/app e2e`) drives the whole client
path against the real process and a disposable database: migrations, the operator CLI, the desktop
authorize page with a TOTP code, the PKCE session exchange, an Ed25519 connector-token proof, a
GitHub App connect trip against a local fake, a hello with a trigger rule, a signed
`pull_request.opened` webhook, the trigger poll, a second machine's isolation, an app restart
mid-lease, the `done` ack, and the duplicate-webhook dedupe. It prints a PASS/FAIL table with the
status codes and ids it observed, and exits non-zero when a step fails or is skipped.

It needs `pnpm install` in `cloud/` and Node 24+. With no `KAIRO_E2E_PG_URL` it starts a throwaway
`postgres:17-alpine` container and removes it afterwards; with it set, it creates and drops a
temporary database on that server:

```sh
KAIRO_E2E_PG_URL=postgres://user:pass@127.0.0.1:5432/postgres \
  pnpm --filter @kairo-cloud/app e2e
```

`KAIRO_E2E_KEEP=1` keeps the database and container and prints how to reach them. `--break=signature`
and `--break=ack` deliberately corrupt those steps to prove the harness fails. The harness is not
part of `pnpm test`, and it makes no network calls outside `127.0.0.1`: GitHub OAuth and its API are
a local fake.

## Container

The build context is `cloud/`:

```sh
docker build -f apps/kairo-cloud/Dockerfile -t kairo-cloud:local .
docker buildx build --platform linux/arm64 -f apps/kairo-cloud/Dockerfile -t kairo-cloud:arm64 --load .
```

The base image is pinned to a multi-arch index digest. The runtime layer runs as `node`, has no
package manager or build toolchain, and contains only `dist/`, `migrations/` and production
dependencies.

### Compose

`compose.yaml` is the production stack: Caddy on 80/443, the app and PostgreSQL unpublished,
one-shot `migrate`, an on-demand `backup` profile and an owner-run `maintenance` profile.
`compose.dev.yaml` is the no-TLS development stack that publishes the app on `127.0.0.1:8080`.

```sh
cp .env.example .env      # replace every placeholder; the service refuses to start otherwise

# Production (Caddy needs a real hostname with DNS and ports 80/443)
docker compose up -d --build
docker compose ps         # migrate: exited (0); app, postgres and caddy: running/healthy

# Development only
docker compose -f compose.dev.yaml up -d --build
```

The production file starts PostgreSQL, waits for it to be healthy, runs `migrate` through
`scripts/migrate-once.sh`, and starts `app` only when that exited 0. Caddy obtains the certificate
for `KAIRO_CLOUD_HOST`; only it publishes ports. Every service has log rotation and a memory limit
that fits a 4 GB VM.

Backup and restore are one-shot containers built from `Dockerfile.backup`:

```sh
docker compose --profile backup run --rm backup
# Restore runs where the age identity is, not on the server; see cloud/docs/deployment.md.
```

Upgrade: pull or build the new image, `docker compose run --rm migrate`, then
`docker compose up -d --no-deps app caddy`; keep the previous image tag for rollback. A rollback
cannot undo an applied migration; an older image against a newer schema reports
`database_ahead_of_build` on `/readyz`. The full runbook, including backups, the restore drill,
firewall and troubleshooting, is [`cloud/docs/deployment.md`](../../docs/deployment.md).

## Operational invariants

- **Migrations are forward-only** and are never edited after they are applied.
- **One app instance per database in v1.** The service is designed and tested for a single
  instance; running more than one against the same database is unsupported until a later phase
  says otherwise.
- Secrets come from the environment only. TOTP secrets are stored encrypted with
  `TOKEN_ENCRYPTION_KEY`; GitHub user tokens are not stored at all.
- SIGTERM/SIGINT wake held polls (abort + notifier close), stop accepting connections, drain
  in-flight requests, close the pool, and exit 0; `SHUTDOWN_TIMEOUT_MS` (default 75 s, above the
  70 s maximum hold) is the hard limit. Compose's `stop_grace_period` is 90 s.
- The app runs as `kairo_app`: DML only, no DDL, `INSERT` only on `audit_events` and no path to
  delete audit rows. The backup container runs as `kairo_backup`: `SELECT` on every table including
  `audit_events`, no DML and no DDL. Migrations run as the owner role in the one-shot `migrate`
  service; the owner credential never reaches the app or the backup container.
- The app's daily retention interval is the only scheduler (one instance per database) and it never
  prunes audit rows; audit retention is the owner-run `maintenance` one-shot.
