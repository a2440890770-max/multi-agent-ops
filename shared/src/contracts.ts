import type { Role } from './domain.js';
import type { ErrorCode } from './api.js';
import type { ResponseModels } from './responses.js';
import { responseSchemas } from './generated/response-schemas.js';
import { z } from 'zod';
import {
  PublicationOrderSchema,
  PublicationPreviewSchema,
  BrowserPublishSchema,
  BrowserPublicationCommandSchema,
} from './browser-publication.js';
import { MemoryManagementSearchSchema } from './schemas/memory-query.js';
import {
  SelectProjectAndAuthorizeResearchSchema,
  RetryResearchAndAuthorizeSchema,
  SubmitMaterialsAndAuthorizeResearchSchema,
  AcceptResearchGapsSchema,
} from './schemas/research-commands.js';
import {
  CreateMemoryPreferenceSchema,
  SaveMemoryCandidateSchema,
  ConfirmMemoryCandidateSchema,
  SetMemoryAvailabilitySchema,
  DeleteMemorySchema,
} from './schemas/memory-write.js';

// Use the same Zod structures at the HTTP boundary and inside the transaction service.
// JSON Schema cannot express cross-record checks; the service also parses with Zod.
function researchBody(schema: z.ZodType): Schema {
  const convert: (value: unknown) => unknown = (value) => {
    if (Array.isArray(value)) return value.map(convert);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== '$schema')
        .map(([key, child]) => (key === 'const' ? ['enum', [child]] : [key, convert(child)])),
    );
  };
  return convert(z.toJSONSchema(schema, { target: 'draft-7' })) as Schema;
}

export type Schema = {
  anyOf?: Schema[];
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: Schema;
  enum?: readonly (string | number | boolean | null)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  format?: string;
  pattern?: string;
  description?: string;
};
const text = (maxLength = 2000, minLength = 1): Schema => ({
  type: 'string',
  minLength,
  maxLength,
});
const id: Schema = { ...text(128), pattern: '^[A-Za-z0-9_-]+$' };
const nullableId: Schema = { ...id, type: ['string', 'null'] };
const integer: Schema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const bool: Schema = { type: 'boolean' };
const list = (items: Schema, minItems = 0): Schema => ({
  type: 'array',
  items,
  minItems,
  maxItems: 100,
});
const choice = (...values: string[]): Schema => ({ type: 'string', enum: values });
const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({ type: 'object', additionalProperties: false, properties, required });
const ids = list(id);
const revision = { expectedRevision: integer };
const version = { ...revision, contentVersionId: id };
const publish = {
  ...version,
  accountId: id,
  approvalId: id,
  contentHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  channel: choice('official_api', 'manual'),
};
const page = { cursor: text(512), limit: { type: 'integer', minimum: 1, maximum: 100 } };
const reason = text(2000);
const read = object(page, []);
const input = (fields: Record<string, Schema>, required?: string[]) => object(fields, required);
const both: readonly Role[] = ['admin', 'operator'];
const admins: readonly Role[] = ['admin'];
const errors: ErrorCode[] = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'REVISION_CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'WORK_LOCKED',
  'PUBLICATION_LOCKED',
  'INVALID_STATE',
  'REVIEW_BLOCKED',
  'APPROVAL_INVALID',
  'ACCOUNT_UNAUTHORIZED',
  'RESULT_UNKNOWN',
  'RATE_LIMITED',
  'DEPENDENCY_UNAVAILABLE',
  'INTERNAL_ERROR',
  'NOT_IMPLEMENTED',
];
export interface Endpoint {
  operationId: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  roles: readonly Role[];
  body?: Schema;
  query?: Schema;
  response: keyof ResponseModels;
  success: 200 | 201 | 202;
  conditions: string;
  transitions: string[];
  audit: string;
  ac: string[];
  repetition: string;
  errors: readonly ErrorCode[];
}
type Definition = Omit<Endpoint, 'success' | 'roles' | 'errors' | 'repetition'> &
  Partial<Pick<Endpoint, 'success' | 'roles' | 'repetition'>>;
const endpoint = (d: Definition): Endpoint => ({
  success: d.method === 'GET' ? 200 : 202,
  roles: both,
  errors,
  repetition:
    d.method === 'GET'
      ? '只读，可重试；分页使用不透明游标。'
      : '须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。',
  ...d,
});
const taskRules = '同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。';
const publishRules = `${taskRules}当前版本、摘要、账号、审核、批准均匹配，账号授权有效，无历史成功发布。`;
const verification = input(
  {
    ...version,
    dispatchId: id,
    accountId: id,
    conclusion: choice('published', 'not_published', 'unknown'),
    platformPostId: text(128),
    url: { ...text(2048), format: 'uri' },
    observedContentHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    evidenceIds: list(id),
    observedAccountId: { ...text(128), pattern: '^[A-Za-z0-9_-]{1,128}$' },
    observedBody: text(20000, 0),
    manualConfirmed: bool,
    note: reason,
    previousDispatchFenced: bool,
  },
  [
    'expectedRevision',
    'contentVersionId',
    'dispatchId',
    'accountId',
    'conclusion',
    'evidenceIds',
    'note',
  ],
);

