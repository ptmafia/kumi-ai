// 按意图读取工作空间资产走查（scripts/assets-intent-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，
// 用 Kumi 自己的接口建好所有者、模型连接（假模型）、一个 Agent（默认开着「读取工作空间资产」）、几页文档；
// 数据表只能由应用声明，这里直接用服务端的建表函数建一张共享表（与应用首次用到时建表是同一个函数）。
// 用法：node --import tsx scripts/assets-intent-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";

const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
const { handleApi } = await import("../server/api");
const { ensureAppTable, insertRows } = await import("../server/engine/tables/store");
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
const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "fake-assets" }, secret: "sk-walk" });
// 不写 workspaceAssets：按默认值（开）
const agent = await request("/resources", "POST", {
  kind: "agent",
  name: "运营助手",
  data: { prompt: "你帮团队回答运营问题", providerId: provider.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, interactiveUi: false, toolIds: [] },
});
const page = (name: string, content: string, description = "") => request("/resources", "POST", { kind: "artifact", name, data: { format: "html", content, description, agentId: "", sessionId: "" } });
const recap = await page(
  "双 11 复盘",
  "<h1>双 11 复盘</h1><h2>预算</h2><p>大促总预算是 120 万元，其中直播投放 45 万元、搜索广告 30 万元。</p><h2>结论</h2><ul><li>直播 ROI 最高</li><li>搜索成本上升 12%</li></ul>",
  "去年双十一大促的复盘：预算、渠道表现与结论",
);
const plan = await page("双 11 预热方案", "<h1>预热方案</h1><p>预热期从 10 月 20 日开始，主推新品礼盒。</p>", "预热期的节奏与主推品");
const brand = await page("品牌手册", "<h1>品牌手册</h1><p>主色靛蓝，字体用思源黑体。</p>", "品牌视觉与语气规范");
const ctx = { workspaceId: workspace, userId: boot.user.id, role: "owner" as const };
const h = await ensureAppTable(ctx, { ref: "res:app_walk_budget", name: "预算管理" }, { name: "budget", title: "年度预算表", scope: "shared", columns: [{ name: "channel", type: "text", title: "渠道" }, { name: "amount", type: "number", title: "金额（万元）" }] } as any, "");
await insertRows(h, { ctx, canEditAll: true }, [
  { channel: "直播", amount: 45 },
  { channel: "搜索", amount: 30 },
  { channel: "信息流", amount: 25 },
]);
// 用应用 SDK 读资产的应用（kumi.assets.search → read，把读到的页面显示出来）：工作空间打开应用发布，经假 Cloudflare 发布，作者安装
const { repo } = await import("../server/db/data-source.ts");
const { Workspaces } = await import("../server/db/entities.ts");
const ws = await repo(Workspaces).findOneBy({ id: workspace });
const settings = JSON.parse(ws?.settings || "{}");
await repo(Workspaces).update({ id: workspace }, { settings: JSON.stringify({ ...settings, publish: { ...(settings.publish ?? {}), enabled: true } }) });
const { readFileSync } = await import("node:fs");
const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
const { parseManifest } = await import("../server/engine/apps/manifest");
const appsMod = await import("../server/engine/apps/installs");
const sdk = readFileSync("server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js");
const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>资料速读</title>
<style>body{font:14px/1.6 system-ui,sans-serif;margin:16px;color:#222}h1{font-size:18px;margin:0 0 8px}#hits li{margin:2px 0}pre{white-space:pre-wrap;background:#f6f5f2;padding:12px;border-radius:8px}</style></head>
<body><h1>资料速读</h1><p id="status">正在搜索「双 11 复盘」…</p><ul id="hits"></ul><h2 id="title"></h2><pre id="content"></pre>
<script type="module">
import { kumi } from "./kumi-sdk.js";
const $ = (id) => document.getElementById(id);
try {
  await kumi.ready();
  const r = await kumi.assets.search("双 11 复盘", { kind: "page" });
  $("status").textContent = "找到 " + r.total + " 个你能查看的页面";
  for (const h of r.results) $("hits").append(Object.assign(document.createElement("li"), { textContent: h.name + " · 更新于 " + h.updated }));
  if (r.results[0]) {
    const doc = await kumi.assets.read(r.results[0].id);
    $("title").textContent = doc.name;
    $("content").textContent = doc.content;
  }
} catch (e) {
  $("status").textContent = "读取失败：" + e.message;
}
</script></body></html>`;
const published = await publishFilesAsApp(ctx, platformPublishConfig()!, "assets-reader", { "/index.html": Buffer.from(html), "/kumi-sdk.js": sdk }, { manifest: parseManifest({ manifestVersion: 2, name: "assets-reader", permissions: ["assets.read"] }) });
const appRef = appsMod.refOf(published.id);
await appsMod.install(ctx, appRef, {});
app.close();
await closeDb();
process.stdout.write(JSON.stringify({ agentId: agent.id, recapId: recap.id, planId: plan.id, brandId: brand.id, workspaceId: workspace, appRef }) + "\n");
process.exit(0);
