// A customer message on a staff number, through the real automation, flow and
// AI code, out to a stand-in gateway.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ db: null as unknown, ai: null as null | Record<string, unknown> }));

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => state.db }));
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: vi.fn() }));
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: async () => state.ai }));
vi.mock('@/lib/ai/knowledge', () => ({ retrieveKnowledge: async () => [] }));
vi.mock('@/lib/ai/usage', () => ({ logAiUsage: async () => {} }));
vi.mock('@/lib/ai/generate', () => ({
  generateReply: async () => ({ text: 'Yes, it is still available.', handoff: false, usage: null }),
}));

import { ingestGatewayEvent, type GatewayEvent } from './ingest';
import { BOT_LIMITS, matchMenuReply, menuText, sendBotViaGateway } from './bot-send';
import { fakeDb, type Row } from './fake-db.test-helper';

let sent: { path: string; body: Record<string, string> }[] = [];
let nextWa = 0;
let nextIn = 0;
let gatewayDown = false;

function setup(tables: Record<string, Row[]> = {}) {
  const fake = fakeDb({
    team_numbers: [{ session_id: 's-aiman', account_id: 'acme', user_id: 'aiman' }],
    contacts: [{ id: 'c1', account_id: 'acme', user_id: 'aiman', phone: '60123456789', phone_normalized: '60123456789', name: 'Farah' }],
    ...tables,
  });
  state.db = fake.db;
  return fake;
}

const message = (body: string, over: Row = {}, event = 'message.received'): GatewayEvent => ({
  event,
  sessionId: 's-aiman',
  data: {
    id: `in-${++nextIn}`,
    chatId: '60123456789@c.us',
    body,
    type: 'text',
    timestamp: Math.floor(Date.now() / 1000),
    ...over,
  },
});

const keywordReply = {
  automations: [
    {
      id: 'a1',
      account_id: 'acme',
      user_id: 'boss',
      name: 'Price question',
      trigger_type: 'keyword_match',
      trigger_config: { keywords: ['price'], match_type: 'contains' },
      is_active: true,
    },
  ],
  automation_steps: [
    { id: 's1', automation_id: 'a1', parent_step_id: null, position: 0, step_type: 'send_message', step_config: { text: 'Let me check the price.' } },
  ],
};

const menuFlow = {
  flows: [
    {
      id: 'f1',
      account_id: 'acme',
      user_id: 'boss',
      status: 'active',
      trigger_type: 'keyword',
      trigger_config: { keywords: ['hello'] },
      entry_node_id: 'start',
      fallback_policy: null,
    },
  ],
  flow_nodes: [
    { id: 'n0', flow_id: 'f1', node_key: 'start', node_type: 'start', config: { next_node_key: 'ask' } },
    {
      id: 'n1',
      flow_id: 'f1',
      node_key: 'ask',
      node_type: 'send_buttons',
      config: {
        text: 'What are you looking for?',
        buttons: [
          { reply_id: 'buy', title: 'Buy a car', next_node_key: 'buy' },
          { reply_id: 'sell', title: 'Sell my car', next_node_key: 'sell' },
        ],
      },
    },
    { id: 'n2', flow_id: 'f1', node_key: 'buy', node_type: 'send_message', config: { text: 'Which model?', next_node_key: 'done' } },
    { id: 'n3', flow_id: 'f1', node_key: 'sell', node_type: 'send_message', config: { text: 'What is your plate number?', next_node_key: 'done' } },
    { id: 'n4', flow_id: 'f1', node_key: 'done', node_type: 'end', config: {} },
  ],
};

