-- ============================================================
-- Follow up customers who have gone quiet.
--
-- The server writes everything. Staff can only read the follow-ups
-- of chats they can already see; settings are server only.
-- ============================================================

CREATE TABLE IF NOT EXISTS team_followup_settings (
  account_id   UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled      BOOLEAN NOT NULL DEFAULT FALSE,
  days         INTEGER[] NOT NULL DEFAULT '{1,3,7}',
  instructions TEXT NOT NULL DEFAULT '',
  -- The first follow-up sends by itself instead of waiting for the salesman.
  auto_first   BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE team_followup_settings ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS team_followups (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  -- When we last answered the customer's latest message: one quiet spell.
  quiet_since     TIMESTAMPTZ NOT NULL,
  step            INTEGER NOT NULL,
  total_steps     INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'writing'
                  CHECK (status IN ('writing', 'due', 'sending', 'sent', 'skipped', 'stopped', 'cancelled')),
  customer_said   TEXT NOT NULL DEFAULT '',
  draft           TEXT NOT NULL DEFAULT '',
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_by     UUID,
  -- Also what stops two runs writing the same one.
  UNIQUE (conversation_id, quiet_since, step)
);
CREATE INDEX IF NOT EXISTS idx_team_followups_open ON team_followups (account_id, status);

ALTER TABLE team_followups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_followups_read ON team_followups;
CREATE POLICY team_followups_read ON team_followups FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = team_followups.conversation_id));

-- Chats where a customer wrote, a person or the AI answered, and nothing came
-- back. A fixed automatic message (welcome, out of office) is not an answer.
CREATE OR REPLACE FUNCTION public.team_quiet_chats(p_account UUID, p_min_days INTEGER, p_max_days INTEGER)
RETURNS TABLE (conversation_id UUID, contact_id UUID, quiet_since TIMESTAMPTZ, last_sent_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT c.id, c.contact_id, ours.first_at, ours.last_at
  FROM conversations c
  CROSS JOIN LATERAL (
    SELECT max(m.created_at) AS at FROM messages m
    WHERE m.conversation_id = c.id AND m.sender_type = 'customer'
  ) theirs
  CROSS JOIN LATERAL (
    SELECT min(m.created_at) FILTER (WHERE m.sender_type = 'agent' OR m.ai_generated) AS first_at,
           max(m.created_at) AS last_at
    FROM messages m
    WHERE m.conversation_id = c.id AND m.sender_type <> 'customer'
      AND m.status IS DISTINCT FROM 'failed' AND m.created_at > theirs.at
  ) ours
  WHERE c.account_id = p_account
    AND c.wa_session_id IS NOT NULL
    AND c.status <> 'closed'
    AND theirs.at IS NOT NULL
    AND ours.first_at <= now() - make_interval(days => p_min_days)
    AND ours.first_at > now() - make_interval(days => p_max_days)
    -- Not while the same customer is writing to a colleague.
    AND NOT EXISTS (
      SELECT 1 FROM conversations o JOIN messages m ON m.conversation_id = o.id
      WHERE o.contact_id = c.contact_id AND o.id <> c.id
        AND m.sender_type = 'customer' AND m.created_at > ours.first_at
    )
  ORDER BY ours.first_at DESC;
$$;
REVOKE ALL ON FUNCTION public.team_quiet_chats(UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_quiet_chats(UUID, INTEGER, INTEGER) TO service_role;
