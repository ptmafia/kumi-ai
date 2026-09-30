# Pi Studio · 最大化 Harness 能力并按 SaaS 模式适配

**日期：** 2026-09-30
**基线：** `main` @ `fc43f5a`，分支 `feat/harness-max-saas`
**状态：** 已按 Nathan 的指令（"必须最大化使用 pi harness 能力，基于 SaaS 模式先适配实现，必须完成"）进入实施。会话为无人值守模式，所以本文里每个取舍都由实施者决定并标注 **[决定]**，Nathan 可在任何时候推翻，推翻后按新决定重做对应阶段。

---

## 1. 目标与判定标准

目标只有一句：**Studio 自己不再手写 harness 已经提供的能力，harness 提供的每一项能力都要有真实的调用方；同时运行时能在多实例、多租户的 SaaS 部署下工作。**

判定标准（完成时逐条核对）：

| # | 能力 | 完成的证据 |
|---|---|---|
| 1 | 生成参数真正生效 | ✅ 提交 0c52bf1：`tests/studio-generation.test.ts`、`tests/studio-wiring.test.ts`「生成参数：temperature 与 max_tokens 真正进入 OpenAI 协议请求体」「轮数守卫 …」 |
| 2 | Harness 按会话缓存、有生命周期 | ✅ 提交 5224c43 / 9624642 / 7900dca：`tests/studio-registry.test.ts`、wiring「同一会话连续两次运行复用同一个 AgentHarness 实例」「运行之间 Agent 改绑工具…」「队列：nextRun …」、integration「删除会话与归档会话都会关闭它的会话级 harness」；MCP 连接仍按运行开关（见 Phase 4） |
| 3 | Skills 走原生资源 | ✅ 提交 1af1034 / f02c07d / 7dce2d9 / d0848ea：`tests/studio-skills-resources.test.ts`、harness「createHarness 把绑定技能与提示词模板放进 harness resources」、wiring「运行请求 skill / template」、`tests/slash.test.ts` |
| 4 | 子 Agent 是 lane | ✅ 提交 5e44e1b / d06dc87：wiring「子 Agent 走 lane：不新建会话…」「会话详情读主分支并附 subRuns…」、conversation-model「刷新后子 Agent 的步骤由 subRuns 重建」；子 lane 从根建（不继承父历史） |
| 5 | 会话分支 | ✅ 提交 0f98418 / 86a17b5 / 93b9473：`tests/studio-branches.test.ts`、integration「分支 API…」、components「UserMessage：有兄弟分支…」「Transcript：最后一轮…重新生成」 |
| 6 | 模型层用 pi-ai 目录 | ✅ 提交 d067b08 / b24d3f8 / 15a4dd0：`tests/studio-catalog.test.ts`、settings「provider 表单 builtin 协议…」、wiring「成本：按连接单价与 usage 累计到 runs.cost…」；40 个内置 provider，凭据只来自工作空间密钥 |
| 7 | 可观测性 | ✅ 提交 43fd073 / e6586ed：wiring「telemetry：一次运行后 spans 表有 studio.run 根 span 与挂在其下的 harness 钩子 span，属性里没有 API Key」、`GET /runs/:id/spans`、会话菜单「查看运行追踪」 |
| 8 | 图片输入 | ✅ 提交 f74b822 / 7e1c3a5：wiring「图片：随 prompt 一起发到模型（OpenAI 协议的 image_url 块），会话详情不回传 base64」「图片：类型不在白名单…400」、components「Composer：有附件时显示缩略图与移除按钮」「UserMessage：带图片时渲染图片」 |
| 9 | 沙箱即 ExecutionEnv | ✅ 提交 513089d / 45b36bd / 3af413c：`tests/sandbox-local-executor.test.ts`、`tests/studio-sandbox-env.test.ts`（含 `loadSkills` 从沙箱加载）、`tests/studio-sandbox-tools.test.ts`「compileTools：开启 sandboxTools…产出 bash/read/write/edit；bash/write/edit 需审批、read 免」「内置工具在真实沙箱上执行」「沙箱不可用…isError」 |
| 10 | 多实例 SaaS | ✅ 提交 76b944f / 7ccb5b8 / 19b9c56 / 997e23a / 4e81ead：approval「跨实例：另一实例直接把 actions 行改成 approved…」、wiring「跨实例命令：…cancel…1 秒内 cancelled」「steer 行被驱动实例执行」「多实例：上一次运行由别的实例驱动时…先淘汰再重建」、`tests/studio-db-storage.test.ts`（`createStorageConformance` 全部用例 + `SESSION_STORE=db`）、`tests/studio-recovery-instance.test.ts` |

