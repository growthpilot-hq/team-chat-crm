-- ============================================================
-- Deleting a staff login keeps the company's records.
--
-- The app files contacts, chats, deals and so on under the person who
-- created them and deletes them with that login. Before the login
-- goes, they are handed to the company account's owner instead.
-- ============================================================

CREATE OR REPLACE FUNCTION public.team_keep_records_of_deleted_login()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  filed RECORD;
BEGIN
  UPDATE conversations SET assigned_agent_id = NULL WHERE assigned_agent_id = OLD.id;

  -- Found from the database itself, so tables added later are covered too.
  FOR filed IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f'
      AND c.confdeltype = 'c'
      AND c.confrelid = 'auth.users'::regclass
      AND c.connamespace = 'public'::regnamespace
      -- These describe the person, not the company, and go with them.
      AND c.conrelid::regclass::text NOT IN ('profiles', 'member_presence', 'notifications', 'team_numbers')
  LOOP
    EXECUTE format(
      'UPDATE %s t SET %I = a.owner_user_id FROM accounts a
       WHERE a.id = t.account_id AND t.%I = $1 AND a.owner_user_id <> $1',
      filed.tbl, filed.col, filed.col
    ) USING OLD.id;
  END LOOP;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.team_keep_records_of_deleted_login() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS team_keep_records_of_deleted_login ON auth.users;
CREATE TRIGGER team_keep_records_of_deleted_login
  BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.team_keep_records_of_deleted_login();

-- The boss now holds a leaver's chats. Changing the boss's own number must not
-- pull them off the leaver's number, which is how a successor picks them up.
CREATE OR REPLACE FUNCTION public.team_move_chats_to_new_number()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  replaced TEXT;
  for_owner BOOLEAN;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    replaced := OLD.session_id;
  END IF;
  SELECT a.owner_user_id = NEW.user_id INTO for_owner FROM accounts a WHERE a.id = NEW.account_id;

  UPDATE conversations c
  SET wa_session_id = NEW.session_id
  WHERE c.account_id = NEW.account_id
    AND c.wa_session_id <> NEW.session_id
    AND (
      c.wa_session_id = replaced
      -- The old number was removed first and the new one added after.
      OR (
        c.user_id = NEW.user_id
        AND (NOT for_owner OR c.assigned_agent_id = NEW.user_id)
        AND NOT EXISTS (SELECT 1 FROM team_numbers n WHERE n.session_id = c.wa_session_id)
      )
    )
    -- One thread per customer per number.
    AND NOT EXISTS (
      SELECT 1 FROM conversations d
      WHERE d.account_id = c.account_id
        AND d.contact_id = c.contact_id
        AND d.wa_session_id = NEW.session_id
    );
  RETURN NULL;
END;
$$;
