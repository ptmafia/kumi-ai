# Harness 迁移执行计划 · 第 2 期（工具编译层与审批）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把现有 8 个内置工具与 MCP 动态工具编译成 `AgentHarnessTool[]`，并把人在回路审批从「工具内联 + 内存 Map」改为挂在 Harness 的 `before_tool` 钩子上，同时把 Harness 事件映射成现有 SSE 事件。

**Architecture:** 新增 `server/studio/tools.ts`（工具编译）与 `server/studio/approval.ts`（审批钩子），扩展 `server/studio/harness.ts`（挂钩子、挂事件订阅）。第 2 期结束时新运行时功能完整但**仍非默认**，旧 `runtime.ts` 不动；第 3 期才切换并删除旧代码。

**Tech Stack:** Node 22 · TypeScript · SQLite(node:sqlite) · pi-agent-core 0.85.1 · pi-ai 0.85.1

**Spec:** `docs/superpowers/specs/2026-09-21-harness-migration-design.md`（§3.1.2 工具契约、§3.2 + §3.2.1 审批、§3.1.3 事件订阅）

**前置实测依据:** `.superpowers/sdd/2026-09-22-harness-migration-phase1-3/task-5-report.md` 第 131-274 行。第 1 期产出 `server/studio/` 下的 filesystem / models / sessions / harness 四个文件已完成并通过审查，基线 `npm test` 88/88。

## Global Constraints

- 所有出站请求必须经 `safeFetch`（DNS 解析 + 私有地址拦截），不得绕过
- 所有密钥落库经 `encrypt()`，读取经 `decrypt()`
- schema 变更用 `addColumn()` 幂等迁移，不破坏既有数据
- 错误文案中文，与既有风格一致
- **人在回路的现有能力必须全部保留**：拒绝理由、免审批白名单（`autoApprove`）、单动作审批超时（`approvalTimeoutSeconds` 默认 300s）、决策落库（`actions` 表的 `decidedBy` / `reason`）
- 会话正文存 `data/sessions/<workspaceId>/<sessionId>.jsonl`；SQLite 只存索引与元数据
- `FileSystem` 抽象是 S3 未来的唯一切口，业务层不得直接用 `node:fs`
- **新旧运行时并存，旧的仍是默认**。本期任何任务都不得改变 `server/runtime.ts` 的默认行为
- 前端不在本期范围（不要动 `src/`）
- 每个 Task 结束：`npm run check && npm test && npm run build && npm run smoke` 全过，测试数只增不减

## 三个同名 `Context` 的消歧（每个任务都会遇到）

| 来源 | 形状 | 建议别名 |
|---|---|---|
| chord（Core 的执行上下文） | `{abortSignal, value(key)}` | `ChordContext` |
| `AgentHarnessOptions.toolContext`（业务自定义） | 本期定义为 `StudioToolContext` | 就叫 `StudioToolContext` |
| `server/store.ts` | `{workspaceId, userId, role, ...}` | `StudioContext` 或保持 `Context` |

工具的 `execute` 第 6 参是 **ChordContext**，`AbortSignal` 从 `context.abortSignal` 取（旧的 `signal?` 第 3 参已不存在）。

---

## 文件结构

| 文件 | 职责 | Task |
|---|---|---|
| `server/studio/approval.ts` | `before_tool` 审批钩子；白名单、落库、SSE、超时、拒绝理由、崩溃去重 | 6 |
| `server/studio/tools.ts` | `StudioToolContext` 类型 + 工具编译骨架 + 各工具实现 | 7-11 |
| `server/studio/harness.ts` | 挂审批钩子、挂 `lane.watch()` 事件订阅（扩展，不重写） | 6, 12 |
| `server/studio/events.ts` | `LaneSnapshot` / `HarnessEvent` → 现有 SSE 事件的映射 | 12 |

---

## Task 6：`before_tool` 审批钩子

**先做这个任务的理由：** 审批语义是本期唯一一处「选错要返工全部工具」的设计决策，最高风险应最先落地验证。本任务用一个测试专用的假工具即可验证，不依赖任何真实工具编译。

**Files:**
- Create: `server/studio/approval.ts`
- Modify: `server/studio/harness.ts`（构造时注册钩子）
- Test: `tests/studio-approval.test.ts`

**Interfaces:**
- Consumes: `createHarness(ctx, agent, sessionId)`（第 1 期产出）
- Produces: `createApprovalHook(ctx: StudioContext, agent: Resource<AgentConfig>, runId: string): HookRegistration` —— 构造完 harness 后用 `harness.hooks.on(...)` 注册（**不是**传 `AgentHarnessOptions.hooks`，Task 6 实测纠正）

