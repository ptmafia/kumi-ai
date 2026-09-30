// Task 16b：验证 server/api.ts 的 GET /sessions/:id 消息合并逻辑在四种会话状态
// 下都能正确还原历史，尤其是"迁移过的老会话不应该把 messages 表和 JSONL 里的
// 同一批数据都读出来、拼成两份"（上一轮副本演练实测：23 条变 46 条，见
// .superpowers/sdd/2026-09-22-harness-migration-phase3/task-16-report.md）。
//
// 四种状态与本文件四个测试的对应关系（完整表格见 server/api.ts 对应位置的注释）：
//   1. 老会话，未迁移：storagePath 空、migratedAt 空 —— 只读 messages 表。
//   2. 新会话（harness 跑出来的）：storagePath 非空、migratedAt 空、messages 表
//      本来就没有这个会话的行 —— 只读 JSONL。
//   3. 老会话，已迁移：storagePath 非空、migratedAt 非空、两边是同一批数据 ——
//      只读 JSONL，不应该翻倍。
//   4. 历经运行时切换：storagePath 非空、migratedAt 空、两边是不同轮次 —— 合并
//      后按 createdAt 排序。
//
// 刻意通过真实的 HTTP 层（handleApi）驱动 GET 请求，不直接调用内部函数——跟
// tests/runtime-parity.test.ts 的理由一样：这样才能测到 api.ts 里那段分支逻辑
// 本身，而不是绕过它。
//
// 每个测试自己直接摆放 messages 表行 / JSONL 条目（用 openSessionStore 和 Core
// 的 Branch.appendMessage，不自己拼 JSONL），不依赖 scripts/migrate-sessions.ts
// 的实际执行——脚本本身的正确性（幂等、写 migratedAt）由 tests/migrate-sessions.test.ts
// 覆盖，这里只测 server/api.ts 读取端对"migratedAt 标记"的响应，两者关注点分离。
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, insertRow, findRows, updateRows } from "./helpers/db.ts";

await setupTestDb("session-migration-read");
after(async () => { await teardownTestDb(); });
process.env.ALLOW_SIGNUP = "true";

const { handleApi } = await import("../server/api");
const { now, id } = await import("../server/store");
const { openSessionStore } = await import("../server/studio/sessions");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";

let app: Server;
let base = "";
let account: { id: string; cookie: string };
let workspaceId = "";
let ctx: Context;

async function request(path: string) {
  const r = await fetch(base + "/api" + path, {
    method: "GET",
    headers: { cookie: account?.cookie || "", "x-workspace-id": workspaceId },
  });
  const text = await r.text();
  return { status: r.status, result: text ? JSON.parse(text) : {} };
}

before(async () => {
  app = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + (app.address() as any).port;

  const signup = await fetch(base + "/api/auth/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "session-migration-read@example.test",
      name: "session-migration-read",
      password: "session-migration-read-only-928!",
    }),
  });
  const signupBody = await signup.json();
  assert.equal(signup.status, 200, JSON.stringify(signupBody));
  const cookie = signup.headers.get("set-cookie")!.split(";")[0];
  account = { id: signupBody.user.id, cookie };

  const boot = await request("/bootstrap");
  assert.equal(boot.status, 200, JSON.stringify(boot.result));
  workspaceId = boot.result.workspace.id;
  ctx = { workspaceId, userId: account.id, role: "owner" };
});
after(async () => {
  await new Promise<void>((resolve) => app.close(() => resolve()));
});

async function insertSessionRow(sessionId: string) {
  await insertRow("sessions", {
    id: sessionId,
    workspaceId,
    agentId: "agent_test",
    name: sessionId,
    createdAt: now(),
    updatedAt: now(),
  });
}

/** 与 tests/migrate-sessions.test.ts 的同名 helper 一致：按 role 造一条形状
 * 合法的 AgentMessage。 */
