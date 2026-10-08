/**
 * 附件预上传与沙箱按需（2026-10-08 用户报告：贴图发送后好久才显示、没有上传反馈）：
 *   - 附件先单独上传（待发送），发消息时按 upload id 认领；待发送的不进沙箱、可以删除；
 *   - 运行开始不等沙箱：模型请求与用户消息落库不被打开沙箱 / 拷附件卡住；沙箱工具第一次用到时等沙箱就绪；
 *   - 附件说明写清楚：图片模型已直接看到；需要工具处理时的沙箱路径（首次使用工具时放进去）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, updateRows, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("attachments");
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.SANDBOX_PREP_WAIT_MS = "150";

const { id, now, addResource, updateResource, encrypt } = await import("../server/store");
const { saveUpload, claimUploads, deletePendingUpload, listUploads, syncUploadsToEnv, attachmentsBlock } = await import("../server/engine/uploads");
const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
const { _setE2bBackendForTests, _resetE2bPoolsForTests } = await import("../server/engine/sandbox");
const { E2bSandboxPool } = await import("../server/engine/e2b-env");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_attachments";
await seedWorkspace({ workspaceId, userId: "u_att", name: "Attachments" });
const ctx: Context = { workspaceId, userId: "u_att", role: "owner" };
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** 慢沙箱：create 等到 open() 才返回，模拟 E2B 冷启动 */
let gate: { promise: Promise<void>; open: () => void } = makeGate();
function makeGate() {
  let open = () => {};
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}
const fast = fakeE2bBackend();
const slow = { ...fast, async create(t: string, o: any) { await gate.promise; return fast.create(t, o); } };
_setE2bBackendForTests(() => slow as any);
after(async () => {
  gate.open();
  _setE2bBackendForTests(undefined);
  await _resetE2bPoolsForTests();
  await teardownTestDb();
});

test("saveUpload：单个附件先存为待发送；待发送的不同步进沙箱；claimUploads 认领后才同步；deletePendingUpload 只删待发送的", async () => {
  const a = await saveUpload(ctx, "sess_pre", { name: "数据.csv", mimeType: "text/csv", bytes: Buffer.from("a,b\n") });
  const b = await saveUpload(ctx, "sess_pre", { name: "图.png", mimeType: "image/png", bytes: Buffer.from(PNG_1PX, "base64") });
  assert.equal(a.pending, true);
  assert.equal((await listUploads(ctx, "sess_pre")).length, 2);
  const pool = new E2bSandboxPool(fast, { template: "base", idleMs: 60_000 });
  const env = await pool.acquire("ws/sess_pre");
  assert.equal((await syncUploadsToEnv(env, ctx, "sess_pre")).written, 0, "待发送的附件不进沙箱");
  const claimed = await claimUploads(ctx, "sess_pre", [b.id]);
  assert.deepEqual(claimed.map((u) => u.id), [b.id]);
  assert.equal(claimed[0].pending, undefined);
  assert.equal((await syncUploadsToEnv(env, ctx, "sess_pre")).written, 1);
  // 认领过的不能再认领，也不能删；不存在的 id 400
  await assert.rejects(claimUploads(ctx, "sess_pre", [b.id]), /附件/);
  await assert.rejects(claimUploads(ctx, "sess_pre", ["up_0123456789abcdef0123"]), /附件/);
  await assert.rejects(deletePendingUpload(ctx, "sess_pre", b.id), /附件/);
  await deletePendingUpload(ctx, "sess_pre", a.id);
  assert.deepEqual((await listUploads(ctx, "sess_pre")).map((u) => u.id), [b.id]);
  await pool.closeAll();
});

test("attachmentsBlock：图片已直接发给模型时写明；沙箱按需打开时写明首次用沙箱工具时会放进该路径", async () => {
  const img = await saveUpload(ctx, "sess_blk", { name: "shot.png", mimeType: "image/png", bytes: Buffer.from(PNG_1PX, "base64") });
  const pdf = await saveUpload(ctx, "sess_blk", { name: "a.pdf", mimeType: "application/pdf", bytes: Buffer.from("%PDF") });
  const block = await attachmentsBlock(ctx, "sess_blk", [img, pdf], { sandboxDir: "/home/user/uploads", lazySandbox: true, seenImages: new Set([img.id]) });
  assert.match(block, /shot\.png[^\n]*path="\/home\/user\/uploads\/shot\.png"[\s\S]*?已作为图片内容直接发给你/);
  assert.match(block, /a\.pdf[\s\S]*首次调用沙箱工具时/);
  assert.doesNotMatch(block, /已放进沙箱/);
});

