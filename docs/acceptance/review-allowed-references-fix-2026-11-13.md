# Review 引用范围与纠正提示修复

2026-11-13，Asia/Shanghai。

## 故障证据

任务 `9432dcfc-9beb-4c56-8ce5-400109e598a0`，attempt `cc14515b-251f-4de9-a8a3-b6cd05949e2a`，Research 与 Content 已完成，内容初稿已保存；Review 于 20:48:27 以 `REVIEW_BASIS_REF_INVALID` 失败。冻结 ReviewContext 重新通过共享输入校验。

该错误证明审核输出 `basisRefs` 至少有一个值不在校验集合中。原失败输出及具体错误值没有保留，无法据此确定模型究竟引用了什么。旧提示词只要求引用输入中真实存在的 ID，而校验只允许部分种类的 ID；这是本次修复的明确配置缺口，不能据此反推原错误的具体引用值。

## 修复行为

- 提取 `buildReviewAllowedReferences`，沿用原有引用边界，由运行时提示和共享结果校验器共同使用；不放宽校验、不删改或映射模型返回的引用。
- Review Prompt 升为 `review-d10-v4`，运行时附加完整宿主清单。明确三种引用字段只能逐字选取清单中的值，禁止把证据、材料、研究结果、执行标识、Skill 名称或版本、URL 和字段路径当作引用。平台与写作规范依据可在说明中表达，并引用相关内容、页面或输入规则。
- 结果拒绝时收集精确字段位置、错误值和集合大小；错误值最多 256 字符，每次最多 20 条，同时保留错误总数。纠正提示传回具体问题，保留原有三次输出尝试上限、工具限制、执行权检查及单次提交规则。
- 错误诊断使用 `semantic_validation_failed` 和 `reviewReferenceFailure`；拒绝历史经 `sdkTrace.outputRejections` 保留，并通过现有私有 HTTP 协议存入步骤 metadata。诊断不保存审核正文、原始异常或 stderr。

## 验证

- Shared 全部 54 项、Agent 全部 236 项测试通过。覆盖合法清单、真实存在但不允许的引用、三个引用字段、诊断数量与长度边界、纠正后单次提交、纠正耗尽及单会话限制。
- 使用固定版本原生 Claude Agent SDK 和本机模拟模型接口，验证首次返回 `douyin-policy` 非法引用，收到包含 `basisRefs.0` 与错误码的提示后，在同一子 Agent 会话纠正成功。
- 真实本机 HTTP 与随机独立 PostgreSQL 数据库的全部 30 项集成测试通过；新增测试确认纠正后进入待批准，及纠正耗尽后精确引用诊断穿过私有协议持久化，原失败审核正文不被采用。
- Agent、Backend、Shared 类型检查，Agent 构建、接口契约一致性及变更文件 ESLint/Prettier 检查通过。

原失败任务未重新执行；本次没有调用付费模型或变更业务历史。真实 HTTP 与随机独立 PostgreSQL 测试库用于验证纠正成功和具体失败诊断的持久化。
