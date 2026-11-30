# Supervisor 具体错误引用诊断

2026-11-10，Asia/Shanghai。用户要求记录具体原因，并明确授权同一任务追加最多 0.20 元，累计上限 1.60 元、200000 Token，SDK 单会话上限保持 0.10 美元，仅一次真实排查，不自动重试。

## 真实结果

任务 `628ae625-87bf-4083-8d5f-a0a551e808aa`，第五次 attempt `ed5dcc5d-7c69-4595-b182-e7be2b9195df`。本次新增一个 Supervisor 会话：第一次 StructuredOutput 被拒绝，纠正后的第二次通过。SDK 最终 subtype 为 `success`，结果包含 `structured_output`，经宿主和后端校验持久化，任务进入 `awaiting_selection`。没有 Research 授权、分派或报告。

本次首次拒绝码为 `SUPERVISOR_REFERENCE_INVALID`，阶段 `semantic`；允许引用集合有 22 项，9 个位置的值不在集合中，共 7 个不同值，均完整保存、未截断：

| 精确字段位置               | 被拒绝的真实引用值                  |
| -------------------------- | ----------------------------------- |
| `basisRefs.0`              | `hotList.id`                        |
| `basisRefs.1`              | `hotList.items`                     |
| `basisRefs.2`              | `selectedProject`                   |
| `basisRefs.5`              | `researchContext.authorizationUsed` |
| `basisRefs.6`              | `runtimePolicy.stage`               |
| `warnings.0.relatedRefs.0` | `selectedProject`                   |
| `warnings.0.relatedRefs.1` | `researchContext.authorizationUsed` |
| `warnings.1.relatedRefs.0` | `hotList.rankingDescription`        |
| `warnings.1.relatedRefs.1` | `hotList.fetchedAt`                 |

每条机器原因均为 `not_in_allowed_context_reference_set`。这些是模型输出的字段路径／名称，不能把“未获允许”直接说成“字段在上下文不存在”。引用校验接受实际上下文 ID 及少量固定字段路径；当前提示词对“存在的字段路径”的描述比校验白名单宽泛，引用约定不够明确，是需要改进的配置边界。

纠正后的 `basisRefs` 使用实际榜单 ID `985e8e9b-7602-43bb-97a9-2135c7d696dd`、`task.originalRequest` 和 `accountContext.defaultTone`；警告也引用实际榜单 ID。上述引用均通过校验。本次证据不能反推之前未保存引用值的调用必然也是相同的字符串。

## 诊断实现与验证

共享决定校验器在拒绝时收集每个错误引用的精确数组位置、值、截断标志和不匹配原因，记录错误总数及允许集合大小。最多记录 20 条、每值最多 256 字符；整体原文、提示词、工具参数和其他模型正文不保存。此处仅按用户明确请求保留被拒绝的引用字符串，属于对原来“仅保存路径与分类”诊断范围的限定扩展。

这些数据随 `referenceFailure` 从校验异常传到 `sdkTrace.outputRejections`，再经严格私有 HTTP 协议持久化于步骤 metadata；后续失败不丢失早期记录。单元测试、真实 SDK＋本地模拟 API，以及隔离 PostgreSQL／HTTP 集成验证均通过，包括数量／长度限制、精确定位、原引用值跨服务落库与不保存其他正文。全工作区 202 项测试及 14 项集成测试通过，类型、构建、变更文件 lint／格式和契约一致性通过。

## 费用和现场

模型汇总用量：输入 13739 Token、输出 1349 Token，按本轮配置结算估算 38270 微元（0.038270 元）。此前未知消耗预占继续保留，任务累计保守计费为 1438270 微元（1.438270 元），上限 1600000 微元（1.60 元）。这不是供应商实际账单。SDK 美元估算为 0.07074，未触发 0.10 上限。

一次用户授权对应本次一个 SDK 会话，内部一次输出纠正，未另开会话重试。模型会话账本累计 5 条。任务预算不可变触发器已恢复启用；历史调用及预算记录均保留。

原始诊断现场（私密忽略目录）：`artifacts/verification/research-live-2026-11-10/concrete-reference-live-outcome.json`。

任务页面：`http://127.0.0.1:5173/tasks/628ae625-87bf-4083-8d5f-a0a551e808aa`。
