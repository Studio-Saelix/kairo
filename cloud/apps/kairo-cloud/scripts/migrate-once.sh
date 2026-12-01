#!/bin/sh
# Compose migrate service: run the forward-only migration runner once and exit non-zero on failure.
set -eu

log() {
  printf '%s migrate: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

if [ -z "${DATABASE_URL:-}" ]; then
  log 'DATABASE_URL is not set'
  exit 1
fi

APP_DIR="${APP_DIR:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}"
cd -- "$APP_DIR" || {
  log "cannot enter $APP_DIR"
  exit 1
}

if [ ! -f dist/db/migrate.js ]; then
  log "dist/db/migrate.js is missing in $APP_DIR; build the image first"
  exit 1
fi

log "applying migrations from $APP_DIR"
exec node dist/db/migrate.js "$@"
