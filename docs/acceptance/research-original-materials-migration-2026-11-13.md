# Research 正文契约业务库迁移

2026-11-13 00:08:38（Asia/Shanghai），按用户明确要求，将 `0026_research_original_materials` 应用到 `.env` 指定的本机业务库 `agent_ops`（127.0.0.1:5432）。

- 应用前 `applied=26, pending=1`，唯一待应用迁移为 0026，历史 SQL 哈希校验通过。
- 预检没有 queued/running 执行尝试、运行中模型调用、待处理记忆同步或偏好整理作业，也没有其他业务库客户端。后端与 Agent 服务原本未启动，本次保持该状态。
- 先生成完整 custom-format 备份，目录权限 0700、文件权限 0600。`pg_restore --list` 和完整解码至 `/dev/null` 均通过；未执行恢复或覆盖数据库。
- 使用项目 `runMigrations`，在同一事务和迁移锁中应用 SQL 及迁移账本。完成后独立运行 `npm run db:status` 确认为 `applied=27, pending=0`。
- 数据库函数 `research_step_guard_v16` 与 0026 SQL 正文完全一致：允许 `ready_for_extraction`，拒绝新 Research 结果中的旧 `report`，要求正文契约版本 2.0 和 materials 数组。迁移账本末项哈希与 SQL 一致，步骤历史触发器仍启用。
- 迁移前后 public 下 35 张业务表的行数及排序 JSON 数据指纹全部一致，列定义一致。没有新增表或列、改写任务、清零费用或启动任务。
- `npm run db:check` 的连接及临时表读写通过，Research 正文存储就绪检查 `assertResearchPersistence` 通过。没有修改 `.env`、记忆库或调用付费模型、搜索、嵌入及发布服务。

备份文件：`artifacts/database/backups/research-originals-0026-2026-11-12T16-08-38.394Z/agent_ops-before-0026.dump`。

大小：404,164 字节；SHA-256：`90d41419c9636b6a0482c067b766cc91628a93a159789d181a35cb079bce5e7b`。

同目录中的 `before.json`、`after.json`、`backup.json`、`backup-list.txt` 和 `deployment.json` 保存迁移状态、数据指纹及验证记录。该私密目录沿用现有 gitignore。

专门的信息提取 Skill 仍未接入；本次应用数据库约束，不自动继续创作流程。
