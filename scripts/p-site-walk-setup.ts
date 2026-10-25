// 「广告落地页」走查（scripts/p-site-walkthrough.mjs）的准备：服务没启动时、在走查的临时数据目录上建好——
// 所有者（浏览器时区 Asia/Shanghai）、指向脚本模型的模型连接、假 Meta 集成、假 Ptengine 的 MCP 连接（不用认证）、
// DTC 公共本体（Meta + Ptengine，站点 kumi.example）。联合发现来自假平台的数据（见走查脚本）。
// 用法：node --import tsx scripts/p-site-walk-setup.ts（环境变量由走查传入）；结果以一行 JSON 打到标准输出。
// 走查中途再跑一次、带 WALK_RESET_TODAY=1：只删掉所有者的首页「今天」缓存（下次打开首页重新检测）。
import http from "node:http";

const env = process.env;
const TZ = "Asia/Shanghai";
const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
if (env.WALK_RESET_TODAY === "1") {
  const { HomeToday } = await import("../server/db/entities.ts");
  await repo(HomeToday).delete({ workspaceId: env.WALK_WS! });
  await closeDb();
  process.stdout.write(JSON.stringify({ ok: true }) + "\n");
  process.exit(0);
}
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

const provider = await request("/resources", "POST", { kind: "provider", name: "deepseek", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "p-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
const cur = (await request("/settings/assistant")).settings;
await request("/settings/assistant", "PUT", { providerId: provider.id, model: "p-walk", baseVersion: cur.version });

const integrations = JSON.parse(env.WALK_INTEGRATIONS ?? "{}") as Record<string, { name: string; data: Record<string, unknown>; secret: string }>;
const { addResource } = await import("../server/store.ts");
// 带上 Meta 的标准写动作（暂停 / 恢复 / 改预算）：「准备暂停」出确认卡（走查不确认、不执行）
const { STANDARD_WRITE_ACTIONS } = await import("../shared/ontology/standard-actions.ts");
const writes = STANDARD_WRITE_ACTIONS.filter((a) => a.platform === "meta").map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(ctx, "integration", integrations.meta.name, { ...integrations.meta.data, actions: [...(integrations.meta.data.actions as unknown[]), ...writes] }, integrations.meta.secret);
const { saveMcpConnection, discoverMcp } = await import("../server/mcp.ts");
const mcp = await saveMcpConnection(ctx, { name: "Ptengine", data: { url: env.WALK_PT_URL!, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
await discoverMcp(ctx, mcp.id);

const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const settings = { meta_account_id: env.WALK_META_ACCOUNT!, meta_conversion_action: "purchase", meta_account_currency: "CNY", ptengine_profile_id: "pt_demo01", ptengine_site_domain: "kumi.example" };
const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", ptengine: "ptengine" }, settings, locale: "zh", timezone: TZ, currency: "CNY" });
const c0 = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: c0.data.draftHash });
await patchOntology(ctx, "core", { settings: { values: settings, timezone: TZ, currency: "CNY" } as never });
await publish(ctx, "core");

// 第二个工作空间「新品牌站」：只接好 Meta 与 Ptengine、公共本体还是空的——走查首次使用旅程（先答后建自动对上站点、接着问、「今天」马上重算）
const { createWorkspace } = await import("../server/seed.ts");
const ws2 = (await createWorkspace(ctx.userId, "新品牌站", "zh", false, { timezone: TZ })) as { id?: string; workspace?: { id: string } };
const ws2Id = (ws2 as { id?: string }).id ?? (ws2 as { workspace?: { id: string } }).workspace!.id;
const ctx2 = { workspaceId: ws2Id, userId: ctx.userId, role: "owner" as const };
await addResource(ctx2, "integration", integrations.meta.name, { ...integrations.meta.data, actions: [...(integrations.meta.data.actions as unknown[]), ...writes] }, integrations.meta.secret);
const mcp2 = await saveMcpConnection(ctx2, { name: "Ptengine", data: { url: env.WALK_PT_URL!, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
await discoverMcp(ctx2, mcp2.id);
workspace = ws2Id;
const provider2 = await request("/resources", "POST", { kind: "provider", name: "deepseek", data: { protocol: "openai", baseUrl: env.WALK_MODEL_BASE, model: "p-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
const cur2 = (await request("/settings/assistant")).settings;
await request("/settings/assistant", "PUT", { providerId: provider2.id, model: "p-walk", baseVersion: cur2.version });

// 走过上手了（这次走查看的是首页「今天」，不进「开始使用 Kumi」）
const { Onboarding } = await import("../server/db/entities.ts");
const { initialState, trackOf } = await import("../shared/onboarding.ts");
const now = Date.now();
for (const w of [ctx.workspaceId, ws2Id])
  await repo(Onboarding).insert({ workspaceId: w, userId: ctx.userId, track: trackOf("owner"), locale: "zh", createdAt: now, updatedAt: now, firstAnswerAt: null, firstQuestionAt: null, sessionId: null, state: JSON.stringify({ ...initialState(trackOf("owner")), current: null }), finishedAt: now });

app.close();
await closeDb();
process.stdout.write(JSON.stringify({ workspaceId: ctx.workspaceId, workspace2: ws2Id, userId: boot.user.id }) + "\n");
process.exit(0);
