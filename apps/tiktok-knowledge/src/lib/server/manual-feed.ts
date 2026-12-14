import { createHash, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { MODULES } from '../constants';
import { withTransaction } from './db';

export type Resource = 'version' | 'catalog' | 'chapters' | 'updates';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Authorization' };
const fields = 'c.id, c.module, c.section_no, c.title, c.sort_order, c.is_public';
const ordering = 'COALESCE(array_position($1::text[], c.module::text), 999), c.module, c.sort_order, c.section_no, c.id';
const modules = MODULES.map(m => m.code);
class Problem extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

function credentials(request: Request) {
  const key = process.env.KNOWLEDGE_READ_TOKEN;
  if (!key || key.length < 32 || key === process.env.ADMIN_TOKEN) throw new Problem(503, 'feed_disabled');
  const token = request.headers.get('authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1];
  const digest = (s: string) => createHash('sha256').update(s).digest();
  if (!token || !timingSafeEqual(digest(key), digest(token))) throw new Problem(401, 'unauthorized');
}

function params(url: string, resource: Resource) {
  const q = new URL(url).searchParams;
  const allowed: Record<Resource, string[]> = {
    version: [], catalog: [], chapters: ['id', 'version', 'limit', 'offset'], updates: ['since', 'version', 'limit', 'offset'],
  };
  for (const name of q.keys()) {
    if (!allowed[resource].includes(name) || q.getAll(name).length !== 1) throw new Problem(400, 'invalid_parameter');
  }
  for (const name of ['id', 'version', 'since']) {
    if (q.has(name) && !uuid.test(q.get(name)!)) throw new Problem(400, 'invalid_' + name);
  }
  if (resource === 'updates' && !q.has('since')) throw new Problem(400, 'since_required');
  const number = (name: string, fallback: number, min: number, max: number) => {
    const raw = q.get(name);
    if (raw === null) return fallback;
    if (!/^(0|[1-9]\d*)$/.test(raw) || +raw < min || +raw > max) throw new Problem(400, 'invalid_' + name);
    return +raw;
  };
  const limit = number('limit', 10, 1, 50), offset = number('offset', 0, 0, 2147483647);
  if (offset && !q.has('version')) throw new Problem(400, 'version_required');
  if (q.has('id') && (q.has('offset') || q.has('limit'))) throw new Problem(400, 'invalid_parameter');
  return { id: q.get('id'), version: q.get('version')?.toLowerCase(), since: q.get('since'), limit, offset };
}

async function read(db: PoolClient, resource: Resource, p: ReturnType<typeof params>) {
  // Version, directory, bodies and tombstones must all describe the same database snapshot.
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  const { token: version } = (await db.query<{ token: string }>(
    'SELECT token FROM manual_changes ORDER BY seq DESC LIMIT 1'
  )).rows[0];
  if (p.version && p.version !== version) throw new Problem(409, 'version_changed');
  if (resource === 'version') return { version };
  if (resource === 'catalog') {
    const { rows } = await db.query(`SELECT ${fields} FROM chapters c ORDER BY ${ordering}`, [modules]);
    return { version, modules: MODULES, chapters: rows };
  }
  const { limit, offset } = p;
  if (resource === 'updates') {
    const baseline = await db.query<{ seq: string }>('SELECT seq FROM manual_changes WHERE token = $1', [p.since]);
    const seq = baseline.rows[0]?.seq;
    if (!seq || (await db.query('SELECT 1 FROM manual_changes WHERE seq > $1 AND chapter_id IS NULL LIMIT 1', [seq])).rowCount)
      throw new Problem(410, 'full_sync_required');
    const { rows } = await db.query(`SELECT ids.chapter_id AS id,
        CASE WHEN c.id IS NULL THEN 'delete' ELSE 'upsert' END AS operation
      FROM (SELECT DISTINCT chapter_id FROM manual_changes WHERE seq > $1) ids
      LEFT JOIN chapters c ON c.id = ids.chapter_id ORDER BY ids.chapter_id LIMIT $2 OFFSET $3`, [seq, limit + 1, offset]);
    return { version, changes: rows.slice(0, limit), next_offset: rows.length > limit ? offset + limit : null };
  }
  const { rows } = await db.query(`SELECT ${fields}, COALESCE(b.html, '') AS html,
      b.version AS body_version, b.updated_at FROM chapters c
    LEFT JOIN content_blocks b ON b.chapter_id = c.id WHERE ($2::uuid IS NULL OR c.id = $2)
    ORDER BY ${ordering} LIMIT $3 OFFSET $4`, [modules, p.id, limit + 1, offset]);
  if (p.id && !rows.length) throw new Problem(404, 'chapter_not_found');
  return { version, chapters: rows.slice(0, limit), next_offset: rows.length > limit ? offset + limit : null };
}

export async function manualFeed(request: Request, resource: Resource) {
  try {
    credentials(request);
    const p = params(request.url, resource);
    return Response.json(await withTransaction(db => read(db, resource, p)), { headers });
  } catch (error) {
    const problem = error instanceof Problem ? error : new Problem(503, 'feed_unavailable');
    if (!(error instanceof Problem)) console.error('[manual-feed] Could not read manual', (error as {code?: string})?.code);
    return Response.json({ error: problem.code }, { status: problem.status, headers: {
      ...headers, ...(problem.status === 401 ? { 'WWW-Authenticate': 'Bearer realm="knowledge"' } : {}),
    } });
  }
}
