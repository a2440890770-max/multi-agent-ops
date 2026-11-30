import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  BrowserPublicationCommandSchema,
  BrowserPublishSchema,
  PublicationOrderSchema,
  PublicationPreviewSchema,
  PUBLICATION_IMAGE_COUNT,
  type AgentExecutionLease,
  type BrowserPublicationPayload,
  type BrowserPublicationView,
  type Session,
} from '@multi-agent-ops/shared';
import type { createBusinessDatabase } from '../database.js';
import { AuthError } from '../auth.js';
import { lockEditorialTeam, type EditorialTransaction } from '../editorial-state.js';
import { contentModel } from '../execution-model.js';
import { publicAccount } from '../account-service.js';
import { executionNow } from '../execution-ownership.js';
import { contentApprovalIssues, reviewEligible } from '../manual-review.js';
import {
  accounts,
  auditEvents,
  browserPublicationJobs as jobs,
  configVersions,
  executionAttempts,
  idempotencyRecords,
  members,
  publicationAssets as assets,
  publicationTaskAssetSets as sets,
  publicationPreviews as previews,
  publicationDispatches as dispatches,
  publicationOperations as operations,
  taskApprovals,
  taskContents,
  taskReviews,
  tasks,
} from '../schema.js';
import { PublicationAssetStore } from './asset-store.js';
import type { BrowserSessionService } from './browser-session-service.js';
import { screenshotRepositoryAuthor } from './repository-author-screenshot.js';

export type PublicationDatabase = ReturnType<typeof createBusinessDatabase>['db'];
type Connection = PublicationDatabase | EditorialTransaction;
type Actor = Session['member'];
export type RepositoryAuthorAssetInput = {
  taskId: string;
  teamId: string;
  attemptId: string;
  lease: AgentExecutionLease;
  selectionId: string;
  repositoryUrl: string;
  authorizedBy: string;
};
const repositoryAuthorCaptured = 'browser_publication.repository_author_captured';
type PausedRelease = {
  account: { id: string; teamId: string; platformAccountId: string; registrationVersion: number };
  binding: string;
  sessionId: string | null;
  jobs: { id: string; operationId: string; taskId: string }[];
};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}
export const digest = (v: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(v)))
    .digest('hex');
export const bindingKey = (account: typeof accounts.$inferSelect) =>
  digest([account.teamId, account.id, account.platformAccountId, account.registrationVersion]);
export const browserPublicationOperations = new Set([
  'getBrowserPublication',
  'uploadPublicationAsset',
  'orderPublicationAssets',
  'confirmPublicationPreview',
  'createBrowserPublication',
  'commandBrowserPublication',
]);
export const parsePublication = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const p = schema.safeParse(value);
  if (!p.success) throw new AuthError(400, 'VALIDATION_ERROR', '发布请求字段无效，请刷新后重试。');
  return p.data;
};

