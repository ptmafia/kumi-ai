# Harness 最大化 · 第三部分（Phase 6–10：模型目录与成本、可观测性、图片、沙箱 ExecutionEnv、多实例 SaaS）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 pi-ai 内置目录接入 39 个 provider 并按目录价格计成本；harness / AI span 落库；图片输入；沙箱实现 `ExecutionEnv` 拿到 harness 内置 bash/read/write/edit 与 `loadSkills`；审批、插话、会话正文都能跨实例。

**Architecture:** 新增 `catalog.ts`（内置 provider 包装）、`telemetry.ts`（TelemetryContext → spans 表）、`sandbox-env.ts`（HTTP 版 ExecutionEnv）、`commands.ts`（跨实例命令表轮询）、`db-session/`（Storage 的数据库实现：内存态 + 提交日志写穿）。执行服务新增有状态 `/env/*` 协议。

**Tech Stack:** pi-ai `providers/all`、pi-telemetry `TelemetryContext`、pi-agent-core `harness/tools`、`harness/session/testing` 一致性套件、TypeORM 迁移。

**Spec:** `docs/superpowers/specs/2026-09-30-harness-max-saas-design.md` §4 Phase 6–10；前两部分账本的 Ruling 一并生效。

## Global Constraints

- 同前两部分：TDD、`npm test` / `npm run check` / `npx vite build` 全绿再提交；新列新表走三方言迁移。
- 新 SSE 事件只做加法：`run_cost`（可选）。
- 密钥绝不进 Model 对象 / 日志 / span 属性；span 属性走 `redactSecrets`。
- 沙箱：Studio 主进程永不在宿主机执行模型给的命令；本地开发执行器（`sandbox/local-executor`）只监听 127.0.0.1 且文档标红。

## Review Focus

1. **内置 provider 的 API Key 只来自工作空间密钥**：绝不回落到进程环境变量（`ANTHROPIC_API_KEY` 等），否则一个租户会用上运营方的 key。测试落在 Task 1。
2. **成本累计只计本次运行的 usage 行**：子 lane 的 usage 归子运行，父运行不重复加。测试落在 Task 3。
3. **图片超限或类型不在白名单**：400，不留 run 行；provider 不支持图片：400。测试落在 Task 7。
4. **沙箱 env 不可达时内置工具的表现**：工具结果 isError，运行不 fault。测试落在 Task 10/11。
5. **跨实例审批：决策进程没有 resolver**：只写库，驱动实例轮询到后继续；决策不会被标 expired。测试落在 Task 12。

---

### Task 1: `catalog.ts`——pi-ai 内置目录接入（protocol: builtin）
**Files:** Create `server/studio/catalog.ts`；Modify `server/store.ts`（providerSchema：`protocol` 加 `"builtin"`、`builtinProvider: z.string().max(80).optional()`）、`server/runtime.ts`（`modelFor` builtin 分支：目录里取 contextWindow/cost/input/reasoning，资源字段非 0 时覆盖）、`server/studio/models.ts`（`buildProvider` builtin 分支）、`shared/types.ts`；Test `tests/studio-catalog.test.ts`
**Interfaces:**
- `export function builtinCatalog(): { id: string; name: string; models: { id: string; name: string; contextWindow: number; maxTokens: number; reasoning: boolean; input: string[]; cost: {input:number; output:number} }[] }[]`
- `export function buildBuiltinProvider(ctx: Context, providerResource: Resource): Provider`——取 `builtinProviders().find(p=>p.id===data.builtinProvider)`，`id` 改成资源 id，`auth.apiKey.resolve` 只返工作空间密钥（无密钥返回 undefined），`stream/streamSimple/fetchDeferred` 包一层 `{...opts, fetch: safeFetch}` 与 `withMandatoryReasoningRetry`，`getModels()` 的每个模型 `provider` 改成资源 id。
- [ ] RED：`builtinCatalog()` 含 anthropic/openai/google 且模型带 contextWindow 与 cost；`buildBuiltinProvider` 的 resolve 返回工作空间密钥、无密钥时 undefined、设置了 `ANTHROPIC_API_KEY` 环境变量也不使用；`createStudioModels` 对 builtin 资源能 `getModel(resourceId, modelId)`；`modelFor` builtin 取目录 contextWindow。
- [ ] 实现；提交 `feat(models): 接入 pi-ai 内置 provider 目录（protocol builtin）`。

