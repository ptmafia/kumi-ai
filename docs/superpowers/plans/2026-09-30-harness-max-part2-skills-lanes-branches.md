# Harness 最大化 · 第二部分（Phase 3–5：Skills 原生化、子 Agent 走 lane、会话分支）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 技能目录与显式调用走 harness 原生 `resources`；子 Agent 在父会话 harness 的 `sub:<runId>` lane 上运行；会话支持重新生成、编辑重发、切换分支与条目标签。

**Architecture:** 新增 `skills-resources.ts`（Skill/PromptTemplate 资源构造）、`toolsets.ts`（父 Agent 与可达子 Agent 的工具集合并）、`branches.ts`（树读取与导航）。`wiring.ts` 抽出 `buildSessionHarness()` 供运行与分支操作共用；`runWithHarness` 接受 `RunRequest`（prompt / skill / template）。`call_agent` 改为在父 harness 上开 lane。`Runs` 表新增 `lane`、`parentRunId`、`parentToolCallId` 列。

**Tech Stack:** pi-agent-core（resources、`lane.skill`、`promptFromTemplate`、多 lane、`navigateTree`、`setLabel`、`Session.branch`）、TypeORM 迁移、React。

**Spec:** `docs/superpowers/specs/2026-09-30-harness-max-saas-design.md` §4 Phase 3–5；第一部分账本里的 Ruling 一并生效（MCP 连接仍按运行开关；解析器回退）。

## Global Constraints

- 与第一部分相同：测试 `node --import tsx --test tests/<file>.test.ts`，全量 `npm test`，`npm run check`，`npx vite build`。
- SSE 事件只做加法；新事件：`navigation`（分支切换完成）。
- 新列走三方言迁移，照 `1758000002000-InterruptedEffects.ts`。
- 每次运行都 `harness.setResources()`，与 `setTools` 同一节奏。
- 会话运行中（`sessions.activeRun` 非空）一切分支操作 409。

## Review Focus

1. **子 Agent 与父 Agent 同名工具（如 search_memory）**：子 lane 调用时读到的是子 Agent 的 toolContext（agentId、memory 作用域），不是父的。测试落在 Task 7。
2. **父运行被取消时子 lane 仍在跑**：`abortRunCascade` 必须能到达子 lane；子 lane 的 `Runs` 行落终态、`harness` 引用释放。测试落在 Task 7。
3. **分支操作打在正在运行的会话上**：一律 409，不改树。测试落在 Task 10。
4. **切换到一个包含子 lane 的历史分支**：子 lane 条目不算兄弟、不出现在主转录里，但 `subRuns` 仍能读出。测试落在 Task 10。
5. **`/模板名 参数` 里模板不存在**：API 404、UI 提示"没有这个模板"，不发出一次普通运行。测试落在 Task 4。

---

### Task 1: 技能与模板资源（`skills-resources.ts`）+ 系统提示词改用 `formatSkillsForSystemPrompt`

**Files:**
- Create: `server/studio/skills-resources.ts`
- Modify: `server/runtime.ts`（`buildSystemPrompt` 的技能段）
- Modify: `server/store.ts`（`agentSchema` 加 `promptTemplates`）、`shared/types.ts`（`AgentConfig.promptTemplates`、`PromptTemplateConfig`）
- Test: `tests/studio-skills-resources.test.ts`、`tests/unit.test.ts`（buildSystemPrompt 断言）

**Interfaces:**
- `export type PromptTemplateConfig = { name: string; description?: string; content: string }`
- `export function skillLocation(name: string): string` → `skills/<name>/SKILL.md`
- `export async function skillResourcesFor(ctx, skills: Resource<SkillConfig>[]): Promise<Skill[]>`（content 读 SKILL.md）
- `export function promptTemplatesFor(cfg: AgentConfig): PromptTemplate[]`
- `export const SKILL_LOAD_HINT = "读取技能全文请调用 load_skill(name)；技能包内引用文件请调用 read_skill_file(name, path)。"`
- `buildSystemPrompt(cfg, skills, memories)` 第三段改为：`formatSkillsForSystemPrompt(skills.map(→Skill 元数据)) + "\n" + SKILL_LOAD_HINT`。

- [ ] 写失败测试：`skillResourcesFor` 返回 `{name, description, content, filePath}`；`promptTemplatesFor` 过滤掉空 name；`buildSystemPrompt` 输出含 `<available_skills>`、`<location>skills/x/SKILL.md</location>` 与 `load_skill`。
- [ ] 实现；`agentSchema.promptTemplates = z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/), description: z.string().max(200).optional(), content: z.string().min(1).max(4000) })).max(20).default([])`。
- [ ] 全套通过；提交 `feat(skills): 技能目录改用 harness 原生格式；Agent 支持提示词模板配置`。