---

## 2. 不做什么

- 不做 SSO、计费结算、配额，只把它们依赖的用量与成本数据准备好。
- 不做分布式运行队列：一个会话同一时间仍只由一个实例驱动（沿用 `sessions.activeRun` 的数据库原子锁）。
- 不做新的 UI 视觉语言，所有新 UI 沿用 M0–M3 的组件与 token。
- 不重写 `events` 表与 SSE 协议：前端继续消费现有事件名，新增事件只做加法。
- 不删除 `run_skill_script`：保留给未开启沙箱工具的 Agent，文档标注为过渡方案。

---

## 3. 总体架构变化

```
浏览器 / 外部 API
   │
server/api.ts                 路由、鉴权、SSE（新增：分支、模板、技能调用、图片、队列、span 查询、目录）
   │
server/studio/
├── registry.ts      [新]  会话级 AgentHarness 注册表：acquire / release / 空闲淘汰 / close
├── run-context.ts   [新]  runId → {ctx, agent, toolContext, lane}；Context 值键；per-lane systemPrompt / toolContext 解析
├── generation.ts    [新]  before_payload（temperature / max_tokens）与 maxTurns 守卫
├── telemetry.ts     [新]  TelemetryContext 实现：span 落库 + 可选 stdout JSON
├── branches.ts      [新]  分支操作：navigate / regenerate / edit-resend / label / 树结构读取
├── catalog.ts       [新]  pi-ai 内置目录接入：builtin provider → 工作空间密钥注入 + safeFetch
├── sandbox-env.ts   [新]  SandboxExecutionEnv：HTTP 客户端实现 ExecutionEnv
├── commands.ts      [新]  跨实例命令表轮询：steer / followUp / nextRun / cancel / approval 决策
├── db-session/      [新]  TypeormStorage + DbSessionRepo：Storage 接口的数据库实现
├── harness.ts       [改]  只负责把 registry 需要的配置组装出来；hooks 注册一次
├── wiring.ts        [改]  用 registry 拿 harness；Context 带 abort + telemetry；子 lane 事件
├── tools.ts         [改]  call_agent 改 lane；skills 用 resources；沙箱内置工具编译
├── events.ts        [改]  新增 queue_update / navigation / lane 事件映射
├── approval.ts      [改]  等待改为「进程内 resolver 快路径 + 数据库轮询慢路径」
└── sessions.ts      [改]  SESSION_STORE=jsonl|db 二选一；分支感知的消息读取
sandbox/e2b-executor/server.mjs [改]  新增有状态沙箱协议 /env/*
```

关键原则：

1. **harness 是会话级单例。** 一个会话在一个实例上最多一个 `AgentHarness`，多次运行、多个 lane 共用；hooks 只注册一次，按 `event.runId` 到 `run-context` 查这次运行的 ctx / agent / toolContext。
2. **一切 per-lane 差异通过 Context 值传递。** `lane.accept/drive(…, context)` 传入带 `RUN_KEY=runId` 的 Context；harness 的 `toolContext` 与 `systemPrompt` 都用函数形式，从 Context 反查这次运行。这是 harness 文档支持的用法（`AgentHarnessToolContextSource`、`systemPrompt(toolContext, context)`）。
3. **数据库是跨实例的唯一共享面。** 审批、插话、停止都先落库再由驱动实例执行；会话正文可选存库。

---

## 4. 分阶段设计

每个阶段独立可交付、独立测试、独立提交。顺序即依赖顺序。