/** Live manual editorial and mock execution routes coexist with explicitly marked contract-only routes. */
export const endpoints: readonly Endpoint[] = [
  ...(
    [
      [
        'getBrowserPublication',
        'GET',
        '/tasks/:taskId/browser-publication',
        '读取图文发布准备和进度',
        null,
      ],
      [
        'uploadPublicationAsset',
        'POST',
        '/tasks/:taskId/publication-assets',
        '上传原始成品图片（multipart：metadata JSON 与 file）',
        null,
      ],
      [
        'orderPublicationAssets',
        'PUT',
        '/tasks/:taskId/publication-assets/order',
        '排序或移除成品图片',
        PublicationOrderSchema,
      ],
      [
        'confirmPublicationPreview',
        'POST',
        '/tasks/:taskId/publication-preview-confirmations',
        '确认并冻结完整发布预览',
        PublicationPreviewSchema,
      ],
      [
        'createBrowserPublication',
        'POST',
        '/tasks/:taskId/browser-publications',
        '显式授权并排队浏览器发布',
        BrowserPublishSchema,
      ],
      [
        'commandBrowserPublication',
        'POST',
        '/tasks/:taskId/browser-publication/commands',
        '继续、核实、取消或显式重试原发送',
        BrowserPublicationCommandSchema,
      ],
    ] as const
  ).map(([operationId, method, path, summary, schema]) =>
    endpoint({
      operationId,
      method,
      path,
      summary,
      response: 'BrowserPublication',
      success: method === 'GET' ? 200 : 202,
      ...(schema ? { body: researchBody(schema) } : {}),
      conditions:
        '同团队管理员或运营；写入要求 Origin、CSRF、幂等键及当前任务版本。发布须有效批准、有序成品图、有效预览及独立授权。',
      transitions: ['预览确认不发布；点击发布后后台执行；提交标记后只核实、不自动重发。'],
      audit: 'browser_publication.command',
      ac: ['AC-14', 'AC-21', 'AC-22'],
    }),
  ),
  endpoint({
    operationId: 'login',
    method: 'POST',
    path: '/auth/login',
    summary: '成员登录',
    roles: [],
    body: input({ login: text(254), password: text(256, 8) }),
    response: 'Session',
    success: 200,
    conditions:
      '内部成员口令登录；成员 active；统一凭据错误，账号/IP 持久限流；可信 Origin；成功设置 HttpOnly 会话 Cookie，绝对有效 8 小时。',
    transitions: [],
    audit: 'auth.login（不含口令）',
    ac: ['AC-08'],
    repetition:
      '须 Idempotency-Key；凭据仍有效时同键同请求复用原会话，权限反映当前成员角色；同键不同请求 409；已退出、过期或撤销的会话不复活。重放材料仅加密持久化。',
  }),
  endpoint({
    operationId: 'logout',
    method: 'POST',
    path: '/auth/logout',
    summary: '退出并撤销当前会话',
    response: 'Logout',
    success: 200,
    conditions: '允许会话已过期；校验同源，已有会话须 CSRF。',
    transitions: [],
    audit: 'auth.logout',
    ac: ['AC-08'],
    repetition: '重复退出返回 signedOut=true；清除 Cookie。',
  }),
  endpoint({
    operationId: 'getMe',
    method: 'GET',
    path: '/auth/me',
    summary: '当前成员与权限',
    response: 'Session',
    conditions: '有效会话；禁用成员的会话立即失效。',
    transitions: [],
    audit: '安全访问日志',
    ac: ['AC-08'],
  }),
  endpoint({
    operationId: 'listMembers',
    method: 'GET',
    path: '/members',
    summary: '查询团队成员',
    roles: admins,
    query: read,
    response: 'Members',
    conditions: '仅管理员；不返回凭据。',
    transitions: [],
    audit: '安全访问日志',
    ac: ['AC-08'],
  }),
  endpoint({
    operationId: 'updateMember',
    method: 'PATCH',
    path: '/members/:memberId',
    summary: '修改成员角色或状态',
    roles: admins,
    body: input({
      expectedVersion: integer,
      role: choice('admin', 'operator'),
      status: choice('active', 'disabled'),
    }),
    response: 'Member',
    success: 200,
    conditions: '比较成员版本；不能禁用或降级最后一名 active 管理员；禁用立即撤销会话。',
    transitions: [],
    audit: 'member.updated',
    ac: ['AC-08'],
  }),
  endpoint({
    operationId: 'getAccount',
    method: 'GET',
    path: '/accounts/:accountId',
    summary: '账号及授权摘要',
    response: 'Account',
    conditions: '同团队固定账号；不返回令牌。',
    transitions: [],
    audit: '安全访问日志',
    ac: ['AC-08', 'AC-14'],
  }),
  endpoint({
    operationId: 'authorizeAccount',
    method: 'POST',
    path: '/accounts/:accountId/authorization-sessions',
    summary: '创建官方账号授权会话',
    roles: admins,
    response: 'AuthorizationSession',
    conditions:
      '仅管理员；官方授权 URL 白名单、短期 state、防 CSRF；不接收或返回明文密钥。授权回调实现留到集成阶段。',
    transitions: [],
    audit: 'account.authorization_requested',
    ac: ['AC-08', 'AC-14'],
  }),
  ...(
    [
      [
        'getBrowserSession',
        'GET',
        '/accounts/:accountId/browser-session',
        '读取本机发布浏览器状态',
      ],
      [
        'openBrowserSession',
        'POST',
        '/accounts/:accountId/browser-session/open',
        '打开专用发布浏览器',
      ],
      [
        'closeBrowserSession',
        'POST',
        '/accounts/:accountId/browser-session/close',
        '关闭专用发布浏览器',
      ],
      [
        'checkBrowserSession',
        'POST',
        '/accounts/:accountId/browser-session/check',
        '检查当前浏览器登录状态',
      ],
    ] as const
  ).map(([operationId, method, path, summary]) =>
    endpoint({
      operationId,
      method,
      path,
      summary,
      response: 'BrowserSession',
      success: method === 'GET' ? 200 : 202,
      ...(method === 'POST'
        ? {
            body: input({
              expectedRegistrationVersion: integer,
              expectedSessionId: {
                type: ['string', 'null'],
                minLength: 36,
                maxLength: 36,
                pattern: '^[a-f0-9-]{36}$',
              },
            }),
          }
        : {}),
      conditions:
        '同团队已登记抖音账号；管理员及运营可操作既有账号会话，不能变更登记。写入校验账号登记版本、会话ID、Origin/CSRF及动作幂等。打开/关闭不允许与未决发布并行；检查只读页面，仅确认是否登录，不提取或比较账号ID，无法可靠判断时保持待确认。运行状态不代表发布授权。',
      transitions: [],
      audit: method === 'GET' ? '访问日志' : `browser_session.${operationId}`,
      repetition:
        method === 'GET'
          ? '只读当前进程状态；重启后不沿用历史核验结论。'
          : '同键同请求不再次执行，重放已保存响应；动作处理中返回接受时状态；随后GET读取当前状态。同键不同请求409。',
      ac: ['AC-08', 'AC-14'],
    }),
  ),
  endpoint({
    operationId: 'getAccountRegistration',
    method: 'GET',
    path: '/account-registration',
    summary: '读取团队目标抖音账号登记',
    response: 'AccountRegistration',
    conditions: '同团队；无账号时 account=null；仅返回公开账号标识及人工操作资格，不返回凭据。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-08'],
  }),
  endpoint({
    operationId: 'registerAccount',
    method: 'PUT',
    path: '/account-registration',
    roles: admins,
    summary: '登记抖音账号与人工操作资格',
    body: input({
      expectedVersion: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      displayName: text(100),
      platformAccountId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' },
      manualPublishEnabled: bool,
      manualAuthorizationConfirmed: bool,
      reason,
    }),
    response: 'AccountRegistration',
    success: 200,
    conditions:
      '仅管理员；expectedVersion 比较登记版本（未登记为0）；启用须显式确认人工操作资格；不改变官方授权。真实UID变更或首次登记使相关旧批准失效并递增任务revision；幂等重放不重复更新。',
    transitions: [],
    audit: 'account.registered',
    ac: ['AC-05', 'AC-08'],
  }),
  endpoint({
    operationId: 'getManualPublicationEntry',
    method: 'GET',
    path: '/tasks/:taskId/manual-publication-entry',
    summary: '核对人工发布入口的目标账号与已批准版本',
    response: 'ManualPublicationEntry',
    conditions:
      '同团队；账号已登记且人工资格启用；当前版本、摘要、有效批准、审核和当前配置匹配；基础检查通过；任务开放且无工作/发布锁；只读预览，不创建交接、不冻结、不发送。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-05', 'AC-08'],
  }),
  endpoint({
    operationId: 'createTask',
    method: 'POST',
    path: '/tasks',
    summary: '创建草稿任务，不自动执行',
    body: input(
      {
        title: text(120),
        originalRequest: text(10000),
        referenceInputs: list(input({ label: text(200), url: { ...text(2048), format: 'uri' } })),
      },
      ['title', 'originalRequest'],
    ),
    response: 'TaskDetail',
    success: 201,
    conditions:
      '团队已配置唯一账号时由服务端绑定；未配置时允许先保存草稿，accountId 和 account 为 null，后续绑定；标题和原始要求不能仅含空白，原文保留；revision=1、lifecycle=open；所有当前引用为空，不创建执行尝试。',
    transitions: ['A01'],
    audit: 'task.created',
    ac: ['AC-01'],
  }),
  endpoint({
    operationId: 'listTasks',
    method: 'GET',
    path: '/tasks',
    summary: '分页查询任务及四维状态',
    query: input(
      {
        ...page,
        q: text(120),
        lifecycle: choice('open', 'terminated', 'published'),
        execution: choice(
          'awaiting_clarification',
          'awaiting_selection',
          'awaiting_materials',
          'awaiting_analysis',
          'awaiting_research_retry',
          'awaiting_content',
          'queued',
          'running',
          'manual_required',
          'ready',
          'failed',
          'cancelled',
        ),
        approval: choice('not_requested', 'pending', 'approved', 'invalidated'),
        publication: choice(
          'not_published',
          'awaiting_manual',
          'publishing',
          'verification_required',
          'published',
          'failed',
        ),
      },
      [],
    ),
    response: 'Tasks',
    conditions: '同团队；筛选 AND 组合；updatedAt DESC,id DESC 稳定游标。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-01', 'AC-10'],
  }),
  endpoint({
    operationId: 'getTask',
    method: 'GET',
    path: '/tasks/:taskId',
    summary: '任务详情、锁与操作资格',
    response: 'TaskDetail',
    conditions:
      '同团队成员可查看；一次一致性快照读取任务和绑定账号摘要，未绑定账号正常返回 null；返回当前步骤和 errorMessage；不存在或跨团队统一 404；历史创建人缺失或账号跨团队错绑返回 409 INVALID_STATE；actions 是服务端建议，每次写入仍须重校验。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-01', 'AC-10'],
  }),
  endpoint({
    operationId: 'taskHistory',
    method: 'GET',
    path: '/tasks/:taskId/history',
    summary: '执行步骤、尝试与审计',
    query: read,
    response: 'History',
    conditions:
      '同团队；cursor 仅作用于 audit；每任务最多 100 次完整尝试，attempts/steps 及 clarificationAnswers 完整返回；包含模拟模式标识，不含配置快照、内部推理或凭据。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-03', 'AC-10', 'AC-11'],
  }),
  endpoint({
    operationId: 'clarifyTask',
    method: 'POST',
    path: '/tasks/:taskId/clarifications',
    summary: '答复当前尝试的澄清问题',
    body: input({
      ...revision,
      attemptId: id,
      answers: list(input({ questionId: id, answer: text(4000) }), 1),
    }),
    response: 'TaskDetail',
    conditions:
      '同团队、任务 open、当前 attempt=awaiting_clarification，执行模式与当前执行器一致，无取消意图；原子比较 expectedRevision 与 attemptId；追加当前未答问题的非空答复，不覆盖历史。部分答复继续等待；全部答复后继续同一 attempt。agent 模式新增 Supervisor 步骤并重新判断答复语义，不重复抓榜；mock 模式保留非空判断。',
    transitions: ['E02', 'E03'],
    audit: 'task.clarified',
    ac: ['AC-02'],
  }),
  endpoint({
    operationId: 'startTask',
    method: 'POST',
    path: '/tasks/:taskId/attempts',
    summary: '首次启动完整执行',
    body: input(
      { ...revision, simulationScenario: choice('success', 'failure', 'clarification') },
      ['expectedRevision'],
    ),
    response: 'TaskDetail',
    conditions: `${taskRules}尚无完整尝试且无遗留执行状态；按服务端配置创建 mock 或 agent 尝试。mock 的 simulationScenario 默认 success；agent 拒绝模拟情形，冻结运行配置、计价和账号上下文，创建热榜及 Supervisor 步骤；启动仅授权榜单获取及任务判断，Research 需另行选题并明确授权，启动任务本身不授权深入研究。`,
    transitions: ['E01', 'A05'],
    audit: 'attempt.started',
    ac: ['AC-01', 'AC-03', 'AC-05'],
  }),
  endpoint({
    operationId: 'stopAttempt',
    method: 'POST',
    path: '/tasks/:taskId/attempts/:attemptId/stop',
    summary: '停止本次执行以便编辑',
    body: input({ ...revision, reason }),
    response: 'TaskDetail',
    conditions:
      '当前尝试属于活跃状态，任务 open；事务记录取消并隔离旧 generation，拒绝迟到结果，任务仍 open。agent 模式通过心跳撤销执行权和 HTTP 断开取消远端 SDK；保留未知消耗预占额度，不自动重发。',
    transitions: ['E10', 'E11', 'E12'],
    audit: 'attempt.stop_requested / attempt.stopped',
    ac: ['AC-07'],
  }),
  endpoint({
    operationId: 'retryTask',
    method: 'POST',
    path: '/tasks/:taskId/attempt-retries',
    summary: '从失败阶段继续或重新执行',
    body: input(
      {
        ...revision,
        previousAttemptId: nullableId,
        restartTerminated: bool,
        reason,
        simulationScenario: choice('success', 'failure', 'clarification'),
      },
      ['expectedRevision', 'previousAttemptId', 'restartTerminated', 'reason'],
    ),
    response: 'TaskDetail',
    conditions:
      'restartTerminated 必须 false；previousAttemptId 匹配当前已结束尝试，无工作槽。agent 模式拒绝 simulationScenario；内容生成或审核失败时，复用已校验的资料和已保存的稿件，在原尝试追加重试步骤，保留历史及累计预算。尚未形成研究交接的已选题任务使用独立的研究授权入口。其余任务创建新尝试。',
    transitions: ['E13', 'A05'],
    audit: 'attempt.editorial_resumed / attempt.retried',
    ac: ['AC-03', 'AC-05', 'AC-07'],
  }),
  endpoint({
    operationId: 'selectProjectAndAuthorizeResearch',
    method: 'POST',
    path: '/tasks/:taskId/project-selection',
    summary: '选定项目并授权初次研究',
    body: researchBody(SelectProjectAndAuthorizeResearchSchema),
    response: 'ResearchCommand',
    conditions:
      '当前真实 attempt 等待选题、无租约/取消/发布锁；候选属于冻结榜单；任务只能选一次。选题、未消耗 initial 授权、Supervisor 排队、revision、审计和幂等响应同事务。authorizeResearch 必须 true。Research 未显式配置或存储未就绪时拒绝执行；202 仅表示排队，实际分派时才消耗授权。',
    transitions: [],
    audit: 'research.project_selected_and_authorized',
    ac: ['D9-TX-01', 'D9-TX-04', 'D9-TX-05'],
  }),
  endpoint({
    operationId: 'listResearchResults',
    method: 'GET',
    path: '/tasks/:taskId/research-results',
    summary: '查看正文资料版本历史',
    query: object({ ...page, attemptId: id }, []),
    response: 'ResearchResults',
    conditions:
      '同团队只读；默认当前 attempt，可查询历史 attempt。按版本倒序分页；旧报告只作历史查看，不能自动成为新轮输入。',
    transitions: [],
    audit: '访问日志',
    ac: ['D9-REPORT-HISTORY'],
  }),
  endpoint({
    operationId: 'getResearchResult',
    method: 'GET',
    path: '/tasks/:taskId/research-results/:resultId',
    summary: '读取完整正文资料及证据',
    response: 'ResearchResult',
    conditions:
      '同团队及同任务；返回校验后完整正文、来源、实际材料和本轮工具记录，不返回租约或服务凭据。',
    transitions: [],
    audit: '访问日志',
    ac: ['D9-REPORT-EVIDENCE'],
  }),
  endpoint({
    operationId: 'getResearchSubmission',
    method: 'GET',
    path: '/tasks/:taskId/research-submissions/:submissionId',
    summary: '查看已提交资料与补查授权范围',
    response: 'ResearchSubmission',
    conditions: '同团队及同任务；读取不可变资料批次、一手确认及单轮官网范围；不产生新的访问授权。',
    transitions: [],
    audit: '访问日志',
    ac: ['D9-MATERIAL-HISTORY'],
  }),
  endpoint({
    operationId: 'retryResearchAndAuthorize',
    method: 'POST',
    path: '/tasks/:taskId/research-attempt-retries',
    summary: '新建尝试并重新授权研究',
    body: researchBody(RetryResearchAndAuthorizeSchema),
    response: 'ResearchCommand',
    conditions:
      '已有选题，当前真实 attempt 为 failed/cancelled，任务 open 且无发布锁。新 attempt、新 initial 授权、指针/generation、批准失效、排队、revision、审计和幂等响应同事务。沿用原选题/榜单，不抓榜、不复用旧报告或旧补交资料/官网权限；预算累计不重置。Research 未就绪返回 503，无业务写入。',
    transitions: [],
    audit: 'research.attempt_retried_and_authorized',
    ac: ['D9-TX-02', 'D9-TX-07', 'D9-TX-08'],
  }),
  endpoint({
    operationId: 'submitMaterialsAndAuthorizeResearch',
    method: 'POST',
    path: '/tasks/:taskId/research-supplements',
    summary: '提交可选资料并授权补查',
    body: researchBody(SubmitMaterialsAndAuthorizeResearchSchema),
    response: 'ResearchCommand',
    conditions:
      '当前真实 attempt 为 awaiting_materials/awaiting_analysis/awaiting_content，无租约/取消/其他工作/待用授权/发布锁。基版必须为当前 attempt 最新正文资料包，只选该报告关联的问题。允许零资料；分析重试保持原资料范围并复用有效分片。新资料/确认、提交批次、supplement 授权及排队同事务。官网范围仅本轮生效，一手确认由宿主绑定文本版本；不抓取链接。Research 未就绪返回 503，无业务写入。',
    transitions: [],
    audit: 'research.materials_submitted_and_authorized',
    ac: ['D9-TX-03', 'D9-TX-06', 'D9-TX-14', 'D9-TX-15'],
  }),
  endpoint({
    operationId: 'acceptResearchGapsAndContinue',
    method: 'POST',
    path: '/tasks/:taskId/research-gap-acceptances',
    summary: '接受剩余研究缺口并继续正文交接',
    body: researchBody(AcceptResearchGapsSchema),
    response: 'TaskDetail',
    conditions:
      '管理员或运营；当前真实 attempt 为 awaiting_materials 且无租约/取消/发布锁，resultId 必须是最新正文资料包，gapIds 必须属于该资料包。记录的已接受缺口会让 Supervisor 重新判断时不再以这些缺口阻断，重新排队与 revision、审计同事务；不放宽报告校验，也不修改历史资料包。',
    transitions: [],
    audit: 'research.gaps_accepted_and_continued',
    ac: ['D9-TX-16'],
  }),
  endpoint({
    operationId: 'terminateTask',
    method: 'POST',
    path: '/tasks/:taskId/terminate',
    summary: '终止任务并阻止后续发布',
    body: input({ ...revision, reason }),
    response: 'TaskDetail',
    conditions:
      '同团队管理员或运营人员，比较 expectedRevision 并记录终止人、时间和原因；原子终止任务、失效批准并停止当前模拟执行，隔离旧代次。人工交接、已取得发送占用或待核实的发布不得直接终止；内部模拟发送尚未取得占用时可记为未发送失败并解锁。重复终止保留原事实，不支持恢复或撤回已发内容。',
    transitions: ['E10', 'E11', 'E12', 'C08', 'A06'],
    audit: 'task.terminated',
    ac: ['AC-07'],
  }),
  endpoint({
    operationId: 'copyTask',
    method: 'POST',
    path: '/tasks/:taskId/copies',
    summary: '复制为新任务',
    body: input({
      ...revision,
      sourceContentVersionId: nullableId,
      title: text(120),
    }),
    response: 'TaskDetail',
    success: 201,
    conditions:
      '任意可读任务；快照 revision；指定来源版必须属于原任务；新任务 sourceTaskId，复制文案为新 manual V1，审核/批准/发布引用均空；不自动执行。',
    transitions: ['P15', 'A01'],
    audit: 'task.copied',
    ac: ['AC-01', 'AC-06'],
  }),
  endpoint({
    operationId: 'listContent',
    method: 'GET',
    path: '/tasks/:taskId/content-versions',
    summary: '内容版本历史',
    query: read,
    response: 'ContentVersions',
    conditions: '同任务；versionNo DESC；不可变内容。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-05', 'AC-10'],
  }),
  endpoint({
    operationId: 'getContent',
    method: 'GET',
    path: '/tasks/:taskId/content-versions/:versionId',
    summary: '读取某个不可变版本',
    response: 'ContentVersion',
    conditions: '版本属于路径任务及团队。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-05', 'AC-10'],
  }),
  endpoint({
    operationId: 'compareContent',
    method: 'GET',
    path: '/tasks/:taskId/content-comparison',
    summary: '比较两个已保存版本',
    query: input({ fromVersionId: id, toVersionId: id }),
    response: 'CompareVersions',
    conditions: '两版本同任务；未保存的用户输入只在客户端本地比较。',
    transitions: ['C03'],
    audit: '访问日志',
    ac: ['AC-05'],
  }),
  endpoint({
    operationId: 'saveContent',
    method: 'POST',
    path: '/tasks/:taskId/content-versions',
    summary: '保存新内容版本，不自动审核',
    body: input({
      ...revision,
      baseContentVersionId: nullableId,
      body: text(20000),
    }),
    response: 'SaveContent',
    success: 201,
    conditions: `${taskRules}同时比较当前版本 ID（首次为 null）；仅纯文案版本可经本入口编辑，图文策划包含标题与研究引用；正文非全空，不 trim 或归一化实际发送正文；格式问题允许保存，但阻断审核/批准/发布。`,
    transitions: ['C02', 'C03', 'A05'],
    audit: 'content.saved / approval.invalidated',
    ac: ['AC-04', 'AC-05'],
  }),
  endpoint({
    operationId: 'submitReview',
    method: 'POST',
    path: '/tasks/:taskId/reviews',
    summary: '手动提交当前版本审核',
    body: input({ ...version, subjectiveNote: text(2000, 0) }, Object.keys(version)),
    response: 'Review',
    conditions: `${taskRules}纯文案人工版同步检查字符数、格式与禁止词；曾审核通过并批准、因账号/配置变更失效且未改动的完整策划，可按当前账号复核策划文案的禁止词，不套用280字符限制、不重建策划；原模型审核及批准历史保留，不能跳过未通过的Review。可附加subjectiveNote；只复核不批准、不调用Agent；同键同请求重放原结果。`,
    transitions: ['C04', 'C10'],
    audit: 'review.submitted',
    ac: ['AC-03', 'AC-04', 'AC-05'],
  }),
  endpoint({
    operationId: 'listReviews',
    method: 'GET',
    path: '/tasks/:taskId/reviews',
    summary: '审核周期历史',
    query: read,
    response: 'Reviews',
    conditions: '同任务；completed 与 pass 独立。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-04', 'AC-10'],
  }),
  endpoint({
    operationId: 'getReview',
    method: 'GET',
    path: '/tasks/:taskId/reviews/:reviewId',
    summary: '审核结果、阻断与评分来源',
    response: 'Review',
    conditions: '同任务；记录冻结目标版本；事实不足不按模型高分放行。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-03', 'AC-04', 'AC-10'],
  }),
  endpoint({
    operationId: 'stopReview',
    method: 'POST',
    path: '/tasks/:taskId/reviews/:reviewId/stop',
    summary: '取消人工审核',
    body: input({ ...revision, reason }),
    response: 'TaskDetail',
    conditions:
      '当前 manual_submit 周期 queued/running；无发布锁；停止/隔离确认前保持槽；不取消历史已完成周期。',
    transitions: ['C08'],
    audit: 'review.stop_requested / review.cancelled',
    ac: ['AC-07'],
  }),
  endpoint({
    operationId: 'decideReview',
    method: 'POST',
    path: '/tasks/:taskId/reviews/:reviewId/decisions',
    summary: '人工裁决主观分歧',
    body: input({
      ...version,
      reviewRecordId: id,
      reason,
      acceptedIssues: ids,
      unresolvedIssues: ids,
      evidenceIds: ids,
    }),
    response: 'Decision',
    success: 201,
    conditions: `${taskRules}当前已完成审核；仅裁决 subjective；accepted/unresolved 必须互斥且覆盖待裁决项；确定性阻断仍拒绝，事实不足先补证/修改重审；追加决定，不改旧 ReviewRecord。`,
    transitions: ['A02', 'A07'],
    audit: 'review.decided',
    ac: ['AC-04'],
  }),
  endpoint({
    operationId: 'listDecisions',
    method: 'GET',
    path: '/tasks/:taskId/reviews/:reviewId/decisions',
    summary: '读取人工裁决历史',
    query: read,
    response: 'Decisions',
    conditions: '同团队同任务，保留所有不可变裁决及理由。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-04'],
  }),
  endpoint({
    operationId: 'approveContent',
    method: 'POST',
    path: '/tasks/:taskId/approvals',
    summary: '批准指定版本，等待用户点击发布',
    body: input({
      ...version,
      reviewCycleId: id,
      accountId: id,
      contentHash: publish.contentHash!,
    }),
    response: 'ApprovalResult',
    success: 201,
    conditions: `${taskRules}审核 pass 或合法主观裁决；无未解决阻断；允许批准自己的文案；同版本有效批准已存在则 200 返回已有批准。`,
    transitions: ['A03', 'A04', 'A07'],
    audit: 'approval.created / approval.replayed',
    ac: ['AC-04', 'AC-05', 'AC-08'],
  }),
  endpoint({
    operationId: 'publishContent',
    method: 'POST',
    path: '/tasks/:taskId/publications',
    summary: '点击发布或创建人工交接',
    body: input(publish),
    response: 'Publication',
    conditions: `${publishRules}人工渠道校验真实账号登记、人工资格及当前审核配置，原子创建待人工发布交接与冻结快照，锁定任务并记录操作人；返回 202，不对外发布。官方渠道仍返回 501，后续须 officialPublishAvailable。`,
    transitions: ['P01', 'P02', 'P13'],
    audit: 'publication.requested / publication.handed_off',
    ac: ['AC-01', 'AC-06', 'AC-08', 'AC-14'],
    repetition:
      '无论 HTTP 键是否相同，同版本同账号复用稳定 operationId；待人工/发布中/待核实或已成功只返回原操作，不增 dispatch；failed 返回原失败，仅专用 retries 可新增发送。',
  }),
  endpoint({
    operationId: 'listPublications',
    method: 'GET',
    path: '/tasks/:taskId/publications',
    summary: '发布操作历史',
    query: read,
    response: 'Publications',
    conditions: '同任务；包含旧版本操作，不改绑新版本。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-06', 'AC-10', 'AC-11'],
  }),
  endpoint({
    operationId: 'getPublication',
    method: 'GET',
    path: '/tasks/:taskId/publications/:operationId',
    summary: '读取稳定发布操作、发送及核实证据',
    response: 'Publication',
    conditions: '同任务；HTTP 超时后优先读取本操作或列表；读失败不释放锁。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-06', 'AC-11'],
  }),
  endpoint({
    operationId: 'backfillPublication',
    method: 'POST',
    path: '/tasks/:taskId/publications/:operationId/backfills',
    summary: '人工交接回填或明确未发送',
    body: verification,
    response: 'Publication',
    conditions:
      'awaiting_manual；dispatchId、账号及版本须绑定原交接；published 须提供实际抖音账号标识、实际正文和抖音单条作品链接；服务端计算摘要并核对账号标识，manualConfirmed=true 才能成功。差异或未确认进入待核实；not_published 须原因、manualConfirmed=true 和 previousDispatchFenced=true；人工填写的观察资料作为证据保存，evidenceIds 可为空。',
    transitions: ['P06', 'P07', 'P08', 'P14'],
    audit: 'publication.backfilled',
    ac: ['AC-01', 'AC-06', 'AC-07'],
  }),
  endpoint({
    operationId: 'verifyPublication',
    method: 'POST',
    path: '/tasks/:taskId/publications/:operationId/verifications',
    summary: '追加人工核实，不发送文案',
    body: verification,
    response: 'Publication',
    conditions:
      'verification_required，或已发布后补充证据；证据归属原发送。实际账号、原文和链接匹配且 manualConfirmed=true 才能确认成功；not_published 须明确原因及 manualConfirmed=true、previousDispatchFenced=true；unknown/差异继续锁定。已发布后矛盾证据只追加、不撤销成功事实。method 由服务端记为 manual；不访问抖音自动核实。',
    transitions: ['P09', 'P10', 'P11', 'P14'],
    audit: 'publication.verified',
    ac: ['AC-06', 'AC-07', 'AC-11', 'AC-14'],
  }),
  endpoint({
    operationId: 'retryPublication',
    method: 'POST',
    path: '/tasks/:taskId/publications/:operationId/retries',
    summary: '明确失败后的人工重试',
    body: input({ ...publish, previousDispatchId: id, reason }),
    response: 'Publication',
    conditions: `${publishRules}当前仅人工渠道；操作及前次发送均为 failed，保存了人工确认未发布、停止旧交接的证据；previousDispatchId 匹配，且仍是原批准、审核、文案、配置和账号；原因必填。同 operationId 增 dispatchNo 并重新占锁；每个 previousDispatchId 最多创建一条后继发送，重复或键过期均复用已有结果，不自动重发。`,
    transitions: ['P12'],
    audit: 'publication.retry_requested',
    ac: ['AC-06', 'AC-07', 'AC-14'],
  }),
  endpoint({
    operationId: 'getPreferenceSuggestions',
    method: 'GET',
    path: '/tasks/:taskId/preference-suggestions',
    summary: '读取自动整理的账号偏好建议及来源原文',
    response: 'PreferenceSuggestions',
    conditions:
      '同团队；创建任务和提交澄清答复后后台自动整理，未确认建议不属于正式记忆；读取不触发模型调用。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'checkMemoryIndexes',
    method: 'POST',
    path: '/memories/index-checks',
    summary: '手动核对并恢复账号记忆索引',
    body: input({ accountId: id }),
    response: 'MemoryIndexCheck',
    success: 202,
    conditions:
      '同团队；只入队，不在请求中调用嵌入。后台先完整核对再补写或清理；候选不入队，不恢复已删除正文。已终止的技术任务获得新一轮有界重试，累计次数保留。',
    transitions: [],
    audit: 'memory.index_check_requested',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'createMemoryPreference',
    method: 'POST',
    path: '/memories/preferences',
    summary: '显式保存账号偏好',
    body: researchBody(CreateMemoryPreferenceSchema),
    response: 'MemoryMutation',
    success: 201,
    conditions:
      '用户确认 Agent 整理的偏好建议；服务端核对任务和来源快照，正文、原话、角色用途从已验证的整理结果读取，不采信前端自填原话；记忆、版本、审计和同步意图同事务提交。',
    transitions: [],
    audit: 'memory.preference_created',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'saveMemoryCandidate',
    method: 'POST',
    path: '/tasks/:taskId/memory-candidates',
    summary: '显式保存候选经验',
    body: researchBody(SaveMemoryCandidateSchema),
    response: 'Memory',
    success: 201,
    conditions:
      '任务、账号、证据和操作者同团队；核对结构化证据版本并保存快照及不确定性；候选仅存业务库，syncStatus=not_required，不创建向量同步任务；四个生产角色均不得召回候选。',
    transitions: [],
    audit: 'memory.candidate_saved',
    ac: ['AC-09', 'AC-12'],
  }),
  endpoint({
    operationId: 'searchMemories',
    method: 'POST',
    path: '/memories/search',
    summary: '人工语义搜索有效已确认经验',
    body: researchBody(MemoryManagementSearchSchema),
    response: 'MemorySearch',
    success: 200,
    repetition:
      '只读 POST，不保存查询幂等结果或要求 Idempotency-Key；每次显式请求可能产生嵌入费用，meta.replayed=false。临时检索失败至多自动重试一次。',
    conditions:
      '人工管理语义搜索；账号和可选任务须属当前团队且匹配，role/purpose/taskId 仅作适用范围筛选，不授予 Agent 执行权。只返回 active、当前版本已确认且索引摘要复核通过的 confirmed_experience；不接受 types 扩大范围，候选/禁用/删除项排除。显式触发嵌入，最终正文仅来自业务库；no_results/index_not_ready/semantic_unavailable 分开表达。临时失败最多重试一次，查询正文不入审计。',
    transitions: [],
    audit: 'memory.semantic_search（不记录查询正文）',
    ac: ['AC-09', 'AC-10'],
  }),
  endpoint({
    operationId: 'listMemoryVersions',
    method: 'GET',
    path: '/memories/:memoryId/versions',
    summary: '查询记忆版本和确认历史',
    query: read,
    response: 'MemoryVersions',
    conditions: '同团队；按版本倒序；删除后只返回无正文的必要元数据；不得通过历史接口恢复正文。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-09', 'AC-10'],
  }),
  endpoint({
    operationId: 'getTaskWorkingMemory',
    method: 'GET',
    path: '/tasks/:taskId/working-memory',
    summary: '读取当前任务有效工作记忆',
    response: 'WorkingMemory',
    conditions:
      '只聚合当前任务中有效、已采用的业务状态；不包含其他任务记录、旧授权或未采用输出；不复制长期记忆正文。',
    transitions: [],
    audit: 'memory.working_context_read',
    ac: ['AC-09', 'AC-10'],
  }),
  endpoint({
    operationId: 'getTaskMemoryContext',
    method: 'GET',
    path: '/tasks/:taskId/memory-context',
    summary: '查询执行轮次提供过的记忆及待重跑记录',
    query: input({ ...page, attemptId: id }, []),
    response: 'TaskMemoryContext',
    conditions:
      '同团队；默认当前轮，可指定同任务历史轮。按时间及 ID 稳定分页，返回记忆版本/模型调用/交付标识、提供和撤销时间，不返回记忆正文或执行凭据。pending_runtime 表示已拦截并持久记录待重跑，尚未执行，不代表自动重跑成功。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-09', 'AC-10'],
  }),
  endpoint({
    operationId: 'listMemories',

    method: 'GET',
    path: '/memories',
    summary: '人工管理列表与文字查找',
    query: input(
      {
        ...page,
        accountId: id,
        purpose: choice('management'),
        query: text(4000),
        type: choice('account_preference', 'task_fact', 'candidate', 'confirmed_experience'),
        status: choice('active', 'disabled', 'deleted'),
      },
      ['accountId', 'purpose'],
    ),
    response: 'Memories',
    conditions:
      '仅供人工管理，团队与账号隔离；query 为忽略大小写的字面子串（%/_ 不作通配符），匹配记忆 ID、类型及未删除正文。覆盖候选和禁用项，不调用嵌入；deleted 只匹配保留的 ID/类型元数据，不搜索历史正文或来源副本。筛选及 query 绑定稳定游标。Agent 仍走私有执行权检索入口。',
    transitions: [],
    audit: 'memory.queried（仅记录用途/引用）',
    ac: ['AC-09', 'AC-10'],
  }),
  endpoint({
    operationId: 'getMemory',
    method: 'GET',
    path: '/memories/:memoryId',
    summary: '记忆详情与来源',
    response: 'Memory',
    conditions: '同团队；已删除返回 tombstone、body=null，无恢复操作。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'setMemoryAvailability',
    method: 'POST',
    path: '/memories/:memoryId/availability',
    summary: '明确禁用或启用记忆',
    body: researchBody(SetMemoryAvailabilitySchema),
    response: 'MemoryMutation',
    success: 200,
    conditions:
      '正文与范围不可编辑；匹配治理版本，状态变化创建新治理版本，延续原正文确认且不要求重确认；已删除不可启用；候选不进向量库；同状态不建多余版本或同步。',
    transitions: ['M03', 'M04'],
    audit: 'memory.availability_changed',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'deleteMemory',
    method: 'DELETE',
    path: '/memories/:memoryId',
    summary: '删除记忆并立即停止召回',
    body: researchBody(DeleteMemorySchema),
    response: 'MemoryMutation',
    success: 200,
    conditions:
      '人工确认且版本匹配；原子 tombstone + 清理意图，立即 body=null、阻断召回；无回收站。相同幂等请求重放；已删除的新请求返回 tombstone 与原清理任务。',
    transitions: ['M06'],
    audit: 'memory.deleted（无正文）',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'confirmMemory',
    method: 'POST',
    path: '/memories/:memoryId/confirmations',
    summary: '人工确认候选，创建独立已确认经验',
    body: researchBody(ConfirmMemoryCandidateSchema),
    response: 'ConfirmedMemory',
    success: 201,
    conditions:
      '候选 active；证据/范围明确；首次确认创建独立经验并保留候选；同一不可变候选不因启禁用增版而重复生成经验，范围或证据冲突返回409；不自动更改正式配置。',
    transitions: ['M02'],
    audit: 'memory.confirmed',
    ac: ['AC-09', 'AC-12'],
  }),
  endpoint({
    operationId: 'listMemorySync',
    method: 'GET',
    path: '/memories/:memoryId/sync-jobs',
    summary: '受管同步/清理状态与失败范围',
    query: read,
    response: 'SyncJobs',
    conditions: 'deleted 也可查；失败可见；不宣称外部所有历史已清除。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'retryMemorySync',
    method: 'POST',
    path: '/memories/:memoryId/sync-jobs/:jobId/retry',
    summary: '重试失败的同步/清理',
    body: input({ expectedVersion: integer }),
    response: 'SyncJob',
    conditions:
      'job failed 且 targetVersion=当前版本；复用 job，attemptCount 增加；旧版本 409，不复活已删除内容。',
    transitions: ['M09'],
    audit: 'memory.sync_retried',
    ac: ['AC-09'],
  }),
  endpoint({
    operationId: 'createReflection',
    method: 'POST',
    path: '/tasks/:taskId/reflections',
    summary: '手动触发复盘',
    body: input({
      ...revision,
      contentVersionId: nullableId,
      attemptId: id,
      evidenceIds: list(id),
      observedAccountId: { ...text(128), pattern: '^[A-Za-z0-9_-]{1,128}$' },
      observedBody: text(20000, 0),
      manualConfirmed: bool,
    }),
    response: 'Reflection',
    conditions:
      '尝试已结束；无工作槽、未决发布或同任务 processing 复盘；允许 terminated/published；冻结所选尝试的版本及证据，产出前失败时 contentVersionId 显式 null 并引用失败证据；不占用发布资格。',
    transitions: ['F01'],
    audit: 'reflection.requested',
    ac: ['AC-12'],
  }),
  endpoint({
    operationId: 'listReflections',
    method: 'GET',
    path: '/tasks/:taskId/reflections',
    summary: '复盘历史',
    query: read,
    response: 'Reflections',
    conditions: '同任务；新复盘不覆盖旧结论。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-12'],
  }),
  endpoint({
    operationId: 'getReflection',
    method: 'GET',
    path: '/tasks/:taskId/reflections/:reflectionId',
    summary: '证据、观察、假设与不确定性',
    response: 'Reflection',
    conditions: '同任务；明确区分证据与推测。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-10', 'AC-12'],
  }),
  endpoint({
    operationId: 'retryReflection',
    method: 'POST',
    path: '/tasks/:taskId/reflections/:reflectionId/retries',
    summary: '再次复盘，新建关联记录',
    body: input({ ...revision, contentVersionId: nullableId, evidenceIds: list(id, 1) }),
    response: 'Reflection',
    conditions: '旧复盘 failed/completed；满足 F01；新记录 retryOfReflectionId；无同任务并行复盘。',
    transitions: ['F04'],
    audit: 'reflection.retried',
    ac: ['AC-12'],
  }),
  endpoint({
    operationId: 'saveCandidate',
    method: 'POST',
    path: '/tasks/:taskId/reflections/:reflectionId/candidates',
    summary: '把复盘建议保存为候选经验',
    body: input({ suggestionId: id }),
    response: 'Memory',
    success: 201,
    conditions:
      '复盘 completed、建议属于本复盘；冻结原建议/证据/不确定性；唯一(reflectionId,suggestionId)；不创建正式策略。',
    transitions: ['F05', 'M01'],
    audit: 'memory.candidate_saved',
    ac: ['AC-09', 'AC-12'],
  }),
  endpoint({
    operationId: 'getConfig',
    method: 'GET',
    path: '/config',
    summary: '读取无密钥配置及版本',
    roles: admins,
    response: 'Config',
    conditions: '仅管理员；不含凭据；maxAutoRevisions 固定 3。',
    transitions: [],
    audit: 'config.read',
    ac: ['AC-08', 'AC-10'],
  }),
  endpoint({
    operationId: 'updateConfig',
    method: 'PUT',
    path: '/config',
    summary: '保存完整配置新版本',
    roles: admins,
    body: input({
      expectedVersion: integer,
      profile: text(4000),
      tone: text(1000),
      forbiddenTopics: list(text(500)),
      rules: list(input({ id, description: text(1000), deterministic: bool })),
      modelRef: text(128),
      promptVersion: text(128),
      toolVersion: text(128),
      reason,
    }),
    response: 'Config',
    success: 200,
    conditions:
      '仅管理员，版本匹配，服务端追加版本；运行尝试保留快照；基础规则变化须重验现有审核/批准，不满足则 A06，发布入口使用当前规则。',
    transitions: ['A06'],
    audit: 'config.updated',
    ac: ['AC-05', 'AC-08', 'AC-10'],
  }),
  endpoint({
    operationId: 'listExperiments',
    method: 'GET',
    path: '/experiments',
    summary: '离线实验摘要',
    query: read,
    response: 'Experiments',
    conditions: '同团队；含失败样本/成本/限制；不推定多 Agent 必胜。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-13'],
  }),
  endpoint({
    operationId: 'runExperiment',
    method: 'POST',
    path: '/experiments',
    summary: '运行已配置离线实验',
    body: input({
      configVersion: integer,
      datasetVersion: text(128),
      offline: { type: 'boolean', enum: [true] },
    }),
    response: 'Experiment',
    conditions:
      '冻结配置与数据集；独立实验执行上下文，无真实发布凭据/工具；结果仅 SimulationRecord，不能改实际任务发布状态。',
    transitions: [],
    audit: 'experiment.requested',
    ac: ['AC-13'],
  }),
  endpoint({
    operationId: 'getExperiment',
    method: 'GET',
    path: '/experiments/:experimentId',
    summary: '实验摘要及 Langfuse 链接',
    response: 'Experiment',
    conditions: '同团队。Langfuse 独立管理外链访问权限。',
    transitions: [],
    audit: '访问日志',
    ac: ['AC-10', 'AC-11', 'AC-13'],
  }),
];

