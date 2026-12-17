import { NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/gateway/admin';

/**
 * "Can this running Team Chat reach its database right now?" Answered through the
 * same client the WhatsApp webhook uses, so the office-Mac helper can tell a
 * stuck Team Chat from a Mac that is simply offline. Says nothing private.
 */
export async function GET() {
  try {
    const { error } = await supabaseAdmin()
      .from('team_helper')
      .select('id')
      .limit(1)
      .abortSignal(AbortSignal.timeout(8000));
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const cause = (err as { cause?: { code?: string } })?.cause?.code;
    const reason = [err instanceof Error ? err.message : 'failed', cause].filter(Boolean).join(' ');
    console.error('[health] database not reachable:', reason);
    return NextResponse.json({ ok: false, reason }, { status: 503 });
  }
}
