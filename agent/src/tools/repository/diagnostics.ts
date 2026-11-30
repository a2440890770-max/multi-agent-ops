import { z } from 'zod';
import { type AnalysisFailure, type RepositoryScanFailure } from '@multi-agent-ops/shared';

/** Classify subprocess errors into bounded diagnostics; never persist arbitrary stderr or env. */
export function repositoryScanFailure(
  error: unknown,
  env: NodeJS.ProcessEnv,
): RepositoryScanFailure {
  const details = error && typeof error === 'object' ? error : {};
  const stderr = 'stderr' in details && typeof details.stderr === 'string' ? details.stderr : '';
  const code = 'code' in details ? details.code : null;
  const signal = 'signal' in details ? details.signal : null;
  const killed = 'killed' in details && details.killed === true;
  const timeout =
    code === 'ETIMEDOUT' || /\bETIMEDOUT\b/.test(stderr) || (killed && signal === 'SIGTERM');
  const clone = /Command failed: git[^\n]*\bclone\b|Cloning into /i.test(stderr);
  const connection =
    /Failed to connect|Couldn't connect to server|Could not resolve|Failed to resolve|Connection refused|ECONNREFUSED|ENOTFOUND|Failed to establish|CONNECT tunnel failed/i.test(
      stderr,
    );
  const failedConnection = /Failed to connect to ([^\s]+) port (\d+)/i.exec(stderr);
  const failedProxy =
    failedConnection &&
    ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'].some((key) => {
      try {
        const proxy = new URL(env[key]!);
        const port = proxy.port || (proxy.protocol === 'https:' ? '443' : '80');
        return (
          proxy.hostname.toLowerCase() === failedConnection[1]!.toLowerCase() &&
          port === failedConnection[2]
        );
      } catch {
        return false;
      }
    });
  const proxyFailure =
    /Could not resolve proxy|Failed to resolve proxy|proxy CONNECT|CONNECT tunnel failed/i.test(
      stderr,
    ) || failedProxy;
  const failureCode = timeout
    ? 'REPOSITORY_SCAN_TIMEOUT'
    : proxyFailure
      ? 'REPOSITORY_PROXY_CONNECTION_FAILED'
      : connection
        ? 'REPOSITORY_NETWORK_FAILED'
        : clone
          ? 'REPOSITORY_CLONE_FAILED'
          : 'REPOSITORY_SCAN_FAILED';
  const messages = {
    REPOSITORY_PROXY_CONNECTION_FAILED: '仓库下载无法连接代理，请检查 Agent 出口代理配置及服务。',
    REPOSITORY_NETWORK_FAILED: '仓库下载网络连接失败，请检查网络及域名解析。',
    REPOSITORY_CLONE_FAILED: 'Git 克隆失败，请检查仓库访问权限、地址及 Git 配置。',
    REPOSITORY_SCAN_TIMEOUT: '仓库扫描超时，请检查网络连接或仓库规模后重试。',
    REPOSITORY_SCAN_FAILED: '仓库扫描脚本执行失败，请检查 Git、Node 和文件访问环境。',
  };
  return {
    code: failureCode,
    message: messages[failureCode],
    exitCode: typeof code === 'number' && Number.isInteger(code) ? code : null,
    processCode: timeout
      ? 'ETIMEDOUT'
      : typeof code === 'string' && /^[A-Z_0-9]{1,40}$/.test(code)
        ? code
        : null,
    signal: typeof signal === 'string' && /^SIG[A-Z0-9]{1,20}$/.test(signal) ? signal : null,
  };
}

export const RepositoryReadFailureSchema = z.strictObject({
  code: z.enum([
    'REPOSITORY_TRANCHE_EXCEEDED',
    'REPOSITORY_HARD_LIMIT',
    'REPOSITORY_FIELD_LIMIT',
    'REPOSITORY_EXPLORATION_LIMIT',
    'REPOSITORY_TIME_LIMIT',
    'REPOSITORY_SOURCE_NOT_FOUND',
    'REPOSITORY_SYMBOL_NOT_FOUND',
    'REPOSITORY_SYMBOL_AMBIGUOUS',
    'REPOSITORY_INVALID_RANGE',
    'REPOSITORY_SOURCE_UNAVAILABLE',
    'REPOSITORY_READ_FAILED',
  ]),
  message: z.string().max(512),
  dimension: z.enum(['files', 'lines', 'tokens']).optional(),
  used: z.number().nonnegative().optional(),
  requested: z.number().nonnegative().optional(),
  limit: z.number().nonnegative().optional(),
  remaining: z.number().nonnegative().optional(),
  suggestedEnd: z.number().int().positive().optional(),
  candidateLines: z.array(z.int().positive()).max(12).optional(),
});
export type RepositoryReadFailure = z.infer<typeof RepositoryReadFailureSchema>;

