// The office-Mac helper for the website: it sends the messages written there,
// and runs the Restart WhatsApp button.
//
// It only reaches OUT (to the chat database); nothing reaches in. Every few
// seconds it says "I'm here", and when someone taps Restart on the site it:
//   1. starts WhatsApp and Team Chat on this Mac if they are stopped,
//   2. brings the number(s) back online,
//   3. if a number must be linked again, writes the QR code back for the boss.
//
// Run by launchd (see scripts/helper-install.sh). Bun reads .env.local.

import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';

import { supabaseAdmin } from '../src/lib/gateway/admin';
import { gatewaySessionStatus } from '../src/lib/gateway/client';
import { reconnectNumbers, scanState } from '../src/lib/gateway/connection';
import { sessionNameFor } from '../src/lib/gateway/link';
import { drainOutbox } from '../src/lib/gateway/outbox';
import { restartTargets } from '../src/lib/gateway/restart';
import { judgeChat, judgeNumber, newMemory } from '../src/lib/gateway/watchdog';

const HOME = homedir();
const CHAT_DIR = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
// Where the WhatsApp gateway is, and the script it loads first, which
// keeps it listening on this computer only.
const GATEWAY_DIR = process.env.GATEWAY_DIR || `${CHAT_DIR}/../gateway`;
const GATEWAY_PRELOAD = process.env.GATEWAY_PRELOAD || `${CHAT_DIR}/scripts/gateway-local-only.cjs`;
const CHAT_PORT = 3265;
const PATH = `/opt/homebrew/bin:/usr/local/bin:${HOME}/.bun/bin:/usr/bin:/bin`;
const LOGS = `${HOME}/Library/Logs/team-chat`;

const SUPABASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/$/, '')}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const GATEWAY = process.env.GATEWAY_URL!.replace(/\/$/, '');

const log = (...args: unknown[]) => console.log(new Date().toISOString(), ...args);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function db(path: string, init: RequestInit & { prefer?: string } = {}) {
  const { prefer, ...rest } = init;
  const res = await fetch(`${SUPABASE}/${path}`, {
    ...rest,
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`database ${res.status} on ${path.split('?')[0]}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

const heartbeat = () =>
  db('team_helper?on_conflict=id', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates',
    body: JSON.stringify({ id: 'mac', last_seen: new Date().toISOString() }),
  });

const setRequest = (id: string, fields: Record<string, unknown>) =>
  db(`team_restart_requests?id=eq.${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ ...fields, updated_at: new Date().toISOString() }),
  });

async function isUp(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(4000) })).ok;
  } catch {
    return false;
  }
}

/** Starts a program that outlives this helper, with its output kept in a log file. */
function startProgram(name: string, cwd: string, command: string, args: string[]) {
  mkdirSync(LOGS, { recursive: true });
  const out = openSync(`${LOGS}/${name}.log`, 'a');
  log(`starting ${name}`);
  spawn(command, args, { cwd, detached: true, stdio: ['ignore', out, out], env: { HOME, PATH } as unknown as NodeJS.ProcessEnv }).unref();
}

async function waitUntilUp(url: string, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds / 2; i++) {
    if (await isUp(url)) return true;
    await sleep(2000);
  }
  return false;
}

async function ensurePrograms(): Promise<string | null> {
  if (!(await isUp(`${GATEWAY}/api/health/ready`))) {
    startProgram('whatsapp-gateway', GATEWAY_DIR, 'node', ['-r', GATEWAY_PRELOAD, 'dist/main']);
    if (!(await waitUntilUp(`${GATEWAY}/api/health/ready`, 60))) return 'WhatsApp did not start on the office computer.';
  }
  const chatUrl = `http://127.0.0.1:${CHAT_PORT}/login`;
  if (!(await isUp(chatUrl))) {
    startProgram('team-chat', CHAT_DIR, `${CHAT_DIR}/node_modules/.bin/next`, ['start', '-p', String(CHAT_PORT), '-H', '127.0.0.1']);
    if (!(await waitUntilUp(chatUrl, 60))) return 'Team Chat did not start on the office computer.';
  }
  return null;
}

