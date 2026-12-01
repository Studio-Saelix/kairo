# KC-H1 deployment evidence

Recorded 2026-12-01 UTC on an x86_64 Linux workstation (Docker 29.10.0, buildx 0.39.1, QEMU
`binfmt_misc` for `linux/arm64`). Values from `.env` are omitted: they are local test secrets, not
part of the evidence. The production hostname `localhost` is used so Caddy exercises its built-in
local CA; a public deployment gets ACME with the same `Caddyfile`.

## Static validation

```console
$ docker compose config --quiet
exit=0

$ docker run --rm -e KAIRO_CLOUD_HOST=kairo.example.invalid \
    -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" \
    caddy:2.10.2-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
...
Valid configuration
```

The production Compose project publishes only Caddy's ports:

```console
$ docker compose config | grep -E 'published|internal|shm_size|mem_limit'
    mem_limit: "1073741824"        # app
        published: "80"
        published: "443"
        published: "443"           # UDP/HTTP3
    mem_limit: "536870912"         # migrate
    mem_limit: "1073741824"        # postgres
        shm_size: "268435456"
    internal: true                 # backend network
```

## Clean start

```console
$ docker compose down -v --remove-orphans
$ docker compose up -d
 Container kairo-cloud-postgres-1 Started
 Container kairo-cloud-postgres-1 Healthy
 Container kairo-cloud-migrate-1 Exited
 Container kairo-cloud-app-1 Started
 Container kairo-cloud-caddy-1 Started

$ docker compose ps -a
SERVICE    STATUS
app        Up 8 seconds (healthy)
caddy      Up 8 seconds
migrate    Exited (0) 9 seconds ago
postgres   Up 14 seconds (healthy)
```

The migration service applies every shipped migration and exits 0; `app` waits for that:

```console
$ docker compose logs migrate
migrate-1  | 2026-12-01T04:13:08Z migrate: applying migrations from /app/apps/kairo-cloud
migrate-1  | {"level":"info","msg":"migration applied","version":1,"name":"init"}
migrate-1  | {"level":"info","msg":"migration applied","version":2,"name":"identity_families"}
migrate-1  | {"level":"info","msg":"migration applied","version":3,"name":"host_keys"}
migrate-1  | {"level":"info","msg":"migration applied","version":4,"name":"connector_queue"}
migrate-1  | {"level":"info","msg":"migration applied","version":5,"name":"identity_hardening"}
migrate-1  | {"level":"info","msg":"migration applied","version":6,"name":"connector_hardening"}
migrate-1  | {"level":"info","msg":"migration applied","version":7,"name":"github_links"}
migrate-1  | {"level":"info","msg":"migrations complete","applied":[1,2,3,4,5,6,7],"latest":7}
```

TLS was terminated locally by Caddy's internal CA for `localhost`. The root was copied out of the
`caddy_data` volume and passed to curl; no production certificate or DNS was involved:

```console
$ docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt /tmp/kairo-root.crt
$ curl --cacert /tmp/kairo-root.crt -fsS https://localhost/healthz
{"status":"ok","version":"0.1.0"}

$ curl --cacert /tmp/kairo-root.crt -fsS https://localhost/readyz
{"ready":true,"version":"0.1.0"}

$ curl --cacert /tmp/kairo-root.crt -fsS -o /dev/null -w '%{http_code}\n' \
    'https://localhost/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A53682%2Fauth%2Fcallback&scope=openid%20profile%20email%20offline_access&nonce=smoke&state=smoke&code_challenge=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&code_challenge_method=S256&local_profile_id=smoke'
200
```

The page is the desktop sign-in form:

```console
$ grep -o '<title>[^<]*</title>' /tmp/kairo-signin.html
<title>Sign in to Kairo</title>
```

## Edge behaviour

```console
$ curl -sSI --cacert /tmp/kairo-root.crt https://localhost | grep -iE 'HTTP/|strict-transport|x-content-type|^server:'
HTTP/2 404
strict-transport-security: max-age=31536000; includeSubDomains
x-content-type-options: nosniff
```

