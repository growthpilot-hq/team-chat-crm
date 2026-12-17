import { afterEach, describe, expect, it, vi } from 'vitest'

import { generateAnthropic } from './anthropic'
import type { ChatMessage } from '../types'

async function sentMessages(messages: ChatMessage[]): Promise<ChatMessage[]> {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), { status: 200 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  await generateAnthropic({ apiKey: 'test-key', model: 'm', systemPrompt: 's', messages, timeoutMs: 1000 })
  return JSON.parse(fetchMock.mock.calls[0][1].body).messages
}

describe('generateAnthropic', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // Current Claude models reject a request whose last turn is ours.
  it('ends on a user turn when we sent the last message', async () => {
    const sent = await sentMessages([
      { role: 'user', content: 'Still available?' },
      { role: 'assistant', content: 'Yes, come view.' },
    ])
    expect(sent.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(sent[1].content).toBe('Yes, come view.')
  })

  it('adds nothing when the customer sent the last message', async () => {
    const messages: ChatMessage[] = [{ role: 'user', content: 'Still available?' }]
    expect(await sentMessages(messages)).toEqual(messages)
  })
})