/** Accept only the fixed script's structured output, never arbitrary subprocess stderr. */
export function repositoryReadFailure(error: unknown): RepositoryReadFailure {
  if (error && typeof error === 'object' && 'stdout' in error && typeof error.stdout === 'string') {
    try {
      return RepositoryReadFailureSchema.parse(JSON.parse(error.stdout).error);
    } catch {
      /* Invalid or unexpected subprocess output is not forwarded. */
    }
  }
  return {
    code: 'REPOSITORY_READ_FAILED',
    message: '读取未完成，请检查可用路径或结束取证并保留缺口。',
  };
}

export class RepositoryReportError extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
    message: string,
    readonly relatedIssues?: RepositoryReportIssue[],
  ) {
    super(message);
    this.name = 'RepositoryReportError';
  }
}

export type RepositoryReportIssue = {
  path: string;
  code: string;
  message: string;
  read?: { path: string; start: number; end: number };
};
export class RepositoryAnalysisError extends Error {
  constructor(readonly diagnostic: NonNullable<AnalysisFailure['repository']>) {
    super(diagnostic.message);
    this.name = 'RepositoryAnalysisError';
  }
}

const RepairPathSchema = z
  .string()
  .regex(/^(report|answers|stopReason|nextReads)(\.[A-Za-z_][A-Za-z_0-9]*|\.(0|[1-9][0-9]*))*$/);
export const RepositoryRepairSchema = z.strictObject({
  action: z.literal('repair'),
  patches: z
    .array(z.strictObject({ path: RepairPathSchema, value: z.json() }))
    .min(1)
    .max(20),
});

/** Replace only the rejected field; valid siblings, findings and their indexes stay intact. */
export function repairRepositoryReport<T extends object>(
  candidate: T,
  patches: z.infer<typeof RepositoryRepairSchema>['patches'],
  issues: RepositoryReportIssue[],
): T {
  const result = structuredClone(candidate);
  const findingIssues = new Set(
    issues
      .map((issue) => /^report\.findings\.(\d+)(?:\.|$)/.exec(issue.path)?.[1])
      .filter((index) => index !== undefined),
  );
  const withdrawn = new Set(
    patches.flatMap(({ path, value }) => {
      const index = /^report\.findings\.(\d+)\.status$/.exec(path)?.[1];
      return index !== undefined && value === 'unknown' && findingIssues.has(index) ? [index] : [];
    }),
  );
  for (const patch of patches) {
    const finding = /^report\.findings\.(\d+)(?:\.|$)/.exec(patch.path)?.[1];
    // Withdrawing a finding also requires updating answers and the editorial handoff.
    const dependent =
      (finding !== undefined &&
        withdrawn.has(finding) &&
        /^report\.findings\.\d+\.(status|evidence|rationale|claim)(\.|$)/.test(patch.path)) ||
      (withdrawn.size > 0 && /^(answers|report\.content_handoff)(\.|$)/.test(patch.path)) ||
      (patch.path.endsWith('.evidence') &&
        issues.some((issue) => issue.path.replace(/\.\d+$/, '') === patch.path));
    if (
      !dependent &&
      !issues.some((issue) => patch.path === issue.path || patch.path.startsWith(issue.path + '.'))
    )
      throw new RepositoryReportError(
        issues[0]!.path,
        'repair_scope',
        '只能修改本次校验指出的字段。',
      );
    const parts = patch.path.split('.');
    let parent: unknown = result;
    for (const part of parts.slice(0, -1)) {
      if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, part))
        throw new RepositoryReportError(issues[0]!.path, 'repair_path', '修正路径不存在。');
      parent = (parent as Record<string, unknown>)[part];
    }
    const key = parts.at(-1)!;
    const missingField =
      !Array.isArray(parent) &&
      issues.some((issue) => issue.path === patch.path && issue.code === 'missing_field');
    if (
      !parent ||
      typeof parent !== 'object' ||
      ['__proto__', 'constructor', 'prototype'].includes(key) ||
      (!Object.hasOwn(parent, key) && !missingField)
    )
      throw new RepositoryReportError(issues[0]!.path, 'repair_path', '修正字段不存在。');
    (parent as Record<string, unknown>)[key] = patch.value;
  }
  return result;
}
