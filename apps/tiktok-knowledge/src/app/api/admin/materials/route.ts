import { NextResponse } from 'next/server';
import { getPool } from '@/lib/server/db';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { prependSignedUrl } from '@/lib/storage';

export const dynamic = 'force-dynamic';

/** 后台「素材管理」总览：管理员/超管可看全部素材（含已挂/待重挂），附上传人、章节、签名 URL。 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: '未登录' }, { status: 401 });
  if (!isAdmin(user)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const pool = getPool();
  const { rows: materials } = await pool.query<{
    id: string;
    chapter_id: string;
    sentence: string;
    word: string;
    file_key: string;
    file_type: string;
    file_name: string | null;
    file_size: number | null;
    status: string;
    created_at: string;
    chapter_module: string | null;
    chapter_section_no: string | null;
    chapter_title: string | null;
    uploader_name: string | null;
  }>(
    `SELECT m.id, m.chapter_id, m.sentence, m.word, m.file_key, m.file_type,
            m.file_name, m.file_size, m.status, m.created_at,
            c.module AS chapter_module, c.section_no AS chapter_section_no, c.title AS chapter_title,
            u.name AS uploader_name
     FROM materials m
     LEFT JOIN chapters c ON c.id = m.chapter_id
     LEFT JOIN users u ON u.id = m.uploader_id
     ORDER BY m.created_at DESC`,
  );

  const list = await Promise.all(
    materials.map(async (m) => {
      const hasChapter = m.chapter_title !== null;
      const url = await prependSignedUrl(m.file_key);
      return {
        id: m.id,
        chapter_id: m.chapter_id,
        chapter_deleted: !hasChapter,
        chapter_label: hasChapter ? `${m.chapter_section_no} ${m.chapter_title}` : '（章节已删除）',
        chapter_module: m.chapter_module ?? null,
        word: m.word,
        sentence: m.sentence,
        file_type: m.file_type,
        file_name: m.file_name ?? null,
        file_size: m.file_size ?? 0,
        url,
        uploader_name: m.uploader_name ?? '未知用户',
        status: m.status,
        created_at: m.created_at,
      };
    }),
  );

  const stats = {
    total: list.length,
    active: list.filter((m) => m.status === 'active').length,
    re_pending: list.filter((m) => m.status === 're_pending').length,
  };

  return NextResponse.json({ materials: list, stats });
}