export function getOpenApiDocument() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of endpoints) {
    const path = `/api/v1${e.path.replace(/:([A-Za-z]+)/g, '{$1}')}`;
    const parameters: Record<string, unknown>[] = [...e.path.matchAll(/:([A-Za-z]+)/g)].map(
      (m) => ({ name: m[1], in: 'path', required: true, schema: id }),
    );
    if (e.query?.properties)
      for (const [name, schema] of Object.entries(e.query.properties))
        parameters.push({
          name,
          in: 'query',
          required: e.query.required?.includes(name) ?? false,
          schema,
        });
    if (e.method !== 'GET' && e.operationId !== 'searchMemories')
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: e.operationId !== 'logout',
        schema: { type: 'string', minLength: 16, maxLength: 128 },
        description: '稳定用户动作标识；同一动作重传复用；与稳定发布 operationId 不同。',
      });
    if (e.method !== 'GET' && e.operationId !== 'login')
      parameters.push({
        name: 'X-CSRF-Token',
        in: 'header',
        required: true,
        schema: text(256),
        description: '取自 /auth/me，与会话绑定。',
      });
    const response = {
      description: ['listMemories', 'getMemory', 'searchMemories', 'getTaskMemoryContext'].includes(
        e.operationId,
      )
        ? '记忆管理真实业务响应；语义搜索同步返回治理后结果或明确依赖状态，replayed=false。'
        : ['login', 'getMe', 'logout'].includes(e.operationId)
          ? 'D3 认证接口成功响应；需要配置业务数据库和认证密钥。'
          : e.operationId === 'createTask'
            ? 'D4 创建任务成功响应；任务、幂等记录及审计同事务保存，不自动执行。'
            : e.operationId === 'getTask'
              ? 'D4 详情查询成功响应；同团队只读查询当前持久化状态，replayed=false。'
              : [
                    'listContent',
                    'getContent',
                    'compareContent',
                    'saveContent',
                    'submitReview',
                    'listReviews',
                    'getReview',
                    'decideReview',
                    'listDecisions',
                    'approveContent',
                    'getConfig',
                    'updateConfig',
                  ].includes(e.operationId)
                ? '人工编辑审核真实持久化响应；无需 Agent，写入比较资源版本并支持幂等重放。'
                : [
                      'selectProjectAndAuthorizeResearch',
                      'retryResearchAndAuthorize',
                      'submitMaterialsAndAuthorizeResearch',
                    ].includes(e.operationId)
                  ? '原子持久化研究命令的提交时快照；未启用时返回 503，202 不代表研究已开始或完成。'
                  : '业务实现后的成功响应；当前校验授权后返回 501 占位；发布另有失效批准拒绝校验。',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['data', 'meta'],
            properties: {
              data: { $ref: `#/components/schemas/${e.response}` },
              meta: {
                type: 'object',
                required: ['requestId', 'replayed'],
                properties: { requestId: { type: 'string' }, replayed: { type: 'boolean' } },
              },
            },
          },
        },
      },
    };
    const responses: Record<string, unknown> = { [e.success]: response };
    if (e.operationId === 'approveContent') responses['200'] = response;
    for (const code of [400, 401, 403, 404, 409, 422, 423, 429, 500, 501, 503])
      responses[code] = {
        description: '见统一错误约定；不创建业务成功结果。',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
      };
    paths[path] ??= {};
    paths[path]![e.method.toLowerCase()] = {
      operationId: e.operationId,
      summary: e.summary,
      description: `${e.conditions}\n重复/并发：${e.repetition}\n审计：${e.audit}`,
      security: e.operationId === 'login' || e.operationId === 'logout' ? [] : [{ session: [] }],
      parameters,
      ...(e.body
        ? { requestBody: { required: true, content: { 'application/json': { schema: e.body } } } }
        : {}),
      responses,
      'x-roles': e.roles,
      'x-authorization-implemented': true,
      'x-transitions': e.transitions,
      'x-ac': e.ac,
      'x-implementation': [
        'login',
        'getMe',
        'logout',
        'createTask',
        'getTask',
        'listTasks',
        'startTask',
        'retryTask',
        'stopAttempt',
        'taskHistory',
        'clarifyTask',
        'selectProjectAndAuthorizeResearch',
        'retryResearchAndAuthorize',
        'submitMaterialsAndAuthorizeResearch',
        'listResearchResults',
        'getResearchResult',
        'getResearchSubmission',
        'listContent',
        'getContent',
        'compareContent',
        'saveContent',
        'submitReview',
        'listReviews',
        'getReview',
        'decideReview',
        'listDecisions',
        'approveContent',
        'getConfig',
        'updateConfig',
      ].includes(e.operationId)
        ? 'implemented'
        : 'contract-only',
      'x-error-codes': e.errors,
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Multi-Agent Ops D1 接口契约',
      version: '0.1.0',
      description:
        '已实现 Session、业务权限、任务创建/查询、模拟执行及真实 Supervisor 热榜/澄清/等待选题流程，以及人工编辑审核和批准。D9 三个研究命令已实现共享契约与原子事务；Research 执行链、报告查询与最小页面已接线并离线验证；默认关闭，须显式配置并完成迁移后启用，尚未进行真实付费联调。其他未实现业务明确返回 501。',
    },
    paths,
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'ops_session' } },
      schemas: responseSchemas,
    },
  };
}
