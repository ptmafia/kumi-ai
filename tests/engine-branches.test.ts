import { oldRuntimeOnly } from "./helpers/runtime.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows, countRows } from "./helpers/db.ts";

await setupTestDb("branches");
after(async () => {
  await teardownTestDb();
});
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, now, addResource } = await import("../server/store");
const { runWithHarness, whenRunSettles, cancelKumiRun } = await import("../server/engine/wiring");
const { sessionTree, navigateSession, resendFrom, labelEntry, otherBranchUserMessages } = await import("../server/engine/branches");
const { readSessionDetail } = await import("../server/engine/session-read");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_branches";
await seedWorkspace({ workspaceId, userId: "u_br", name: "Branches" });
const ctx: Context = { workspaceId, userId: "u_br", role: "owner" };

/** 每次请求回"回复N"（N 递增）；hang=true 时永不回复。 */
async function chatServer(opts: { hang?: boolean } = {}) {
  let n = 0;
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer(async (req, res) => {
    n++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (opts.hang) return;
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" }); chunk({ content: "回复" + n }); chunk({}, "stop");
    res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: "http://127.0.0.1:" + (server.address() as any).port, requests: () => n, close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }) };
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
async function run(agentId: string, sessionId: string, text: string) {
  const { runId } = await runWithHarness(ctx, agentId, sessionId, text);
  await whenRunSettles(runId);
  assert.equal((await findRow("runs", { id: runId })).status, "completed");
  return runId;
}
const texts = async (sessionId: string) => (await readSessionDetail(ctx, sessionId)).messages.map((m) => m.content);

test("两轮对话后：树有 4 个主分支节点，兄弟数都是 1；编辑重发第二问形成兄弟分支；切回旧分支后主转录恢复旧内容", oldRuntimeOnly("收尾批 E1：分支改 fork"), async () => {
  const chat = await chatServer();
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "第一问");
    await run(agent.id, sessionId, "第二问");
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复2"]);
    let tree = await sessionTree(ctx, sessionId);
    const mainNodes = tree.nodes.filter((n) => n.lane === "main");
    assert.equal(mainNodes.length, 4);
    const u2 = mainNodes.find((n) => n.role === "user" && n.preview === "第二问")!;
    assert.deepEqual(tree.siblings[u2.id], { index: 0, total: 1, targets: [tree.siblings[u2.id].targets[0]] });

    // 编辑重发第二问
    const { runId } = await resendFrom(ctx, sessionId, u2.id, "第二问（改）");
    await whenRunSettles(runId);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问（改）", "回复3"]);
    tree = await sessionTree(ctx, sessionId);
    const u2b = tree.nodes.find((n) => n.role === "user" && n.preview === "第二问（改）")!;
    assert.equal(u2b.lane, "main");
    assert.equal(tree.siblings[u2b.id].total, 2);
    assert.equal(tree.siblings[u2b.id].index, 1, "新分支排在后面");
    const oldNode = tree.nodes.find((n) => n.id === u2.id)!;
    assert.equal(oldNode.lane, "alt", "旧的第二问现在是备选分支");
    assert.equal(tree.nodes.filter((n) => n.role === "user" && n.preview === "第一问").length, 1, "第一问没有兄弟");
    assert.equal(otherBranchUserMessages(tree), 1, "页头统计按整个会话：当前分支之外还有 1 条提问（旧的第二问）");

    // 切回旧分支：target 是旧分支的叶子（回复2）
    const target = tree.siblings[u2b.id].targets[0];
    assert.equal(tree.nodes.find((n) => n.id === target)?.preview, "回复2");
    await navigateSession(ctx, sessionId, target);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复2"]);
    tree = await sessionTree(ctx, sessionId);
    assert.equal(tree.siblings[u2.id].index, 0);
    assert.equal(tree.siblings[u2.id].total, 2);

    // 重新生成 = 用原文重发：又多一个兄弟
    const again = await resendFrom(ctx, sessionId, u2.id);
    await whenRunSettles(again.runId);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复4"]);
    tree = await sessionTree(ctx, sessionId);
    const current = tree.nodes.find((n) => n.role === "user" && n.preview === "第二问" && n.lane === "main")!;
    assert.equal(tree.siblings[current.id].total, 3);
    assert.equal(otherBranchUserMessages(tree), 2, "另外两个分支各有一条提问");
  } finally {
    await chat.close();
  }
});

