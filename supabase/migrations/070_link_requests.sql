-- The same note the Restart button leaves can also ask the office Mac to
-- set up a new salesman's WhatsApp number and show its QR code.
ALTER TABLE team_restart_requests
  ADD COLUMN IF NOT EXISTS kind   TEXT NOT NULL DEFAULT 'restart' CHECK (kind IN ('restart', 'link')),
  ADD COLUMN IF NOT EXISTS params JSONB;
