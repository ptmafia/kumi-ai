# 单一主助手 Kumi：实施计划

设计：`docs/superpowers/specs/2026-10-12-single-assistant-design.md`（下称「设计」，已定稿）。分支 `feat/single-assistant`（worktree `/Users/nathan/Downloads/kumi-single`，从 main `fa6ff3cb` 拉出）。

交付标准（用户原话与长期要求）：
- 首页直接问 Kumi；搭本体时说「帮我搭」，同一个对话里搭完、发布，接着就能问。
- **必须弱化 Agent 创建**：侧栏没有 Agent 入口，没有醒目的「新建 Agent」，Agent 主要自动生成；首次使用与三个场景里用户全程不需要、也不会被引导去建 Agent。
- 入口按钮写「动作 + 对象」：新建本体 / 新建场景本体 / 新建应用 / 接入数据。
- 可用好用优先：按真实首次使用旅程验收（设计 §10）。
- 改功能同步更新文档（README、`docs/`、`.env.example`），写进每个任务的完成标准。

**执行方式：三批连续执行，中间不停下来等用户看；全部做完后统一验收**（§V：全量测试 + 真实模型走查 + 验收文档一节）。每批结束跑一次全量测试与该批的走查，作为下一批的起点，不作为对用户的交付点。

---

## 0. 已拍板事项（实现者照做）

### 0.1 用户确认（2026-10-12）

设计 §1–§9 全部定稿，含两条追加：入口按钮「动作 + 对象」（设计 §4.6），弱化 Agent 创建（设计 §4.5、§10.1-2）。

### 0.2 实现层决定（主线裁定）

1. **Kumi = 系统 Agent 行**（设计 §3.1）：`AgentConfig.system = "kumi"`，id 记 `settings.assistant.agentId`；工具与范围在每次运行开始时按发起人权限由 `resolveKumiConfig()` 算出，结果作为这次运行的 `agent.data`（也是 `runs.snapshot`）。复核点统一读 `agentCfgOf(tc)`。
2. **@Agent 复用会话内点名**（`runWithHarness` 的 `mentioned` 分支），会话仍属于 Kumi；不用 `call_agent`。
3. **搭建模式 = 会话标记 `sessions.build` + 自动加载内置 SKILL + `setActiveTools` 激活搭建工具 + 系统提示词按会话标记现取**（设计 §3.3）。
4. **一个迁移**：`server/db/migrations/1758000057000-SingleAssistant.ts`（`feat/memory-auto` 占 `1758000056000`；assets 分支无迁移）。只做结构：`sessions.build`、`eval_runs.targetVersion` 两列。数据（建 Kumi 行、删示例 / 构建助手、改会话归属、生成规则 / 应用 Agent）放启动时幂等的 `ensureKumiAgents()`（`server/engine/kumi-migrate.ts`），与计费的 `ensureKumiConnections()` 同一做法。`tests/db-entities.test.ts` 表数不变（只加列）。
5. **删 Agent 的顺序**：`onPurge("agent")` 会删掉该 Agent 的全部会话（`server/assets/hooks.ts:61-97`）。任何删除示例 Agent / 构建助手的代码必须**先**把 `sessions.agentId` 改成 Kumi，**再**删行；测试覆盖。
6. **共享清单文件只追加**：`shared/types.ts`、`shared/audit.ts`、`server/db/entities.ts`、`server/db/data-source.ts`、`src/app/routes.ts`、`src/features/settings/nav.ts`、`shared/i18n/locales/index.ts`。S1-0 先把类型、审计键、设置分区 id、连接页签 id、i18n 模块 `assistant` 一次写好。
7. **i18n 新模块 `assistant`**：`shared/i18n/locales/{en,ja}/assistant.ts`，在 `shared/i18n/locales/index.ts` 注册。服务端 `fail()` 只写中文字面量；给模型看的文字标 `// i18n-ignore`。
8. **DB slot**：并行任务用 `kumi_on9`–`kumi_on11`（pg 5433、mysql 3307），每个任务标题下写明；同一批里不重复，批与批之间复用。全量回归用 `kumi_single`（主线专用）。建库照 `/tmp/kumi-bill-db/mkdbs.mjs`，库名换成 `kumi_on9`–`kumi_on11` 与 `kumi_single`。
9. **不碰 :3008、不读 .env**；提交一律 `git commit -m "<msg>" -- <精确路径>`（多会话共用 index）。

