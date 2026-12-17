// An in-memory stand-in for the parts of the Supabase client these paths use.
import { vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

export type Row = Record<string, unknown>;

/** Just enough of the Supabase query builder for these two paths. */
export function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1;
  // Mirrors team_claim_bot_send (063), whose real SQL is checked in supabase/ci.
  const claim = (a: Record<string, string | number>) => {
    const sends = (tables.team_bot_sends ??= []);
    const recent = (k: string, v: unknown, hours: number) =>
      sends.filter((r) => r[k] === v && Date.now() - Date.parse(r.created_at as string) < hours * 3_600_000).length;
    if (recent('conversation_id', a.p_conversation, 1) >= Number(a.p_chat_hour)) return { refused: 'chat limit' };
    if (recent('session_id', a.p_session, 1) >= Number(a.p_number_hour)) return { refused: 'hourly limit' };
    if (recent('session_id', a.p_session, 24) >= Number(a.p_number_day)) return { refused: 'daily limit' };
    const id = `send-${nextId++}`;
    sends.push({
      id,
      session_id: a.p_session,
      conversation_id: a.p_conversation,
      body: a.p_body,
      created_at: new Date().toISOString(),
    });
    return { id };
  };
  // Mirrors claim_ai_reply_slot as 063 leaves it.
  const claimAi = (a: Record<string, string | number>) => {
    const c = (tables.conversations ??= []).find((r) => r.id === a.conversation_id);
    if (!c || c.ai_autoreply_disabled || (c.assigned_agent_id && !c.wa_session_id)) return false;
    if (Number(c.ai_reply_count ?? 0) >= Number(a.max_replies)) return false;
    c.ai_reply_count = Number(c.ai_reply_count ?? 0) + 1;
    return true;
  };
  const rpc = vi.fn(async (name?: string, args?: Record<string, string | number>) => ({
    data: name === 'team_claim_bot_send' ? claim(args!) : name === 'claim_ai_reply_slot' ? claimAi(args!) : true,
    error: null,
  }));
  const from = (name: string) => {
    const rows = (tables[name] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let write: (() => Row[]) | null = null;
    let sort: [string, number] | null = null;
    let max = Infinity;
    let written: Row[] | null = null;
    let failed: { code: string; message: string } | null = null;
    const run = () => {
      if (write) return (written ??= write());
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (sort) {
        const [k, dir] = sort;
        hit.sort((a, b) => (String(a[k] ?? '') < String(b[k] ?? '') ? -dir : String(a[k] ?? '') > String(b[k] ?? '') ? dir : 0));
      }
      return hit.slice(0, max);
    };
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
      is: (path: string, v: unknown) => {
        const [column, key] = path.split('->>');
        filters.push((r) => ((key ? (r[column] as Row | undefined)?.[key] : r[column]) ?? null) === v);
        return q;
      },
      gte: (k: string, v: string | number) => (filters.push((r) => (r[k] as string | number) >= v), q),
      lte: (k: string, v: string | number) => (filters.push((r) => (r[k] as string | number) <= v), q),
      gt: (k: string, v: string | number) => (filters.push((r) => (r[k] as string | number) > v), q),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
      match: (m: Row) => (filters.push((r) => Object.entries(m).every(([k, v]) => r[k] === v)), q),
      contains: () => q,
      // Only "eq", on a column or a JSON key like payload->>meta_message_id.
      filter: (path: string, _op: string, v: unknown) => {
        const [column, key] = path.split('->>');
        filters.push((r) => (key ? (r[column] as Row | undefined)?.[key] : r[column]) === v);
        return q;
      },
      order: (k: string, o?: { ascending?: boolean }) => ((sort = [k, o?.ascending === false ? -1 : 1]), q),
      limit: (n: number) => ((max = n), q),
      delete: () => {
        write = () => {
          const hit = rows.filter((r) => filters.every((f) => f(r)));
          hit.forEach((r) => rows.splice(rows.indexOf(r), 1));
          return hit;
        };
        return q;
      },
      insert: (row: Row) => {
        write = () => {
          const saved: Row = { id: `${name}-${nextId++}`, status: 'open', created_at: new Date().toISOString(), ...row };
          if (name === 'flow_runs') saved.transition_seq ??= 0; // column default
          if (name === 'contacts') saved.phone_normalized = String(row.phone).replace(/\D/g, '');
          rows.push(saved);
          return [saved];
        };
        return q;
      },
      upsert: (row: Row, opts: { ignoreDuplicates?: boolean }) => {
        write = () => {
          const old = rows.find((r) => r.conversation_id === row.conversation_id && r.message_id === row.message_id);
          if (!old) {
            const saved: Row = { id: `${name}-${nextId++}`, created_at: new Date().toISOString(), ...row };
            rows.push(saved);
            return [saved];
          }
          if (opts.ignoreDuplicates) return [];
          Object.assign(old, row);
          return [old];
        };
        return q;
      },
      update: (patch: Row) => {
        write = () => {
          const hit = rows.filter((r) => filters.every((f) => f(r)));
          const taken = (r: Row) =>
            rows.some((o) => o !== r && o.message_id === patch.message_id && o.conversation_id === r.conversation_id);
          if (name === 'messages' && patch.message_id && hit.some(taken)) {
            failed = { code: '23505', message: 'duplicate key value violates unique constraint' };
            return [];
          }
          hit.forEach((r) => Object.assign(r, patch));
          return hit;
        };
        return q;
      },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => ({ data: run()[0] ?? null, error: null }),
      then: (done: (v: { data: Row[]; error: typeof failed }) => unknown) => done({ data: run(), error: failed }),
    };
    return q;
  };
  const files: { path: string; contentType: string; bytes: number }[] = [];
  const storage = {
    from: () => ({
      upload: async (path: string, bytes: Buffer, opts: { contentType: string }) => {
        if (opts.contentType === 'application/zip') return { error: { message: 'mime type application/zip is not supported' } };
        files.push({ path, contentType: opts.contentType, bytes: bytes.length });
        return { error: null };
      },
      createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://signed/${path}` }, error: null }),
    }),
  };
  return { db: { from, rpc, storage } as unknown as SupabaseClient, tables, rpc, files };
}
