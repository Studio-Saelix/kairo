#!/usr/bin/env bash
# Dump PostgreSQL with pg_dump -Fc, encrypt the stream with age, keep 30 daily dumps plus the last
# dump of each of the most recent 12 months. Requires: pg_dump and psql (PostgreSQL 17 client), age,
# sha256sum, sort.
set -Eeuo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: backup.sh [--keep N] [--recipient AGE_RECIPIENT] [--dir DIR]

  --keep N        daily dumps to keep (default: BACKUP_KEEP_DAILY or 30)
  --recipient K   age recipient (default: BACKUP_AGE_RECIPIENT; required)
  --dir DIR       output directory (default: BACKUP_DIR or ./backups)

Connection: DATABASE_URL, or the libpq variables PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE.
Connect as the read-only kairo_backup role: it can SELECT every table including audit_events. The
app role cannot read audit_events (pg_dump aborts) and the owner must not be used for dumps.
The age identity is never needed here and must not live on the server.
EOF
}

die() {
  printf 'backup: %s\n' "$*" >&2
  exit 1
}

keep_daily="${BACKUP_KEEP_DAILY:-30}"
recipient="${BACKUP_AGE_RECIPIENT:-}"
backup_dir="${BACKUP_DIR:-./backups}"

while [ $# -gt 0 ]; do
  case "$1" in
    --keep) keep_daily="${2:?--keep needs a value}"; shift 2 ;;
    --keep=*) keep_daily="${1#*=}"; shift ;;
    --recipient) recipient="${2:?--recipient needs a value}"; shift 2 ;;
    --recipient=*) recipient="${1#*=}"; shift ;;
    --dir) backup_dir="${2:?--dir needs a value}"; shift 2 ;;
    --dir=*) backup_dir="${1#*=}"; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

[[ "$keep_daily" =~ ^[1-9][0-9]*$ ]] || die "--keep must be a positive integer"
[ -n "$recipient" ] || die "set BACKUP_AGE_RECIPIENT or pass --recipient"
command -v pg_dump >/dev/null || die "pg_dump is not installed"
command -v psql >/dev/null || die "psql is not installed"
command -v age >/dev/null || die "age is not installed"
command -v sha256sum >/dev/null || die "sha256sum is not installed"

mkdir -p "$backup_dir"
backup_dir=$(cd -- "$backup_dir" && pwd)
# A killed run leaves a partial ciphertext; it is never restorable and must not accumulate.
rm -f -- "$backup_dir"/kairo-*.dump.age.partial

stamp=$(date -u +%Y%m%dT%H%M%SZ)
name="kairo-$stamp.dump.age"
target="$backup_dir/$name"
partial="$target.partial"
trap 'rm -f "$partial"' EXIT

db_args=()
if [ -n "${DATABASE_URL:-}" ]; then
  db_args=("$DATABASE_URL")
fi

# Refuse a dump identity that can write: kairo_backup is SELECT-only, so a stolen credential cannot
# alter the database. Skipped when the table does not exist yet (nothing to dump).
writable=$(psql -X -v ON_ERROR_STOP=1 -tAc \
  "SELECT has_table_privilege(current_user, 'audit_events', 'INSERT')" 2>/dev/null || echo unknown)
if [ "$writable" = "t" ]; then
  die "the backup role can write audit_events; connect as the read-only kairo_backup role"
fi

printf 'backup: dumping database and encrypting to %s\n' "$target" >&2
# pipefail turns a pg_dump failure into a failed backup even though age exits 0.
pg_dump --format=custom --no-owner --no-privileges --compress=9 "${db_args[@]}" |
  age --encrypt --recipient "$recipient" --output "$partial"
mv -- "$partial" "$target"
(
  cd -- "$backup_dir"
  sha256sum -- "$name" >"$name.sha256"
)
chmod 600 -- "$target" "$target.sha256"
printf 'backup: wrote %s (%s bytes)\n' "$target" "$(wc -c <"$target" | tr -d ' ')" >&2

# Artifacts live as blobs on a volume; the database only holds their metadata, so a dump alone
# would restore links to missing files. Archive them with the same stamp and the same recipient.
artifacts_dir="${ARTIFACTS_DIR:-}"
artifacts_name="kairo-$stamp.artifacts.tar.age"
if [ -n "$artifacts_dir" ] && [ -d "$artifacts_dir" ]; then
  artifacts_target="$backup_dir/$artifacts_name"
  artifacts_partial="$artifacts_target.partial"
  trap 'rm -f "$partial" "$artifacts_partial"' EXIT
  tar -C "$artifacts_dir" -cf - . |
    age --encrypt --recipient "$recipient" --output "$artifacts_partial"
  mv -- "$artifacts_partial" "$artifacts_target"
  (
    cd -- "$backup_dir"
    sha256sum -- "$artifacts_name" >"$artifacts_name.sha256"
  )
  chmod 600 -- "$artifacts_target" "$artifacts_target.sha256"
  printf 'backup: wrote %s (%s bytes)\n' "$artifacts_target" "$(wc -c <"$artifacts_target" | tr -d ' ')" >&2
fi

shopt -s nullglob
dumps=("$backup_dir"/kairo-*.dump.age)
if [ "${#dumps[@]}" -eq 0 ]; then
  exit 0
fi

# Fixed-width UTC names sort chronologically.
mapfile -t sorted < <(printf '%s\n' "${dumps[@]}" | sort)

declare -A keep=()
for ((i = ${#sorted[@]} - 1; i >= 0 && i >= ${#sorted[@]} - keep_daily; i--)); do
  keep["${sorted[$i]}"]=1
done

# The last dump of each calendar month survives the daily window, bounded to the most recent year.
declare -A month_last=()
for file in "${sorted[@]}"; do
  base=${file##*/}
  month=${base:6:6}
  month_last["$month"]=$file
done
mapfile -t months < <(printf '%s\n' "${!month_last[@]}" | sort -r)
for ((i = 0; i < ${#months[@]} && i < 12; i++)); do
  keep["${month_last[${months[$i]}]}"]=1
done

for file in "${sorted[@]}"; do
  if [ -z "${keep[$file]:-}" ]; then
    rm -f -- "$file" "$file.sha256"
    # The artifacts archive for the same stamp goes with its dump.
    stamp_of=${file##*/}
    stamp_of=${stamp_of#kairo-}
    stamp_of=${stamp_of%.dump.age}
    rm -f -- "$backup_dir/kairo-$stamp_of.artifacts.tar.age" \
      "$backup_dir/kairo-$stamp_of.artifacts.tar.age.sha256"
    printf 'backup: pruned %s\n' "${file##*/}" >&2
  fi
done