interface Request {
  id: string;
  requested_by: string;
  everyone: boolean;
  kind: 'restart' | 'link';
  params: { user_id?: string; label?: string } | null;
}

async function markReady(sessionId: string) {
  await db(`team_numbers?session_id=eq.${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'ready' }),
  });
}

/** Waits for the boss to scan, showing a fresh code each time WhatsApp renews it. */
async function waitForScan(request: Request, sessionId: string): Promise<boolean> {
  let shown = '';
  for (const deadline = Date.now() + 180_000; Date.now() < deadline; await sleep(3000)) {
    const result = await scanState(sessionId);
    if (result.state === 'ready') return true;
    if (result.state === 'scan' && result.qr && result.qr !== shown) {
      shown = result.qr;
      await setRequest(request.id, { state: 'scan', qr: result.qr });
    }
  }
  return false;
}

/** The gateway's admin calls, which creating a number needs. */
async function gateway(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  const res = await fetch(`${GATEWAY}/api/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-API-Key': process.env.GATEWAY_ADMIN_KEY! },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`gateway ${path.split('/')[0]} ${res.status}`);
  return json;
}
const asList = (value: unknown): { id: string; name?: string; url?: string }[] =>
  (Array.isArray(value) ? value : ((value as { data?: unknown[] })?.data ?? [])) as never;

const WEBHOOK_EVENTS = [
  'message.received',
  'message.sent',
  'message.ack',
  'message.reaction',
  'message.edited',
  'message.revoked',
  'session.status',
  'session.disconnected',
];

/** Gives a salesman their own WhatsApp number on the gateway, then shows its QR code. */
async function handleLink(request: Request) {
  const userId = request.params?.user_id;
  const label = request.params?.label?.trim();
  if (!userId || !label) return setRequest(request.id, { state: 'failed', note: 'The request was incomplete.' });

  const problem = await ensurePrograms();
  if (problem) return setRequest(request.id, { state: 'failed', note: problem });

  // The boss may only give a number to someone in their own company.
  const [boss] = (await db(`profiles?user_id=eq.${request.requested_by}&select=account_id`)) as { account_id: string }[];
  const [person] = (await db(`profiles?user_id=eq.${userId}&select=account_id`)) as { account_id: string }[];
  if (!boss || !person || boss.account_id !== person.account_id) {
    return setRequest(request.id, { state: 'failed', note: 'That person is not in your company.' });
  }
  const accountId = person.account_id;
  const have = (await db(`team_numbers?account_id=eq.${accountId}&user_id=eq.${userId}&select=session_id`)) as unknown[];
  if (have.length) return setRequest(request.id, { state: 'failed', note: 'This person already has a number. Use Restart.' });

  const name = sessionNameFor(label, userId);
  const session =
    asList(await gateway('sessions')).find((s) => s.name === name) ?? ((await gateway('sessions', { name })) as { id: string });

  const url = `${process.env.TEAM_CHAT_URL}/api/gateway/webhook`;
  const settings = { url, events: WEBHOOK_EVENTS, secret: process.env.GATEWAY_WEBHOOK_SECRET, retryCount: 5 };
  const hook = asList(await gateway(`sessions/${session.id}/webhooks`)).find((h) => h.url === url);
  if (hook) await gateway(`sessions/${session.id}/webhooks/${hook.id}`, settings, 'PUT');
  else await gateway(`sessions/${session.id}/webhooks`, settings);

  await db('team_numbers?on_conflict=account_id,user_id', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates',
    body: JSON.stringify({ session_id: session.id, account_id: accountId, user_id: userId, label }),
  });

  const [state] = await reconnectNumbers([{ session_id: session.id, label }]);
  if (state.state !== 'ready') {
    if (state.state === 'waiting') return setRequest(request.id, { state: 'failed', note: 'WhatsApp is still starting. Tap Restart in a minute.' });
    if (!(await waitForScan(request, session.id))) {
      return setRequest(request.id, { state: 'failed', note: 'The code was not scanned in time. Tap Restart to get a new one.' });
    }
  }
  await markReady(session.id);
  await setRequest(request.id, { state: 'ready', qr: null, note: null });
}

