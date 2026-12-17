import { gatewayChatId, gatewayReact } from '@/lib/gateway/client';
import { numberBelongsTo } from '@/lib/gateway/numbers';
import { supabaseAdmin } from '@/lib/gateway/admin';
import { helperIsUp } from '@/lib/gateway/helper-status';
import { addToOutbox } from '@/lib/gateway/outbox';
import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { sendReactionMessage } from '@/lib/whatsapp/meta-api';
import { decrypt } from '@/lib/whatsapp/encryption';
import { resolveContactSendTarget } from '@/lib/whatsapp/wa-identity';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { getT } from '@/lib/i18n/translate';
import {
  removeBusinessReaction,
  setBusinessReaction,
} from '@/lib/inbox/business-reaction';

const t = getT('Api');

/**
 * POST /api/whatsapp/react
 *
 * Body: { message_id: <internal UUID>, emoji: <single emoji or "" to remove> }
 *
 * Sends the reaction to Meta and mirrors it into `message_reactions`
 * (delete on empty emoji). Customer-side reactions are handled by the
 * webhook — this route only writes `actor_type = 'agent'` rows.
 */
export async function POST(request: Request) {
  try {
    // Reacting is a write operation (`canSendMessages`), and it pushes the
    // reaction to Meta before mirroring it locally — so, as on /send, a
    // missing role check let a read-only viewer put a visible reaction on
    // the customer's message even though RLS blocked the local mirror.
    const { supabase, accountId, userId } = await requireRole('agent');

    const limit = checkRateLimit(`react:${userId}`, RATE_LIMITS.react);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = await request.json();
    const { message_id, emoji } = body as {
      message_id?: string;
      emoji?: string;
    };

    if (!message_id || typeof emoji !== 'string') {
      return NextResponse.json(
        { error: t('react.idEmojiRequired') },
        { status: 400 },
      );
    }

    // Resolve target message + its conversation; verify ownership.
    const { data: targetMessage, error: msgError } = await supabase
      .from('messages')
      .select('id, message_id, conversation_id')
      .eq('id', message_id)
      .maybeSingle();

    if (msgError || !targetMessage) {
      return NextResponse.json({ error: t('react.messageNotFound') }, { status: 404 });
    }

    if (!targetMessage.message_id) {
      // No Meta ID yet — usually a sending/failed agent message. We can't
      // tell Meta to react to a message it never received.
      return NextResponse.json(
        { error: t('react.notSent') },
        { status: 400 },
      );
    }

    const { data: conversation, error: convError } = await supabase
      .from('conversations')
      .select('id, account_id, wa_session_id, wa_chat_id, contact:contacts(phone, wa_user_id)')
      .eq('id', targetMessage.conversation_id)
      .eq('account_id', accountId)
      .maybeSingle();

    if (convError || !conversation) {
      return NextResponse.json(
        { error: t('common.conversationNotFound') },
        { status: 404 },
      );
    }

    const contact = Array.isArray(conversation.contact)
      ? conversation.contact[0]
      : conversation.contact;
    // Phone number, or the business-scoped user ID for a contact Meta
    // never gave us a number for (issue #519).
    const sendTarget = resolveContactSendTarget(contact);
    if (!sendTarget) {
      return NextResponse.json(
        { error: t('react.contactNoPhone') },
        { status: 400 },
      );
    }

    // Threads on a staff number react through the gateway.
    const chatId = gatewayChatId(conversation.wa_chat_id, contact?.phone);
    if (conversation.wa_session_id && chatId) {
      if (!(await numberBelongsTo(supabase, conversation.wa_session_id, conversation.account_id))) {
        return NextResponse.json({ error: 'This chat is not on one of your company numbers' }, { status: 403 });
      }
      try {
        if (process.env.GATEWAY_URL) {
          await gatewayReact({
            sessionId: conversation.wa_session_id,
            chatId,
            messageId: targetMessage.message_id,
            emoji,
          });
        } else {
          // The online site: the office Mac sends it.
          if (!(await helperIsUp())) throw new Error('the office computer is not answering');
          await addToOutbox(supabaseAdmin(), {
            message_id: targetMessage.id,
            session_id: conversation.wa_session_id,
            chat_id: chatId,
            emoji,
            quoted_id: null,
            filename: null,
          });
        }
      } catch (err) {
        console.error('[whatsapp/react] gateway reaction failed:', err);
        return NextResponse.json({ error: 'WhatsApp could not send the reaction' }, { status: 502 });
      }
    } else {
      // WhatsApp config + access token. Account-scoped post-multi-user.
      const { data: config, error: configError } = await supabase
        .from('whatsapp_config')
        .select('phone_number_id, access_token')
        .eq('account_id', accountId)
        .single();

      if (configError || !config) {
        return NextResponse.json(
          { error: t('common.whatsappNotConfiguredDot') },
          { status: 400 },
        );
      }

      const accessToken = decrypt(config.access_token);

      try {
        await sendReactionMessage({
          phoneNumberId: config.phone_number_id,
          accessToken,
          to: sendTarget.target,
          targetMessageId: targetMessage.message_id,
          emoji,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : t('react.unknownMetaError');
        console.error('[whatsapp/react] Meta send failed:', message);
        return NextResponse.json(
          { error: t('react.metaError', { message }) },
          { status: 502 },
        );
      }
    }

    // Mirror into DB. Empty emoji = removal.
    if (emoji === '') {
      const delError = await removeBusinessReaction(supabase, targetMessage.id);

      if (delError) {
        console.error('[whatsapp/react] DB delete failed:', delError.message);
        return NextResponse.json(
          { error: t('react.dbDeleteFailed') },
          { status: 500 },
        );
      }
    } else {
      const upsertError = await setBusinessReaction(
        supabase,
        {
          messageId: targetMessage.id,
          conversationId: targetMessage.conversation_id,
        },
        userId,
        emoji,
      );

      if (upsertError) {
        console.error('[whatsapp/react] DB upsert failed:', upsertError.message);
        return NextResponse.json(
          { error: t('react.dbUpsertFailed') },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    // requireRole throws Unauthorized/Forbidden; toErrorResponse maps
    // those to 401/403 and collapses anything else to a generic 500.
    console.error('Error in WhatsApp react POST:', error);
    return toErrorResponse(error);
  }
}
