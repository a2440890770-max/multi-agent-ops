import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import type { BrowserPublicationState } from '@multi-agent-ops/shared';
import {
  accounts,
  auditEvents,
  browserPublicationJobs as jobs,
  members,
  publicationPreviews as previews,
  publicationAssets as assets,
  publicationDispatches as dispatches,
  publicationOperations as operations,
  tasks,
} from '../schema.js';
import { BrowserPublicationService, bindingKey, digest } from './publication-service.js';
import {
  DouyinPageAdapter,
  DOUYIN_IMAGE_THUMB_SELECTOR,
  PublicationPageError,
  type PublicationPageAdapter,
  type PublicationObservation,
  type PublicationFiles,
} from './douyin-page-adapter.js';

type Job = typeof jobs.$inferSelect;
export class BrowserPublicationWorker {
  async runOnce() {
    const previous = this.stopped;
    this.stopped = false;
    try {
      await this.tick();
    } finally {
      this.stopped = previous;
    }
  }
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;
  private lastCleanup = 0;
  private running: Promise<void> | undefined;
  constructor(
    private readonly service: BrowserPublicationService,
    private readonly adapter: PublicationPageAdapter = new DouyinPageAdapter(),
  ) {}
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    const poll = () => {
      if (this.stopped) return;
      this.running = this.tick()
        .catch(() => undefined)
        .finally(() => {
          this.running = undefined;
          if (!this.stopped) this.timer = setTimeout(poll, 2000);
        });
    };
    poll();
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
  async tick() {
    const now = new Date();
    if (now.getTime() - this.lastCleanup > 3600000) {
      const referenced = await this.service.db.select({ key: assets.storageKey }).from(assets);
      await this.service.store.cleanupOrphans(new Set(referenced.map((r) => r.key)));
      this.lastCleanup = now.getTime();
    }
    const claim = await this.service.db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(jobs)
        .where(
          and(
            inArray(jobs.state, ['queued', 'running', 'submitting', 'processing']),
            or(isNull(jobs.nextCheckAt), lte(jobs.nextCheckAt, now)),
            or(isNull(jobs.leaseExpiresAt), lte(jobs.leaseExpiresAt, now)),
          ),
        )
        .limit(1)
        .for('update', { skipLocked: true });
      if (!job) return null;
      if (['running', 'submitting'].includes(job.state)) {
        // An expired lease is not proof that the old browser has stopped. Never replay a write.
        await tx
          .update(jobs)
          .set({
            state: 'verification_required',
            submissionMayHaveOccurred: true,
            message: '执行中断，原发送可能已发生；请先确认旧执行已停止并核实结果。',
            leaseToken: null,
            leaseExpiresAt: null,
            nextCheckAt: null,
            updatedAt: now,
          })
          .where(eq(jobs.id, job.id));
        await tx
          .update(operations)
          .set({ status: 'verification_required', updatedAt: now })
          .where(eq(operations.id, job.operationId));
        await tx
          .update(dispatches)
          .set({ status: 'verification_required' })
          .where(eq(dispatches.id, job.id));
        return null;
      }
      const token = randomUUID();
      const [claimed] = await tx
        .update(jobs)
        .set({
          state: job.submitIntentAt || job.submissionMayHaveOccurred ? 'processing' : 'running',
          leaseToken: token,
          leaseExpiresAt: new Date(now.getTime() + 30000),
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id))
        .returning();
      return claimed!;
    });
    if (!claim) return;
    const job = claim;
    let leaseLost = false;
    let submitMayHaveOccurred = !!job.submitIntentAt || job.submissionMayHaveOccurred;
    let runtimePage: Page | undefined;
    const heartbeat = setInterval(() => {
      void this.service.db
        .update(jobs)
        .set({ leaseExpiresAt: new Date(Date.now() + 30000) })
        .where(and(eq(jobs.id, job.id), eq(jobs.leaseToken, job.leaseToken!)))
        .returning({ id: jobs.id })
        .then((rows) => {
          if (!rows.length) leaseLost = true;
        })
        .catch(() => {
          leaseLost = true;
        });
    }, 5000);
    let account: typeof accounts.$inferSelect | undefined;
    const active = async () => {
      if (this.stopped || leaseLost)
        throw new PublicationPageError('EXECUTOR_STOPPED', '执行器已停止或执行权已失效。');
      const [current] = await this.service.db
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, job.id), eq(jobs.leaseToken, job.leaseToken!)));
      if (!current || current.cancelRequested)
        throw new PublicationPageError('CANCELLED', '已请求停止本次发布。');
      const s = await this.service.load(this.service.db, job.taskId, job.teamId);
      if (s.task.activePublishOperationId !== job.operationId || s.task.lifecycle !== 'open')
        throw new PublicationPageError('PUBLICATION_INVALID', '任务发布状态已变化。');
      const reason = this.service.reason(s, true);
      if (reason) throw new PublicationPageError('PUBLICATION_INVALID', reason);
      const [owner] = await this.service.db
        .select()
        .from(members)
        .innerJoin(dispatches, eq(dispatches.startedBy, members.id))
        .where(eq(dispatches.id, job.id));
      if (
        !owner ||
        owner.members.teamId !== job.teamId ||
        owner.members.status !== 'active' ||
        !['admin', 'operator'].includes(owner.members.role)
      )
        throw new PublicationPageError(
          'AUTHORITY_REVOKED',
          '发布授权人的权限已撤销，已停止自动动作。',
        );
    };
    try {
      const [preview] = await this.service.db
        .select()
        .from(previews)
        .where(eq(previews.id, job.confirmationId));
      if (!preview) throw new PublicationPageError('SNAPSHOT_INVALID', '冻结发布快照缺失。');
      const payload = preview.payload;
      [account] = await this.service.db
        .select()
        .from(accounts)
        .where(eq(accounts.id, job.accountId));
      if (
        !account ||
        bindingKey(account) !== payload.bindingKey ||
        digest(payload) !== preview.payloadHash
      )
        throw new PublicationPageError('SNAPSHOT_INVALID', '账号或冻结快照已变化。');
      const rows = await this.service.db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.taskId, job.taskId),
            eq(assets.teamId, job.teamId),
            inArray(
              assets.id,
              payload.assets.map((a) => a.id),
            ),
          ),
        );
      const files: PublicationFiles = [];
      for (let i = 0; i < payload.assets.length; i++) {
        const meta = payload.assets[i]!,
          row = rows.find((a) => a.id === meta.id);
        if (!row || digest(row.metadata) !== digest(meta))
          throw new PublicationPageError('ASSET_CHANGED', '冻结图片元数据已变化。');
        files.push({
          name: `${String(i + 1).padStart(2, '0')}-${meta.id}.${meta.mimeType === 'image/png' ? 'png' : 'jpg'}`,
          mimeType: meta.mimeType,
          buffer: await this.service.store.read(row.storageKey, meta),
        });
      }
      if (job.cancelRequested) throw new PublicationPageError('CANCELLED', '已请求停止本次发布。');
      const browserAccount = {
        id: account.id,
        teamId: account.teamId,
        platformAccountId: account.platformAccountId!,
        registrationVersion: account.registrationVersion,
      };
      await this.service.browsers.withPublicationPage(browserAccount, async (page) => {
        runtimePage = page;
        if (job.submitIntentAt || job.submissionMayHaveOccurred) {
          // Read-only recovery. No upload/fill/submit is reachable from this branch.
          const observation = await this.adapter.observe(page, payload, job.platformPostId, files);
          await this.observe(job, observation);
          return;
        }
        await active();
        await this.phase(job, 'open_editor', '正在检查登录、上传成品图片并填写冻结文案。');
        await this.adapter.prepare(page, payload, files, active);
        await active();
        await this.phase(job, 'verify_preview', '正在核对平台预览、图片顺序和公开范围。');
        await this.adapter.verify(page, payload, files);
        await active();
        // Persist intent before the single click. Any ambiguous outcome after this point is read-only.
        await this.service.db.transaction(async (tx) => {
          const [task] = await tx
            .select()
            .from(tasks)
            .where(eq(tasks.id, job.taskId))
            .for('update');
          const [row] = await tx
            .select()
            .from(jobs)
            .where(and(eq(jobs.id, job.id), eq(jobs.leaseToken, job.leaseToken!)))
            .for('update');
          const [creator] = await tx
            .select()
            .from(members)
            .innerJoin(dispatches, eq(dispatches.startedBy, members.id))
            .where(eq(dispatches.id, job.id));
          if (
            !task ||
            !row ||
            row.submitIntentAt ||
            row.cancelRequested ||
            task.activePublishOperationId !== job.operationId ||
            creator?.members.status !== 'active' ||
            creator.members.teamId !== job.teamId ||
            !['admin', 'operator'].includes(creator.members.role)
          )
            throw new PublicationPageError(
              'SUBMIT_GATE_REJECTED',
              '提交前状态或操作者权限已变化。',
            );
          const s = await this.service.load(tx, job.taskId, job.teamId);
          if (
            this.service.reason(s, true) ||
            digest(this.service.payload(s)) !== preview.payloadHash
          )
            throw new PublicationPageError('SUBMIT_GATE_REJECTED', '批准或素材已变化。');
          const now = new Date();
          await tx
            .update(jobs)
            .set({
              state: 'submitting',
              phase: 'submit',
              submitIntentAt: now,
              verificationDeadlineAt: new Date(now.getTime() + 86400000),
              message: '提交意图已记录，正在进行唯一一次平台提交。',
              updatedAt: now,
            })
            .where(eq(jobs.id, job.id));
        });
        submitMayHaveOccurred = true;
        // No retries around this click, including on timeout or network failure.
        const postId = await this.adapter.submit(page);
        await this.service.db
          .update(jobs)
          .set({ platformPostId: postId })
          .where(and(eq(jobs.id, job.id), eq(jobs.leaseToken, job.leaseToken!)));
        const observation = await this.adapter.observe(page, payload, postId, files);
        await this.observe(job, observation);
      });
    } catch (error) {
      let exposedEditor = false;
      if (runtimePage && !runtimePage.isClosed())
        exposedEditor = await runtimePage
          .locator(DOUYIN_IMAGE_THUMB_SELECTOR)
          .count()
          .then((n) => n > 0)
          .catch(() => true);
      submitMayHaveOccurred ||= exposedEditor;
      const message =
        error instanceof PublicationPageError
          ? error.message
          : '浏览器页面或图片校验未完成；请检查专用窗口并核实原发送。';
      const cancelled = error instanceof PublicationPageError && error.code === 'CANCELLED';
      if (account && (cancelled || this.stopped || leaseLost))
        await this.service.browsers
          .fencePublication({
            id: account.id,
            teamId: account.teamId,
            platformAccountId: account.platformAccountId!,
            registrationVersion: account.registrationVersion,
          })
          .catch(() => {
            submitMayHaveOccurred = true;
          });
      if (leaseLost) return;
      const state: BrowserPublicationState = submitMayHaveOccurred
        ? 'verification_required'
        : cancelled
          ? 'cancelled'
          : this.stopped
            ? 'verification_required'
            : 'awaiting_user';
      await this.finish(job, state, message, null, null, exposedEditor);
    } finally {
      clearInterval(heartbeat);
    }
  }
  private async phase(job: Job, phase: string, message: string) {
    const rows = await this.service.db
      .update(jobs)
      .set({ phase, message, updatedAt: new Date() })
      .where(and(eq(jobs.id, job.id), eq(jobs.leaseToken, job.leaseToken!)))
      .returning({ id: jobs.id });
    if (!rows.length) throw new PublicationPageError('EXECUTOR_STOPPED', '执行权已失效。');
  }
  private async observe(job: Job, observation: PublicationObservation) {
    const [current] = await this.service.db.select().from(jobs).where(eq(jobs.id, job.id));
    const expired =
      !!current?.verificationDeadlineAt && current.verificationDeadlineAt.getTime() <= Date.now();
    if (observation.status === 'published' || observation.status === 'failed') {
      await this.finish(
        job,
        observation.status,
        observation.message,
        observation.url,
        observation.postId,
      );
      return;
    }
    const state =
      expired || (observation.status === 'unknown' && !observation.postId)
        ? 'verification_required'
        : 'processing';
    await this.finish(
      job,
      state,
      expired ? '已超过自动核实期限，请人工核实；不会重新发布。' : observation.message,
      observation.url,
      observation.postId,
    );
  }
  private async finish(
    job: Job,
    state: BrowserPublicationState,
    message: string,
    url: string | null,
    postId: string | null,
    mayHaveOccurred = false,
  ) {
    await this.service.db.transaction(async (tx) => {
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, job.taskId)).for('update');
      const [current] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, job.id), eq(jobs.leaseToken, job.leaseToken!)))
        .for('update');
      if (!current || !task || task.activePublishOperationId !== job.operationId) return;
      const now = new Date(),
        terminal = ['published', 'failed', 'cancelled'].includes(state);
      const old = current.observations.at(-1);
      const observation = { at: now.toISOString(), status: state, message, url };
      const observations =
        old?.status === state && old?.message === message && old?.url === url
          ? current.observations
          : [...current.observations, observation];
      const delay =
        current.submitIntentAt && now.getTime() - current.submitIntentAt.getTime() > 1800000
          ? 300000
          : current.submitIntentAt && now.getTime() - current.submitIntentAt.getTime() > 120000
            ? 60000
            : 15000;
      await tx
        .update(jobs)
        .set({
          state,
          phase: terminal ? 'finished' : state === 'processing' ? 'verify_result' : current.phase,
          message,
          url: url ?? current.url,
          platformPostId: postId ?? current.platformPostId,
          submissionMayHaveOccurred: current.submissionMayHaveOccurred || mayHaveOccurred,
          verificationDeadlineAt:
            current.verificationDeadlineAt ??
            (mayHaveOccurred ? new Date(now.getTime() + 86400000) : null),
          leaseToken: null,
          leaseExpiresAt: null,
          nextCheckAt: state === 'processing' ? new Date(now.getTime() + delay) : null,
          observations,
          updatedAt: now,
        })
        .where(eq(jobs.id, job.id));
      const status =
        state === 'published'
          ? 'published'
          : state === 'failed' || state === 'cancelled'
            ? 'failed'
            : state === 'verification_required'
              ? 'verification_required'
              : 'publishing';
      await tx
        .update(dispatches)
        .set({
          status,
          url: url ?? current.url,
          platformPostId: postId ?? current.platformPostId,
          ...(terminal ? { finishedAt: now } : {}),
        })
        .where(eq(dispatches.id, job.id));
      await tx
        .update(operations)
        .set({ status, updatedAt: now })
        .where(and(eq(operations.id, job.operationId), eq(operations.currentDispatchId, job.id)));
      if (terminal)
        await tx
          .update(tasks)
          .set({
            activePublishOperationId: null,
            ...(state === 'published'
              ? { publishedOperationId: job.operationId, lifecycle: 'published' as const }
              : {}),
            revision: task.revision + 1,
            updatedAt: now,
          })
          .where(eq(tasks.id, job.taskId));
      await tx.insert(auditEvents).values({
        teamId: job.teamId,
        taskId: job.taskId,
        actorType: 'system',
        actorId: 'browser-publisher',
        action: `browser_publication.${state}`,
        targetType: 'publication',
        targetId: job.operationId,
        outcome: state === 'failed' ? 'failed' : 'succeeded',
        requestId: randomUUID(),
        reason: message,
      });
    });
  }
}
