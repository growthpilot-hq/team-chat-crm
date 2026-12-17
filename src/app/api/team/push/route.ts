// Turning phone alerts on and off for the signed-in person.

import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { alertsConfigured } from '@/lib/gateway/alerts';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';

export async function GET() {
  try {
    await requireRole('agent');
    return NextResponse.json({ publicKey: alertsConfigured() ? process.env.VAPID_PUBLIC_KEY : null });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { userId } = await requireRole('agent');
    const body = await request.json().catch(() => null);
    const { endpoint, keys } = body ?? {};
    const text = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
    // The server posts to this address, so never one inside our own network.
    if (
      !text(endpoint, 1000) ||
      !endpoint.startsWith('https://') ||
      !text(keys?.p256dh, 200) ||
      !text(keys?.auth, 100) ||
      !(await isDeliverableUrl(endpoint))
    ) {
      return NextResponse.json({ error: 'Not a phone alert address' }, { status: 400 });
    }
    // A phone handed to someone else now alerts them instead.
    const { error } = await supabaseAdmin()
      .from('team_push_subscriptions')
      .upsert({ endpoint, user_id: userId, p256dh: keys.p256dh, auth: keys.auth });
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const { userId } = await requireRole('agent');
    const body = await request.json().catch(() => null);
    if (typeof body?.endpoint === 'string') {
      const { error } = await supabaseAdmin()
        .from('team_push_subscriptions')
        .delete()
        .eq('endpoint', body.endpoint)
        .eq('user_id', userId);
      if (error) throw new Error(error.message);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
