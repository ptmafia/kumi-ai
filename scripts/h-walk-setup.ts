// h 流走查（scripts/h-walkthrough.mjs）的准备：服务起来、注册好以后，以所有者的身份发布一个「投放日看板」应用（假 Cloudflare）并给自己装上，
// 用来走查「放到首页」。应用页面用 app-creator 模板的 kumi-theme.css 与 kumi-sdk.js（标准页头 + 几块 KPI + 一张表）。
// 用法：node --import tsx scripts/h-walk-setup.ts（环境变量由走查传入：DATA_DIR、CF_*、H_WORKSPACE、H_OWNER）。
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

const owner = { workspaceId: env.H_WORKSPACE!, userId: env.H_OWNER!, role: "owner" as const };
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="./kumi-theme.css"><title>投放日看板</title>
<style>
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;padding:16px 24px}
.kpi{padding:12px 14px}.kpi b{display:block;font-size:22px;margin-top:4px}.down{color:#b42318}.up{color:#067647}
table{width:calc(100% - 48px);margin:0 24px 24px;border-collapse:collapse;font-size:13px}td,th{padding:8px 6px;border-bottom:1px solid var(--border-soft,#eee);text-align:left}
</style></head><body>
<header class="kumi-page-header"><div class="kumi-page-header-text"><h1 class="kumi-page-header-title"><span class="kumi-page-header-name">投放日看板</span></h1>
<p class="kumi-page-header-desc">昨天各活动的花费、ROAS 与前 7 天比</p></div></header>
<section class="kpis"><div class="card kpi"><span class="caption">花费</span><b>$9,600</b><span class="caption up">比平时 +2%</span></div>
<div class="card kpi"><span class="caption">ROAS</span><b>1.82</b><span class="caption down">比平时 −37%</span></div>
<div class="card kpi"><span class="caption">转化价值</span><b>$17,470</b><span class="caption down">比平时 −36%</span></div></section>
<table><thead><tr><th>活动</th><th>花费</th><th>ROAS</th></tr></thead><tbody>
<tr><td>春季上新</td><td>$4,200</td><td>2.10</td></tr><tr><td>秋季清仓 F</td><td>$3,100</td><td class="down">0.90</td></tr><tr><td>品牌词</td><td>$2,300</td><td>2.40</td></tr></tbody></table>
<script type="module">import { kumi } from "./kumi-sdk.js"; kumi?.ready().catch(() => {});</script></body></html>`;
const app = await publishFilesAsApp(owner, platformPublishConfig()!, "ads-daily", { "/index.html": Buffer.from(html), "/kumi-sdk.js": Buffer.from(SDK), "/kumi-theme.css": Buffer.from(THEME) }, { manifest: parseManifest({ manifestVersion: 2, name: "投放日看板", description: "投放日看板", permissions: [] }), title: "投放日看板" });
const ref = apps.refOf(app.id);
await apps.autoInstallForCreator(owner, ref, {});
await closeDb();
process.stdout.write(JSON.stringify({ ref }) + "\n");
process.exit(0);