function agentMessageFor(role: "user" | "assistant", text: string, ts: number) {
  if (role === "user") return { role, content: text, timestamp: ts };
  return {
    role,
    content: [{ type: "text", text }],
    api: "messages",
    provider: "demo",
    model: "demo-model",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: ts,
  };
}

function messageText(m: any): string {
  return typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

/** 往 messages 表插一行，返回插入的 {role, content, createdAt}，供断言时对照。 */
async function insertMessage(
  sessionId: string,
  runId: string,
  role: "user" | "assistant",
  text: string,
  ts: number,
) {
  const m = agentMessageFor(role, text, ts);
  await insertRow("messages", {
    id: id("msg"),
    workspaceId,
    sessionId,
    runId,
    role,
    content: messageText(m),
    data: JSON.stringify(m),
    createdAt: ts,
  });
  return { role, content: messageText(m), createdAt: ts };
}

/** 往会话 JSONL 追加一条消息（走 Core 的 Branch.appendMessage，不自己拼行）。
 * Core 写入时用的是写入时刻的时间戳，不接受调用方传入的时间——这正是本任务
 * 要处理的坑之一（见文件头注释和 server/api.ts 对应注释）。 */
async function appendJsonlMessage(
  sessionId: string,
  role: "user" | "assistant",
  text: string,
) {
  const session = await openSessionStore(ctx, sessionId);
  let branch = await session.branch("main", BACKGROUND_CONTEXT as any);
  if (!branch)
    branch = await session.createBranch("main", null, BACKGROUND_CONTEXT as any);
  await branch.appendMessage(
    agentMessageFor(role, text, now()) as any,
    BACKGROUND_CONTEXT as any,
  );
}

/** 把 messages 表里某一行的完整 data 列原样重放进 JSONL——模拟
 * scripts/migrate-sessions.ts 迁移一行的效果（它就是把 data 列整个塞进
 * appendMessage，不是自己拼 role+content）。 */
async function replayIntoJsonl(sessionId: string, messageId: string | null, data: any) {
  const session = await openSessionStore(ctx, sessionId);
  let branch = await session.branch("main", BACKGROUND_CONTEXT as any);
  if (!branch)
    branch = await session.createBranch("main", null, BACKGROUND_CONTEXT as any);
  await branch.appendMessage(data, BACKGROUND_CONTEXT as any);
}

async function markMigrated(sessionId: string) {
  await updateRows("sessions", { id: sessionId, workspaceId }, { migratedAt: now() });
}

/** 造一条 runs 表记录，createdAt/finishedAt 可以显式指定，用来构造
 * runIdForTimestamp 需要匹配的时间区间。 */
async function insertRun(
  sessionId: string,
  createdAt: number,
  finishedAt: number,
): Promise<string> {
  const runId = id("run");
  await insertRow("runs", {
    id: runId,
    workspaceId,
    sessionId,
    status: "finished",
    mode: "live",
    snapshot: "{}",
    createdAt,
    finishedAt,
  });
  return runId;
}

// ---- 情况 1：老会话，未迁移 ----
test("老会话未迁移（storagePath、migratedAt 都为空）：只读 messages 表", async () => {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  const runId = id("run");
  const rows = [
    (await insertMessage(sessionId, runId, "user", "你好", now() - 300)),
    (await insertMessage(sessionId, runId, "assistant", "你好，有什么可以帮你", now() - 200)),
    (await insertMessage(sessionId, runId, "user", "帮我查一下数据", now() - 100)),
  ];

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const messages = res.result.messages;
  assert.equal(
    messages.length,
    rows.length,
    "未迁移老会话：消息数应等于 messages 表行数",
  );
  assert.deepEqual(
    messages.map((m: any) => m.role),
    rows.map((r) => r.role),
    "role 必须逐条一致",
  );
  assert.deepEqual(
    messages.map((m: any) => m.content),
    rows.map((r) => r.content),
    "content 必须逐条一致",
  );
});

// ---- 情况 2：新会话（harness 跑出来的），messages 表本来就没有它的行 ----
test("新会话（从未落过 messages 表）：只读 JSONL", async () => {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  const entries: { role: "user" | "assistant"; text: string }[] = [
    { role: "user", text: "新运行时你好" },
    { role: "assistant", text: "收到，有什么可以帮你" },
  ];
  for (const e of entries) await appendJsonlMessage(sessionId, e.role, e.text);

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const messages = res.result.messages;
  assert.equal(
    messages.length,
    entries.length,
    "新会话：消息数应等于 JSONL 条目数（messages 表本来就没有它的行）",
  );
  assert.deepEqual(
    messages.map((m: any) => m.role),
    entries.map((e) => e.role),
    "role 必须逐条一致",
  );
  assert.deepEqual(
    messages.map((m: any) => m.content),
    entries.map((e) => e.text),
    "content 必须逐条一致",
  );
});

// ---- 情况 3：老会话，已迁移（两边是同一批数据）——本任务要修的核心场景 ----
test("老会话已迁移（migratedAt 非空）：只读 JSONL，条数不翻倍，内容/顺序/role 与 messages 表逐条一致", async () => {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  const runId = id("run");
  const base = now() - 10000;
  const rows = [
    (await insertMessage(sessionId, runId, "user", "老会话消息一", base)),
    (await insertMessage(sessionId, runId, "assistant", "老会话回复一", base + 1)),
    (await insertMessage(sessionId, runId, "user", "老会话消息二", base + 2)),
    (await insertMessage(sessionId, runId, "assistant", "老会话回复二", base + 3)),
  ];
  // 把 messages 表这几行的完整 data 原样重放进 JSONL——这正是迁移脚本做的事：
  // 两边现在是同一批数据，不是不同轮次。
  // 原先 ORDER BY createdAt,rowid：seq 继承 rowid（MessageAuditSeq 迁移），三方言通用
  const dataRows = await findRows("messages", { sessionId }, { createdAt: "ASC", seq: "ASC" });
  for (const d of dataRows) {
    await replayIntoJsonl(sessionId, d.id, JSON.parse(d.data));
  }
  await markMigrated(sessionId);

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const messages = res.result.messages;
  assert.equal(
    messages.length,
    rows.length,
    `已迁移会话：条数应等于原 messages 表行数（${rows.length}），不应翻倍。实际：${messages.length}`,
  );
  assert.deepEqual(
    messages.map((m: any) => m.role),
    rows.map((r) => r.role),
    "role 必须与 messages 表逐条一致（前端靠它渲染消息气泡左右）",
  );
  assert.deepEqual(
    messages.map((m: any) => m.content),
    rows.map((r) => r.content),
    "content 必须与 messages 表逐条一致",
  );
  const roleSet = [...new Set(messages.map((m: any) => m.role))].sort();
  assert.deepEqual(
    roleSet,
    ["assistant", "user"],
    "role 取值集合必须是 {assistant,user}",
  );
});

// ---- 情况 4：历经运行时切换，两边是不同轮次——现有行为必须保持 ----
test("历经运行时切换（两边数据不同、未打迁移标记）：合并后按 createdAt 排序，条数为两者之和", async () => {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  const runId = id("run");
  const base = now() - 1_000_000; // 明显早于下面 JSONL 消息的写入时刻（写入时刻是 now()）
  const legacyRows = [
    (await insertMessage(sessionId, runId, "user", "旧运行时消息一", base)),
    (await insertMessage(sessionId, runId, "assistant", "旧运行时回复一", base + 1)),
  ];
  const newEntries: { role: "user" | "assistant"; text: string }[] = [
    { role: "user", text: "切换到新运行时后的消息" },
    { role: "assistant", text: "新运行时的回复" },
  ];
  for (const e of newEntries) await appendJsonlMessage(sessionId, e.role, e.text);
  // 刻意不调用 markMigrated：这是运行时切换，不是迁移。

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const messages = res.result.messages;
  assert.equal(
    messages.length,
    legacyRows.length + newEntries.length,
    "合并后条数应为两者之和",
  );
  const roles = messages.map((m: any) => m.role);
  assert.deepEqual(
    roles.slice(0, legacyRows.length),
    legacyRows.map((r) => r.role),
    "旧运行时的消息时间戳明显更早，排序后应排在前面",
  );
  assert.deepEqual(
    roles.slice(legacyRows.length),
    newEntries.map((e) => e.role),
    "新运行时的消息应排在后面",
  );
  for (let i = 1; i < messages.length; i++) {
    assert.ok(
      messages[i].createdAt >= messages[i - 1].createdAt,
      `第 ${i} 条的 createdAt 应不小于前一条：${JSON.stringify(messages)}`,
    );
  }
});

// ---- Task 17e：迁移后所有消息的时间戳变成迁移执行时刻 ----
//
// jsonlMessages() 此前无条件读 e.timestamp（entry 层，Core 用 idGenerator.next()
// 生成的写入时刻），而不是 e.message.timestamp（消息自身携带的原始时间）。对已
// 迁移会话（migratedAt 非空）而言，entry 是被 scripts/migrate-sessions.ts 在迁移
// 那一刻写入的，e.timestamp 因而全部约等于"迁移执行的那一刻"，不是消息真实发生
// 的时间；同时 runIdForTimestamp() 拿着这个错误的时间去匹配 runs 表的区间，必然
// 落在区间外，退化成"这条消息发生前最近一次开始的运行"（甚至更晚的运行，只要它
// 的 createdAt 仍早于迁移执行时刻）或空串。
//
// 下面构造一个"消息真实发生时间"远早于"条目写入时刻"的场景（用 replayIntoJsonl
// 模拟迁移脚本的效果，而不是真的跑 scripts/migrate-sessions.ts），并且故意造两个
// 历史运行区间——只有 run1 覆盖消息的真实发生时间，run2 更晚但仍早于"现在"——
// 这样"错误地退化成最近一次运行"和"正确关联回 run1"两种结果是可区分的，不会
// 因为凑巧只有一个候选运行而看不出差异。

/** 构造迁移场景：session + 两个历史运行区间（只有 run1 覆盖消息真实发生时间）+
 * 一条已经"迁移"进 JSONL 的消息（messages 表和 JSONL 里是同一条数据，
 * migratedAt 已标记）。 */
async function setupMigratedSessionWithRuns() {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  const T0 = now() - 500_000; // 明显早于"现在"（也就是下面 replayIntoJsonl 的写入时刻）
  const run1Id = await insertRun(sessionId, T0, T0 + 1_000);
  const run2Id = await insertRun(sessionId, T0 + 50_000, T0 + 51_000);
  const originalTs = T0 + 500; // 落在 run1 的 [T0, T0+1000] 区间内，不落在 run2 区间
  const message = agentMessageFor("assistant", "老消息，原始时间应保留", originalTs);
  await insertRow("messages", {
    id: id("msg"),
    workspaceId,
    sessionId,
    runId: run1Id,
    role: "assistant",
    content: messageText(message),
    data: JSON.stringify(message),
    createdAt: originalTs,
  });
  await replayIntoJsonl(sessionId, null, message);
  await markMigrated(sessionId);
  return { sessionId, run1Id, run2Id, originalTs, T0 };
}

test("迁移场景：GET /sessions/:id 返回的 createdAt 是原始消息时间，不是迁移写入 JSONL 那一刻", async () => {
  const { sessionId, originalTs } = await setupMigratedSessionWithRuns();

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const messages = res.result.messages;
  assert.equal(messages.length, 1, JSON.stringify(messages));
  assert.equal(
    messages[0].createdAt,
    originalTs,
    `createdAt 应该等于原始消息时间 ${originalTs}，而不是迁移把这条消息写入 JSONL ` +
      `那一刻的时间戳。实际拿到：${messages[0].createdAt}`,
  );
  assert.ok(
    messages[0].createdAt < now() - 100_000,
    "这条消息本来就发生在很久以前（比现在早 50 万毫秒），createdAt 理应明显早于" +
      `当前时间；如果接近当前时间，说明读到的是写入时刻而不是原始时间。实际：${messages[0].createdAt}，` +
      `当前：${now()}`,
  );
});

test("迁移场景：runId 应根据原始消息时间正确关联回归属的运行，而不是退化成更晚的运行或空串", async () => {
  const { sessionId, run1Id, run2Id } = await setupMigratedSessionWithRuns();

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const messages = res.result.messages;
  assert.equal(messages.length, 1, JSON.stringify(messages));
  assert.equal(
    messages[0].runId,
    run1Id,
    `runId 应该是消息真实发生时间落在的那次运行（run1=${run1Id}），而不是退化成` +
      `更晚但仍早于"现在"的另一次运行（run2=${run2Id}）或空串。实际拿到：` +
      `${JSON.stringify(messages[0].runId)}`,
  );
});

test("正常场景不回归：新运行时正常跑出来的会话（未迁移），createdAt 仍然是消息自身的时间戳", async () => {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  const ts = now() - 37; // 与"写入时刻"故意错开一点，用来分辨读到的到底是哪一个 timestamp
  const message = agentMessageFor("user", "刚跑出来的会话消息", ts);
  const session = await openSessionStore(ctx, sessionId);
  let branch = await session.branch("main", BACKGROUND_CONTEXT as any);
  if (!branch)
    branch = await session.createBranch("main", null, BACKGROUND_CONTEXT as any);
  await branch.appendMessage(message as any, BACKGROUND_CONTEXT as any);

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const messages = res.result.messages;
  assert.equal(messages.length, 1, JSON.stringify(messages));
  assert.equal(
    messages[0].createdAt,
    ts,
    `新运行时正常写入（未迁移）的会话，createdAt 也应该等于消息自身的时间戳 ${ts}，` +
      `而不是条目写入那一刻的时间戳。实际拿到：${messages[0].createdAt}`,
  );
});

// 限制 A 的 A-2：崩溃收尾给模型追加的中断说明是 role:"custom"、display:false 的消息，
// 只给模型看，会话详情接口不返回它（否则前端会把它画成一条 Agent 回复）。
test("只给模型看的说明消息（role:custom, display:false）不出现在 GET /sessions/:id", async () => {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  await appendJsonlMessage(sessionId, "user", "崩溃前的问题");
  const session = await openSessionStore(ctx, sessionId);
  const branch = await session.branch("main", BACKGROUND_CONTEXT as any);
  await branch!.appendMessage(
    {
      role: "custom",
      customType: "studio.interrupted_notice",
      content: "[系统说明] 上一次运行在执行工具时服务中断，结果未知",
      display: false,
      timestamp: now(),
    } as any,
    BACKGROUND_CONTEXT as any,
  );
  await appendJsonlMessage(sessionId, "user", "崩溃后的问题");

  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  assert.deepEqual(
    res.result.messages.map((m: any) => [m.role, m.content]),
    [
      ["user", "崩溃前的问题"],
      ["user", "崩溃后的问题"],
    ],
  );
});

test("M7：只在 messages 表里的老会话，GET /sessions/:id 不会顺手建出 JSONL（storagePath 保持为空）", async () => {
  const sessionId = id("sess");
  await insertSessionRow(sessionId);
  const runId = id("run");
  await insertMessage(sessionId, runId, "user", "老消息", now() - 100);
  const res = await request(`/sessions/${sessionId}`);
  assert.equal(res.status, 200, JSON.stringify(res.result));
  const [row] = await findRows("sessions", { id: sessionId });
  assert.equal(row.storagePath, null, "一次 GET 不该有写副作用");
});
