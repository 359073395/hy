import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/server/db';
import { getCurrentUser, isAdmin } from '@/lib/auth';

/**
 * 管理员删除单条考核记录（用于清理测试/误考产生的杂乱记录）。
 * 仅删除该 exam_records 行，不改动用户 tier、不影响题库。
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ recordId: string }> }) {
  const op = await getCurrentUser();
  if (!op || !isAdmin(op)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const { recordId } = await ctx.params;
  return withTransaction(async db => {
    await db.query('SELECT id FROM users WHERE id=(SELECT user_id FROM exam_records WHERE id=$1) FOR UPDATE', [recordId]);
    const record = (await db.query('DELETE FROM exam_records WHERE id=$1 RETURNING user_id,exam_id,status,score', [recordId])).rows[0];
    if (!record) return NextResponse.json({ error: '记录不存在' }, { status: 404 });
    await db.query("INSERT INTO audit_logs(user_id,action,detail) VALUES($1,'exam_deleted',$2)", [op.id, { target_user_id: record.user_id, recordId, ...record }]);
    return NextResponse.json({ ok: true, deleted: 1 });
  });
}
