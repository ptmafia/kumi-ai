// 落地页先发布、本体类型后发布（docs/superpowers/specs/2026-11-18-official-modules-design.md §8「本体」、§14-4）：
// 发布时公共本体还没发布过 → 两个类型进本体草稿、不写对象；本体发布后，打开这页（GET /api/landing-pages/:id）在后台补写
// 「落地页」对象与之前的每日数据；再打开不重复写（幂等）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, findRows } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("landing-pages-ontology-catchup");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { resetBeaconRateLimits } = await import("../server/landing-pages/beacon.ts");
const { PAGE_TYPE, DAILY_TYPE, catchUpOntology } = await import("../server/landing-pages/ontology.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
import type { Context } from "../server/store";

after(async () => {
  await app.close();
  await teardownTestDb();
});

const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const owner: Context = { workspaceId: ws, userId: boot.user.id, role: "owner" };

const pageObjects = async (id: string) => (await findRows("onto_objects", { workspaceId: ws, type: PAGE_TYPE })).filter((o: any) => !o.deletedAt && JSON.parse(o.value).page_id === id);
const dailyObjects = async (id: string) => (await findRows("onto_objects", { workspaceId: ws, type: DAILY_TYPE })).filter((o: any) => !o.deletedAt && JSON.parse(o.value).page_id === id);

test("types published after the page: opening the page writes the object", async () => {
  await resetBeaconRateLimits();
  const r = await app.request("/landing-pages", "POST", { name: "先发布的页" });
  assert.equal(r.status, 200, r.text);
  const doc = core.parse(r.body.draft);
  const container = doc.querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const ops = applyOps(r.body.draft, [{ op: "insert", parentId: container, index: 0, html: '<h1 data-pt-type="text" class="text-2xl">春季新品</h1>' }]);
  assert.ok(ops.ok);
  assert.equal((await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (ops as any).source })).status, 200);
  assert.equal((await app.request(`/landing-pages/${r.body.id}/publish`, "POST", {})).status, 200);

  // 公共本体从没发布过：类型进草稿，没有对象
  const draft = (await getOntology(owner, "core")).data as any;
  assert.ok(draft.draft.types.some((t: any) => t.name === PAGE_TYPE));
  assert.ok(!(draft.published?.types ?? []).some((t: any) => t.name === PAGE_TYPE));
  await fetch(`${app.base}/api/public/landing-pages/${r.body.id}/events`, { method: "POST", headers: { "content-type": "text/plain" }, body: '{"kind":"view"}' });
  assert.equal(await catchUpOntology(ws, r.body.id), false, "类型还在草稿里：什么都不写");
  assert.equal((await pageObjects(r.body.id)).length, 0);

  // 本体发布后打开这页：后台补写对象与每日数据
  await publishOntology(owner, "core", { kind: "auto_apply" } as never);
  const got = await app.request(`/landing-pages/${r.body.id}`);
  assert.equal(got.status, 200);
  for (let i = 0; i < 40 && (await pageObjects(r.body.id)).length === 0; i++) await new Promise((s) => setTimeout(s, 50));
  const objs = await pageObjects(r.body.id);
  assert.equal(objs.length, 1, "打开后写了「落地页」对象");
  assert.equal(JSON.parse(objs[0].value).online, true);
  const daily = await dailyObjects(r.body.id);
  assert.equal(daily.length, 1);
  assert.equal(JSON.parse(daily[0].value).views, 1);
  // 再打开：已有对象，不重复写
  assert.equal(await catchUpOntology(ws, r.body.id), false);
  assert.equal((await pageObjects(r.body.id)).length, 1);
});
