#!/usr/bin/env bash
# Verify a backup checksum, decrypt it with age, and restore it into a named empty database.
# The age identity must be supplied from outside the server. Requires: age, pg_restore, psql,
# createdb, sha256sum.
set -Eeuo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: restore.sh DUMP --database NAME [--identity FILE] [--admin-database NAME]

  DUMP                 path to kairo-YYYYMMDDTHHMMSSZ.dump.age (checksum must sit beside it)
  --database NAME      empty target database to create/restore into (required)
  --identity FILE      age identity (default: AGE_IDENTITY_FILE)
  --admin-database     maintenance database used to CREATE DATABASE (default: postgres)

Connection: the libpq variables PGHOST/PGPORT/PGUSER/PGPASSWORD select the server.
EOF
}

die() {
  printf 'restore: %s\n' "$*" >&2
  exit 1
}

dump=''
database=''
identity="${AGE_IDENTITY_FILE:-}"
admin_database="${PGADMIN_DATABASE:-postgres}"

while [ $# -gt 0 ]; do
  case "$1" in
    --database | --db | -d) database="${2:?--database needs a value}"; shift 2 ;;
    --database=* | --db=*) database="${1#*=}"; shift ;;
    --identity | -i) identity="${2:?--identity needs a value}"; shift 2 ;;
    --identity=*) identity="${1#*=}"; shift ;;
    --admin-database) admin_database="${2:?--admin-database needs a value}"; shift 2 ;;
    --admin-database=*) admin_database="${1#*=}"; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; die "unknown option: $1" ;;
    *)
      [ -z "$dump" ] || die "only one dump may be restored at a time"
      dump="$1"
      shift
      ;;
  esac
done

[ -n "$dump" ] || {
  usage >&2
  die "DUMP is required"
}
[ -n "$database" ] || {
  usage >&2
  die "--database is required"
}
[ -f "$dump" ] || die "no such dump: $dump"
[ -f "$dump.sha256" ] || die "checksum missing beside dump: $dump.sha256"
[[ "$database" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "database name must match [a-z_][a-z0-9_]*"
[ -n "$identity" ] || die "set AGE_IDENTITY_FILE or pass --identity; the key never lives on the server"
[ -f "$identity" ] || die "no such identity file: $identity"
command -v age >/dev/null || die "age is not installed"
command -v pg_restore >/dev/null || die "pg_restore is not installed"
command -v psql >/dev/null || die "psql is not installed"
command -v createdb >/dev/null || die "createdb is not installed"
command -v sha256sum >/dev/null || die "sha256sum is not installed"

# Any mismatch, missing file or malformed checksum line is a hard stop.
(
  cd -- "$(dirname -- "$dump")"
  sha256sum --check --strict "$(basename -- "$dump").sha256"
) || die "checksum mismatch for $dump; refusing to restore"

exists=$(psql -X -v ON_ERROR_STOP=1 -d "$admin_database" -tAc \
  "SELECT 1 FROM pg_database WHERE datname = '$database'")
if [ "$exists" = '1' ]; then
  tables=$(psql -X -v ON_ERROR_STOP=1 -d "$database" -tAc \
    "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')")
  [ "$tables" = '0' ] || die "database $database is not empty ($tables tables); refusing to overwrite"
  printf 'restore: using existing empty database %s\n' "$database" >&2
else
  createdb -- "$database"
  printf 'restore: created database %s\n' "$database" >&2
fi

printf 'restore: decrypting %s into %s\n' "$dump" "$database" >&2
age --decrypt --identity "$identity" -- "$dump" |
  pg_restore --dbname "$database" --no-owner --no-privileges --exit-on-error --single-transaction

host="${KAIRO_CLOUD_HOST:-<your-host>}"
cat <<EOF

Restored $dump into $database.
On the deployment host, point the app at it (Compose derives DATABASE_URL from POSTGRES_DB):
  POSTGRES_DB=$database docker compose up -d --no-deps app
Then verify:
  curl -fsS https://$host/readyz
If /readyz reports migrations pending, apply them to the restored database first:
  POSTGRES_DB=$database docker compose run --rm --no-deps migrate
EOF
