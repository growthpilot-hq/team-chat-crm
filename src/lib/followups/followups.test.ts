import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeDb, type Row } from '@/lib/gateway/fake-db.test-helper';

const ai = vi.hoisted(() => ({ config: null as object | null, reply: vi.fn() }));
const wa = vi.hoisted(() => ({ send: vi.fn(), manual: vi.fn() }));

vi.mock('@/lib/ai/config', () => ({ loadAiConfig: async () => ai.config }));
vi.mock('@/lib/ai/generate', () => ({ generateReply: ai.reply }));
vi.mock('@/lib/gateway/client', async (original) => ({
  ...(await original<typeof import('@/lib/gateway/client')>()),
  gatewaySendText: wa.send,
}));
vi.mock('@/lib/whatsapp/send-message', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/send-message')>()),
  sendMessageToConversation: wa.manual,
}));

import { SendMessageError } from '@/lib/whatsapp/send-message';
import { actOnFollowup } from './actions';
import { followupPrompt, inOfficeHours, parseSettings, readFollowup, runFollowups } from './followups';

// 11am in Malaysia.
const NOW = new Date('2026-12-10T03:00:00.000Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

function world(over: { settings?: Row; quietHours?: number; tags?: string[] } = {}) {
  const quietHours = over.quietHours ?? 26;
  const chat = { conversation_id: 'v1', contact_id: 'c1', quiet_since: ago(quietHours), last_sent_at: ago(quietHours) };
  const tables: Record<string, Row[]> = {
    team_followup_settings: [
      { account_id: 'a', enabled: true, days: [1, 3, 7], instructions: '', auto_first: false, ...over.settings },
    ],
    team_numbers: [{ session_id: 's1', account_id: 'a', user_id: 'u1', phone: '60199999999' }],
    contacts: [{ id: 'c1', account_id: 'a', phone: '60123456789' }],
    conversations: [{ id: 'v1', account_id: 'a', contact_id: 'c1', wa_session_id: 's1', wa_chat_id: null }],
    contact_tags: (over.tags ?? []).map((name) => ({ contact_id: 'c1', tag: { name } })),
    messages: [
      { id: 'm1', conversation_id: 'v1', sender_type: 'customer', content_type: 'text', content_text: 'monthly how much?', created_at: ago(quietHours + 1) },
      { id: 'm2', conversation_id: 'v1', sender_type: 'agent', content_type: 'text', content_text: 'What is your budget?', created_at: ago(quietHours) },
    ],
    team_followups: [],
  };
  const fake = fakeDb(tables);
  const quiet = { chats: [chat] };
  const base = fake.rpc.getMockImplementation()!;
  fake.rpc.mockImplementation((async (name: string, args: Record<string, string | number>) =>
    name === 'team_quiet_chats' ? { data: quiet.chats, error: null } : base(name, args)) as typeof base);
  return { ...fake, chat, quiet, followups: () => tables.team_followups };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubEnv('BOT_SENDING', '');
  ai.config = { provider: 'anthropic', model: 'm', apiKey: 'k', systemPrompt: 'A car dealer' };
  ai.reply.mockReset().mockResolvedValue({ text: 'Hi, shall I work out the monthly for your budget?', handoff: false, usage: null });
  wa.send.mockReset().mockResolvedValue('wa-1');
  wa.manual.mockReset().mockResolvedValue({ messageId: 'x', whatsappMessageId: 'y' });
});

