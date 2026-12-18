import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getCurrentUser, canReadModule } from '@/lib/auth';
import { getModuleAccess } from '@/lib/module-access';
import { prependSignedUrl } from '@/lib/storage';
import { getPool } from '@/lib/server/db';
import { MODULES } from '@/lib/constants';

const MODULE_ORDER = new Map(MODULES.map((m, i) => [m.code, i]));

interface ChapterRow {
  id: string;
  module: string;
  section_no: string;
  title: string;
  sort_order: number;
  is_public: boolean;
}

interface BlockRow {
  chapter_id: string;
  html: string;
  version: number;
  updated_at: string | null;
}

interface MaterialRow {
  id: string;
  chapter_id: string;
  sentence: string;
  word: string;
  file_key: string;
  file_type: string;
}

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: '未登录' }, { status: 401 });

  const pool = getPool();

  const [chaptersRes, fingerprintRes] = await Promise.all([
    pool.query<ChapterRow>(
      'SELECT id, module, section_no, title, sort_order, is_public FROM chapters ORDER BY sort_order',
    ),
    pool.query<{
      manual_token: string | null;
      mat_count: number;
      mat_latest: string | null;
      prog_count: number;
      prog_latest: string | null;
    }>(
      `SELECT
        (SELECT token::text FROM manual_changes ORDER BY seq DESC LIMIT 1) AS manual_token,
        (SELECT count(*)::int FROM materials WHERE status = 'active') AS mat_count,
        (SELECT max(created_at)::text FROM materials WHERE status = 'active') AS mat_latest,
        (SELECT count(*)::int FROM chapter_progress WHERE user_id = $1) AS prog_count,
        (SELECT max(completed_at)::text FROM chapter_progress WHERE user_id = $1) AS prog_latest`,
      [user.id],
    ),
  ]);

  const chapters = chaptersRes.rows;
  const fp = fingerprintRes.rows[0];
  const etagHash = createHash('sha256')
    .update(JSON.stringify([
      user.id,
      user.role,
      user.tier,
      user.legacy_chapters ?? [],
      fp?.manual_token ?? '',
      fp?.mat_count ?? 0,
      fp?.mat_latest ?? '',
      fp?.prog_count ?? 0,
      fp?.prog_latest ?? '',
    ]))
    .digest('base64url');
  const etag = `"${etagHash}"`;
  const headers = {
    'Cache-Control': 'private, no-cache',
    Vary: 'Cookie',
    ETag: etag,
  };
  const ifNoneMatch = req.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)) {
    return new NextResponse(null, { status: 304, headers });
  }

  // 锁定章节：仅查询当前员工可见章节的正文与素材，不向 Node 内存加载未解锁章节
  const visible = chapters.filter((c) => canReadModule(c.module, c.is_public, user, c.id));
  visible.sort((a, b) => {
    const ma = MODULE_ORDER.get(a.module) ?? 99;
    const mb = MODULE_ORDER.get(b.module) ?? 99;
    if (ma !== mb) return ma - mb;
    return (a.sort_order ?? 0) - (b.sort_order ?? 0);
  });

  const visibleIds = visible.map((c) => c.id);
  const [blocksRes, materialsRes, progressRes] = await Promise.all([
    visibleIds.length
      ? pool.query<BlockRow>(
          'SELECT chapter_id, html, version, updated_at FROM content_blocks WHERE chapter_id = ANY($1::uuid[])',
          [visibleIds],
        )
      : Promise.resolve({ rows: [] as BlockRow[] }),
    visibleIds.length
      ? pool.query<MaterialRow>(
          `SELECT id, chapter_id, sentence, word, file_key, file_type
           FROM materials WHERE status = 'active' AND chapter_id = ANY($1::uuid[])`,
          [visibleIds],
        )
      : Promise.resolve({ rows: [] as MaterialRow[] }),
    pool.query<{ chapter_id: string }>('SELECT chapter_id FROM chapter_progress WHERE user_id = $1', [user.id]),
  ]);

  const blockByChapter = new Map(blocksRes.rows.map((b) => [b.chapter_id, b]));
  const matsByChapter = new Map<string, MaterialRow[]>();
  for (const m of materialsRes.rows) {
    const arr = matsByChapter.get(m.chapter_id) ?? [];
    arr.push(m);
    matsByChapter.set(m.chapter_id, arr);
  }
  const done = new Set(progressRes.rows.map((r) => r.chapter_id));

  const result = await Promise.all(
    visible.map(async (c) => {
      const block = blockByChapter.get(c.id);
      const rawMats = matsByChapter.get(c.id) ?? [];
      const chapterMats = await Promise.all(
        rawMats.map(async (m) => ({
          id: m.id,
          word: m.word,
          sentence: m.sentence,
          file_type: m.file_type,
          url: await prependSignedUrl(m.file_key),
        })),
      );
      return {
        id: c.id,
        completed: done.has(c.id),
        module: c.module,
        section_no: c.section_no,
        title: c.title,
        sort_order: c.sort_order,
        is_public: c.is_public,
        html: block?.html ?? '',
        version: block?.version ?? 1,
        updated_at: block?.updated_at ?? null,
        materials: chapterMats,
      };
    }),
  );

  return NextResponse.json({ user, chapters: result, moduleAccess: getModuleAccess(chapters, user) }, { headers });
}
