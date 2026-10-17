/**
 * 连接页「最近一次取数」（乔布斯评审 P2-9）：
 * 根因：列表右侧的「未使用」只数绑定了这个集成的自建 Agent（src/app/usage.ts agentsUsing 的 integrationIds），
 * 而 Kumi 与本体取数直接用集成、从不绑定——每天都在取数的 Meta 集成于是被标「未使用」。
 * 修法：集成每次成功调用时记一下时间（server/integrations/usage.ts，按集成一行，60 秒内不重复写），
 * GET /integrations/connections 每一项带 lastUsedAt；卡片写「最近一次取数 11:29」，从没取过写「还没取过数」，不再按 Agent 绑定数判断。
 * 失败的调用（平台回 5xx、超时）不算取到数。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "400";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("integration-last-used");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const { sha, resource } = await import("../server/store");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { flushIntegrationUsage } = await import("../server/integrations/usage.ts");

const platform: Server = createServer((req, res) => {
  if (req.url?.includes("/fail")) {
    res.writeHead(500, { "content-type": "application/json" });
    return res.end("{}");
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true }));
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as any).port;
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  for (const s of [server, platform]) {
    s.closeAllConnections();
    s.close();
  }
  await teardownTestDb();
});

const ws = "ws_ilu";
await seedWorkspace({ workspaceId: ws, userId: "u_ilu", name: "ILU" });
const owner = { workspaceId: ws, userId: "u_ilu", role: "owner" as const };
await insertRow("auth_sessions", { token: sha("tok_u_ilu"), userId: "u_ilu", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: "kumi_session=tok_u_ilu", "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const actions = [
  { name: "read", title: "读", description: "", method: "GET", path: "/ok", input: { type: "object", properties: {} }, effect: "read" },
  { name: "fail", title: "出错", description: "", method: "GET", path: "/fail", input: { type: "object", properties: {} }, effect: "read" },
];
const make = async (slug: string) => {
  const r = await call("/resources", "POST", { kind: "integration", name: slug, data: { slug, description: "", baseUrl: PLATFORM + "/v1", auth: { type: "none" }, credentialScope: "workspace", headers: {}, actions, status: "ready" } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id as string;
};

test("成功取数后连接列表带 lastUsedAt；从没取过的没有；失败的调用不算", async () => {
  const used = await make("meta-used");
  const never = await make("meta-never");
  const failed = await make("meta-failed");
  const before = Date.now();
  await callIntegration(owner, (await resource(owner, used, "integration")) as any, "read", {});
  await callIntegration(owner, (await resource(owner, failed, "integration")) as any, "fail", {}).catch(() => null);
  await flushIntegrationUsage();
  const r = await call("/integrations/connections");
  assert.equal(r.status, 200);
  assert.ok(r.body[used].lastUsedAt >= before, JSON.stringify(r.body[used]));
  assert.equal(r.body[never].lastUsedAt, undefined);
  assert.equal(r.body[failed].lastUsedAt, undefined);
});

test("删除集成时它的取数记录一起删", async () => {
  const id = await make("meta-gone");
  await callIntegration(owner, (await resource(owner, id, "integration")) as any, "read", {});
  await flushIntegrationUsage();
  assert.equal((await call(`/resources/${id}`, "DELETE")).status, 200);
  const { repo } = await import("../server/db/data-source.ts");
  const { IntegrationUsage } = await import("../server/db/entities.ts");
  assert.equal(await repo(IntegrationUsage).countBy({ integrationId: id }), 0);
});
