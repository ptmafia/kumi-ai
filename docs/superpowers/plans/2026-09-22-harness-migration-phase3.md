# Harness 迁移执行计划 · 第 3 期（接线、切换与数据迁移）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把第 1、2 期建好但尚未启用的新运行时真正接进请求路径，验证行为等价后切换默认，迁移存量会话，删除被 Harness 取代的旧代码。

**Architecture:** 第 1、2 期产出的 `server/studio/` 五个文件（filesystem / models / sessions / tools / harness）加 approval / events 两个支撑文件目前**没有任何生产调用方**。本期先接线（Task 13-15，全部可回滚），再切换与删除（Task 16-17，**不可逆**）。

**Tech Stack:** Node 22 · TypeScript · SQLite(node:sqlite) · pi-agent-core 0.85.1 · pi-ai 0.85.1

**Spec:** `docs/superpowers/specs/2026-09-21-harness-migration-design.md`（§4.5 旧数据迁移、§8 分期交付）

**前置状态：** 第 1、2 期已完成并全部通过审查，`npm test` 149/149。`server/runtime.ts` 一行未改，仍是唯一在跑的运行时。

## Global Constraints

- 所有出站请求必须经 `safeFetch`；密钥落库经 `encrypt()`、读取经 `decrypt()`
- schema 变更用 `addColumn()` 幂等迁移，不破坏既有数据
- 错误文案中文，与既有风格一致
- **人在回路四项能力必须保留**：拒绝理由、免审批白名单、单动作审批超时、决策落库
- 工具执行前的实时鉴权（按 `ctx.apiKeyId` 分支决定是否重新 `authorize()`）不得削弱
- 前端不在本期范围（不要动 `src/`）——本期的验收标准之一就是**前端无需任何改动**
- 每个 Task 结束：`npm run check && npm test && npm run build && npm run smoke` 全过，测试数只增不减

## 接线必须处理的五个前置项（全部来自第 1、2 期的实测，不是推测）

这些是**接线时一定会撞上**的，每一条都有实证来源。不处理会以"静默失败"而非"显式报错"的形式表现出来，事后排查成本很高。

| # | 问题 | 不处理的后果 | 实证来源 |
|---|---|---|---|
| 1 | `actions.runId` 有 `REFERENCES runs(id)` 外键（`store.ts:43`，`PRAGMA foreign_keys=ON`），而审批钩子写入的是 Harness 的 `operationId` | 驱动时若用 `lane.prompt()`（内部自生成 operationId），审批钩子插 `actions` 抛 `FOREIGN KEY constraint failed`，但 pi-agent-core 会把它包成 `isError` 的 `toolResult`，**对话照常收尾、该次工具调用静默失败** | Task 9 双向实测；Task 12 审查核实 |
| 2 | `createHarness` 必须传 `toolContext` | 所有编译出的工具一进 harness 就崩 `Cannot read properties of undefined (reading 'ctx')`，同样被包成 `isError` 静默吞掉 | Task 9 实测（第 6 参已加，但接线方必须真的传） |
| 3 | `StudioToolContext.lane` 必须接到真实顶层 `AgentLane` | `call_agent` 的用量上卷**静默 no-op**，父运行的 token 统计悄悄少算，不报错 | Task 9 实现者自陈 + 审查确认 |
| 4 | MCP 连接由**调用方**负责在 `try/finally` 里关闭 | 泄漏真实 HTTP/SSE 连接，长期运行累积 | Task 11 查证 + 其审查订正 |
| 5 | 两套审批决策实现并存：`approval.ts` 的 `decideApproval`（新）与 `runtime.ts` 的 `decideAction`（旧），各自维护内存态 | HTTP 决策入口只会命中其中一套，另一套的等待永远不会被唤醒 | Task 6 实现者自陈 |

### 关于前置项 4 的准确表述（Task 11 审查订正了一处事实错误）

`AgentHarness` **有** `close(context): Promise<void>`（`agent-harness.d.ts:704`，实现见 `dist/harness/runtime/harness.js:246-256`：seal 所有 lane、关闭 hooks/events、调用 `session.close()`）。`AgentLane` 确实没有 close/dispose。