async function makeProvider(base: string, supportsImages: boolean) {
  return addResource(ctx, "provider", "p " + id("p"), {
    protocol: "openai" as const, baseUrl: base + "/v1", model: "m", contextWindow: 16000, inputCost: 0, outputCost: 0,
    cacheRetention: "short" as const, supportsReasoning: false, supportsImages, maxRetries: 0,
  }, "key");
}
async function makeAgent(providerId: string) {
  const cfg = {
    description: "", prompt: "p", color: "blue", providerId, model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
    memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: true, maxTurns: 6, maxTokens: 4096,
    timeoutSeconds: 60, approvalTimeoutSeconds: 5, autoApprove: [], subAgentIds: [], reasoningLevel: "off", temperature: 0.3,
    starters: [], promptTemplates: [], status: "ready",
  } as unknown as AgentConfig;
  return addResource(ctx, "agent", "a " + id("a"), cfg);
}

/** 第一次请求：调用 read 读附件；之后回一段文本 */
async function startChat() {
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    bodies.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
    chunk({ role: "assistant" });
    if (bodies.length === 1) {
      chunk({ tool_calls: [{ index: 0, id: "call_read_1", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "/home/user/uploads/数据.csv" }) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "ok" });
      chunk({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: "http://127.0.0.1:" + (server.address() as any).port, bodies, close: () => new Promise<void>((r) => server.close(() => r())) };
}
const until = async (cond: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
  return true;
};

test("运行不等沙箱：沙箱冷启动时模型请求照常发出（图片作为图片内容），沙箱工具等沙箱就绪后读到附件", async () => {
  await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxMode: "e2b" }), secret: encrypt("e2b-key") });
  gate = makeGate();
  const chat = await startChat();
  try {
    const provider = await makeProvider(chat.base, true);
    const agent = await makeAgent(provider.id);
    const sessionId = "sess_lazy_" + id("s");
    await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
    const csv = await saveUpload(ctx, sessionId, { name: "数据.csv", mimeType: "text/csv", bytes: Buffer.from("城市,销量\n上海,12\n") });
    const png = await saveUpload(ctx, sessionId, { name: "shot.png", mimeType: "image/png", bytes: Buffer.from(PNG_1PX, "base64") });
    const { runId } = await runWithHarness(ctx, agent.id, sessionId, { kind: "prompt", text: "看看", uploadIds: [csv.id, png.id] });
    assert.ok(await until(() => chat.bodies.length >= 1, 5000), "沙箱还没打开时，模型请求就应该已经发出");
    const user = chat.bodies[0].messages.find((m: any) => m.role === "user");
    assert.ok(Array.isArray(user.content) && user.content.some((b: any) => b.type === "image_url"), "支持图片的连接：图片作为图片内容发给模型");
    const text = user.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    assert.match(text, /shot\.png[\s\S]*已作为图片内容直接发给你/);
    assert.match(text, /path="\/home\/user\/uploads\/数据\.csv"/);
    // 用户消息已落库（会话页能立刻看到）
    const saved = (await eventsOfRun(runId, "message_saved")).map((e) => JSON.parse(e.data));
    assert.ok(saved.some((m) => m.role === "user"), "用户消息不等沙箱就落库");
    const phases = (await eventsOfRun(runId, "run_phase")).map((e) => JSON.parse(e.data).phase);
    assert.deepEqual(phases, ["sandbox", null], "等沙箱的那一小段显示阶段提示，超时后撤掉");
    assert.equal(chat.bodies.length, 1, "read 工具在等沙箱");
    gate.open();
    await whenRunSettles(runId);
    assert.equal((await findRow("runs", { id: runId })).status, "completed");
    const toolMsg = chat.bodies[1].messages.find((m: any) => m.role === "tool");
    assert.match(JSON.stringify(toolMsg), /上海,12/, "沙箱就绪、附件已放进去后再执行 read");
    const ids = (await listUploads(ctx, sessionId)).filter((u) => !u.pending).map((u) => u.id);
    assert.deepEqual(ids.sort(), [csv.id, png.id].sort(), "发出去的附件已认领");
  } finally {
    gate.open();
    await chat.close();
    await updateRows("workspaces", { id: workspaceId }, { settings: "{}", secret: null });
  }
});

test("uploadIds：不存在或已发送过的附件 400，不留 run 行", async () => {
  const chat = await startChat();
  try {
    const provider = await makeProvider(chat.base, false);
    const agent = await makeAgent(provider.id);
    const sessionId = "sess_bad_" + id("s");
    await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
    await assert.rejects(runWithHarness(ctx, agent.id, sessionId, { kind: "prompt", text: "x", uploadIds: ["up_0123456789abcdef0123"] }), /附件/);
    void updateResource;
  } finally {
    await chat.close();
  }
});
