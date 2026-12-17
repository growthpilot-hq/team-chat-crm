// Set up a salesman's WhatsApp number from the Members page. Boss only. Like
// Restart, it leaves a note that the helper on the office Mac carries out.

import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { helperIsUp } from '@/lib/gateway/helper-status';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

/** Who already has a number, so the Members page knows who still needs one. */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin');
    const { data, error } = await supabaseAdmin()
      .from('team_numbers')
      .select('user_id, label, status')
      .eq('account_id', accountId);
    if (error) throw new Error(error.message);
    return NextResponse.json({ numbers: data ?? [] }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { userId, accountId } = await requireRole('admin');

    const limit = checkRateLimit(`team-link:${userId}`, { limit: 6, windowMs: 60_000 });
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as { userId?: unknown; label?: unknown } | null;
    const target = typeof body?.userId === 'string' ? body.userId : '';
    const label = typeof body?.label === 'string' ? body.label.trim() : '';
    if (!/^[0-9a-f-]{36}$/i.test(target) || label.length < 2 || label.length > 60) {
      return NextResponse.json({ error: 'invalid' }, { status: 400 });
    }

    const db = supabaseAdmin();
    // Only someone in this company can be given a number.
    const { data: person } = await db
      .from('profiles')
      .select('user_id')
      .eq('user_id', target)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!person) return NextResponse.json({ error: 'not_found' }, { status: 404 });

    const { data: existing } = await db
      .from('team_numbers')
      .select('session_id')
      .eq('account_id', accountId)
      .eq('user_id', target)
      .maybeSingle();
    if (existing) return NextResponse.json({ error: 'already_linked' }, { status: 409 });

    if (!(await helperIsUp())) return NextResponse.json({ error: 'helper_offline' }, { status: 503 });

    // One code on screen at a time per company; another company's does not count.
    const { data: colleagues } = await db.from('profiles').select('user_id').eq('account_id', accountId);
    const { data: open } = await db
      .from('team_restart_requests')
      .select('id')
      .in('requested_by', (colleagues ?? []).map((c) => c.user_id))
      .in('state', ['pending', 'working', 'scan'])
      .gte('created_at', new Date(Date.now() - 4 * 60_000).toISOString())
      .limit(1)
      .maybeSingle();
    if (open) return NextResponse.json({ error: 'busy' }, { status: 409 });

    const { data, error } = await db
      .from('team_restart_requests')
      .insert({ requested_by: userId, everyone: true, kind: 'link', params: { user_id: target, label } })
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    return NextResponse.json({ id: data.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}