但它解决不了 MCP 连接的清理问题，原因是：

1. 它关闭的是**整个 harness 与其绑定的 session**，不是"这一次 `drive()` 结束"的信号
2. 它由调用方手动调用，**不是框架自动触发**
3. 它与 `tc.mcpConnections`（游离在 harness 之外的普通字段）**没有任何自动关联**

所以结论不变：清理仍然靠接线代码自觉。但接线时若决定"每轮一个新 harness"，应把 `tc.mcpConnections` 的关闭与 `harness.close()` 放进**同一个 `finally`**。

**另一个审查发现的脆弱点：** Task 11 的示范写法把 `compileAllTools(tc)` 放在 `try` **之外**：

```js
const tools = await compileAllTools(tc);   // ← 在 try 外
try { /* harness / drive */ } finally { close(tc.mcpConnections) }
```

审查实测了两种能让它中途失败的场景（畸形远端响应、第一个连上第二个失败），确认当前都不泄漏——`connectMcp` 自身的 zod 校验会在内部把异常吃掉。但只要将来 `compileAllTools` 变成可能在建立一个以上连接后才抛出，这种写法就会让已建立的连接在异常传播时无人清理，因为 `try` 根本没进去。**接线时把 `compileAllTools(tc)` 一并纳入 `try` 范围。**

## 一处已知的行为差异（不是缺陷，但要知道）

Harness 下 `context_trimmed` 事件**没有自然触发点**。旧 `runtime.ts` 在摘要生成失败时仍会物理砍掉上下文（`messages.slice(cut)`）并发 `context_trimmed` 告知"发生了降级"；Harness 的压缩失败就是失败，没有"静默丢弃继续跑"的路径。

前端不受影响——`src/components/Conversations.tsx:176` 把 `context_trimmed` 和 `context_compacted` 放在同一个 if 分支、处理逻辑相同。但**用户从此不再收到"这里发生了降级"的信号**。Task 15 需评估是否补一个新提示。

---

## 文件结构

| 文件 | 本期动作 | Task |
|---|---|---|
| `tests/studio-*.test.ts` | 补 4 处已知测试缺口 | 13 |
| `server/studio/wiring.ts` | 新建：把 studio 各层接成可被 `api.ts` 调用的单一入口 | 14 |
| `server/api.ts` | 按环境变量在新旧运行时之间分发 | 15 |
| `scripts/migrate-sessions.ts` | 新建：`messages` 表 → JSONL（**不可逆**） | 16 |
| `server/runtime.ts` | 删除被 Harness 取代的代码（**不可逆**） | 17 |

---

## Task 13：补齐四处已知测试缺口

**先做这个的理由：** 后面要切换运行时并删代码，这四处缺口意味着相应的守卫**删掉后测试依然全绿**——在做不可逆改动之前，先把安全网补上。

这四处都是前几轮审查用「靶向篡改单个守卫」找出来的，**守卫代码本身是对的，缺的是测试**。

**Files:**
- Modify: `tests/studio-tools.test.ts`、`tests/studio-approval.test.ts`
- Test: 同上

**Interfaces:** 无新增导出。

- [ ] **Step 1: 四条测试一起写，跑一遍确认全部失败**