### Task 2: harness 挂 resources，每次运行 `setResources`

**Files:**
- Modify: `server/studio/harness.ts`（`AgentHarness.create` 传 `resources`）
- Modify: `server/studio/wiring.ts`（每次运行 `await harness.setResources({ skills, promptTemplates }, BACKGROUND_CONTEXT)`）
- Test: `tests/studio-harness.test.ts`

- [ ] 测试：createHarness 后 `harness.getResources()` 含绑定技能名；wiring 第二次运行前改绑技能，运行后 `getResources()` 变化。
- [ ] 实现；提交 `feat(studio): harness resources 承载技能与模板，按运行刷新`。

### Task 3: `RunRequest`——prompt / skill / template 三种运行方式

**Files:**
- Modify: `server/studio/wiring.ts`（`runWithHarness(ctx, agentId, sessionId, input: string | RunRequest)`；`acceptPromptWithLaneBusyRecovery` 改为接 `OperationRequest`）
- Modify: `server/api.ts`（`POST /sessions/:id/runs` body：`{ input } | { skill, input? } | { template, args? }`；`dispatchRun` 透传）
- Modify: `docs/API.md`
- Test: `tests/studio-wiring.test.ts`、`tests/integration.test.ts`

**Interfaces:**
- `export type RunRequest = { kind: "prompt"; text: string } | { kind: "skill"; name: string; additionalInstructions?: string } | { kind: "template"; name: string; args?: string[] }`
- `toOperationRequest(req: RunRequest, runId): OperationRequest`
- 未绑定技能 / 不存在模板：`lane.accept` 返回 `UnknownSkill` / `UnknownTemplate` → 运行 `failed`，但 API 层在 dispatch 前预检并直接 404（"该 Agent 没有绑定技能 X" / "没有这个模板"），不留下失败运行。

- [ ] 失败测试：skill 运行的第一条用户消息含 `<skill name="…"`；template 运行的用户消息完成了 `$1`/`$ARGUMENTS` 替换；未知模板 API 404 且 `runs` 表无新行。
- [ ] 实现；提交 `feat(run): 运行请求支持显式调用技能与提示词模板`。

### Task 4: 前端——`/` 命令菜单与 Agent 编辑器"提示词模板"

**Files:**
- Create: `src/features/conversation/SlashMenu.tsx`、`src/features/conversation/slash.ts`（纯函数：`parseSlash(draft)`、`matchCommands(draft, {templates, skills})`）
- Modify: `src/features/conversation/Composer.tsx`（输入以 `/` 开头时显示 SlashMenu；Enter 时若匹配到命令则 `onCommand`）
- Modify: `src/features/conversation/useConversation.ts`、`useRunStream.ts`（`sendCommand(req)`）
- Modify: `src/features/agents/editor/BasicSections.tsx`（新增 `PromptTemplatesEditor`，照 `StartersEditor`）、`src/features/agents/model.ts`（`promptTemplates` 归一化、校验：name 规则、content ≤ 4000、最多 20）
- Test: `tests/slash.test.ts`、`tests/agent-model.test.ts`、`tests/conversation-components.test.ts`

- [ ] 失败测试：`parseSlash("/weekly 市场部 转化率")` → `{name:"weekly", args:["市场部","转化率"], rest:"市场部 转化率"}`；`matchCommands("/we", …)` 前缀匹配模板与技能；未匹配返回空并提示；`SlashMenu` 渲染命令名与描述。
- [ ] 实现；`npm run check`、`npx vite build`；提交 `feat(ui): 输入框 / 命令菜单调用模板与技能；Agent 编辑器配置提示词模板`。

### Task 5: 迁移——`runs` 新增 `lane`、`parentRunId`、`parentToolCallId`

**Files:**
- Create: `server/db/migrations/1758000003000-RunLanes.ts`
- Modify: `server/db/entities.ts`（RunRow 与 Runs 列）、`server/db/data-source.ts`（迁移列表）
- Test: `tests/db-migration-seq.test.ts` 或新 `tests/db-migration-run-lanes.test.ts`

- [ ] 测试：新库迁移后三列存在、可为空；老库（先跑到 1758000002000）再迁移不报错。
- [ ] 实现（`ALTER TABLE runs ADD COLUMN …`，三方言；sqlite 用 `PRAGMA table_info` 判断幂等）；提交 `feat(db): runs 记录 lane 与父运行`。

### Task 6: 工具集合并（`toolsets.ts`）与多 Agent 模型注册

