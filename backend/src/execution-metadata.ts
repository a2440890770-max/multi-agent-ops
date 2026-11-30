/** 执行步骤 runtimeMetadata 的类型安全读取；未登记或类型不符时返回空值。 */
export function readAcceptedGapIds(metadata: Record<string, unknown> | null | undefined): string[] {
  const ids = metadata?.acceptedGapIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}
