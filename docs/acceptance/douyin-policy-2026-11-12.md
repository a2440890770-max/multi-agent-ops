# Content / Review 共享平台规范接入

2026-11-12，Asia/Shanghai。用户提供 douyin-policy 并确认作为 Content/Review 共用平台规范，随后明确同意放入 `agent/share-skills/douyin-policy/`。

## 交付

原始 SKILL.md 与 references/rule-summary.md 从用户指定目录逐字节复制，保留名称和内容；未复制 .DS_Store，未修改源目录。旧 douyin-image-text-review 占位入口移除，旧读取函数名作为兼容别名保留；历史契约仍接受旧名称的规范元数据。

两模块统一通过 `agent/src/agents/shared/douyin-policy.ts` 读取并预加载完整正文与摘要。版本采用整个交付文本的 SHA-256，参考摘要单独变化也会改变版本；缺文件或入口/摘要无效则失败，不退回占位。Content 元数据记录 name=douyin-policy、standardsStatus=provided；provided 表示已加载，不表示规则已重新联网核验、内容通过审核或已人工批准。

Review 工厂创建时冻结实际规范版本，并将独立副本传给装配器，结果提交前按该版本校验。Content 保持五个写作 Skill 按需读取，平台规范单独默认加载。Prompt/定义版本更新为 content-v2 / content-definition-v2 和 review-d10-v2 / review-definition-d10-v2。

平台规范用于风险检查；事实引用、策划契约和输入明确要求继续核对。保持原有模型工具与 JSON 输出范围：不因 Skill 中的联网核验、直接提问、风险表或改写示例而新增权限或改写最终结构。不对未提供的成品图、视频、音频、评论等声称已检查。需当前官方规则才能判断的实质问题交由宿主处理。

## 验证

Agent 测试 185 项全部通过；构建后的政策、Review、Content 及 Skill 测试 29 项通过。新增检查覆盖两个 Agent 加载相同全文、正文与摘要的摘要版本、参考摘要修改后的版本变化、无效输入失败及版本副本隔离；既有结果篡改检查覆盖规范状态不能被装配器降级。

共享测试、契约检查、全项目类型检查、Agent 构建及本次代码的 ESLint/格式检查均通过。通用 Skill 校验器对复制后的 douyin-policy 检查通过，原始两文件逐字节复核一致。

没有调用付费模型、重新抓取官方平台规则、修改业务数据或接通 Supervisor / Content / Review 真实运行链。规则摘要中的来源及检索日期来自用户提供的文件，本次验证针对加载与接入行为。
