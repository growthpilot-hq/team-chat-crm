// Server-side calls to the WhatsApp gateway. The API key never reaches the
// browser; who may send in a thread is decided by the database rules
// before any of these run.

export type GatewayMediaKind = 'image' | 'video' | 'document' | 'audio';

function gateway(path: string, init: RequestInit = {}): Promise<Response> {
  const base = process.env.GATEWAY_URL;
  const key = process.env.GATEWAY_API_KEY;
  if (!base || !key) throw new Error('WhatsApp gateway is not configured');

  return fetch(`${base.replace(/\/$/, '')}/api/${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
    signal: AbortSignal.timeout(30_000),
  });
}

/** The gateway answered with an error, as opposed to not answering. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

/** The phone linked to a session, once it has scanned. */
export async function gatewaySessionPhone(sessionId: string): Promise<string | null> {
  const res = await gateway(`sessions/${encodeURIComponent(sessionId)}`);
  if (!res.ok) return null;
  const json = (await res.json()) as { phone?: string | null };
  return json.phone ?? null;
}

/** The session's state on the gateway (ready, qr_ready, disconnected …). */
export async function gatewaySessionStatus(sessionId: string): Promise<string | null> {
  const res = await gateway(`sessions/${encodeURIComponent(sessionId)}`);
  if (!res.ok) return null;
  const json = (await res.json()) as { status?: string | null };
  return json.status ?? null;
}

/** The QR code (an image data-URL) a session is showing, if it is waiting to be linked. */
export async function gatewaySessionQr(sessionId: string): Promise<string | null> {
  const res = await gateway(`sessions/${encodeURIComponent(sessionId)}/qr`);
  if (!res.ok) return null;
  const json = (await res.json()) as { qrCode?: string | null };
  return json.qrCode ?? null;
}

/** Starts a stopped session. A session already running answers 409, which is fine. */
export async function gatewayStartSession(sessionId: string): Promise<void> {
  const res = await gateway(`sessions/${encodeURIComponent(sessionId)}/start`, { method: 'POST' });
  if (!res.ok && res.status !== 409) throw new GatewayError(`WhatsApp gateway answered ${res.status}`, res.status);
}

/** When staff last wrote in this chat, from the gateway's own history. */
export async function gatewayLastSentAt(sessionId: string, chatId: string): Promise<number | null> {
  const query = new URLSearchParams({ chatId, direction: 'outgoing', orderBy: 'timestamp', limit: '1' });
  const res = await gateway(`sessions/${encodeURIComponent(sessionId)}/messages?${query}`);
  if (!res.ok) throw new Error(`WhatsApp gateway history answered ${res.status}`);
  const json = (await res.json()) as { messages?: { timestamp?: number; createdAt?: string }[] };
  const last = json.messages?.[0];
  if (!last) return null;
  return last.timestamp ? Number(last.timestamp) * 1000 : Date.parse(last.createdAt ?? '') || null;
}

async function call(path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await gateway(path, { method: 'POST', body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const reason = Array.isArray(json.message) ? json.message.join(', ') : json.message;
    throw new GatewayError(String(reason || `WhatsApp gateway answered ${res.status}`), res.status);
  }
  return json;
}

function sentId(json: Record<string, unknown>): string {
  const id = json.messageId ?? json.id;
  if (typeof id !== 'string' || !id) throw new Error('WhatsApp gateway did not return a message id');
  return id;
}

const messages = (sessionId: string) => `sessions/${encodeURIComponent(sessionId)}/messages`;

export async function gatewaySendText(args: {
  sessionId: string;
  chatId: string;
  text: string;
  quotedMessageId?: string;
}): Promise<string> {
  const { sessionId, ...body } = args;
  return sentId(await call(`${messages(sessionId)}/send-text`, body));
}

export async function gatewaySendMedia(args: {
  sessionId: string;
  chatId: string;
  kind: GatewayMediaKind;
  url: string;
  caption?: string;
  filename?: string;
  quotedMessageId?: string;
  /** Audio only: show it as a recorded voice note. */
  ptt?: boolean;
}): Promise<string> {
  const { sessionId, kind, caption, ...body } = args;
  return sentId(
    await call(`${messages(sessionId)}/send-${kind}`, {
      ...body,
      // WhatsApp shows no caption on audio.
      ...(kind !== 'audio' && caption ? { caption } : {}),
    })
  );
}

/** Sends a chat message of any kind: words, or a file with an optional caption. */
export function gatewaySend(args: {
  sessionId: string;
  chatId: string;
  /** 'text' or a media kind. */
  type: string;
  text?: string | null;
  /** A link the gateway can fetch. */
  fileUrl?: string;
  /** The file's own address, which tells a recorded voice note apart. */
  mediaUrl?: string | null;
  filename?: string | null;
  quotedMessageId?: string;
}): Promise<string> {
  const { sessionId, chatId, type, text, fileUrl, mediaUrl, filename, quotedMessageId } = args;
  if (type === 'text') return gatewaySendText({ sessionId, chatId, text: text!, quotedMessageId });
  return gatewaySendMedia({
    sessionId,
    chatId,
    kind: type as GatewayMediaKind,
    url: fileUrl!,
    caption: text || undefined,
    filename: filename || undefined,
    quotedMessageId,
    // The composer records voice notes as Ogg.
    ...(type === 'audio' && /\.(ogg|opus)$/i.test(mediaUrl ?? '') ? { ptt: true } : {}),
  });
}

export async function gatewayReact(args: {
  sessionId: string;
  chatId: string;
  messageId: string;
  emoji: string;
}): Promise<void> {
  const { sessionId, ...body } = args;
  await call(`${messages(sessionId)}/react`, body);
}

/**
 * A file too big to arrive inside the event. Null when the gateway never
 * stored it; throws on anything worth trying again.
 */
export async function gatewayGetMedia(sessionId: string, chatId: string, messageId: string): Promise<Buffer | null> {
  const res = await gateway(
    `${messages(sessionId)}/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}/media`
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`WhatsApp gateway media answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The phone number behind a hidden-number (@lid) chat, if WhatsApp knows it. */
export async function gatewayResolvePhone(sessionId: string, contactId: string): Promise<string | null> {
  const res = await gateway(
    `sessions/${encodeURIComponent(sessionId)}/contacts/${encodeURIComponent(contactId)}/phone`
  );
  if (!res.ok) throw new Error(`WhatsApp gateway phone lookup answered ${res.status}`);
  const json = (await res.json()) as { phone?: string | null };
  return json.phone ?? null;
}

/** The name a person shows on WhatsApp, or null. Never throws. */
export async function gatewayContactName(sessionId: string, contactId: string): Promise<string | null> {
  try {
    const res = await gateway(`sessions/${encodeURIComponent(sessionId)}/contacts/${encodeURIComponent(contactId)}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { pushName?: string | null; name?: string | null };
    return json.name || json.pushName || null;
  } catch {
    return null;
  }
}

/** A group's or community's name, or null. Never throws. */
export async function gatewayGroupName(sessionId: string, groupId: string): Promise<string | null> {
  try {
    const res = await gateway(`sessions/${encodeURIComponent(sessionId)}/groups/${encodeURIComponent(groupId)}`);
    if (!res.ok) return null;
    return ((await res.json()) as { name?: string | null }).name || null;
  } catch {
    return null;
  }
}

/** The chat a thread sends to: what the gateway last used, else the contact's number. */
export function gatewayChatId(waChatId: string | null | undefined, phone: string | null | undefined): string | null {
  if (waChatId) return waChatId;
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits ? `${digits}@c.us` : null;
}
