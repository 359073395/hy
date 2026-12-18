import { getPool, withTransaction } from '@/lib/server/db';
import { NextResponse } from 'next/server';
import { getCurrentUser, hashToken, isAdmin, isSuperAdmin } from '@/lib/auth';
import { deleteUserWithCascade, clearCustomToken, setMemberToken } from '@/lib/server/bootstrap-utils';
import { validateMemberToken } from '@/lib/passphrase';

const VALID_TIERS = ['M2', 'M4', 'M6', 'M8'];
const VALID_ROLES = ['employee', 'admin', 'super_admin'];

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const op = await getCurrentUser();
  if (!op || !isAdmin(op)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: '请求资料格式无效' }, { status: 400 });
  if (Object.hasOwn(body, 'tokenKind') || Object.hasOwn(body, 'newPass') || Object.hasOwn(body, 'confirm')) {
    if (!isSuperAdmin(op)) return NextResponse.json({ error: '仅超管可修改成员密令' }, { status: 403 });
    if (!['original', 'custom'].includes(body.tokenKind) || typeof body.newPass !== 'string' || typeof body.confirm !== 'string'
      || Object.keys(body).some(key => !['tokenKind', 'newPass', 'confirm'].includes(key))) {
      return NextResponse.json({ error: '请提供密令类型、新密令和确认密令，密令修改需单独提交' }, { status: 400 });
    }
    const token = body.newPass.trim();
    if (!token) return NextResponse.json({ error: '请输入新密令' }, { status: 400 });
    if (token !== body.confirm.trim()) return NextResponse.json({ error: '两次输入的密令不一致' }, { status: 400 });
    const validation = validateMemberToken(token, body.tokenKind, '');
    if (validation) return NextResponse.json({ error: validation }, { status: 400 });
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return NextResponse.json({ error: '成员ID格式无效' }, { status: 400 });
    const ip = (req.headers.get('x-forwarded-for')?.split(',')[0] ?? req.headers.get('x-real-ip') ?? '').trim();
    const result = await setMemberToken(id, body.tokenKind, token, hashToken(token), op.id, ip);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ ok: true, tokenKind: body.tokenKind, message: '成员密令已更新' });
  }
  // Role and tier checks run under the same row lock as the write.
  // 管理员一键清空该成员的自定义密令（重置后仅原始密令可用）
  if (body.clearCustom === true) {
    const { rows } = await getPool().query<{ role: string }>('SELECT role FROM users WHERE id = $1 LIMIT 1', [id]);
    const target = rows[0];
    if (!target || (target.role !== 'employee' && !isSuperAdmin(op))) return NextResponse.json({ error: '无权限' }, { status: 403 });
    const res = await clearCustomToken(id, op.id);
    if (!res.ok) return NextResponse.json({ error: `重置失败：${res.error ?? '未知错误'}` }, { status: 500 });
    return NextResponse.json({ ok: true, clearedCustom: true });
  }

  const patch: Record<string, unknown> = {};
  if (typeof body.status === 'string' && ['active', 'disabled'].includes(body.status)) patch.status = body.status;
  if (VALID_TIERS.includes(body.tier)) patch.tier = body.tier;
  if (typeof body.name === 'string' && body.name.trim() && body.name.trim().length <= 128) patch.name = body.name.trim();
  if (VALID_ROLES.includes(body.role)) patch.role = body.role;

  // 变更 admin/super_admin 角色仅超管
  if (body.role && (body.role === 'admin' || body.role === 'super_admin') && !isSuperAdmin(op)) {
    return NextResponse.json({ error: '仅超管可调整管理员角色' }, { status: 403 });
  }
  // 超管不能把自己降级/停用（防止失去最后控制）
  if (id === op.id && (patch.status === 'disabled' || (patch.role && patch.role !== 'super_admin'))) {
    return NextResponse.json({ error: '不能停用或降级当前超管账户' }, { status: 400 });
  }

  if (body.revokeLegacy === true) patch.legacy_chapters = [];
  if (Object.keys(patch).length === 0) return NextResponse.json({ error: '无有效字段' }, { status: 400 });
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
  if ((patch.tier || patch.legacy_chapters) && !reason) return NextResponse.json({ error: '请填写授权或调整原因' }, { status: 400 });
  return withTransaction(async db => {
    const before = (await db.query('SELECT role,tier,status,legacy_chapters FROM users WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!before) return NextResponse.json({ error: '成员不存在' }, { status: 404 });
    if (before.role !== 'employee' && !isSuperAdmin(op)) return NextResponse.json({ error: '无权限' }, { status: 403 });
    const keys = Object.keys(patch); // Only the explicitly validated fields above.
    const after = (await db.query(`UPDATE users SET ${keys.map((k,i) => `${k}=$${i+2}`).join(',')}
      WHERE id=$1 RETURNING role,tier,status,legacy_chapters`, [id, ...Object.values(patch)])).rows[0];
    if (patch.status === 'disabled') await db.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    await db.query("INSERT INTO audit_logs(user_id,action,detail) VALUES($1,'member_changed',$2)", [op.id, { target_user_id: id, before, after, reason, fields: keys }]);
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const op = await getCurrentUser();
  if (!op || !isAdmin(op)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const { id } = await ctx.params;
  const { rows } = await getPool().query<{ id: string; role: string; token_hash: string | null }>(
    'SELECT id, role, token_hash FROM users WHERE id = $1 LIMIT 1',
    [id],
  );
  const target = rows[0];
  if (!target) return NextResponse.json({ error: '成员不存在' }, { status: 404 });

  // 删除 admin/super_admin 仅超管
  if ((target.role === 'admin' || target.role === 'super_admin') && !isSuperAdmin(op)) {
    return NextResponse.json({ error: '仅超管可删除管理员' }, { status: 403 });
  }
  if (id === op.id) return NextResponse.json({ error: '不能删除当前账户' }, { status: 400 });

  // 级联清理全部外键引用 + 删账号 + 记录墓碑（防引导重新补齐）
  const result = await deleteUserWithCascade(id, target.token_hash ?? '');
  if (!result.ok) {
    return NextResponse.json({ error: `删除失败：${result.error ?? '未知错误'}` }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
