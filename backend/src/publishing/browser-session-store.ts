import { createHash } from 'node:crypto';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { BrowserSessionAction, BrowserSessionView, Session } from '@multi-agent-ops/shared';
import type { createBusinessDatabase } from '../database.js';
import { AuthError } from '../auth.js';
import { lockEditorialTeam } from '../editorial-state.js';
import {
  accounts,
  members,
  tasks,
  auditEvents,
  idempotencyRecords,
  publicationOperations,
  browserPublicationJobs,
} from '../schema.js';

type Database = ReturnType<typeof createBusinessDatabase>['db'];
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type BrowserActor = Session['member'];
export type BrowserAccount = {
  id: string;
  teamId: string;
  platformAccountId: string;
  registrationVersion: number;
};
export type SessionCommandBody = {
  expectedRegistrationVersion: number;
  expectedSessionId: string | null;
};
export type SessionCommandInput = {
  actor: BrowserActor;
  accountId: string;
  operation: BrowserSessionAction;
  body: SessionCommandBody;
  key: string;
  requestId: string;
};
export interface BrowserSessionStore {
  account(actor: BrowserActor, accountId: string): Promise<BrowserAccount>;
  admit(
    input: SessionCommandInput,
    accepted: BrowserSessionView,
    validate: () => void,
  ): Promise<{ replayed: boolean; data: BrowserSessionView }>;
  finish(input: SessionCommandInput, data: BrowserSessionView): Promise<void>;
}
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scope = (input: SessionCommandInput) =>
  hash([input.actor.teamId, input.actor.id, input.accountId, input.operation]);

export class DatabaseBrowserSessionStore implements BrowserSessionStore {
  constructor(private readonly db: Database) {}
  private async read(connection: Database | Transaction, actor: BrowserActor, accountId: string) {
    const [member] = await connection
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.id, actor.id),
          eq(members.teamId, actor.teamId),
          eq(members.version, actor.version),
          eq(members.role, actor.role),
          eq(members.status, 'active'),
        ),
      );
    if (!member) throw new AuthError(403, 'FORBIDDEN', '成员状态已变化，请重新登录。');
    if (!/^[a-f0-9-]{36}$/i.test(accountId))
      throw new AuthError(404, 'NOT_FOUND', '账号不存在或不可访问。');
    const [account] = await connection
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.teamId, actor.teamId)));
    if (!account) throw new AuthError(404, 'NOT_FOUND', '账号不存在或不可访问。');
    if (
      account.platform !== 'douyin' ||
      !account.platformAccountId ||
      account.registrationVersion < 1
    )
      throw new AuthError(409, 'ACCOUNT_UNAUTHORIZED', '请联系管理员先登记目标抖音账号。');
    return {
      id: account.id,
      teamId: account.teamId,
      platformAccountId: account.platformAccountId,
      registrationVersion: account.registrationVersion,
    };
  }
  account(actor: BrowserActor, accountId: string) {
    return this.read(this.db, actor, accountId);
  }
  async admit(input: SessionCommandInput, accepted: BrowserSessionView, validate: () => void) {
    return this.db.transaction(async (tx) => {
      await lockEditorialTeam(tx, input.actor.teamId);
      const account = await this.read(tx, input.actor, input.accountId);
      if (account.registrationVersion !== input.body.expectedRegistrationVersion)
        throw new AuthError(409, 'REVISION_CONFLICT', '账号登记已变化，请刷新后重新核对。');
      const scopeHash = scope(input),
        keyHash = hash(input.key),
        fingerprint = hash(input.body);
      const [prior] = await tx
        .select()
        .from(idempotencyRecords)
        .where(
          and(eq(idempotencyRecords.scopeHash, scopeHash), eq(idempotencyRecords.keyHash, keyHash)),
        );
      const now = new Date();
      if (prior && prior.expiresAt > now) {
        if (prior.requestFingerprint !== fingerprint)
          throw new AuthError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            '同一动作标识不能用于不同的浏览器请求。',
          );
        return { replayed: true, data: prior.responseBody as BrowserSessionView };
      }
      if (prior) {
        // The replay window elapsed: the same key may be used again and the record replaced.
        await tx
          .delete(idempotencyRecords)
          .where(
            and(
              eq(idempotencyRecords.scopeHash, scopeHash),
              eq(idempotencyRecords.keyHash, keyHash),
            ),
          );
      }
      validate();
      if (input.operation !== 'checkBrowserSession') {
        const active = await tx
          .select({ job: browserPublicationJobs, operation: publicationOperations })
          .from(tasks)
          .leftJoin(
            publicationOperations,
            eq(publicationOperations.id, tasks.activePublishOperationId),
          )
          .leftJoin(
            browserPublicationJobs,
            eq(browserPublicationJobs.id, publicationOperations.currentDispatchId),
          )
          .where(
            and(
              eq(tasks.teamId, input.actor.teamId),
              eq(tasks.accountId, account.id),
              isNotNull(tasks.activePublishOperationId),
            ),
          );
        // A restart loses the in-memory window. A stopped job must still allow
        // opening it for login/result inspection. This never releases the job or
        // resets submission markers; close and new publications remain guarded.
        const inspectOnly =
          input.operation === 'openBrowserSession' &&
          active.every(
            ({ job, operation }) =>
              !!job &&
              job.operationId === operation?.id &&
              !job.leaseToken &&
              !job.leaseExpiresAt &&
              ((operation.status === 'publishing' &&
                job.state === 'awaiting_user' &&
                !job.cancelRequested &&
                !job.submitIntentAt &&
                !job.submissionMayHaveOccurred &&
                accepted.browserState !== 'open') ||
                (operation.status === 'verification_required' &&
                  job.state === 'verification_required')),
          );
        if (active.length && !inspectOnly)
          throw new AuthError(
            423,
            'PUBLICATION_LOCKED',
            '账号存在未决发布，暂不能打开或关闭发布浏览器。',
          );
      }
      await tx.insert(idempotencyRecords).values({
        scopeHash,
        keyHash,
        requestFingerprint: fingerprint,
        responseStatus: 202,
        responseBody: accepted,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 86400000),
      });
      await tx.insert(auditEvents).values({
        teamId: input.actor.teamId,
        actorType: 'member',
        actorId: input.actor.id,
        action: `browser_session.${input.operation}.accepted`,
        targetType: 'account',
        targetId: account.id,
        outcome: 'succeeded',
        requestId: input.requestId,
      });
      return { replayed: false, data: accepted };
    });
  }
  async finish(input: SessionCommandInput, data: BrowserSessionView) {
    await this.db.transaction(async (tx) => {
      await tx
        .update(idempotencyRecords)
        .set({ status: 'completed', responseBody: data })
        .where(
          and(
            eq(idempotencyRecords.scopeHash, scope(input)),
            eq(idempotencyRecords.keyHash, hash(input.key)),
            // A late completion must not overwrite a record re-created after the replay window.
            eq(idempotencyRecords.requestFingerprint, hash(input.body)),
          ),
        );
      await tx.insert(auditEvents).values({
        teamId: input.actor.teamId,
        actorType: 'member',
        actorId: input.actor.id,
        action: `browser_session.${input.operation}.completed`,
        targetType: 'account',
        targetId: input.accountId,
        outcome: data.error ? 'failed' : 'succeeded',
        requestId: input.requestId,
        reason: data.message,
      });
    });
  }
}
