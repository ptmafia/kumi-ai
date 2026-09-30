# Harness 最大化 · 第一部分（Phase 0–2：基线、生成参数、Harness 生命周期）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `maxTurns` / `temperature` / `max_tokens` 真正生效，并把 AgentHarness 改成会话级缓存实例，同时补齐队列能力（nextRun / cancelQueued / queue_updated）。

**Architecture:** 新增 `generation.ts`（before_payload 钩子与轮数守卫）、`run-context.ts`（runId → 运行上下文注册表 + Context 值键）、`registry.ts`（会话级 harness 缓存与生命周期）。`wiring.ts` 改为通过 registry 取 harness，hooks 只在 harness 构造时注册一次，钩子按 `event.runId` 反查运行上下文。

**Tech Stack:** TypeScript、`@earendil-works/pi-agent-core` 0.85.1（AgentHarness、hooks、lane queues）、`@earendil-works/chord` Context 值、node:test、TypeORM。

**Spec:** `docs/superpowers/specs/2026-09-30-harness-max-saas-design.md` §4 Phase 0–2

## Global Constraints

- Node ≥ 22.19；测试命令 `node --import tsx --test tests/<file>.test.ts`；全量 `npm test`；类型 `npm run check`。
- 不改 SSE 事件协议，只做加法：新增事件 `queue_updated`。
- 所有 harness `Result` 显式分支；不 throw 到 lane 内部。
- 多方言：任何新列或新表走 `server/db/migrations/`，三方言写法照 `1758000002000-InterruptedEffects.ts`。
- 提交只带精确文件路径：`git commit -m "…" -- <paths>`。

## Review Focus

1. **同一会话连续运行、期间 Agent 换了模型或工具**：第二次运行必须用新配置（`setModel` 已有；工具靠 configHash → `setTools`）。测试落在 Task 6。
2. **harness 空闲淘汰恰好发生在新运行 acquire 的同一刻**：acquire 必须先取消淘汰定时器再复用；被 close 的实例不能再被复用。测试落在 Task 5。
3. **maxTurns=1 且模型第一轮就调用工具**：第 1 轮结束即 abort，运行状态 cancelled、原因"已达到最大轮数"，工具结果照常落库。测试落在 Task 3。
4. **before_payload 在 demo provider 上触发**：demo 模型的 payload 不是 OpenAI 结构，钩子不能报错、不能改坏它。测试落在 Task 2。
5. **cancelQueued 一个已被消费的 entryId**：返回 `already_consumed`，API 应 200 并带 kind，不是 500。测试落在 Task 7。

---

### Task 0: 基线与 spike（不入库代码）

**Files:**
- Create（临时，不提交）: `scripts/spike-lanes.mts`

- [ ] **Step 1: 记录全量测试基线**

Run: `npm test 2>&1 | grep -E "^# (tests|pass|fail)"`
Expected: 全部 pass；把数字记到 `docs/superpowers/plans/2026-09-30-harness-max-part1-ledger.md`。

- [ ] **Step 2: 写 spike 脚本**（MemorySessionRepo + demo 风格假 provider）

