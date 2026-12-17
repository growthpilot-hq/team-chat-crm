// A new customer message on a staff number: run the flows, automations
// and AI reply the same way the Meta webhook does.

import type { SupabaseClient } from '@supabase/supabase-js';

import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply';
import { resumeAwaitingReply, runAutomationsForTrigger } from '@/lib/automations/engine';
import { dispatchInboundToFlows } from '@/lib/flows/engine';
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive';

import { matchMenuReply, personIsHandling } from './bot-send';

export interface BotInbound {
  accountId: string;
  /** Owner of the number, for the engines' audit columns. */
  userId: string;
  contactId: string;
  conversationId: string;
  messageId: string;
  text: string;
  contactCreated: boolean;
  firstInbound: boolean;
}

/** The menu option this reply picks, if the last thing we sent was a menu. */
async function menuChoice(db: SupabaseClient, conversationId: string, text: string) {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, interactive_payload')
    .eq('conversation_id', conversationId)
    .in('sender_type', ['agent', 'bot'])
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(`menu lookup failed: ${error.message}`);
  const last = data?.[0];
  if (last?.sender_type !== 'bot' || !last.interactive_payload) return null;
  return matchMenuReply(last.interactive_payload as InteractiveMessagePayload, text);
}

export async function runInboundBots(db: SupabaseClient, input: BotInbound): Promise<void> {
  const { accountId, userId, contactId, conversationId, messageId, text } = input;

  // Menus and AI wait until the staff member has been quiet for a while.
  const person = await personIsHandling(db, conversationId);
  const choice = person ? null : await menuChoice(db, conversationId, text);

  let consumed = false;
  if (!person) {
    const flow = await dispatchInboundToFlows({
      accountId,
      userId,
      contactId,
      conversationId,
      message: choice
        ? { kind: 'interactive_reply', reply_id: choice.id, reply_title: choice.title, meta_message_id: messageId }
        : { kind: 'text', text, meta_message_id: messageId },
      isFirstInboundMessage: input.firstInbound,
    });
    consumed =
      flow.consumed ||
      (await resumeAwaitingReply({
        accountId,
        contactId,
        context: { message_text: text, conversation_id: conversationId, interactive_reply_id: choice?.id },
      }));
  }

  const triggers: Parameters<typeof runAutomationsForTrigger>[0]['triggerType'][] = [];
  if (input.firstInbound) triggers.push('first_inbound_message');
  if (input.contactCreated) triggers.push('new_contact_created');
  if (!consumed) {
    triggers.push('new_message_received', 'keyword_match');
    if (choice) triggers.push('interactive_reply');
  }
  for (const triggerType of triggers) {
    await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId,
      context: { message_text: text, conversation_id: conversationId, interactive_reply_id: choice?.id },
    }).catch((err) => console.error('[gateway] automation failed:', err));
  }

  if (!person && !consumed && !choice && text.trim()) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId,
      contactId,
      configOwnerUserId: userId,
      inboundMessageId: messageId,
    });
  }
}
