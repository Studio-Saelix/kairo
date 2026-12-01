#!/usr/bin/env bash
# Restore the artifacts blob archive that backup.sh writes beside the database dump.
#
#   restore-artifacts.sh kairo-YYYYMMDDTHHMMSSZ.artifacts.tar.age --target DIR --identity FILE
#
# The identity must come from outside the server. The archive holds the same paths the app uses
# (<account>/<slug>/v<N>/...), so extracting into the artifacts volume directory is enough; the
# database dump restores the matching metadata.
set -Eeuo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: restore-artifacts.sh ARCHIVE --target DIR [--identity FILE] [--force]

  ARCHIVE          path to kairo-YYYYMMDDTHHMMSSZ.artifacts.tar.age (checksum must sit beside it)
  --target DIR     artifacts directory to extract into (required)
  --identity FILE  age identity (default: AGE_IDENTITY_FILE)
  --force          extract even when DIR already has content
EOF
}

die() {
  printf 'restore-artifacts: %s\n' "$*" >&2
  exit 1
}

archive=''
target_dir=''
identity="${AGE_IDENTITY_FILE:-}"
force=''

while [ $# -gt 0 ]; do
  case "$1" in
    --target | -t) target_dir="${2:?--target needs a value}"; shift 2 ;;
    --target=*) target_dir="${1#*=}"; shift ;;
    --identity | -i) identity="${2:?--identity needs a value}"; shift 2 ;;
    --identity=*) identity="${1#*=}"; shift ;;
    --force | -f) force=1; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; die "unknown option: $1" ;;
    *) archive="$1"; shift ;;
  esac
done

[ -n "$archive" ] || { usage >&2; die "an archive path is required"; }
[ -n "$target_dir" ] || { usage >&2; die "--target is required"; }
[ -n "$identity" ] || die "set AGE_IDENTITY_FILE or pass --identity"
[ -f "$archive" ] || die "no such archive: $archive"
[ -f "$archive.sha256" ] || die "checksum missing beside the archive: $archive.sha256"
[ -f "$identity" ] || die "no such identity file: $identity"
command -v age >/dev/null || die "age is not installed"
command -v sha256sum >/dev/null || die "sha256sum is not installed"
command -v tar >/dev/null || die "tar is not installed"

# Verify before decrypting: a truncated archive must never half-extract over live blobs.
(
  cd -- "$(dirname -- "$archive")"
  sha256sum --check --status "$(basename -- "$archive").sha256" ||
    die "checksum mismatch for $archive"
)

mkdir -p -- "$target_dir"
if [ -z "$force" ] && [ -n "$(ls -A -- "$target_dir" 2>/dev/null || true)" ]; then
  die "$target_dir is not empty; pass --force to extract over it"
fi

age --decrypt --identity "$identity" "$archive" | tar -C "$target_dir" -xf -
printf 'restore-artifacts: extracted %s into %s\n' "$archive" "$target_dir" >&2
