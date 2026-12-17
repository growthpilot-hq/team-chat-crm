import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeDb } from '@/lib/gateway/fake-db.test-helper';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/gateway/admin', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s.replace('sealed:', '') }));

import { GET } from './route';

describe('refreshing lead tags', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('sends a company only its own phones, and nobody else’s anywhere', async () => {
    vi.stubEnv('CRON_SECRET', 'cron');
    const sent: { url: string; auth: string; phones: string[] }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: { body: string; headers: Record<string, string> }) => {
      sent.push({ url, auth: init.headers.Authorization, phones: JSON.parse(init.body).phones });
      return new Response(JSON.stringify({ leads: {} }));
    });
    const { db } = fakeDb({
      lead_links: [{ account_id: 'acme', url: 'https://leads.acme.test', token: 'sealed:acme-token' }],
      contacts: [
        { id: 'c1', account_id: 'acme', user_id: 'aiman', phone: '+60 11-111 1111' },
        { id: 'c2', account_id: 'globex', user_id: 'mei', phone: '+60 22-222 2222' },
      ],
    });
    // fakeDb has no paging: one page holds everything.
    const from = db.from.bind(db);
    db.from = ((name: string) => {
      const query = from(name) as unknown as Record<string, unknown>;
      query.range = () => query;
      return query;
    }) as unknown as typeof db.from;
    h.db = db;

    const res = await GET(new Request('https://chat.example', { headers: { authorization: 'Bearer cron' } }));
    expect(await res.json()).toEqual({ ok: true, updated: 0, failed: 0 });
    expect(sent).toEqual([
      { url: 'https://leads.acme.test/api/public/chat-link', auth: 'Bearer acme-token', phones: ['60111111111'] },
    ]);
  });
});
