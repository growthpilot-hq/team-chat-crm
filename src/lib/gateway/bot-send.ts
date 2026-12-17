// Automated sends (automations, flows, AI replies) on a staff member's own
// number. WhatsApp bans numbers that behave like bulk senders, so a bot here
// only ever answers a customer, never takes over from a person, and is capped.

import type { SupabaseClient } from '@supabase/supabase-js';

import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive';

import { GatewayError, gatewayChatId, gatewaySendMedia, gatewaySendText, type GatewayMediaKind } from './client';
import { menuText } from './menu';
import { numberBelongsTo } from './numbers';

export { matchMenuReply, menuOptions, menuText } from './menu';

export type BotContent =
  | { kind: 'text'; text: string }
  | { kind: 'media'; media: GatewayMediaKind; url: string; caption?: string; filename?: string }
  | { kind: 'menu'; payload: InteractiveMessagePayload }
  | { kind: 'template' };

export const BOT_LIMITS = { chatPerHour: 10, numberPerHour: 40, numberPerDay: 200 };

const setting = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return n > 0 ? n : fallback;
};
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

/** How long after a staff reply the bot stays out. */
export const botQuietMs = () => setting('BOT_QUIET_HOURS', 12) * 3_600_000;

/** A staff member wrote in this chat recently, so the bot stays out of it. */
export async function personIsHandling(db: SupabaseClient, conversationId: string): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'agent')
    .gte('created_at', new Date(Date.now() - botQuietMs()).toISOString())
    .limit(1);
  if (error) throw new Error(`staff reply check failed: ${error.message}`);
  return !!data?.length;
}

/** Why the bot may not write in this chat now, or null if it may. */
export async function botBlockReason(db: SupabaseClient, conversationId: string): Promise<string | null> {
  if (process.env.BOT_SENDING === 'off') return 'Automatic sending is switched off';

  const window = setting('BOT_REPLY_WINDOW_HOURS', 72);
  const { data: heard, error } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .gte('created_at', hoursAgo(window))
    .limit(1);
  if (error) throw new Error(`customer message check failed: ${error.message}`);
  if (!heard?.length) return `The customer has not written in ${window} hours`;

  if (await personIsHandling(db, conversationId)) return 'A staff member is handling this chat';
  return null;
}

/** Follow-ups still waiting to be sent in this chat are no longer wanted. */
export async function dropDrafts(db: SupabaseClient, conversationId: string): Promise<void> {
  const { error } = await db
    .from('team_followups')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('conversation_id', conversationId)
    .in('status', ['due', 'writing']);
  if (error) console.error('[gateway] follow-up cancel failed:', error.message);
}

/**
 * A staff member wrote: end the menu this chat was in and drop its queued
 * follow-ups, so nothing automatic resumes later.
 */
export async function standDown(db: SupabaseClient, conversationId: string): Promise<void> {
  const flows = await db
    .from('flow_runs')
    .update({ status: 'paused_by_agent', ended_at: new Date().toISOString(), end_reason: 'agent_replied' })
    .eq('conversation_id', conversationId)
    .eq('status', 'active');
  if (flows.error) throw new Error(`flow pause failed: ${flows.error.message}`);
  const queued = await db
    .from('automation_pending_executions')
    .update({ status: 'superseded' })
    .filter('context->>conversation_id', 'eq', conversationId)
    .in('status', ['pending', 'awaiting_reply']);
  if (queued.error) throw new Error(`follow-up cancel failed: ${queued.error.message}`);
  // A written follow-up nobody has sent yet is out of date too.
  await dropDrafts(db, conversationId);

  // One queued from a tag names only the customer, not the chat.
  const thread = await db.from('conversations').select('contact_id').eq('id', conversationId).maybeSingle();
  if (thread.error) throw new Error(`conversation lookup failed: ${thread.error.message}`);
  if (!thread.data?.contact_id) return;
  const loose = await db
    .from('automation_pending_executions')
    .update({ status: 'superseded' })
    .eq('contact_id', thread.data.contact_id)
    .is('context->>conversation_id', null)
    .in('status', ['pending', 'awaiting_reply']);
  if (loose.error) throw new Error(`follow-up cancel failed: ${loose.error.message}`);
}

/**
 * Is this "message.sent" event the bot's own message coming back? It can
 * arrive before the send returns, so an unfinished send is matched by text.
 */
