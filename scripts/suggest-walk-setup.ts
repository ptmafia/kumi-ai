// 缺什么自己提走查（scripts/suggest-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，
// 建所有者 Nathan、成员小林 / 小王（各有密码）、模型连接（指向走查里的假模型）、假 Meta / Shopify 集成（已连上）、Google Ads 草稿（没连上，
// 指向假平台）、演示空间 v9 公共本体（默认口径发布）；再给「补上 Google Ads 数据」记一次小王两天前碰到的（第 2 个人碰到时过门槛）。
// 用法：node --import tsx scripts/suggest-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";
import { readFileSync } from "node:fs";

const env = process.env;
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api");
const { Users, Memberships } = await import("../server/db/entities.ts");
const { hashPassword } = await import("../server/store");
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
const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "Nathan", email: env.WALK_EMAIL, password: env.WALK_PASSWORD }) });
if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
cookie = setup.headers.get("set-cookie")!.split(";")[0];
const boot = await request("/bootstrap");
workspace = boot.workspace.id;
const ctx = { workspaceId: workspace, userId: boot.user.id as string, role: "owner" as const };
const members = [
  { id: "u_walk_lin", email: "lin@kumi-walk.test", name: "小林" },
  { id: "u_walk_wang", email: "wang@kumi-walk.test", name: "小王" },
];
for (const m of members) {
  await repo(Users).insert({ id: m.id, email: m.email, name: m.name, password: hashPassword(env.WALK_PASSWORD!), createdAt: Date.now() } as never);
  await repo(Memberships).insert({ workspaceId: workspace, userId: m.id, role: "member" } as never);
}

await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "suggest-walk" }, secret: "sk-walk" });
const integrations = JSON.parse(env.WALK_INTEGRATIONS ?? "{}") as Record<string, { name: string; data: Record<string, unknown>; secret: string }>;
const { addResource } = await import("../server/store.ts");
await addResource(ctx, "integration", integrations.shopify.name, integrations.shopify.data, integrations.shopify.secret);
await addResource(ctx, "integration", integrations.meta.name, { ...integrations.meta.data, slug: "meta-ads-walkthrough8" }, integrations.meta.secret);
// Google Ads：草稿、没连上（问到它时「还没接入」；补上时先接后答复用这个草稿，填好凭据自动发布）
const { standardIntegration } = await import("../shared/connect-first.ts");
const gdef = { ...standardIntegration("google_ads")!, baseUrl: integrations.google_ads.data.baseUrl, status: "draft" };
const gads = await addResource(ctx, "integration", "Google Ads", gdef);

const { getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publishDefault } = await import("../server/ontology/publish.ts");
const def = JSON.parse(readFileSync(new URL("../tests/fixtures/ontology/demo-core-v9.json", import.meta.url), "utf8"));
delete def._note;
await publishDefault(ctx, def, { platforms: ["meta", "shopify"], expectV: 0 });
await patchOntology(ctx, "core", { settings: { values: { meta_account_id: env.WALK_META_ACCOUNT, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "USD" } as never });
void getOntology;

// 小王两天前也问到过 Google Ads（别的会话）：小林这次是第 2 个人
const { recordSuggestion } = await import("../server/suggestions/service.ts");
await recordSuggestion({ workspaceId: workspace, userId: "u_walk_wang", sessionId: "s_walk_wang", runId: "r_walk_wang" }, { kind: "connection", term: "Google Ads", platform: "google_ads" }, Date.now() - 2 * 86_400_000);

app.close();
await closeDb();
process.stdout.write(JSON.stringify({ workspaceId: workspace, userId: boot.user.id, members, googleAdsId: gads.id }) + "\n");
process.exit(0);