### Phase 0 · 基线与 spike

- 新 worktree 安装 `main` 的依赖，跑全量测试得到基线数字。
- 三个 spike（一次性脚本，不入库）：
  - S1：同一 `AgentHarness` 上两条 lane 并发 `prompt`，各自 `watch` 收到各自的事件，`LaneBusy` 互不影响。
  - S2：`toolContext` 与 `systemPrompt` 用函数形式，能从 `drive(…, context)` 传入的 Context 值区分 lane。
  - S3：`navigateTree(parentOfUserEntry)` 后再 `prompt` 同一段文本，`scanBranchStructure` 能看出两个兄弟用户条目；再次 `navigateTree` 到旧兄弟能切回。
- **[决定]** 任一 spike 失败即调整对应阶段设计，不改目标。

### Phase 1 · 生成参数与轮数守卫

- `generation.ts`：
  - `before_payload` 钩子：按 `model.api` 写入 `temperature`；openai-completions 按 `compat.maxTokensField` 写入 `max_tokens` 或 `max_completion_tokens`；anthropic 已由 `model.maxTokens` 覆盖，不重复写。
  - `maxTurns`：订阅 `turn_end`，按 runId 计数，达到 `cfg.maxTurns` 时 `lane.requestAbort(runId)`，取消原因写"已达到最大轮数"。`before_run_end` 不用于此：它在运行结束时才触发。
- 测试：用 `before_payload` 捕获真实 payload；用假模型让运行连续调用工具，断言在第 N 轮停止且 `runs.error` 为轮数原因。

### Phase 2 · Harness 生命周期与队列

- `registry.ts`：
  - `acquireHarness(ctx, sessionId)`：按 `(workspaceId, sessionId)` 缓存；不存在则 `createHarness`，MCP 连接随 harness 存活；返回 `{harness, release}`。
  - 引用计数为 0 且空闲超过 `HARNESS_IDLE_MS`（默认 10 分钟）→ `harness.close()` 并关闭 MCP；会话删除 / 归档 → 立即 close；进程停机 → `drainHarnessRuns` 后 close all。
  - 配置变化：每次运行计算 `configHash(agent, tools, mcp, skills)`；变了就 `harness.setTools()` 并更新 registry 里的配置；systemPrompt 是函数，天然读最新。
- `run-context.ts`：`registerRun(runId, {ctx, agent, tc, lane})` / `runOf(runId)` / `RUN_KEY`；`resolveToolContext(context)` 与 `resolveSystemPrompt(tc, context)`。
- 审批钩子改造：`createApprovalHook()` 不再闭包 `ctx/agent`，从 `runOf(event.runId)` 取。
- 队列：`POST /runs/:id/steer` 增加 `mode: "nextRun"`；`DELETE /runs/:id/queue/:entryId` → `cancelQueued`；`queue_update` 映射为 SSE `queue_updated`；前端在输入框上方显示排队项与取消按钮。
- 测试：同会话两次运行拿到同一 harness 实例；空闲淘汰后再运行重新构造；删除会话触发 close；取消排队项后 `queue_updated` 为空。

### Phase 3 · Skills 原生化与提示词模板

- 技能目录：`resources.skills` = 绑定技能的 `{name, description, content: SKILL.md, filePath: "skills/<name>/SKILL.md"}`；系统提示词用 `formatSkillsForSystemPrompt(skills)` 生成目录段，替换手写 JSON。
- `load_skill` 保留（模型按 filePath 找不到真实文件系统时的读取入口），实现改为从 `harness.getResources()` 取内容；`read_skill_file` 不变。
- 显式调用：`POST /sessions/:id/runs` 增加 `{skill: name, input?}` → `lane.skill(name, input)`；未绑定返回 403。
- 提示词模板：Agent 新字段 `promptTemplates: {name, description, content}[]`（最多 20 条，content 支持 `$1 … $ARGUMENTS`）；`resources.promptTemplates`；`POST /sessions/:id/runs {template: name, args?: string[]}` → `lane.promptFromTemplate`。
- UI：Composer 输入 `/` 弹出模板与技能列表；Agent 编辑器新增"提示词模板"分组。
- **[决定]** `starters` 保持原样，不合并进模板：它是首页引导语，不是可带参数的命令。