async function handle(request: Request) {
  if (request.kind === 'link') return handleLink(request);
  const problem = await ensurePrograms();
  if (problem) return setRequest(request.id, { state: 'failed', note: problem });

  const numbers = await restartTargets(db, request.requested_by, request.everyone);
  if (!numbers.length) return setRequest(request.id, { state: 'failed', note: 'No WhatsApp number is linked to you.' });

  const states = await reconnectNumbers(numbers);
  for (const s of states) if (s.state === 'ready') await markReady(s.sessionId);

  const needScan = states.filter((s) => s.state === 'scan');
  const stuck = states.filter((s) => s.state === 'waiting');
  if (stuck.length) {
    return setRequest(request.id, { state: 'failed', note: `${stuck.map((s) => s.label).join(', ')} is still starting.` });
  }
  if (needScan.length && !request.everyone) {
    return setRequest(request.id, { state: 'scan', qr: null, note: `${needScan.map((s) => s.label).join(', ')} must be linked again.` });
  }
  for (const s of needScan) {
    if (!(await waitForScan(request, s.sessionId))) {
      return setRequest(request.id, { state: 'failed', note: `${s.label} was not scanned in time.` });
    }
    await markReady(s.sessionId);
  }
  await setRequest(request.id, { state: 'ready', qr: null, note: null });
}

let busy = false;
let watching = false;
async function pickUp() {
  if (busy || watching) return;
  busy = true;
  try {
    // A request left half-done (the helper was restarted) should not hang forever.
    await db(
      `team_restart_requests?state=in.(pending,working)&created_at=lt.${encodeURIComponent(new Date(Date.now() - 10 * 60_000).toISOString())}`,
      { method: 'PATCH', body: JSON.stringify({ state: 'failed', note: 'Timed out.' }) }
    );
    const [next] = ((await db('team_restart_requests?state=eq.pending&order=created_at.asc&limit=1&select=id,requested_by,everyone,kind,params')) ??
      []) as Request[];
    if (!next) return;
    // Claim it, so a second helper (or a restart) never does it twice.
    const claimed = (await db(`team_restart_requests?id=eq.${next.id}&state=eq.pending`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: JSON.stringify({ state: 'working', updated_at: new Date().toISOString() }),
    })) as unknown[] | null;
    if (!claimed?.length) return;
    log(`${next.kind} ${next.id} (${next.everyone ? 'everyone' : 'one number'})`);
    try {
      await handle(next);
      log(`restart ${next.id} finished`);
    } catch (err) {
      log(`restart ${next.id} failed:`, err instanceof Error ? err.message : err);
      await setRequest(next.id, { state: 'failed', note: 'Something went wrong on the office computer.' }).catch(() => {});
    }
  } catch (err) {
    log('check failed:', err instanceof Error ? err.message : err);
  } finally {
    busy = false;
  }
}

// ---- Messages sent from the website wait in the database until we send them ----

let draining = false;
let outboxNote = '';
async function sendWaiting() {
  if (draining) return;
  draining = true;
  try {
    const count = await drainOutbox(supabaseAdmin());
    if (count) log(`sent ${count} from the website`);
    outboxNote = '';
  } catch (err) {
    const text = describeError(err);
    if (text !== outboxNote) log('outbox failed:', text);
    outboxNote = text;
  } finally {
    draining = false;
  }
}

// ---- Self-care: notice when Team Chat or a number is stuck and fix it, without a tap ----

