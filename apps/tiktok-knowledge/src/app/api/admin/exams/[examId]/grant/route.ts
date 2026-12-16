import { z } from 'zod';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { grantAttempts, ExamError } from '@/lib/server/exams';

const schema = z.object({ userId: z.string().uuid(), requestId: z.string().uuid(), quantity: z.number().int().min(1).max(10), reason: z.string().trim().min(1).max(300) });
export async function POST(req: Request, ctx: { params: Promise<{ examId: string }> }) {
  const actor = await getCurrentUser();
  if (!actor || !isAdmin(actor)) return Response.json({ error: '无权限' }, { status: 403 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: '请选择成员，填写原因和追加数量（1–10 次）' }, { status: 400 });
  const { userId, requestId, quantity, reason } = parsed.data;
  try { return Response.json(await grantAttempts((await ctx.params).examId, userId, actor.id, requestId, quantity, reason)); }
  catch (e) {
    if (e instanceof ExamError) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
