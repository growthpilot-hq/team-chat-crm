// Sending from the online site. It cannot reach WhatsApp, which runs on the
// office Mac, so it leaves the message in `team_outbox`; the helper on the Mac
// picks it up here and sends it. Nothing ever reaches into the Mac.

import type { SupabaseClient } from '@supabase/supabase-js';

import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { removeBusinessReaction } from '@/lib/inbox/business-reaction';
import { applyPendingMessageStatuses } from '@/lib/whatsapp/message-status-sync';
import { GatewayError, gatewayReact, gatewaySend } from './client';
import { mediaPathFrom, MEDIA_PREFIX } from './media-url';
import { unansweredReason } from './send-errors';

/** Older than this it is never sent: a late message would surprise everyone. Matches team_expire_outbox (073). */
export const OUTBOX_TTL_MS = 2 * 60_000;

export interface OutboxRow {
  id: string;
  message_id: string;
  session_id: string;
  chat_id: string;
  /** Null sends the message itself; otherwise react to it ('' takes the reaction back). */
  emoji: string | null;
  quoted_id: string | null;
  filename: string | null;
}

/** Waits its turn on the office Mac. `db` must be the service-role client. */
export async function addToOutbox(db: SupabaseClient, row: Omit<OutboxRow, 'id'>): Promise<void> {
  const { error } = await db.from('team_outbox').insert(row);
  if (error) throw new Error(`outbox save failed: ${error.message}`);
}

async function fileLink(db: SupabaseClient, accountId: string, mediaUrl: string): Promise<string> {
  if (!mediaUrl.startsWith(MEDIA_PREFIX)) return mediaUrl;
  const path = mediaPathFrom(mediaUrl);
  if (!path?.startsWith(`account-${accountId}/`)) throw new GatewayError('that file is not available', 400);
  const signed = await db.storage.from('chat-media').createSignedUrl(path, 600);
  if (signed.error) throw new GatewayError('the file could not be read', 500);
  return signed.data.signedUrl;
}

/** Saves WhatsApp's id on our row, so ticks and replies find it. */
async function recordSent(db: SupabaseClient, id: string, conversationId: string, waId: string): Promise<void> {
  const set = (status: string) => db.from('messages').update({ message_id: waId, status }).eq('id', id);
  let { error } = await set('sent');
  if (error && isUniqueViolation(error)) {
    // The gateway's own "message sent" event was saved first, as a second copy. Keep ours.
    const echo = await db
      .from('messages')
      .delete()
      .eq('conversation_id', conversationId)
      .eq('message_id', waId)
      .neq('id', id)
      .select('status');
    ({ error } = await set((echo.data?.[0]?.status as string | undefined) ?? 'sent'));
  }
  if (error) throw new Error(`sent message could not be saved: ${error.message}`);
}

async function deliver(db: SupabaseClient, row: OutboxRow): Promise<void> {
  const found = await db
    .from('messages')
    .select('conversation_id, content_type, content_text, media_url, message_id')
    .eq('id', row.message_id)
    .maybeSingle();
  if (found.error) throw new Error(`message lookup failed: ${found.error.message}`);
  const message = found.data;
  if (!message) return;

  const reaction = row.emoji !== null;
  let waId: string | null = null;
  let accountId = '';
  try {
    if (reaction) {
      await gatewayReact({ sessionId: row.session_id, chatId: row.chat_id, messageId: message.message_id, emoji: row.emoji! });
      return;
    }
    const thread = await db.from('conversations').select('account_id').eq('id', message.conversation_id).maybeSingle();
    if (thread.error || !thread.data) throw new GatewayError('the chat was not found', 404);
    accountId = thread.data.account_id;
    waId = await gatewaySend({
      sessionId: row.session_id,
      chatId: row.chat_id,
      type: message.content_type,
      text: message.content_text,
      fileUrl: message.media_url ? await fileLink(db, accountId, message.media_url) : undefined,
      mediaUrl: message.media_url,
      filename: row.filename ?? undefined,
      quotedMessageId: row.quoted_id ?? undefined,
    });
  } catch (err) {
    console.error('[outbox] send failed:', err instanceof Error ? err.message : err);
    if (reaction) {
      // Do not leave a reaction on screen that the customer never got.
      if (row.emoji) await removeBusinessReaction(db, row.message_id);
      return;
    }
    const reason = err instanceof GatewayError ? `WhatsApp could not send: ${err.message}` : unansweredReason(err);
    await db.from('messages').update({ status: 'failed', error_title: reason }).eq('id', row.message_id);
    return;
  }

  await recordSent(db, row.message_id, message.conversation_id, waId);
  // A delivery tick can arrive before the id is saved.
  await applyPendingMessageStatuses(db, accountId, waId);
}

/** Sends what is waiting, oldest first. Each row is taken once and never retried. */
export async function drainOutbox(db: SupabaseClient): Promise<number> {
  const waiting = await db
    .from('team_outbox')
    .select('id, message_id, session_id, chat_id, emoji, quoted_id, filename')
    .is('claimed_at', null)
    .gt('created_at', new Date(Date.now() - OUTBOX_TTL_MS).toISOString())
    .order('created_at', { ascending: true })
    .limit(10);
  if (waiting.error) throw new Error(`outbox read failed: ${waiting.error.message}`);

  let sent = 0;
  for (const row of (waiting.data ?? []) as OutboxRow[]) {
    // Claim it first, so a second helper or a restart never sends it twice.
    const claimed = await db
      .from('team_outbox')
      .update({ claimed_at: new Date().toISOString() })
      .eq('id', row.id)
      .is('claimed_at', null)
      .select('id');
    if (!claimed.data?.length) continue;
    try {
      await deliver(db, row);
      await db.from('team_outbox').delete().eq('id', row.id);
      sent++;
    } catch (err) {
      // The row stays claimed; team_expire_outbox tells staff to check the phone.
      console.error('[outbox] could not finish:', err instanceof Error ? err.message : err);
    }
  }
  return sent;
}
