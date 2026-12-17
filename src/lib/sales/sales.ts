// The words and sums of the sales follow-up screens. The rules themselves
// (which step comes next, who is tagged) live in the database: 072_sales.sql.

import type { SupabaseClient } from '@supabase/supabase-js';

/** Stage order, the same as the board's columns. */
export const STAGES = [
  { key: 'new', color: '#2947d6' },
  { key: 'contacted', color: '#4a67e8' },
  { key: 'fu1', color: '#8a6116' },
  { key: 'fu2', color: '#8a6116' },
  { key: 'fu3', color: '#b54708' },
  { key: 'fu4', color: '#b54708' },
  { key: 'fu5', color: '#b54708' },
  { key: 'appointment', color: '#6d4aff' },
  { key: 'confirmed', color: '#0e7490' },
  { key: 'no_show', color: '#d72c0d' },
  { key: 'showed', color: '#29845a' },
  { key: 'negotiation', color: '#29845a' },
  { key: 'deposit', color: '#1f6f4a' },
  { key: 'nurture', color: '#616161' },
  { key: 'won', color: '#0c5132' },
  { key: 'lost', color: '#8a8a8a' },
] as const;

export type StageKey = (typeof STAGES)[number]['key'];

export const TEMPERATURES = ['hot', 'warm', 'cold'] as const;

/** Tags made at setup, besides one per stage. */
export const FLAGS = [
  { key: 'hot', color: '#d72c0d' },
  { key: 'warm', color: '#b54708' },
  { key: 'cold', color: '#2947d6' },
  { key: 'no_show', color: '#d72c0d' },
  { key: 'call_back', color: '#8a6116' },
  { key: 'dnc', color: '#303030' },
] as const;

export const LOST_REASONS = ['no_reply', 'not_interested', 'price', 'loan', 'bought_elsewhere', 'wrong_number'] as const;

export const APPOINTMENT_STATUSES = ['booked', 'confirmed', 'showed', 'no_show', 'cancelled'] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export type TaskKind =
  | 'first_contact'
  | 'follow_up'
  | 'confirm'
  | 'no_show'
  | 'visit'
  | 'negotiation'
  | 'paperwork'
  | 'keep_in_touch'
  | 'custom';

export type Outcome = 'done' | 'no_reply' | 'replied' | 'not_interested' | 'wrong_number' | 'won';

export interface LeadTask {
  id: string;
  deal_id: string;
  contact_id: string;
  assigned_to: string | null;
  kind: TaskKind;
  step: number | null;
  due_at: string;
  note: string | null;
  done_at: string | null;
  outcome: Outcome | null;
}

export interface Appointment {
  id: string;
  deal_id: string;
  contact_id: string;
  assigned_to: string | null;
  starts_at: string;
  status: AppointmentStatus;
  note: string | null;
}

export interface Lead {
  id: string;
  contact_id: string | null;
  conversation_id: string | null;
  assigned_to: string | null;
  status: 'open' | 'won' | 'lost';
  stage_id: string;
  stage_since: string;
  lost_reason: string | null;
  created_at: string;
  stage: { sales_key: StageKey | null; name: string; color: string } | null;
  contact: { id: string; name: string | null; phone: string | null } | null;
}

export const LEAD_SELECT =
  'id, contact_id, conversation_id, assigned_to, status, stage_id, stage_since, lost_reason, created_at, ' +
  'stage:pipeline_stages(sales_key, name, color), contact:contacts(id, name, phone)';

export interface LeadEvent {
  id: string;
  kind: 'stage' | 'task' | 'appointment' | 'tag' | 'untag';
  detail: {
    key?: StageKey;
    reason?: string;
    kind?: TaskKind;
    step?: number;
    outcome?: Outcome;
    note?: string;
    status?: AppointmentStatus | 'moved';
    starts_at?: string;
    name?: string;
  };
  created_at: string;
}

const startOfDay = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** Which list a step belongs in, by the salesman's own calendar. */
export function dueBucket(dueAt: string, now: Date): 'overdue' | 'today' | 'upcoming' {
  const due = new Date(dueAt);
  if (due.getTime() < now.getTime()) return 'overdue';
  return startOfDay(due) === startOfDay(now) ? 'today' : 'upcoming';
}

