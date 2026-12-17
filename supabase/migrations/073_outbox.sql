-- Sending from the website. The online site cannot reach WhatsApp, which
-- runs on the office Mac, so it leaves the message here. The helper on the Mac
-- picks it up, sends it and removes the row.
-- Server only (no policy): a row here is what makes a message go out.
CREATE TABLE IF NOT EXISTS team_outbox (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  session_id  TEXT NOT NULL,
  chat_id     TEXT NOT NULL,
  -- NULL sends the message itself; otherwise react to it ('' takes it back).
  emoji       TEXT,
  quoted_id   TEXT,
  filename    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_team_outbox_waiting ON team_outbox (created_at) WHERE claimed_at IS NULL;
ALTER TABLE team_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON team_outbox FROM anon, authenticated;

-- A message is never sent late. Not picked up in 2 minutes: the Mac was off.
-- Picked up but not finished in 10: nobody can tell, so say to check the phone.
CREATE OR REPLACE FUNCTION team_expire_outbox() RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  WITH gone AS (
    DELETE FROM team_outbox WHERE claimed_at IS NULL AND created_at < NOW() - INTERVAL '2 minutes'
    RETURNING message_id, emoji
  )
  UPDATE messages SET status = 'failed',
         error_title = 'Not sent. The office computer did not pick it up. Check that it is on, then try again.'
    FROM gone WHERE messages.id = gone.message_id AND gone.emoji IS NULL AND messages.status = 'sending';

  WITH gone AS (
    DELETE FROM team_outbox WHERE claimed_at < NOW() - INTERVAL '10 minutes'
    RETURNING message_id, emoji
  )
  UPDATE messages SET status = 'failed',
         error_title = 'WhatsApp did not answer. It may still have been sent, so check the phone before sending again.'
    FROM gone WHERE messages.id = gone.message_id AND gone.emoji IS NULL AND messages.status = 'sending';
END $$;
REVOKE ALL ON FUNCTION team_expire_outbox() FROM PUBLIC, anon, authenticated;

-- Every minute, where the database can schedule (Supabase can; a test database may not).
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron;
  PERFORM cron.schedule('team-expire-outbox', '* * * * *', 'SELECT public.team_expire_outbox()');
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'team-expire-outbox is not scheduled here: %', SQLERRM;
END $$;
