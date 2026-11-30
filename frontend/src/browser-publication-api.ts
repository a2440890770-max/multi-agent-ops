import type { BrowserPublicationView } from '@multi-agent-ops/shared';
import { request, TaskRequestError } from './task-api.js';
function valid(v: unknown): v is BrowserPublicationView {
  if (!v || typeof v !== 'object') return false;
  const b = v as BrowserPublicationView;
  return (
    typeof b.taskId === 'string' &&
    Number.isSafeInteger(b.revision) &&
    Array.isArray(b.assets) &&
    typeof b.canPrepare === 'boolean' &&
    typeof b.canConfirmPreview === 'boolean' &&
    typeof b.canPublish === 'boolean'
  );
}
export const readBrowserPublication = (taskId: string, signal?: AbortSignal) =>
  request(`/api/v1/tasks/${taskId}/browser-publication`, signal ? { signal } : {}, valid);
export function publicationCommand(
  taskId: string,
  operation: string,
  body: unknown,
  key: string,
  csrf: string,
) {
  const path =
    operation === 'orderPublicationAssets'
      ? 'publication-assets/order'
      : operation === 'confirmPublicationPreview'
        ? 'publication-preview-confirmations'
        : operation === 'createBrowserPublication'
          ? 'browser-publications'
          : 'browser-publication/commands';
  return request(
    `/api/v1/tasks/${taskId}/${path}`,
    {
      method: operation === 'orderPublicationAssets' ? 'PUT' : 'POST',
      body,
      key,
      csrf,
      successStatus: 202,
    },
    valid,
  );
}
export async function uploadPublicationAsset(
  taskId: string,
  metadata: unknown,
  file: File,
  key: string,
  csrf: string,
): Promise<BrowserPublicationView> {
  const body = new FormData();
  body.append('metadata', JSON.stringify(metadata));
  body.append('file', file);
  let r: Response;
  try {
    r = await fetch(`/api/v1/tasks/${taskId}/publication-assets`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-csrf-token': csrf, 'idempotency-key': key },
      body,
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new TaskRequestError(
      0,
      'NETWORK_ERROR',
      '上传结果尚未确认，请刷新图片列表后核对。',
      true,
    );
  }
  // A failed upload often returns HTML (proxy/gateway) instead of JSON; parsing must not
  // smuggle a SyntaxError out through the generic error path.
  const value = (await r.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
    data?: unknown;
  } | null;
  if (!r.ok)
    throw new TaskRequestError(
      r.status,
      value?.error?.code ?? 'UPLOAD_FAILED',
      value?.error?.message ?? '上传失败，请刷新图片列表后重试。',
      r.status >= 500,
    );
  if (!valid(value?.data))
    throw new TaskRequestError(0, 'INVALID_RESPONSE', '上传结果无效，请刷新核对。', true);
  return value.data;
}
