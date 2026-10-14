# 单一主助手 Kumi 设计

日期：2026-10-12　状态：**已定稿**（方案由用户逐条确认；2026-10-12 追加两条：入口按钮改为「动作 + 对象」、弱化 Agent 创建。确认后直接执行，三批连续做完再统一验收；系统未上线，不做向前兼容）

分支 `feat/single-assistant`（worktree `/Users/nathan/Downloads/kumi-single`，从 main `fa6ff3cb` 拉出）。实施计划：`docs/superpowers/plans/2026-10-12-single-assistant.md`。

相关：[会话里 @ 点名 Agent](2026-10-08-at-agent-design.md)（本设计复用它的「这一条由它回答」）、[本体](2026-10-10-ontology-design.md) / [本体 P1](2026-10-11-ontology-p1-design.md)（绑定、构建助手、自动规则、评审）、[应用创建](2026-10-07-app-creation-design.md)、[系统集成](2026-10-07-integrations-design.md)、[评估](2026-10-07-agent-eval-design.md)、[计费](2026-10-11-billing-design.md)、[个人记忆](2026-10-12-personal-memory-design.md)（`feat/memory-auto` 分支）、`docs/ARCHITECTURE.md`「工作空间资产：按意图检索与读取」（`feat/assets-intent` 分支）。

评审标准：是否最大化用上 pi-agent-core harness 的能力；可用好用优先——按真实首次使用旅程验收。

---

## 0. 一句话结论

每个工作空间自带一个主助手 **Kumi**：首页、新会话、搭建本体 / 应用 / 数据接入都直接和它说话，它按**发起人自己的权限**取用全部本体、资产、技能、连接和个人记忆。原来的自建 Agent 名字不变，退居为**有固定范围、权限和指令的专用 Agent**，主要由自动规则、应用和「把这套做法存成 Agent」**自动生成**，不再是用户上手要先建的东西。

技术上 Kumi 是工作空间里一行**系统 Agent**（固定、不可删、配置来自「工作空间设置 → Kumi 助手」，工具与范围在每次运行开始时按发起人的权限动态算出），所以会话、运行、评估、计量、点名、审计全部沿用以 `agentId` 为键的现有模型，不改表结构的主干。

---

## 1. 概念三层

| 层 | 是什么 | 谁建 | 能用什么 | 写操作 |
|---|---|---|---|---|
| **Kumi** | 每个工作空间自带的主助手 | 系统自动建，一个工作空间一个，不能删 | 发起人有权限的**全部**本体、资产、技能、连接；发起人的个人记忆；按意图取用 | 每次都要确认，不能设成自动执行 |
| **Agent** | 专用助手（名字不变）。说明行：「有固定范围、权限和指令的专用 Agent，用于自动规则、应用和团队流程」 | 主要自动生成（§6）；编辑者及以上可改；成员可用 | 「范围」页签里固定的本体 / 资产 / 连接 | 可以在范围内设自动执行与评审线 |
| **搭建能力** | 本体搭建、应用制作、数据接入。内部叫「搭建模式」 | 不是实体：Kumi 按用户意图进入 | 搭建专用的提示、规则与工具 | 照搭建流程原有的确认卡 |

用户可见文案里不出现「构建助手」；三个构建助手不再在任何列表里出现。

**弱化 Agent 创建（2026-10-12 追加，优先）**：侧栏不再有 Agent 入口；Agent 列表是「连接与能力」里的一个页签（Agent 是一种能力）；没有醒目的「新建 Agent」按钮，也没有手动表单式新建流程；首页、会话、本体收尾、落地页、README 第一次使用里都不引导用户建 Agent。

---

## 2. 现状（2026-10-12，main `fa6ff3cb`）

### 2.1 首页如何选 Agent

| 位置 | 现状 |
|---|---|
| `src/features/home/HomePage.tsx` | `agents = resources.filter(kind==="agent" && canStartWith)`；`pickAgent()` 选默认；标题下「选一个 Agent，告诉它你想完成什么」；「开始新会话 · 和 [X ⌄] 聊」的 `AgentPicker` 是唯一切换处；发送时 `POST /sessions { agentId }`；`writeLastAgent()`；开场问题取 `agent.data.starters`（≤4）；没有 Agent 时空状态「先创建一个 Agent」 |
| `src/features/home/lastAgent.ts` | `pickAgent(agents, { routeAgentId, lastAgentId, recommendedAgentId, builderIds })`：路由 → 上次 → 团队推荐 → 第一个真模型的已发布 → …；构建助手排除 |
| `src/features/home/AgentPicker.tsx`、`agentPickerModel.tsx` | 「最近用过」`recentAgentIds`、「团队常用」`popularAgentIds`（bootstrap，`server/recommend.ts`） |
| `src/app/NewConversationButton.tsx` | `go({ name: "home" })`，不带 Agent |
| `src/app/builderAgents.tsx` / `shared/builder-agents.ts` | `BUILDER_SETTING_KEYS = ["appBuilder","integrationBuilder","ontologyBuilder"]`，`builderAgentIdsOf(settings)`：首页默认、@ 点名、质量概览、起草能力目录、子 Agent 勾选、「绑定到 Agent」等按这份名单排除 |
| `shared/types.ts` Bootstrap.settings | `appBuilder? / integrationBuilder? / ontologyBuilder?: { agentId, starters? }`；`recommendedAgentId`、`popularAgentIds`、`recentAgentIds`；`agentRuns7d`、`agentLastUsed` |
| 三个构建助手的建法 | `server/ontology/assistant.ts` `ensureOntologyAssistant`（`REQUIRED = { ontologyCreator, integrationCreator }`，`ASSISTANT_PROMPT`，`mergeStarters`）；`server/integrations/assistant.ts`（`integrationCreator`）；`server/engine/apps/creation.ts`（`appBuilder`，`BUILDER_PROMPT`，`startCreation`） |

### 2.2 会话、运行与 agentId 的耦合

- `sessions.agentId`（`SessionRow`）是会话的主 Agent；`POST /sessions`（`server/api.ts` ~1340）要求 `agentId`，校验 `requireAgentScope`、草稿只有编辑者能用；`createSession(ctx, agentId, name, o)`（`server/engine/sessions.ts:459`）。
- `runWithHarness(ctx, agentId, sessionId, input)`（`server/engine/wiring.ts:538`）：`agentId !== session.agentId` 即「@ 点名，这一条由它回答」（`assertMentionable`）；`runs.agentId` 记实际回答者（迁移 `1758000029100-RunAgent`），`runs.snapshot = JSON.stringify(agent)`；自动规则会话 `automationCapped`。
- `driveKumiRun`：`ToolContext { agentId, chain:[agent.id], userText … }`；技能 `cfg.skillIds` + `builtinSkillsFor(ctx,cfg)`、MCP `cfg.mcpIds`、沙箱 `cfg.sandboxTools`；`compileAllTools(tc)`；`compileSubToolsets`（`subAgentIds`）；harness 的模型目录按 `extraAgents` 注册。
- `server/engine/tools.ts` `compileTools`：`memoryCfg = resource(tc.agentId)` 决定记忆工具、集成动作（`integrationIds`，每次调用复核 `agentCfg.integrationIds`）、本体（`loadAgentOntology(cfg)` 读 `cfg.ontology.ids`）、`compileAppBuilderOntologyTool`（`appCreator` 且没绑本体时给全部已发布本体的只读 `describe_ontology`）、本体动作 / 导入 / 构建（`ontologyCreator`）/ 提议 / 规则工具、`call_agent`。MCP 工具每次调用复核 `agentCfg.mcpIds`。
- `server/engine/harness.ts` systemPrompt 回调（~480–506）：`agentMemories(c, a.id)`（工作空间共享 + 本 Agent 的本人记忆）、子 Agent 名单、`ontologySummary(rec.tc.ontology)`，调 `buildSystemPrompt`。
- `server/runtime.ts` `buildSystemPrompt(cfg, skills, memories, subAgents, sandboxSkills, mention, ontologySection)`：注释称「四段拼接」——**Agent 自身指令 `cfg.prompt` + 运行约束防注入 + 技能目录 + 记忆注入**，之后按开关追加 `<ontology>`、沙箱、Solo、子 Agent、点名两节。

