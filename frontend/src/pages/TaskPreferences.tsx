import { useEffect, useRef, useState } from 'react';
import type { PreferenceSuggestions, TaskDetail } from '@multi-agent-ops/shared';
import { useAuth } from '../auth.js';
import { Notice } from '../components.js';
import { getPreferenceSuggestions, savePreference } from '../memory-api.js';

const roles = { supervisor: '统筹', research: '研究', content: '创作', review: '审核' };
const purposes = { creation: '创作', reflection: '复盘', experiment: '实验' };

export function TaskPreferences({ detail }: { detail: TaskDetail }) {
  const auth = useAuth();
  const [data, setData] = useState<PreferenceSuggestions | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const pending = useRef(new Map<string, string>());
  const saving = useRef(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const result = await getPreferenceSuggestions(detail.task.id, controller.signal);
        if (controller.signal.aborted) return;
        setData(result.data);
        setError('');
        if (['pending', 'running'].includes(result.data.status))
          timer = setTimeout(() => {
            void read();
          }, 3000);
      } catch (failure) {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : '偏好建议读取失败。');
      }
    };
    void read();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [detail.task.id, detail.task.revision, refresh]);

  async function confirm(index: number) {
    if (saving.current || !auth.session || !detail.account || !data?.extractionId) return;
    const suggestion = data.suggestions.find((item) => item.index === index);
    if (!suggestion || suggestion.savedMemoryId) return;
    const identity = `${data.extractionId}:${index}`;
    const key = pending.current.get(identity) ?? crypto.randomUUID();
    pending.current.set(identity, key);
    saving.current = true;
    setBusy(index);
    setError('');
    setNotice('');
    try {
      const saved = await savePreference(
        {
          accountId: detail.account.id,
          extractionId: data.extractionId,
          suggestionIndex: index,
          confirmed: true,
          reason: '用户已核对整理正文、适用范围及对应原文，确认保存为账号长期偏好。',
        },
        auth.session.csrfToken,
        key,
      );
      setNotice(
        saved.data.memory.status === 'deleted'
          ? '该偏好已删除，未恢复。'
          : `账号偏好已保存，向量同步状态：${saved.data.syncJob?.status === 'succeeded' ? '已同步' : '等待后台同步'}。`,
      );
      setData((current) =>
        current?.extractionId === data.extractionId
          ? {
              ...current,
              suggestions: current.suggestions.map((item) =>
                item.index === index ? { ...item, savedMemoryId: saved.data.memory.id } : item,
              ),
            }
          : current,
      );
      pending.current.delete(identity);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存结果尚未确认，请重试同一操作。');
    } finally {
      saving.current = false;
      setBusy(null);
    }
  }

  return (
    <section className="panel detail-panel" aria-labelledby="preference-suggestions-title">
      <h2 id="preference-suggestions-title">账号偏好建议</h2>
      <p className="muted">
        创建任务和提交澄清答复后，Agent 自动整理可能长期适用的偏好。确认前不会保存为正式记忆。
      </p>
      {error && <Notice tone="danger">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      {!detail.account && <Notice>任务尚未绑定账号，暂不能保存账号偏好。</Notice>}
      {!data && !error && <p role="status">正在读取整理状态…</p>}
      {data && ['pending', 'running'].includes(data.status) && (
        <p role="status">偏好正在后台整理，不影响任务继续执行。</p>
      )}
      {data?.error && <Notice tone="warning">{data.error}</Notice>}
      {data?.status === 'succeeded' && data.suggestions.length === 0 && (
        <p className="muted">当前没有待保存的偏好建议。</p>
      )}
      {data?.suggestions.map((suggestion) => (
        <div className="inset" key={`${data.extractionId}:${suggestion.index}`}>
          <p className="task-original">
            <strong>{suggestion.body}</strong>
          </p>
          <p>
            适用角色：{suggestion.roles.map((role) => roles[role]).join('、')}；用途：
            {suggestion.purposes.map((purpose) => purposes[purpose]).join('、')}
          </p>
          <p className="muted">整理理由：{suggestion.reason}</p>
          {suggestion.citations.map((citation, index) => (
            <blockquote key={index}>
              <small>用户原文</small>
              <p className="task-original">{citation.quote}</p>
            </blockquote>
          ))}
          <button
            disabled={!detail.account || busy !== null || !!suggestion.savedMemoryId}
            onClick={() => {
              void confirm(suggestion.index);
            }}
          >
            {suggestion.savedMemoryId
              ? '已保存为账号偏好'
              : busy === suggestion.index
                ? '正在保存…'
                : '确认保存为账号长期偏好'}
          </button>
        </div>
      ))}
      {(error || data?.status === 'failed' || data?.status === 'unavailable') && (
        <button onClick={() => setRefresh((value) => value + 1)}>刷新整理状态</button>
      )}
    </section>
  );
}
