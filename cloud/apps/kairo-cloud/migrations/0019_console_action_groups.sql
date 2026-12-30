-- Which groups of actions a host's owner turned on (ADR-0014).
-- Forward-only: never edit this file once applied anywhere.

-- Null from a Kairo that has only the first group, which takes_actions already says.
ALTER TABLE host_work_reports ADD COLUMN action_groups text[];