### Task 2: 目录 API 与连接表单
**Files:** Modify `server/api.ts`（`GET /providers/catalog`）、`src/features/settings/providers/providerForm.ts`、`ProviderFields.tsx`（协议选项"内置目录"→ provider 下拉 + 模型下拉，选中自动填 model/contextWindow/cost/supports*）、`docs/API.md`；Test `tests/integration.test.ts`、前端 providerForm 测试
- [ ] RED：GET 返回 39 个 provider；前端 `withBuiltinModel(draft, providerId, modelId)` 填充字段。
- [ ] 实现；`npx vite build`；提交。

### Task 3: 成本累计
**Files:** Create `server/db/migrations/1758000004000-RunCost.ts`（`runs.cost REAL/DOUBLE DEFAULT 0`）；Modify `server/db/entities.ts`、`server/studio/events.ts`（`usage` 事件累加到 `runOf(runId).cost`）、`server/studio/run-context.ts`（`cost: number`）、`server/studio/wiring.ts` 与 `tools.ts`（收尾写 `runs.cost`）、`shared/types.ts`（`Run.cost`）、`src/features/conversation/stats.ts`（会话统计显示成本）、README（成本来自目录价格）
- [ ] RED：一次运行后 `runs.cost` 等于 fixture usage × 资源单价；子运行的 cost 只记在子 run 行。
- [ ] 实现；提交 `feat(cost): 按 pi-ai 目录价格累计每次运行成本`。

### Task 4: `telemetry.ts` + spans 表
**Files:** Create `server/studio/telemetry.ts`、`server/db/migrations/1758000005000-Spans.ts`；Modify `server/db/entities.ts`、`server/studio/wiring.ts`、`server/studio/tools.ts`（accept/drive 的 Context 用 `withTelemetryContext(studioTelemetry(runId, ctx), runContext(...))`）、`server/api.ts`（`GET /runs/:id/spans`）、`docs/API.md`
**Interfaces:** `export function studioTelemetry(meta: { workspaceId: string; runId: string }): TelemetryContext`——`startSpan` 记录 `{id, parentId, runId, workspaceId, name, attributes(redacted JSON), startedAt, endedAt, status, error}`，回调完成后写库（enqueueRunWrite 同一队列）；`PI_TELEMETRY_STDOUT=1` 时同时 `console.log` 一行 JSON。
- [ ] RED：一次运行后 `spans` 表非空、存在 parentId 指向另一条的记录、name 来自 `HARNESS_TELEMETRY_SCHEMA`/`AI_TELEMETRY_SCHEMA`；属性里没有 API Key。
- [ ] 实现；提交 `feat(telemetry): harness 与 AI span 落库并可按运行查询`。

### Task 5: 运行级 abortSignal
**Files:** Modify `server/studio/wiring.ts`（每次运行一个 AbortController；`runContext(runId, withAbortSignal(signal, BACKGROUND_CONTEXT))`；cancel/timeout 时 `controller.abort()` + `requestAbort`）
- [ ] RED：挂起 provider 的运行被 cancel 后 fixture 观察到连接被关闭（socket close）在 1s 内。
- [ ] 实现；提交。

### Task 6: 追踪 UI（最小）
**Files:** Create `src/features/conversation/RunTrace.tsx`（对话框：按时间线列出 span 名、耗时、状态）；Modify `ConversationHeader.tsx` 或运行菜单加入口
- [ ] RED：组件渲染 span 行；实现；`npx vite build`；提交。

### Task 7: 图片输入（服务端）
**Files:** Modify `server/api.ts`（两个 runs 端点 `images: [{data, mimeType}]`；`json(req, 20MB)`）、`server/studio/wiring.ts`（`RunRequest.prompt.images`；`toOperationRequest` 带 `images`；provider `supportsImages` 预检）、`server/studio/session-read.ts`（image 块只回 `{type:"image", mimeType, size, index}`）、新端点 `GET /sessions/:id/entries/:entryId/images/:index`
- [ ] RED：白名单/大小/数量校验 400 且无 run 行；provider 不支持 400；支持时 fixture 收到 image_url 内容块；详情不含 base64；图片端点返回原图。
- [ ] 实现；提交 `feat(images): 运行请求支持图片输入`。

### Task 8: 图片输入（前端）
**Files:** Modify `Composer.tsx`（附件按钮 + 粘贴；缩略图与移除）、`useRunStream.ts`（send 带 images）、`useConversation.ts`、`Messages.tsx`（用户消息渲染图片）、`model.ts`
- [ ] RED：Composer 渲染附件缩略图；UserMessage 渲染 `<img>`；实现；提交。

