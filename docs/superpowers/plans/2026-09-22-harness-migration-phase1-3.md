# Harness 迁移执行计划 · 第 1–3 期（地基）

> **执行方式：** SDD（subagent 驱动），每期一个或多个 Task，每 Task 一审。
> **范围说明：** spec 共八期，本计划只覆盖前三期。四至八期（分支 / 反馈 / 评估 / 执行环境 / resume）
> 各自独立，待地基跑通、对 Harness 实际行为有实证认识后再分别立计划。

**Goal:** 把 `server/runtime.ts` 从「自己驱动 Pi Core 的 Agent」改成「驱动 AgentHarness」，让项目不再手写 Harness 已提供的操作幂等、队列、压缩、恢复等能力。

**Architecture:** 新增 `server/studio/` 适配层（FileSystem / Models / 会话仓库 / 工具编译 / Harness 构造五个文件，每个一件事）。第 1、2 期新旧运行时并存、用环境变量切换；第 3 期切换默认并删除被取代的代码。

**Tech Stack:** Node 22 · TypeScript · SQLite(node:sqlite) · pi-agent-core 0.85.1 · pi-ai 0.85.1

**Spec:** `docs/superpowers/specs/2026-09-21-harness-migration-design.md`

## Global Constraints

- 所有出站请求必须经 `safeFetch`（DNS 解析 + 私有地址拦截），不得绕过
- 所有密钥落库必须经 `encrypt()`，读取经 `decrypt()`
- schema 变更用 `addColumn()` 幂等迁移，不破坏既有数据
- 错误文案中文，与既有风格一致
- 人在回路的现有能力必须保留：拒绝理由、免审批白名单、单动作审批超时、决策落库
- 会话正文存 `data/sessions/<workspaceId>/<sessionId>.jsonl`；SQLite 只存索引与元数据
- `FileSystem` 抽象是 S3 未来的唯一切口，业务层不得直接用 `node:fs`
- 每个 Task 结束：`npm run check && npm test && npm run build && npm run smoke` 全过
- 前端不在本计划范围内（UI 重构刚完成，不要动 `src/`）

---

## 文件结构

| 文件 | 职责 | 期 |
|---|---|---|
| `server/studio/filesystem.ts` | `LocalFileSystem` 实现 Core 的 `FileSystem`，租户目录隔离与路径穿越防护 | 1 |
| `server/studio/models.ts` | `StudioModels` 把 provider 资源适配成 pi-ai 的 `Models` | 1 |
| `server/studio/sessions.ts` | 会话仓库：`JsonlSessionRepo` + SQLite 索引 | 1 |
| `server/studio/tools.ts` | 把 tool/mcp/skill/memory 资源编译成 `AgentHarnessTool[]` | 2 |
| `server/studio/harness.ts` | 构造并缓存 `AgentHarness` 实例，审批挂到操作生命周期 | 2 |
| `server/runtime.ts` | 第 3 期删除被 Harness 取代的代码 | 3 |
| `scripts/migrate-sessions.ts` | 一次性把 `messages` 表导出成 JSONL | 3 |

---

## Task 1：探明三个未知接口（spike）

本计划有三处接口细节无法从类型定义确定，必须先用最小实验确定，否则后续任务会基于猜测。**这个 Task 的产出是知识与一个能跑的最小样例，不是产品代码。**

**Files:**
- Create: `scripts/spike-harness.ts`（用完即删，不提交产品代码）
- Test: 无（spike 的验收是"跑通并记录结论"）

**Interfaces:**
- Produces: 三个结论，写进 `.superpowers/sdd/<workspace>/spike-findings.md`，后续所有 Task 依赖它

- [ ] **Step 1: 确定 `Models` 的构造方式**

`AgentHarnessOptions.models` 要求一个 `Models` 实例。pi-ai 的 `Models` 是「provider 注册表 + auth 解析 + stream 分发」。
读 `node_modules/@earendil-works/pi-ai/dist/models.d.ts` 与 `models.js`，写一个最小脚本构造出能对项目现有 provider（OpenAI 兼容 / Anthropic / OpenRouter）发请求的 `Models`，apiKey 从 `resourceSecret()` 解密注入，fetch 用 `safeFetch`。
**记录**：构造签名、必填字段、以及 Harness 内部在什么时候会用到它（compaction？还是每次推理？）。

