import { sql } from 'drizzle-orm';
import type { createBusinessDatabase } from './database.js';

/** Read-only fail-closed startup check. Startup never applies migrations. */
export async function assertResearchPersistence(
  db: ReturnType<typeof createBusinessDatabase>['db'],
) {
  const result = await db.execute<{ ready: boolean }>(sql`SELECT (
    to_regclass('public.research_submissions') IS NOT NULL AND
    to_regclass('public.research_submission_materials') IS NOT NULL AND
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='research_registries' AND column_name='registry_revision') AND
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.research_authorizations') AND tgname='research_authorizations_pair' AND tgenabled='O') AND
    COALESCE(position('ready_for_extraction' in pg_get_functiondef(to_regprocedure('public.research_step_guard_v16()'))) > 0, false)
    AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='research_analysis_checkpoint_history' AND tgenabled='O')
    AND to_regprocedure('public.content_research_matches_v30(jsonb,uuid)') IS NOT NULL
    AND COALESCE(position('content_research_matches_v30' in pg_get_functiondef(to_regprocedure('public.research_step_guard_v16()'))) > 0, false)
    AND COALESCE(position('research_paused' in pg_get_functiondef(to_regprocedure('public.research_step_guard_v16()'))) > 0, false)
  ) AS ready`);
  if (result.rows[0]?.ready !== true)
    throw new Error('Research 存储未就绪：需应用至 0033 研究暂停迁移，启动不会自动迁移。');
}
