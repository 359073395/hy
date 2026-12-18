import { NextResponse } from 'next/server';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { getPool } from '@/lib/server/db';

/**
 * 管理员查看某考试的完整题库（含正确答案与解析/参考答案）。
 * 仅 super_admin/admin 可访问；按 sort_order 升序返回。
 */
export async function GET(req: Request) {
  const op = await getCurrentUser();
  if (!op || !isAdmin(op)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const examId = searchParams.get('examId');
  if (!examId) return NextResponse.json({ error: '缺少 examId 参数' }, { status: 400 });

  const pool = getPool();
  const [questionsRes, totals] = await Promise.all([
    pool.query(
      `SELECT id, exam_id, qtype, question_text, options, answer, explanation, sort_order
       FROM questions WHERE exam_id = $1 ORDER BY sort_order ASC`,
      [examId],
    ),
    pool.query<{ exams: number; questions: number }>(`SELECT
      (SELECT count(*)::int FROM exams) AS exams,
      (SELECT count(*)::int FROM questions) AS questions`),
  ]);

  return NextResponse.json({ questions: questionsRes.rows, summary: totals.rows[0] }, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