### 2.3 本体绑定

- 绑定存在 Agent 上：`AgentConfig.ontology?: { ids (≤5), actions }`（「资产只通过 @ 给 Agent」的唯一例外）。没有单独的绑定表。
- `server/ontology/defs.ts:281` `boundAgents(ctx, ontologyIds)` 扫 Agent 配置；用于本体详情 `boundAgents`、发布影响（`publish.ts:395`）、规则（`rule-tools.ts:129`、`rule-routes.ts:72`、`rule-respond.ts:147`）、模板（`templates/apply.ts:293`）、转让 / 删除计数。
- `server/ontology/tools.ts:100` `loadAgentOntology(ctx, cfg)` → `loadRuntime(asUser(ctx), { ids, actions })`；系统提示词 `<ontology>` 摘要 `server/ontology/summary.ts` `ontologySummary`，预算 `SUMMARY_TOKEN_BUDGET = 3000`。
- 构建收尾：`server/ontology/build/links.ts` `ontologyLinks`（含 `bind: ?open=bind`）与 `wrapUpText(o, { upToDate, bound })`——引导「绑定到 Agent（就地选择框，可以新建）」；`server/ontology/checks.ts:244` `run_ontology_checks` 的 `next`；`ontology-builder/SKILL.md` 第 12 条同样写「引导绑定 Agent」。
- 界面：`src/features/ontology/BindAgentDialog.tsx`、`tabs/OverviewTab.tsx`（主按钮「绑定到 Agent」→「去问问题」）、`OntologyPage.tsx`；集成侧 `connections/integrations/BindAgentsDialog.tsx`、`IntegrationDrawer.tsx`、会话里 `IntegrationCard.tsx`。
- 评估：`server/ontology/benchmark.ts` 用 `ontologyBuilder.agentId` 跑基准问题。

### 2.4 其他依赖 agentId 的地方

| 功能 | 现状 |
|---|---|
| 自动规则 | `shared/ontology/rules.ts` 响应 `{ agent, ask }`（「请「X」分析」）；`rule-respond.ts` `sessionAgent()`：指定的 Agent → 绑定了本体的 → 本体构建助手（没有就 `ensureOntologyAssistant`）；`createRuleSession(kind:"automation", approvalMode:"ask")` |
| 应用 | `server/engine/apps/agents-capability.ts`：`install.agentBindings[slot]` → `createSession(kind:"app")` → `runWithHarness`；应用创建 `creation.ts` 用应用构建助手 |
| 评估 | `server/evals/routes.ts` `agentId` 必填（`requireAgentScope`）；`records.ts` 从 `runs.snapshot` 取 id；`EvalPolicyRow.agentId`（抽样策略按 Agent） |
| API Key | `ctx.agentScope` + `requireAgentScope`（`server/store.ts:189`） |
| 子 Agent | `call_agent`（`tools.ts`，`subAgentIds`，`checkLineage`） |
| 计量 | `usage_events.agentId`、`runs.agentId` |
| 示例数据 | `server/seed.ts` `createWorkspace` 建示例技能 / 工具与示例 Agent「落地页诊断助手」（`shared/example-content.ts` `EXAMPLE_AGENT`） |
| 起草 | `POST /agents/draft`（`api.ts:1240`）→ `server/engine/agent-draft.ts` `draftAgent()`（:874，能力目录排除构建助手 `builderIds` :869，`clampPermissions` :378，计量 source `draft`）；页面 `AgentCreatePage` |
| 存储与删除 | Agent 是资产（`assets` kind=agent）+ 明细表 `asset_agents.config`（JSON）；建 / 改走 `POST/PUT /resources`，新建一律草稿，发布 `POST /agents/:id/publish`；删除 `DELETE /resources/:id` 要 `manage`，`assertUnreferenced`（`server/assets/api.ts:25`，被本体使用时 409「请先在 {names} 中解除绑定」），然后 **`onPurge("agent")`（`server/assets/hooks.ts:61-97`）会删掉这个 Agent 的全部会话和记忆**——迁移必须先改会话归属再删行 |
| 公开 API | `POST /agents/:id/runs`（`api.ts:1828`，建 `kind:"api"` 会话）；`POST /sessions/:id/runs` 可带 `agentId`（点名，:1584/:1636）；API Key 表 `api_keys.agentIds` |
| 应用发布 | `publish_app`（`tools.ts:2475-2499`）把每个 Agent 插槽默认绑到**发布它的 Agent**（`toolContext.agentId`），再 `autoInstallForCreator`——Kumi 做应用时会把插槽绑给 Kumi，必须改（§5.3） |
| ask_user 搭建规则 | `server/engine/cards/ask-user.ts:239-268`：`builder = cfg.ontologyCreator === true` 时 `repairDecisionForm`、`buildStepOf`、`decisionNumberRefusal`（`server/ontology/build/session-build.ts:87`） |
| 计量来源 | `server/billing/meter.ts:223` `sourceOfRun(kind, agentId, builderIds)`：构建助手的运行记 `builder` |
| 构建步数 | `shared/ontology/build/progress.ts`：`BUILD_STEPS` 11 步（0–10，止于「评审」）、`SCRATCH_STEPS` 8 步（0–7，止于「检查与发布」） |

### 2.5 侧栏、Agent 页与入口数约束

- `src/app/sidebarNav.ts` `teamNav(role)`：Agent、连接与能力（编辑者以上）、本体、资产库、评估。
- `src/app/routes.ts`：`AGENT_TABS = ["basic","capabilities","advanced","quality"]`；`SETTINGS_TABS = ["models","members","billing","usage","api-keys","publish","sharing","audit","data"]`。
- `src/features/connections/model.ts` `TAB_LABEL = { tools, mcp, skills, memory, integrations }`。
- `tests/nav-paths.test.ts`：`SOURCE_SETTINGS` / `SOURCE_CONNECTIONS` 必须与界面一致；全站「A → B」路径每段都是真实名字。
- `scripts/billing-ux-count.mjs`：侧栏文件相对基线不能变（`sidebarSame`）；设置分区所有者 ≤ 基线 +2、成员 ≤ +1。
- `tests/sidebar-nav.test.ts:70` 断言侧栏顺序（…团队、Agent、连接与能力、本体、资产库、评估…）；`scripts/ontology-p1-ux-count.mjs` `EXPECTED`（:23-37）含「Agent 编辑页的本体控件 2 个」。
- 首次使用旅程 `scripts/ontology-journey-walkthrough.mjs`：J1–J13 加 J10d 共 14 段（README 记为 13 步），点击 1,2,1,2,0,3,6,2,5,4,7,4,3,1 约 41 次、9 个决定；J11 是「绑定到 Agent」（4 次点击、1 个决定）。脚本只打印步数，不断言。`ontology-scratch-walkthrough.mjs` W1–W9，W7 是绑定的 Agent 回答。
- 现有搭建入口文案（全部要换）：`OntologyPage.tsx:109`「让本体构建助手搭建」、`OverviewTab.tsx:127`「让构建助手搭建」/ :174「交给构建助手继续」、`TemplateDialog.tsx:216/275`、`NewScenarioDialog.tsx:96`「让构建助手从零搭建」、`IntegrationsTab.tsx:89`「用集成构建助手新建」、`IntegrationDrawer.tsx:140`「让集成构建助手接着完善」、`PublishDialog.tsx:213/236`、`CreateAppDialog.tsx:120`；打开函数 `openOntologyAssistant` / `openScratchAssistant`（`src/features/ontology/api.ts:126/132`）、`openIntegrationAssistant`（`connections/integrations/api.ts:113`）、`assistantLanding`（`assistantEntry.ts:8`）；服务端入口 `POST /ontology/assistant`（`ontology/routes.ts:69`）、`POST /integrations/assistant`（`api.ts:1073`）、`POST /apps/create`（`apps/routes.ts:111`）。
- 规则「请 Agent 分析」：`shared/ontology/rules.ts:22` `RuleThen { agent, ask }`；`rule-tools.ts:123` `defaultAgent()`、`normalizeThen()`；`rule-respond.ts:450` `analysisAgent()` 要求 Agent 绑定了规则的本体；前端开关 `src/features/cards/bodies/ontologyRuleModel.ts:81-84`。界面上现在叫「请 Agent 分析」，本设计改名「交给 AI 分析」。

