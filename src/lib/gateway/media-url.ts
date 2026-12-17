// Chat files are private. A message stores this app's own address for the
// file, never a storage link. Safe to import in the browser.

export const MEDIA_PREFIX = '/api/team/media/';

const PATH = /^account-[a-zA-Z0-9-]+\/[a-zA-Z0-9_./-]+$/;

export const mediaUrlFor = (path: string) => `${MEDIA_PREFIX}${path}`;

/** The storage path behind one of our addresses, or null for anything else. */
export function mediaPathFrom(url: string): string | null {
  if (!url.startsWith(MEDIA_PREFIX)) return null;
  const path = url.slice(MEDIA_PREFIX.length);
  return PATH.test(path) && !path.includes('..') ? path : null;
}
