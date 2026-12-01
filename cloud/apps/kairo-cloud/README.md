# Kairo Cloud

The service that replaces the hosted Orca identity, connector and GitHub backends for Kairo
(design: [`cloud/docs/kc-001/architecture.md`](../../docs/kc-001/architecture.md)). This is the
phase 1 foundation: configuration, logging, the database pool, migrations, the initial schema and
the health surface. There are no `/v1/*` routes yet; every unknown path answers
`404 {"error":"not_found"}`.

One image, one PostgreSQL database. Node 24, TypeScript, Hono, `pg`, `zod`. No imports from the
desktop app (`src/`), so the service can be extracted to its own repository later.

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
export SESSION_SIGNING_KEY="$(openssl rand -base64 32)" SESSION_SIGNING_KEY_ID=dev-1

pnpm --filter @kairo-cloud/app migrate          # apply migrations
pnpm --filter @kairo-cloud/app dev              # tsx watch, or `start` for the built output
curl -s 127.0.0.1:8080/readyz
```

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

## Health

| Path       | Answers                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| `/healthz` | `200 {status:'ok', version}` while the process serves requests. No database access.   |
| `/readyz`  | `200 {status:'ready', db:'up', migrations}` when the database answers and its newest applied migration equals the newest file in the image; otherwise `503` with `db` and `reason` (`database_unavailable`, `migrations_not_applied`, `migrations_pending`, `database_ahead_of_build`). |

The image's `HEALTHCHECK` uses `/healthz`. A reverse proxy or orchestrator should route traffic on
`/readyz`. Probe requests are logged at `debug`; all others at `info` with method, path (no query
string), status, duration, request id and `authorization: present|absent`. No other header is
logged.

## Test

```sh
pnpm --filter @kairo-cloud/app test
pnpm --filter @kairo-cloud/app typecheck
```

`src/db/migrate.postgres.test.ts` applies the real migrations to PostgreSQL when
`TEST_DATABASE_URL` is set, inside a throwaway schema it drops afterwards; without the variable it
is skipped.

```sh
TEST_DATABASE_URL=postgres://kairo:dev@127.0.0.1:5432/kairo pnpm --filter @kairo-cloud/app test
```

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

From this directory:

```sh
cp .env.example .env      # replace every placeholder; the service refuses to start otherwise
docker compose up -d --build
docker compose ps         # migrate: exited (0); app and postgres: healthy
```

Compose starts PostgreSQL, waits for it to be healthy, runs the one-shot `migrate` service, and
starts `app` only when that succeeded. PostgreSQL publishes no port. The app is published on
`127.0.0.1:8080` by default (`KAIRO_CLOUD_BIND`, `KAIRO_CLOUD_HOST_PORT`) for a reverse proxy on
the same host. All images are multi-arch, so the file runs unchanged on ARM64.

Upgrade: build or pull the new image, `docker compose up -d` (migrations run first), and keep the
previous image tag for rollback. A rollback cannot undo an applied migration; an older image
against a newer schema reports `database_ahead_of_build` on `/readyz`.

## Operational invariants

- **Migrations are forward-only** and are never edited after they are applied.
- **One app instance per database in v1.** The service is designed and tested for a single
  instance; running more than one against the same database is unsupported until a later phase
  says otherwise.
- Secrets come from the environment only. TOTP secrets are stored encrypted with
  `TOKEN_ENCRYPTION_KEY`; GitHub user tokens are not stored at all.
- SIGTERM/SIGINT stop accepting connections, drain in-flight requests, close the pool, and exit;
  `SHUTDOWN_TIMEOUT_MS` (default 10 s) is the hard limit. Compose's `stop_grace_period` is longer.