### 2.6 进行中的两个分支（只读其提交）

| 分支 | 对提示词与 AgentConfig 的改动 | 与本设计的衔接 |
|---|---|---|
| `feat/assets-intent`（`/Users/nathan/Downloads/kumi-assets`，提交 `69d622a1` + 未提交的应用侧） | `AgentConfig.workspaceAssets?: boolean`（默认开，`!== false`）；`buildSystemPrompt` 末尾追加 `WORKSPACE_ASSETS_SECTION`；工具 `search_assets` 取代 `search_references`，`read_reference` / `query_table` 扩到发起人有查看权限的资产；`before_run` 钩子 `createAssetHintsBeforeRun`（隐藏消息 `kumi.asset_hints`，≤5 条 / 600 字）；新文件 `server/engine/workspace-assets.ts`；`accessNow()` 每次调用重读 Agent 配置；无迁移 | Kumi 的有效配置写死 `workspaceAssets: true`；`accessNow()` 读到的是系统 Agent 行（真实存在，不会坏）。资产的「用到」出处直接取 `search_assets` / `read_reference` / `query_table` 的结果 |
| `feat/memory-auto`（`/Users/nathan/Downloads/kumi-memory`，9 个提交至 `b8fd6263`） | AgentConfig 不变；harness systemPrompt 回调里 `buildSystemPrompt(...) + personalMemoryPrompt(runId)`（「## 关于用户（个人记忆）」≤1500 字 / 30 条，每次请求现读）；`before_run` 钩子 `createChatHistoryBeforeRun`（`kumi.chat_history`）；`addPersonalMemoryTools` 在 `memoryEnabled === true` 且 `runEligibility` 时包装 `search_memory / remember / forget_memory`；迁移 `1758000056000-PersonalMemory`；设置页签 `personalization` | Kumi 的有效配置 `memoryEnabled: true, memoryWrite: true`，个人记忆自动生效；`runEligibility` 按会话 kind 与所有者判断，不看 Agent，不用改。「用到：记忆·Z」取注入的个人记忆条目与 `search_memory` 结果。本设计的迁移排在 `1758000057000` |

两者都改 `harness.ts` systemPrompt 回调、钩子列表、`tools.ts` `compileTools`、`shared/types.ts`；本分支**在两者合并进 main 之后再开工批 1**（计划 §0.3）。

---

## 3. 关键技术决定

### 3.1 Kumi 在数据层：系统 Agent 行（采用）

| | 系统 Agent 行（采用） | 虚拟（无行） |
|---|---|---|
| 会话 / 运行 / 评估 / 计量 / 审计 / API Key 范围 | 照用 `agentId`，不改模型 | 每处都要特判「没有行」 |
| `resource(ctx, agentId, "agent")` 的调用点（`compileTools`、MCP / 集成复核、assets 分支的 `accessNow`） | 都能读到 | 全部要改，漏一处就在运行中报 404 |
| `runs.snapshot`、评估回放 | 存的是**解析后的有效配置**，可复现 | 要另造快照 |

做法：

- 资产 kind 仍是 `agent`，`AgentConfig` 新增 `system?: "kumi"`。一个工作空间一行，id 记在工作空间设置 `settings.assistant.agentId`；`createWorkspace` 里建，服务启动时 `ensureKumiAgents()` 给缺的补建（与计费的 `ensureKumiConnections()` 同一做法，迁移里拿不到资产层）。
- 行上只存**不随用户变化**的部分：名字「Kumi」、头像、`prompt`（产品自带的 Kumi 指令，不给用户改）、`providerId / model`（来自设置的默认模型）、运行上限、`status: "ready"`。
- **保护**：`server/store.ts` 的删除、改名、改权限、`PUT` 配置对 `system` 行一律 403（「Kumi 是工作空间自带的助手，在「工作空间设置 → Kumi 助手」里调整」）；Agent 列表、@ 点名的 Agent 组、子 Agent 勾选、起草能力目录都排除它；权限：工作空间所有成员可用（查看者不能发起会话的规则不变）。
- **有效配置**：`resolveKumiConfig(ctx, row)`（新文件 `server/engine/kumi.ts`）在 `runWithHarness` 加载 Agent 之后、`driveKumiRun` 之前算出，按**发起人**的权限：
  - `skillIds`：发起人看得到的技能 − 设置里关掉的；内置技能照 `builtinSkillsFor`。
  - `mcpIds`、`integrationIds`：发起人看得到、可用的 − 设置里关掉的（集成动作按意图加载，§3.5）。
  - `ontology`：目录模式（§3.2），`actions` 为发起人能编辑的本体里的全部动作（每次确认）。
  - 固定：`memoryEnabled / memoryWrite / workspaceAssets / interactiveUi / artifactEnabled = true`，`soloMode = false`，`autoApprove = []`，`subAgentIds = []`，`sandboxTools` 跟平台执行服务。
  - `prompt` = 产品指令 + 「## 团队说明」（设置里的团队说明，≤4,000 字）。
  - 结果放进 `agent.data` 传下去，`runs.snapshot` 存的就是它；`compileTools` 等读 `resource(agentId)` 的复核点改为读 `tc.effectiveCfg ?? resource(...)`（一处 helper `agentCfgOf(tc)`），避免读到行上的空列表。
- **写操作每次确认**：`POST /sessions` 与会话设置里对 Kumi 会话的 `approvalMode` 只接受 `ask`（`sandbox` 只放开沙箱内命令，照现规则可选）；`solo` 拒绝。自动执行与评审线只在 Agent 上设。

### 3.2 Kumi 的本体范围：目录 + 按需描述

- 系统提示词 `<ontology_catalog>`（新，`server/ontology/summary.ts` `ontologyCatalog()`）：发起人看得到的**已发布**本体逐行列出——`id`、名称、公共 / 场景、一句话说明、类型数、触发词前 3 个。上限 40 行、约 800 tokens（40+ 本体时按「最近用过 → 触发词命中 → 名称」排序截断，末行写「另有 N 个，用 describe_ontology(query) 查」）。
- `describe_ontology(id | query)`：按需取一套本体的摘要，复用 `ontologySummary` 与 `SUMMARY_TOKEN_BUDGET = 3000` 上限；同一次运行里描述过的记进 `tc.ontologyInUse`。`query_objects / compute_metric / resolve_entity` 增加可选 `ontology` 参数，没给时用 `ontologyInUse` 里唯一的那套，多于一套时报「请指明用哪个本体」。公共本体（core）总在范围内。
- 只有公共本体 + 至多一个场景时，直接放该场景的完整摘要（省一次 describe）。
- **按意图选用**：沿用 P1 E3 的触发词匹配（`tc.userText`）给目录排序并在 `before_run` 加一行隐藏提示「这一条可能相关：场景·双 11 投放」；模型仍自己决定。多个场景都相关时先 `ask_user` 让用户选（单选卡，选项写场景名与一句说明）。
- **出处**：运行事件新增 `sources_used`（`server/engine/sources.ts` 汇总），每条 `{ kind: "ontology"|"asset"|"memory", id, name, version? }`；本体取自 describe / query / compute 的实际调用（带发布版本），资产取自 `search_assets / read_reference / query_table` 与 @，记忆取自注入的个人记忆条目与 `search_memory` 命中。回答上方一行「用到：本体·双 11 投放 v3　资产·10 月投放表　记忆·偏好平台口径」，点开是来源抽屉（本体版本链接、资产链接、记忆条目）。同类多于 2 个折叠为「本体·2 个」。

