-- The sales follow-up rules after 072, on the data team-access.sql made.
\set ON_ERROR_STOP on

CREATE FUNCTION pg_temp.expect(label TEXT, got TEXT, want TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAIL %: got %, want %', label, got, want; END IF;
  RETURN 'ok   ' || label;
END $$;

CREATE TEMP VIEW lead AS
  SELECT d.id AS deal_id, d.contact_id, s.sales_key AS stage, d.status, d.lost_reason, d.assigned_to,
         t.id AS task_id, t.kind, t.step, round(extract(epoch FROM t.due_at - now()) / 86400)::int AS in_days,
         a.id AS appt_id, a.status AS appt
  FROM deals d
  JOIN pipeline_stages s ON s.id = d.stage_id
  LEFT JOIN lead_tasks t ON t.deal_id = d.id AND t.done_at IS NULL
  LEFT JOIN lead_appointments a ON a.deal_id = d.id AND a.status IN ('booked', 'confirmed')
  WHERE d.is_lead;
ALTER VIEW lead SET (security_invoker = true);
GRANT SELECT ON lead TO authenticated;

CREATE TEMP VIEW stage_tags AS
  SELECT ct.contact_id, string_agg(t.sales_key, ',' ORDER BY t.sales_key) AS keys
  FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE t.sales_key IS NOT NULL GROUP BY 1;
ALTER VIEW stage_tags SET (security_invoker = true);
GRANT SELECT ON stage_tags TO authenticated;

\set aiman '00000000-0000-0000-0000-0000000000a1'
\set mei '00000000-0000-0000-0000-0000000000a2'
\set boss '00000000-0000-0000-0000-0000000000b0'
\set c1 '00000000-0000-0000-0000-00000000c001'
\set c2 '00000000-0000-0000-0000-00000000c002'

\set stages '[{"key":"new","name":"New lead"},{"key":"contacted","name":"Contacted"},{"key":"fu1","name":"1st follow-up"},{"key":"fu2","name":"2nd follow-up"},{"key":"fu3","name":"3rd follow-up"},{"key":"fu4","name":"4th follow-up"},{"key":"fu5","name":"5th follow-up"},{"key":"appointment","name":"Appointment booked"},{"key":"confirmed","name":"Confirmed"},{"key":"no_show","name":"No show"},{"key":"showed","name":"Showed up"},{"key":"negotiation","name":"Negotiating"},{"key":"deposit","name":"Deposit paid"},{"key":"nurture","name":"Keep in touch"},{"key":"won","name":"Won"},{"key":"lost","name":"Lost"}]'
\set tags '[{"key":"stage:new","name":"New lead","color":"#000000"},{"key":"stage:contacted","name":"Contacted","color":"#000000"},{"key":"stage:fu1","name":"1st follow-up","color":"#000000"},{"key":"stage:fu2","name":"2nd follow-up","color":"#000000"},{"key":"stage:no_show","name":"Stage no show","color":"#000000"},{"key":"flag:no_show","name":"No show","color":"#000000"},{"key":"flag:hot","name":"Hot","color":"#000000"}]'
SELECT jsonb_agg(x || '{"color":"#000000"}') AS stages FROM jsonb_array_elements(:'stages'::jsonb) x \gset

SET ROLE authenticated;

SELECT set_config('request.jwt.claim.sub', :'aiman', false) \g /dev/null
DO $$ BEGIN
  PERFORM sales_setup('Sales', '[]', '[]');
  RAISE EXCEPTION 'FAIL a salesman could set up sales';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

SELECT set_config('request.jwt.claim.sub', :'boss', false) \g /dev/null
SELECT sales_setup('Sales', :'stages'::jsonb, :'tags'::jsonb) \g /dev/null
SELECT sales_setup('Sales again', :'stages'::jsonb, :'tags'::jsonb) \g /dev/null
SELECT pg_temp.expect('set up once', (SELECT count(*) FROM pipelines WHERE name LIKE 'Sales%')::text, '1');
SELECT pg_temp.expect('recent chats become leads', (SELECT count(*) FROM lead)::text, '2');
SELECT pg_temp.expect('unanswered chat is a new lead with a first contact due',
  (SELECT stage || ' ' || kind FROM lead WHERE contact_id = :'c2'), 'new first_contact');

SELECT set_config('request.jwt.claim.sub', :'aiman', false) \g /dev/null
SELECT pg_temp.expect('salesman sees only own leads', (SELECT count(*) FROM lead)::text, '1');
SELECT pg_temp.expect('salesman sees only own next steps', (SELECT count(*) FROM lead_tasks)::text, '1');
SELECT deal_id AS d1 FROM lead WHERE contact_id = :'c1' \gset
SELECT pg_temp.expect('lead is filed under its salesman',
  (SELECT p.full_name FROM lead JOIN profiles p ON p.id = lead.assigned_to WHERE deal_id = :'d1'), 'Aiman');

RESET ROLE;
INSERT INTO messages (conversation_id, sender_type, content_type, content_text, message_id)
VALUES ('00000000-0000-0000-0000-00000000d001', 'agent', 'text', 'hi', 'wa-reply-1');
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'aiman', false) \g /dev/null
SELECT pg_temp.expect('first reply moves to contacted, 1st follow-up tomorrow',
  (SELECT concat_ws(' ', stage, kind, step, in_days) FROM lead WHERE deal_id = :'d1'), 'contacted follow_up 1 1');
