import type {
  BrowserSessionAction,
  BrowserSessionView,
  OperationBodies,
} from '@multi-agent-ops/shared';
import { request } from './task-api.js';

function validSession(value: unknown): value is BrowserSessionView {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const nullableText = (x: unknown) => x === null || typeof x === 'string';
  return (
    typeof v.accountId === 'string' &&
    Number.isSafeInteger(v.registrationVersion) &&
    Number(v.registrationVersion) > 0 &&
    nullableText(v.sessionId) &&
    v.verificationMode === 'login_only' &&
    v.observedAccountId === null &&
    nullableText(v.checkedAt) &&
    ['closed', 'opening', 'open', 'closing', 'failed', 'unavailable'].includes(
      v.browserState as string,
    ) &&
    ['unverified', 'awaiting_login', 'logged_in', 'unavailable'].includes(
      v.loginStatus as string,
    ) &&
    typeof v.bindingMatches === 'boolean' &&
    typeof v.message === 'string' &&
    (v.error === null ||
      (!!v.error &&
        typeof v.error === 'object' &&
        typeof (v.error as Record<string, unknown>).code === 'string' &&
        typeof (v.error as Record<string, unknown>).message === 'string'))
  );
}
export function readBrowserSession(accountId: string, signal?: AbortSignal) {
  return request(
    `/api/v1/accounts/${encodeURIComponent(accountId)}/browser-session`,
    signal ? { signal } : {},
    (v): v is BrowserSessionView => validSession(v) && v.accountId === accountId,
  );
}
export function commandBrowserSession(
  accountId: string,
  operation: BrowserSessionAction,
  body: OperationBodies['openBrowserSession'],
  csrf: string,
  key: string,
  signal?: AbortSignal,
) {
  const action = {
    openBrowserSession: 'open',
    closeBrowserSession: 'close',
    checkBrowserSession: 'check',
  }[operation];
  return request(
    `/api/v1/accounts/${encodeURIComponent(accountId)}/browser-session/${action}`,
    { body, csrf, key, successStatus: 202, timeoutMs: 90_000, ...(signal ? { signal } : {}) },
    (v): v is BrowserSessionView => validSession(v) && v.accountId === accountId,
  );
}
