// 走查 11 X3：场景页把引用的公共本体类型当成「空」。
// - 类型页签：场景自己的类型存成全名（mp.member）时，不再拼成「mp.mp.member」去查数据（抽屉报没有对象类型、控制台 400）；
// - 业务地图：引用的公共本体类型上能用的指标画出来，不写「还没有指标」；
// - 页头计数：引用的类型带来的关系、指标、实例也算上；
// - 实例抽屉：外键关系（不写 onto_links）也列出关联的对象，不写「这个类型没有关系」。三库都跑（接口部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

/** 公共本体：门店 + 门店活动（外键连到门店），活动上的花费 / 到店人数指标 */
const coreDef = (): OntologyDef =>
  ({
    types: [
      {
        name: "store", title: "门店", description: "一家门店", kind: "entity", origin: "native", storage: "stored", primaryKey: ["store_id"], titleProperty: "store_name",
        properties: [
          { name: "store_id", title: "门店编号", type: "identifier", description: "门店编号" },
          { name: "store_name", title: "门店名", type: "text", description: "门店名称" },
        ],
      },
      {
        name: "store_event", title: "门店活动", description: "门店办的一次活动", kind: "event", origin: "native", storage: "stored", primaryKey: ["event_id"], titleProperty: "event_name", timeProperty: "event_date",
        properties: [
          { name: "event_id", title: "活动编号", type: "identifier", description: "活动编号" },
          { name: "event_name", title: "活动名", type: "text", description: "活动名称" },
          { name: "store_id", title: "门店编号", type: "text", description: "在哪家门店" },
          { name: "event_date", title: "日期", type: "date", description: "活动日期" },
          { name: "cost", title: "花费", type: "number", description: "活动花了多少" },
        ],
      },
    ],
    links: [{ name: "store_event_store", title: "在", inverseTitle: "办过", description: "活动在哪家门店办", from: "store_event", to: "store", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["store_id"], to: ["store_id"] } }],
    constraints: [],
    guidance: [],
    measures: [{ name: "event_cost", title: "活动花费", description: "花费加起来", on: "store_event", agg: "sum", property: "cost", time: "event_date" }],
    metrics: [{ name: "event_spend", title: "活动花费", description: "门店活动一共花了多少", type: "simple", measure: "event_cost", dimensions: ["store"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" }],
    actions: [],
  }) as unknown as OntologyDef;

const scenarioOnlyUses = (): OntologyDef => ({ types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [], uses: ["store", "store_event"] });

test("类型页签：场景自己的类型存成全名时按「mp.member」查数据，不拼成「mp.mp.member」", async () => {
  const { TypesTab } = await import("../src/features/ontology/tabs/TypesTab.tsx");
  const asked: string[] = [];
  const draft = { ...scenarioOnlyUses(), uses: ["store"], types: [{ ...coreDef().types[0], name: "mp.member", title: "会员" }] } as OntologyDef;
  const env = { integrations: [], connections: {}, settings: {}, hasData: (n: string) => (asked.push(n), true) };
  const html = renderToStaticMarkup(
    h(TypesTab as any, { layer: "scenario", slug: "mp", draft, core: coreDef(), marks: { types: new Map(), links: new Map(), metrics: new Map() }, canEdit: false, env, published: true, onStart: () => {}, onImport: () => {}, onViewObjects: () => {}, typeTitle: (n: string) => n }),
  );
  assert.ok(asked.includes("mp.member"), asked.join(","));
  assert.ok(!asked.some((n) => n.startsWith("mp.mp.")), asked.join(","));
  assert.ok(asked.includes("store"), "引用的类型按公共本体的名字查");
  assert.doesNotMatch(html, /data-ontology-data-status="empty"/);
});

test("业务地图：引用的公共本体类型上能用的指标画在它身上，不再写「还没有指标」", async () => {
  const { mapData } = await import("../src/features/ontology/mapModel.ts");
  const d = mapData({ layer: "scenario", slug: "c", def: scenarioOnlyUses(), core: coreDef(), typeTitle: (n) => n });
  const ev = d.nodes.find((n) => n.id === "store_event")!;
  assert.deepEqual(
    ev.metrics!.map((m) => m.name),
    ["event_spend"],
  );
  assert.ok(d.edges.some((e) => e.kind === "link"), "引用的类型之间的关系也画");
});

// ── 接口：页头计数、实例抽屉的外键关系 ──

await setupTestDb("ontology-r11-scenario-view");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { saveDraft, getOntology, createScenario } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");

const ws = "ws_r11_scenario_view";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_r11_sv", name: "SV" });
const token = "tok_u_r11_sv";
await insertRow("auth_sessions", { token: sha(token), userId: "u_r11_sv", expiresAt: Date.now() + 3600_000 });
const call = async (path: string) => {
  const r = await fetch(base + "/api" + path, { headers: { cookie: `kumi_session=${token}`, "x-workspace-id": ws, origin: base } });
  return { status: r.status, body: (await r.json()) as any };
};
const core0 = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: coreDef(), expectedDraftHash: core0.data.draftHash });
await publish(ctx, "core");
const sc = await createScenario(ctx, { name: "门店活动", slug: "shop_c", uses: ["store", "store_event"] });
const coreRt = await loadRuntime(ctx, { ids: ["core"] });
const { object: sh } = await insertObject(ctx, coreRt, "store", { store_id: "S1", store_name: "上海店" });
await insertObject(ctx, coreRt, "store", { store_id: "S2", store_name: "北京店" });
await insertObject(ctx, coreRt, "store_event", { event_id: "E1", event_name: "开业", store_id: "S1", event_date: "2026-09-01", cost: 100 });
await insertObject(ctx, coreRt, "store_event", { event_id: "E2", event_name: "周年庆", store_id: "S1", event_date: "2026-09-08", cost: 200 });

test("页头计数：只引用公共本体类型的场景，关系、指标、实例按引用的类型算", async () => {
  const r = await call(`/ontology/${sc.id}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.counts.links, 1);
  assert.equal(r.body.counts.metrics, 1);
  assert.equal(r.body.counts.objects, 4);
});

test("实例抽屉：外键关系也列出关联的对象（两个方向）", async () => {
  const r = await call(`/ontology/objects/store/${sh._oid}/related`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const g = r.body.groups.find((x: any) => x.link === "store_event_store");
  assert.ok(g, JSON.stringify(r.body));
  assert.equal(g.dir, "in");
  assert.deepEqual(g.items.map((x: any) => x.title).sort(), ["周年庆", "开业"]);
  const ev = await call(`/ontology/objects/store_event/${g.items[0].oid}/related`);
  const out = ev.body.groups.find((x: any) => x.link === "store_event_store");
  assert.equal(out?.dir, "out");
  assert.deepEqual(out.items.map((x: any) => x.title), ["上海店"]);
});
