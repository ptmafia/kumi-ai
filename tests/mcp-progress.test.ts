/**
 * 对外只读工具的取数进度（设计 §8.2；计划 T7.2）：实时取数分段时，kumi_compute_metric 经 notifications/progress 推「正在从 Meta 取数 · 已取 k/N 段」；
 * progress 递增；结束后不再发；没给 progressToken 不发；结果与不带进度时逐字相同（进度只是旁路，不改取数与结果）。
 * 复用 server/ontology/live-progress.ts 的 withLiveProgress（不改它；Kumi 内部「模型看到的内容不变」由 tests/live-progress-model-visible.test.ts 锁住）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS, seedDouble11 } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("mcp-progress");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
const { startMcpTestServer, loginCookie, authorizeAndToken, sdkClient, rawModern } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await srv.close();
  await fake.close();
  await teardownTestDb();
});
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { progressText } = await import("../server/mcp-server/tools/read.ts");

const ws = "ws_mcpp";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_p_owner", name: "Progress" });
seedDouble11(fake);
const SEP_DAYS = Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
for (const d of SEP_DAYS) fake.meta.campaigns.slice(0, 3).forEach((c, k) => fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: d, date_stop: d, spend: `${(k + 1) * 10}.00`, account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "30.00" }] }));
const defs = fake.integrations();
await addResource(ctx, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, slug: "meta-ads-walkthrough8" }, defs.meta.secret);
{
  const def = JSON.parse(readFileSync(new URL("./fixtures/ontology/demo-core-v9.json", import.meta.url), "utf8"));
  delete def._note;
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "USD" } as never });
  await publish(ctx, "core");
}
const tok = await authorizeAndToken(srv.base, await loginCookie("u_p_owner"), { workspaceId: ws, scopes: ["kumi:read"] });
const SEP = { from: "2026-09-01", to: "2026-09-30" };

test("进度文字与界面同一套（三语）", () => {
  assert.equal(progressText("zh", [{ platform: "Meta", kind: "fetch", done: 3, total: 8 }]), "正在从 Meta 取数 · 已取 3/8 段");
  assert.equal(progressText("zh", [{ platform: "Meta", kind: "wait", seconds: 5 }]), "Meta 限流，等 5 秒后继续");
  assert.notEqual(progressText("en", [{ platform: "Meta", kind: "fetch", done: 3, total: 8 }]), "正在从 Meta 取数 · 已取 3/8 段");
});

test("kumi_compute_metric 分段取数：推 notifications/progress（递增、人话）；结果与不带进度时相同；没给 progressToken 不发", async () => {
  invalidateLiveCache(ws);
  const c = await sdkClient(srv.base, tok.access_token, { mode: "auto" });
  const seen: { progress: number; message?: string }[] = [];
  const r: any = await c.callTool({ name: "kumi_compute_metric", arguments: { metric: "spend", period: SEP, groupBy: ["date"], grain: "day" } }, { onprogress: (p: any) => seen.push(p) } as never);
  await c.close();
  assert.equal(r.structuredContent.status, "ok", JSON.stringify(r).slice(0, 300));
  assert.ok(seen.length >= 1, "有进度");
  assert.ok(seen.some((p) => /正在从 .+ 取数/.test(String(p.message))), JSON.stringify(seen));
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].progress > seen[i - 1].progress, "progress 递增");
  invalidateLiveCache(ws);
  const plain = await rawModern(srv.base, tok.access_token, "tools/call", { name: "kumi_compute_metric", arguments: { metric: "spend", period: SEP, groupBy: ["date"], grain: "day" } });
  assert.ok(!(plain.json.__events ?? []).some((e: { method?: string }) => e.method === "notifications/progress"));
  assert.deepEqual(plain.json.result.structuredContent.data.rows, r.structuredContent.data.rows);
  assert.deepEqual(plain.json.result.structuredContent.total, r.structuredContent.total);
});
