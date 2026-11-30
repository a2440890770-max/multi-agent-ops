# D12 Memory Manager 治理表迁移验收

2026-11-10，Asia/Shanghai。用户明确要求将五张 Memory Manager 治理表创建到 PostgreSQL 业务库。范围包括迁移链中当时全部 4 个待应用版本（0017–0020）；未改动 Mem0 记忆库。

## 应用结果

- 目标数据库：本机 `agent_ops`（业务库），非 `multi_agent_memory`。
- 应用前：`applied=17, pending=4`。
- 执行 `npm run db:migrate`：`applied=4, pending=0`。
- 再次 `npm run db:status`：`applied=21, pending=0`。
- 执行过程曾因 `0018` 替换发布核实 JSON 字段时约束重建顺序错误而回滚；调整后在临时数据库 20/20 迁移测试通过，再重试业务迁移。失败事务未留下部分结构变更。

## 表结构核对

从 PostgreSQL `information_schema.columns` 核对五张表全部存在，共 76 列；各表初始为空：

| 表                     | 字段数 | 行数 |
| ---------------------- | -----: | ---: |
| `memory_records`       |     27 |    0 |
| `memory_versions`      |     11 |    0 |
| `memory_sync_jobs`     |     15 |    0 |
| `memory_index_entries` |     12 |    0 |
| `memory_context_refs`  |     11 |    0 |

## 同批兼容数据变化

- 原业务账号中有 1 条 `weibo` 记录，已标记为 `legacy_weibo`，没有转写成 `douyin`。后续须由管理员按抖音重新登记后才可使用抖音发布入口。
- 3 条既有发布核实记录中的 JSON 字段 `observedAccountUid` 已迁移为 `observedAccountId`；记录总数仍为 3，原正文及发布链接保留。
- 新账号默认平台为 `douyin`。

## 迁移前备份

- Custom-format 归档：`artifacts/database/backups/d12-memory-2026-11-10T180323/agent_ops-before-d12.dump`
- `pg_restore --list` 验证归档可读；容器原档与本地副本 SHA-256 相同：`56d876db79eb2071b89277261674b01ec560f867444b5c95efe6ab354068bba5`。
- 归档与清单文件权限为 `0600`，备份目录权限为 `0700`。

本次只完成表结构创建及迁移定义的数据兼容转换；没有创建 Memory Manager 业务记录、没有启动同步 Worker、没有调用 Mem0/OpenAI，也没有完成管理页面或 Agent 上下文接线。
