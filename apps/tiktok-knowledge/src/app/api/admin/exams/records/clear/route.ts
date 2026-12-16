import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/server/db';
import { getCurrentUser, isAdmin } from '@/lib/auth';

/**
 * 管理员清空某成员的全部考核记录（清理测试数据）。
 * body: { userId }
 * 仅删除该成员的 exam_records 行，返回删除条数；不动用户、tier 与题库。
 */
export async function POST(req: Request) {
  const op = await getCurrentUser();
  if (!op || !isAdmin(op)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const userId: string = body.userId;
  if (!userId) return NextResponse.json({ error: '缺少 userId' }, { status: 400 });

  return withTransaction(async db => {
    const member = (await db.query('SELECT id,name FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0];
    if (!member) return NextResponse.json({ error: '成员不存在' }, { status: 404 });
    const count = (await db.query('SELECT count(*)::int AS n FROM exam_records WHERE user_id=$1', [userId])).rows[0].n;
    if (body.expectedCount !== count) return NextResponse.json({ error: '记录数量有变化，请刷新后重新确认' }, { status: 409 });
    const { rows } = await db.query('DELETE FROM exam_records WHERE user_id=$1 RETURNING id,exam_id,status,score', [userId]);
    await db.query("INSERT INTO audit_logs(user_id,action,detail) VALUES($1,'exams_cleared',$2)", [op.id, { target_user_id: userId, count, records: rows }]);
    return NextResponse.json({ ok: true, deleted: rows.length, name: member.name });
  });
}