**已确认的接口事实（实测得出，不要再猜）：**

`before_tool` 钩子的 event（`pi-agent-core/dist/harness/runtime/drive/tools.js:314-320`）：
```ts
{ lane: string; runId: string /* = drive.operationId */; toolCallId: string;
  toolName: string; args: Record<string, JsonValue> }
```

`before_tool` 钩子的 result（`agent-harness.d.ts:550-563`）：
```ts
{ args?: Record<string, JsonValue>;
  block?: { reason: string; terminate?: boolean } } | undefined
```

**拒绝用 `return { block: { reason } }`，不要 throw。** spec §3.2 第 5 条原写「抛出带理由的错误」，那是 `execute()` 方案下的写法；`block.reason` 是一等公民字段，语义更准。

**崩溃去重可行的依据：** 现有 `actionId` 是内容寻址的确定性哈希（`server/runtime.ts:621`）：
```ts
const aid = "act_" + sha(rid + name + stableStringify(args)).slice(0, 40);
```
三个输入（`runId` / `toolName` / `args`）在 `before_tool` 的 event 里全都有，所以钩子里可用同一公式重算出同一个 `aid`，进程崩溃重启后钩子重跑时能查到上次的决策。**这是「崩溃后不重复问」的实现基础，不是待验证的假设。**

- [ ] **Step 1: 写失败测试**

```ts
test("命中 autoApprove 白名单的工具直接放行并记 decidedBy=auto", async () => {
  const hook = createApprovalHook(ctx, agentWithWhitelist, "run_a1");
  const r = await hook.handler(
    { lane: "main", runId: "run_a1", toolCallId: "tc1",
      toolName: "safe_tool", args: { x: 1 } },
    chordContext,
  );
  assert.equal(r?.block, undefined, "白名单工具不应被 block");
  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get("run_a1") as any;
  assert.equal(row.decidedBy, "auto", "应记 decidedBy=auto");
});

test("拒绝审批时返回 block 并带上理由，理由落库", async () => {
  const hook = createApprovalHook(ctx, agentNeedingApproval, "run_a2");
  const p = hook.handler(
    { lane: "main", runId: "run_a2", toolCallId: "tc2",
      toolName: "risky_tool", args: { y: 2 } },
    chordContext,
  );
  await waitForApprovalRequired("run_a2");
  decideApproval(ctx, actionIdOf("run_a2"), false, "参数不对");
  const r = await p;
  assert.equal(r?.block?.reason, "参数不对", "block.reason 应带上拒绝理由");
  const row = db.prepare("SELECT * FROM actions WHERE runId=?").get("run_a2") as any;
  assert.equal(row.status, "rejected");
  assert.equal(row.reason, "参数不对", "拒绝理由必须落库");
});

test("超时未处理按拒绝处理", async () => {
  const hook = createApprovalHook(ctx, agentWithShortTimeout, "run_a3");
  const r = await hook.handler(
    { lane: "main", runId: "run_a3", toolCallId: "tc3",
      toolName: "risky_tool", args: {} },
    chordContext,
  );
  assert.ok(r?.block, "超时应 block");
  assert.match(r!.block!.reason, /超时/);
});

test("崩溃重启后钩子重跑，已有决策直接采用，不重复询问", async () => {
  const event = { lane: "main", runId: "run_a4", toolCallId: "tc4",
                  toolName: "risky_tool", args: { z: 3 } };
  // 第一次：人工批准
  const hook1 = createApprovalHook(ctx, agentNeedingApproval, "run_a4");
  const p1 = hook1.handler(event, chordContext);
  await waitForApprovalRequired("run_a4");
  decideApproval(ctx, actionIdOf("run_a4"), true, "");
  await p1;
  // 模拟进程重启：全新的钩子实例（内存态全丢），同一个 event 重放
  const hook2 = createApprovalHook(ctx, agentNeedingApproval, "run_a4");
  let asked = false;
  onApprovalRequired(() => { asked = true; });
  const r2 = await hook2.handler(event, chordContext);
  assert.equal(r2?.block, undefined, "已批准过的动作重放时应直接放行");
  assert.equal(asked, false, "不应再次向用户发起审批");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test 2>&1 | grep -A3 "autoApprove 白名单"`
Expected: FAIL，`createApprovalHook is not a function`