### 3.3 搭建模式：会话级模式标记 + 按意图加载技能

- **会话级标记**：`sessions.build`（JSON，可空）：`{ kind: "ontology"|"app"|"integration", target?: { id, name }, step, total, active, startedAt }`。`active=false` 后保留，用于会话列表标签「搭建 · 双 11 投放」。
- **进入**：Kumi 工具 `start_build(kind, target?)`（免确认）。入口按钮（§4.6）建会话时直接带 `build` 并预填意图，不经模型判断；对话里说「帮我搭」时由模型调用。
- **切换（同一次运行内生效，最大化用 harness）**：`start_build` 写会话标记、发 `build_mode` 事件，并通过运行注册表把这次运行的 lane `setActiveTools()` 加上该模式的工具；systemPrompt 回调每次请求按会话标记现取，所以**下一轮模型请求**就换成搭建提示。不新开会话、不新开 lane。
- **搭建提示与规则**：`server/engine/build-modes.ts` 注册表 `BUILD_MODES[kind] = { skill, prompt, tools, totalSteps, stepOf(progress), exit }`。
  - 提示词：迁移现有 `ASSISTANT_PROMPT`（本体，`server/ontology/assistant.ts`）、集成助手 `ASSISTANT_PROMPT`（`server/integrations/assistant.ts`）、`BUILDER_PROMPT`（`server/engine/apps/creation.ts`）的正文，放进系统提示词的「## 搭建模式：本体」一节（在团队说明之后、运行约束之前），日常问答的 `<ontology_catalog>` 在搭建模式下保留。
  - 技能：内置 `ontology-builder` / `integration-creator` / `app-creator` 的 SKILL.md 在进入时自动 `load_skill`（`tc.activated` 预置，发 `skill_loaded`），不再靠 `ontologyCreator / integrationCreator / appCreator` 开关。
  - 步数：本体 5 步由 `BUILD_STEPS`（11 步）/ `SCRATCH_STEPS`（8 步）映射，映射表放 `shared/ontology/build/progress.ts` `BUILD_PHASES`。
  - `ask_user` 的搭建规则（`cards/ask-user.ts:239-268`）门控从 `cfg.ontologyCreator === true` 改为「会话处于本体搭建模式」。
  - 计量 `sourceOfRun`：会话 `build.active` 时这次运行记 `builder`（不再按构建助手 id 判断）。
- 工具：`compileOntologyBuilderTools`、集成创建工具（`tools.ts:2209`）、应用发布工具的门控从「Agent 开关」改为「`agentCfgOf(tc)` 有开关 **或** 会话处于对应搭建模式」；Kumi 预先编译但不在 `activeTools` 里，进入模式时激活。
  - `ask_user` 规则沿用三个 SKILL.md 现有写法（一次一问、能给选项就给选项、做决定的卡片写后果）；搭建模式下 Kumi 的「写操作每次确认」与构建确认卡（本体变更清单、集成创建、发布）是同一张卡，不叠加。
- **页头**：「正在搭建本体 · 第 2/5 步」「正在做应用」「正在接入 Shopify」（`build.kind` + `target`）。本体 5 步按 SKILL 的 12 条归并：① 了解业务 ② 盘点数据 ③ 定类型与指标 ④ 接数据与导入 ⑤ 检查与发布；`get_build_progress` 结果映射到步数。页头右侧「结束搭建」。
- **退出条件**（任一）：发布成功后的收尾说完；用户点「结束搭建」或说「先到这」；模型调用 `end_build(summary)`；会话空闲 24 小时后下次发言前自动退出。退出后撤掉搭建工具与提示，回到日常问答；会话标签保留。
- **防串味**：搭建提示只在 `build.active` 时出现；日常提示里写明「需要搭建时调 start_build，不要在日常问答里改本体草稿」；搭建工具在模式外不在 `activeTools` 里，模型调不到。

### 3.4 @Agent：本轮由它来答，会话仍属于 Kumi（采用）

- 直接复用会话内点名（`2026-10-08-at-agent-design.md` 方案 a，`runWithHarness` 的 `mentioned` 分支）：这一条由被 @ 的 Agent 以它自己的范围、指令、模型回答，回答进主转录并署名；下一条没 @ 的仍由 Kumi 答。
- 首页的 `@` 选择器加回「Agent」组（与会话里同一个组件、同一份可点名规则）；首页 @ 了 Agent 时：建 Kumi 会话，第一条以该 Agent 的 id 发起运行。
- 不用 `call_agent`：那是 Agent 自己决定的委派，要绑定子 Agent、还要转述；本轮 Kumi 的 `subAgentIds = []`。

### 3.5 工具太多的对策

- 本体、技能、资产已经是「先给目录、按需读取」（`<ontology_catalog>` + describe、技能目录 + `load_skill`、`search_assets`）。
- **集成动作按意图加载**：Kumi 不再一次编译所有集成的全部动作。系统提示词给「## 可用的系统集成」目录（名称、一句说明、动作数）；新工具 `load_integration(name)` 激活该集成的动作工具（预编译、`setActiveTools` 增加，与搭建模式同一机制）。普通 Agent 不变（按绑定全部编译）。MCP 同样：目录 + `load_mcp(name)`。
- 搭建工具只在搭建模式里激活（§3.3）。

### 3.6 治理

- Kumi 读取的范围 = 发起人自己的权限（`resolveKumiConfig` 用发起人的 ctx，`asUser`；不走 `trusted` 放宽）。
- 自动规则、应用、API 发起的会话不用 Kumi 当主 Agent：规则用规则 Agent（§6 ①），应用用应用专属 Agent（②），API Key 默认不含 Kumi（API Key 的 Agent 范围选择器里 Kumi 显示为「Kumi（以创建 Key 的人的权限运行）」，要显式勾选）。
- 评估对象：Kumi（按工作空间设置的当前版本；`settings.assistant.version` 每次保存 +1，评估记录写版本号）或某个 Agent。评估运行以评估发起人的权限解析 Kumi 的有效配置。
- 审计：`assistant.settings.update`、`build.start / build.end`、`agent.generate`（自动生成，带来源：rule / app / conversation）。

### 3.7 数据处理（迁移，系统未上线，不做兼容）

迁移 `1758000057000-SingleAssistant`（结构）+ 启动时 `ensureKumiAgents()`（数据，幂等）：