### Phase 4 · 子 Agent 走 lane

- `call_agent`：在父会话的 harness 上 `harness.lane("sub:" + childRunId, {createAt: null})`；`registerRun(childRunId, …)`；`lane.setActiveTools(childToolNames)`、`setModel`、`setThinkingLevel`；`accept + drive` 传入带 `RUN_KEY=childRunId` 的 Context。
- harness 工具集 = 父 Agent 工具 ∪ 所有可达子 Agent 工具（按 `subAgentIds` 递归到 `MAX_AGENT_DEPTH`）。同名工具取父 Agent 的定义；**[决定]** 同名工具的执行语义全部读 toolContext，所以描述文案上的差异可接受，并在 `call_agent` 描述里说明可用子 Agent 列表来自当前 Agent。
- 子运行不再新建 `Sessions` 行；`Runs` 行保留（`sessionId` 指向父会话，新增 `lane` 列与 `parentRunId` 列）。
- 事件：子 lane 订阅仍映射到 `childRunId`，并按现状转发到根 run。
- 读取：会话详情增加 `subRuns: [{runId, lane, parentRunId, messages}]`，从各 `sub:*` 分支读；前端 Steps 的 children 在刷新后由它重建。
- 迁移：老的子会话不动，只是不再产生。
- 测试：父运行调用 `call_agent`，断言 `Sessions` 表没有新行、父会话 JSONL 出现 `sub:` 分支、会话详情返回子步骤、审批转发仍到根 run。

### Phase 5 · 会话分支

- `branches.ts`：
  - `tree(session)` → `{tipId, entries: EntryStructure[] + 消息摘要}`。
  - `navigate(sessionId, targetId)` → `lane.navigateTree(targetId, {summarize: false})`。
  - `resend(sessionId, userEntryId, text, images?)` → 校验该条目是 main lane 上的用户消息 → `navigateTree(entry.parentId)` → 新运行 `prompt(text)`；`regenerate` = `resend` 用原文。
  - `label(sessionId, entryId, label)` → `harness.setLabel`。
- API：`GET /sessions/:id/tree`、`POST /sessions/:id/navigate`、`POST /sessions/:id/resend`、`PATCH /sessions/:id/entries/:entryId`。会话运行中一律 409。
- 会话详情的消息读取改为"当前 tip 所在分支"，并为每条用户消息附 `siblings: {index, total, ids}`。
- UI：用户消息 hover 出"编辑重发"，最后一条回复出"重新生成"；有兄弟时显示 `‹ 1/2 ›` 切换；条目标签在消息角标显示，可编辑。
- 测试：spike S3 的场景变成正式测试；运行中 409；跨工作空间 404。

### Phase 6 · 模型层接 pi-ai 内置目录与成本

- `providerSchema.protocol` 新增 `"builtin"`；新增 `builtinProvider: string`（必须在 `getBuiltinProviders()` 内）。`model`、`contextWindow`、`inputCost`、`outputCost`、`supportsReasoning`、`supportsImages` 在 builtin 模式下由目录带出，用户仍可覆盖 `model`。
- `catalog.ts`：`buildBuiltinProvider(resource)` = 取 `builtinProviders()` 里对应项，替换 `auth.apiKey.resolve` 为工作空间密钥，包一层 safeFetch 与 `withMandatoryReasoningRetry`，`id` 改为资源 id。
- `GET /api/providers/catalog` 返回 provider 与模型列表（含 contextWindow、cost、input 能力、reasoning）。
- 成本：订阅 harness `usage` 事件，`row.usage.cost.total` 累加到 `runs.cost`（新列，迁移）；会话详情与运行列表展示；README 改为"成本来自 pi-ai 目录价格"。
- UI：连接抽屉新增"内置目录"模式：选 provider → 选模型 → 自动填充。
- 测试：builtin provider 注入的 resolve 返回工作空间密钥；fetch 走 safeFetch；usage 事件累计成本。

