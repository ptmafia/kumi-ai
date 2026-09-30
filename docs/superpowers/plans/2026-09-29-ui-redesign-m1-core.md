# UI 重构 M1：核心页面（首页、会话页、全部会话）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用新设计重写业务用户的主路径，包括首页（新对话）、会话页（步骤时间线、审批、资产分栏、composer）和全部会话页，并完成后端的两项小改动：开场问题字段、会话自动命名。完成后删除旧会话页和它的兼容组件。

**Architecture:**
- 会话页的数据和逻辑拆成三层：
  - **纯函数层**：工具名映射 `labels.ts`、消息归并为轮次 `model.ts`、运行事件 reducer `runState.ts`、composer 状态 `composer.ts`。全部按 TDD 开发。
  - **hook 层**：`useRunStream`，负责 SSE 连接、重试和副作用。
  - **视图层**：各展示组件，加上 `ConversationPage`。
- 新页面放在 `src/features/**`，自动纳入 design-lint 规则 6 的检查范围。
- 从首页发送消息的流程是：先建会话，再把输入放进 outbox，然后跳转到会话页，由会话页真正发送。这样发送失败时，错误会原地显示在会话页，并提供"重试"。
- 后端改动只改 schema、类型和默认值，另外新增一个模块，`api.ts` 只动几行。

**Tech Stack:** React 19 · Tailwind 4 · radix-ui · react-markdown + remark-gfm · sonner · node:test + tsx；后端 Node 22 + node:sqlite + zod · @earendil-works/pi-ai

**Spec:** `docs/superpowers/specs/2026-09-28-ui-redesign-design.md`，重点是 §6、§7、§15。配套资料：
- 功能基线：`docs/superpowers/specs/2026-09-28-ui-redesign-baseline.md` §1；
- mockup：`docs/superpowers/specs/2026-09-28-ui-redesign-mockups/05-conversation.html`、`04-shell.html`；
- M0 报告：`docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md`，附录 A 的"给 M1 作者的注意事项"必读；
- 技术事实：`.superpowers/sdd/m1-facts.md`，包括消息结构、SSE 事件表、工具命名规则、审批接口、演示模式的行为。

## Global Constraints

- **色值**：只能出现在 `src/styles/tokens.css`。新代码只能用 token 类，这由 design-lint 规则 6 检查：
  - 禁止 Tailwind 自带的调色板、自带字号（如 `text-sm`）、自带阴影、任意值写法（`rounded-[…]`、`text-[Npx]`）；
  - 圆角只能用 `rounded-xs`（4）、`rounded-sm`（8）、`rounded-md`（9）、`rounded-lg`（14）、`rounded-xl`（18）、`rounded-full`；
  - 字号只能用 `text-micro`、`text-caption`、`text-ui`、`text-body`、`text-heading`、`text-title-sm`、`text-title`、`text-display`。
- **命名陷阱**：
  - 强调色的类名是 `accent-ink`，`bg-accent` / `text-accent` 是旧别名，指向米色；
  - 控件边框用 `border-border-strong`，卡片和分隔线用 `border-border-soft` / `border-divider`。
- **强调色只用于五处**：品牌标记、发送按钮（Button 的 `accent` variant）、焦点环、链接、当前导航的细条。
  - 主按钮一律是墨色（Button 默认的 `primary`）；
  - 选中态用 `bg-selected` 加文字加重。
- **状态三重编码**：用 `StatusPill`（图标 + 文字 + 底色）。
- **阴影只给两处**：composer（`shadow-composer`）和浮层（`shadow-pop`）。
- **字体**：衬线只用于内容性大标题（问候语、页面标题、Agent 名称、弹窗和抽屉标题）；等宽用于工具名、耗时、ID、JSON。
- **资产沙箱**（安全边界，不能改）：
  - 资产 HTML 只能通过 `src/components/AssetFrame.tsx` 渲染：`<iframe sandbox="allow-scripts" srcDoc={withCsp(content)}>`，**永远不加 `allow-same-origin`**；
  - "新窗口打开"也必须把资产放在同样沙箱的 iframe 里，外面包一层不含脚本的页面，不能直接打开资产本身的 blob URL；
  - `detectArtifact` 只对**已落库**的消息执行，不对流式输出执行。
- **必须保留的行为**：
  - 输入法组字中按 Enter 不发送（`isComposing`）；
  - 插话（steer）最长 4000 字，发送最长 30000 字；运行中插话，或排队到本次任务之后（followUp）；
  - SSE 的断线重试策略：最多 4 次，间隔 800ms，游标 `after=`；
  - 审批的理由最长 500 字，"以后自动允许"要先调 `POST /agents/:id/auto-approve {tool}`，再调 `POST /actions/:id/decision`；
  - 收到 `artifact_created` 时调 `refresh()`；收到 `memory_saved` 时弹 toast"已保存记忆：{name}"；
  - 删除会话的确认文案保持不变。
- **不新增运行时依赖**。
- **文案保持中文**。不做深色模式，不做移动端适配。
- **提交**：一律 `git add <精确路径>` + `git commit -m "<msg>" -- <精确路径…>`，提交信息末尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- **验证**：每个 Task 完成后执行 `npm run check && npm test && npm run build`，全部通过。M1 开始时的基线是 351 个测试，全部通过，0 跳过。

## Review Focus

1. **输入法组字**：用中文输入法选词时按 Enter，不能把没打完的内容发出去。
   - → Task 6 `composer.test.ts` 的 `shouldSubmitOnKey`
2. **在审批过程中重新打开会话**：刷新页面或切走再回来，审批卡必须还在；允许之后要能继续运行。
   - → Task 5 `runState.test.ts` 回放用例；Task 12 走查"审批中刷新"
3. **流式输出中的半截 HTML**：不能被识别成资产，只有消息落库后才能识别。
   - → Task 4 `model.test.ts`
4. **会话标题的来源**：侧栏改名、后端自动命名之后，会话页标题要跟着变，标题以 bootstrap 里的会话为准。
   - → Task 9 `sessionTitle` 测试 + 走查
5. **从首页发送后第一次运行失败**：用户的输入不能丢，会话页要原地显示错误并提供重试。
   - → Task 5 `sendFailed` 用例；Task 10 outbox 用例

---

## 文件结构

| 文件 | 职责 | 动作 |
|---|---|---|
| `server/store.ts`, `shared/types.ts`, `server/seed.ts` | 给 Agent 配置加 `starters` 字段 | 修改（Task 1） |
| `server/studio/session-title.ts` | 会话自动命名 | 新建（Task 2） |
| `server/api.ts` | `POST /sessions/:id/runs` 里调用自动命名 | 修改几行（Task 2） |
| `src/app/bootstrapLoader.ts` | 在途请求超过 20 秒视为过期 | 修改（Task 3） |
| `src/app/App.tsx` | 旧页面的"运行"按钮改为带上 Agent 跳到首页 | 修改（Task 3） |
| `src/lib/format.ts` | 时间、耗时、token、字节的格式化 | 新建（Task 4） |
| `src/features/conversation/labels.ts` | 工具名 → 类型和显示名（含 MCP 的 SHA-256 反查） | 新建（Task 4） |
| `src/features/conversation/types.ts` | Step / Turn / PendingApproval 等类型 | 新建（Task 4） |
| `src/features/conversation/model.ts` | `buildTurns`、`summarizeSteps`、`argsSummary`、`findArtifacts` | 新建（Task 4） |
| `src/features/conversation/runState.ts` | `LiveState` 和 `liveReducer` | 新建（Task 5） |
| `src/features/conversation/useRunStream.ts` | SSE 读取、重试、发送、插话、停止 | 新建（Task 5） |
| `src/features/conversation/outbox.ts` | 首页 → 会话页之间的待发送输入 | 新建（Task 5） |
| `src/features/conversation/composer.ts`, `Composer.tsx` | composer 的状态和组件 | 新建（Task 6） |
| `src/features/conversation/{Messages,Steps,ApprovalCard,ArtifactCard,Notices}.tsx` | 会话内容的展示组件 | 新建（Task 7） |
| `src/components/AssetFrame.tsx` | 资产沙箱 iframe，以及新窗口打开 | 新建（Task 8） |
| `src/features/conversation/{ArtifactSplit,SaveArtifactDialog}.tsx` | 资产分栏和保存弹窗 | 新建（Task 8） |
| `src/app/agentInfo.ts` | Agent 的模型标签和能力计数 | 新建（Task 9） |
| `src/app/sessionActions.tsx` | 会话行操作的共用 hook（重命名、导出、归档、删除） | 新建（Task 9，从 SessionList 抽出） |
| `src/features/conversation/{ConversationHeader,ConversationPage,useStickToBottom}.tsx|ts` | 会话页 | 新建（Task 9） |
| `src/features/home/{HomePage,greeting,lastAgent}.tsx|ts` | 首页 | 新建（Task 10） |
| `src/features/sessions/{SessionsPage,filter}.tsx|ts` | 全部会话页 | 新建（Task 11） |
| `src/app/RouteView.tsx` | home / chat / sessions 三个路由改用新页面 | 修改（Task 9–11） |
| `src/components/Conversations.tsx`, `src/components/ui/{message,bubble,message-scroller}.tsx` | 旧会话页和兼容组件 | 删除（Task 12） |
| `src/style.css` | 旧会话页相关的规则 | 删除（Task 12） |
| `scripts/ui-walkthrough.mjs`, `scripts/ui-audit-legacy.mjs` | 走查新流程；审计脚本去掉旧会话页相关场景 | 修改（Task 12） |

---

### Task 1：后端——Agent 开场问题字段 `starters`

**Files:**
- Modify: `server/store.ts`（`agentSchema`，约 327–350 行）、`shared/types.ts`（`AgentConfig` 与 `defaultAgent`）、`server/seed.ts`（种子 Agent，约 88–94 行）
- Test: `tests/agent-starters.test.ts`（新建）

**Interfaces:**
- Produces: `AgentConfig.starters: string[]`，每条 1–120 字（首尾空白会去掉），最多 4 条，默认 `[]`。前端读取时写 `agent.data.starters ?? []`。

- [ ] **Step 1：写失败测试 `tests/agent-starters.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-starters-"));
const { agentSchema } = await import("../server/store");
const { defaultAgent } = await import("../shared/types");

const base = { prompt: "你是助手" };

test("starters 默认是空数组，老数据没有这个键也能解析", () => {
  assert.deepEqual(agentSchema.parse(base).starters, []);
});

test("starters 去掉首尾空白", () => {
  assert.deepEqual(agentSchema.parse({ ...base, starters: ["  诊断转化漏斗  "] }).starters, ["诊断转化漏斗"]);
});

test("starters 最多 4 条", () => {
  assert.equal(agentSchema.parse({ ...base, starters: ["1", "2", "3", "4"] }).starters.length, 4);
  assert.throws(() => agentSchema.parse({ ...base, starters: ["1", "2", "3", "4", "5"] }));
});

test("starters 每条 1–120 字，空串或纯空白不合法", () => {
  assert.throws(() => agentSchema.parse({ ...base, starters: [""] }));
  assert.throws(() => agentSchema.parse({ ...base, starters: ["   "] }));
  assert.throws(() => agentSchema.parse({ ...base, starters: ["字".repeat(121)] }));
  assert.equal(agentSchema.parse({ ...base, starters: ["字".repeat(120)] }).starters[0].length, 120);
});

test("defaultAgent 带 starters: []", () => {
  assert.deepEqual(defaultAgent.starters, []);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-starters.test.ts`
Expected：FAIL。原因是 `starters` 为 `undefined`，另外 `defaultAgent.starters` 也是 undefined。

- [ ] **Step 3：实现**

`server/store.ts` 的 `agentSchema`，在 `status` 那一行之前加一行：

```ts
  starters: z.array(z.string().trim().min(1).max(120)).max(4).default([]),
```

`shared/types.ts` 的 `AgentConfig` 类型，在 `status` 字段之前加：

```ts
  /** 首页显示的开场问题（spec §15.1），最多 4 条，每条 ≤120 字。老数据没有这个键，读取时写 `starters ?? []`。 */
  starters: string[];
```

`defaultAgent` 常量里加 `starters: [],`。

`server/seed.ts` 的种子 Agent（"落地页诊断助手"）对象字面量里加：

```ts
    starters: ["诊断本周落地页的转化漏斗", "对比移动端和桌面端的跳出率"],
```

- [ ] **Step 4：运行，确认通过**

Run: `node --import tsx --test tests/agent-starters.test.ts`
Expected：5 个测试全部 PASS。

- [ ] **Step 5：全量验证并提交**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。如果 `npm run check` 报某处构造了 `AgentConfig` 字面量、缺少 `starters`（例如测试 fixture 或 `src/components/AgentEditor.tsx` 里），就在那里补上 `starters: []`，并把这个文件一起列入提交路径。

```bash
git add server/store.ts shared/types.ts server/seed.ts tests/agent-starters.test.ts
git commit -m "feat(agent): Agent 配置增加开场问题 starters 字段

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- server/store.ts shared/types.ts server/seed.ts tests/agent-starters.test.ts
```

---

### Task 2：后端——会话自动命名

**Files:**
- Create: `server/studio/session-title.ts`
- Modify: `server/api.ts`（`POST /sessions/:id/runs`，约 792–806 行）
- Test: `tests/session-title.test.ts`（新建）

**Interfaces:**
- Consumes：
  - `server/store.ts` 的 `db`、`now`、`resource`、`resourceSecret`、`Context`；
  - `server/runtime.ts` 的 `modelFor`、`streamFor`、`streamOptionsFor`；
  - `server/network.ts` 的 `safeFetch`。
- Produces：
  - `sanitizeTitle(raw: string): string | null`
  - `applyTitle(ctx, sessionId, provisional, title): boolean`
  - `maybeGenerateTitle(ctx, sessionId, agentId, input, provisional, deps?): Promise<void>`，其中 `deps` 的类型是 `TitleDeps = { complete(ctx, agent: AgentConfig, input: string): Promise<string> }`。

- [ ] **Step 1：写失败测试 `tests/session-title.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-session-title-"));
const { db, now, addResource } = await import("../server/store");
const { sanitizeTitle, applyTitle, maybeGenerateTitle } = await import("../server/studio/session-title");
const { defaultAgent } = await import("../shared/types");
import type { Context } from "../server/store";

const workspaceId = "ws_session_title";
db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(workspaceId, "Title Fixture", now());
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };

const liveAgent = addResource(ctx, "agent", "真实助手", { ...defaultAgent, providerId: "provider_fake" });
const demoAgent = addResource(ctx, "agent", "演示助手", { ...defaultAgent, providerId: "demo" });

let seq = 0;
function newSession(agentId: string, name: string) {
  const id = `session_title_${++seq}`;
  db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,archived,createdAt,updatedAt) VALUES(?,?,?,?,0,?,?)",
  ).run(id, workspaceId, agentId, name, now(), now());
  return id;
}
const nameOf = (id: string) => (db.prepare("SELECT name FROM sessions WHERE id=?").get(id) as { name: string }).name;

test("sanitizeTitle：去掉前缀、引号、句末标点，只取第一行，截到 16 字", () => {
  assert.equal(sanitizeTitle("标题：落地页转化诊断。"), "落地页转化诊断");
  assert.equal(sanitizeTitle("「Q3 投放复盘」\n第二行"), "Q3 投放复盘");
  assert.equal(sanitizeTitle('"周报"'), "周报");
  assert.equal(sanitizeTitle("一二三四五六七八九十一二三四五六七八"), "一二三四五六七八九十一二三四五六");
  assert.equal(sanitizeTitle("   "), null);
  assert.equal(sanitizeTitle(""), null);
});

test("applyTitle 只在名字仍是临时名时写入", () => {
  const id = newSession(liveAgent.id, "临时名");
  assert.equal(applyTitle(ctx, id, "临时名", "新标题"), true);
  assert.equal(nameOf(id), "新标题");
  assert.equal(applyTitle(ctx, id, "临时名", "再改"), false);
  assert.equal(nameOf(id), "新标题");
});

test("maybeGenerateTitle：真实模型 Agent 生成的标题会写回", async () => {
  const id = newSession(liveAgent.id, "帮我诊断一下这周落地页的转化漏斗");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "帮我诊断一下这周落地页的转化漏斗", "帮我诊断一下这周落地页的转化漏斗", {
    complete: async () => "落地页转化漏斗诊断",
  });
  assert.equal(nameOf(id), "落地页转化漏斗诊断");
});

test("maybeGenerateTitle：用户已经改过名就不覆盖", async () => {
  const id = newSession(liveAgent.id, "用户自己起的名字");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "输入", "输入", { complete: async () => "模型标题" });
  assert.equal(nameOf(id), "用户自己起的名字");
});

test("maybeGenerateTitle：模型失败时保持原名，也不抛错", async () => {
  const id = newSession(liveAgent.id, "原名");
  await maybeGenerateTitle(ctx, id, liveAgent.id, "输入", "原名", {
    complete: async () => {
      throw new Error("429");
    },
  });
  assert.equal(nameOf(id), "原名");
});

test("maybeGenerateTitle：演示模式不调用模型", async () => {
  const id = newSession(demoAgent.id, "原名");
  let called = false;
  await maybeGenerateTitle(ctx, id, demoAgent.id, "输入", "原名", {
    complete: async () => {
      called = true;
      return "不该出现";
    },
  });
  assert.equal(called, false);
  assert.equal(nameOf(id), "原名");
});
```

注意：先打开 `server/store.ts`，确认 `addResource` 的签名和返回值（要能拿到 `.id`）。如果签名和这里的写法不一样，就按实际签名调整测试的构造方式，并在报告里说明。

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/session-title.test.ts`
Expected：FAIL，报错 `Cannot find module '../server/studio/session-title'`。

- [ ] **Step 3：新建 `server/studio/session-title.ts`**

```ts
/**
 * 会话自动命名（spec §15.2）。
 *
 * 第一次运行时，api.ts 仍然先把"新会话"截断成输入的前 32 个字作为临时名；
 * 如果 Agent 用的是真实模型，这里再异步调用它的模型生成一个不超过 16 字的标题。
 * 写回用"比较并交换"：只有会话名仍等于那个临时名时才改——用户在此期间手动改过名就不覆盖。
 * 失败只记日志；演示模式不调用模型。调用方不 await（fire-and-forget）。
 */
import { db, now, resource, resourceSecret, type Context } from "../store";
import { modelFor, streamFor, streamOptionsFor } from "../runtime";
import { safeFetch } from "../network";
import type { AgentConfig } from "../../shared/types";

export const TITLE_MAX = 16;

const SYSTEM_PROMPT =
  "你负责给对话起标题。用不超过 16 个字概括用户这次的任务，只输出标题本身，不要标点、引号或解释。";