- [ ] **Step 3: 实现 `server/studio/approval.ts`**

审批流程照搬 `server/runtime.ts:611-694`（`perform` 函数）的业务逻辑，**只改外壳**：

| 现有（`perform` 内） | 新（`before_tool` 钩子内） |
|---|---|
| `const aid = "act_" + sha(rid + name + stableStringify(args)).slice(0,40)` | 同一公式，`rid` 取 `event.runId` |
| 查到 `old.status === "completed"` → 返回缓存结果 | **删掉**：幂等由 Harness 操作模型承担，审批表不再兼任幂等账本（spec §3.2） |
| 查到 `old` 为其它状态 → 抛「相同操作已请求过」 | 改为：`old.status === "approved"` 直接放行；`"rejected"` 直接 `block`（崩溃去重） |
| `INSERT INTO actions(...)` 显式列名 | 保持显式列名（曾因省略列名导致全部工具执行中断） |
| `autoApprove` 白名单 → `decidedBy: "auto"` | 不变 |
| `emit(ctx, rid, "approval_required", {...})` | 不变 |
| `live.approvals.set(aid, resolve)` + `setTimeout(window)` | 不变（内存等待仍在，但崩溃后靠上面的查表恢复，不再靠内存） |
| 拒绝 → `throw new Error("用户拒绝了本次工具调用，理由：...")` | 改为 `return { block: { reason: verdict.reason || "用户拒绝了本次工具调用" } }` |
| `UPDATE runs SET status='awaiting_approval'` | 不变 |

- [ ] **Step 4: 在 `harness.ts` 注册钩子**

钩子的注册方式是**构造完 harness 之后调 `harness.hooks.on(...)`**，不是传 `AgentHarnessOptions.hooks`（Task 6 实测纠正，本计划早期版本写错了）。不要改动第 1 期已验证的其它构造参数（`model.maxTokens` 覆盖、`streamOptions` 的 OpenRouter header / `cacheRetention` / `maxRetries`）。

~~顺手把 `retry.baseDelayMs` 的字面量改成从框架导入 `DEFAULT_RETRY_POLICY`~~ —— **本条已取消**。Task 6 实测确认该常量既不在包根导出、也不在包的 `exports` 白名单里，**无法导入**；保留字面量 `1000` 并加注释说明它与框架默认值一致即可。（这条建议原出自 Task 5 的审查意见，未经实测就被写进计划 —— 记录于此提醒后续任务：**审查者的建议同样需要实测**，不能因为出自审查就直接采信。）

**注意历史坑：** `RetryPolicy` 的字段是 `{enabled, maxRetries, baseDelayMs}`（`pi-ai/dist/utils/retry.d.ts`），**没有 `maxAttempts`**。早期文档写过 `maxAttempts`，照抄会导致运行时 `RangeError`。

- [ ] **Step 5: 篡改验证**

把「查表复用已有决策」那段删掉，确认第 4 条测试变红（应观察到 `asked === true`）。验证后还原，在报告中记录观察到的失败信息。

- [ ] **Step 6: 全量验证并提交**

Run: `npm run check && npm test && npm run build && npm run smoke`

```bash
git add server/studio/approval.ts server/studio/harness.ts tests/studio-approval.test.ts
git commit -m "feat(studio): 审批挂到 before_tool 钩子，崩溃后不重复询问"
```

---

## Task 7：`StudioToolContext` 与工具编译骨架（含技能工具）

**Files:**
- Create: `server/studio/tools.ts`
- Test: `tests/studio-tools.test.ts`

**Interfaces:**
- Produces:
  - ```ts
    type StudioToolContext = {
      ctx: StudioContext;              // server/store.ts 的 Context
      agentId: string;
      runId: string;
      skills: Resource<SkillConfig>[];
      activated: Map<string, string>;  // skillId -> 已加载的 SKILL.md 正文
      labels: Map<string, string>;     // 工具名 -> 中文展示名
      depth: number;                   // 当前 Agent 嵌套深度，根为 0（Task 9 用）
      chain: string[];                 // 调用链上的 agentId，根在前（Task 9 血缘检查用）
      mcpServers: Resource<McpConfig>[]; // Task 11 用；Task 7-10 阶段传空数组
    };
    ```
  - `compileTools(tc: StudioToolContext): AgentHarnessTool<StudioToolContext>[]` —— **同步**，只编译内置工具
- Consumes: 无（骨架任务）

