import { useEffect, useRef, useState } from 'react';
import type { TaskSummary } from '@multi-agent-ops/shared';
import { getTasks } from '../task-api.js';

export function MemoryTaskPicker({
  accountId,
  value,
  onChange,
  disabled,
}: {
  accountId: string;
  value: { id: string; title: string } | null;
  onChange: (value: { id: string; title: string } | null) => void;
  disabled: boolean;
}) {
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<TaskSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const current = ++generation.current;
    active.current?.abort();
    active.current = controller;
    setLoading(true);
    setRows([]);
    setCursor(null);
    setError('');
    const timer = setTimeout(() => {
      void getTasks(
        { ...(search.trim() ? { q: search.trim() } : {}), limit: 20 },
        controller.signal,
      )
        .then((data) => {
          if (controller.signal.aborted || current !== generation.current) return;
          setRows(data.items.filter((row) => row.task.accountId === accountId));
          setCursor(data.nextCursor);
        })
        .catch((failure: unknown) => {
          if (!controller.signal.aborted)
            setError(failure instanceof Error ? failure.message : '任务读取失败。');
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
      active.current?.abort();
    };
  }, [accountId, search]);

  async function more() {
    if (!cursor || loading) return;
    const controller = new AbortController();
    active.current = controller;
    const current = generation.current;
    setLoading(true);
    setError('');
    try {
      const data = await getTasks(
        { ...(search.trim() ? { q: search.trim() } : {}), limit: 20, cursor },
        controller.signal,
      );
      if (controller.signal.aborted || current !== generation.current) return;
      setRows((old) => [
        ...old,
        ...data.items.filter(
          (row) =>
            row.task.accountId === accountId && !old.some((item) => item.task.id === row.task.id),
        ),
      ]);
      setCursor(data.nextCursor);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : '任务读取失败。');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return (
    <div className="memory-task-picker">
      <label>
        查找适用任务
        <input
          disabled={disabled}
          value={search}
          maxLength={120}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="按任务标题或编号查找"
        />
      </label>
      <label>
        适用任务
        <select
          aria-label="适用任务"
          disabled={disabled}
          value={value?.id ?? ''}
          onChange={(event) => {
            const task = rows.find((row) => row.task.id === event.target.value)?.task;
            onChange(task ? { id: task.id, title: task.title } : null);
          }}
        >
          <option value="">跨任务经验</option>
          {value && !rows.some((row) => row.task.id === value.id) && (
            <option value={value.id}>{value.title}</option>
          )}
          {rows.map(({ task }) => (
            <option key={task.id} value={task.id}>
              {task.title}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">
        留空只查跨任务经验；选择任务后，包含该任务专属及跨任务经验。这里只展示当前账号的任务。
      </p>
      {loading && <p role="status">正在读取任务…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !rows.length && (
        <p className="muted small">本页没有匹配的账号任务，可调整关键词或继续加载。</p>
      )}
      {cursor && (
        <button
          type="button"
          disabled={disabled || loading}
          onClick={() => {
            void more();
          }}
        >
          加载更多任务
        </button>
      )}
    </div>
  );
}
