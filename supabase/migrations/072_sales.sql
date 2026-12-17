-- ============================================================
-- Sales follow-up, the way GoHighLevel does it.
--
-- A lead is a deal in the company's "Sales" pipeline. Its stage says
-- where the customer is; it has one next step (a task with a time),
-- and possibly an appointment. The rules live here so that dragging a
-- card, tapping a button and receiving a message all behave the same.
-- A company gets none of this until the boss turns it on.
-- ============================================================

CREATE TABLE IF NOT EXISTS sales_settings (
  account_id    UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  pipeline_id   UUID NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  -- Days before the 1st, 2nd … follow-up, each counted from the one before.
  followup_days INTEGER[] NOT NULL DEFAULT '{1,2,4,7,14}'
                CHECK (cardinality(followup_days) BETWEEN 1 AND 5 AND 0 < ALL (followup_days) AND 90 >= ALL (followup_days)),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE sales_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sales_settings_read ON sales_settings;
CREATE POLICY sales_settings_read ON sales_settings FOR SELECT TO authenticated
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS sales_settings_write ON sales_settings;
CREATE POLICY sales_settings_write ON sales_settings FOR ALL TO authenticated
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

-- Stages and tags are renamed freely; the key is what the rules read.
ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS sales_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_stages_sales_key ON pipeline_stages (pipeline_id, sales_key) WHERE sales_key IS NOT NULL;
ALTER TABLE tags ADD COLUMN IF NOT EXISTS sales_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_sales_key ON tags (account_id, sales_key) WHERE sales_key IS NOT NULL;

ALTER TABLE deals ADD COLUMN IF NOT EXISTS is_lead BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS stage_since TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE deals ADD COLUMN IF NOT EXISTS lost_reason TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_one_lead ON deals (contact_id, pipeline_id) WHERE is_lead;

-- Every lead points at its chat; deleting the customer must still work.
ALTER TABLE deals DROP CONSTRAINT IF EXISTS deals_conversation_id_fkey;
ALTER TABLE deals ADD CONSTRAINT deals_conversation_id_fkey
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS lead_tasks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id     UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  contact_id  UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  assigned_to UUID REFERENCES profiles(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('first_contact', 'follow_up', 'confirm', 'no_show', 'visit',
                                            'negotiation', 'paperwork', 'keep_in_touch', 'custom')),
  step        INTEGER CHECK (step BETWEEN 1 AND 5),
  due_at      TIMESTAMPTZ NOT NULL,
  note        TEXT,
  reminded_at TIMESTAMPTZ,
  done_at     TIMESTAMPTZ,
  done_by     UUID,
  outcome     TEXT CHECK (outcome IN ('done', 'no_reply', 'replied', 'not_interested', 'wrong_number', 'won')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One next step per lead.
CREATE UNIQUE INDEX IF NOT EXISTS idx_lead_tasks_next ON lead_tasks (deal_id) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_lead_tasks_due ON lead_tasks (account_id, due_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_lead_tasks_done ON lead_tasks (account_id, done_at) WHERE done_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lead_tasks_contact ON lead_tasks (contact_id);

CREATE TABLE IF NOT EXISTS lead_appointments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id     UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  contact_id  UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  assigned_to UUID REFERENCES profiles(id) ON DELETE SET NULL,
  starts_at   TIMESTAMPTZ NOT NULL,
  status      TEXT NOT NULL DEFAULT 'booked'
              CHECK (status IN ('booked', 'confirmed', 'showed', 'no_show', 'cancelled')),
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lead_appointments_next ON lead_appointments (deal_id) WHERE status IN ('booked', 'confirmed');
CREATE INDEX IF NOT EXISTS idx_lead_appointments_when ON lead_appointments (account_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_lead_appointments_contact ON lead_appointments (contact_id);

-- History. Written only by the triggers below.
CREATE TABLE IF NOT EXISTS lead_events (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id    UUID REFERENCES deals(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  detail     JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor      UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_lead_events_contact ON lead_events (contact_id, created_at DESC);

-- A salesman sees and works the customers he can already see. The lookup of
-- `contacts` runs under that table's own rules.
ALTER TABLE lead_tasks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_tasks_read ON lead_tasks;
CREATE POLICY lead_tasks_read ON lead_tasks FOR SELECT TO authenticated
  USING (is_account_member(account_id)
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = lead_tasks.contact_id AND c.account_id = lead_tasks.account_id));
DROP POLICY IF EXISTS lead_tasks_write ON lead_tasks;
CREATE POLICY lead_tasks_write ON lead_tasks FOR ALL TO authenticated
  USING (is_account_member(account_id, 'agent')
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = lead_tasks.contact_id AND c.account_id = lead_tasks.account_id))
  WITH CHECK (is_account_member(account_id, 'agent')
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = lead_tasks.contact_id AND c.account_id = lead_tasks.account_id)
         AND EXISTS (SELECT 1 FROM deals d WHERE d.id = lead_tasks.deal_id AND d.account_id = lead_tasks.account_id));

ALTER TABLE lead_appointments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_appointments_read ON lead_appointments;
CREATE POLICY lead_appointments_read ON lead_appointments FOR SELECT TO authenticated
  USING (is_account_member(account_id)
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = lead_appointments.contact_id AND c.account_id = lead_appointments.account_id));
DROP POLICY IF EXISTS lead_appointments_write ON lead_appointments;
CREATE POLICY lead_appointments_write ON lead_appointments FOR ALL TO authenticated
  USING (is_account_member(account_id, 'agent')
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = lead_appointments.contact_id AND c.account_id = lead_appointments.account_id))
  WITH CHECK (is_account_member(account_id, 'agent')
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = lead_appointments.contact_id AND c.account_id = lead_appointments.account_id)
         AND EXISTS (SELECT 1 FROM deals d WHERE d.id = lead_appointments.deal_id AND d.account_id = lead_appointments.account_id));

