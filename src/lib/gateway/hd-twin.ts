// A photo sent from the phone in "HD" reaches us as two messages about a second
// apart: a small copy, then the sharp one. Both are the same picture, so keep
// only the sharper one. Two different photos sent together are never merged.

import type { SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';

import { mediaPathFrom } from './media-url';

/** How far apart (seconds) the two copies can be sent. */
const WINDOW_SECONDS = 15;
/** Same picture means the shapes agree and the pixels barely differ (0-255). */
const SHAPE_TOLERANCE = 0.02;
const MAX_PIXEL_DIFFERENCE = 14;
const GRID = 16;

interface Shot {
  width: number;
  height: number;
  grid: Buffer;
}

async function look(bytes: Uint8Array): Promise<Shot | null> {
  try {
    const image = sharp(bytes, { failOn: 'none' }).rotate();
    const meta = await image.metadata();
    // rotate() turns by the EXIF tag, so read the size the way people see it.
    const turned = (meta.orientation ?? 1) >= 5;
    const width = (turned ? meta.height : meta.width) ?? 0;
    const height = (turned ? meta.width : meta.height) ?? 0;
    if (!width || !height) return null;
    const grid = await image.resize(GRID, GRID, { fit: 'fill' }).greyscale().raw().toBuffer();
    return { width, height, grid };
  } catch {
    return null;
  }
}

/** True when the second file is the same picture as the first, at any size. */
export async function sameShot(a: Uint8Array, b: Uint8Array): Promise<boolean> {
  const [x, y] = await Promise.all([look(a), look(b)]);
  if (!x || !y) return false;
  const shapeX = x.width / x.height;
  const shapeY = y.width / y.height;
  if (Math.abs(shapeX - shapeY) / shapeX > SHAPE_TOLERANCE) return false;
  let total = 0;
  for (let i = 0; i < x.grid.length; i++) total += Math.abs(x.grid[i] - y.grid[i]);
  return total / x.grid.length <= MAX_PIXEL_DIFFERENCE;
}

/** More pixels wins; the bigger file breaks a tie. */
export async function sharperOf(a: Uint8Array, b: Uint8Array): Promise<'a' | 'b'> {
  const [x, y] = await Promise.all([look(a), look(b)]);
  const pixels = (s: Shot | null) => (s ? s.width * s.height : 0);
  if (pixels(x) !== pixels(y)) return pixels(x) > pixels(y) ? 'a' : 'b';
  return a.length >= b.length ? 'a' : 'b';
}

/**
 * After a staff photo is saved, look for its twin among the photos sent in the
 * same chat just before or after. Returns the id of the row that was removed.
 */
export async function mergeHdTwin(
  db: SupabaseClient,
  conversationId: string,
  rowId: string
): Promise<string | null> {
  const { data: row } = await db
    .from('messages')
    .select('id, created_at, media_url, content_text')
    .eq('id', rowId)
    .maybeSingle();
  if (!row?.media_url) return null;
  const mine = mediaPathFrom(row.media_url);
  if (!mine) return null;

  const at = Date.parse(row.created_at);
  const from = new Date(at - WINDOW_SECONDS * 1000).toISOString();
  const to = new Date(at + WINDOW_SECONDS * 1000).toISOString();
  const { data: near, error } = await db
    .from('messages')
    .select('id, media_url, content_text')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'agent')
    .eq('content_type', 'image')
    .neq('id', rowId)
    .not('media_url', 'is', null)
    .gte('created_at', from)
    .lte('created_at', to);
  if (error || !near?.length) return null;

  const read = async (path: string) => {
    const file = await db.storage.from('chat-media').download(path);
    return file.error || !file.data ? null : new Uint8Array(await file.data.arrayBuffer());
  };
  const mineBytes = await read(mine);
  if (!mineBytes) return null;

  for (const other of near) {
    const theirs = other.media_url ? mediaPathFrom(other.media_url) : null;
    if (!theirs) continue;
    const theirBytes = await read(theirs);
    if (!theirBytes || !(await sameShot(mineBytes, theirBytes))) continue;

    const keepMine = (await sharperOf(mineBytes, theirBytes)) === 'a';
    const keep = keepMine ? { id: row.id, text: row.content_text } : { id: other.id, text: other.content_text };
    const drop = keepMine
      ? { id: other.id, path: theirs, text: other.content_text }
      : { id: row.id, path: mine, text: row.content_text };

    // A caption typed on the small copy must not be lost.
    if (!keep.text && drop.text) await db.from('messages').update({ content_text: drop.text }).eq('id', keep.id);
    const gone = await db.from('messages').delete().eq('id', drop.id);
    if (gone.error) throw new Error(`photo merge failed: ${gone.error.message}`);
    await db.storage.from('chat-media').remove([drop.path]);
    return drop.id;
  }
  return null;
}