### 0.3 与 `feat/assets-intent`、`feat/memory-auto` 的依赖顺序

1. 两个分支先合并进 main（它们开工更早，改的是同一批文件：`harness.ts` systemPrompt 回调与钩子列表、`tools.ts` `compileTools`、`shared/types.ts` `AgentConfig`、`server/api.ts`、`src/app/routes.ts`、`src/features/settings/nav.ts`、i18n 索引）。
2. 本分支 `git rebase main`（目前只有 docs 提交，无冲突），之后才开始 S1-0。
3. 合并后的衔接点（S1-1 完成标准里逐条验证）：
   - assets：Kumi 有效配置 `workspaceAssets: true`；`accessNow()` 每次读 Agent 配置——改为 `agentCfgOf(tc)`，Kumi 会话读到的是解析后的配置；批 3 的 `scope.assets` 在 `search_assets` 的可见集合上再过滤。
   - memory：Kumi 有效配置 `memoryEnabled: true, memoryWrite: true`；`personalMemoryPrompt` 拼在 `buildSystemPrompt` 之后不动；`runEligibility` 按会话 kind / 所有者判断，Kumi 的真实会话天然符合；「个性化」设置分区与「Kumi 助手」并存（所有者 +2，在 `billing-ux-count` 上限内）。
   - 钩子顺序：asset hints → chat history → 本体意图提示（S1-2 新增）→ UI 上下文 → 语言提醒。
4. 若到开工时两分支仍未合并：先合并已完成的那个；另一个合并时由它适配本分支（本分支的 `agentCfgOf` 是唯一新增的约定，告知对方）。

---

## 批 1：默认 Kumi + 去掉绑定

### S1-0 契约（DB slot `kumi_on9`）

- `shared/types.ts`：`AgentConfig.system?: "kumi"`、`origin?`、`scope?`（类型先放，批 3 用）；`SessionBuild` 类型；`Bootstrap.assistant`；`WorkspaceSettings.assistant`；删 `appBuilder / integrationBuilder / ontologyBuilder` 的类型留到 S2-6（先标 `@deprecated`）。
- `src/app/routes.ts`：`SETTINGS_TABS` 加 `assistant`；`AGENT_TABS` 加 `scope`（批 3 才有内容，先占位）；连接与能力的 `ConnectionTab` 加 `agents`（第一位）。
- `server/db/migrations/1758000057000-SingleAssistant.ts`：`sessions.build` TEXT NULL、`eval_runs.targetVersion` INT NULL，三方言 `hasColumn` 幂等；注册进 `data-source.ts`；`SessionRow.build`。
- `shared/audit.ts`：`assistant.settings.update`、`build.start`、`build.end`、`agent.generate`。
- i18n 模块 `assistant`（空字典 + 注册）。
- 测试：新建 `tests/db-migration-single-assistant.test.ts`（sqlite / pg kumi_on9 / mysql kumi_on9 `up → down → up`）。
- 完成标准：`pnpm check` 与全量 `pnpm test` 通过（现有测试零改动）。

### S1-1 Kumi 系统 Agent（DB slot `kumi_on10`）

