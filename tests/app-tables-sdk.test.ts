/**
 * 数据表的 SDK 端到端（docs/superpowers/specs/2026-10-09-app-tables-design.md §8）：
 *   1. 界面：kumi-sdk.js → 真正的宿主（src/features/ui-host/host.ts）→ 能力管线 → 数据库；kumi.tables.<表名> 的 Proxy、KumiError 的 code / details；
 *   2. 工具：Kumi 签名 → 真实分发 Worker 验签 → 包装器 → 应用的 tools.js 里用 kumi.tables 回调本地 Kumi API。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
// @ts-ignore 零依赖 ESM，随模板打包进应用；类型见同目录 kumi-sdk.d.ts
import { createKumi, KumiError } from "../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js";
import { createUiHost } from "../src/features/ui-host/host.ts";

const SECRET = "tables-dispatch-secret";
process.env.CF_DISPATCH_SECRET = SECRET;
process.env.APP_INVOKE_PER_MINUTE = "100000";
await setupTestDb("app-tables-sdk");
const { startAppsPlatform, addAgent } = await import("./helpers/apps.ts");
const { startFakeEdge } = await import("./helpers/fake-edge.ts");
const platform = await startAppsPlatform();
const edge = await startFakeEdge(platform.fake, SECRET);
process.env.CF_PUBLISH_URL_TEMPLATE = edge.template;
const { handleApi } = await import("../server/api");
const server = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.KUMI_PUBLIC_URL = `http://127.0.0.1:${(server.address() as any).port}`;
after(async () => {
  server.close();
  await edge.close();
  await platform.close();
  await teardownTestDb();
  delete process.env.CF_DISPATCH_SECRET;
  delete process.env.KUMI_PUBLIC_URL;
});

const { now } = await import("../server/store");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
const { parseManifest } = await import("../server/engine/apps/manifest");
const { compileTools } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/pi-agent-core");
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_tables_sdk";
const { ctx } = await seedWorkspace({ workspaceId, userId: "u_sdk", name: "SDK" });
const agentId = await addAgent(ctx, "线索助手");

const TOOLS_JS = `export default {
  async add_lead(args, { kumi }) {
    const r = await kumi.tables.leads.insert({ name: args.name, amount: args.amount });
    return { id: r._id };
  },
  async pipeline(_a, { kumi }) {
    const { groups } = await kumi.tables.leads.aggregate({ metrics: [{ op: "count" }, { op: "sum", column: "amount" }] });
    return groups[0];
  },
  async bad(_a, { kumi }) {
    try { await kumi.tables.table("leads").insert({ amount: "x" }); return "no error"; }
    catch (e) { return { code: e.code, column: e.details && e.details.column, status: e.status }; }
  },
};`;
const manifest = parseManifest({
  manifestVersion: 2,
  name: "线索",
  permissions: ["data.shared"],
  tables: [{ name: "leads", scope: "shared", columns: [{ name: "name", type: "text", required: true }, { name: "amount", type: "currency" }] }],
  tools: [
    { name: "add_lead", description: "记一条线索", parameters: { type: "object", properties: { name: { type: "string" }, amount: { type: "number" } }, required: ["name"] }, effect: "write" },
    { name: "pipeline", description: "线索统计", parameters: { type: "object", properties: {} }, effect: "read" },
    { name: "bad", description: "写一条不合法的", parameters: { type: "object", properties: {} }, effect: "write" },
  ],
});
const app = await publishFilesAsApp(ctx, platformPublishConfig()!, "leads", { "/index.html": Buffer.from("<h1>线索</h1>"), "/.kumi/tools.js": Buffer.from(TOOLS_JS) }, { manifest });
const ref = apps.refOf(app.id);
await apps.autoInstallForCreator(ctx, ref, {});

// ---- 界面：一对假 window 接真宿主 ----
type Listener = (e: { data: any; origin: string; source: any }) => void;
const APP = "https://a-1-leads.apps.example.com";
const HOST = "https://kumi.example.com";
function connect() {
  const mk = () => {
    const listeners: Listener[] = [];
    return { listeners, addEventListener: (_: string, fn: Listener) => listeners.push(fn), removeEventListener: (_: string, fn: Listener) => listeners.splice(listeners.indexOf(fn), 1), postMessage: (_m: any, _t: string) => {} };
  };
  const a = mk();
  const h = mk();
  a.postMessage = (msg) => queueMicrotask(() => a.listeners.slice().forEach((l) => l({ data: msg, origin: HOST, source: h })));
  h.postMessage = (msg) => queueMicrotask(() => h.listeners.slice().forEach((l) => l({ data: msg, origin: APP, source: a })));
  createUiHost({
    win: h,
    frameWindow: () => a,
    origin: APP,
    view: "page",
    context: () => ({ theme: "light", locale: "zh-CN" }),
    app: { appRef: ref, appVersion: 1, scopes: ["data.shared"] },
    // 与 AppPage 同样把 kumi/invoke 转给服务端的能力管线（这里直接调，错误对象的 status / code / details 与 HTTP 层一致）
    handlers: { invoke: (cap, args, onChunk) => invokeCapability(ctx, ref as any, cap, args, onChunk) },
  });
  return createKumi({ self: a as any, target: h as any, timeoutMs: 1000 });
}

test("界面 SDK：kumi.tables.<表名> 增删改查与统计，tables.list，await kumi.tables 不会挂住", async () => {
  const kumi = connect();
  await kumi.ready();
  assert.deepEqual((await kumi.tables.list()).map((t: any) => t.name), ["leads"]);
  const r = await kumi.tables.leads.insert({ name: "Acme", amount: 1200 });
  assert.equal(r.name, "Acme");
  await kumi.tables.leads.insertMany([{ name: "Beta", amount: 300 }, { name: "Gamma" }]);
  assert.equal((await kumi.tables.leads.get(r._id)).amount, 1200);
  const u = await kumi.tables.leads.update(r._id, { amount: 1500 }, { expectedUpdatedAt: r._updatedAt });
  assert.equal(u.amount, 1500);
  const page = await kumi.tables.leads.query({ where: { amount: { gt: 100 } }, sort: "-amount", limit: 1 });
  assert.deepEqual(page.rows.map((x: any) => x.name), ["Acme"]);
  const next = await kumi.tables.leads.query({ where: { amount: { gt: 100 } }, sort: "-amount", limit: 1, cursor: page.nextCursor });
  assert.deepEqual(next.rows.map((x: any) => x.name), ["Beta"]);
  assert.equal(next.nextCursor, null);
  assert.equal(await kumi.tables.table("leads").count({ where: { amount: { empty: true } } }), 1);
  assert.deepEqual((await kumi.tables.leads.aggregate({ metrics: [{ op: "sum", column: "amount", as: "total" }] })).groups, [{ total: 1800 }]);
  assert.deepEqual(await kumi.tables.leads.delete(r._id), { deleted: true });
  assert.equal(await Promise.race([Promise.resolve(kumi.tables).then(() => "resolved"), new Promise((res) => setTimeout(() => res("hang"), 200))]), "resolved");
});

test("界面 SDK：错误是 KumiError，带 status、code、details", async () => {
  const kumi = connect();
  await kumi.ready();
  await assert.rejects(kumi.tables.leads.insert({ amount: 1 }), (e: any) => e instanceof KumiError && e.status === 400 && e.code === "invalid_row" && e.details?.column === "name" && /「name」不能为空/.test(e.message));
  await assert.rejects(kumi.tables.nope.query(), (e: any) => e instanceof KumiError && e.status === 404 && e.code === "table_not_found");
  await assert.rejects(kumi.tables.leads.query({ where: { amount: { like: 1 } as any } }), (e: any) => e.code === "invalid_query");
  await assert.rejects(kumi.tables.leads.update("r_nope", { amount: 1 }), (e: any) => e.status === 404 && e.code === "row_not_found");
});

// ---- 工具：真实分发 Worker 跑 tools.js ----
await insertRow("sessions", { id: "s_tsdk", workspaceId, agentId, name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_tsdk", workspaceId, sessionId: "s_tsdk", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
const tc = (): ToolContext => ({ ctx, agentId, runId: "run_tsdk", sessionId: "s_tsdk", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agentId], mcpServers: [], mcpConnections: [] });
const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_tsdk", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
const runTool = async (name: string, args: unknown) => {
  const t = (await compileTools(tc())).find((x) => x.name.endsWith(`__${name}`))!;
  return JSON.parse(((await t.execute("c", args, () => {}, tc(), inv, cc)).content as any[])[0].text);
};

test("工具 tools.js：kumi.tables 经应用令牌回调 Kumi；错误码与 details 传到工具里", async () => {
  await apps.updateInstall(ctx, ref, { toolAgents: [agentId] });
  const before = (await invokeCapability(ctx, ref as any, "tables.count", { table: "leads" }, () => {})) as number;
  const r = await runTool("add_lead", { name: "工具加的", amount: 50 });
  assert.match(r.id, /^r/);
  assert.equal(await invokeCapability(ctx, ref as any, "tables.count", { table: "leads" }, () => {}), before + 1);
  const p = await runTool("pipeline", {});
  assert.equal(p.count, before + 1);
  assert.deepEqual(await runTool("bad", {}), { code: "invalid_row", column: "amount", status: 400 });
});
