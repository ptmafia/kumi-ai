# Pi Studio 目标架构设计：迁移到 Pi Core Harness

**日期：** 2026-09-21
**状态：** 待评审
**商业目标：** 面向日本 B 端客户的 agent 编排平台，并对外提供 AI 能力

---

## 1. 背景

### 1.1 已完成的工作

八个 Phase 的外层改造已交付（48 项测试全绿）：记忆增删改、HITL 加固、API Key 与外部调用、Agent 调 Agent、资源版本与回滚、MCP OAuth、审计日志，以及四项 Core 能力接入（上下文摘要压缩、提示词缓存、推理档位、运行中插话）。

MCP OAuth 已对真实服务 `https://mcp.ptengine.com/open-api/v1/mcp` 完成端到端验证：动态注册、PKCE S256、scope 自动推导、RFC 8707 resource 参数全部按规范工作，凭证加密落库。

### 1.2 本次要解决的问题

上述改造全部是**外层加法**。清点 `pi-agent-core` 的导出面后发现：项目用手写代码重新实现了 `AgentHarness` 的大半能力，而且每一项都更弱。

| 项目手写 | Core 已有 | 差距 |
|---|---|---|
| `perform()` 动作账本（sha 幂等键 + actions 表） | `accept(OperationRequest)` / `getResult` / `drive` | Core 的操作模型含 admission、结果记录、中止请求，且与会话条目同源 |
| `steer`/`followUp`（我接了一半） | `steer` / `followUp` / `nextRun` / `cancelQueued` + `QueueMode` | 缺 `nextRun`、队列模式、取消排队项 |
| `summarizeDropped()` 滚动摘要 | `compact()` + `prepareCompaction` + `findCutPoint` | Core 在条目边界切且与会话树一致，摘要作为条目持久化而非塞进提示词 |
| 无 | `resume()` | **进程重启后恢复运行** —— 当前 `liveRuns` 在内存，重启即丢 |
| 无 | `navigateTree()` + `Branch` + `fork` | **分支会话** —— 当前 messages 表是纯线性 |
| 无 | `lane()` / `lanes()` | 并行泳道 |
| 自建 events 表 | `watch()` + `LaneSnapshot` + OTel telemetry | 可观测性与标准链路追踪 |
| 自建 sessions/messages 表 | `StorageBackedSession` + `JsonlSessionRepo` | 树形条目、用量归集、fork 快照 |

在旧地基上继续加分支和评估，等于把重构成本翻倍。因此先迁地基。

### 1.3 明确不在本次范围

- **国际化**：583 处硬编码中文保持现状，不投入。设计上把用户可见文案集中到少数位置，将来做时成本可控。
- **SSO / SAML / OIDC**：属于 A 组准入，与本次正交，单独立项。
- **APPI 合规与数据驻留**：同上，但存储设计需为其预留（见 §4.4）。
- **配额与计费**：属于 B 组平台化，依赖本次的用量归集，排在其后。

---

## 2. 目标架构

### 2.1 分层

```
浏览器 SPA / 外部系统（API Key）
        │
   server/api.ts        路由、鉴权、SSE
        │
   server/studio/       ← 本次新增的适配层
   ├── models.ts        StudioModels：把 provider 资源适配成 pi-ai 的 Models
   ├── filesystem.ts    StudioFileSystem：本地实现，S3 预留
   ├── sessions.ts      会话仓库：JsonlSessionRepo + SQLite 索引
   ├── tools.ts         把 tool/mcp/skill/memory 资源编译成 AgentHarnessTool[]
   └── harness.ts       构造并缓存 AgentHarness 实例
        │
   AgentHarness（Core）  操作幂等、队列、压缩、分支、恢复、泳道
        │
   Agent loop（Core）    模型循环与工具执行
```

`server/runtime.ts` 当前 1400 余行，承担了工具注册、审批、压缩、运行管理四件事。迁移后拆成上述四个文件，每个一件事。

### 2.2 职责边界