- 新文件 `server/engine/kumi.ts`：`kumiAgentId(ctx)`、`ensureKumiAgent(ctx, locale)`、`resolveKumiConfig(ctx, row): Promise<AgentConfig>`、`isKumi(agent)`、`KUMI_PROMPT`（产品指令，三语由 `language-reminder` 处理，正文中文）。
- `server/seed.ts` `createWorkspace`：建 Kumi 行；不再建示例 Agent（示例技能、工具保留）。
- 新文件 `server/engine/kumi-migrate.ts` `ensureKumiAgents()`：每个工作空间补 Kumi；示例 Agent「落地页诊断助手」先改会话归属再删（§0.2-5）；在 `server/index.ts` 启动时调用。
- `server/engine/wiring.ts` `runWithHarness`：加载 Agent 后 `isKumi` → `agent = { ...row, data: await resolveKumiConfig(ctx, row) }`；`tc.effectiveCfg = agent.data`。
- `server/engine/tools.ts`：新 helper `agentCfgOf(tc)`；`compileTools` 的 `memoryCfg`、MCP 复核（~3040）、集成复核（~1597）、assets 分支的 `accessNow()` 改读它。
- 保护：`server/store.ts` 改 / 删 / 改权限 / 发布 system 行 → 403；`server/assets/hooks.ts` purge 前拒绝 system 行。
- 列表排除：`shared/builder-agents.ts` 增 `hiddenAgentIdsOf(settings)` = 构建助手 + Kumi（S2-6 再删构建助手部分）；Agent 列表、@ 的 Agent 组、子 Agent 勾选、起草能力目录、绑定选项都用它。
- `POST /sessions`：`agentId` 可省 = Kumi；Kumi 会话 `approvalMode` 只能 `ask | sandbox`，`solo` → 400。`POST /agents/:id/runs` 对 Kumi：API Key 显式勾了 Kumi 才行。
- 测试 `tests/kumi-agent.test.ts`：新工作空间有且只有一个 Kumi；不可删 / 改；成员 A 看不到的本体 / 技能 / 集成不进 A 的 Kumi 有效配置；B 能看到的进 B 的；`runs.snapshot` 是解析后配置；Kumi 会话拒绝 `solo`；`autoApprove` 恒为空；删示例 Agent 时会话保留在 Kumi 名下。
- 完成标准：上面的测试 + 全量；`docs/ARCHITECTURE.md` 新增「Kumi 主助手」一节；`docs/API.md` 更新 `/sessions`。

### S1-2 本体目录 + 出处（DB slot `kumi_on11`）

- `server/ontology/summary.ts` `ontologyCatalog(list, lang)`：40 行 / 约 800 tokens 上限，排序「最近用过 → 触发词命中 → 名称」。
- `resolveKumiConfig` 的 `ontology` 目录模式：`tc.ontologyCatalog`；只有 core + ≤1 场景时直接给完整摘要。
- `describe_ontology(id | query)`（`server/ontology/tools.ts` 与 `compileOntologyTools`）：Kumi 下按需 `loadRuntime` 单套，复用 `ontologySummary` 的 `SUMMARY_TOKEN_BUDGET`；`tc.ontologyInUse`。`query_objects / compute_metric / resolve_entity` 加可选 `ontology`；多套在用且没指明 → 工具错误「请指明用哪个本体」。
- `before_run` 钩子 `createOntologyIntentHint()`：触发词命中时插一行隐藏提示。
- 新文件 `server/engine/sources.ts`：从工具结果汇总 `sources_used` 事件（本体 + 版本、资产、记忆）；记忆来源取 memory 分支的注入条目与 `search_memory` 命中。
- 前端：`src/features/conversation/SourcesLine.tsx`（「用到：」一行 + 抽屉）。
- 测试 `tests/kumi-ontology-scope.test.ts`（scripted model）：40 个本体时目录截断与提示；两套场景时未指明报错；事件里有本体名与版本；`tests/sources-line.test.ts`（折叠规则）。
- 完成标准：40 本体 / 10 集成的种子工作空间里，Kumi 首轮系统提示词 ≤ 8,000 tokens（测试量）。

### S1-3 首页：问 Kumi（无 DB）

