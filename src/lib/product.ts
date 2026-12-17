// What this product switches off or limits. Every screen is on.
// Automations, flows and AI replies send through the WhatsApp gateway on staff numbers
// (lib/gateway/bot-send.ts). Broadcasts and templates still use Meta. Meta's
// inbound webhook stays closed: messages arrive at /api/gateway/webhook.
export const HIDDEN_PAGES: string[] = [];

export const HIDDEN_APIS = ['/api/whatsapp/webhook'];

export const HIDDEN_SETTINGS: string[] = [];

// These act on every staff number, so only the boss gets them.
export const BOSS_PAGES = ['/dashboard', '/broadcasts', '/automations', '/flows', '/agents'];

const under = (path: string, roots: string[]) => roots.some((r) => path === r || path.startsWith(`${r}/`));

export const isHiddenPage = (path: string) => under(path, HIDDEN_PAGES);
export const isBossPage = (path: string) => under(path, BOSS_PAGES);
export const isHiddenApi = (path: string) => under(path, HIDDEN_APIS);
