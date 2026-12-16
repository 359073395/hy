import { NextResponse } from 'next/server';
import { withTransaction } from '@/lib/server/db';
import { type ExamQuestion } from '@/lib/server/exams';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { pickExamQuestions } from '@/lib/exam-utils';

/**
 * 我的考核记录。
 * 管理员可带 ?all=1 查看全体成绩。
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: '未登录' }, { status: 401 });

  const url = new URL(req.url);
  const all = url.searchParams.get('all') === '1';
  const admin = all && isAdmin(user);
  const pending = admin && url.searchParams.get('pending') === '1';
  const pageSize = 50;
  const requested = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '', 10) || 1);
  return withTransaction(async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const counts = admin ? (await db.query(`SELECT user_id,count(*)::int AS n,
      count(*) FILTER(WHERE status='obj_passed')::int AS pending FROM exam_records GROUP BY user_id`)).rows : [];
    const pendingCount = counts.reduce((sum, c) => sum + c.pending, 0);
    const total = pending ? pendingCount : counts.reduce((sum,c) => sum + c.n, 0);
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requested, pages);
    const { rows } = await db.query(`SELECT r.id,r.exam_id,r.user_id,r.status,r.score,r.practical_status,r.started_at,r.submitted_at,r.created_at,
      json_build_object('code',e.code,'name',e.name) AS exams, json_build_object('name',u.name) AS users,
      CASE WHEN $1 AND r.status='obj_passed' THEN r.answers END AS answers,
      CASE WHEN $1 AND r.status='obj_passed' THEN r.question_snapshot END AS snapshot
      FROM exam_records r JOIN exams e ON e.id=r.exam_id JOIN users u ON u.id=r.user_id
      WHERE ($1 OR r.user_id=$2) AND (NOT $3 OR r.status='obj_passed')
      ORDER BY ($1 AND r.status='obj_passed') DESC,r.created_at DESC,r.id DESC LIMIT $4 OFFSET $5`,
    [admin, user.id, pending, admin ? pageSize : null, (page - 1) * pageSize]);
    const missing = rows.filter(r => admin && r.status === 'obj_passed' && !r.snapshot).map(r => r.exam_id);
    const fallback = missing.length ? (await db.query('SELECT * FROM questions WHERE exam_id=ANY($1::uuid[]) ORDER BY sort_order,id', [missing])).rows : [];
    const records = rows.map(({ snapshot, answers, ...r }) => {
      if (!admin || r.status !== 'obj_passed') return r;
      const bank = fallback.filter(q => q.exam_id === r.exam_id);
      const q = snapshot?.find((q: ExamQuestion) => q.qtype === 'practical') ??
        bank.find(q => q.qtype === 'practical' && Object.hasOwn(answers ?? {}, q.id)) ?? pickExamQuestions(bank, r.id).practical[0];
      return { ...r, practical_question: q?.question_text, practical_reference: q?.explanation, practical_answer: answers?.[q?.id] ?? '' };
    });
    return NextResponse.json({ records, ...(admin ? { page, pages, total, pendingCount, byUser: Object.fromEntries(counts.map(c => [c.user_id,c.n])) } : {}) });
  });
}
