# Deploying Kairo Cloud

Runbook for one ARM64 Ubuntu VM running Docker Compose. It covers a fresh install, verification,
backups, a restore drill, upgrades and rollback. It does not create DNS records or cloud
resources, and it does not replace Sencho's own documentation.

The stack is in [`cloud/apps/kairo-cloud`](../apps/kairo-cloud):

| Service       | Role                                                                         |
| ------------- | ---------------------------------------------------------------------------- |
| `caddy`       | Public 80/443, automatic HTTPS, HSTS, 45 MB body cap, JSON error shape       |
| `app`         | Node 24 service as `kairo_app` (no DDL), `/healthz` healthcheck              |
| `postgres`    | PostgreSQL 17, owner role, named volume, no published port                   |
| `migrate`     | One-shot forward-only migrations as the owner; `app` waits for exit 0        |
| `backup`      | One-shot `pg_dump` as `kairo_backup` (read-only) + `age`, `--profile backup` |
| `maintenance` | One-shot audit pruning as the owner, `--profile maintenance`                 |
| `watchdog`    | One-shot readiness and alert check, `--profile monitor`                      |

Only Caddy publishes ports. `postgres` lives on an internal network with no gateway; the app is on
that network and on the edge network, which is also its only egress path to GitHub. Three roles:
`POSTGRES_USER` owns the database and runs migrations; `kairo_app` is the runtime DML role;
`kairo_backup` may only read, so a dump includes `audit_events` while a stolen backup credential
cannot write.

## 1. Prerequisites

- Ubuntu 24.04 LTS ARM64, 2 vCPU, 4 GB RAM, 40 GB disk, static public IPv4.
- A DNS `A` record (and `AAAA` if the VM has a public IPv6 address) for the deployment hostname,
  created **before** the first start. Caddy needs port 80 for the ACME challenge and 443 to serve.
- SSH access with an admin key. Time synchronisation (`systemd-timesyncd` is enabled by default).
- No inbound database access: PostgreSQL is never published.

The Compose limits fit the VM: PostgreSQL 1 GB, app 1 GB, Caddy 128 MB, and 256–512 MB for the
one-shot migrate/backup containers.

### Firewall

```sh
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from <ADMIN_IP> to any port 22 proto tcp comment 'admin ssh'
sudo ufw allow 80/tcp comment 'ACME and HTTP redirect'
sudo ufw allow 443/tcp comment 'HTTPS'
sudo ufw allow 443/udp comment 'HTTP/3'
sudo ufw enable
sudo ufw status numbered
```

### Docker Engine and Compose plugin

```sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"   # log out and back in
docker compose version
```

Backups and migrations use `age`, `pg_dump`, `psql` and `sha256sum` inside containers; they do not
need to be installed on the VM. For the restore drill, the operator workstation needs `age`,
`sha256sum`, `ssh`/`scp`, and the PostgreSQL **17** client tools (`psql`, `pg_restore`,
`createdb`) so the archive version matches the server. Ubuntu 24.04's default client is 16; install
17 from the PostgreSQL PGDG repository if your archive tools are older.

## 2. Get the code

```sh
sudo mkdir -p /opt/kairo && sudo chown "$USER" /opt/kairo
git clone https://github.com/Studio-Saelix/kairo.git /opt/kairo
cd /opt/kairo
git checkout <release-tag-or-commit>
cd cloud/apps/kairo-cloud
```

Nothing is built yet: the first build interpolates `.env`, so configure it next.

## 3. Configure `.env`

```sh
cd /opt/kairo/cloud/apps/kairo-cloud
umask 077
cp .env.example .env
chmod 600 .env
```

Edit `.env`. At minimum set:

- `KAIRO_CLOUD_HOST` — hostname only, no scheme or path.
- `PUBLIC_BASE_URL` — `https://` plus the same hostname.
- `KAIRO_ARTIFACTS_HOST` — a **different** hostname for published artifact pages, with DNS pointing
  at this VM. Caddy obtains a second certificate for it.
- `KAIRO_ARTIFACTS_PUBLIC_URL` — `https://` plus that artifact hostname. It must differ from
  `PUBLIC_BASE_URL`: the sign-in cookie is `Path=/`, so uploader HTML never shares its origin. The
  app refuses `/a/*` on the identity host and `/v1/artifacts` on the artifact host.
