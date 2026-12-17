-- ============================================================
-- Close two holes before going live.
--   1. A thread can only sit on a number that belongs to the
--      same company account (061 let any account admin name any
--      session id, so an outsider could send as a salesman).
--   2. Chat photos and documents are private. They are read
--      through /api/team/media, which checks the reader can see a
--      message carrying that file.
-- ============================================================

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
    -- A thread makes its customer visible, so staff may only start one for a
    -- customer they can already see (this lookup runs under their own rules).
    IF NOT is_account_member(NEW.account_id, 'admin')
       AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.id = NEW.contact_id) THEN
      RAISE EXCEPTION 'Contact not found' USING ERRCODE = '42501';
    END IF;
    IF NEW.wa_session_id IS NULL
       OR NOT is_account_member(NEW.account_id, 'admin')
       OR NOT EXISTS (
         SELECT 1 FROM team_numbers n
         WHERE n.session_id = NEW.wa_session_id AND n.account_id = NEW.account_id
       ) THEN
      NEW.wa_session_id := (
        SELECT n.session_id FROM team_numbers n
        WHERE n.account_id = NEW.account_id AND n.user_id = auth.uid()
      );
      NEW.wa_chat_id := NULL;
    END IF;
  ELSE
    NEW.wa_session_id := OLD.wa_session_id;
    NEW.wa_chat_id := OLD.wa_chat_id;
    -- Nor may staff point their own thread at someone else's customer.
    IF NOT is_account_member(OLD.account_id, 'admin') AND NEW.contact_id IS NOT NULL THEN
      NEW.contact_id := OLD.contact_id;
      NEW.account_id := OLD.account_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

UPDATE storage.buckets SET public = FALSE WHERE id = 'chat-media';
-- Customers send types outside the bucket's list (zip, heic). They are stored
-- as a plain download rather than being lost.
UPDATE storage.buckets
SET allowed_mime_types = array_append(allowed_mime_types, 'application/octet-stream')
WHERE id = 'chat-media'
  AND allowed_mime_types IS NOT NULL
  AND NOT ('application/octet-stream' = ANY (allowed_mime_types));

DROP POLICY IF EXISTS "Chat media is publicly readable" ON storage.objects;
-- 043 let every company member read every chat file. Policies add up, so it
-- has to go or the one below limits nothing.
DROP POLICY IF EXISTS "Members can read chat media" ON storage.objects;
-- Only what you uploaded yourself (preview and cancel a draft). Everything
-- else is handed out by the server.
DROP POLICY IF EXISTS team_chat_media_own ON storage.objects;
CREATE POLICY team_chat_media_own ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'chat-media' AND owner_id = (SELECT auth.uid())::text);