```ts
// 缺口 1（Task 9 审查发现）：现有 "search_memory 豁免审批" 测试只断言最终文本回复与
// actions 表行数，而 pi-agent-core 会把 execute() 内的异常包成 isError 的 toolResult、
// 让对话照常收尾 —— 工具完全崩溃时该测试依然通过。
test("子 Agent 的工具调用本身必须成功，不能只看最终回复", async () => {
  const { events } = await runChildAgentWithSearchMemory();
  const toolEvents = events.filter((e) => e.type === "tool_finished");
  assert.ok(toolEvents.length >= 1, "应至少有一次工具调用");
  for (const e of toolEvents)
    assert.notEqual(e.data.isError, true,
      `工具调用不应失败：${JSON.stringify(e.data).slice(0, 300)}`);
});

// 缺口 2（Task 9 审查发现）：toolContext.lane 缺失时用量上卷静默跳过，
// 现有测试只是碰巧覆盖到（构造 tc 时没传 lane），没有一条专门断言这个分支不抛错。
test("toolContext.lane 缺失时 call_agent 仍能完成，只是不上卷用量", async () => {
  const tc = { ...baseToolContext, lane: undefined };
  const tool = compileTools(tc).find((t) => t.name === "call_agent")!;
  const r = await tool.execute("tc1", { name: childAgent.name, input: "你好" },
                               () => {}, tc, invocationStub, chordContext);
  assert.match(JSON.stringify(r), /子回复/, "lane 缺失不应导致调用失败");
});

// 缺口 3（Task 10 审查发现）：删掉 checkSkill 的二次权限校验后 0 个测试失败。
// 影响 load_skill / read_skill_file / run_skill_script 三个工具。
test("运行期间技能与 Agent 解绑后，工具调用被拒", async () => {
  const tc = { ...baseToolContext, skills: [skillFixture],
               activated: new Map([[skillFixture.id, "已加载"]]) };
  const tool = compileTools(tc).find((t) => t.name === "read_skill_file")!;
  unbindSkillFromAgent(ctx, baseToolContext.agentId, skillFixture.id);
  await assert.rejects(
    () => tool.execute("tc2", { name: skillFixture.data.name, path: "references/a.md" },
                       () => {}, tc, invocationStub, chordContext),
    /技能权限已撤销/,
  );
});

// 缺口 4（Task 10 审查发现）：删掉 run_skill_script 的 skillFile 存在性预检后 0 个测试失败，
// 因为没有任何测试用过不存在的路径。
test("run_skill_script 对不存在的脚本路径报错，且不向隔离服务发请求", async () => {
  let hits = 0;
  onSandboxRequest(() => { hits += 1; });
  const tc = { ...baseToolContext, skills: [skillWithScript],
               activated: new Map([[skillWithScript.id, "已加载"]]) };
  const tool = compileTools(tc).find((t) => t.name === "run_skill_script")!;
  await assert.rejects(
    () => tool.execute("tc3", { name: skillWithScript.data.name,
                                path: "scripts/does-not-exist.sh", arguments: [] },
                       () => {}, tc, invocationStub, chordContext),
    /技能文件不存在/,
  );
  assert.equal(hits, 0, "文件不存在时不应向隔离执行服务发请求");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test 2>&1 | grep -A3 "工具调用本身必须成功"`
Expected: FAIL（四条都应失败或报错）

- [ ] **Step 3: 让测试通过**

这四条测试对应的**生产代码守卫本来就存在且正确**，测试写对了应该直接变绿。如果有任何一条无法通过，说明守卫实际有问题——那是真 bug，修它，并在报告里明确指出。

- [ ] **Step 4: 靶向篡改验证（四条各一次）**

逐一删掉对应守卫，确认**恰好只有对应那条**测试变红：
- 删 `createHarness` 的 `toolContext` 传入 → 缺口 1 的测试变红
- 删 `call_agent` 里 `if (toolContext.lane)` 的判断改为无条件访问 → 缺口 2 的测试变红
- 删 `checkSkill(...)` 调用 → 缺口 3 的测试变红
- 删 `run_skill_script` 的 `skillFile(...)` 预检 → 缺口 4 的测试变红

每次写出观察到的失败信息，验证后还原。

- [ ] **Step 5: 提交**

```bash
git add tests/
git commit -m "test(studio): 补齐四处靶向篡改发现的守卫测试缺口"
```

---

## Task 14：接线层 `server/studio/wiring.ts`

**Files:**
- Create: `server/studio/wiring.ts`
- Test: `tests/studio-wiring.test.ts`

**Interfaces:**
- Consumes: `createStudioModels`、`openSessionStore`、`compileAllTools`、`createHarness`、`createApprovalHook`、`subscribeLaneEvents`
- Produces: `runWithHarness(ctx: StudioContext, agentId: string, sessionId: string, input: string): Promise<{ runId: string; status: string }>` —— 把一次完整的运行从头驱动到底，供 `api.ts` 调用

