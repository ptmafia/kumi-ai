/**
 * 稳定性反馈 2026-10-14 I8 / M15：
 *   I8  迁移来的工作空间里，Kumi 行上写死了建它时的模型连接（providerId），删除检查把 Kumi 当成「在用的 Agent」→ 这条连接永远删不掉
 *       （Kumi 没有「基本」页签可以换）。改成：Kumi 的模型按设置现算（kumiModelChoice），行上不存连接；启动时的数据修正（ensureKumiAgent）
 *       把行上写死的连接清掉——不是工作空间默认的，先挪进「Kumi 助手」设置（行为不变、设置里看得见）。
 *   M15 删除默认模型 / Kumi 在用的连接：允许删，删后 defaultProviderId 与 Kumi 设置里的 providerId 都不留已删除的 id。
 * 界面一侧（usage.ts 的统计口径、确认框的影响说明）在文件末尾。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("provider-delete-kumi");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource, resource } = await import("../server/store");
const { repo } = await import("../server/db/data-source.ts");
const { Workspaces } = await import("../server/db/entities.ts");
const { updateAsset } = await import("../server/assets/repo.ts");
const { kumiAgentId, ensureKumiAgent, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const { assistantSettingsOf } = await import("../shared/assistant.ts");
type Ctx = import("../server/store.ts").Context;

const providerData = (model: string) => ({ protocol: "openai", baseUrl: "https://api.openai.com/v1", model, contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 2 });
let n = 0;
async function space() {
  n++;
  const ws = `ws_pdk_${n}`;
  const uid = `u_pdk_${n}`;
  const { ctx } = await seedWorkspace({ workspaceId: ws, userId: uid, name: `PDK${n}` });
  await insertRow("auth_sessions", { token: sha(`tok_pdk_${n}`), userId: uid, expiresAt: Date.now() + 3600_000 });
  const call = async (path: string, method = "GET", body?: unknown) => {
    const r = await fetch(base + "/api" + path, { method, headers: { cookie: `kumi_session=tok_pdk_${ws.split("_").pop()}`, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  return { ctx, ws, call };
}
const settingsOf = async (ws: string) => JSON.parse((await repo(Workspaces).findOneByOrFail({ id: ws })).settings || "{}");
const sys = (ctx: Ctx): Ctx => ({ ...ctx, system: true });
/** 模拟迁移来的数据：Kumi 行上写死一条连接 */
async function pinKumiRow(ctx: Ctx, providerId: string, model: string) {
  const id = await kumiAgentId(ctx);
  const row = await resource(sys(ctx), id, "agent");
  await updateAsset(sys(ctx), id, { data: { ...(row.data as object), providerId, model } });
  return id;
}

test("I8：Kumi 行上写死了默认连接——数据修正后行上不存连接，这条连接能删；删后默认模型不留已删除的 id", async () => {
  const { ctx, ws, call } = await space();
  const p1 = await addResource(ctx, "provider", "主力模型", providerData("gpt-a"), "sk-1");
  const p2 = await addResource(ctx, "provider", "备用模型", providerData("gpt-b"), "sk-2");
  assert.equal((await call("/settings/default-model", "PATCH", { providerId: p1.id })).status, 200);
  const kumi = await pinKumiRow(ctx, p1.id, "gpt-a");
  await ensureKumiAgent(ctx); // 启动时的数据修正（ensureKumiAgents 对每个工作空间调它）
  const row = await resource(sys(ctx), kumi, "agent");
  assert.equal((row.data as any).providerId, "demo", "Kumi 行上不再存连接");
  assert.equal(assistantSettingsOf((await settingsOf(ws)))?.providerId, undefined, "本来就是默认模型：不必挪进设置");
  assert.equal((await resolveKumiConfig(ctx, row)).providerId, p1.id, "运行时照样用默认模型");
  const del = await call(`/resources/${p1.id}`, "DELETE");
  assert.equal(del.status, 200, JSON.stringify(del.body));
  assert.equal((await settingsOf(ws)).defaultProviderId, undefined, "defaultProviderId 不留已删除的 id");
  assert.equal((await resolveKumiConfig(ctx, await resource(sys(ctx), kumi, "agent"))).providerId, p2.id, "Kumi 改用剩下的连接");
});

test("I8：Kumi 行上写死的不是默认连接——数据修正把它挪进「Kumi 助手」设置（Kumi 照旧用它），行上清掉", async () => {
  const { ctx, ws } = await space();
  const p1 = await addResource(ctx, "provider", "主力模型", providerData("gpt-a"), "sk-1");
  const p2 = await addResource(ctx, "provider", "专用模型", providerData("gpt-b"), "sk-2");
  void p1;
  const kumi = await pinKumiRow(ctx, p2.id, "gpt-b-pinned");
  await ensureKumiAgent(ctx);
  const s = assistantSettingsOf(await settingsOf(ws))!;
  assert.equal(s.providerId, p2.id);
  assert.equal(s.model, "gpt-b-pinned");
  const row = await resource(sys(ctx), kumi, "agent");
  assert.equal((row.data as any).providerId, "demo");
  const cfg = await resolveKumiConfig(ctx, row);
  assert.deepEqual([cfg.providerId, cfg.model], [p2.id, "gpt-b-pinned"]);
});