beforeEach(() => {
  sent = [];
  gatewayDown = false;
  state.ai = null;
  vi.stubEnv('GATEWAY_URL', 'http://gateway');
  vi.stubEnv('GATEWAY_API_KEY', 'test-key');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    // The only GET asks which phone a session is linked to.
    if (!init.body) return new Response(JSON.stringify({ phone: '60170000001' }));
    if (gatewayDown) throw new Error('timed out');
    sent.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ messageId: `wa-out-${++nextWa}` }), { status: 201 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('automations on a staff number', () => {
  it('answers a keyword from that number, once, and knows its own message when it comes back', async () => {
    const { db, tables } = setup(keywordReply);
    const asked = message('What is the price?');
    await ingestGatewayEvent(db, asked);
    await ingestGatewayEvent(db, asked); // redelivered

    expect(sent).toEqual([
      { path: '/api/sessions/s-aiman/messages/send-text', body: { chatId: '60123456789@c.us', text: 'Let me check the price.' } },
    ]);
    const waId = `wa-out-${nextWa}`;
    expect(await ingestGatewayEvent(db, message('Let me check the price.', { id: waId, fromMe: true }, 'message.sent'))).toBe('bot-echo');
    expect(tables.messages.map((m) => m.sender_type)).toEqual(['customer', 'bot']);
  });

  it('stays quiet once the salesman has replied', async () => {
    const { db } = setup(keywordReply);
    await ingestGatewayEvent(db, message('Hi'));
    await ingestGatewayEvent(db, message('Hi, Aiman here', { fromMe: true }, 'message.sent'));
    await ingestGatewayEvent(db, message('What is the price?'));
    expect(sent).toEqual([]);
  });

  it('does not answer a message that arrived late', async () => {
    const { db } = setup(keywordReply);
    await ingestGatewayEvent(db, message('What is the price?', { timestamp: Math.floor(Date.now() / 1000) - 3600 }));
    expect(sent).toEqual([]);
  });

  it('stops at the hourly limit for one chat', async () => {
    const { db } = setup(keywordReply);
    for (let i = 0; i < BOT_LIMITS.chatPerHour + 3; i++) await ingestGatewayEvent(db, message('price?'));
    expect(sent).toHaveLength(BOT_LIMITS.chatPerHour);
  });

  it('can be switched off', async () => {
    vi.stubEnv('BOT_SENDING', 'off');
    const { db } = setup(keywordReply);
    await ingestGatewayEvent(db, message('price?'));
    expect(sent).toEqual([]);
  });

  it('never answers another company number', async () => {
    const { db, tables } = setup({
      ...keywordReply,
      team_numbers: [
        { session_id: 's-aiman', account_id: 'acme', user_id: 'aiman' },
        { session_id: 's-mei', account_id: 'acme', user_id: 'mei', phone: '60123456789' },
      ],
    });
    await ingestGatewayEvent(db, message('price?'));
    expect(sent).toEqual([]);
    expect(tables.team_numbers[0].phone).toBe('60170000001'); // learnt from the gateway
  });

  it('keeps count of a send the gateway never answered, and knows it when it arrives', async () => {
    const { db, tables } = setup(keywordReply);
    gatewayDown = true;
    await ingestGatewayEvent(db, message('price?'));
    expect(tables.team_bot_sends).toHaveLength(1);

    const late = message('Let me check the price.', { fromMe: true }, 'message.sent');
    expect(await ingestGatewayEvent(db, late)).toBe('bot-echo');
    expect(tables.messages.map((m) => m.sender_type)).toEqual(['customer', 'bot']);
  });

  it('never starts a conversation with someone who has not written', async () => {
    const { db } = setup({
      conversations: [{ id: 'v1', account_id: 'acme', contact_id: 'c1', wa_session_id: 's-aiman', wa_chat_id: null }],
    });
    await expect(
      sendBotViaGateway(db, { accountId: 'acme', conversationId: 'v1', contactId: 'c1', content: { kind: 'text', text: 'Promo!' } })
    ).rejects.toThrow('has not written');
    expect(sent).toEqual([]);
  });
});

describe('flows on a staff number', () => {
  it('sends a numbered menu and follows the number the customer types', async () => {
    const { db, tables } = setup(menuFlow);
    await ingestGatewayEvent(db, message('hello'));
    expect(sent[0].body.text).toBe('What are you looking for?\n\n1. Buy a car\n2. Sell my car\n\nReply with the number.');

    await ingestGatewayEvent(db, message('2'));
    expect(sent.map((s) => s.body.text).at(-1)).toBe('What is your plate number?');
    expect(tables.flow_runs[0]).toMatchObject({ status: 'completed' });
  });

  it('ends the menu and drops queued follow-ups when the salesman takes over', async () => {
    const { db, tables } = setup(menuFlow);
    await ingestGatewayEvent(db, message('hello'));
    tables.automation_pending_executions = [
      { id: 'p1', status: 'pending', context: { conversation_id: tables.conversations[0].id } },
      { id: 'p2', status: 'pending', context: { conversation_id: 'someone-else' } },
    ];
    await ingestGatewayEvent(db, message('I will take it from here', { fromMe: true }, 'message.sent'));
    expect(tables.flow_runs[0]).toMatchObject({ status: 'paused_by_agent' });
    expect(tables.automation_pending_executions.map((p) => p.status)).toEqual(['superseded', 'pending']);
  });
});

describe('AI reply on a staff number', () => {
  const ai = { autoReplyEnabled: true, autoReplyMaxPerConversation: 3, provider: 'openai', model: 'm', systemPrompt: '' };

  it('answers even though the chat is assigned to the salesman', async () => {
    state.ai = ai;
    const { db, tables } = setup();
    await ingestGatewayEvent(db, message('Still available?'));
    expect(sent.map((s) => s.body.text)).toEqual(['Yes, it is still available.']);
    expect(tables.messages.at(-1)).toMatchObject({ sender_type: 'bot', ai_generated: true });
  });

  it('does not talk over the salesman', async () => {
    state.ai = ai;
    const { db } = setup();
    await ingestGatewayEvent(db, message('Hi', { fromMe: true }, 'message.sent'));
    await ingestGatewayEvent(db, message('Still available?'));
    expect(sent).toEqual([]);
  });
});

describe('menus as text', () => {
  const list = {
    kind: 'list' as const,
    body: 'Pick one',
    button_label: 'Options',
    sections: [{ rows: [{ id: 'x', title: 'Loan' }] }, { rows: [{ id: 'y', title: 'Trade in' }] }],
  };
  it('numbers rows across sections and accepts the number or the words', () => {
    expect(menuText(list)).toContain('1. Loan\n2. Trade in');
    expect(matchMenuReply(list, ' 2. ')?.id).toBe('y');
    expect(matchMenuReply(list, 'loan')?.id).toBe('x');
    expect(matchMenuReply(list, '3')).toBeNull();
  });
});

describe('safety on a staff number', () => {
  it('never lets a bot out another way once staff numbers are linked', async () => {
    const { db } = setup({ conversations: [{ id: 'v1', account_id: 'acme', contact_id: 'c1' }] });
    await expect(
      sendBotViaGateway(db, { accountId: 'acme', conversationId: 'v1', contactId: 'c1', content: { kind: 'text', text: 'Hi' } })
    ).rejects.toThrow('not on a staff number');
  });

  it('stays out of a chat the salesman was already in before it was saved', async () => {
    const { db } = setup(keywordReply);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init.body) sent.push({ path: url, body: JSON.parse(String(init.body)) });
      if (url.includes('/messages?')) {
        return new Response(JSON.stringify({ messages: [{ timestamp: Math.floor(Date.now() / 1000) - 600 }] }));
      }
      return new Response(JSON.stringify({ phone: '60170000001' }));
    });
    await ingestGatewayEvent(db, message('price?'));
    expect(sent).toEqual([]);
  });
});