**这个 Task 必须逐条处理上面「接线必须处理的五个前置项」，每一条都要有对应测试。**

- [ ] **Step 1: 写失败测试**

```ts
test("一次完整运行：工具能执行、消息落 JSONL、SSE 事件齐全", async () => {
  const before = db.prepare("SELECT COUNT(*) c FROM messages").get() as any;
  const seen: any[] = [];
  onEmit((type, data) => seen.push({ type, data }));
  const r = await runWithHarness(ctx, agentWithTool.id, "session_w1", "请调用一次工具");
  assert.equal(r.status, "completed");
  // 前置项 1：审批写 actions 不能因外键失败
  const acts = db.prepare("SELECT * FROM actions WHERE runId=?").all(r.runId);
  for (const a of acts as any[])
    assert.ok(db.prepare("SELECT id FROM runs WHERE id=?").get(a.runId),
      "actions.runId 必须指向真实存在的 runs 行，否则外键会让工具调用静默失败");
  // 前置项 2：工具真的跑成功了，不是被包成 isError 吞掉
  const toolEvents = seen.filter((e) => e.type === "tool_finished");
  assert.ok(toolEvents.length >= 1, "应至少有一次工具调用");
  for (const e of toolEvents) assert.notEqual(e.data.isError, true);
  // 消息只进 JSONL，不再写 messages 表
  const after = db.prepare("SELECT COUNT(*) c FROM messages").get() as any;
  assert.equal(after.c, before.c, "新运行时不得再往 messages 表写入");
});

test("前置项 3：call_agent 的用量真的上卷到父运行", async () => {
  const r = await runWithHarness(ctx, parentAgent.id, "session_w2", "请委派给子 Agent");
  const row = db.prepare("SELECT inputTokens,outputTokens FROM runs WHERE id=?").get(r.runId) as any;
  assert.ok(row.inputTokens > 0 && row.outputTokens > 0,
    "父运行的用量必须包含子运行的部分，否则是 lane 没接上导致的静默 no-op");
});

test("前置项 4：运行结束后 MCP 连接被关闭，异常路径也不泄漏", async () => {
  const opened: string[] = [], closed: string[] = [];
  trackMcpConnections(opened, closed);
  await runWithHarness(ctx, agentWithMcp.id, "session_w3", "你好").catch(() => {});
  assert.deepEqual(closed.sort(), opened.sort(), "打开的连接必须全部被关闭");
  // 再验异常路径
  opened.length = 0; closed.length = 0;
  await runWithHarness(ctx, agentWithMcp.id, "session_w4", "触发失败").catch(() => {});
  assert.deepEqual(closed.sort(), opened.sort(), "异常路径下连接同样不能泄漏");
});

test("前置项 5：HTTP 决策入口能唤醒新运行时的审批等待", async () => {
  const p = runWithHarness(ctx, agentNeedingApproval.id, "session_w5", "请执行需审批的工具");
  const aid = await waitForApprovalRequired();
  decideFromHttpEntry(ctx, aid, true, "");   // 走 api.ts 实际使用的那个入口
  const r = await p;
  assert.equal(r.status, "completed", "HTTP 决策必须能唤醒新运行时的等待，而不是只唤醒旧的");
});
```

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现 `wiring.ts`**

要点：
- 用 `lane.accept({ kind: "prompt", operationId: runId, prompt: input })` + `lane.drive({ operationId: runId, waitForRetry: true })`，**不要用 `lane.prompt()`**（它内部自生成 operationId，会让前置项 1 爆掉）。`runId` 由业务层先生成并插入 `runs` 表
- `createHarness(..., toolContext)` 必须传 toolContext（前置项 2）
- `StudioToolContext.lane` 赋值为真实顶层 lane（前置项 3）
- MCP 连接在 `try/finally` 里关闭（前置项 4）
- 统一审批决策入口（前置项 5）：让 `api.ts` 的决策路由能同时唤醒新旧两套，或在切换期按运行时类型分发。**你判断哪种更干净，在报告里说明**