/** 清洗模型返回：取第一个非空行，去掉"标题："前缀、首尾引号括号、句末标点，截到 16 字；清洗后为空返回 null。 */
export function sanitizeTitle(raw: string): string | null {
  let t =
    (raw || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  t = t.replace(/^(标题|题目|title)\s*[:：]\s*/i, "");
  t = t.replace(/^["'“”‘’「」『』《》【】\s]+|["'“”‘’「」『』《》【】\s]+$/g, "");
  t = t.replace(/[。．.！!？?；;，,、]+$/u, "").trim();
  if (!t) return null;
  return Array.from(t).slice(0, TITLE_MAX).join("");
}

export type TitleDeps = {
  complete: (ctx: Context, agent: AgentConfig, input: string) => Promise<string>;
};

async function completeWithAgentModel(ctx: Context, agent: AgentConfig, input: string): Promise<string> {
  const provider = resource(ctx, agent.providerId, "provider");
  const apiKey = resourceSecret(ctx, provider.id);
  if (!apiKey) throw new Error("模型连接没有 API Key");
  const model = modelFor(provider, agent.model || "", 32);
  const result = await streamFor(provider)(
    model as any,
    {
      systemPrompt: SYSTEM_PROMPT,
      messages: [{ role: "user", content: input.slice(0, 2000), timestamp: now() }],
    },
    {
      apiKey,
      maxTokens: 32,
      signal: AbortSignal.timeout(15000),
      fetch: safeFetch as typeof fetch,
      ...streamOptionsFor(provider, {}),
      maxRetries: 0,
    },
  ).result();
  if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "模型调用失败");
  return result.content
    .filter((c: { type: string }) => c.type === "text")
    .map((c: { type: string; text?: string }) => c.text ?? "")
    .join("");
}

/** 比较并交换：只有名字仍是 provisional 时才改成 title。返回是否写入。不改 updatedAt，避免会话列表重新排序。 */
export function applyTitle(ctx: Context, sessionId: string, provisional: string, title: string): boolean {
  const r = db
    .prepare("UPDATE sessions SET name=? WHERE id=? AND workspaceId=? AND name=?")
    .run(title, sessionId, ctx.workspaceId, provisional);
  return Number(r.changes) > 0;
}

export async function maybeGenerateTitle(
  ctx: Context,
  sessionId: string,
  agentId: string,
  input: string,
  provisional: string,
  deps: TitleDeps = { complete: completeWithAgentModel },
): Promise<void> {
  try {
    const agent = resource(ctx, agentId, "agent").data as AgentConfig;
    if (!agent.providerId || agent.providerId === "demo") return;
    const title = sanitizeTitle(await deps.complete(ctx, agent, input));
    if (title && title !== provisional) applyTitle(ctx, sessionId, provisional, title);
  } catch (e) {
    console.warn("[session-title] 自动命名失败：", (e as Error).message);
  }
}
```

说明：
- 如果 `resourceSecret` 的签名不是 `(ctx, rid)`，或者 `streamFor(...)(...).result()` 返回的结构与这里的写法不同，就参照 `server/runtime.ts` 里 `testProvider` 的现有写法调整，并在报告里说明。
- `r.changes` 在 node:sqlite 中可能是 `number | bigint`，所以统一用 `Number()` 转换。

- [ ] **Step 4：在 `server/api.ts` 里接入**

把 `POST /sessions/:id/runs` 分支中这段代码：

```ts
        if (s.name === "新会话")
          db.prepare(
            "UPDATE sessions SET name=? WHERE id=? AND workspaceId=?",
          ).run(b.input.slice(0, 32), s.id, ctx.workspaceId);
        return send(
          res,
          { runId: await dispatchRun(ctx, s.agentId, s.id, b.input) },
          201,
        );
```

替换为：

```ts
        let provisional: string | null = null;
        if (s.name === "新会话") {
          provisional = b.input.slice(0, 32);
          db.prepare(
            "UPDATE sessions SET name=? WHERE id=? AND workspaceId=?",
          ).run(provisional, s.id, ctx.workspaceId);
        }
        const runId = await dispatchRun(ctx, s.agentId, s.id, b.input);
        // spec §15.2：运行已成功发起后，异步生成标题；不 await，失败只记日志
        if (provisional) void maybeGenerateTitle(ctx, s.id, s.agentId, b.input, provisional);
        return send(res, { runId }, 201);
```

然后在文件顶部的 import 区加上 `import { maybeGenerateTitle } from "./studio/session-title";`，写法跟随该文件现有的 import 风格。如果该文件用 `await import` 延迟加载某些模块，就照同样的方式处理。

- [ ] **Step 5：运行测试，确认通过**

Run: `node --import tsx --test tests/session-title.test.ts`
Expected：6 个测试全部 PASS。

- [ ] **Step 6：全量验证并提交**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。`tests/integration.test.ts` 等端到端测试走的是演示 Agent，应该不受影响。

```bash
git add server/studio/session-title.ts server/api.ts tests/session-title.test.ts
git commit -m "feat(sessions): 真实模型会话在首次运行后自动生成标题

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- server/studio/session-title.ts server/api.ts tests/session-title.test.ts
```

---

### Task 3：外壳修补——在途请求过期，"运行"按钮改为带着 Agent 跳到首页

**Files:**
- Modify: `src/app/bootstrapLoader.ts`, `src/app/App.tsx`
- Test: 在 `tests/bootstrap-loader.test.ts` 中追加用例

**Interfaces:**
- `BootstrapLoaderDeps` 新增一个可选的 `now?: () => number`，默认用 `Date.now`。
- 语义：后台刷新遇到"在途请求已超过 `STALE_MS = 20000` 毫秒还没结束"时，**不再跳过**，而是发起一次新请求，并让旧请求失效。
- `App.tsx` 的 `start(agentId)` 改为 `go({ name: "home", agentId })`，不再创建会话。

- [ ] **Step 1：在 `tests/bootstrap-loader.test.ts` 末尾追加失败测试**

先读这个文件现有的写法：看它是怎么构造 fake 的 `fetchBootstrap`（手动 resolve 的 deferred）和 `onState` 记录的，然后照同样的方式写下面两个用例：

1. `"后台刷新：在途请求未超过 20 秒时跳过"`
   - 用可控的 `now`，初始为 0；
   - 调一次前台 `refresh()`，让它的 fetch 挂起不 resolve；
   - 把 `now` 调到 19999，调 `refresh({ background: true })`；
   - 断言 `fetchBootstrap` 只被调用了 1 次。
2. `"后台刷新：在途请求超过 20 秒视为过期，发新请求并让旧请求失效"`
   - 同样先挂起一个前台 `refresh()`；
   - `now` 调到 20001，调 `refresh({ background: true })`；
   - 断言 `fetchBootstrap` 被调用了 2 次；
   - 先 resolve 第二次请求（数据 B），再 resolve 第一次（数据 A）；
   - 断言最终 state 的 data 是 B，并且那个前台 `refresh()` 的 Promise 已经 resolve。它会等到最新那次请求应用之后才 resolve，这一点沿用现有的语义 1。

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/bootstrap-loader.test.ts`
Expected：第 2 个新用例 FAIL，因为现在的实现只要有请求在途就一律跳过。

- [ ] **Step 3：修改 `src/app/bootstrapLoader.ts`**

1. 在 `BootstrapLoaderDeps` 里加 `now?: () => number;`。
2. 在文件里导出 `export const STALE_MS = 20000;`。
3. 在 `createBootstrapLoader` 里：
   - `const clock = deps.now ?? Date.now;`
   - `let inFlightSince = 0;`
   - 在 `begin()` 里设 `inFlightSince = clock();`
4. 后台分支改为：`if (inFlight && clock() - inFlightSince < STALE_MS) return Promise.resolve();`
   这样超过 20 秒没结束的请求，会被新请求取代：`begin()` 会让旧请求失效，而等待中的前台调用会随最新那次请求一起完成，和现有语义一致。
5. 在文件头的语义注释第 2 条末尾补一句："在途请求超过 20 秒（STALE_MS）还没结束，视为卡住，后台刷新会发新请求取代它（例如系统休眠唤醒后 fetch 挂住）。"

- [ ] **Step 4：修改 `src/app/App.tsx` 的 `start`**

把 `start` 整个替换为：

```tsx
  /**
   * 旧页面（Agent 列表、编辑器）的"运行"按钮：带着这个 Agent 回到首页，由首页的 composer 发起会话（spec §8：
   * "开始对话"不预先创建会话）。这样也不会再出现"会话已建好、但刷新失败被报成启动失败"的误报。
   */
  const start = (agentId: string) => go({ name: "home", agentId });
```

删掉因此不再使用的 import（`post`，以及 `toast`，如果这里已经不再使用）。`RouteView` 收到的 `start` prop 类型是 `(agentId: string) => void`，保持不变。

- [ ] **Step 5：运行，确认通过，然后全量验证**

Run: `node --import tsx --test tests/bootstrap-loader.test.ts && npm run check && npm test && npm run build`
Expected：全部通过。

- [ ] **Step 6：提交**

```bash
git add src/app/bootstrapLoader.ts src/app/App.tsx tests/bootstrap-loader.test.ts
git commit -m "fix(app): 卡住超过 20 秒的 bootstrap 请求会被后台刷新取代；运行按钮改为带着 Agent 回首页

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- src/app/bootstrapLoader.ts src/app/App.tsx tests/bootstrap-loader.test.ts
```

---

### Task 4：会话数据模型（格式化、工具名映射、轮次归并）

**Files:**
- Create: `src/lib/format.ts`, `src/features/conversation/types.ts`, `src/features/conversation/labels.ts`, `src/features/conversation/model.ts`
- Test: `tests/format.test.ts`, `tests/conversation-model.test.ts`

**Interfaces:**
- Consumes：
  - `shared/types.ts` 的 `ChatMessage`、`Resource`；
  - `src/lib/artifact.ts` 的 `detectArtifact`。
- Produces（后续任务都依赖这些名字）：
  - **`format.ts`**：
    - `formatTime(ms): string`：zh-CN 的"月/日 时:分"；
    - `formatDuration(ms): string`：小于 10 秒显示成 `0.8s` 这种一位小数；小于 60 秒显示成 `12s`；否则显示成 `2m05s`；
    - `formatTokens(n): string`：小于 1000 原样显示，否则显示成 `3.4k`；
    - `formatKB(bytes): string`：`${Math.max(1, Math.ceil(bytes / 1024))} KB`。
  - **`types.ts`**：`StepKind`、`StepStatus`、`Step`、`PendingApproval`、`TurnItem`、`Turn`、`LiveTool`、`LiveNotice`（定义见 Step 3）。
  - **`labels.ts`**：
    - 类型 `ToolInfo = { kind: StepKind; kindLabel: string; name: string }`，`Labeler = (toolName: string, args: Record<string, unknown>) => ToolInfo`；
    - `createLabeler(resources: Resource[], mcpNames?: Map<string, string>): Labeler`；
    - `buildMcpNameMap(resources, digest?): Promise<Map<string, string>>`；
    - `sha256Hex(s): Promise<string>`；
    - `splitForwardedName(name): { agent: string; name: string } | null`。
  - **`model.ts`**：
    - `argsSummary(toolName, args): string`；
    - `summarizeSteps(steps): { count: number; names: string; durationMs: number | null; failed: number }`；
    - `buildTurns(input: BuildInput): Turn[]`，其中 `BuildInput = { messages: ChatMessage[]; running: boolean; partial: string; tools: Record<string, LiveTool>; approvals: PendingApproval[]; notices: LiveNotice[]; error: string | null; errorKind?: ErrorKind | null; label: Labeler }`；
    - `stepArtifactIds(turns): Set<string>`。

- [ ] **Step 1：写失败测试 `tests/format.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { formatDuration, formatTokens, formatKB } from "../src/lib/format.ts";

test("formatDuration：10 秒内保留一位小数，60 秒内取整秒，更长的显示分秒", () => {
  assert.equal(formatDuration(800), "0.8s");
  assert.equal(formatDuration(1049), "1.0s");
  assert.equal(formatDuration(12400), "12s");
  assert.equal(formatDuration(125000), "2m05s");
});

test("formatTokens：千以上用 k", () => {
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(3400), "3.4k");
});

test("formatKB：至少 1 KB，向上取整", () => {
  assert.equal(formatKB(10), "1 KB");
  assert.equal(formatKB(12 * 1024 + 1), "13 KB");
});
```

- [ ] **Step 2：写失败测试 `tests/conversation-model.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createLabeler,
  buildMcpNameMap,
  splitForwardedName,
} from "../src/features/conversation/labels.ts";
import { argsSummary, buildTurns, summarizeSteps, stepArtifactIds } from "../src/features/conversation/model.ts";
import type { ChatMessage } from "../shared/types";

const resources: any[] = [
  { id: "tool_aaaaaaaaaaaa_xyz123456789", kind: "tool", name: "示例营销指标", data: {} },
  { id: "mcp_resource_12345678", kind: "mcp", name: "ads", data: { tools: [{ name: "update_bid" }] } },
];
const mcpKey = "mcp_" + "12345678" + "_" + createHash("sha256").update("update_bid").digest("hex").slice(0, 8);

let seq = 0;
const msg = (role: string, data: any, content = ""): ChatMessage => ({
  id: `m${++seq}`,
  role,
  content,
  data: { role, ...data },
  runId: "",
  createdAt: data.timestamp ?? 0,
});
const user = (text: string, ts: number) => msg("user", { content: [{ type: "text", text }], timestamp: ts }, text);
const call = (id: string, name: string, args: any, ts: number) =>
  msg("assistant", { content: [{ type: "toolCall", id, name, arguments: args }], stopReason: "toolUse", usage: { totalTokens: 0 }, timestamp: ts });
const result = (id: string, name: string, text: string, ts: number, isError = false) =>
  msg("toolResult", { toolCallId: id, toolName: name, content: [{ type: "text", text }], isError, timestamp: ts });
const reply = (text: string, ts: number, tokens = 0) =>
  msg("assistant", { content: [{ type: "text", text }], stopReason: "stop", usage: { totalTokens: tokens }, timestamp: ts }, text);

const label = createLabeler(resources as any, new Map([[mcpKey, "ads / update_bid"]]));
const empty = { running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label };

test("labels：内置工具、业务工具、MCP、未知名", () => {
  assert.deepEqual(label("load_skill", { name: "landing-page-diagnosis" }), { kind: "skill", kindLabel: "技能", name: "landing-page-diagnosis" });
  assert.deepEqual(label("tool_" + "xyz123456789", {}), { kind: "tool", kindLabel: "工具", name: "示例营销指标" });
  assert.deepEqual(label(mcpKey, {}), { kind: "mcp", kindLabel: "MCP", name: "ads / update_bid" });
  assert.deepEqual(label("call_agent", { name: "投放执行员", input: "x" }), { kind: "subagent", kindLabel: "子 Agent", name: "投放执行员" });
  assert.deepEqual(label("create_artifact", { title: "报告" }), { kind: "artifact", kindLabel: "资产", name: "报告" });
  assert.deepEqual(label("weird_tool", {}), { kind: "tool", kindLabel: "工具", name: "weird_tool" });
});

test("buildMcpNameMap 用 SHA-256 前 8 位按后端的规则还原 MCP 工具名", async () => {
  const map = await buildMcpNameMap(resources as any);
  assert.equal(map.get(mcpKey), "ads / update_bid");
});

test("splitForwardedName 拆出子 Agent 前缀", () => {
  assert.deepEqual(splitForwardedName("投放执行员 · ads / update_bid"), { agent: "投放执行员", name: "ads / update_bid" });
  assert.equal(splitForwardedName("示例营销指标"), null);
});

test("argsSummary：取前两个参数，跳过 content、draftId、more 这类大字段", () => {
  assert.equal(argsSummary("tool_x", { range: "7d", breakdown: "device", extra: 1 }), "range: 7d, breakdown: device");
  assert.equal(argsSummary("create_artifact", { title: "报告", content: "<html>…", more: true }), "title: 报告");
  assert.equal(argsSummary("call_agent", { name: "A", input: "将移动端出价下调 10%" }), "“将移动端出价下调 10%”");
});

test("buildTurns：一轮 = 一条用户消息 + 之后的回复；工具调用与结果配对成步骤并算耗时", () => {
  const messages = [
    user("诊断一下", 1000),
    call("c1", "load_skill", { name: "landing-page-diagnosis" }, 1100),
    result("c1", "load_skill", "{}", 1300),
    call("c2", "tool_xyz123456789", { period: "7d" }, 1400),
    result("c2", "tool_xyz123456789", '{"cvr":0.02}', 2200),
    reply("访问增加了 20%", 2300, 120),
  ];
  const turns = buildTurns({ ...empty, messages });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user?.text, "诊断一下");
  const [steps, text] = turns[0].items;
  assert.equal(steps.type, "steps");
  if (steps.type !== "steps") return;
  assert.deepEqual(steps.steps.map((s) => [s.kind, s.name, s.status, s.durationMs]), [
    ["skill", "landing-page-diagnosis", "done", 200],
    ["tool", "示例营销指标", "done", 800],
  ]);
  assert.equal(steps.steps[1].result, '{"cvr":0.02}');
  assert.deepEqual(text, { type: "text", id: text.id, markdown: "访问增加了 20%", streaming: false, tokens: 120, createdAt: 2300 });
});

test("buildTurns：失败的工具标为 error；运行已结束但没有结果的标为 stopped", () => {
  const messages = [user("a", 1), call("c1", "tool_xyz123456789", {}, 2), result("c1", "tool_xyz123456789", "boom", 3, true), call("c2", "load_skill", { name: "s" }, 4)];
  const turns = buildTurns({ ...empty, messages });
  const steps = turns[0].items.filter((i) => i.type === "steps").flatMap((i: any) => i.steps);
  assert.deepEqual(steps.map((s: any) => s.status), ["error", "stopped"]);
});

test("buildTurns：运行中，没有结果的步骤是 running；与待审批项参数一致的步骤是 awaiting，审批卡插在步骤后面", () => {
  const messages = [user("调出价", 1), call("c1", "mcp_12345678_x", {}, 2), call("c2", "tool_xyz123456789", { bid: -10 }, 3)];
  const approvals = [{ actionId: "a1", name: "示例营销指标", tool: "tool_xyz123456789", agentId: "ag", args: { bid: -10 } }];
  const turns = buildTurns({ ...empty, messages, running: true, approvals });
  const items = turns[0].items;
  const steps = items.filter((i) => i.type === "steps").flatMap((i: any) => i.steps);
  assert.deepEqual(steps.map((s: any) => s.status), ["running", "awaiting"]);
  assert.equal(items[items.length - 1].type, "approvals");
  assert.equal(turns[0].running, true);
});

test("buildTurns：子 Agent 转发来的工具事件缩进挂在对应的 call_agent 步骤下", () => {
  const messages = [user("委派", 1), call("c1", "call_agent", { name: "投放执行员", input: "下调出价" }, 2)];
  const tools = {
    c1: { callId: "c1", name: "调用子 Agent", args: {}, status: "running", startedAt: 2 },
    k1: { callId: "k1", name: "投放执行员 · ads / get_campaigns", args: {}, status: "done", startedAt: 3, finishedAt: 5 },
  } as any;
  const turns = buildTurns({ ...empty, messages, running: true, tools });
  const step = (turns[0].items[0] as any).steps[0];
  assert.equal(step.kind, "subagent");
  assert.deepEqual(step.children.map((c: any) => [c.name, c.status, c.kind]), [["ads / get_campaigns", "done", "mcp"]]);
});

test("buildTurns：流式文本放在最后一轮末尾，标 streaming，不做资产识别", () => {
  const partial = "```html\n<!doctype html><html><body>半截";
  const turns = buildTurns({ ...empty, messages: [user("做个页面", 1)], running: true, partial });
  const last = turns[0].items.at(-1) as any;
  assert.equal(last.type, "text");
  assert.equal(last.streaming, true);
});

test("buildTurns：运行错误追加在最后一轮；notice 追加在最后一轮", () => {
  const notices = [{ id: "n1", tone: "info" as const, text: "较早的对话已压缩为摘要" }];
  const turns = buildTurns({ ...empty, messages: [user("a", 1)], notices, error: "模型服务返回 429" });
  assert.deepEqual(turns[0].items.map((i) => i.type), ["notice", "error"]);
});

test("buildTurns：没有消息但有错误时，单独生成一轮来显示错误", () => {
  const turns = buildTurns({ ...empty, messages: [], error: "发送失败" });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user, null);
  assert.equal(turns[0].items[0].type, "error");
});

test("buildTurns：create_artifact 成功后，从结果 JSON 里解析出资源 id", () => {
  const messages = [user("存成资产", 1), call("c1", "create_artifact", { title: "报告", content: "<html>" }, 2), result("c1", "create_artifact", '{\n  "created": true,\n  "id": "artifact_9",\n  "name": "报告"\n}', 3)];
  const turns = buildTurns({ ...empty, messages });
  assert.equal((turns[0].items[0] as any).steps[0].artifactId, "artifact_9");
  assert.deepEqual([...stepArtifactIds(turns)], ["artifact_9"]);
});