| 组件 | 拥有什么 | 不碰什么 |
|---|---|---|
| **AgentHarness** | 会话树、条目、操作生命周期、队列、压缩、用量 | 不知道工作空间、权限、审批 UI |
| **StudioModels** | provider 资源 → pi-ai Model，apiKey 解密注入 | 不缓存 token、不做重试策略（由 streamOptions 给） |
| **StudioFileSystem** | 路径解析与读写，租户目录隔离 | 不知道会话语义 |
| **SQLite** | 工作空间、身份、资源、索引、审计、API Key、评估 | 不存会话消息正文 |

---

## 3. AgentHarness 接入

### 3.1 构造

```ts
new AgentHarness({
  session,                    // StorageBackedSession，来自 JsonlSessionRepo
  models,                     // StudioModels
  model,                      // modelFor(provider, cfg.model, cfg.maxTokens)
  thinkingLevel,              // cfg.reasoningLevel（"off" 时省略）
  tools,                      // compileTools(ctx, agentConfig)
  toolContext: { ctx, agentId, runId },
  systemPrompt,               // 组装函数，含技能与记忆
  streamOptions,              // streamOptionsFor(provider, cfg)
  compaction: compactionSettingsFor(model.contextWindow, cfg.maxTokens),
  toolExecution: cfg.parallelTools ? "parallel" : "sequential",
  steeringMode: "drain",
  retry: { enabled: true, maxRetries: provider.data.maxRetries ?? 2, baseDelayMs: 1000 },
})
```

### 3.1.1 实测修正（spike 结论，2026-09-22）

以下四点由 Task 1 的探路实测得出，推翻或细化了本节原先基于类型定义的推断：

1. **`RetryPolicy` 没有 `maxAttempts` 字段**。原文档写的 `{ maxAttempts: N }` 会在运行时抛 `RangeError`。真实形状是 `{ enabled, maxRetries, baseDelayMs }`，上面的代码已修正。

2. **`model.provider` 必须是 provider 资源 id，不能是协议名**。现有 `modelFor()` 填的是 `provider.data.protocol`（`"openai"`/`"anthropic"`/`"openrouter"`）——在旧运行时这是死字段，无人读取，调度靠 `streamFor(provider)` 按协议选函数。但 `Models.getModel(providerId, modelId)` 与 `setProvider()` 都**以 provider 资源 id 为注册表主键**。实测不改会直接报 `model_unavailable`。

   更要紧的是第二层后果：**两个同协议的 provider 会互相覆盖**。用户同时配 OpenRouter 与自建 vLLM（都是 openai 协议）时，用协议名做键会导致其中一个不可用。`StudioModels` 必须以资源 id 为键逐个注册 Provider。

3. **`Models` 每一轮推理都会被重新查询**，不只 compaction。`AgentHarnessOptions.model` 只用于给 lane 播种初始身份，实际每次调用都走 `models.getModel()` 重新解析。因此 `StudioModels` 必须保证查找在整个会话生命周期内稳定可用——**provider 资源被删除或改名会导致运行中的会话报错**，这是迁移后新增的失败模式，需要在 §3.2 的审批/运行保护里一并考虑。

4. **`AgentHarnessStreamOptions` 没有 `fetch` 字段**，所以 `safeFetch` 无法从 harness 层透传下去，必须在构造 Provider 时就烘焙进它自己的 `stream`/`streamSimple` 闭包里。

### 3.1.2 工具契约的实际差异（spike 结论）

`AgentHarnessTool` 与项目现用的 `AgentTool` **契约完全不同**，第 2 期的工具编译层要按实测形状写：
- `execute` 签名变化
- `onUpdate` 现在是必填
- `signal` 参数被 `context.abortSignal` 取代
- 新增 `toolContext` 与 `invocation` 参数（用于幂等重放——这正是取代项目手写 action ledger 的机制）

### 3.1.3 构造与调用方式（spike 结论）

