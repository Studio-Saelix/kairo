# Deploying Kairo Cloud

Runbook for one ARM64 Ubuntu VM running Docker Compose. It covers a fresh install, verification,
backups, a restore drill, upgrades and rollback. It does not create DNS records or cloud
resources, and it does not replace Sencho's own documentation.

The stack is in [`cloud/apps/kairo-cloud`](../apps/kairo-cloud):

| Service    | Role                                                                 |
| ---------- | -------------------------------------------------------------------- |
| `caddy`    | Public 80/443, automatic HTTPS, HSTS, 6 MB body cap, access log       |
| `app`      | Node 24 service, non-root, read-only rootfs, `/healthz` healthcheck   |
| `postgres` | PostgreSQL 17, named volume, no published port                        |
| `migrate`  | One-shot forward-only migrations; `app` waits for it to exit 0        |
| `backup`   | One-shot `pg_dump` + `age`, only with `--profile backup`              |

Only Caddy publishes ports. `postgres` lives on an internal network with no gateway; the app is on
that network and on the edge network, which is also its only egress path to GitHub.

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

## 2. Get the code and image

```sh
sudo mkdir -p /opt/kairo && sudo chown "$USER" /opt/kairo
git clone https://github.com/Studio-Saelix/kairo.git /opt/kairo
cd /opt/kairo
git checkout <release-tag-or-commit>
cd cloud/apps/kairo-cloud
```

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
- `POSTGRES_PASSWORD` — `openssl rand -hex 24` (must be URL-safe because it is embedded in
  `DATABASE_URL`).
- `SESSION_SIGNING_KEY` — base64 PKCS8 DER of an EC P-256 key:
  ```sh
  openssl ecparam -name prime256v1 -genkey -noout \
    | openssl pkcs8 -topk8 -nocrypt -outform DER | base64 -w0
  ```
- `TOKEN_ENCRYPTION_KEY` — `openssl rand -base64 32`.
- `GITHUB_WEBHOOK_SECRET` — `openssl rand -base64 48` once the GitHub App exists.
- `BACKUP_AGE_RECIPIENT` — an `age1…` public key. Keep the identity file off the VM.
  ```sh
  # On the operator workstation, once:
  age-keygen -o ~/kairo-backup.key
  grep '^# public key:' ~/kairo-backup.key
  ```
- `KAIRO_CLOUD_IMAGE` — the tag built or pulled above.

The service refuses to start on a missing or malformed value and lists every problem without
printing a secret. `docker compose config --quiet` validates the Compose file and interpolation.

## 4. First start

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

## 5. Verify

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

`/healthz` touches only the process; `/readyz` returns `200` only when the database is reachable and
its newest applied migration matches the image. Put `/readyz` behind load-balancer or Sencho health
checks.

## 6. Backups

Backups are encrypted with `age` before they touch disk. Only the public recipient is on the VM.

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
dumps plus the last dump of every month (`BACKUP_KEEP_DAILY`, or `--keep N`). A failed `pg_dump` or
`age` exits non-zero, removes the partial file and leaves earlier dumps untouched.

Schedule it daily with cron (adjust the path and time):

```cron
15 3 * * * cd /opt/kairo/cloud/apps/kairo-cloud && docker compose --profile backup run --rm backup >> "$HOME/kairo-backup.log" 2>&1
```

Copy `backups/` off the VM regularly (`rsync`, object storage, or a backup host). The files are
encrypted, but the retention window lives on the same disk as PostgreSQL, so the copy is what makes
the backup real. Rotate `~/kairo-backup.log` with `/etc/logrotate.d/kairo-backup` or let it truncate
on a schedule.

## 7. Restore drill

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
database when absent and restores in one transaction with `--exit-on-error`. It prints the exact
command for the next step; run it **on the VM**:

```sh
HOST=$(grep '^KAIRO_CLOUD_HOST=' .env | cut -d= -f2-)
POSTGRES_DB=kairo_restore_YYYYMMDD docker compose up -d --no-deps app
curl -fsS "https://$HOST/readyz"
```

`POSTGRES_DB` on the command line overrides `.env` for Compose interpolation, so the app points at
the restored database without editing `.env`. `--no-deps` keeps the running PostgreSQL container
and its volume untouched. If `/readyz` reports migrations pending, run
`POSTGRES_DB=<restored> docker compose run --rm --no-deps migrate`. To return to the live database,
run `docker compose up -d --no-deps app` again with the original `.env`.

## 8. Upgrade

Migrations are forward-only. Back up first, keep the previous image tag, and apply migrations
before the new app starts.