SELECT pg_temp.expect('customer is tagged with the stage',
  (SELECT keys FROM stage_tags WHERE contact_id = :'c1'), 'stage:contacted');

SELECT sales_task_done((SELECT task_id FROM lead WHERE deal_id = :'d1'), 'no_reply') \g /dev/null
SELECT pg_temp.expect('no reply to the 1st: 2nd follow-up in 2 days',
  (SELECT concat_ws(' ', stage, kind, step, in_days) FROM lead WHERE deal_id = :'d1'), 'fu1 follow_up 2 2');
SELECT sales_task_done((SELECT task_id FROM lead WHERE deal_id = :'d1'), 'no_reply') \g /dev/null
SELECT pg_temp.expect('no reply to the 2nd: 3rd follow-up in 4 days',
  (SELECT concat_ws(' ', stage, kind, step, in_days) FROM lead WHERE deal_id = :'d1'), 'fu2 follow_up 3 4');
SELECT pg_temp.expect('one stage tag at a time',
  (SELECT keys FROM stage_tags WHERE contact_id = :'c1'), 'stage:fu2');
SELECT sales_task_done((SELECT task_id FROM lead WHERE deal_id = :'d1'), 'no_reply') \g /dev/null
SELECT sales_task_done((SELECT task_id FROM lead WHERE deal_id = :'d1'), 'no_reply') \g /dev/null
SELECT sales_task_done((SELECT task_id FROM lead WHERE deal_id = :'d1'), 'no_reply') \g /dev/null
SELECT pg_temp.expect('after the 5th there is no automatic step',
  (SELECT concat_ws(' ', stage, coalesce(kind, 'none')) FROM lead WHERE deal_id = :'d1'), 'fu5 none');

SELECT sales_follow_up(:'d1', now() + interval '3 days', 'call after payday') \g /dev/null
SELECT pg_temp.expect('a step can be set by hand',
  (SELECT concat_ws(' ', kind, in_days) FROM lead WHERE deal_id = :'d1'), 'custom 3');

SELECT sales_book(:'d1', now() + interval '5 days') \g /dev/null
SELECT pg_temp.expect('booking: confirm it the day before',
  (SELECT concat_ws(' ', stage, appt, kind, in_days) FROM lead WHERE deal_id = :'d1'), 'appointment booked confirm 4');
SELECT sales_book(:'d1', now() + interval '8 days') \g /dev/null
SELECT pg_temp.expect('a new time moves the confirm step',
  (SELECT concat_ws(' ', stage, kind, in_days) FROM lead WHERE deal_id = :'d1'), 'appointment confirm 7');
SELECT sales_appointment((SELECT appt_id FROM lead WHERE deal_id = :'d1'), 'confirmed') \g /dev/null
SELECT pg_temp.expect('confirmed', (SELECT concat_ws(' ', stage, appt, coalesce(kind, 'none')) FROM lead WHERE deal_id = :'d1'), 'confirmed confirmed none');
SELECT sales_appointment((SELECT appt_id FROM lead WHERE deal_id = :'d1'), 'no_show') \g /dev/null
SELECT pg_temp.expect('no show: call them back',
  (SELECT concat_ws(' ', stage, kind, coalesce(appt, 'none')) FROM lead WHERE deal_id = :'d1'), 'no_show no_show none');
SELECT pg_temp.expect('no show is tagged',
  (SELECT keys FROM stage_tags WHERE contact_id = :'c1'), 'flag:no_show,stage:no_show');
SELECT sales_book(:'d1', now() + interval '2 days') \g /dev/null
SELECT pg_temp.expect('the no show tag stays after rebooking',
  (SELECT keys FROM stage_tags WHERE contact_id = :'c1'), 'flag:no_show');
SELECT sales_appointment((SELECT appt_id FROM lead WHERE deal_id = :'d1'), 'showed') \g /dev/null
SELECT pg_temp.expect('showed up: follow up tomorrow',
  (SELECT concat_ws(' ', stage, kind, in_days) FROM lead WHERE deal_id = :'d1'), 'showed visit 1');

SELECT sales_move(:'d1', 'lost', 'price') \g /dev/null
SELECT pg_temp.expect('lost closes everything',
  (SELECT concat_ws(' ', stage, status, lost_reason, coalesce(kind, 'none')) FROM lead WHERE deal_id = :'d1'), 'lost lost price none');
UPDATE deals SET status = 'won' WHERE id = :'d1';
SELECT pg_temp.expect('marking won moves to the won stage',
  (SELECT concat_ws(' ', stage, status, coalesce(lost_reason, 'no-reason')) FROM lead WHERE deal_id = :'d1'), 'won won no-reason');
SELECT pg_temp.expect('history is kept',
  (SELECT (count(*) >= 15)::text FROM lead_events WHERE contact_id = :'c1'), 'true');