- `src/features/home/HomePage.tsx`：删 `AgentPicker`、`pickAgent`、「开始新会话 · 和 X 聊」、「先创建一个 Agent」空状态、说明行；占位「问 Kumi…」；确认方式只显示「每次确认 / 沙箱内自动」。
- 删 `src/features/home/AgentPicker.tsx`、`agentPickerModel.tsx`、`lastAgent.ts`；bootstrap 去掉 `recommendedAgentId`（`server/recommend.ts` 只保留 `popularAgentIds` 给 @）。
- 首页 `@` 加「Agent」组（复用会话 composer 的组件与 `assertMentionable` 规则）；@ 了 Agent 时第一条以它的 id 发起运行。
- `GET /home/suggestions`（`server/home-suggestions.ts`）：设计 §4.1 规则；`src/features/home/Suggestions.tsx`「试试」。
- 测试：改写 `tests/home.test.ts`、删 `tests/home-agent-picker.test.ts`、`tests/home-default-agent.test.ts`；新 `tests/home-suggestions.test.ts`；`tests/at-agent.test.ts` 加首页 @ 的用例。
- 完成标准：README「第一次使用」改写（不再提选 Agent / 建 Agent）。

### S1-4 去掉绑定（DB slot `kumi_on9`）

- `server/ontology/build/links.ts`：`ontologyLinks` 去掉 `bind`；`wrapUpText` 重写为「已发布，现在就可以问」+ 3 个建议问题（取能回答的基准问题，`ask_user` 选项，选了即发送并结束搭建）。
- `server/ontology/checks.ts:244`：不再算 `boundAgents`；`next` 按新收尾。
- `ontology-builder/SKILL.md` 第 12 条与 `references/scratch.md` 第 7 步改写；`pnpm gen:skills`。
- 前端：删 `BindAgentDialog.tsx`、`bindModel.ts`、`?open=bind`（`ONTOLOGY_OPEN`）；`OverviewTab.tsx` 主按钮「绑定到 Agent」删除，发布后为「去问问题」→ Kumi 新会话预填基准问题；`AgentsRow`「绑定的 Agent」→ 只读「限定使用它的 Agent」（点名字进 `#/agent/:id?tab=scope`）。
- `server/ontology/benchmark.ts` `benchmarkAgent()` → Kumi。
- `server/ontology/rule-respond.ts` `sessionAgent()`：规则指定的 Agent → 否则 Kumi（不再回落到构建助手、不再 `ensureOntologyAssistant`）。
- 集成侧「绑定到 Agent」（`BindAgentsDialog.tsx`、`IntegrationDrawer.tsx`、`IntegrationCard.tsx`）：Kumi 自动可用，删除这一步；改为只读「限定使用它的 Agent」。
- 测试：改 `tests/ontology-r12-wrapup.test.ts`、`tests/ontology-r9-build.test.ts`、`tests/ontology-benchmark.test.ts`、`tests/ontology-gaps.test.ts`；删 `tests/ontology-bind-model.test.ts`；`scripts/ontology-p1-ux-count.mjs` `EXPECTED` 同步（Agent 编辑页本体控件挪到批 3 的「范围」）。
- 完成标准：本体页、集成页、会话里任何地方不再出现「绑定到 Agent」；`docs/` 中本体文档同步。

### S1-5 设置「Kumi 助手」（DB slot `kumi_on10`）

- `GET/PUT /settings/assistant`（`server/engine/kumi.ts`）：团队说明 ≤4,000 字、默认模型、关掉的技能 / MCP / 集成；`version` +1；审计。
- `src/features/settings/AssistantPage.tsx`；`SETTINGS_LABEL`、`visibleSettingsTabs`（非所有者只读可见）、`SettingsPage.tsx` 分支、⌘K 搜索项。
- 测试：`tests/assistant-settings.test.ts`；`tests/nav-paths.test.ts` `SOURCE_SETTINGS` 加「Kumi 助手」；`tests/sidebar-nav.test.ts` 非所有者分区。
- 完成标准：`billing-ux-count`：所有者 ≤ 基线 +2（含个性化）、成员 ≤ +1——成员若因「个性化」+「Kumi 助手」到 +2，Kumi 助手对成员不显示分区，改为只在 ⌘K 与 Kumi 会话页头的小卡片里可读（主线据实测裁定，写进交回）。

