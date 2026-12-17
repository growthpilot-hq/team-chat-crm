// Turns gateway webhook events into contacts, threads and messages,
// then hands a fresh customer message to the automations (bot-inbound.ts).

import type { SupabaseClient } from '@supabase/supabase-js';

import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound';
import { reopenClosedConversation } from '@/lib/conversations/reopen';
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver';
import { buildMediaPath, MEDIA_MAX_BYTES } from '@/lib/storage/upload-media';
import { applyMessageStatus, applyPendingMessageStatuses } from '@/lib/whatsapp/message-status-sync';

import { alertStaff } from './alerts';
import { runInboundBots } from './bot-inbound';
import { botQuietMs, dropDrafts, isBotEcho, standDown } from './bot-send';
import { gatewayContactName, gatewayGetMedia, gatewayGroupName, gatewayLastSentAt, gatewayResolvePhone } from './client';
import { leadLinkFor, reportChat, syncLeadTags, websiteHint, type LeadSummary } from './lead-link';
import { mergeHdTwin } from './hd-twin';
import { mediaUrlFor } from './media-url';
import { isCompanyNumber } from './numbers';
import { transcribeVoiceNote } from './transcribe';

export interface GatewayEvent {
  event: string;
  sessionId: string;
  data: Record<string, unknown>;
}

interface GatewayMessage {
  id: string;
  chatId: string;
  body?: string;
  type?: string;
  timestamp?: number;
  fromMe?: boolean;
  isGroup?: boolean;
  isStatusBroadcast?: boolean;
  isLidSender?: boolean;
  senderPhone?: string | null;
  contact?: { name?: string; pushName?: string };
  author?: string | null;
  media?: { mimetype: string; filename?: string; data?: string };
  location?: { latitude: number; longitude: number; description?: string };
  quotedMessage?: { id: string };
}

/** Why an event was dropped, or 'saved'. Returned for logging and tests. */
export type IngestOutcome =
  | 'saved'
  | 'duplicate'
  | 'bot-echo'
  | 'status'
  | 'changed'
  | 'ignored-event'
  | 'ignored-chat'
  | 'unknown-number'
  | 'not-a-known-customer'
  | 'hidden-number';

const CONTENT_TYPES: Record<string, string> = {
  text: 'text',
  chat: 'text',
  image: 'image',
  sticker: 'image',
  video: 'video',
  audio: 'audio',
  voice: 'audio',
  ptt: 'audio',
  document: 'document',
  location: 'location',
  contact: 'text',
  poll: 'text',
  order: 'text',
  product: 'text',
};

// Kinds this inbox cannot draw. Better a note than nothing at all.
const PLACEHOLDERS: Record<string, string> = {
  contact: '(Contact card. Open it on the phone.)',
  poll: '(Poll. Open it on the phone.)',
  order: '(Order. Open it on the phone.)',
  product: '(Product. Open it on the phone.)',
};

const CHANGE_EVENTS = ['message.reaction', 'message.edited', 'message.revoked'];
const SESSION_EVENTS = ['session.status', 'session.disconnected'];
const DELETED = '(Deleted on WhatsApp)';

/**
 * 'known' (default) saves only chats with people already in Contacts, so a
 * staff member's family and friends never reach the CRM. 'all' saves every
 * chat on the number, groups and communities included.
 */
function saveEveryChat(): boolean {
  return process.env.SAVE_CHATS === 'all';
}

/**
 * The customer's number. A hidden-number (@lid) chat does not carry it, so ask
 * the gateway; replies typed on the phone never include it.
 */
