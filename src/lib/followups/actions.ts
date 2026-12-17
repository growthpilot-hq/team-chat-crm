// What a salesman does with a follow-up: send it, skip this one, or stop.

import type { SupabaseClient } from '@supabase/supabase-js';

import { SendMessageError, sendMessageToConversation } from '@/lib/whatsapp/send-message';

export type FollowupAction = 'send' | 'skip' | 'stop';

export type ActionResult = { ok: true } | { ok: false; status: number; reason: string };

const refuse = (status: number, reason: string): ActionResult => ({ ok: false, status, reason });

/**
 * `mine` is the caller's own database client, so they can only act on a
 * follow-up of a chat they can see. `admin` records what happened.
 */
export async function actOnFollowup(
  mine: SupabaseClient,
  admin: SupabaseClient,
  who: { accountId: string; userId: string },
  id: string,
  action: FollowupAction,
  text: string
): Promise<ActionResult> {
  const seen = await mine
    .from('team_followups')
    .select('id, conversation_id, quiet_since')
    .eq('id', id)
    .eq('account_id', who.accountId)
    .maybeSingle();
  if (seen.error) throw new Error(`follow-up lookup failed: ${seen.error.message}`);
  if (!seen.data) return refuse(404, 'not_found');
  if (action === 'send' && !text.trim()) return refuse(400, 'empty');

  const stamp = () => new Date().toISOString();
  const claim = await admin
    .from('team_followups')
    .update({
      status: action === 'send' ? 'sending' : action === 'skip' ? 'skipped' : 'stopped',
      resolved_by: who.userId,
      updated_at: stamp(),
    })
    .eq('id', id)
    .eq('status', 'due')
    .select('id');
  if (claim.error) throw new Error(`follow-up claim failed: ${claim.error.message}`);
  if (!claim.data?.length) return refuse(409, 'gone');
  if (action !== 'send') return { ok: true };

  const finish = async (patch: Record<string, unknown>) => {
    const { error } = await admin
      .from('team_followups')
      .update({ ...patch, updated_at: stamp() })
      .eq('id', id);
    if (error) console.error('[followups] could not record the result:', error.message);
  };

  const replied = await mine
    .from('messages')
    .select('id')
    .eq('conversation_id', seen.data.conversation_id)
    .eq('sender_type', 'customer')
    .gt('created_at', seen.data.quiet_since)
    .limit(1);
  if (replied.error) {
    await finish({ status: 'due' });
    throw new Error(`reply check failed: ${replied.error.message}`);
  }
  if (replied.data?.length) {
    await finish({ status: 'cancelled' });
    return refuse(409, 'replied');
  }

  try {
    await sendMessageToConversation(mine, who.accountId, {
      conversationId: seen.data.conversation_id,
      messageType: 'text',
      contentText: text.trim(),
      senderId: who.userId,
    });
  } catch (err) {
    // A refusal is safe to retry. Anything else may already have reached the customer.
    const unsure = !(err instanceof SendMessageError) || err.status >= 500;
    await finish({ status: 'due', draft: text.trim(), note: unsure ? 'maybe_sent' : 'send_failed' });
    if (err instanceof SendMessageError) return refuse(err.status, err.message);
    throw err;
  }
  await finish({ status: 'sent', draft: text.trim(), note: null });
  return { ok: true };
}