### S1-6 侧栏与 Agent 页签（无 DB）

- `src/app/sidebarNav.ts` `teamNav`：本体、资产库、连接与能力、评估；「连接与能力」对所有角色可见（编辑按钮在页签内按角色）。
- `src/features/connections`：`TAB_LABEL` 加 `agents: t("Agent")` 第一位；`AgentsTab.tsx` 承载原 `AgentListPage` 的列表（来源列，设计 §4.5 说明行与空状态）；右上唯一次级按钮「让 Kumi 新建」→ Kumi 新会话预填。
- 删 `src/features/agents/create/AgentCreatePage.tsx` 与 `#/agents`、`#/agent/new` 的页面；两者改为跳转（`#/connections/agents`、Kumi 预填会话）。
- 测试：`tests/sidebar-nav.test.ts:70` 顺序；`tests/nav-paths.test.ts` `SOURCE_CONNECTIONS` 加 Agent，文案里「Agent → …」路径改为「连接与能力 → Agent」；`scripts/billing-ux-count.mjs` 的「侧栏入口」行改为对比本分支的新基线（在脚本里写明原因与日期）。
- 完成标准：全站文案里没有「新建 Agent」主按钮（`tests/no-agent-create-cta.test.ts` 扫源文案：只允许 Agent 页签的「让 Kumi 新建」和编辑页）。

### S1-7 批 1 回归（主线）

- 全量 `pnpm test`、`pnpm check`、`test:pg`、`test:mysql`（`kumi_single`）。
- 走查：`ui-walkthrough.mjs`（首页）、`at-agent-walkthrough.mjs`（首页 @）、`composer-walkthrough.mjs`、`ontology-walkthrough.mjs`（无绑定）、`ontology-journey-walkthrough.mjs`（临时：入口仍是旧构建流程，但去掉 J11）。真实模型：首页直接问一个已发布本体的问题，看「用到」。

---

## 批 2：搭建能力并入 Kumi

### S2-1 搭建模式核心（DB slot `kumi_on9`）

- 新文件 `server/engine/build-modes.ts`：`BUILD_MODES = { ontology, app, integration }`，每项 `{ skill, prompt, tools: string[], total, stepOf, exitWhen }`；提示词正文迁自 `server/ontology/assistant.ts` `ASSISTANT_PROMPT`、`server/integrations/assistant.ts` `ASSISTANT_PROMPT`、`server/engine/apps/creation.ts` `BUILDER_PROMPT`（三语照搬现有译文）。
- Kumi 工具 `start_build(kind, target?)`、`end_build(summary)`（免确认）；`POST /sessions` 的 `build` 参数；`POST /sessions/:id/build/end`。
- `wiring.ts`：Kumi 运行预编译全部模式工具，`activeTools` 只含当前模式；`start_build` 通过运行注册表 `setActiveTools` 加入并预置 `tc.activated`（SKILL.md）；发 `build_mode` 事件。
- `harness.ts` systemPrompt 回调：`build.active` 时在团队说明后插「## 搭建模式：…」一节。
- `cards/ask-user.ts:239-268`：`builder` 判断改为「会话处于本体搭建模式」或 Agent 开关。
- `server/billing/meter.ts` `sourceOfRun`：`build.active` → `builder`。
- 退出：发布收尾、用户点「结束搭建」、`end_build`、空闲 24 小时。
- 测试 `tests/build-mode.test.ts`（scripted model）：模式外调不到搭建工具；同一运行内 `start_build` 后下一轮能调；退出后系统提示词没有搭建节；计量来源；会话列表标签。

### S2-2 本体搭建迁移（DB slot `kumi_on10`）