### Phase 7 · 可观测性与 Context

- `telemetry.ts`：`StudioTelemetry implements TelemetryContext`，span 结束时写 `spans` 表（id、parentId、runId、workspaceId、name、attributes JSON、startedAt、endedAt、status、error）；`PI_TELEMETRY_STDOUT=1` 时同时打印一行 JSON。
- 每次运行构造 `runContext = withTelemetryContext(telemetry, withAbortSignal(BACKGROUND_CONTEXT, controller.signal))`，传给 `accept / drive / 工具`。取消运行时 `controller.abort()` 加 `requestAbort`。
- API：`GET /runs/:id/spans`；UI：运行详情抽屉里的"追踪"页签，按时间线列出 span。
- 测试：一次运行后 `spans` 表有 `harness.run` 与 `ai.*` span，父子关系正确；abort 后 provider fetch 收到 abort。

### Phase 8 · 图片输入

- `POST /sessions/:id/runs` 与外部 `POST /agents/:id/runs` 接受 `images: [{data: base64, mimeType}]`，最多 4 张、单张 ≤ 5 MB、合计 ≤ 12 MB，mimeType 白名单 png/jpeg/webp/gif；provider 不支持图片返回 400。
- 走 `lane.prompt(text, images)`；`jsonlMessages` 返回 image 内容块 `{type:"image", mimeType, size}`（不回传 base64，另有 `GET /sessions/:id/entries/:entryId/images/:index`）。
- UI：Composer 支持粘贴 / 选择图片，缩略图与移除；Transcript 渲染图片。
- **[决定]** 图片存在会话正文里（JSONL / 数据库），不另建对象存储；这是当前存储层的既定边界。

### Phase 9 · 沙箱 ExecutionEnv 与内置工具

- 执行服务新增有状态协议（保留旧 `POST /` 兼容）：
  - `POST /env/open {key}` → `{envId}`（key 由 Studio 生成：`workspaceId/sessionId`，同 key 复用同一沙箱，空闲 `SANDBOX_TIMEOUT_MS` 后回收）
  - `POST /env/exec {envId, command, cwd?, env?, timeout?}` → `{exitCode, stdout, stderr, truncated}`
  - `POST /env/fs {envId, op, …}`：op ∈ read / readLines / readBinary / write / append / rename / info / list / exists / mkdir / remove / tempDir / tempFile / canonical
  - `POST /env/close {envId}`
- `sandbox-env.ts`：`SandboxExecutionEnv implements ExecutionEnv`，每个方法一次 HTTP 往返，错误映射到 `FileError` / `ExecutionError`，绝不 throw。
- Agent 新字段 `sandboxTools: boolean`（默认关）。开启且工作空间配置了执行服务时，编译 `createBashTool()`、`createReadTool()`、`createWriteTool()`、`createEditTool()`，toolContext 带 `env`；bash / write / edit 需审批，read 不需要。
- 技能：开启沙箱工具的 Agent，运行前把绑定技能包同步到沙箱 `/home/user/skills/<name>/`，`loadSkills(env, "/home/user/skills")` 得到 `Skill[]`（filePath 真实），替换 Phase 3 的虚拟 filePath；模型可用 read 工具直接读技能文件。
- 测试：用 `NodeExecutionEnv` 指向临时目录跑内置工具编译与审批策略；用假 HTTP 服务测 `SandboxExecutionEnv` 的每个方法与错误映射；`loadSkills` 从临时目录加载出目录。

### Phase 10 · 多实例 SaaS