- `POSTGRES_PASSWORD` — `openssl rand -hex 24` for the owner role. It is URL-safe because it is
  embedded in the migrate `DATABASE_URL`.
- `KAIRO_APP_PASSWORD` — `openssl rand -hex 24` for `kairo_app`, the restricted runtime role. The
  app gets this one, never `POSTGRES_PASSWORD`.
- `KAIRO_BACKUP_PASSWORD` — `openssl rand -hex 24` for `kairo_backup`, the read-only dump role. Only
  the one-shot backup container gets it.
- `TRUSTED_PROXY_HOPS=1` — exactly one proxy (Caddy) is in front. The Compose file reads this value
  and defaults to `1`. Use `0` only if the app is reached directly; `0` ignores `X-Forwarded-For`
  and keys rate limits on the socket address.
- `SESSION_SIGNING_KEY` — base64 PKCS8 DER of an EC P-256 key:
  ```sh
  openssl ecparam -name prime256v1 -genkey -noout \
    | openssl pkcs8 -topk8 -nocrypt -outform DER | base64 -w0
  ```
  `SESSION_SIGNING_KEY_NOT_AFTER` belongs to the **previous** key only. The service refuses to sign
  with a current key past its deadline, so never retire the key that is still current.
- `TOKEN_ENCRYPTION_KEY` — `openssl rand -base64 32`.
- `GITHUB_WEBHOOK_SECRET` — `openssl rand -base64 48` once the GitHub App exists.
- `BACKUP_AGE_RECIPIENT` — an `age1…` public key. Keep the identity file off the VM.
  ```sh
  # On the operator workstation, once:
  age-keygen -o ~/kairo-backup.key
  sed -n 's/^# public key: //p' ~/kairo-backup.key   # paste only the age1… value
  ```
- `KAIRO_CLOUD_IMAGE` — the tag built or pulled below.

The service refuses to start on a missing or malformed value and lists every problem without
printing a secret. `docker compose config --quiet` validates the Compose file and interpolation.

**Database roles.** `POSTGRES_USER` owns the database and is used only by the one-shot `migrate`
and `maintenance` services. The init hook [`initdb/10-kairo-roles.sh`](../apps/kairo-cloud/initdb/10-kairo-roles.sh)
creates **roles only** — `kairo_app` and `kairo_backup` with `CONNECT` and schema `USAGE`. Every
table privilege lives in migrations: `0008` gives the app DML with `INSERT` only on `audit_events`
and no ledger writes, and `0009` gives the backup role `SELECT` on every table (including
`audit_events`) and nothing else. Because the init script never grants table privileges, re-running
it cannot undo the role separation.

Init hooks run only on a fresh `pgdata`. On an existing volume, run the same role-creation script
once and then migrate. Nothing is re-granted: migrations that already applied are skipped, and the
script only creates/updates the two roles.

```sh
docker compose exec -T postgres sh /docker-entrypoint-initdb.d/10-kairo-roles.sh
docker compose run --rm migrate
```

## 4. Build the images

Build the multi-arch image on the VM (about 5–10 minutes on 2 vCPU), or pull a pinned image from
your registry and skip the build:

```sh
# Build locally as kairo-cloud:<tag> (--load puts it in the local image store)
docker buildx build --platform linux/arm64 --load \
  -f Dockerfile -t kairo-cloud:<tag> ../..
docker compose build backup

# Or use a published, pinned tag in .env:
# KAIRO_CLOUD_IMAGE=registry.example/kairo-cloud:<tag>
```

`app` and `migrate` share `KAIRO_CLOUD_IMAGE`; the backup tooling uses
`KAIRO_CLOUD_BACKUP_IMAGE`. The previous app tag stays on the VM after an upgrade; that is the
rollback image.

## 5. First start

```sh
cd /opt/kairo/cloud/apps/kairo-cloud
docker compose up -d --build     # or `docker compose up -d` after pulling a pinned image
docker compose ps
docker compose logs migrate
```

Expected: `migrate` exits `0`, `postgres` and `app` are `healthy`, `caddy` is `running`.
`caddy` obtains the certificate on first request; watch it with `docker compose logs -f caddy`.

Create the first operator account once migrations have finished (TOTP is mandatory; the secret is
printed once if you do not pass `--totp-stdin`):

```sh
docker compose run --rm -T app \
  node dist/cli/account.js create --email owner@example.com --password-stdin
```

## 6. Verify