ALTER TABLE lead_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_events_read ON lead_events;
CREATE POLICY lead_events_read ON lead_events FOR SELECT TO authenticated
  USING (is_account_member(account_id)
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = lead_events.contact_id AND c.account_id = lead_events.account_id));

-- ------------------------------------------------------------
-- The rules
-- ------------------------------------------------------------

-- Replace a lead's next step. No time, no step.
CREATE OR REPLACE FUNCTION public.sales_next_task(p_deal UUID, p_kind TEXT, p_step INTEGER, p_due TIMESTAMPTZ, p_note TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  DELETE FROM lead_tasks WHERE deal_id = p_deal AND done_at IS NULL;
  IF p_kind IS NULL OR p_due IS NULL THEN RETURN; END IF;
  INSERT INTO lead_tasks (account_id, deal_id, contact_id, assigned_to, kind, step, due_at, note)
  SELECT d.account_id, d.id, d.contact_id, d.assigned_to, p_kind, p_step, p_due, p_note
  FROM deals d WHERE d.id = p_deal AND d.contact_id IS NOT NULL;
END $$;

CREATE OR REPLACE FUNCTION public.sales_stage(p_pipeline UUID, p_key TEXT)
RETURNS UUID LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT id FROM pipeline_stages WHERE pipeline_id = p_pipeline AND sales_key = p_key;
$$;

-- A card added by hand on the Sales board is that customer's lead too.
CREATE OR REPLACE FUNCTION public.sales_adopt_deal()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM sales_settings s WHERE s.pipeline_id = NEW.pipeline_id)
     AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.pipeline_id = NEW.pipeline_id AND d.contact_id = NEW.contact_id AND d.is_lead) THEN
    NEW.is_lead := TRUE;
  END IF;
  RETURN NEW;
END $$;

-- Triggers run by name: this one before `sales_before_stage`.
DROP TRIGGER IF EXISTS sales_adopt_deal ON deals;
CREATE TRIGGER sales_adopt_deal BEFORE INSERT ON deals
  FOR EACH ROW EXECUTE FUNCTION public.sales_adopt_deal();

