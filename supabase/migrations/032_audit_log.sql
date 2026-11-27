-- ============================================================
-- 032_audit_log.sql
-- Clips N'Cutz Salon CRM — Change history ("who changed what")
-- Built by LVD Labs · lvdlabs.io
-- ============================================================
-- One row for every important change: attendance confirmed or
-- edited, penalties added/reversed, advances given/forgiven/edited,
-- payouts marked/unmarked, staff accounts added/deactivated/PIN
-- reset, off-days and Sunday grace changed, visits deleted, staff
-- bank details changed, and accounts locked after wrong PINs.
--
-- The owner reads it on the Audit page. Rows are written by the
-- app's API routes only.
--
-- Append-only: a trigger blocks UPDATE and DELETE, so entries can't
-- be quietly edited or removed through the app — even by code that
-- uses the service_role key.
-- ============================================================

CREATE TABLE IF NOT EXISTS audit_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Who did it (NULL actor = the system, e.g. an automatic lockout)
  actor_id    UUID,          -- users.id (no FK: names are snapshotted below)
  actor_name  TEXT,
  actor_role  TEXT,

  -- What happened, e.g. 'attendance.edit', 'advance.forgive'
  action      TEXT NOT NULL,

  -- The staff member it affects (if any)
  staff_id    UUID,          -- users.id
  staff_name  TEXT,

  -- Plain-English line shown to the owner
  summary     TEXT NOT NULL,

  -- Old / new values and other detail
  details     JSONB,

  -- true = worth the owner's attention (edits after the fact,
  -- forgiveness, PIN resets, bank changes, deletions, lockouts)
  flagged     BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_staff   ON audit_log(staff_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_action  ON audit_log(action);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

-- ── Append-only ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION audit_log_block_changes()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;

DROP TRIGGER IF EXISTS audit_log_no_update ON audit_log;
CREATE TRIGGER audit_log_no_update
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_changes();