**Files:**
- Create: `server/studio/toolsets.ts`
- Modify: `server/studio/harness.ts`（`createHarness(..., extraAgents)` 为每个可达子 Agent 调 `resolveAgentModel`，demo 子 Agent 注册 demo provider）
- Modify: `server/studio/tools.ts`（`StudioToolContext.subToolsets?: Map<agentId, SubToolset>`）
- Test: `tests/studio-toolsets.test.ts`

**Interfaces:**
- `export type SubToolset = { agent: Resource<AgentConfig>; tc: StudioToolContext; tools: AgentHarnessTool<StudioToolContext>[] }`
- `export async function reachableSubAgents(ctx, root: Resource<AgentConfig>, maxDepth = MAX_AGENT_DEPTH): Promise<Resource<AgentConfig>[]>`（按 subAgentIds 递归，去重，深度 ≤ maxDepth）
- `export async function compileSubToolsets(rootTc): Promise<Map<string, SubToolset>>`（每个子 Agent 一个模板 tc：`depth: -1, chain: [], runId: ""`，MCP 连接并入 rootTc.mcpConnections）
- `export function mergeTools(parent: Tool[], subs: Map<string, SubToolset>): Tool[]`（按名去重，父优先）

- [ ] 失败测试：A→B→C 可达集合为 [B, C]；合并后工具名去重且父优先；子 Agent 的 MCP 工具名 `mcp_<id>_…` 出现在合并集合里。
- [ ] 实现；提交 `feat(studio): 父运行预编译可达子 Agent 的工具集并注册其模型`。

### Task 7: `call_agent` 走父会话 harness 的 lane

**Files:**
- Modify: `server/studio/tools.ts`（call_agent 主体）
- Modify: `server/studio/wiring.ts`（父运行 `compileSubToolsets` → `mergeTools` → `setTools`；`tc.subToolsets`）
- Modify: `server/studio/recovery.ts`（`settleStaleOperation` 处理所有 lane 的 open operation）
- Test: `tests/studio-tools.test.ts`（既有 call_agent 用例改断言）、`tests/studio-wiring.test.ts`

行为：
- 不再 `Sessions.insert`；`Runs.insert` 带 `sessionId: 父会话`、`lane: "sub:"+childRunId`、`parentRunId`、`parentToolCallId`。
- `const harness = peekHarness(ctx.workspaceId, parentSessionId)!.harness`（父运行持有引用；找不到 fail 500）。
- `parentTip = await toolContext.lane!.getTipId(context)`；`lane = await harness.lane("sub:"+childRunId, { createAt: parentTip }, context)`。
- `childTc = { ...subToolset.tc, runId: childRunId, sessionId: parentSessionId, depth: parent.depth+1, chain: [...parent.chain, target.id], lane }`（Map 字段共享引用）。
- `await lane.setActiveTools(subToolset.tools.map(t=>t.name), ctx)`；`setModel`（现有逻辑）；`setThinkingLevel(target.data.reasoningLevel==="off"?"off":…)`。
- `registerRun({ runId: childRunId, ctx, agent: target, tc: childTc, lane, sessionId: parentSessionId, parentRunId, turns: 0 })`；accept/drive 传 `runContext(childRunId, context)`。
- 用量：仍 `recordUsage` 到父 lane（sub lane 的 usage 已在同一 session 里，父 lane 汇总用于运行统计；`Runs.inputTokens` 取子 lane 的 usage 行：`session.storage` 不可达 → 用 `subscribeLaneEvents` 里 `usage` 事件累加到 childTc 的计数器）。
- 事件：`subscribeLaneEvents(lane, ctx, childRunId, labelFor, { runId: rootRunOf(childRunId), agentName })` 不变。
- 收尾：不再关 MCP 连接（属于父运行）；`cascadeLanes` / `cascadeParent` 不变。

- [ ] 失败测试：父运行调用 call_agent 后 `Sessions` 表无新行；父会话 `session.branch("sub:"+childRunId)` 有条目；`Runs` 行 `lane`/`parentRunId`/`parentToolCallId` 正确；子 lane 里 `search_memory` 读到的是子 Agent 的 agentId（用 agent 作用域记忆断言）；父运行 cancel 后子 `Runs` 行终态非 running。
- [ ] 实现；既有"限制 B/C/D"用例改为新断言；全套通过；提交 `feat(subagent): 子 Agent 在父会话 harness 的 lane 上运行`。

### Task 8: 会话详情读主 lane 分支 + `subRuns`

**Files:**
- Modify: `server/api.ts`（`jsonlMessages` 改用 `session.branch("main")`，新增 `subRuns`）
- Modify: `shared/types.ts`（`SessionDetail.subRuns`）
- Modify: `src/features/conversation/model.ts`（`buildTurns` 接 `subRuns`，按 `parentToolCallId` 挂到 call_agent 步骤的 children）、`useConversation.ts`
- Test: `tests/session-migration-read.test.ts`、`tests/conversation-model.test.ts`

