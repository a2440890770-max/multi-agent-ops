# 接口逐项参考（生成文件）

由 shared 契约生成；运行 `npm run contract:generate` 更新。通用权限、错误、超时与审计规则见 [接口契约说明](api-contract.md)。已实现 Session、任务保存/查询、模拟执行和真实 Supervisor 热榜/澄清/等待选题。D9 三个研究命令已实现共享契约与原子事务；Research 执行链、报告查询与最小页面已接线并离线验证；未显式启用时返回 503，无业务写入。真实付费联调待确认。202 只表示接受排队，不代表研究完成。其他未实现业务返回 501。

| 操作 ID                             | 方法与路径                                                         | 用途                                                                            |
| ----------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| getBrowserPublication               | GET /api/v1/tasks/:taskId/browser-publication                      | [读取图文发布准备和进度](#getbrowserpublication)                                |
| uploadPublicationAsset              | POST /api/v1/tasks/:taskId/publication-assets                      | [上传原始成品图片（multipart：metadata JSON 与 file）](#uploadpublicationasset) |
| orderPublicationAssets              | PUT /api/v1/tasks/:taskId/publication-assets/order                 | [排序或移除成品图片](#orderpublicationassets)                                   |
| confirmPublicationPreview           | POST /api/v1/tasks/:taskId/publication-preview-confirmations       | [确认并冻结完整发布预览](#confirmpublicationpreview)                            |
| createBrowserPublication            | POST /api/v1/tasks/:taskId/browser-publications                    | [显式授权并排队浏览器发布](#createbrowserpublication)                           |
| commandBrowserPublication           | POST /api/v1/tasks/:taskId/browser-publication/commands            | [继续、核实、取消或显式重试原发送](#commandbrowserpublication)                  |
| login                               | POST /api/v1/auth/login                                            | [成员登录](#login)                                                              |
| logout                              | POST /api/v1/auth/logout                                           | [退出并撤销当前会话](#logout)                                                   |
| getMe                               | GET /api/v1/auth/me                                                | [当前成员与权限](#getme)                                                        |
| listMembers                         | GET /api/v1/members                                                | [查询团队成员](#listmembers)                                                    |
| updateMember                        | PATCH /api/v1/members/:memberId                                    | [修改成员角色或状态](#updatemember)                                             |
| getAccount                          | GET /api/v1/accounts/:accountId                                    | [账号及授权摘要](#getaccount)                                                   |
| authorizeAccount                    | POST /api/v1/accounts/:accountId/authorization-sessions            | [创建官方账号授权会话](#authorizeaccount)                                       |
| getBrowserSession                   | GET /api/v1/accounts/:accountId/browser-session                    | [读取本机发布浏览器状态](#getbrowsersession)                                    |
| openBrowserSession                  | POST /api/v1/accounts/:accountId/browser-session/open              | [打开专用发布浏览器](#openbrowsersession)                                       |
| closeBrowserSession                 | POST /api/v1/accounts/:accountId/browser-session/close             | [关闭专用发布浏览器](#closebrowsersession)                                      |
| checkBrowserSession                 | POST /api/v1/accounts/:accountId/browser-session/check             | [检查当前浏览器登录状态](#checkbrowsersession)                                  |
| getAccountRegistration              | GET /api/v1/account-registration                                   | [读取团队目标抖音账号登记](#getaccountregistration)                             |
| registerAccount                     | PUT /api/v1/account-registration                                   | [登记抖音账号与人工操作资格](#registeraccount)                                  |
| getManualPublicationEntry           | GET /api/v1/tasks/:taskId/manual-publication-entry                 | [核对人工发布入口的目标账号与已批准版本](#getmanualpublicationentry)            |
| createTask                          | POST /api/v1/tasks                                                 | [创建草稿任务，不自动执行](#createtask)                                         |
| listTasks                           | GET /api/v1/tasks                                                  | [分页查询任务及四维状态](#listtasks)                                            |
| getTask                             | GET /api/v1/tasks/:taskId                                          | [任务详情、锁与操作资格](#gettask)                                              |
| taskHistory                         | GET /api/v1/tasks/:taskId/history                                  | [执行步骤、尝试与审计](#taskhistory)                                            |
| clarifyTask                         | POST /api/v1/tasks/:taskId/clarifications                          | [答复当前尝试的澄清问题](#clarifytask)                                          |
| startTask                           | POST /api/v1/tasks/:taskId/attempts                                | [首次启动完整执行](#starttask)                                                  |
| stopAttempt                         | POST /api/v1/tasks/:taskId/attempts/:attemptId/stop                | [停止本次执行以便编辑](#stopattempt)                                            |
| retryTask                           | POST /api/v1/tasks/:taskId/attempt-retries                         | [从失败阶段继续或重新执行](#retrytask)                                          |
| selectProjectAndAuthorizeResearch   | POST /api/v1/tasks/:taskId/project-selection                       | [选定项目并授权初次研究](#selectprojectandauthorizeresearch)                    |
| listResearchResults                 | GET /api/v1/tasks/:taskId/research-results                         | [查看正文资料版本历史](#listresearchresults)                                    |
| getResearchResult                   | GET /api/v1/tasks/:taskId/research-results/:resultId               | [读取完整正文资料及证据](#getresearchresult)                                    |
| getResearchSubmission               | GET /api/v1/tasks/:taskId/research-submissions/:submissionId       | [查看已提交资料与补查授权范围](#getresearchsubmission)                          |
| retryResearchAndAuthorize           | POST /api/v1/tasks/:taskId/research-attempt-retries                | [新建尝试并重新授权研究](#retryresearchandauthorize)                            |
| submitMaterialsAndAuthorizeResearch | POST /api/v1/tasks/:taskId/research-supplements                    | [提交可选资料并授权补查](#submitmaterialsandauthorizeresearch)                  |
| acceptResearchGapsAndContinue       | POST /api/v1/tasks/:taskId/research-gap-acceptances                | [接受剩余研究缺口并继续正文交接](#acceptresearchgapsandcontinue)                |
| terminateTask                       | POST /api/v1/tasks/:taskId/terminate                               | [终止任务并阻止后续发布](#terminatetask)                                        |
| copyTask                            | POST /api/v1/tasks/:taskId/copies                                  | [复制为新任务](#copytask)                                                       |
| listContent                         | GET /api/v1/tasks/:taskId/content-versions                         | [内容版本历史](#listcontent)                                                    |
| getContent                          | GET /api/v1/tasks/:taskId/content-versions/:versionId              | [读取某个不可变版本](#getcontent)                                               |
| compareContent                      | GET /api/v1/tasks/:taskId/content-comparison                       | [比较两个已保存版本](#comparecontent)                                           |
| saveContent                         | POST /api/v1/tasks/:taskId/content-versions                        | [保存新内容版本，不自动审核](#savecontent)                                      |
| submitReview                        | POST /api/v1/tasks/:taskId/reviews                                 | [手动提交当前版本审核](#submitreview)                                           |
| listReviews                         | GET /api/v1/tasks/:taskId/reviews                                  | [审核周期历史](#listreviews)                                                    |
| getReview                           | GET /api/v1/tasks/:taskId/reviews/:reviewId                        | [审核结果、阻断与评分来源](#getreview)                                          |
| stopReview                          | POST /api/v1/tasks/:taskId/reviews/:reviewId/stop                  | [取消人工审核](#stopreview)                                                     |
| decideReview                        | POST /api/v1/tasks/:taskId/reviews/:reviewId/decisions             | [人工裁决主观分歧](#decidereview)                                               |
| listDecisions                       | GET /api/v1/tasks/:taskId/reviews/:reviewId/decisions              | [读取人工裁决历史](#listdecisions)                                              |
| approveContent                      | POST /api/v1/tasks/:taskId/approvals                               | [批准指定版本，等待用户点击发布](#approvecontent)                               |
| publishContent                      | POST /api/v1/tasks/:taskId/publications                            | [点击发布或创建人工交接](#publishcontent)                                       |
| listPublications                    | GET /api/v1/tasks/:taskId/publications                             | [发布操作历史](#listpublications)                                               |
| getPublication                      | GET /api/v1/tasks/:taskId/publications/:operationId                | [读取稳定发布操作、发送及核实证据](#getpublication)                             |
| backfillPublication                 | POST /api/v1/tasks/:taskId/publications/:operationId/backfills     | [人工交接回填或明确未发送](#backfillpublication)                                |
| verifyPublication                   | POST /api/v1/tasks/:taskId/publications/:operationId/verifications | [追加人工核实，不发送文案](#verifypublication)                                  |
| retryPublication                    | POST /api/v1/tasks/:taskId/publications/:operationId/retries       | [明确失败后的人工重试](#retrypublication)                                       |
| getPreferenceSuggestions            | GET /api/v1/tasks/:taskId/preference-suggestions                   | [读取自动整理的账号偏好建议及来源原文](#getpreferencesuggestions)               |
| checkMemoryIndexes                  | POST /api/v1/memories/index-checks                                 | [手动核对并恢复账号记忆索引](#checkmemoryindexes)                               |
| createMemoryPreference              | POST /api/v1/memories/preferences                                  | [显式保存账号偏好](#creatememorypreference)                                     |
| saveMemoryCandidate                 | POST /api/v1/tasks/:taskId/memory-candidates                       | [显式保存候选经验](#savememorycandidate)                                        |
| searchMemories                      | POST /api/v1/memories/search                                       | [人工语义搜索有效已确认经验](#searchmemories)                                   |
| listMemoryVersions                  | GET /api/v1/memories/:memoryId/versions                            | [查询记忆版本和确认历史](#listmemoryversions)                                   |
| getTaskWorkingMemory                | GET /api/v1/tasks/:taskId/working-memory                           | [读取当前任务有效工作记忆](#gettaskworkingmemory)                               |
| getTaskMemoryContext                | GET /api/v1/tasks/:taskId/memory-context                           | [查询执行轮次提供过的记忆及待重跑记录](#gettaskmemorycontext)                   |
| listMemories                        | GET /api/v1/memories                                               | [人工管理列表与文字查找](#listmemories)                                         |
| getMemory                           | GET /api/v1/memories/:memoryId                                     | [记忆详情与来源](#getmemory)                                                    |
| setMemoryAvailability               | POST /api/v1/memories/:memoryId/availability                       | [明确禁用或启用记忆](#setmemoryavailability)                                    |
| deleteMemory                        | DELETE /api/v1/memories/:memoryId                                  | [删除记忆并立即停止召回](#deletememory)                                         |
| confirmMemory                       | POST /api/v1/memories/:memoryId/confirmations                      | [人工确认候选，创建独立已确认经验](#confirmmemory)                              |
| listMemorySync                      | GET /api/v1/memories/:memoryId/sync-jobs                           | [受管同步/清理状态与失败范围](#listmemorysync)                                  |
| retryMemorySync                     | POST /api/v1/memories/:memoryId/sync-jobs/:jobId/retry             | [重试失败的同步/清理](#retrymemorysync)                                         |
| createReflection                    | POST /api/v1/tasks/:taskId/reflections                             | [手动触发复盘](#createreflection)                                               |
| listReflections                     | GET /api/v1/tasks/:taskId/reflections                              | [复盘历史](#listreflections)                                                    |
| getReflection                       | GET /api/v1/tasks/:taskId/reflections/:reflectionId                | [证据、观察、假设与不确定性](#getreflection)                                    |
| retryReflection                     | POST /api/v1/tasks/:taskId/reflections/:reflectionId/retries       | [再次复盘，新建关联记录](#retryreflection)                                      |
| saveCandidate                       | POST /api/v1/tasks/:taskId/reflections/:reflectionId/candidates    | [把复盘建议保存为候选经验](#savecandidate)                                      |
| getConfig                           | GET /api/v1/config                                                 | [读取无密钥配置及版本](#getconfig)                                              |
| updateConfig                        | PUT /api/v1/config                                                 | [保存完整配置新版本](#updateconfig)                                             |
| listExperiments                     | GET /api/v1/experiments                                            | [离线实验摘要](#listexperiments)                                                |
| runExperiment                       | POST /api/v1/experiments                                           | [运行已配置离线实验](#runexperiment)                                            |
| getExperiment                       | GET /api/v1/experiments/:experimentId                              | [实验摘要及 Langfuse 链接](#getexperiment)                                      |

## getBrowserPublication

`GET /api/v1/tasks/:taskId/browser-publication` — 读取图文发布准备和进度。

权限：admin / operator。

前置条件与业务校验：同团队管理员或运营；写入要求 Origin、CSRF、幂等键及当前任务版本。发布须有效批准、有序成品图、有效预览及独立授权。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: BrowserPublication, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型               | 含义                                                |
| ----------------- | ------------------ | --------------------------------------------------- |
| taskId            | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revision          | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| contentVersionId  | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body              | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assetRevision     | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assets            | PublicationAsset[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPrepare        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canConfirmPreview | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reason            | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPublish        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmation      | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| job               | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：预览确认不发布；点击发布后后台执行；提交标记后只核实、不自动重发。。审计：browser_publication.command。验收：AC-14、AC-21、AC-22（关联设计，不表示已验收）。

## uploadPublicationAsset

`POST /api/v1/tasks/:taskId/publication-assets` — 上传原始成品图片（multipart：metadata JSON 与 file）。

权限：admin / operator。

前置条件与业务校验：同团队管理员或运营；写入要求 Origin、CSRF、幂等键及当前任务版本。发布须有效批准、有序成品图、有效预览及独立授权。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

无请求体。

成功：HTTP 202，`{ data: BrowserPublication, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型               | 含义                                                |
| ----------------- | ------------------ | --------------------------------------------------- |
| taskId            | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revision          | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| contentVersionId  | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body              | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assetRevision     | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assets            | PublicationAsset[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPrepare        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canConfirmPreview | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reason            | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPublish        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmation      | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| job               | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：预览确认不发布；点击发布后后台执行；提交标记后只核实、不自动重发。。审计：browser_publication.command。验收：AC-14、AC-21、AC-22（关联设计，不表示已验收）。

## orderPublicationAssets

`PUT /api/v1/tasks/:taskId/publication-assets/order` — 排序或移除成品图片。

权限：admin / operator。

前置条件与业务校验：同团队管理员或运营；写入要求 Origin、CSRF、幂等键及当前任务版本。发布须有效批准、有序成品图、有效预览及独立授权。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型          | 校验                  |
| ---------------- | ---- | ------------- | --------------------- |
| expectedRevision | 是   | integer       | 最大 9007199254740991 |
| contentVersionId | 是   | string / null | 见业务前置条件        |
| assetIds         | 是   | string[]      | 最多项 30             |

成功：HTTP 202，`{ data: BrowserPublication, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型               | 含义                                                |
| ----------------- | ------------------ | --------------------------------------------------- |
| taskId            | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revision          | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| contentVersionId  | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body              | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assetRevision     | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assets            | PublicationAsset[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPrepare        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canConfirmPreview | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reason            | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPublish        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmation      | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| job               | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：预览确认不发布；点击发布后后台执行；提交标记后只核实、不自动重发。。审计：browser_publication.command。验收：AC-14、AC-21、AC-22（关联设计，不表示已验收）。

## confirmPublicationPreview

`POST /api/v1/tasks/:taskId/publication-preview-confirmations` — 确认并冻结完整发布预览。

权限：admin / operator。

前置条件与业务校验：同团队管理员或运营；写入要求 Origin、CSRF、幂等键及当前任务版本。发布须有效批准、有序成品图、有效预览及独立授权。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型    | 校验                                                                                                                                                                                     |
| ---------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expectedRevision | 是   | integer | 最大 9007199254740991                                                                                                                                                                    |
| contentVersionId | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| assetRevision    | 是   | integer | 最大 9007199254740991                                                                                                                                                                    |
| sessionId        | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |

成功：HTTP 202，`{ data: BrowserPublication, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型               | 含义                                                |
| ----------------- | ------------------ | --------------------------------------------------- |
| taskId            | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revision          | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| contentVersionId  | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body              | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assetRevision     | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assets            | PublicationAsset[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPrepare        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canConfirmPreview | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reason            | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPublish        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmation      | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| job               | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：预览确认不发布；点击发布后后台执行；提交标记后只核实、不自动重发。。审计：browser_publication.command。验收：AC-14、AC-21、AC-22（关联设计，不表示已验收）。

## createBrowserPublication

`POST /api/v1/tasks/:taskId/browser-publications` — 显式授权并排队浏览器发布。

权限：admin / operator。

前置条件与业务校验：同团队管理员或运营；写入要求 Origin、CSRF、幂等键及当前任务版本。发布须有效批准、有序成品图、有效预览及独立授权。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型    | 校验                                                                                                                                                                                     |
| ---------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expectedRevision | 是   | integer | 最大 9007199254740991                                                                                                                                                                    |
| confirmationId   | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| payloadHash      | 是   | string  | 匹配 ^[a-f0-9]{64}$                                                                                                                                                                      |
| authorizePublish | 是   | true    | 见业务前置条件                                                                                                                                                                           |

成功：HTTP 202，`{ data: BrowserPublication, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型               | 含义                                                |
| ----------------- | ------------------ | --------------------------------------------------- |
| taskId            | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revision          | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| contentVersionId  | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body              | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assetRevision     | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assets            | PublicationAsset[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPrepare        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canConfirmPreview | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reason            | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPublish        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmation      | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| job               | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：预览确认不发布；点击发布后后台执行；提交标记后只核实、不自动重发。。审计：browser_publication.command。验收：AC-14、AC-21、AC-22（关联设计，不表示已验收）。

## commandBrowserPublication

`POST /api/v1/tasks/:taskId/browser-publication/commands` — 继续、核实、取消或显式重试原发送。

权限：admin / operator。

前置条件与业务校验：同团队管理员或运营；写入要求 Origin、CSRF、幂等键及当前任务版本。发布须有效批准、有序成品图、有效预览及独立授权。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型                                                                                    | 校验                                                                                                                                                                                     |
| ---------------- | ---- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expectedRevision | 是   | integer                                                                                 | 最大 9007199254740991                                                                                                                                                                    |
| dispatchId       | 是   | string                                                                                  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| action           | 是   | "resume" / "check" / "cancel" / "retry" / "confirm_published" / "confirm_not_published" | 见业务前置条件                                                                                                                                                                           |
| reason           | 是   | string                                                                                  | 最短 1；最长 1000                                                                                                                                                                        |
| manualConfirmed  | 是   | boolean                                                                                 | 见业务前置条件                                                                                                                                                                           |
| url              | 是   | string / null                                                                           | 见业务前置条件                                                                                                                                                                           |

成功：HTTP 202，`{ data: BrowserPublication, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型               | 含义                                                |
| ----------------- | ------------------ | --------------------------------------------------- |
| taskId            | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revision          | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| contentVersionId  | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body              | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assetRevision     | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| assets            | PublicationAsset[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPrepare        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canConfirmPreview | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reason            | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| canPublish        | boolean            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmation      | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| job               | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：预览确认不发布；点击发布后后台执行；提交标记后只核实、不自动重发。。审计：browser_publication.command。验收：AC-14、AC-21、AC-22（关联设计，不表示已验收）。

## login

`POST /api/v1/auth/login` — 成员登录。

权限：无需已登录会话。

前置条件与业务校验：内部成员口令登录；成员 active；统一凭据错误，账号/IP 持久限流；可信 Origin；成功设置 HttpOnly 会话 Cookie，绝对有效 8 小时。

请求头：Idempotency-Key 必填，16—128 字符；登录校验 Origin。

JSON 请求体（未列字段拒绝）：

| 字段     | 必填 | 类型   | 校验             |
| -------- | ---- | ------ | ---------------- |
| login    | 是   | string | 最短 1；最长 254 |
| password | 是   | string | 最短 8；最长 256 |

成功：HTTP 200，`{ data: Session, meta: { requestId, replayed } }`。data 字段：

| 字段        | 类型                                                                                                          | 含义                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| member      | Member                                                                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| permissions | "tasks:write" / "approval:write" / "publish:write" / "memory:write" / "evaluation:write" / "settings:write"[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| csrfToken   | string                                                                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| expiresAt   | string                                                                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；凭据仍有效时同键同请求复用原会话，权限反映当前成员角色；同键不同请求 409；已退出、过期或撤销的会话不复活。重放材料仅加密持久化。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：auth.login（不含口令）。验收：AC-08（关联设计，不表示已验收）。

## logout

`POST /api/v1/auth/logout` — 退出并撤销当前会话。

权限：admin / operator。

前置条件与业务校验：允许会话已过期；校验同源，已有会话须 CSRF。

请求头：Idempotency-Key 可选；X-CSRF-Token 必填（已过期退出会话例外）。

无请求体。

成功：HTTP 200，`{ data: Logout, meta: { requestId, replayed } }`。data 字段：

| 字段      | 类型 | 含义                                                |
| --------- | ---- | --------------------------------------------------- |
| signedOut | true | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：重复退出返回 signedOut=true；清除 Cookie。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：auth.logout。验收：AC-08（关联设计，不表示已验收）。

## getMe

`GET /api/v1/auth/me` — 当前成员与权限。

权限：admin / operator。

前置条件与业务校验：有效会话；禁用成员的会话立即失效。

成功：HTTP 200，`{ data: Session, meta: { requestId, replayed } }`。data 字段：

| 字段        | 类型                                                                                                          | 含义                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| member      | Member                                                                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| permissions | "tasks:write" / "approval:write" / "publish:write" / "memory:write" / "evaluation:write" / "settings:write"[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| csrfToken   | string                                                                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| expiresAt   | string                                                                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：安全访问日志。验收：AC-08（关联设计，不表示已验收）。

## listMembers

`GET /api/v1/members` — 查询团队成员。

权限：admin。

前置条件与业务校验：仅管理员；不返回凭据。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: Members, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型          | 含义                            |
| ---------- | ------------- | ------------------------------- |
| items      | Member[]      | 当前分页结果                    |
| nextCursor | null / string | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：安全访问日志。验收：AC-08（关联设计，不表示已验收）。

## updateMember

`PATCH /api/v1/members/:memberId` — 修改成员角色或状态。

权限：admin。

前置条件与业务校验：比较成员版本；不能禁用或降级最后一名 active 管理员；禁用立即撤销会话。

路径字段：`memberId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段            | 必填 | 类型                  | 校验                          |
| --------------- | ---- | --------------------- | ----------------------------- |
| expectedVersion | 是   | integer               | 最小 1；最大 9007199254740991 |
| role            | 是   | "admin" / "operator"  | 见业务前置条件                |
| status          | 是   | "active" / "disabled" | 见业务前置条件                |

成功：HTTP 200，`{ data: Member, meta: { requestId, replayed } }`。data 字段：

| 字段        | 类型                  | 含义                                                |
| ----------- | --------------------- | --------------------------------------------------- |
| id          | string                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| teamId      | string                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| displayName | string                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| role        | "admin" / "operator"  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status      | "active" / "disabled" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| version     | number                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：member.updated。验收：AC-08（关联设计，不表示已验收）。

## getAccount

`GET /api/v1/accounts/:accountId` — 账号及授权摘要。

权限：admin / operator。

前置条件与业务校验：同团队固定账号；不返回令牌。

路径字段：`accountId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: Account, meta: { requestId, replayed } }`。data 字段：

| 字段                     | 类型                                 | 含义                                                |
| ------------------------ | ------------------------------------ | --------------------------------------------------- |
| id                       | string                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| displayName              | string                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| platform                 | "douyin" / "legacy_weibo" / "weibo"  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| authorizationStatus      | "unconfigured" / "valid" / "expired" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| officialPublishAvailable | boolean                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| platformAccountId        | null / string                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| manualPublishEnabled     | boolean                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registrationVersion      | number                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：安全访问日志。验收：AC-08、AC-14（关联设计，不表示已验收）。

## authorizeAccount

`POST /api/v1/accounts/:accountId/authorization-sessions` — 创建官方账号授权会话。

权限：admin。

前置条件与业务校验：仅管理员；官方授权 URL 白名单、短期 state、防 CSRF；不接收或返回明文密钥。授权回调实现留到集成阶段。

路径字段：`accountId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

无请求体。

成功：HTTP 202，`{ data: AuthorizationSession, meta: { requestId, replayed } }`。data 字段：

| 字段             | 类型   | 含义                                                |
| ---------------- | ------ | --------------------------------------------------- |
| authorizationUrl | string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| state            | string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| expiresAt        | string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：account.authorization_requested。验收：AC-08、AC-14（关联设计，不表示已验收）。

## getBrowserSession

`GET /api/v1/accounts/:accountId/browser-session` — 读取本机发布浏览器状态。

权限：admin / operator。

前置条件与业务校验：同团队已登记抖音账号；管理员及运营可操作既有账号会话，不能变更登记。写入校验账号登记版本、会话ID、Origin/CSRF及动作幂等。打开/关闭不允许与未决发布并行；检查只读页面，仅确认是否登录，不提取或比较账号ID，无法可靠判断时保持待确认。运行状态不代表发布授权。

路径字段：`accountId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: BrowserSession, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                                 | 含义                                                |
| ------------------- | -------------------------------------------------------------------- | --------------------------------------------------- |
| accountId           | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registrationVersion | number                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sessionId           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| browserState        | "failed" / "closed" / "opening" / "open" / "closing" / "unavailable" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| verificationMode    | "login_only"                                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| loginStatus         | "unavailable" / "unverified" / "awaiting_login" / "logged_in"        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| observedAccountId   | null                                                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| checkedAt           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| bindingMatches      | boolean                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| message             | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error               | null / object                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读当前进程状态；重启后不沿用历史核验结论。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-08、AC-14（关联设计，不表示已验收）。

## openBrowserSession

`POST /api/v1/accounts/:accountId/browser-session/open` — 打开专用发布浏览器。

权限：admin / operator。

前置条件与业务校验：同团队已登记抖音账号；管理员及运营可操作既有账号会话，不能变更登记。写入校验账号登记版本、会话ID、Origin/CSRF及动作幂等。打开/关闭不允许与未决发布并行；检查只读页面，仅确认是否登录，不提取或比较账号ID，无法可靠判断时保持待确认。运行状态不代表发布授权。

路径字段：`accountId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                        | 必填 | 类型          | 校验                                   |
| --------------------------- | ---- | ------------- | -------------------------------------- |
| expectedRegistrationVersion | 是   | integer       | 最小 1；最大 9007199254740991          |
| expectedSessionId           | 是   | string / null | 最短 36；最长 36；匹配 ^[a-f0-9-]{36}$ |

成功：HTTP 202，`{ data: BrowserSession, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                                 | 含义                                                |
| ------------------- | -------------------------------------------------------------------- | --------------------------------------------------- |
| accountId           | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registrationVersion | number                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sessionId           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| browserState        | "failed" / "closed" / "opening" / "open" / "closing" / "unavailable" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| verificationMode    | "login_only"                                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| loginStatus         | "unavailable" / "unverified" / "awaiting_login" / "logged_in"        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| observedAccountId   | null                                                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| checkedAt           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| bindingMatches      | boolean                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| message             | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error               | null / object                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：同键同请求不再次执行，重放已保存响应；动作处理中返回接受时状态；随后GET读取当前状态。同键不同请求409。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：browser_session.openBrowserSession。验收：AC-08、AC-14（关联设计，不表示已验收）。

## closeBrowserSession

`POST /api/v1/accounts/:accountId/browser-session/close` — 关闭专用发布浏览器。

权限：admin / operator。

前置条件与业务校验：同团队已登记抖音账号；管理员及运营可操作既有账号会话，不能变更登记。写入校验账号登记版本、会话ID、Origin/CSRF及动作幂等。打开/关闭不允许与未决发布并行；检查只读页面，仅确认是否登录，不提取或比较账号ID，无法可靠判断时保持待确认。运行状态不代表发布授权。

路径字段：`accountId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                        | 必填 | 类型          | 校验                                   |
| --------------------------- | ---- | ------------- | -------------------------------------- |
| expectedRegistrationVersion | 是   | integer       | 最小 1；最大 9007199254740991          |
| expectedSessionId           | 是   | string / null | 最短 36；最长 36；匹配 ^[a-f0-9-]{36}$ |

成功：HTTP 202，`{ data: BrowserSession, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                                 | 含义                                                |
| ------------------- | -------------------------------------------------------------------- | --------------------------------------------------- |
| accountId           | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registrationVersion | number                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sessionId           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| browserState        | "failed" / "closed" / "opening" / "open" / "closing" / "unavailable" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| verificationMode    | "login_only"                                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| loginStatus         | "unavailable" / "unverified" / "awaiting_login" / "logged_in"        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| observedAccountId   | null                                                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| checkedAt           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| bindingMatches      | boolean                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| message             | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error               | null / object                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：同键同请求不再次执行，重放已保存响应；动作处理中返回接受时状态；随后GET读取当前状态。同键不同请求409。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：browser_session.closeBrowserSession。验收：AC-08、AC-14（关联设计，不表示已验收）。

## checkBrowserSession

`POST /api/v1/accounts/:accountId/browser-session/check` — 检查当前浏览器登录状态。

权限：admin / operator。

前置条件与业务校验：同团队已登记抖音账号；管理员及运营可操作既有账号会话，不能变更登记。写入校验账号登记版本、会话ID、Origin/CSRF及动作幂等。打开/关闭不允许与未决发布并行；检查只读页面，仅确认是否登录，不提取或比较账号ID，无法可靠判断时保持待确认。运行状态不代表发布授权。

路径字段：`accountId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                        | 必填 | 类型          | 校验                                   |
| --------------------------- | ---- | ------------- | -------------------------------------- |
| expectedRegistrationVersion | 是   | integer       | 最小 1；最大 9007199254740991          |
| expectedSessionId           | 是   | string / null | 最短 36；最长 36；匹配 ^[a-f0-9-]{36}$ |

成功：HTTP 202，`{ data: BrowserSession, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                                 | 含义                                                |
| ------------------- | -------------------------------------------------------------------- | --------------------------------------------------- |
| accountId           | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registrationVersion | number                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sessionId           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| browserState        | "failed" / "closed" / "opening" / "open" / "closing" / "unavailable" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| verificationMode    | "login_only"                                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| loginStatus         | "unavailable" / "unverified" / "awaiting_login" / "logged_in"        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| observedAccountId   | null                                                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| checkedAt           | null / string                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| bindingMatches      | boolean                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| message             | string                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error               | null / object                                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：同键同请求不再次执行，重放已保存响应；动作处理中返回接受时状态；随后GET读取当前状态。同键不同请求409。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：browser_session.checkBrowserSession。验收：AC-08、AC-14（关联设计，不表示已验收）。

## getAccountRegistration

`GET /api/v1/account-registration` — 读取团队目标抖音账号登记。

权限：admin / operator。

前置条件与业务校验：同团队；无账号时 account=null；仅返回公开账号标识及人工操作资格，不返回凭据。

成功：HTTP 200，`{ data: AccountRegistration, meta: { requestId, replayed } }`。data 字段：

| 字段         | 类型          | 含义                                                |
| ------------ | ------------- | --------------------------------------------------- |
| account      | null / object | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registeredBy | null / string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registeredAt | null / string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-08（关联设计，不表示已验收）。

## registerAccount

`PUT /api/v1/account-registration` — 登记抖音账号与人工操作资格。

权限：admin。

前置条件与业务校验：仅管理员；expectedVersion 比较登记版本（未登记为0）；启用须显式确认人工操作资格；不改变官方授权。真实UID变更或首次登记使相关旧批准失效并递增任务revision；幂等重放不重复更新。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                         | 必填 | 类型    | 校验                          |
| ---------------------------- | ---- | ------- | ----------------------------- |
| expectedVersion              | 是   | integer | 最小 0；最大 9007199254740991 |
| displayName                  | 是   | string  | 最短 1；最长 100              |
| platformAccountId            | 是   | string  | 匹配 ^[A-Za-z0-9_-]{1,128}$   |
| manualPublishEnabled         | 是   | boolean | 见业务前置条件                |
| manualAuthorizationConfirmed | 是   | boolean | 见业务前置条件                |
| reason                       | 是   | string  | 最短 1；最长 2000             |

成功：HTTP 200，`{ data: AccountRegistration, meta: { requestId, replayed } }`。data 字段：

| 字段         | 类型          | 含义                                                |
| ------------ | ------------- | --------------------------------------------------- |
| account      | null / object | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registeredBy | null / string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| registeredAt | null / string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：account.registered。验收：AC-05、AC-08（关联设计，不表示已验收）。

## getManualPublicationEntry

`GET /api/v1/tasks/:taskId/manual-publication-entry` — 核对人工发布入口的目标账号与已批准版本。

权限：admin / operator。

前置条件与业务校验：同团队；账号已登记且人工资格启用；当前版本、摘要、有效批准、审核和当前配置匹配；基础检查通过；任务开放且无工作/发布锁；只读预览，不创建交接、不冻结、不发送。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: ManualPublicationEntry, meta: { requestId, replayed } }`。data 字段：

| 字段     | 类型           | 含义                                                |
| -------- | -------------- | --------------------------------------------------- |
| account  | Account        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| content  | ContentVersion | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval | Approval       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revision | number         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-05、AC-08（关联设计，不表示已验收）。

## createTask

`POST /api/v1/tasks` — 创建草稿任务，不自动执行。

权限：admin / operator。

前置条件与业务校验：团队已配置唯一账号时由服务端绑定；未配置时允许先保存草稿，accountId 和 account 为 null，后续绑定；标题和原始要求不能仅含空白，原文保留；revision=1、lifecycle=open；所有当前引用为空，不创建执行尝试。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                    | 必填 | 类型     | 校验                        |
| ----------------------- | ---- | -------- | --------------------------- |
| title                   | 是   | string   | 最短 1；最长 120            |
| originalRequest         | 是   | string   | 最短 1；最长 10000          |
| referenceInputs         | 否   | object[] | 最少项 0；最多项 100        |
| referenceInputs[].label | 是   | string   | 最短 1；最长 200            |
| referenceInputs[].url   | 是   | string   | 最短 1；最长 2048；格式 uri |

成功：HTTP 201，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：A01。审计：task.created。验收：AC-01（关联设计，不表示已验收）。

## listTasks

`GET /api/v1/tasks` — 分页查询任务及四维状态。

权限：admin / operator。

前置条件与业务校验：同团队；筛选 AND 组合；updatedAt DESC,id DESC 稳定游标。

查询参数（未列字段拒绝）：

| 字段        | 必填 | 类型                                                                                                                                                                                                                        | 校验             |
| ----------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| cursor      | 否   | string                                                                                                                                                                                                                      | 最短 1；最长 512 |
| limit       | 否   | integer                                                                                                                                                                                                                     | 最小 1；最大 100 |
| q           | 否   | string                                                                                                                                                                                                                      | 最短 1；最长 120 |
| lifecycle   | 否   | "open" / "terminated" / "published"                                                                                                                                                                                         | 见业务前置条件   |
| execution   | 否   | "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "queued" / "running" / "manual_required" / "ready" / "failed" / "cancelled" | 见业务前置条件   |
| approval    | 否   | "not_requested" / "pending" / "approved" / "invalidated"                                                                                                                                                                    | 见业务前置条件   |
| publication | 否   | "not_published" / "awaiting_manual" / "publishing" / "verification_required" / "published" / "failed"                                                                                                                       | 见业务前置条件   |

成功：HTTP 200，`{ data: Tasks, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型          | 含义                            |
| ---------- | ------------- | ------------------------------- |
| items      | TaskSummary[] | 当前分页结果                    |
| nextCursor | null / string | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-01、AC-10（关联设计，不表示已验收）。

## getTask

`GET /api/v1/tasks/:taskId` — 任务详情、锁与操作资格。

权限：admin / operator。

前置条件与业务校验：同团队成员可查看；一次一致性快照读取任务和绑定账号摘要，未绑定账号正常返回 null；返回当前步骤和 errorMessage；不存在或跨团队统一 404；历史创建人缺失或账号跨团队错绑返回 409 INVALID_STATE；actions 是服务端建议，每次写入仍须重校验。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-01、AC-10（关联设计，不表示已验收）。

## taskHistory

`GET /api/v1/tasks/:taskId/history` — 执行步骤、尝试与审计。

权限：admin / operator。

前置条件与业务校验：同团队；cursor 仅作用于 audit；每任务最多 100 次完整尝试，attempts/steps 及 clarificationAnswers 完整返回；包含模拟模式标识，不含配置快照、内部推理或凭据。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: History, meta: { requestId, replayed } }`。data 字段：

| 字段                 | 类型                  | 含义                                                |
| -------------------- | --------------------- | --------------------------------------------------- |
| attempts             | ExecutionAttempt[]    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| calls                | ExecutionCall[]       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| budget               | null / object         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| steps                | AgentStep[]           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| clarificationAnswers | ClarificationAnswer[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| audit                | Page_AuditEvent_      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-03、AC-10、AC-11（关联设计，不表示已验收）。

## clarifyTask

`POST /api/v1/tasks/:taskId/clarifications` — 答复当前尝试的澄清问题。

权限：admin / operator。

前置条件与业务校验：同团队、任务 open、当前 attempt=awaiting_clarification，执行模式与当前执行器一致，无取消意图；原子比较 expectedRevision 与 attemptId；追加当前未答问题的非空答复，不覆盖历史。部分答复继续等待；全部答复后继续同一 attempt。agent 模式新增 Supervisor 步骤并重新判断答复语义，不重复抓榜；mock 模式保留非空判断。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                 | 必填 | 类型     | 校验                                    |
| -------------------- | ---- | -------- | --------------------------------------- |
| expectedRevision     | 是   | integer  | 最小 1；最大 9007199254740991           |
| attemptId            | 是   | string   | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| answers              | 是   | object[] | 最少项 1；最多项 100                    |
| answers[].questionId | 是   | string   | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| answers[].answer     | 是   | string   | 最短 1；最长 4000                       |

成功：HTTP 202，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：E02、E03。审计：task.clarified。验收：AC-02（关联设计，不表示已验收）。

## startTask

`POST /api/v1/tasks/:taskId/attempts` — 首次启动完整执行。

权限：admin / operator。

前置条件与业务校验：同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。尚无完整尝试且无遗留执行状态；按服务端配置创建 mock 或 agent 尝试。mock 的 simulationScenario 默认 success；agent 拒绝模拟情形，冻结运行配置、计价和账号上下文，创建热榜及 Supervisor 步骤；启动仅授权榜单获取及任务判断，Research 需另行选题并明确授权，启动任务本身不授权深入研究。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段               | 必填 | 类型                                    | 校验                          |
| ------------------ | ---- | --------------------------------------- | ----------------------------- |
| expectedRevision   | 是   | integer                                 | 最小 1；最大 9007199254740991 |
| simulationScenario | 否   | "success" / "failure" / "clarification" | 见业务前置条件                |

成功：HTTP 202，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：E01、A05。审计：attempt.started。验收：AC-01、AC-03、AC-05（关联设计，不表示已验收）。

## stopAttempt

`POST /api/v1/tasks/:taskId/attempts/:attemptId/stop` — 停止本次执行以便编辑。

权限：admin / operator。

前置条件与业务校验：当前尝试属于活跃状态，任务 open；事务记录取消并隔离旧 generation，拒绝迟到结果，任务仍 open。agent 模式通过心跳撤销执行权和 HTTP 断开取消远端 SDK；保留未知消耗预占额度，不自动重发。

路径字段：`taskId`、`attemptId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型    | 校验                          |
| ---------------- | ---- | ------- | ----------------------------- |
| expectedRevision | 是   | integer | 最小 1；最大 9007199254740991 |
| reason           | 是   | string  | 最短 1；最长 2000             |

成功：HTTP 202，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：E10、E11、E12。审计：attempt.stop_requested / attempt.stopped。验收：AC-07（关联设计，不表示已验收）。

## retryTask

`POST /api/v1/tasks/:taskId/attempt-retries` — 从失败阶段继续或重新执行。

权限：admin / operator。

前置条件与业务校验：restartTerminated 必须 false；previousAttemptId 匹配当前已结束尝试，无工作槽。agent 模式拒绝 simulationScenario；内容生成或审核失败时，复用已校验的资料和已保存的稿件，在原尝试追加重试步骤，保留历史及累计预算。尚未形成研究交接的已选题任务使用独立的研究授权入口。其余任务创建新尝试。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段               | 必填 | 类型                                    | 校验                                    |
| ------------------ | ---- | --------------------------------------- | --------------------------------------- |
| expectedRevision   | 是   | integer                                 | 最小 1；最大 9007199254740991           |
| previousAttemptId  | 是   | string / null                           | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| restartTerminated  | 是   | boolean                                 | 见业务前置条件                          |
| reason             | 是   | string                                  | 最短 1；最长 2000                       |
| simulationScenario | 否   | "success" / "failure" / "clarification" | 见业务前置条件                          |

成功：HTTP 202，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：E13、A05。审计：attempt.editorial_resumed / attempt.retried。验收：AC-03、AC-05、AC-07（关联设计，不表示已验收）。

## selectProjectAndAuthorizeResearch

`POST /api/v1/tasks/:taskId/project-selection` — 选定项目并授权初次研究。

权限：admin / operator。

前置条件与业务校验：当前真实 attempt 等待选题、无租约/取消/发布锁；候选属于冻结榜单；任务只能选一次。选题、未消耗 initial 授权、Supervisor 排队、revision、审计和幂等响应同事务。authorizeResearch 必须 true。Research 未显式配置或存储未就绪时拒绝执行；202 仅表示排队，实际分派时才消耗授权。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段              | 必填 | 类型    | 校验                                                                                                                                                                                     |
| ----------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expectedRevision  | 是   | integer | 最大 9007199254740991                                                                                                                                                                    |
| authorizeResearch | 是   | true    | 见业务前置条件                                                                                                                                                                           |
| sourcePlan        | 否   | object  | 见业务前置条件                                                                                                                                                                           |
| attemptId         | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| hotListSnapshotId | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| candidateId       | 是   | string  | 最短 1；最长 128；匹配 \S                                                                                                                                                                |

成功：HTTP 202，`{ data: ResearchCommand, meta: { requestId, replayed } }`。data 字段：

| 字段          | 类型          | 含义                                                |
| ------------- | ------------- | --------------------------------------------------- |
| task          | TaskDetail    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| selection     | object        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| authorization | object        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| submissionId  | null / string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：research.project_selected_and_authorized。验收：D9-TX-01、D9-TX-04、D9-TX-05（关联设计，不表示已验收）。

## listResearchResults

`GET /api/v1/tasks/:taskId/research-results` — 查看正文资料版本历史。

权限：admin / operator。

前置条件与业务校验：同团队只读；默认当前 attempt，可查询历史 attempt。按版本倒序分页；旧报告只作历史查看，不能自动成为新轮输入。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段      | 必填 | 类型    | 校验                                    |
| --------- | ---- | ------- | --------------------------------------- |
| cursor    | 否   | string  | 最短 1；最长 512                        |
| limit     | 否   | integer | 最小 1；最大 100                        |
| attemptId | 否   | string  | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |

成功：HTTP 200，`{ data: ResearchResults, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型          | 含义                            |
| ---------- | ------------- | ------------------------------- |
| items      | object[]      | 当前分页结果                    |
| nextCursor | null / string | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：D9-REPORT-HISTORY（关联设计，不表示已验收）。

## getResearchResult

`GET /api/v1/tasks/:taskId/research-results/:resultId` — 读取完整正文资料及证据。

权限：admin / operator。

前置条件与业务校验：同团队及同任务；返回校验后完整正文、来源、实际材料和本轮工具记录，不返回租约或服务凭据。

路径字段：`taskId`、`resultId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: ResearchResult, meta: { requestId, replayed } }`。data 字段：

| 字段            | 类型                    | 含义                                                |
| --------------- | ----------------------- | --------------------------------------------------- |
| schemaVersion   | "2.0"                   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status          | "completed" / "partial" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| request         | object                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| warnings        | object[]                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sources         | object[]                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| materials       | object[]                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| toolAttempts    | object[]                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| metadata        | object                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| id              | string                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| version         | number                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| parentResultId  | null / string           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution       | object                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| authorizationId | string                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| selectedProject | object                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| extraction      | object                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：D9-REPORT-EVIDENCE（关联设计，不表示已验收）。

## getResearchSubmission

`GET /api/v1/tasks/:taskId/research-submissions/:submissionId` — 查看已提交资料与补查授权范围。

权限：admin / operator。

前置条件与业务校验：同团队及同任务；读取不可变资料批次、一手确认及单轮官网范围；不产生新的访问授权。

路径字段：`taskId`、`submissionId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: ResearchSubmission, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型     | 含义                                                |
| ------------------ | -------- | --------------------------------------------------- |
| id                 | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptId          | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| authorizationId    | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| baseResultId       | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| questionIds        | string[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| gapIds             | string[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| officialSiteGrants | object[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| submittedBy        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| submittedAt        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| records            | object[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：D9-MATERIAL-HISTORY（关联设计，不表示已验收）。

## retryResearchAndAuthorize

`POST /api/v1/tasks/:taskId/research-attempt-retries` — 新建尝试并重新授权研究。

权限：admin / operator。

前置条件与业务校验：已有选题，当前真实 attempt 为 failed/cancelled，任务 open 且无发布锁。新 attempt、新 initial 授权、指针/generation、批准失效、排队、revision、审计和幂等响应同事务。沿用原选题/榜单，不抓榜、不复用旧报告或旧补交资料/官网权限；预算累计不重置。Research 未就绪返回 503，无业务写入。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段              | 必填 | 类型    | 校验                                                                                                                                                                                     |
| ----------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expectedRevision  | 是   | integer | 最大 9007199254740991                                                                                                                                                                    |
| authorizeResearch | 是   | true    | 见业务前置条件                                                                                                                                                                           |
| sourcePlan        | 否   | object  | 见业务前置条件                                                                                                                                                                           |
| previousAttemptId | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| repositoryTarget  | 否   | object  | 见业务前置条件                                                                                                                                                                           |
| reason            | 是   | string  | 最短 1；最长 2000；匹配 \S                                                                                                                                                               |

成功：HTTP 202，`{ data: ResearchCommand, meta: { requestId, replayed } }`。data 字段：

| 字段          | 类型          | 含义                                                |
| ------------- | ------------- | --------------------------------------------------- |
| task          | TaskDetail    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| selection     | object        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| authorization | object        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| submissionId  | null / string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：research.attempt_retried_and_authorized。验收：D9-TX-02、D9-TX-07、D9-TX-08（关联设计，不表示已验收）。

## submitMaterialsAndAuthorizeResearch

`POST /api/v1/tasks/:taskId/research-supplements` — 提交可选资料并授权补查。

权限：admin / operator。

前置条件与业务校验：当前真实 attempt 为 awaiting_materials/awaiting_analysis/awaiting_content，无租约/取消/其他工作/待用授权/发布锁。基版必须为当前 attempt 最新正文资料包，只选该报告关联的问题。允许零资料；分析重试保持原资料范围并复用有效分片。新资料/确认、提交批次、supplement 授权及排队同事务。官网范围仅本轮生效，一手确认由宿主绑定文本版本；不抓取链接。Research 未就绪返回 503，无业务写入。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                                       | 必填 | 类型          | 校验                                                                                                                                                                                     |
| ------------------------------------------ | ---- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expectedRevision                           | 是   | integer       | 最大 9007199254740991                                                                                                                                                                    |
| authorizeResearch                          | 是   | true          | 见业务前置条件                                                                                                                                                                           |
| sourcePlan                                 | 否   | object        | 见业务前置条件                                                                                                                                                                           |
| attemptId                                  | 是   | string        | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| baseResultId                               | 是   | string        | 最短 1；最长 128；匹配 \S                                                                                                                                                                |
| questionIds                                | 是   | string[]      | 最少项 1；最多项 100                                                                                                                                                                     |
| materials                                  | 是   | object[]      | 最多项 20                                                                                                                                                                                |
| materials[].clientRef                      | 是   | string        | 最短 1；最长 128；匹配 \S                                                                                                                                                                |
| materials[].label                          | 是   | string        | 最短 1；最长 200；匹配 \S                                                                                                                                                                |
| materials[].text                           | 是   | string / null | 见业务前置条件                                                                                                                                                                           |
| materials[].sourceUrl                      | 是   | string / null | 见业务前置条件                                                                                                                                                                           |
| materials[].confirmFirstHand               | 是   | boolean       | 见业务前置条件                                                                                                                                                                           |
| confirmExistingMaterials                   | 是   | object[]      | 最多项 20                                                                                                                                                                                |
| confirmExistingMaterials[].materialId      | 是   | string        | 最短 1；最长 128；匹配 \S                                                                                                                                                                |
| confirmExistingMaterials[].materialVersion | 是   | integer       | 最大 9007199254740991                                                                                                                                                                    |
| confirmExistingMaterials[].contentSha256   | 是   | string        | 匹配 ^[a-f0-9]{64}$                                                                                                                                                                      |
| officialSiteGrants                         | 是   | object[]      | 最多项 20                                                                                                                                                                                |
| officialSiteGrants[].origin                | 是   | string        | 最短 1；最长 2048                                                                                                                                                                        |
| officialSiteGrants[].pathPrefix            | 是   | string        | 最短 1；最长 2048                                                                                                                                                                        |

成功：HTTP 202，`{ data: ResearchCommand, meta: { requestId, replayed } }`。data 字段：

| 字段          | 类型          | 含义                                                |
| ------------- | ------------- | --------------------------------------------------- |
| task          | TaskDetail    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| selection     | object        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| authorization | object        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| submissionId  | null / string | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：research.materials_submitted_and_authorized。验收：D9-TX-03、D9-TX-06、D9-TX-14、D9-TX-15（关联设计，不表示已验收）。

## acceptResearchGapsAndContinue

`POST /api/v1/tasks/:taskId/research-gap-acceptances` — 接受剩余研究缺口并继续正文交接。

权限：admin / operator。

前置条件与业务校验：管理员或运营；当前真实 attempt 为 awaiting_materials 且无租约/取消/发布锁，resultId 必须是最新正文资料包，gapIds 必须属于该资料包。记录的已接受缺口会让 Supervisor 重新判断时不再以这些缺口阻断，重新排队与 revision、审计同事务；不放宽报告校验，也不修改历史资料包。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型     | 校验                                                                                                                                                                                     |
| ---------------- | ---- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expectedRevision | 是   | integer  | 最大 9007199254740991                                                                                                                                                                    |
| attemptId        | 是   | string   | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| resultId         | 是   | string   | 最短 1；最长 128；匹配 \S                                                                                                                                                                |
| gapIds           | 是   | string[] | 最少项 1；最多项 100                                                                                                                                                                     |

成功：HTTP 202，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：research.gaps_accepted_and_continued。验收：D9-TX-16（关联设计，不表示已验收）。

## terminateTask

`POST /api/v1/tasks/:taskId/terminate` — 终止任务并阻止后续发布。

权限：admin / operator。

前置条件与业务校验：同团队管理员或运营人员，比较 expectedRevision 并记录终止人、时间和原因；原子终止任务、失效批准并停止当前模拟执行，隔离旧代次。人工交接、已取得发送占用或待核实的发布不得直接终止；内部模拟发送尚未取得占用时可记为未发送失败并解锁。重复终止保留原事实，不支持恢复或撤回已发内容。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型    | 校验                          |
| ---------------- | ---- | ------- | ----------------------------- |
| expectedRevision | 是   | integer | 最小 1；最大 9007199254740991 |
| reason           | 是   | string  | 最短 1；最长 2000             |

成功：HTTP 202，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：E10、E11、E12、C08、A06。审计：task.terminated。验收：AC-07（关联设计，不表示已验收）。

## copyTask

`POST /api/v1/tasks/:taskId/copies` — 复制为新任务。

权限：admin / operator。

前置条件与业务校验：任意可读任务；快照 revision；指定来源版必须属于原任务；新任务 sourceTaskId，复制文案为新 manual V1，审核/批准/发布引用均空；不自动执行。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                   | 必填 | 类型          | 校验                                    |
| ---------------------- | ---- | ------------- | --------------------------------------- |
| expectedRevision       | 是   | integer       | 最小 1；最大 9007199254740991           |
| sourceContentVersionId | 是   | string / null | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| title                  | 是   | string        | 最短 1；最长 120                        |

成功：HTTP 201，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：P15、A01。审计：task.copied。验收：AC-01、AC-06（关联设计，不表示已验收）。

## listContent

`GET /api/v1/tasks/:taskId/content-versions` — 内容版本历史。

权限：admin / operator。

前置条件与业务校验：同任务；versionNo DESC；不可变内容。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: ContentVersions, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型             | 含义                            |
| ---------- | ---------------- | ------------------------------- |
| items      | ContentVersion[] | 当前分页结果                    |
| nextCursor | null / string    | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-05、AC-10（关联设计，不表示已验收）。

## getContent

`GET /api/v1/tasks/:taskId/content-versions/:versionId` — 读取某个不可变版本。

权限：admin / operator。

前置条件与业务校验：版本属于路径任务及团队。

路径字段：`taskId`、`versionId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: ContentVersion, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型               | 含义                                                |
| ------------------- | ------------------ | --------------------------------------------------- |
| plan                | null / object      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| planHash            | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revisionRound       | null / number      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| memoryInvalidatedAt | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| id                  | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| taskId              | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| originAttemptId     | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| parentVersionId     | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| versionNo           | number             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body                | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| contentHash         | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceKind          | "agent" / "manual" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| revisionRoundId     | null / string      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceRefs          | SourceRef[]        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| usedMemoryRefs      | MemoryRef[]        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdBy           | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt           | string             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-05、AC-10（关联设计，不表示已验收）。

## compareContent

`GET /api/v1/tasks/:taskId/content-comparison` — 比较两个已保存版本。

权限：admin / operator。

前置条件与业务校验：两版本同任务；未保存的用户输入只在客户端本地比较。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段          | 必填 | 类型   | 校验                                    |
| ------------- | ---- | ------ | --------------------------------------- |
| fromVersionId | 是   | string | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| toVersionId   | 是   | string | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |

成功：HTTP 200，`{ data: CompareVersions, meta: { requestId, replayed } }`。data 字段：

| 字段    | 类型           | 含义                                                |
| ------- | -------------- | --------------------------------------------------- |
| from    | ContentVersion | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| to      | ContentVersion | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| changes | object[]       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：C03。审计：访问日志。验收：AC-05（关联设计，不表示已验收）。

## saveContent

`POST /api/v1/tasks/:taskId/content-versions` — 保存新内容版本，不自动审核。

权限：admin / operator。

前置条件与业务校验：同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。同时比较当前版本 ID（首次为 null）；仅纯文案版本可经本入口编辑，图文策划包含标题与研究引用；正文非全空，不 trim 或归一化实际发送正文；格式问题允许保存，但阻断审核/批准/发布。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                 | 必填 | 类型          | 校验                                    |
| -------------------- | ---- | ------------- | --------------------------------------- |
| expectedRevision     | 是   | integer       | 最小 1；最大 9007199254740991           |
| baseContentVersionId | 是   | string / null | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| body                 | 是   | string        | 最短 1；最长 20000                      |

成功：HTTP 201，`{ data: SaveContent, meta: { requestId, replayed } }`。data 字段：

| 字段    | 类型                         | 含义                                                |
| ------- | ---------------------------- | --------------------------------------------------- |
| task    | TaskDetail                   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| content | ContentVersion               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| message | "新版本已保存，需要提交审核" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：C02、C03、A05。审计：content.saved / approval.invalidated。验收：AC-04、AC-05（关联设计，不表示已验收）。

## submitReview

`POST /api/v1/tasks/:taskId/reviews` — 手动提交当前版本审核。

权限：admin / operator。

前置条件与业务校验：同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。纯文案人工版同步检查字符数、格式与禁止词；曾审核通过并批准、因账号/配置变更失效且未改动的完整策划，可按当前账号复核策划文案的禁止词，不套用280字符限制、不重建策划；原模型审核及批准历史保留，不能跳过未通过的Review。可附加subjectiveNote；只复核不批准、不调用Agent；同键同请求重放原结果。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型    | 校验                                    |
| ---------------- | ---- | ------- | --------------------------------------- |
| expectedRevision | 是   | integer | 最小 1；最大 9007199254740991           |
| contentVersionId | 是   | string  | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| subjectiveNote   | 否   | string  | 最短 0；最长 2000                       |

成功：HTTP 202，`{ data: Review, meta: { requestId, replayed } }`。data 字段：

| 字段             | 类型                                                        | 含义                                                |
| ---------------- | ----------------------------------------------------------- | --------------------------------------------------- |
| id               | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| taskId           | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptId        | null / string                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| trigger          | "initial_generation" / "manual_submit"                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| inputVersionId   | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentVersionId | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status           | "completed" / "failed" / "running" / "queued" / "cancelled" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| records          | ReviewRecord[]                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| requestedBy      | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| configVersion    | number                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt        | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| finishedAt       | null / string                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error            | null / object                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：C04、C10。审计：review.submitted。验收：AC-03、AC-04、AC-05（关联设计，不表示已验收）。

## listReviews

`GET /api/v1/tasks/:taskId/reviews` — 审核周期历史。

权限：admin / operator。

前置条件与业务校验：同任务；completed 与 pass 独立。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: Reviews, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型          | 含义                            |
| ---------- | ------------- | ------------------------------- |
| items      | ReviewCycle[] | 当前分页结果                    |
| nextCursor | null / string | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-04、AC-10（关联设计，不表示已验收）。

## getReview

`GET /api/v1/tasks/:taskId/reviews/:reviewId` — 审核结果、阻断与评分来源。

权限：admin / operator。

前置条件与业务校验：同任务；记录冻结目标版本；事实不足不按模型高分放行。

路径字段：`taskId`、`reviewId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: Review, meta: { requestId, replayed } }`。data 字段：

| 字段             | 类型                                                        | 含义                                                |
| ---------------- | ----------------------------------------------------------- | --------------------------------------------------- |
| id               | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| taskId           | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptId        | null / string                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| trigger          | "initial_generation" / "manual_submit"                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| inputVersionId   | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentVersionId | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status           | "completed" / "failed" / "running" / "queued" / "cancelled" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| records          | ReviewRecord[]                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| requestedBy      | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| configVersion    | number                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt        | string                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| finishedAt       | null / string                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error            | null / object                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-03、AC-04、AC-10（关联设计，不表示已验收）。

## stopReview

`POST /api/v1/tasks/:taskId/reviews/:reviewId/stop` — 取消人工审核。

权限：admin / operator。

前置条件与业务校验：当前 manual_submit 周期 queued/running；无发布锁；停止/隔离确认前保持槽；不取消历史已完成周期。

路径字段：`taskId`、`reviewId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型    | 校验                          |
| ---------------- | ---- | ------- | ----------------------------- |
| expectedRevision | 是   | integer | 最小 1；最大 9007199254740991 |
| reason           | 是   | string  | 最短 1；最长 2000             |

成功：HTTP 202，`{ data: TaskDetail, meta: { requestId, replayed } }`。data 字段：

| 字段               | 类型                                                                                                                                                                                                                               | 含义                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| errorMessage       | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentAttempt     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentContent     | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentReview      | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentApproval    | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentPublication | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| latestReflection   | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| workLock           | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| actions            | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| account            | null / object                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| agentExecution     | object                                                                                                                                                                                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task               | Task                                                                                                                                                                                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| execution          | null / "failed" / "running" / "queued" / "cancelled" / "awaiting_clarification" / "awaiting_selection" / "awaiting_materials" / "awaiting_analysis" / "awaiting_research_retry" / "awaiting_content" / "manual_required" / "ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| approval           | "approved" / "invalidated" / "not_requested" / "pending"                                                                                                                                                                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| publication        | "failed" / "published" / "verification_required" / "awaiting_manual" / "publishing" / "not_published"                                                                                                                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reflection         | "completed" / "failed" / "processing" / "not_triggered"                                                                                                                                                                            | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| currentStep        | null / string                                                                                                                                                                                                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：C08。审计：review.stop_requested / review.cancelled。验收：AC-07（关联设计，不表示已验收）。

## decideReview

`POST /api/v1/tasks/:taskId/reviews/:reviewId/decisions` — 人工裁决主观分歧。

权限：admin / operator。

前置条件与业务校验：同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。当前已完成审核；仅裁决 subjective；accepted/unresolved 必须互斥且覆盖待裁决项；确定性阻断仍拒绝，事实不足先补证/修改重审；追加决定，不改旧 ReviewRecord。

路径字段：`taskId`、`reviewId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型     | 校验                                    |
| ---------------- | ---- | -------- | --------------------------------------- |
| expectedRevision | 是   | integer  | 最小 1；最大 9007199254740991           |
| contentVersionId | 是   | string   | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| reviewRecordId   | 是   | string   | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| reason           | 是   | string   | 最短 1；最长 2000                       |
| acceptedIssues   | 是   | string[] | 最少项 0；最多项 100                    |
| unresolvedIssues | 是   | string[] | 最少项 0；最多项 100                    |
| evidenceIds      | 是   | string[] | 最少项 0；最多项 100                    |

成功：HTTP 201，`{ data: Decision, meta: { requestId, replayed } }`。data 字段：

| 字段     | 类型           | 含义                                                |
| -------- | -------------- | --------------------------------------------------- |
| decision | ManualDecision | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task     | TaskDetail     | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：A02、A07。审计：review.decided。验收：AC-04（关联设计，不表示已验收）。

## listDecisions

`GET /api/v1/tasks/:taskId/reviews/:reviewId/decisions` — 读取人工裁决历史。

权限：admin / operator。

前置条件与业务校验：同团队同任务，保留所有不可变裁决及理由。

路径字段：`taskId`、`reviewId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: Decisions, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型             | 含义                            |
| ---------- | ---------------- | ------------------------------- |
| items      | ManualDecision[] | 当前分页结果                    |
| nextCursor | null / string    | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-04（关联设计，不表示已验收）。

## approveContent

`POST /api/v1/tasks/:taskId/approvals` — 批准指定版本，等待用户点击发布。

权限：admin / operator。

前置条件与业务校验：同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。审核 pass 或合法主观裁决；无未解决阻断；允许批准自己的文案；同版本有效批准已存在则 200 返回已有批准。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型    | 校验                                    |
| ---------------- | ---- | ------- | --------------------------------------- |
| expectedRevision | 是   | integer | 最小 1；最大 9007199254740991           |
| contentVersionId | 是   | string  | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| reviewCycleId    | 是   | string  | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| accountId        | 是   | string  | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| contentHash      | 是   | string  | 匹配 ^[a-f0-9]{64}$                     |

成功：HTTP 201（已有有效批准时 200），`{ data: ApprovalResult, meta: { requestId, replayed } }`。data 字段：

| 字段     | 类型       | 含义                                                |
| -------- | ---------- | --------------------------------------------------- |
| approval | Approval   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task     | TaskDetail | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：A03、A04、A07。审计：approval.created / approval.replayed。验收：AC-04、AC-05、AC-08（关联设计，不表示已验收）。

## publishContent

`POST /api/v1/tasks/:taskId/publications` — 点击发布或创建人工交接。

权限：admin / operator。

前置条件与业务校验：同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。当前版本、摘要、账号、审核、批准均匹配，账号授权有效，无历史成功发布。人工渠道校验真实账号登记、人工资格及当前审核配置，原子创建待人工发布交接与冻结快照，锁定任务并记录操作人；返回 202，不对外发布。官方渠道仍返回 501，后续须 officialPublishAvailable。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型                      | 校验                                    |
| ---------------- | ---- | ------------------------- | --------------------------------------- |
| expectedRevision | 是   | integer                   | 最小 1；最大 9007199254740991           |
| contentVersionId | 是   | string                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| accountId        | 是   | string                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| approvalId       | 是   | string                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| contentHash      | 是   | string                    | 匹配 ^[a-f0-9]{64}$                     |
| channel          | 是   | "official_api" / "manual" | 见业务前置条件                          |

成功：HTTP 202，`{ data: Publication, meta: { requestId, replayed } }`。data 字段：

| 字段      | 类型             | 含义                                                |
| --------- | ---------------- | --------------------------------------------------- |
| operation | PublishOperation | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task      | TaskDetail       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：无论 HTTP 键是否相同，同版本同账号复用稳定 operationId；待人工/发布中/待核实或已成功只返回原操作，不增 dispatch；failed 返回原失败，仅专用 retries 可新增发送。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：P01、P02、P13。审计：publication.requested / publication.handed_off。验收：AC-01、AC-06、AC-08、AC-14（关联设计，不表示已验收）。

## listPublications

`GET /api/v1/tasks/:taskId/publications` — 发布操作历史。

权限：admin / operator。

前置条件与业务校验：同任务；包含旧版本操作，不改绑新版本。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: Publications, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型               | 含义                            |
| ---------- | ------------------ | ------------------------------- |
| items      | PublishOperation[] | 当前分页结果                    |
| nextCursor | null / string      | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-06、AC-10、AC-11（关联设计，不表示已验收）。

## getPublication

`GET /api/v1/tasks/:taskId/publications/:operationId` — 读取稳定发布操作、发送及核实证据。

权限：admin / operator。

前置条件与业务校验：同任务；HTTP 超时后优先读取本操作或列表；读失败不释放锁。

路径字段：`taskId`、`operationId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: Publication, meta: { requestId, replayed } }`。data 字段：

| 字段      | 类型             | 含义                                                |
| --------- | ---------------- | --------------------------------------------------- |
| operation | PublishOperation | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task      | TaskDetail       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-06、AC-11（关联设计，不表示已验收）。

## backfillPublication

`POST /api/v1/tasks/:taskId/publications/:operationId/backfills` — 人工交接回填或明确未发送。

权限：admin / operator。

前置条件与业务校验：awaiting_manual；dispatchId、账号及版本须绑定原交接；published 须提供实际抖音账号标识、实际正文和抖音单条作品链接；服务端计算摘要并核对账号标识，manualConfirmed=true 才能成功。差异或未确认进入待核实；not_published 须原因、manualConfirmed=true 和 previousDispatchFenced=true；人工填写的观察资料作为证据保存，evidenceIds 可为空。

路径字段：`taskId`、`operationId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                   | 必填 | 类型                                      | 校验                                          |
| ---------------------- | ---- | ----------------------------------------- | --------------------------------------------- |
| expectedRevision       | 是   | integer                                   | 最小 1；最大 9007199254740991                 |
| contentVersionId       | 是   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| dispatchId             | 是   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| accountId              | 是   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| conclusion             | 是   | "published" / "not_published" / "unknown" | 见业务前置条件                                |
| platformPostId         | 否   | string                                    | 最短 1；最长 128                              |
| url                    | 否   | string                                    | 最短 1；最长 2048；格式 uri                   |
| observedContentHash    | 否   | string                                    | 匹配 ^[a-f0-9]{64}$                           |
| evidenceIds            | 是   | string[]                                  | 最少项 0；最多项 100                          |
| observedAccountId      | 否   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]{1,128}$ |
| observedBody           | 否   | string                                    | 最短 0；最长 20000                            |
| manualConfirmed        | 否   | boolean                                   | 见业务前置条件                                |
| note                   | 是   | string                                    | 最短 1；最长 2000                             |
| previousDispatchFenced | 否   | boolean                                   | 见业务前置条件                                |

成功：HTTP 202，`{ data: Publication, meta: { requestId, replayed } }`。data 字段：

| 字段      | 类型             | 含义                                                |
| --------- | ---------------- | --------------------------------------------------- |
| operation | PublishOperation | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task      | TaskDetail       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：P06、P07、P08、P14。审计：publication.backfilled。验收：AC-01、AC-06、AC-07（关联设计，不表示已验收）。

## verifyPublication

`POST /api/v1/tasks/:taskId/publications/:operationId/verifications` — 追加人工核实，不发送文案。

权限：admin / operator。

前置条件与业务校验：verification_required，或已发布后补充证据；证据归属原发送。实际账号、原文和链接匹配且 manualConfirmed=true 才能确认成功；not_published 须明确原因及 manualConfirmed=true、previousDispatchFenced=true；unknown/差异继续锁定。已发布后矛盾证据只追加、不撤销成功事实。method 由服务端记为 manual；不访问抖音自动核实。

路径字段：`taskId`、`operationId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                   | 必填 | 类型                                      | 校验                                          |
| ---------------------- | ---- | ----------------------------------------- | --------------------------------------------- |
| expectedRevision       | 是   | integer                                   | 最小 1；最大 9007199254740991                 |
| contentVersionId       | 是   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| dispatchId             | 是   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| accountId              | 是   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| conclusion             | 是   | "published" / "not_published" / "unknown" | 见业务前置条件                                |
| platformPostId         | 否   | string                                    | 最短 1；最长 128                              |
| url                    | 否   | string                                    | 最短 1；最长 2048；格式 uri                   |
| observedContentHash    | 否   | string                                    | 匹配 ^[a-f0-9]{64}$                           |
| evidenceIds            | 是   | string[]                                  | 最少项 0；最多项 100                          |
| observedAccountId      | 否   | string                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]{1,128}$ |
| observedBody           | 否   | string                                    | 最短 0；最长 20000                            |
| manualConfirmed        | 否   | boolean                                   | 见业务前置条件                                |
| note                   | 是   | string                                    | 最短 1；最长 2000                             |
| previousDispatchFenced | 否   | boolean                                   | 见业务前置条件                                |

成功：HTTP 202，`{ data: Publication, meta: { requestId, replayed } }`。data 字段：

| 字段      | 类型             | 含义                                                |
| --------- | ---------------- | --------------------------------------------------- |
| operation | PublishOperation | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task      | TaskDetail       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：P09、P10、P11、P14。审计：publication.verified。验收：AC-06、AC-07、AC-11、AC-14（关联设计，不表示已验收）。

## retryPublication

`POST /api/v1/tasks/:taskId/publications/:operationId/retries` — 明确失败后的人工重试。

权限：admin / operator。

前置条件与业务校验：同团队；任务 open、无工作槽、无取消意图、无发布锁；原子比较 expectedRevision。当前版本、摘要、账号、审核、批准均匹配，账号授权有效，无历史成功发布。当前仅人工渠道；操作及前次发送均为 failed，保存了人工确认未发布、停止旧交接的证据；previousDispatchId 匹配，且仍是原批准、审核、文案、配置和账号；原因必填。同 operationId 增 dispatchNo 并重新占锁；每个 previousDispatchId 最多创建一条后继发送，重复或键过期均复用已有结果，不自动重发。

路径字段：`taskId`、`operationId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段               | 必填 | 类型                      | 校验                                    |
| ------------------ | ---- | ------------------------- | --------------------------------------- |
| expectedRevision   | 是   | integer                   | 最小 1；最大 9007199254740991           |
| contentVersionId   | 是   | string                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| accountId          | 是   | string                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| approvalId         | 是   | string                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| contentHash        | 是   | string                    | 匹配 ^[a-f0-9]{64}$                     |
| channel            | 是   | "official_api" / "manual" | 见业务前置条件                          |
| previousDispatchId | 是   | string                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| reason             | 是   | string                    | 最短 1；最长 2000                       |

成功：HTTP 202，`{ data: Publication, meta: { requestId, replayed } }`。data 字段：

| 字段      | 类型             | 含义                                                |
| --------- | ---------------- | --------------------------------------------------- |
| operation | PublishOperation | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| task      | TaskDetail       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：P12。审计：publication.retry_requested。验收：AC-06、AC-07、AC-14（关联设计，不表示已验收）。

## getPreferenceSuggestions

`GET /api/v1/tasks/:taskId/preference-suggestions` — 读取自动整理的账号偏好建议及来源原文。

权限：admin / operator。

前置条件与业务校验：同团队；创建任务和提交澄清答复后后台自动整理，未确认建议不属于正式记忆；读取不触发模型调用。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: PreferenceSuggestions, meta: { requestId, replayed } }`。data 字段：

| 字段         | 类型                                                           | 含义                                                |
| ------------ | -------------------------------------------------------------- | --------------------------------------------------- |
| extractionId | null / string                                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status       | "succeeded" / "failed" / "running" / "unavailable" / "pending" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| suggestions  | PreferenceSuggestionView[]                                     | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error        | null / string                                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-09（关联设计，不表示已验收）。

## checkMemoryIndexes

`POST /api/v1/memories/index-checks` — 手动核对并恢复账号记忆索引。

权限：admin / operator。

前置条件与业务校验：同团队；只入队，不在请求中调用嵌入。后台先完整核对再补写或清理；候选不入队，不恢复已删除正文。已终止的技术任务获得新一轮有界重试，累计次数保留。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段      | 必填 | 类型   | 校验                                    |
| --------- | ---- | ------ | --------------------------------------- |
| accountId | 是   | string | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |

成功：HTTP 202，`{ data: MemoryIndexCheck, meta: { requestId, replayed } }`。data 字段：

| 字段        | 类型   | 含义                                                |
| ----------- | ------ | --------------------------------------------------- |
| queuedCount | number | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：memory.index_check_requested。验收：AC-09（关联设计，不表示已验收）。

## createMemoryPreference

`POST /api/v1/memories/preferences` — 显式保存账号偏好。

权限：admin / operator。

前置条件与业务校验：用户确认 Agent 整理的偏好建议；服务端核对任务和来源快照，正文、原话、角色用途从已验证的整理结果读取，不采信前端自填原话；记忆、版本、审计和同步意图同事务提交。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段            | 必填 | 类型    | 校验                                                                                                                                                                                     |
| --------------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| accountId       | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| extractionId    | 是   | string  | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| suggestionIndex | 是   | integer | 最小 0；最大 9007199254740991                                                                                                                                                            |
| confirmed       | 是   | true    | 见业务前置条件                                                                                                                                                                           |
| reason          | 是   | string  | 最短 1；最长 2000；匹配 \S                                                                                                                                                               |

成功：HTTP 201，`{ data: MemoryMutation, meta: { requestId, replayed } }`。data 字段：

| 字段    | 类型          | 含义                                                |
| ------- | ------------- | --------------------------------------------------- |
| memory  | Memory        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| syncJob | null / object | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：memory.preference_created。验收：AC-09（关联设计，不表示已验收）。

## saveMemoryCandidate

`POST /api/v1/tasks/:taskId/memory-candidates` — 显式保存候选经验。

权限：admin / operator。

前置条件与业务校验：任务、账号、证据和操作者同团队；核对结构化证据版本并保存快照及不确定性；候选仅存业务库，syncStatus=not_required，不创建向量同步任务；四个生产角色均不得召回候选。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段               | 必填 | 类型                                                  | 校验                                                                                                                                                                                     |
| ------------------ | ---- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| accountId          | 是   | string                                                | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| body               | 是   | string                                                | 最短 1；最长 10000；匹配 \S                                                                                                                                                              |
| evidence           | 是   | object[]                                              | 最少项 1；最多项 100                                                                                                                                                                     |
| evidence[].kind    | 是   | "research_result" / "content_version" / "publication" | 见业务前置条件                                                                                                                                                                           |
| evidence[].id      | 是   | string                                                | 最短 1；最长 128                                                                                                                                                                         |
| evidence[].version | 是   | string                                                | 最短 1；最长 128；匹配 \S                                                                                                                                                                |
| uncertainties      | 是   | string[]                                              | 最少项 1；最多项 100                                                                                                                                                                     |
| roles              | 是   | "supervisor" / "research" / "content" / "review"[]    | 最少项 1；最多项 4                                                                                                                                                                       |
| purposes           | 是   | "reflection" / "experiment"[]                         | 最少项 1；最多项 2                                                                                                                                                                       |
| reason             | 是   | string                                                | 最短 1；最长 2000；匹配 \S                                                                                                                                                               |

成功：HTTP 201，`{ data: Memory, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                                      | 含义                                                |
| ------------------- | ------------------------------------------------------------------------- | --------------------------------------------------- |
| sourceTaskTitle     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedByName     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedExperience | null / object                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| lastSyncError       | null / object                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| cleanupStatus       | "failed" / "pending" / "not_required" / "history_retained"                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| provenance          | MemoryProvenance                                                          | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| id                  | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| teamId              | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| accountId           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| type                | "account_preference" / "task_fact" / "candidate" / "confirmed_experience" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body                | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| version             | number                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status              | "active" / "disabled" / "deleted"                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| scope               | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| applicability       | Applicability                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceTaskId        | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceVersionId     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceReflectionId  | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceCandidateId   | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| evidenceRefs        | SourceRef[]                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| uncertainties       | string[]                                                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedBy         | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedAt         | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmationReason  | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedVersion    | null / number                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| syncStatus          | "succeeded" / "failed" / "running" / "pending" / "not_required"           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| deletedAt           | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| updatedAt           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：memory.candidate_saved。验收：AC-09、AC-12（关联设计，不表示已验收）。

## searchMemories

`POST /api/v1/memories/search` — 人工语义搜索有效已确认经验。

权限：admin / operator。

前置条件与业务校验：人工管理语义搜索；账号和可选任务须属当前团队且匹配，role/purpose/taskId 仅作适用范围筛选，不授予 Agent 执行权。只返回 active、当前版本已确认且索引摘要复核通过的 confirmed_experience；不接受 types 扩大范围，候选/禁用/删除项排除。显式触发嵌入，最终正文仅来自业务库；no_results/index_not_ready/semantic_unavailable 分开表达。临时失败最多重试一次，查询正文不入审计。

请求头：X-CSRF-Token 必填；校验 Origin；只读查询不要求 Idempotency-Key。

JSON 请求体（未列字段拒绝）：

| 字段      | 必填 | 类型                                             | 校验                                                                                                                                                                                     |
| --------- | ---- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| accountId | 是   | string                                           | 格式 uuid；匹配 ^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\|00000000-0000-0000-0000-000000000000\|ffffffff-ffff-ffff-ffff-ffffffffffff)$ |
| query     | 是   | string                                           | 最短 1；最长 4000                                                                                                                                                                        |
| role      | 是   | "supervisor" / "research" / "content" / "review" | 见业务前置条件                                                                                                                                                                           |
| purpose   | 是   | "creation" / "reflection" / "experiment"         | 见业务前置条件                                                                                                                                                                           |
| taskId    | 是   | string / null                                    | 见业务前置条件                                                                                                                                                                           |

成功：HTTP 200，`{ data: MemorySearch, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                             | 含义                                                |
| ------------------- | ---------------------------------------------------------------- | --------------------------------------------------- |
| items               | object[]                                                         | 当前分页结果                                        |
| semanticUnavailable | boolean                                                          | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| reason              | null / "no_results" / "semantic_unavailable" / "index_not_ready" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读 POST，不保存查询幂等结果或要求 Idempotency-Key；每次显式请求可能产生嵌入费用，meta.replayed=false。临时检索失败至多自动重试一次。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：memory.semantic_search（不记录查询正文）。验收：AC-09、AC-10（关联设计，不表示已验收）。

## listMemoryVersions

`GET /api/v1/memories/:memoryId/versions` — 查询记忆版本和确认历史。

权限：admin / operator。

前置条件与业务校验：同团队；按版本倒序；删除后只返回无正文的必要元数据；不得通过历史接口恢复正文。

路径字段：`memoryId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: MemoryVersions, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型            | 含义                            |
| ---------- | --------------- | ------------------------------- |
| items      | MemoryVersion[] | 当前分页结果                    |
| nextCursor | null / string   | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-09、AC-10（关联设计，不表示已验收）。

## getTaskWorkingMemory

`GET /api/v1/tasks/:taskId/working-memory` — 读取当前任务有效工作记忆。

权限：admin / operator。

前置条件与业务校验：只聚合当前任务中有效、已采用的业务状态；不包含其他任务记录、旧授权或未采用输出；不复制长期记忆正文。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: WorkingMemory, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型     | 含义                                                |
| ---------- | -------- | --------------------------------------------------- |
| taskId     | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| references | object[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：memory.working_context_read。验收：AC-09、AC-10（关联设计，不表示已验收）。

## getTaskMemoryContext

`GET /api/v1/tasks/:taskId/memory-context` — 查询执行轮次提供过的记忆及待重跑记录。

权限：admin / operator。

前置条件与业务校验：同团队；默认当前轮，可指定同任务历史轮。按时间及 ID 稳定分页，返回记忆版本/模型调用/交付标识、提供和撤销时间，不返回记忆正文或执行凭据。pending_runtime 表示已拦截并持久记录待重跑，尚未执行，不代表自动重跑成功。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段      | 必填 | 类型    | 校验                                    |
| --------- | ---- | ------- | --------------------------------------- |
| cursor    | 否   | string  | 最短 1；最长 512                        |
| limit     | 否   | integer | 最小 1；最大 100                        |
| attemptId | 否   | string  | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |

成功：HTTP 200，`{ data: TaskMemoryContext, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                       | 含义                                                |
| ------------------- | -------------------------- | --------------------------------------------------- |
| taskId              | string                     | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptId           | null / string              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| items               | MemoryContextRef[]         | 当前分页结果                                        |
| nextCursor          | null / string              | 下一页不透明游标，null 表示结束                     |
| reexecutionRequests | MemoryReexecutionRequest[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-09、AC-10（关联设计，不表示已验收）。

## listMemories

`GET /api/v1/memories` — 人工管理列表与文字查找。

权限：admin / operator。

前置条件与业务校验：仅供人工管理，团队与账号隔离；query 为忽略大小写的字面子串（%/_ 不作通配符），匹配记忆 ID、类型及未删除正文。覆盖候选和禁用项，不调用嵌入；deleted 只匹配保留的 ID/类型元数据，不搜索历史正文或来源副本。筛选及 query 绑定稳定游标。Agent 仍走私有执行权检索入口。

查询参数（未列字段拒绝）：

| 字段      | 必填 | 类型                                                                      | 校验                                    |
| --------- | ---- | ------------------------------------------------------------------------- | --------------------------------------- |
| cursor    | 否   | string                                                                    | 最短 1；最长 512                        |
| limit     | 否   | integer                                                                   | 最小 1；最大 100                        |
| accountId | 是   | string                                                                    | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| purpose   | 是   | "management"                                                              | 见业务前置条件                          |
| query     | 否   | string                                                                    | 最短 1；最长 4000                       |
| type      | 否   | "account_preference" / "task_fact" / "candidate" / "confirmed_experience" | 见业务前置条件                          |
| status    | 否   | "active" / "disabled" / "deleted"                                         | 见业务前置条件                          |

成功：HTTP 200，`{ data: Memories, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型          | 含义                            |
| ---------- | ------------- | ------------------------------- |
| items      | Memory[]      | 当前分页结果                    |
| nextCursor | null / string | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：memory.queried（仅记录用途/引用）。验收：AC-09、AC-10（关联设计，不表示已验收）。

## getMemory

`GET /api/v1/memories/:memoryId` — 记忆详情与来源。

权限：admin / operator。

前置条件与业务校验：同团队；已删除返回 tombstone、body=null，无恢复操作。

路径字段：`memoryId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: Memory, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                                      | 含义                                                |
| ------------------- | ------------------------------------------------------------------------- | --------------------------------------------------- |
| sourceTaskTitle     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedByName     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedExperience | null / object                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| lastSyncError       | null / object                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| cleanupStatus       | "failed" / "pending" / "not_required" / "history_retained"                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| provenance          | MemoryProvenance                                                          | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| id                  | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| teamId              | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| accountId           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| type                | "account_preference" / "task_fact" / "candidate" / "confirmed_experience" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body                | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| version             | number                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status              | "active" / "disabled" / "deleted"                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| scope               | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| applicability       | Applicability                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceTaskId        | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceVersionId     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceReflectionId  | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceCandidateId   | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| evidenceRefs        | SourceRef[]                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| uncertainties       | string[]                                                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedBy         | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedAt         | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmationReason  | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedVersion    | null / number                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| syncStatus          | "succeeded" / "failed" / "running" / "pending" / "not_required"           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| deletedAt           | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| updatedAt           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-09（关联设计，不表示已验收）。

## setMemoryAvailability

`POST /api/v1/memories/:memoryId/availability` — 明确禁用或启用记忆。

权限：admin / operator。

前置条件与业务校验：正文与范围不可编辑；匹配治理版本，状态变化创建新治理版本，延续原正文确认且不要求重确认；已删除不可启用；候选不进向量库；同状态不建多余版本或同步。

路径字段：`memoryId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段            | 必填 | 类型                  | 校验                       |
| --------------- | ---- | --------------------- | -------------------------- |
| expectedVersion | 是   | integer               | 最大 9007199254740991      |
| status          | 是   | "active" / "disabled" | 见业务前置条件             |
| reason          | 是   | string                | 最短 1；最长 2000；匹配 \S |

成功：HTTP 200，`{ data: MemoryMutation, meta: { requestId, replayed } }`。data 字段：

| 字段    | 类型          | 含义                                                |
| ------- | ------------- | --------------------------------------------------- |
| memory  | Memory        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| syncJob | null / object | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：M03、M04。审计：memory.availability_changed。验收：AC-09（关联设计，不表示已验收）。

## deleteMemory

`DELETE /api/v1/memories/:memoryId` — 删除记忆并立即停止召回。

权限：admin / operator。

前置条件与业务校验：人工确认且版本匹配；原子 tombstone + 清理意图，立即 body=null、阻断召回；无回收站。相同幂等请求重放；已删除的新请求返回 tombstone 与原清理任务。

路径字段：`memoryId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段            | 必填 | 类型    | 校验                       |
| --------------- | ---- | ------- | -------------------------- |
| expectedVersion | 是   | integer | 最大 9007199254740991      |
| confirmed       | 是   | true    | 见业务前置条件             |
| reason          | 是   | string  | 最短 1；最长 2000；匹配 \S |

成功：HTTP 200，`{ data: MemoryMutation, meta: { requestId, replayed } }`。data 字段：

| 字段    | 类型          | 含义                                                |
| ------- | ------------- | --------------------------------------------------- |
| memory  | Memory        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| syncJob | null / object | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：M06。审计：memory.deleted（无正文）。验收：AC-09（关联设计，不表示已验收）。

## confirmMemory

`POST /api/v1/memories/:memoryId/confirmations` — 人工确认候选，创建独立已确认经验。

权限：admin / operator。

前置条件与业务校验：候选 active；证据/范围明确；首次确认创建独立经验并保留候选；同一不可变候选不因启禁用增版而重复生成经验，范围或证据冲突返回409；不自动更改正式配置。

路径字段：`memoryId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段               | 必填 | 类型                                                  | 校验                       |
| ------------------ | ---- | ----------------------------------------------------- | -------------------------- |
| expectedVersion    | 是   | integer                                               | 最大 9007199254740991      |
| confirmed          | 是   | true                                                  | 见业务前置条件             |
| reason             | 是   | string                                                | 最短 1；最长 2000；匹配 \S |
| applicability      | 是   | object                                                | 见业务前置条件             |
| evidence           | 是   | object[]                                              | 最少项 1；最多项 100       |
| evidence[].kind    | 是   | "research_result" / "content_version" / "publication" | 见业务前置条件             |
| evidence[].id      | 是   | string                                                | 最短 1；最长 128           |
| evidence[].version | 是   | string                                                | 最短 1；最长 128；匹配 \S  |

成功：HTTP 201，`{ data: ConfirmedMemory, meta: { requestId, replayed } }`。data 字段：

| 字段      | 类型          | 含义                                                |
| --------- | ------------- | --------------------------------------------------- |
| candidate | Memory        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmed | Memory        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| syncJob   | MemorySyncJob | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：M02。审计：memory.confirmed。验收：AC-09、AC-12（关联设计，不表示已验收）。

## listMemorySync

`GET /api/v1/memories/:memoryId/sync-jobs` — 受管同步/清理状态与失败范围。

权限：admin / operator。

前置条件与业务校验：deleted 也可查；失败可见；不宣称外部所有历史已清除。

路径字段：`memoryId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: SyncJobs, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型            | 含义                            |
| ---------- | --------------- | ------------------------------- |
| items      | MemorySyncJob[] | 当前分页结果                    |
| nextCursor | null / string   | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-09（关联设计，不表示已验收）。

## retryMemorySync

`POST /api/v1/memories/:memoryId/sync-jobs/:jobId/retry` — 重试失败的同步/清理。

权限：admin / operator。

前置条件与业务校验：job failed 且 targetVersion=当前版本；复用 job，attemptCount 增加；旧版本 409，不复活已删除内容。

路径字段：`memoryId`、`jobId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段            | 必填 | 类型    | 校验                          |
| --------------- | ---- | ------- | ----------------------------- |
| expectedVersion | 是   | integer | 最小 1；最大 9007199254740991 |

成功：HTTP 202，`{ data: SyncJob, meta: { requestId, replayed } }`。data 字段：

| 字段           | 类型                                           | 含义                                                |
| -------------- | ---------------------------------------------- | --------------------------------------------------- |
| id             | string                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| memoryId       | string                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| targetVersion  | number                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| action         | "delete" / "upsert" / "disable" / "cleanup"    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status         | "succeeded" / "failed" / "running" / "pending" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| targetScopes   | string[]                                       | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptCount   | number                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| lastError      | null / object                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| leaseOwner     | null / string                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| leaseToken     | null / string                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| leaseExpiresAt | null / string                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt      | string                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| finishedAt     | null / string                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：M09。审计：memory.sync_retried。验收：AC-09（关联设计，不表示已验收）。

## createReflection

`POST /api/v1/tasks/:taskId/reflections` — 手动触发复盘。

权限：admin / operator。

前置条件与业务校验：尝试已结束；无工作槽、未决发布或同任务 processing 复盘；允许 terminated/published；冻结所选尝试的版本及证据，产出前失败时 contentVersionId 显式 null 并引用失败证据；不占用发布资格。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段              | 必填 | 类型          | 校验                                          |
| ----------------- | ---- | ------------- | --------------------------------------------- |
| expectedRevision  | 是   | integer       | 最小 1；最大 9007199254740991                 |
| contentVersionId  | 是   | string / null | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| attemptId         | 是   | string        | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$       |
| evidenceIds       | 是   | string[]      | 最少项 0；最多项 100                          |
| observedAccountId | 是   | string        | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]{1,128}$ |
| observedBody      | 是   | string        | 最短 0；最长 20000                            |
| manualConfirmed   | 是   | boolean       | 见业务前置条件                                |

成功：HTTP 202，`{ data: Reflection, meta: { requestId, replayed } }`。data 字段：

| 字段                    | 类型                                  | 含义                                                |
| ----------------------- | ------------------------------------- | --------------------------------------------------- |
| id                      | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| taskId                  | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptId               | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| retryOfReflectionId     | null / string                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status                  | "completed" / "failed" / "processing" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| requestedBy             | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| inputSnapshotRefs       | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| evidenceRefs            | SourceRef[]                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| observations            | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| hypotheses              | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| alternativeExplanations | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| suggestedValidation     | object[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| uncertainties           | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| candidateMemoryIds      | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error                   | null / object                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt               | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| finishedAt              | null / string                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：F01。审计：reflection.requested。验收：AC-12（关联设计，不表示已验收）。

## listReflections

`GET /api/v1/tasks/:taskId/reflections` — 复盘历史。

权限：admin / operator。

前置条件与业务校验：同任务；新复盘不覆盖旧结论。

路径字段：`taskId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: Reflections, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型          | 含义                            |
| ---------- | ------------- | ------------------------------- |
| items      | Reflection[]  | 当前分页结果                    |
| nextCursor | null / string | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-12（关联设计，不表示已验收）。

## getReflection

`GET /api/v1/tasks/:taskId/reflections/:reflectionId` — 证据、观察、假设与不确定性。

权限：admin / operator。

前置条件与业务校验：同任务；明确区分证据与推测。

路径字段：`taskId`、`reflectionId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: Reflection, meta: { requestId, replayed } }`。data 字段：

| 字段                    | 类型                                  | 含义                                                |
| ----------------------- | ------------------------------------- | --------------------------------------------------- |
| id                      | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| taskId                  | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptId               | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| retryOfReflectionId     | null / string                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status                  | "completed" / "failed" / "processing" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| requestedBy             | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| inputSnapshotRefs       | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| evidenceRefs            | SourceRef[]                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| observations            | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| hypotheses              | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| alternativeExplanations | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| suggestedValidation     | object[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| uncertainties           | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| candidateMemoryIds      | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error                   | null / object                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt               | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| finishedAt              | null / string                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-10、AC-12（关联设计，不表示已验收）。

## retryReflection

`POST /api/v1/tasks/:taskId/reflections/:reflectionId/retries` — 再次复盘，新建关联记录。

权限：admin / operator。

前置条件与业务校验：旧复盘 failed/completed；满足 F01；新记录 retryOfReflectionId；无同任务并行复盘。

路径字段：`taskId`、`reflectionId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段             | 必填 | 类型          | 校验                                    |
| ---------------- | ---- | ------------- | --------------------------------------- |
| expectedRevision | 是   | integer       | 最小 1；最大 9007199254740991           |
| contentVersionId | 是   | string / null | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| evidenceIds      | 是   | string[]      | 最少项 1；最多项 100                    |

成功：HTTP 202，`{ data: Reflection, meta: { requestId, replayed } }`。data 字段：

| 字段                    | 类型                                  | 含义                                                |
| ----------------------- | ------------------------------------- | --------------------------------------------------- |
| id                      | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| taskId                  | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| attemptId               | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| retryOfReflectionId     | null / string                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status                  | "completed" / "failed" / "processing" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| requestedBy             | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| inputSnapshotRefs       | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| evidenceRefs            | SourceRef[]                           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| observations            | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| hypotheses              | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| alternativeExplanations | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| suggestedValidation     | object[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| uncertainties           | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| candidateMemoryIds      | string[]                              | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| error                   | null / object                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt               | string                                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| finishedAt              | null / string                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：F04。审计：reflection.retried。验收：AC-12（关联设计，不表示已验收）。

## saveCandidate

`POST /api/v1/tasks/:taskId/reflections/:reflectionId/candidates` — 把复盘建议保存为候选经验。

权限：admin / operator。

前置条件与业务校验：复盘 completed、建议属于本复盘；冻结原建议/证据/不确定性；唯一(reflectionId,suggestionId)；不创建正式策略。

路径字段：`taskId`、`reflectionId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段         | 必填 | 类型   | 校验                                    |
| ------------ | ---- | ------ | --------------------------------------- |
| suggestionId | 是   | string | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |

成功：HTTP 201，`{ data: Memory, meta: { requestId, replayed } }`。data 字段：

| 字段                | 类型                                                                      | 含义                                                |
| ------------------- | ------------------------------------------------------------------------- | --------------------------------------------------- |
| sourceTaskTitle     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedByName     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedExperience | null / object                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| lastSyncError       | null / object                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| cleanupStatus       | "failed" / "pending" / "not_required" / "history_retained"                | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| provenance          | MemoryProvenance                                                          | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| id                  | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| teamId              | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| accountId           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| type                | "account_preference" / "task_fact" / "candidate" / "confirmed_experience" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| body                | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| version             | number                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status              | "active" / "disabled" / "deleted"                                         | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| scope               | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| applicability       | Applicability                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceTaskId        | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceVersionId     | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceReflectionId  | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sourceCandidateId   | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| evidenceRefs        | SourceRef[]                                                               | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| uncertainties       | string[]                                                                  | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedBy         | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedAt         | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmationReason  | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| confirmedVersion    | null / number                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| syncStatus          | "succeeded" / "failed" / "running" / "pending" / "not_required"           | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| deletedAt           | null / string                                                             | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| createdAt           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| updatedAt           | string                                                                    | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：F05、M01。审计：memory.candidate_saved。验收：AC-09、AC-12（关联设计，不表示已验收）。

## getConfig

`GET /api/v1/config` — 读取无密钥配置及版本。

权限：admin。

前置条件与业务校验：仅管理员；不含凭据；maxAutoRevisions 固定 3。

成功：HTTP 200，`{ data: Config, meta: { requestId, replayed } }`。data 字段：

| 字段             | 类型     | 含义                                                |
| ---------------- | -------- | --------------------------------------------------- |
| version          | number   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| accountId        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| profile          | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| tone             | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| forbiddenTopics  | string[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| rules            | object[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| modelRef         | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| promptVersion    | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| toolVersion      | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| maxAutoRevisions | 3        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| updatedBy        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| updatedAt        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：config.read。验收：AC-08、AC-10（关联设计，不表示已验收）。

## updateConfig

`PUT /api/v1/config` — 保存完整配置新版本。

权限：admin。

前置条件与业务校验：仅管理员，版本匹配，服务端追加版本；运行尝试保留快照；基础规则变化须重验现有审核/批准，不满足则 A06，发布入口使用当前规则。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段                  | 必填 | 类型     | 校验                                    |
| --------------------- | ---- | -------- | --------------------------------------- |
| expectedVersion       | 是   | integer  | 最小 1；最大 9007199254740991           |
| profile               | 是   | string   | 最短 1；最长 4000                       |
| tone                  | 是   | string   | 最短 1；最长 1000                       |
| forbiddenTopics       | 是   | string[] | 最少项 0；最多项 100                    |
| rules                 | 是   | object[] | 最少项 0；最多项 100                    |
| rules[].id            | 是   | string   | 最短 1；最长 128；匹配 ^[A-Za-z0-9_-]+$ |
| rules[].description   | 是   | string   | 最短 1；最长 1000                       |
| rules[].deterministic | 是   | boolean  | 见业务前置条件                          |
| modelRef              | 是   | string   | 最短 1；最长 128                        |
| promptVersion         | 是   | string   | 最短 1；最长 128                        |
| toolVersion           | 是   | string   | 最短 1；最长 128                        |
| reason                | 是   | string   | 最短 1；最长 2000                       |

成功：HTTP 200，`{ data: Config, meta: { requestId, replayed } }`。data 字段：

| 字段             | 类型     | 含义                                                |
| ---------------- | -------- | --------------------------------------------------- |
| version          | number   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| accountId        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| profile          | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| tone             | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| forbiddenTopics  | string[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| rules            | object[] | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| modelRef         | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| promptVersion    | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| toolVersion      | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| maxAutoRevisions | 3        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| updatedBy        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| updatedAt        | string   | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：A06。审计：config.updated。验收：AC-05、AC-08、AC-10（关联设计，不表示已验收）。

## listExperiments

`GET /api/v1/experiments` — 离线实验摘要。

权限：admin / operator。

前置条件与业务校验：同团队；含失败样本/成本/限制；不推定多 Agent 必胜。

查询参数（未列字段拒绝）：

| 字段   | 必填 | 类型    | 校验             |
| ------ | ---- | ------- | ---------------- |
| cursor | 否   | string  | 最短 1；最长 512 |
| limit  | 否   | integer | 最小 1；最大 100 |

成功：HTTP 200，`{ data: Experiments, meta: { requestId, replayed } }`。data 字段：

| 字段       | 类型          | 含义                            |
| ---------- | ------------- | ------------------------------- |
| items      | Experiment[]  | 当前分页结果                    |
| nextCursor | null / string | 下一页不透明游标，null 表示结束 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-13（关联设计，不表示已验收）。

## runExperiment

`POST /api/v1/experiments` — 运行已配置离线实验。

权限：admin / operator。

前置条件与业务校验：冻结配置与数据集；独立实验执行上下文，无真实发布凭据/工具；结果仅 SimulationRecord，不能改实际任务发布状态。

请求头：Idempotency-Key 必填，16—128 字符；X-CSRF-Token 必填（已过期退出会话例外）。

JSON 请求体（未列字段拒绝）：

| 字段           | 必填 | 类型    | 校验                          |
| -------------- | ---- | ------- | ----------------------------- |
| configVersion  | 是   | integer | 最小 1；最大 9007199254740991 |
| datasetVersion | 是   | string  | 最短 1；最长 128              |
| offline        | 是   | true    | 见业务前置条件                |

成功：HTTP 202，`{ data: Experiment, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型                                          | 含义                                                |
| ----------------- | --------------------------------------------- | --------------------------------------------------- |
| id                | string                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status            | "completed" / "failed" / "running" / "queued" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| configVersion     | number                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| datasetVersion    | string                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| offline           | true                                          | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sampleCount       | number                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| failedSampleCount | number                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| quality           | null / number                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| cost              | null / number                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| durationMs        | null / number                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| limitations       | string[]                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| traceUrl          | null / string                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：须 Idempotency-Key；同键同请求重放原结果，同键不同请求 409；不同键仍校验资源唯一性。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：experiment.requested。验收：AC-13（关联设计，不表示已验收）。

## getExperiment

`GET /api/v1/experiments/:experimentId` — 实验摘要及 Langfuse 链接。

权限：admin / operator。

前置条件与业务校验：同团队。Langfuse 独立管理外链访问权限。

路径字段：`experimentId` 均必填，为 1—128 位不透明 ID，仅字母、数字、下划线、连字符；逐级校验对象同属团队/任务。

成功：HTTP 200，`{ data: Experiment, meta: { requestId, replayed } }`。data 字段：

| 字段              | 类型                                          | 含义                                                |
| ----------------- | --------------------------------------------- | --------------------------------------------------- |
| id                | string                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| title             | string                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| status            | "completed" / "failed" / "running" / "queued" | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| configVersion     | number                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| datasetVersion    | string                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| offline           | true                                          | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| sampleCount       | number                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| failedSampleCount | number                                        | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| quality           | null / number                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| cost              | null / number                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| durationMs        | null / number                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| limitations       | string[]                                      | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |
| traceUrl          | null / string                                 | 同名共享对象字段，见核心对象设计与 OpenAPI 完整结构 |

重复与并发：只读，可重试；分页使用不透明游标。

超时与失败：遵循 [统一故障协议](api-contract.md#故障与冲突协议)；发布相关写入不自动重发。错误体始终为 ApiError；所有未满足前置条件的操作保持业务原状态。

转换：无业务状态转换。审计：访问日志。验收：AC-10、AC-11、AC-13（关联设计，不表示已验收）。