| 现有数据 | 处理 |
|---|---|
| 每个工作空间 | 建 Kumi 系统 Agent 行，`settings.assistant = { agentId, teamNote: "", disabled: { skills: [], mcps: [], integrations: [] }, version: 1 }` |
| 示例 Agent「落地页诊断助手」 | 删除（`createWorkspace` 不再建它；存量按三语名称 + 引用示例技能识别）；先把它的会话改归 Kumi 再删行；示例技能与示例工具保留为工作空间能力 |
| 三个构建助手（`appBuilder / integrationBuilder / ontologyBuilder`） | **先**把它们的会话改归 Kumi（`sessions.agentId` 直接更新，否则 `onPurge("agent")` 会连会话一起删），**再**删行与设置键；会话，并按来源写 `sessions.build = { kind, active:false }`（会话列表显示「搭建 · …」）；`runs.agentId` 保持历史值 |
| 绑定了本体的 Agent、自动规则和应用引用的 Agent | 都归为普通 Agent；原来的 `ontology` 绑定、集成 / MCP / 技能勾选变成它的「范围」（同一份字段，§6.5） |
| 指向构建助手的自动规则（「请本体构建助手分析」） | 生成规则 Agent（§6 ①）并改指向它 |
| 应用 `agentBindings` 指向构建助手 | 生成应用专属 Agent（§6 ②）并改指向它 |
| 评估记录 / 抽样策略指向构建助手 | 删除（`eval_runs / eval_results / eval_policies` 不在 purge 钩子里，迁移显式删；基准问题评估改为对象 = Kumi） |
| `sessions` | 新列 `build`（TEXT，可空） |

---

## 4. 交互

### 4.1 首页 / 新会话

```
┌──────────────────────────────────────────────────────────────┐
│  下午好，Nathan                                               │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ 问 Kumi…                                                │  │
│  │                                                        │  │
│  │ 📎  @            推理 ⌄   确认方式：每次确认       ➤   │  │
│  └────────────────────────────────────────────────────────┘  │
│  试试                                                         │
│  ┌───────────────────────┐ ┌───────────────────────┐         │
│  │ 双 11 各渠道 ROAS（平台口径）│ │ 上周新客复购怎么样？   │         │
│  └───────────────────────┘ └───────────────────────┘         │
│  ┌───────────────────────┐ ┌───────────────────────┐         │
│  │ 接着做：10 月投放复盘    │ │ 帮我搭一个分析投放的本体│         │
│  └───────────────────────┘ └───────────────────────┘         │
└──────────────────────────────────────────────────────────────┘
```

- 没有 Agent 选择器、没有「和 X 聊」、没有「先创建一个 Agent」空状态。标题下说明行删掉。
- 「试试」（≤4 条）由 `GET /home/suggestions` 生成：已发布本体的基准问题 / 推荐问题（按最近用过的本体排序，至多 2 条）、最近 7 天自己的会话「接着做：<会话名>」（至多 1 条）、工作空间没有已发布本体时「帮我搭一个分析投放的本体」。纯规则生成，不调模型。
- `@`：「Agent」「资产」两组；选了 Agent 后输入框开头是「↪ 投放分析 ×」，发送后这一条由它答。
- 查看者照旧不能发起会话。

### 4.2 会话里的出处与搭建页头

```
┌ 双 11 投放复盘                    正在搭建本体 · 第 2/5 步  [结束搭建] ┐
│                                                                  │
│  你：帮我搭一个分析双 11 投放的本体                                 │
│                                                                  │
│  Kumi                                                            │
│  用到：本体·公共本体 v4   资产·10 月投放表   记忆·偏好平台口径   ⌄    │
│  我先盘点一下你已经接通的数据……                                    │
│  ┌ 选一个：这些数据先用哪边的口径？ ───────────────┐               │
│  │ ○ 平台口径（Meta 后台）  ○ 归因口径（GA4）        │               │
│  └──────────────────────────────────────────────┘               │
└──────────────────────────────────────────────────────────────────┘
```

- 「用到：」一行在回答正文上方，`ink-3` 小字，点开右侧来源抽屉；没有用到任何来源时不显示。
- 被 @ 的 Agent 回答时，署名是该 Agent，「用到」照常显示（它的范围内）。
- 搭建模式的页头标签替代原来的「与 X」位置；日常会话页头只有会话名。
- 会话菜单「⋯」里有「存成 Agent」（二级菜单，§6 ③）。

### 4.3 会话列表

```
最近
  双 11 投放复盘            搭建 · 双 11 投放
  10 月投放复盘
  Shopify 接入              搭建 · Shopify
```

### 4.4 本体建好就能问

- 收尾（`wrapUpText` 重写）：「已发布，现在就可以问」+ 3 个建议问题（取本体的基准问题里能回答的前 3 道，`ask_user` 风格的可点选项，点了直接作为下一条消息发出，同时退出搭建模式）。
- 不再有「绑定到 Agent」链接、`?open=bind`、`BindAgentDialog`、概览主按钮「绑定到 Agent」。概览主按钮发布后为「去问问题」→ 打开 Kumi 新会话并预填一道基准问题。
- 本体页原「绑定的 Agent」→ 只读的「限定使用它的 Agent」（列出范围里有这套本体的 Agent，点名字进 Agent 编辑页的「范围」页签）。

### 4.5 侧栏与 Agent 的位置（弱化 Agent 创建）

```
团队
  本体
  资产库
  连接与能力      → 页签：Agent · 工具 · MCP · 技能 · 记忆 · 系统集成
  评估
应用
最近
```

- 侧栏「团队」：本体、资产库、连接与能力、评估。不再有 Agent 入口。「连接与能力」对所有角色可见（成员能看、能用 Agent；页签内的编辑按钮按角色显示；原来「只给编辑者以上」的过滤改为页签级）。
- 「连接与能力 → Agent」页签：
  - 说明行：「有固定范围、权限和指令的专用 Agent，用于自动规则、应用和团队流程」。
  - 空状态：「Agent 会在你建自动规则、做应用，或在对话里让 Kumi 存成 Agent 时自动生成」。
  - 右上只有一个次级按钮「让 Kumi 新建」（编辑者以上）：打开 Kumi 新会话，预填「帮我新建一个 Agent，用来…」，光标停在末尾。没有表单式新建流程（`AgentCreatePage` 删除，`#/agent/new` 改为同一跳转）。
  - 每行显示来源：「自动规则 · 预算超支提醒」「应用 · 投放日报」「对话 · Nathan」「迁移」。
- Agent 编辑页（`#/agent/:id`）保留，页签：基本、**范围**、能力、高级、质量（`AGENT_TABS` 加 `scope`，放第 2 位）。

### 4.6 入口按钮：动作 + 对象（2026-10-12 追加，取代「用 AI 搭建」）

Kumi 里搭建只能由 AI 完成，「用 AI」是冗余修饰。点了都直接打开 Kumi 对话、进入搭建模式、预填一句意图；说明行统一：「告诉 Kumi 你要分析什么，它会一步步问你」（应用：「告诉 Kumi 你要做什么，它会一步步问你」；接入：「告诉 Kumi 你要接哪个平台，它会一步步问你」）。

| 位置 | 按钮 | 预填 | 搭建模式 |
|---|---|---|---|
| 本体页（空状态主按钮、页头） | 新建本体 | 帮我新建一个本体 | ontology |
| 本体页场景区 | 新建场景本体 | 帮我新建一个场景本体，用来分析 | ontology（`target.layer = scenario`） |
| 应用页 | 新建应用 | 帮我新建一个应用 | app |
| 连接与能力 → 系统集成、本体数据接入清单 | 接入数据 | 帮我接入数据： | integration |

营销起步模板仍是本体空状态的次要入口（「用营销起步模板开始」），套完后同样落到 Kumi 会话的搭建模式第 3 步。

### 4.7 工作空间设置 → Kumi 助手

```
Kumi 助手
  团队说明                                    [ 多行文本，≤4,000 字 ]
  说明：每次对话 Kumi 都会先读这段，相当于团队的自定义指令。
  默认模型                                    [ Kumi 模型 · 标准档 ⌄ ]
  可用的连接与技能（默认全开）
    系统集成   ☑ Shopify  ☑ Meta Ads  ☑ GA4
    MCP        ☑ Notion
    技能       ☑ 活动简报  ☑ 创意评审 …
  写操作：每次都要你确认（不能改；需要自动执行时建 Agent 并在它的「范围」里设）
                                                             [保存]
```

