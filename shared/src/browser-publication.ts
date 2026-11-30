import { z } from 'zod';

export const PUBLICATION_IMAGE_LIMIT = 20 * 1024 * 1024;
export const PUBLICATION_IMAGE_COUNT = 30;
const uuid = z.uuid();
const revision = z.int().positive();
export const PublicationOrderSchema = z.strictObject({
  expectedRevision: revision,
  contentVersionId: uuid.nullable(),
  assetIds: z
    .array(uuid)
    .max(PUBLICATION_IMAGE_COUNT)
    .refine((ids) => new Set(ids).size === ids.length),
});
export const PublicationPreviewSchema = z.strictObject({
  expectedRevision: revision,
  contentVersionId: uuid,
  assetRevision: revision,
  sessionId: uuid,
});
export const BrowserPublishSchema = z.strictObject({
  expectedRevision: revision,
  confirmationId: uuid,
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
  authorizePublish: z.literal(true),
});
export const BrowserPublicationCommandSchema = z.strictObject({
  expectedRevision: revision,
  dispatchId: uuid,
  action: z.enum([
    'resume',
    'check',
    'cancel',
    'retry',
    'confirm_published',
    'confirm_not_published',
  ]),
  reason: z.string().trim().min(1).max(1000),
  manualConfirmed: z.boolean().default(false),
  url: z.url().nullable().default(null),
});
export interface PublicationAsset {
  id: string;
  name: string;
  mimeType: 'image/png' | 'image/jpeg';
  sha256: string;
  bytes: number;
  width: number;
  height: number;
}
export interface BrowserPublicationPayload {
  taskId: string;
  contentVersionId: string;
  planHash: string;
  approvalId: string;
  accountId: string;
  registrationVersion: number;
  configVersion: number;
  selectionId: string | null;
  platformAccountId: string;
  bindingKey: string;
  title: string;
  body: string;
  assets: PublicationAsset[];
}
export type BrowserPublicationState =
  | 'queued'
  | 'running'
  | 'awaiting_user'
  | 'submitting'
  | 'processing'
  | 'published'
  | 'failed'
  | 'verification_required'
  | 'cancelled';
export interface BrowserPublicationJobView {
  id: string;
  operationId: string;
  state: BrowserPublicationState;
  phase: string;
  message: string;
  submitIntentAt: string | null;
  url: string | null;
  submissionMayHaveOccurred: boolean;
  nextCheckAt: string | null;
  updatedAt: string;
  observations: { at: string; status: string; message: string; url: string | null }[];
}
export interface BrowserPublicationView {
  taskId: string;
  revision: number;
  contentVersionId: string | null;
  title: string;
  body: string;
  assetRevision: number;
  assets: PublicationAsset[];
  canPrepare: boolean;
  canConfirmPreview: boolean;
  reason: string | null;
  canPublish: boolean;
  confirmation: { id: string; payloadHash: string; confirmedAt: string; valid: boolean } | null;
  job: BrowserPublicationJobView | null;
}
