import { getCurrentUser, canReadModule } from '@/lib/auth';
import { withTransaction } from '@/lib/server/db';
import { z } from 'zod';

export async function PUT(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: '未登录' }, { status: 401 });
  const parsed = z.object({ chapterId: z.string().uuid(), completed: z.boolean() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: '无效的学习记录' }, { status: 400 });
  const { chapterId, completed } = parsed.data;
  return withTransaction(async db => {
    const c = (await db.query('SELECT module,is_public FROM chapters WHERE id=$1 FOR SHARE', [chapterId])).rows[0];
    if (!c || !canReadModule(c.module, c.is_public, user, chapterId)) return Response.json({ error: '未解锁此章节' }, { status: 403 });
    await db.query(completed ? 'INSERT INTO chapter_progress(user_id,chapter_id) VALUES($1,$2) ON CONFLICT DO NOTHING'
      : 'DELETE FROM chapter_progress WHERE user_id=$1 AND chapter_id=$2', [user.id, chapterId]);
    return Response.json({ completed });
  });
}