- 所有者可改，其他角色只读可见（设置分区所有者 +1、成员 +1，在 `billing-ux-count` 的上限内；与个人记忆的「个性化」合并后所有者 +2）。
- 个人层面的「个性化」记忆由 `feat/memory-auto` 提供，这里不重复。

---

## 5. 交互流程

### 5.1 首次使用旅程（营销人员）

1. 注册 → 首页「问 Kumi…」。
2. 说「帮我搭一个分析投放的本体」（或点「试试」）→ Kumi `start_build("ontology")`，页头「正在搭建本体 · 第 1/5 步」。
3. Kumi 问业务类型、用哪个已接通的广告账户（提问卡）→ 套模板 → 本体变更确认卡 → 写进草稿。
4. 缺 Shopify：同一对话里接入（集成创建确认卡 → 去连接 → 回到会话「连好了」）→ 套数据包 → 变更确认。
5. 上传营销活动清单 → 预览 → 导入确认；分组规则（双 11）在对话里提出 → 确认。
6. 检查 → 发布确认卡（含待处理条目）→ 发布。
7. 「已发布，现在就可以问」+ 3 个问题 → 点一个 → 退出搭建模式，带「用到」的回答。
8. 同一会话追问 → Shopify 实时数据。

全程不出现「Agent」「绑定」，不跳页（除第三方授权）。

### 5.2 自动规则「交给 AI 分析」

建规则时选「交给 AI 分析」（原「请 Agent 分析」改名）→ `normalizeThen()` 不再取「绑定了本体的 Agent」，→ 服务端 `generateRuleAgent(rule)`：名称「<规则标题> · 分析」、范围 = 规则的本体 + 规则涉及的动作、指令 = 规则的「要求」+ 规则 Agent 模板、自动执行默认关；规则卡上写「由「X」分析（自动生成，可在「连接与能力 → Agent」里调整）」。用户不需要选 Agent。

### 5.3 应用要调 AI

应用清单声明了 Agent 插槽时，发布时 `publish_app` 不再把插槽默认绑给发布它的 Agent（Kumi 不能当应用的回答者），改为 `generateAppAgent(app, slot)`：名称「<应用名> · <插槽名>」、范围 = 应用声明的本体 / 表 / 集成、指令来自清单的插槽说明；授权页显示「自动生成」，可换成已有 Agent。

### 5.4 存成 Agent

对话里说「把这套做法存成 Agent」，或会话菜单「⋯ → 存成 Agent」→ Kumi 调 `draft_agent_from_session`（复用 `server/engine/agent-draft.ts`）起草：名称、说明、指令（从这段对话的做法提炼）、范围（这段对话实际用到的本体 / 资产 / 连接，来自 `sources_used`）→ 确认卡（可改名、增减范围）→ 用户确认后建成。只有编辑者及以上能确认；成员看到「请编辑者确认」。

---

## 6. Agent 的生成入口与「范围」页签

### 6.1 四个生成入口

① 自动规则选「交给 AI 分析」→ 规则 Agent（§5.2）；② 应用要调 AI → 应用专属 Agent（§5.3）；③ 对话里说「把这套做法存成 Agent」或「⋯ → 存成 Agent」→ AI 起草、用户确认（§5.4）；④ 「连接与能力 → Agent」右上「让 Kumi 新建」→ 走 ③ 的同一流程（没有手动表单）。

`AgentConfig.origin?: { kind: "rule"|"app"|"conversation"|"migrated", ref?: string }` 记来源。

### 6.2 「范围」页签

```
范围
  本体      [公共本体 ×] [双 11 投放 ×]  + 添加         （最多 5 个）
  资产      [10 月投放表 ×] [投放周报/ 文件夹 ×]  + 添加
  连接      系统集成 [Shopify ×]   MCP [Notion ×]   + 添加
  能不能写  ○ 只读   ● 可以写（每次确认）  ○ 可以写（自动执行）
  评审线    调整后的日预算超过 [ 10,000 ] 时先请 [主管 ⌄] 评审   + 添加
            说明：只能比本体里的评审线更严，不能放宽。
```

- 本体、集成、MCP 从原「能力」页签与 `ontology` 绑定挪过来（字段不变：`ontology.ids/actions`、`integrationIds`、`mcpIds`）；资产是新字段 `scope.assets: string[]`（资产或文件夹 id），开了时 `workspaceAssets` 的检索限定在这些资产内（与 assets 分支的 `search_assets` 结合：`accessNow()` 读 `scope.assets` 过滤）。
- 「能不能写」映射：只读 = `ontology.actions = []` 且不编译写工具；每次确认 = 现状；自动执行 = 把范围内动作放进 `autoApprove`（仍受本体评审线约束）。
- 评审线：`scope.reviewLines: { action, field, op, value, reviewer }[]`，执行时与本体动作的评审规则（`server/ontology/action-review.ts`）取更严的一条。

---

## 7. 数据与接口变更

| 项 | 变更 |
|---|---|
| `AgentConfig` | 加 `system?: "kumi"`、`origin?`、`scope?: { assets?: string[]; reviewLines?: ReviewLine[] }`；去掉 `ontologyCreator / integrationCreator / appCreator`（改由搭建模式提供） |
| Bootstrap | 去掉 `settings.appBuilder / integrationBuilder / ontologyBuilder`、`recommendedAgentId`；加 `assistant: { agentId, canEdit }`；`popularAgentIds / recentAgentIds` 只给 @ 选择器用 |
| 工作空间设置 | `settings.assistant = { agentId, teamNote, providerId?, model?, disabled: { skills, mcps, integrations }, version }` |
| `sessions` | 新列 `build`（TEXT JSON，可空） |
| `eval_runs` | 新列 `targetVersion`（INT，可空）：对象是 Kumi 时记配置版本 |
| API | `POST /sessions`：`agentId` 可省（省略 = Kumi）；`build?: { kind, target? }`；Kumi 会话 `approvalMode` 只能 `ask`/`sandbox`。`GET /home/suggestions`。`GET/PUT /settings/assistant`。`POST /sessions/:id/build/end`。`POST /sessions/:id/save-as-agent`（起草） |
| 删除的接口 | 本体「绑定 Agent」相关的 `?open=bind` 与前端写 `ontology` 到 Agent 的就地流程；`POST /apps/creation` 不再建应用构建助手 |
| 运行事件 | `build_mode`（进入 / 步数 / 退出）、`sources_used` |
| 工具 | Kumi：`start_build`、`end_build`、`load_integration`、`load_mcp`、`draft_agent_from_session`；`describe_ontology` 支持 `query`；本体读工具加可选 `ontology` |
| 审计 | `assistant.settings.update`、`build.start`、`build.end`、`agent.generate` |
| i18n | 新模块 `assistant`（zh/en/ja） |
| 设置分区 | `SETTINGS_TABS` 加 `assistant`（Kumi 助手） |
| 连接与能力页签 | `ConnectionTab` 加 `agents`，放第一位 |

---

## 8. 三语术语表

