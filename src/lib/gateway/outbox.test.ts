import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { drainOutbox } from './outbox';
import { sendViaGateway } from './send';
import { fakeDb, type Row } from './fake-db.test-helper';

let officeMacUp = true;
vi.mock('./helper-status', () => ({ helperIsUp: async () => officeMacUp }));
let admin: ReturnType<typeof fakeDb>['db'];
vi.mock('./admin', () => ({ supabaseAdmin: () => admin }));

const thread = { id: 't1', account_id: 'acme', wa_session_id: 's-aiman', wa_chat_id: null, contact: { phone: '+60 12-345 6789' } };
const numbers = () => [{ session_id: 's-aiman', account_id: 'acme', user_id: 'aiman' }];
const hello = { conversationId: 't1', messageType: 'text', contentText: 'Hi', senderId: 'aiman' } as const;

const fetchMock = vi.fn();
const answers = (body: Row, status = 201) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

const setup = (tables: Record<string, Row[]> = {}) => {
  const fake = fakeDb({ team_numbers: numbers(), conversations: [{ id: 't1', account_id: 'acme' }], ...tables });
  admin = fake.db;
  return fake;
};

beforeEach(() => {
  officeMacUp = true;
  vi.stubEnv('GATEWAY_API_KEY', 'test-key');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  answers({ messageId: 'wa-9' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The website has no gateway address; the office Mac does. */
const onWebsite = () => vi.stubEnv('GATEWAY_URL', '');
const onOfficeMac = () => vi.stubEnv('GATEWAY_URL', 'http://127.0.0.1:2785');

describe('sending from the website', () => {
  it('leaves the message for the office Mac, which sends it once and ticks it', async () => {
    const { db, tables } = setup();
    onWebsite();
    const result = await sendViaGateway(db, thread, hello);

    expect(result.queued).toBe(true);
    expect(tables.messages[0]).toMatchObject({ status: 'sending', content_text: 'Hi', sender_id: 'aiman' });
    expect(tables.team_outbox).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();

    onOfficeMac();
    expect(await drainOutbox(db)).toBe(1);
    expect(await drainOutbox(db)).toBe(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:2785/api/sessions/s-aiman/messages/send-text');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ chatId: '60123456789@c.us', text: 'Hi' });
    expect(tables.messages[0]).toMatchObject({ status: 'sent', message_id: 'wa-9' });
    expect(tables.team_outbox).toEqual([]);
  });

  it('says it was not sent, and keeps nothing, when the office Mac is off', async () => {
    const { db, tables } = setup();
    onWebsite();
    officeMacUp = false;
    await expect(sendViaGateway(db, thread, hello)).rejects.toThrow(/^Not sent\./);
    expect(tables.messages ?? []).toEqual([]);
    expect(tables.team_outbox ?? []).toEqual([]);
  });

  it('never sends a message that has waited too long', async () => {
    const { db, tables } = setup({
      messages: [{ id: 'm1', conversation_id: 't1', content_type: 'text', content_text: 'Old', status: 'sending' }],
      team_outbox: [{ id: 'o1', message_id: 'm1', claimed_at: null, emoji: null, created_at: new Date(Date.now() - 5 * 60_000).toISOString() }],
    });
    onOfficeMac();
    expect(await drainOutbox(db)).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tables.messages[0].status).toBe('sending');
  });

  it.each([
    ['WhatsApp refuses', () => answers({ message: 'Session is not ready' }, 409), /could not send: Session is not ready/],
    [
      'the gateway is stopped',
      () => fetchMock.mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })),
      /^Not sent\./,
    ],
    ['no answer comes', () => fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError')), /may still have been sent/],
  ])('marks it failed with the reason when %s, and does not retry', async (_case, arrange, reason) => {
    const { db, tables } = setup();
    onWebsite();
    await sendViaGateway(db, thread, hello);
    onOfficeMac();
    arrange();
    await drainOutbox(db);
    await drainOutbox(db);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tables.messages[0].status).toBe('failed');
    expect(tables.messages[0].error_title).toMatch(reason);
  });

  it('keeps one copy when the gateway’s own “sent” event was saved first', async () => {
    const { db, tables } = setup();
    onWebsite();
    await sendViaGateway(db, thread, hello);
    tables.messages.push({ id: 'echo', conversation_id: 't1', message_id: 'wa-9', sender_type: 'agent', status: 'delivered' });
    onOfficeMac();
    await drainOutbox(db);

    expect(tables.messages).toHaveLength(1);
    expect(tables.messages[0]).toMatchObject({ message_id: 'wa-9', status: 'delivered', sender_id: 'aiman' });
  });

  it('sends a private file with a fresh short-lived link', async () => {
    const { db } = setup();
    onWebsite();
    await sendViaGateway(db, thread, { conversationId: 't1', messageType: 'image', mediaUrl: '/api/team/media/account-acme/1-car.jpg' });
    onOfficeMac();
    await drainOutbox(db);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).url).toBe('https://signed/account-acme/1-car.jpg');
  });
});
