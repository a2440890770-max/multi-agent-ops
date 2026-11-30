import { useEffect, useRef, useState } from 'react';
import {
  DeleteMemorySchema,
  SetMemoryAvailabilitySchema,
  type Memory,
  type OperationBodies,
} from '@multi-agent-ops/shared';
import { changeMemory } from '../memory-api.js';
import { useMemoryCommand } from '../use-memory-command.js';
import { Notice } from '../components.js';

type Command = OperationBodies['deleteMemory'] | OperationBodies['setMemoryAvailability'];
const commandSchema = {
  safeParse: (value: unknown) => {
    const availability = SetMemoryAvailabilitySchema.safeParse(value);
    return availability.success ? availability : DeleteMemorySchema.safeParse(value);
  },
};

export function MemoryActions({
  memory,
  disabled,
  onChanged,
  onBusyChange,
}: {
  memory: Memory;
  disabled: boolean;
  onChanged: (memory: Memory, action: 'active' | 'disabled' | 'delete') => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const command = useMemoryCommand<Command, Awaited<ReturnType<typeof changeMemory>>['data']>({
    resource: `manage:${memory.id}`,
    schema: commandSchema,
    send: (body, csrf, key) =>
      changeMemory(
        { ...memory, version: body.expectedVersion },
        'status' in body ? body.status : 'delete',
        csrf,
        key,
      ),
    onSuccess: (result) => {
      const action =
        result.memory.status === 'deleted'
          ? 'delete'
          : result.memory.status === 'disabled'
            ? 'disabled'
            : 'active';
      setDeleting(false);
      onChanged(result.memory, action);
    },
  });
  useEffect(() => {
    onBusyChange(command.busy);
    return () => onBusyChange(false);
  }, [command.busy, onBusyChange]);
  useEffect(() => {
    if (deleting) dialog.current?.showModal();
    else if (dialog.current?.open) {
      dialog.current.close();
      opener.current?.focus();
    }
  }, [deleting]);
  const locked = disabled || command.busy;
  const pendingDelete = command.pending && !('status' in command.pending.body);
  return (
    <div className="memory-actions">
      {command.error && <Notice tone="danger">{command.error}</Notice>}
      {command.pending && !command.busy ? (
        <>
          <Notice tone="warning">上次操作结果尚未确认，请重试同一次操作；不会重复更改记忆。</Notice>
          <button
            disabled={locked}
            onClick={() => {
              if (pendingDelete) setDeleting(true);
              else void command.retry();
            }}
          >
            {pendingDelete ? '重试删除记忆' : '重试状态操作'}
          </button>
        </>
      ) : memory.status !== 'deleted' ? (
        <div className="button-row">
          <button
            disabled={locked}
            onClick={() => {
              void command.execute({
                expectedVersion: memory.version,
                status: memory.status === 'active' ? 'disabled' : 'active',
                reason: memory.status === 'active' ? '用户禁用记忆。' : '用户启用记忆。',
              });
            }}
          >
            {memory.status === 'active' ? '禁用记忆' : '启用记忆'}
          </button>
          <button
            ref={opener}
            className="memory-danger"
            disabled={locked}
            onClick={() => setDeleting(true)}
          >
            删除记忆（不可恢复）
          </button>
        </div>
      ) : null}
      <dialog
        className="memory-delete-dialog"
        ref={dialog}
        aria-labelledby="memory-delete-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!command.busy) setDeleting(false);
        }}
      >
        <h2 id="memory-delete-title">删除这条记忆？</h2>
        <p>删除后立即停止使用，正文、历史正文及记忆内来源副本将被清空，没有回收站。</p>
        <p className="memory-excerpt inset">{memory.body ?? '正文已删除'}</p>
        <p className="muted small">
          外部索引异步清理。原任务、独立业务记录、已派发上下文、备份和 SDK 历史按各自保留规则处理。
        </p>
        {command.error && <Notice tone="danger">{command.error}</Notice>}
        <div className="button-row">
          <button autoFocus disabled={command.busy} onClick={() => setDeleting(false)}>
            取消
          </button>
          <button
            className="memory-danger"
            disabled={locked}
            onClick={() => {
              if (pendingDelete) void command.retry();
              else
                void command.execute({
                  expectedVersion: memory.version,
                  confirmed: true,
                  reason: '用户删除记忆。',
                });
            }}
          >
            {command.busy ? '正在删除…' : pendingDelete ? '重试同一次删除' : '确认删除'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
