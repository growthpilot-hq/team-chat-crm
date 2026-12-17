// Run through scripts/set-lead-link.sh, which asks for the token.
import { createClient } from '@supabase/supabase-js';

import { encrypt } from '../src/lib/whatsapp/encryption';

const [email, url, website] = process.argv.slice(2);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
if (!email || !url) fail('Usage: set-lead-link.sh <owner login email> <https://lead-system | remove> [https://website]');

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const { data: owner, error } = await db
  .from('profiles')
  .select('account_id, account_role')
  .eq('email', email)
  .maybeSingle();
if (error) fail(error.message);
if (owner?.account_role !== 'owner') fail(`${email} is not a company owner.`);

if (url === 'remove') {
  const removed = await db.from('lead_links').delete().eq('account_id', owner!.account_id);
  if (removed.error) fail(removed.error.message);
  console.log('Lead link removed.');
} else {
  const token = (process.env.LEAD_LINK_TOKEN ?? '').trim();
  if (token.length < 20) fail('That token is too short. Nothing saved.');
  if (![url, website].every((u) => !u || u.startsWith('https://'))) fail('Addresses must start with https://');
  const saved = await db
    .from('lead_links')
    .upsert({ account_id: owner!.account_id, url, token: encrypt(token), website_url: website ?? null });
  if (saved.error) fail(saved.error.message);
  console.log('Lead link saved.');
}