async function customerPhone(message: GatewayMessage, sessionId: string, fromStaff: boolean): Promise<string | null> {
  let source: string | null = message.chatId.split('@')[0];
  if (message.isLidSender || message.chatId.endsWith('@lid')) {
    source = (!fromStaff && message.senderPhone) || (await gatewayResolvePhone(sessionId, message.chatId));
  }
  const digits = (source ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits : null;
}

/** Null url means the file cannot be had; throws when it is worth retrying. */
async function storeMedia(
  db: SupabaseClient,
  accountId: string,
  sessionId: string,
  message: GatewayMessage
): Promise<{ url: string | null; type: string }> {
  const media = message.media!;
  const mimetype = media.mimetype.split(';')[0];
  // Files over about 768 KB are left out of the event and fetched separately.
  const bytes = media.data
    ? Buffer.from(media.data, 'base64')
    : await gatewayGetMedia(sessionId, message.chatId, message.id);
  if (!bytes || bytes.length > MEDIA_MAX_BYTES) return { url: null, type: mimetype };

  const extension = mimetype.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
  const safeId = message.id.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(-40);
  const path = buildMediaPath(accountId, `${safeId}.${extension}`, null, 'inbound');
  const upload = (contentType: string) =>
    db.storage.from('chat-media').upload(path, bytes, { contentType, upsert: true });

  let { error } = await upload(mimetype);
  // A type the bucket does not list is kept as a plain download.
  if (error && /mime type/i.test(error.message)) ({ error } = await upload('application/octet-stream'));
  if (error) throw new Error(`media upload failed: ${error.message}`);
  return { url: mediaUrlFor(path), type: mimetype };
}

const TOO_BIG = '(This file could not be copied here. Open it on the phone.)';

/** Add the file to a saved message. Safe to run again on a redelivery. */
async function attachMedia(
  db: SupabaseClient,
  accountId: string,
  sessionId: string,
  message: GatewayMessage,
  conversationId: string,
  text: string | null
) {
  const { data: row, error } = await db
    .from('messages')
    .select('id, media_url')
    .eq('conversation_id', conversationId)
    .eq('message_id', message.id)
    .maybeSingle();
  if (error) throw new Error(`message lookup failed: ${error.message}`);
  if (!row || row.media_url) return;

  const media = await storeMedia(db, accountId, sessionId, message);
  const patch = media.url
    ? { media_url: media.url, media_type: media.type }
    : { content_text: [text, TOO_BIG].filter(Boolean).join('\n'), media_type: media.type };
  // The app's own send may have saved its file while this one was fetching.
  const saved = await db.from('messages').update(patch).eq('id', row.id).is('media_url', null);
  if (saved.error) throw new Error(`media save failed: ${saved.error.message}`);
}

async function findThread(db: SupabaseClient, accountId: string, contactId: string, sessionId: string) {
  const { data, error } = await db
    .from('conversations')
    .select('id, status, wa_chat_id, first_inbound_at')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('wa_session_id', sessionId)
    .maybeSingle();
  if (error) throw new Error(`conversation lookup failed: ${error.message}`);
  return data;
}

/** A reaction, edit or delete on a message already saved. */
async function applyChange(
  db: SupabaseClient,
  number: { user_id: string; phone?: string | null },
  accountId: string,
  event: GatewayEvent
): Promise<IngestOutcome> {
  const data = event.data as Record<string, string | undefined>;
  const id = event.event === 'message.revoked' ? (data.revokedId ?? data.id) : data.messageId;
  if (!id || !data.chatId) return 'ignored-event';

  const threads = await db
    .from('conversations')
    .select('id, contact_id')
    .eq('account_id', accountId)
    .eq('wa_session_id', event.sessionId)
    .eq('wa_chat_id', data.chatId)
    .limit(1);
  if (threads.error) throw new Error(`conversation lookup failed: ${threads.error.message}`);
  const thread = threads.data?.[0];
  if (!thread) return 'ignored-chat';

  const found = await db
    .from('messages')
    .select('id, content_text')
    .eq('conversation_id', thread.id)
    .eq('message_id', id)
    .maybeSingle();
  if (found.error) throw new Error(`message lookup failed: ${found.error.message}`);
  const message = found.data;
  if (!message) return 'ignored-event';

  let error: { message: string } | null = null;
  if (event.event === 'message.edited') {
    ({ error } = await db.from('messages').update({ content_text: data.body ?? '' }).eq('id', message.id));
  } else if (event.event === 'message.revoked') {
    // The words stay on file; the customer has taken them back, so say so.
    if (!message.content_text?.startsWith(DELETED)) {
      const text = [DELETED, message.content_text].filter(Boolean).join(' ');
      ({ error } = await db.from('messages').update({ content_text: text }).eq('id', message.id));
    }
  } else {
    const sender = (data.senderId ?? '').split('@')[0].split(':')[0];
    const ours = !!number.phone && sender === number.phone.replace(/\D/g, '');
    const actor = ours ? 'agent' : 'customer';
    // One reaction per side. An empty one takes it away.
    ({ error } = await db.from('message_reactions').delete().eq('message_id', message.id).eq('actor_type', actor));
    if (!error && data.reaction) {
      ({ error } = await db.from('message_reactions').insert({
        message_id: message.id,
        conversation_id: thread.id,
        actor_type: actor,
        actor_id: ours ? number.user_id : thread.contact_id,
        emoji: data.reaction,
      }));
    }
  }
  if (error) throw new Error(`message change failed: ${error.message}`);
  return 'changed';
}

/** Delivery ticks. Those for personal chats on the same phone are not kept. */
async function applyAck(db: SupabaseClient, accountId: string, event: GatewayEvent): Promise<IngestOutcome> {
  const id = (event.data.messageId ?? event.data.id) as string | undefined;
  const status = event.data.status as string | undefined;
  if (!id || !status) return 'ignored-event';

  const chatId = /^(?:true|false)_([^_]+@[a-z.]+)_/.exec(id)?.[1];
  if (chatId) {
    const saved = await db.from('messages').select('id').eq('message_id', id).limit(1);
    if (!saved.data?.length) {
      const thread = await db
        .from('conversations')
        .select('id')
        .eq('wa_session_id', event.sessionId)
        .eq('wa_chat_id', chatId)
        .limit(1);
      if (!thread.data?.length) return 'ignored-chat';
    }
  }
  const advanced = await applyMessageStatus(db, accountId, { wamid: id, status, failure: null, statusAt: null });
  for (const row of advanced) {
    await dispatchWebhookEvent(db, accountId, 'message.status_updated', {
      whatsapp_message_id: id,
      conversation_id: row.conversation_id,
      status,
    });
  }
  return 'status';
}

// A message delivered late (the number was offline) is saved but not answered.
const BOT_MAX_AGE_MS = 10 * 60_000;

export async function ingestGatewayEvent(
  db: SupabaseClient,
  event: GatewayEvent,
  /** Runs the slower automation work after the gateway has its answer. */
  defer?: (task: () => Promise<void>) => void
): Promise<IngestOutcome> {
  const known_events = ['message.received', 'message.sent', 'message.ack', ...CHANGE_EVENTS, ...SESSION_EVENTS];
  if (!known_events.includes(event.event)) return 'ignored-event';

  const { data: number, error: numberError } = await db
    .from('team_numbers')
    .select('account_id, user_id, label, phone')
    .eq('session_id', event.sessionId)
    .maybeSingle();
  if (numberError) throw new Error(`number lookup failed: ${numberError.message}`);
  if (!number) return 'unknown-number';
  const accountId: string = number.account_id;

  if (SESSION_EVENTS.includes(event.event)) {
    const status = event.event === 'session.disconnected' ? 'disconnected' : String(event.data.status ?? '');
    if (!status) return 'ignored-event';
    // A fresh connection may be a different phone (a replaced SIM), so read it again.
    const change = status === 'ready' ? { status, phone: null } : { status };
    const { error } = await db.from('team_numbers').update(change).eq('session_id', event.sessionId);
    if (error) throw new Error(`number status save failed: ${error.message}`);
    return 'status';
  }
  if (event.event === 'message.ack') return applyAck(db, accountId, event);
  if (CHANGE_EVENTS.includes(event.event)) return applyChange(db, number, accountId, event);

  const message = event.data as unknown as GatewayMessage;
  if (!message.id || !message.chatId) return 'ignored-event';
  // Groups and communities are kept only when every chat is saved.
  const isGroup = message.chatId.endsWith('@g.us');
  const oneToOne = /@(c\.us|s\.whatsapp\.net|lid)$/.test(message.chatId);
  if (message.isStatusBroadcast || !(oneToOne || (isGroup && saveEveryChat()))) {
    return 'ignored-chat';
  }
  const kind = message.type ?? 'text';
  const contentType = CONTENT_TYPES[kind];
  // Calls, reactions, deletions and system notices are not chat messages.
  if (!contentType) return 'ignored-event';

  const fromStaff = event.event === 'message.sent' || message.fromMe === true;
  const sentAt = message.timestamp ? new Date(message.timestamp * 1000).toISOString() : new Date().toISOString();

  // A chat already on file needs no number lookup.
  const { data: known, error: knownError } = await db
    .from('conversations')
    .select('contact_id')
    .eq('account_id', accountId)
    .eq('wa_session_id', event.sessionId)
    .eq('wa_chat_id', message.chatId)
    .limit(1);
  if (knownError) throw new Error(`conversation lookup failed: ${knownError.message}`);

  let contact: { id: string; phone: string; name?: string | null } | null = null;
  if (known?.[0]) {
    const found = await db.from('contacts').select('*').eq('id', known[0].contact_id).maybeSingle();
    if (found.error) throw new Error(`contact lookup failed: ${found.error.message}`);
    contact = found.data;
  }
  let phone = (contact?.phone ?? '').replace(/\D/g, '');
  // WhatsApp hides some people's numbers (an @lid chat). With every chat saved
  // they are kept under that chat id instead, with no number.
  let hiddenId: string | null = null;
  if (!contact) {
    const resolved = isGroup ? null : await customerPhone(message, event.sessionId, fromStaff);
    if (!resolved) {
      if (!saveEveryChat() || !(isGroup || message.chatId.endsWith('@lid'))) {
        console.warn('[gateway] dropped a chat whose number WhatsApp is hiding:', event.sessionId);
        return 'hidden-number';
      }
      hiddenId = message.chatId;
      phone = '';
      const found = await db
        .from('contacts')
        .select('*')
        .eq('account_id', accountId)
        .eq('wa_user_id', hiddenId)
        .maybeSingle();
      if (found.error) throw new Error(`contact lookup failed: ${found.error.message}`);
      contact = found.data;
    } else {
      phone = resolved;
      contact = await findExistingContact(db, accountId, phone);
    }
  }

  // On a message the staff member sent, the contact block describes them.
  // (In a group that block is the person who wrote, not the chat.)
  const writer = (!fromStaff && (message.contact?.name || message.contact?.pushName)) || undefined;
  const customerName = isGroup ? undefined : writer;

  // This company's own lead system, if it has one.
  const link = await leadLinkFor(db, accountId);
  const askLeadSystem = async (): Promise<LeadSummary | null> => {
    if (!link || !phone) return null;
    const report = {
      phone,
      salesman: number.label ?? '',
      fromStaff,
      at: sentAt,
      name: customerName ?? contact?.name ?? undefined,
    };
    const hint = fromStaff ? null : websiteHint(message.body);
    const first = await reportChat(link, { ...report, website: hint ?? undefined });
    if (first.lead || hint || fromStaff) return first.lead;
    // Companies set their website greetings in their lead system.
    const edited = websiteHint(message.body, first.greetings);
    return edited ? (await reportChat(link, { ...report, website: edited })).lead : null;
  };

  let lead: LeadSummary | null | undefined;
  let contactCreated = false;
  let conversationCreated = false;
  if (!contact) {
    if (link) {
      // With every chat saved, the lead system being down must not lose the message.
      lead = await askLeadSystem().catch((err) => {
        if (!saveEveryChat()) throw err;
        return undefined;
      });
    }
    if (!lead && !saveEveryChat()) return 'not-a-known-customer';
    const name =
      lead?.name ||
      customerName ||
      (hiddenId ? await (isGroup ? gatewayGroupName : gatewayContactName)(event.sessionId, hiddenId) : '') ||
      phone ||
      (isGroup ? 'WhatsApp group' : '');
    const { data: created, error } = await db
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: number.user_id,
        phone,
        name,
        ...(hiddenId ? { wa_user_id: hiddenId } : {}),
      })
      .select('*')
      .single();
    if (error && !isUniqueViolation(error)) throw new Error(`contact create failed: ${error.message}`);
    contactCreated = !!created;
    contact =
      created ??
      (hiddenId
        ? (
            await db.from('contacts').select('*').eq('account_id', accountId).eq('wa_user_id', hiddenId).maybeSingle()
          ).data
        : await findExistingContact(db, accountId, phone));
    if (!contact) throw new Error('contact create failed');
  }

  // A chat first seen from our side has only the number: take their name when
  // they write. A name someone typed in is never replaced.
  if (customerName && !contactCreated && /^[\d\s+()-]*$/.test(contact.name ?? '')) {
    const { error } = await db.from('contacts').update({ name: customerName }).eq('id', contact.id);
    if (!error) contact.name = customerName;
  }

  let thread = await findThread(db, accountId, contact.id, event.sessionId);
  if (!thread) {
    const { data: created, error } = await db
      .from('conversations')
      .insert({
        account_id: accountId,
        user_id: number.user_id,
        contact_id: contact.id,
        assigned_agent_id: number.user_id,
        wa_session_id: event.sessionId,
        wa_chat_id: message.chatId,
      })
      .select('id, status, wa_chat_id, first_inbound_at')
      .single();
    if (error && !isUniqueViolation(error)) throw new Error(`conversation create failed: ${error.message}`);
    conversationCreated = !!created;
    thread = created ?? (await findThread(db, accountId, contact.id, event.sessionId));
    if (!thread) throw new Error('conversation create failed');
  } else if (thread.wa_chat_id !== message.chatId) {
    await db.from('conversations').update({ wa_chat_id: message.chatId }).eq('id', thread.id);
  }

  // A location's body is a map thumbnail, not words.
  const text =
    contentType === 'location'
      ? message.location
        ? [message.location.description, `${message.location.latitude}, ${message.location.longitude}`]
            .filter(Boolean)
            .join('\n')
        : '(Location. Open it on the phone.)'
      : (PLACEHOLDERS[kind] ?? (message.body || (kind === 'document' && message.media?.filename) || null));
  // In a group, say who wrote each line.
  const said = isGroup && !fromStaff && text ? `${writer ?? 'Someone'}: ${text}` : text;
  // What the customer actually typed, for the automations.
  const typed = contentType === 'location' || PLACEHOLDERS[kind] ? '' : (message.body ?? '');

  // The bot's own message coming back is not a staff reply.
  if (fromStaff && (await isBotEcho(db, thread.id, message.id, message.body ?? ''))) {
    // Normally already saved; not if the send timed out but went through.
    const echo = await db.from('messages').upsert(
      {
        conversation_id: thread.id,
        sender_type: 'bot',
        content_type: contentType,
        content_text: text,
        message_id: message.id,
        status: 'sent',
        created_at: sentAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
    );
    if (echo.error) throw new Error(`message save failed: ${echo.error.message}`);
    await applyPendingMessageStatuses(db, accountId, message.id);
    return 'bot-echo';
  }

  let quotedId: string | null = null;
  if (message.quotedMessage?.id) {
    const quoted = await db
      .from('messages')
      .select('id')
      .eq('conversation_id', thread.id)
      .eq('message_id', message.quotedMessage.id)
      .maybeSingle();
    quotedId = quoted.data?.id ?? null;
  }

  const { data: inserted, error } = await db
    .from('messages')
    .upsert(
      {
        conversation_id: thread.id,
        sender_type: fromStaff ? 'agent' : 'customer',
        sender_id: fromStaff ? number.user_id : null,
        content_type: contentType,
        content_text: said,
        media_type: message.media?.mimetype.split(';')[0] ?? null,
        message_id: message.id,
        status: fromStaff ? 'sent' : 'delivered',
        created_at: sentAt,
        reply_to_message_id: quotedId,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
    )
    .select('id');
  if (error) throw new Error(`message save failed: ${error.message}`);
  const isNew = !!inserted?.length;

  // Everything below may be run again: a failure answers 500, the gateway delivers
  // the event again, and the message row is already there.
  const finish = async (): Promise<IngestOutcome> => {
    if (message.media) await attachMedia(db, accountId, event.sessionId, message, thread.id, text);
    // A phone's "HD" photo comes as a small copy then a sharp one: keep the sharp one.
    if (fromStaff && kind === 'image' && message.media) {
      try {
        const mine = await db
          .from('messages')
          .select('id')
          .eq('conversation_id', thread.id)
          .eq('message_id', message.id)
          .maybeSingle();
        if (mine.data) await mergeHdTwin(db, thread.id, mine.data.id);
      } catch (err) {
        console.error('[gateway] photo merge failed:', err instanceof Error ? err.message : err);
      }
    }
    if (link) {
      if (lead === undefined) lead = await askLeadSystem();
      if (lead) await syncLeadTags(db, accountId, number.user_id, contact.id, lead);
    }
    return isNew ? 'saved' : 'duplicate';
  };
  // The words of a voice note, once its file is saved. Never fails the message.
  const transcribe = (): Promise<string | null> =>
    contentType === 'audio' && message.media ? transcribeVoiceNote(db, thread.id, message.id) : Promise.resolve(null);
  const later = async () => {
    if (defer) defer(async () => void (await transcribe()));
    else await transcribe();
  };

  if (!isNew) {
    if (fromStaff) await standDown(db, thread.id);
    const outcome = await finish();
    await later();
    return outcome;
  }

  const preview = said || `[${contentType}]`;
  if (fromStaff) {
    await applyPendingMessageStatuses(db, accountId, message.id);
    await standDown(db, thread.id);
    // Replied from their own phone: the thread has been read.
    await db
      .from('conversations')
      .update({ last_message_text: preview, last_message_at: sentAt, unread_count: 0, updated_at: sentAt })
      .eq('id', thread.id);
    const outcome = await finish();
    await later();
    return outcome;
  }

  if (isGroup) {
    // A busy group must not run up the unread count, buzz the phone or start a bot.
    await db
      .from('conversations')
      .update({ last_message_text: preview, last_message_at: sentAt, updated_at: sentAt })
      .eq('id', thread.id);
    return finish();
  }

  const firstInbound = await claimFirstInboundMessage(db, thread, sentAt);
  const { error: bumpError } = await db.rpc('bump_conversation_on_inbound', {
    p_conversation_id: thread.id,
    p_last_message_text: preview,
  });
  if (bumpError) console.error('[gateway] unread bump failed:', bumpError.message);
  await reopenClosedConversation(db, thread);
  // They replied, so there is nothing left to chase.
  await dropDrafts(db, thread.id);

  const threadId = thread.id;
  const contactId = contact.id;
  const customerNumber = phone;
  const bots = async () => {
    // With every chat saved, only people the lead system knows may get a bot reply.
    if (saveEveryChat() && !lead) return;
    try {
      if (await isCompanyNumber(db, accountId, customerNumber)) return;
      // A chat new to us may not be new to the salesman: their earlier replies
      // were not saved while this number was nobody's customer.
      if (conversationCreated) {
        const last = await gatewayLastSentAt(event.sessionId, message.chatId);
        if (last && Date.now() - last < botQuietMs()) return;
      }
      await runInboundBots(db, {
        accountId,
        userId: number.user_id,
        contactId,
        conversationId: threadId,
        messageId: message.id,
        text: typed,
        contactCreated,
        firstInbound,
      });
    } catch (err) {
      console.error('[gateway] automations failed:', err instanceof Error ? err.message : err);
    }
  };
  const fresh = Date.now() - Date.parse(sentAt) < BOT_MAX_AGE_MS;
  // Outside systems hear of every customer message, answered by a bot or not.
  const after = async () => {
    // A voice note's words go on the phone alert too.
    const spoken = await transcribe();
    if (fresh) {
      await alertStaff(db, accountId, number.user_id, {
        title: contact.name || customerName || customerNumber,
        body: spoken ? `🎤 ${spoken.slice(0, 140)}` : preview,
        url: `/inbox?c=${threadId}`,
        tag: threadId,
      });
    }
    if (conversationCreated) {
      await dispatchWebhookEvent(db, accountId, 'conversation.created', {
        conversation_id: threadId,
        contact_id: contactId,
      });
    }
    if (fresh) await bots();
    await dispatchWebhookEvent(db, accountId, 'message.received', {
      conversation_id: threadId,
      contact_id: contactId,
      whatsapp_message_id: message.id,
      content_type: contentType,
      text,
    });
  };
  try {
    return await finish();
  } finally {
    // Even if tags or media failed: a redelivery will not run this again.
    if (defer) defer(after);
    else await after();
  }
}