- `AgentHarness.create(options, chordContext)` 返回 `{ harness, open }`，不是直接 new
- 必须经 `harness.lane(name, ctx)` 拿到 lane，再 `lane.prompt(...)`，不能直接在 harness 上 prompt
- **流式事件订阅用 `lane.watch()`**，不是更粗粒度的 `harness.events`——第 2 期把 Harness 事件映射成现有 SSE 事件时以此为准

### 3.2 审批如何保留

当前的人在回路能力（拒绝理由、免审批白名单、独立超时、决策落库）**必须保留**，它们是 B 端客户的合规要求。

做法：审批挂在 Harness 的 `before_tool` 钩子上（**不是**工具的 `execute` 内部，理由见 §3.2.1）。钩子内 `await requestApproval(...)`，该函数：

1. 查 agent 的 `autoApprove` 白名单，命中则直接放行并记 `decidedBy: "auto"`
2. 否则写一条 `approval` 记录到 SQLite（保留现有表，作为审批的权威记录与审计来源）
3. 向 SSE 发 `approval_required`
4. 等待决策或 `approvalTimeoutSeconds` 超时
5. 拒绝时抛出带理由的错误，Harness 将其作为工具结果回传模型

**幂等由 Harness 的操作模型承担**，不再需要自己算 sha 键。审批表只记决策，不再兼任幂等账本 —— 这解决了当前 `actions` 表身兼二职的问题。

### 3.2.1 审批为什么挂 `before_tool` 而不是 `execute`（实测修正，2026-09-22）

本节修正本文档早期版本的一个错误假设。Task 5 实测（报告见 SDD 工作区 `task-5-report.md` 第 169-226 行）确认两个挂载点的**崩溃语义相反**：

| 挂载点 | 相对 `publishToolIntent()` 的位置 | 进程在等待审批时崩溃后的行为 |
|---|---|---|
| `before_tool` 钩子 | **之前**（这次调用尚未进入 `effect_pending`） | 钩子在每次准备执行该工具调用时重跑，等价于**重新问一遍人类** |
| 工具 `execute()` 内部 | **之后**（已持久化为 `effect_pending`） | 默认 `replay: "never"` 时 `recoverToolInvocation()` **不重调** `execute`，而是读上次 `onUpdate(..., {checkpoint:true})` 的检查点，合成一个"执行被中断"的工具结果回传模型 —— **等待中的审批被直接放弃** |

只有工具显式声明 `replay: "safe"`，`execute()` 方案才会在恢复时真的被重新调用（复用同一 `invocationId`，`setMemo` 的内容仍可读），但那需要每个需审批的工具自己设计"审批中"的 memo 读写协议。

**结论：挂 `before_tool`**，并叠加一层项目已有的资产 —— 审批决策本就持久在 `actions` 表（含 `decidedBy` / `reason`）。崩溃重启后钩子重跑时**先查表**：已有决策直接采用，无决策才向人发起。这既避免了 `replay: "safe"` 与 memo 去重协议的复杂度，又不会让用户重复批准同一个动作。

**前提（第 2 期必须先验证，不得假定）**：`before_tool` 钩子内能否拿到一个**跨进程崩溃保持稳定**的标识用于查表。
- 能拿到 → 实现"崩溃后不重复问"
- 拿不到 → 退化为"崩溃后重新问"。这仍然显著优于现状（现状是重启时把残留 `awaiting_approval` 一律标 `expired`、彻底丢弃）

### 3.3 运行恢复

`harness.resume(context)` 在进程启动时对每个有未完成运行的会话调用一次。需要在 SQLite 的 `sessions` 索引表加 `needsResume` 标记，启动时扫描。

这同时改善了 HITL 最脆的一环 —— 但**改善的程度取决于审批的挂载点**，不是自动获得的。

早期版本此处断言"待批审批的决策已落库，恢复后 Harness 重建操作状态，审批可以继续"，**这条已被 Task 5 实测证伪**：`open[]` 恢复的是"哪个 run 操作没跑完"这一粗粒度事实，而"某个工具调用正卡在等审批"是**另一个粒度**，Harness 并不单独持久化它。审批能否继续，完全取决于 §3.2.1 选择的挂载点。

