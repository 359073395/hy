import { NextResponse } from 'next/server';
import { getPool } from '@/lib/server/db';
import { getCurrentUser, isAdmin } from '@/lib/auth';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const op = await getCurrentUser();
  if (!op || !isAdmin(op)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const { id } = await ctx.params;
  const pool = getPool();
  const { rows: blockRows } = await pool.query<{ id: string }>(
    'SELECT id FROM content_blocks WHERE chapter_id = $1 LIMIT 1',
    [id],
  );
  const block = blockRows[0];

  if (!block) return NextResponse.json({ snapshots: [] });
  const { rows } = await pool.query(
    `SELECT id, version, html, created_at
     FROM content_snapshots WHERE content_block_id = $1
     ORDER BY version DESC LIMIT 100`,
    [block.id],
  );
  return NextResponse.json({ snapshots: rows });
}