```ts
// scripts/spike-lanes.mts
import { AgentHarness, BACKGROUND_CONTEXT, MemorySessionRepo, createContextKey, withContextValue } from "@earendil-works/pi-agent-core";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

const RUN = createContextKey<string>("spike.run");
function fakeStream(tag: string) {
  return (_m: any, _c: any, _o: any) => {
    const s = new AssistantMessageEventStream();
    void (async () => {
      const msg: any = { role: "assistant", content: [{ type: "text", text: "" }], api: "fake", provider: "fake", model: "fake", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
      s.push({ type: "start", partial: msg });
      s.push({ type: "text_start", contentIndex: 0, partial: msg });
      msg.content[0].text = "hello from " + tag;
      s.push({ type: "text_delta", contentIndex: 0, delta: msg.content[0].text, partial: msg });
      s.push({ type: "text_end", contentIndex: 0, partial: msg });
      s.push({ type: "done", reason: "stop", message: msg });
      s.end(msg);
    })();
    return s;
  };
}
const models = createModels() as any;
const model: any = { id: "fake", name: "fake", api: "fake", provider: "fake", baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 };
models.setProvider(createProvider({ id: "fake", name: "fake", auth: { apiKey: { name: "k", async resolve() { return { auth: { apiKey: "x" }, source: "s" }; } } }, models: [model], api: { fake: { stream: fakeStream("A") as any, streamSimple: fakeStream("A") as any } } }));
const repo = new MemorySessionRepo();
const session = await repo.create({}, BACKGROUND_CONTEXT);
const { harness } = await AgentHarness.create({
  session, models, model,
  toolContext: (context) => ({ run: context.value?.(RUN) ?? "none" }),
  systemPrompt: (tc: any) => "you are lane for run " + tc.run,
  tools: [],
}, BACKGROUND_CONTEXT);
// S2：toolContext 从 Context 值取
const main = await harness.lane("main", BACKGROUND_CONTEXT);
const sub = await harness.lane("sub:r2", { createAt: null }, BACKGROUND_CONTEXT);
// S1：两条 lane 并发
const c1 = withContextValue(BACKGROUND_CONTEXT, RUN, "r1");
const c2 = withContextValue(BACKGROUND_CONTEXT, RUN, "r2");
const [a, b] = await Promise.all([main.prompt("hi", undefined, c1), sub.prompt("hi", undefined, c2)]);
console.log("S1", a.ok, b.ok);
// S3：navigate + 重发形成兄弟
const entries = await main.findEntries(undefined, BACKGROUND_CONTEXT);
const firstUser = entries.find((e: any) => e.type === "message" && e.message.role === "user")!;
const nav = await main.navigateTree(firstUser.parentId, { summarize: false }, BACKGROUND_CONTEXT);
console.log("S3 navigate", nav.ok);
const again = await main.prompt("hi again", undefined, c1);
console.log("S3 prompt", again.ok);
const structure = await (session as any).storage?.scanBranchStructure?.({ start: (await main.getTipId(BACKGROUND_CONTEXT))! }, BACKGROUND_CONTEXT);
console.log("S3 tip path", structure?.length);
await harness.close(BACKGROUND_CONTEXT);
```

- [ ] **Step 3: 运行 spike，记录结论到 ledger**

Run: `npx tsx scripts/spike-lanes.mts`
Expected: `S1 true true`；两条 lane 的系统提示词分别含 r1/r2（在 fakeStream 里打印 `_c.systemPrompt` 验证）；S3 三行均 true。任何一项失败 → 更新 spec §8 对应风险的"应对"并调整 Task 4/后续阶段。

- [ ] **Step 4: 删除 spike 脚本**（`rm scripts/spike-lanes.mts`，不提交）

---

### Task 1: `run-context.ts` —— 运行上下文注册表与 Context 值键

**Files:**
- Create: `server/studio/run-context.ts`
- Test: `tests/studio-run-context.test.ts`

**Interfaces:**
- Produces:
  - `export const RUN_KEY: ContextKey<string>`
  - `export type RunRecord = { runId: string; ctx: Context; agent: Resource<AgentConfig>; tc: StudioToolContext; lane?: AgentLane; sessionId: string; parentRunId?: string }`
  - `export function registerRun(rec: RunRecord): () => void`（返回注销函数）
  - `export function runOf(runId: string): RunRecord | undefined`
  - `export function runContext(runId: string, base?: Context): Context`（`withContextValue(base ?? BACKGROUND_CONTEXT, RUN_KEY, runId)`）
  - `export function runIdOf(context: Context): string | undefined`

- [ ] **Step 1: 写失败测试**

```ts
// tests/studio-run-context.test.ts
import test from "node:test";
import assert from "node:assert/strict";
const { registerRun, runOf, runContext, runIdOf } = await import("../server/studio/run-context");

test("registerRun 登记后可按 runId 取回，注销后取不到", () => {
  const off = registerRun({ runId: "run_a", ctx: {} as any, agent: {} as any, tc: {} as any, sessionId: "s1" });
  assert.equal(runOf("run_a")?.sessionId, "s1");
  off();
  assert.equal(runOf("run_a"), undefined);
});

test("runContext 把 runId 放进 Context，runIdOf 能读回", () => {
  const c = runContext("run_b");
  assert.equal(runIdOf(c), "run_b");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tests/studio-run-context.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现**

```ts
// server/studio/run-context.ts
import {
  BACKGROUND_CONTEXT,
  createContextKey,
  withContextValue,
  type AgentLane,
  type Context as ChordContext,
} from "@earendil-works/pi-agent-core";
import type { Context } from "../store";
import type { AgentConfig, Resource } from "../../shared/types";
import type { StudioToolContext } from "./tools";