test("标签：setLabel 后树节点带 label，清空后消失", oldRuntimeOnly("收尾批 E1：分支改 fork"), async () => {
  const chat = await chatServer();
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "打标签");
    let tree = await sessionTree(ctx, sessionId);
    const u = tree.nodes.find((n) => n.role === "user")!;
    await labelEntry(ctx, sessionId, u.id, "起点");
    tree = await sessionTree(ctx, sessionId);
    assert.equal(tree.nodes.find((n) => n.id === u.id)?.label, "起点");
    await labelEntry(ctx, sessionId, u.id, null);
    tree = await sessionTree(ctx, sessionId);
    assert.equal(tree.nodes.find((n) => n.id === u.id)?.label, undefined);
  } finally {
    await chat.close();
  }
});

test("运行中：导航、重发、打标签一律 409，不改树", oldRuntimeOnly("收尾批 E1：分支改 fork"), async () => {
  const hang = await chatServer({ hang: true });
  try {
    const agent = await makeAgent((await makeProvider(hang.base)).id);
    const sessionId = await makeSession(agent.id);
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, "会挂住");
    const start = Date.now();
    while (hang.requests() < 1 && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 10));
    const tree = await sessionTree(ctx, sessionId);
    const u = tree.nodes.find((n) => n.role === "user")!;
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

test("含子 Agent 的会话：子 lane 的条目标为 sub、不算主分支根级用户消息的兄弟", oldRuntimeOnly("收尾批 E1：分支改 fork"), async () => {
  const child = await makeAgent("demo");
  const chat = (() => {
    let n = 0;
    const server = createServer(async (req, res) => {
      n++;
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta: any, finish: any = null) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
      chunk({ role: "assistant" });
      const last = body.messages?.[body.messages.length - 1];
      if (last?.role === "user" && (body.tools || []).some((t: any) => t.function?.name === "call_agent")) {
        chunk({ tool_calls: [{ index: 0, id: "call_b1", type: "function", function: { name: "call_agent", arguments: JSON.stringify({ name: child.name, input: "子问题" }) } }] });
        chunk({}, "tool_calls");
      } else { chunk({ content: "父总结" }); chunk({}, "stop"); }
      res.end("data: [DONE]\n\n");
    });
    return { server, listen: () => new Promise<void>((r) => server.listen(0, "127.0.0.1", r)), base: () => "http://127.0.0.1:" + (server.address() as any).port };
  })();
  await chat.listen();
  try {
    const parent = await makeAgent((await makeProvider(chat.base())).id, { subAgentIds: [child.id] });
    const sessionId = await makeSession(parent.id);
    await run(parent.id, sessionId, "委派");
    const tree = await sessionTree(ctx, sessionId);
    const subNodes = tree.nodes.filter((n) => n.lane === "sub");
    assert.ok(subNodes.length >= 2, "子 lane 至少有用户消息与回复");
    assert.ok(subNodes.some((n) => n.role === "user" && n.preview === "子问题"));
    const rootUser = tree.nodes.find((n) => n.lane === "main" && n.role === "user")!;
    assert.equal(tree.siblings[rootUser.id].total, 1, "子 lane 的根级用户消息不算兄弟");
    assert.ok(!Object.keys(tree.siblings).some((k) => subNodes.some((n) => n.id === k)), "子条目不参与兄弟计算");
  } finally {
    await new Promise<void>((r) => chat.server.close(() => r()));
  }
});

// ---- 第二部分终审修复 I1：重发失败不能先动树 ----
test("I1：会话已归档时 resendFrom 返回 409，主转录与兄弟数都不变", oldRuntimeOnly("收尾批 E1：分支改 fork"), async () => {
  const chat = await chatServer();
  try {
    const agent = await makeAgent((await makeProvider(chat.base)).id);
    const sessionId = await makeSession(agent.id);
    await run(agent.id, sessionId, "第一问");
    await run(agent.id, sessionId, "第二问");
    const { updateRows } = await import("./helpers/db.ts");
    await updateRows("sessions", { id: sessionId }, { archived: true });
    const before = await sessionTree(ctx, sessionId);
    const u2 = before.nodes.find((n) => n.role === "user" && n.preview === "第二问")!;
    await assert.rejects(() => resendFrom(ctx, sessionId, u2.id, "改"), (e: any) => e.status === 409);
    assert.deepEqual(await texts(sessionId), ["第一问", "回复1", "第二问", "回复2"], "失败的重发不能让最后一轮消失");
    const after = await sessionTree(ctx, sessionId);
    assert.equal(after.tipId, before.tipId);
    assert.equal(after.siblings[u2.id].total, 1);
  } finally {
    await chat.close();
  }
});

test("I1：模型连接没有 API Key 时 resendFrom 返回 400，树不变", oldRuntimeOnly("收尾批 E1：分支改 fork"), async () => {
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
    assert.equal((await sessionTree(ctx, sessionId)).tipId, before.tipId);
  } finally {
    await chat.close();
  }
});
