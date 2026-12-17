// Ring the salesman's phone when a follow-up comes due.

import type { SupabaseClient } from '@supabase/supabase-js';

import { alertStaff, alertsConfigured } from '@/lib/gateway/alerts';

/** Older than this and it is just overdue; the list shows it. */
const LATE_MS = 24 * 3_600_000;
const PER_RUN = 100;

interface Due {
  id: string;
  account_id: string;
  note: string | null;
  owner: { user_id: string } | null;
  contact: { name: string | null; phone: string | null } | null;
}

export async function remindDueSteps(db: SupabaseClient, now = new Date()): Promise<number> {
  if (!alertsConfigured()) return 0;
  const { data, error } = await db
    .from('lead_tasks')
    .select('id, account_id, note, owner:profiles(user_id), contact:contacts(name, phone)')
    .is('done_at', null)
    .is('reminded_at', null)
    .lte('due_at', now.toISOString())
    .gt('due_at', new Date(now.getTime() - LATE_MS).toISOString())
    .order('due_at')
    .limit(PER_RUN);
  if (error) throw new Error(`due step search failed: ${error.message}`);

  let sent = 0;
  for (const step of (data ?? []) as unknown as Due[]) {
    // Claimed first, so two runs never ring twice.
    const claim = await db
      .from('lead_tasks')
      .update({ reminded_at: now.toISOString() })
      .eq('id', step.id)
      .is('reminded_at', null)
      .select('id');
    if (claim.error) throw new Error(`reminder claim failed: ${claim.error.message}`);
    if (!claim.data?.length) continue;
    await alertStaff(db, step.account_id, step.owner?.user_id ?? null, {
      title: `Follow up: ${step.contact?.name || step.contact?.phone || 'customer'}`,
      body: step.note || 'This follow-up is due now.',
      url: '/followups',
      tag: `step-${step.id}`,
    });
    sent += 1;
  }
  return sent;
}
