-- Release hardening (KC-I5F): signed lifecycle ordering, the restricted runtime role and a
-- SECURITY DEFINER audit prune so the app never receives DELETE on audit_events.
-- Forward-only: never edit this file once applied anywhere.

-- GitHub's signed updated_at orders installation transitions; a late older webhook cannot regress
-- state that a newer one already applied.
ALTER TABLE github_installations ADD COLUMN IF NOT EXISTS installation_updated_at timestamptz;

-- Runs as the migration owner (the only role with DELETE on audit_events). The caller names its
-- schema explicitly so a search_path cannot redirect the DELETE to another table.
CREATE OR REPLACE FUNCTION kairo_prune_audit_events(target_schema text, retention_days integer)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $prune$
DECLARE
  removed bigint;
BEGIN
  IF target_schema IS NULL OR target_schema = '' OR retention_days IS NULL OR retention_days < 1 THEN
    RETURN 0;
  END IF;
  EXECUTE format(
    'DELETE FROM %I.audit_events WHERE created_at < now() - $1 * interval ''1 day''',
    target_schema
  ) USING retention_days;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$prune$;

REVOKE ALL ON FUNCTION kairo_prune_audit_events(text, integer) FROM PUBLIC;

-- The app role is created by initdb/10-kairo-app-role.sh (Compose only). Local runs, tests and
-- operators without that role keep working: every grant below is skipped when it does not exist.
-- `kairo.app_role` exists only so the role test can use an isolated name.
DO $grants$
DECLARE
  app_role text := coalesce(nullif(current_setting('kairo.app_role', true), ''), 'kairo_app');
  app_schema text := current_schema();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    RETURN;
  END IF;
  IF app_role = current_user THEN
    RETURN;
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), app_role);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', app_schema, app_role);
  EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', app_schema, app_role);
  EXECUTE format(
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO %I',
    app_schema, app_role
  );
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I', app_schema, app_role);
  -- The ledger is read-only to the app; migrations run as the owner role.
  EXECUTE format(
    'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON %I.schema_migrations FROM %I',
    app_schema, app_role
  );
  -- Audit rows are append-only for the app. Pruning goes through the function above.
  EXECUTE format(
    'REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON %I.audit_events FROM %I',
    app_schema, app_role
  );
  EXECUTE format('GRANT INSERT ON %I.audit_events TO %I', app_schema, app_role);
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION %I.kairo_prune_audit_events(text, integer) TO %I',
    app_schema, app_role
  );

  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
    current_user, app_schema, app_role
  );
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO %I',
    current_user, app_schema, app_role
  );
END
$grants$;