**关于 `depth` / `chain` / `mcpServers`：** 这三个字段在 Task 7 就要写进类型定义（否则 Task 9、11 无处落脚），但 Task 7 自己不使用它们。`depth` 初始为 `0`，`chain` 初始为 `[agentId]`，`mcpServers` 初始为 `[]`。

**关于同步与异步：** `compileTools` 保持同步——内置工具的编译只是构造对象。Task 11 的 MCP 工具需要先连接远端拿工具列表，那是异步的，因此 Task 11 会**另外新增** `compileAllTools(tc): Promise<AgentHarnessTool<StudioToolContext>[]>`（内部先调 `compileTools` 再并入 MCP 工具），而不是把 `compileTools` 改成异步。调用方按需选择。

**外壳变化（对所有工具通用，后续 Task 8-11 照此模式）：**

```
旧: execute(callId, args, signal?)              闭包捕获 ctx/agentId/skills/...
新: execute(toolCallId, params, onUpdate, toolContext, invocation, context)
                                                 依赖从第 4 参 toolContext 取
                                                 AbortSignal 从 context.abortSignal 取
```

`onUpdate` 现在是**必填**参数（不再可选）。本期工具若无流式进度可推送，传入后不调用即可，**不要**因为它必填就硬造无意义的 update。

- [ ] **Step 1: 写失败测试**

```ts
test("compileTools 在无技能绑定时不产出技能工具", () => {
  const tools = compileTools({ ...baseToolContext, skills: [] });
  assert.equal(tools.find((t) => t.name === "load_skill"), undefined);
  assert.equal(tools.find((t) => t.name === "read_skill_file"), undefined);
});

test("load_skill 读出技能正文并写入 activated", async () => {
  const tc = { ...baseToolContext, skills: [skillFixture], activated: new Map() };
  const tool = compileTools(tc).find((t) => t.name === "load_skill")!;
  const r = await tool.execute("tc1", { name: skillFixture.data.name },
                               () => {}, tc, invocationStub, chordContext);
  assert.match(JSON.stringify(r), /技能正文标记/);
  assert.ok(tc.activated.has(skillFixture.id), "加载后应记入 activated");
});

test("read_skill_file 在技能未加载时拒绝", async () => {
  const tc = { ...baseToolContext, skills: [skillFixture], activated: new Map() };
  const tool = compileTools(tc).find((t) => t.name === "read_skill_file")!;
  await assert.rejects(
    () => tool.execute("tc2", { name: skillFixture.data.name, path: "references/a.md" },
                       () => {}, tc, invocationStub, chordContext),
    /请先加载此技能/,
  );
});

test("工具执行遵守 context.abortSignal", async () => {
  const ac = new AbortController();
  ac.abort();
  const tc = { ...baseToolContext, skills: [skillFixture] };
  const tool = compileTools(tc).find((t) => t.name === "load_skill")!;
  await assert.rejects(
    () => tool.execute("tc3", { name: skillFixture.data.name }, () => {}, tc,
                       invocationStub, { ...chordContext, abortSignal: ac.signal }),
  );
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test 2>&1 | grep -A3 "compileTools"`
Expected: FAIL

- [ ] **Step 3: 实现**

`load_skill` 与 `read_skill_file` 的**业务逻辑照搬** `server/runtime.ts:561-608`（参数 schema、权限校验 `checkSkill`、`skillFile()` 读取、二进制文件提示、40000 字符截断、`notice` 文案全部保持不变），只把外壳换成新签名，闭包依赖改从 `toolContext` 取。

`emit(ctx, rid, "skill_loaded", {...})` 暂时保留直接调用（第 12 个 Task 统一改成经事件层）。

- [ ] **Step 4: 篡改验证**

把 `read_skill_file` 的「未加载则拒绝」检查删掉，确认第 3 条测试变红。还原后记录失败信息。

- [ ] **Step 5: 全量验证并提交**

```bash
git add server/studio/tools.ts tests/studio-tools.test.ts
git commit -m "feat(studio): 工具编译骨架与技能工具"
```

---

## Task 8：记忆工具（4 个）

**Files:**
- Modify: `server/studio/tools.ts`
- Test: `tests/studio-tools.test.ts`（追加）

**Interfaces:**
- Consumes: `StudioToolContext`、`compileTools`（Task 7）
- Produces: 无新导出（在 `compileTools` 内追加 4 个工具）

