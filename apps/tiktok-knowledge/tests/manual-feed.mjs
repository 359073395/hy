// Run against a disposable instance. Write fixtures through the same DB role as the editor.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const base = process.env.TEST_URL || 'http://127.0.0.1:8791';
const key = process.env.KNOWLEDGE_READ_TOKEN;
assert.ok(key?.length >= 32);
const ids = [randomUUID(), randomUUID()];
async function sql(statement) {
  const text = `BEGIN; SET LOCAL ROLE knowledge_api; ${statement}; COMMIT;`;
  if (process.env.PGDATABASE_URL) {
    const db = new pg.Client({ connectionString: process.env.PGDATABASE_URL });
    await db.connect();
    try { await db.query(text); } finally { await db.end(); }
  } else {
    const r = spawnSync('docker', ['compose', 'exec', '-T', 'db', 'psql', '-U', 'knowledge', '-d', 'knowledge', '-v', 'ON_ERROR_STOP=1'], {input: text, encoding: 'utf8'});
    assert.equal(r.status, 0, r.stderr);
  }
}
async function get(suffix, status = 200, auth = key) {
  const res = await fetch(`${base}/api/knowledge/${suffix}`, { headers: auth ? {Authorization: `Bearer ${auth}`} : {} });
  assert.equal(res.status, status, suffix);
  assert.match(res.headers.get('cache-control'), /no-store/);
  return res.json();
}
try {
  for (const path of ['catalog', 'chapters', 'version', 'updates']) await get(path, 401, '');
  await get('version', 401, process.env.ADMIN_TOKEN);
  assert.equal((await fetch(`${base}/api/knowledge/chapters`, { method: 'POST', headers: {Authorization: `Bearer ${key}`} })).status, 405);
  const since = (await get('version')).version;
  assert.deepEqual((await get(`updates?since=${since}`)).changes, []);
  await sql(`INSERT INTO chapters(id,module,section_no,title) VALUES ('${ids[0]}','M1','feed-a','同步测试甲'),('${ids[1]}','M2','feed-b','同步测试乙');
    INSERT INTO content_blocks(chapter_id,html) VALUES ('${ids[0]}','<p>正文甲</p>')`);
  const catalog = await get('catalog');
  assert.notEqual(catalog.version, since);
  const entry = catalog.chapters.find(c => c.id === ids[0]);
  assert.equal(entry.title, '同步测试甲');
  assert.deepEqual(Object.keys(entry).sort(), ['id','is_public','module','section_no','sort_order','title']);
  assert.equal((await get(`chapters?id=${ids[0]}&version=${catalog.version}`)).chapters[0].html, '<p>正文甲</p>');
  assert.equal((await get(`chapters?id=${ids[1]}`)).chapters[0].html, '');
  const first = await get(`updates?since=${since}&limit=1`);
  const second = await get(`updates?since=${since}&limit=1&offset=${first.next_offset}&version=${first.version}`);
  assert.deepEqual([...first.changes, ...second.changes].map(i => i.id).sort(), [...ids].sort());
  assert.equal(second.next_offset, null);
  const page = await get('chapters?limit=1');
  assert.equal(page.next_offset, 1);
  assert.notEqual(page.chapters[0].id, (await get(`chapters?limit=1&offset=1&version=${page.version}`)).chapters[0].id);
  await sql(`UPDATE chapters SET title='改标题',sort_order=10 WHERE id='${ids[0]}'`);
  const renamed = (await get('version')).version;
  assert.notEqual(renamed, first.version);
  await sql(`UPDATE content_blocks SET html='<table><tr><td>新正文</td></tr></table>' WHERE chapter_id='${ids[0]}'`);
  const edited = (await get('version')).version;
  assert.notEqual(edited, renamed);
  await sql(`DELETE FROM chapters WHERE id='${ids[1]}'`);
  assert.equal((await get(`chapters?id=${ids[0]}&version=${renamed}`, 409)).error, 'version_changed');
  await get(`chapters?id=${ids[1]}`, 404);
  const delta = await get(`updates?since=${first.version}`);
  assert.deepEqual(Object.fromEntries(delta.changes.map(i => [i.id,i.operation])), { [ids[0]]: 'upsert', [ids[1]]: 'delete' });
  const changed = (await get(`chapters?id=${ids[0]}&version=${delta.version}`)).chapters[0];
  assert.equal(changed.title, '改标题');
  assert.match(changed.html, /<td>新正文<\/td>/);
  await get('updates', 400);
  await get('chapters?offset=1', 400);
  await get('chapters?limit=5000', 400);
  await get('updates?since=bad', 400);
  assert.equal((await get(`updates?since=${randomUUID()}`, 410)).error, 'full_sync_required');
  console.log('PASS: manual-only auth, directory, full sync, version pinning, paged deltas, edits, deletion, stale/foreign cursors and rejected writes');
} finally {
  await sql(`DELETE FROM chapters WHERE id IN ('${ids[0]}','${ids[1]}')`);
}