export const RUN_KEY = createContextKey<string>("studio.runId");

export type RunRecord = {
  runId: string;
  ctx: Context;
  agent: Resource<AgentConfig>;
  tc: StudioToolContext;
  lane?: AgentLane;
  sessionId: string;
  parentRunId?: string;
};

const runs = new Map<string, RunRecord>();

export function registerRun(rec: RunRecord): () => void {
  runs.set(rec.runId, rec);
  return () => {
    if (runs.get(rec.runId) === rec) runs.delete(rec.runId);
  };
}
export function runOf(runId: string): RunRecord | undefined {
  return runs.get(runId);
}
export function runContext(runId: string, base: ChordContext = BACKGROUND_CONTEXT): ChordContext {
  return withContextValue(base, RUN_KEY, runId);
}
export function runIdOf(context: ChordContext): string | undefined {
  return context.value(RUN_KEY);
}
```

（若 chord 的 Context 读值 API 不是 `context.value(key)`，以 `node_modules/.pnpm/@earendil-works+chord@0.85.1/.../context.d.ts` 为准改这一处。）

- [ ] **Step 4: 运行测试通过；提交**

```bash
git add server/studio/run-context.ts tests/studio-run-context.test.ts
git commit -m "feat(studio): 运行上下文注册表与 Context 值键" -- server/studio/run-context.ts tests/studio-run-context.test.ts
```

---

### Task 2: `generation.ts` —— before_payload 注入 temperature / max_tokens

**Files:**
- Create: `server/studio/generation.ts`
- Modify: `server/studio/harness.ts`（注册钩子）
- Test: `tests/studio-generation.test.ts`

**Interfaces:**
- Consumes: `runOf(runId)` 取 `agent.data.temperature / maxTokens`
- Produces: `export function createPayloadHook(): HookHandler<"before_payload">`；`export function patchPayload(payload: unknown, model: Model<Api>, cfg: {temperature: number; maxTokens: number}): unknown`（纯函数，便于测试）

- [ ] **Step 1: 写失败测试**

```ts
// tests/studio-generation.test.ts
import test from "node:test";
import assert from "node:assert/strict";
const { patchPayload } = await import("../server/studio/generation");

const openai = (compat: any = {}) => ({ api: "openai-completions", compat, maxTokens: 4096 }) as any;

test("openai-completions：写入 temperature 与 max_tokens（默认字段）", () => {
  const out: any = patchPayload({ model: "m", messages: [] }, openai(), { temperature: 0.7, maxTokens: 800 });
  assert.equal(out.temperature, 0.7);
  assert.equal(out.max_tokens, 800);
  assert.equal(out.max_completion_tokens, undefined);
});

test("openai-completions：compat.maxTokensField=max_completion_tokens 时写另一个字段", () => {
  const out: any = patchPayload({ messages: [] }, openai({ maxTokensField: "max_completion_tokens" }), { temperature: 0.2, maxTokens: 500 });
  assert.equal(out.max_completion_tokens, 500);
  assert.equal(out.max_tokens, undefined);
});

test("anthropic-messages：只写 temperature，max_tokens 已由 model.maxTokens 决定，不覆盖", () => {
  const out: any = patchPayload({ max_tokens: 4096 }, { api: "anthropic-messages" } as any, { temperature: 0.5, maxTokens: 800 });
  assert.equal(out.temperature, 0.5);
  assert.equal(out.max_tokens, 4096);
});

test("未知协议（demo）：原样返回，不报错", () => {
  const p = { anything: 1 };
  assert.equal(patchPayload(p, { api: "studio-demo" } as any, { temperature: 0.3, maxTokens: 1 }), p);
});

test("payload 不是对象时原样返回", () => {
  assert.equal(patchPayload("x", openai(), { temperature: 0.3, maxTokens: 1 }), "x");
});
```

- [ ] **Step 2: 运行确认失败**

- [ ] **Step 3: 实现**

```ts
// server/studio/generation.ts
import type { HookHandler } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { runOf } from "./run-context";

type GenCfg = { temperature: number; maxTokens: number };