export async function isBotEcho(
  db: SupabaseClient,
  conversationId: string,
  messageId: string,
  body: string
): Promise<boolean> {
  const byId = await db
    .from('team_bot_sends')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('wa_message_id', messageId)
    .limit(1);
  if (byId.error) throw new Error(`bot message check failed: ${byId.error.message}`);
  if (byId.data?.length) return true;
  // A voice note or sticker has no words to match on.
  if (!body.trim()) return false;

  const pending = await db
    .from('team_bot_sends')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('body', body.trim())
    .is('wa_message_id', null)
    .gte('created_at', hoursAgo(0.25))
    .limit(1);
  if (pending.error) throw new Error(`bot message check failed: ${pending.error.message}`);
  if (!pending.data?.length) return false;
  await db.from('team_bot_sends').update({ wa_message_id: messageId }).eq('id', pending.data[0].id);
  return true;
}

/**
 * Send for a bot. Null when the thread is not on a staff number, so the
 * caller carries on with Meta. Throws with the reason when it may not send.
 */
export async function sendBotViaGateway(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    contactId: string;
    content: BotContent;
    aiGenerated?: boolean;
  }
): Promise<{ whatsapp_message_id: string } | null> {
  const { accountId, conversationId, contactId, content } = args;
  const { data: thread, error } = await db
    .from('conversations')
    .select('id, contact_id, wa_session_id, wa_chat_id')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw new Error(`conversation lookup failed: ${error.message}`);
  if (!thread?.wa_session_id) {
    // With staff numbers linked, a bot never goes out any other way: that
    // would skip the limits and the off switch.
    const linked = await db.from('team_numbers').select('session_id').eq('account_id', accountId);
    if (linked.data?.length) throw new Error('This chat is not on a staff number');
    return null;
  }

  const sessionId: string = thread.wa_session_id;
  if (content.kind === 'template') throw new Error('Templates are not available on a staff number');
  if (thread.contact_id !== contactId) throw new Error('That chat belongs to another contact');
  if (!(await numberBelongsTo(db, sessionId, accountId))) throw new Error('That is not a company number');

  const contact = await db.from('contacts').select('phone').eq('id', contactId).eq('account_id', accountId).maybeSingle();
  if (contact.error) throw new Error(`contact lookup failed: ${contact.error.message}`);
  const chatId = gatewayChatId(thread.wa_chat_id, contact.data?.phone);
  if (!chatId) throw new Error('Contact has no phone number');

  const blocked = await botBlockReason(db, conversationId);
  if (blocked) throw new Error(blocked);

  const text =
    content.kind === 'text' ? content.text : content.kind === 'menu' ? menuText(content.payload) : (content.caption ?? '');

  // Recorded first so the echo of this message is recognised, and so it counts
  // against the limits even while it is still sending.
  const claim = await db.rpc('team_claim_bot_send', {
    p_account: accountId,
    p_session: sessionId,
    p_conversation: conversationId,
    p_body: text.trim(),
    p_chat_hour: BOT_LIMITS.chatPerHour,
    p_number_hour: BOT_LIMITS.numberPerHour,
    p_number_day: BOT_LIMITS.numberPerDay,
  });
  if (claim.error) throw new Error(`could not record the send: ${claim.error.message}`);
  const { id: claimId, refused } = (claim.data ?? {}) as { id?: string; refused?: string };
  if (!claimId) throw new Error(refused ?? 'could not record the send');

  let waMessageId: string;
  try {
    waMessageId =
      content.kind === 'media'
        ? await gatewaySendMedia({
            sessionId,
            chatId,
            kind: content.media,
            url: content.url,
            caption: content.caption,
            filename: content.filename,
          })
        : await gatewaySendText({ sessionId, chatId, text });
  } catch (err) {
    // No answer is not a refusal: it may still be delivered, so keep the record.
    if (err instanceof GatewayError && err.status < 500) await db.from('team_bot_sends').delete().eq('id', claimId);
    throw err;
  }
  await db.from('team_bot_sends').update({ wa_message_id: waMessageId }).eq('id', claimId);

  const stored =
    content.kind === 'menu'
      ? { content_type: 'interactive', content_text: content.payload.body, interactive_payload: content.payload }
      : content.kind === 'media'
        ? { content_type: content.media, content_text: content.caption ?? null, media_url: content.url }
        : { content_type: 'text', content_text: content.text };
  // Upsert: the echo may already have saved this message.
  const saved = await db.from('messages').upsert(
    {
      conversation_id: conversationId,
      sender_type: 'bot',
      sender_id: null,
      message_id: waMessageId,
      status: 'sent',
      ai_generated: args.aiGenerated ?? false,
      ...stored,
    },
    { onConflict: 'conversation_id,message_id' }
  );
  if (saved.error) throw new Error(`message sent but could not be saved: ${saved.error.message}`);

  const now = new Date().toISOString();
  await db
    .from('conversations')
    .update({
      last_message_text: stored.content_text || `[${stored.content_type}]`,
      last_message_at: now,
      updated_at: now,
    })
    .eq('id', conversationId)
    .eq('account_id', accountId);

  return { whatsapp_message_id: waMessageId };
}