- `compileOntologyBuilderTools` / import / propose / rule 工具门控：`ontologyCreator` 或本体搭建模式。
- `shared/ontology/build/progress.ts` 加 `BUILD_PHASES`（5 步映射 `BUILD_STEPS` 11 步与 `SCRATCH_STEPS` 8 步）；`get_build_progress` 结果带 `phase`。
- 页头 `src/features/conversation/BuildHeader.tsx`：「正在搭建本体 · 第 2/5 步」+「结束搭建」；420 宽不遮挡。
- 测试：`tests/ontology-builder-tools.test.ts`、`tests/ontology-assistant.test.ts` 改为在 Kumi 会话里跑；`tests/ontology-scratch-e2e` 同步。

### S2-3 数据接入迁移 + 集成按意图加载（DB slot `kumi_on11`）

> 已提前完成（main 5319a97f，feat/mcp-tools-limit 589bdc32）：MCP 按意图加载已实现为 `load_mcp_tools(server, tools?)`（server/engine/deferred-tools.ts，预编译 + `setActiveTools`，本次运行内有效，激活总数 ≤128）。Kumi 直接用 `deferMcpTools(tc, tools, meta, check, { force: true })` 一律按需加载；`load_integration` 复用 `DeferredGroup`（family "integration"）/ `initialActiveTools` / `activateDeferred`。

- 集成创建工具（`tools.ts:2209`）门控：`integrationCreator` 或接入模式；页头「正在接入 Shopify」（`target.name`）。
- Kumi 的集成动作改为「## 可用的系统集成」目录 + `load_integration(name)`（预编译、`setActiveTools`）；MCP 同理 `load_mcp`。普通 Agent 不变。
- 测试 `tests/kumi-load-integration.test.ts`：未加载时动作不在工具列表；加载后可调；10 个集成时首轮工具数 ≤ 40。

### S2-4 应用制作迁移（DB slot `kumi_on9`）

- `server/engine/apps/creation.ts` `startAppBuild`：不再 `ensureBuilderAgent`，建 Kumi 会话 `build = { kind: "app" }`；`appCreator` 工具门控同 S2-1。
- `publish_app`（`tools.ts:2475-2499`）：在 Kumi 会话里发布时，插槽**不**默认绑 `toolContext.agentId`；批 3 前先留空并在授权页提示选择（批 3 S3-3 改为自动生成）。
- 测试：`tests/app-creation.test.ts` 改写；Kumi 不会出现在任何 `agentBindings` 里。

### S2-5 入口按钮（无 DB）

- 按设计 §4.6 替换全部入口文案与打开函数：`OntologyPage.tsx:109`、`OverviewTab.tsx:127/174`、`TemplateDialog.tsx:216/275`、`NewScenarioDialog.tsx:96`、`IntegrationsTab.tsx:89`、`IntegrationDrawer.tsx:140`、`PublishDialog.tsx:213/236`、`CreateAppDialog.tsx:120`；`openOntologyAssistant / openScratchAssistant / openIntegrationAssistant / assistantLanding` 合并为 `openKumiBuild(kind, { prefill, target })`。
- 说明行「告诉 Kumi 你要分析什么，它会一步步问你」等三条；三语按设计 §8，与 `shared/i18n/locales/{en,ja}/ontology.ts` 现有译法校对。
- 测试 `tests/no-builder-copy.test.ts`：用户可见源文案里不出现「构建助手」「用 AI 搭建」。

### S2-6 删除构建助手（DB slot `kumi_on10`）

- 删 `ensureOntologyAssistant`、`ensureIntegrationAssistant`、`ensureBuilderAgent` 与路由 `POST /ontology/assistant`、`POST /integrations/assistant`；`shared/builder-agents.ts`、`src/app/builderAgents.tsx` 删除，调用点改用 `hiddenAgentIdsOf` 的 Kumi 部分。
- `ensureKumiAgents()` 补：构建助手的会话先改归 Kumi 并写 `build = { kind, active: false }`，再删行与设置键；指向构建助手的规则 / 应用插槽 / 评估按设计 §3.7 处理（规则与应用的生成函数批 3 才有：批 2 先把规则改指 Kumi 分析会话、应用插槽置空，批 3 S3-2 / S3-3 的 `ensure` 再补生成）。
- 测试：删 `tests/builder-agents.test.ts`；新 `tests/kumi-migrate.test.ts`（会话保留、标签、设置键清掉、幂等）。

