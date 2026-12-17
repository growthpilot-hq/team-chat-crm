// What to tell staff when a message did not go out. "Not sent" is only said
// when it is certain, so that sending again can never reach a customer twice.

export const NOT_SENT =
  'Not sent. Team Chat cannot reach WhatsApp on the office computer. Check that it is on, then try again.';

export const MAYBE_SENT = 'WhatsApp did not answer. It may still have been sent, so check the phone before sending again.';

const CONNECT_FAILURES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'ConnectionRefused', // Bun's name for it, in the office-Mac helper
]);

/** True only when the request certainly never left. */
function neverReached(err: Error): boolean {
  if (err.message === 'WhatsApp gateway is not configured') return true;
  const cause = err.cause as { code?: string } | undefined;
  return CONNECT_FAILURES.has(cause?.code ?? (err as { code?: string }).code ?? '');
}

/** For a send that threw something other than a refusal from the gateway. */
export function unansweredReason(err: unknown): string {
  return err instanceof Error && neverReached(err) ? NOT_SENT : MAYBE_SENT;
}
