// 应用界面走查（scripts/app-ui-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，用 Kumi 自己的代码
// 建好所有者、模型连接、Agent，并把一个带工具界面的应用发布（假 Cloudflare）、安装、给 Agent 开工具。
// 沙箱里的 publish_app 要真实沙箱，走查环境没有，所以直接调发布函数（与 tests/apps-tools.test.ts 同一条路）。
// 用法：node --import tsx scripts/app-ui-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";
import { readFileSync } from "node:fs";

const SDK = readFileSync(new URL("../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js", import.meta.url), "utf8");

// 应用：按渠道分预算（带界面）、查 / 改日预算（改的带预览）、只给界面用的「重新计算」
const TOOLS_JS = `export default {
  async plan(args) {
    const total = Number(args.total) || 0;
    const rows = [["Meta", 0.4], ["Google", 0.35], ["LINE", 0.25]].map(([channel, share]) => ({ id: channel, channel, amount: Math.round(total * share) }));
    return { content: [{ type: "text", text: "预算已分配到 " + rows.length + " 个渠道。" }], structuredContent: { total, rows }, _meta: { layout: "table" } };
  },
  async get_budget(args) { return { channel: args.channel, amount: 50000 }; },
  async set_budget(args) { return { content: [{ type: "text", text: "已把 " + args.channel + " 的日预算改成 " + args.amount }], structuredContent: { saved: true, channel: args.channel, amount: args.amount } }; },
  async recalc(args) { return { structuredContent: { total: args.total, note: "预估已重新计算" } }; },
};`;

