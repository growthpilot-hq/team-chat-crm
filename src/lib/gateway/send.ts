import type { SupabaseClient } from '@supabase/supabase-js';

import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import { applyPendingMessageStatuses } from '@/lib/whatsapp/message-status-sync';
import { SendMessageError, type SendMessageParams, type SendMessageResult } from '@/lib/whatsapp/send-message';
import { supabaseAdmin } from './admin';
import { standDown } from './bot-send';
import { GatewayError, gatewayChatId, gatewaySend } from './client';
import { helperIsUp } from './helper-status';
import { signReadableMedia } from './media';
import { mediaPathFrom, MEDIA_PREFIX } from './media-url';
import { numberBelongsTo } from './numbers';
import { addToOutbox } from './outbox';
import { NOT_SENT, unansweredReason } from './send-errors';

interface GatewayThread {
  id: string;
  account_id: string;
  wa_session_id: string;
  wa_chat_id: string | null;
  contact: { phone: string | null } | null;
}

async function showAsLastMessage(db: SupabaseClient, threadId: string, params: SendMessageParams) {
  const now = new Date().toISOString();
  await db
    .from('conversations')
    .update({ last_message_text: params.contentText || `[${params.messageType}]`, last_message_at: now, updated_at: now })
    .eq('id', threadId);
}

/** Saves the message as "sending" and leaves it for the helper on the office Mac. */
async function queueForOfficeMac(
  db: SupabaseClient,
  thread: GatewayThread,
  params: SendMessageParams,
  chatId: string,
  quotedMessageId: string | undefined
): Promise<SendMessageResult> {
  // Say so now, rather than let it wait for a Mac that is off.
  if (!(await helperIsUp())) throw new SendMessageError('gateway_error', NOT_SENT, 502);

  const { data: saved, error } = await db
    .from('messages')
    .insert({
      conversation_id: thread.id,
      sender_type: 'agent',
      sender_id: params.senderId ?? null,
      content_type: params.messageType,
      content_text: params.contentText ?? null,
      media_url: params.mediaUrl || null,
      status: 'sending',
      reply_to_message_id: params.replyToMessageId || null,
    })
    .select('id')
    .single();
  if (error || !saved) {
    console.error('[gateway] saving queued message failed:', error);
    throw new SendMessageError('db_error', NOT_SENT, 500);
  }

  try {
    await addToOutbox(supabaseAdmin(), {
      message_id: saved.id,
      session_id: thread.wa_session_id,
      chat_id: chatId,
      emoji: null,
      quoted_id: quotedMessageId ?? null,
      filename: params.filename || null,
    });
  } catch (err) {
    console.error('[gateway] queueing failed:', err instanceof Error ? err.message : err);
    await supabaseAdmin().from('messages').delete().eq('id', saved.id);
    throw new SendMessageError('db_error', NOT_SENT, 500);
  }

  await showAsLastMessage(db, thread.id, params);
  try {
    await standDown(supabaseAdmin(), thread.id);
  } catch (err) {
    console.error('[gateway] stopping automations failed:', err instanceof Error ? err.message : err);
  }

  return { messageId: saved.id, whatsappMessageId: '', queued: true };
}

/**
 * Send in a thread that lives on a staff member's own number. `thread`
 * was loaded with the caller's own database client, so a salesman can
 * only get here for their own number.
 */
export async function sendViaGateway(
  db: SupabaseClient,
  thread: GatewayThread,
  params: SendMessageParams
): Promise<SendMessageResult> {
  const { messageType, contentText, mediaUrl, filename, replyToMessageId, senderId } = params;

  if (messageType === 'template' || messageType === 'interactive') {
    throw new SendMessageError('bad_request', 'Templates and buttons are not available on this number', 400);
  }
  const chatId = gatewayChatId(thread.wa_chat_id, thread.contact?.phone);
  if (!chatId) throw new SendMessageError('bad_request', 'Contact has no phone number', 400);
  if (!(await numberBelongsTo(db, thread.wa_session_id, thread.account_id))) {
    throw new SendMessageError('forbidden', 'This chat is not on one of your company numbers', 403);
  }

  // The gateway has to fetch the file itself, so give it a short-lived link.
  let gatewayMediaUrl = mediaUrl ?? undefined;
  if (mediaUrl?.startsWith(MEDIA_PREFIX)) {
    const path = mediaPathFrom(mediaUrl);
    const signed = path?.startsWith(`account-${thread.account_id}/`)
      ? await signReadableMedia(db, supabaseAdmin, path, 600)
      : null;
    if (!signed) throw new SendMessageError('bad_request', 'That file is not available to you', 400);
    gatewayMediaUrl = signed;
  } else if (mediaUrl && !(await isDeliverableUrl(mediaUrl))) {
    // The gateway fetches this itself, so never an address inside our network.
    throw new SendMessageError('bad_request', 'That file address is not allowed', 400);
  }

  let quotedMessageId: string | undefined;
  if (replyToMessageId) {
    const { data: parent } = await db
      .from('messages')
      .select('message_id')
      .eq('id', replyToMessageId)
      .eq('conversation_id', thread.id)
      .maybeSingle();
    if (!parent) {
      throw new SendMessageError('bad_request', 'reply_to_message_id not found in this conversation', 400);
    }
    quotedMessageId = parent.message_id ?? undefined;
  }

  // The online site has no way to the gateway: the office Mac sends it.
  if (!process.env.GATEWAY_URL) {
    return queueForOfficeMac(db, thread, params, chatId, quotedMessageId);
  }

  let waMessageId: string;
  try {
    waMessageId = await gatewaySend({
      sessionId: thread.wa_session_id,
      chatId,
      type: messageType,
      text: contentText,
      fileUrl: gatewayMediaUrl,
      mediaUrl,
      filename,
      quotedMessageId,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error';
    console.error('[gateway] send failed:', reason);
    throw new SendMessageError(
      'gateway_error',
      err instanceof GatewayError ? `WhatsApp could not send: ${reason}` : unansweredReason(err),
      502
    );
  }

  // Upsert: the gateway's "message.sent" webhook can save this row first.
  const { data: saved, error } = await db
    .from('messages')
    .upsert(
      {
        conversation_id: thread.id,
        sender_type: 'agent',
        sender_id: senderId ?? null,
        content_type: messageType,
        content_text: contentText ?? null,
        media_url: mediaUrl || null,
        message_id: waMessageId,
        status: 'sent',
        reply_to_message_id: replyToMessageId || null,
      },
      { onConflict: 'conversation_id,message_id' }
    )
    .select('id')
    .single();

  if (error || !saved) {
    console.error('[gateway] saving sent message failed:', error);
    throw new SendMessageError('db_error', 'Message sent but could not be saved', 500);
  }

  await showAsLastMessage(db, thread.id, params);

  // The message is already sent, so a failure here must not report it unsent.
  try {
    // A delivery tick can arrive before the message is saved.
    await applyPendingMessageStatuses(supabaseAdmin(), thread.account_id, waMessageId);
    await standDown(supabaseAdmin(), thread.id);
  } catch (err) {
    console.error('[gateway] stopping automations failed:', err instanceof Error ? err.message : err);
  }

  return { messageId: saved.id, whatsappMessageId: waMessageId };
}
