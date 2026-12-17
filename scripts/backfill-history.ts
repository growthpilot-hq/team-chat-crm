// Fills in messages the gateway kept while Team Chat was not listening (the gateway or this
// computer was down). Reads each number's recent history from the gateway (the newest 100
// messages) and saves anything newer than the last saved message, oldest first.
// Run: bun scripts/backfill-history.ts [--apply] [--all]   (without --apply it only counts;
// --all re-reads the whole 100, which is safe: a message already saved is skipped)
// Files are not copied this way: a photo comes through as a message with no picture.
import { createClient } from '@supabase/supabase-js';

import { ingestGatewayEvent } from '../src/lib/gateway/ingest';

const apply = process.argv.includes('--apply');
const everything = process.argv.includes('--all');
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const base = process.env.GATEWAY_URL!.replace(/\/$/, '');
const headers = { 'X-API-Key': process.env.GATEWAY_API_KEY! };

interface History {
  waMessageId: string;
  chatId: string;
  chatName: string | null;
  body: string | null;
  type: string;
  direction: 'incoming' | 'outgoing';
  timestamp: string;
}

const { data: numbers, error } = await db.from('team_numbers').select('session_id, label, account_id');
if (error) throw new Error(error.message);

for (const number of numbers ?? []) {
  const { data: last } = await db
    .from('messages')
    .select('created_at, conversations!inner(wa_session_id)')
    .eq('conversations.wa_session_id', number.session_id)
    .order('created_at', { ascending: false })
    .limit(1);
  const since = !everything && last?.[0] ? Date.parse(last[0].created_at) / 1000 : 0;

  const res = await fetch(`${base}/api/sessions/${number.session_id}/messages?orderBy=timestamp&limit=100`, { headers });
  if (!res.ok) {
    console.log(number.label, 'gateway answered', res.status);
    continue;
  }
  const { messages } = (await res.json()) as { messages: History[] };
  const missed = messages.filter((m) => Number(m.timestamp) > since).sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
  console.log(number.label, `${missed.length} newer than the last saved message`);
  if (!apply) continue;

  const outcomes: Record<string, number> = {};
  for (const m of missed) {
    const outcome = await ingestGatewayEvent(db, {
      event: m.direction === 'outgoing' ? 'message.sent' : 'message.received',
      sessionId: number.session_id,
      data: {
        id: m.waMessageId,
        chatId: m.chatId,
        body: m.body ?? '',
        type: m.type,
        timestamp: Number(m.timestamp),
        fromMe: m.direction === 'outgoing',
        isGroup: m.chatId.endsWith('@g.us'),
        isLidSender: m.chatId.endsWith('@lid'),
        contact: m.chatName && m.chatName !== 'None' ? { pushName: m.chatName } : undefined,
      },
    }).catch((err) => `failed: ${err instanceof Error ? err.message : err}`);
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  console.log(number.label, outcomes);
}
