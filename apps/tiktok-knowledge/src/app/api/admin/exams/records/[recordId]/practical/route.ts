import { NextResponse } from 'next/server';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { EXAM_DEFS } from '@/lib/constants';
import { withTransaction } from '@/lib/server/db';
import { lockExamRecord, ExamError } from '@/lib/server/exams';

export async function POST(req: Request, ctx: { params: Promise<{ recordId: string }> }) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user)) return NextResponse.json({ error: '无权限' }, { status: 403 });
  const { recordId } = await ctx.params;
  const body = await req.json().catch(() => null) as { status?: string } | null;
  const practical = body?.status;
  if (practical !== 'passed' && practical !== 'failed') return NextResponse.json({ error: '判定结果无效' }, { status: 400 });
  try {
    const result = await withTransaction(async (db) => {
      const member = (await db.query(`SELECT u.id,u.tier,e.code FROM users u JOIN exam_records r ON r.user_id=u.id
        JOIN exams e ON e.id=r.exam_id WHERE r.id=$1 FOR UPDATE OF u`, [recordId])).rows[0];
      const record = await lockExamRecord(db, recordId);
      if (['passed', 'failed'].includes(record.status) && record.practical_status === practical) return { ok: true, status: record.status, practical_status: practical };
      if (record.status !== 'obj_passed') throw new ExamError('该考核未处于待判定状态', 409);
      await db.query('UPDATE exam_records SET status=$2,practical_status=$2,official_passed=$3 WHERE id=$1', [recordId, practical, practical === 'passed']);
      const def = EXAM_DEFS.find(e => e.code === member.code);
      const before = member.tier;
      // Never let an old, out-of-sequence paper undo an explicit restriction.
      const after = practical === 'passed' && def && before >= def.requiredTier && before < def.targetTier ? def.targetTier : before;
      if (after !== before) await db.query('UPDATE users SET tier=$2 WHERE id=$1', [record.user_id, after]);
      await db.query("INSERT INTO audit_logs(user_id,action,detail) VALUES($1,'exam_judged',$2)", [user.id, { target_user_id: record.user_id, recordId, examId: record.exam_id, status: practical, before, after }]);
      return { ok: true, status: practical, practical_status: practical, tier: after, message: `${practical === 'passed' ? '考核通过' : '未通过'}，学习权限${before === after ? '保留' : '提升至'} ${after}` };
    });
    return NextResponse.json(result);
  } catch (error) {
    console.error('[exam-judge]', error);
    return NextResponse.json({ error: error instanceof ExamError ? error.message : '判定失败' }, { status: error instanceof ExamError ? error.status : 500 });
  }
}
