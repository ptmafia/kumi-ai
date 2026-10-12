// 会话分支（收尾批 E1：分支改 pi-durable 的 fork）：编辑重发、重新生成、多次分支后切换、分支上继续对话、标签、
// 运行中 409、预检失败分支不动、子 Agent 不算兄弟、fork 出的主分支上钩子 / 工具上下文按运行登记取、重开后主分支还在。
// 迁来的老会话的分支见 tests/durable-migrate-sessions.test.ts。TEST_DB 选 sqlite / pg。
process.env.KUMI_RUNTIME = "durable";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, countRows, updateRows, stopInflightRuns } from "./helpers/db.ts";

await setupTestDb("branches");
after(async () => {
  await stopInflightRuns();
  await teardownTestDb();
});

const { id, now, addResource } = await import("../server/store");
const { runWithHarness, whenRunSettles, cancelKumiRun } = await import("../server/engine/wiring");
const { sessionTree, navigateSession, resendFrom, resendPreview, labelEntry, otherBranchUserMessages } = await import("../server/engine/branches");
const { readSessionDetail } = await import("../server/engine/session-read");
const { closeKumiHost, kumiHost } = await import("../server/engine/durable/kumi-run.ts");
const { activeRunId, currentRun } = await import("../server/engine/durable/run-state.ts");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_branches";
await seedWorkspace({ workspaceId, userId: "u_br", name: "Branches" });
const ctx: Context = { workspaceId, userId: "u_br", role: "owner" };

type Req = { messages: { role: string; content: unknown }[]; tools?: { function?: { name?: string } }[] };
const textOf = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => b?.text ?? "").join("") : "");

/** 每次请求回「回复N」（N 递增）；hang=true 时永不回复；onRequest 可改写回复（返回 tool 调用）或在请求时做检查 */
async function chatServer(opts: { hang?: boolean; onRequest?: (body: Req) => { tool?: { name: string; args: unknown } } | void } = {}) {
  let n = 0;
  const seen: Req[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    // 标题生成等旁路请求不算
    const sys = textOf(body.messages?.find((m: any) => m.role === "system")?.content);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (opts.hang) {
      n++;
      return;
    }
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    const side = sys.includes("起标题") || sys.includes("title");
    const r = side ? undefined : opts.onRequest?.(body);
    if (r?.tool) {
      chunk({ tool_calls: [{ index: 0, id: "call_" + (n + 1), type: "function", function: { name: r.tool.name, arguments: JSON.stringify(r.tool.args) } }] });
      chunk({}, "tool_calls");
    } else {
      if (!side) {
        n++;
        seen.push(body);
      }
      chunk({ content: side ? "标题" : "回复" + n });
      chunk({}, "stop");
    }
    res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: "http://127.0.0.1:" + (server.address() as any).port,
    requests: () => n,
    seen,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}
async function makeProvider(base: string) {
  return addResource(ctx, "provider", "p " + id("run"), { protocol: "openai", baseUrl: base + "/v1", model: "m", contextWindow: 16000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 }, "k");
}
async function makeAgent(providerId: string, overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = { description: "", prompt: "p", color: "blue", providerId, model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [], memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: false, maxTurns: 4, maxTokens: 1024, timeoutSeconds: 60, approvalTimeoutSeconds: 30, autoApprove: [], subAgentIds: [], reasoningLevel: "off", temperature: 0.3, starters: [], promptTemplates: [], status: "ready", ...overrides };
  return addResource(ctx, "agent", "a " + id("run"), cfg);
}
async function makeSession(agentId: string) {
  const sessionId = "session_br_" + id("run");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId, name: "s", createdAt: now(), updatedAt: now() });
  return sessionId;
}
async function settled(runId: string) {
  await whenRunSettles(runId);
  const row = await findRow("runs", { id: runId });
  assert.equal(row.status, "completed", row.error);
  return runId;
}
async function run(agentId: string, sessionId: string, text: string) {
  const { runId } = await runWithHarness(ctx, agentId, sessionId, text);
  return settled(runId);
}
const texts = async (sessionId: string) => (await readSessionDetail(ctx, sessionId)).messages.map((m) => m.content);
const userNode = async (sessionId: string, text: string) => (await sessionTree(ctx, sessionId)).nodes.find((n) => n.lane === "main" && n.role === "user" && n.preview === text)!;
/** 模型最后一次（非旁路）请求里看到的对话文字（不含系统提示词、隐藏提示） */
const lastSeen = (chat: { seen: Req[] }) =>
  chat.seen.at(-1)!.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => textOf(m.content).split("（提醒：")[0]).filter((t) => /^(第|回复|分支|继续)/.test(t));

