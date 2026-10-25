// 帮助站截图 · W6（scripts/help-shots-w6.mjs）的准备：在截图服务运行时、同一个数据目录上发布几个演示应用（假 Cloudflare，地址由服务的
// CF_API_BASE 给出，见 help-shots-w6.mjs 的 ENV）。做法同 scripts/app-settings-walk-setup.ts：publishFilesAsApp 以作者身份发布，作者自己安装。
// 用法：由 help-shots-w6.mjs 经 c.runTs 调用（环境变量 W6_WS、W6_APPS = JSON [{ by: 用户 id, role, name, title, description, permissions, heading, body, versions }]）。
// 结果以一行 JSON 打到标准输出：{ apps: [{ name, assetId, ref }] }。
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

type Spec = { by: string; role: "owner" | "editor"; name: string; title: string; description: string; permissions: string[]; heading: string; body: string; versions?: string[]; lang: string };
const specs = JSON.parse(env.W6_APPS!) as Spec[];
const cfg = platformPublishConfig();
if (!cfg) throw new Error("服务没有配应用发布（CF_*）");

const page = (s: Spec) => `<!doctype html><html lang="${s.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="./kumi-theme.css"><title>${s.title}</title></head><body>
<header class="kumi-page-header"><div class="kumi-page-header-text"><h1 class="kumi-page-header-title"><span class="kumi-page-header-name">${s.title}</span></h1>
<p class="kumi-page-header-desc">${s.description}</p></div></header>
<main class="page page-narrow"><section class="card stack"><h2 class="heading">${s.heading}</h2><p class="muted">${s.body}</p></section></main>
<script type="module">import { kumi } from "./kumi-sdk.js"; kumi?.ready().catch(() => {});</script></body></html>`;

const out: { name: string; assetId: string; ref: string }[] = [];
for (const s of specs) {
  const ctx = { workspaceId: env.W6_WS!, userId: s.by, role: s.role };
  const manifest = parseManifest({ manifestVersion: 2, name: s.title, description: s.description, permissions: s.permissions });
  const files = { "/index.html": Buffer.from(page(s)), "/kumi-sdk.js": Buffer.from(SDK), "/kumi-theme.css": Buffer.from(THEME) };
  const versions = s.versions?.length ? s.versions : [""];
  let app = await publishFilesAsApp(ctx, cfg, s.name, files, { manifest, title: s.title, description: s.description, ...(versions[0] ? { changes: versions[0] } : {}) } as never);
  for (const change of versions.slice(1)) app = await publishFilesAsApp(ctx, cfg, s.name, files, { manifest, appId: app.id, changes: change } as never);
  await apps.autoInstallForCreator(ctx, apps.refOf(app.id), {});
  out.push({ name: s.name, assetId: app.id, ref: apps.refOf(app.id) });
}
await closeDb();
process.stdout.write(JSON.stringify({ apps: out }) + "\n");
process.exit(0);