**注意一处已修过的 bug，不要改回去：** `search_memory` 曾经用 `.includes(整个查询串.toLowerCase())` 匹配，导致多关键词查询永远返回空。现已改为分词打分（整句命中 +10、每个词命中 +1），实现在 `server/runtime.ts` 的 `searchMemories(memories, query, limit=12)`。**编译时直接复用这个函数，不要重新实现匹配逻辑。**

- [ ] **Step 1: 写失败测试**

```ts
test("search_memory 多关键词查询能命中（回归：曾整串匹配导致永远为空）", async () => {
  await seedMemory(ctx, "用户偏好深色主题");
  const tool = compileTools(baseToolContext).find((t) => t.name === "search_memory")!;
  const r = await tool.execute("tc1", { query: "用户偏好 历史对话 分析" },
                               () => {}, baseToolContext, invocationStub, chordContext);
  assert.match(JSON.stringify(r), /深色主题/, "多词查询必须能命中单词匹配的记忆");
});

test("remember 写入后能在存储里查到（断言存储，不是断言返回值）", async () => {
  const tools = compileTools(baseToolContext);
  const remember = tools.find((t) => t.name === "remember")!;
  await remember.execute("tc2", { content: "用户常用东京时区" },
                         () => {}, baseToolContext, invocationStub, chordContext);
  const stored = listMemories(ctx);
  assert.ok(stored.some((m) => m.content.includes("东京时区")),
            "remember 之后存储里必须真的多出这条记忆");
});

test("update_memory 改写已有条目而不是新增一条", async () => {
  const id = await seedMemory(ctx, "用户偏好浅色主题");
  const before = listMemories(ctx).length;
  const tool = compileTools(baseToolContext).find((t) => t.name === "update_memory")!;
  await tool.execute("tc3", { id, content: "用户偏好深色主题" },
                     () => {}, baseToolContext, invocationStub, chordContext);
  const after = listMemories(ctx);
  assert.equal(after.length, before, "update 不应新增条目");
  assert.ok(after.find((m) => m.id === id)!.content.includes("深色"),
            "原条目内容应被改写");
});

test("forget_memory 删除后存储里确实没有了", async () => {
  const id = await seedMemory(ctx, "一条待删除的记忆");
  const tool = compileTools(baseToolContext).find((t) => t.name === "forget_memory")!;
  await tool.execute("tc4", { id }, () => {}, baseToolContext,
                     invocationStub, chordContext);
  assert.equal(listMemories(ctx).find((m) => m.id === id), undefined,
               "forget 之后存储里不应再有这条");
});
```

四条测试的断言一律落在**实际存储内容**上（`listMemories(ctx)` 读库），不得只断言工具返回值非空 —— 工具返回成功而没真正写库，是这类工具最典型的失败形态。

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现** —— 业务逻辑照搬 `server/runtime.ts:860-971`，只改外壳
- [ ] **Step 4: 篡改验证** —— 把 `searchMemories` 换回整串 `.includes()`，确认第 1 条测试变红
- [ ] **Step 5: 全量验证并提交**

---

## Task 9：`call_agent`

**Files:**
- Modify: `server/studio/tools.ts`
- Test: `tests/studio-tools.test.ts`（追加）

**这个工具单独成一个 Task 的理由：** 它是唯一会递归触发另一个 Agent 运行的工具，带两条安全约束，且在 Harness 下「子 Agent 用哪个 lane / 哪个 harness 实例」是本期新问题。

**必须保留的两条约束**（现实现在 `server/runtime.ts:972-1023`）：
- `MAX_AGENT_DEPTH = 3` 深度上限
- `checkLineage(chain, targetAgentId)` 血缘检查，防止 A→B→A 循环调用

- [ ] **Step 1: 写失败测试**