### S2-7 批 2 回归（主线）

- 全量测试三库。走查：`ontology-journey-walkthrough.mjs` 改写为设计 §5.1 的新旅程（N1–N11，见 §V.2）；`ontology-scratch-walkthrough.mjs`（W7 改为 Kumi 回答）、`integrations-walkthrough.mjs`（「接入数据」）、`app-creation-walkthrough.mjs`（「新建应用」）。

---

## 批 3：Agent 的生成入口与「范围」页签

### S3-1 「范围」页签（DB slot `kumi_on9`）

- `src/features/agents/editor/ScopeTab.tsx`：本体（≤5）、资产 / 文件夹、连接（集成、MCP）、能不能写、评审线（设计 §6.2）；本体与连接控件从 `CapabilitiesTab.tsx` 挪来。
- 服务端：`AgentConfig.scope.assets` 在 `search_assets / read_reference / query_table` 上过滤（assets 分支的 `accessNow()`）；`scope.reviewLines` 与 `server/ontology/action-review.ts` 取更严；「可以写（自动执行）」→ `autoApprove`。
- `server/store.ts` zod `agentSchema` 加 `scope`；`validateScope`（只能比本体评审线更严）。
- 测试 `tests/agent-scope.test.ts`；`scripts/ontology-p1-ux-count.mjs` `EXPECTED` 改为「范围页签的本体控件」。

### S3-2 规则 Agent 自动生成 ①（DB slot `kumi_on10`）

- 规则开关文案「请 Agent 分析」→「交给 AI 分析」（`shared/ontology/rules.ts` RS、`ontologyRuleModel.ts`）；不再要选 Agent。
- `server/ontology/rule-agent.ts` `generateRuleAgent(ctx, rule)`：设计 §5.2；`normalizeThen()` 在 `agent` 为空时调用；`origin = { kind: "rule", ref: rule.id }`；规则删除时它的 Agent 若没有别处引用，一起删（先改会话归属给 Kumi）。
- `analysisAgent()` 的「必须绑定规则的本体」条件由生成保证。
- 测试 `tests/rule-agent-generate.test.ts`；`ontology-rule-respond-walkthrough.mjs` 同步。

### S3-3 应用专属 Agent ②（DB slot `kumi_on11`）

- `server/engine/apps/app-agent.ts` `generateAppAgent(ctx, app, slot)`：发布时为每个空插槽生成；授权页显示「自动生成」，可换。
- 测试：`tests/app-agent-generate.test.ts`；`app-ui-walkthrough.mjs` 同步。

### S3-4 存成 Agent ③ 与「让 Kumi 新建」④（DB slot `kumi_on9`）

- Kumi 工具 `draft_agent_from_session`：复用 `draftAgent()` 的起草与 `clampPermissions`，范围取本会话 `sources_used`；确认卡 `agent_draft`（可改名、增减范围）；编辑者以上能确认。
- 会话菜单「⋯ → 存成 Agent」（二级菜单，不放页头）。
- 「让 Kumi 新建」预填后走同一工具。
- 删 `POST /agents/draft` 的表单调用方（接口保留给工具内部用）。
- 测试 `tests/save-as-agent.test.ts`；`agent-create-walkthrough.mjs` 改写为 ③④ 两条路径。

### S3-5 评估对象 Kumi（DB slot `kumi_on10`）

- `server/evals/routes.ts`、`service.ts`：对象可选 Kumi；运行以评估发起人解析 Kumi 有效配置；`eval_runs.targetVersion`（S1-0 迁移里一并加的 INT NULL 列）记 `settings.assistant.version`。
- 前端对象选择器：「Kumi（工作空间配置 v3）」在首位。
- 测试：`tests/evals.test.ts` 加 Kumi 用例；`evals-walkthrough.mjs` 同步。

### S3-6 批 3 回归（主线）

