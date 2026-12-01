-- Role grants for the backup identity (KC-I5VF). Forward-only: never edit once applied anywhere.
--
-- The app has no path to delete audit rows: the SECURITY DEFINER prune function from 0008 is gone
-- and audit retention runs as the owner in the maintenance one-shot (`node dist/cli/maintenance.js`).
-- `kairo_backup` may only read, so a dump is complete (including audit_events) while a compromised
-- backup credential cannot write or change the schema.

DROP FUNCTION IF EXISTS kairo_prune_audit_events(text, integer);

-- The roles are created by initdb/10-kairo-roles.sh (or the same script run by hand on an existing
-- volume). Every grant is skipped when the role does not exist, so local runs and tests work.
-- `kairo.backup_role` exists only so the role test can use an isolated name.
DO $grants$
DECLARE
  backup_role text := coalesce(nullif(current_setting('kairo.backup_role', true), ''), 'kairo_backup');
  target_schema text := current_schema();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = backup_role) THEN
    RETURN;
  END IF;
  IF backup_role = current_user THEN
    RETURN;
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), backup_role);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', target_schema, backup_role);
  EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, backup_role);
  -- Read-only: SELECT on every table, including audit_events, and never DML or DDL.
  EXECUTE format(
    'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA %I FROM %I',
    target_schema, backup_role
  );
  EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO %I', target_schema, backup_role);
  EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I', target_schema, backup_role);
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO %I',
    current_user, target_schema, backup_role
  );
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON SEQUENCES TO %I',
    current_user, target_schema, backup_role
  );
END
$grants$;