```ts
test("call_agent 能调用子 Agent 并拿回结果", async () => {
  const tc = { ...baseToolContext, agentId: parentAgent.id, depth: 0, chain: [parentAgent.id] };
  const tool = compileTools(tc).find((t) => t.name === "call_agent")!;
  const r = await tool.execute("tc1", { agentId: childAgent.id, input: "你好" },
                               () => {}, tc, invocationStub, chordContext);
  assert.match(JSON.stringify(r), /子 Agent 回复标记/);
});

test("超过 MAX_AGENT_DEPTH=3 时被拒绝", async () => {
  const tc = { ...baseToolContext, agentId: parentAgent.id, depth: 3,
               chain: ["a1", "a2", "a3"] };
  const tool = compileTools(tc).find((t) => t.name === "call_agent")!;
  await assert.rejects(
    () => tool.execute("tc2", { agentId: childAgent.id, input: "你好" },
                       () => {}, tc, invocationStub, chordContext),
    /层级|深度/,
  );
});

test("循环调用（A→B→A）被血缘检查拒绝", async () => {
  const tc = { ...baseToolContext, agentId: bAgent.id, depth: 1,
               chain: [aAgent.id, bAgent.id] };
  const tool = compileTools(tc).find((t) => t.name === "call_agent")!;
  await assert.rejects(
    () => tool.execute("tc3", { agentId: aAgent.id, input: "你好" },
                       () => {}, tc, invocationStub, chordContext),
    /循环|已在调用链/,
  );
});

test("depth 逐层真实累加：A→B→C 可以，第四层被拒", async () => {
  // 四个 agent 各自都绑定了 call_agent，链式调用下去。
  // 断言真实的递归行为，不引入测试专用的观测钩子去污染生产类型。
  const tc = { ...baseToolContext, agentId: agentA.id, depth: 0, chain: [agentA.id] };
  const tool = compileTools(tc).find((t) => t.name === "call_agent")!;
  const r = await tool.execute("tc4",
    { agentId: agentB.id, input: "请继续往下调用两层" },
    () => {}, tc, invocationStub, chordContext);
  // A(0) → B(1) → C(2) → D(3) 越界：最深的那次调用必须被拒，
  // 且错误要一路冒泡到这里可见，而不是被中间层吞掉。
  assert.match(JSON.stringify(r), /层级|深度/,
               "第四层越界的拒绝必须可见，证明 depth 是逐层累加而非恒为 0");
});
```

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**

深度与血缘信息现存于 `runLineage` Map（内存）。在 Harness 下改从 `StudioToolContext` 传递，并在子 Agent 的 `StudioToolContext` 里累加。**不要**依赖内存 Map 跨进程存活。

- [ ] **Step 4: 篡改验证** —— 去掉深度检查，确认对应测试变红
- [ ] **Step 5: 全量验证并提交**

---

## Task 10：`run_skill_script`

**Files:**
- Modify: `server/studio/tools.ts`
- Test: `tests/studio-tools.test.ts`（追加）

**单独成 Task 的理由：** 现有实现是 8 个工具里最长的一个，且涉及脚本执行环境。spec §7 规划了未来的 `RemoteExecutionEnv`（e2b 等），本期**不实现**远程执行，但编译出的工具形状不应堵死那条路。

- [ ] **Step 1: 写失败测试**

```ts
test("run_skill_script 正常执行并返回 stdout", async () => {
  const tc = { ...baseToolContext, skills: [skillWithScript],
               activated: new Map([[skillWithScript.id, "已加载"]]) };
  const tool = compileTools(tc).find((t) => t.name === "run_skill_script")!;
  const r = await tool.execute("tc1",
    { name: skillWithScript.data.name, path: "scripts/echo.sh", args: ["hi"] },
    () => {}, tc, invocationStub, chordContext);
  assert.match(JSON.stringify(r), /hi/, "应返回脚本 stdout");
});

test("脚本不存在时给出中文错误", async () => {
  const tc = { ...baseToolContext, skills: [skillWithScript],
               activated: new Map([[skillWithScript.id, "已加载"]]) };
  const tool = compileTools(tc).find((t) => t.name === "run_skill_script")!;
  await assert.rejects(
    () => tool.execute("tc2", { name: skillWithScript.data.name,
                                path: "scripts/nope.sh", args: [] },
                       () => {}, tc, invocationStub, chordContext),
    /不存在|未找到/,
  );
});

test("context.abortSignal 触发时子进程被终止，不留孤儿", async () => {
  const ac = new AbortController();
  const tc = { ...baseToolContext, skills: [skillWithSleepScript],
               activated: new Map([[skillWithSleepScript.id, "已加载"]]) };
  const tool = compileTools(tc).find((t) => t.name === "run_skill_script")!;
  const p = tool.execute("tc3",
    { name: skillWithSleepScript.data.name, path: "scripts/sleep.sh", args: ["30"] },
    () => {}, tc, invocationStub, { ...chordContext, abortSignal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(() => p);
  assert.equal(await sleepScriptStillRunning(), false,
               "中断后子进程必须已终止，不能留孤儿进程");
});
```

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现** —— 业务逻辑照搬现有实现，只改外壳；`AbortSignal` 改从 `context.abortSignal` 取
- [ ] **Step 4: 篡改验证** —— 去掉超时处理，确认超时测试变红
- [ ] **Step 5: 全量验证并提交**

