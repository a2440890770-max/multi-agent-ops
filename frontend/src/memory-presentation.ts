import type { Memory } from '@multi-agent-ops/shared';

export const memoryTypes = {
  account_preference: '账号偏好',
  task_fact: '任务事实',
  candidate: '候选经验',
  confirmed_experience: '已确认经验',
};
export const memoryRoles = {
  supervisor: '统筹',
  research: '研究',
  content: '创作',
  review: '审核',
};
export const memoryPurposes = { creation: '创作参考', reflection: '复盘', experiment: '实验' };
export const memorySyncLabels = {
  pending: '等待同步',
  running: '同步中',
  succeeded: '同步完成',
  failed: '同步失败',
  not_required: '无需向量同步',
};
export const memoryCleanupLabels = {
  not_required: '无需清理',
  pending: '索引清理中',
  failed: '索引清理失败',
  history_retained: '向量已处理，SDK 历史仍保留',
};

export function memoryState(memory: Memory) {
  if (memory.status === 'deleted') return { label: '已删除', hint: '正文已清空', tone: 'muted' };
  if (memory.status === 'disabled') return { label: '已禁用', hint: '已停止使用', tone: 'muted' };
  if (memory.type === 'candidate')
    return memory.confirmedExperience
      ? { label: '已生成经验', hint: '原候选不供 Agent 使用', tone: 'muted' }
      : { label: '待确认', hint: '不供 Agent 使用', tone: 'warning' };
  if (memory.type !== 'confirmed_experience')
    return { label: '历史记录', hint: '不参与经验语义检索', tone: 'muted' };
  if (memory.confirmedVersion !== memory.version)
    return { label: '已确认', hint: '暂不可检索', tone: 'warning' };
  if (memory.syncStatus === 'succeeded')
    return { label: '已确认', hint: '可检索', tone: 'success' };
  return {
    label: '已确认',
    hint: memory.syncStatus === 'failed' ? '暂不可检索' : memorySyncLabels[memory.syncStatus],
    tone: 'warning',
  };
}

export function memoryTime(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return '未记录';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}
