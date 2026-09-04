-- 030: Team notice board. Manager or owner posts a notice; every staff
-- member sees it as a banner on their dashboard. One active notice at
-- a time — posting a new one replaces the old.

CREATE TABLE IF NOT EXISTS announcements (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message     TEXT NOT NULL,
  created_by  UUID REFERENCES users(id),
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active);

ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