---

## 4. 存储架构

### 4.1 三层职责

| 层 | 内容 | 形态 |
|---|---|---|
| 会话正文 | 消息树、分支、条目、用量行 | `data/sessions/<workspaceId>/<sessionId>.jsonl` |
| 索引与元数据 | 会话列表、agent 绑定、运行统计、审批、审计、API Key、评估 | SQLite |
| 技能文件 | SKILL.md、scripts、references | `data/skills/`（现状不变） |

SQLite 不再存 `messages` 表正文。`runs` 表保留，但退化为**索引与统计**：状态、token 数、成本、起止时间、关联的 session 与 branch tip。

`sessions` 表作为索引，迁移后的形状：

```sql
-- 现有列保留：id, workspaceId, agentId, name, archived, activeRun, createdAt, updatedAt
ALTER TABLE sessions ADD COLUMN storagePath TEXT;          -- 对应 jsonl 相对路径
ALTER TABLE sessions ADD COLUMN activeBranch TEXT;         -- 当前分支名
ALTER TABLE sessions ADD COLUMN lastPreview TEXT;          -- 最后一条消息摘要，供列表展示
ALTER TABLE sessions ADD COLUMN needsResume INTEGER NOT NULL DEFAULT 0;
```

`lastPreview` 让会话列表无需打开 JSONL 即可渲染；`needsResume` 由启动扫描使用（见 §3.3）。三者都是可从会话正文重建的派生数据，不是权威来源。

### 4.2 StudioFileSystem 契约

`JsonlStorage` 声明自己是 *"backed by an injected filesystem capability"*，只依赖 Core 的 `FileSystem` 接口：

```
cwd · absolutePath · joinPath · readTextFile · readTextLines
readBinaryFile · writeFile · appendFile · renameFile · fileInfo
```

本次实现 `LocalFileSystem`（node fs + 租户目录隔离 + 路径穿越防护，复用 `skills.ts:safePath` 的校验逻辑）。

### 4.3 S3 未来：一个必须正视的约束

**S3 没有原生 append，也没有原子 rename。** 而 JSONL 存储的写入模型恰恰是 append，fork 快照依赖 rename。直接实现 `S3FileSystem` 会在这两个方法上失真。

三个候选方案：

| 方案 | 做法 | 评价 |
|---|---|---|
| **A. 活跃本地 + 归档上云（推荐）** | 活跃会话的 JSONL 留在本地磁盘；会话归档或闲置超过阈值后整体上传 S3，读取时按需回源 | append 与 rename 都发生在本地，语义正确。符合"热数据本地、冷数据上云"的常规架构，也便于按租户做数据驻留 |
| B. 每条目一个 object | 放弃 JsonlStorage，自己实现 `Storage`，条目存成独立 object | 天然适配 S3，但要自己保证分支不变量，且丢掉 Core 的 fork 快照实现 |
| C. multipart upload 模拟 append | 用 S3 multipart 追加分片 | 分片有 5MB 下限，短会话浪费严重，且未完成的 multipart 需要额外清理 |

**本次只实现 `LocalFileSystem`**，但把接口边界定死，使 A 方案将来只需新增一个归档器（`SessionArchiver`），不改 Harness 层与业务层。

### 4.4 为合规预留

- 会话按 `<workspaceId>/` 分目录 → 删除租户 = 删目录 + 删 SQLite 行，满足 APPI 删除权
- 数据驻留 = 换 `LocalFileSystem` 的根路径或将来的 S3 region，不改业务代码
- 审计表已就绪，保留策略在 B 组补

### 4.5 旧数据迁移

当前库有 9 个会话、58 条消息。线性消息链天然是合法的树（每条的 parent 是前一条），写一个一次性脚本把 `messages` 表逐会话导出成 JSONL 条目即可。

