// Which salesman's number a chat sits on, for the boss's inbox.
import type { Conversation } from "@/types";

export interface StaffNumber {
  session_id: string;
  label: string | null;
}

/** Chats left on a number that is no longer linked to anyone. */
export const OLD_NUMBER = "old-number";

/** The linked number's session id, OLD_NUMBER, or null for a chat on no staff number. */
export function numberKey(
  conversation: Pick<Conversation, "wa_session_id">,
  numbers: StaffNumber[],
): string | null {
  const session = conversation.wa_session_id;
  if (!session) return null;
  return numbers.some((n) => n.session_id === session) ? session : OLD_NUMBER;
}

interface Sender {
  user_id: string;
  full_name?: string | null;
  email?: string | null;
  account_role?: string | null;
}

/** Who sent a staff reply. Null while the team list is still loading. */
export function staffName(
  senderId: string | null | undefined,
  team: Sender[],
  words: { boss: string; former: string },
): string | null {
  if (!senderId || team.length === 0) return null;
  const person = team.find((p) => p.user_id === senderId);
  if (!person) return words.former;
  // The owner's account can have no name filled in.
  return person.full_name?.trim() || (person.account_role === "owner" ? words.boss : person.email || null);
}
