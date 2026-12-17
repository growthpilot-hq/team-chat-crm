-- The Restart WhatsApp button on the website leaves a note here; a small
-- helper on the office Mac picks it up, restarts WhatsApp and writes back the
-- result (and the QR code, if the number has to be linked again).
-- Server only (no policy). No foreign key to auth.users on purpose: 066 hands a
-- leaver's rows to the owner.
CREATE TABLE IF NOT EXISTS team_restart_requests (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by UUID NOT NULL,
  -- true: every number (boss). false: only the requester's own number.
  everyone     BOOLEAN NOT NULL DEFAULT FALSE,
  state        TEXT NOT NULL DEFAULT 'pending'
               CHECK (state IN ('pending', 'working', 'ready', 'scan', 'failed')),
  qr           TEXT,
  note         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_team_restart_pending ON team_restart_requests (created_at) WHERE state IN ('pending', 'working');
ALTER TABLE team_restart_requests ENABLE ROW LEVEL SECURITY;

-- One row: when the Mac helper last checked in, so the site can say "the
-- office computer is off" instead of waiting for nothing.
CREATE TABLE IF NOT EXISTS team_helper (
  id        TEXT PRIMARY KEY,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE team_helper ENABLE ROW LEVEL SECURITY;