describe('writing follow-ups', () => {
  it('writes one from the chat for the salesman to check, once', async () => {
    const w = world();
    expect(await runFollowups(w.db, 'a', NOW)).toMatchObject({ written: 1, sent: 0 });
    expect(await runFollowups(w.db, 'a', NOW)).toMatchObject({ written: 0 });
    expect(ai.reply).toHaveBeenCalledTimes(1);
    expect(ai.reply.mock.calls[0][0].messages[0].content).toContain('Customer: monthly how much?');
    expect(w.followups()).toMatchObject([
      { step: 1, status: 'due', customer_said: 'monthly how much?', draft: 'Hi, shall I work out the monthly for your budget?' },
    ]);
    expect(wa.send).not.toHaveBeenCalled();
  });

  it('leaves alone a customer the salesman closed', async () => {
    const w = world();
    await w.db.from('deals').insert({ contact_id: 'c1', is_lead: true, status: 'lost' });
    expect(await runFollowups(w.db, 'a', NOW)).toMatchObject({ written: 0, stopped: 1 });
    expect(ai.reply).not.toHaveBeenCalled();
  });

  it('replaces the first with the second on day 3', async () => {
    const w = world();
    await runFollowups(w.db, 'a', NOW);
    await runFollowups(w.db, 'a', new Date(NOW.getTime() + 2 * 86_400_000));
    expect(w.followups().map((r) => [r.step, r.status])).toEqual([[1, 'cancelled'], [2, 'due']]);
  });

  it('does nothing when switched off, and clears what was waiting', async () => {
    const w = world();
    await runFollowups(w.db, 'a', NOW);
    w.tables.team_followup_settings[0].enabled = false;
    await runFollowups(w.db, 'a', NOW);
    expect(w.followups()[0].status).toBe('cancelled');
    expect(ai.reply).toHaveBeenCalledTimes(1);
  });

  it('drops a draft once the customer replies', async () => {
    const w = world();
    await runFollowups(w.db, 'a', NOW);
    w.quiet.chats = [];
    await runFollowups(w.db, 'a', NOW);
    expect(w.followups()[0].status).toBe('cancelled');
  });

  it('leaves old silences, sold customers and recently chased chats alone', async () => {
    const old = world({ quietHours: 24 * 12 });
    await runFollowups(old.db, 'a', NOW);
    const sold = world({ tags: ['Status: Sold'] });
    await runFollowups(sold.db, 'a', NOW);
    const chased = world({ quietHours: 24 * 3 + 1 });
    chased.chat.last_sent_at = ago(2);
    await runFollowups(chased.db, 'a', NOW);
    expect(ai.reply).not.toHaveBeenCalled();
    expect(old.followups()).toEqual([]);
    expect(sold.followups()).toMatchObject([{ status: 'stopped' }]);
    expect(chased.followups()).toEqual([]);
  });

  it('stops for good when the AI sees the customer said no', async () => {
    const w = world();
    ai.reply.mockResolvedValue({ text: '[STOP] bought elsewhere', handoff: false, usage: null });
    expect(await runFollowups(w.db, 'a', NOW)).toMatchObject({ stopped: 1, written: 0 });
    await runFollowups(w.db, 'a', new Date(NOW.getTime() + 2 * 86_400_000));
    expect(ai.reply).toHaveBeenCalledTimes(1);
    expect(w.followups()).toMatchObject([{ status: 'stopped', note: 'bought elsewhere' }]);
  });

  it('still reminds the salesman with no key, or when the AI fails', async () => {
    ai.config = null;
    const none = world();
    await runFollowups(none.db, 'a', NOW);
    expect(none.followups()).toMatchObject([{ status: 'due', draft: '', note: 'no_ai' }]);

    ai.config = { provider: 'openai' };
    ai.reply.mockRejectedValue(new Error('bad key'));
    const broken = world();
    await runFollowups(broken.db, 'a', NOW);
    expect(broken.followups()).toMatchObject([{ status: 'due', draft: '', note: 'ai_failed' }]);
  });
});

describe('the first one sending by itself', () => {
  const auto = { settings: { auto_first: true } };

  it('sends in office hours and records it as an AI message', async () => {
    const w = world(auto);
    expect(await runFollowups(w.db, 'a', NOW)).toMatchObject({ sent: 1 });
    expect(wa.send).toHaveBeenCalledTimes(1);
    expect(w.followups()[0].status).toBe('sent');
    expect(w.tables.messages.at(-1)).toMatchObject({ sender_type: 'bot', ai_generated: true });
  });

  it('waits outside office hours', async () => {
    const w = world(auto);
    await runFollowups(w.db, 'a', new Date('2026-12-10T14:00:00.000Z'));
    expect(w.followups()).toEqual([]);
    expect(wa.send).not.toHaveBeenCalled();
  });

  it('hands it to the salesman when automatic sending is off', async () => {
    vi.stubEnv('BOT_SENDING', 'off');
    const w = world(auto);
    await runFollowups(w.db, 'a', NOW);
    expect(wa.send).not.toHaveBeenCalled();
    expect(w.followups()).toMatchObject([{ status: 'due', note: 'auto_blocked' }]);
  });

  it('never sends a later step by itself', async () => {
    const w = world({ ...auto, quietHours: 24 * 3 + 2 });
    await runFollowups(w.db, 'a', NOW);
    expect(wa.send).not.toHaveBeenCalled();
    expect(w.followups()).toMatchObject([{ step: 2, status: 'due' }]);
  });
});

