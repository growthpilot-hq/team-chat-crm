// Creates a staff login from the boss's invitation. Public signup is switched
// off in the Supabase project, so this is the only way to make an account.

import { NextResponse } from 'next/server';

import { hashInviteToken } from '@/lib/auth/invitations';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { checkRateLimit, getClientIp, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';

export async function POST(request: Request) {
  const limit = checkRateLimit(`join-signup:${getClientIp(request)}`, RATE_LIMITS.invitationPeek);
  if (!limit.success) return rateLimitResponse(limit);

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const token = typeof body.token === 'string' ? body.token : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 120) : '';
  if (!token || !email || password.length < 6) {
    return NextResponse.json({ error: 'Invitation, email and a password of 6 or more are needed' }, { status: 400 });
  }

  // One invitation is for one person: do not let it mint logins in bulk.
  const perInvite = checkRateLimit(`join-signup-token:${hashInviteToken(token)}`, { limit: 5, windowMs: 86_400_000 });
  if (!perInvite.success) return rateLimitResponse(perInvite);

  const admin = supabaseAdmin();
  const { data: invite, error: peekError } = await admin.rpc('peek_invitation', {
    p_token_hash: hashInviteToken(token),
  });
  if (peekError) return NextResponse.json({ error: 'Could not check the invitation' }, { status: 500 });
  if (!(invite as { ok?: boolean } | null)?.ok) {
    return NextResponse.json({ error: 'This invitation is no longer valid' }, { status: 403 });
  }

  const { error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
