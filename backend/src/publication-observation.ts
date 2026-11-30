import { createHash } from 'node:crypto';
import type { OperationBodies, PublishOperation } from '@multi-agent-ops/shared';
import { AuthError } from './auth.js';

// Only canonical single-note or video links count as publication evidence.
export function douyinPost(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AuthError(422, 'VALIDATION_ERROR', '请填写有效的抖音单条内容链接。');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port)
    throw new AuthError(422, 'VALIDATION_ERROR', '抖音内容链接必须使用 HTTPS。');
  if (!['douyin.com', 'www.douyin.com'].includes(url.hostname))
    throw new AuthError(422, 'VALIDATION_ERROR', '请提供抖音站内单条作品链接。');
  const post = /^\/(?:note|video)\/([A-Za-z0-9_-]{1,128})\/?$/.exec(url.pathname);
  if (!post)
    throw new AuthError(
      422,
      'VALIDATION_ERROR',
      '请提供 douyin.com/note/<作品ID> 或 douyin.com/video/<作品ID>，不能使用主页或外站链接。',
    );
  url.hostname = 'www.douyin.com';
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/$/, '');
  return { url: url.href, uid: null, postId: post[1]! };
}
export function observation(
  body: OperationBodies['backfillPublication'],
  operation: PublishOperation,
) {
  if (!body.note.trim())
    throw new AuthError(422, 'VALIDATION_ERROR', '请填写核对说明或未发布原因。');
  const link = body.url ? douyinPost(body.url) : null;
  const observedBody = body.observedBody ?? null;
  const observedHash =
    observedBody === null ? null : createHash('sha256').update(observedBody, 'utf8').digest('hex');
  if (body.observedContentHash && body.observedContentHash !== observedHash)
    throw new AuthError(422, 'VALIDATION_ERROR', '实际正文摘要与服务端计算结果不一致。');
  if (body.platformPostId && body.platformPostId !== link?.postId)
    throw new AuthError(422, 'VALIDATION_ERROR', '抖音内容链接中的作品ID与提交的作品标识不一致。');
  if (
    body.conclusion === 'published' &&
    (!link || !body.observedAccountId || observedBody === null || !observedBody.trim())
  )
    throw new AuthError(
      422,
      'VALIDATION_ERROR',
      '确认发布需提供抖音单条作品链接、实际账号标识和完整实际正文。',
    );
  if (
    body.conclusion === 'not_published' &&
    (!body.manualConfirmed || !body.previousDispatchFenced)
  )
    throw new AuthError(
      422,
      'VALIDATION_ERROR',
      '确认未发布须明确核实未发布，并确认原交接已停止、不会继续发布。',
    );
  const differences: string[] = [];
  if (
    body.observedAccountId &&
    body.observedAccountId !== operation.snapshot.account.platformAccountId
  )
    differences.push('实际抖音账号标识与冻结账号不一致。');
  if (
    observedBody !== null &&
    (observedHash !== operation.contentHash || observedBody !== operation.snapshot.content.body)
  )
    differences.push('实际正文与批准原文不一致（包括空格和换行）。');
  if (body.conclusion === 'published' && !body.manualConfirmed)
    differences.push('尚未完成人工核对确认。');
  if (
    body.conclusion === 'not_published' &&
    (link || observedBody !== null || body.observedAccountId)
  )
    differences.push('未发布声明同时包含发布观察资料，需进一步核实。');
  if (operation.status === 'published') {
    const current = operation.dispatches.find((d) => d.id === operation.currentDispatchId)!;
    if (body.conclusion !== 'published')
      differences.push('本次结论与已有成功发布事实矛盾，保留原成功状态。');
    if (link && link.url !== current.url)
      differences.push('本次链接与已确认的成功发布链接不一致。');
  }
  const conclusion =
    body.conclusion === 'unknown' || differences.length ? 'unknown' : body.conclusion;
  const status =
    operation.status === 'published'
      ? 'published'
      : conclusion === 'published'
        ? 'published'
        : conclusion === 'not_published'
          ? 'failed'
          : 'verification_required';
  return {
    link,
    observedBody,
    observedHash,
    conclusion,
    status,
    mismatchNote: differences.length ? differences.join('\n') : null,
  } as const;
}
