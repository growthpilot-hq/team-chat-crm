-- ============================================================
-- A replacement number takes over the old number's chats.
--
-- Staff see a chat only while it sits on their linked number, so when
-- a banned or lost number is replaced by a new gateway session the old
-- chats have to move with it. Done here so it holds however the number
-- is changed.
-- ============================================================

-- The saved phone belongs to the old number; it is read again when needed.
CREATE OR REPLACE FUNCTION public.team_forget_old_phone()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.session_id IS DISTINCT FROM OLD.session_id THEN
    NEW.phone := NULL;
    NEW.status := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS team_forget_old_phone ON team_numbers;
CREATE TRIGGER team_forget_old_phone
  BEFORE UPDATE ON team_numbers
  FOR EACH ROW EXECUTE FUNCTION public.team_forget_old_phone();

CREATE OR REPLACE FUNCTION public.team_move_chats_to_new_number()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  replaced TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    replaced := OLD.session_id;
  END IF;

  UPDATE conversations c
  SET wa_session_id = NEW.session_id
  WHERE c.account_id = NEW.account_id
    AND c.wa_session_id <> NEW.session_id
    AND (
      c.wa_session_id = replaced
      -- The old number was removed first and the new one added after.
      OR (
        c.user_id = NEW.user_id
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
REVOKE ALL ON FUNCTION public.team_move_chats_to_new_number() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS team_move_chats_to_new_number ON team_numbers;
CREATE TRIGGER team_move_chats_to_new_number
  AFTER INSERT OR UPDATE OF session_id ON team_numbers
  FOR EACH ROW EXECUTE FUNCTION public.team_move_chats_to_new_number();