```sh
HOST=$(grep '^KAIRO_CLOUD_HOST=' .env | cut -d= -f2-)
curl -fsS "https://$HOST/healthz"
curl -fsS "https://$HOST/readyz"
curl -sSI "https://$HOST" | grep -iE 'strict-transport-security|x-content-type-options'
```

A sign-in page is a `200` HTML response when the OAuth parameters are valid. The desktop uses the
same request; this is a smoke test, not a login:

```sh
AUTH="https://$HOST/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code"
AUTH="$AUTH&redirect_uri=http%3A%2F%2F127.0.0.1%3A53682%2Fauth%2Fcallback"
AUTH="$AUTH&scope=openid%20profile%20email%20offline_access&nonce=smoke&state=smoke"
AUTH="$AUTH&code_challenge=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&code_challenge_method=S256"
AUTH="$AUTH&local_profile_id=smoke"
curl -fsS -o /dev/null -w '%{http_code}\n' "$AUTH"   # 200
```

`/healthz` touches only the process and answers `{status:'ok'}`. `/readyz` answers
`{ready:true}` or `{ready:false}` only: the reason, the observed/expected migration versions and any
missing core table are logged by the app (the response never discloses them). It returns `200` only
when the database is reachable, its newest applied migration matches the image **and** the core
tables exist, so a structurally broken restore fails readiness. Put `/readyz` behind load-balancer
or Sencho health checks.

`TRUSTED_PROXY_HOPS` is the proxy rule: one Caddy in front → `1`; the app reached directly → `0`
(ignore `X-Forwarded-For`, key rate limits on the socket address).

### The console (`/admin`)

The console is served by the same app on the identity origin, never on the artifacts origin.
`pnpm build` bundles its pages into `dist/console-client`, and the app refuses to start without them.
Caddy needs no change: `https://<KAIRO_CLOUD_HOST>/admin` is the entry point and redirects to
`/admin/login` when there is no live session. Sign-in reuses the existing authorize page and needs
the account's password and a current TOTP code. `AUTH_ALLOWED_CLIENT_IDS` must include
`kairo-console` (the default is `orca-desktop,kairo-console`); the console client may use exactly
one callback, `<PUBLIC_BASE_URL>/admin/callback`.

