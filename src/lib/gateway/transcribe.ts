// Turn a voice note into text, so staff can read it at a glance.
//
// The audio goes to a speech model through Vercel AI Gateway, with a gateway key
// set as TRANSCRIBE_API_KEY. The model can be swapped with
// TRANSCRIBE_MODEL. Without a key nothing happens and nothing fails.

import type { SupabaseClient } from '@supabase/supabase-js';

import { mediaPathFrom } from './media-url';

const ENDPOINT = 'https://ai-gateway.vercel.sh/v4/ai/transcription-model';
const DEFAULT_MODEL = 'openai/gpt-4o-mini-transcribe';
const MAX_BYTES = 20 * 1024 * 1024; // the service takes 25 MB
export const transcriptionConfigured = () => !!process.env.TRANSCRIBE_API_KEY;

/** The words in an audio file, or null when there are none or the service said no. */
export async function transcribeAudio(bytes: Uint8Array, mimetype: string): Promise<string | null> {
  const key = process.env.TRANSCRIBE_API_KEY;
  if (!key || !bytes.length || bytes.length > MAX_BYTES) return null;

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'ai-gateway-protocol-version': '0.0.1',
      'ai-transcription-model-specification-version': '4',
      'ai-model-id': process.env.TRANSCRIBE_MODEL || DEFAULT_MODEL,
      'Content-Type': 'application/json',
    },
    // The gateway takes the audio as base64 in JSON, not as an upload.
    body: JSON.stringify({ audio: Buffer.from(bytes).toString('base64'), mediaType: mimetype }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    // Status only: what was said is private and not worth logging.
    console.error('[transcribe] speech service answered', res.status);
    return null;
  }
  const { text } = (await res.json().catch(() => ({}))) as { text?: string };
  return text?.trim() || null;
}

/**
 * Writes the transcript on a saved voice note, and on the chat list preview
 * if this was the latest message. Safe to run again; never throws, because a
 * voice note without words is still a voice note.
 */
export async function transcribeVoiceNote(
  db: SupabaseClient,
  conversationId: string,
  whatsappMessageId: string
): Promise<string | null> {
  if (!transcriptionConfigured()) return null;
  try {
    const { data: row } = await db
      .from('messages')
      .select('id, content_type, media_url, media_type, transcript')
      .eq('conversation_id', conversationId)
      .eq('message_id', whatsappMessageId)
      .maybeSingle();
    if (!row || row.content_type !== 'audio' || !row.media_url) return null;
    if (row.transcript) return row.transcript;

    const path = mediaPathFrom(row.media_url);
    if (!path) return null;
    const file = await db.storage.from('chat-media').download(path);
    if (file.error || !file.data) return null;

    const mimetype = row.media_type || 'audio/ogg';
    const text = await transcribeAudio(new Uint8Array(await file.data.arrayBuffer()), mimetype);
    if (!text) return null;

    const saved = await db.from('messages').update({ transcript: text }).eq('id', row.id);
    if (saved.error) throw new Error(saved.error.message);
    // The chat list says "[audio]" until there are words to show instead.
    await db
      .from('conversations')
      .update({ last_message_text: `🎤 ${text.slice(0, 120)}` })
      .eq('id', conversationId)
      .eq('last_message_text', '[audio]');
    return text;
  } catch (err) {
    console.error('[transcribe] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
