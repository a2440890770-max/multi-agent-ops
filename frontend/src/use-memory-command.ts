import { useEffect, useRef, useState } from 'react';
import { useAuth } from './auth.js';
import { TaskRequestError } from './task-api.js';

type Pending<B> = { key: string; body: B };
type Schema<B> = { safeParse: (value: unknown) => { success: true; data: B } | { success: false } };

function readPending<B>(storageKey: string, schema: Schema<B>): Pending<B> | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw || raw.length > 1_048_576) return null;
    const value = JSON.parse(raw);
    const parsed = schema.safeParse(value?.body);
    if (typeof value?.key === 'string' && /^[a-f0-9-]{36}$/.test(value.key) && parsed.success)
      return { key: value.key, body: parsed.data };
  } catch {
    /* A malformed draft never becomes a command. */
  }
  return null;
}
function clearPending(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* Server acknowledgement remains authoritative. */
  }
}

/** An uncertain result freezes the exact request and idempotency key, including across reloads. */
export function useMemoryCommand<B, R>(options: {
  resource: string;
  schema: Schema<B>;
  send: (body: B, csrf: string, key: string) => Promise<{ data: R }>;
  onSuccess: (result: R) => void;
}) {
  const auth = useAuth();
  const storageKey = `ops-memory-command:${JSON.stringify([auth.session?.member.teamId, auth.session?.member.id, options.resource])}`;
  const [pending, setPending] = useState<Pending<B> | null>(() =>
    readPending(storageKey, options.schema),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const working = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function execute(body: B) {
    if (!auth.session || working.current) return;
    const command = pending ?? { body, key: crypto.randomUUID() };
    working.current = true;
    setBusy(true);
    setError('');
    setPending(command);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(command));
    } catch {
      /* In-memory retry still preserves the command. */
    }
    try {
      const result = await options.send(command.body, auth.session.csrfToken, command.key);
      clearPending(storageKey);
      if (mounted.current) {
        setPending(null);
        options.onSuccess(result.data);
      }
    } catch (failure) {
      if (!mounted.current) return;
      setError(failure instanceof Error ? failure.message : '操作结果尚未确认，请重试上次提交。');
      if (failure instanceof TaskRequestError && !failure.uncertain) {
        clearPending(storageKey);
        setPending(null);
      }
      if (failure instanceof TaskRequestError && failure.status === 401) void auth.refresh();
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return {
    pending,
    busy,
    error,
    execute,
    retry: () => (pending ? execute(pending.body) : undefined),
  };
}