test("summarizeSteps：数量、前两项名称、总耗时、失败数", () => {
  const s = (name: string, durationMs: number | undefined, status = "done") => ({ kindLabel: "工具", name, durationMs, status }) as any;
  assert.deepEqual(summarizeSteps([s("A", 200), s("B", 800), s("C", 100, "error")]), { count: 3, names: "工具 A、工具 B", durationMs: 1100, failed: 1 });
  assert.equal(summarizeSteps([s("A", undefined)]).durationMs, null);
});
```

- [ ] **Step 3：运行两个测试文件，确认失败**

Run: `node --import tsx --test tests/format.test.ts tests/conversation-model.test.ts`
Expected：FAIL，报错 Cannot find module。

- [ ] **Step 4：实现 `src/lib/format.ts`**

```ts
export const formatTime = (ms: number) =>
  new Date(ms).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function formatDuration(ms: number): string {
  if (ms < 10000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m${String(s).padStart(2, "0")}s`;
}

export const formatTokens = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

export const formatKB = (bytes: number) => `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
```

- [ ] **Step 5：实现 `src/features/conversation/types.ts`**

```ts
export type StepKind = "skill" | "tool" | "mcp" | "subagent" | "memory" | "artifact" | "script";
/** running 进行中 · done 完成 · error 失败 · awaiting 等待人工确认 · stopped 运行已结束但这一步没有结果（被停止或中断） */
export type StepStatus = "running" | "done" | "error" | "awaiting" | "stopped";

export type Step = {
  id: string;
  kind: StepKind;
  kindLabel: string;
  name: string;
  toolName: string;
  args: Record<string, unknown>;
  argsSummary: string;
  result?: string;
  status: StepStatus;
  durationMs?: number;
  /** 子 Agent 内部的步骤（来自转发事件，只在运行中可见） */
  children: Step[];
  /** create_artifact 成功时，结果 JSON 里的资源 id */
  artifactId?: string;
};

export type PendingApproval = {
  actionId: string;
  /** 标签；子 Agent 转发来的审批形如「投放执行员 · ads / update_bid」 */
  name: string;
  /** 原始工具名；"以后自动允许"写入的就是它 */
  tool?: string;
  agentId: string;
  args: unknown;
  /** "retry_after_interrupt"：上次执行到一半服务中断、结果未知的重试确认（并行分支 feat/orm-multi-database 引入） */
  reason?: string;
  interruptedAt?: number;
};

export type LiveTool = {
  callId: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  result?: unknown;
  startedAt: number;
  finishedAt?: number;
};

export type LiveNotice = { id: string; tone: "info" | "warn"; text: string };

export type TurnItem =
  | { type: "steps"; id: string; steps: Step[] }
  | { type: "text"; id: string; markdown: string; streaming: boolean; tokens?: number; createdAt: number }
  | { type: "approvals"; id: string; approvals: PendingApproval[] }
  | { type: "notice"; id: string; tone: "info" | "warn"; text: string }
  /** kind：send 发送失败 · run 运行失败（可用同一段输入重试）· stream 事件连接中断（应"重新连接"，不能重发输入） */
  | { type: "error"; id: string; message: string; kind?: ErrorKind };

export type ErrorKind = "send" | "run" | "stream";

export type Turn = {
  id: string;
  /** null：这一轮不是以用户消息开头（例如历史数据以回复开头，或第一次发送就失败了） */
  user: { id: string; text: string; createdAt: number } | null;
  items: TurnItem[];
  running: boolean;
};
```

- [ ] **Step 6：实现 `src/features/conversation/labels.ts`**

```ts
/**
 * 工具名 → 步骤类型与显示名。
 * 历史消息里的 toolCall.name / toolResult.toolName 是后端的内部名（.superpowers/sdd/m1-facts.md §3），
 * 标签表只在运行期间存在于服务端内存，所以这里按后端相同的命名规则在前端重建：
 * - 固定内置工具：静态表；
 * - 业务工具 "tool_" + 资源 id 末 12 位；
 * - MCP 工具 "mcp_" + MCP 资源 id 末 8 位 + "_" + sha256(远端工具名) 前 8 位 hex。
 *   浏览器端用 Web Crypto 异步计算；非安全上下文里没有 crypto.subtle，就退回显示内部名。
 */
import type { Resource } from "../../../shared/types";
import type { StepKind } from "./types";

export type ToolInfo = { kind: StepKind; kindLabel: string; name: string };
export type Labeler = (toolName: string, args: Record<string, unknown>) => ToolInfo;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");

const BUILTIN: Record<string, (a: Record<string, unknown>) => ToolInfo> = {
  load_skill: (a) => ({ kind: "skill", kindLabel: "技能", name: str(a.name) || "加载技能" }),
  read_skill_file: (a) => ({ kind: "skill", kindLabel: "技能文件", name: [str(a.name), str(a.path)].filter(Boolean).join(" / ") || "读取技能文件" }),
  search_memory: () => ({ kind: "memory", kindLabel: "记忆", name: "检索记忆" }),
  remember: (a) => ({ kind: "memory", kindLabel: "记忆", name: str(a.name) ? `保存「${str(a.name)}」` : "保存记忆" }),
  update_memory: (a) => ({ kind: "memory", kindLabel: "记忆", name: str(a.name) ? `更新「${str(a.name)}」` : "更新记忆" }),
  forget_memory: () => ({ kind: "memory", kindLabel: "记忆", name: "停用记忆" }),
  create_artifact: (a) => ({ kind: "artifact", kindLabel: "资产", name: str(a.title) || "创建资产" }),
  call_agent: (a) => ({ kind: "subagent", kindLabel: "子 Agent", name: str(a.name) || "子 Agent" }),
  run_skill_script: (a) => ({ kind: "script", kindLabel: "脚本", name: [str(a.name), str(a.path)].filter(Boolean).join(" / ") || "执行技能脚本" }),
};

export function createLabeler(resources: Resource[], mcpNames: Map<string, string> = new Map()): Labeler {
  const tools = new Map(
    resources.filter((r) => r.kind === "tool").map((r) => ["tool_" + r.id.slice(-12), r.name] as const),
  );
  return (toolName, args) => {
    const builtin = BUILTIN[toolName];
    if (builtin) return builtin(args ?? {});
    if (toolName.startsWith("mcp_")) return { kind: "mcp", kindLabel: "MCP", name: mcpNames.get(toolName) ?? toolName };
    return { kind: "tool", kindLabel: "工具", name: tools.get(toolName) ?? toolName };
  };
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function buildMcpNameMap(
  resources: Resource[],
  digest: (s: string) => Promise<string> = sha256Hex,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    for (const r of resources) {
      if (r.kind !== "mcp") continue;
      for (const t of ((r.data as { tools?: { name: string }[] })?.tools ?? [])) {
        map.set("mcp_" + r.id.slice(-8) + "_" + (await digest(t.name)).slice(0, 8), `${r.name} / ${t.name}`);
      }
    }
  } catch {
    // 非安全上下文没有 crypto.subtle：退回显示内部名
  }
  return map;
}

/** 子 Agent 转发到顶层运行的事件，name 形如「子 Agent 名 · 标签」（m1-facts §2）。 */
export function splitForwardedName(name: string): { agent: string; name: string } | null {
  const i = name.indexOf(" · ");
  return i > 0 ? { agent: name.slice(0, i), name: name.slice(i + 3) } : null;
}
```

- [ ] **Step 7：实现 `src/features/conversation/model.ts`**

```ts
/**
 * 把消息列表与实时运行状态归并成"轮"（spec §7.3）。纯函数，便于测试。
 * 一轮 = 一条用户消息 + 它之后、下一条用户消息之前的所有回复与工具结果。
 * 连续的工具调用合成一个 steps 项；文本回复是 text 项；待审批、提示、错误都挂在最后一轮。
 */
import type { ChatMessage } from "../../../shared/types";
import type { Labeler } from "./labels";
import { splitForwardedName } from "./labels";
import type { ErrorKind, LiveNotice, LiveTool, PendingApproval, Step, Turn, TurnItem } from "./types";

export type BuildInput = {
  messages: ChatMessage[];
  running: boolean;
  partial: string;
  tools: Record<string, LiveTool>;
  approvals: PendingApproval[];
  notices: LiveNotice[];
  error: string | null;
  errorKind?: ErrorKind | null;
  label: Labeler;
};

const SKIP_ARG_KEYS = new Set(["content", "draftId", "more"]);

function short(v: unknown, max = 40): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function argsSummary(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "call_agent" && typeof args?.input === "string") return `“${short(args.input)}”`;
  return Object.entries(args ?? {})
    .filter(([k]) => !SKIP_ARG_KEYS.has(k))
    .slice(0, 2)
    .map(([k, v]) => `${k}: ${short(v)}`)
    .join(", ");
}

function blocks(m: ChatMessage): any[] {
  const c = m.data?.content;
  return Array.isArray(c) ? c : typeof c === "string" ? [{ type: "text", text: c }] : [];
}

function textOf(m: ChatMessage): string {
  return blocks(m)
    .filter((b) => b.type === "text")
    .map((b) => b.text as string)
    .join("\n\n")
    .trim();
}

function parseArtifactId(resultText: string): string | undefined {
  try {
    const v = JSON.parse(resultText);
    return v && v.created === true && typeof v.id === "string" ? v.id : undefined;
  } catch {
    return undefined;
  }
}

function sameArgs(a: unknown, b: unknown) {
  try {
    return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
  } catch {
    return false;
  }
}

function makeStep(id: string, toolName: string, args: Record<string, unknown>, label: Labeler): Step {
  const info = label(toolName, args);
  return { id, ...info, toolName, args, argsSummary: argsSummary(toolName, args), status: "running", children: [] };
}

export function buildTurns(input: BuildInput): Turn[] {
  const { messages, running, partial, tools, approvals, notices, error, errorKind, label } = input;
  const turns: Turn[] = [];
  const stepById = new Map<string, { step: Step; startedAt: number }>();
  let n = 0;
  const nextId = (p: string) => `${p}-${++n}`;
  const current = (): Turn => {
    if (!turns.length) turns.push({ id: nextId("turn"), user: null, items: [], running: false });
    return turns[turns.length - 1];
  };
  const pushStep = (t: Turn, step: Step) => {
    const last = t.items[t.items.length - 1];
    if (last?.type === "steps") last.steps.push(step);
    else t.items.push({ type: "steps", id: nextId("steps"), steps: [step] });
  };

  for (const m of messages) {
    if (m.role === "user") {
      turns.push({ id: m.id, user: { id: m.id, text: m.content || textOf(m), createdAt: m.createdAt }, items: [], running: false });
      continue;
    }
    const t = current();
    if (m.role === "assistant") {
      const ts = (m.data?.timestamp as number) ?? m.createdAt;
      let text = "";
      for (const b of blocks(m)) {
        if (b.type === "text") text += (text ? "\n\n" : "") + b.text;
        else if (b.type === "toolCall") {
          if (text.trim()) {
            t.items.push({ type: "text", id: `${m.id}-t${t.items.length}`, markdown: text.trim(), streaming: false, createdAt: ts });
            text = "";
          }
          const step = makeStep(b.id, b.name, b.arguments ?? {}, label);
          stepById.set(b.id, { step, startedAt: ts });
          pushStep(t, step);
        }
      }
      if (text.trim()) {
        const tokens = m.data?.usage?.totalTokens;
        t.items.push({ type: "text", id: m.id, markdown: text.trim(), streaming: false, ...(tokens ? { tokens } : {}), createdAt: ts });
      }
      if (m.data?.stopReason === "error" && m.data?.errorMessage)
        t.items.push({ type: "error", id: `${m.id}-err`, message: String(m.data.errorMessage) });
    } else if (m.role === "toolResult") {
      const hit = stepById.get(m.data?.toolCallId);
      if (!hit) continue;
      const resultText = textOf(m);
      hit.step.result = resultText;
      hit.step.status = m.data?.isError ? "error" : "done";
      const ts = (m.data?.timestamp as number) ?? m.createdAt;
      hit.step.durationMs = Math.max(0, ts - hit.startedAt);
      if (hit.step.toolName === "create_artifact" && !m.data?.isError) hit.step.artifactId = parseArtifactId(resultText);
    }
  }

  // 实时状态合并（只影响最后一轮）
  const lastTurn = turns[turns.length - 1];
  for (const tool of Object.values(tools)) {
    const hit = stepById.get(tool.callId);
    if (hit) {
      if (hit.step.result === undefined && tool.status !== "running") {
        hit.step.status = tool.status;
        hit.step.result = typeof tool.result === "string" ? tool.result : JSON.stringify(tool.result ?? "");
        if (tool.finishedAt) hit.step.durationMs = tool.finishedAt - tool.startedAt;
      }
      continue;
    }
    const fwd = splitForwardedName(tool.name);
    if (!fwd || !lastTurn) continue;
    const parent = lastTurn.items
      .flatMap((i) => (i.type === "steps" ? i.steps : []))
      .filter((s) => s.kind === "subagent" && s.name === fwd.agent)
      .at(-1);
    if (!parent) continue;
    const args = (tool.args ?? {}) as Record<string, unknown>;
    parent.children.push({
      id: tool.callId,
      kind: fwd.name.includes(" / ") ? "mcp" : "tool",
      kindLabel: fwd.name.includes(" / ") ? "MCP" : "工具",
      name: fwd.name,
      toolName: fwd.name,
      args,
      argsSummary: argsSummary("", args),
      status: tool.status,
      durationMs: tool.finishedAt ? tool.finishedAt - tool.startedAt : undefined,
      result: tool.result === undefined ? undefined : typeof tool.result === "string" ? tool.result : JSON.stringify(tool.result),
      children: [],
    });
  }

  // 没有结果的步骤：运行中、且在最后一轮里 → running（与待审批项匹配的 → awaiting）；否则 → stopped
  for (const t of turns) {
    const live = running && t === lastTurn;
    for (const item of t.items) {
      if (item.type !== "steps") continue;
      for (const s of item.steps) {
        if (s.result !== undefined || s.status === "done" || s.status === "error") continue;
        if (!live) s.status = "stopped";
        else if (approvals.some((a) => a.tool === s.toolName && sameArgs(a.args, s.args))) s.status = "awaiting";
        else s.status = "running";
      }
    }
  }

  if (approvals.length || partial || notices.length || error) {
    const t = current();
    if (approvals.length) {
      const lastSteps = t.items.map((i) => i.type).lastIndexOf("steps");
      const item: TurnItem = { type: "approvals", id: nextId("approvals"), approvals };
      if (lastSteps >= 0) t.items.splice(lastSteps + 1, 0, item);
      else t.items.push(item);
    }
    for (const nt of notices) t.items.push({ type: "notice", id: nt.id, tone: nt.tone, text: nt.text });
    if (partial) t.items.push({ type: "text", id: "partial", markdown: partial, streaming: true, createdAt: Date.now() });
    if (error) t.items.push({ type: "error", id: nextId("error"), message: error, ...(errorKind ? { kind: errorKind } : {}) });
  }
  if (running) current().running = true;
  return turns;
}

export function summarizeSteps(steps: Step[]) {
  const durations = steps.map((s) => s.durationMs).filter((d): d is number => typeof d === "number");
  return {
    count: steps.length,
    names: steps
      .slice(0, 2)
      .map((s) => `${s.kindLabel} ${s.name}`)
      .join("、"),
    durationMs: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
    failed: steps.filter((s) => s.status === "error").length,
  };
}

export function stepArtifactIds(turns: Turn[]): Set<string> {
  const ids = new Set<string>();
  for (const t of turns)
    for (const i of t.items)
      if (i.type === "steps") for (const s of i.steps) if (s.artifactId) ids.add(s.artifactId);
  return ids;
}
```

注：
- `argsSummary` 的测试里，`call_agent` 期望的输出用的是中文全角引号 `“…”`，实现里也要用同样的字符。
- `argsSummary("", args)` 给子步骤用，它会跳过 `call_agent` 的特殊处理，这是有意的。

- [ ] **Step 8：运行两个测试文件，确认通过**

Run: `node --import tsx --test tests/format.test.ts tests/conversation-model.test.ts`
Expected：全部 PASS。

如果有用例失败，**先判断是测试写错了还是实现写错了**，不要改测试去迁就实现。若确实是测试的期望值有笔误，修正后在报告里写明改了哪一处、为什么。

- [ ] **Step 9：全量验证并提交**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。design-lint 规则 6 会扫描 `src/features/**`，这几个纯逻辑文件里没有 className，应该不会命中。

```bash
FILES="src/lib/format.ts src/features/conversation/types.ts src/features/conversation/labels.ts src/features/conversation/model.ts tests/format.test.ts tests/conversation-model.test.ts"
git add $FILES
git commit -m "feat(conversation): 会话数据模型——工具名映射、轮次与步骤归并、格式化

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 5：运行事件——reducer、SSE hook、outbox

**Files:**
- Create: `src/features/conversation/runState.ts`, `src/features/conversation/useRunStream.ts`, `src/features/conversation/outbox.ts`
- Test: `tests/run-state.test.ts`

**Interfaces:**
- Consumes：Task 4 的类型；`src/api.ts` 的 `api`、`post`、`workspaceId`。
- Produces：
  - **`runState.ts`**：
    - `RunEvent = { id: number; type: string; data: any; createdAt: number }`
    - `LiveState = { runId: string | null; running: boolean; messages: ChatMessage[]; partial: string; tools: Record<string, LiveTool>; approvals: PendingApproval[]; notices: LiveNotice[]; error: string | null; lastInput: string | null; cursor: number }`
    - `LiveAction = { type: "reset"; messages: ChatMessage[]; runId: string | null } | { type: "messages"; messages: ChatMessage[] } | { type: "sent"; runId: string; input: string } | { type: "sendFailed"; input: string; message: string } | { type: "streamLost"; message: string } | { type: "event"; event: RunEvent }`
      - `reset`：打开会话时的首次加载，会清掉错误和提示；
      - `messages`：运行结束后重新拉取消息，只替换消息列表，保留错误和提示，这样失败原因不会被刷掉。
    - `initialLive(messages, runId): LiveState`
    - `liveReducer(s: LiveState, a: LiveAction): LiveState`
  - **`useRunStream.ts`**：
    - `useRunStream(opts: { sessionId: string; onFinished: () => void; onArtifactCreated: () => void }): { live: LiveState; load: () => Promise<SessionDetail>; reload: () => Promise<SessionDetail>; send: (input: string) => Promise<boolean>; steer: (input: string, mode: "steer" | "followUp") => Promise<boolean>; stop: () => Promise<void>; dismissApproval: (actionId: string) => void }`
      - `load`：首次加载，走 `reset`；
      - `reload`：运行结束后、或 SSE 断线后重新拉取，走 `messages`。
    - 类型 `SessionDetail = { session: Session; messages: ChatMessage[]; runs: Run[] }`。
  - **`outbox.ts`**：`setOutbox(sessionId, input): void`，`takeOutbox(sessionId): string | null`。

- [ ] **Step 1：写失败测试 `tests/run-state.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { initialLive, liveReducer, type RunEvent } from "../src/features/conversation/runState.ts";
import { setOutbox, takeOutbox } from "../src/features/conversation/outbox.ts";

let id = 0;
const ev = (type: string, data: any = {}): { type: "event"; event: RunEvent } => ({ type: "event", event: { id: ++id, type, data, createdAt: Date.now() } });
const run = (events: ReturnType<typeof ev>[], s = initialLive([], "r1")) => events.reduce(liveReducer, s);

test("text_delta 累积成 partial；assistant 的 message_saved 落库后清空 partial，并按 id 去重", () => {
  const msg = { id: "m1", role: "assistant", content: "你好", data: {}, runId: "r1", createdAt: 1 };
  const s = run([ev("assistant_started"), ev("text_delta", { delta: "你" }), ev("text_delta", { delta: "好" })]);
  assert.equal(s.partial, "你好");
  const s2 = run([ev("message_saved", msg), ev("message_saved", msg)], s);
  assert.equal(s2.partial, "");
  assert.equal(s2.messages.length, 1);
});

test("工具事件按 callId 记录开始与结束", () => {
  const s = run([ev("tool_started", { callId: "c1", name: "示例营销指标", args: { a: 1 } }), ev("tool_finished", { callId: "c1", name: "示例营销指标", isError: false, result: { ok: 1 } })]);
  assert.equal(s.tools.c1.status, "done");
  assert.deepEqual(s.tools.c1.result, { ok: 1 });
  assert.ok(typeof s.tools.c1.finishedAt === "number");
});

test("审批：按 actionId 去重加入，approval_decided 后移除（重新打开会话时，after=0 的回放能重建待审批列表）", () => {
  const req = { actionId: "a1", name: "投放执行员 · ads / update_bid", tool: "mcp_x", agentId: "ag", args: {} };
  const s = run([ev("approval_required", req), ev("approval_required", req)]);
  assert.equal(s.approvals.length, 1);
  const s2 = run([ev("approval_decided", { actionId: "a1", approved: true })], s);
  assert.equal(s2.approvals.length, 0);
});

test("上下文压缩与服务中断会变成提示", () => {
  const s = run([ev("context_compacted", { message: "x" }), ev("interrupted_effects", { interrupted: [{ label: "修改出价" }] })]);
  assert.deepEqual(s.notices.map((n) => n.tone), ["info", "warn"]);
  assert.match(s.notices[1].text, /修改出价/);
});

test("run_finished：失败时记下错误；被停止时是一条提示而不是错误；运行态与审批清空", () => {
  const failed = run([ev("run_started"), ev("approval_required", { actionId: "a", name: "x", agentId: "g", args: {} }), ev("run_finished", { status: "failed", error: "模型服务返回 429" })]);
  assert.equal(failed.running, false);
  assert.equal(failed.error, "模型服务返回 429");
  assert.equal(failed.errorKind, "run");
  assert.equal(failed.approvals.length, 0);
  const cancelled = run([ev("run_started"), ev("run_finished", { status: "cancelled", error: "用户停止了运行" })]);
  assert.equal(cancelled.error, null);
  assert.equal(cancelled.notices.at(-1)?.text, "用户停止了运行");
});

test("游标跟随事件 id；重复或更旧的事件不回退游标", () => {
  const s = liveReducer(liveReducer(initialLive([], "r"), { type: "event", event: { id: 10, type: "turn_started", data: {}, createdAt: 0 } }), { type: "event", event: { id: 3, type: "turn_started", data: {}, createdAt: 0 } });
  assert.equal(s.cursor, 10);
});

test("sent 开始新的一次运行：清掉上次的错误、提示、工具、审批", () => {
  const s = liveReducer({ ...initialLive([], null), error: "旧错误", notices: [{ id: "n", tone: "info", text: "x" }] }, { type: "sent", runId: "r2", input: "再来" });
  assert.deepEqual([s.runId, s.running, s.error, s.notices.length, s.lastInput, s.cursor], ["r2", true, null, 0, "再来", 0]);
});

test("sendFailed：保留输入以便重试，显示错误，不在运行中", () => {
  const s = liveReducer(initialLive([], null), { type: "sendFailed", input: "诊断", message: "请先配置模型 API Key" });
  assert.deepEqual([s.running, s.error, s.errorKind, s.lastInput], [false, "请先配置模型 API Key", "send", "诊断"]);
});

test("streamLost：错误来源是 stream（会话页给\"重新连接\"，不能重发输入）", () => {
  const s = liveReducer({ ...initialLive([], "r"), lastInput: "诊断" }, { type: "streamLost", message: "事件连接中断" });
  assert.deepEqual([s.error, s.errorKind, s.lastInput], ["事件连接中断", "stream", "诊断"]);
});

test("reset：用接口返回的消息覆盖，并按 activeRun 决定是否处于运行中", () => {
  const s = liveReducer(initialLive([], null), { type: "reset", messages: [], runId: "r9" });
  assert.deepEqual([s.runId, s.running], ["r9", true]);
});

test("messages：只替换消息列表，保留错误和提示（运行失败后重新拉取消息，不能把失败原因刷掉）", () => {
  const s = liveReducer({ ...initialLive([], null), error: "模型服务返回 429", notices: [{ id: "n", tone: "info", text: "x" }] }, { type: "messages", messages: [] });
  assert.deepEqual([s.error, s.notices.length], ["模型服务返回 429", 1]);
});

test("outbox：取一次就清空", () => {
  setOutbox("s1", "你好");
  assert.equal(takeOutbox("s1"), "你好");
  assert.equal(takeOutbox("s1"), null);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/run-state.test.ts`
Expected：FAIL，报错 Cannot find module。

- [ ] **Step 3：实现 `src/features/conversation/outbox.ts`**

```ts
/**
 * 首页 → 会话页之间传递"待发送的第一条输入"。首页先建会话、放进 outbox、再跳转；
 * 会话页加载后取出并发送——第一次运行失败时，错误与重试都在会话页原地显示（spec §6）。
 * 只在内存里，刷新页面即丢失（此时会话已存在，用户在会话页重新输入即可）。
 */
const box = new Map<string, string>();
export const setOutbox = (sessionId: string, input: string) => void box.set(sessionId, input);
export function takeOutbox(sessionId: string): string | null {
  const v = box.get(sessionId) ?? null;
  box.delete(sessionId);
  return v;
}
```

- [ ] **Step 4：实现 `src/features/conversation/runState.ts`**

```ts
/**
 * 一次会话的实时状态与 SSE 事件 reducer（纯函数）。事件目录见 .superpowers/sdd/m1-facts.md §2。
 * memory_saved 的 toast、artifact_created 的 refresh 属于副作用，放在 useRunStream 里，不在这里。
 */
import type { ChatMessage } from "../../../shared/types";
import type { ErrorKind, LiveNotice, LiveTool, PendingApproval } from "./types";

export type RunEvent = { id: number; type: string; data: any; createdAt: number };

export type LiveState = {
  runId: string | null;
  running: boolean;
  messages: ChatMessage[];
  partial: string;
  tools: Record<string, LiveTool>;
  approvals: PendingApproval[];
  notices: LiveNotice[];
  error: string | null;
  /** 错误来源：决定会话页给"重试"（重发同一段输入）还是"重新连接"（重新加载会话） */
  errorKind: ErrorKind | null;
  lastInput: string | null;
  cursor: number;
};

export type LiveAction =
  | { type: "reset"; messages: ChatMessage[]; runId: string | null }
  | { type: "messages"; messages: ChatMessage[] }
  | { type: "sent"; runId: string; input: string }
  | { type: "sendFailed"; input: string; message: string }
  | { type: "streamLost"; message: string }
  | { type: "event"; event: RunEvent };

export const initialLive = (messages: ChatMessage[], runId: string | null): LiveState => ({
  runId,
  running: !!runId,
  messages,
  partial: "",
  tools: {},
  approvals: [],
  notices: [],
  error: null,
  errorKind: null,
  lastInput: null,
  cursor: 0,
});

const COMPACTED = "较早的对话已压缩为摘要";

export function liveReducer(s: LiveState, a: LiveAction): LiveState {
  switch (a.type) {
    case "reset":
      return { ...initialLive(a.messages, a.runId), lastInput: s.lastInput };
    case "messages":
      return { ...s, messages: a.messages };
    case "sent":
      return { ...s, runId: a.runId, running: true, partial: "", tools: {}, approvals: [], notices: [], error: null, errorKind: null, lastInput: a.input, cursor: 0 };
    case "sendFailed":
      return { ...s, running: false, error: a.message, errorKind: "send", lastInput: a.input };
    case "streamLost":
      return { ...s, error: a.message, errorKind: "stream" };
    case "event":
      return reduceEvent({ ...s, cursor: Math.max(s.cursor, a.event.id) }, a.event);
  }
}

function reduceEvent(s: LiveState, e: RunEvent): LiveState {
  const d = e.data ?? {};
  switch (e.type) {
    case "run_started":
      return { ...s, running: true, error: null, errorKind: null };
    case "assistant_started":
      return { ...s, partial: "" };
    case "text_delta":
      return { ...s, partial: s.partial + (d.delta ?? "") };
    case "message_saved": {
      const exists = s.messages.some((m) => m.id === d.id);
      return {
        ...s,
        messages: exists ? s.messages : [...s.messages, d as ChatMessage],
        partial: d.role === "assistant" ? "" : s.partial,
      };
    }
    case "tool_started":
      return {
        ...s,
        tools: { ...s.tools, [d.callId]: { callId: d.callId, name: d.name, args: d.args, status: "running", startedAt: e.createdAt || Date.now() } },
      };
    case "tool_finished": {
      const prev = s.tools[d.callId];
      return {
        ...s,
        tools: {
          ...s.tools,
          [d.callId]: {
            callId: d.callId,
            name: d.name ?? prev?.name ?? "",
            args: prev?.args ?? {},
            startedAt: prev?.startedAt ?? (e.createdAt || Date.now()),
            status: d.isError ? "error" : "done",
            result: d.result,
            finishedAt: e.createdAt || Date.now(),
          },
        },
      };
    }
    case "approval_required":
      return s.approvals.some((x) => x.actionId === d.actionId) ? s : { ...s, approvals: [...s.approvals, d as PendingApproval] };
    case "approval_decided":
      return { ...s, approvals: s.approvals.filter((x) => x.actionId !== d.actionId) };
    case "context_compacted":
    case "context_trimmed":
      return s.notices.some((n) => n.text === COMPACTED) ? s : { ...s, notices: [...s.notices, { id: `notice-${e.id}`, tone: "info", text: COMPACTED }] };
    case "interrupted_effects": {
      const labels = (d.interrupted ?? []).map((t: { label: string }) => `「${t.label}」`).join("、");
      const text = d.message || `上次运行执行${labels}时服务中断，结果未知`;
      return { ...s, notices: [...s.notices, { id: `notice-${e.id}`, tone: "warn", text }] };
    }
    case "run_finished": {
      const base = { ...s, running: false, partial: "", approvals: [] as PendingApproval[] };
      if (d.status === "cancelled") return { ...base, notices: [...s.notices, { id: `notice-${e.id}`, tone: "info", text: d.error || "已停止运行" }] };
      return { ...base, error: d.error || null, errorKind: d.error ? "run" : null };
    }
    default:
      return s;
  }
}
```

- [ ] **Step 5：实现 `src/features/conversation/useRunStream.ts`**

```ts
/**
 * 会话页的运行状态 hook：加载会话、订阅运行事件（SSE）、发送 / 插话 / 停止。
 * SSE 读取与重试策略从旧 Conversations.tsx 原样搬来（基线 §1）：fetch + ReadableStream 按空行切帧，
 * 读 "data: " 行；断线最多重试 4 次、间隔 800ms、带 after=<游标> 续传；最终失败提示并重新加载会话。
 */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { toast } from "sonner";
import { api, post, workspaceId } from "@/api";
import type { ChatMessage, Run, Session } from "../../../shared/types";
import { initialLive, liveReducer, type RunEvent } from "./runState";

export type SessionDetail = { session: Session; messages: ChatMessage[]; runs: Run[] };

export function useRunStream(opts: { sessionId: string; onFinished: () => void; onArtifactCreated: () => void }) {
  const { sessionId } = opts;
  const [live, dispatch] = useReducer(liveReducer, initialLive([], null));
  const cbs = useRef(opts);
  cbs.current = opts;
  const cursorRef = useRef(0);
  cursorRef.current = live.cursor;

  /** 首次加载：以接口为准重置实时状态（activeRun 非空时会订阅事件，after=0 回放重建审批与流式文本）。 */
  const load = useCallback(async (): Promise<SessionDetail> => {
    const r = await api<SessionDetail>(`/sessions/${sessionId}`);
    dispatch({ type: "reset", messages: r.messages, runId: r.session.activeRun || null });
    return r;
  }, [sessionId]);
  /** 运行结束或断线后重新拉取：只替换消息，保留错误与提示。 */
  const reload = useCallback(async (): Promise<SessionDetail> => {
    const r = await api<SessionDetail>(`/sessions/${sessionId}`);
    dispatch({ type: "messages", messages: r.messages });
    return r;
  }, [sessionId]);

  const runId = live.runId;
  const running = live.running;
  useEffect(() => {
    if (!runId || !running) return;
    const controller = new AbortController();
    const onEvent = (e: RunEvent) => {
      dispatch({ type: "event", event: e });
      if (e.type === "memory_saved") toast.success("已保存记忆：" + e.data?.name);
      if (e.type === "artifact_created") cbs.current.onArtifactCreated();
      if (e.type === "run_finished") cbs.current.onFinished();
    };
    void (async () => {
      for (let attempt = 0; attempt < 4 && !controller.signal.aborted; attempt++) {
        try {
          const response = await fetch(`/api/runs/${runId}/events?after=${cursorRef.current}`, {
            headers: { "x-workspace-id": workspaceId },
            signal: controller.signal,
          });
          if (!response.ok) throw new Error((await response.json()).error || "无法连接运行事件");
          if (!response.body) throw new Error("浏览器不支持流式读取");
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() || "";
            for (const chunk of chunks) {
              const line = chunk.split("\n").find((l) => l.startsWith("data: "));
              if (line) onEvent(JSON.parse(line.slice(6)));
            }
          }
          return;
        } catch {
          if (controller.signal.aborted) return;
          if (attempt === 3) {
            dispatch({ type: "streamLost", message: "事件连接中断，可以重新打开此会话恢复查看。" });
            void reload().catch(() => {});
            return;
          }
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    })();
    return () => controller.abort();
  }, [runId, running, reload]);

  const send = useCallback(
    async (input: string) => {
      try {
        const r = await post<{ runId: string }>(`/sessions/${sessionId}/runs`, { input });
        dispatch({ type: "sent", runId: r.runId, input });
        return true;
      } catch (e) {
        dispatch({ type: "sendFailed", input, message: (e as Error).message });
        return false;
      }
    },
    [sessionId],
  );

  const steer = useCallback(
    async (input: string, mode: "steer" | "followUp") => {
      if (!runId) return false;
      try {
        await post(`/runs/${runId}/steer`, { input, mode });
        toast.success(mode === "steer" ? "已插入本轮" : "已排队，本次任务收尾后执行");
        return true;
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    [runId],
  );

  const stop = useCallback(async () => {
    if (!runId) return;
    try {
      await post(`/runs/${runId}/cancel`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [runId]);

  /** 审批决策提交成功后立即移除卡片（旧版同样本地先移除，approval_decided 事件随后到达，两者幂等）。id=0 不推进游标。 */
  const dismissApproval = useCallback(
    (actionId: string) => dispatch({ type: "event", event: { id: 0, type: "approval_decided", data: { actionId }, createdAt: Date.now() } }),
    [],
  );

  return { live, load, reload, send, steer, stop, dismissApproval };
}
```

- [ ] **Step 6：运行测试，确认通过，然后全量验证**

Run: `node --import tsx --test tests/run-state.test.ts && npm run check && npm test && npm run build`
Expected：全部通过。

- [ ] **Step 7：提交**

```bash
FILES="src/features/conversation/runState.ts src/features/conversation/useRunStream.ts src/features/conversation/outbox.ts tests/run-state.test.ts"
git add $FILES
git commit -m "feat(conversation): 运行事件 reducer、SSE hook 与首页 outbox

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 6：Composer（状态与组件）

**Files:**
- Create: `src/features/conversation/composer.ts`, `src/features/conversation/Composer.tsx`
- Test: `tests/composer.test.ts`

**Interfaces:**
- Produces：
  - `ComposerMode = "readonly" | "archived" | "idle" | "sending" | "stop" | "steer"`
  - `composerMode(s: { draft: string; running: boolean; sending: boolean; archived: boolean; canEdit: boolean }): ComposerMode`
  - `COMPOSER_HINT`，内容见 Step 3
  - `shouldSubmitOnKey(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean`
  - `MAX_SEND = 30000`，`MAX_STEER = 4000`
  - `<Composer value onChange mode placeholder onSend onSteer(mode) onStop onUnarchive? readonlyText? leading? hint? autoFocus? />`
    - `hint`：传 `undefined` 时按模式显示默认提示，传 `null` 时不显示提示。

**spec §7.6 表格对照：**

| 状态 | 主按钮 |
|---|---|
| 空闲、没有输入 | 发送，禁用 |
| 空闲、有输入 | 发送 |
| 发送中 | 转圈，禁用 |
| 运行中、没有输入 | ■ 停止 |
| 运行中、有输入 | "插话"，⌃ 菜单里是"排队"和"停止运行" |
| 已归档 | 一条横条"此会话已归档 · 取消归档后继续" |
| 查看者 | 禁用 |

- [ ] **Step 1：写失败测试 `tests/composer.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { composerMode, shouldSubmitOnKey } from "../src/features/conversation/composer.ts";
import { Composer } from "../src/features/conversation/Composer.tsx";

const base = { draft: "", running: false, sending: false, archived: false, canEdit: true };

test("composerMode 覆盖 spec §7.6 的每个状态", () => {
  assert.equal(composerMode(base), "idle");
  assert.equal(composerMode({ ...base, draft: "hi" }), "idle");
  assert.equal(composerMode({ ...base, sending: true }), "sending");
  assert.equal(composerMode({ ...base, running: true }), "stop");
  assert.equal(composerMode({ ...base, running: true, draft: "  " }), "stop");
  assert.equal(composerMode({ ...base, running: true, draft: "补充" }), "steer");
  assert.equal(composerMode({ ...base, archived: true, running: true }), "archived");
  assert.equal(composerMode({ ...base, canEdit: false, archived: true }), "readonly");
});

test("shouldSubmitOnKey：Enter 提交；Shift+Enter 换行；输入法组字中（isComposing 或 keyCode 229）不提交", () => {
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false }), true);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: true }), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, isComposing: true }), false);
  assert.equal(shouldSubmitOnKey({ key: "Enter", shiftKey: false, keyCode: 229 }), false);
  assert.equal(shouldSubmitOnKey({ key: "a", shiftKey: false }), false);
});

const noop = () => {};
const render = (props: any) =>
  renderToStaticMarkup(h(Composer, { value: "", onChange: noop, placeholder: "回复…", onSend: noop, onSteer: noop, onStop: noop, ...props }));

test("Composer：空闲且没有输入时发送按钮禁用；发送按钮用强调色", () => {
  const html = render({ mode: "idle" });
  assert.match(html, /aria-label="发送"[^>]*disabled|disabled[^>]*aria-label="发送"/);
  assert.match(html, /bg-accent-ink/);
});

test("Composer：运行中没有输入时显示停止按钮", () => {
  assert.match(render({ mode: "stop" }), /aria-label="停止运行"/);
});

test("Composer：运行中有输入时主按钮是插话，另有其他发送方式菜单", () => {
  const html = render({ mode: "steer", value: "补充" });
  assert.match(html, /插话/);
  assert.match(html, /aria-label="其他发送方式"/);
});

test("Composer：已归档时换成横条，并提供取消归档入口", () => {
  const html = render({ mode: "archived", onUnarchive: noop });
  assert.match(html, /此会话已归档/);
  assert.match(html, /取消归档后继续/);
  assert.doesNotMatch(html, /<textarea/);
});

test("Composer：查看者模式下输入框禁用，并显示说明", () => {
  const html = render({ mode: "readonly", readonlyText: "你是查看者，无法发送消息" });
  assert.match(html, /<textarea[^>]*disabled/);
  assert.match(html, /你是查看者，无法发送消息/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/composer.test.ts`
Expected：FAIL，报错 Cannot find module。

- [ ] **Step 3：实现 `src/features/conversation/composer.ts`**

```ts
export type ComposerMode = "readonly" | "archived" | "idle" | "sending" | "stop" | "steer";

export const MAX_SEND = 30000;
export const MAX_STEER = 4000;

export function composerMode(s: { draft: string; running: boolean; sending: boolean; archived: boolean; canEdit: boolean }): ComposerMode {
  if (!s.canEdit) return "readonly";
  if (s.archived) return "archived";
  if (s.sending) return "sending";
  if (s.running) return s.draft.trim() ? "steer" : "stop";
  return "idle";
}

export const COMPOSER_HINT: Partial<Record<ComposerMode, string>> = {
  idle: "Enter 发送 · Shift+Enter 换行",
  stop: "输入内容后可以插话或排队",
  steer: "插话：Agent 在当前步骤结束后读到",
};

/** 输入法组字中按 Enter 是在选词，不能提交（isComposing；Safari 在组字时 keyCode 为 229）。 */
export function shouldSubmitOnKey(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}
```

- [ ] **Step 4：实现 `src/features/conversation/Composer.tsx`**

```tsx
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowUp, ChevronUp, CornerDownLeft, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { COMPOSER_HINT, MAX_SEND, MAX_STEER, shouldSubmitOnKey, type ComposerMode } from "./composer";

type Props = {
  value: string;
  onChange: (v: string) => void;
  mode: ComposerMode;
  placeholder: string;
  onSend: () => void;
  onSteer: (mode: "steer" | "followUp") => void;
  onStop: () => void;
  onUnarchive?: () => void;
  readonlyText?: string;
  /** 左下角的附加内容（首页放 Agent 选择器） */
  leading?: ReactNode;
  /** undefined：按模式显示默认提示；null：不显示 */
  hint?: string | null;
  autoFocus?: boolean;
};

export function Composer(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [p.value]);

  if (p.mode === "archived")
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-border-strong bg-surface-2 px-4 py-3 text-ui text-ink-3">
        此会话已归档。
        {p.onUnarchive && (
          <Button variant="link" size="sm" onClick={p.onUnarchive}>
            取消归档后继续
          </Button>
        )}
      </div>
    );

  const readonly = p.mode === "readonly";
  const hint = p.hint === undefined ? COMPOSER_HINT[p.mode] : p.hint;
  return (
    <div
      className={cn(
        "rounded-xl border border-border-strong bg-surface px-4 pt-3 pb-2.5 shadow-composer transition-[border-color] duration-120 focus-within:border-accent-ink",
        readonly && "bg-surface-2 shadow-none",
      )}
    >
      <textarea
        ref={ref}
        rows={1}
        value={p.value}
        maxLength={p.mode === "steer" || p.mode === "stop" ? MAX_STEER : MAX_SEND}
        disabled={readonly}
        autoFocus={p.autoFocus}
        aria-label="发送给 Agent 的消息"
        placeholder={readonly ? p.readonlyText : p.placeholder}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (!shouldSubmitOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
          e.preventDefault();
          if (p.mode === "idle" && p.value.trim()) p.onSend();
          else if (p.mode === "steer") p.onSteer("steer");
        }}
        className="block max-h-[40vh] min-h-6 w-full resize-none bg-transparent text-body text-ink outline-none placeholder:text-ink-4 disabled:cursor-not-allowed"
      />
      <div className="mt-2 flex items-center gap-2">
        {p.leading}
        {hint && <span className="min-w-0 truncate text-caption text-ink-3">{hint}</span>}
        <span className="ml-auto" />
        <PrimaryAction {...p} />
      </div>
    </div>
  );
}

function PrimaryAction(p: Props) {
  switch (p.mode) {
    case "idle":
      return (
        <Button variant="accent" size="icon" aria-label="发送" disabled={!p.value.trim()} onClick={p.onSend}>
          <ArrowUp />
        </Button>
      );
    case "sending":
      return (
        <Button variant="accent" size="icon" aria-label="发送中" disabled>
          <Spinner label="发送中" />
        </Button>
      );
    case "stop":
      return (
        <Button size="icon" aria-label="停止运行" title="立即中断当前任务" onClick={p.onStop}>
          <Square className="size-3 fill-current" />
        </Button>
      );
    case "steer":
      return (
        <ButtonGroup>
          <Button variant="accent" onClick={() => p.onSteer("steer")}>
            <CornerDownLeft />
            插话
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="accent" size="icon" aria-label="其他发送方式">
                <ChevronUp />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-60">
              <DropdownMenuItem onSelect={() => p.onSteer("followUp")}>
                <span className="flex flex-col">
                  <span className="font-medium">排队</span>
                  <span className="text-caption text-ink-3">等这次任务结束后再发送</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={p.onStop}>
                <Square />
                停止运行
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>
      );
    default:
      return null;
  }
}
```

- [ ] **Step 5：运行测试，确认通过，然后全量验证**

Run: `node --import tsx --test tests/composer.test.ts && npm run check && npm test && npm run build`
Expected：全部通过，design-lint 规则 6 也不会命中。

- [ ] **Step 6：提交**

```bash
FILES="src/features/conversation/composer.ts src/features/conversation/Composer.tsx tests/composer.test.ts"
git add $FILES
git commit -m "feat(conversation): composer 状态机与组件（发送 / 插话 / 排队 / 停止 / 归档 / 只读）

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 7：会话内容组件（消息、步骤、审批卡、提示、资产卡片）

**Files:**
- Create:
  - `src/components/ui/segmented.tsx`
  - `src/features/conversation/Messages.tsx`
  - `src/features/conversation/Steps.tsx`
  - `src/features/conversation/ApprovalCard.tsx`
  - `src/features/conversation/Notices.tsx`
  - `src/features/conversation/ArtifactCard.tsx`
- Test: `tests/conversation-components.test.ts`

**Interfaces:**
- Consumes：
  - Task 4 的 `Step`、`PendingApproval`、`summarizeSteps`、`splitForwardedName`；
  - Task 4 的 `formatTime`、`formatDuration`、`formatTokens`、`formatKB`；
  - M0 的 `StatusPill`、`JsonView`、`CopyButton`、`AgentAvatar`，以及 ui 组件。
- Produces：
  - `Segmented<T extends string>({ value, onChange, options: { value: T; label: ReactNode }[], "aria-label"? })`
  - `UserMessage({ text, createdAt })`
  - `AgentByline({ name, color? })`
  - `AssistantText({ markdown, streaming, tokens?, createdAt, showTokens })`
  - `Thinking()`
  - `StepGroup({ steps, live })`
  - `StatusDot({ status })`
  - `splitApprovalName(name): { source: string | null; name: string }`
  - `ApprovalCard({ approval, timeoutSeconds, canEdit, onDecide(d: { approved: boolean; reason: string; alwaysAllow: boolean }): Promise<void> })`
  - `NoticeLine({ tone, text })`
  - `RunErrorItem({ message, onRetry?, retryLabel? = "重试" })`
  - `ArtifactCard({ title, bytes, saved, active?, onOpen })`

视觉以 `docs/superpowers/specs/2026-09-28-ui-redesign-mockups/05-conversation.html` 为准。所有颜色都用 token；选中和激活态一律用中性色，不用强调色。

- [ ] **Step 1：写失败测试 `tests/conversation-components.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UserMessage, AssistantText } from "../src/features/conversation/Messages.tsx";
import { StepGroup } from "../src/features/conversation/Steps.tsx";
import { ApprovalCard, splitApprovalName } from "../src/features/conversation/ApprovalCard.tsx";
import { RunErrorItem } from "../src/features/conversation/Notices.tsx";
import { ArtifactCard } from "../src/features/conversation/ArtifactCard.tsx";

const step = (over: any = {}) => ({ id: "s", kind: "tool", kindLabel: "工具", name: "示例营销指标", toolName: "tool_x", args: {}, argsSummary: "range: 7d", status: "done", durationMs: 600, children: [], ...over });
const noop = async () => {};

test("UserMessage 用用户气泡底色，保留换行", () => {
  const html = renderToStaticMarkup(h(UserMessage, { text: "第一行\n第二行", createdAt: 0 }));
  assert.match(html, /bg-user-bubble/);
  assert.match(html, /whitespace-pre-wrap/);
});

test("AssistantText 渲染 Markdown 表格；流式中显示光标，且不显示复制按钮", () => {
  const html = renderToStaticMarkup(h(AssistantText, { markdown: "| a |\n|---|\n| 1 |", streaming: false, createdAt: 0, showTokens: false }));
  assert.match(html, /<table>/);
  const streaming = renderToStaticMarkup(h(AssistantText, { markdown: "你好", streaming: true, createdAt: 0, showTokens: false }));
  assert.match(streaming, /animate-pulse/);
  assert.doesNotMatch(streaming, /复制/);
});

test("StepGroup：已结束的步骤折叠成一行摘要", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ kind: "skill", kindLabel: "技能", name: "landing", durationMs: 400 }), step()], live: false }));
  assert.match(html, /完成 2 个步骤 · 技能 landing、工具 示例营销指标 · 1\.0s/);
  assert.doesNotMatch(html, /range: 7d/);
});

