// The boss sets the days and instructions. Staff only learn whether it is on.

import { NextResponse } from 'next/server';

import { loadAiConfig } from '@/lib/ai/config';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { loadSettings, parseSettings, runFollowups } from '@/lib/followups/followups';
import { supabaseAdmin } from '@/lib/gateway/admin';

export async function GET() {
  try {
    const { accountId, role } = await requireRole('agent');
    const settings = await loadSettings(supabaseAdmin(), accountId);
    if (!hasMinRole(role, 'admin')) return NextResponse.json({ enabled: settings.enabled });
    const ai = await loadAiConfig(supabaseAdmin(), accountId).catch(() => null);
    return NextResponse.json({ ...settings, ai_ready: !!ai });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('admin');
    const settings = parseSettings(await request.json().catch(() => null));
    if (typeof settings === 'string') return NextResponse.json({ error: settings }, { status: 400 });

    const db = supabaseAdmin();
    const { error } = await db
      .from('team_followup_settings')
      .upsert({ account_id: accountId, ...settings, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
    // Switching off clears what is waiting, without waiting for the next run.
    if (!settings.enabled) await runFollowups(db, accountId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
