import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ingestGatewayEvent, type GatewayEvent } from './ingest';
import { sendViaGateway } from './send';
import { gatewayChatId } from './client';
import { leadTagNames, websiteHint, type LeadSummary } from './lead-link';
import { fakeDb, type Row } from './fake-db.test-helper';

// The automations are covered in bot.test.ts.
vi.mock('./bot-inbound', () => ({ runInboundBots: vi.fn() }));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }));

const numbers = () => [{ session_id: 's-aiman', account_id: 'acme', user_id: 'aiman' }];
const customer = () => ({
  id: 'c1',
  account_id: 'acme',
  user_id: 'aiman',
  phone: '60123456789',
  phone_normalized: '60123456789',
  name: 'Farah',
});

const received = (data: Row = {}, event = 'message.received'): GatewayEvent => ({
  event,
  sessionId: 's-aiman',
  data: { id: 'wa-1', chatId: '60123456789@c.us', body: 'Still available?', type: 'text', timestamp: 1_800_000_000, ...data },
});

describe('ingestGatewayEvent', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('files a known customer into a thread on that staff number and bumps unread once', async () => {
    const { db, tables, rpc } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });

    expect(await ingestGatewayEvent(db, received())).toBe('saved');
    expect(await ingestGatewayEvent(db, received())).toBe('duplicate');

    expect(tables.conversations).toHaveLength(1);
    expect(tables.conversations[0]).toMatchObject({ wa_session_id: 's-aiman', assigned_agent_id: 'aiman', contact_id: 'c1' });
    expect(tables.messages).toHaveLength(1);
    expect(tables.messages[0]).toMatchObject({ sender_type: 'customer', content_text: 'Still available?' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('drops a stranger by default, so private chats are never stored', async () => {
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    expect(await ingestGatewayEvent(db, received())).toBe('not-a-known-customer');
    expect(tables.contacts).toEqual([]);
    expect(tables.messages).toBeUndefined();
  });

  it('creates the contact when told to save every chat', async () => {
    vi.stubEnv('SAVE_CHATS', 'all');
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    expect(await ingestGatewayEvent(db, received({ contact: { pushName: 'Mr Tan' } }))).toBe('saved');
    expect(tables.contacts[0]).toMatchObject({ phone: '60123456789', name: 'Mr Tan', user_id: 'aiman' });
  });

  it('shows a reply typed on the phone as the staff member, with no unread', async () => {
    const { db, tables, rpc } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    await ingestGatewayEvent(db, received({ id: 'wa-2', fromMe: true }, 'message.sent'));
    expect(tables.messages[0]).toMatchObject({ sender_type: 'agent', sender_id: 'aiman', status: 'sent' });
    expect(tables.conversations[0].unread_count).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('takes the customer’s name when they reply to a chat we started', async () => {
    vi.stubEnv('SAVE_CHATS', 'all');
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    await ingestGatewayEvent(db, received({ fromMe: true, contact: { pushName: 'Aiman' } }, 'message.sent'));
    expect(tables.contacts[0].name).toBe('60123456789');
    await ingestGatewayEvent(db, received({ id: 'wa-2', contact: { pushName: 'Mr Tan' } }));
    expect(tables.contacts[0].name).toBe('Mr Tan');
  });

  it('never replaces a name already on the contact', async () => {
    const { db, tables } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    await ingestGatewayEvent(db, received({ contact: { pushName: 'xX racer Xx' } }));
    expect(tables.contacts[0].name).toBe('Farah');
  });

  it('uses the real phone number behind a privacy (@lid) chat', async () => {
    const { db, tables } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    const event = received({ chatId: '999888777@lid', isLidSender: true, senderPhone: '60123456789' });
    expect(await ingestGatewayEvent(db, event)).toBe('saved');
    expect(tables.conversations[0]).toMatchObject({ contact_id: 'c1', wa_chat_id: '999888777@lid' });
  });

  it.each([
    [{ isGroup: true, chatId: '12036@g.us' }, 'ignored-chat'],
    [{ isStatusBroadcast: true, chatId: 'status@broadcast' }, 'ignored-chat'],
    [{ type: 'revoked' }, 'ignored-event'],
  ])('ignores %o', async (data, outcome) => {
    const { db } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    expect(await ingestGatewayEvent(db, received(data))).toBe(outcome);
  });

  it('ignores a number nobody has been given', async () => {
    const { db } = fakeDb({ contacts: [customer()] });
    expect(await ingestGatewayEvent(db, received())).toBe('unknown-number');
  });
});

describe('sendViaGateway', () => {
  const thread = { id: 't1', account_id: 'acme', wa_session_id: 's-aiman', wa_chat_id: null, contact: { phone: '+60 12-345 6789' } };
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv('GATEWAY_URL', 'http://127.0.0.1:2785');
    vi.stubEnv('GATEWAY_API_KEY', 'test-key');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ messageId: 'wa-9', timestamp: 1 }), { status: 201 }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('sends from the thread’s own number and saves the message', async () => {
    const { db, tables } = fakeDb({ team_numbers: numbers(), conversations: [{ id: 't1' }] });
    const result = await sendViaGateway(db, thread, { conversationId: 't1', messageType: 'text', contentText: 'Yes', senderId: 'aiman' });

    expect(result.whatsappMessageId).toBe('wa-9');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:2785/api/sessions/s-aiman/messages/send-text');
    expect(JSON.parse(init.body)).toEqual({ chatId: '60123456789@c.us', text: 'Yes' });
    expect(tables.messages[0]).toMatchObject({ sender_type: 'agent', sender_id: 'aiman', message_id: 'wa-9' });
  });

  it('keeps one row when the webhook echo saved it first', async () => {
    const { db, tables } = fakeDb({ team_numbers: numbers(), messages: [{ id: 'm1', conversation_id: 't1', message_id: 'wa-9', sender_type: 'agent' }] });
    await sendViaGateway(db, thread, { conversationId: 't1', messageType: 'text', contentText: 'Yes', senderId: 'aiman' });
    expect(tables.messages).toHaveLength(1);
  });

  it('refuses templates', async () => {
    const { db } = fakeDb({});
    await expect(sendViaGateway(db, thread, { conversationId: 't1', messageType: 'template', templateName: 'x' })).rejects.toThrow(
      /not available/
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports why WhatsApp refused, and saves nothing', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message: 'Session is not ready' }), { status: 409 }));
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    await expect(sendViaGateway(db, thread, { conversationId: 't1', messageType: 'text', contentText: 'Yes' })).rejects.toThrow(
      /Session is not ready/
    );
    expect(tables.messages).toBeUndefined();
  });

  it.each([
    [
      'the office computer cannot be reached',
      () => fetchMock.mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })),
      /^Not sent\./,
    ],
    [
      'the answer never comes',
      () => fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError')),
      /may still have been sent/,
    ],
  ])('says whether the message could have gone when %s', async (_case, arrange, message) => {
    arrange();
    const { db } = fakeDb({ team_numbers: numbers() });
    await expect(sendViaGateway(db, thread, { conversationId: 't1', messageType: 'text', contentText: 'Yes' })).rejects.toThrow(
      message
    );
  });

  it('refuses a number that is not this company’s', async () => {
    const { db } = fakeDb({ team_numbers: numbers() });
    await expect(
      sendViaGateway(db, { ...thread, account_id: 'outsider' }, { conversationId: 't1', messageType: 'text', contentText: 'Hi' })
    ).rejects.toThrow(/not on one of your company numbers/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('hands the gateway a short-lived link for a private file', async () => {
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    const mediaUrl = '/api/team/media/account-acme/1-car.jpg';
    await sendViaGateway(db, thread, { conversationId: 't1', messageType: 'image', mediaUrl });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).url).toBe('https://signed/account-acme/1-car.jpg');
    expect(tables.messages[0].media_url).toBe(mediaUrl);
  });

  it('will not send another company’s file', async () => {
    const { db } = fakeDb({ team_numbers: numbers() });
    await expect(
      sendViaGateway(db, thread, { conversationId: 't1', messageType: 'image', mediaUrl: '/api/team/media/account-other/ic.jpg' })
    ).rejects.toThrow(/not available/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prefers the chat id WhatsApp used over the phone number', () => {
    expect(gatewayChatId('999@lid', '60123456789')).toBe('999@lid');
    expect(gatewayChatId(null, '')).toBeNull();
  });
});

const lead: LeadSummary = {
  leadId: 'WEB-1',
  name: 'Farah',
  plate: 'ABC1234',
  status: 'Contacted',
  salesman: 'Aiman',
  from: 'Website car page',
  wants: 'Buying',
};

describe('files and hidden numbers', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubEnv('GATEWAY_URL', 'http://gw');
    vi.stubEnv('GATEWAY_API_KEY', 'k');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const photo = { type: 'image', body: '', media: { mimetype: 'image/jpeg', omitted: true, sizeBytes: 2_000_000 } };

  it('fetches a photo too big to arrive inside the event', async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array(2000)));
    const { db, tables, files } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    expect(await ingestGatewayEvent(db, received(photo))).toBe('saved');
    expect(fetchMock.mock.calls[0][0]).toBe('http://gw/api/sessions/s-aiman/messages/60123456789%40c.us/wa-1/media');
    expect(files[0]).toMatchObject({ bytes: 2000, contentType: 'image/jpeg' });
    expect(tables.messages[0].media_url).toMatch(/^\/api\/team\/media\/account-acme\/inbound\//);
  });

  it('keeps the message when the file fetch fails, and fills it in on redelivery', async () => {
    fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }));
    const { db, tables, rpc } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    await expect(ingestGatewayEvent(db, received(photo))).rejects.toThrow(/503/);
    expect(tables.messages).toHaveLength(1);

    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(10)));
    expect(await ingestGatewayEvent(db, received(photo))).toBe('duplicate');
    expect(tables.messages[0].media_url).toBeTruthy();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('says so when the gateway never kept the file', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 404 }));
    const { db, tables } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    await ingestGatewayEvent(db, received(photo));
    expect(tables.messages[0].content_text).toMatch(/Open it on the phone/);
  });

  it('keeps an unlisted file type as a download', async () => {
    const { db, files } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    await ingestGatewayEvent(db, received({ type: 'document', media: { mimetype: 'application/zip', data: 'aGVsbG8=' } }));
    expect(files[0].contentType).toBe('application/octet-stream');
  });

  it('drops a chat whose number is hidden unless every chat is saved', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ phone: null })));
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    expect(await ingestGatewayEvent(db, received({ chatId: '999@lid' }))).toBe('hidden-number');
    expect(tables.messages).toBeUndefined();
  });

  it('saves a chat whose number is hidden under its chat id when every chat is saved', async () => {
    vi.stubEnv('SAVE_CHATS', 'all');
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/phone')
        ? new Response(JSON.stringify({ phone: null }))
        : new Response(JSON.stringify({ pushName: 'Auston Lim' }))
    );
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    expect(await ingestGatewayEvent(db, received({ chatId: '999@lid', body: 'hi' }))).toBe('saved');
    expect(tables.contacts[0]).toMatchObject({ phone: '', name: 'Auston Lim', wa_user_id: '999@lid' });
    expect(tables.conversations[0]).toMatchObject({ wa_chat_id: '999@lid' });
    // The next one is recognised by its chat, with no new contact.
    await ingestGatewayEvent(db, received({ id: 'wa-9', chatId: '999@lid', body: 'again' }));
    expect(tables.contacts).toHaveLength(1);
    expect(tables.messages).toHaveLength(2);
  });

  it('ignores a group unless every chat is saved', async () => {
    const { db, tables } = fakeDb({ team_numbers: numbers() });
    expect(await ingestGatewayEvent(db, received({ chatId: '123@g.us', isGroup: true }))).toBe('ignored-chat');
    expect(tables.messages).toBeUndefined();
  });

  it('saves a group under its name, says who wrote, and keeps it out of unread and bots', async () => {
    vi.stubEnv('SAVE_CHATS', 'all');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ name: 'Claude Malaysia' })));
    const { db, tables, rpc } = fakeDb({ team_numbers: numbers() });
    const group = { chatId: '123@g.us', isGroup: true, body: 'Anyone free?', contact: { pushName: 'Bryan' } };
    expect(await ingestGatewayEvent(db, received(group))).toBe('saved');

    expect(fetchMock.mock.calls[0][0]).toBe('http://gw/api/sessions/s-aiman/groups/123%40g.us');
    expect(tables.contacts[0]).toMatchObject({ phone: '', name: 'Claude Malaysia', wa_user_id: '123@g.us' });
    expect(tables.conversations[0]).toMatchObject({ wa_chat_id: '123@g.us', last_message_text: 'Bryan: Anyone free?' });
    expect(tables.messages[0]).toMatchObject({ sender_type: 'customer', content_text: 'Bryan: Anyone free?' });
    expect(rpc).not.toHaveBeenCalled();

    // Our own line from the phone has no name in front, and the name is not changed.
    await ingestGatewayEvent(db, received({ ...group, id: 'wa-2', body: 'Yes', fromMe: true, contact: { pushName: 'Aiman' } }, 'message.sent'));
    expect(tables.messages[1]).toMatchObject({ sender_type: 'agent', content_text: 'Yes' });
    expect(tables.contacts).toHaveLength(1);
    expect(tables.contacts[0].name).toBe('Claude Malaysia');
  });

  it('asks the gateway for the number behind a reply typed on the phone', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ phone: '60123456789' })));
    const { db, tables } = fakeDb({ team_numbers: numbers(), contacts: [customer()] });
    const event = received({ chatId: '999@lid', fromMe: true }, 'message.sent');
    expect(await ingestGatewayEvent(db, event)).toBe('saved');
    expect(fetchMock.mock.calls[0][0]).toBe('http://gw/api/sessions/s-aiman/contacts/999%40lid/phone');
    // The next one is recognised by its chat, with no lookup.
    await ingestGatewayEvent(db, received({ id: 'wa-3', chatId: '999@lid', fromMe: true }, 'message.sent'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tables.messages).toHaveLength(2);
  });
});