### Task 9: 执行服务有状态协议 `/env/*`
**Files:** Modify `sandbox/e2b-executor/server.mjs`（`POST /env/open|exec|fs|close`，按 key 复用沙箱、空闲回收）；Create `sandbox/local-executor/server.mjs`（本地开发实现：node fs/child_process，根目录 `DATA_DIR/sandbox-local/<key>`，只监听 127.0.0.1）；Modify `docs/SANDBOX.md`
- [ ] RED：对本地执行器的 HTTP 测试（open→write→read→exec→list→remove→close）。
- [ ] 实现；提交 `feat(sandbox): 执行服务新增有状态 /env 协议与本地开发实现`。

### Task 10: `sandbox-env.ts`——`SandboxExecutionEnv implements ExecutionEnv`
**Files:** Create `server/studio/sandbox-env.ts`；Test `tests/studio-sandbox-env.test.ts`（用 Task 9 的本地执行器）
- 每个方法一次 HTTP 往返；错误映射 `FileError`/`ExecutionError`，绝不 throw；`exec` 支持 timeout、cwd、env、capture 截断。
- [ ] RED/实现；提交。

### Task 11: 内置工具与 `loadSkills`
**Files:** Modify `server/store.ts`（agentSchema `sandboxTools: z.boolean().default(false)`）、`shared/types.ts`、`src/features/agents/*`（开关）、`server/studio/tools.ts`（`StudioToolContext.env?`；开启时 `createBashTool/createReadTool/createWriteTool/createEditTool`；bash/write/edit 需审批、read 免；技能包同步到 `/home/user/skills/<name>/`，`loadSkills(env, dir)` 结果并入 resources 且 filePath 用真实路径）、`server/studio/wiring.ts`（运行开始 open env，结束 close）、README
- [ ] RED：开启 sandboxTools 的 Agent 运行时工具表含 bash/read/write/edit；bash 需审批；技能目录 location 是沙箱真实路径；env 不可达时工具结果 isError 而运行完成。
- [ ] 实现；提交 `feat(sandbox): Agent 可获得 harness 内置 bash/read/write/edit，技能包由 loadSkills 从沙箱加载`。

### Task 12: 审批跨实例
**Files:** Modify `server/studio/approval.ts`（等待 = 进程内 resolver 或 `APPROVAL_POLL_MS` 轮询 actions 行；`decideApproval` 无 resolver 时只写库、不改 expired）
- [ ] RED：清空进程内 pending 后决策 → 钩子仍在轮询中拿到 approved 并放行。
- [ ] 实现；提交。

### Task 13: 命令跨实例（`commands.ts` + `run_commands` 表）
**Files:** Create `server/studio/commands.ts`、`server/db/migrations/1758000006000-RunCommands.ts`；Modify `server/api.ts`（steer/cancel/queue 端点：本实例有 lane 直接执行；否则写命令行）、`server/studio/wiring.ts`（运行期间每 `COMMAND_POLL_MS` 拉取并执行）
- [ ] RED：直接往表里写一条 cancel 命令，运行在 1s 内 cancelled；steer 命令进入队列。
- [ ] 实现；提交。

### Task 14: `db-session/`——Storage 的数据库实现
**Files:** Create `server/studio/db-session/storage.ts`（`DbStorage implements Storage`：内存态 + `session_commits` 提交日志写穿；用 `prepareStorageCommit` / `validateCommittedWrites` 分配与校验 seq）、`repo.ts`（`DbSessionRepo`：create/open/delete）、迁移 `1758000007000-SessionStore.ts`（`session_meta`、`session_commits`）；Modify `server/studio/sessions.ts`（`SESSION_STORE=db` 时走 DbSessionRepo）；Test `tests/studio-db-storage.test.ts`（`createStorageConformance` 全部用例 + 重开会话回放一致）
- [ ] RED：一致性套件；实现；提交 `feat(session): 会话正文可存数据库（SESSION_STORE=db）`。

### Task 15: 实例标识
**Files:** 迁移 `runs.instanceId`、`runs.heartbeatAt`；`server/studio/wiring.ts` 写入并每 15s 心跳；`server/studio/recovery.ts` 启动收尾只处理本实例或心跳过期（`INSTANCE_STALE_MS`）的运行
- [ ] RED/实现；提交。

### Task 16: 收尾
- [ ] `docs/ARCHITECTURE.md` 增"多实例部署"一节；README 补功能表；spec §1 第 6–10 行证据；全绿提交。
