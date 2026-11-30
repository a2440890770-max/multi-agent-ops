# 搜索线索跟进与空 Skill 占位

用户要求搜索后继续读取文字正文、由专门 Skill 总结；视频交给视频 Skill，并明确要求两个 Skill 内容先留空。

## 当前交付

- 新建两个零字节 `SKILL.md`：`agent/skills/text-content-extraction/`、`agent/skills/video-content-extraction/`。不编写方法、不注册为已加载 Skill、不生成替代总结。
- 每次 WebSearch 返回来源去重后的 followUp 队列。宿主收尾时检查真实调用记录；有可读文字命中和剩余读取额度时，要求同一子会话继续 WebFetch。原文仍按现有正文契约保存，不返回 report。
- 视频 URL 或实际解析出的 video/mixed 页面标记待视频 Skill；文本正文标记待总结。读取失败、权限阻止、额度耗尽均保留来源和原因，不虚称已读完。
- 修复已有宿主材料却允许空 materialIds 的验收缺口；格式纠正提示返回真实材料 ID，仍不能调用资料工具。线索跟进与格式纠正使用不同分支。
- Supervisor 不应自行排除用户未排除的第三方测评、用户评论和社区讨论。原文维持 ready_for_extraction 边界，不直接传给 Content。
- registry 材料记录增加可选 contentKind。没有新增表、数据库列或迁移，不修改历史执行、不重新运行付费任务。

## 当前边界

实际总结和视频 Skill 执行等待用户提供内容后接入；填入空文件本身不会自动启用。生产媒体工具仍未开放，不声称已经下载、转写或观看视频。小红书与短链接类型需要实际页面证据；读取失败保留限制。现有读取次数、响应大小、超时限制仍生效。

版本：Research Prompt research-followup-v5、定义 research-definition-followup-v6、网页策略 research-web-followup-v3、Supervisor Prompt supervisor-followup-v6；GitHub README Skill 维持 2.1.0。

## 验证

离线测试覆盖十条文字线索全部跟进、重复搜索去重、文字/视频分流、混合页面类型登记、失败/限额/README 范围限制、收尾后继续读取与格式纠正禁用工具的区分，以及生产 Research → 回调提交 → Supervisor 原文交接。生产测试断言完整正文保留、report 不存在、两个未提供 Skill 不记为已加载、视频保留未解读状态、空清单被拒绝。测试使用固定传输与模型消息，没有真实模型费用或业务库写入。