- **审批跨实例**：`before_tool` 等待改为：先注册进程内 resolver；同时每 `APPROVAL_POLL_MS`（默认 1000）读一次 `actions` 行，状态变为 approved / rejected 即落定。`decideApproval` 只负责写库并唤醒本地 resolver（若有）。去掉"运行不在当前进程"的 expired 分支。
- **命令跨实例**：新表 `run_commands(id, runId, kind, payload, createdAt, handledAt)`；`steer / followUp / nextRun / cancelQueued / cancel` 的 API 先写命令行；驱动实例在运行期间每 `COMMAND_POLL_MS`（默认 500）拉取并执行。本实例有 lane 时走快路径直接执行并同时写行标记已处理。
- **会话正文入库**：`db-session/`：
  - 表：`session_entries(sessionId, id, parentId, seq, timestamp, type, customType, payload)`、`session_values(sessionId, key, seq, payload)`、`session_lists(sessionId, key, seq, elementId, payload, deleted)`、`session_usage(sessionId, id, seq, payload)`、`session_meta(sessionId, seq, metadata)`；`seq` 由 `session_meta` 行内计数器在事务里分配。
  - `TypeormStorage implements Storage`；`DbSessionRepo` 提供 `create / open / delete`；fork 不实现（`SliceNotImplemented`），分支功能不依赖 fork。
  - `SESSION_STORE=jsonl|db`，默认 jsonl 保持现状；`db` 时 `openSessionStore` 走新仓库。
  - 用 `@earendil-works/pi-agent-core/harness/session/testing` 的一致性套件跑 `TypeormStorage`（sqlite 内存库）。
- **实例识别**：`runs.instanceId` 列记录驱动实例；启动收尾只处理本实例 id 的陈旧运行，或 `lastHeartbeat` 超过 `INSTANCE_STALE_MS` 的运行。

---

## 5. 数据变更汇总

| 表 | 变化 | 阶段 |
|---|---|---|
| runs | + `lane`、`parentRunId`、`cost`、`instanceId`、`heartbeatAt` | 4 / 6 / 10 |
| spans | 新表 | 7 |
| run_commands | 新表 | 10 |
| session_* 五张表 | 新表 | 10 |
| resources(agent).data | + `promptTemplates`、`sandboxTools` | 3 / 9 |
| resources(provider).data | + `protocol: builtin`、`builtinProvider` | 6 |

全部通过 TypeORM 迁移，三方言各写一份，沿用 `server/db/migrations/` 现有模式。

---

## 6. 错误处理原则

- harness 返回的 `Result` 一律显式分支，`err` 转成用户可读中文并保留 `_tag` 进日志。
- 跨实例轮询失败只记日志，不中断运行；审批轮询失败连续 5 次后按超时处理。
- 沙箱 HTTP 失败映射到 `FileError("unknown")` / `ExecutionError("spawn_error")`，工具结果 `isError=true`，不 throw。
- 注册表 close 失败只记日志并从缓存移除。

---

## 7. 测试策略

- 每阶段先写失败测试再实现（TDD）；所有 harness 相关测试沿用 `tests/studio-*.test.ts` 的假模型（demo provider / 自定义 stream）模式，不打真实模型。
- 全量 `npm test` 在每阶段结束时必须全绿，`npm run check` 无错误。
- 走查脚本 `scripts/ui-walkthrough.mjs` 在 UI 阶段（2 / 3 / 5 / 6 / 8）结束时补步骤。
- Phase 10 的 Storage 用 SDK 自带一致性套件验证。

---

## 8. 风险

| 风险 | 应对 |
|---|---|
| S1/S2 spike 失败：harness 不支持一个实例上多 lane 并发或 per-lane 上下文 | 退回"子 Agent 独立 harness 但共享 Session 对象"，仍满足"条目在父会话里" |
| 工具集合并导致模型看到与自己无关的工具 | `setActiveTools` 每 lane 限制；测试断言父 lane 的 activeTools 不含子 Agent 独有工具 |
| Storage 实现细节（seq 分配、list 语义）理解偏差 | 一致性套件是唯一判定；任何一条不过就不启用 `SESSION_STORE=db` |
| 阶段间冲突（wiring.ts / tools.ts 被反复改） | 严格顺序实施，每阶段单独提交；不并行改同一文件 |
| 工程量大 | 每阶段结束更新 §1 表格的"完成的证据"列为实测链接（测试名 / 提交号），未完成的明确标注 |
