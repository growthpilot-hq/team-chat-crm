-- Who can see what after 061. Run after team-local-stubs.sql and every
-- migration. Any wrong answer raises and fails the run.
\set ON_ERROR_STOP on

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-0000000000b0', 'boss@example.test',  '{"full_name":"Boss"}'),
  ('00000000-0000-0000-0000-0000000000a1', 'aiman@example.test', '{"full_name":"Aiman"}'),
  ('00000000-0000-0000-0000-0000000000a2', 'mei@example.test',   '{"full_name":"Mei"}');

UPDATE profiles SET account_id = (SELECT account_id FROM profiles WHERE user_id = '00000000-0000-0000-0000-0000000000b0'),
                    account_role = 'agent'
WHERE user_id IN ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2');

CREATE TEMP TABLE acct AS SELECT account_id AS id FROM profiles WHERE user_id = '00000000-0000-0000-0000-0000000000b0';
GRANT SELECT ON acct TO authenticated;

INSERT INTO team_numbers (session_id, account_id, user_id)
SELECT s, id, u::uuid FROM acct, (VALUES
  ('s-aiman', '00000000-0000-0000-0000-0000000000a1'),
  ('s-mei',   '00000000-0000-0000-0000-0000000000a2')) v(s, u);

INSERT INTO contacts (id, account_id, user_id, phone, name)
SELECT c.id::uuid, acct.id, c.u::uuid, c.phone, c.name FROM acct, (VALUES
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000a1', '60111111111', 'Aimans customer'),
  ('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-0000000000a2', '60222222222', 'Meis customer')
) c(id, u, phone, name);