test("M15：删除 Kumi 设置里选的连接——允许删，设置里的 providerId / model 清掉（版本号 +1），Kumi 改用默认模型", async () => {
  const { ctx, ws, call } = await space();
  const p1 = await addResource(ctx, "provider", "主力模型", providerData("gpt-a"), "sk-1");
  const p2 = await addResource(ctx, "provider", "专用模型", providerData("gpt-b"), "sk-2");
  const put = await call("/settings/assistant", "PUT", { providerId: p2.id, model: "gpt-b" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const before = assistantSettingsOf(await settingsOf(ws))!;
  assert.equal(before.providerId, p2.id);
  const del = await call(`/resources/${p2.id}`, "DELETE");
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const after = assistantSettingsOf(await settingsOf(ws))!;
  assert.equal(after.providerId, undefined);
  assert.equal(after.model, undefined);
  assert.equal(after.version, before.version + 1);
  const kumi = await kumiAgentId(ctx);
  assert.equal((await resolveKumiConfig(ctx, await resource(sys(ctx), kumi, "agent"))).providerId, p1.id);
});

test("普通 Agent 在用的连接照旧 409（只把 Kumi 排除在引用检查外）", async () => {
  const { ctx, call } = await space();
  const p1 = await addResource(ctx, "provider", "主力模型", providerData("gpt-a"), "sk-1");
  const a = await call("/resources", "POST", { kind: "agent", name: "投放助手", data: { prompt: "p", memoryEnabled: false, providerId: p1.id } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  void ctx;
  const del = await call(`/resources/${p1.id}`, "DELETE");
  assert.equal(del.status, 409);
  assert.match(del.body.error, /投放助手/);
  assert.doesNotMatch(del.body.error, /Kumi/);
});

test("新建的 Kumi 行不存连接（模型按设置现算）", async () => {
  const { ctx } = await space();
  await addResource(ctx, "provider", "主力模型", providerData("gpt-a"), "sk-1");
  const row = await resource(sys(ctx), await kumiAgentId(ctx), "agent");
  assert.equal((row.data as any).providerId, "demo");
});

// ---- 界面
const kumiRow = { id: "kumi", kind: "agent", name: "Kumi", data: { system: "kumi", providerId: "p1" } } as any;
const agentRow = { id: "a1", kind: "agent", name: "投放助手", data: { providerId: "p1" } } as any;
const prov = (id: string, createdAt: number, name = id) => ({ id, kind: "provider", name, hasSecret: true, createdAt, data: {} }) as any;

test("usage：agentsUsing 与「N 个 Agent 使用」同一口径——Kumi 行不算引用（Kumi 用哪条按设置算）", async () => {
  const { agentsUsing, providerUsageText } = await import("../src/app/usage.ts");
  assert.deepEqual(agentsUsing({ id: "p1", kind: "provider" }, [kumiRow, agentRow]).map((a) => a.name), ["投放助手"]);
  assert.equal(providerUsageText({ id: "p1", kind: "provider" }, [kumiRow], false), "未使用");
});

test("确认框的影响说明：默认模型、Kumi 在用时说清删后改用哪条", async () => {
  const { providerDeleteImpact } = await import("../src/features/settings/providers/providerForm.ts");
  const p1 = prov("p1", 1, "主力模型"), p2 = prov("p2", 2, "备用模型"), p3 = prov("p3", 3, "专用模型");
  // 默认模型、Kumi 跟着默认走
  assert.deepEqual(providerDeleteImpact(p1, [p1, p2], { defaultProviderId: "p1" }), ["这是工作空间的默认模型，Kumi 也在用它。删除后默认模型与 Kumi 都改用「备用模型」。"]);
  // Kumi 在设置里选了它，默认是别的
  assert.deepEqual(providerDeleteImpact(p3, [p1, p2, p3], { defaultProviderId: "p1", assistant: { agentId: "kumi", providerId: "p3" } }), ["Kumi 正在用它。删除后 Kumi 改用工作空间默认模型「主力模型」。"]);
  // 默认模型，但 Kumi 选了别的
  assert.deepEqual(providerDeleteImpact(p1, [p1, p2, p3], { defaultProviderId: "p1", assistant: { agentId: "kumi", providerId: "p3" } }), ["这是工作空间的默认模型。删除后默认模型改为「备用模型」。"]);
  // 删掉最后一条
  assert.deepEqual(providerDeleteImpact(p1, [p1], {}), ["这是工作空间的默认模型，Kumi 也在用它。删除后没有可用的模型连接，Kumi 只能用演示模式回答。"]);
  // 无关的连接
  assert.deepEqual(providerDeleteImpact(p2, [p1, p2], { defaultProviderId: "p1" }), []);
});