export class BrowserPublicationService {
  // This host owns one publisher browser. Keep reservation/fencing/admission ordered
  // across new-send requests; database locks still guard each durable transition.
  private publishPending: Promise<unknown> = Promise.resolve();
  constructor(
    readonly db: PublicationDatabase,
    readonly store: PublicationAssetStore,
    readonly browsers: BrowserSessionService,
  ) {}
  async load(connection: Connection, taskId: string, teamId: string) {
    const [task] = await connection
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.teamId, teamId)));
    if (!task) throw new AuthError(404, 'NOT_FOUND', '任务不存在或不可访问。');
    const [account] = task.accountId
      ? await connection
          .select()
          .from(accounts)
          .where(and(eq(accounts.id, task.accountId), eq(accounts.teamId, teamId)))
      : [];
    const [content] = task.currentContentVersionId
      ? await connection
          .select()
          .from(taskContents)
          .where(
            and(
              eq(taskContents.id, task.currentContentVersionId),
              eq(taskContents.taskId, task.id),
            ),
          )
      : [];
    const [approval] = task.currentApprovalId
      ? await connection
          .select()
          .from(taskApprovals)
          .where(
            and(eq(taskApprovals.id, task.currentApprovalId), eq(taskApprovals.taskId, task.id)),
          )
      : [];
    const [review] = task.currentReviewCycleId
      ? await connection
          .select()
          .from(taskReviews)
          .where(
            and(eq(taskReviews.id, task.currentReviewCycleId), eq(taskReviews.taskId, task.id)),
          )
      : [];
    const [config] = account
      ? await connection
          .select()
          .from(configVersions)
          .where(
            and(
              eq(configVersions.accountId, account.id),
              eq(configVersions.version, account.currentConfigVersion ?? 0),
            ),
          )
      : [];
    const [set] = await connection.select().from(sets).where(eq(sets.taskId, task.id));
    const rows = set?.assetIds.length
      ? await connection
          .select()
          .from(assets)
          .where(
            and(
              eq(assets.taskId, task.id),
              eq(assets.teamId, task.teamId!),
              inArray(assets.id, set.assetIds),
            ),
          )
      : [];
    const ordered = (set?.assetIds ?? [])
      .map((id) => rows.find((a) => a.id === id))
      .filter((a): a is typeof assets.$inferSelect => !!a);
    const [preview] = content
      ? await connection
          .select()
          .from(previews)
          .where(and(eq(previews.taskId, task.id), eq(previews.contentVersionId, content.id)))
          .orderBy(desc(previews.createdAt), desc(previews.id))
          .limit(1)
      : [];
    const [job] = await connection
      .select()
      .from(jobs)
      .where(eq(jobs.taskId, task.id))
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(1);
    return { task, account, content, approval, review, config, set, ordered, preview, job };
  }
  assetReason(
    s: Awaited<ReturnType<BrowserPublicationService['load']>>,
    allowLock = false,
  ): string | null {
    const { task, content } = s;
    if (task.lifecycle !== 'open' || task.publishedOperationId) return '任务已结束或已经发布。';
    if (!allowLock && task.activePublishOperationId) return '已有发布进行中，请处理原发送。';
    if (!content?.plan || !content.planHash)
      return '尚未生成图文策划。Research 补充资料可选。读取 GitHub 仓库时会尝试准备作者资料图，策划生成后可上传其他成品图片。';
    return null;
  }
  reason(
    s: Awaited<ReturnType<BrowserPublicationService['load']>>,
    allowLock = false,
  ): string | null {
    const blocked = this.assetReason(s, allowLock);
    if (blocked) return blocked;
    const { task, account, content, approval, review, config } = s;
    if (['queued', 'running'].includes(task.executionStatus ?? ''))
      return '成品图片可上传；请等待当前创作或审核完成后确认发布预览。';
    if (
      account?.platform !== 'douyin' ||
      !account.platformAccountId ||
      !account.manualPublishEnabled
    )
      return '成品图片可上传；发布前请在管理设置登记抖音账号并启用操作资格。';
    if (!content?.plan || !content.planHash)
      return '请先生成完整图文策划，再上传用于抖音发布的成品图片。';
    if (content.memoryInvalidatedAt)
      return '当前策划的记忆依据已失效，请重新生成并审核批准后确认发布预览。';
    if (
      !approval ||
      task.approvalStatus !== 'approved' ||
      approval.data.status !== 'approved' ||
      approval.data.invalidatedAt ||
      approval.contentVersionId !== content!.id ||
      approval.accountId !== account!.id ||
      approval.configVersion !== account!.currentConfigVersion ||
      approval.data.contentHash !== content!.contentHash ||
      (approval.data.planHash && approval.data.planHash !== content!.planHash)
    )
      return '当前策划或账号尚未获得有效批准，请重新审核批准。';
    if (
      !review ||
      approval.reviewCycleId !== review.id ||
      review.data.currentVersionId !== content!.id ||
      review.configVersion !== account!.currentConfigVersion ||
      !reviewEligible(review.data) ||
      !config ||
      contentApprovalIssues(contentModel(content!), config.forbiddenTopics).length
    )
      return '审核或账号规则已变化，请重新审核批准。';
    return null;
  }
  payload(s: Awaited<ReturnType<BrowserPublicationService['load']>>): BrowserPublicationPayload {
    return {
      taskId: s.task.id,
      contentVersionId: s.content!.id,
      planHash: s.content!.planHash!,
      approvalId: s.approval!.id,
      accountId: s.account!.id,
      registrationVersion: s.account!.registrationVersion,
      configVersion: s.account!.currentConfigVersion!,
      selectionId: s.content!.selectionId,
      platformAccountId: s.account!.platformAccountId!,
      bindingKey: bindingKey(s.account!),
      title: s.content!.plan!.title,
      body: s.content!.body,
      assets: s.ordered.map((a) => a.metadata),
    };
  }
  async get(
    actor: Actor,
    taskId: string,
    connection: Connection = this.db,
  ): Promise<BrowserPublicationView> {
    const s = await this.load(connection, taskId, actor.teamId);
    const reason = this.reason(s);
    const valid =
      !reason &&
      !!s.preview &&
      s.set?.revision === s.preview.assetRevision &&
      digest(this.payload(s)) === s.preview.payloadHash;
    const session =
      s.account?.platform === 'douyin'
        ? await this.browsers.get({ actor, accountId: s.account.id })
        : null;
    return {
      taskId,
      revision: s.task.revision,
      contentVersionId: s.content?.id ?? null,
      title: s.content?.plan?.title ?? '',
      body: s.content?.body ?? '',
      assetRevision: s.set?.revision ?? 0,
      assets: s.ordered.map((a) => a.metadata),
      canPrepare: !this.assetReason(s),
      canConfirmPreview: !reason,
      reason,
      canPublish:
        valid &&
        session?.loginStatus === 'logged_in' &&
        session.browserState === 'open' &&
        session.bindingMatches,
      confirmation: s.preview
        ? {
            id: s.preview.id,
            payloadHash: s.preview.payloadHash,
            confirmedAt: s.preview.createdAt.toISOString(),
            valid,
          }
        : null,
      job: s.job
        ? {
            id: s.job.id,
            operationId: s.job.operationId,
            state: s.job.state,
            phase: s.job.phase,
            message: s.job.message,
            submitIntentAt: s.job.submitIntentAt?.toISOString() ?? null,
            submissionMayHaveOccurred: s.job.submissionMayHaveOccurred,
            url: s.job.url,
            nextCheckAt: s.job.nextCheckAt?.toISOString() ?? null,
            updatedAt: s.job.updatedAt.toISOString(),
            observations: s.job.observations,
          }
        : null,
    };
  }
  private async lockCommand(
    tx: EditorialTransaction,
    actor: Actor,
    taskId: string,
    key: string,
    operation: string,
    body: unknown,
  ) {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key))
      throw new AuthError(400, 'VALIDATION_ERROR', '缺少有效幂等键。');
    await tx.execute(sql`SET LOCAL lock_timeout='5s'`);
    await tx.execute(sql`SET LOCAL statement_timeout='10s'`);
    await lockEditorialTeam(tx, actor.teamId);
    const [member] = await tx
      .select()
      .from(members)
      .where(
        and(
          eq(members.id, actor.id),
          eq(members.teamId, actor.teamId),
          eq(members.version, actor.version),
          eq(members.role, actor.role),
          eq(members.status, 'active'),
        ),
      )
      .for('share');
    if (!member || !['admin', 'operator'].includes(member.role))
      throw new AuthError(403, 'FORBIDDEN', '成员身份已变化。');
    const [locked] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.teamId, actor.teamId)))
      .for('update');
    if (!locked) throw new AuthError(404, 'NOT_FOUND', '任务不存在或不可访问。');
    const scopeHash = digest(['browser-publication', actor.teamId, actor.id, taskId, operation]),
      keyHash = digest(key),
      fingerprint = digest(body);
    const [cached] = await tx
      .select()
      .from(idempotencyRecords)
      .where(
        and(eq(idempotencyRecords.scopeHash, scopeHash), eq(idempotencyRecords.keyHash, keyHash)),
      );
    if (cached) {
      if (cached.requestFingerprint !== fingerprint)
        throw new AuthError(409, 'IDEMPOTENCY_KEY_REUSED', '同一请求标识不能用于不同数据。');
      return { kind: 'cached' as const, cached: cached.responseBody as BrowserPublicationView };
    }
    if (locked.revision !== (body as { expectedRevision: number }).expectedRevision)
      throw new AuthError(409, 'REVISION_CONFLICT', '任务或素材已变化，请刷新并重新确认。');
    return {
      kind: 'new' as const,
      locked,
      scopeHash,
      keyHash,
      fingerprint,
      state: await this.load(tx, taskId, actor.teamId),
    };
  }
  async mutate(
    actor: Actor,
    taskId: string,
    key: string,
    operation: string,
    body: unknown,
    action: (
      tx: EditorialTransaction,
      s: Awaited<ReturnType<BrowserPublicationService['load']>>,
    ) => Promise<void>,
  ) {
    return this.db.transaction(async (tx) => {
      const context = await this.lockCommand(tx, actor, taskId, key, operation, body);
      if (context.kind === 'cached') return { data: context.cached, replayed: true };
      const { locked, scopeHash, keyHash, fingerprint } = context;
      await action(tx, context.state);
      await tx
        .update(tasks)
        .set({ revision: locked.revision + 1, updatedAt: new Date() })
        .where(eq(tasks.id, taskId));
      const data = await this.get(actor, taskId, tx);
      await tx.insert(idempotencyRecords).values({
        scopeHash,
        keyHash,
        requestFingerprint: fingerprint,
        status: 'completed',
        responseStatus: 202,
        responseBody: data,
        expiresAt: new Date(Date.now() + 86400000),
      });
      await tx.insert(auditEvents).values({
        teamId: actor.teamId,
        taskId,
        actorType: 'member',
        actorId: actor.id,
        action: `browser_publication.${operation}`,
        targetType: 'task',
        targetId: taskId,
        beforeRevision: locked.revision,
        afterRevision: locked.revision + 1,
        outcome: 'succeeded',
        requestId: key,
      });
      return { data, replayed: false };
    });
  }
  async upload(
    actor: Actor,
    taskId: string,
    key: string,
    metadata: unknown,
    bytes: Buffer,
    name: string,
  ) {
    const body = parsePublication(
      z.strictObject({
        expectedRevision: z.int().positive(),
        contentVersionId: z.uuid().nullable(),
      }),
      metadata,
    );
    await this.load(this.db, taskId, actor.teamId);
    const file = await this.store.save(bytes, name);
    let adopted = false;
    try {
      return await this.mutate(
        actor,
        taskId,
        key,
        'asset',
        { ...body, sha256: file.metadata.sha256, name: file.metadata.name },
        async (tx, s) => {
          const reason = this.assetReason(s);
          if (reason) throw new AuthError(409, 'APPROVAL_INVALID', reason);
          if (body.contentVersionId !== s.task.currentContentVersionId)
            throw new AuthError(409, 'REVISION_CONFLICT', '内容版本已变化。');
          if ((s.set?.assetIds.length ?? 0) >= PUBLICATION_IMAGE_COUNT)
            throw new AuthError(400, 'VALIDATION_ERROR', '每批最多 30 张图片。');
          await this.appendAsset(tx, s.set, file, {
            teamId: actor.teamId,
            taskId,
            contentVersionId: s.task.currentContentVersionId,
            createdBy: actor.id,
          });
          adopted = true;
        },
      );
    } finally {
      if (!adopted) await this.store.remove(file.key).catch(() => undefined);
    }
  }
  private async appendAsset(
    tx: EditorialTransaction,
    current: typeof sets.$inferSelect | undefined,
    file: Awaited<ReturnType<PublicationAssetStore['save']>>,
    scope: Pick<typeof assets.$inferInsert, 'teamId' | 'taskId' | 'contentVersionId' | 'createdBy'>,
  ) {
    await tx.insert(assets).values({
      ...scope,
      id: file.metadata.id,
      storageKey: file.key,
      metadata: file.metadata,
    });
    const assetIds = [...(current?.assetIds ?? []), file.metadata.id];
    await tx
      .insert(sets)
      .values({ taskId: scope.taskId, revision: 1, assetIds })
      .onConflictDoUpdate({
        target: sets.taskId,
        set: { revision: (current?.revision ?? 0) + 1, assetIds },
      });
  }
  async prepareRepositoryAuthorAsset(
    input: RepositoryAuthorAssetInput,
    capture = screenshotRepositoryAuthor,
  ) {
    const { taskId, teamId, attemptId, lease, selectionId, repositoryUrl, authorizedBy } = input;
    const receipt = and(
      eq(auditEvents.taskId, taskId),
      eq(auditEvents.action, repositoryAuthorCaptured),
      eq(auditEvents.requestId, selectionId),
    );
    const alreadyCaptured = async (connection: Connection) => {
      const [row] = await connection
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(receipt);
      return !!row;
    };
    if (await alreadyCaptured(this.db)) return;
    const screenshot = await capture(repositoryUrl);
    if (!screenshot) return;
    const file = await this.store.save(screenshot.bytes, screenshot.name);
    let adopted = false;
    try {
      await this.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
        await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
        const [task] = await tx
          .select()
          .from(tasks)
          .where(and(eq(tasks.id, taskId), eq(tasks.teamId, teamId)))
          .for('update');
        if (
          !task ||
          task.lifecycle !== 'open' ||
          task.activePublishOperationId ||
          task.publishedOperationId ||
          task.currentAttemptId !== attemptId ||
          task.workGeneration !== lease.generation ||
          (await alreadyCaptured(tx))
        )
          return;
        const [attempt] = await tx
          .select()
          .from(executionAttempts)
          .where(and(eq(executionAttempts.id, attemptId), eq(executionAttempts.taskId, taskId)))
          .for('update');
        const now = await executionNow(tx);
        if (
          !attempt ||
          attempt.status !== 'running' ||
          attempt.cancelRequestedAt ||
          attempt.generation !== lease.generation ||
          attempt.executorId !== lease.executorId ||
          attempt.claimToken !== lease.claimToken ||
          !attempt.leaseExpiresAt ||
          attempt.leaseExpiresAt <= now
        )
          return;
        const [current] = await tx.select().from(sets).where(eq(sets.taskId, taskId));
        if ((current?.assetIds.length ?? 0) >= PUBLICATION_IMAGE_COUNT) return;
        await this.appendAsset(tx, current, file, {
          taskId,
          teamId,
          contentVersionId: null,
          createdBy: authorizedBy,
        });
        await tx
          .update(tasks)
          .set({ revision: task.revision + 1, updatedAt: now })
          .where(eq(tasks.id, taskId));
        await tx.insert(auditEvents).values({
          taskId,
          teamId,
          actorType: 'worker',
          actorId: lease.executorId,
          action: repositoryAuthorCaptured,
          targetType: 'publication_asset',
          targetId: file.metadata.id,
          beforeRevision: task.revision,
          afterRevision: task.revision + 1,
          outcome: 'succeeded',
          requestId: selectionId,
          createdAt: now,
        });
        // Keep the file if the commit acknowledgement is lost.
        adopted = true;
      });
    } finally {
      if (!adopted) await this.store.remove(file.key).catch(() => undefined);
    }
  }
  async file(actor: Actor, taskId: string, assetId: string) {
    await this.load(this.db, taskId, actor.teamId);
    const [asset] = await this.db
      .select()
      .from(assets)
      .where(
        and(eq(assets.id, assetId), eq(assets.taskId, taskId), eq(assets.teamId, actor.teamId)),
      );
    if (!asset) throw new AuthError(404, 'NOT_FOUND', '图片不存在。');
    return {
      bytes: await this.store.read(asset.storageKey, asset.metadata),
      metadata: asset.metadata,
    };
  }
  private validatePublish(
    s: Awaited<ReturnType<BrowserPublicationService['load']>>,
    value: unknown,
  ) {
    const b = BrowserPublishSchema.parse(value),
      reason = this.reason(s);
    if (reason) throw new AuthError(409, 'APPROVAL_INVALID', reason);
    if (!s.ordered.length || s.ordered.length !== s.set?.assetIds.length)
      throw new AuthError(409, 'INVALID_STATE', '请先上传完整成品图片。');
    if (
      !s.preview ||
      s.preview.id !== b.confirmationId ||
      s.preview.payloadHash !== b.payloadHash ||
      digest(this.payload(s)) !== b.payloadHash ||
      s.preview.assetRevision !== s.set!.revision
    )
      throw new AuthError(409, 'APPROVAL_INVALID', '发布预览已失效，请重新确认。');
  }
  private async reservePaused(
    actor: Actor,
    taskId: string,
    key: string,
    body: unknown,
  ): Promise<PausedRelease | undefined> {
    return this.db.transaction(async (tx) => {
      const context = await this.lockCommand(
        tx,
        actor,
        taskId,
        key,
        'createBrowserPublication',
        body,
      );
      if (context.kind === 'cached') return;
      const s = context.state;
      this.validatePublish(s, body);
      const session = await this.browsers.get({ actor, accountId: s.account!.id });
      if (
        session.loginStatus !== 'logged_in' ||
        !session.bindingMatches ||
        session.browserState !== 'open'
      )
        throw new AuthError(409, 'INVALID_STATE', '请先检查专用浏览器登录。');
      const [prior] = await tx
        .select({ id: operations.id })
        .from(operations)
        .where(
          and(
            eq(operations.taskId, taskId),
            eq(operations.contentVersionId, s.content!.id),
            eq(operations.accountId, s.account!.id),
          ),
        );
      if (prior)
        throw new AuthError(
          409,
          'INVALID_STATE',
          '此版本已有发送记录，请使用原发送的重试或核实操作。',
        );
      const pending = await tx
        .select()
        .from(operations)
        .where(
          and(
            eq(operations.accountId, s.account!.id),
            inArray(operations.status, ['publishing', 'awaiting_manual', 'verification_required']),
          ),
        )
        .orderBy(operations.taskId);
      if (!pending.length) return;
      const reserved: PausedRelease['jobs'] = [];
      for (const operation of pending) {
        const [oldTask] = await tx
          .select()
          .from(tasks)
          .where(and(eq(tasks.id, operation.taskId), eq(tasks.teamId, actor.teamId)))
          .for('update');
        const [job] = await tx
          .select()
          .from(jobs)
          .where(eq(jobs.id, operation.currentDispatchId))
          .for('update');
        const [dispatch] = await tx
          .select()
          .from(dispatches)
          .where(eq(dispatches.id, operation.currentDispatchId));
        if (
          !oldTask ||
          operation.status !== 'publishing' ||
          operation.taskId === taskId ||
          oldTask.activePublishOperationId !== operation.id ||
          dispatch?.channel !== 'browser' ||
          dispatch.status !== 'publishing' ||
          !job ||
          job.teamId !== actor.teamId ||
          job.operationId !== operation.id ||
          job.state !== 'awaiting_user' ||
          job.submitIntentAt ||
          job.submissionMayHaveOccurred ||
          job.leaseToken ||
          job.leaseExpiresAt
        )
          throw new AuthError(
            423,
            'PUBLICATION_LOCKED',
            `账号被任务「${oldTask?.title ?? '旧任务'}」（${operation.taskId}）占用，正在执行或结果尚未核实，请先处理原发送。`,
          );
        reserved.push({ id: job.id, taskId: job.taskId, operationId: job.operationId });
      }
      // Keep the account lock while browser I/O runs outside the transaction. The
      // paused jobs cannot be claimed, and resume is denied once cancellation starts.
      for (const job of reserved)
        await tx
          .update(jobs)
          .set({ cancelRequested: true, updatedAt: new Date() })
          .where(eq(jobs.id, job.id));
      return {
        account: {
          id: s.account!.id,
          teamId: actor.teamId,
          platformAccountId: s.account!.platformAccountId!,
          registrationVersion: s.account!.registrationVersion,
        },
        binding: bindingKey(s.account!),
        sessionId: session.sessionId,
        jobs: reserved,
      };
    });
  }
  private async retirePaused(
    tx: EditorialTransaction,
    actor: Actor,
    taskId: string,
    release: PausedRelease,
  ) {
    for (const old of release.jobs) {
      const [task] = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, old.taskId), eq(tasks.teamId, actor.teamId)))
        .for('update');
      const [operation] = await tx
        .select()
        .from(operations)
        .where(eq(operations.id, old.operationId));
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, old.id)).for('update');
      if (
        job?.state === 'cancelled' &&
        operation?.status === 'failed' &&
        !task?.activePublishOperationId
      )
        continue;
      if (
        !task ||
        !operation ||
        operation.status !== 'publishing' ||
        !job ||
        task.activePublishOperationId !== old.operationId ||
        operation.currentDispatchId !== old.id ||
        job.state !== 'awaiting_user' ||
        !job.cancelRequested ||
        job.submitIntentAt ||
        job.submissionMayHaveOccurred ||
        job.leaseToken ||
        job.leaseExpiresAt
      )
        throw new AuthError(
          423,
          'PUBLICATION_LOCKED',
          '旧发送状态已变化，已停止自动释放，请核实原发送。',
        );
      const now = new Date(),
        message = `新任务 ${taskId} 开始发布，已自动结束这次未提交的暂停发送并释放账号占用。`;
      await tx
        .update(jobs)
        .set({
          state: 'cancelled',
          phase: 'finished',
          message,
          nextCheckAt: null,
          observations: [
            ...job.observations,
            { at: now.toISOString(), status: 'cancelled', message, url: null },
          ],
          updatedAt: now,
        })
        .where(eq(jobs.id, old.id));
      await tx
        .update(dispatches)
        .set({ status: 'failed', finishedAt: now })
        .where(eq(dispatches.id, old.id));
      await tx
        .update(operations)
        .set({ status: 'failed', updatedAt: now })
        .where(eq(operations.id, old.operationId));
      await tx
        .update(tasks)
        .set({ activePublishOperationId: null, revision: task.revision + 1, updatedAt: now })
        .where(eq(tasks.id, old.taskId));
      await tx.insert(auditEvents).values({
        teamId: actor.teamId,
        taskId: old.taskId,
        actorType: 'member',
        actorId: actor.id,
        action: 'browser_publication.auto_released',
        targetType: 'publication',
        targetId: old.operationId,
        beforeRevision: task.revision,
        afterRevision: task.revision + 1,
        outcome: 'succeeded',
        requestId: randomUUID(),
        reason: message,
      });
    }
  }
  async command(actor: Actor, taskId: string, key: string, operation: string, value: unknown) {
    if (operation !== 'createBrowserPublication')
      return this.executeCommand(actor, taskId, key, operation, value);
    const body = parsePublication(BrowserPublishSchema, value);
    const result = this.publishPending.then(async () => {
      const release = await this.reservePaused(actor, taskId, key, body);
      if (release) {
        try {
          await this.browsers.fencePublication(release.account, release.sessionId);
        } catch (error) {
          // A failed fence is not proof of non-submission. Keep the account locked.
          await this.db.transaction(async (tx) => {
            await lockEditorialTeam(tx, actor.teamId);
            for (const old of release.jobs) {
              const [job] = await tx.select().from(jobs).where(eq(jobs.id, old.id)).for('update');
              if (job?.state !== 'awaiting_user' || !job.cancelRequested) continue;
              await tx
                .update(jobs)
                .set({
                  state: 'verification_required',
                  submissionMayHaveOccurred: true,
                  message: '旧发布浏览器未能确认停止，自动释放已中止，请人工核实。',
                  updatedAt: new Date(),
                })
                .where(eq(jobs.id, old.id));
              await tx
                .update(operations)
                .set({ status: 'verification_required', updatedAt: new Date() })
                .where(eq(operations.id, old.operationId));
              await tx
                .update(dispatches)
                .set({ status: 'verification_required' })
                .where(eq(dispatches.id, old.id));
              await tx.insert(auditEvents).values({
                teamId: actor.teamId,
                taskId: old.taskId,
                actorType: 'member',
                actorId: actor.id,
                action: 'browser_publication.auto_release_blocked',
                targetType: 'publication',
                targetId: old.operationId,
                outcome: 'failed',
                requestId: randomUUID(),
                reason: '旧发布浏览器未能确认停止，保留账号占用并交人工核实。',
              });
            }
          });
          throw error;
        }
      }
      return this.executeCommand(actor, taskId, key, operation, body, release);
    });
    this.publishPending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async executeCommand(
    actor: Actor,
    taskId: string,
    key: string,
    operation: string,
    value: unknown,
    release?: PausedRelease,
  ) {
    const schema =
      operation === 'orderPublicationAssets'
        ? PublicationOrderSchema
        : operation === 'confirmPublicationPreview'
          ? PublicationPreviewSchema
          : operation === 'createBrowserPublication'
            ? BrowserPublishSchema
            : BrowserPublicationCommandSchema;
    const body = parsePublication(schema as z.ZodType<Record<string, unknown>>, value);
    if (
      operation === 'commandBrowserPublication' &&
      ['confirm_published', 'confirm_not_published'].includes(String(body.action)) &&
      body.manualConfirmed === true
    ) {
      // Check permissions/revision/idempotency before closing any window. A replay
      // must never close the next task's browser after the old job was released.
      const admission = await this.db.transaction((tx) =>
        this.lockCommand(tx, actor, taskId, key, operation, body),
      );
      if (admission.kind === 'cached') return { data: admission.cached, replayed: true };
      const current = admission.state;
      this.verifyResultCommand(current, body);
      const account = current.account;
      if (!account) throw new AuthError(409, 'INVALID_STATE', '发布账号不存在。');
      const session = await this.browsers.get({ actor, accountId: account.id });
      return this.browsers.withFencedPublication(
        {
          id: account.id,
          teamId: account.teamId,
          platformAccountId: account.platformAccountId!,
          registrationVersion: account.registrationVersion,
        },
        session.sessionId,
        () =>
          this.mutate(actor, taskId, key, operation, body, (tx, s) =>
            this.control(tx, s, actor, body),
          ),
      );
    }
    return this.mutate(actor, taskId, key, operation, body, async (tx, s) => {
      if (operation === 'commandBrowserPublication') {
        await this.control(tx, s, actor, body);
        return;
      }
      if (operation === 'orderPublicationAssets') {
        const reason = this.assetReason(s);
        if (reason) throw new AuthError(409, 'APPROVAL_INVALID', reason);
        const b = PublicationOrderSchema.parse(body);
        if (
          b.contentVersionId !== s.task.currentContentVersionId ||
          b.assetIds.some((id) => !s.set?.assetIds.includes(id))
        )
          throw new AuthError(409, 'INVALID_STATE', '素材不属于当前策划或已移除。');
        await tx
          .insert(sets)
          .values({ taskId, revision: 1, assetIds: b.assetIds })
          .onConflictDoUpdate({
            target: sets.taskId,
            set: { assetIds: b.assetIds, revision: (s.set?.revision ?? 0) + 1 },
          });
        return;
      }
      const reason = this.reason(s);
      if (reason) throw new AuthError(409, 'APPROVAL_INVALID', reason);
      if (!s.ordered.length || s.ordered.length !== s.set?.assetIds.length)
        throw new AuthError(409, 'INVALID_STATE', '请先上传完整成品图片。');
      const payload = this.payload(s),
        payloadHash = digest(payload);
      if (operation === 'confirmPublicationPreview') {
        const b = PublicationPreviewSchema.parse(body),
          session = await this.browsers.get({ actor, accountId: s.account!.id });
        if (
          b.contentVersionId !== s.content!.id ||
          b.assetRevision !== s.set!.revision ||
          session.sessionId !== b.sessionId ||
          session.loginStatus !== 'logged_in' ||
          !session.bindingMatches
        )
          throw new AuthError(409, 'INVALID_STATE', '请先打开专用浏览器、检查登录并重新确认素材。');
        await tx.insert(previews).values({
          id: randomUUID(),
          teamId: actor.teamId,
          taskId,
          contentVersionId: s.content!.id,
          approvalId: s.approval!.id,
          assetRevision: s.set!.revision,
          payloadHash,
          payload,
          confirmedBy: actor.id,
        });
        return;
      }
      const b = BrowserPublishSchema.parse(body);
      if (
        !s.preview ||
        s.preview.id !== b.confirmationId ||
        s.preview.payloadHash !== b.payloadHash ||
        payloadHash !== b.payloadHash ||
        s.preview.assetRevision !== s.set!.revision
      )
        throw new AuthError(409, 'APPROVAL_INVALID', '发布预览已失效，请重新确认。');
      if (release) {
        // This exact request was checked before closing the old browser. The worker
        // opens the same registered profile and rechecks login before any upload.
        if (release.binding !== bindingKey(s.account!))
          throw new AuthError(409, 'REVISION_CONFLICT', '账号登记已变化，请重新确认发布。');
        await this.retirePaused(tx, actor, taskId, release);
      } else {
        const session = await this.browsers.get({ actor, accountId: s.account!.id });
        if (session.loginStatus !== 'logged_in' || !session.bindingMatches)
          throw new AuthError(409, 'INVALID_STATE', '请先检查专用浏览器登录。');
      }
      const [accountPending] = await tx
        .select({ id: operations.id })
        .from(operations)
        .where(
          and(
            eq(operations.accountId, s.account!.id),
            inArray(operations.status, ['publishing', 'awaiting_manual', 'verification_required']),
          ),
        )
        .limit(1);
      if (accountPending)
        throw new AuthError(423, 'PUBLICATION_LOCKED', '此账号存在未完成发布，请先核实原发送。');
      const [prior] = await tx
        .select()
        .from(operations)
        .where(
          and(
            eq(operations.taskId, taskId),
            eq(operations.contentVersionId, s.content!.id),
            eq(operations.accountId, s.account!.id),
          ),
        );
      if (prior)
        throw new AuthError(
          409,
          'INVALID_STATE',
          '此版本已有发送记录，请使用原发送的重试或核实操作。',
        );
      const operationId = randomUUID(),
        id = randomUUID(),
        now = new Date();
      await tx.insert(operations).values({
        id: operationId,
        taskId,
        contentVersionId: s.content!.id,
        contentHash: s.content!.contentHash,
        accountId: s.account!.id,
        approvalId: s.approval!.id,
        configVersion: s.account!.currentConfigVersion!,
        snapshot: {
          content: contentModel(s.content!),
          account: publicAccount(s.account!),
          approval: s.approval!.data,
          configVersion: s.account!.currentConfigVersion!,
          frozenAt: now.toISOString(),
        },
        status: 'publishing',
        currentDispatchId: id,
        createdBy: actor.id,
      });
      await tx.insert(dispatches).values({
        id,
        operationId,
        dispatchNo: 1,
        approvalId: s.approval!.id,
        channel: 'browser',
        status: 'publishing',
        startedBy: actor.id,
        startedAt: now,
      });
      await tx.insert(jobs).values({
        id,
        operationId,
        taskId,
        teamId: actor.teamId,
        accountId: s.account!.id,
        confirmationId: s.preview.id,
        state: 'queued',
        phase: 'preflight',
        message: release
          ? `已自动释放 ${release.jobs.length} 条未提交的旧暂停发送，等待发布执行器。`
          : '已授权，等待发布执行器。',
        nextCheckAt: now,
      });
      await tx
        .update(tasks)
        .set({ activePublishOperationId: operationId })
        .where(eq(tasks.id, taskId));
    });
  }
  async control(
    tx: EditorialTransaction,
    s: Awaited<ReturnType<BrowserPublicationService['load']>>,
    actor: Actor,
    body: Record<string, unknown>,
  ) {
    const b = BrowserPublicationCommandSchema.parse(body),
      job = s.job;
    if (!job || job.id !== b.dispatchId)
      throw new AuthError(409, 'INVALID_STATE', '发送记录已变化。');
    const now = new Date();
    if (b.action === 'cancel') {
      if (['published', 'failed', 'cancelled'].includes(job.state))
        throw new AuthError(409, 'INVALID_STATE', '发送已结束。');
      await tx
        .update(jobs)
        .set({
          state: job.submitIntentAt || job.submissionMayHaveOccurred ? 'processing' : 'queued',
          cancelRequested: true,
          nextCheckAt: now,
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id));
      return;
    }
    if (b.action === 'resume' || b.action === 'check') {
      if (job.state === 'awaiting_user' && job.cancelRequested)
        throw new AuthError(409, 'INVALID_STATE', '原发送正在停止或释放，不能继续；请刷新状态。');
      if (!['awaiting_user', 'processing', 'verification_required'].includes(job.state))
        throw new AuthError(409, 'INVALID_STATE', '当前阶段不能继续。');
      const next = job.submitIntentAt || job.submissionMayHaveOccurred ? 'processing' : 'queued';
      await tx
        .update(jobs)
        .set({
          state: next,
          cancelRequested: false,
          message: '已请求继续检查。',
          nextCheckAt: now,
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id));
      return;
    }
    if (b.action === 'retry') {
      if (!['failed', 'cancelled'].includes(job.state) || job.leaseToken)
        throw new AuthError(409, 'INVALID_STATE', '尚未确认原发送结束，不能重发。');
      const reason = this.reason(s);
      if (reason) throw new AuthError(409, 'APPROVAL_INVALID', reason);
      const [pendingAccount] = await tx
        .select({ id: operations.id })
        .from(operations)
        .where(
          and(
            eq(operations.accountId, job.accountId),
            inArray(operations.status, ['publishing', 'awaiting_manual', 'verification_required']),
          ),
        )
        .limit(1);
      if (pendingAccount)
        throw new AuthError(423, 'PUBLICATION_LOCKED', '该账号另有未完成发送，请先核实。');
      if (!s.preview || digest(this.payload(s)) !== s.preview.payloadHash)
        throw new AuthError(409, 'APPROVAL_INVALID', '请重新确认当前发布预览。');
      const [previous] = await tx.select().from(dispatches).where(eq(dispatches.id, job.id));
      if (!previous) throw new AuthError(409, 'INVALID_STATE', '原发送记录缺失。');
      if (s.preview.approvalId !== previous.approvalId)
        throw new AuthError(
          409,
          'APPROVAL_INVALID',
          '原操作绑定了其他批准，请保存新内容版本后再发布。',
        );
      const id = randomUUID();
      await tx.insert(dispatches).values({
        id,
        operationId: job.operationId,
        dispatchNo: previous.dispatchNo + 1,
        previousDispatchId: job.id,
        reason: b.reason,
        approvalId: previous.approvalId,
        channel: 'browser',
        status: 'publishing',
        startedBy: actor.id,
        startedAt: now,
      });
      await tx.insert(jobs).values({
        id,
        operationId: job.operationId,
        teamId: actor.teamId,
        taskId: s.task.id,
        accountId: job.accountId,
        confirmationId: s.preview.id,
        state: 'queued',
        phase: 'preflight',
        message: '已显式授权重试。',
        nextCheckAt: now,
      });
      await tx
        .update(operations)
        .set({ status: 'publishing', currentDispatchId: id, updatedAt: now })
        .where(eq(operations.id, job.operationId));
      await tx
        .update(tasks)
        .set({ activePublishOperationId: job.operationId })
        .where(eq(tasks.id, s.task.id));
      return;
    }
    const { url, postId } = this.verifyResultCommand(s, b);
    const state = b.action === 'confirm_published' ? 'published' : 'failed';
    await tx
      .update(jobs)
      .set({
        state,
        phase: 'finished',
        message: `人工核实：${b.reason}`,
        url,
        platformPostId: postId,
        cancelRequested: false,
        leaseToken: null,
        leaseExpiresAt: null,
        nextCheckAt: null,
        updatedAt: now,
        observations: [
          ...job.observations,
          { at: now.toISOString(), status: state, message: `人工核实：${b.reason}`, url },
        ],
      })
      .where(eq(jobs.id, job.id));
    await tx
      .update(dispatches)
      .set({ status: state, url, platformPostId: postId, finishedAt: now })
      .where(eq(dispatches.id, job.id));
    await tx
      .update(operations)
      .set({ status: state, updatedAt: now })
      .where(eq(operations.id, job.operationId));
    await tx
      .update(tasks)
      .set({
        activePublishOperationId: null,
        ...(state === 'published'
          ? { publishedOperationId: job.operationId, lifecycle: 'published' as const }
          : {}),
      })
      .where(eq(tasks.id, s.task.id));
  }
  private verifyResultCommand(
    s: Awaited<ReturnType<BrowserPublicationService['load']>>,
    body: Record<string, unknown>,
  ) {
    const b = BrowserPublicationCommandSchema.parse(body),
      job = s.job;
    if (
      !job ||
      job.id !== b.dispatchId ||
      s.task.activePublishOperationId !== job.operationId ||
      job.leaseToken ||
      job.leaseExpiresAt ||
      !['awaiting_user', 'processing', 'verification_required'].includes(job.state) ||
      !b.manualConfirmed
    )
      throw new AuthError(409, 'INVALID_STATE', '请先停止执行并明确核实实际作品。');
    if (b.action === 'confirm_published') {
      const url = b.url ? URL.parse(b.url) : null;
      const match = url?.pathname.match(/^\/(?:video|note)\/(\d+)\/?$/);
      if (
        !url ||
        url.protocol !== 'https:' ||
        !['www.douyin.com', 'douyin.com'].includes(url.hostname) ||
        !match ||
        url.username ||
        url.password ||
        url.port
      )
        throw new AuthError(400, 'VALIDATION_ERROR', '需要该条公开抖音作品的 HTTPS 链接。');
      return { url: `https://www.douyin.com${url.pathname}`, postId: match[1]! };
    }
    return { url: null, postId: null };
  }
}
