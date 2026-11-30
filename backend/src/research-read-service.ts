import { and, desc, eq, lt, isNotNull } from 'drizzle-orm';
import {
  ResearchAcceptedResultSchema,
  validateResearchExtractionResult,
  ResearchRequestSchema,
  ResearchSubmissionRecordSchema,
  type OperationQueries,
  type ResponseModels,
  type Session,
  type TaskDetail,
} from '@multi-agent-ops/shared';
import { createHash } from 'node:crypto';
import type { createBusinessDatabase } from './database.js';
import {
  executionAttempts,
  executionSteps,
  researchSubmissions,
  researchSubmissionMaterials,
} from './schema.js';
import { AuthError } from './auth.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'];
type Context = { taskId: string; actor: Session['member'] };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AuthError(404, 'NOT_FOUND', '研究记录不存在或不可访问。');

/** Read-only projection of immutable historical records; never accepts a legacy model output. */
export function readStoredResearchMaterials(value: unknown, frozenInput: unknown) {
  if (
    value &&
    typeof value === 'object' &&
    'extraction' in value &&
    value.extraction &&
    typeof value.extraction === 'object' &&
    'repositoryAnalysis' in value.extraction
  )
    return validateResearchExtractionResult(value);
  const current = ResearchAcceptedResultSchema.safeParse(
    value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'extraction'))
      : value,
  );
  if (current.success) return current.data;
  const stored = value as Record<string, unknown> | null;
  const input = frozenInput as Record<string, unknown> | null;
  const request = ResearchRequestSchema.safeParse(input?.request);
  if (stored && 'report' in stored && request.success) {
    const projected = ResearchAcceptedResultSchema.safeParse({
      schemaVersion: '2.0',
      id: stored.id,
      version: stored.version,
      parentResultId: stored.parentResultId,
      execution: stored.execution,
      authorizationId: stored.authorizationId,
      selectedProject: stored.selectedProject,
      status: 'partial',
      request: request.data,
      sources: stored.sources,
      materials: stored.materials,
      toolAttempts: stored.toolAttempts,
      metadata: stored.metadata,
      warnings: [
        {
          code: 'HISTORICAL_MATERIALS',
          message: '历史记录仅展示已保存的原文，未执行新版全文获取流程。',
          relatedRefs: [],
        },
      ],
    });
    if (projected.success) return projected.data;
  }
  throw new AuthError(409, 'INVALID_STATE', '这份研究记录无法按正文契约读取。');
}
export class ResearchReadService {
  constructor(
    private db: Database,
    private read: (input: Context) => Promise<TaskDetail>,
  ) {}
  async list(
    input: Context & { query: OperationQueries['listResearchResults'] },
  ): Promise<ResponseModels['ResearchResults']> {
    const detail = await this.read(input);
    const attemptId = input.query.attemptId ?? detail.task.currentAttemptId;
    if (!attemptId) return { items: [], nextCursor: null };
    if (!uuid.test(attemptId)) throw notFound();
    const [attempt] = await this.db
      .select({ id: executionAttempts.id })
      .from(executionAttempts)
      .where(and(eq(executionAttempts.id, attemptId), eq(executionAttempts.taskId, input.taskId)));
    if (!attempt) throw notFound();
    const scope = createHash('sha256')
      .update(JSON.stringify([input.actor.teamId, input.taskId, attemptId]))
      .digest('hex');
    let before: number | undefined;
    if (input.query.cursor) {
      try {
        const cursor = JSON.parse(Buffer.from(input.query.cursor, 'base64url').toString('utf8'));
        if (cursor.scope !== scope || !Number.isSafeInteger(cursor.before) || cursor.before < 1)
          throw new Error();
        before = cursor.before;
      } catch {
        throw new AuthError(400, 'VALIDATION_ERROR', '正文资料分页位置无效或执行尝试已变化。');
      }
    }
    const limit = input.query.limit ?? 20;
    const rows = await this.db
      .select()
      .from(executionSteps)
      .where(
        and(
          eq(executionSteps.attemptId, attemptId),
          eq(executionSteps.role, 'research'),
          eq(executionSteps.status, 'completed'),
          isNotNull(executionSteps.resultId),
          before ? lt(executionSteps.resultVersion, before) : undefined,
        ),
      )
      .orderBy(desc(executionSteps.resultVersion))
      .limit(limit + 1);
    const items = rows
      .slice(0, limit)
      .filter((r) => r.validatedOutput && 'materials' in r.validatedOutput)
      .map((r) => {
        const result = readStoredResearchMaterials(r.validatedOutput, r.frozenInput);
        return {
          id: result.id,
          attemptId,
          version: result.version,
          parentResultId: result.parentResultId,
          status: result.status,
          materialCount: result.materials.length,
          createdAt: r.finishedAt!.toISOString(),
        };
      });
    return {
      items,
      nextCursor:
        rows.length > limit && items.length
          ? Buffer.from(JSON.stringify({ scope, before: items.at(-1)!.version })).toString(
              'base64url',
            )
          : null,
    };
  }
  async get(input: Context & { resultId: string }): Promise<ResponseModels['ResearchResult']> {
    await this.read(input);
    const [row] = await this.db
      .select({ result: executionSteps.validatedOutput, input: executionSteps.frozenInput })
      .from(executionSteps)
      .innerJoin(executionAttempts, eq(executionSteps.attemptId, executionAttempts.id))
      .where(
        and(
          eq(executionAttempts.taskId, input.taskId),
          eq(executionSteps.resultId, input.resultId),
          eq(executionSteps.status, 'completed'),
        ),
      );
    if (!row?.result || !('materials' in row.result)) throw notFound();
    return readStoredResearchMaterials(row.result, row.input);
  }
  async submission(
    input: Context & { submissionId: string },
  ): Promise<ResponseModels['ResearchSubmission']> {
    await this.read(input);
    if (!uuid.test(input.submissionId)) throw notFound();
    const [row] = await this.db
      .select()
      .from(researchSubmissions)
      .where(
        and(
          eq(researchSubmissions.taskId, input.taskId),
          eq(researchSubmissions.id, input.submissionId),
        ),
      );
    if (!row) throw notFound();
    const materials = await this.db
      .select()
      .from(researchSubmissionMaterials)
      .where(eq(researchSubmissionMaterials.submissionId, row.id));
    return {
      id: row.id,
      attemptId: row.attemptId,
      authorizationId: row.authorizationId,
      baseResultId: row.baseResultId,
      questionIds: row.questionIds,
      gapIds: row.gapIds,
      officialSiteGrants: row.officialSiteGrants,
      submittedBy: row.submittedBy,
      submittedAt: row.submittedAt.toISOString(),
      records: materials.map((r) => ResearchSubmissionRecordSchema.parse(r.record)),
    };
  }
}