| 中文 | English | 日本語 | 说明 |
|---|---|---|---|
| Kumi | Kumi | Kumi | 主助手，产品名即助手名（与 ChatGPT、Gemini、Copilot 一致） |
| 问 Kumi… | Ask Kumi… | Kumi に質問… | 输入框占位 |
| Agent | Agent | エージェント | 专用助手；不译成「智能体」（沿用现有译法） |
| 专用 Agent 说明行 | Agents with a fixed scope, permissions and instructions, used for automation rules, apps and team workflows | 範囲・権限・指示が固定された専用エージェント。自動ルール、アプリ、チームの定型業務に使います | |
| 范围 | Scope | 範囲 | Agent 编辑页页签 |
| 评审线 | Review threshold | レビュー基準 | 与本体 P1 的评审一致 |
| 搭建模式（内部） | build mode | 作成モード | 只在文档与代码里 |
| 正在搭建本体 · 第 2/5 步 | Building ontology · Step 2 of 5 | オントロジーを作成中 · ステップ 2/5 | |
| 正在做应用 | Building app | アプリを作成中 | |
| 正在接入 Shopify | Connecting Shopify | Shopify を接続中 | |
| 结束搭建 | Finish building | 作成を終了 | |
| 搭建 · X | Build · X | 作成 · X | 会话列表标签 |
| 新建本体 | New ontology | 新しいオントロジー | 入口按钮 |
| 新建场景本体 | New scenario ontology | 新しいシナリオオントロジー | 「场景」沿用现有译法，实现时按 `shared/i18n/locales/{en,ja}/ontology.ts` 校对 |
| 新建应用 | New app | 新しいアプリ | |
| 接入数据 | Connect data | データを接続 | |
| 告诉 Kumi 你要分析什么，它会一步步问你 | Tell Kumi what you want to analyze — it will walk you through it | 分析したいことを Kumi に伝えると、順を追って質問します | |
| 用到： | Used: | 使用： | 出处行 |
| 已发布，现在就可以问 | Published — you can ask now | 公開しました。すぐに質問できます | |
| 限定使用它的 Agent | Agents scoped to it | これを範囲に含むエージェント | 本体页只读 |
| 存成 Agent | Save as agent | エージェントとして保存 | 会话菜单 |
| 让 Kumi 新建 | Ask Kumi to create | Kumi に作成を依頼 | Agent 页签次级按钮 |
| Kumi 助手 | Kumi assistant | Kumi アシスタント | 设置分区 |
| 团队说明 | Team instructions | チームへの指示 | 对应 ChatGPT「Custom instructions」、Claude「Project instructions」 |
| 试试 | Try | 試してみる | 首页建议 |
| 交给 AI 分析 | Ask AI to analyze | AI に分析を任せる | 沿用规则现有文案 |

---

## 9. 风险与对策

| 风险 | 对策 |
|---|---|
| 工具太多（Kumi 能用全部集成 / MCP / 本体） | 本体、技能、资产先给目录按需读；集成与 MCP 改「目录 + `load_integration / load_mcp`」按意图激活；搭建工具只在搭建模式激活；验收量 Kumi 首轮的工具数 ≤ 40、系统提示词 ≤ 8,000 tokens（40 个本体、10 个集成的工作空间） |
| 搭建模式与日常问答串味 | 明确的模式标记 + 专用提示词节 + 工具只在模式内激活 + 四种退出条件；测试：模式外调不到搭建工具、退出后提示里没有搭建节 |
| 多本体选错 | 目录排序 + 触发词提示 + 多场景时先问；出处行写明用了哪个本体与版本，用户一眼能看出 |
| 权限泄露（Kumi 能用全部） | 有效配置按发起人权限算；每次调用的复核点读 `agentCfgOf(tc)`（发起人维度）；测试：成员看不到的本体 / 集成 / 资产 Kumi 也用不到 |
| 写操作被自动执行 | Kumi 的 `approvalMode` 只能 `ask`，`autoApprove = []` 写死；API 层拒绝 `solo` |
| 与 assets / memory 分支冲突 | 两者先合并，本分支在其上开工；共享文件只追加（计划 §0） |
| Agent 不再显眼后专用流程没人用 | 规则、应用、存成 Agent 三个自动生成入口覆盖主要场景；Agent 页签每行写来源 |

---

## 10. 验收标准

### 10.1 硬指标

1. 首次使用旅程（`ontology-journey-walkthrough.mjs` 改写）：**≤ 11 步、≤ 25 次点击、≤ 8 个决定**（现状 13 步 / 约 40 次 / 9 个），从注册后的首页开始；不跳页（第三方授权除外）。
2. **全程不需要、也不会被引导去建 Agent**：首次使用旅程与三个场景走查（建模型并问、规则交给 AI 分析、做一个调 AI 的应用）的每一步截图与转录里，不出现「新建 Agent」「绑定到 Agent」「选一个 Agent」；脚本对此做文字断言。
3. 首页没有 Agent 选择器；输入框占位「问 Kumi…」；「试试」按已有本体与最近会话生成。
4. 侧栏「团队」恰为：本体、资产库、连接与能力、评估；「连接与能力」第一个页签是「Agent」；Agent 页签没有表单式新建入口，只有「让 Kumi 新建」。
5. 入口按钮恰为「新建本体 / 新建场景本体 / 新建应用 / 接入数据」，点了直接进 Kumi 搭建模式并预填；用户可见文案里没有「构建助手」「用 AI 搭建」。
6. 本体发布后不需要任何绑定即可在 Kumi 里问；本体页「限定使用它的 Agent」只读。
7. Kumi 的写操作每次都弹确认；设置里没有 Kumi 的自动执行选项；API 传 `solo` 被拒。
8. 成员看不到的本体 / 资产 / 集成，Kumi 在该成员的会话里也用不到（自动化测试）。
9. 「用到」出处行：问本体问题时写出本体名与版本；用资产时写出资产；注入了个人记忆时写出记忆。
10. 40 个本体、10 个集成的工作空间：Kumi 首轮工具数 ≤ 40、系统提示词 ≤ 8,000 tokens。
11. 评估可以选 Kumi 或某个 Agent 作为对象；Kumi 的评估记录写配置版本号。

### 10.2 走查与测试

- 全量 `pnpm test`、`pnpm check` 通过；三批各跑一次，最后统一验收再跑一次。
- 真实模型走查（统一验收时）：首次使用旅程；规则「交给 AI 分析」；应用调 AI；会话里 @Agent；存成 Agent；三语界面各截图。
- 设计走查重点：页头标签与「结束搭建」在 420 宽不被遮挡；出处行折叠与抽屉；首页「试试」四条在 1280×640 一屏内。

---

## 11. 不在本期

- Kumi 自主调用 Agent（`call_agent` 给 Kumi）。
- 多个 Kumi 人格 / 部门级 Kumi。
- 搭建模式之外的其他模式（如「复盘模式」）。
- 个人记忆的手动编辑（由 `feat/memory-auto` 后续处理）。

## 附：已确认的效果图（2026-10-12，用户「看起来没问题，就这么弄」）

效果图在 `docs/superpowers/specs/assets/2026-10-12-single-assistant/`（1280 宽；`compare.png` 是改造前后对比）。实现以效果图为准，画图时补的决定一并定稿：
1. 本体详情页主按钮「绑定到 Agent」→「去问问题」（打开 Kumi 新会话并预填问题）；「让助手完善」→「让 Kumi 完善」。
2. 「限定使用它的 Agent」只读一行，写「在 Agent 的设置里改」，并注明「Kumi 不受限制，所有已发布的本体都能用」。
3. 新用户首页有一张「先让 Kumi 认识你的业务」卡（新建本体 / 接入数据 + 说明行）；「试试」每条注明来源（本体 · X / 接着最近的会话 / 你建的自动规则）。
4. 对话「⋯」→「存成」→「存到资产库 / 存成 Agent」；确认卡标签「需要你确认」，起草者写「Kumi 起草」。
5. Agent 是「连接与能力」最后一个页签；每个 Agent 一行写来源（来自自动规则 / 来自应用 / 从对话存成）与范围；页签右上只有「让 Kumi 新建」。
6. 「Kumi 助手」设置：团队说明、默认模型（显示连接名，不写厂商）、可用的连接与技能（按组，「逐个设置 ›」）、写操作每次确认（不可关闭的说明块）。
7. 数据平台名（Meta、Shopify、Google Ads 等）可以出现在界面上；不出现的是底层服务与模型厂商名。

