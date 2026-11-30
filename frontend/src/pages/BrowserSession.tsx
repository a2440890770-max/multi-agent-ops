import { useEffect, useRef, useState } from 'react';
import type {
  Account,
  AccountRegistration,
  BrowserSessionAction,
  BrowserSessionView,
  OperationBodies,
} from '@multi-agent-ops/shared';
import { useAuth } from '../auth.js';
import { Notice } from '../components.js';
import { readAccountRegistration } from '../account-api.js';
import { commandBrowserSession, readBrowserSession } from '../browser-session-api.js';
import { TaskRequestError } from '../task-api.js';

const browserLabels = {
  closed: '未打开',
  opening: '正在打开',
  open: '已打开',
  closing: '正在关闭',
  failed: '浏览器操作失败',
  unavailable: '服务不可用',
};
const loginLabels = {
  unverified: '登录状态待确认',
  awaiting_login: '未登录或需要验证',
  logged_in: '已登录',
  unavailable: '暂时无法检查',
};
type Pending = {
  operation: BrowserSessionAction;
  key: string;
  body: OperationBodies['openBrowserSession'];
};

export function BrowserSessionPanel({ account }: { account: Account }) {
  const auth = useAuth();
  const [state, setState] = useState<BrowserSessionView | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const working = useRef(false);
  const epoch = useRef(0);
  const mounted = useRef(false);
  const actionController = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actionController.current?.abort();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!working.current) {
        const startedEpoch = epoch.current;
        try {
          const { data } = await readBrowserSession(account.id, controller.signal);
          if (!controller.signal.aborted && !working.current && startedEpoch === epoch.current) {
            setState(data);
            setReadError('');
          }
        } catch (e) {
          if (!controller.signal.aborted && !working.current && startedEpoch === epoch.current) {
            setReadError(e instanceof Error ? e.message : '浏览器状态读取失败。');
            if (e instanceof TaskRequestError && e.status === 401) void auth.refresh();
          }
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 5000);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [account.id, account.registrationVersion, refresh, auth.refresh]);

  async function act(operation: BrowserSessionAction) {
    if (working.current || !auth.session || !state) return;
    const command = pending ?? {
      operation,
      key: crypto.randomUUID(),
      body: {
        expectedRegistrationVersion: account.registrationVersion,
        expectedSessionId: state.sessionId,
      },
    };
    working.current = true;
    epoch.current++;
    setBusy(true);
    setPending(command);
    setError('');
    setNotice('');
    const controller = new AbortController();
    actionController.current = controller;
    try {
      const result = await commandBrowserSession(
        account.id,
        command.operation,
        command.body,
        auth.session.csrfToken,
        command.key,
        controller.signal,
      );
      if (!mounted.current) return;
      // An idempotency replay is historical; only GET may restore live status.
      if (!result.meta.replayed) setState(result.data);
      setPending(null);
      setNotice(
        result.meta.replayed ? '已确认原操作结果，正在读取当前状态。' : result.data.message,
      );
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof Error ? e.message : '浏览器操作结果尚未确认。');
      if (e instanceof TaskRequestError && !e.uncertain) setPending(null);
      if (e instanceof TaskRequestError && e.status === 401) void auth.refresh();
    } finally {
      working.current = false;
      if (mounted.current) {
        setBusy(false);
        setRefresh((n) => n + 1);
      }
    }
  }
  const registrationChanged = !!state && state.registrationVersion !== account.registrationVersion;
  const disabled = busy || !!pending || !state || registrationChanged;
  return (
    <section className="inset" aria-label="发布浏览器会话" data-testid="browser-session">
      <h3>本机发布浏览器</h3>
      <p className="muted">
        在运行后端的电脑上打开专用窗口。人工登录后检查账号；本区不上传图片或提交内容。
      </p>
      {error && <Notice tone="danger">{error}</Notice>}
      {readError && <Notice tone="danger">{readError}</Notice>}
      {notice && <Notice>{notice}</Notice>}
      {registrationChanged && (
        <Notice tone="warning">账号登记已更新，请刷新页面重新核对目标账号后再操作。</Notice>
      )}
      {state && (
        <>
          <p>
            浏览器：<strong>{browserLabels[state.browserState]}</strong> · 账号：
            <strong>{loginLabels[state.loginStatus]}</strong>
          </p>
          <p>{state.message}</p>
          {state.checkedAt && (
            <p className="muted">检查时间：{new Date(state.checkedAt).toLocaleString('zh-CN')}</p>
          )}
          {state.error && <Notice tone="danger">{state.error.message}</Notice>}
        </>
      )}
      <div className="button-row">
        <button
          className="primary"
          disabled={disabled || state?.bindingMatches === false}
          onClick={() => void act('openBrowserSession')}
        >
          打开浏览器
        </button>
        <button
          disabled={disabled || state?.browserState !== 'open' || !state.bindingMatches}
          onClick={() => void act('checkBrowserSession')}
        >
          检查登录
        </button>
        <button
          disabled={disabled || !state?.sessionId}
          onClick={() => void act('closeBrowserSession')}
        >
          关闭浏览器
        </button>
        <button disabled={busy} onClick={() => setRefresh((n) => n + 1)}>
          刷新浏览器状态
        </button>
      </div>
      {pending && (
        <Notice tone="warning">
          {busy ? '正在处理浏览器操作，请在专用窗口完成必要的人工操作。' : '上次请求结果尚未确认。'}
          {!busy && <button onClick={() => void act(pending.operation)}>重试确认上次操作</button>}
        </Notice>
      )}
      <p className="muted">
        仅检查是否登录。后续发布使用专用浏览器当前登录的账号，发布仍需单独授权。
      </p>
    </section>
  );
}

/** Operators can use an existing account session without editing account registration. */
export function BrowserSessionSettings() {
  const auth = useAuth();
  const [registration, setRegistration] = useState<AccountRegistration | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void readAccountRegistration(controller.signal)
      .then(({ data }) => {
        if (!controller.signal.aborted) {
          setRegistration(data);
          setError('');
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) {
          setError(e instanceof Error ? e.message : '目标账号读取失败。');
          if (e instanceof TaskRequestError && e.status === 401) void auth.refresh();
        }
      });
    return () => controller.abort();
  }, [reload, auth.refresh]);
  const account = registration?.account;
  return (
    <section className="panel">
      <h2>目标账号与发布浏览器</h2>
      {error && <Notice tone="danger">{error}</Notice>}
      {account?.registrationVersion && account.platform === 'douyin' ? (
        <>
          <p className="browser-session-identity">
            已登记：{account.displayName} · 账号标识：{account.platformAccountId}
          </p>
          <BrowserSessionPanel
            key={`${account.id}:${account.registrationVersion}`}
            account={account}
          />
        </>
      ) : (
        <p>尚未登记有效的目标抖音账号，请联系管理员登记。</p>
      )}
      <button onClick={() => setReload((n) => n + 1)}>刷新目标账号</button>
    </section>
  );
}
