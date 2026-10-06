/** 长连接心跳：应用的流式调用与会话事件流在长时间没有数据时也要定期发注释行，防止代理断开空闲连接。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

process.env.SSE_HEARTBEAT_MS = "40";
await setupTestDb("apps-sse");
const { startAppsPlatform, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api");
const { setLogin } = await import("../server/auth");
const server = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
after(async () => {
  server.close();
  await platform.close();
  await teardownTestDb();
});
const { now } = await import("../server/store");
const apps = await import("../server/studio/apps/installs");
const { registerCapability } = await import("../server/studio/apps/capabilities");
const { z } = await import("zod");

const { ctx } = await seedWorkspace({ workspaceId: "ws_sse", userId: "u_sse", name: "SSE" });
// 拿一个登录 Cookie
let cookie = "";
await new Promise<void>((resolve) => {
  const fake: any = { setHeader: (_: string, v: string) => (cookie = v.split(";")[0]) };
  void setLogin(fake, "u_sse").then(resolve);
});
const headers = { cookie, "x-workspace-id": "ws_sse", "content-type": "application/json" };

// 测试用的慢流式能力：200ms 内什么都不发，然后结束
registerCapability({ name: "test.slow", stream: true, scope: () => "user.read", schema: z.object({}).strict(), handler: async () => (await new Promise((r) => setTimeout(r, 200)), "done") });

test("应用的流式调用：等待期间定期发心跳注释，最后照常给出结果", async () => {
  const app = await publishTestApp(ctx, "sse-app", { permissions: ["user.read"] });
  const ref = apps.refOf(app.id);
  await apps.autoInstallForCreator(ctx, ref, {});
  const r = await fetch(`${base}/api/apps/${encodeURIComponent(ref)}/invoke`, { method: "POST", headers, body: JSON.stringify({ capability: "test.slow", args: {} }) });
  const body = await r.text();
  assert.match(r.headers.get("content-type") ?? "", /event-stream/);
  assert.ok((body.match(/^: ping$/gm) ?? []).length >= 2, body);
  assert.match(body, /"done":true,"value":"done"/);
});

test("会话事件流：运行在途但没有新事件时也定期发心跳", async () => {
  await insertRow("sessions", { id: "s_sse", workspaceId: "ws_sse", agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: "run_sse", workspaceId: "ws_sse", sessionId: "s_sse", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const ac = new AbortController();
  const r = await fetch(`${base}/api/runs/run_sse/events`, { headers, signal: ac.signal });
  const reader = r.body!.getReader();
  let text = "";
  const deadline = Date.now() + 300;
  while (Date.now() < deadline && (text.match(/^: ping$/gm) ?? []).length < 2) {
    const next = await Promise.race([reader.read(), new Promise<{ timeout: true }>((r) => setTimeout(() => r({ timeout: true }), deadline - Date.now() + 10))]);
    if ("timeout" in next || next.done) break;
    text += new TextDecoder().decode(next.value);
  }
  ac.abort();
  assert.ok((text.match(/^: ping$/gm) ?? []).length >= 2, text);
});