test("编辑重发 / 重新生成：fork 出兄弟分支；切回旧分支主转录恢复；页头轮数口径", async () => {
  const chat = await chatServer();
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "第一问");
    await run(agent.id, sessionId, "第二问");
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复2"]);
    let tree = await sessionTree(ctx, sessionId);
    assert.equal(tree.nodes.filter((n) => n.lane === "main" && n.type === "message").length, 4);
    const u2 = await userNode(sessionId, "第二问");
    assert.equal(tree.siblings[u2.id].total, 1);
    assert.equal(tree.siblings[u2.id].index, 0);
    assert.equal(otherBranchUserMessages(tree), 0);

    // 「从这里重新生成」的预览：context({ at }) 给新分支起点（第一问、回复1），不 fork
    const preview = await resendPreview(ctx, sessionId, u2.id);
    assert.deepEqual(preview.visible.map((v) => v.role), ["user", "assistant"]);
    assert.equal(preview.text, "第二问");
    assert.deepEqual((await sessionTree(ctx, sessionId)).siblings[u2.id].total, 1, "预览不改分支");

    // 编辑重发第二问
    const { runId } = await resendFrom(ctx, sessionId, u2.id, "第二问（改）");
    await settled(runId);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问（改）", "回复3"]);
    assert.deepEqual(lastSeen(chat), ["第一问", "回复1", "第二问（改）"], "新分支的模型上下文不含旧的第二问");
    tree = await sessionTree(ctx, sessionId);
    const u2b = await userNode(sessionId, "第二问（改）");
    assert.deepEqual({ index: tree.siblings[u2b.id].index, total: tree.siblings[u2b.id].total }, { index: 1, total: 2 }, "新分支排在后面");
    assert.equal(tree.nodes.find((n) => n.id === u2.id)?.lane, "alt", "旧的第二问现在是备选分支");
    assert.equal(tree.nodes.filter((n) => n.role === "user" && n.preview === "第一问").length, 1, "第一问是共享前缀，只有一个");
    const u1 = await userNode(sessionId, "第一问");
    assert.equal(tree.siblings[u1.id].total, 1, "第一问没有兄弟");
    assert.equal(otherBranchUserMessages(tree), 1, "当前分支之外还有 1 条提问（旧的第二问）");
    const detail = await readSessionDetail(ctx, sessionId);
    assert.equal(detail.runs.length, 3, "重发是一次新运行");

    // 切回旧分支
    await navigateSession(ctx, sessionId, tree.siblings[u2b.id].targets[0]);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复2"]);
    tree = await sessionTree(ctx, sessionId);
    assert.deepEqual({ index: tree.siblings[u2.id].index, total: tree.siblings[u2.id].total }, { index: 0, total: 2 });

    // 重新生成 = 原文重发：又多一个兄弟（第 3 个）
    const again = await resendFrom(ctx, sessionId, u2.id);
    await settled(again.runId);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复4"]);
    tree = await sessionTree(ctx, sessionId);
    const cur = await userNode(sessionId, "第二问");
    assert.notEqual(cur.id, u2.id, "重新生成的是一条新的用户消息");
    assert.deepEqual({ index: tree.siblings[cur.id].index, total: tree.siblings[cur.id].total }, { index: 2, total: 3 });
    assert.equal(otherBranchUserMessages(tree), 2, "另外两个分支各有一条提问");
  } finally {
    await chat.close();
  }
});