- [ ] 失败测试：含子 lane 的会话，`messages` 不含子条目；`subRuns[0].messages` 含子 Agent 的工具调用；`buildTurns` 刷新后 children 非空。
- [ ] 实现；提交 `feat(session): 会话详情按主分支读取并附子 Agent 运行`。

### Task 9: `branches.ts`——树、导航、重发、标签（服务端）

**Files:**
- Create: `server/studio/branches.ts`
- Modify: `server/studio/wiring.ts`（抽出 `export async function buildSessionHarness(ctx, agent, sessionId)`；`acquireSessionHarness(ctx, sessionId)`）
- Test: `tests/studio-branches.test.ts`

**Interfaces:**
```ts
export type TreeNode = { id: string; parentId: string | null; seq: number; timestamp: number; type: EntryType; role?: string; preview?: string; label?: string; lane: "main" | "sub" | "alt" };
export type SiblingInfo = { index: number; total: number; targets: string[] }; // targets = 每个兄弟子树的叶子 entryId
export async function sessionTree(ctx, sessionId): Promise<{ tipId: string | null; nodes: TreeNode[]; siblings: Record<string /*user entryId on main path*/, SiblingInfo> }>
export async function navigateSession(ctx, sessionId, targetId: string | null): Promise<{ tipId: string | null }>
export async function resendFrom(ctx, sessionId, userEntryId: string, text?: string): Promise<{ runId: string }>  // text 缺省 = 原文（重新生成）
export async function labelEntry(ctx, sessionId, entryId, label: string | null): Promise<void>
```
规则：运行中 409；`userEntryId` 必须是主路径上的 user 消息；`lane` 归属：main 路径 → main；从各 `sub:*` lane tip 上溯可达且不在 main 路径 → sub；其余 → alt。兄弟 = 同 parentId 的 user 条目中 lane ≠ sub 者；target = 该兄弟子树里 seq 最大的非 sub 叶子。

- [ ] 失败测试（用假模型跑真实 harness）：两轮对话后 `resendFrom(第二条用户消息)` 形成兄弟，`siblings.total === 2`；`navigateSession(targets[0])` 后 `messages` 回到旧分支且包含旧回复；含子 lane 时子条目 lane==="sub" 且不计入兄弟；运行中 409；标签写读一致。
- [ ] 实现；提交 `feat(branches): 会话树读取、分支导航、编辑重发与条目标签`。

### Task 10: 分支 API

**Files:**
- Modify: `server/api.ts`：`GET /sessions/:id/tree`、`POST /sessions/:id/navigate {targetId}`、`POST /sessions/:id/resend {entryId, input?}`、`PATCH /sessions/:id/entries/:entryId {label}`；会话详情的每条 user 消息附 `siblings`、每条消息附 `label`
- Modify: `docs/API.md`
- Test: `tests/integration.test.ts`

- [ ] 失败测试：HTTP 层四个端点；运行中 409；跨工作空间 404。
- [ ] 实现；提交 `feat(api): 会话分支端点`。

### Task 11: 前端——重新生成、编辑重发、分支切换、标签

**Files:**
- Modify: `src/features/conversation/Messages.tsx`（`UserMessage` 增加 hover 操作：编辑重发；兄弟切换 `‹ i/n ›`；标签角标）、`Transcript.tsx`（最后一轮回复下"重新生成"）、`types.ts`（Turn.user 增 `siblings?`、`label?`）、`model.ts`、`useConversation.ts`（`regenerate`、`editResend`、`switchBranch`、`setLabel`；编辑模式：Composer 顶部显示"正在编辑第 N 轮的消息"条，onSend 走 resend）
- Test: `tests/conversation-components.test.ts`、`tests/conversation-model.test.ts`

- [ ] 失败测试：`UserMessage` 有兄弟时渲染 `1/2` 与两个切换按钮；无兄弟不渲染；`Transcript` 最后一轮非运行中渲染"重新生成"。
- [ ] 实现；`npx vite build`；提交 `feat(ui): 重新生成、编辑重发、分支切换与条目标签`。

### Task 12: 收尾

- [ ] `docs/ARCHITECTURE.md` 增"子 Agent 与分支"一节；`README.md` 功能表补"分支 / 显式调用技能 / 提示词模板 / 子 Agent 步骤刷新可见"；spec §1 第 3/4/5 行填证据。
- [ ] `npm test`、`npm run check`、`npx vite build` 全绿；提交。
