// 首页「今天」走查（scripts/today-walkthrough.mjs）的准备：服务没启动时、在走查的临时数据目录上建好——
// 所有者（浏览器时区 Asia/Shanghai）、指向脚本模型的模型连接（Kumi 用它）、假 Meta / Shopify 集成、DTC 公共本体 +「目标与 KPI」「本月主推」两类背景信息，
// 一条已达成的目标（ROAS 不低于 2）、一条主推记录（银灰跑鞋，假店铺里缺货）。指标异常来自假 Meta 的数据（昨天 ROAS 掉到 2.1）。
// 用法：node --import tsx scripts/today-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
import http from "node:http";

const env = process.env;
const TZ = "Asia/Shanghai";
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
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-time-zone": TZ, ...(workspace ? { "x-workspace-id": workspace } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 800)}`);
  return text ? JSON.parse(text) : null;
};
const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base, "x-time-zone": TZ }, body: JSON.stringify({ name: "林夏", email: env.WALK_EMAIL, password: env.WALK_PASSWORD }) });
if (!setup.ok) throw new Error("建所有者失败：" + (await setup.text()));
cookie = setup.headers.get("set-cookie")!.split(";")[0];
const boot = await request("/bootstrap");
workspace = boot.workspace.id;
const ctx = { workspaceId: workspace, userId: boot.user.id as string, role: "owner" as const };

const provider = await request("/resources", "POST", { kind: "provider", name: "deepseek", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "today-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
const cur = (await request("/settings/assistant")).settings;
await request("/settings/assistant", "PUT", { providerId: provider.id, model: "today-walk", baseVersion: cur.version });

const integrations = JSON.parse(env.WALK_INTEGRATIONS ?? "{}") as Record<string, { name: string; data: Record<string, unknown>; secret: string }>;
const { addResource } = await import("../server/store.ts");
await addResource(ctx, "integration", integrations.meta.name, integrations.meta.data, integrations.meta.secret);
await addResource(ctx, "integration", integrations.shopify.name, integrations.shopify.data, integrations.shopify.secret);

const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const { contextTemplateOf, contextTypeFromTemplate } = await import("../server/ontology/context/templates.ts");
const settings = { meta_account_id: env.WALK_META_ACCOUNT!, meta_conversion_action: "purchase", meta_account_currency: "CNY", shopify_low_stock_threshold: "5" };
const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings, locale: "zh", timezone: TZ, currency: "CNY" });
const has = (t: string) => def.types.some((x) => x.name === t);
def.types.push(contextTypeFromTemplate(contextTemplateOf("goal")!, { locale: "zh", has }), contextTypeFromTemplate(contextTemplateOf("monthly_featured")!, { locale: "zh", has }));
const c0 = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: c0.data.draftHash });
await patchOntology(ctx, "core", { settings: { values: settings, timezone: TZ, currency: "CNY" } as never });
await publish(ctx, "core");

const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const irt = await loadInstanceRuntime(workspace);
const month = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(new Date());
const [yy, mm] = month.split("-").map(Number);
const monthEnd = `${month}-${String(new Date(Date.UTC(yy, mm, 0)).getUTCDate()).padStart(2, "0")}`;
await insertObject(ctx, irt, "goal", { name: "本月 ROAS 底线", metric: "ROAS（平台口径）", target_value: 2, direction: "at_least", start_date: `${month}-01`, end_date: monthEnd, source: "对话录入" });
await insertObject(ctx, irt, "monthly_featured", { product: "银灰跑鞋（链接名 runner-grey）", reason: "秋季主推", start_date: `${month}-01`, end_date: monthEnd, source: "对话录入" });

app.close();
await closeDb();
process.stdout.write(JSON.stringify({ workspaceId: workspace, userId: boot.user.id }) + "\n");
process.exit(0);