export const QUICK_TIMES = ['in_2_hours', 'tomorrow', 'in_3_days', 'next_week'] as const;
export type QuickTime = (typeof QUICK_TIMES)[number];

/** The one-tap follow-up times. Days land at 10 in the morning. */
export function quickTime(choice: QuickTime, now: Date): Date {
  if (choice === 'in_2_hours') return new Date(now.getTime() + 2 * 3_600_000);
  const days = choice === 'tomorrow' ? 1 : choice === 'in_3_days' ? 3 : 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 10);
}

/** For a `datetime-local` box, which wants local time without a zone. */
export function toLocalInput(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

export interface SalesmanRow {
  id: string;
  name: string;
  open: number;
  overdue: number;
  noNextStep: number;
  followUps: number;
  booked: number;
  showed: number;
  noShow: number;
  won: number;
  lost: number;
  /** Of appointments that have happened; null when none have. */
  showRate: number | null;
}

/**
 * One line per salesman since `from`. Open, overdue and no-next-step are as of
 * now; the rest happened in the period.
 */
export function teamReport(args: {
  people: { id: string; name: string }[];
  leads: Pick<Lead, 'id' | 'assigned_to' | 'status' | 'stage_since'>[];
  openTasks: Pick<LeadTask, 'deal_id' | 'assigned_to' | 'due_at'>[];
  doneTasks: Pick<LeadTask, 'assigned_to' | 'done_at'>[];
  appointments: Pick<Appointment, 'assigned_to' | 'starts_at' | 'status'>[];
  from: Date;
  now: Date;
}): SalesmanRow[] {
  const { people, leads, openTasks, doneTasks, appointments, from, now } = args;
  const since = (at: string | null) => !!at && Date.parse(at) >= from.getTime();
  const withStep = new Set(openTasks.map((t) => t.deal_id));
  // Every current lead takes its salesman from the lead, not the step.
  const holder = new Map(leads.map((l) => [l.id, l.assigned_to]));

  return people.map(({ id, name }) => {
    const mine = leads.filter((l) => l.assigned_to === id);
    const visits = appointments.filter((a) => a.assigned_to === id && since(a.starts_at));
    const showed = visits.filter((a) => a.status === 'showed').length;
    const noShow = visits.filter((a) => a.status === 'no_show').length;
    return {
      id,
      name,
      open: mine.filter((l) => l.status === 'open').length,
      overdue: openTasks.filter((t) => holder.get(t.deal_id) === id && Date.parse(t.due_at) < now.getTime()).length,
      noNextStep: mine.filter((l) => l.status === 'open' && !withStep.has(l.id)).length,
      followUps: doneTasks.filter((t) => t.assigned_to === id && since(t.done_at)).length,
      booked: visits.filter((a) => a.status !== 'cancelled').length,
      showed,
      noShow,
      won: mine.filter((l) => l.status === 'won' && since(l.stage_since)).length,
      lost: mine.filter((l) => l.status === 'lost' && since(l.stage_since)).length,
      showRate: showed + noShow ? Math.round((showed / (showed + noShow)) * 100) : null,
    };
  });
}

/** Fired after anything changes a lead, so open lists and counts reload. */
export const SALES_CHANGED = 'team:sales-changed';

/** Run one of the database's sales actions. Throws with its message. */
export async function salesAction(db: SupabaseClient, name: string, args: Record<string, unknown>) {
  const { error } = await db.rpc(name, args);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SALES_CHANGED));
}

/** What setup makes, named in the boss's language. */
export function setupPayload(t: (key: string) => string) {
  return {
    p_name: t('pipelineName'),
    p_stages: STAGES.map((s) => ({ key: s.key, name: t(`stage.${s.key}`), color: s.color })),
    p_tags: [
      ...STAGES.map((s) => ({ key: `stage:${s.key}`, name: t(`stage.${s.key}`), color: s.color })),
      ...FLAGS.map((f) => ({ key: `flag:${f.key}`, name: t(`flag.${f.key}`), color: f.color })),
    ],
  };
}

const PAGE = 1000;

/** Supabase answers 1000 rows at a time; a busy company has more. */
export async function every<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}