export function patchPayload(payload: unknown, model: Model<Api>, cfg: GenCfg): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const p = payload as Record<string, unknown>;
  switch (model.api) {
    case "openai-completions": {
      const field =
        ((model as any).compat?.maxTokensField as string | undefined) ?? "max_tokens";
      const out = { ...p, temperature: cfg.temperature };
      if (cfg.maxTokens > 0) out[field] = cfg.maxTokens;
      return out;
    }
    case "anthropic-messages":
      return { ...p, temperature: cfg.temperature };
    default:
      return payload;
  }
}

export function createPayloadHook(): HookHandler<"before_payload"> {
  return (event) => {
    const rec = runOf(event.runId);
    if (!rec) return undefined;
    const cfg = rec.agent.data;
    return {
      payload: patchPayload(event.payload, event.model, {
        temperature: cfg.temperature,
        maxTokens: cfg.maxTokens,
      }),
    };
  };
}
```

注意 pi-ai 的 anthropic 适配器会在 `model.compat`/模型声明拒绝 temperature 时自己处理；若 `before_payload` 写入的 temperature 对 Opus 4.7+ 被拒绝，spec 的 [决定] 是：只在 `(model as any).compat?.supportsTemperature !== false` 时写入。实现时按 `node_modules/@earendil-works/pi-ai/dist/types.d.ts:583` 附近的字段名核对。

- [ ] **Step 4: 在 harness.ts 注册**：`harness.hooks.on("before_payload", createPayloadHook())`，放在 before_tool 注册之后。

- [ ] **Step 5: 端到端测试**（放在 `tests/studio-wiring.test.ts` 末尾）：用 `startCountingChatServer` 改造出一个能记录请求体的 fixture，Agent `temperature: 0.42, maxTokens: 777`，运行后断言 body.temperature===0.42 且 body.max_tokens===777。

- [ ] **Step 6: 全部通过后提交**

```bash
git commit -m "feat(studio): before_payload 钩子让 temperature 与 max_tokens 真正进入请求体" -- server/studio/generation.ts server/studio/harness.ts tests/studio-generation.test.ts tests/studio-wiring.test.ts
```

---

### Task 3: 轮数守卫（maxTurns）

**Files:**
- Modify: `server/studio/generation.ts`（新增 `createTurnGuard`）
- Modify: `server/studio/events.ts`（`turn_end` 时调用守卫）或 `server/studio/wiring.ts`（订阅 `harness.events.on("turn_end")`）
- Test: `tests/studio-wiring.test.ts`

**Interfaces:**
- Produces: `export function turnLimitReached(turns: number, maxTurns: number): boolean`；`export function createTurnGuard(): (event: {runId: string; lane: string}) => Promise<void>`——在 `turn_end` 时把 `runOf(runId).turns` 加一，达到上限则 `harnessCancelReasons.set(runId, "已达到最大轮数")` 并 `lane.requestAbort(runId, …)`。

- [ ] **Step 1: 写失败测试**：fixture 服务器每次都回一个 tool_call（调用 `current_time` 内置工具，免审批）永不停止；Agent `maxTurns: 2`；运行后断言 `runs.status === "cancelled"`、`runs.error` 含"最大轮数"、`turn_started` 事件恰好 2 条。

- [ ] **Step 2: 实现**：`RunRecord` 增加可变字段 `turns: number`（默认 0）；`createTurnGuard` 如上；在 `wiring.ts` 建 harness 后 `harness.events.on("turn_end", guard)`（registry 阶段挪到 registry 里只注册一次）。

- [ ] **Step 3: 测试通过；README 第 42/49 行"最大轮数""轮数上限"保留；提交**

```bash
git commit -m "feat(studio): maxTurns 守卫——turn_end 计数达到上限即中止运行" -- server/studio/generation.ts server/studio/run-context.ts server/studio/wiring.ts tests/studio-wiring.test.ts
```

---

### Task 4: 审批钩子改为按 runId 反查

**Files:**
- Modify: `server/studio/approval.ts`（`createApprovalHook` 签名）
- Modify: `server/studio/harness.ts`
- Test: `tests/studio-approval.test.ts`（现有测试改为先 `registerRun`）

**Interfaces:**
- Produces: `createApprovalHook(): HookRegistration`——无参；内部 `const rec = runOf(event.runId); if (!rec) return undefined;`，`ctx = rec.ctx`、`agent = rec.agent`、`needsApproval = (n) => toolNeedsApproval(rec.tc, n)`、`labelFor = (n) => rec.tc.labels.get(n) ?? n`、`isIdempotent = (n) => rec.tc.idempotent?.get(n) ?? false`、`sessionId = rec.sessionId`。

- [ ] **Step 1: 改测试**：所有直接调用 `createApprovalHook(ctx, agent, …).handler(event, ctx)` 的地方改为先 `registerRun({runId: event.runId, ctx, agent, tc, sessionId})`，钩子改无参构造。

- [ ] **Step 2: 实现并让 `tests/studio-approval.test.ts`、`tests/studio-harness.test.ts`、`tests/studio-wiring.test.ts` 全部通过**

- [ ] **Step 3: 提交**

```bash
git commit -m "refactor(approval): 审批钩子按 event.runId 反查运行上下文，为会话级 harness 复用做准备" -- server/studio/approval.ts server/studio/harness.ts tests/studio-approval.test.ts tests/studio-harness.test.ts tests/studio-wiring.test.ts
```

---

### Task 5: `registry.ts` —— 会话级 harness 缓存与生命周期

**Files:**
- Create: `server/studio/registry.ts`
- Modify: `server/studio/harness.ts`（`createHarness` 的 toolContext/systemPrompt 改函数形式，从 `runOf(runIdOf(context))` 取）
- Test: `tests/studio-registry.test.ts`

**Interfaces:**
- Produces:
  - `export type HarnessEntry = { harness: AgentHarness; sessionId: string; workspaceId: string; configHash: string; mcpConnections: McpConnection[]; refs: number; idleTimer?: NodeJS.Timeout }`
  - `export async function acquireHarness(ctx, sessionId, build: () => Promise<{harness, configHash, mcpConnections}>): Promise<{entry: HarnessEntry; release: () => void}>`
  - `export async function closeSessionHarness(workspaceId, sessionId): Promise<void>`（会话删除/归档调用）
  - `export async function closeAllHarnesses(): Promise<void>`（停机调用）
  - `export const HARNESS_IDLE_MS = Number(process.env.HARNESS_IDLE_MS || 10 * 60_000)`
  - 仅测试用：`export function _registrySize(): number`

行为：
- key = `${workspaceId}\0${sessionId}`；已有且未 closing → refs++ 并 clearTimeout(idleTimer)，返回。
- 不存在 → `build()`；并发 acquire 同一 key 共享同一个 building Promise。
- release → refs--；为 0 时 `idleTimer = setTimeout(close, HARNESS_IDLE_MS).unref()`。
- close → 标 closing、从 map 删除、`harness.close(BACKGROUND_CONTEXT)`、逐个关闭 MCP 连接（错误只 warn）。

- [ ] **Step 1: 写失败测试**（用假 harness 对象 `{close: async()=>{closed++}}` 与 `build` 计数）

```ts
test("同一会话两次 acquire 复用同一实例，build 只调一次", …)
test("refs 归零后空闲淘汰会 close；淘汰后再 acquire 重新 build", …)  // 用 HARNESS_IDLE_MS 注入：registry 导出 setIdleMsForTests
test("closeSessionHarness 立刻 close 并从表中移除", …)
test("空闲定时器触发与新 acquire 同刻：acquire 先到则取消淘汰，实例不被 close", …)
```

- [ ] **Step 2: 实现；测试通过；提交**

```bash
git commit -m "feat(studio): 会话级 AgentHarness 注册表——复用、空闲淘汰、显式关闭" -- server/studio/registry.ts tests/studio-registry.test.ts
```

---

### Task 6: wiring 改用 registry，harness 配置改为按运行解析

**Files:**
- Modify: `server/studio/harness.ts`
- Modify: `server/studio/wiring.ts`
- Modify: `server/api.ts`（会话 DELETE / archived=true → `closeSessionHarness`）
- Modify: `server/index.ts`（`stop()` 里 `drainHarnessRuns` 后 `closeAllHarnesses()`）
- Test: `tests/studio-wiring.test.ts`

**Interfaces:**
- `createHarness(ctx, agent, sessionId, tools, toolContext)` 的行为变化：
  - `toolContext: (context) => runOf(runIdOf(context))!.tc`
  - `systemPrompt: async (tc, context) => buildSystemPrompt(runOf(runIdOf(context))!.agent.data, skills, memories)`（skills/memories 按该运行的 tc 现算）
  - hooks 注册：before_tool（Task 4）、before_payload（Task 2）、events turn_end 守卫（Task 3）——全部只注册一次。
- `configHashFor(agent, tools)` = sha(JSON.stringify({agentVersion: agent.updatedAt, toolNames: tools.map(t=>t.name).sort(), mcpIds, skillIds}))。
- `driveStudioRun`：`const { entry, release } = await acquireHarness(ctx, sessionId, build)`；若 `entry.configHash !== configHashFor(...)` → `await entry.harness.setTools(tools)` 并更新 hash；`registerRun({...})` 在 accept 之前；`accept/drive` 传 `runContext(runId)`；finally 里 `release()`、注销 run。MCP 连接不再按 run 关闭，改由 registry 管。

- [ ] **Step 1: 写失败测试**
  - "同一会话连续两次运行复用同一 harness"：`_registrySize()` 在两次运行之间保持 1，且第二次运行 `onMcpConnectionLifecycle` 没有新的 opened。
  - "运行之间 Agent 改绑工具后第二次运行拿到新工具"：第一次无工具、第二次绑 calculator，fixture 让模型调用 calculator，断言 `tool_started` 出现。
  - "删除会话会关闭 harness"：删除后 `_registrySize()` 为 0。

- [ ] **Step 2: 实现；`npm test` 全绿；提交**

```bash
git commit -m "feat(studio): 运行改用会话级 harness 注册表；工具与系统提示词按运行解析" -- server/studio/harness.ts server/studio/wiring.ts server/api.ts server/index.ts tests/studio-wiring.test.ts
```

---

### Task 7: 队列能力：nextRun / cancelQueued / queue_updated

**Files:**
- Modify: `server/studio/wiring.ts`（`steerStudioRun` 支持 `"nextRun"`；新增 `cancelQueuedStudioRun(ctx, runId, entryId)`）
- Modify: `server/studio/events.ts`（`queue_update` → `emit(ctx, runId, "queue_updated", { items })`，item = `{entryId, kind, text}`）
- Modify: `server/api.ts`（`POST /runs/:id/steer` 的 mode 枚举加 `nextRun`；`DELETE /runs/:id/queue/:entryId`）
- Modify: `docs/API.md`
- Frontend: `src/features/conversation/runState.ts`（处理 `queue_updated`）、`types.ts`、`Composer.tsx` 下拉加"下一轮再问"、新组件 `src/features/conversation/QueuePanel.tsx`（排队项 + 取消）
- Test: `tests/studio-wiring.test.ts`、`tests/run-state.test.ts`

- [ ] **Step 1: 服务端失败测试**：挂起 fixture（`startHangingChatServer`）让运行停留；`steerStudioRun(..., "nextRun")` 返回 entryId；`cancelQueuedStudioRun` 返回 `{kind: "cancelled"}`；事件流里有两条 `queue_updated`，第二条 items 为空；对已取消的 entryId 再取消返回 `{kind: "not_found"}`，HTTP 200。

- [ ] **Step 2: 实现服务端；测试通过**

- [ ] **Step 3: 前端**：`runState` 新增 `queue: {entryId, kind, text}[]`，`queue_updated` 覆盖；`QueuePanel` 在 Composer 上方渲染；取消调 `del(/runs/${runId}/queue/${entryId})`。`tests/run-state.test.ts` 加一条归约测试。

- [ ] **Step 4: `npm test`、`npm run check`；提交**

```bash
git commit -m "feat(queue): nextRun 与取消排队项，前端显示排队中的插话" -- server/studio/wiring.ts server/studio/events.ts server/api.ts docs/API.md src/features/conversation/runState.ts src/features/conversation/types.ts src/features/conversation/Composer.tsx src/features/conversation/QueuePanel.tsx src/features/conversation/ConversationPage.tsx tests/studio-wiring.test.ts tests/run-state.test.ts
```

---

### Task 8: 收尾：文档与 spec 证据表

- [ ] 更新 `docs/ARCHITECTURE.md`"一次运行"一节：harness 按会话缓存、hooks 一次注册、Context 值传递。
- [ ] 更新 spec §1 表格第 1、2 行的"完成的证据"为测试名与提交号。
- [ ] `npm test` 全绿、`npm run check` 无错；提交。
