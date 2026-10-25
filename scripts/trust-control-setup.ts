// T 可信与可控走查（scripts/trust-control-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，
// 建所有者、模型连接（指向走查里的假模型）、假 Shopify / Meta 集成、演示空间 v9 公共本体——按「默认口径」发布（kind = default，
// 和先答后建自动生成的一样：卡片标「默认口径」，能发布的人可以在「怎么算的」里确认）、绑定这套本体的 Agent（开交互卡片）。
// 用法：node --import tsx scripts/trust-control-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";
import { readFileSync } from "node:fs";

const env = process.env;
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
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
const ctx = { workspaceId: workspace, userId: boot.user.id as string, role: "owner" as const };

const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "trust-control" }, secret: "sk-walk" });
const integrations = JSON.parse(env.WALK_INTEGRATIONS ?? "{}") as Record<string, { name: string; data: Record<string, unknown>; secret: string }>;
const { addResource } = await import("../server/store.ts");
await addResource(ctx, "integration", integrations.shopify.name, integrations.shopify.data, integrations.shopify.secret);
await addResource(ctx, "integration", integrations.meta.name, { ...integrations.meta.data, slug: "meta-ads-walkthrough8" }, integrations.meta.secret);

const { getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publishDefault } = await import("../server/ontology/publish.ts");
const def = JSON.parse(readFileSync(new URL("../tests/fixtures/ontology/demo-core-v9.json", import.meta.url), "utf8"));
delete def._note;
await publishDefault(ctx, def, { platforms: ["meta", "shopify"], expectV: 0 });
await patchOntology(ctx, "core", { settings: { values: { meta_account_id: env.WALK_META_ACCOUNT, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "USD" } as never });
const coreId = (await getOntology(ctx, "core")).id;

const agent = await request("/resources", "POST", {
  kind: "agent",
  name: "投放助手",
  data: { prompt: "你帮营销团队看投放和库存。", description: "按本体口径回答", providerId: provider.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, interactiveUi: true, toolIds: [], ontology: { ids: [coreId], actions: [] } },
});
app.close();
await closeDb();
process.stdout.write(JSON.stringify({ agentId: agent.id, workspaceId: workspace, userId: boot.user.id }) + "\n");
process.exit(0);
