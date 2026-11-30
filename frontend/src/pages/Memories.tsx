import { useEffect, useRef, useState } from 'react';
import type {
  Account,
  Memory,
  OperationQueries,
  OperationBodies,
  ResponseModels,
} from '@multi-agent-ops/shared';
import { useAuth } from '../auth.js';
import { readAccountRegistration } from '../account-api.js';
import { listMemories, checkMemoryIndexes, getMemory, searchMemories } from '../memory-api.js';
import { Empty, Notice, PageTitle } from '../components.js';
import {
  memoryTypes,
  memoryRoles,
  memoryPurposes,
  memoryState,
  memoryTime,
} from '../memory-presentation.js';
import { MemoryDetails } from './MemoryDetails.js';
import { MemoryTaskPicker } from './MemoryTaskPicker.js';

type View = 'confirmed_experience' | 'candidate' | 'all';
type SearchInput = OperationBodies['searchMemories'];
const views: { value: View; label: string }[] = [
  { value: 'confirmed_experience', label: '已确认经验' },
  { value: 'candidate', label: '候选经验' },
  { value: 'all', label: '全部记录' },
];

export function Memories() {
  const { session } = useAuth();
  const [account, setAccount] = useState<Account | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [accountReadFailed, setAccountReadFailed] = useState(false);
  const [accountRefresh, setAccountRefresh] = useState(0);
  const [rows, setRows] = useState<Memory[]>([]);
  const [view, setView] = useState<View>('confirmed_experience');
  const [mode, setMode] = useState<'text' | 'semantic'>('text');
  const [type, setType] = useState('all');
  const [status, setStatus] = useState('all');
  const [searchText, setSearchText] = useState('');
  const [keyword, setKeyword] = useState('');
  const [searchRole, setSearchRole] = useState<SearchInput['role']>('content');
  const [searchPurpose, setSearchPurpose] = useState<SearchInput['purpose']>('creation');
  const [searchTask, setSearchTask] = useState<{ id: string; title: string } | null>(null);
  const [semantic, setSemantic] = useState<ResponseModels['MemorySearch'] | null>(null);
  const [submitted, setSubmitted] = useState<{
    query: string;
    role: SearchInput['role'];
    purpose: SearchInput['purpose'];
    task: string;
  } | null>(null);
  const [selected, setSelected] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('memoryId'),
  );
  const deepLink = useRef(!!selected);
  const [selectedMemory, setSelectedMemory] = useState<Memory | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const working = useRef(false);
  const pending = useRef(new Map<string, string>());
  const requestController = useRef<AbortController | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const locked = busy || actionBusy;
  const visibleRows =
    mode === 'semantic' ? (semantic?.items.map((item) => item.memory) ?? []) : rows;
  const selectedId = selected ?? visibleRows[0]?.id ?? null;
  const item = selectedMemory?.id === selectedId ? selectedMemory : null;
  const query = (accountId: string): OperationQueries['listMemories'] => ({
    accountId,
    purpose: 'management',
    limit: 20,
    ...(keyword ? { query: keyword } : {}),
    ...(view !== 'all' ? { type: view } : type !== 'all' ? { type: type as Memory['type'] } : {}),
    ...(status !== 'all' ? { status: status as Memory['status'] } : {}),
  });
  function select(id: string | null) {
    setSelected(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('memoryId', id);
    else url.searchParams.delete('memoryId');
    window.history.replaceState(null, '', url.pathname + url.search);
    if (id) requestAnimationFrame(() => detailHeading.current?.focus());
  }
  useEffect(() => {
    const controller = new AbortController();
    setAccountLoading(true);
    setAccountReadFailed(false);
    setAccount(null);
    setRows([]);
    setSemantic(null);
    void readAccountRegistration(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setAccount(response.data.account);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setAccountReadFailed(true);
          setError(failure instanceof Error ? failure.message : '账号读取失败。');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setAccountLoading(false);
      });
    return () => {
      controller.abort();
      requestController.current?.abort();
    };
  }, [session?.member.id, session?.member.teamId, session?.member.version, accountRefresh]);

  useEffect(() => {
    if (!account || mode !== 'text') {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setRows([]);
    setCursor(null);
    setError('');
    void listMemories(query(account.id), controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setRows(response.data.items);
        setCursor(response.data.nextCursor);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : '记忆读取失败。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [account?.id, mode, view, type, status, keyword, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    setSelectedMemory(null);
    setDetailError('');
    if (!selectedId || !account) {
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    void getMemory(selectedId, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        if (response.data.accountId !== account.id) throw new Error('这条记忆不属于当前账号。');
        setSelectedMemory(response.data);
        if (deepLink.current) {
          deepLink.current = false;
          setView(
            response.data.type === 'candidate'
              ? 'candidate'
              : response.data.type === 'confirmed_experience'
                ? 'confirmed_experience'
                : 'all',
          );
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setDetailError(failure instanceof Error ? failure.message : '记忆详情读取失败。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [selectedId, account?.id, refresh, session?.member.id, session?.member.teamId]);

  async function submitSearch() {
    if (!account || !session || working.current || actionBusy) return;
    select(null);
    setNotice('');
    if (mode === 'text') {
      setKeyword(searchText.trim());
      setRefresh((value) => value + 1);
      return;
    }
    if (!searchText.trim()) return;
    const controller = new AbortController();
    requestController.current = controller;
    working.current = true;
    setBusy(true);
    setSearching(true);
    setError('');
    setSemantic(null);
    setSubmitted({
      query: searchText.trim(),
      role: searchRole,
      purpose: searchPurpose,
      task: searchTask?.title ?? '跨任务经验',
    });
    try {
      const result = await searchMemories(
        {
          accountId: account.id,
          query: searchText,
          role: searchRole,
          purpose: searchPurpose,
          taskId: searchTask?.id ?? null,
        },
        session.csrfToken,
        controller.signal,
      );
      if (!controller.signal.aborted) setSemantic(result.data);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : '语义搜索失败。');
      else setNotice('已取消语义搜索。');
    } finally {
      working.current = false;
      setBusy(false);
      setSearching(false);
    }
  }
  function changeMode(next: 'text' | 'semantic') {
    if (next === mode) return;
    setSearchText('');
    setKeyword('');
    if (next === 'semantic') {
      setView('confirmed_experience');
      setType('all');
      setSearchRole('content');
      setSearchPurpose('creation');
      setSearchTask(null);
    }
    setMode(next);
    select(null);
    setSemantic(null);
    setSubmitted(null);
    setError('');
    setNotice('');
  }
  async function more() {
    if (!account || !cursor || working.current || actionBusy) return;
    const controller = new AbortController();
    requestController.current = controller;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await listMemories({ ...query(account.id), cursor }, controller.signal);
      if (controller.signal.aborted) return;
      setRows((current) => [
        ...current,
        ...result.data.items.filter((row) => !current.some((old) => old.id === row.id)),
      ]);
      setCursor(result.data.nextCursor);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : '读取失败。');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function checkIndexes() {
    if (!account || !session || working.current || actionBusy) return;
    const identity = `inspect:${account.id}`;
    const key = pending.current.get(identity) ?? crypto.randomUUID();
    pending.current.set(identity, key);
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await checkMemoryIndexes(account.id, session.csrfToken, key);
      pending.current.delete(identity);
      setNotice(
        `已为 ${result.data.queuedCount} 条记忆排队核对；仅缺失时补写索引，可能产生嵌入费用。`,
      );
      setSemantic(null);
      setRefresh((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '核对结果尚未确认，请重试同一操作。');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  function changed(memory: Memory, action: 'active' | 'disabled' | 'delete') {
    setSelectedMemory(memory);
    select(memory.id);
    setSemantic(null);
    setRefresh((value) => value + 1);
    setNotice(
      action === 'delete'
        ? '记忆已删除，正文已清空，受管索引异步清理。'
        : action === 'disabled'
          ? '记忆已禁用，后续召回立即排除。'
          : memory.type === 'candidate'
            ? '候选已启用，仍需人工确认才能生成经验。'
            : '记忆已启用，等待适用的索引同步。',
    );
  }
  function confirmed(memory: Memory) {
    changeMode('text');
    setView('confirmed_experience');
    setType('all');
    setStatus('all');
    setKeyword('');
    setSearchText('');
    select(memory.id);
    setSelectedMemory(memory);
    setRefresh((value) => value + 1);
    setNotice(
      memory.status === 'deleted'
        ? '本次确认对应的经验已删除，未恢复。'
        : '经验已确认，已创建独立记录；索引同步成功后才可检索。',
    );
  }
  const state = item ? memoryState(item) : null;
  return (
    <div className={`memory-browser ${selected ? 'detail-open' : ''}`}>
      <PageTitle
        eyebrow="MEMORY LIBRARY"
        title="记忆管理"
        description="核对经验的内容、证据和适用范围，管理 Agent 可以参考的记忆。"
      >
        <div className="button-row memory-page-actions">
          <button
            disabled={locked || accountLoading}
            onClick={() => {
              setError('');
              setSemantic(null);
              if (!account) setAccountRefresh((value) => value + 1);
              setRefresh((value) => value + 1);
            }}
          >
            刷新记忆
          </button>
          <details className="memory-maintenance">
            <summary>维护操作</summary>
            <div className="memory-maintenance-menu">
              <p className="muted small">
                核对当前账号的索引，按需恢复。此操作不重新确认正文，补写时可能产生嵌入费用。
              </p>
              <button
                disabled={locked || !account}
                onClick={() => {
                  void checkIndexes();
                }}
              >
                核对并恢复索引
              </button>
            </div>
          </details>
        </div>
      </PageTitle>
      {error && <Notice tone="danger">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      {accountLoading ? (
        <p role="status">正在读取账号…</p>
      ) : !account && accountReadFailed ? (
        <Empty title="账号信息读取失败">
          <button onClick={() => setAccountRefresh((value) => value + 1)}>重新读取账号</button>
        </Empty>
      ) : !account ? (
        <Empty title="尚未登记账号">
          <a href="/settings">前往登记抖音账号</a>
        </Empty>
      ) : (
        <>
          <div className="memory-controls">
            <div className="memory-account">
              <span className="eyebrow">当前账号</span>
              <strong>{account.displayName}</strong>
              <span className="muted small">抖音 · 账号内独立管理</span>
            </div>
            <nav className="memory-views" aria-label="记忆视图">
              {views.map((entry) => (
                <button
                  key={entry.value}
                  aria-pressed={view === entry.value}
                  disabled={locked}
                  onClick={() => {
                    if (mode !== 'text') changeMode('text');
                    setView(entry.value);
                    setType('all');
                    select(null);
                  }}
                >
                  {entry.label}
                </button>
              ))}
            </nav>
            <section className="memory-search panel" aria-label="记忆搜索">
              <div className="memory-search-modes" role="group" aria-label="搜索方式">
                <button
                  aria-pressed={mode === 'text'}
                  disabled={locked}
                  onClick={() => changeMode('text')}
                >
                  文字查找
                </button>
                <button
                  aria-pressed={mode === 'semantic'}
                  disabled={locked}
                  onClick={() => changeMode('semantic')}
                >
                  语义搜索
                </button>
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitSearch();
                }}
              >
                <div className="memory-search-line">
                  <label>
                    查找记忆
                    <input
                      value={searchText}
                      maxLength={4000}
                      disabled={locked}
                      placeholder={
                        mode === 'text'
                          ? '按字词查找当前视图的记录'
                          : '描述你想寻找的经验，例如：如何介绍开源项目'
                      }
                      onChange={(event) => setSearchText(event.target.value)}
                    />
                  </label>
                  <button
                    className="primary"
                    type="submit"
                    disabled={locked || loading || (mode === 'semantic' && !searchText.trim())}
                  >
                    {searching ? '正在搜索…' : '搜索'}
                  </button>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      setSearchText('');
                      setKeyword('');
                      setSemantic(null);
                      setSubmitted(null);
                      select(null);
                      setRefresh((value) => value + 1);
                    }}
                  >
                    清除
                  </button>
                  {searching && (
                    <button type="button" onClick={() => requestController.current?.abort()}>
                      取消搜索
                    </button>
                  )}
                </div>
                {mode === 'text' ? (
                  <div className="memory-filter-fields">
                    {view === 'all' && (
                      <label>
                        类型
                        <select
                          disabled={locked}
                          value={type}
                          aria-label="类型"
                          onChange={(event) => {
                            setType(event.target.value);
                            select(null);
                          }}
                        >
                          <option value="all">全部类型</option>
                          {Object.entries(memoryTypes).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label>
                      状态
                      <select
                        disabled={locked}
                        value={status}
                        aria-label="状态"
                        onChange={(event) => {
                          setStatus(event.target.value);
                          select(null);
                        }}
                      >
                        <option value="all">全部状态</option>
                        <option value="active">未禁用</option>
                        <option value="disabled">已禁用</option>
                        <option value="deleted">已删除</option>
                      </select>
                    </label>
                    <p className="muted small">
                      覆盖当前视图中的候选、禁用及删除记录。只查字词，不调用嵌入。
                    </p>
                  </div>
                ) : (
                  <>
                    <p className="muted small">
                      只搜索有效已确认经验，不受上方记录视图影响。默认：创作环节、创作参考、跨任务经验。点击搜索才调用嵌入，可能产生费用。
                    </p>
                    <details className="memory-advanced">
                      <summary>更多条件</summary>
                      <div className="memory-filter-fields">
                        <label>
                          经验适用环节
                          <select
                            disabled={locked}
                            value={searchRole}
                            aria-label="经验适用环节"
                            onChange={(event) =>
                              setSearchRole(event.target.value as SearchInput['role'])
                            }
                          >
                            {Object.entries(memoryRoles).map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          经验适用用途
                          <select
                            disabled={locked}
                            value={searchPurpose}
                            aria-label="经验适用用途"
                            onChange={(event) =>
                              setSearchPurpose(event.target.value as SearchInput['purpose'])
                            }
                          >
                            {Object.entries(memoryPurposes).map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <MemoryTaskPicker
                        accountId={account.id}
                        value={searchTask}
                        onChange={setSearchTask}
                        disabled={locked}
                      />
                    </details>
                  </>
                )}
              </form>
            </section>
          </div>
          <div className={`memory-workspace ${selected ? 'detail-open' : ''}`}>
            <section className="panel memory-list" aria-label="记忆列表">
              <div className="panel-heading">
                <h2>
                  {mode === 'semantic'
                    ? '语义搜索结果'
                    : views.find((entry) => entry.value === view)?.label}
                </h2>
                <span>
                  {mode === 'semantic'
                    ? `${visibleRows.length} 条结果`
                    : `已加载 ${rows.length} 条`}
                </span>
              </div>
              {mode === 'semantic' && submitted && (
                <p className="memory-result-summary">
                  “{submitted.query}” · {memoryRoles[submitted.role]} ·{' '}
                  {memoryPurposes[submitted.purpose]} · {submitted.task}
                </p>
              )}
              {mode === 'semantic' && semantic?.reason === 'semantic_unavailable' && (
                <Notice tone="warning">语义服务暂不可用，请稍后重试。</Notice>
              )}
              {mode === 'semantic' && semantic?.reason === 'index_not_ready' && (
                <Notice tone="warning">部分或全部经验索引尚未就绪，结果可能不完整。</Notice>
              )}
              {(loading && mode === 'text') || searching ? (
                <p className="memory-list-message" role="status">
                  {searching ? '正在搜索经验…' : '正在读取记忆…'}
                </p>
              ) : !visibleRows.length ? (
                <div className="memory-list-message">
                  <h3>
                    {mode === 'semantic'
                      ? semantic?.reason === 'no_results'
                        ? '没有匹配的有效已确认经验'
                        : semantic
                          ? '暂无可展示结果'
                          : '描述问题，寻找可参考的经验'
                      : keyword || status !== 'all' || type !== 'all'
                        ? '当前筛选下没有记录'
                        : view === 'candidate'
                          ? '暂无候选经验'
                          : view === 'confirmed_experience'
                            ? '暂无已确认经验'
                            : '暂无记忆记录'}
                  </h3>
                  <p className="muted">
                    {mode === 'semantic'
                      ? '可调整问题或适用条件后，主动重新搜索。'
                      : '可以调整筛选，或从任务详情保存候选并核对确认。'}
                  </p>
                </div>
              ) : (
                visibleRows.map((row) => {
                  const rowState = memoryState(row);
                  const score = semantic?.items.find((entry) => entry.memory.id === row.id)?.score;
                  return (
                    <div key={row.id} className="memory-list-entry">
                      <button
                        className={`memory-row ${selectedId === row.id ? 'selected' : ''}`}
                        disabled={locked}
                        onClick={() => select(row.id)}
                        aria-label={`查看记忆：${row.body?.slice(0, 70) ?? '已删除记录'}`}
                      >
                        <strong className="memory-excerpt">{row.body ?? '正文已删除'}</strong>
                        <span className={`memory-badge ${rowState.tone}`}>
                          {rowState.label} · {rowState.hint}
                        </span>
                        <small>
                          {memoryTypes[row.type]} ·{' '}
                          {row.applicability.taskId ? '仅指定任务' : '当前账号跨任务参考'} ·{' '}
                          {row.applicability.roles.map((role) => memoryRoles[role]).join('、')}
                        </small>
                        <small>
                          {row.sourceTaskTitle ? `来源：${row.sourceTaskTitle} · ` : ''}
                          {row.confirmedAt && row.type !== 'candidate'
                            ? `确认于 ${memoryTime(row.confirmedAt)}`
                            : `更新于 ${memoryTime(row.updatedAt)}`}
                          {score !== undefined ? ` · 相关度 ${score.toFixed(2)}` : ''}
                        </small>
                      </button>
                      {row.type === 'candidate' && row.confirmedExperience && (
                        <a
                          className="memory-linked-experience"
                          href={`/memories?memoryId=${row.confirmedExperience.id}`}
                        >
                          已生成经验 · 查看已确认经验
                          {row.confirmedExperience.status === 'deleted'
                            ? '（已删除）'
                            : row.confirmedExperience.status === 'disabled'
                              ? '（已禁用）'
                              : ''}
                        </a>
                      )}
                    </div>
                  );
                })
              )}
              {mode === 'text' && cursor && (
                <div className="memory-list-footer">
                  <button
                    disabled={locked}
                    onClick={() => {
                      void more();
                    }}
                  >
                    加载更多
                  </button>
                </div>
              )}
            </section>
            <section className="panel detail-panel memory-detail" aria-label="记忆详情">
              <button className="memory-back" disabled={locked} onClick={() => select(null)}>
                ← 返回记忆列表
              </button>
              <h2 ref={detailHeading} tabIndex={-1}>
                记忆详情
              </h2>
              {detailLoading ? (
                <p role="status">正在读取记忆详情…</p>
              ) : detailError ? (
                <Notice tone="danger">{detailError}</Notice>
              ) : item ? (
                <MemoryDetails
                  memory={item}
                  accountName={account.displayName}
                  disabled={busy || actionBusy}
                  onConfirmed={confirmed}
                  onChanged={changed}
                  onBusyChange={setActionBusy}
                />
              ) : (
                <p className="muted">选择一条记录，查看正文、证据和适用范围。</p>
              )}
              {state && (
                <span className="sr-only">
                  当前记录：{state.label}，{state.hint}
                </span>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
