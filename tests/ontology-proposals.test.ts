// 助手改了自己提的条目后仍然要评审（真实模型走查 8 严重 3）：三库都跑。
// - 助手新加的指标（必须评审）补时区后仍在待处理、仍拦发布（之前按提交的 update 记哈希，和「草稿 vs 已发布」的 add 对不上，条目从待处理消失）；
// - 已通过的新度量被助手改了写法：旧结论作废，回到待处理、拦发布；
// - 人在界面里直接改了助手提的条目：是人的决定，不再算助手提出的（不拦发布）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { baseDef } from "./helpers/ontology-changes.ts";

await setupTestDb("ontology-proposals");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/change-review.ts");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const { saveChangeSet } = await import("../server/ontology/change-set.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");

const meta = { by: owner.userId, via: "assistant" as const, sessionId: "s_test" };
const save = (changes: unknown[]) => saveChangeSet(owner, { changes }, meta);
const pending = async () => (await app.request("/ontology/core/changes")).body;
const pendingIds = async () => ((await pending()).groups as any[]).flatMap((g) => g.items.map((i: any) => i.name)) as string[];
const needsReview = async () => (await publishCheck(owner, "core")).problems.filter((p: any) => p.code === "needs_review");

const countMeasure = { name: "initiative_count", on: "initiative", agg: "count", title: "活动数", description: "营销活动有多少个" };
const countMetric = { name: "initiative_total", title: "活动总数", description: "一共办了多少场营销活动", type: "simple", measure: "initiative_count", dimensions: [], grains: ["day"], perspective: "ours", format: "number" };

test("助手新加的指标补时区后仍在待处理、仍拦发布", async () => {
  await save([
    { op: "add", kind: "measure", name: countMeasure.name, value: countMeasure },
    { op: "add", kind: "metric", name: countMetric.name, value: countMetric },
  ]);
  const before = await pendingIds();
  assert.ok(before.some((id) => id === "initiative_total"), JSON.stringify(before));
  // 补时区：提交的是 update（相对草稿），草稿相对已发布仍是 add
  await save([{ op: "update", kind: "metric", name: countMetric.name, value: { ...countMetric, timezone: "Asia/Shanghai" } }]);
  const after = await pendingIds();
  assert.ok(after.some((id) => id === "initiative_total"), `补时区后指标从待处理消失了：${JSON.stringify(after)}`);
  assert.ok((await needsReview()).length > 0, "补时区后不再拦发布");
});

test("已通过的度量被助手改了写法：回到待处理、拦发布", async () => {
  const list = await pending();
  const ids = (list.groups as any[]).flatMap((g) => g.items.map((i: any) => i.id));
  assert.ok(ids.length >= 2);
  assert.equal((await app.request("/ontology/core/changes/decide", "POST", { ids, verdict: "approve" })).status, 200);
  assert.equal((await pending()).pending, 0, "全部通过后待处理清空");
  assert.equal((await needsReview()).length, 0);
  // 助手改度量的写法（汇总方式换成去重计数）
  await save([{ op: "update", kind: "measure", name: countMeasure.name, value: { ...countMeasure, agg: "count_distinct", property: "code" } }]);
  const after = await pendingIds();
  assert.ok(after.some((id) => id === "initiative_count"), `已通过的度量改写法后没有重新进待处理：${JSON.stringify(after)}`);
  assert.ok((await needsReview()).length > 0, "改写法后不再拦发布");
});

test("人在界面里改了助手提的条目：是人的决定，不拦发布", async () => {
  const d = ontologyData(await getOntology(owner, "core"));
  const draft = structuredClone(d.draft!);
  const m = draft.measures.find((x) => x.name === countMeasure.name) as any;
  m.agg = "count";
  delete m.property;
  const r = await app.request("/ontology/core/draft", "PUT", { definition: draft, expectedDraftHash: d.draftHash });
  assert.equal(r.status, 200, r.text);
  assert.ok(!(await pendingIds()).some((id) => id === "initiative_count"));
});