`runs`、`actions`、`audit`、`api_keys`、`resources`、`resource_versions` 全部保留不动。

---

## 5. 分支

### 5.1 能力来源

`harness.navigateTree(targetId, options, context)` 加 Core 的 `Branch` / `fork` / `createForkSnapshot` 已提供完整实现，项目只需暴露接口与界面。

### 5.2 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/sessions/:id/tree` | 返回条目树结构（`scanBranchStructure`），供前端画分叉点 |
| POST | `/sessions/:id/navigate` | 切换到某条目（`targetId`），后续消息从该点续写 |
| POST | `/sessions/:id/fork` | 从当前 tip 建新分支，返回新 branch 名 |
| GET | `/sessions/:id/branches` | 列出分支及各自 tip |

### 5.3 与评估的连接

在分叉点用不同配置各跑一次，**唯一变量就是被改动的那一项**。用户选择保留哪个分支，这个选择本身即标注 —— 直接沉淀为评估样本，不需要额外的赞踩动作。

---

## 6. 反馈与评估

### 6.1 反馈

新表：

```sql
CREATE TABLE feedback(
  id TEXT PRIMARY KEY,
  workspaceId TEXT NOT NULL,
  sessionId TEXT NOT NULL,
  entryId TEXT NOT NULL,        -- 指向会话树中的条目
  rating TEXT NOT NULL,          -- "up" | "down"
  expected TEXT NOT NULL DEFAULT '',  -- 踩时填：期望的输出，直接成为评估断言
  userId TEXT NOT NULL,
  createdAt INTEGER NOT NULL
);
```

隐式信号一并采集，不额外建表，查询时聚合：`actions.status='rejected'` 加 `reason`（强负样本）、`runs.status IN ('cancelled','failed','limited')`、分支未被选中。

### 6.2 评估

```sql
CREATE TABLE datasets(
  id TEXT PRIMARY KEY, workspaceId TEXT NOT NULL, agentId TEXT NOT NULL,
  name TEXT NOT NULL, createdAt INTEGER NOT NULL
);
CREATE TABLE cases(
  id TEXT PRIMARY KEY, datasetId TEXT NOT NULL, input TEXT NOT NULL,
  expected TEXT NOT NULL DEFAULT '', assertions TEXT NOT NULL DEFAULT '[]',
  sourceSessionId TEXT, sourceEntryId TEXT, createdAt INTEGER NOT NULL
);
CREATE TABLE evals(
  id TEXT PRIMARY KEY, datasetId TEXT NOT NULL, agentId TEXT NOT NULL,
  versionId TEXT, status TEXT NOT NULL, passed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0, startedAt INTEGER NOT NULL, finishedAt INTEGER
);
CREATE TABLE eval_results(
  id TEXT PRIMARY KEY, evalId TEXT NOT NULL, caseId TEXT NOT NULL,
  sessionId TEXT NOT NULL, passed INTEGER NOT NULL, details TEXT NOT NULL
);
```

断言类型（`assertions` 为 JSON 数组）：

| type | 参数 | 判定 |
|---|---|---|
| `contains` / `not_contains` | `value` | 最终输出文本包含/不包含 |
| `tool_called` / `tool_not_called` | `name` | 运行中是否调用过该工具。**行为断言比文本断言可靠** |
| `max_turns` | `value` | 轮数上限 |
| `max_cost` | `value` | 成本上限（美元，由 provider 单价算出） |
| `judge` | `criteria` | 用指定 provider 做 LLM-as-judge，返回 pass/fail 与理由 |

执行：对每条 case 用指定 agent 版本创建一次真实运行（复用 `createRun`），跑完后按断言判定。评估运行标记 `mode: "eval"`，不进入用户会话列表。

`evals.versionId` 指向 `resource_versions`，使"改 prompt 前后对比"成为直接查询。

---

## 7. 执行环境

Core 的 `ExecutionEnv` 抽象（含 `FileSystem` 与 `Shell`）正是外部沙箱适配层该有的形状。