test("StepGroup：运行中自动展开，显示每一步的参数摘要，等待确认的步骤带提示", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ status: "running", durationMs: undefined }), step({ id: "b", status: "awaiting" })], live: true }));
  assert.match(html, /range: 7d/);
  assert.match(html, /等待你确认/);
});

test("StepGroup：有失败或未完成的步骤时，摘要写出数量", () => {
  const html = renderToStaticMarkup(h(StepGroup, { steps: [step({ status: "error" }), step({ id: "b", status: "stopped", durationMs: undefined })], live: false }));
  assert.match(html, /2 个步骤/);
  assert.match(html, /1 个失败/);
  assert.match(html, /1 个未完成/);
});

test("splitApprovalName 拆出子 Agent 来源", () => {
  assert.deepEqual(splitApprovalName("投放执行员 · ads / update_bid"), { source: "投放执行员", name: "ads / update_bid" });
  assert.deepEqual(splitApprovalName("示例营销指标"), { source: null, name: "示例营销指标" });
});

const approval = { actionId: "a1", name: "投放执行员 · ads / update_bid", tool: "mcp_x", agentId: "ag", args: { campaign_id: "cmp_1", bid_change: "-10%" } };

test("ApprovalCard：标题、来源标签、参数键值表、以后自动允许、允许执行按钮", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /需要你确认：ads \/ update_bid/);
  assert.match(html, /来自子 Agent · 投放执行员/);
  assert.match(html, /campaign_id/);
  assert.match(html, /以后自动允许/);
  assert.match(html, /允许执行/);
  assert.match(html, /5 分钟内未处理将自动拒绝/);
});

