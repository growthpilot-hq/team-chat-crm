import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { transcribeAudio, transcribeVoiceNote } from './transcribe';

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const audio = new Uint8Array([1, 2, 3]);

describe('transcribeAudio', () => {
  it('does nothing without a key', async () => {
    expect(await transcribeAudio(audio, 'audio/ogg')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the file with the key and returns the words', async () => {
    vi.stubEnv('TRANSCRIBE_API_KEY', 'sk-test');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ text: '  Boss, the Vios is ready.  ' })));
    expect(await transcribeAudio(audio, 'audio/ogg')).toBe('Boss, the Vios is ready.');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ai-gateway.vercel.sh/v4/ai/transcription-model');
    expect(init.headers.Authorization).toBe('Bearer sk-test');
    expect(init.headers['ai-model-id']).toBe('openai/gpt-4o-mini-transcribe');
    expect(JSON.parse(init.body)).toEqual({ audio: 'AQID', mediaType: 'audio/ogg' });
  });

  it('uses the model named in TRANSCRIBE_MODEL', async () => {
    vi.stubEnv('TRANSCRIBE_API_KEY', 'sk-test');
    vi.stubEnv('TRANSCRIBE_MODEL', 'google/gemini-3.5-transcribe');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ text: 'ok' })));
    await transcribeAudio(audio, 'audio/ogg');
    expect(fetchMock.mock.calls[0][1].headers['ai-model-id']).toBe('google/gemini-3.5-transcribe');
  });

  it('returns null when the service refuses, without leaking what was said', async () => {
    vi.stubEnv('TRANSCRIBE_API_KEY', 'sk-test');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValue(new Response('nope', { status: 429 }));
    expect(await transcribeAudio(audio, 'audio/ogg')).toBeNull();
    expect(log).toHaveBeenCalledWith('[transcribe] speech service answered', 429);
  });
});

/** A tiny stand-in for the database that records what was written. */
function fakeDb(row: Record<string, unknown> | null) {
  const writes: { table: string; patch: unknown; filters: unknown[] }[] = [];
  const db = {
    from(table: string) {
      const chain: Record<string, unknown> = {};
      const filters: unknown[] = [];
      chain.select = () => chain;
      chain.eq = (...args: unknown[]) => {
        filters.push(args);
        return chain;
      };
      chain.maybeSingle = async () => ({ data: row });
      chain.update = (patch: unknown) => {
        writes.push({ table, patch, filters });
        return chain;
      };
      chain.then = (resolve: (v: unknown) => void) => resolve({ error: null });
      return chain;
    },
    storage: {
      from: () => ({ download: async () => ({ data: new Blob([audio]), error: null }) }),
    },
  };
  return { db: db as never, writes };
}

describe('transcribeVoiceNote', () => {
  const voice = {
    id: 'm1',
    content_type: 'audio',
    media_url: '/api/team/media/account-abc/inbound/x.ogg',
    media_type: 'audio/ogg',
    transcript: null,
  };

  it('saves the words and swaps the chat preview', async () => {
    vi.stubEnv('TRANSCRIBE_API_KEY', 'sk-test');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ text: 'Hello boss' })));
    const { db, writes } = fakeDb(voice);
    expect(await transcribeVoiceNote(db, 'c1', 'wa1')).toBe('Hello boss');
    expect(writes[0]).toMatchObject({ table: 'messages', patch: { transcript: 'Hello boss' } });
    expect(writes[1]).toMatchObject({ table: 'conversations', patch: { last_message_text: '🎤 Hello boss' } });
    // Only a preview that still says "[audio]" is replaced.
    expect(writes[1].filters).toContainEqual(['last_message_text', '[audio]']);
  });

  it('leaves a note that already has words alone', async () => {
    vi.stubEnv('TRANSCRIBE_API_KEY', 'sk-test');
    const { db, writes } = fakeDb({ ...voice, transcript: 'Done already' });
    expect(await transcribeVoiceNote(db, 'c1', 'wa1')).toBe('Done already');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });

  it('never throws when the speech service is down', async () => {
    vi.stubEnv('TRANSCRIBE_API_KEY', 'sk-test');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const { db } = fakeDb(voice);
    expect(await transcribeVoiceNote(db, 'c1', 'wa1')).toBeNull();
  });
});