-- Won and Lost are stages and a status; keep the two saying the same thing.
CREATE OR REPLACE FUNCTION public.sales_before_stage()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  k TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage_id = OLD.stage_id THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      NEW.stage_id := coalesce(
        sales_stage(NEW.pipeline_id, CASE NEW.status WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost' ELSE 'contacted' END),
        NEW.stage_id);
    END IF;
    IF NEW.stage_id = OLD.stage_id THEN RETURN NEW; END IF;
  END IF;
  SELECT sales_key INTO k FROM pipeline_stages WHERE id = NEW.stage_id;
  IF k IS NOT NULL THEN
    NEW.status := CASE k WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost' ELSE 'open' END;
    IF k <> 'lost' THEN NEW.lost_reason := NULL; END IF;
  END IF;
  NEW.stage_since := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS sales_before_stage ON deals;
CREATE TRIGGER sales_before_stage BEFORE INSERT OR UPDATE OF stage_id, status ON deals
  FOR EACH ROW WHEN (NEW.is_lead) EXECUTE FUNCTION public.sales_before_stage();

-- Tag the customer with where they are. One stage tag at a time.
CREATE OR REPLACE FUNCTION public.sales_tag_stage(p_account UUID, p_contact UUID, p_key TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM contact_tags ct USING tags t
   WHERE ct.contact_id = p_contact AND t.id = ct.tag_id AND t.account_id = p_account
     AND t.sales_key LIKE 'stage:%' AND t.sales_key <> 'stage:' || p_key;
  -- "No show" stays after they rebook, so repeat no-shows are visible.
  INSERT INTO contact_tags (contact_id, tag_id)
  SELECT p_contact, t.id FROM tags t
   WHERE t.account_id = p_account
     AND (t.sales_key = 'stage:' || p_key OR (p_key = 'no_show' AND t.sales_key = 'flag:no_show'))
  ON CONFLICT (contact_id, tag_id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION public.sales_tag_stage(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sales_after_stage()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  k TEXT;
  days INTEGER[];
  n INTEGER;
  appt TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage_id = OLD.stage_id THEN RETURN NEW; END IF;
  IF NEW.contact_id IS NULL THEN RETURN NEW; END IF;
  SELECT sales_key INTO k FROM pipeline_stages WHERE id = NEW.stage_id;
  IF k IS NULL THEN RETURN NEW; END IF;
  SELECT followup_days INTO days FROM sales_settings WHERE account_id = NEW.account_id;

  INSERT INTO lead_events (account_id, contact_id, deal_id, kind, detail, actor)
  VALUES (NEW.account_id, NEW.contact_id, NEW.id, 'stage',
          jsonb_strip_nulls(jsonb_build_object('key', k, 'reason', NEW.lost_reason)), auth.uid());

  IF k = 'new' THEN
    PERFORM sales_next_task(NEW.id, 'first_contact', NULL, now());
  ELSIF k = 'contacted' OR k ~ '^fu[1-5]$' THEN
    n := CASE WHEN k = 'contacted' THEN 1 ELSE substr(k, 3)::int + 1 END;
    -- Past the last one there is no automatic step: the salesman decides.
    PERFORM sales_next_task(NEW.id, CASE WHEN days[n] IS NULL THEN NULL ELSE 'follow_up' END, n,
                            now() + make_interval(days => days[n]));
  ELSIF k = 'appointment' THEN
    SELECT starts_at INTO appt FROM lead_appointments WHERE deal_id = NEW.id AND status IN ('booked', 'confirmed');
    PERFORM sales_next_task(NEW.id, 'confirm', NULL, greatest(now(), coalesce(appt, now() + interval '2 days') - interval '1 day'));
  ELSIF k = 'no_show' THEN
    PERFORM sales_next_task(NEW.id, 'no_show', NULL, now() + interval '1 hour');
  ELSIF k = 'showed' THEN
    PERFORM sales_next_task(NEW.id, 'visit', NULL, now() + interval '1 day');
  ELSIF k = 'negotiation' THEN
    PERFORM sales_next_task(NEW.id, 'negotiation', NULL, now() + interval '2 days');
  ELSIF k = 'deposit' THEN
    PERFORM sales_next_task(NEW.id, 'paperwork', NULL, now() + interval '3 days');
  ELSIF k = 'nurture' THEN
    PERFORM sales_next_task(NEW.id, 'keep_in_touch', NULL, now() + interval '30 days');
  ELSE
    PERFORM sales_next_task(NEW.id, NULL, NULL, NULL);
  END IF;

  IF k IN ('won', 'lost') THEN
    UPDATE lead_appointments SET status = 'cancelled', updated_at = now()
     WHERE deal_id = NEW.id AND status IN ('booked', 'confirmed');
  END IF;

  PERFORM sales_tag_stage(NEW.account_id, NEW.contact_id, k);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sales_after_stage() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_after_stage ON deals;
CREATE TRIGGER sales_after_stage AFTER INSERT OR UPDATE OF stage_id, status ON deals
  FOR EACH ROW WHEN (NEW.is_lead) EXECUTE FUNCTION public.sales_after_stage();

CREATE OR REPLACE FUNCTION public.sales_after_appointment()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d deals;
  now_key TEXT;
  target TEXT;
  moved BOOLEAN;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status AND NEW.starts_at = OLD.starts_at THEN RETURN NEW; END IF;
  INSERT INTO lead_events (account_id, contact_id, deal_id, kind, detail, actor)
  VALUES (NEW.account_id, NEW.contact_id, NEW.deal_id, 'appointment',
          jsonb_build_object('status', CASE WHEN TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN 'moved' ELSE NEW.status END,
                             'starts_at', NEW.starts_at), auth.uid());

  SELECT * INTO d FROM deals WHERE id = NEW.deal_id;
  SELECT sales_key INTO now_key FROM pipeline_stages WHERE id = d.stage_id;
  -- Cancelling because the lead was closed changes nothing more.
  IF now_key IN ('won', 'lost') THEN RETURN NEW; END IF;

  target := CASE NEW.status
    WHEN 'booked' THEN 'appointment'
    WHEN 'confirmed' THEN 'confirmed'
    WHEN 'showed' THEN 'showed'
    WHEN 'no_show' THEN 'no_show'
    ELSE CASE WHEN now_key IN ('appointment', 'confirmed') THEN 'contacted' END
  END;
  IF target IS NULL THEN RETURN NEW; END IF;
  UPDATE deals SET stage_id = sales_stage(d.pipeline_id, target), updated_at = now()
   WHERE id = d.id AND stage_id <> sales_stage(d.pipeline_id, target);
  moved := FOUND;
  -- A new time needs a new "confirm it" even when the stage stays.
  IF NOT moved AND NEW.status = 'booked' THEN
    PERFORM sales_next_task(d.id, 'confirm', NULL, greatest(now(), NEW.starts_at - interval '1 day'));
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sales_after_appointment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_after_appointment ON lead_appointments;
CREATE TRIGGER sales_after_appointment AFTER INSERT OR UPDATE ON lead_appointments
  FOR EACH ROW EXECUTE FUNCTION public.sales_after_appointment();

CREATE OR REPLACE FUNCTION public.sales_after_task_done()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO lead_events (account_id, contact_id, deal_id, kind, detail, actor)
  VALUES (NEW.account_id, NEW.contact_id, NEW.deal_id, 'task',
          jsonb_strip_nulls(jsonb_build_object('kind', NEW.kind, 'step', NEW.step, 'outcome', NEW.outcome, 'note', NEW.note)),
          auth.uid());
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sales_after_task_done() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_after_task_done ON lead_tasks;
CREATE TRIGGER sales_after_task_done AFTER UPDATE OF done_at ON lead_tasks
  FOR EACH ROW WHEN (OLD.done_at IS NULL AND NEW.done_at IS NOT NULL)
  EXECUTE FUNCTION public.sales_after_task_done();

-- Tags staff add or remove show in the history too.
CREATE OR REPLACE FUNCTION public.sales_after_tag()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  link contact_tags := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  INSERT INTO lead_events (account_id, contact_id, kind, detail, actor)
  SELECT c.account_id, c.id, CASE WHEN TG_OP = 'DELETE' THEN 'untag' ELSE 'tag' END,
         jsonb_build_object('name', t.name), auth.uid()
  FROM contacts c JOIN tags t ON t.id = link.tag_id
  WHERE c.id = link.contact_id
    AND (t.sales_key IS NULL OR t.sales_key NOT LIKE 'stage:%')
    AND EXISTS (SELECT 1 FROM sales_settings s WHERE s.account_id = c.account_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sales_after_tag() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_after_tag ON contact_tags;
CREATE TRIGGER sales_after_tag AFTER INSERT OR DELETE ON contact_tags
  FOR EACH ROW EXECUTE FUNCTION public.sales_after_tag();

-- A lead for this customer in the Sales pipeline, made if there is none.
CREATE OR REPLACE FUNCTION public.sales_make_lead(p_account UUID, p_contact UUID, p_conversation UUID, p_key TEXT)
RETURNS UUID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  s sales_settings;
  lead UUID;
  owner RECORD;
BEGIN
  SELECT * INTO s FROM sales_settings WHERE account_id = p_account;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO lead FROM deals WHERE contact_id = p_contact AND pipeline_id = s.pipeline_id AND is_lead;
  IF FOUND THEN RETURN lead; END IF;

  -- Whoever holds the chat holds the lead; otherwise whoever adds it.
  SELECT p.id AS profile_id, p.user_id INTO owner
  FROM conversations v
  JOIN team_numbers n ON n.session_id = v.wa_session_id AND n.account_id = v.account_id
  JOIN profiles p ON p.user_id = n.user_id
  WHERE v.id = p_conversation AND v.account_id = p_account;
  IF NOT FOUND THEN
    SELECT p.id AS profile_id, p.user_id INTO owner FROM profiles p WHERE p.user_id = auth.uid() AND p.account_id = p_account;
  END IF;

  INSERT INTO deals (account_id, user_id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, value, currency, is_lead)
  SELECT p_account,
         coalesce(auth.uid(), owner.user_id, a.owner_user_id),
         s.pipeline_id, sales_stage(s.pipeline_id, p_key), c.id, p_conversation, owner.profile_id,
         coalesce(nullif(c.name, ''), c.phone), 0, a.default_currency, TRUE
  FROM contacts c JOIN accounts a ON a.id = c.account_id
  WHERE c.id = p_contact AND c.account_id = p_account
  ON CONFLICT DO NOTHING
  RETURNING id INTO lead;
  IF lead IS NULL THEN
    SELECT id INTO lead FROM deals WHERE contact_id = p_contact AND pipeline_id = s.pipeline_id AND is_lead;
  END IF;
  RETURN lead;
END $$;

-- A new customer becomes a lead; our first reply moves them to Contacted.
CREATE OR REPLACE FUNCTION public.sales_on_message()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v RECORD;
  lead UUID;
BEGIN
  SELECT c.id, c.account_id, c.contact_id, k.phone, k.wa_user_id, s.pipeline_id, s.created_at AS since
    INTO v
  FROM conversations c
  JOIN sales_settings s ON s.account_id = c.account_id
  JOIN contacts k ON k.id = c.contact_id
  WHERE c.id = NEW.conversation_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  -- Old history brought in by linking a phone is not a new lead.
  IF NEW.created_at < greatest(v.since - interval '5 minutes', now() - interval '2 days') THEN RETURN NEW; END IF;
  -- Groups and colleagues are not customers.
  IF v.wa_user_id LIKE '%@g.us' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM team_numbers n WHERE n.account_id = v.account_id
             AND regexp_replace(n.phone, '\D', '', 'g') = regexp_replace(v.phone, '\D', '', 'g')) THEN
    RETURN NEW;
  END IF;

  IF NEW.sender_type = 'customer' THEN
    PERFORM sales_make_lead(v.account_id, v.contact_id, v.id, 'new');
  ELSE
    UPDATE deals d SET stage_id = sales_stage(d.pipeline_id, 'contacted'), updated_at = now()
     WHERE d.contact_id = v.contact_id AND d.pipeline_id = v.pipeline_id AND d.is_lead
       AND d.stage_id = sales_stage(d.pipeline_id, 'new');
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- A sales rule must never stop a message being saved.
  RAISE WARNING 'sales_on_message: %', SQLERRM;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sales_on_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_on_message ON messages;
CREATE TRIGGER sales_on_message AFTER INSERT ON messages
  FOR EACH ROW WHEN (NEW.sender_type IN ('customer', 'agent'))
  EXECUTE FUNCTION public.sales_on_message();

-- ------------------------------------------------------------
-- What people can do. These run as the caller, under the rules above.
-- ------------------------------------------------------------

-- The boss turns it on: stages, tags, and leads for the last 30 days of chats.
CREATE OR REPLACE FUNCTION public.sales_setup(p_name TEXT, p_stages JSONB, p_tags JSONB)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  me RECORD;
  pipe UUID;
  chat RECORD;
BEGIN
  SELECT account_id INTO me FROM profiles WHERE user_id = auth.uid();
  IF me.account_id IS NULL OR NOT is_account_member(me.account_id, 'admin') THEN
    RAISE EXCEPTION 'only the boss can set up sales follow-up' USING ERRCODE = '42501';
  END IF;
  -- Two bosses tapping at once make one pipeline.
  PERFORM pg_advisory_xact_lock(hashtext('sales_setup:' || me.account_id::text));
  IF EXISTS (SELECT 1 FROM sales_settings WHERE account_id = me.account_id) THEN RETURN; END IF;

  INSERT INTO pipelines (account_id, user_id, name) VALUES (me.account_id, auth.uid(), p_name) RETURNING id INTO pipe;
  INSERT INTO pipeline_stages (pipeline_id, sales_key, name, color, position)
  SELECT pipe, x.value->>'key', x.value->>'name', x.value->>'color', x.ordinality - 1
  FROM jsonb_array_elements(p_stages) WITH ORDINALITY x;

  -- A tag the company already made under the same name is taken over.
  UPDATE tags t SET sales_key = x->>'key'
  FROM jsonb_array_elements(p_tags) x
  WHERE t.account_id = me.account_id AND t.sales_key IS NULL AND lower(t.name) = lower(x->>'name')
    AND t.id = (SELECT id FROM tags o WHERE o.account_id = me.account_id AND lower(o.name) = lower(x->>'name') ORDER BY created_at, id LIMIT 1);
  INSERT INTO tags (account_id, user_id, name, color, sales_key)
  SELECT me.account_id, auth.uid(), x->>'name', x->>'color', x->>'key'
  FROM jsonb_array_elements(p_tags) x
  ON CONFLICT DO NOTHING;

  INSERT INTO sales_settings (account_id, pipeline_id) VALUES (me.account_id, pipe);

  FOR chat IN
    SELECT DISTINCT ON (v.contact_id) v.id, v.contact_id,
           EXISTS (SELECT 1 FROM messages r WHERE r.conversation_id = v.id AND r.sender_type = 'agent') AS answered
    FROM conversations v
    JOIN contacts k ON k.id = v.contact_id
    WHERE v.account_id = me.account_id AND v.status <> 'closed'
      AND coalesce(k.wa_user_id, '') NOT LIKE '%@g.us'
      AND NOT EXISTS (SELECT 1 FROM team_numbers n WHERE n.account_id = me.account_id
                      AND regexp_replace(n.phone, '\D', '', 'g') = regexp_replace(k.phone, '\D', '', 'g'))
      AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = v.id AND m.sender_type = 'customer'
                  AND m.created_at > now() - interval '30 days')
    ORDER BY v.contact_id, v.last_message_at DESC NULLS LAST
  LOOP
    PERFORM sales_make_lead(me.account_id, chat.contact_id, chat.id, CASE WHEN chat.answered THEN 'contacted' ELSE 'new' END);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.sales_add_lead(p_contact UUID, p_conversation UUID DEFAULT NULL)
RETURNS UUID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  acc UUID;
BEGIN
  SELECT account_id INTO acc FROM contacts WHERE id = p_contact;
  IF acc IS NULL THEN RAISE EXCEPTION 'customer not found' USING ERRCODE = 'P0002'; END IF;
  RETURN sales_make_lead(acc, p_contact, p_conversation, 'new');
END $$;

CREATE OR REPLACE FUNCTION public.sales_move(p_deal UUID, p_key TEXT, p_reason TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE deals SET stage_id = sales_stage(pipeline_id, p_key),
                   lost_reason = CASE WHEN p_key = 'lost' THEN p_reason END,
                   updated_at = now()
   WHERE id = p_deal AND is_lead AND sales_stage(pipeline_id, p_key) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'lead or stage not found' USING ERRCODE = 'P0002'; END IF;
END $$;

-- Set the time of the next step, keeping what kind of step it is.
CREATE OR REPLACE FUNCTION public.sales_follow_up(p_deal UUID, p_due TIMESTAMPTZ, p_note TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE lead_tasks SET due_at = p_due, note = coalesce(nullif(p_note, ''), note), reminded_at = NULL
   WHERE deal_id = p_deal AND done_at IS NULL;
  IF FOUND THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM deals WHERE id = p_deal AND is_lead AND status = 'open') THEN
    RAISE EXCEPTION 'lead not found or closed' USING ERRCODE = 'P0002';
  END IF;
  PERFORM sales_next_task(p_deal, 'custom', NULL, p_due, nullif(p_note, ''));
END $$;

-- What happened when the salesman did the step.
CREATE OR REPLACE FUNCTION public.sales_task_done(
  p_task UUID, p_outcome TEXT, p_next TIMESTAMPTZ DEFAULT NULL, p_note TEXT DEFAULT NULL, p_reason TEXT DEFAULT NULL
) RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  t lead_tasks;
  k TEXT;
BEGIN
  UPDATE lead_tasks SET done_at = now(), done_by = auth.uid(), outcome = p_outcome, note = coalesce(nullif(p_note, ''), note)
   WHERE id = p_task AND done_at IS NULL RETURNING * INTO t;
  IF NOT FOUND THEN RAISE EXCEPTION 'already done' USING ERRCODE = 'P0002'; END IF;
  SELECT s.sales_key INTO k FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id WHERE d.id = t.deal_id;

  IF p_outcome = 'won' THEN
    PERFORM sales_move(t.deal_id, 'won');
    RETURN;
  ELSIF p_outcome IN ('not_interested', 'wrong_number') THEN
    PERFORM sales_move(t.deal_id, 'lost', coalesce(nullif(p_reason, ''), p_outcome));
    RETURN;
  ELSIF p_outcome = 'no_reply' THEN
    IF t.kind = 'first_contact' THEN
      PERFORM sales_move(t.deal_id, 'contacted');
    ELSIF t.kind IN ('follow_up', 'custom') AND (k = 'contacted' OR k ~ '^fu[1-4]$') THEN
      -- One more follow-up done without an answer.
      PERFORM sales_move(t.deal_id, 'fu' || CASE WHEN k = 'contacted' THEN 1 ELSE substr(k, 3)::int + 1 END);
    ELSIF t.kind = 'follow_up' THEN
      -- That was the last one; the salesman closes it or keeps it warm.
      NULL;
    ELSE
      PERFORM sales_next_task(t.deal_id, t.kind, t.step, now() + interval '1 day');
    END IF;
  ELSIF k = 'new' THEN
    PERFORM sales_move(t.deal_id, 'contacted');
  END IF;

  IF p_next IS NOT NULL THEN
    -- They answered: the next step is whatever was agreed, at that time.
    IF p_outcome = 'no_reply' AND EXISTS (SELECT 1 FROM lead_tasks WHERE deal_id = t.deal_id AND done_at IS NULL) THEN
      UPDATE lead_tasks SET due_at = p_next WHERE deal_id = t.deal_id AND done_at IS NULL;
    ELSE
      PERFORM sales_next_task(t.deal_id, 'custom', NULL, p_next);
    END IF;
  ELSIF p_outcome IN ('replied', 'done') AND k IS DISTINCT FROM 'new' THEN
    -- Nothing agreed: the lead shows under "No next step" until there is one.
    PERFORM sales_next_task(t.deal_id, NULL, NULL, NULL);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sales_book(p_deal UUID, p_starts TIMESTAMPTZ, p_note TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE lead_appointments SET starts_at = p_starts, status = 'booked', note = coalesce(nullif(p_note, ''), note), updated_at = now()
   WHERE deal_id = p_deal AND status IN ('booked', 'confirmed');
  IF FOUND THEN RETURN; END IF;
  INSERT INTO lead_appointments (account_id, deal_id, contact_id, assigned_to, starts_at, note)
  SELECT account_id, id, contact_id, assigned_to, p_starts, nullif(p_note, '')
  FROM deals WHERE id = p_deal AND is_lead AND status = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'lead not found or closed' USING ERRCODE = 'P0002'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sales_appointment(p_appointment UUID, p_status TEXT)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE lead_appointments SET status = p_status, updated_at = now() WHERE id = p_appointment;
  IF NOT FOUND THEN RAISE EXCEPTION 'appointment not found' USING ERRCODE = 'P0002'; END IF;
END $$;

DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'sales_next_task(uuid, text, integer, timestamptz, text)', 'sales_stage(uuid, text)',
    'sales_make_lead(uuid, uuid, uuid, text)', 'sales_setup(text, jsonb, jsonb)', 'sales_add_lead(uuid, uuid)',
    'sales_move(uuid, text, text)', 'sales_follow_up(uuid, timestamptz, text)',
    'sales_task_done(uuid, text, timestamptz, text, text)', 'sales_book(uuid, timestamptz, text)',
    'sales_appointment(uuid, text)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END $$;