INSERT INTO conversations (id, account_id, user_id, contact_id, wa_session_id)
SELECT v.id::uuid, acct.id, v.u::uuid, v.c::uuid, v.s FROM acct, (VALUES
  ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000c001', 's-aiman'),
  ('00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-00000000c002', 's-mei'),
  -- the same customer also talks to a second salesman: a separate thread
  ('00000000-0000-0000-0000-00000000d003', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-00000000c001', 's-mei')
) v(id, u, c, s);

INSERT INTO messages (conversation_id, sender_type, content_type, content_text, message_id)
SELECT id, 'customer', 'text', 'hello', 'wa-' || id FROM conversations;

CREATE FUNCTION pg_temp.expect(label TEXT, got BIGINT, want BIGINT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAIL %: got %, want %', label, got, want; END IF;
  RETURN 'ok   ' || label;
END $$;

SET ROLE authenticated;

-- Salesman -------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false) \g /dev/null
SELECT pg_temp.expect('salesman sees only own threads', (SELECT count(*) FROM conversations), 1);
SELECT pg_temp.expect('salesman sees only own messages', (SELECT count(*) FROM messages), 1);
SELECT pg_temp.expect('salesman sees only own customers', (SELECT count(*) FROM contacts), 1);
SELECT pg_temp.expect('salesman sees only own number', (SELECT count(*) FROM team_numbers), 1);

UPDATE conversations SET wa_session_id = 's-mei', status = 'pending' WHERE id = '00000000-0000-0000-0000-00000000d001';
SELECT pg_temp.expect('salesman cannot move a thread to another number',
  (SELECT count(*) FROM conversations WHERE wa_session_id = 's-aiman' AND status = 'pending'), 1);

UPDATE messages SET content_text = 'tampered' WHERE conversation_id = '00000000-0000-0000-0000-00000000d002';
UPDATE contacts SET name = 'tampered' WHERE id = '00000000-0000-0000-0000-00000000c002';

DO $$
BEGIN
  BEGIN
    INSERT INTO messages (conversation_id, sender_type, content_type, content_text)
    VALUES ('00000000-0000-0000-0000-00000000d002', 'agent', 'text', 'from the wrong salesman');
    RAISE EXCEPTION 'FAIL salesman wrote into another thread';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM dashboard_overview(7);
    RAISE EXCEPTION 'FAIL salesman read the company dashboard';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM dashboard_overview_account(7);
    RAISE EXCEPTION 'FAIL salesman reached the unguarded dashboard';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT 'ok   salesman cannot write elsewhere or open the company dashboard';

-- A thread the salesman starts lands on their own number, whatever they ask for.
INSERT INTO contacts (id, account_id, user_id, phone, name)
SELECT '00000000-0000-0000-0000-00000000c003', id, auth.uid(), '60333333333', 'New lead' FROM acct;
INSERT INTO conversations (account_id, user_id, contact_id, wa_session_id)
SELECT id, auth.uid(), '00000000-0000-0000-0000-00000000c003', 's-mei' FROM acct;
SELECT pg_temp.expect('new thread is on own number',
  (SELECT count(*) FROM conversations WHERE contact_id = '00000000-0000-0000-0000-00000000c003' AND wa_session_id = 's-aiman'), 1);

-- Boss -----------------------------------------------------------
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b0', false) \g /dev/null
SELECT pg_temp.expect('boss sees every thread', (SELECT count(*) FROM conversations), 4);
SELECT pg_temp.expect('boss sees every message', (SELECT count(*) FROM messages), 3);
SELECT pg_temp.expect('boss sees every customer', (SELECT count(*) FROM contacts), 3);
SELECT pg_temp.expect('nothing was tampered with',
  (SELECT count(*) FROM messages WHERE content_text = 'tampered') + (SELECT count(*) FROM contacts WHERE name = 'tampered'), 0);
SELECT pg_temp.expect('boss opens the company dashboard', (dashboard_overview(7) IS NOT NULL)::int, 1);

-- Outsider: owns an account of their own and knows a salesman's number id.
RESET ROLE;
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES ('00000000-0000-0000-0000-0000000000e1', 'outsider@example.test', '{"full_name":"Outsider"}');
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', false) \g /dev/null
INSERT INTO contacts (id, account_id, user_id, phone, name)
SELECT '00000000-0000-0000-0000-00000000c0e1', account_id, auth.uid(), '60999999999', 'Victim' FROM profiles WHERE user_id = auth.uid();
INSERT INTO conversations (account_id, user_id, contact_id, wa_session_id)
SELECT account_id, auth.uid(), '00000000-0000-0000-0000-00000000c0e1', 's-aiman' FROM profiles WHERE user_id = auth.uid();
SELECT pg_temp.expect('outsider cannot use a company number',
  (SELECT count(*) FROM conversations WHERE wa_session_id = 's-aiman'), 0);
SELECT pg_temp.expect('outsider sees no company number', (SELECT count(*) FROM team_numbers), 0);

RESET ROLE;
SELECT pg_temp.expect('chat files are private', (SELECT count(*) FROM storage.buckets WHERE id = 'chat-media' AND public), 0);
-- The company's own folder, so a "any member may read" rule would show up.
INSERT INTO storage.objects (bucket_id, name, owner_id)
SELECT 'chat-media', 'account-' || id || v.path, v.owner FROM acct, (VALUES
  ('/inbound/ic.jpg', NULL), ('/draft.jpg', '00000000-0000-0000-0000-0000000000a1')) v(path, owner);
GRANT SELECT ON storage.objects TO anon, authenticated;
SET ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
SELECT pg_temp.expect('a stranger reads no chat file', (SELECT count(*) FROM storage.objects), 0);
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false) \g /dev/null
SELECT pg_temp.expect('staff read only their own upload directly', (SELECT count(*) FROM storage.objects), 1);
RESET ROLE;
GRANT UPDATE, DELETE ON storage.objects TO authenticated;
SET ROLE authenticated;
DELETE FROM storage.objects WHERE name LIKE '%ic.jpg';
RESET ROLE;
SELECT pg_temp.expect('staff cannot delete a customer file', (SELECT count(*) FROM storage.objects), 2);

-- Taking over another salesman's customer through a thread.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false) \g /dev/null
UPDATE conversations SET contact_id = '00000000-0000-0000-0000-00000000c002' WHERE id = '00000000-0000-0000-0000-00000000d001';
SELECT pg_temp.expect('salesman cannot repoint a thread at another customer',
  (SELECT count(*) FROM contacts WHERE id = '00000000-0000-0000-0000-00000000c002'), 0);
