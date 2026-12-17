-- ============================================================
-- Automations, flows and AI replies on staff numbers.
-- ============================================================

-- Deleting a contact also deletes every number's chats with them, past the
-- row rules, so only the boss may do it.
DROP POLICY IF EXISTS team_boss_delete ON contacts;
CREATE POLICY team_boss_delete ON contacts AS RESTRICTIVE FOR DELETE TO authenticated
  USING (is_account_member(account_id, 'admin'));

-- The linked phone, filled in by the server, so company numbers never get
-- bot replies from each other.
ALTER TABLE team_numbers ADD COLUMN IF NOT EXISTS phone TEXT;

-- Every automatic message. Used for the sending limits and to tell the
-- bot's own message apart from a reply typed on the phone. Server only:
-- row security is on with no policy.
CREATE TABLE IF NOT EXISTS team_bot_sends (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  session_id      TEXT NOT NULL,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  wa_message_id   TEXT,
  body            TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_team_bot_sends_number ON team_bot_sends (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_team_bot_sends_chat ON team_bot_sends (conversation_id, created_at);
ALTER TABLE team_bot_sends ENABLE ROW LEVEL SECURITY;

-- Automations and flows act on every staff number, so only the boss may
-- change them, and only the boss may read their run history (it quotes
-- other people's customers).
DO $$
DECLARE
  t TEXT;
  scope TEXT;
BEGIN
  FOR t, scope IN VALUES
    ('automations', 'is_account_member(automations.account_id, ''admin'')'),
    ('flows', 'is_account_member(flows.account_id, ''admin'')'),
    ('automation_steps', 'EXISTS (SELECT 1 FROM automations a WHERE a.id = automation_steps.automation_id AND is_account_member(a.account_id, ''admin''))'),
    ('flow_nodes', 'EXISTS (SELECT 1 FROM flows f WHERE f.id = flow_nodes.flow_id AND is_account_member(f.account_id, ''admin''))')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS team_boss_insert ON %I', t);
    EXECUTE format('CREATE POLICY team_boss_insert ON %I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (%s)', t, scope);
    EXECUTE format('DROP POLICY IF EXISTS team_boss_update ON %I', t);
    EXECUTE format('CREATE POLICY team_boss_update ON %I AS RESTRICTIVE FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', t, scope, scope);
    EXECUTE format('DROP POLICY IF EXISTS team_boss_delete ON %I', t);
    EXECUTE format('CREATE POLICY team_boss_delete ON %I AS RESTRICTIVE FOR DELETE TO authenticated USING (%s)', t, scope);
  END LOOP;
END $$;

DROP POLICY IF EXISTS team_boss_read ON automation_logs;
CREATE POLICY team_boss_read ON automation_logs AS RESTRICTIVE FOR SELECT TO authenticated
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS team_boss_read ON flow_runs;
CREATE POLICY team_boss_read ON flow_runs AS RESTRICTIVE FOR SELECT TO authenticated
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS team_boss_read ON flow_run_events;
CREATE POLICY team_boss_read ON flow_run_events AS RESTRICTIVE FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM flow_runs r WHERE r.id = flow_run_events.flow_run_id));

-- Check the limits and record the send in one step, so messages arriving
-- together cannot slip past them.
CREATE OR REPLACE FUNCTION public.team_claim_bot_send(
  p_account UUID, p_session TEXT, p_conversation UUID, p_body TEXT,
  p_chat_hour INTEGER, p_number_hour INTEGER, p_number_day INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_session));
  IF (SELECT count(*) FROM team_bot_sends
      WHERE conversation_id = p_conversation AND created_at > now() - INTERVAL '1 hour') >= p_chat_hour THEN
    RETURN jsonb_build_object('refused', 'Too many automatic messages in this chat this hour');
  END IF;
  IF (SELECT count(*) FROM team_bot_sends
      WHERE session_id = p_session AND created_at > now() - INTERVAL '1 hour') >= p_number_hour THEN
    RETURN jsonb_build_object('refused', 'This number reached its hourly limit for automatic messages');
  END IF;
  IF (SELECT count(*) FROM team_bot_sends
      WHERE session_id = p_session AND created_at > now() - INTERVAL '24 hours') >= p_number_day THEN
    RETURN jsonb_build_object('refused', 'This number reached its daily limit for automatic messages');
  END IF;
  INSERT INTO team_bot_sends (account_id, session_id, conversation_id, body)
  VALUES (p_account, p_session, p_conversation, p_body)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.team_claim_bot_send(UUID, TEXT, UUID, TEXT, INTEGER, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_claim_bot_send(UUID, TEXT, UUID, TEXT, INTEGER, INTEGER, INTEGER)
  TO service_role;

-- The flow editor function runs past row security and lets any 'agent'
-- through, so it gets the same boss-only check. replace_flow_graph calls it.
DO $$
BEGIN
  IF to_regprocedure('public.replace_flow_nodes_unguarded(uuid,jsonb)') IS NULL THEN
    ALTER FUNCTION public.replace_flow_nodes(UUID, JSONB) RENAME TO replace_flow_nodes_unguarded;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.replace_flow_nodes_unguarded(UUID, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.replace_flow_nodes(p_flow_id UUID, p_nodes JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM flows f WHERE f.id = p_flow_id AND is_account_member(f.account_id, 'admin')) THEN
    RAISE EXCEPTION 'Flow not found' USING ERRCODE = '42501';
  END IF;
  RETURN replace_flow_nodes_unguarded(p_flow_id, p_nodes);
END;
$$;
REVOKE ALL ON FUNCTION public.replace_flow_nodes(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_flow_nodes(UUID, JSONB) TO authenticated, service_role;

-- The AI reply counter refuses a chat assigned to a person. Every chat on
-- a staff number is assigned to its owner, so there the app's own "has a
-- person replied lately" check decides instead.
CREATE OR REPLACE FUNCTION public.claim_ai_reply_slot(conversation_id UUID, max_replies INTEGER)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH claimed AS (
    UPDATE conversations
    SET ai_reply_count = ai_reply_count + 1
    WHERE id = conversation_id
      AND ai_reply_count < max_replies
      AND NOT ai_autoreply_disabled
      AND (assigned_agent_id IS NULL OR wa_session_id IS NOT NULL)
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM claimed);
$$;
REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) TO service_role;

-- Whether the gateway still has the phone linked, so the inbox can say so.
ALTER TABLE team_numbers ADD COLUMN IF NOT EXISTS status TEXT;

-- A chat on a staff number is sent from that person's phone and only they and
-- the boss can see it, so assigning it to anyone else would only mislead.
CREATE OR REPLACE FUNCTION public.team_keep_owner_assigned()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.wa_session_id IS NOT NULL AND NEW.assigned_agent_id IS NOT NULL
     AND NEW.assigned_agent_id IS DISTINCT FROM
         (SELECT user_id FROM team_numbers WHERE session_id = NEW.wa_session_id) THEN
    NEW.assigned_agent_id := OLD.assigned_agent_id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS zz_team_keep_owner_assigned ON conversations;
CREATE TRIGGER zz_team_keep_owner_assigned BEFORE UPDATE OF assigned_agent_id ON conversations
  FOR EACH ROW EXECUTE FUNCTION public.team_keep_owner_assigned();

-- Nor may one person change or remove files another uploaded.
DROP POLICY IF EXISTS team_own_files_update ON storage.objects;
CREATE POLICY team_own_files_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (bucket_id NOT IN ('chat-media', 'flow-media') OR owner_id = (SELECT auth.uid())::text);
DROP POLICY IF EXISTS team_own_files_delete ON storage.objects;
CREATE POLICY team_own_files_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
  USING (bucket_id NOT IN ('chat-media', 'flow-media') OR owner_id = (SELECT auth.uid())::text);

-- Broadcasts are the boss's: the recipient list names every customer.
DROP POLICY IF EXISTS team_boss_only ON broadcasts;
CREATE POLICY team_boss_only ON broadcasts AS RESTRICTIVE FOR ALL TO authenticated
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS team_boss_only ON broadcast_recipients;
CREATE POLICY team_boss_only ON broadcast_recipients AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (
    SELECT 1 FROM broadcasts b WHERE b.id = broadcast_recipients.broadcast_id AND is_account_member(b.account_id, 'admin')
  ));
