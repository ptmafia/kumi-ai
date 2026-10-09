# 新建 Agent（方案 B）实现计划

设计：`docs/superpowers/specs/2026-10-09-agent-create-design.md`。分支 `feat/agent-create`。每个任务先写测试再实现；任务完成即提交（`git commit -m … -- <精确路径>`）。

## T1 头像数据与校验（服务端 + 共享）
- `shared/agent-avatar.ts`：类型、图标名单、表情判断、data URL 解析（类型签名、宽高）、`avatarInitial`。
- `shared/types.ts`：`AgentConfig.avatar?`。
- `server/store.ts` `agentSchema.avatar`（superRefine 调共享校验）；`server/api.ts` 请求体上限 400 KB。
- `server/resource-summary.ts`：去掉 `avatar.data`。
- 内置助手写 `{ type: "icon", value: "bot" }`（`server/integrations/assistant.ts`、`server/engine/apps/creation.ts`）。
- 测试 `tests/agent-avatar.test.ts`：类型 / 大小 / SVG / 不符；摘要；历史版本与回滚（经 API）。

## T2 AgentAvatar 与 18 处调用
- `src/components/AgentAvatar.tsx` 新 API（name / color / avatar / gone）、回落规则；`agentAvatarProps`。
- 15 个文件的调用；search.ts、mentionAgents.ts、useConversation.ts、Transcript.tsx 带上头像。
- 测试：静态渲染（图片、2xs 回落、表情、图标、首字、gone）。

## T3 起草服务
- `shared/agent-draft.ts`：结果类型、能力目录规则 `allowedCapabilities`（前后端共用）、示例场景键。
- `server/engine/agent-draft.ts`：目录、提示词、工具 schema、调用（强制工具 + 回退）、解析、校验与过滤、语言、重试、用量、限频、审计；`server/api.ts` 路由；`shared/audit.ts` 标签；指标。
- 测试 `tests/agent-draft.test.ts`（脚本化模型）：重试、越界过滤、zh/en/ja、注入、无模型 409、限频 429、审计用量、权限。

## T4 新建页
- `src/features/agents/create/`：`AgentCreatePage`、`DescribeStep`、`DraftCard`、`CapabilityPicker`、`examples.ts`、`createModel.ts`（纯函数：卡片状态 ↔ AgentDraft、校验、是否改过）。
- 路由：`#/agents/new` → 新页面；编辑器去掉新建分支（saveFlow / debug 的新建交接改为「创建后聚焦试用」）。
- 测试：`tests/agent-create.test.ts`（纯函数 + 静态渲染）。

## T5 头像弹层
- `src/features/agents/avatar/`：`AvatarPicker`（三页签）、`crop.ts`（纯函数）、`encode.ts`（canvas）、`emoji.ts`（表情、图标、三语关键词）。
- 测试：crop 数学、静态渲染、文件校验。

## T6 编辑页 4 个页签
- `sections.ts` → 页签与字段映射；`AgentEditorPage` 用 Tabs；`BasicTab`、`CapabilitiesTab`（已添加列表 + 添加能力对话框 + 默认开启 + 子 Agent）、`AdvancedTab`（三组可折叠）、质量。
- 路由 `?tab=&focus=model`；demoNotice；FIELD_LABEL / 发布缺项文案；版本差异显示头像。
- 改测试：agent-editor、agent-capabilities、agent-runtime、agent-publish、agent-unsaved、routes、onboarding-model、builder-agents 等。

## T7 i18n、文档、走查
- en / ja 字典；`scripts/i18n-report.ts` 为空。
- `scripts/agent-create-walkthrough.mjs`；改 `scripts/ui-walkthrough.mjs` 等依赖旧表单的走查。
- README、API、DATABASE、ARCHITECTURE、ui-patterns；spec 实现记录（实测数字、截图）。

## T8 收尾
- 合并 main；tsc 0；i18n 空；sqlite / pg / mysql 全部 0 失败；build；全部走查通过。
