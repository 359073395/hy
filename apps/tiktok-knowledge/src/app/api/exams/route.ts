import { getCurrentUser } from '@/lib/auth';
import { EXAM_DEFS, EXAM_MAX_ATTEMPTS } from '@/lib/constants';
import { getPool } from '@/lib/server/db';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: '未登录' }, { status: 401 });
  const { rows } = await getPool().query(`SELECT e.id,e.code,e.name,e.scope,e.pass_score,
    (SELECT COALESCE(sum(quantity),0)::int FROM exam_grants WHERE user_id=$1 AND exam_id=e.id) AS extra,
    (SELECT COALESCE(json_agg(h ORDER BY h.created_at DESC,h.id DESC),'[]') FROM
      (SELECT id,exam_id,status,score,practical_status,started_at,submitted_at,created_at FROM exam_records
       WHERE user_id=$1 AND exam_id=e.id) h) AS history FROM exams e ORDER BY array_position($2::text[], e.code::text)`,
    [user.id, EXAM_DEFS.map(d => d.code)]);
  const exams = rows.map(e => {
    const def = EXAM_DEFS.find(d => d.code === e.code);
    const eligible = !!def && user.tier >= def.requiredTier;
    const max = EXAM_MAX_ATTEMPTS + e.extra;
    const used = e.history.length;
    const record = e.history[0] ?? null;
    const canRetake = eligible && used > 0 && used < max && e.history.every((r: { status: string }) => r.status === 'failed');
    return { ...e, record, eligible, required_tier: def?.requiredTier, target_tier: def?.targetTier,
      used_attempts: used, submitted: e.history.filter((r: { submitted_at: string | null }) => r.submitted_at).length,
      max_attempts: max, max_retries: max - 1, remaining_attempts: Math.max(0, max - used), can_retake: canRetake,
      has_active: !!record && !['passed','failed'].includes(record.status) };
  });
  return Response.json({ exams, tier: user.tier }, { headers: { 'Cache-Control': 'private, no-store' } });
}
