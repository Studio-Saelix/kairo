-- The project tools a host is signed in to, and what each lets it do with an issue (ADR-0012).
-- Forward-only: never edit this file once applied anywhere.

-- Null from a Kairo too old to say.
ALTER TABLE host_work_reports ADD COLUMN tools jsonb;
