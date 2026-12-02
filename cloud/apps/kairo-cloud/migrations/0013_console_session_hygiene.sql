-- Kairo Cloud console review fixes (KC-D5aF). Forward-only: never edit this file once applied.
--
-- Browser sessions keep no client IP: nothing reads it, it is personal data at rest, and the
-- console token is bearer-only anyway. Retention now prunes expired and revoked rows.
ALTER TABLE console_sessions DROP COLUMN ip;
