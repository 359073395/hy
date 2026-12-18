import { NextResponse } from 'next/server';
import { getPool } from '@/lib/server/db';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { recommendCandidates } from '@/lib/text-match';

function chapterLabel(chapter: { module: string; section_no: string; title: string }): string {
  const sec = (chapter.section_no ?? '').trim();
  const head = /^\d/.test(sec) ? `${chapter.module.slice(0, 1)}${sec}` : sec ? `${chapter.module}.${sec}` : chapter.module;
  return `${head} ${chapter.title}`;
}

/**
 * 待重挂素材 → 推荐挂接候选。
 * 返回目标章节与 1~3 个推荐新词候选（含所在句子、得分），前端在手册页高亮供点击挂接。
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const { id } = await ctx.params;
  const { rows } = await getPool().query<{
    id: string;
    chapter_id: string;
    sentence: string;
    word: string;
    file_type: string;
    status: string;
    module: string | null;
    section_no: string | null;
    title: string | null;
    html: string | null;
  }>(
    `SELECT m.id, m.chapter_id, m.sentence, m.word, m.file_type, m.status,
            c.module, c.section_no, c.title, b.html
     FROM materials m
     LEFT JOIN chapters c ON c.id = m.chapter_id
     LEFT JOIN content_blocks b ON b.chapter_id = m.chapter_id
     WHERE m.id = $1
     LIMIT 1`,
    [id],
  );
  const mat = rows[0];
  if (!mat) return NextResponse.json({ error: '素材不存在' }, { status: 404 });

  if (mat.module === null || mat.section_no === null || mat.title === null) {
    return NextResponse.json({
      chapter_deleted: true,
      chapter_id: mat.chapter_id,
      candidates: [],
      old_word: mat.word,
      old_sentence: mat.sentence,
    });
  }

  const candidates = recommendCandidates(mat.word, mat.sentence, mat.html ?? '', 3);
  return NextResponse.json({
    chapter_deleted: false,
    chapter_id: mat.chapter_id,
    chapter_label: chapterLabel({ module: mat.module, section_no: mat.section_no, title: mat.title }),
    old_word: mat.word,
    old_sentence: mat.sentence,
    file_type: mat.file_type,
    status: mat.status,
    candidates,
  });
}
