#!/bin/sh
# Creates the two least-privilege roles. It runs once on a fresh PostgreSQL volume (official image
# initdb hook) and is also the role-creation command for an existing volume.
#
# Roles only, no table grants: every table privilege lives in migrations 0008 (app) and 0009
# (backup), which run once. Re-running this on an already-migrated volume therefore cannot re-grant
# a privilege a migration revoked. Migrations still run as POSTGRES_USER (the owner).
set -eu

app_role="${KAIRO_APP_USER:-kairo_app}"
backup_role="${KAIRO_BACKUP_USER:-kairo_backup}"
: "${KAIRO_APP_PASSWORD:?set KAIRO_APP_PASSWORD before initialising the database}"
: "${KAIRO_BACKUP_PASSWORD:?set KAIRO_BACKUP_PASSWORD before initialising the database}"
db="${POSTGRES_DB:-kairo}"
owner="${POSTGRES_USER:-kairo}"

psql --username "$owner" --dbname "$db" --set=ON_ERROR_STOP=1 \
  --set=app_role="$app_role" \
  --set=app_password="$KAIRO_APP_PASSWORD" \
  --set=backup_role="$backup_role" \
  --set=backup_password="$KAIRO_BACKUP_PASSWORD" \
  --set=db="$db" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'app_role', :'app_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec
SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', :'app_role', :'app_password') \gexec
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'backup_role', :'backup_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'backup_role') \gexec
SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', :'backup_role', :'backup_password') \gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db', :'app_role') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db', :'backup_role') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_role') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'backup_role') \gexec
SELECT format('REVOKE CREATE ON SCHEMA public FROM %I', :'app_role') \gexec
SELECT format('REVOKE CREATE ON SCHEMA public FROM %I', :'backup_role') \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
