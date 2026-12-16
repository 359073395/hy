import { getCurrentUser, canReadModule } from '@/lib/auth';
import { getPool } from '@/lib/server/db';
import { z } from 'zod';

// Live reads only. No shared feed token or client-supplied identity can grant employee access.
export async function GET(req: Request) {
  const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: '未登录' }, { status: 401, headers });
  const params = new URL(req.url).searchParams;
  const id = params.get('id');
  if ([...params.keys()].some(key => key !== 'id') || params.size > 1 || (id !== null && !z.string().uuid().safeParse(id).success))
    return Response.json({ error: '仅支持章节 id' }, { status: 400, headers });
  const { rows } = await getPool().query(`SELECT c.id,c.module,c.section_no,c.title,c.is_public,
    CASE WHEN $1::uuid IS NOT NULL THEN b.html END AS html FROM chapters c
    LEFT JOIN content_blocks b ON b.chapter_id=c.id WHERE $1 IS NULL OR c.id=$1 ORDER BY c.sort_order,c.id`, [id]);
  const chapters = rows.filter(c => canReadModule(c.module, c.is_public, user, c.id));
  if (id && !chapters.length) return Response.json({ error: '章节不可用' }, { status: 404, headers });
  return Response.json({ chapters }, { headers });
}