## 更正（2026-10-13，用户 review）：Kumi 的权限与能力要可设置

用户指出：「完全的自动执行，以及运行执行，在 Kumi 中没有地方设置了，原来的权限也都没地方设置了」；「原来集成了应用创建、集成创建各种创建能力，MCP 创建按说也可以通过 Agent 来实现」。
- 撤销 §3.1「Kumi 写操作每次确认、不能 Solo」的决定。
- 「Kumi 助手」设置新增一节「权限与执行」，复用 Agent 编辑器「高级」的同一套控件与文案：确认方式（始终询问 / 重要操作时询问 / 自动运行，开启自动运行有二次确认、每步审计；会话输入框恢复「自动运行」选项）、免确认的工具、运行代码 + 执行前确认、创建能力（做应用 / 接入数据 / 搭建本体 / 创建技能 / 接入 MCP，默认全开可逐个关）、写数据表 / 产出文件 / 交互卡片 / 读取工作空间资产 / 记忆写入、委派（默认全部已发布 Agent，可限定）、运行上限（最大轮数 / 超时 / 等待确认超时 / 思考深度）。
- 搭建模式新增两种：「接入 MCP」（找 MCP 地址 → 建连接 → 授权卡 → 推荐启用的工具 → 确认保存）与「创建技能」（原 skill-creator）。
- resolveKumiConfig 改为读这些设置，不再写死。

## 更正（2026-10-13 二，用户决定）：能力放进输入框，不做开关与置灰

用户：「不需要置灰能力，能力下拉到 Kumi 助手中就可以……显式指定或按意图识别」；「运行代码默认开启和内置就好」；「可以参考 ChatGPT 和 Claude，但不要做成同样的东西」；「也别为了营销而专门搞的刻意」。据此：
- 撤销上一条更正里「创建能力（做应用 / 接入数据 / 搭建本体 / 创建技能 / 接入 MCP）默认全开可逐个关、关掉后入口置灰」：`KumiPermissions.creators`、`bootstrap.assistant.creators`、`creator_disabled`、入口置灰全部删掉。
- 运行代码是 Kumi 的内置能力：平台开通了执行服务就开，不单独开关、不进「+」菜单；执行前要不要确认跟着确认方式（始终询问 = 每次问）。执行服务没开通时设置页照常说明。「权限与执行」保留：确认方式（含自动运行）、免确认的工具、数据表写入 / 保存到资产库 / 交互卡片 / 读取工作空间资产 / 保存记忆、委派、运行上限。
- 输入框「+」菜单加一组「让 Kumi 搭」：搭本体 / 接数据 / 做应用 / 存成技能 / 接入 MCP（平实动词，不用通用 AI 的招牌叫法）。选了在输入框上方出现可移除的标签，发送时显式进入这种搭建（首页建会话时带 `build`，会话页先 `POST /sessions/:id/build/start` 再发）；不选时 Kumi 按意图调用 `start_build`。只放有权限的项：搭建要编辑者以上，接入 MCP 只给所有者；没权限的不显示（不置灰）。
- 各页面的入口按钮（新建本体 / 新建场景本体 / 新建应用 / 接入数据 / 接入 MCP / 创建技能）= 回首页、输入框里预选对应的标签 + 预填一句，与「+」选中是同一个状态（`openKumiBuild`）。
- 例子问题不在「+」里另造一组：首页「试试」照旧按已有本体的基准问题、最近会话、自建规则生成；还没有本体时给 4 条营销人最常问的起步问题（建投放分析本体、看哪些活动不划算、接广告平台和店铺数据、上个月各渠道花了多少带来多少订单）。用户可见文案里不写与通用 AI 的对比。

## 更正（2026-10-14，用户反馈）：Kumi 能新建 Agent（第六种搭建）

用户明确说「创建 Agent」，Kumi 回答「创建 Agent 不在我能调用的搭建种类里（应用、接入数据、接入 MCP、本体、技能）」，再用提问卡把用户引到「做个 ptengine 客户分析应用」，最后建了一个应用。用户：「我声明创建 agent，但实际创建了应用，意图理解有问题」。根因：§4.5 的「弱化 Agent 创建」被实现成了「Kumi 不会建」——但用户早先要求 Kumi 的权限与创建能力与原 Agent 对等。**弱化 ≠ 不能建**：侧栏照旧不放 Agent 入口、首页 / 会话 / 本体收尾 / 落地页照旧不引导建 Agent，但用户自己要建时 Kumi 必须能建。据此：
- 搭建种类加 `agent`（「新建 Agent」）：`start_build(kind: "agent", id?)`；内置技能 `agent-creator`；工具 `list_agent_options`（可选的模型与能力，只列发起人有权限的，与起草同一个目录）/ `get_agent`（改已有的先读）/ `save_agent`（要确认）。保存走与「连接与能力 → Agent」完全相同的存储与校验（`agentSchema`、`addResource` / `updateResource`、发布前检查），不新造存储；默认保存即发布，发布即收尾（`outcome: published`，页头「Agent 已发布」）。
- 权限与「连接与能力 → Agent」一致：新建要编辑者以上（「+」里成员 / 查看者没有这一项，`POST /sessions` 带 agent 搭建 403），改要对这个 Agent 有编辑权限；Kumi 自己不能在这里改。确认方式不能比「Kumi 助手 → 权限与执行」的上限宽，宽了按上限保存并在确认卡上提醒。改已有 Agent 与应用同一条对象限制：只能改本会话的 Agent 或用户这一轮点名（或在提问卡上选了）的，否则先问。
- 「权限与执行」里没有加「新建 Agent」的创建能力开关：创建能力开关已在「更正（2026-10-13 二）」整体撤销（能力放进输入框、不做开关与置灰），新建 Agent 与其他五种一样，靠「+」显式选或按意图进入。
- 意图：说「建 / 创建 / 做一个 Agent / 智能体 / 助手（可复用的）」「把这套做法存成 Agent」「改一下 X 这个 Agent」（中英日）就进 agent，不转成应用或技能；「做一个能 xx 的应用 / 页面 / 看板」才是应用；应用与 Agent 同时出现时按先说到的对象（「建一个 Agent，帮我做看板」是 Agent，「做一个能调用 Agent 的应用」是应用）；问概念不进。门槛表加 D15。
- 「做成哪一种搭建」的提问卡不预选（去掉 `default`，推荐项照样标出）；用户跳过时工具结果告诉模型「不要替他选、不要进入任何搭建」（这次反馈里「没明确选择却成了应用」的兜底）。
- 界面：「+」里「新建 Agent」（叫法与新建本体 / 新建应用 / 新建技能一致，对应 ChatGPT「创建 GPT」、Copilot Studio「Create agent」），放在新建技能之后；「连接与能力 → Agent」的「让 Kumi 新建」与 `#/agents/new` 回首页时选上同一个标签；页头「正在新建 Agent」/ 改已有的「正在修改「X」」；确认卡写名字、说明、模型、能力（按类）、确认方式、谁能用、是否发布，指令折叠；结果卡「已新建 Agent：X」+「在输入框里输入 @，选「X」就由它回答」+「打开 Agent」。发布后的用法：在对话里 @ 它、Kumi 按意图委派、应用插槽绑定。
- 顺带修：工作卡片的过程话与任务标题去掉 Markdown 标记（截图里露出 `**ptengine 客户分析应用**`）。

