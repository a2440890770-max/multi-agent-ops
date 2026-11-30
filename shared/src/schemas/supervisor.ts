import { z } from 'zod';
export const SUPERVISOR_PROMPT_VERSION = 'supervisor-media-v9';
export const SUPERVISOR_TOOL_POLICY_VERSION = 'supervisor-d9-tools-v3';
import type { SourceRef } from '../domain.js';
import {
  ExecutionRefSchema,
  GithubHotListSchema,
  ResearchInputsSchema,
  SelectedProjectSchema,
} from './research.js';

// Keep these schemas JSON Schema compatible for SDK outputFormat. IDs are opaque.
const nonBlankText = z.string().min(1).regex(/\S/, 'Must contain non-whitespace text');
const id = nonBlankText;
/** Explicit diagnostic scope: rejected reference strings, never whole model messages. */
export const SupervisorReferenceFailureSchema = z.strictObject({
  invalidReferenceCount: z.int().positive(),
  allowedReferenceCount: z.int().nonnegative(),
  invalidReferences: z
    .array(
      z.strictObject({
        path: z.string().regex(/^(basisRefs\.\d+|warnings\.\d+\.relatedRefs\.\d+)$/),
        value: z.string().max(256),
        truncated: z.boolean(),
        reason: z.literal('not_in_allowed_context_reference_set'),
      }),
    )
    .min(1)
    .max(20),
});
export type SupervisorReferenceFailure = z.infer<typeof SupervisorReferenceFailureSchema>;
const sourceRefSchema = z.strictObject({
  id,
  label: nonBlankText,
  url: z.url().nullable(),
}) satisfies z.ZodType<SourceRef>;

/** Backend-built D9 input snapshot; it cannot grant tools or replace live execution checks. */
export const SupervisorContextSchema = z.strictObject({
  sourceMode: z.enum(['readme_only', 'provided']).optional(),
  schemaVersion: z.literal('2.0'),
  execution: ExecutionRefSchema,
  trigger: z.enum([
    'task_started',
    'clarification_answered',
    'materials_added',
    'additional_research_authorized',
    'hot_list_loaded',
    'project_selected',
    'gaps_accepted',
  ]),
  hotList: GithubHotListSchema.nullable(),
  selectedProject: SelectedProjectSchema.nullable(),
  task: z.strictObject({
    title: nonBlankText,
    originalRequest: nonBlankText,
    referenceInputs: z.array(sourceRefSchema),
  }),
  clarifications: z.array(
    z.strictObject({
      questionId: id,
      question: nonBlankText,
      answer: nonBlankText.nullable(),
    }),
  ),
  accountContext: z.strictObject({
    accountId: id.nullable(),
    description: nonBlankText.nullable(),
    defaultAudience: nonBlankText.nullable(),
    defaultTone: nonBlankText.nullable(),
    prohibitions: z.array(nonBlankText),
  }),
  memoryContext: z.array(
    z.strictObject({
      id,
      version: z.int().positive(),
      content: nonBlankText,
    }),
  ),
  // 用户显式接受、或宿主自动接受后转交内容生成补充的核心缺口；仍存在可用正文 claim 时不再阻断。
  acceptedGapIds: z.array(id).default([]),
  researchContext: z.strictObject({
    authorizationId: id.nullable(),
    authorizationUsed: z.boolean(),
    // Validated, persisted Research results; their payload contract is defined separately.
    acceptedResultIds: z.array(id),
    inputs: ResearchInputsSchema.nullable(),
  }),
  runtimePolicy: z.strictObject({
    stage: z.literal('D9'),
    allowedSubagents: z.array(z.literal('research')),
    configVersion: z.int().positive(),
    promptVersion: nonBlankText,
    toolPolicyVersion: nonBlankText,
  }),
  contextSelection: z.strictObject({
    includedRefs: z.array(id),
    omitted: z.array(
      z.strictObject({
        ref: id,
        reason: nonBlankText,
      }),
    ),
  }),
});

const outputCommon = {
  summary: nonBlankText,
  basisRefs: z.array(id),
  defaultsUsed: z.array(
    z.strictObject({
      field: z.enum(['audience', 'tone']),
      value: nonBlankText,
      basis: z.enum(['account_configuration', 'reasonable_default']),
    }),
  ),
  warnings: z.array(
    z.strictObject({
      code: nonBlankText,
      message: nonBlankText,
      relatedRefs: z.array(id),
    }),
  ),
};

/**
 * Model decisions only. Failures, cancellation, IDs, versions and Trace metadata are
 * recorded by the executor. It must also validate reference ownership, accepted
 * Research results, unresolved core evidence gaps and live execution authority.
 */
export const SupervisorContentBriefSchema = z.strictObject({
  topic: nonBlankText,
  objective: nonBlankText,
  constraints: z.array(nonBlankText),
  usableClaimIds: z.array(id),
  exclusions: z.array(
    z.strictObject({
      researchGapId: id,
      omittedClaim: nonBlankText,
      reason: nonBlankText,
    }),
  ),
});

export const SupervisorOutputSchema = z.discriminatedUnion('decision', [
  z.strictObject({
    ...outputCommon,
    decision: z.literal('awaiting_selection'),
    hotListSnapshotId: id,
  }),
  z.strictObject({
    ...outputCommon,
    decision: z.literal('needs_clarification'),
    questions: z
      .array(
        z.strictObject({
          kind: z.enum(['missing_requirement', 'conflicting_requirements']),
          question: nonBlankText,
          reason: nonBlankText,
        }),
      )
      .min(1),
  }),
  z.strictObject({
    ...outputCommon,
    decision: z.literal('analysis_failed'),
    researchResultId: id,
  }),
  z.strictObject({
    ...outputCommon,
    decision: z.literal('retry_research'),
    researchResultId: id,
  }),
  z.strictObject({
    ...outputCommon,
    decision: z.literal('research_paused'),
    researchResultId: id,
    reasonCode: z.literal('RESEARCH_BUDGET_EXHAUSTED'),
  }),
  z.strictObject({
    ...outputCommon,
    decision: z.literal('needs_materials'),
    researchResultId: id,
    blockingGaps: z
      .array(
        z.strictObject({
          researchGapId: id,
          impact: nonBlankText,
          requestedMaterial: nonBlankText,
        }),
      )
      .min(1),
  }),
  z.strictObject({
    ...outputCommon,
    decision: z.literal('ready_for_content'),
    researchResultId: id,
    contentBrief: SupervisorContentBriefSchema,
  }),
  z.strictObject({
    ...outputCommon,
    decision: z.literal('ready_for_extraction'),
    researchResultId: id,
  }),
]);

export type SupervisorContext = z.infer<typeof SupervisorContextSchema>;
export type SupervisorOutput = z.infer<typeof SupervisorOutputSchema>;