test("ApprovalCard retry_after_interrupt 变体：红色提示、换一个标题、不提供自动允许、确认按钮换文案", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: { ...approval, reason: "retry_after_interrupt" }, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /上次执行结果未知，确认再执行一次？/);
  assert.match(html, /可能已经生效/);
  assert.doesNotMatch(html, /以后自动允许/);
  assert.match(html, /确认再执行一次/);
});

test("ApprovalCard：查看者只能看，没有按钮", () => {
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, timeoutSeconds: 300, canEdit: false, onDecide: noop }));
  assert.match(html, /查看者无法处理审批/);
  assert.doesNotMatch(html, /允许执行/);
});

test("RunErrorItem：有 onRetry 时显示重试按钮", () => {
  assert.match(renderToStaticMarkup(h(RunErrorItem, { message: "模型服务返回 429", onRetry: () => {} })), /重试/);
  assert.doesNotMatch(renderToStaticMarkup(h(RunErrorItem, { message: "x" })), /重试/);
});

test("ArtifactCard：显示大小和保存状态", () => {
  const html = renderToStaticMarkup(h(ArtifactCard, { title: "落地页诊断报告", bytes: 12 * 1024, saved: false, onOpen: () => {} }));
  assert.match(html, /HTML 页面 · 12 KB · 未保存/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/conversation-components.test.ts`
Expected：FAIL，报错 Cannot find module。

- [ ] **Step 3：实现 `src/components/ui/segmented.tsx`**

```tsx
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** 两到四个选项的分段切换（预览/代码、进行中/已归档）。选中态用纸色加文字加重，不用彩色。 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
  "aria-label"?: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="inline-flex shrink-0 rounded-sm bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-xs px-2.5 py-0.5 text-caption text-ink-3 outline-none transition-colors duration-120 hover:text-ink focus-visible:shadow-focus",
            value === o.value && "bg-surface font-medium text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
```

- [ ] **Step 4：实现 `src/features/conversation/Messages.tsx`**

```tsx
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AgentAvatar } from "@/components/AgentAvatar";
import { CopyButton } from "@/components/CopyButton";
import { Spinner } from "@/components/ui/spinner";
import { formatTime, formatTokens } from "@/lib/format";

const hoverMeta =
  "flex items-center gap-1 text-caption text-ink-4 opacity-0 transition-opacity duration-120 group-hover:opacity-100 focus-within:opacity-100";

export function UserMessage({ text, createdAt }: { text: string; createdAt: number }) {
  return (
    <div className="group flex flex-col items-end gap-1">
      <div className="max-w-[80%] rounded-xl rounded-br-xs bg-user-bubble px-3.5 py-2 text-body whitespace-pre-wrap break-words text-ink">{text}</div>
      <div className={hoverMeta}>
        <span>{formatTime(createdAt)}</span>
        <CopyButton text={text} />
      </div>
    </div>
  );
}

export function AgentByline({ name, color }: { name: string; color?: string }) {
  return (
    <div className="flex items-center gap-2 text-caption text-ink-3">
      <AgentAvatar color={color} size="xs" />
      <span>{name}</span>
    </div>
  );
}

export function AssistantText({
  markdown,
  streaming,
  tokens,
  createdAt,
  showTokens,
}: {
  markdown: string;
  streaming: boolean;
  tokens?: number;
  createdAt: number;
  showTokens: boolean;
}) {
  return (
    <div className="group">
      <div className="prose-chat">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
        {streaming && <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 animate-pulse bg-ink-3" />}
      </div>
      {!streaming && (
        <div className={`mt-1 ${hoverMeta}`}>
          <span>{formatTime(createdAt)}</span>
          {showTokens && tokens ? <span className="font-mono">· {formatTokens(tokens)} tokens</span> : null}
          <CopyButton text={markdown} />
        </div>
      )}
    </div>
  );
}

export function Thinking() {
  return (
    <div className="flex items-center gap-2 text-ui text-ink-3">
      <Spinner label="正在思考" className="size-3.5" />
      正在思考…
    </div>
  );
}
```

- [ ] **Step 5：实现 `src/features/conversation/Steps.tsx`**

```tsx
import { useState } from "react";
import { Check, ChevronRight, Minus, X } from "lucide-react";
import { JsonView } from "@/components/JsonView";
import { Spinner } from "@/components/ui/spinner";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { summarizeSteps } from "./model";
import type { Step, StepStatus } from "./types";

const DOT = "inline-flex size-4 shrink-0 items-center justify-center rounded-full [&>svg]:size-2.5";
const STATUS_TEXT: Record<StepStatus, string> = { running: "进行中", done: "完成", error: "失败", awaiting: "等待确认", stopped: "未完成" };

export function StatusDot({ status }: { status: StepStatus }) {
  if (status === "running") return <Spinner label="进行中" className="size-4 shrink-0 text-ink-3" />;
  const cls = {
    done: "bg-ok-bg text-ok-fg",
    error: "bg-err-bg text-err-fg",
    awaiting: "bg-warn-bg text-warn-fg",
    stopped: "bg-neutral-bg text-neutral-fg",
  }[status];
  return (
    <span className={cn(DOT, cls)} role="img" aria-label={STATUS_TEXT[status]}>
      {status === "done" ? <Check strokeWidth={3} /> : status === "error" ? <X strokeWidth={3} /> : status === "awaiting" ? <span className="text-micro font-bold">!</span> : <Minus strokeWidth={3} />}
    </span>
  );
}

const MONO = new Set(["mcp", "script"]);

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="-ml-2 flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1 text-left text-ui text-ink-2 outline-none transition-colors duration-120 hover:bg-hover focus-visible:shadow-focus"
      >
        <StatusDot status={step.status} />
        <span className="shrink-0 text-caption text-ink-3">{step.kindLabel}</span>
        <span className={cn("shrink-0 text-ink", MONO.has(step.kind) && "font-mono text-caption")}>{step.name}</span>
        {step.argsSummary && <span className="min-w-0 truncate text-caption text-ink-3">{step.argsSummary}</span>}
        {step.status === "awaiting" && <span className="shrink-0 text-caption text-warn-fg">等待你确认</span>}
        <span className="ml-auto shrink-0 font-mono text-micro text-ink-4">{step.durationMs !== undefined ? formatDuration(step.durationMs) : ""}</span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-ink-4 transition-transform duration-120", open && "rotate-90")} />
      </button>
      {open && (
        <div className="my-1 ml-6 flex flex-col gap-2">
          <JsonView label="参数" value={step.args} />
          {step.result !== undefined && <JsonView label={step.status === "error" ? "错误" : "结果"} value={step.result} />}
        </div>
      )}
      {step.children.length > 0 && (
        <ul className="my-0.5 ml-2 flex list-none flex-col border-l border-dashed border-border-strong p-0 pl-3">
          {step.children.map((c) => (
            <StepRow key={c.id} step={c} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** 同一轮里连续的工具调用（spec §7.3）：运行中自动展开；结束后折叠成一行摘要，点开能看每一步。 */
export function StepGroup({ steps, live }: { steps: Step[]; live: boolean }) {
  const active = live && steps.some((s) => s.status === "running" || s.status === "awaiting");
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? active;
  const sum = summarizeSteps(steps);
  const stopped = steps.filter((s) => s.status === "stopped").length;

  if (!open) {
    const head = sum.failed || stopped ? `${sum.count} 个步骤` : `完成 ${sum.count} 个步骤`;
    const tail = [
      sum.names,
      sum.durationMs !== null ? formatDuration(sum.durationMs) : "",
      sum.failed ? `${sum.failed} 个失败` : "",
      stopped ? `${stopped} 个未完成` : "",
    ].filter(Boolean);
    return (
      <button
        type="button"
        aria-expanded={false}
        onClick={() => setExpanded(true)}
        className="-ml-1.5 inline-flex max-w-full items-center gap-2 self-start rounded-sm px-1.5 py-1 text-ui text-ink-3 outline-none transition-colors duration-120 hover:bg-hover hover:text-ink-2 focus-visible:shadow-focus"
      >
        <StatusDot status={sum.failed ? "error" : stopped ? "stopped" : "done"} />
        <span className="truncate">{[head, ...tail].join(" · ")}</span>
        <ChevronRight className="size-3.5 shrink-0" />
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {!active && (
        <button type="button" onClick={() => setExpanded(false)} className="self-start text-caption text-ink-3 hover:text-ink-2">
          收起步骤
        </button>
      )}
      <ul className="m-0 ml-2 flex list-none flex-col border-l border-border-strong p-0 pl-3.5">
        {steps.map((s) => (
          <StepRow key={s.id} step={s} />
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 6：实现 `src/features/conversation/ApprovalCard.tsx`**

```tsx
import { Fragment, useState } from "react";
import { AlertTriangle, Plus } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatJson } from "@/components/JsonView";
import { StatusPill } from "@/components/StatusPill";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { splitForwardedName } from "./labels";
import type { PendingApproval } from "./types";

export function splitApprovalName(name: string): { source: string | null; name: string } {
  const f = splitForwardedName(name);
  return f ? { source: f.agent, name: f.name } : { source: null, name };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function timeoutText(seconds: number) {
  return seconds < 120 ? `${seconds} 秒内未处理将自动拒绝` : `${Math.round(seconds / 60)} 分钟内未处理将自动拒绝`;
}

/** 审批卡（spec §7.4）：参数键值表 / 原始 JSON 切换，理由默认收起，标明子 Agent 来源；retry_after_interrupt 是结果未知的重试确认。 */
export function ApprovalCard({
  approval,
  timeoutSeconds,
  canEdit,
  onDecide,
}: {
  approval: PendingApproval;
  timeoutSeconds: number;
  canEdit: boolean;
  onDecide: (d: { approved: boolean; reason: string; alwaysAllow: boolean }) => Promise<void>;
}) {
  const retry = approval.reason === "retry_after_interrupt";
  const { source, name } = splitApprovalName(approval.name);
  const [raw, setRaw] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState<null | "allow" | "deny">(null);
  const entries = isPlainObject(approval.args) ? Object.entries(approval.args) : null;

  const decide = async (approved: boolean) => {
    setBusy(approved ? "allow" : "deny");
    try {
      await onDecide({ approved, reason: reason.trim(), alwaysAllow: approved && always && !retry && !!approval.tool });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-label={retry ? "上次执行结果未知，确认再执行一次？" : `需要你确认：${name}`}
      data-approval={approval.actionId}
      className={cn("flex flex-col gap-2.5 rounded-lg border px-4 py-3", retry ? "border-err-border bg-err-surface" : "border-warn-border bg-warn-surface")}
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className={cn("inline-flex size-5 items-center justify-center rounded-full", retry ? "bg-err-bg text-err-fg" : "bg-warn-bg text-warn-fg")}>
          <AlertTriangle className="size-3" />
        </span>
        <h3 className="m-0 text-ui font-semibold text-ink">{retry ? "上次执行结果未知，确认再执行一次？" : `需要你确认：${name}`}</h3>
        {source && (
          <StatusPill tone="warn" icon={null}>
            来自子 Agent · {source}
          </StatusPill>
        )}
      </header>
      {retry && (
        <>
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription>
              上次执行结果未知（服务中断{approval.interruptedAt ? `，${formatTime(approval.interruptedAt)}` : ""}）：这个工具用同样的参数执行到一半就中断了，可能已经生效。请先核实，确认要再执行一次吗？
            </AlertDescription>
          </Alert>
          <p className="m-0 text-ui text-ink-2">{name}</p>
        </>
      )}
      <div className="rounded-md border border-warn-border bg-surface">
        <div className="flex items-center border-b border-divider py-0.5 pr-1 pl-2.5 text-caption text-ink-3">
          <span>参数</span>
          {entries && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setRaw(!raw)}>
              {raw ? "键值视图" : "原始 JSON"}
            </Button>
          )}
        </div>
        {raw || !entries ? (
          <pre className="m-0 max-h-60 overflow-auto px-2.5 py-2 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{formatJson(approval.args)}</pre>
        ) : (
          <dl className="m-0 grid grid-cols-[minmax(80px,max-content)_1fr] gap-x-3 gap-y-1 px-2.5 py-2 text-caption">
            {entries.map(([k, v]) => (
              <Fragment key={k}>
                <dt className="font-mono text-ink-3">{k}</dt>
                <dd className="m-0 break-all text-ink">{typeof v === "string" ? v : JSON.stringify(v)}</dd>
              </Fragment>
            ))}
          </dl>
        )}
      </div>
      {canEdit ? (
        <>
          {reasonOpen ? (
            <Textarea
              rows={2}
              maxLength={500}
              value={reason}
              autoFocus
              aria-label="审批理由"
              placeholder="说明批准或拒绝的理由，模型会看到"
              onChange={(e) => setReason(e.target.value)}
            />
          ) : (
            <Button variant="ghost" size="sm" className="self-start" onClick={() => setReasonOpen(true)}>
              <Plus />
              附上理由（模型会看到）
            </Button>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {approval.tool && !retry && (
              <label className="flex items-center gap-2 text-caption text-ink-2">
                <Checkbox checked={always} onCheckedChange={(v) => setAlways(!!v)} />
                以后自动允许「{name}」
              </label>
            )}
            <span className="ml-auto text-caption text-ink-3">{timeoutText(timeoutSeconds)}</span>
            <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void decide(false)}>
              {busy === "deny" && <Spinner label="处理中" />}
              拒绝
            </Button>
            <Button size="sm" disabled={!!busy} onClick={() => void decide(true)}>
              {busy === "allow" && <Spinner label="处理中" />}
              {retry ? "确认再执行一次" : "允许执行"}
            </Button>
          </div>
        </>
      ) : (
        <p className="m-0 text-caption text-ink-3">查看者无法处理审批。</p>
      )}
    </section>
  );
}
```

- [ ] **Step 7：实现 `src/features/conversation/Notices.tsx` 与 `ArtifactCard.tsx`**

```tsx
// src/features/conversation/Notices.tsx
import { AlertTriangle, CircleAlert, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

export function NoticeLine({ tone, text }: { tone: "info" | "warn"; text: string }) {
  if (tone === "info")
    return (
      <div
        role="note"
        className="flex items-center gap-3 text-caption text-ink-4 before:flex-1 before:border-t before:border-dashed before:border-border-strong after:flex-1 after:border-t after:border-dashed after:border-border-strong"
      >
        {text}
      </div>
    );
  return (
    <div role="note" className="flex items-start gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

export function RunErrorItem({ message, onRetry, retryLabel = "重试" }: { message: string; onRetry?: () => void; retryLabel?: string }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-md border border-err-border bg-err-surface px-3 py-2 text-ui text-err-fg">
      <CircleAlert className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{message}</span>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <RotateCcw />
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
```

```tsx
// src/features/conversation/ArtifactCard.tsx
import { Button } from "@/components/ui/button";
import { formatKB } from "@/lib/format";
import { cn } from "@/lib/utils";

/** 会话里的资产卡片（spec §7.5）。缩略图是占位，不渲染 iframe。正在查看时用墨色描边，不用强调色。 */
export function ArtifactCard({
  title,
  bytes,
  saved,
  active = false,
  onOpen,
}: {
  title: string;
  bytes: number;
  saved: boolean;
  active?: boolean;
  onOpen: () => void;
}) {
  return (
    <div className={cn("flex max-w-md items-center gap-3 rounded-lg border bg-surface px-3 py-2.5", active ? "border-ink" : "border-border-soft")}>
      <span aria-hidden className="flex h-10 w-13 shrink-0 flex-col overflow-hidden rounded-sm border border-border-strong bg-surface-2">
        <span className="h-2.5 bg-selected" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-3">
          HTML 页面 · {formatKB(bytes)} · {active ? "正在查看" : saved ? "已保存到资产库" : "未保存"}
        </p>
      </div>
      <Button variant="secondary" size="sm" onClick={onOpen}>
        打开
      </Button>
    </div>
  );
}
```

- [ ] **Step 8：运行测试，确认通过，然后全量验证**

Run: `node --import tsx --test tests/conversation-components.test.ts && npm run check && npm test && npm run build`
Expected：全部通过。design-lint 规则 6 要求组件里不能出现自带调色板、自带字号、任意值圆角，如果被拦下，就按 token 修改。

- [ ] **Step 9：提交**

```bash
FILES="src/components/ui/segmented.tsx src/features/conversation/Messages.tsx src/features/conversation/Steps.tsx src/features/conversation/ApprovalCard.tsx src/features/conversation/Notices.tsx src/features/conversation/ArtifactCard.tsx tests/conversation-components.test.ts"
git add $FILES
git commit -m "feat(conversation): 消息、步骤时间线、审批卡、提示与资产卡片组件

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 8：资产沙箱组件、资产分栏、保存弹窗

**Files:**
- Create: `src/components/AssetFrame.tsx`, `src/features/conversation/ArtifactSplit.tsx`, `src/features/conversation/SaveArtifactDialog.tsx`
- Modify: `tests/design-lint.test.ts`（规则 5 的 `IFRAME_ALLOWED` 加入 `src/components/AssetFrame.tsx`；规则 6 的 `NEW_CODE` 显式清单加入 `src/components/AssetFrame.tsx`）
- Test: `tests/asset-frame.test.ts`

**Interfaces:**
- Consumes：`src/lib/artifact.ts` 的 `withCsp`；`src/components/common.tsx` 的 `Field`、`Pick`；`src/api.ts` 的 `post`、`put`。
- Produces：
  - `AssetFrame({ title, content, className? })`
  - `assetWindowHtml(title, content): string`
  - `openAssetWindow(title, content): void`
  - `downloadAsset(title, content): void`
  - 类型 `OpenArtifact = { title: string; content: string }`
  - `ArtifactSplit({ artifact: OpenArtifact; onClose; onSave?: () => void })`
  - `SaveArtifactDialog({ open, onClose, artifact: OpenArtifact, sessionArtifacts: Resource[], agentId, sessionId, onSaved: () => Promise<void> })`

- [ ] **Step 1：写失败测试 `tests/asset-frame.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssetFrame, assetWindowHtml } from "../src/components/AssetFrame.tsx";

const doc = `<!doctype html><html><head><title>t</title></head><body><script>parent.x=1</script>"quoted"</body></html>`;

test("AssetFrame：只给 allow-scripts，并在最前面插入 CSP", () => {
  const html = renderToStaticMarkup(h(AssetFrame, { title: "报告", content: doc }));
  assert.match(html, /sandbox="allow-scripts"/);
  assert.doesNotMatch(html, /allow-same-origin/);
  assert.match(html, /srcDoc="&lt;meta http-equiv=&quot;Content-Security-Policy&quot;|srcdoc="&lt;meta http-equiv=&quot;Content-Security-Policy&quot;/i);
});

test("新窗口打开：外层页面不执行资产脚本，资产放在同样沙箱的 iframe 里", () => {
  const w = assetWindowHtml('报告 "A"', doc);
  assert.match(w, /<iframe sandbox="allow-scripts" srcdoc="/);
  assert.doesNotMatch(w, /allow-same-origin/);
  // 资产里的 <script> 只以转义形式出现在 srcdoc 属性里，外层页面自身没有可执行的 <script>
  assert.doesNotMatch(w, /<script/i);
  assert.match(w, /&lt;script&gt;parent\.x=1&lt;\/script&gt;/);
  assert.match(w, /<title>报告 &quot;A&quot;<\/title>/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/asset-frame.test.ts`
Expected：FAIL，报错 Cannot find module。

- [ ] **Step 3：实现 `src/components/AssetFrame.tsx`**

```tsx
import { withCsp } from "@/lib/artifact";
import { cn } from "@/lib/utils";

/**
 * 资产 HTML 的唯一渲染出口（安全边界，tests/design-lint.test.ts 规则 5 守着）。
 * 只给 allow-scripts：资产里的脚本能运行，但运行在不透明源里，碰不到本站的 cookie、存储与接口；
 * 绝不能再加同源权限——两者同时给，iframe 里的脚本可以自己摘掉沙箱。
 * withCsp 把 CSP 插在文档最前面，外部脚本、样式、图片与网络请求一律被挡住。
 */
export function AssetFrame({ title, content, className }: { title: string; content: string; className?: string }) {
  return <iframe title={title} sandbox="allow-scripts" srcDoc={withCsp(content)} className={cn("block size-full border-0 bg-surface", className)} />;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * "新窗口打开"用的外层页面：自身没有任何脚本，只放一个同样沙箱的 iframe。
 * 不能直接打开资产自己的 blob URL——blob 页面继承本站 origin，资产脚本会拿到本站的存储。
 */
export function assetWindowHtml(title: string, content: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe sandbox="allow-scripts" srcdoc="${escapeHtml(withCsp(content))}"></iframe></body></html>`;
}

export function openAssetWindow(title: string, content: string) {
  const url = URL.createObjectURL(new Blob([assetWindowHtml(title, content)], { type: "text/html" }));
  window.open(url, "_blank", "noopener,noreferrer");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 下载原始 HTML（与旧 ArtifactPanel 一致：前端生成 Blob，文件名里的非法字符换成下划线）。 */
export function downloadAsset(title: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = (title.replace(/[^\w一-龥-]+/g, "_") || "asset") + ".html";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
```

- [ ] **Step 4：更新 `tests/design-lint.test.ts`**

1. 找到 `IFRAME_ALLOWED`，把 `"src/components/AssetFrame.tsx"` 加进去。
2. 找到规则 6 的新代码清单，也就是那组显式列出的 `src/components/*.tsx` 文件名，把 `AssetFrame` 加进去。
3. 这两处的写法都以文件里的现有写法为准。

Run: `node --import tsx --test tests/design-lint.test.ts`
Expected：PASS。

- [ ] **Step 5：实现 `src/features/conversation/ArtifactSplit.tsx`**

```tsx
import { useEffect, useState } from "react";
import { Download, ExternalLink, X } from "lucide-react";
import { AssetFrame, downloadAsset, openAssetWindow } from "@/components/AssetFrame";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";

export type OpenArtifact = { title: string; content: string };

/** 资产分栏（spec §7.5）：右侧打开，对话区收窄但仍可滚动和输入。Esc 关闭。 */
export function ArtifactSplit({ artifact, onClose, onSave }: { artifact: OpenArtifact; onClose: () => void; onSave?: () => void }) {
  const [view, setView] = useState<"preview" | "code">("preview");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside aria-label={`资产：${artifact.title}`} className="flex h-full min-w-0 flex-col border-l border-border-soft bg-surface">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-divider px-3">
        <h2 className="m-0 min-w-0 truncate text-ui font-semibold text-ink">{artifact.title}</h2>
        <Segmented
          aria-label="查看方式"
          value={view}
          onChange={setView}
          options={[
            { value: "preview", label: "预览" },
            { value: "code", label: "代码" },
          ]}
        />
        <span className="ml-auto" />
        <Button variant="ghost" size="sm" onClick={() => downloadAsset(artifact.title, artifact.content)}>
          <Download />
          下载
        </Button>
        <Button variant="ghost" size="sm" onClick={() => openAssetWindow(artifact.title, artifact.content)}>
          <ExternalLink />
          新窗口
        </Button>
        {onSave && (
          <Button size="sm" onClick={onSave}>
            保存到资产库
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="关闭资产" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="min-h-0 flex-1">
        {view === "preview" ? (
          <AssetFrame title={artifact.title} content={artifact.content} />
        ) : (
          <pre className="m-0 size-full overflow-auto bg-surface-2 p-4 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{artifact.content}</pre>
        )}
      </div>
    </aside>
  );
}
```

- [ ] **Step 6：实现 `src/features/conversation/SaveArtifactDialog.tsx`**

```tsx
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../shared/types";
import { Field, Pick } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { OpenArtifact } from "./ArtifactSplit";

/**
 * 保存到资产库（字段与逻辑同旧版，基线 §1）：本会话已有资产时才出现"保存方式"，
 * 可以新建，也可以"更新到「X」"（PUT，服务端存一个新版本）。归属由用户选，不自动猜。
 */
export function SaveArtifactDialog({
  open,
  onClose,
  artifact,
  sessionArtifacts,
  agentId,
  sessionId,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  artifact: OpenArtifact;
  sessionArtifacts: Resource[];
  agentId: string;
  sessionId: string;
  onSaved: () => Promise<void>;
}) {
  const [target, setTarget] = useState("new");
  const [name, setName] = useState(artifact.title);
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setTarget("new");
    setName(artifact.title);
    setDesc("");
  }, [open, artifact.title]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error("请输入资产名称");
      return;
    }
    setBusy(true);
    try {
      const body = {
        kind: "artifact",
        name: name.trim(),
        data: { format: "html", content: artifact.content, description: desc.trim(), agentId, sessionId },
      };
      if (target === "new") await post("/resources", body);
      else await put(`/resources/${target}`, body);
      toast.success(target === "new" ? "已保存到资产库" : "已保存为新版本");
      onClose();
      await onSaved().catch(() => {});
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>保存到资产库</DialogTitle>
          <DialogDescription>留存这份产出，之后可以在「资产库」里找到它。</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          {sessionArtifacts.length > 0 && (
            <Field label="保存方式">
              <Pick
                label="保存方式"
                value={target}
                onChange={setTarget}
                options={[{ value: "new", label: "新建资产" }, ...sessionArtifacts.map((r) => ({ value: r.id, label: `更新到「${r.name}」` }))]}
              />
            </Field>
          )}
          <Field label="名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="给这份资产起个名字" maxLength={80} />
          </Field>
          <Field label="描述" help="一句话说明它是什么，方便以后找到它。">
            <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="可留空" maxLength={500} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner label="保存中" />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 7：运行测试，确认通过，然后全量验证**

Run: `node --import tsx --test tests/asset-frame.test.ts tests/design-lint.test.ts && npm run check && npm test && npm run build`
Expected：全部通过。`tests/artifact-sandbox.test.ts` 用真实浏览器验证 `withCsp` 的沙箱边界，它应该继续通过，因为这里没有改动 `withCsp`。

- [ ] **Step 8：提交**

```bash
FILES="src/components/AssetFrame.tsx src/features/conversation/ArtifactSplit.tsx src/features/conversation/SaveArtifactDialog.tsx tests/asset-frame.test.ts tests/design-lint.test.ts"
git add $FILES
git commit -m "feat(conversation): 资产沙箱组件（含安全的新窗口打开）、资产分栏与保存弹窗

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 9：会话页（页头、内容区、滚动、审批提醒、资产分栏），接入 `#/c/:id`

**Files:**
- Create:
  - `src/app/agentInfo.ts`
  - `src/app/sessionActions.tsx`
  - `src/features/conversation/useToolLabeler.ts`
  - `src/features/conversation/stats.ts`
  - `src/features/conversation/useStickToBottom.ts`
  - `src/features/conversation/ConversationHeader.tsx`
  - `src/features/conversation/ConversationPage.tsx`
- Modify:
  - `src/app/SessionList.tsx`：行菜单、重命名、删除改用 `sessionActions`，行为不变；
  - `src/app/RouteView.tsx`：`chat` 路由改用 `ConversationPage`。
- Test: `tests/conversation-page.test.ts`，覆盖纯函数 `agentModelLabel`、`agentCapabilities`、`sessionStats`、`sessionTitle`。

**Interfaces:**
- Consumes：Task 4–8 的全部产出；M0 的 `sessionMenuActions`、`sessionActionDisabledReason`、`SessionAction`、`go`、`ConfirmDialog`、`StatusPill`、`AgentAvatar`、`EmptyState`，以及 Popover、DropdownMenu 等 ui 组件。
- Produces：
  - **`agentInfo.ts`**：
    - `agentModelLabel(agent: Resource<AgentConfig>, resources: Resource[]): string`
    - `agentCapabilities(agent): { skills: number; tools: number; mcps: number }`
    - `isDemoAgent(agent): boolean`
  - **`sessionActions.tsx`**：
    - `useSessionActions({ data, refresh, currentSessionId }): { run(action: SessionAction, s: Session): void; dialogs: ReactNode }`
    - `SessionActionItems({ session, role, onAction, exclude? }: { exclude?: SessionAction[] })`：渲染一组 `DropdownMenuItem`，其中"删除"前带分隔线，并处理禁用原因。
  - **`useToolLabeler.ts`**：`useToolLabeler(resources): Labeler`
  - **`stats.ts`**：
    - `sessionStats(runs: Run[]): { turns: number; toolCalls: number; tokens: number | null }`：只要有任一运行的 `mode === "live"`，就累加 token；否则 tokens 为 null。
    - `sessionTitle(fromBootstrap?: Session, loaded?: Session): string`
  - **`useStickToBottom.ts`**：`useStickToBottom(el: HTMLElement | null): { atBottom: boolean; scrollToBottom(): void }`
  - **`ConversationPage.tsx`**：`ConversationPage({ data, sessionId, refresh })`

- [ ] **Step 1：写失败测试 `tests/conversation-page.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { agentModelLabel, agentCapabilities, isDemoAgent } from "../src/app/agentInfo.ts";
import { sessionStats, sessionTitle } from "../src/features/conversation/stats.ts";

const provider = { id: "p1", kind: "provider", name: "团队默认模型", data: { model: "gpt-5" } } as any;
const agent = (data: any) => ({ id: "a", kind: "agent", name: "A", data }) as any;

test("agentModelLabel：演示模式、Agent 覆盖模型名、沿用连接的默认模型、都没有时", () => {
  assert.equal(agentModelLabel(agent({ providerId: "demo" }), [provider]), "演示模型");
  assert.equal(agentModelLabel(agent({ providerId: "p1", model: "gpt-5-mini" }), [provider]), "gpt-5-mini");
  assert.equal(agentModelLabel(agent({ providerId: "p1", model: "" }), [provider]), "gpt-5");
  assert.equal(agentModelLabel(agent({ providerId: "gone", model: "" }), [provider]), "模型未配置");
});

test("agentCapabilities 与 isDemoAgent（老数据缺字段按 0 处理）", () => {
  assert.deepEqual(agentCapabilities(agent({ skillIds: ["s"], toolIds: ["t1", "t2"] })), { skills: 1, tools: 2, mcps: 0 });
  assert.equal(isDemoAgent(agent({ providerId: "demo" })), true);
});

test("sessionStats：累计轮数与工具调用；只有存在真实模型运行时才统计 token", () => {
  const runs = [
    { turns: 3, toolCalls: 2, inputTokens: 0, outputTokens: 0, mode: "demo" },
    { turns: 1, toolCalls: 0, inputTokens: 100, outputTokens: 20, mode: "live" },
  ] as any;
  assert.deepEqual(sessionStats(runs), { turns: 4, toolCalls: 2, tokens: 120 });
  assert.deepEqual(sessionStats([runs[0]]), { turns: 3, toolCalls: 2, tokens: null });
});

test("sessionTitle：以 bootstrap 里的会话为准（侧栏改名、自动命名后会话页跟着变）", () => {
  assert.equal(sessionTitle({ name: "新名字" } as any, { name: "旧名字" } as any), "新名字");
  assert.equal(sessionTitle(undefined, { name: "旧名字" } as any), "旧名字");
  assert.equal(sessionTitle(undefined, undefined), "会话");
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/conversation-page.test.ts`
Expected：FAIL，报错 Cannot find module。

- [ ] **Step 3：实现 `src/app/agentInfo.ts` 与 `src/features/conversation/stats.ts`**

```ts
// src/app/agentInfo.ts
import type { AgentConfig, Resource } from "../../shared/types";

/** 模型标签（基线 §2）：演示模式 → "演示模型"；否则依次取 Agent 覆盖的模型名、连接的默认模型、"模型未配置"。 */
export function agentModelLabel(agent: Resource<AgentConfig>, resources: Resource[]): string {
  const d = agent.data ?? ({} as AgentConfig);
  if (d.providerId === "demo") return "演示模型";
  const provider = resources.find((r) => r.kind === "provider" && r.id === d.providerId);
  return d.model || (provider?.data as { model?: string } | undefined)?.model || "模型未配置";
}

export function agentCapabilities(agent: Resource<AgentConfig>) {
  const d = (agent.data ?? {}) as Partial<AgentConfig>;
  return { skills: d.skillIds?.length ?? 0, tools: d.toolIds?.length ?? 0, mcps: d.mcpIds?.length ?? 0 };
}

export const isDemoAgent = (agent: Resource<AgentConfig>) => agent.data?.providerId === "demo";
```

```ts
// src/features/conversation/stats.ts
import type { Run, Session } from "../../../shared/types";

/** 页头统计是整场会话的累计值（spec §7.1）；只有存在真实模型运行时才显示 token，不显示成本。 */
export function sessionStats(runs: Run[]) {
  const live = runs.some((r) => r.mode === "live");
  return {
    turns: runs.reduce((a, r) => a + (r.turns || 0), 0),
    toolCalls: runs.reduce((a, r) => a + (r.toolCalls || 0), 0),
    tokens: live ? runs.reduce((a, r) => a + (r.inputTokens || 0) + (r.outputTokens || 0), 0) : null,
  };
}

/** 标题以 bootstrap 为准：侧栏改名、自动命名后，bootstrap 刷新即生效；会话页自己加载的那份只作兜底。 */
export const sessionTitle = (fromBootstrap?: Session, loaded?: Session) => fromBootstrap?.name ?? loaded?.name ?? "会话";
```

- [ ] **Step 4：运行，确认通过**

Run: `node --import tsx --test tests/conversation-page.test.ts`
Expected：全部 PASS。

- [ ] **Step 5：抽出 `src/app/sessionActions.tsx`，并让 `SessionList.tsx` 改用它**

先读 `src/app/SessionList.tsx` 的当前实现，里面有 `run`、`RenameDialog`、删除确认、删除标题的 ref（M0 的 F1 和 F5.4），以及行菜单的渲染。把这些**原样**搬进 `src/app/sessionActions.tsx`，对外只暴露两个东西：

```tsx
export function useSessionActions(opts: { data: Bootstrap; refresh: () => Promise<void>; currentSessionId: string | null }): {
  run: (action: SessionAction, s: Session) => void;
  dialogs: ReactNode; // RenameDialog + 删除 ConfirmDialog，调用方把它渲染在任意位置
};

export function SessionActionItems(props: {
  session: Session;
  role: Role;
  onAction: (a: SessionAction) => void;
  exclude?: SessionAction[];
}): JSX.Element; // 一组 DropdownMenuItem（含图标、禁用原因 Tooltip，"删除"前有分隔线），供行菜单与会话页页头的 ⋯ 菜单复用
```

`SessionList.tsx` 改为：

```tsx
const { run, dialogs } = useSessionActions({ data, refresh, currentSessionId: currentId });
```

行菜单里原来的 items 换成 `<SessionActionItems session={s} role={data.workspace.role} onAction={(a) => run(a, s)} />`，在列表末尾渲染 `{dialogs}`。

行为必须完全不变，特别是：
- 删除后，先跳转（如果删的是当前会话）再刷新；
- 刷新失败时，不能报成删除失败；
- 删除确认的文案不变；
- 关闭动画期间标题不闪烁。

`tests/app-shell.test.ts` 里如果有断言依赖 SessionList 的内部结构，保持它们通过；需要更新 import 路径时，只改 import，不改断言。

- [ ] **Step 6：实现 `useToolLabeler.ts` 与 `useStickToBottom.ts`**

```ts
// src/features/conversation/useToolLabeler.ts
import { useEffect, useMemo, useState } from "react";
import type { Resource } from "../../../shared/types";
import { buildMcpNameMap, createLabeler, type Labeler } from "./labels";

/** MCP 工具名需要异步算 SHA-256；算出来之前先按内部名显示，算完自动刷新。 */
export function useToolLabeler(resources: Resource[]): Labeler {
  const [mcp, setMcp] = useState<Map<string, string>>(() => new Map());
  const key = resources
    .filter((r) => r.kind === "mcp")
    .map((r) => `${r.id}:${r.updatedAt}`)
    .join("|");
  useEffect(() => {
    let live = true;
    void buildMcpNameMap(resources).then((m) => live && setMcp(m));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 MCP 资源变化时重算
  }, [key]);
  return useMemo(() => createLabeler(resources, mcp), [resources, mcp]);
}
```

```ts
// src/features/conversation/useStickToBottom.ts
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * 流式输出时跟随到底部（从旧 Conversations.tsx 的 StickToBottom 搬来，阈值 64px）：
 * 只有用户主动往上翻离开底部才停止跟随；内容变化（每次渲染）一律贴底。
 * 接收元素本身而不是 ref：滚动容器在加载完成后才挂载。
 */
export function useStickToBottom(el: HTMLElement | null) {
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  useEffect(() => {
    if (!el) return;
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
      stick.current = near;
      setAtBottom(near);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [el]);
  useLayoutEffect(() => {
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const scrollToBottom = useCallback(() => {
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [el]);
  return { atBottom, scrollToBottom };
}
```

- [ ] **Step 7：实现 `src/features/conversation/ConversationHeader.tsx`**

```tsx
import { useState, type ReactNode } from "react";
import { Archive, ChevronDown, FlaskConical, Pencil } from "lucide-react";
import type { AgentConfig, Bootstrap, Resource, Run, Session } from "../../../shared/types";
import { AgentAvatar } from "@/components/AgentAvatar";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { agentCapabilities, agentModelLabel } from "@/app/agentInfo";
import { go } from "@/app/useRoute";
import { formatTokens } from "@/lib/format";
import { sessionStats } from "./stats";

/** 会话页头（spec §7.1）：标题点击就地改名、Agent 胶囊（小卡片）、演示与归档标签、累计统计、⋯ 菜单。 */
export function ConversationHeader({
  title,
  session,
  agent,
  data,
  runs,
  canEdit,
  onRename,
  menu,
}: {
  title: string;
  session: Session;
  agent?: Resource<AgentConfig>;
  data: Bootstrap;
  runs: Run[];
  canEdit: boolean;
  onRename: (name: string) => Promise<void>;
  menu: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const stats = sessionStats(runs);
  const commit = async () => {
    const v = value.trim();
    setEditing(false);
    if (v && v !== title) await onRename(v);
  };
  return (
    <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-divider px-5">
      {editing ? (
        <Input
          autoFocus
          value={value}
          maxLength={120}
          aria-label="会话名称"
          className="h-7 max-w-md"
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void commit();
            }
            if (e.key === "Escape") {
              setEditing(false);
              setValue(title);
            }
          }}
        />
      ) : (
        <button
          type="button"
          disabled={!canEdit}
          title={canEdit ? "点击改名" : undefined}
          onClick={() => {
            setValue(title);
            setEditing(true);
          }}
          className="min-w-0 truncate rounded-sm px-1 text-ui font-semibold text-ink outline-none enabled:hover:bg-hover focus-visible:shadow-focus"
        >
          {title}
        </button>
      )}
      {agent && <AgentChip agent={agent} data={data} canEdit={canEdit} />}
      {agent?.data.providerId === "demo" && (
        <StatusPill tone="neutral" icon={FlaskConical}>
          演示
        </StatusPill>
      )}
      {!!session.archived && (
        <StatusPill tone="neutral" icon={Archive}>
          已归档
        </StatusPill>
      )}
      <span className="ml-auto shrink-0 font-mono text-caption text-ink-3">
        {stats.turns} 轮 · {stats.toolCalls} 次工具{stats.tokens !== null ? ` · ${formatTokens(stats.tokens)} tokens` : ""}
      </span>
      {menu}
    </header>
  );
}

function AgentChip({ agent, data, canEdit }: { agent: Resource<AgentConfig>; data: Bootstrap; canEdit: boolean }) {
  const caps = agentCapabilities(agent);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border-strong bg-surface py-0.5 pr-2 pl-0.5 text-caption text-ink-2 outline-none transition-colors duration-120 hover:bg-hover focus-visible:shadow-focus"
        >
          <AgentAvatar color={agent.data.color} size="xs" />
          {agent.name}
          <ChevronDown className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <AgentAvatar color={agent.data.color} size="sm" />
          <p className="m-0 font-serif text-heading font-semibold text-ink">{agent.name}</p>
        </div>
        {agent.data.description && <p className="m-0 text-ui text-ink-2">{agent.data.description}</p>}
        <p className="m-0 text-caption text-ink-3">
          {agentModelLabel(agent, data.resources)} · {caps.skills} 个技能 · {caps.tools} 个工具 · {caps.mcps} 个 MCP
        </p>
        {canEdit && (
          <Button variant="secondary" size="sm" className="self-start" onClick={() => go({ name: "agent", agentId: agent.id })}>
            <Pencil />
            编辑 Agent
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
```

- [ ] **Step 8：实现 `src/features/conversation/ConversationPage.tsx`**

```tsx
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, MessageSquareOff, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { patch, post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { go } from "@/app/useRoute";
import { detectArtifact } from "@/lib/artifact";
import { ApprovalCard } from "./ApprovalCard";
import { ArtifactCard } from "./ArtifactCard";
import { ArtifactSplit, type OpenArtifact } from "./ArtifactSplit";
import { Composer } from "./Composer";
import { composerMode } from "./composer";
import { ConversationHeader } from "./ConversationHeader";
import { AgentByline, AssistantText, Thinking, UserMessage } from "./Messages";
import { buildTurns, stepArtifactIds } from "./model";
import { NoticeLine, RunErrorItem } from "./Notices";
import { takeOutbox } from "./outbox";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { sessionTitle } from "./stats";
import { StepGroup } from "./Steps";
import type { PendingApproval, Turn } from "./types";
import { useRunStream, type SessionDetail } from "./useRunStream";
import { useStickToBottom } from "./useStickToBottom";
import { useToolLabeler } from "./useToolLabeler";

const bytesOf = (s: string) => new Blob([s]).size;

export function ConversationPage({ data, sessionId, refresh }: { data: Bootstrap; sessionId: string; refresh: () => Promise<void> }) {
  const canEdit = data.workspace.role !== "viewer";
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState<OpenArtifact | null>(null);
  const [saving, setSaving] = useState(false);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const label = useToolLabeler(data.resources);
  const actions = useSessionActions({ data, refresh, currentSessionId: sessionId });
  const quietRefresh = useCallback(() => void refresh().catch(() => {}), [refresh]);

  const stream = useRunStream({
    sessionId,
    onFinished: () => {
      void stream.reload().then(setDetail).catch(() => {});
      quietRefresh();
    },
    onArtifactCreated: quietRefresh,
  });
  const { live } = stream;

  const doSend = useCallback(
    async (input: string) => {
      setSending(true);
      const ok = await stream.send(input);
      setSending(false);
      if (ok) {
        setDraft("");
        quietRefresh();
      }
    },
    [stream, quietRefresh],
  );

  useEffect(() => {
    let cancelled = false;
    stream
      .load()
      .then(async (d) => {
        if (cancelled) return;
        setDetail(d);
        const pending = takeOutbox(sessionId);
        if (pending && !d.session.activeRun && d.messages.length === 0) await doSend(pending);
      })
      .catch((e) => {
        if (cancelled) return;
        if ((e as { status?: number }).status === 404) setNotFound(true);
        else toast.error((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每个会话只加载一次（RouteView 以 sessionId 为 key）
  }, [sessionId]);

  const turns = useMemo(
    () =>
      buildTurns({
        messages: live.messages,
        running: live.running,
        partial: live.partial,
        tools: live.tools,
        approvals: live.approvals,
        notices: live.notices,
        error: live.error,
        errorKind: live.errorKind,
        pendingUser: live.pendingUser,
        label,
      }),
    [live, label],
  );
  const { atBottom, scrollToBottom } = useStickToBottom(scrollEl);
  const approvalInView = useApprovalInView(scrollEl, live.approvals.length, turns);

  if (notFound)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState icon={MessageSquareOff} title="会话不存在" description="它可能已被删除。" action={<Button onClick={() => go({ name: "home" })}>返回首页</Button>} />
      </div>
    );
  if (!detail)
    return (
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-6 py-10">
        <Skeleton className="ml-auto h-9 w-2/5" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-20 w-full" />
      </div>
    );

  const bootSession = data.sessions.find((s) => s.id === sessionId);
  const session: Session = { ...detail.session, ...(bootSession ? { name: bootSession.name, archived: bootSession.archived } : {}) };
  const agent = data.resources.find((r) => r.id === session.agentId) as Resource<AgentConfig> | undefined;
  const agentOf = (id: string) => data.resources.find((r) => r.id === id) as Resource<AgentConfig> | undefined;
  const sessionArtifacts = data.resources.filter((r) => r.kind === "artifact" && (r.data as { sessionId?: string })?.sessionId === sessionId);
  const byId = new Map(sessionArtifacts.map((r) => [r.id, r]));
  const referenced = stepArtifactIds(turns);
  const inMessages = new Set<string>();
  for (const t of turns) for (const i of t.items) if (i.type === "text" && !i.streaming) { const a = detectArtifact(i.markdown); if (a) inMessages.add(a.content); }
  const orphans = sessionArtifacts.filter((r) => !referenced.has(r.id) && !inMessages.has((r.data as { content: string }).content));
  const isSaved = (content: string) => sessionArtifacts.some((r) => (r.data as { content: string }).content === content);

  const last = turns.at(-1);
  const busy =
    !!live.partial ||
    live.approvals.length > 0 ||
    !!last?.items.some((i) => i.type === "steps" && i.steps.some((s) => s.status === "running" || s.status === "awaiting"));
  const mode = composerMode({ draft, running: live.running, sending, archived: !!session.archived, canEdit });
  const retry = canEdit && live.lastInput && !live.running && !sending ? () => void doSend(live.lastInput!) : undefined;

  const decide = (a: PendingApproval) => async (d: { approved: boolean; reason: string; alwaysAllow: boolean }) => {
    try {
      if (d.alwaysAllow && a.tool) await post(`/agents/${a.agentId}/auto-approve`, { tool: a.tool, enabled: true });
      await post(`/actions/${a.actionId}/decision`, { approved: d.approved, reason: d.reason });
      stream.dismissApproval(a.actionId);
    } catch (e) {
      // 409：该审批已经处理或过期（例如等待超时后被自动拒绝，超时不会发 approval_decided）——移除卡片
      if ((e as { status?: number }).status === 409) stream.dismissApproval(a.actionId);
      toast.error((e as Error).message);
    }
  };
  const card = (title: string, content: string, key: string) => (
    <ArtifactCard key={key} title={title} bytes={bytesOf(content)} saved={isSaved(content)} active={open?.content === content} onOpen={() => setOpen({ title, content })} />
  );

  const renderTurn = (t: Turn) => (
    <section key={t.id} className="flex flex-col gap-3">
      {t.user && <UserMessage text={t.user.text} createdAt={t.user.createdAt} />}
      {t.items.length > 0 && agent && <AgentByline name={agent.name} color={agent.data.color} />}
      {t.items.map((i) => {
        switch (i.type) {
          case "steps":
            return (
              <Fragment key={i.id}>
                <StepGroup steps={i.steps} live={t.running} />
                {i.steps
                  .filter((s) => s.artifactId)
                  .map((s) => {
                    const r = byId.get(s.artifactId!);
                    return r ? card(r.name, (r.data as { content: string }).content, `${i.id}-${s.id}`) : <p key={s.id} className="m-0 text-caption text-ink-3">资产已创建，正在载入…</p>;
                  })}
              </Fragment>
            );
          case "text": {
            const art = i.streaming ? null : detectArtifact(i.markdown);
            return (
              <Fragment key={i.id}>
                <AssistantText markdown={i.markdown} streaming={i.streaming} tokens={i.tokens} createdAt={i.createdAt} showTokens={canEdit} />
                {art && card(art.title, art.content, `${i.id}-art`)}
              </Fragment>
            );
          }
          case "approvals":
            return i.approvals.map((a) => (
              <ApprovalCard key={a.actionId} approval={a} timeoutSeconds={agentOf(a.agentId)?.data.approvalTimeoutSeconds ?? 300} canEdit={canEdit} onDecide={decide(a)} />
            ));
          case "notice":
            return <NoticeLine key={i.id} tone={i.tone} text={i.text} />;
          case "error":
            return i.kind === "stream" ? (
              <RunErrorItem key={i.id} message={i.message} retryLabel="重新连接" onRetry={() => void stream.load().then(setDetail).catch(() => {})} />
            ) : (
              <RunErrorItem key={i.id} message={i.message} onRetry={retry} />
            );
        }
      })}
    </section>
  );

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col">
        <ConversationHeader
          title={sessionTitle(bootSession, detail.session)}
          session={session}
          agent={agent}
          data={data}
          runs={detail.runs}
          canEdit={canEdit}
          onRename={async (name) => {
            try {
              await patch(`/sessions/${sessionId}`, { name });
              quietRefresh();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
          menu={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="会话操作">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <SessionActionItems session={{ ...session, activeRun: live.running ? live.runId : null }} role={data.workspace.role} exclude={["rename"]} onAction={(a) => actions.run(a, session)} />
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
        <div ref={setScrollEl} className="relative min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-6 py-6">
            {turns.map(renderTurn)}
            {orphans.map((r) => card(r.name, (r.data as { content: string }).content, r.id))}
            {live.running && !busy && <Thinking />}
            {!turns.length && !live.running && (
              <EmptyState compact title={agent ? `和${agent.name}开始对话` : "开始对话"} description={agent?.data.description || undefined} />
            )}
          </div>
        </div>
        <div className="relative shrink-0 px-6 pb-4">
          {!atBottom && (
            <Button variant="secondary" size="sm" className="absolute -top-10 left-1/2 -translate-x-1/2" onClick={scrollToBottom}>
              <ArrowDown />
              回到最新
            </Button>
          )}
          <div className="mx-auto w-full max-w-[720px]">
            {live.approvals.length > 0 && !approvalInView && (
              <button
                type="button"
                onClick={() => scrollEl?.querySelector("[data-approval]")?.scrollIntoView({ behavior: "smooth", block: "center" })}
                className="mb-2 flex w-full items-center gap-2 rounded-md bg-warn-bg px-3 py-1.5 text-left text-caption text-warn-fg"
              >
                <AlertTriangle className="size-3.5" />
                有 {live.approvals.length} 个操作等你确认
                <ArrowDown className="ml-auto size-3.5" />
              </button>
            )}
            <Composer
              value={draft}
              onChange={setDraft}
              mode={mode}
              placeholder={live.running ? "Agent 运行中，可以补充要求…" : `回复${agent?.name ?? "Agent"}…`}
              readonlyText="你是查看者，无法发送消息"
              onSend={() => void doSend(draft.trim())}
              onSteer={async (m) => {
                if (await stream.steer(draft.trim(), m)) setDraft("");
              }}
              onStop={() => void stream.stop()}
              onUnarchive={canEdit ? () => actions.run("unarchive", session) : undefined}
            />
          </div>
        </div>
      </section>
      {open && (
        <div className="w-[56%] max-w-[960px] shrink-0">
          <ArtifactSplit artifact={open} onClose={() => setOpen(null)} onSave={canEdit ? () => setSaving(true) : undefined} />
        </div>
      )}
      {open && (
        <SaveArtifactDialog
          open={saving}
          onClose={() => setSaving(false)}
          artifact={open}
          sessionArtifacts={sessionArtifacts}
          agentId={session.agentId}
          sessionId={sessionId}
          onSaved={refresh}
        />
      )}
      {actions.dialogs}
    </div>
  );
}

/** 审批卡是否有至少一张在可视范围内（spec §7.4：卡片滚出视野时，composer 上方出现提示条）。 */
function useApprovalInView(root: HTMLElement | null, count: number, deps: unknown) {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (!root || !count) {
      setInView(true);
      return;
    }
    const els = root.querySelectorAll("[data-approval]");
    if (!els.length) return;
    const seen = new Set<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) e.isIntersecting ? seen.add(e.target) : seen.delete(e.target);
        setInView(seen.size > 0);
      },
      { root },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [root, count, deps]);
  return inView;
}
```

说明：
- `-top-10`、`w-[56%]`、`max-w-[720px]`、`max-w-[960px]` 都是尺寸类的任意值，不受规则 6 限制。
- 如果 `DropdownMenuItem` 渲染在 `SessionActionItems` 里时，TypeScript 对 `exclude` 等类型报错，按 Step 5 的接口修正。
- 被取消归档之后，composer 会随 bootstrap 刷新自动恢复成可输入的状态，不需要额外处理。
- Task 4 和 Task 5 的第 1 轮修复之后：`BuildInput` 多了 `pendingUser`，`LiveState` 多了 `pendingUser` 和 `epoch`，`dismissApproval` 改走一个专门的 action。本页只需要把 `live.pendingUser` 传给 buildTurns（上面的代码已经这样写了）。另外，审批决策返回 409 时，也要移除对应的卡片。

- [ ] **Step 9：修改 `src/app/RouteView.tsx`，让 `chat` 路由改用新会话页**

```tsx
    case "chat":
      return <ConversationPage key={route.sessionId} data={data} sessionId={route.sessionId} refresh={refresh} />;
```

新页面不包 `legacy(...)`。在文件顶部加上 `import { ConversationPage } from "@/features/conversation/ConversationPage";`。`home` 和 `sessions` 这两个路由暂时仍然走旧页面，Task 10 和 Task 11 再替换。

- [ ] **Step 10：全量验证，并在浏览器里实跑**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。

然后在备用端口起一个生产构建：`PORT=3331 DATA_DIR=$(mktemp -d) node dist/server.js --production`，放到后台运行，结束后停掉。这时首页还是旧页面，所以按下面的步骤走：

1. 用 API 或旧页面新建一个会话；
2. 打开 `#/c/<id>`，发送"诊断一下本周落地页"；
3. 确认看到：用户消息靠右、步骤时间线在运行中展开、最终回复是 Markdown 表格、刷新页面后步骤折叠成摘要；
4. 点开摘要，再点开一个步骤，能看到参数和结果；
5. 页头能就地改名，改完侧栏同步；
6. ⋯ 菜单里的归档可用，归档后 composer 变成"此会话已归档"横条；
7. 把种子里"示例营销指标"工具的 `approval` 改成 `true`（`PUT /api/resources/:id`），再发一轮：出现审批卡 → 刷新页面，审批卡仍然在 → 点允许后运行继续完成；
8. 用 `POST /api/resources` 建一个 `sessionId` 指向这个会话的 artifact：刷新后会话末尾出现资产卡片，点开是分栏，"新窗口"能打开，"保存到资产库"弹窗可用。

脚本和截图放在 `/tmp`，截图路径写进报告。

- [ ] **Step 11：提交**

```bash
FILES="src/app/agentInfo.ts src/app/sessionActions.tsx src/app/SessionList.tsx src/app/RouteView.tsx src/features/conversation/useToolLabeler.ts src/features/conversation/stats.ts src/features/conversation/useStickToBottom.ts src/features/conversation/ConversationHeader.tsx src/features/conversation/ConversationPage.tsx tests/conversation-page.test.ts"
git add $FILES
git commit -m "feat(conversation): 新会话页——步骤时间线、审批卡、资产分栏、就地改名，接入 #/c/:id

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 10：首页（新对话），接入 `#/`

**Files:**
- Create: `src/features/home/greeting.ts`, `src/features/home/lastAgent.ts`, `src/features/home/AgentPicker.tsx`, `src/features/home/HomePage.tsx`
- Modify: `src/app/RouteView.tsx`（`home` 路由改用 `HomePage`）
- Test: `tests/home.test.ts`

**Interfaces:**
- Produces：
  - `greeting(d: Date): "上午好" | "下午好" | "晚上好"`，按小时划分：5–11 点上午，12–17 点下午，其余晚上。
  - `readLastAgent(ws): string | null`、`writeLastAgent(ws, id): void`，localStorage 的 key 是 `pi-last-agent:<workspaceId>`。
  - `pickAgent(agents, { routeAgentId?, lastAgentId? }): Resource | undefined`，优先级依次是：路由参数 → 上次用的 → 第一个"就绪"的 → 第一个。
  - `HomePage({ data, agentId?, refresh })`。

- [ ] **Step 1：写失败测试 `tests/home.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { greeting } from "../src/features/home/greeting.ts";
import { pickAgent } from "../src/features/home/lastAgent.ts";

const at = (h: number) => new Date(2026, 8, 29, h, 0, 0);

test("greeting：上午 / 下午 / 晚上", () => {
  assert.equal(greeting(at(5)), "上午好");
  assert.equal(greeting(at(11)), "上午好");
  assert.equal(greeting(at(12)), "下午好");
  assert.equal(greeting(at(17)), "下午好");
  assert.equal(greeting(at(18)), "晚上好");
  assert.equal(greeting(at(2)), "晚上好");
});

const a = (id: string, status = "draft") => ({ id, kind: "agent", name: id, data: { status } }) as any;
const agents = [a("draft1"), a("ready1", "ready"), a("ready2", "ready")];

test("pickAgent：优先用路由参数，其次上次用的，再其次第一个就绪的，最后第一个", () => {
  assert.equal(pickAgent(agents, { routeAgentId: "ready2", lastAgentId: "draft1" })?.id, "ready2");
  assert.equal(pickAgent(agents, { routeAgentId: "missing", lastAgentId: "draft1" })?.id, "draft1");
  assert.equal(pickAgent(agents, { lastAgentId: "gone" })?.id, "ready1");
  assert.equal(pickAgent([a("x"), a("y")], {})?.id, "x");
  assert.equal(pickAgent([], {}), undefined);
});
```

- [ ] **Step 2：运行，确认失败，然后实现 `greeting.ts` 与 `lastAgent.ts`**

Run: `node --import tsx --test tests/home.test.ts` → Expected：FAIL，报错 Cannot find module。

```ts
// src/features/home/greeting.ts
export function greeting(d: Date): "上午好" | "下午好" | "晚上好" {
  const h = d.getHours();
  if (h >= 5 && h < 12) return "上午好";
  if (h >= 12 && h < 18) return "下午好";
  return "晚上好";
}
```

```ts
// src/features/home/lastAgent.ts
import type { Resource } from "../../../shared/types";

const key = (ws: string) => `pi-last-agent:${ws}`;
export function readLastAgent(ws: string): string | null {
  try {
    return localStorage.getItem(key(ws));
  } catch {
    return null;
  }
}
export function writeLastAgent(ws: string, id: string) {
  try {
    localStorage.setItem(key(ws), id);
  } catch {
    // 无痕模式等场景写不进去就算了
  }
}

/** 首页默认选中的 Agent（spec §6）：?agent= 参数 → 上次用过的（按工作空间记）→ 第一个"就绪"的 → 第一个。 */
export function pickAgent(agents: Resource[], opts: { routeAgentId?: string; lastAgentId?: string | null }): Resource | undefined {
  const byId = (id?: string | null) => (id ? agents.find((x) => x.id === id) : undefined);
  return byId(opts.routeAgentId) ?? byId(opts.lastAgentId) ?? agents.find((x) => (x.data as { status?: string })?.status === "ready") ?? agents[0];
}
```

Run: `node --import tsx --test tests/home.test.ts` → Expected：PASS。

- [ ] **Step 3：实现 `src/features/home/AgentPicker.tsx`**

```tsx
import { Check, ChevronDown } from "lucide-react";
import type { AgentConfig, Resource } from "../../../shared/types";
import { AgentAvatar } from "@/components/AgentAvatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { agentModelLabel } from "@/app/agentInfo";

export function AgentPicker({
  agents,
  value,
  resources,
  onChange,
}: {
  agents: Resource<AgentConfig>[];
  value?: Resource<AgentConfig>;
  resources: Resource[];
  onChange: (id: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="选择 Agent"
          className="inline-flex max-w-56 shrink-0 items-center gap-1.5 rounded-full border border-border-strong bg-surface py-0.5 pr-2.5 pl-0.5 text-caption text-ink-2 outline-none transition-colors duration-120 hover:bg-hover focus-visible:shadow-focus"
        >
          <AgentAvatar color={value?.data.color} size="xs" />
          <span className="truncate">{value?.name ?? "选择 Agent"}</span>
          <ChevronDown className="size-3 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-72">
        <DropdownMenuLabel>选择负责这次任务的 Agent</DropdownMenuLabel>
        {agents.map((a) => (
          <DropdownMenuItem key={a.id} onSelect={() => onChange(a.id)}>
            <AgentAvatar color={a.data.color} size="xs" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{a.name}</span>
              <span className="truncate text-caption text-ink-3">{agentModelLabel(a, resources)}</span>
            </span>
            {a.id === value?.id && <Check className="size-4 text-ink" aria-label="当前" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
```

- [ ] **Step 4：实现 `src/features/home/HomePage.tsx`**

```tsx
import { useEffect, useState } from "react";
import { Bot } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { agentCapabilities, agentModelLabel } from "@/app/agentInfo";
import { go } from "@/app/useRoute";
import { Composer } from "@/features/conversation/Composer";
import { setOutbox } from "@/features/conversation/outbox";
import { AgentPicker } from "./AgentPicker";
import { greeting } from "./greeting";
import { pickAgent, readLastAgent, writeLastAgent } from "./lastAgent";

/**
 * 首页 / 新对话（spec §6）。发送 = 先建会话 → 输入放进 outbox → 跳到会话页，由会话页真正发起运行；
 * 第一次运行失败时错误与重试在会话页原地显示，输入不丢。
 */
export function HomePage({ data, agentId, refresh }: { data: Bootstrap; agentId?: string; refresh: () => Promise<void> }) {
  const ws = data.workspace.id;
  const canEdit = data.workspace.role !== "viewer";
  const agents = data.resources.filter((r) => r.kind === "agent") as Resource<AgentConfig>[];
  const [chosen, setChosen] = useState<string | undefined>(() => pickAgent(agents, { routeAgentId: agentId, lastAgentId: readLastAgent(ws) })?.id);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (agentId && agents.some((a) => a.id === agentId)) setChosen(agentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应路由参数变化
  }, [agentId]);
  const agent = (agents.find((a) => a.id === chosen) ?? pickAgent(agents, { lastAgentId: readLastAgent(ws) })) as Resource<AgentConfig> | undefined;

  const choose = (id: string) => {
    setChosen(id);
    writeLastAgent(ws, id);
  };
  const send = async () => {
    const input = draft.trim();
    if (!input || !agent || busy) return;
    setBusy(true);
    try {
      const s = await post<Session>("/sessions", { agentId: agent.id });
      writeLastAgent(ws, agent.id);
      setOutbox(s.id, input);
      go({ name: "chat", sessionId: s.id });
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(`新建会话失败：${(e as Error).message}`);
      setBusy(false);
    }
  };

  if (!agents.length)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {canEdit ? (
          <EmptyState icon={Bot} title="先创建一个 Agent" description="Agent 决定了由谁来完成对话：它的职责、能用的技能和工具。" action={<Button onClick={() => go({ name: "agent", agentId: "new" })}>新建 Agent</Button>} />
        ) : (
          <EmptyState icon={Bot} title="这个工作空间还没有 Agent" description="请联系工作空间所有者创建。" />
        )}
      </div>
    );

  const caps = agent ? agentCapabilities(agent) : null;
  const starters = (agent?.data.starters ?? []).slice(0, 4);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pb-16">
      <div className="mt-[18vh] flex w-full max-w-[640px] flex-col gap-4">
        <div className="text-center">
          <h1 className="m-0 font-serif text-display font-medium text-ink">
            {greeting(new Date())}，{data.user.name}
          </h1>
          <p className="mt-2 mb-0 text-body text-ink-3">选一个 Agent，告诉它你想完成什么。</p>
        </div>
        <Composer
          value={draft}
          onChange={setDraft}
          mode={!canEdit ? "readonly" : busy ? "sending" : "idle"}
          placeholder="今天想让 Agent 帮你做什么？"
          readonlyText="你是查看者，无法发起会话"
          onSend={() => void send()}
          onSteer={() => {}}
          onStop={() => {}}
          hint={null}
          autoFocus
          leading={
            <>
              <AgentPicker agents={agents} value={agent} resources={data.resources} onChange={choose} />
              {agent && caps && (
                <span className="min-w-0 truncate text-caption text-ink-3">
                  · {agentModelLabel(agent, data.resources)} · 可用 {caps.skills} 个技能、{caps.tools + caps.mcps} 个工具
                </span>
              )}
            </>
          }
        />
        {canEdit && starters.length > 0 && agent && (
          <div className="grid grid-cols-2 gap-2">
            {starters.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setDraft(s)}
                className="rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-120 hover:bg-hover focus-visible:shadow-focus"
              >
                <span className="line-clamp-2 text-ui text-ink-2">{s}</span>
                <span className="mt-0.5 block text-caption text-ink-4">{agent.name} 的开场问题</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {agent?.data.providerId === "demo" && (
        <p className="absolute bottom-4 m-0 text-caption text-ink-4">
          演示模式 · 未连接真实模型。
          <a href="#/settings/models" className="text-accent-ink underline underline-offset-3">
            去添加模型
          </a>
        </p>
      )}
    </div>
  );
}
```

- [ ] **Step 5：修改 `src/app/RouteView.tsx`，让 `home` 路由改用新首页**

```tsx
    case "home":
      return <HomePage key={ws} data={data} agentId={route.agentId} refresh={refresh} />;
```

在文件顶部加上 `import { HomePage } from "@/features/home/HomePage";`。

`sessions` 路由这时仍然走旧页面，Task 11 再换。

- [ ] **Step 6：全量验证，并在浏览器里实跑**

Run: `npm run check && npm test && npm run build`

然后在浏览器实跑，确认以下几点：
1. 首页显示问候语、Agent 选择器和种子 Agent 的两个开场问题；
2. 点一个开场问题，内容会填进输入框；按 Enter 后跳到 `#/c/<id>`，并自动开始运行；
3. 从 Agent 列表点"运行"会回到首页，并预选该 Agent；
4. 刷新首页后，仍然选中上次用的 Agent；
5. 用一个带 API Key 预检、会失败的 Agent 发送（比如 `providerId` 指向一个没有 key 的 provider），会话页里要原地出现错误和"重试"按钮，刚才的输入不能丢。

截图放在 `/tmp`，路径写进报告。

- [ ] **Step 7：提交**

```bash
FILES="src/features/home/greeting.ts src/features/home/lastAgent.ts src/features/home/AgentPicker.tsx src/features/home/HomePage.tsx src/app/RouteView.tsx tests/home.test.ts"
git add $FILES
git commit -m "feat(home): 新首页——问候、Agent 选择、开场问题，发送后在会话页发起运行

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 11：全部会话页，接入 `#/sessions`

**Files:**
- Create: `src/features/sessions/filter.ts`, `src/features/sessions/SessionsPage.tsx`
- Modify: `src/app/RouteView.tsx`（`sessions` 路由改用 `SessionsPage`）
- Test: `tests/sessions-page.test.ts`

**Interfaces:**
- Produces：
  - `filterSessions(sessions: Session[], opts: { archived: boolean; query: string }): Session[]`：不区分大小写，按 `updatedAt` 倒序。
  - `SessionsPage({ data, refresh })`。

- [ ] **Step 1：写失败测试 `tests/sessions-page.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { filterSessions } from "../src/features/sessions/filter.ts";

const s = (id: string, name: string, updatedAt: number, archived = 0) => ({ id, name, updatedAt, archived }) as any;
const list = [s("a", "落地页 Landing", 1), s("b", "周报", 3), s("c", "落地页复盘", 2, 1)];

test("filterSessions：进行中与已归档分开，按更新时间倒序", () => {
  assert.deepEqual(filterSessions(list, { archived: false, query: "" }).map((x) => x.id), ["b", "a"]);
  assert.deepEqual(filterSessions(list, { archived: true, query: "" }).map((x) => x.id), ["c"]);
});

test("filterSessions：按名称搜索，不区分大小写，忽略首尾空白", () => {
  assert.deepEqual(filterSessions(list, { archived: false, query: " landing " }).map((x) => x.id), ["a"]);
  assert.deepEqual(filterSessions(list, { archived: true, query: "落地页" }).map((x) => x.id), ["c"]);
});
```

- [ ] **Step 2：运行，确认失败，然后实现 `filter.ts`**

Run: `node --import tsx --test tests/sessions-page.test.ts` → Expected：FAIL，报错 Cannot find module。

```ts
// src/features/sessions/filter.ts
import type { Session } from "../../../shared/types";

export function filterSessions(sessions: Session[], opts: { archived: boolean; query: string }): Session[] {
  const q = opts.query.trim().toLowerCase();
  return sessions
    .filter((s) => !!s.archived === opts.archived)
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
```

Run: `node --import tsx --test tests/sessions-page.test.ts` → Expected：PASS。

- [ ] **Step 3：实现 `src/features/sessions/SessionsPage.tsx`**

```tsx
import { useMemo, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { SessionActionItems, useSessionActions } from "@/app/sessionActions";
import { sessionBadges } from "@/app/sessions";
import { go } from "@/app/useRoute";
import { formatTime } from "@/lib/format";
import { filterSessions } from "./filter";

/** 全部会话（spec §7.8）：搜索、进行中 / 已归档切换；数据受 bootstrap 最多 300 条的限制。 */
export function SessionsPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [archived, setArchived] = useState(false);
  const [q, setQ] = useState("");
  const list = useMemo(() => filterSessions(data.sessions, { archived, query: q }), [data.sessions, archived, q]);
  const { run, dialogs } = useSessionActions({ data, refresh, currentSessionId: null });
  const active = data.sessions.filter((s) => !s.archived).length;
  const agentName = (id: string) => data.resources.find((r) => r.id === id)?.name ?? "已删除的 Agent";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title="全部会话" description="搜索会话，或查看已归档的会话。" />
      <div className="flex items-center gap-3 px-8 pb-3">
        <SearchInput value={q} onChange={setQ} placeholder="搜索会话" className="w-72" />
        <Segmented
          aria-label="会话范围"
          value={archived ? "archived" : "active"}
          onChange={(v) => setArchived(v === "archived")}
          options={[
            { value: "active", label: `进行中 ${active}` },
            { value: "archived", label: `已归档 ${data.sessions.length - active}` },
          ]}
        />
      </div>
      <div className="mx-8 mb-4 overflow-hidden rounded-lg border border-border-soft bg-surface">
        {list.length === 0 ? (
          <EmptyState
            compact
            title={q.trim() ? `没有匹配"${q.trim()}"的会话` : archived ? "没有已归档的会话" : "还没有会话"}
            description={!q.trim() && !archived ? "在首页选一个 Agent，开始第一次对话。" : undefined}
            action={
              q.trim() ? (
                <Button variant="secondary" size="sm" onClick={() => setQ("")}>
                  清空搜索
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="m-0 list-none p-0">
            {list.map((s) => {
              const b = sessionBadges(s, data.runs);
              return (
                <li key={s.id} className="group flex items-center gap-2 border-b border-divider px-4 py-2.5 last:border-0 hover:bg-hover">
                  <button type="button" onClick={() => go({ name: "chat", sessionId: s.id })} className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:shadow-focus">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        {b.running && <Spinner label="运行中" className="size-3 text-ink-3" />}
                        <span className="truncate text-ui font-medium text-ink">{s.name}</span>
                        {b.awaitingApproval && (
                          <StatusPill tone="warn" icon={null}>
                            待审批
                          </StatusPill>
                        )}
                        {b.debug && (
                          <StatusPill tone="neutral" icon={null}>
                            调试
                          </StatusPill>
                        )}
                      </span>
                      <span className="block truncate text-caption text-ink-3">{agentName(s.agentId)}</span>
                    </span>
                    <span className="shrink-0 text-caption text-ink-3">{formatTime(s.updatedAt)}</span>
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`会话操作 · ${s.name}`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <SessionActionItems session={s} role={data.workspace.role} onAction={(a) => run(a, s)} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {data.sessions.length >= 300 && <p className="mx-8 mt-0 mb-8 text-caption text-ink-4">显示最近 300 个会话。</p>}
      {dialogs}
    </div>
  );
}
```

- [ ] **Step 4：修改 `src/app/RouteView.tsx`，让 `sessions` 路由改用 `SessionsPage`**

```tsx
    case "sessions":
      return <SessionsPage data={data} refresh={refresh} />;
```

加上对应的 import。改完之后，`home`、`chat`、`sessions` 三个路由都不再引用旧的 `Conversations` 组件。在 RouteView 里删掉 `Conversations` 的 import。

- [ ] **Step 5：全量验证并提交**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。

```bash
FILES="src/features/sessions/filter.ts src/features/sessions/SessionsPage.tsx src/app/RouteView.tsx tests/sessions-page.test.ts"
git add $FILES
git commit -m "feat(sessions): 全部会话页——搜索、进行中与已归档切换、行操作

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 12：清理旧会话页，更新走查与审计脚本

**Files:**
- Delete:
  - `src/components/Conversations.tsx`
  - `src/components/ui/message.tsx`
  - `src/components/ui/bubble.tsx`
  - `src/components/ui/message-scroller.tsx`
- Modify:
  - `src/style.css`：删掉只有旧会话页在用的规则；
  - `tests/ui-primitives.test.ts`：删掉 Bubble 和 MessageScroller 两条用例；
  - `scripts/ui-walkthrough.mjs`：改走新流程；
  - `scripts/ui-audit-legacy.mjs`：删掉旧会话页的场景。

- [ ] **Step 1：确认没有别的地方引用这些文件，然后删除**

Run: `grep -rn "components/Conversations\|ui/message\b\|ui/message-scroller\|ui/bubble\|from \"./Conversations\"" src tests scripts`
Expected：只剩 `tests/ui-primitives.test.ts` 里对 bubble 和 message-scroller 的 import。先删掉那两条用例和对应的 import，然后执行：

```bash
git rm -q src/components/Conversations.tsx src/components/ui/message.tsx src/components/ui/bubble.tsx src/components/ui/message-scroller.tsx
```

- [ ] **Step 2：清理 `src/style.css` 里只属于旧会话页的规则**

1. 从 `git show HEAD:src/components/Conversations.tsx` 里提取它用过的全部 className：
   - 静态字符串里的，以及 `cn()` 调用里的；
   - 例如 `chat-page`、`chat-layout`、`session-rail`、`chat-head`、`composer-shell`、`tool-event`、`approval-card`、`run-bar`、`thinking`、`run-notes`、`chat-welcome`、`suggestions`、`artifact-card` 等，以实际提取结果为准。
2. 对每个类名，grep 一遍 `src`（排除 `style.css` 本身）。只有**没有其他文件使用**的类，才删除 `style.css` 里仅由这些类构成的规则。
3. 带 `[data-slot="message*"]` 的规则也要删掉，因为兼容组件已经删了。
4. 被别的页面共用的类要保留，比如 `.page`、`.markdown`（先确认 Resources 的技能预览是否还在用）、`.code`、`.empty`。
5. 在报告里列出删掉了哪些选择器、保留了哪些，以及保留的理由。

- [ ] **Step 3：更新 `scripts/ui-audit-legacy.mjs`**

删掉其中依赖旧会话页的场景和断言，比如"相邻工具卡片间距"这一项（R2）。其余旧页面的场景保持不变，因为 Agent 编辑器、连接、设置、资产库在 M2 和 M3 之前仍然是旧页面。脚本开头的注释里补一句："旧会话页已在 M1 删除，相关场景由 ui-walkthrough 覆盖"。

- [ ] **Step 4：更新 `scripts/ui-walkthrough.mjs` 的流程**

保留原有结构：临时数据目录、生产构建、`let browser` 加 `finally` 清理、`step()` 截图、页面错误导致非 0 退出。在"初始化账户"之后，把 `step` 序列改为下面这样。

API 调用在页面里用 `page.evaluate` 执行 `fetch`，带上 `credentials: "same-origin"`，以及 `"x-workspace-id": localStorage.getItem("pi-workspace")`、`"content-type": "application/json"` 两个请求头。写一个 `apiCall(method, path, body)` 小函数来封装。

1. **首页**：等待标题里出现"好，走查员"。截图。
2. **开场问题**：点第一张开场问题卡片，输入框里应当填上"诊断本周落地页的转化漏斗"。
3. **发送**：按 Enter；等待 URL 匹配 `#/c/`；等待页面出现"这是演示模式"（演示回复的开头），超时 20 秒。截图，文件名"会话-完成"。
4. **刷新后步骤折叠**：`page.reload()`；断言能看到文本"完成 2 个步骤"。截图。
5. **展开步骤**：点击这行摘要，断言出现"landing-page-diagnosis"。截图。
6. **审批**：
   - 用 `apiCall` 读 `/bootstrap`，找到 `kind === "tool"` 且 `name === "示例营销指标"` 的资源，然后 `PUT /resources/<id>`，请求体为 `{ kind: "tool", name, data: { ...data, approval: true } }`；
   - 回到 `#/`，输入"再诊断一次"并发送；
   - 等待出现"需要你确认"。截图。
7. **审批中刷新**：`page.reload()`；断言"需要你确认"仍然可见。截图。
8. **允许执行**：点击"允许执行"；等待"这是演示模式"出现第二次，也就是这一轮完成。截图。
9. **资产分栏**：
   - 用 `apiCall` 执行 `POST /resources`，请求体为 `{ kind: "artifact", name: "走查资产", data: { format: "html", content: "<!doctype html><html><head><title>走查资产</title></head><body><h1>走查资产</h1></body></html>", description: "", agentId: <当前会话的 agentId>, sessionId: <当前会话 id> } }`；
   - `page.reload()`；点"打开"；断言 `iframe[sandbox="allow-scripts"]` 存在。截图。
10. **全部会话**：打开 `#/sessions`。截图。
11. 之后接上原来的"Agent 列表 / 连接 / 资产库 / 设置 / 旧链接重定向 / 搜索弹窗 / 工作空间菜单"这些步骤，其中删掉原来的"演示会话"那一步。

- [ ] **Step 5：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough && npm run audit:legacy`
Expected：全部通过，走查没有页面错误，审计脚本的所有断言都通过。

- [ ] **Step 6：提交**

```bash
FILES="src/components/Conversations.tsx src/components/ui/message.tsx src/components/ui/bubble.tsx src/components/ui/message-scroller.tsx src/style.css tests/ui-primitives.test.ts scripts/ui-walkthrough.mjs scripts/ui-audit-legacy.mjs"
git add src/style.css tests/ui-primitives.test.ts scripts/ui-walkthrough.mjs scripts/ui-audit-legacy.mjs
git commit -m "chore(ui): 删除旧会话页与兼容组件，走查改走首页 → 会话 → 审批 → 资产的新流程

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 13：M1 验收

**Files:**
- Modify：只修改验收中发现问题的文件。
- Create: `docs/superpowers/plans/2026-09-29-ui-redesign-m1-report.md`

- [ ] **Step 1：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough && npm run audit:legacy`
Expected：全部通过。

- [ ] **Step 2：对照 mockup 逐屏检查**

用同一套 Playwright 和 Chrome，把下面两个 mockup 截图后，与走查截图并排对照：
- `docs/superpowers/specs/2026-09-28-ui-redesign-mockups/05-conversation.html`
- `docs/superpowers/specs/2026-09-28-ui-redesign-mockups/04-shell.html`（首页部分）

逐条检查：

1. **首页**：问候语用衬线字体；composer 居中，有轻阴影；Agent 选择器在左下；开场问题是两列卡片；演示提示在底部。
2. **会话**：
   - 用户消息靠右，用纸色气泡；
   - 每一轮的开头只有一个 Agent 署名；
   - 步骤摘要为一行，展开后左侧有竖线，状态点用三重编码；
   - 审批卡是暖色底，有参数键值表，两个按钮一主一次；
   - composer 的发送按钮用墨靛色，只有这一处用强调色；
   - 页头从左到右依次是：标题、Agent 胶囊、统计、⋯。
3. **资产分栏**：右侧宽度约为 56%，预览与代码可以切换，下载、新窗口、保存都可用。
4. **强调色**：只出现在发送按钮、焦点环、链接、导航细条、品牌标记这五处。在截图上核对，没有别处出现墨靛色。

发现的问题当场修复，每个修复单独提交，然后重跑 Step 1。

需要设计层面决定的问题不在这里修，写进报告的"遗留给 M2"一节。

- [ ] **Step 3：写 M1 报告**

写 `docs/superpowers/plans/2026-09-29-ui-redesign-m1-report.md`，内容包括：
- 完成了哪些内容；
- 与计划的偏差；
- 执行过程中做出的全部判定：从 SDD 账本原样抄入，每条附上"判断错的代价"；
- 测试数量的变化；
- 截图目录；
- 遗留给 M2 的问题；
- 给 M2 作者的注意事项。

报告要能独立阅读：SDD 账本是临时文件，会被删除。

- [ ] **Step 4：提交**

```bash
git add docs/superpowers/plans/2026-09-29-ui-redesign-m1-report.md
git commit -m "docs: M1 核心页面验收报告

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- docs/superpowers/plans/2026-09-29-ui-redesign-m1-report.md
```


