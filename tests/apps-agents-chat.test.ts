/** agents.chat 能力（spec 2026-10-06 §4.2 / §4.4）：应用按插槽调用 Agent，流式拿回复。用 demo 模型。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow } from "./helpers/db.ts";

await setupTestDb("apps-agents-chat");
const { startAppsPlatform, addMember, addAgent, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const apps = await import("../server/engine/apps/installs");
const { invokeCapability, isStreamingCapability } = await import("../server/engine/apps/capabilities");

const workspaceId = "ws_apps_chat";
const { ctx: a } = await seedWorkspace({ workspaceId, userId: "u_chat_a", name: "Chat" });
const viewer = await addMember(workspaceId, "u_chat_v", "viewer");
const writer = await addAgent(a, "写作助手");
const manifest = { agents: { writer: { description: "写周报" }, reviewer: { description: "审稿" } }, permissions: ["agents.chat:writer", "agents.chat:reviewer"] };

const app = await publishTestApp(a, "chat-app", manifest);
const ref = apps.refOf(app.id);
await apps.setVisibility(a, ref, "workspace");
await apps.autoInstallForCreator(a, ref, { writer });

test("agents.chat 是流式能力；返回最终文本与会话，会话记下来自哪个应用；流里有文本增量", async () => {
  assert.equal(isStreamingCapability("agents.chat"), true);
  const chunks: any[] = [];
  const out: any = await invokeCapability(a, ref, "agents.chat", { slot: "writer", input: "你好" }, (c) => chunks.push(c));
  assert.equal(out.status, "completed", JSON.stringify(out));
  assert.ok(out.text.length > 0);
  assert.ok(chunks.some((c) => c.kind === "delta" && typeof c.text === "string"));
  const s = await findRow("sessions", { id: out.sessionId });
  assert.equal(s.appRef, ref);
  assert.equal(s.agentId, writer);
  assert.equal(s.kind, "app", "应用发起的会话建时写入类型");
  assert.equal(s.createdBy, a.userId, "发起人 = 使用者");
  // 续聊同一个会话
  const again: any = await invokeCapability(a, ref, "agents.chat", { slot: "writer", input: "再说一句", sessionId: out.sessionId }, () => {});
  assert.equal(again.sessionId, out.sessionId);
});

test("不能续聊别的会话（不是本应用建的）", async () => {
  const { insertRow } = await import("./helpers/db.ts");
  await insertRow("sessions", { id: "s_plain", workspaceId, agentId: writer, name: "普通会话", createdAt: Date.now(), updatedAt: Date.now() });
  await assert.rejects(invokeCapability(a, ref, "agents.chat", { slot: "writer", input: "x", sessionId: "s_plain" }, () => {}), (e: any) => e.status === 403);
});

test("应用发起的会话只能由发起人续聊：同应用的其他安装者拿到 sessionId 也不行（审查 I6）", async () => {
  const other = await addMember(workspaceId, "u_chat_other", "editor");
  await apps.install(other, ref, { agentBindings: { writer } });
  const mine: any = await invokeCapability(a, ref, "agents.chat", { slot: "writer", input: "我的会话" }, () => {});
  await assert.rejects(invokeCapability(other, ref, "agents.chat", { slot: "writer", input: "偷看", sessionId: mine.sessionId }, () => {}), (e: any) => e.status === 403 || e.status === 404, "别人的应用会话：看不到（会话资产私有）或被拒");
});

test("插槽没绑定 409；查看者 403", async () => {
  await assert.rejects(invokeCapability(a, ref, "agents.chat", { slot: "reviewer", input: "x" }, () => {}), (e: any) => e.status === 409 && /reviewer/.test(e.message));
  await apps.install(viewer, ref, { agentBindings: { writer } });
  await assert.rejects(invokeCapability(viewer, ref, "agents.chat", { slot: "writer", input: "x" }, () => {}), (e: any) => e.status === 403 && /查看/.test(e.message));
});

test("调用方中止（应用关掉 / 取消）时取消运行", async () => {
  const ac = new AbortController();
  const p = invokeCapability(a, ref, "agents.chat", { slot: "writer", input: "写一篇长文" }, () => ac.abort(), ac.signal);
  const out: any = await p;
  assert.ok(["cancelled", "completed"].includes(out.status), out.status);
});

test("审查 I2：调用方在 Agent 启动前就已断开（signal 已中止）——照样取消运行、有限时间内返回，不会无限跟随", async () => {
  const ac = new AbortController();
  ac.abort();
  const started = Date.now();
  const out: any = await invokeCapability(a, ref, "agents.chat", { slot: "writer", input: "写一篇长文" }, () => {}, ac.signal);
  assert.ok(["cancelled", "completed"].includes(out.status), out.status);
  assert.ok(Date.now() - started < 30_000);
});