const PLAN_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;font:14px/1.5 system-ui,sans-serif;background:#fffdf9;color:#1f1d1a}main{padding:12px 14px;display:flex;flex-direction:column;gap:10px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #eee7dc;padding:6px 8px;text-align:left}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
button{font:inherit;padding:5px 12px;border-radius:8px;border:1px solid #d9d2c5;background:#2b2722;color:#fff}button.secondary{background:#fff;color:#2b2722}.muted{color:#7a7368}</style></head>
<body><main><p id="status" class="muted">正在连接 Kumi…</p><table id="t" hidden><thead><tr><th></th><th>渠道</th><th>预算</th></tr></thead><tbody id="rows"></tbody></table>
<div class="row"><button id="use" disabled>用这个方案</button><button id="set" class="secondary">把 Meta 日预算改成 80000</button><button id="recalc" class="secondary">重新计算</button><button id="crm" class="secondary">在 CRM 记一笔</button><span id="note" class="muted"></span></div></main>
<script type="module">
import { createKumi } from "../kumi-sdk.js";
const kumi = createKumi();
const $ = (id) => document.getElementById(id);
let selected = null;
window.__view = { ready: false, input: null, result: null, notes: [] };
const note = (t) => { $("note").textContent = t; window.__view.notes.push(t); };
try {
  await kumi.ready();
  window.__view.ready = true;
  document.body.dataset.view = kumi.host.view;
  window.__view.input = await kumi.toolInput();
  kumi.onToolResult((r) => {
    window.__view.result = r;
    $("status").textContent = "总预算 " + r.structuredContent.total;
    $("rows").replaceChildren(...r.structuredContent.rows.map((x) => {
      const tr = document.createElement("tr");
      tr.innerHTML = '<td><input type="radio" name="pick" aria-label="选 ' + x.channel + '"></td><td>' + x.channel + '</td><td>' + x.amount + '</td>';
      tr.querySelector("input").addEventListener("change", async () => { selected = x.channel; $("use").disabled = false; await kumi.updateModelContext({ selected: x.channel, amount: x.amount }); note("已告诉 Agent：选了 " + x.channel); });
      return tr;
    }));
    $("t").hidden = false;
  });
  $("use").addEventListener("click", async () => { await kumi.sendMessage("用 " + selected + " 的方案"); note("已发到会话"); });
  $("set").addEventListener("click", async () => {
    try { const r = await kumi.callTool("set_budget", { channel: "Meta", amount: 80000 }); note(r.content[0].text); }
    catch (e) { note("没执行：" + e.message + (e.code ? "（" + e.code + "）" : "")); }
  });
  $("recalc").addEventListener("click", async () => { const r = await kumi.callTool("recalc", { total: 1 }); note(r.structuredContent.note); });
  // 系统集成的写动作：Kumi 先弹确认卡，允许后才发出
  $("crm").addEventListener("click", async () => {
    try { const r = await kumi.integrations.call("walk-crm", "log_change", { note: "Meta 日预算改成 80000" }); note("CRM 已记录：HTTP " + r.status); }
    catch (e) { note("CRM 没记：" + e.message + (e.code ? "（" + e.code + "）" : "")); }
  });
  kumi.onTeardown(async () => { window.__view.teardown = true; });
} catch (e) { $("status").textContent = e.message; }
</script></body></html>`;

// 应用读本体（P1 N8）：看板读本体指标并显示出处；「改名」按钮执行本体动作（先弹动作确认卡）
const ONTO_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;font:14px/1.5 system-ui,sans-serif;background:#fffdf9;color:#1f1d1a}main{padding:16px;display:flex;flex-direction:column;gap:8px}.muted{color:#7a7368;font-size:12px}
button{font:inherit;padding:5px 12px;border-radius:8px;border:1px solid #d9d2c5;background:#2b2722;color:#fff;align-self:flex-start}</style></head>
<body><main><h1 style="font-size:18px;margin:0">预算看板</h1><p id="total">正在读取本体…</p><p id="source" class="muted"></p>
<button id="rename" disabled>把「双 11 大促」改名</button><span id="note" class="muted"></span></main>
<script type="module">
import { createKumi } from "./kumi-sdk.js";
const kumi = createKumi();
const $ = (id) => document.getElementById(id);
window.__onto = {};
try {
  await kumi.ready();
  const r = await kumi.ontology.metric("total_budget", { period: "last_30_days" });
  window.__onto.metric = { total: r.total.value, source: kumi.ontology.sourceLabel(r) };
  $("total").textContent = "预算合计 " + r.total.value;
  $("source").textContent = kumi.ontology.sourceLabel(r);
  const q = await kumi.ontology.query("marketing_initiative", { where: { code: "d11" } });
  const oid = q.rows[0]._oid;
  $("rename").disabled = false;
  $("rename").addEventListener("click", async () => {
    try { const x = await kumi.ontology.action("rename", { object: oid, params: { name: "双 11 大促 · 第二波" } }); $("note").textContent = "已执行：" + x.object.title; }
    catch (e) { $("note").textContent = "没执行：" + e.message + (e.code ? "（" + e.code + "）" : ""); }
  });
} catch (e) { $("total").textContent = e.message; }
</script></body></html>`;

const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
const { handleApi } = await import("../server/api");
const app = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
let cookie = "";
let workspace = "";
const request = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...(workspace ? { "x-workspace-id": workspace } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "所有者", email: env.WALK_EMAIL, password: env.WALK_PASSWORD }) });
if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
cookie = setup.headers.get("set-cookie")!.split(";")[0];
const boot = await request("/bootstrap");
workspace = boot.workspace.id;
const userId = boot.user.id as string;
const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "fake-appui" }, secret: "sk-walk" });
const agent = await request("/resources", "POST", { kind: "agent", name: "预算助手", data: { prompt: "你是预算助手", providerId: provider.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, toolIds: [] } });

// 系统集成（无认证的假 CRM，地址由走查传入）：应用经 kumi.integrations.call 调它的写动作
await request("/resources", "POST", {
  kind: "integration",
  name: "演示 CRM",
  data: {
    slug: "walk-crm",
    description: "走查用的假 CRM",
    baseUrl: env.WALK_INT_BASE,
    auth: { type: "none" },
    credentialScope: "workspace",
    headers: {},
    actions: [{ name: "log_change", title: "记一笔改动", description: "", method: "POST", path: "/log", input: { type: "object", properties: { note: { type: "string" } } }, effect: "write" }],
    status: "ready",
  },
});