本次**不改变安全模型**：宿主机仍不执行技能脚本。做法是实现 `RemoteExecutionEnv`，其 `Shell.exec` 转发到工作空间配置的 `sandboxUrl`，沿用现有的 base64 打包协议与 2MB / 120KB / 60 秒限制。

好处：拿到 Core 的 `createBashTool` / `createReadTool` / `createEditTool` / `createWriteTool` 四个内置工具，它们全部经由注入的 `ExecutionEnv` 工作 —— 也就是全部落在外部沙箱里。当前 `run_skill_script` 单一工具升级为完整的文件读写与命令执行能力，且安全边界不变。

e2b 接入仍是写一个适配层服务（协议见 `docs/SANDBOX.md`），本设计不变更该协议。

---

## 8. 分期交付

每期结束：`npm test` 全绿、`npm run check` 无错、`npm run smoke` 通过。

| 期 | 内容 | 交付物 |
|---|---|---|
| **1** | `StudioFileSystem` + `StudioModels` + 会话仓库；一个最小 Harness 跑通单轮对话 | 新旧运行时并存，用环境变量切换 |
| **2** | 工具编译层：tool / mcp / skill / memory 资源 → `AgentHarnessTool[]`，审批挂到操作生命周期 | 功能与现状对齐，48 项测试全部改造通过 |
| **3** | 切换默认运行时，删除 `runtime.ts` 中被 Harness 取代的代码；旧数据迁移脚本 | 单一运行时，`messages` 表退役 |
| **4** | 分支：树接口、导航、fork、前端分叉视图 | 可在分叉点用不同配置对比 |
| **5** | 反馈：赞踩 + 期望输入 + 隐式信号聚合 | 开始积累标注 |
| **6** | 评估：数据集、断言、批量跑、版本对比 | 回答"改完是变好还是变坏" |
| **7** | `RemoteExecutionEnv` + Core 内置工具集 | 沙箱内的完整文件与命令能力 |
| **8** | `resume()` 接入 + 启动扫描 | 重启不丢运行，长时任务可靠 |

第 3 期是不可逆的切换点，之前每一期都能回滚。

---

## 9. 风险与取舍

| 风险 | 应对 |
|---|---|
| Harness 的 `Models` 接口需要适配，可能有未知约束 | 第 1 期先用最小实现跑通单轮对话，问题在最便宜的时候暴露 |
| 会话正文移出 SQLite 后，跨会话搜索变难 | Core 有 `search/index.ts`（`SessionSearchHit`），第 4 期一并接入；在此之前列表展示依赖 §4.1 的 `sessions.lastPreview`，全文检索暂缺 |
| 第 3 期切换点风险集中 | 第 1、2 期新旧并存且测试全覆盖；切换前用同一批输入在两套运行时上跑对比 |
| S3 的 append / rename 缺失 | 本次不实现 S3，但接口边界已定死；推荐 §4.3 的 A 方案 |
| 并行工具执行可能破坏隐式顺序依赖 | 保持 `sequential` 为默认，`parallelTools` 为 agent 级显式开关 |
| 评估的 LLM-as-judge 成本与抖动 | judge 断言标注为可选，默认推荐行为断言；judge 结果记录原始理由便于人工复核 |

---

## 10. 与商业目标的对应

| 商业诉求 | 本设计如何支撑 |
|---|---|
| B 端可靠性 | `resume()` 重启不丢运行；操作幂等由 Core 保证；审批决策与审计完整落库 |
| 对外提供 AI 能力 | API Key 与一步式运行已就绪；用量由 Harness 的 `recordUsage` 归集，为配额计费提供准确基础 |
| 可证明的质量 | 评估子系统 + 版本对比，能向客户出示回归结果 |
| 数据合规 | 按租户分目录，删除与驻留可控；审计表已就绪 |
| MCP 生态接入 | OAuth 已对真实服务跑通，企业客户可接自有 MCP |
