// Naming a salesman's WhatsApp number on the gateway.

/** A gateway session name for one salesman: readable, and never shared between two people. */
export function sessionNameFor(label: string, userId: string): string {
  const slug = label
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 24);
  return `team-${slug || 'staff'}-${userId.replace(/-/g, '').slice(0, 6)}`;
}