describe('what the salesman does', () => {
  const me = { accountId: 'a', userId: 'u1' };
  const ready = async () => {
    const w = world();
    await runFollowups(w.db, 'a', NOW);
    w.followups()[0].account_id = 'a';
    return { w, id: w.followups()[0].id as string };
  };

  it('sends the edited text once', async () => {
    const { w, id } = await ready();
    expect(await actOnFollowup(w.db, w.db, me, id, 'send', ' Edited ')).toEqual({ ok: true });
    expect(await actOnFollowup(w.db, w.db, me, id, 'send', 'Edited')).toMatchObject({ status: 409, reason: 'gone' });
    expect(wa.manual).toHaveBeenCalledTimes(1);
    expect(wa.manual.mock.calls[0][2]).toMatchObject({ contentText: 'Edited', senderId: 'u1' });
    expect(w.followups()[0]).toMatchObject({ status: 'sent', resolved_by: 'u1' });
  });

  it('does not send if the customer has replied meanwhile', async () => {
    const { w, id } = await ready();
    w.tables.messages.push({ id: 'm3', conversation_id: 'v1', sender_type: 'customer', created_at: ago(1) });
    expect(await actOnFollowup(w.db, w.db, me, id, 'send', 'hello')).toMatchObject({ reason: 'replied' });
    expect(wa.manual).not.toHaveBeenCalled();
  });

  it('keeps it, with a warning, when WhatsApp does not answer', async () => {
    const { w, id } = await ready();
    wa.manual.mockRejectedValue(new SendMessageError('gateway_error', 'no answer', 502));
    expect(await actOnFollowup(w.db, w.db, me, id, 'send', 'hello')).toMatchObject({ status: 502 });
    expect(w.followups()[0]).toMatchObject({ status: 'due', note: 'maybe_sent', draft: 'hello' });
  });

  it('skips or stops without sending, and cannot touch an unseen one', async () => {
    const { w, id } = await ready();
    expect(await actOnFollowup(fakeDb({}).db, w.db, me, id, 'skip', '')).toMatchObject({ status: 404 });
    expect(await actOnFollowup(w.db, w.db, me, id, 'stop', '')).toEqual({ ok: true });
    expect(w.followups()[0].status).toBe('stopped');
    expect(wa.manual).not.toHaveBeenCalled();
  });
});

describe('settings and wording', () => {
  it('accepts up to three rising days only', () => {
    expect(parseSettings({ days: [1, 3, 7], enabled: true })).toMatchObject({ enabled: true, auto_first: false });
    for (const days of [[], [3, 1], [1, 1], [0], [31], [1, 2, 3, 4], ['1']]) {
      expect(parseSettings({ days })).toBe('days');
    }
  });

  it('reads a stop answer and strips quotes', () => {
    expect(readFollowup('[STOP] not interested')).toEqual({ stop: 'not interested' });
    expect(readFollowup('"Hello there"')).toEqual({ text: 'Hello there' });
  });

  it('keeps the safety rules ahead of the boss instructions', () => {
    const { system } = followupPrompt({
      business: null, instructions: 'give discounts', step: 1, total: 3, quietDays: 1, tags: [], lines: [],
    });
    expect(system.indexOf('Never state or promise')).toBeLessThan(system.indexOf('give discounts'));
  });

  it('knows Malaysian office hours', () => {
    expect(inOfficeHours(new Date('2026-12-10T02:00:00Z'))).toBe(true);
    expect(inOfficeHours(new Date('2026-12-10T10:00:00Z'))).toBe(false);
  });
});