There is no `Server` header on HTTPS responses (`header -Server`). The HTTP listener answers a
plain 308 redirect to HTTPS. A 6.5 MB body is refused by Caddy before the app sees it:

```console
$ head -c 6500000 /dev/zero > /tmp/big.bin
$ curl -s -o /dev/null -w '%{http_code}\n' --cacert /tmp/kairo-root.crt \
    -X POST -H 'content-type: application/json' --data-binary @/tmp/big.bin \
    https://localhost/webhooks/github
413
```

The access log is JSON in the `caddy_data` volume and rotated at 50 MB / 14 days:

```console
$ docker compose exec caddy tail -1 /data/access.log
{"level":"info","logger":"http.log.access.log0","msg":"handled request",...,"status":413,...}
```

## Non-root and read-only rootfs

```console
$ docker compose exec app id
uid=1000(node) gid=1000(node) groups=1000(node)

$ docker compose exec app touch /rootfs-probe
touch: /rootfs-probe: Read-only file system

$ docker inspect --format 'User={{.Config.User}} ReadonlyRootfs={{.HostConfig.ReadonlyRootfs}}' "$(docker compose ps -q app)"
User=1000:1000 ReadonlyRootfs=true

$ docker compose exec app sh -c 'touch /tmp/probe && echo tmpfs-write-ok'
tmpfs-write-ok
```

## Backup and restore

```console
$ docker compose --profile backup run --rm backup
backup: dumping database and encrypting to /backups/kairo-20261201T041321Z.dump.age
backup: wrote /backups/kairo-20261201T041321Z.dump.age (46751 bytes)

$ ls -l backups
-rw------- 1 boris boris 46751 Dec  1 04:13 kairo-20261201T041321Z.dump.age
-rw------- 1 boris boris    98 Dec  1 04:13 kairo-20261201T041321Z.dump.age.sha256
```

Restoring into a second, empty database (the age identity is a local test file in this run; the
runbook keeps it on the operator workstation):

```console
$ docker compose --profile backup run --rm \
    -v /tmp/kairo-backup.key:/run/age.key:ro -e AGE_IDENTITY_FILE=/run/age.key \
    --entrypoint /bin/bash backup /scripts/restore.sh \
    /backups/kairo-20261201T041321Z.dump.age --database kairo_restore_20261201
kairo-20261201T041321Z.dump.age: OK
restore: created database kairo_restore_20261201
restore: decrypting /backups/kairo-20261201T041321Z.dump.age into kairo_restore_20261201

$ POSTGRES_DB=kairo_restore_20261201 docker compose up -d --no-deps app
$ curl -fsS --cacert /tmp/kairo-root.crt https://localhost/readyz
{"ready":true,"version":"0.1.0"}

$ docker compose exec -T postgres psql -U kairo -d kairo_restore_20261201 -tAc \
    'SELECT max(version) FROM schema_migrations'
7

$ docker compose up -d --no-deps app   # back to the live database
$ curl -fsS --cacert /tmp/kairo-root.crt https://localhost/readyz
{"ready":true,"version":"0.1.0"}
```

Both refusal paths were exercised:

```console
$ sha256sum --check checksum-test.dump.age.sha256
checksum-test.dump.age: FAILED
sha256sum: WARNING: 1 computed checksum did NOT match
restore: checksum mismatch for /backups/checksum-test.dump.age; refusing to restore
exit=1

$ ... restore.sh kairo-20261201T041321Z.dump.age --database kairo
restore: database kairo is not empty (19 tables); refusing to overwrite
exit=1
```

## ARM64 image under QEMU

Built from the same Dockerfile and `cloud/` context:

```console
$ docker buildx build --platform linux/arm64 --load -f Dockerfile -t kairo-cloud:arm64 ../..
...
#32 exporting to oci image format
#32 exporting manifest sha256:b2ed143b9934973f6a9f09d97be15e27e903d3808e9960056fd5dbf3cafc6488
#33 importing to docker
#33 DONE 0.0s

$ docker image inspect kairo-cloud:arm64 --format 'arch={{.Architecture}} os={{.Os}} user={{.Config.User}}'
arch=arm64 os=linux user=node
```

PostgreSQL and the app ran with `--platform linux/arm64` on the QEMU `binfmt` handler:

```console
$ docker exec kairo-arm64-app uname -m
aarch64

$ docker run --rm --platform linux/arm64 --network kairo-arm64-net \
    --read-only --tmpfs /tmp --user 1000:1000 --env-file .env \
    -e DATABASE_URL=... kairo-cloud:arm64 node dist/db/migrate.js
{"level":"info","msg":"migration applied","version":1,"name":"init"}
...
{"level":"info","msg":"migration applied","version":7,"name":"github_links"}
{"level":"info","msg":"migrations complete","applied":[1,2,3,4,5,6,7],"latest":7}

$ docker run -d --name kairo-arm64-app --platform linux/arm64 --network kairo-arm64-net \
    --read-only --tmpfs /tmp --user 1000:1000 -p 127.0.0.1:18080:8080 \
    --env-file .env -e DATABASE_URL=... -e PUBLIC_BASE_URL=http://127.0.0.1:18080 \
    kairo-cloud:arm64

$ docker exec kairo-arm64-app id
uid=1000(node) gid=1000(node) groups=1000(node)

$ curl -fsS http://127.0.0.1:18080/healthz
{"status":"ok","version":"0.1.0"}

$ curl -fsS http://127.0.0.1:18080/readyz
{"ready":true,"version":"0.1.0"}

$ curl -fsS -o /tmp/arm-signin.html -w '%{http_code} %{content_type}\n' \
    'http://127.0.0.1:18080/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A53682%2Fauth%2Fcallback&scope=openid%20profile%20email%20offline_access&nonce=arm64&state=arm64&code_challenge=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&code_challenge_method=S256&local_profile_id=arm64'
200 text/html; charset=UTF-8

$ docker stop --timeout 30 kairo-arm64-app
kairo-arm64-app
$ docker inspect --format '{{.State.ExitCode}}' kairo-arm64-app
0
```

The shutdown logs show the drain completing before the process exits. This run predates the I5
hardening: the current default is 75 s, above the 70 s maximum poll hold, and held polls are woken
before `server.close()`.

```console
{"level":"info","msg":"shutdown requested","signal":"SIGTERM","timeoutMs":10000}
{"level":"info","msg":"shutdown complete"}
```

## Build fixes required for deployment

The ARM64 build exposed two pre-existing Dockerfile defects, fixed in this branch rather than
worked around in the runbook:

1. The build context copied only `apps/kairo-cloud`, so `@orca-cloud/connector-contract` (and its
   `@orca-cloud/push-contract` dependency) were missing and `tsc` failed. `packages/` is now copied
   into both stages and their `dist/` is carried into the runtime image.
2. The pnpm 12 launcher in `node_modules/.bin/pnpm` is a shebang-less shell shim. Under ARM64
   `binfmt` a bare `pnpm` invocation resolves as a BusyBox applet (`pnpm: applet not found`), so the
   image now installs a tiny `/usr/local/bin/pnpm` wrapper that executes
   `node /opt/pnpm/node_modules/pnpm/bin/pnpm.mjs`. It is removed with the rest of the toolchain in
   the runtime layer.

No application source changed.

## KC-I5VF role, backup and init drill

Recorded 2026-12-01 UTC on x86_64 Linux (Docker, `postgres:17.12-alpine` with
`initdb/10-kairo-roles.sh` mounted and `postgres:17-client` + `age` from `Dockerfile.backup`). The
container was created with the production environment names (`POSTGRES_USER`, `KAIRO_APP_PASSWORD`,
`KAIRO_BACKUP_PASSWORD`) and migrations `1..9` ran as the owner.

