/**
 * 应用按使用者的权限检索、读取工作空间资产（server/engine/apps/assets-capability.ts）：kumi.assets.search / read / query / file。
 *   - 以当前打开应用的用户执行：分享给别人的应用里，访问者只看得到自己有权查看的资产；配置类、记忆读不到；
 *   - 都只读，权限是 assets.read（没授权 403）；
 *   - 没登录（公开地址直接打开）、伪造的应用令牌：401，碰不到资产；
 *   - 应用里调 Agent（agents.chat）：Agent 同样能按意图检索，权限是访问者的。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows, updateRows } from "./helpers/db.ts";

process.env.APP_INVOKE_PER_MINUTE = "100000";
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
await setupTestDb("apps-assets");
const { startAppsPlatform, addMember, addAgent, publishTestApp } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;

// 假模型：第一轮 search_assets「周报」，拿到结果后把名字写进回答
const bodies: any[] = [];
const model: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  bodies.push(body);
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = (delta: any, finish: any = null) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
  chunk({ role: "assistant" });
  const tool = [...body.messages].reverse().find((m: any) => m.role === "tool");
  if (!tool && (body.tools ?? []).some((t: any) => t.function.name === "search_assets")) {
    chunk({ tool_calls: [{ index: 0, id: "call_s", type: "function", function: { name: "search_assets", arguments: JSON.stringify({ query: "周报" }) } }] });
    chunk({}, "tool_calls");
  } else {
    const text = tool ? (typeof tool.content === "string" ? tool.content : tool.content.map((c: any) => c.text ?? "").join("")) : "";
    // 工具结果里对象数组一条一行（shared/tool-json.ts，ba566c74）：`"name":"…"` 与缩进写法 `"name": "…"` 都认
    const names = [...text.matchAll(/"name": ?"([^"]+)"/g)].map((m) => m[1]);
    chunk({ content: "找到：" + names.join("、") });
    chunk({}, "stop");
  }
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
after(async () => {
  server.closeAllConnections();
  server.close();
  model.close();
  await platform.close();
  await teardownTestDb();
});

const { addResource } = await import("../server/store");
const { createAsset } = await import("../server/assets/repo");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { ensureAppTable, insertRows } = await import("../server/engine/tables/store");

const workspaceId = "ws_apps_assets";
const { ctx: a } = await seedWorkspace({ workspaceId, userId: "u_aa_a", name: "AA" });
const b = await addMember(workspaceId, "u_aa_b");
const page = (ctx: any, name: string, content: string, visibility?: "view") => createAsset(ctx, "page", name, { content, description: "" }, { parentId: null, ...(visibility ? { visibility } : {}) });
const shared = await page(a, "周报 第 1 周", "<h1>周报</h1><p>本周上线了新品礼盒。</p>", "view");
const aPrivate = await page(a, "A 的私有周报", "<p>只有 A 能看</p>");
const bPrivate = await page(b, "B 的周报草稿", "<p>只有 B 能看</p>");
await addResource(a, "provider", "周报模型连接", { protocol: "openai", baseUrl: "http://127.0.0.1:1/v1", model: "m", contextWindow: 1000, inputCost: 0, outputCost: 0 } as any, "sk-secret");
const th = await ensureAppTable(a, { ref: "res:app_aa_budget", name: "预算" }, { name: "budget", title: "预算表", scope: "shared", columns: [{ name: "item", type: "text" }, { name: "amount", type: "number" }] } as any, "");
await insertRows(th, { ctx: a, canEditAll: true }, [{ item: "直播", amount: 45 }, { item: "搜索", amount: 30 }]);
const table = (await findRows("assets", { workspaceId, kind: "table", locatorId: th.id }))[0];

// Agent：用假模型（默认开着读取工作空间资产）
const provider = await addResource(a, "provider", "假模型", { protocol: "openai" as const, baseUrl: `http://127.0.0.1:${(model.address() as any).port}/v1`, model: "m", contextWindow: 64000, inputCost: 0, outputCost: 0, cacheRetention: "short" as const, supportsReasoning: false, supportsImages: false, maxRetries: 0 }, "key");
const helper = await addAgent(a, "周报助手");
{
  const row = (await findRows("assets", { id: helper }))[0];
  const d = (await findRows("asset_agents", { id: row.locatorId }))[0];
  await updateRows("asset_agents", { id: d.id }, { config: JSON.stringify({ ...JSON.parse(d.config), providerId: provider.id, model: "" }) });
}

// a 做的应用分享给工作空间，b 安装（访问者）
const app = await publishTestApp(a, "weekly-board", { permissions: ["assets.read", "agents.chat:helper"], agents: { helper: { description: "汇总周报" } } } as any);
const ref = apps.refOf(app.id);
await apps.setVisibility(a, ref, "workspace");
await apps.autoInstallForCreator(a, ref, { helper });
await apps.install(b, ref, { agentBindings: { helper } });
const call = (ctx: any, cap: string, args: unknown = {}) => invokeCapability(ctx, ref as any, cap, args, () => {}) as Promise<any>;

test("assets.search：以打开应用的人的权限检索——访问者 B 看得到共享的和自己的，看不到作者 A 的私有页面；A 反过来也一样；配置类不出现", async () => {
  const forB = (await call(b, "assets.search", { query: "周报" })).results.map((x: any) => x.name);
  assert.ok(forB.includes("周报 第 1 周") && forB.includes("B 的周报草稿"));
  assert.ok(!forB.includes("A 的私有周报"));
  assert.ok(!forB.some((n: string) => n.includes("模型连接")));
  const forA = (await call(a, "assets.search", { query: "周报" })).results.map((x: any) => x.name);
  assert.ok(forA.includes("A 的私有周报") && !forA.includes("B 的周报草稿"));
  const pages = await call(b, "assets.search", { query: "周报", kind: "page" });
  assert.ok(pages.results.every((x: any) => x.kind === "page"));
  await assert.rejects(call(b, "assets.search", { query: "周报", kind: "provider" }), (e: any) => e.status === 400);
});

test("assets.read：与 Agent 同一组函数（页面转成文本）；看不到的 404，不透露名字；配置类 403", async () => {
  const r = await call(b, "assets.read", { id: shared.id });
  assert.equal(r.name, "周报 第 1 周");
  assert.match(r.content, /^# 周报\n\n本周上线了新品礼盒。/);
  await assert.rejects(call(b, "assets.read", { id: aPrivate.id }), (e: any) => e.status === 404 && !String(e.message).includes("A 的私有"));
  const prov = (await findRows("assets", { workspaceId, kind: "provider" }))[0];
  await assert.rejects(call(b, "assets.read", { id: prov.id }), (e: any) => e.status === 403);
  await assert.rejects(call(b, "assets.file", { id: aPrivate.id }), (e: any) => e.status === 404);
});

test("assets.query：查有权限的数据表（与 query_table 同一个函数，可统计）；不是数据表 400", async () => {
  const q = await call(b, "assets.query", { id: table.id, aggregate: { metrics: [{ op: "sum", column: "amount" }] } });
  assert.equal(q.groups[0].sum_amount, 75);
  const rows = await call(b, "assets.query", { id: table.id, sort: "-amount", limit: 1 });
  assert.equal(rows.total, 2);
  assert.equal(rows.rows[0].item, "直播");
  await assert.rejects(call(b, "assets.query", { id: shared.id }), (e: any) => e.status === 400);
});

test("没有授权 assets.read：search / read / query / file 一律 403 permission_denied", async () => {
  const bare = await publishTestApp(a, "no-assets", { permissions: ["user.read"] });
  const r2 = apps.refOf(bare.id);
  await apps.setVisibility(a, r2, "workspace");
  await apps.install(b, r2, {});
  for (const cap of ["assets.search", "assets.read", "assets.query", "assets.file"])
    await assert.rejects(invokeCapability(b, r2 as any, cap, cap === "assets.search" ? { query: "周报" } : { id: shared.id }, () => {}), (e: any) => e.status === 403 && e.code === "permission_denied", cap);
});

test("匿名访问（公开地址直接打开、没有登录）与伪造的应用令牌：401，碰不到资产", async () => {
  const post = (headers: Record<string, string>) =>
    fetch(`${base}/api/apps/${encodeURIComponent(ref)}/invoke`, { method: "POST", headers: { "Content-Type": "application/json", origin: base, ...headers }, body: JSON.stringify({ capability: "assets.search", args: { query: "周报" } }) });
  const anon = await post({});
  assert.equal(anon.status, 401);
  assert.doesNotMatch(await anon.text(), /周报 第 1 周/);
  assert.equal((await post({ Authorization: "Bearer app_" + "z".repeat(43) })).status, 401);
  for (const cap of ["assets.read", "assets.query", "assets.file"]) {
    const r = await fetch(`${base}/api/apps/${encodeURIComponent(ref)}/invoke`, { method: "POST", headers: { "Content-Type": "application/json", origin: base }, body: JSON.stringify({ capability: cap, args: { id: shared.id } }) });
    assert.equal(r.status, 401, cap);
  }
});

test("应用里调 Agent（agents.chat）：Agent 有 search_assets，按访问者 B 的权限检索", async () => {
  const before = bodies.length;
  const out: any = await call(b, "agents.chat", { slot: "helper", input: "汇总一下周报" });
  assert.equal(out.status, "completed", JSON.stringify(out));
  const first = bodies[before];
  assert.ok(first.tools.some((t: any) => t.function.name === "search_assets"));
  assert.match(out.text, /周报 第 1 周/);
  assert.match(out.text, /B 的周报草稿/);
  assert.doesNotMatch(out.text, /A 的私有周报/);
});
