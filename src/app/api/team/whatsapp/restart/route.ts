// The Restart WhatsApp button. The site cannot reach the office Mac, so it
// leaves a note; the helper on the Mac picks it up and writes back the result.

import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { canManageMembers } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { helperIsUp } from '@/lib/gateway/helper-status';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

export async function POST() {
  try {
    const { userId, role } = await requireRole('agent');

    const limit = checkRateLimit(`team-restart:${userId}`, { limit: 6, windowMs: 60_000 });
    if (!limit.success) return rateLimitResponse(limit);

    if (!(await helperIsUp())) return NextResponse.json({ error: 'helper_offline' }, { status: 503 });

    const db = supabaseAdmin();
    // Tapping twice should not queue two restarts.
    const { data: open } = await db
      .from('team_restart_requests')
      .select('id')
      .eq('requested_by', userId)
      .in('state', ['pending', 'working'])
      .gte('created_at', new Date(Date.now() - 3 * 60_000).toISOString())
      .limit(1)
      .maybeSingle();
    if (open) return NextResponse.json({ id: open.id });

    const { data, error } = await db
      .from('team_restart_requests')
      .insert({ requested_by: userId, everyone: canManageMembers(role) })
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    return NextResponse.json({ id: data.id });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET(request: Request) {
  try {
    const { userId } = await requireRole('agent');
    const id = new URL(request.url).searchParams.get('id') ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 });

    const { data } = await supabaseAdmin()
      .from('team_restart_requests')
      .select('state, qr, note, everyone')
      .eq('id', id)
      .eq('requested_by', userId)
      .maybeSingle();
    if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 });

    // Nobody picked it up and the Mac has gone quiet: say so instead of waiting.
    if (data.state === 'pending' && !(await helperIsUp())) {
      return NextResponse.json({ state: 'helper_offline' }, { headers: { 'Cache-Control': 'no-store' } });
    }
    return NextResponse.json(
      // The code is for the boss only: staff are told to ask the boss.
      { state: data.state, note: data.note, qr: data.everyone ? data.qr : null },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