DO $$
BEGIN
  INSERT INTO conversations (account_id, user_id, contact_id)
  SELECT account_id, auth.uid(), '00000000-0000-0000-0000-00000000c002' FROM profiles WHERE user_id = auth.uid();
  RAISE EXCEPTION 'FAIL salesman opened a thread on another customer';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
SELECT 'ok   salesman cannot open a thread on another customer';
UPDATE conversations SET assigned_agent_id = '00000000-0000-0000-0000-0000000000a2' WHERE id = '00000000-0000-0000-0000-00000000d001';
SELECT pg_temp.expect('a staff-number chat stays with its owner',
  (SELECT count(*) FROM conversations WHERE id = '00000000-0000-0000-0000-00000000d001' AND assigned_agent_id = '00000000-0000-0000-0000-0000000000a2'), 0);
SELECT pg_temp.expect('salesman sees no broadcast', (SELECT count(*) FROM broadcasts), 0);

-- Automations and flows (063): they act on every number, so boss only.
RESET ROLE;
INSERT INTO automations (id, account_id, user_id, name, trigger_type, is_active)
SELECT '00000000-0000-0000-0000-00000000f001', id, '00000000-0000-0000-0000-0000000000b0', 'Boss rule', 'keyword_match', TRUE FROM acct;
INSERT INTO flows (id, account_id, user_id, name, trigger_type)
SELECT '00000000-0000-0000-0000-00000000f002', id, '00000000-0000-0000-0000-0000000000b0', 'Boss menu', 'keyword' FROM acct;
INSERT INTO automation_logs (automation_id, account_id, user_id, trigger_event, status)
SELECT '00000000-0000-0000-0000-00000000f001', id, '00000000-0000-0000-0000-0000000000b0', 'keyword_match', 'success' FROM acct;
INSERT INTO flow_runs (flow_id, account_id, user_id, contact_id, conversation_id, status)
SELECT '00000000-0000-0000-0000-00000000f002', id, '00000000-0000-0000-0000-0000000000b0',
       '00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000d002', 'active' FROM acct;
INSERT INTO team_bot_sends (account_id, session_id, conversation_id, body)
SELECT id, 's-mei', '00000000-0000-0000-0000-00000000d002', 'private' FROM acct;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false) \g /dev/null
UPDATE automations SET name = 'hijacked';
UPDATE flows SET name = 'hijacked';
DELETE FROM automations;
DO $$
BEGIN
  BEGIN
    INSERT INTO automations (account_id, user_id, name, trigger_type)
    SELECT id, auth.uid(), 'Mine', 'new_message_received' FROM acct;
    RAISE EXCEPTION 'FAIL salesman made an automation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO flows (account_id, user_id, name, trigger_type)
    SELECT id, auth.uid(), 'Mine', 'keyword' FROM acct;
    RAISE EXCEPTION 'FAIL salesman made a flow';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT 'ok   salesman cannot make automations or flows';
SELECT pg_temp.expect('salesman reads no run history',
  (SELECT count(*) FROM automation_logs) + (SELECT count(*) FROM flow_runs), 0);
SELECT pg_temp.expect('nobody signed in reads the send log', (SELECT count(*) FROM team_bot_sends), 0);

SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b0', false) \g /dev/null
SELECT pg_temp.expect('rules survived the salesman',
  (SELECT count(*) FROM automations WHERE name = 'Boss rule') + (SELECT count(*) FROM flows WHERE name = 'Boss menu'), 2);
UPDATE automations SET name = 'Boss rule 2';
SELECT pg_temp.expect('boss edits automations', (SELECT count(*) FROM automations WHERE name = 'Boss rule 2'), 1);
SELECT pg_temp.expect('boss reads run history', (SELECT count(*) FROM automation_logs) + (SELECT count(*) FROM flow_runs), 2);

