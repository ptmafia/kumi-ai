// 应用设置走查（scripts/app-settings-walkthrough.mjs）的准备：门槛种子数据（gate-walk-setup + gate/seed）之后、服务启动之前，
// 在同一个数据目录上：开应用发布、加两位成员（能登录）、以所有者发布一个用 kumi.data 的应用（两个版本，假 Cloudflare）并为所有者安装。
// 用法：node --import tsx scripts/app-settings-walk-setup.ts（环境变量由走查传入：WALK_WORKSPACE、WALK_OWNER、CF_*）；结果以一行 JSON 打到标准输出。
import { readFileSync } from "node:fs";

const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
const { Users, Memberships, Workspaces } = await import("../server/db/entities.ts");
const { hashPassword } = await import("../server/store");
const ws = env.WALK_WORKSPACE!;
const ownerId = env.WALK_OWNER!;
const w = await repo(Workspaces).findOneByOrFail({ id: ws });
await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...JSON.parse(w.settings || "{}"), publish: { enabled: true } }) });
const members = [
  { id: "u_walk_member", email: "zhangwei@kumi-gate.test", name: "张伟" },
  { id: "u_walk_other", email: "wangfang@kumi-gate.test", name: "王芳" },
];
for (const m of members) {
  await repo(Users).insert({ id: m.id, email: m.email, name: m.name, password: hashPassword(env.WALK_MEMBER_PASSWORD!), createdAt: Date.now() } as never);
  await repo(Memberships).insert({ workspaceId: ws, userId: m.id, role: "editor" } as never);
}

const SDK = readFileSync(new URL("../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js", import.meta.url), "utf8");
// 应用：显示自己是第几版；打开时用 kumi.data.user 存取一次，显示结果（权限被撤回时显示被拒的代码）
const page = (v: number) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;font:15px/1.6 system-ui,sans-serif;background:#fffdf9;color:#1f1d1a}main{padding:24px}h1{font-size:20px;margin:0 0 8px}</style></head>
<body><main><h1 id="ver">活动报名 · 版本 v${v}</h1><p id="data">正在连接 Kumi…</p></main>
<script type="module">
import { kumi } from "./kumi-sdk.js";
const out = document.getElementById("data");
try {
  await kumi.ready();
  await kumi.data.user.set("ping", Date.now());
  const got = await kumi.data.user.get("ping");
  out.textContent = got ? "数据可用" : "数据为空";
} catch (e) { out.textContent = "数据被拒：" + (e.code || e.message); }
</script></body></html>`;

const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
const { parseManifest } = await import("../server/engine/apps/manifest");
const apps = await import("../server/engine/apps/installs");
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" as const };
const manifest = parseManifest({ manifestVersion: 2, name: "event-signup", description: "报名登记", permissions: ["user.read", "data.user"] });
const files = (v: number) => ({ "/index.html": Buffer.from(page(v)), "/kumi-sdk.js": Buffer.from(SDK) });
const v1 = await publishFilesAsApp(ctx, platformPublishConfig()!, "event-signup", files(1), { manifest, title: "活动报名", changes: "第一版：报名表单" });
await publishFilesAsApp(ctx, platformPublishConfig()!, "event-signup", files(2), { manifest, appId: v1.id, changes: "加上签到" });
await apps.autoInstallForCreator(ctx, apps.refOf(v1.id), {});
await closeDb();
console.log(JSON.stringify({ appId: v1.id, ref: `res:${v1.id}`, url: v1.data.url, members }));
