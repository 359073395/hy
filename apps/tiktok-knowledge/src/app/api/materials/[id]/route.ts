import { NextResponse } from 'next/server';
import { getPool } from '@/lib/server/db';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { deleteObject } from '@/lib/storage';

/** 删除素材：仅 super_admin / admin */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: '未登录' }, { status: 401 });
  if (!isAdmin(user)) return NextResponse.json({ error: '无权限，仅管理员可删除素材' }, { status: 403 });

  const { id } = await ctx.params;
  const pool = getPool();
  const { rows } = await pool.query<{ id: string; uploader_id: string | null; file_key: string }>(
    'DELETE FROM materials WHERE id = $1 RETURNING id, uploader_id, file_key',
    [id],
  );
  const m = rows[0];
  if (!m) return NextResponse.json({ error: '素材不存在' }, { status: 404 });
  await deleteObject(m.file_key);
  return NextResponse.json({ ok: true });
}