-- A salesman cannot delete a customer (it would take the other numbers' chats).
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false) \g /dev/null
DELETE FROM contacts WHERE id = '00000000-0000-0000-0000-00000000c001';
DO $$
BEGIN
  BEGIN
    PERFORM team_claim_bot_send(gen_random_uuid(), 's', gen_random_uuid(), 'x', 9, 9, 9);
    RAISE EXCEPTION 'FAIL salesman called the send claim';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b0', false) \g /dev/null
SELECT pg_temp.expect('salesman cannot delete a shared customer',
  (SELECT count(*) FROM contacts WHERE id = '00000000-0000-0000-0000-00000000c001'), 1);

-- The limits, in the real SQL.
RESET ROLE;
DELETE FROM team_bot_sends;
CREATE TEMP TABLE claims AS
SELECT team_claim_bot_send((SELECT id FROM acct), 's-aiman', '00000000-0000-0000-0000-00000000d001', 'x', 2, 3, 9) AS r
FROM generate_series(1, 4);
SELECT pg_temp.expect('two sends allowed per chat limit', (SELECT count(*) FROM claims WHERE r ? 'id'), 2);
SELECT pg_temp.expect('the rest refused', (SELECT count(*) FROM claims WHERE r ? 'refused'), 2);

UPDATE conversations SET assigned_agent_id = '00000000-0000-0000-0000-0000000000a1', ai_reply_count = 0
WHERE id = '00000000-0000-0000-0000-00000000d001';
SELECT pg_temp.expect('AI may reply in a staff-number chat assigned to its owner',
  claim_ai_reply_slot('00000000-0000-0000-0000-00000000d001', 1)::int, 1);
SELECT pg_temp.expect('AI reply cap still holds',
  claim_ai_reply_slot('00000000-0000-0000-0000-00000000d001', 1)::int, 0);

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false) \g /dev/null
DO $$
BEGIN
  BEGIN
    PERFORM replace_flow_graph('00000000-0000-0000-0000-00000000f002', '[]'::jsonb, '{"name":"hijacked"}'::jsonb);
    RAISE EXCEPTION 'FAIL salesman rewrote a flow';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM replace_flow_nodes_unguarded('00000000-0000-0000-0000-00000000f002', '[]'::jsonb);
    RAISE EXCEPTION 'FAIL salesman reached the unguarded flow editor';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT 'ok   salesman cannot rewrite a flow through the editor function';
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b0', false) \g /dev/null
SELECT pg_temp.expect('boss saves a flow through the editor function',
  (replace_flow_graph('00000000-0000-0000-0000-00000000f002', '[]'::jsonb, '{"name":"Boss menu 2"}'::jsonb) IS NOT NULL)::int, 1);

-- Follow-ups -----------------------------------------------------
RESET ROLE;
-- Aiman answered his customer two days ago and heard nothing. Mei's customer
-- only ever got a fixed automatic message, which is not an answer. The shared
-- customer is chased in neither chat while writing to the other.
DELETE FROM messages;
INSERT INTO messages (conversation_id, sender_type, content_type, content_text, ai_generated, created_at) VALUES
  ('00000000-0000-0000-0000-00000000d001', 'customer', 'text', 'monthly how much', false, now() - interval '49 hours'),
  ('00000000-0000-0000-0000-00000000d001', 'agent',    'text', 'what budget?',     false, now() - interval '48 hours'),
  ('00000000-0000-0000-0000-00000000d002', 'customer', 'text', 'hello',            false, now() - interval '49 hours'),
  ('00000000-0000-0000-0000-00000000d002', 'bot',      'text', 'we are closed',    false, now() - interval '48 hours');
UPDATE conversations SET status = 'open';
SELECT pg_temp.expect('only the answered, silent chat is chased',
  (SELECT count(*) FROM team_quiet_chats((SELECT id FROM acct), 1, 10)), 1);
SELECT pg_temp.expect('it is Aiman''s chat, quiet since his answer',
  (SELECT count(*) FROM team_quiet_chats((SELECT id FROM acct), 1, 10)
   WHERE conversation_id = '00000000-0000-0000-0000-00000000d001' AND quiet_since < now() - interval '47 hours'), 1);
