import type { SupabaseClient } from '@supabase/supabase-js';

import { mediaUrlFor } from './media-url';

/**
 * A short-lived link to a chat file, only if `userDb` (the caller's own
 * client, so row rules apply) either uploaded it or can see a message that
 * carries it. Null otherwise.
 */
export async function signReadableMedia(
  userDb: SupabaseClient,
  adminDb: () => SupabaseClient,
  path: string,
  seconds: number
): Promise<string | null> {
  const own = await userDb.storage.from('chat-media').createSignedUrl(path, seconds);
  if (own.data?.signedUrl) return own.data.signedUrl;

  const { data: seen, error } = await userDb
    .from('messages')
    .select('id')
    .eq('media_url', mediaUrlFor(path))
    .limit(1);
  if (error) throw new Error(`media permission check failed: ${error.message}`);
  if (!seen?.length) return null;

  const signed = await adminDb().storage.from('chat-media').createSignedUrl(path, seconds);
  if (signed.error) throw new Error(`media link failed: ${signed.error.message}`);
  return signed.data.signedUrl;
}