- [ ] **Step 4: 靶向篡改验证（五个前置项各一次）**

每个前置项对应的处理逐一破坏，确认对应测试变红。特别是前置项 1 和 2——它们的故障形态是**静默失败**（工具调用被包成 `isError`、对话照常收尾），如果测试只断言"运行完成"就抓不住。写出每次观察到的失败信息。

- [ ] **Step 5: 补一条连接数不递增的集成测试**

审查建议：长时间运行、多次 `compileAllTools` 调用后，MCP 连接数不应递增。这是唯一能拦住"某次接线改动破坏了 finally"的测试。

```ts
test("反复运行后 MCP 连接数不递增", async () => {
  const { opened, closed } = trackMcpConnections();
  for (let i = 0; i < 5; i++)
    await runWithHarness(ctx, agentWithMcp.id, `session_leak_${i}`, "你好");
  assert.equal(opened.length, closed.length,
    `跑了 5 轮，开了 ${opened.length} 个连接只关了 ${closed.length} 个`);
});
```

- [ ] **Step 6: 提交**

```bash
git add server/studio/wiring.ts tests/studio-wiring.test.ts
git commit -m "feat(studio): 接线层，把 studio 各层接成可调用的单一入口"
```

---

## Task 15：环境变量切换 + 新旧行为对比

**Files:**
- Modify: `server/api.ts`
- Test: `tests/runtime-parity.test.ts`

**Interfaces:**
- Consumes: `runWithHarness`（Task 14）
- Produces: 无新导出；`api.ts` 按 `STUDIO_RUNTIME=harness` 分发到新运行时，**默认仍是旧的**

**这个 Task 结束时新旧运行时都能跑，默认仍是旧的。这是切换前的最后一个可回滚状态。**

- [ ] **Step 1: 写对比测试**

同一组输入分别跑新旧两条路径，断言**对外可观测行为一致**：SSE 事件类型序列、`runs` 表最终状态、`actions` 表的审批记录、工具调用次数与结果。

```ts
for (const runtime of ["legacy", "harness"] as const) {
  test(`[${runtime}] 单轮对话的对外行为`, async () => {
    const out = await runVia(runtime, "你好");
    assert.equal(out.status, "completed");
    assert.deepEqual(out.eventTypes, EXPECTED_EVENT_TYPES);
  });
  test(`[${runtime}] 带工具调用与审批的运行`, async () => { /* 同形状，断言 actions 行与工具结果一致 */ });
}
```

**已知的一处差异要显式记录而不是抹平**：Harness 下 `context_trimmed` 不会出现（见上文「一处已知的行为差异」）。对比测试应当**断言这个差异存在且符合预期**，而不是让它导致测试失败。

- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现分发**
- [ ] **Step 4: 手工验证清单**（写进报告，供人工确认）

用 `STUDIO_RUNTIME=harness npm run dev` 实际跑一遍，确认：对话流式输出正常、工具调用与审批弹窗正常、拒绝理由显示正确、会话历史正确、**前端未做任何改动**。

- [ ] **Step 5: 提交**

---

## ⚠️ 以下两个 Task 不可逆 —— 执行前必须先与用户确认

第 16、17 两个 Task 会删除代码与迁移数据。**代码可由 git 恢复，存量会话数据一旦迁移错误无法恢复。** spec §8 与第 1 期计划均已写明：执行到第 3 期切换点前必须先告知用户，即使其余环节已获授权免确认。

**当前待迁移数据规模**（实测，非 spec 里那个已过时的 9 会话/58 消息）：

| 表 | 行数 |
|---|---|
| workspaces | 1 |
| sessions | 1 |
| messages | **6** |
| runs | 1 |
| actions | 1 |
| events | 57 |
| resources | 4 |

唯一一个会话：`session_a11ef36675b04fa9966a7c8e17466197`（"帮我分析落地页转化率下降的原因"，6 条消息）。

---

## Task 16：存量会话迁移脚本（**不可逆**）

**Files:**
- Create: `scripts/migrate-sessions.ts`
- Test: `tests/migrate-sessions.test.ts`