SELECT pg_temp.expect('not before the first day is up',
  (SELECT count(*) FROM team_quiet_chats((SELECT id FROM acct), 3, 10)), 0);

INSERT INTO messages (conversation_id, sender_type, content_type, content_text, created_at)
VALUES ('00000000-0000-0000-0000-00000000d003', 'customer', 'text', 'asking your colleague', now() - interval '1 hour');
SELECT pg_temp.expect('not while the customer writes to a colleague',
  (SELECT count(*) FROM team_quiet_chats((SELECT id FROM acct), 1, 10)), 0);

INSERT INTO team_followups (account_id, conversation_id, quiet_since, step, total_steps, status)
SELECT acct.id, v.c::uuid, now() - interval '2 days', 1, 3, 'due' FROM acct,
  (VALUES ('00000000-0000-0000-0000-00000000d001'), ('00000000-0000-0000-0000-00000000d002')) v(c);
INSERT INTO team_followup_settings (account_id) SELECT id FROM acct;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false) \g /dev/null
SELECT pg_temp.expect('salesman sees only own follow-ups', (SELECT count(*) FROM team_followups), 1);
SELECT pg_temp.expect('salesman cannot read the follow-up settings', (SELECT count(*) FROM team_followup_settings), 0);
UPDATE team_followups SET draft = 'tampered';
DELETE FROM team_followups;
DO $$
BEGIN
  BEGIN
    PERFORM team_quiet_chats((SELECT id FROM acct), 1, 10);
    RAISE EXCEPTION 'FAIL salesman searched every chat';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT 'ok   salesman cannot search every chat';
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b0', false) \g /dev/null
SELECT pg_temp.expect('boss sees every follow-up, unchanged by the salesman',
  (SELECT count(*) FROM team_followups WHERE draft = ''), 2);

-- Lead system tokens are for the server only, not even the company's own boss.
RESET ROLE;
INSERT INTO lead_links (account_id, url, token) SELECT id, 'https://leads.example.test', 'sealed' FROM acct;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b0', false) \g /dev/null
DO $$
BEGIN
  BEGIN
    PERFORM 1 FROM lead_links;
    RAISE EXCEPTION 'FAIL a signed-in user read the lead links';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT 'ok   nobody signed in can read a lead system token';
RESET ROLE;

-- Messages waiting for the office Mac (073) -------------------------
RESET ROLE;
INSERT INTO messages (id, conversation_id, sender_type, content_type, content_text, status) VALUES
  ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000d001', 'agent', 'text', 'waited too long', 'sending'),
  ('00000000-0000-0000-0000-00000000e002', '00000000-0000-0000-0000-00000000d001', 'agent', 'text', 'just written', 'sending');
INSERT INTO team_outbox (message_id, session_id, chat_id, created_at) VALUES
  ('00000000-0000-0000-0000-00000000e001', 's-aiman', '60111111111@c.us', now() - interval '3 minutes'),
  ('00000000-0000-0000-0000-00000000e002', 's-aiman', '60111111111@c.us', now());

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b0', false) \g /dev/null
DO $$
BEGIN
  BEGIN
    INSERT INTO team_outbox (message_id, session_id, chat_id)
    VALUES ('00000000-0000-0000-0000-00000000e002', 's-aiman', '60999999999@c.us');
    RAISE EXCEPTION 'FAIL a signed-in user queued a WhatsApp message directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM team_expire_outbox();
    RAISE EXCEPTION 'FAIL a signed-in user ran the expiry';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT 'ok   nobody signed in can put a message on the waiting list';
RESET ROLE;

SELECT team_expire_outbox() \g /dev/null
SELECT pg_temp.expect('a message the Mac never picked up is marked not sent',
  (SELECT count(*) FROM messages WHERE id = '00000000-0000-0000-0000-00000000e001' AND status = 'failed' AND error_title LIKE 'Not sent.%'), 1);
SELECT pg_temp.expect('a fresh one keeps waiting',
  (SELECT count(*) FROM team_outbox o JOIN messages m ON m.id = o.message_id WHERE m.status = 'sending'), 1);
