import { loadDouyinPolicySkill } from '../shared/douyin-policy.js';
import { createHash } from 'node:crypto';
import type { ContentLoadedSkill } from '@multi-agent-ops/shared';
import {
  createContentWritingSkillLibrary,
  type ContentWritingSkillName,
} from '../content/skills.js';

/** Reproduce only standards actually delivered to Content, with exact content hashes. */
export function loadReviewWritingStandards(refs: ContentLoadedSkill[]) {
  if (!refs.length) return '';
  const library = createContentWritingSkillLibrary();
  return refs
    .map((ref) => {
      const skill = library.load(ref.name as ContentWritingSkillName);
      if (
        skill.metadata.version !== ref.version ||
        skill.metadata.contentSha256 !== ref.contentSha256
      )
        throw new ReviewSkillError(
          'REVIEW_WRITING_SKILL_CHANGED',
          '写作规范已变化，不能冒充 Content 实际使用的版本。',
        );
      const resources = ref.resources.map((resource) => {
        const body = library.readResource(ref.name as ContentWritingSkillName, resource.path);
        if (createHash('sha256').update(body).digest('hex') !== resource.contentSha256)
          throw new ReviewSkillError('REVIEW_WRITING_SKILL_CHANGED', '写作参考资料已变化。');
        return { path: resource.path, body };
      });
      return JSON.stringify({
        name: ref.name,
        version: ref.version,
        instructions: skill.instructions,
        resources,
      });
    })
    .join('\n');
}

export interface ReviewSkillMetadata {
  name: string;
  version: string;
}
export class ReviewSkillError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ReviewSkillError';
  }
}

/** The exact same full policy bundle is loaded by Content. */
export function loadReviewPolicySkill(): { metadata: ReviewSkillMetadata; instructions: string } {
  try {
    const policy = loadDouyinPolicySkill();
    return {
      metadata: { name: policy.metadata.name, version: policy.metadata.version },
      instructions: policy.instructions,
    };
  } catch {
    throw new ReviewSkillError(
      'REVIEW_SKILL_UNAVAILABLE',
      '共享抖音平台规范或规则摘要缺失、无效，未启动审核。',
    );
  }
}
export function getReviewPolicySkillMetadata(): ReviewSkillMetadata {
  return { ...loadReviewPolicySkill().metadata };
}

/** @deprecated Compatibility names now return the actual douyin-policy bundle. */
export const loadDouyinImageTextReviewSkill = loadReviewPolicySkill;
export const getDouyinImageTextReviewSkillMetadata = getReviewPolicySkillMetadata;