describe('waiting automations', () => {
  const nudge = {
    automations: [{ ...keywordReply.automations[0], trigger_type: 'new_message_received', trigger_config: {} }],
    automation_steps: [
      { id: 'w1', automation_id: 'a1', parent_step_id: null, position: 0, step_type: 'wait', step_config: { amount: 1, unit: 'days' } },
      { id: 'w2', automation_id: 'a1', parent_step_id: null, position: 1, step_type: 'send_message', step_config: { text: 'Sorry for the wait.' } },
    ],
  };

  it('keeps one follow-up however many messages the customer sends', async () => {
    const { db, tables } = setup(nudge);
    await ingestGatewayEvent(db, message('hello'));
    await ingestGatewayEvent(db, message('anyone?'));
    await ingestGatewayEvent(db, message('?'));
    expect(tables.automation_pending_executions.filter((p) => p.status === 'pending')).toHaveLength(1);
    expect(tables.automation_pending_executions).toHaveLength(3);
  });

  it('drops a written follow-up when the customer replies', async () => {
    const { db, tables } = setup();
    await ingestGatewayEvent(db, message('hi', { fromMe: false }));
    tables.team_followups = [{ id: 'f1', conversation_id: tables.conversations[0].id, status: 'due' }];
    await ingestGatewayEvent(db, message('still there'));
    expect(tables.team_followups[0].status).toBe('cancelled');
  });
});
