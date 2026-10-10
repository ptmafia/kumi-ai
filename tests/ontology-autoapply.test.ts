// 自动应用（计划 M2-7）：每类 auto 变更直接发布（kind auto_apply）并通知能编辑的人；草稿里别的修改留着；
// 混进 review 的整批不发布、写进草稿；自动应用关着时也只写草稿；撤销（版本号继续递增，草稿撤出这些改动）。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows } from "./helpers/db.ts";
import { dtcCore, addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
await setupTestDb("ontology-autoapply");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish, versions } = await import("../server/ontology/publish.ts");
const { autoApply, undoAutoApply } = await import("../server/ontology/auto-apply.ts");
const { diffDefs, normalizeChange } = await import("../shared/ontology/diff.ts");
const { autoApplyRecordOf } = await import("../shared/ontology/drift.ts");
const { addMember } = await import("./helpers/apps.ts");
type Def = ReturnType<typeof dtcCore>;

const { ctx, workspaceId: ws } = await seedWorkspace({ workspaceId: "ws_onto_auto", userId: "u_auto_owner", name: "Auto" });
await addMember(ws, "u_auto_alice", "editor");
await addMember(ws, "u_auto_mia", "member");
const alice = { workspaceId: ws, userId: "u_auto_alice", role: "editor" as const };

const data = async () => (await getOntology(ctx, "core")).data as { v: number; draft: Def; published: Def; draftHash: string; publishedHash: string };
const pub = async () => structuredClone((await data()).published);

await addFakeIntegrations(ctx, fake);
await publishDtcCore(ctx);
void publish;

const change = (from: Def, edit: (d: Def) => void) => {
  const to = structuredClone(from);
  edit(to);
  return diffDefs(from, to);
};

test("每类 auto 变更：加可选属性、同义词、补说明、单选加选项 → 直接发布并通知编辑者", async () => {
  const cases: [string, (d: Def) => void][] = [
    ["加可选属性 + 映射", (d) => {
      const t = d.types.find((x) => x.name === "campaign")!;
      t.properties.push({ name: "objective", title: "营销目标", type: "text" });
      t.sources![0].map.objective = "/objective";
    }],
    ["同义词", (d) => (d.types.find((x) => x.name === "campaign")!.synonyms = [...(d.types.find((x) => x.name === "campaign")!.synonyms ?? []), "投放活动"])],
    ["补说明", (d) => (d.types.find((x) => x.name === "shop")!.description = "店铺本身的信息。")],
    ["单选加选项", (d) => d.types.find((x) => x.name === "campaign")!.properties.find((p) => p.name === "platform")!.options!.push({ value: "tiktok" })],
  ];
  for (const [label, edit] of cases) {
    const before = await data();
    const changes = change(await pub(), edit);
    assert.ok(changes.length, label);
    const r = await autoApply(alice, "core", changes);
    assert.equal(r.status, "applied", label);
    const after = await data();
    assert.equal(after.v, before.v + 1, label);
    assert.equal(after.draftHash, after.publishedHash, `${label}：草稿没有未发布的修改`);
  }
  const vs = await versions(ctx, "core");
  assert.equal(vs[0].kind, "auto_apply");
  const audits = await findRows("audit", { workspaceId: ws, action: "ontology.auto_apply" });
  assert.equal(audits.length, 4);
  // 通知：能编辑的人（发起人 alice 自己不收；所有者收；成员只能查看不收）
  const ntf = await findRows("notifications", { workspaceId: ws, kind: "ontology_auto_apply" });
  assert.deepEqual([...new Set(ntf.map((n: any) => n.userId))], ["u_auto_owner"]);
  assert.equal(JSON.parse(ntf[0].data).assetKind, "ontology");
});

