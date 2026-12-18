import { NextResponse } from 'next/server';
import { getPool } from '@/lib/server/db';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { prependSignedUrl } from '@/lib/storage';
import { mismatchReason, recommendCandidates } from '@/lib/text-match';

/** 章节展示标签：section_no 已含模块号（如 3.12）→ M3.12；否则 M3.{section_no} */
function chapterLabel(chapter: { module: string; section_no: string; title: string }): string {
  const sec = (chapter.section_no ?? '').trim();
  const head = /^\d/.test(sec) ? `${chapter.module.slice(0, 1)}${sec}` : sec ? `${chapter.module}.${sec}` : chapter.module;
  return `${head} ${chapter.title}`;
}

/** 管理员「待重挂清单」：正文编辑后匹配不上的素材，返回完整上下文供重挂判断 */
export async function GET(_req: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user)) return NextResponse.json({ error: '无权限' }, { status: 403 });

  const { rows: mats } = await getPool().query<{
    id: string;
    chapter_id: string;
    sentence: string;
    word: string;
    file_type: string;
    file_key: string;
    created_at: string;
    module: string | null;
    section_no: string | null;
    title: string | null;
    html: string | null;
  }>(
    `SELECT m.id, m.chapter_id, m.sentence, m.word, m.file_type, m.file_key, m.created_at,
            c.module, c.section_no, c.title, b.html
     FROM materials m
     LEFT JOIN chapters c ON c.id = m.chapter_id
     LEFT JOIN content_blocks b ON b.chapter_id = m.chapter_id
     WHERE m.status = 're_pending'
     ORDER BY m.created_at DESC`,
  );

  if (mats.length === 0) return NextResponse.json({ materials: [] });

  const result = await Promise.all(
    mats.map(async (m) => {
      const deleted = m.module === null || m.section_no === null || m.title === null;
      const currentHtml = m.html ?? '';
      const candidates = deleted ? [] : recommendCandidates(m.word, m.sentence, currentHtml, 3);
      const url = await prependSignedUrl(m.file_key);
      return {
        id: m.id,
        chapter_id: m.chapter_id,
        chapter_deleted: deleted,
        chapter_label: !deleted
          ? chapterLabel({ module: m.module!, section_no: m.section_no!, title: m.title! })
          : `原章节（${m.chapter_id.slice(0, 8)}…）已删除`,
        module: m.module ?? null,
        sentence: m.sentence,
        word: m.word,
        file_type: m.file_type,
        url,
        created_at: m.created_at,
        reason: deleted ? '原章节已删除' : mismatchReason(m.word, m.sentence, currentHtml),
        // 当前正文里与旧句最相关的段落（候选句子），供管理员对照
        current_sentences: deleted ? [] : candidates.map((c) => c.sentence).slice(0, 2),
        candidates,
      };
    }),
  );

  return NextResponse.json({ materials: result });
}