- [ ] **Step 2: 确定 `JsonlSessionRepo` 的构造与 `FileSystem` 注入点**

读 `node_modules/@earendil-works/pi-agent-core/dist/harness/session/jsonl/index.d.ts` 与 `storage.d.ts`。
写最小脚本：用一个玩具 `FileSystem` 实现（内存 Map 即可）创建一个 session，追加两条消息，再读回来。
**记录**：`JsonlSessionRepo` 的构造参数、`FileSystem` 从哪个参数注入、创建/打开 session 的 API 形状。

- [ ] **Step 3: 跑通一次最小 Harness 单轮对话**

用 Step 1 的 `Models` + Step 2 的 session，构造一个 `AgentHarness`，注册一个最简单的工具（返回固定字符串），`prompt("你好")`，拿到回复。
provider 用项目库里已有的 OpenRouter 连接（`data/studio.sqlite` 里有真实配置），或用测试 fixture 起一个本地假服务。
**记录**：`AgentHarness` 构造时哪些参数是必填、`prompt()` 的返回形状、事件怎么订阅（`watch()` 还是 `subscribe()`）。

- [ ] **Step 4: 写结论并删除 spike 脚本**

结论写进 spike-findings.md，包含三段可直接复制的最小可用代码。删除 `scripts/spike-harness.ts`。

```bash
rm scripts/spike-harness.ts
git status --short   # 确认无残留
```

**不提交任何代码**，这个 Task 只产出文档。

---

## Task 2：LocalFileSystem

**Files:**
- Create: `server/studio/filesystem.ts`
- Test: `tests/filesystem.test.ts`

**Interfaces:**
- Consumes: spike-findings.md 的 `FileSystem` 注入结论
- Produces: `createLocalFileSystem(root: string): FileSystem` —— 实现 Core 的 `FileSystem` 接口，所有路径限制在 `root` 之内

- [ ] **Step 1: 写失败测试**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-fs-"));
const { createLocalFileSystem } = await import("../server/studio/filesystem");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");

const root = mkdtempSync(join(tmpdir(), "pi-fs-root-"));
const fs = createLocalFileSystem(root);

test("写入后能读回同样的文本", async () => {
  const w = await fs.writeFile("a/b.txt", "你好", BACKGROUND_CONTEXT);
  assert.equal(w.ok, true, "写入应成功并自动建父目录");
  const r = await fs.readTextFile("a/b.txt", BACKGROUND_CONTEXT);
  assert.equal(r.value, "你好");
});

test("appendFile 追加而不是覆盖（JSONL 存储依赖这个语义）", async () => {
  await fs.writeFile("log.jsonl", '{"a":1}\n', BACKGROUND_CONTEXT);
  await fs.appendFile("log.jsonl", '{"a":2}\n', BACKGROUND_CONTEXT);
  const r = await fs.readTextFile("log.jsonl", BACKGROUND_CONTEXT);
  assert.equal(r.value, '{"a":1}\n{"a":2}\n');
});

test("路径穿越被拒绝", async () => {
  for (const bad of ["../escape.txt", "a/../../escape.txt", "/etc/passwd"]) {
    const r = await fs.writeFile(bad, "x", BACKGROUND_CONTEXT);
    assert.equal(r.ok, false, `${bad} 必须被拒绝`);
  }
});

test("readTextLines 支持 maxLines，用于大文件只读头部", async () => {
  await fs.writeFile("many.txt", "1\n2\n3\n4\n5\n", BACKGROUND_CONTEXT);
  const r = await fs.readTextLines("many.txt", { maxLines: 2 }, BACKGROUND_CONTEXT);
  assert.deepEqual(r.value, ["1", "2"]);
});

