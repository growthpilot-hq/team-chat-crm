// Run every 15 minutes: write the follow-ups that have come due, and alert
// salesmen whose next step is due.

import { NextResponse } from 'next/server';

import { runFollowups } from '@/lib/followups/followups';
import { remindDueSteps } from '@/lib/sales/remind';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { isVercelCron } from '@/lib/gateway/cron-auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!isVercelCron(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const db = supabaseAdmin();
  const { data, error } = await db.from('team_followup_settings').select('account_id');
  if (error) return NextResponse.json({ error: 'Could not read settings' }, { status: 500 });

  const total = { written: 0, sent: 0, stopped: 0, failed: 0 };
  for (const { account_id } of data ?? []) {
    try {
      const r = await runFollowups(db, account_id);
      total.written += r.written;
      total.sent += r.sent;
      total.stopped += r.stopped;
    } catch (err) {
      total.failed += 1;
      console.error('[followups] run failed:', err instanceof Error ? err.message : err);
    }
  }
  const reminded = await remindDueSteps(db).catch((err) => {
    console.error('[sales] reminders failed:', err instanceof Error ? err.message : err);
    total.failed += 1;
    return 0;
  });
  return NextResponse.json({ ok: total.failed === 0, ...total, reminded });
}
