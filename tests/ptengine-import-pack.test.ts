/**
 * 先建落地页 / 表单、再导入 Ptengine 档案（Task 15C-1）：公共本体里只有官方模块自动加的类型时，导入补套 Ptengine 数据包——
 * 按默认口径生成并发布（落地页 / 表单的类型原样带上），本体当场能经代理取 Ptengine 的数，首页「Ptengine 接好了」照常显示；
 * 人搭过的公共本体只把数据包放进草稿（不替人发布），导入结果写明要确认几项。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.PTENGINE_LOGIN_PER_10MIN = "1000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakeBackend } from "./helpers/fake-ptengine-backend.ts";
import { seedPtRows } from "./helpers/fake-ptengine-mcp.ts";
import type { Context } from "../server/store";

await setupTestDb("ptengine-import-pack");
const backend = await startFakeBackend({ today: "2026-11-10" });
process.env.PTENGINE_BACKEND_URL = backend.url;
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await backend.close();
  await teardownTestDb();
});

const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core: lpCore } = await import("../server/landing-pages/core.ts");
const { ensureFormOntologyTypes } = await import("../server/forms/ontology.ts");
const { getOntology, saveDraft } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { MODULE_TYPE_NAMES } = await import("../shared/ontology/answer-first.ts");
const { PAGE_TYPE, DAILY_TYPE } = await import("../server/landing-pages/ontology.ts");
const { RESPONSE_TYPE, LEAD_TYPE } = await import("../server/forms/ontology.ts");

seedPtRows({ rows: backend.data.rows, today: "2026-11-10" } as never, "2026-11-01", 7);
const boot = (await app.request("/bootstrap")).body;
const owner: Context = { workspaceId: boot.workspace.id, userId: boot.user.id, role: "owner" };

type As = { headers: Record<string, string> };
async function importSid(sid: string, as?: As) {
  const r = await app.request("/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" }, as);
  assert.equal(r.status, 200, r.text);
  const imp = await app.request("/ptengine/import", "POST", { ticket: r.body.ticket, sids: [sid] }, as);
  assert.equal(imp.status, 200, imp.text);
  return imp.body;
}
const typeNames = (d: { types?: { name: string }[] } | null | undefined) => (d?.types ?? []).map((t) => t.name);

test("官方模块的类型清单与模块里定义的一致", () => {
  assert.deepEqual([...MODULE_TYPE_NAMES].sort(), [PAGE_TYPE, DAILY_TYPE, RESPONSE_TYPE, LEAD_TYPE].sort());
});

test("先建落地页、表单，再导入 Ptengine：补套数据包并按默认口径发布，模块类型不丢；本体经代理取到 Ptengine 的数；首页「接好了」", async () => {
  // 落地页：建、发布（公共本体从没发布过 → 落地页两个类型进草稿）
  const r = await app.request("/landing-pages", "POST", { name: "春季新品" });
  assert.equal(r.status, 200, r.text);
  const container = lpCore.parse(r.body.draft).querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const ops = applyOps(r.body.draft, [{ op: "insert", parentId: container, index: 0, html: '<h1 data-pt-type="text" class="text-2xl">春季新品</h1>' }]);
  assert.ok(ops.ok);
  assert.equal((await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (ops as { source: string }).source })).status, 200);
  assert.equal((await app.request(`/landing-pages/${r.body.id}/publish`, "POST", {})).status, 200);
  // 表单发布时同一条路：答卷、线索两个类型进草稿
  await ensureFormOntologyTypes(owner);
  const before = (await getOntology(owner, "core")).data as { v?: number; draft: { types: { name: string }[] } };
  assert.equal(before.v ?? 0, 0);
  assert.deepEqual(typeNames(before.draft).sort(), [PAGE_TYPE, DAILY_TYPE, RESPONSE_TYPE, LEAD_TYPE].sort());

  const res = await importSid("site0001");
  assert.deepEqual(res.ontology, { status: "set", sid: "site0001" });
  assert.deepEqual(res.pack, { status: "ready" }, "导入结果如实说已接上");

  const d = (await getOntology(owner, "core")).data as any;
  assert.ok(d.v >= 1, "发布了");
  const published = typeNames(d.published);
  assert.ok(published.includes("site_visit_daily"), published.join());
  for (const n of [PAGE_TYPE, DAILY_TYPE, RESPONSE_TYPE]) assert.ok(published.includes(n), `模块类型 ${n} 原样带上`);
  // 线索有个人信息属性，要工作空间所有者先同意：照原来的确认走，留在草稿里，不挡数据包发布
  assert.ok(!published.includes(LEAD_TYPE));
  assert.ok(typeNames(d.draft).includes(LEAD_TYPE), "线索留在草稿里");
  assert.ok(typeNames(d.draft).includes("site_visit_daily"));
  assert.equal(d.settings.defaultBasis.state, "default", "口径照常等人确认");
  assert.deepEqual(d.settings.defaultBasis.platforms, ["ptengine"]);

  // 本体取数：经代理
  invalidateLiveCache(owner.workspaceId);
  backend.calls.length = 0;
  const rt = await loadRuntime(owner, { ids: [d.id ?? (await getOntology(owner, "core")).id] });
  const live = await fetchLive(owner, rt, "site_visit_daily", { range: { from: "2026-11-01", to: "2026-11-03" } });
  assert.deepEqual(live.rows.map((x) => [x.visit_date, x.sessions]).sort(), [["2026-11-01", 180], ["2026-11-02", 360], ["2026-11-03", 540]]);
  assert.equal(backend.calls.filter((c) => c.path === "/api/v1/data-query").length, 1);

  // 首页：和新空间一样是「默认口径已生效」，平台是 Ptengine
  const home = await app.request("/ontology/answer-first", "POST", {});
  assert.equal(home.status, 200, home.text);
  assert.equal(home.body.state, "default");
  assert.deepEqual(home.body.platforms.map((p: { platform: string }) => p.platform), ["ptengine"]);

  // 再打开首页：平台和设置没变，不重新生成、不丢类型
  const again = await app.request("/ontology/answer-first", "POST", {});
  assert.equal(again.body.published, undefined);
  assert.ok(typeNames(((await getOntology(owner, "core")).data as any).published).includes(PAGE_TYPE));
});

test("人搭过的公共本体：导入只把 Ptengine 数据包放进草稿（不替人发布），结果写明要确认几项", async () => {
  const w = await app.request("/workspaces", "POST", { name: "人搭的空间" });
  const wsId = (w.body.id ?? w.body.workspace?.id) as string;
  assert.ok(wsId, w.text);
  const as = { headers: { "x-workspace-id": wsId } };
  const ctx2: Context = { workspaceId: wsId, userId: boot.user.id, role: "owner" };
  await app.request("/ontology/answer-first", "GET", undefined, as);
  const store = {
    name: "store",
    title: "门店",
    description: "线下门店。",
    kind: "entity",
    origin: "native",
    storage: "stored",
    primaryKey: ["store_id"],
    titleProperty: "name",
    properties: [
      { name: "store_id", title: "门店编号", description: "门店编号。", type: "identifier", required: true },
      { name: "name", title: "名称", description: "门店名称。", type: "text", required: true },
    ],
  };
  await saveDraft(ctx2, "core", { changes: [{ op: "add", kind: "type", name: "store", value: store }] as never });
  await publish(ctx2, "core");
  const v0 = ((await getOntology(ctx2, "core")).data as any).v;

  const res = await importSid("site0002", as);
  assert.deepEqual(res.ontology, { status: "set", sid: "site0002" });
  assert.equal(res.pack?.status, "review", JSON.stringify(res.pack));
  assert.ok(res.pack.changes > 0);

  const d = (await getOntology(ctx2, "core")).data as any;
  assert.equal(d.v, v0, "没有替人发布");
  assert.ok(!typeNames(d.published).includes("site_visit_daily"));
  assert.ok(typeNames(d.draft).includes("site_visit_daily"), "数据包进了草稿");
  assert.ok(typeNames(d.draft).includes("store"), "人搭的类型还在");
  assert.equal((await app.request("/ontology/answer-first", "POST", {}, as)).body.state, "custom", "首页照旧");
});
