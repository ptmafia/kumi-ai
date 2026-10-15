/** 非流式能力调用的取消（fix/stab-c1，3008 走查 P1-1）：应用那边取消或页面关了（连接断开）时，把取消传给能力——实时取数停下，不再白占平台调用。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("apps-invoke-cancel");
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
const apps = await import("../server/engine/apps/installs");
const { registerCapability } = await import("../server/engine/apps/capabilities");
const { z } = await import("zod");

await seedWorkspace({ workspaceId: "ws_cancel", userId: "u_cancel", name: "Cancel" });
const { ctx } = { ctx: { workspaceId: "ws_cancel", userId: "u_cancel" } as any };
let cookie = "";
await new Promise<void>((resolve) => {
  const fake: any = { setHeader: (_: string, v: string) => (cookie = v.split(";")[0]) };
  void setLogin(fake, "u_cancel").then(resolve);
});
const headers = { cookie, "x-workspace-id": "ws_cancel", "content-type": "application/json" };

let sawAbort = false;
let started = false;
// 非流式的慢能力：一直等到被取消
registerCapability({
  name: "test.wait",
  scope: () => "user.read",
  schema: z.object({}).strict(),
  handler: async (c: { signal?: AbortSignal }) => {
    started = true;
    await new Promise<void>((resolve) => {
      if (!c.signal) return;
      c.signal.addEventListener("abort", () => ((sawAbort = true), resolve()));
    });
    return "never";
  },
});
registerCapability({ name: "test.fast", scope: () => "user.read", schema: z.object({}).strict(), handler: async (c: { signal?: AbortSignal }) => ({ hasSignal: !!c.signal, aborted: !!c.signal?.aborted }) });

test("非流式调用：连接断开后能力收到取消；正常结束的调用照常返回、不误取消", async () => {
  const app = await publishTestApp(ctx, "cancel-app", { permissions: ["user.read"] });
  const ref = apps.refOf(app.id);
  await apps.autoInstallForCreator(ctx, ref, {});
  const ok = await fetch(`${base}/api/apps/${encodeURIComponent(ref)}/invoke`, { method: "POST", headers, body: JSON.stringify({ capability: "test.fast", args: {} }) });
  assert.deepEqual(await ok.json(), { value: { hasSignal: true, aborted: false } });
  const ac = new AbortController();
  const p = fetch(`${base}/api/apps/${encodeURIComponent(ref)}/invoke`, { method: "POST", headers, body: JSON.stringify({ capability: "test.wait", args: {} }), signal: ac.signal }).catch((e) => e);
  for (let i = 0; i < 100 && !started; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(started);
  ac.abort();
  await p;
  for (let i = 0; i < 100 && !sawAbort; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(sawAbort, true, "能力收到了取消");
});
