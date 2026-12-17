// Phone alerts for a new customer message, sent to whoever holds the chat.

import type { SupabaseClient } from '@supabase/supabase-js';
import webpush from 'web-push';

export interface Alert {
  title: string;
  body: string;
  url: string;
  /** One alert per chat: the newest replaces the one before. */
  tag: string;
}

// Push services want to know who is sending: an https or mailto address.
const sender = () => process.env.VAPID_SUBJECT || process.env.NEXT_PUBLIC_SITE_URL || '';

export const alertsConfigured = () =>
  !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && /^(https:|mailto:)/.test(sender()));

/** With nobody holding the chat, the bosses are told. Never throws. */
export async function alertStaff(
  db: SupabaseClient,
  accountId: string,
  userId: string | null,
  alert: Alert
): Promise<void> {
  if (!alertsConfigured()) return;
  try {
    // Only people still on the team: someone removed must hear nothing more.
    const { data: team } = await db.from('profiles').select('user_id, account_role').eq('account_id', accountId);
    const to = (team ?? [])
      .filter((m) => (userId ? m.user_id === userId : m.account_role === 'owner' || m.account_role === 'admin'))
      .map((m) => m.user_id as string);
    if (!to.length) return;
    const { data: phones } = await db.from('team_push_subscriptions').select('endpoint, p256dh, auth').in('user_id', to);

    const payload = JSON.stringify({ ...alert, body: alert.body.slice(0, 200) });
    await Promise.all(
      (phones ?? []).map(async (phone) => {
        try {
          await webpush.sendNotification(
            { endpoint: phone.endpoint, keys: { p256dh: phone.p256dh, auth: phone.auth } },
            payload,
            {
              vapidDetails: {
                subject: sender(),
                publicKey: process.env.VAPID_PUBLIC_KEY!,
                privateKey: process.env.VAPID_PRIVATE_KEY!,
              },
              TTL: 3600,
              urgency: 'high',
              timeout: 10_000,
            }
          );
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // The phone dropped the subscription (app removed, alerts off).
          if (status === 404 || status === 410) {
            await db.from('team_push_subscriptions').delete().eq('endpoint', phone.endpoint);
          } else {
            console.error('[team] alert failed:', status ?? (err instanceof Error ? err.message : err));
          }
        }
      })
    );
  } catch (err) {
    console.error('[team] alerts failed:', err instanceof Error ? err.message : err);
  }
}
