-- ============================================================
-- WhatsApp through the gateway, one number per staff member.
--
-- Boss (account owner/admin) sees every chat. Salesman and
-- acquisition (role 'agent') see only chats on their own number.
-- The rules below are RESTRICTIVE policies, so they narrow the
-- account-wide policies without editing them.
-- ============================================================

-- Which gateway session belongs to which team member. Written by the
-- server only (scripts/link-number.mjs).
CREATE TABLE IF NOT EXISTS team_numbers (
  session_id TEXT PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, user_id)
);

ALTER TABLE team_numbers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_numbers_read ON team_numbers;
CREATE POLICY team_numbers_read ON team_numbers FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR is_account_member(account_id, 'admin'));

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS wa_session_id TEXT,
  ADD COLUMN IF NOT EXISTS wa_chat_id TEXT;

-- One thread per customer per staff number (before: one per customer).
DROP INDEX IF EXISTS idx_conversations_account_contact;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_account_contact_number
  ON conversations (account_id, contact_id, wa_session_id) NULLS NOT DISTINCT;

-- A signed-in user cannot move a thread to another number, and a thread a
-- salesman starts is always on their own number.
CREATE OR REPLACE FUNCTION public.team_guard_conversation_number()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW; -- server (service role)
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.wa_session_id IS NULL OR NOT is_account_member(NEW.account_id, 'admin') THEN
      NEW.wa_session_id := (
        SELECT n.session_id FROM team_numbers n
        WHERE n.account_id = NEW.account_id AND n.user_id = auth.uid()
      );
      NEW.wa_chat_id := NULL;
    END IF;
  ELSE
    NEW.wa_session_id := OLD.wa_session_id;
    NEW.wa_chat_id := OLD.wa_chat_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS team_guard_conversation_number ON conversations;
CREATE TRIGGER team_guard_conversation_number
  BEFORE INSERT OR UPDATE ON conversations
  FOR EACH ROW EXECUTE FUNCTION public.team_guard_conversation_number();

DROP POLICY IF EXISTS team_own_number ON conversations;
CREATE POLICY team_own_number ON conversations AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    is_account_member(account_id, 'admin')
    OR wa_session_id IN (SELECT n.session_id FROM team_numbers n WHERE n.user_id = auth.uid())
  )
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR wa_session_id IN (SELECT n.session_id FROM team_numbers n WHERE n.user_id = auth.uid())
  );

-- The subqueries below are themselves filtered by the policies above.
DROP POLICY IF EXISTS team_own_number ON messages;
CREATE POLICY team_own_number ON messages AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = messages.conversation_id));

DROP POLICY IF EXISTS team_own_number ON message_reactions;
CREATE POLICY team_own_number ON message_reactions AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = message_reactions.conversation_id));

DROP POLICY IF EXISTS team_own_number ON contacts;
CREATE POLICY team_own_number ON contacts AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    is_account_member(account_id, 'admin')
    OR user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM conversations c WHERE c.contact_id = contacts.id)
  );

DROP POLICY IF EXISTS team_own_number ON contact_notes;
CREATE POLICY team_own_number ON contact_notes AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_notes.contact_id));

DROP POLICY IF EXISTS team_own_number ON contact_tags;
CREATE POLICY team_own_number ON contact_tags AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_tags.contact_id));

DROP POLICY IF EXISTS team_own_number ON contact_custom_values;
CREATE POLICY team_own_number ON contact_custom_values AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_custom_values.contact_id));

DROP POLICY IF EXISTS team_own_number ON deals;
CREATE POLICY team_own_number ON deals AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    is_account_member(account_id, 'admin')
    OR user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM contacts c WHERE c.id = deals.contact_id)
  );

-- The dashboard numbers are account-wide and bypass row security
-- (names, phones, message previews), so only the boss may call it.
DO $$
BEGIN
  IF to_regprocedure('public.dashboard_overview_account(integer,text)') IS NULL THEN
    ALTER FUNCTION public.dashboard_overview(INTEGER, TEXT) RENAME TO dashboard_overview_account;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.dashboard_overview_account(INTEGER, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.dashboard_overview(p_days INTEGER, p_tz TEXT DEFAULT 'UTC')
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.user_id = auth.uid() AND is_account_member(p.account_id, 'admin')
  ) THEN
    RAISE EXCEPTION 'dashboard is for the boss only' USING ERRCODE = '42501';
  END IF;
  RETURN dashboard_overview_account(p_days, p_tz);
END;
$$;
REVOKE ALL ON FUNCTION public.dashboard_overview(INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dashboard_overview(INTEGER, TEXT) TO authenticated, service_role;