const memory = newMemory();
let lastNote = '';
/** Logs a state only when it changes, so a long outage is one line, not hundreds. */
const note = (text: string) => {
  if (text !== lastNote) log(text);
  lastNote = text;
};

const describeError = (err: unknown) => {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  return [err instanceof Error ? err.message : String(err), cause?.code ?? cause?.message].filter(Boolean).join(' ');
};

/** Can this computer reach the chat database? Asked by a separate process, so a stale
 *  connection inside this helper or Team Chat cannot fool it. Any HTTP answer counts. */
function internetIsUp(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/curl',
      ['-s', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/health`],
      (_err, out) => resolve(/^[1-5]\d\d$/.test(out.trim()))
    );
  });
}

/** Does the running Team Chat answer, and can it reach its own database? */
async function chatSeen(): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${CHAT_PORT}/api/team/health`, { signal: AbortSignal.timeout(12_000) });
    // An older Team Chat without this check cannot be judged: leave it alone.
    if (res.ok || res.status === 404) return { ok: true, detail: '' };
    return { ok: false, detail: `answered ${res.status} ${(await res.text().catch(() => '')).slice(0, 160)}` };
  } catch (err) {
    return { ok: false, detail: describeError(err) };
  }
}

/** Stops the Team Chat on its port, so it can be started fresh. */
async function stopChat() {
  let pids: number[] = [];
  try {
    pids = execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${CHAT_PORT}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' })
      .split('\n')
      .map(Number)
      .filter(Boolean);
  } catch {
    return; // nothing is listening
  }
  for (const pid of pids) process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 10 && (await isUp(`http://127.0.0.1:${CHAT_PORT}/login`)); i++) await sleep(1000);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

async function selfCare() {
  if (busy || watching) return;
  watching = true;
  try {
    const outside = await internetIsUp();
    const chat = await chatSeen();
    const verdict = judgeChat(memory, { chatOk: chat.ok, outsideOk: outside }, Date.now());
    if (verdict === 'internet-down') note('self-care: no internet on this computer, waiting');
    else if (verdict === 'restart') {
      log(`self-care: Team Chat is not working (${chat.detail}); restarting it`);
      await stopChat();
      const problem = await ensurePrograms();
      log(problem ?? 'self-care: Team Chat restarted');
      lastNote = '';
    } else if (verdict === 'fine') note('');

    if (!outside) return;
    const numbers = (await db('team_numbers?select=session_id,label')) as { session_id: string; label: string | null }[];
    for (const n of numbers) {
      const status = await gatewaySessionStatus(n.session_id).catch(() => null);
      const verdictNumber = judgeNumber(memory, n.session_id, { ready: status === 'ready', outsideOk: outside }, Date.now());
      if (verdictNumber !== 'reconnect') continue;
      log(`self-care: ${n.label ?? n.session_id} has been offline (${status ?? 'gateway not answering'}); reconnecting`);
      const problem = await ensurePrograms();
      if (problem) {
        log(`self-care: ${problem}`);
        continue;
      }
      const [state] = await reconnectNumbers([n]);
      if (state.state === 'ready') await markReady(n.session_id);
      log(
        state.state === 'ready'
          ? `self-care: ${n.label} is back online`
          : state.state === 'scan'
            ? `self-care: ${n.label} must be linked again (tap Restart WhatsApp on the site and scan)`
            : `self-care: ${n.label} is still starting`
      );
    }
  } catch (err) {
    log('self-care failed:', describeError(err));
  } finally {
    watching = false;
  }
}

log('helper started');
setInterval(() => heartbeat().catch((err) => log('heartbeat failed:', err.message)), 5000);
setInterval(pickUp, 4000);
setInterval(sendWaiting, 1500);
setTimeout(() => void selfCare(), 60_000);
setInterval(() => void selfCare(), 120_000);
heartbeat().catch(() => {});
