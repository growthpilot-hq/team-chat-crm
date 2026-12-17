-- Which phones get an alert for a new message. Server only (no policy).
-- No foreign key to auth.users on purpose: 066 hands a leaver's rows to the
-- owner, which would send the leaver's phone the owner's alerts.
CREATE TABLE IF NOT EXISTS team_push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  user_id    UUID NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_team_push_user ON team_push_subscriptions (user_id);
ALTER TABLE team_push_subscriptions ENABLE ROW LEVEL SECURITY;
