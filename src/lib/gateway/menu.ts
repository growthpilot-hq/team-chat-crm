// A linked number cannot send buttons, so a menu is numbered lines of text.
// Used by the server and the message composer.

import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive';

export function menuOptions(payload: InteractiveMessagePayload): { id: string; title: string }[] {
  return payload.kind === 'buttons' ? payload.buttons : payload.sections.flatMap((s) => s.rows);
}

export function menuText(payload: InteractiveMessagePayload): string {
  const lines = menuOptions(payload).map((option, i) => `${i + 1}. ${option.title}`);
  return [payload.header, payload.body, lines.join('\n'), 'Reply with the number.', payload.footer]
    .filter(Boolean)
    .join('\n\n');
}

/** The option a typed reply picks: its number or its exact words. */
export function matchMenuReply(payload: InteractiveMessagePayload, text: string) {
  const typed = text.trim().toLowerCase();
  const options = menuOptions(payload);
  const number = /^(\d{1,2})[.)]?$/.exec(typed)?.[1];
  if (number) return options[Number(number) - 1] ?? null;
  return options.find((o) => o.title.trim().toLowerCase() === typed) ?? null;
}
