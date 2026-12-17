// Give a staff member their WhatsApp number: creates the gateway session (if
// new), tells the gateway to send its events here, and records who owns it.
//
//   node --env-file=.env.local scripts/link-number.mjs <their login email> <session name> "<salesman name>"
// Add --boss to link a number to the boss's own login before any staff exist.
//
// Run it again for a number already linked to update its settings.
//
// Then open the gateway with the admin key and scan the QR code with their phone.
import { createClient } from '@supabase/supabase-js';

const need = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const args = process.argv.slice(2);
const forBoss = args.includes('--boss');
const [email, sessionName, salesman] = args.filter((a) => a !== '--boss');
if (!email || !sessionName || !salesman) {
  console.error('Usage: link-number.mjs <their login email> <session name> "<salesman name>"');
  process.exit(1);
}

const gateway = async (path, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(`${need('GATEWAY_URL')}/api/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-API-Key': need('GATEWAY_ADMIN_KEY') },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WhatsApp gateway ${path}: ${res.status} ${JSON.stringify(json.message ?? json)}`);
  return json;
};

const db = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'));

const { data: profile, error } = await db
  .from('profiles')
  .select('user_id, account_id, full_name, account_role')
  .eq('email', email)
  .maybeSingle();
if (error) throw new Error(error.message);
if (!profile) throw new Error(`No one signs in as ${email}. Invite them first.`);

const { count } = await db
  .from('profiles')
  .select('user_id', { count: 'exact', head: true })
  .eq('account_id', profile.account_id);
// A lone login is its own company, so only the stated boss may skip this.
if ((count ?? 0) < 2 && !(forBoss && profile.account_role === 'owner')) throw new Error(`${email} has not joined the company account yet. Invite them first.`);

const listed = await gateway('sessions');
const session =
  (Array.isArray(listed) ? listed : listed.data).find((s) => s.name === sessionName) ??
  (await gateway('sessions', { name: sessionName }));

const url = `${need('TEAM_CHAT_URL')}/api/gateway/webhook`;
const hooks = await gateway(`sessions/${session.id}/webhooks`);
const hook = (Array.isArray(hooks) ? hooks : hooks.data).find((h) => h.url === url);
const settings = {
  url,
  events: [
    'message.received',
    'message.sent',
    'message.ack',
    'message.reaction',
    'message.edited',
    'message.revoked',
    'session.status',
    'session.disconnected',
  ],
  secret: need('GATEWAY_WEBHOOK_SECRET'),
  // The gateway's maximum. How long that covers depends on its
  // WEBHOOK_RETRY_DELAY: about 75 seconds by default, 15 minutes at 60000.
  retryCount: 5,
};
if (hook) await gateway(`sessions/${session.id}/webhooks/${hook.id}`, settings, 'PUT');
else await gateway(`sessions/${session.id}/webhooks`, settings);

const { error: saveError } = await db
  .from('team_numbers')
  .upsert(
    { session_id: session.id, account_id: profile.account_id, user_id: profile.user_id, label: salesman },
    { onConflict: 'account_id,user_id' }
  );
if (saveError) throw new Error(saveError.message);

console.log(`${profile.full_name || email} now has the number "${sessionName}". Scan its QR code in the gateway.`);