---

## Task 11：MCP 动态工具编译

**Files:**
- Modify: `server/studio/tools.ts`
- Test: `tests/studio-tools.test.ts`（追加）

**Interfaces:**
- Consumes: `connectMcp`（`server/mcp.ts`，已支持 OAuth，已对真实服务验证通过，不要改动它）；`compileTools` 与 `StudioToolContext.mcpServers`（Task 7）
- Produces: `compileAllTools(tc: StudioToolContext): Promise<AgentHarnessTool<StudioToolContext>[]>` —— **新增函数，不要把 Task 7 的同步 `compileTools` 改成异步**。内部先调 `compileTools(tc)` 拿内置工具，再连接 `tc.mcpServers` 并入远端工具。

**注意：** MCP 工具是**运行时动态发现**的，数量和名字都不固定。编译函数要能处理「连接失败」「工具列表为空」「工具名与内置工具冲突」三种情况。现实现在 `server/runtime.ts:723` 与 `:804` 附近。

- [ ] **Step 1: 写失败测试**

```ts
test("能把远端 MCP 工具编译进工具列表", async () => {
  const tc = { ...baseToolContext, mcpServers: [fixtureMcpServer] };
  const tools = await compileAllTools(tc);
  assert.ok(tools.find((t) => t.name.includes("fixture_echo")),
            "远端发现的工具应出现在列表里");
});

test("MCP 连接失败时其它工具仍可用（不整体失败）", async () => {
  const tc = { ...baseToolContext, skills: [skillFixture],
               mcpServers: [unreachableMcpServer] };
  const tools = await compileAllTools(tc);
  assert.ok(tools.find((t) => t.name === "load_skill"),
            "一个 MCP 服务器连不上，不应导致内置工具也编译不出来");
});

test("MCP 工具名与内置工具冲突时，内置工具优先且冲突被记录", async () => {
  const tc = { ...baseToolContext, skills: [skillFixture],
               mcpServers: [mcpServerExposingLoadSkill] };
  const tools = await compileAllTools(tc);
  const matches = tools.filter((t) => t.name === "load_skill");
  assert.equal(matches.length, 1, "同名工具只能保留一个");
  assert.equal(matches[0].description, builtinLoadSkillDescription,
               "保留的必须是内置工具，不能被远端同名工具顶替");
});
```

**冲突处理规则（本任务确定下来，不要留给实现者临场发挥）：** 内置工具优先，远端同名工具被丢弃并记一条可见的警告；不做自动改名，因为改名会让模型拿到一个与 MCP 服务器文档不一致的工具名。

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 篡改验证**
- [ ] **Step 5: 全量验证并提交**

---

## Task 12：Harness 事件 → SSE 映射

**Files:**
- Create: `server/studio/events.ts`
- Modify: `server/studio/harness.ts`
- Test: `tests/studio-events.test.ts`

**Interfaces:**
- Produces: `subscribeLaneEvents(lane, ctx: StudioContext, runId: string): () => void`（返回取消订阅函数）

**用 `lane.watch()`，不是 `harness.events`**（spec §3.1.3）。`WatchHandle = {snapshot, start(listener), resnapshot(ctx), unsubscribe()}`。

**注意注册时机：** Task 6 实测发现钩子要在 harness 构造完成后用 `harness.hooks.on(...)` 挂，而不是通过构造参数传入。`lane.watch()` 的订阅同理，请先核实实际 API 再写，不要照搬本计划的假设。

**已确认能对上的映射：**

| HarnessEvent | 现有 SSE 事件 | 注意 |
|---|---|---|
| `turn_start` | `turn_started` | `HarnessEvent` 只给 `turnId` 字符串，现有前端要数字序号，需自维护计数器 |
| `message_update`（`type==="text_delta"`） | `text_delta` | |
| `message_start`（`role==="assistant"`） | `assistant_started` | |
| `entry_added` | `message_saved` | 消息已在 JSONL 里，**只转发、不要再 INSERT `messages` 表** |
| `tool_start` / `tool_end` | `tool_started` / `tool_finished` | 字段基本对得上 |

**三个必须先实测确认、不得照抄假设的点**（Task 5 报告明确标注为「不确定」）：

