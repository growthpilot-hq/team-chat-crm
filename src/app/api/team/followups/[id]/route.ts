import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { actOnFollowup, type FollowupAction } from '@/lib/followups/actions';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';

const ACTIONS: FollowupAction[] = ['send', 'skip', 'stop'];

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    const limit = checkRateLimit(`send:${userId}`, RATE_LIMITS.send);
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    const body = await request.json().catch(() => null);
    const action = body?.action as FollowupAction;
    if (!ACTIONS.includes(action)) return NextResponse.json({ error: 'bad_action' }, { status: 400 });

    const result = await actOnFollowup(
      supabase,
      supabaseAdmin(),
      { accountId, userId },
      id,
      action,
      typeof body.text === 'string' ? body.text : ''
    );
    if (!result.ok) return NextResponse.json({ error: result.reason }, { status: result.status });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