```sh
cd /opt/kairo/cloud/apps/kairo-cloud
HOST=$(grep '^KAIRO_CLOUD_HOST=' .env | cut -d= -f2-)
docker compose --profile backup run --rm backup

# Keep the current image for rollback (name it with today's date)
docker tag "$(grep '^KAIRO_CLOUD_IMAGE=' .env | cut -d= -f2-)" kairo-cloud:rollback-$(date -u +%Y%m%d)

# 1. Pull the new image from the registry, then update KAIRO_CLOUD_IMAGE in .env.
#    If you build on the VM instead, run `docker compose build app migrate` here.
docker compose pull app migrate caddy

# 2. Migrate explicitly and read the output
docker compose run --rm migrate

# 3. Replace the long-running services only; migrate already ran
docker compose up -d --no-deps app caddy
docker compose ps
curl -fsS "https://$HOST/readyz"
```

## 9. Rollback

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

## 10. Logs and health

```sh
docker compose ps
docker compose logs -f app caddy postgres
docker compose logs migrate
docker compose exec caddy tail -f /data/access.log     # JSON, 14-day rotation
docker compose exec postgres pg_isready -U kairo -d kairo
journalctl -u docker --since '1 hour ago'
```

Compose writes every container's stdout to the `json-file` driver with `max-size: 10m` and
`max-file: 5` (50 MB per service). PostgreSQL data lives in the `kairo-cloud_pgdata` volume,
Caddy's certificates and access log in `kairo-cloud_caddy_data`. Nothing else is writable because
the app and Caddy root filesystems are read-only.

## 11. Troubleshooting

| Symptom | Check | Fix |
| --- | --- | --- |
| `/readyz` 503, log says `database_unavailable` | `docker compose ps postgres`, `docker compose logs postgres`, `docker compose exec postgres pg_isready -U kairo -d kairo` | Start/restart postgres, free disk, check the password in `.env` matches `POSTGRES_PASSWORD`. The app retries the pool; no restart needed if only the DB was down. |
| `/readyz` 503, log says `migrations_pending` | `docker compose logs migrate`; compare the image's newest file in `migrations/` with `SELECT max(version) FROM schema_migrations` | Run `docker compose run --rm migrate`. Never edit an applied migration; add the next number. |
| `/readyz` 503, log says `database_ahead_of_build` | The image is older than the schema (rollback after a migration) | Roll forward to the image that shipped the migration, or restore a pre-migration backup into a separate database. |
| Caddy returns 502 | `docker compose ps app`, `docker compose logs app`, `docker compose exec caddy wget -qO- http://app:8080/healthz` | The app is down or unhealthy. Check the config error printed at startup (it lists every invalid variable). `caddy` starts before the app is ready on a cold boot and answers 502 until then. |
| No certificate / TLS errors | `docker compose logs caddy`, DNS `A`/`AAAA`, `ufw status`, ports 80/443 reachable from outside | Point DNS at the VM first, open 80/443, remove a stale `Caddyfile` override, then `docker compose restart caddy`. |
| GitHub webhook returns 401 | The App's webhook secret vs `GITHUB_WEBHOOK_SECRET`; the secret must be at least 32 bytes | Set the same value in GitHub and `.env`, then `docker compose up -d --no-deps app`. A bad signature is logged without the secret. |
| Auth fails with `host_proof_stale`, JWT `invalid_token`, or certificate renewal errors | `timedatectl`, `systemctl status systemd-timesyncd` | Correct the clock (`sudo timedatectl set-ntp true`); large skew breaks host proofs, JWTs and ACME. |
| Container exits with "Invalid configuration" | `docker compose logs app` (the list has no secret values) | Fix the named variables in `.env`. Common causes: placeholder `SESSION_SIGNING_KEY`, non-URL-safe `POSTGRES_PASSWORD`, `PUBLIC_BASE_URL` not matching `KAIRO_CLOUD_HOST`. |
| Disk full | `df -h`, `docker system df`, `du -sh backups` | Prune old images (`docker image prune`), copy backups off-box, check retention. Never delete the `pgdata` volume to reclaim space. |

## 12. Sencho

Sencho owns the lifecycle once the app is registered; this runbook only names the values to
register. Use Sencho's own documentation for the registration syntax and API—do not duplicate it
here.

| Field | Value |
| --- | --- |
| Name | `kairo-cloud` |
| Repository / branch | `Studio-Saelix/kairo` at the release tag |
| Project directory | `/opt/kairo/cloud/apps/kairo-cloud` |
| Compose file | `compose.yaml` |
| Health URL | `https://<KAIRO_CLOUD_HOST>/readyz` (200 only when DB and schema match) |
| Migrate command | `docker compose run --rm migrate` |
| Backup command | `docker compose --profile backup run --rm backup` |
| Upgrade | `docker compose pull` → `docker compose run --rm migrate` → `docker compose up -d --no-deps app caddy` |
| Rollback | re-run `app` with the kept `kairo-cloud:rollback-YYYYMMDD` tag |

Sencho should treat `migrate` as a precondition, not a long-running service, and should alert on
`app` healthcheck failures and on a backup run that exits non-zero. Keep `backups/` out of Sencho's
deploy artifact set; it is runtime data, not source.

Local and ARM64 verification for this runbook is recorded in
[`kc-001/deployment-evidence.md`](kc-001/deployment-evidence.md).