test("草稿里别的未发布修改留着，自动应用的改动并进草稿", async () => {
  const d = await data();
  const draft = structuredClone(d.draft);
  draft.types.find((x) => x.name === "order")!.title = "订单（改名中）";
  await saveDraft(ctx, "core", { definition: draft, expectedDraftHash: d.draftHash });
  const changes = change(await pub(), (x) => x.types.find((t) => t.name === "campaign")!.properties.push({ name: "buying_type", title: "购买方式", type: "text" }));
  const r = await autoApply(ctx, "core", changes, { notes: new Map([[changes[0].id, { message: "Meta 新增了「{field}」字段，已自动加进{type}", params: { field: "购买方式", type: "广告活动" } }]]) });
  assert.equal(r.status, "applied");
  const after = await data();
  assert.equal(after.draft.types.find((x) => x.name === "order")!.title, "订单（改名中）", "草稿里的修改没丢");
  assert.ok(after.draft.types.find((x) => x.name === "campaign")!.properties.some((p) => p.name === "buying_type"));
  assert.ok(after.published.types.find((x) => x.name === "campaign")!.properties.some((p) => p.name === "buying_type"));
  assert.notEqual(after.draftHash, after.publishedHash, "还剩改名没发布");
  const rec = autoApplyRecordOf(after.draft.build)!;
  assert.equal(rec.v, after.v);
  assert.equal(rec.items[0].params?.field, "购买方式");
});

test("混进 review 的整批不发布，写进草稿；自动应用关着时只写草稿", async () => {
  const before = await data();
  const changes = change(await pub(), (d) => {
    d.types.find((x) => x.name === "campaign")!.properties.push({ name: "label_x", title: "标记", type: "text" });
    d.types.find((x) => x.name === "campaign")!.sources![0].map.name = "/title";
  });
  const r = await autoApply(ctx, "core", changes);
  assert.equal(r.status, "pending");
  assert.ok(r.changes.some((c) => c.class === "review"));
  const after = await data();
  assert.equal(after.v, before.v, "没发布");
  assert.equal(after.draft.types.find((x) => x.name === "campaign")!.sources![0].map.name, "/title", "写进了草稿");

  await patchOntology(ctx, "core", { settings: { autoApply: false } });
  const only = change(await pub(), (d) => d.types.find((x) => x.name === "campaign")!.properties.push({ name: "label_y", title: "标记 2", type: "text" }));
  const r2 = await autoApply(ctx, "core", only);
  assert.equal(r2.status, "pending");
  assert.equal((r2 as { reason: string }).reason, "off");
  assert.equal((await data()).v, before.v);
  await patchOntology(ctx, "core", { settings: { autoApply: true } });
  // 拿掉这些待评审的，后面的测试从干净的草稿开始
  const d = await data();
  await saveDraft(ctx, "core", { definition: { ...structuredClone(d.published), build: d.draft.build }, expectedDraftHash: d.draftHash });
});

test("撤销自动应用：v-1 的定义再发布，版本号继续递增，草稿撤出这些改动；之后又发布过就 409", async () => {
  const changes = change(await pub(), (d) => d.types.find((x) => x.name === "campaign")!.properties.push({ name: "bid_strategy", title: "出价策略", type: "text" }));
  const r = await autoApply(ctx, "core", changes);
  assert.equal(r.status, "applied");
  const v = (r as { v: number }).v;
  const u = await undoAutoApply(alice, "core", v);
  assert.equal(u.v, v + 1);
  const after = await data();
  assert.ok(!after.published.types.find((x) => x.name === "campaign")!.properties.some((p) => p.name === "bid_strategy" && !p.retired));
  assert.ok(!after.draft.types.find((x) => x.name === "campaign")!.properties.some((p) => p.name === "bid_strategy" && !p.retired));
  assert.equal(autoApplyRecordOf(after.draft.build)?.undone, true);
  await assert.rejects(undoAutoApply(ctx, "core", v), (e: any) => e.code === "not_latest");
  await assert.rejects(undoAutoApply(ctx, "core", v + 1), (e: any) => e.code === "not_auto_apply");
  // 成员不能撤销
  await assert.rejects(undoAutoApply({ workspaceId: ws, userId: "u_auto_mia", role: "member" }, "core", v + 1), (e: any) => e.status === 403);
  void normalizeChange;
});