const ctx = { workspaceId: workspace, userId, role: "owner" as const };
const { parseManifest } = await import("../server/engine/apps/manifest");
const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
const apps = await import("../server/engine/apps/installs");
const manifest = parseManifest({
  manifestVersion: 2,
  name: "预算",
  description: "按渠道分预算",
  permissions: ["integrations.call:walk-crm"],
  tools: [
    { name: "plan", description: "按渠道分配预算", parameters: { type: "object", properties: { total: { type: "number" } }, required: ["total"] }, effect: "read", ui: { entry: "/ui/plan.html", height: 320 } },
    { name: "get_budget", description: "查一个渠道的日预算", parameters: { type: "object", properties: { channel: { type: "string" } } }, effect: "read" },
    {
      name: "set_budget",
      description: "改一个渠道的日预算",
      parameters: { type: "object", properties: { channel: { type: "string" }, amount: { type: "number" } }, required: ["channel", "amount"] },
      effect: "write",
      preview: {
        component: "diff",
        fields: {},
        lookups: [{ id: "now", action: "get_budget", input: { channel: "/channel" } }],
        impact: [
          { label: "现在的日预算", value: "lookup:now#/amount", format: "count" },
          { label: "新的日预算", value: "/amount", format: "count" },
        ],
        editable: ["/amount"],
      },
    },
    { name: "recalc", description: "重新计算预估", parameters: { type: "object", properties: { total: { type: "number" } } }, effect: "read", visibility: ["app"] },
  ],
});
const files: Record<string, Uint8Array> = {
  "/index.html": Buffer.from("<!doctype html><h1>预算</h1>"),
  "/kumi-sdk.js": Buffer.from(SDK),
  "/ui/plan.html": Buffer.from(PLAN_HTML),
  "/.kumi/tools.js": Buffer.from(TOOLS_JS),
};
const published = await publishFilesAsApp(ctx, platformPublishConfig()!, "budget", files, { manifest, title: "预算" });
const ref = apps.refOf(published.id);
await apps.autoInstallForCreator(ctx, ref, {});
await apps.updateInstall(ctx, ref, { toolAgents: [agent.id] });

// 本体：只有人工维护的「营销活动」与「预算合计」指标、「改名」动作，发布；两个营销活动
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { metricResult } = await import("../server/ontology/tools.ts");
const core = await getOntology(ctx, "core");
await saveDraft(ctx, "core", {
  expectedDraftHash: (core.data as { draftHash: string }).draftHash,
  definition: {
    description: "走查用的本体",
    types: [
      {
        name: "marketing_initiative",
        title: "营销活动",
        kind: "entity",
        origin: "native",
        storage: "stored",
        primaryKey: ["code"],
        titleProperty: "name",
        description: "一次营销活动",
        properties: [
          { name: "code", title: "编号", type: "identifier" },
          { name: "name", title: "名称", type: "text", required: true },
          { name: "budget", title: "预算", type: "currency", currency: "CNY" },
        ],
      },
    ],
    links: [],
    constraints: [],
    guidance: [],
    measures: [{ name: "budget", on: "marketing_initiative", agg: "sum", property: "budget", title: "预算" }],
    metrics: [{ name: "total_budget", title: "预算合计", description: "营销活动预算的合计", type: "simple", measure: "budget", dimensions: ["name"], grains: [], timezone: "Asia/Shanghai", currency: "CNY", perspective: "ours", format: "currency" }],
    actions: [{ name: "rename", title: "改名", description: "改营销活动的名称", on: "marketing_initiative", kind: "internal", op: "update", parameters: { type: "object", properties: { name: { type: "string", title: "名称" } }, required: ["name"] }, effects: [{ set: { name: "{{params.name}}" } }] }],
  } as never,
});
await publish(ctx, "core");
const coreId = (await getOntology(ctx, "core")).id;
const rt = await loadRuntime(ctx, { ids: [coreId] });
await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促", budget: 5000 });
await insertObject(ctx, rt, "marketing_initiative", { code: "x12", name: "双 12", budget: 3000 });
// Agent 一侧（compute_metric 用的同一个函数）算出的数与出处：走查对比应用页上显示的
const agentSide = await metricResult(ctx, rt, { metric: "total_budget", period: "last_30_days" });
const ontoApp = await publishFilesAsApp(
  ctx,
  platformPublishConfig()!,
  "budget-board",
  { "/index.html": Buffer.from(ONTO_HTML), "/kumi-sdk.js": Buffer.from(SDK) },
  { manifest: parseManifest({ manifestVersion: 2, name: "预算看板", description: "读本体的预算合计", ontology: { use: ["core"], actions: ["rename"] } }), title: "预算看板" },
);
const ontoRef = apps.refOf(ontoApp.id);
await apps.autoInstallForCreator(ctx, ontoRef, {});
app.close();
await closeDb();
process.stdout.write(JSON.stringify({ agentId: agent.id, appRef: ref, appUrl: published.data.url, appName: published.name, onto: { appRef: ontoRef, total: agentSide.total.value, source: agentSide.source } }) + "\n");
process.exit(0);
