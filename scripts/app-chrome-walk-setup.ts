// 应用页外框走查（scripts/app-chrome-walkthrough.mjs）的准备：在门槛种子数据（gate-walk-setup + gate/seed）之上、服务启动前，
// 以林夏的身份发布三个用标准页头的应用（假 Cloudflare）：
//   Ontology Atlas（发布 4 次 → v4，固定，分享给工作空间，成员陈默安装）、周报助手（固定）、图谱浏览器（不固定：打开时侧边栏临时出现）。
// 应用页面用 app-creator 模板的 kumi-theme.css 与 kumi-sdk.js 与标准页头（.kumi-page-header）。
// 用法：node --import tsx scripts/app-chrome-walk-setup.ts（环境变量由走查传入：DATA_DIR、CF_*、GATE_WORKSPACE、GATE_OWNER、GATE_MEMBER）。
import { readFileSync } from "node:fs";

const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
const TPL = new URL("../server/engine/builtin-skills/app-creator/templates/vite-ts/src/", import.meta.url);
const SDK = readFileSync(new URL("kumi-sdk.js", TPL), "utf8");
const THEME = readFileSync(new URL("kumi-theme.css", TPL), "utf8");

const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
const { parseManifest } = await import("../server/engine/apps/manifest");
const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
const apps = await import("../server/engine/apps/installs");

const owner = { workspaceId: env.GATE_WORKSPACE!, userId: env.GATE_OWNER!, role: "owner" as const };
const member = { workspaceId: env.GATE_WORKSPACE!, userId: env.GATE_MEMBER!, role: "member" as const };

/** 用标准页头的应用页面：页头（标题 +「应用」标记 + 说明 + 右侧按钮）+ 三栏内容 */
const page = (title: string, desc: string, body: string, actions: string) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="./kumi-theme.css"><title>${title}</title>
<style>
.layout{display:grid;grid-template-columns:220px minmax(0,1fr) 260px;gap:16px;padding:16px 32px 32px}
.graph{position:relative;min-height:420px}
.node{position:absolute;width:76px;height:76px;border-radius:50%;background:var(--accent-soft);display:grid;place-items:center;font-size:var(--text-caption);color:var(--ink-2)}
.mod{padding:8px 10px;border-radius:var(--radius-md);display:flex;gap:8px;align-items:center;color:var(--ink-2)}.mod.on{background:var(--surface-2);color:var(--ink);font-weight:600}
@media (max-width: 900px){.layout{grid-template-columns:1fr;padding:12px 16px 24px}.graph{min-height:300px}}
</style></head><body>
<header class="kumi-page-header">
  <div class="kumi-page-header-text">
    <h1 class="kumi-page-header-title"><span class="kumi-page-header-name">${title}</span><span class="kumi-app-badge" data-kumi-app-badge>应用</span></h1>
    <p id="desc" class="kumi-page-header-desc">${desc}</p>
  </div>
  <div class="kumi-page-header-actions">${actions}</div>
</header>
${body}
<script type="module">
import { kumi } from "./kumi-sdk.js";
window.__ready = false;
kumi?.ready().then(() => { window.__ready = true; document.body.dataset.ready = "1"; }).catch((e) => { document.getElementById("desc").textContent = e.message; });
</script></body></html>`;

const atlasBody = `<main class="layout">
  <section class="card stack"><p class="caption">业务模块</p>
    <div class="mod on">广告投放</div><div class="mod">内容合作</div><div class="mod">销售线索</div><div class="mod">私域社群</div><div class="mod">线下门店</div>
  </section>
  <section class="card graph" aria-label="本体图">
    <div class="node" style="left:20%;top:12%">暂停活动</div><div class="node" style="left:62%;top:20%">广告账户</div>
    <div class="node" style="left:40%;top:30%">点击率</div><div class="node" style="left:42%;top:56%">广告活动</div>
    <div class="node" style="left:22%;top:66%">ROAS</div><div class="node" style="left:64%;top:70%">花费</div>
  </section>
  <section class="card stack"><h2 class="heading">点一个节点</h2><p class="muted">对象类型会显示属性、关系和挂在上面的指标。</p></section>
</main>`;
const atlasActions = `<input type="search" placeholder="搜索类型、指标、动作…" aria-label="搜索类型、指标、动作" style="width:240px"><button class="btn-secondary">适应画布</button><button class="btn-ghost">重新布局</button>`;
const weeklyBody = `<main class="page page-narrow"><section class="card stack"><h2 class="heading">本周周报</h2><p class="muted">还没有周报，点右上角「写本周周报」。</p></section></main>`;

const cfg = platformPublishConfig()!;
const files = (html: string) => ({ "/index.html": Buffer.from(html), "/kumi-sdk.js": Buffer.from(SDK), "/kumi-theme.css": Buffer.from(THEME) });
const pub = async (name: string, title: string, html: string, appId?: string) =>
  publishFilesAsApp(owner, cfg, name, files(html), { manifest: parseManifest({ manifestVersion: 2, name: title, description: title, permissions: [] }), title, ...(appId ? { appId } : {}) });

// Ontology Atlas：发布 4 次（v4）
const atlasHtml = page("Ontology Atlas", "公共本体 v11 · 10 个对象类型 · 30 个指标", atlasBody, atlasActions);
let atlas = await pub("ontology-atlas", "Ontology Atlas", atlasHtml);
for (let i = 0; i < 3; i++) atlas = await pub("ontology-atlas", "Ontology Atlas", atlasHtml, atlas.id);
const atlasRef = apps.refOf(atlas.id);
await apps.autoInstallForCreator(owner, atlasRef, {});
await apps.setVisibility(owner, atlasRef, "workspace");
await apps.install(member, atlasRef, {});

const weekly = await pub("weekly-report", "周报助手", page("周报助手", "每周一键生成周报", weeklyBody, `<button>写本周周报</button>`));
const weeklyRef = apps.refOf(weekly.id);
await apps.autoInstallForCreator(owner, weeklyRef, {});

const graph = await pub("graph-browser", "图谱浏览器", page("图谱浏览器", "按关系浏览对象 · 只读", atlasBody, `<button class="btn-secondary">适应画布</button>`));
const graphRef = apps.refOf(graph.id);
await apps.autoInstallForCreator(owner, graphRef, {});
await apps.updateInstall(owner, graphRef, { pinned: false });

await closeDb();
process.stdout.write(JSON.stringify({ atlasRef, weeklyRef, graphRef, graphAssetId: graph.id }) + "\n");
process.exit(0);