1. `compaction_start` / `compaction_end` 与现有 `context_compacted` / `context_trimmed` 的映射语义未验证。**先构造一个真实触发压缩的场景跑一次**，确认 `reason: "manual" | "threshold" | "overflow"` 各自该映射成什么，再写映射代码。
2. spike 记录的事件序列（`run_start → message_start → message_update×N → message_end → entry_added → turn_start → ... → usage → turn_end → run_end`）是上一轮实测的转录，**本期请用一次真实的多轮工具调用场景重新跑一遍确认**，防止 pi-agent-core 版本变化导致序列漂移。
3. `LaneWatchEvent` / `LaneTranscriptSnapshot` 是为跨进程订阅设计的序列化形状。本项目当前单进程内直接订阅，**默认直接用内存里的 `HarnessEvent`**，除非实测发现有字段拿不到。

- [ ] **Step 1: 先做上述三点实测，把结论写进报告**（这一步没有代码产出，但后面的映射代码依赖它）
- [ ] **Step 2: 写失败测试**

```ts
test("一次带工具调用的运行，产生的 SSE 事件序列与现有格式一致", async () => {
  const seen: { type: string; data: any }[] = [];
  onEmit((type, data) => seen.push({ type, data }));
  const { harness, lane } = await createHarnessWithTools(ctx, agentWithTool, "session_e1");
  const stop = subscribeLaneEvents(lane, ctx, "run_e1");
  await lane.prompt("请调用一次工具", undefined, chordContext);
  stop();

  const types = seen.map((e) => e.type);
  assert.ok(types.includes("assistant_started"), "应有 assistant_started");
  assert.ok(types.includes("text_delta"), "应有 text_delta");
  assert.ok(types.includes("tool_started"), "应有 tool_started");
  assert.ok(types.includes("tool_finished"), "应有 tool_finished");
  assert.ok(
    types.indexOf("tool_started") < types.indexOf("tool_finished"),
    "tool_started 必须早于 tool_finished",
  );
});

test("turn_started 带的是递增数字序号，不是 Harness 的 turnId 字符串", async () => {
  const seen: any[] = [];
  onEmit((type, data) => { if (type === "turn_started") seen.push(data); });
  const { lane } = await createHarnessWithTools(ctx, agentWithTool, "session_e2");
  const stop = subscribeLaneEvents(lane, ctx, "run_e2");
  await lane.prompt("跑两轮", undefined, chordContext);
  stop();
  assert.ok(seen.length >= 1, "至少应有一次 turn_started");
  assert.equal(typeof seen[0].turn, "number", "现有前端要的是数字序号");
  if (seen.length >= 2) {
    assert.equal(seen[1].turn, seen[0].turn + 1, "序号必须递增");
  }
});

test("entry_added 只转发，不再往 messages 表插行", async () => {
  const before = db.prepare("SELECT COUNT(*) c FROM messages").get() as any;
  const { lane } = await createHarnessWithTools(ctx, agentWithTool, "session_e3");
  const stop = subscribeLaneEvents(lane, ctx, "run_e3");
  await lane.prompt("你好", undefined, chordContext);
  stop();
  const after = db.prepare("SELECT COUNT(*) c FROM messages").get() as any;
  assert.equal(after.c, before.c,
    "消息已在会话 JSONL 里，事件层不得再往 messages 表写（否则第 3 期迁移会产生重复数据）");
});
```

**压缩事件的测试在 Step 1 实测之后补**：等确认了 `compaction_start` / `compaction_end` 的 `reason` 各自对应现有哪个事件，再照上面的形状加一条断言映射正确的测试。不要在 Step 1 出结论前凭假设写这条。
- [ ] **Step 3: 运行确认失败**
- [ ] **Step 4: 实现**
- [ ] **Step 5: 篡改验证** —— 断开某一类事件的转发，确认对应测试变红
- [ ] **Step 6: 全量验证并提交**

---

## 第 2 期完成标准

- 8 个内置工具 + MCP 动态工具全部编译成 `AgentHarnessTool[]`，行为与现有实现等价
- 审批四项能力（拒绝理由、白名单、超时、决策落库）全部保留，且**崩溃后不重复询问**（优于现状的「标 expired 直接丢弃」）
- SSE 事件与现有前端格式一致，前端无需改动
- **`server/runtime.ts` 仍是默认运行时，行为未变**

## 第 3 期的前置告知（不可逆）

spec §8 与第 1 期计划均已写明：第 3 期是不可逆切换点（删除旧 runtime 代码、`messages` 表退役、存量会话迁移）。**执行到第 3 期前必须先告知用户，即使其余环节已获授权免确认。** 代码可由 git 恢复，存量会话数据迁移不可逆，两者风险不同级。