### N1 — the backup identity can dump and the app identity cannot

```console
$ pg_dump -Fc --no-owner --no-privileges -U kairo_backup -d kairo > kairo.dump
exit=0 bytes=46732

$ pg_dump -Fc --no-owner --no-privileges -U kairo_app -d kairo > kairo-app.dump
pg_dump: error: query failed: ERROR:  permission denied for table audit_events
pg_dump: detail: Query was: COPY public.audit_events (...) TO stdout;
exit=1

$ PGUSER=kairo ... scripts/backup.sh          # owner identity
backup: the backup role can write audit_events; connect as the read-only kairo_backup role

$ PGUSER=kairo_backup ... scripts/backup.sh
backup: dumping database and encrypting to /backups/kairo-20261201T062032Z.dump.age
backup: wrote /backups/kairo-20261201T062032Z.dump.age (46932 bytes)
```

The encrypted dump restored into a fresh database with `restore.sh` (owner identity, checksum
verified, `--single-transaction`). An app process pointed at the restored database answered:

```console
$ curl -s -w '%{http_code}\n' http://127.0.0.1:18099/readyz
200
{"ready":true}
$ curl -s -w '%{http_code}\n' http://127.0.0.1:18099/healthz
{"status":"ok"} 200
```

### N2 — the app cannot delete audit rows

```console
$ psql -U kairo_app -d kairo
INSERT INTO audit_events (kind) VALUES ('drill_row');   -- INSERT 0 1
DELETE FROM audit_events;                                -- ERROR: permission denied for table audit_events
SELECT count(*) FROM audit_events;                       -- ERROR: permission denied for table audit_events
UPDATE audit_events SET kind='x';                        -- ERROR: permission denied for table audit_events
TRUNCATE audit_events;                                   -- ERROR: permission denied for table audit_events
SELECT kairo_prune_audit_events('public', 1);            -- ERROR: function ... does not exist
INSERT INTO schema_migrations (version,name,checksum) VALUES (9999,'x','x');
                                                         -- ERROR: permission denied for table schema_migrations
```

The owner-run one-shot keeps its fixed retention:

```console
$ node dist/cli/maintenance.js      # owner DATABASE_URL
{"pruned":{"authCodes":0,...,"webhookDeliveries":0,"auditEvents":1}}
$ psql -U kairo -d kairo -tAc "select count(*) from audit_events where kind='old_audit'"
0

$ DATABASE_URL=postgres://kairo_app:... node dist/cli/maintenance.js
permission denied for table audit_events
```

### N4 — the init sequence is safe on both volume states

Already migrated (ledger at 9), rerun the role-creation script and then migrate:

```console
$ docker exec postgres sh /docker-entrypoint-initdb.d/10-kairo-roles.sh
$ node dist/db/migrate.js
{"level":"info","msg":"migrations complete","applied":[],"latest":9}
app: audit SELECT=f DELETE=f ledger INSERT=f audit INSERT=t accounts UPDATE=t
```

Pre-`0008` (ledger at 7), same sequence:

```console
$ node dist/db/migrate.js            # only 0001..0007 present
{"level":"info","msg":"migrations complete","applied":[1,2,3,4,5,6,7],"latest":7}
$ docker exec postgres sh /docker-entrypoint-initdb.d/10-kairo-roles.sh
$ node dist/db/migrate.js
{"level":"info","msg":"migrations complete","applied":[8,9],"latest":9}
app: audit SELECT=f DELETE=f ledger INSERT=f audit INSERT=t
backup: audit SELECT=t INSERT=f
```

### N5 — fresh-database suite

Fifteen fresh databases on one cluster, full suite in parallel per database:

```console
failures: 0 / 15
```

The deterministic reproduction (a concurrent database-level `REVOKE` committed while `0008` waits on
its `GRANT CONNECT`) fails with `XX000 tuple concurrently updated` without the retry and succeeds
with it. `scripts/e2e-protocol.mjs`: **17/17 PASS**, migrations `1..9`.
