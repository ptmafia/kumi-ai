// 学一下走查（scripts/learn-walkthrough.mjs）的准备：在走查服务启动之前、同一个数据目录上，建所有者（Nathan）、成员（小林，能登录）、
// 模型连接（指向走查里的假模型，设为工作空间默认，Kumi 用它）、假 Shopify / Meta 集成、DTC 模板的公共本体（带「策略与原则」一类，
// 已记一条团队原则「Meta 花费占比不超过 60%」）。用法：node --import tsx scripts/learn-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";

const env = process.env;
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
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
const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "Nathan", email: env.WALK_EMAIL, password: env.WALK_PASSWORD }) });
if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
cookie = setup.headers.get("set-cookie")!.split(";")[0];
const boot = await request("/bootstrap");
workspace = boot.workspace.id;
const ctx = { workspaceId: workspace, userId: boot.user.id as string, role: "owner" as const };

const provider = await request("/resources", "POST", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "learn-walk" }, secret: "sk-walk" });
await request("/settings/default-model", "PATCH", { providerId: provider.id });
const integrations = JSON.parse(env.WALK_INTEGRATIONS ?? "{}") as Record<string, { name: string; data: Record<string, unknown>; secret: string }>;
const { addResource, hashPassword } = await import("../server/store.ts");
await addResource(ctx, "integration", integrations.meta.name, integrations.meta.data, integrations.meta.secret);
await addResource(ctx, "integration", integrations.shopify.name, integrations.shopify.data, integrations.shopify.secret);

const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const { contextTypeFromTemplate, contextTemplateOf } = await import("../server/ontology/context/templates.ts");
const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: env.WALK_META_ACCOUNT!, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
def.types.push(contextTypeFromTemplate(contextTemplateOf("strategy")!, { has: (n) => def.types.some((t) => t.name === n) }));
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await publish(ctx, "core");
await patchOntology(ctx, "core", { settings: { values: { meta_account_id: env.WALK_META_ACCOUNT, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, timezone: "Asia/Shanghai", currency: "CNY" } as never });
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const irt = await loadInstanceRuntime(workspace);
const old = await insertObject({ ...ctx, trusted: false }, irt, "strategy", { principle: "Meta 花费占比不超过 60%", area: "budget", detail: "全年默认", source: "对话录入" });

// 成员小林（能登录）
const { Users, Memberships } = await import("../server/db/entities.ts");
const memberId = "u_walk_xiaolin";
await repo(Users).insert({ id: memberId, email: env.WALK_MEMBER_EMAIL, name: "小林", password: hashPassword(env.WALK_PASSWORD!), createdAt: Date.now() } as never);
await repo(Memberships).insert({ workspaceId: workspace, userId: memberId, role: "member" } as never);

app.close();
await closeDb();
process.stdout.write(JSON.stringify({ workspaceId: workspace, ownerId: boot.user.id, memberId, oldOid: String(old.object._oid) }) + "\n");
process.exit(0);