test("多次分支后来回切换（3/3 → 1/3 → 2/3），在切到的分支上继续对话：模型只看到这条分支的历史；重开后主分支还在", async () => {
  const chat = await chatServer();
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "第一问");
    const a = await userNode(sessionId, "第一问");
    await settled((await resendFrom(ctx, sessionId, a.id, "分支B")).runId);
    const b = await userNode(sessionId, "分支B");
    await settled((await resendFrom(ctx, sessionId, b.id, "分支C")).runId);
    let tree = await sessionTree(ctx, sessionId);
    const c = await userNode(sessionId, "分支C");
    assert.deepEqual({ index: tree.siblings[c.id].index, total: tree.siblings[c.id].total }, { index: 2, total: 3 });
    assert.equal(otherBranchUserMessages(tree), 2);
    const targets = tree.siblings[c.id].targets;

    await navigateSession(ctx, sessionId, targets[0]);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1"]);
    tree = await sessionTree(ctx, sessionId);
    assert.deepEqual({ index: tree.siblings[a.id].index, total: tree.siblings[a.id].total }, { index: 0, total: 3 });
    assert.deepEqual(tree.siblings[a.id].targets, targets, "从哪条分支看，切换目标都一样");

    await navigateSession(ctx, sessionId, targets[1]);
    assert.deepEqual(await texts(sessionId), ["分支B", "回复2"]);

    // 在分支 B 上继续对话
    await run(agent.id, sessionId, "继续B");
    assert.deepEqual(await texts(sessionId), ["分支B", "回复2", "继续B", "回复4"]);
    assert.deepEqual(lastSeen(chat), ["分支B", "回复2", "继续B"], "模型只看到分支 B 的历史");
    tree = await sessionTree(ctx, sessionId);
    assert.deepEqual({ index: tree.siblings[b.id].index, total: tree.siblings[b.id].total }, { index: 1, total: 3 });
    assert.equal(tree.siblings[(await userNode(sessionId, "继续B")).id].total, 1);

    // 重开（关掉进程内宿主，相当于重启）：主分支仍是 B，接着聊也在 B 上
    await closeKumiHost();
    assert.deepEqual(await texts(sessionId), ["分支B", "回复2", "继续B", "回复4"]);
    await run(agent.id, sessionId, "继续B2");
    assert.deepEqual(lastSeen(chat), ["分支B", "回复2", "继续B", "回复4", "继续B2"]);

    // 切到某条消息（不是分支末尾）：从那里 fork 一条新分支；切到分支末尾的消息：切到那条分支
    const c1 = tree.nodes.find((n) => n.role === "assistant" && n.preview === "回复3")!;
    await navigateSession(ctx, sessionId, c1.id);
    assert.deepEqual(await texts(sessionId), ["分支C", "回复3"]);
    const b1 = tree.nodes.find((n) => n.role === "assistant" && n.preview === "回复2")!;
    await navigateSession(ctx, sessionId, b1.id);
    assert.deepEqual(await texts(sessionId), ["分支B", "回复2"], "回复2 不是分支 B 的末尾：从它 fork 出新分支");
    await assert.rejects(() => navigateSession(ctx, sessionId, "branch:999"), (e: any) => e.status === 404);
  } finally {
    await chat.close();
  }
});

test("fork 出的主分支上：钩子 / 工具上下文按运行登记取（setConversationRun），工具正常执行", async () => {
  let sessionId = "";
  const checks: { runId?: string; convRunId?: string; conv: string; tc: boolean }[] = [];
  const chat = await chatServer({
    onRequest: (body) => {
      const last = body.messages.at(-1);
      // 只在用户消息之后调一次工具；请求到达时看主分支（fork 出的 conversation）上有没有这次运行的登记
      if (last?.role === "user" && textOf(last.content).includes("几点") && (body.tools ?? []).some((t) => t.function?.name === "tool_" + timeId.slice(-12))) {
        const conv = String(kumiHost().get(sessionId)?.root.id);
        checks.push({ runId: currentRun(sessionId)?.runId, convRunId: activeRunId(sessionId, conv), conv, tc: !!currentRun(sessionId, conv)?.tc });
        return { tool: { name: "tool_" + timeId.slice(-12), args: {} } };
      }
    },
  });
  const timeTool = await addResource(ctx, "tool", "当前时间 " + id("t"), { description: "当前时间", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true });
  const timeId = timeTool.id;
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id, { toolIds: [timeId] });
    sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "第一问");
    const u = await userNode(sessionId, "第一问");
    const started = Date.now();
    const { runId } = await resendFrom(ctx, sessionId, u.id, "现在几点");
    await settled(runId);
    assert.ok(Date.now() - started < 20_000, "钩子没有等子运行登记（30 秒）");
    assert.equal(checks.length, 1);
    assert.notEqual(checks[0].conv, "1", "主分支是 fork 出来的 conversation");
    assert.deepEqual(checks[0], { runId, convRunId: runId, conv: checks[0].conv, tc: true }, "fork 出的主分支上登记了这次运行");
    assert.equal(activeRunId(sessionId, checks[0].conv), undefined, "运行收尾后登记注销");
    const detail = await readSessionDetail(ctx, sessionId);
    const tr = detail.messages.find((m) => m.role === "toolResult");
    assert.ok(tr && !(tr.data as any)?.isError, "工具在 fork 出的分支上正常执行：" + JSON.stringify(tr));
  } finally {
    await chat.close();
  }
});

test("标签：打上后树节点与会话详情带 label，清空后消失；条目不存在 404", async () => {
  const chat = await chatServer();
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "打标签");
    const u = await userNode(sessionId, "打标签");
    await labelEntry(ctx, sessionId, u.id, "起点");
    assert.equal((await sessionTree(ctx, sessionId)).nodes.find((n) => n.id === u.id)?.label, "起点");
    await labelEntry(ctx, sessionId, u.id, null);
    assert.equal((await sessionTree(ctx, sessionId)).nodes.find((n) => n.id === u.id)?.label, undefined);
    await assert.rejects(() => labelEntry(ctx, sessionId, "99999", "x"), (e: any) => e.status === 404);
  } finally {
    await chat.close();
  }
});

