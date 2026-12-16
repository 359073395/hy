import type { PoolClient } from 'pg';
import { EXAM_DEFS, EXAM_MAX_ATTEMPTS } from '@/lib/constants';
import { flattenPicked, pickExamQuestions } from '@/lib/exam-utils';
import { withTransaction } from '@/lib/server/db';

export interface ExamQuestion {
  id: string;
  qtype: string;
  question_text: string;
  options: string[] | null;
  answer: string | null;
  explanation: string | null;
  sort_order: number;
}

export interface ExamRecord {
  id: string;
  exam_id: string;
  user_id: string;
  status: string;
  score: number | null;
  practical_status: string;
  answers: Record<string, string> | null;
  started_at: string | null;
  question_snapshot: ExamQuestion[] | null;
}

export class ExamError extends Error {
  constructor(message: string, public status: number = 400) { super(message); }
}

export async function lockExamRecord(db: PoolClient, id: string) {
  const found = await db.query<ExamRecord>('SELECT id,exam_id,user_id,status,score,practical_status,answers,started_at,question_snapshot FROM exam_records WHERE id=$1 FOR UPDATE', [id]);
  if (!found.rows[0]) throw new ExamError('考核记录不存在', 404);
  return found.rows[0];
}

export async function snapshotQuestions(db: PoolClient, record: ExamRecord): Promise<ExamQuestion[]> {
  if (record.question_snapshot) return record.question_snapshot;
  const questions = await db.query<ExamQuestion>('SELECT id,qtype,question_text,options,answer,explanation,sort_order FROM questions WHERE exam_id=$1 ORDER BY sort_order,id', [record.exam_id]);
  const sampled = flattenPicked(pickExamQuestions(questions.rows, record.id));
  if (!sampled.some((q) => q.qtype !== 'practical') || !sampled.some((q) => q.qtype === 'practical')) throw new ExamError('题库需要至少包含客观题和简述题，请先导入题库');
  await db.query('UPDATE exam_records SET question_snapshot=$2 WHERE id=$1', [record.id, JSON.stringify(sampled)]);
  return sampled;
}

async function allocation(db: PoolClient, userId: string, examId: string) {
  const user = (await db.query('SELECT tier,status,role FROM users WHERE id=$1 FOR UPDATE', [userId])).rows[0];
  if (!user) throw new ExamError('成员不存在', 404);
  if (user.status !== 'active' || user.role !== 'employee') throw new ExamError('请选择在职员工');
  const exam = (await db.query('SELECT code FROM exams WHERE id=$1', [examId])).rows[0];
  const def = EXAM_DEFS.find(e => e.code === exam?.code);
  if (!def) throw new ExamError('考核不存在', 404);
  if (user.tier < def.requiredTier) throw new ExamError(`请先解锁 ${def.requiredTier} 教材，或请管理员手动授权`);
  const { rows } = await db.query<ExamRecord>('SELECT id,status FROM exam_records WHERE user_id=$1 AND exam_id=$2', [userId, examId]);
  if (rows.some(r => r.status === 'passed')) throw new ExamError('该考核已经通过');
  if (rows.some(r => r.status !== 'failed')) throw new ExamError('已有进行中或待判定的考核，请先完成');
  const extra = (await db.query('SELECT COALESCE(sum(quantity),0)::int AS n FROM exam_grants WHERE user_id=$1 AND exam_id=$2', [userId, examId])).rows[0].n;
  return { used: rows.length, max: EXAM_MAX_ATTEMPTS + extra };
}

export async function grantAttempts(examId: string, userId: string, actor: string, requestId: string, quantity: number, reason: string) {
  return withTransaction(async db => {
    await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
    const prior = (await db.query('SELECT * FROM exam_grants WHERE id=$1', [requestId])).rows[0];
    if (prior) {
      if (prior.user_id !== userId || prior.exam_id !== examId || prior.granted_by !== actor || prior.reason !== reason || prior.quantity !== quantity)
        throw new ExamError('追加请求与原操作不一致', 409);
      return { ok: true, repeated: true };
    }
    const { used, max } = await allocation(db, userId, examId);
    if (used < max) throw new ExamError('尚有可用机会，无需追加');
    await db.query('INSERT INTO exam_grants(id,user_id,exam_id,granted_by,quantity,reason) VALUES($1,$2,$3,$4,$5,$6)', [requestId,userId,examId,actor,quantity,reason]);
    await db.query("INSERT INTO audit_logs(user_id,action,detail) VALUES($1,'exam_granted',$2)", [actor, { target_user_id: userId, examId, requestId, quantity, reason, before: max, after: max + quantity }]);
    return { ok: true, max_attempts: max + quantity };
  });
}

export async function createAttempt(examId: string, userId: string, assignedBy?: string) {
  return withTransaction(async db => {
    const { used, max } = await allocation(db, userId, examId);
    if (!assignedBy && !used) throw new ExamError('首考由管理员安排', 403);
    if (used >= max) throw new ExamError(`考核机会已用完（共${max}次），请联系管理员追加`);
    const record = (await db.query<ExamRecord>("INSERT INTO exam_records(exam_id,user_id,status) VALUES($1,$2,'pending') RETURNING *", [examId, userId])).rows[0];
    await snapshotQuestions(db, record);
    await db.query('INSERT INTO audit_logs(user_id,action,detail) VALUES($1,$2,$3)', [assignedBy ?? userId, assignedBy ? 'exam_assigned' : 'exam_retake', { target_user_id: userId, examId, recordId: record.id, attempt: used + 1 }]);
    return { record: { id: record.id, status: record.status }, used_attempts: used + 1, max_attempts: max };
  });
}

/** Capture legacy attempts before editing the bank they were issued from. */
export async function freezeLegacyExamRecords(db: PoolClient, examId: string) {
  const legacy = await db.query<{ id: string }>('SELECT id FROM exam_records WHERE exam_id=$1 AND question_snapshot IS NULL FOR UPDATE', [examId]);
  if (!legacy.rows.length) return;
  const original = await db.query<ExamQuestion>('SELECT id,qtype,question_text,options,answer,explanation,sort_order FROM questions WHERE exam_id=$1 ORDER BY sort_order,id', [examId]);
  for (const record of legacy.rows) {
    const snapshot = flattenPicked(pickExamQuestions(original.rows, record.id));
    await db.query('UPDATE exam_records SET question_snapshot=$2 WHERE id=$1', [record.id, JSON.stringify(snapshot)]);
  }
}