The browser holds `__Host-kairo-console` (HttpOnly, Secure, `Path=/`, SameSite=Strict) and the
server holds a `console_sessions` row tied to a `session_families` row. It expires after 12 hours.
The token rotates on a schedule, not on every request: `CONSOLE_TOKEN_ROTATE_AFTER_MS` (default
600000, 10 minutes) after issue the next authenticated request mints a replacement, and between
rotations the same cookie is accepted with no `Set-Cookie`, so a page may fan out across the read
API. A replaced hash stays accepted for 60 seconds so a request already in flight with the old
cookie still succeeds. A replay after that grace is refused, and a second replay revokes the
session. End the session with the console's sign-out, by disabling the account
(`node dist/cli/account.js disable`, which revokes the account's families and machines), or by
revoking every live console session for the account and their families:

```sh
docker compose exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
  UPDATE console_sessions SET revoked_at = now()
   WHERE account_id = '<account-uuid>' AND revoked_at IS NULL;
  UPDATE session_families SET revoked_at = now()
   WHERE id IN (SELECT family_id FROM console_sessions WHERE account_id = '<account-uuid>');
"
```

`IN (SELECT …)` is deliberate: an account can hold several live sessions (one family per sign-in,
for example two browsers), and `id = (SELECT …)` fails as soon as that subquery returns more than
one row.

Deployment-wide data has no owning account, so `CONSOLE_OPERATOR_ACCOUNT_IDS` (comma-separated
account ids) gates readiness and the rejection counters. Leave it empty and those endpoints answer
`403 {"error":"operator_only"}` for every account, and the shell omits their panels. A role column
on `accounts` replaces the list when the owner settles the operator model. Separately, the daily
retention sweep deletes expired and revoked `console_sessions` rows, and the table stores no client
IP at all.

Every non-GET needs `X-Kairo-CSRF` (the shell's `meta[name=csrf-token]`) and an `Origin` equal to
`PUBLIC_BASE_URL`. The two destructive actions (`POST /admin/api/artifacts/:slug/delete`,
`POST /admin/api/machines/:machineId/revoke`) resolve the target before a fresh TOTP in `totp` is
verified, so a stale slug or id returns `404` without spending the code; a stale or replayed code is
still rejected. Console responses carry the design's CSP and `no-store`; the artifacts origin
answers `/admin` with `404`, and its Caddy site only proxies `/a/*`.

## 7. Backups

Backups are encrypted with `age` before they touch disk. Only the public recipient is on the VM.
The backup container connects as `kairo_backup`, which may `SELECT` every table — including
`audit_events` — and has no DML or DDL, so a dump is complete and a stolen backup credential cannot
write. The app role is deliberately **not** the dump identity: it cannot read `audit_events`, so
`pg_dump` as `kairo_app` aborts with `permission denied for table audit_events`.

```sh
cd /opt/kairo/cloud/apps/kairo-cloud
mkdir -p backups && chmod 700 backups
# The backup container runs as uid/gid 1000 (same as the app). On Ubuntu the deploy user is 1000;
# if yours differs, hand the directory to 1000:1000 so it stays 0700.
sudo chown 1000:1000 backups
docker compose --profile backup run --rm backup
ls -lh backups
```

Each run writes `kairo-YYYYMMDDTHHMMSSZ.dump.age` and a `.sha256` beside it. Retention is 30 daily
dumps plus the last dump of each of the most recent 12 months (`BACKUP_KEEP_DAILY`, or `--keep N`).
A failed `pg_dump` or `age` exits non-zero, removes the partial file and leaves earlier dumps
untouched; the next run also deletes stale `*.partial` files left by a killed process.

Schedule it daily with cron (adjust the path and time):

```cron
15 3 * * * cd /opt/kairo/cloud/apps/kairo-cloud && docker compose --profile backup run --rm backup >> "$HOME/kairo-backup.log" 2>&1
```

### Artifact blobs

An artifact's metadata lives in PostgreSQL but its bytes live on the `artifacts` volume, so a dump
alone would restore links to missing files. Each run therefore also writes
`kairo-YYYYMMDDTHHMMSSZ.artifacts.tar.age` from the volume, encrypted to the same recipient and with
its own `.sha256`. Restore the dump and the archive **from the same timestamp**:

```sh
# database, as usual
docker compose --profile backup run --rm backup /scripts/restore.sh \
  /backups/kairo-20261201T030000Z.dump.age --database kairo_restored

# blobs, into an empty directory or the volume mount point
docker compose --profile backup run --rm backup /scripts/restore-artifacts.sh \
  /backups/kairo-20261201T030000Z.artifacts.tar.age --target /artifacts-restore --force
```

`restore-artifacts.sh` verifies the checksum before decrypting and refuses a non-empty target without
`--force`, so a truncated archive cannot half-extract over live blobs. The archive preserves the
`<account>/<slug>/v<N>/` layout, so extracting it into the artifacts volume directory is enough.

### Retention sweep

Two sweeps with different privileges:

- **The app's daily interval** (one app instance per database) prunes expired authorization codes,
  expired refresh tokens and their used-token ciphertext, expired host-key nonces, expired GitHub
  pending links and webhook dedupe rows older than 30 days. It never touches `audit_events`: the
  runtime role has `INSERT` only, so the app has no delete path to the audit log.
- **The owner-run maintenance one-shot** prunes `audit_events` older than 90 days, a fixed value in
  `src/maintenance/retention.ts`; no caller or environment variable supplies it. Run it daily from
  cron or by hand after an incident:

```sh
docker compose --profile maintenance run --rm maintenance
```

```cron
30 3 * * * cd /opt/kairo/cloud/apps/kairo-cloud && docker compose --profile maintenance run --rm maintenance >> "$HOME/kairo-maintenance.log" 2>&1
```

Audit pruning is a plain `DELETE` as the owner; the `SECURITY DEFINER` function from `0008` was
removed by `0009` so a compromised app cannot call it.

Copy `backups/` off the VM regularly (`rsync`, object storage, or a backup host). The files are
encrypted, but the retention window lives on the same disk as PostgreSQL, so the copy is what makes
the backup real. Rotate `~/kairo-backup.log` with `/etc/logrotate.d/kairo-backup` or let it truncate
on a schedule.

## 8. Restore drill

The identity never goes on the VM. Restore from the operator workstation, reaching PostgreSQL
through an SSH tunnel to the container's internal address (no published port):

```sh
# 1. Copy the dump and its checksum from the VM
scp admin@<vm>:/opt/kairo/cloud/apps/kairo-cloud/backups/kairo-*.dump.age* .

# 2. Tunnel a local port to the postgres container (run in a second terminal)
PGIP=$(ssh admin@<vm> "docker compose -f /opt/kairo/cloud/apps/kairo-cloud/compose.yaml \
  ps -q postgres | xargs docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}'" \
  | awk '{print $NF}')
ssh -N -L 15432:"$PGIP":5432 admin@<vm>

# 3. Check the checksum, create an empty database and restore into it.
#    Run from a checkout of this repository; the dump sits in the current directory.
PGHOST=127.0.0.1 PGPORT=15432 PGUSER=kairo PGPASSWORD='<from .env>' \
  cloud/apps/kairo-cloud/scripts/restore.sh kairo-YYYYMMDDTHHMMSSZ.dump.age \
  --database kairo_restore_$(date -u +%Y%m%d) \
  --identity ~/kairo-backup.key
```

`restore.sh` refuses a missing or mismatched `.sha256`, refuses a non-empty target, creates the
database when absent and restores in one transaction with `--exit-on-error`. Verify the restored
copy **without repointing the live app at it**: the live service keeps serving the live database
throughout the drill, and writes made during the drill would otherwise be stranded in the copy.

```sh
cd /opt/kairo/cloud/apps/kairo-cloud
OWNER_USER=$(grep '^POSTGRES_USER=' .env | cut -d= -f2-)
RESTORED=kairo_restore_YYYYMMDD
docker compose exec -T postgres psql -U "$OWNER_USER" -d "$RESTORED" \
  -c 'SELECT max(version) FROM schema_migrations' \
  -c 'SELECT count(*) AS accounts FROM accounts'
docker compose exec -T postgres psql -U "$OWNER_USER" -d "$RESTORED" <<'SQL'
SELECT t AS missing
  FROM unnest(ARRAY['accounts', 'deliveries', 'audit_events']) AS t
 WHERE to_regclass(t) IS NULL;
SQL
```

The ledger must match the image's newest migration, the row counts must look sane and the missing
count must be `0`; `/readyz` applies the same checks, but only against the database the app is
pointed at. Do not run `docker compose up -d app` with `POSTGRES_DB=<restored>`: that leaves the live
service writing to a copy. If you must smoke-test the restored copy over HTTP, start a throwaway app
container with a different name and port on the Compose backend network, then remove it; the live
service and `.env` stay untouched. Drop the restored database when the drill is done.

## 9. Upgrade

Migrations are forward-only. Back up first, keep the previous image tag, and apply migrations
before the new app starts.

```sh
cd /opt/kairo/cloud/apps/kairo-cloud
HOST=$(grep '^KAIRO_CLOUD_HOST=' .env | cut -d= -f2-)
docker compose --profile backup run --rm backup

# Keep the current image for rollback (name it with today's date)
docker tag "$(grep '^KAIRO_CLOUD_IMAGE=' .env | cut -d= -f2-)" kairo-cloud:rollback-$(date -u +%Y%m%d)

# 1. Get the new image. `pull` only works for a registry tag; the default local tag must be built.
#    Local build (KAIRO_CLOUD_IMAGE=kairo-cloud:local):
docker compose build app migrate
#    Published tag instead (KAIRO_CLOUD_IMAGE=registry.example/kairo-cloud:<tag>):
# docker compose pull app migrate caddy

# 2. Migrate explicitly and read the output
docker compose run --rm migrate

# 3. Replace the long-running services only; migrate already ran
docker compose up -d --no-deps app caddy
docker compose ps
curl -fsS "https://$HOST/readyz"
```

## 10. Rollback

```sh
cd /opt/kairo/cloud/apps/kairo-cloud
HOST=$(grep '^KAIRO_CLOUD_HOST=' .env | cut -d= -f2-)
KAIRO_CLOUD_IMAGE=kairo-cloud:rollback-YYYYMMDD docker compose up -d --no-deps app
curl -fsS "https://$HOST/readyz"
```

A rollback cannot undo a migration. An older image against a newer schema answers `503` with
`database_ahead_of_build` in the log and never serves traffic. If the new release is incompatible,
restore the pre-upgrade backup into a separate database, point `POSTGRES_DB` at it and run that
image; do not edit applied migration files.

## 11. Logs and health

```sh
docker compose ps
docker compose logs -f app caddy postgres
docker compose logs migrate
docker compose exec caddy tail -f /data/access.log     # JSON, 14-day rotation
docker compose exec postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
journalctl -u docker --since '1 hour ago'
```

Compose writes every container's stdout to the `json-file` driver with `max-size: 10m` and
`max-file: 5` (50 MB per service). PostgreSQL data lives in the `kairo-cloud_pgdata` volume,
Caddy's certificates and access log in `kairo-cloud_caddy_data`. Nothing else is writable because
the app and Caddy root filesystems are read-only.

## 12. Troubleshooting

| Symptom                                                                                | Check                                                                                                                                                 | Fix                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/readyz` 503 with `"msg":"readiness failed","reason":"database_unavailable"`          | `docker compose ps postgres`, `docker compose logs postgres`, `docker compose exec postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'` | Start/restart postgres, free disk, check `POSTGRES_PASSWORD` matches the owner role. The app retries the pool; no restart needed if only the DB was down.                                      |
| `/readyz` 503, `"reason":"migrations_pending"` with `current`/`expected` in the log    | `docker compose logs migrate`; compare `current` with the image's newest `migrations/NNNN_*.sql`                                                      | Run `docker compose run --rm migrate`. Never edit an applied migration; add the next number.                                                                                                   |
| `/readyz` 503, `"reason":"database_ahead_of_build"`                                    | `current` is higher than `expected`; the image is older than the schema (rollback after a migration)                                                  | Roll forward to the image that shipped the migration, or restore a pre-migration backup into a separate database.                                                                              |
| `/readyz` 503, `"reason":"schema_incomplete"` with `missingTables`                     | A restore or manual change dropped a core table while `schema_migrations` still matches                                                               | Restore the missing table from a backup; do not fake the ledger.                                                                                                                               |
| `/readyz` 503, `"reason":"migrations_not_applied"`                                     | The ledger table itself is absent (empty database)                                                                                                    | Run `docker compose run --rm migrate`.                                                                                                                                                         |
| Backup exits with `permission denied for table audit_events`                           | The backup container must connect as `kairo_backup`; `docker compose config` shows `PGUSER` and `PGPASSWORD`                                          | Never point the dump at `kairo_app` (it cannot read audit) or at the owner. Re-run `docker compose run --rm migrate` so `0009` grants the backup role `SELECT`.                                |
| `maintenance` exits with `permission denied for table audit_events`                    | It must run as the owner (`--profile maintenance`), not the app role                                                                                  | Use `docker compose --profile maintenance run --rm maintenance`; the app role has no delete path to the audit log by design.                                                                   |
| Caddy returns 502 (JSON `proxy_error`)                                                 | `docker compose ps app`, `docker compose logs app`, `docker compose exec caddy wget -qO- http://app:8080/healthz`                                     | The app is down or unhealthy. Check the config error printed at startup (it lists every invalid variable). `caddy` starts before the app is ready on a cold boot and answers 502 until then.   |
| No certificate / TLS errors                                                            | `docker compose logs caddy`, DNS `A`/`AAAA`, `ufw status`, ports 80/443 reachable from outside                                                        | Point DNS at the VM first, open 80/443, remove a stale `Caddyfile` override, then `docker compose restart caddy`.                                                                              |
| GitHub webhook returns 401 or 429                                                      | The App's webhook secret vs `GITHUB_WEBHOOK_SECRET` (at least 32 bytes); `"msg":"github webhook rejected"` is aggregated per reason, not per attempt  | 401: set the same secret in GitHub and `.env`, then `docker compose up -d --no-deps app`. 429: a per-IP bucket is saturated; GitHub retries; check for a flood in the Caddy access log.        |
| App restart logs "shutdown timed out" and exits 1                                      | `docker compose logs app`; `SHUTDOWN_TIMEOUT_MS` vs `CONNECTOR_LIMITS.pollTimeoutMs`                                                                  | Keep `SHUTDOWN_TIMEOUT_MS` above 70 s (default 75 s) and Compose `stop_grace_period` above it (90 s). Held polls are woken first; a timeout here is a bug, not a quota to raise casually.      |
| Auth fails with `host_proof_stale`, JWT `invalid_token`, or certificate renewal errors | `timedatectl`, `systemctl status systemd-timesyncd`; if tokens stopped at a rotation deadline, check `SESSION_SIGNING_KEY_NOT_AFTER`                  | Correct the clock (`sudo timedatectl set-ntp true`). A current key past `not_after` refuses to sign by design; set the deadline on the previous key only and promote a live current key.       |
| Container exits with "Invalid configuration"                                           | `docker compose logs app` (the list has no secret values)                                                                                             | Fix the named variables in `.env`. Common causes: placeholder `SESSION_SIGNING_KEY`, non-URL-safe `POSTGRES_PASSWORD`/`KAIRO_APP_PASSWORD`, `PUBLIC_BASE_URL` not matching `KAIRO_CLOUD_HOST`. |
| Disk full                                                                              | `df -h`, `docker system df`, `du -sh backups`                                                                                                         | Prune old images (`docker image prune`), copy backups off-box, check retention. Never delete the `pgdata` volume to reclaim space.                                                             |

## 12a. Skill sharing

Off by default: with `SKILL_SHARING_ENABLED` unset or `0` the skill routes are not mounted, so every
`/v1/skill-*` path answers the same plain 404 as an unknown route. Set it to `1` and restart the app
to serve them.

- **Storage.** Archives live under `SKILL_STORAGE_ROOT`, default
  `<ARTIFACTS_DIR>/skills` inside the artifacts volume. They are content addressed, so the volume
  needs room for every published version until its package is deleted.
- **Quota.** `SKILL_MAX_PACKAGES_PER_ACCOUNT` (default 100) and `SKILL_MAX_BYTES_PER_ACCOUNT`
  (default 1 GiB) cap one account.
- **Schema.** Migration `0014_skill_sharing.sql` adds five `skill_*` tables. It is additive; the
  migrate service applies it on start.
- **Anonymous surface.** `/v1/skill-shares/<id>` and `/v1/skill-grants/<token>` need no account. The
  share id is the capability, so never paste one into an issue, a log or this document.
- **Logs.** The Caddy access log rewrites share ids, grant tokens and signed policy queries to
  `:redacted` and deletes address and credential fields, including `Referer`. Verify after a change:
  request a share, then `docker compose exec caddy tail -1 /data/access.log` and confirm no
  capability string appears.
- **Enable check.** With the flag on, an unknown share answers `404 {"code":"skill_share_not_found"}`
  and an owner route without a token answers `401 {"code":"invalid_token"}`. With the flag off both
  answer a plain 404. The desktop client only uses the feature in a build with Kairo Cloud compiled in.

## 13. Monitoring and alerts

Only the app and containers that can reach its Compose network can read `GET /status` and
`GET /metrics`. Both Caddy origins return `404` for these paths. On an existing installation,
`docker compose up -d` does **not** reload Caddy when only the bind-mounted `Caddyfile` changed,
because the container definition is unchanged. Restart it explicitly, then verify both public
origins before enabling the monitor:

````sh
docker compose restart caddy
curl -s -o /dev/null -w '%{http_code}\n' https://$KAIRO_CLOUD_HOST/status   # 404
``` Keep the app port unpublished in production. From the Compose project directory, run:

```sh
docker compose exec -T app wget -qO- http://127.0.0.1:8080/status
docker compose exec -T app wget -qO- http://127.0.0.1:8080/metrics
````

`/status` returns JSON and answers `503` when readiness or the aggregate query fails. Read the app
logs for the reason. `/metrics` returns Prometheus text with `kairo_ready 0` while unready and omits
database gauges it cannot evaluate. The oldest queued age includes rows awaiting the expiry sweep.
A conversation is blocked when a queued head with a current lease or an expired, uncollected head
keeps another queued delivery from being leased. `received` releases the next delivery.

Host counts describe enabled, non-revoked connector hosts that have sent a hello. The five-minute
polling window excludes a poll exactly five minutes old. The oldest poll age excludes hosts that
have never polled. Artifact bytes sum current source sizes for artifacts retained by the sweep
policy. Use `du` on the artifacts volume for disk usage including rendered pages and files awaiting
cleanup. Webhook totals and the rolling one-hour rejection window reset on app restart. The last
accepted timestamp falls back to the retained webhook ledger after a restart. Pings, unsupported
events and duplicate webhooks do not advance the accepted count.

### Schedule the watchdog

Set `ALERT_WEBHOOK_URL` in the deployment's `.env` to an HTTPS receiver that accepts JSON. The
watchdog sends `fingerprint`, `status` (`firing` or `recovered`), `message` and `details`. Check that
the receiver routes these messages to an operator. Leave the URL empty for log-only operation.

Create the private state directory once and run a manual check. The lock serializes checks so
overlapping invocations cannot send duplicate notifications. `--no-deps` lets the check report a
stopped app without starting it.

```sh
sudo install -d -m 0700 -o 1000 -g 1000 /var/lib/kairo-cloud/watchdog
sudo flock -n /var/lib/kairo-cloud/watchdog/lock docker compose --profile monitor run --rm --no-deps -T watchdog
```

Add this line to the host's root crontab. The watchdog writes one JSON line per check to the log
and exits nonzero on a failing check or failed notification. Include the log in the host's log
rotation.

```cron
* * * * * cd /opt/kairo/cloud/apps/kairo-cloud && flock -n /var/lib/kairo-cloud/watchdog/lock docker compose --progress quiet --profile monitor run --rm --no-deps -T watchdog >> /var/log/kairo-cloud-watchdog.log
```

| Fingerprint                      | When it fires                                                                                         | First check                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kairo-cloud.unready`            | Either `/readyz` or `/status` is unreachable, unready or returns unusable data                        | Check `docker compose ps app postgres migrate` and `docker compose logs --tail=100 app postgres migrate`. Check for failed migrations, storage pressure and DB connectivity.       |
| `kairo-cloud.queue_age`          | A queued delivery is older than `ALERT_QUEUE_AGE_SECONDS` (900)                                       | Check polling and blocked conversations in `/status`. On the expected bot host, check the connector logs for stale hellos, missing acknowledgements or a stopped connector.        |
| `kairo-cloud.host_silence`       | An enabled host that previously polled has been silent longer than `ALERT_HOST_SILENCE_SECONDS` (600) | Check **Hosts** in the owning account's console for the last poll. Check the host's Kairo process, network and connector sign-in. Revoke decommissioned hosts through the console. |
| `kairo-cloud.webhook_rejections` | The last hour contains more rejections than `ALERT_REJECTIONS_PER_HOUR` (50)                          | Check rejection counts by reason in `/status`, app logs and GitHub delivery history. Look for a webhook secret mismatch, a saturated rate limit or repeated ingest retries.        |

An alert repeats at most once per `ALERT_REPEAT_SECONDS` (3600). When an alerted condition clears,
the watchdog sends a recovery with the same fingerprint. It leaves queue, host and rejection
alerts open while status data is unavailable. Set `ALERT_MAINTENANCE=1` in `.env` during planned
maintenance to mute notifications while keeping the checks, log and exit codes. Remove it after
maintenance. Keep the state directory between deploys so the watchdog remembers open alerts.

## 14. Sencho

Sencho owns the lifecycle once the app is registered; this runbook only names the values to
register. Use Sencho's own documentation for the registration syntax and API—do not duplicate it
here.

| Field               | Value                                                                                                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                | `kairo-cloud`                                                                                                                                                                                   |
| Repository / branch | `Studio-Saelix/kairo` at the release tag                                                                                                                                                        |
| Project directory   | `/opt/kairo/cloud/apps/kairo-cloud`                                                                                                                                                             |
| Compose file        | `compose.yaml`                                                                                                                                                                                  |
| Health URL          | `https://<KAIRO_CLOUD_HOST>/readyz` (200 only when DB and schema match)                                                                                                                         |
| Migrate command     | `docker compose run --rm migrate`                                                                                                                                                               |
| Backup command      | `docker compose --profile backup run --rm backup`                                                                                                                                               |
| Maintenance command | `docker compose --profile maintenance run --rm maintenance`                                                                                                                                     |
| Upgrade             | get the image (`docker compose build app migrate` for the local tag, `docker compose pull` for a registry tag) → `docker compose run --rm migrate` → `docker compose up -d --no-deps app caddy` |
| Rollback            | re-run `app` with the kept `kairo-cloud:rollback-YYYYMMDD` tag                                                                                                                                  |

Enable Sencho's Docker **Container Crash Detected**, **Container OOM Kill** and **Healthcheck
failed** notifications for the long-running services. The app container healthcheck uses `/healthz`.
The watchdog also checks database and schema readiness, delivery backlog, connector polling and
webhook rejection rates while containers are running. Treat `migrate` as a precondition and alert
on a backup run that exits nonzero. Keep `backups/` out of Sencho's deploy artifact set.

Local and ARM64 verification for this runbook is recorded in
[`kc-001/deployment-evidence.md`](kc-001/deployment-evidence.md).