test("运行中：切换、重发、打标签一律 409，不改分支", async () => {
  const hang = await chatServer({ hang: true });
  try {
    const agent = await makeAgent((await makeProvider(hang.base)).id);
    const sessionId = await makeSession(agent.id);
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "会挂住");
    const start = Date.now();
    while (hang.requests() < 1 && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 10));
    const tree = await sessionTree(ctx, sessionId);
    const u = tree.nodes.find((n) => n.role === "user")!;
    assert.ok(u, "运行中也读得到树");
    await assert.rejects(() => navigateSession(ctx, sessionId, null), (e: any) => e.status === 409);
    await assert.rejects(() => resendFrom(ctx, sessionId, u.id, "x"), (e: any) => e.status === 409);
    await assert.rejects(() => labelEntry(ctx, sessionId, u.id, "x"), (e: any) => e.status === 409);
    await cancelKumiRun(ctx, runId);
    await whenRunSettles(runId);
    assert.equal(await countRows("runs", { sessionId }), 1);
  } finally {
    await hang.close();
  }
});

test("含子 Agent 的会话：子 Agent 的条目标为 sub、不算兄弟", async () => {
  const child = await makeAgent("demo");
  const chat = await chatServer({
    onRequest: (body) => {
      const last = body.messages.at(-1);
      if (last?.role === "user" && (body.tools ?? []).some((t) => t.function?.name === "call_agent")) return { tool: { name: "call_agent", args: { name: child.name, input: "子问题" } } };
    },
  });
  try {
    const parent = await makeAgent((await makeProvider(chat.base)).id, { subAgentIds: [child.id] });
    const sessionId = await makeSession(parent.id);
    await run(parent.id, sessionId, "委派");
    const tree = await sessionTree(ctx, sessionId);
    const subNodes = tree.nodes.filter((n) => n.lane === "sub");
    assert.ok(subNodes.some((n) => n.role === "user" && n.preview === "子问题"), JSON.stringify(tree.nodes));
    const rootUser = tree.nodes.find((n) => n.lane === "main" && n.role === "user")!;
    assert.equal(tree.siblings[rootUser.id].total, 1, "子 Agent 的用户消息不算兄弟");
    assert.ok(!Object.keys(tree.siblings).some((k) => subNodes.some((n) => n.id === k)));
    assert.equal(otherBranchUserMessages(tree), 0);
    await assert.rejects(() => navigateSession(ctx, sessionId, subNodes[0].id), (e: any) => e.status === 400);
  } finally {
    await chat.close();
  }
});

test("I1：会话已归档时重发 409，主转录与兄弟数都不变", async () => {
  const chat = await chatServer();
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "第一问");
    await run(agent.id, sessionId, "第二问");
    await updateRows("sessions", { id: sessionId }, { archived: true });
    const before = await sessionTree(ctx, sessionId);
    const u2 = before.nodes.find((n) => n.role === "user" && n.preview === "第二问")!;
    await assert.rejects(() => resendFrom(ctx, sessionId, u2.id, "改"), (e: any) => e.status === 409);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复2"], "失败的重发不能让最后一轮消失");
    const afterTree = await sessionTree(ctx, sessionId);
    assert.equal(afterTree.tipId, before.tipId);
    assert.equal(afterTree.siblings[u2.id].total, 1);
  } finally {
    await chat.close();
  }
});

test("I1：模型连接没有 API Key 时重发 400，分支不变", async () => {
  const chat = await chatServer();
  try {
    const keyed = await makeProvider(chat.base);
    const agent = await makeAgent(keyed.id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "第一问");
    const noKey = await addResource(ctx, "provider", "无密钥", { protocol: "openai", baseUrl: chat.base + "/v1", model: "m", contextWindow: 16000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 });
    const { updateResource } = await import("../server/store");
    await updateResource(ctx, agent.id, agent.name, { ...(agent.data as AgentConfig), providerId: noKey.id });
    const before = await sessionTree(ctx, sessionId);
    const u1 = before.nodes.find((n) => n.role === "user")!;
    await assert.rejects(() => resendFrom(ctx, sessionId, u1.id), (e: any) => e.status === 400);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1"]);
    const afterTree = await sessionTree(ctx, sessionId);
    assert.equal(afterTree.tipId, before.tipId);
    assert.equal(afterTree.siblings[u1.id].total, 1);
  } finally {
    await chat.close();
  }
});