test("renameFile 原子替换目标（fork 快照依赖这个语义）", async () => {
  await fs.writeFile("src.txt", "new", BACKGROUND_CONTEXT);
  await fs.writeFile("dst.txt", "old", BACKGROUND_CONTEXT);
  await fs.renameFile("src.txt", "dst.txt", BACKGROUND_CONTEXT);
  const r = await fs.readTextFile("dst.txt", BACKGROUND_CONTEXT);
  assert.equal(r.value, "new");
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npm test 2>&1 | grep -A3 "写入后能读回"`
Expected: FAIL，`createLocalFileSystem is not a function`

- [ ] **Step 3: 实现**

实现 Core 的 `FileSystem` 全部方法：`cwd` `absolutePath` `joinPath` `readTextFile` `readTextLines` `readBinaryFile` `writeFile` `appendFile` `renameFile` `fileInfo`。
路径安全复用 `server/skills.ts` 的 `safePath()` 校验逻辑（拒绝 `..`、绝对路径、符号链接穿越）。
返回值用 Core 的 `Result` 类型（`ok()` / `err()` 从 `@earendil-works/pi-agent-core` 导入），错误用 `FileError`。

- [ ] **Step 4: 验证通过**

Run: `npm run check && npm test`
Expected: 新增 5 项全绿，既有 52 项不受影响

- [ ] **Step 5: 提交**

```bash
git add server/studio/filesystem.ts tests/filesystem.test.ts
git -c user.name="nathan" -c user.email="please.call.me.nathan@gmail.com" commit -m "feat(studio): LocalFileSystem 实现 Core 的 FileSystem 抽象

这是 S3 未来的唯一切口：业务层只依赖 FileSystem 接口，
将来换成 S3 实现时 Harness 与业务代码都不用改。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

## Task 3：StudioModels

**Files:**
- Create: `server/studio/models.ts`
- Test: `tests/studio-models.test.ts`

**Interfaces:**
- Consumes: spike-findings.md 的 `Models` 构造结论；`modelFor()` 与 `streamOptionsFor()`（`server/runtime.ts` 已有，直接复用）
- Produces: `createStudioModels(ctx: Context): Models`

- [ ] **Step 1: 写失败测试**

```ts
test("StudioModels 把 provider 资源解析成可用的 Model", async () => {
  const models = createStudioModels(ctx);
  const m = models.getModels().find((x) => x.id === "fixture-model");
  assert.ok(m, "已配置的 provider 应出现在模型列表里");
  assert.equal(m.baseUrl, remote + "/v1");
  assert.equal(m.cost.input, 3, "单价应来自 provider 配置");
});

test("StudioModels 不把 apiKey 暴露在模型对象上", async () => {
  const models = createStudioModels(ctx);
  const dumped = JSON.stringify(models.getModels());
  assert.ok(!dumped.includes("fixture-only-key"), "密钥不得出现在模型定义中");
});

test("demo provider 不进入模型列表", async () => {
  const models = createStudioModels(ctx);
  assert.equal(models.getModels().some((x) => x.provider === "studio-demo"), false);
});

test("两个同协议的 provider 不会互相覆盖（spike 实测的真实故障）", async () => {
  // 用户同时配 OpenRouter 与自建 vLLM 都是 openai 协议，
  // 若用协议名做注册表主键，其中一个会不可用。
  const a = await resource("provider", "端点甲", {
    protocol: "openai", baseUrl: remote + "/v1", model: "m-a", contextWindow: 16000,
  }, "key-a");
  const b = await resource("provider", "端点乙", {
    protocol: "openai", baseUrl: remote + "/v1", model: "m-b", contextWindow: 16000,
  }, "key-b");
  const models = createStudioModels(ctx);
  const ids = models.getModels().map((m) => m.provider);
  assert.ok(ids.includes(a.id), "端点甲应以资源 id 注册");
  assert.ok(ids.includes(b.id), "端点乙应以资源 id 注册");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test 2>&1 | grep -A3 "StudioModels"`
Expected: FAIL

- [ ] **Step 3: 实现**

`createStudioModels(ctx)` 读取工作空间下全部 `provider` 资源，用 `createModels()` + 每个资源一个 `createProvider()` 注册。

**三条来自 spike 实测的必须遵守项**（详见 `spike-findings.md`）：

1. **`model.provider` 必须覆盖成 provider 资源 id**，不能用 `modelFor()` 默认填的协议名：
   ```ts
   const model = { ...modelFor(providerResource, modelId, maxTokens), provider: providerResource.id };
   ```
   不改会直接报 `model_unavailable`；更要紧的是两个同协议的 provider（如 OpenRouter + 自建 vLLM）会互相覆盖。

2. **`safeFetch` 必须烘焙进 Provider 自己的 `stream`/`streamSimple` 闭包**，因为 `AgentHarnessStreamOptions` 没有 `fetch` 字段，无法从 harness 层透传。

3. apiKey 经 `resourceSecret()` 解密，在闭包里注入，**不放进 Model 对象**（测试会断言模型定义里搜不到密钥）。

stream 分发按 protocol：`anthropic` → `anthropic-messages` 的 `streamSimple`，其余 → `openai-completions` 的 `streamSimple`，并合并 `streamOptionsFor(provider, cfg)` 的结果。

- [ ] **Step 4: 验证并提交**

```bash
npm run check && npm test
git add server/studio/models.ts tests/studio-models.test.ts
git -c user.name="nathan" -c user.email="please.call.me.nathan@gmail.com" commit -m "feat(studio): StudioModels 把 provider 资源适配成 pi-ai 的 Models

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

## Task 4：会话仓库

**Files:**
- Create: `server/studio/sessions.ts`
- Modify: `server/store.ts`（给 `sessions` 表加索引列）
- Test: `tests/studio-sessions.test.ts`

**Interfaces:**
- Consumes: `createLocalFileSystem`（Task 2）
- Produces:
  - `openSessionStore(ctx: Context, sessionId: string): Promise<Session>` —— 打开或创建一个 Core `Session`
  - `sessionIndexPath(workspaceId: string, sessionId: string): string`

- [ ] **Step 1: 加索引列（幂等迁移）**

在 `server/store.ts` 现有 `addColumn()` 调用旁增加：

```ts
addColumn("sessions", "storagePath", "TEXT");
addColumn("sessions", "activeBranch", "TEXT");
addColumn("sessions", "lastPreview", "TEXT");
addColumn("sessions", "needsResume", "INTEGER NOT NULL DEFAULT 0");
```

- [ ] **Step 2: 写失败测试**

```ts
test("会话正文落在按工作空间隔离的 jsonl 路径下", async () => {
  const s = await openSessionStore(ctx, "session_abc");
  assert.ok(s, "应返回 Core 的 Session 实例");
  const row = db.prepare("SELECT storagePath FROM sessions WHERE id=?").get("session_abc") as any;
  assert.match(row.storagePath, /^[^/]+\/session_abc\.jsonl$/, "路径应含 workspaceId 前缀");
});

test("同一会话重复打开返回同一份内容，不会截断已有条目", async () => {
  const a = await openSessionStore(ctx, "session_reopen");
  await a.appendMessage({ role: "user", content: "第一条", timestamp: Date.now() }, BACKGROUND_CONTEXT);
  const b = await openSessionStore(ctx, "session_reopen");
  const entries = await b.findEntries(undefined, BACKGROUND_CONTEXT);
  assert.equal(entries.length, 1, "重开不得清空已有条目");
});

test("不同工作空间的同名会话互不可见", async () => {
  const other = { ...ctx, workspaceId: "ws_other" };
  await openSessionStore(ctx, "same_id");
  const b = await openSessionStore(other, "same_id");
  const entries = await b.findEntries(undefined, BACKGROUND_CONTEXT);
  assert.equal(entries.length, 0, "跨工作空间必须隔离");
});
```

- [ ] **Step 3: 运行确认失败**

Run: `npm test 2>&1 | grep -A3 "会话正文落在"`
Expected: FAIL

- [ ] **Step 4: 实现**

用 spike 确定的 `JsonlSessionRepo` 构造方式，注入 `createLocalFileSystem(join(dataDir, "sessions"))`。
会话路径为 `<workspaceId>/<sessionId>.jsonl`。创建时把 `storagePath` 写进 SQLite 的 `sessions` 行。
仓库实例按 workspace 缓存，避免重复打开同一文件。

- [ ] **Step 5: 验证并提交**

```bash
npm run check && npm test && npm run smoke
git add server/studio/sessions.ts server/store.ts tests/studio-sessions.test.ts
git -c user.name="nathan" -c user.email="please.call.me.nathan@gmail.com" commit -m "feat(studio): 会话仓库（JSONL 正文 + SQLite 索引）

会话正文按 data/sessions/<workspaceId>/<sessionId>.jsonl 存放，
删除租户 = 删目录 + 删 SQLite 行，满足 APPI 的删除权要求。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

## Task 5：最小 Harness 跑通单轮对话（第 1 期收尾）

**Files:**
- Create: `server/studio/harness.ts`
- Test: `tests/studio-harness.test.ts`

**Interfaces:**
- Consumes: `createStudioModels`（Task 3）、`openSessionStore`（Task 4）
- Produces: `createHarness(ctx: Context, agent: Resource<AgentConfig>, sessionId: string): Promise<AgentHarness>`

- [ ] **Step 1: 写失败测试**

复用 `tests/integration.test.ts` 已有的 fixture 服务（`/v1/chat/completions` 能返回流式响应）。

```ts
test("Harness 能跑通一次单轮对话并把消息写进会话", async () => {
  const harness = await createHarness(ctx, agentResource, "session_h1");
  const result = await harness.prompt("你好", undefined, BACKGROUND_CONTEXT);
  assert.ok(result, "prompt 应返回 RunResult");
  const entries = await (await openSessionStore(ctx, "session_h1"))
    .findEntries(undefined, BACKGROUND_CONTEXT);
  assert.ok(entries.length >= 2, "至少应有用户消息与助手回复两条");
});

test("Harness 的系统提示词包含 Agent 配置的提示词", async () => {
  const harness = await createHarness(ctx, agentResource, "session_h2");
  await harness.prompt("你好", undefined, BACKGROUND_CONTEXT);
  assert.ok(lastSystemPrompt.includes("你是测试助手"), "系统提示词应来自 agent 配置");
});
```

（`lastSystemPrompt` 由 fixture 记录，参考 `tests/integration.test.ts` 里 `lastToolNames` 的写法。）

- [ ] **Step 2: 运行确认失败**

Run: `npm test 2>&1 | grep -A3 "Harness 能跑通"`
Expected: FAIL

- [ ] **Step 3: 实现**

按 spec §3.1 构造 `AgentHarness`：`session`（Task 4）、`models`（Task 3）、`model`（`modelFor`）、`systemPrompt`、`streamOptions`（`streamOptionsFor`）、`compaction`（`compactionSettingsFor`）、`toolExecution: "sequential"`、`retry`。
本 Task **不注册任何业务工具**（Task 6 做），只保证单轮对话跑通。

- [ ] **Step 4: 全量验证**

Run: `npm run check && npm test && npm run build && npm run smoke`
Expected: 全过。既有 52 项 + 本计划新增项全绿，旧运行时未受影响。

- [ ] **Step 5: 提交**

```bash
git add server/studio/harness.ts tests/studio-harness.test.ts
git -c user.name="nathan" -c user.email="please.call.me.nathan@gmail.com" commit -m "feat(studio): 最小 Harness 跑通单轮对话（第 1 期完成）

新旧运行时并存，旧的仍是默认。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

## 第 2 期与第 3 期

第 2 期（工具编译层 + 审批挂到操作生命周期）与第 3 期（切换默认运行时 + 数据迁移）的详细任务，**待第 1 期完成后基于 spike 与实测结果补写**。

这不是占位符，是有意的：第 1 期会确定三件现在无法确定的事——`AgentHarness` 的工具契约（`AgentHarnessTool` 与现有 `AgentTool` 的差异）、操作生命周期（`accept`/`drive`/`getResult`）与现有审批流程的对接点、以及事件订阅方式（`watch()` 返回的 `LaneSnapshot` 与现有 SSE 事件的映射）。在这三点确定前写出的第 2 期任务必然要推翻重写。

第 1 期完成、审查通过后，用同一份 spec 补写第 2–3 期计划再继续。

### 第 3 期的特别提示

spec §8 明确：**第 3 期是不可逆切换点**（删除旧 runtime 代码、`messages` 表退役、存量会话迁移）。执行到该期前必须先告知用户，即使其余环节已获授权免确认。