describe('lead link', () => {
  const calls: Record<string, unknown>[] = [];
  const answer = vi.fn();
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return answer(body);
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const labelled = () => [{ ...numbers()[0], label: 'Aiman' }];
  const linked = () => ({
    team_numbers: labelled(),
    lead_links: [{ account_id: 'acme', url: 'http://os', token: 't' }],
  });

  it('saves and tags a customer the lead system knows', async () => {
    answer.mockImplementation(() => reply({ lead, greetings: [] }));
    const { db, tables } = fakeDb(linked());
    expect(await ingestGatewayEvent(db, received())).toBe('saved');
    expect(tables.contacts[0]).toMatchObject({ name: 'Farah' });
    expect(tables.tags.map((t) => t.name)).toEqual(leadTagNames(lead));
    expect(tables.contact_tags).toHaveLength(5);
    expect(calls[0]).toMatchObject({ action: 'message', phone: '60123456789', salesman: 'Aiman', fromStaff: false });
  });

  it('stores nothing for a private chat, and never sends its words', async () => {
    answer.mockImplementation(() => reply({ lead: null, greetings: [] }));
    const { db, tables } = fakeDb(linked());
    expect(await ingestGatewayEvent(db, received({ body: 'Dinner at 8?' }))).toBe('not-a-known-customer');
    expect(tables.contacts).toEqual([]);
    expect(JSON.stringify(calls)).not.toContain('Dinner');
  });

  it('sends nothing anywhere for a company without a lead system', async () => {
    const theirs = [{ account_id: 'globex', url: 'http://os', token: 't' }];
    const { db } = fakeDb({ team_numbers: labelled(), lead_links: theirs });
    await ingestGatewayEvent(db, received());
    expect(calls).toEqual([]);
  });

  it('turns a website car message into a lead request', async () => {
    answer.mockImplementation((body) => reply({ lead: body.website ? lead : null, greetings: [] }));
    const { db } = fakeDb(linked());
    const body = 'Hi, interested\n\nHonda City V (C-0042). Page: /cars/c-0042-honda-city';
    expect(await ingestGatewayEvent(db, received({ body }))).toBe('saved');
    expect(calls[0].website).toEqual({ where: 'car_page', wants: 'buy', stockNo: 'C-0042' });
  });

  it('recognises a greeting the boss reworded', async () => {
    answer.mockImplementation((body) => reply({ lead: body.website ? lead : null, greetings: ['Hello boss, nak tengok kereta'] }));
    const { db } = fakeDb(linked());
    expect(await ingestGatewayEvent(db, received({ body: 'Hello boss, nak tengok kereta' }))).toBe('saved');
    expect(calls).toHaveLength(2);
  });

  it('answers with an error while the lead system is down, so the message is sent again', async () => {
    answer.mockImplementation(() => reply({}, 503));
    const { db } = fakeDb(linked());
    await expect(ingestGatewayEvent(db, received())).rejects.toThrow(/503/);
  });
});

describe('websiteHint', () => {
  const greetings = ["Hi, I'm interested in a car", "Hi, I'd like to sell my car.", 'Hello Acme,'];
  it.each([
    ["Hi, I'm interested in a car and would like to chat.", { where: 'general', wants: 'buy' }],
    ["Hi, I'd like to sell my car.", { where: 'general', wants: 'sell' }],
    ['Hello Acme, I submitted a consign enquiry on the website. Reference: WEB-1A2B3C4D.', { where: 'form', wants: 'sell', reference: 'WEB-1A2B3C4D' }],
    ['Hello Acme, I want to know more about Honda City 1.5 V (C-0042).', { where: 'car_page', wants: 'buy', stockNo: 'C-0042' }],
    ['Dinner at 8?', null],
  ])('%s', (text, expected) => {
    expect(websiteHint(text, greetings)).toEqual(expected);
  });
});
