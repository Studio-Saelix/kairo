#!/bin/sh
# Runs once, before migrations, on a fresh PostgreSQL volume (official image initdb hook).
# Creates the least-privilege runtime role: DML in public, no DDL, and INSERT-only on audit_events
# once migration 0008 has created that table. Migrations still run as POSTGRES_USER (the owner).
set -eu

role="${KAIRO_APP_USER:-kairo_app}"
: "${KAIRO_APP_PASSWORD:?set KAIRO_APP_PASSWORD before initialising the database}"
db="${POSTGRES_DB:-kairo}"
owner="${POSTGRES_USER:-kairo}"

psql --username "$owner" --dbname "$db" --set=ON_ERROR_STOP=1 \
  --set=app_role="$role" \
  --set=app_password="$KAIRO_APP_PASSWORD" \
  --set=app_db="$db" \
  --set=app_owner="$owner" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'app_role', :'app_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec
SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', :'app_role', :'app_password') \gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'app_db', :'app_role') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_role') \gexec
SELECT format('REVOKE CREATE ON SCHEMA public FROM %I', :'app_role') \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_role') \gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_role') \gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
  :'app_owner', :'app_role'
) \gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I',
  :'app_owner', :'app_role'
) \gexec
SQL
