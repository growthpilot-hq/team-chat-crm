// Is the helper on the office Mac checking in? It does every few seconds.

import { supabaseAdmin } from './admin';

/** Longer than this and the Mac is off, asleep or offline. */
const HELPER_STALE_MS = 30_000;

export async function helperIsUp(): Promise<boolean> {
  const { data } = await supabaseAdmin().from('team_helper').select('last_seen').eq('id', 'mac').maybeSingle();
  return !!data && Date.now() - new Date(data.last_seen).getTime() < HELPER_STALE_MS;
}