-- A colleague cannot read or touch them.
SELECT set_config('request.jwt.claim.sub', :'mei', false) \g /dev/null
SELECT pg_temp.expect('colleague sees the shared customer only if she has a chat with them',
  (SELECT count(*) FROM lead WHERE contact_id = :'c1')::text, '1');
SELECT set_config('request.jwt.claim.sub', :'aiman', false) \g /dev/null
SELECT pg_temp.expect('salesman cannot see the other salesman''s history',
  (SELECT count(*) FROM lead_events WHERE contact_id = :'c2')::text, '0');
SELECT set_config('request.jwt.claim.sub', :'boss', false) \g /dev/null
SELECT deal_id AS d2 FROM lead WHERE contact_id = :'c2' \gset
SELECT task_id AS t2 FROM lead WHERE deal_id = :'d2' \gset
SELECT set_config('request.jwt.claim.sub', :'aiman', false) \g /dev/null
SELECT set_config('test.d2', :'d2', false), set_config('test.t2', :'t2', false) \g /dev/null
DO $$ BEGIN
  PERFORM sales_move(current_setting('test.d2')::uuid, 'won');
  RAISE EXCEPTION 'FAIL moved a colleague''s lead';
EXCEPTION WHEN no_data_found THEN NULL;
END $$;
DO $$ BEGIN
  PERFORM sales_task_done(current_setting('test.t2')::uuid, 'done');
  RAISE EXCEPTION 'FAIL finished a colleague''s step';
EXCEPTION WHEN no_data_found THEN NULL;
END $$;
DO $$ BEGIN
  PERFORM sales_book(current_setting('test.d2')::uuid, now() + interval '1 day');
  RAISE EXCEPTION 'FAIL booked for a colleague''s lead';
EXCEPTION WHEN no_data_found THEN NULL;
END $$;

-- A new customer writing in becomes a lead; a group or a colleague does not.
RESET ROLE;
-- As the server does it: nobody signed in.
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
INSERT INTO contacts (id, account_id, user_id, phone, name, wa_user_id)
SELECT v.id::uuid, a.account_id, a.user_id, v.phone, v.name, v.wa FROM profiles a, (VALUES
  ('00000000-0000-0000-0000-00000000e003', '60377777777', 'Walk in', NULL),
  ('00000000-0000-0000-0000-00000000e004', '1203630', 'A group', '1203630@g.us')) v(id, phone, name, wa)
WHERE a.user_id = :'boss';
INSERT INTO conversations (id, account_id, user_id, contact_id, wa_session_id)
SELECT v.id::uuid, a.account_id, :'mei', v.c::uuid, 's-mei' FROM profiles a, (VALUES
  ('00000000-0000-0000-0000-00000000f004', '00000000-0000-0000-0000-00000000e003'),
  ('00000000-0000-0000-0000-00000000f005', '00000000-0000-0000-0000-00000000e004')) v(id, c)
WHERE a.user_id = :'boss';
INSERT INTO messages (conversation_id, sender_type, content_type, content_text, message_id) VALUES
  ('00000000-0000-0000-0000-00000000f004', 'customer', 'text', 'hello', 'wa-new-1'),
  ('00000000-0000-0000-0000-00000000f004', 'customer', 'text', 'there', 'wa-new-2'),
  ('00000000-0000-0000-0000-00000000f005', 'customer', 'text', 'group', 'wa-new-3');
SELECT pg_temp.expect('one lead for a new customer, held by the number''s owner',
  (SELECT string_agg(concat_ws(' ', l.stage, p.full_name), ';') FROM lead l JOIN profiles p ON p.id = l.assigned_to
    WHERE l.contact_id = '00000000-0000-0000-0000-00000000e003'),
  'new ' || (SELECT p.full_name FROM team_numbers n JOIN profiles p ON p.user_id = n.user_id WHERE n.session_id = 's-mei'));
SELECT pg_temp.expect('a group is not a lead',
  (SELECT count(*) FROM lead WHERE contact_id = '00000000-0000-0000-0000-00000000e004')::text, '0');
INSERT INTO contacts (id, account_id, user_id, phone, name)
SELECT '00000000-0000-0000-0000-00000000e005', account_id, user_id, '60355555555', 'Added on the board' FROM profiles WHERE user_id = :'boss';
INSERT INTO deals (account_id, user_id, pipeline_id, stage_id, contact_id, title)
SELECT s.account_id, :'boss', s.pipeline_id, sales_stage(s.pipeline_id, 'new'), '00000000-0000-0000-0000-00000000e005', 'By hand'
FROM sales_settings s;
SELECT pg_temp.expect('a card added on the board is a lead with a next step',
  (SELECT concat_ws(' ', stage, kind) FROM lead WHERE contact_id = '00000000-0000-0000-0000-00000000e005'), 'new first_contact');
DELETE FROM contacts WHERE id = '00000000-0000-0000-0000-00000000c001';
SELECT pg_temp.expect('a customer with history can still be deleted',
  (SELECT count(*) FROM contacts WHERE id = '00000000-0000-0000-0000-00000000c001')::text, '0');