- 全量测试三库；走查 `agent-create-walkthrough.mjs`、`evals-walkthrough.mjs`、`ontology-rules-walkthrough.mjs`、`app-ui-walkthrough.mjs`。

---

## V. 统一验收（三批全部完成后，主线）

### V.1 测试

- `pnpm check`；`pnpm test`、`test:pg`、`test:mysql`（`kumi_single`）。
- 全部 `scripts/*walkthrough*.mjs`；`billing-ux-count.mjs`、`ontology-p1-ux-count.mjs` 按新基线通过。

### V.2 首次使用旅程（`ontology-journey-walkthrough.mjs` 改写后加断言）

| 段 | 内容 | 点击 | 决定 |
|---|---|---|---|
| N1 | 首页「问 Kumi…」输入「帮我搭一个分析投放的本体」 | 1 | 0 |
| N2 | 进入搭建模式（页头 1/5）；提问卡选业务类型、广告账户 | 2 | 2 |
| N3 | 套模板 → 本体变更确认卡 | 1 | 1 |
| N4 | 缺 Shopify：同一对话接入，集成确认卡 | 1 | 1 |
| N5 | 去连接 → 填 Client ID / Secret → 回到会话 | 6 | 0 |
| N6 | 「连好了」→ 套数据包 → 变更确认 | 2 | 1 |
| N7 | 上传营销活动清单 → 预览 → 导入确认 | 3 | 1 |
| N8 | 分组规则（双 11）在对话里提出 → 确认 | 2 | 1 |
| N9 | 检查 → 发布确认卡（含待处理）→ 发布 | 2 | 1 |
| N10 | 「已发布，现在就可以问」→ 点一道 → 退出搭建，带「用到」的回答 | 1 | 0 |
| N11 | 追问复购 → Shopify 实时数据 | 1 | 0 |

硬指标：**≤ 11 步、≤ 25 次点击、≤ 8 个决定**（现状 14 段 / 约 41 次 / 9 个）；脚本断言这三个数与「全程无 Agent 字样的引导」。

### V.3 真实模型走查（用 Kumi 模型，三语各一遍截图）

1. 首次使用旅程（V.2）。
2. 场景二：自动规则「交给 AI 分析」→ 自动生成规则 Agent → 规则触发的分析会话。
3. 场景三：新建应用，应用要调 AI → 自动生成应用 Agent → 打开应用提问。
4. 会话里 @Agent；首页 @Agent。
5. 「把这套做法存成 Agent」→ 确认 → 在「连接与能力 → Agent」看到来源「对话」。
6. 多本体：两个场景都相关时 Kumi 先问用哪个；出处行写清本体与版本。
7. 权限：成员账号问一个只有所有者能看的本体，Kumi 答「没有权限 / 看不到」。

每条按「验的是哪种情况、哪些没验」写结论。第 1–3 条的每张截图与转录里不出现「新建 Agent」「绑定到 Agent」「选一个 Agent」（设计 §10.1-2）。

### V.4 验收文档

新建 `docs/product-review/2026-10-xx-single-assistant-acceptance.md`：设计 §10.1 的 11 条逐条结论与证据（截图路径、测试名）、V.2 实测步数、V.3 每条走查的情况覆盖与未覆盖、发现的问题与修复提交。README、`docs/ARCHITECTURE.md`、`docs/API.md`、`.env.example`（无新变量则写明「无」）同步核对。

---

## 任务依赖

```
main（含 assets-intent、memory-auto）
  └ S1-0 ─┬ S1-1 ─┬ S1-2
          │       ├ S1-3
          │       ├ S1-4
          │       └ S1-5
          └ S1-6
  S1-7 → S2-1 ─┬ S2-2
               ├ S2-3
               └ S2-4 → S2-5 → S2-6 → S2-7
  S2-7 → S3-1 ─┬ S3-2
               ├ S3-3
               └ S3-4 ; S3-5（独立）→ S3-6 → V
```

同一批内并行的任务 DB slot 已错开（kumi_on9 / on10 / on11）。
