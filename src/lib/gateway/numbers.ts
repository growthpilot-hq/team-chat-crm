import type { SupabaseClient } from '@supabase/supabase-js';

import { gatewaySessionPhone } from './client';

/** Is this gateway session one of this company account's staff numbers? */
export async function numberBelongsTo(db: SupabaseClient, sessionId: string, accountId: string): Promise<boolean> {
  const { data, error } = await db
    .from('team_numbers')
    .select('session_id')
    .eq('session_id', sessionId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw new Error(`number check failed: ${error.message}`);
  return !!data;
}

/** Is this phone another of our own linked numbers? */
export async function isCompanyNumber(db: SupabaseClient, accountId: string, phone: string): Promise<boolean> {
  const { data, error } = await db.from('team_numbers').select('session_id, phone').eq('account_id', accountId);
  if (error) throw new Error(`number list failed: ${error.message}`);
  const digits = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '');
  for (const number of data ?? []) {
    let linked = digits(number.phone);
    if (!linked) {
      linked = digits(await gatewaySessionPhone(number.session_id));
      if (linked) await db.from('team_numbers').update({ phone: linked }).eq('session_id', number.session_id);
    }
    if (linked && linked === digits(phone)) return true;
  }
  return false;
}
