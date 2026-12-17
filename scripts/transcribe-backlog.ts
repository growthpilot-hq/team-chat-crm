// Writes transcripts for voice notes saved before transcription was on.
//   bun scripts/transcribe-backlog.ts [how many, newest first; default 20]
import { createClient } from '@supabase/supabase-js';

import { transcribeVoiceNote, transcriptionConfigured } from '../src/lib/gateway/transcribe';

if (!transcriptionConfigured()) {
  console.error('Set TRANSCRIBE_API_KEY first.');
  process.exit(1);
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const limit = Number(process.argv[2]) || 20;

const { data: notes, error } = await db
  .from('messages')
  .select('conversation_id, message_id')
  .eq('content_type', 'audio')
  .is('transcript', null)
  .not('media_url', 'is', null)
  .not('message_id', 'is', null)
  .order('created_at', { ascending: false })
  .limit(limit);
if (error) throw new Error(error.message);

let done = 0;
for (const note of notes ?? []) {
  if (await transcribeVoiceNote(db, note.conversation_id, note.message_id!)) done++;
}
console.log(`${done} of ${notes?.length ?? 0} voice notes transcribed.`);