**Interfaces:**
- Produces: 一个可重复执行的迁移脚本（幂等：已迁移的会话跳过）

- [ ] **Step 1: 先写备份与校验，再写迁移**

脚本开头必须：
1. `PRAGMA wal_checkpoint(FULL)` 后复制 `data/studio.sqlite` 到带时间戳的备份文件
2. 打印待迁移的会话数与消息数，要求 `--yes` 参数才真正执行（默认 dry-run 只打印计划）

- [ ] **Step 2: 写失败测试**

```ts
test("迁移后 JSONL 内容与 messages 表逐条一致", async () => {
  await migrate({ yes: true });
  const rows = db.prepare("SELECT * FROM messages WHERE sessionId=? ORDER BY createdAt").all(SID) as any[];
  const entries = await readJsonlEntries(SID);
  assert.equal(entries.length, rows.length, "条数必须一致");
  for (let i = 0; i < rows.length; i++) {
    assert.equal(entries[i].role, rows[i].role);
    assert.equal(entries[i].content, rows[i].content);
  }
});

test("迁移是幂等的：重复执行不产生重复条目", async () => {
  await migrate({ yes: true });
  const first = (await readJsonlEntries(SID)).length;
  await migrate({ yes: true });
  assert.equal((await readJsonlEntries(SID)).length, first, "重复执行不应追加重复条目");
});

test("dry-run 不修改任何东西", async () => {
  const before = await snapshotDataDir();
  await migrate({ yes: false });
  assert.deepEqual(await snapshotDataDir(), before, "dry-run 必须零副作用");
});
```

- [ ] **Step 3: 运行确认失败**
- [ ] **Step 4: 实现**（线性消息链天然是合法的树：每条的 parent 是前一条）
- [ ] **Step 5: 在真实数据的副本上演练一次**，把结果写进报告，**不要直接在 `data/studio.sqlite` 上跑**
- [ ] **Step 6: 提交**（脚本入库，但**先不执行**）

---

## Task 17：切换默认运行时 + 删除旧代码（**不可逆**）

**Files:**
- Modify: `server/api.ts`（默认改为 harness）
- Modify: `server/runtime.ts`（删除被取代的代码）

- [ ] **Step 1: 切换默认**，跑全量测试与手工验证清单
- [ ] **Step 2: 逐块删除 `runtime.ts` 中被取代的代码**

删除前先 `grep` 确认没有其它引用。**注意 `server/studio/tools.ts` 目前从 `runtime.ts` import 了 `searchMemories`、`checkLineage`、`MAX_AGENT_DEPTH`** —— 这些是被复用而非被取代的，删之前要先搬到合适的位置（建议 `server/studio/` 下或独立模块），不能连带删掉。

- [ ] **Step 3: `messages` 表退役**——保留表结构与数据（迁移后仍是唯一的历史副本），只停止写入。**不要 DROP TABLE**
- [ ] **Step 4: 全量验证 + 手工验证清单**
- [ ] **Step 5: 提交**

---

## 第 3 期完成标准

- 新运行时是默认且唯一的运行时
- 前端**未做任何改动**仍正常工作
- 存量会话已迁移为 JSONL，且原 `messages` 表数据仍在（未 DROP）
- 五个接线前置项全部有测试守护
- `runtime.ts` 中被 Harness 取代的代码已删除，被复用的部分已妥善搬迁

## 本期不做（留给第 4-8 期）

分支（树接口 / fork / 前端分叉视图）、反馈、评估、`RemoteExecutionEnv`、`resume()` 接入。

另有两项已知欠账，本期不处理但记录在案：
- `server/skills.ts:229` 的 `skillFile()` 直接用 `readFileSync`，绕过 `FileSystem` 抽象 —— 意味着"S3 未来"目前只覆盖会话正文，**不覆盖技能文件**
- `before_tool` 若将来启用 `{args}` 改写能力，`run_skill_script` 的 `executionId` 会与审批记录静默不一致。根治方案已探明：改用 `SELECT id FROM actions WHERE runId=? AND toolCallId=?` 查询而非重算内容哈希
