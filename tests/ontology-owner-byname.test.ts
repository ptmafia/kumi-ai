// 真实模型走查 11 严重 8：「门店的负责人就是店长」——店长是文字列不是成员。
// 负责人可以按文字列的值对应成员（owner.byName：姓名或邮箱，不分大小写，重名不认）；取值顺序在成员属性之后、继承之前；
// 确认卡写「会归给谁」（每位成员几个、没有负责人的几个、对不上的店长）；规则里写 me / me() / 当前用户 都认成提的人。三库都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-owner-byname");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Users } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { ownersWithSource, previewOwnerChange, resolveOwnerUsers } = await import("../server/ontology/owners.ts");
const { segmentMembers } = await import("../server/ontology/segments.ts");
const { ownerPushable } = await import("../server/ontology/owner-sql.ts");
const { validateDef } = await import("../shared/ontology/validate.ts");
const { ownerOnlyAdds } = await import("../shared/ontology/classify.ts");

const ws = "ws_owner_byname";
const { ctx, userId: OWN } = await seedWorkspace({ workspaceId: ws, userId: "u_bn_own", name: "ByName" });
for (const [id, name, email] of [
  ["u_wang", "王丽", "wangli@example.com"],
  ["u_chen", "Chen Qiang", "chen@example.com"],
  ["u_li1", "李娜", "lina1@example.com"],
  ["u_li2", "李娜", "lina2@example.com"],
] as const) {
  await seedUser(id, email);
  await repo(Users).update({ id }, { name });
  await repo(Memberships).insert({ workspaceId: ws, userId: id, role: "member" });
}
await addFakeIntegrations(ctx, fake);
const withLead = (d: OntologyDef) => {
  const ini = d.types.find((t) => t.name === "marketing_initiative")!;
  ini.properties.push({ name: "lead", title: "店长", type: "text", description: "这家店的店长姓名或邮箱" });
  ini.owner = { byName: "lead", rules: [{ match: { property: "name", prefix: "兜底" }, user: OWN }] };
  d.segments = [...(d.segments ?? []), { name: "my_stores", title: "我负责的", on: "marketing_initiative", where: "owner == me()" }];
};
const coreId = await publishDtcCore(ctx, withLead);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const add = async (code: string, name: string, lead: string | null) => (await insertObject(ctx, rt, "marketing_initiative", { code, name, lead })).object;
const a = await add("s1", "静安旗舰店", "王丽");
const b = await add("s2", "徐汇店", " chen qiang ");
const c = await add("s3", "西湖店", "WANGLI@example.com");
const d = await add("s4", "海淀店", "张伟");
const e = await add("s5", "朝阳店", "李娜");
const f = await add("s6", "兜底店", "张伟");
const g = await add("s7", "空店", null);

test("按店长对应成员：姓名、邮箱都认，不分大小写和多余空格；对不上、重名的看下一种取法（规则）或没有", async () => {
  const info = await ownersWithSource(ctx, rt, "marketing_initiative", [a, b, c, d, e, f, g]);
  assert.deepEqual(info.get(a._oid), { userId: "u_wang", via: "name" });
  assert.deepEqual(info.get(b._oid), { userId: "u_chen", via: "name" });
  assert.deepEqual(info.get(c._oid), { userId: "u_wang", via: "name" });
  assert.deepEqual(info.get(d._oid), { userId: null, via: null }, "张伟不是成员");
  assert.deepEqual(info.get(e._oid), { userId: null, via: null }, "李娜重名，不猜");
  assert.deepEqual(info.get(f._oid), { userId: OWN, via: "rule", rule: 0 }, "对不上时按规则");
  assert.deepEqual(info.get(g._oid), { userId: null, via: null });
});

test("按姓名对应成员不能编成 SQL：分群 owner == me() 在内存里算，结果对", async () => {
  assert.equal(ownerPushable(rt.types.get("marketing_initiative")!), false);
  const r = await segmentMembers({ ...ctx, userId: "u_wang" }, rt, "my_stores", { userId: "u_wang" });
  assert.deepEqual(r.sample.map((x) => x.title).sort(), ["西湖店", "静安旗舰店"].sort());
});

test("确认卡的预览：每位成员负责几个、没有负责人的几个和前几个、对不上的店长", async () => {
  const ty = rt.types.get("marketing_initiative")!;
  const p = await previewOwnerChange(ctx, rt, "marketing_initiative", undefined, ty.owner);
  assert.deepEqual(p.assign, [
    { userId: "u_wang", count: 2 },
    { userId: "u_chen", count: 1 },
    { userId: OWN, count: 1 },
  ]);
  assert.equal(p.none, 3);
  assert.deepEqual(p.noneSample.sort(), ["朝阳店", "海淀店", "空店"].sort());
  assert.deepEqual(p.unmatched, [
    { value: "张伟", count: 2 },
    { value: "李娜", count: 1 },
  ]);
});

test("校验：byName 要是文字或邮箱属性；property 写成文字列时提示改用 byName；byName 变了不算只追加", () => {
  const def = structuredClone(rt.core!.def);
  const ini = def.types.find((t) => t.name === "marketing_initiative")!;
  ini.owner = { property: "lead" };
  const issues = validateDef(def, { layer: "core", slug: "core" });
  const hit = issues.find((i) => i.code === "owner_property_type");
  assert.ok(hit && /byName/.test(hit.message), JSON.stringify(issues.filter((i) => i.path.includes("owner"))));
  ini.owner = { byName: "budget" };
  assert.ok(validateDef(def, { layer: "core", slug: "core" }).some((i) => i.code === "owner_by_name_type"));
  ini.owner = { byName: "lead" };
  assert.ok(!validateDef(def, { layer: "core", slug: "core" }).some((i) => i.path.includes("owner")));
  assert.equal(ownerOnlyAdds({ kind: "owner", op: "update", before: { rules: [] }, value: { byName: "lead", rules: [] } }), false);
});

test("规则里写 me / me() / $me / 当前用户：认成提的这个人；对不上的退回写明「归自己写 me」", async () => {
  const rules = ["me", "me()", "$me", "当前用户"].map((u) => ({ match: { property: "name", prefix: "x" }, user: u }));
  const refusal = await resolveOwnerUsers({ ...ctx, userId: "u_chen" }, [{ kind: "owner", value: { rules } }]);
  assert.equal(refusal, null);
  assert.deepEqual(rules.map((r) => r.user), ["u_chen", "u_chen", "u_chen", "u_chen"]);
  const bad = await resolveOwnerUsers(ctx, [{ kind: "owner", value: { rules: [{ match: { property: "name", prefix: "x" }, user: "Nobody" }] } }]);
  assert.match(bad ?? "", /"me"/);
});

test("确认卡：改公共类型的负责人（场景里提交的不随场景保存，单独提交公共本体）也有「会归给谁」的预览", async () => {
  const { publishPromo } = await import("./helpers/ontology-live.ts");
  const { changesPreview } = await import("../server/ontology/change-tools.ts");
  const promoId = await publishPromo(ctx);
  const changes = [{ op: "update", kind: "owner", type: "marketing_initiative", name: "marketing_initiative", value: { byName: "lead", rules: [{ match: { property: "name", prefix: "兜底" }, user: "me" }, { match: { property: "name", prefix: "海淀" }, user: "Chen Qiang" }] } }];
  // 场景里提交（稳定性 S3）：不随场景保存，退回写明单独提交公共本体
  await assert.rejects(changesPreview({ ctx, runId: "run_none", sessionId: "s_none" } as any, { target: promoId, changes }), /改的是公共本体[\s\S]*不传 target/);
  const view: any = await changesPreview({ ctx, runId: "run_none", sessionId: "s_none" } as any, { changes });
  assert.equal(view.data.layer, "core");
  assert.ok(view.data.affectsScenarios >= 1, "公共本体的卡写明会影响所有场景");
  const p = view.data.owners?.[0];
  assert.ok(p, JSON.stringify(view.data.owners));
  const ownName = (await repo(Users).findOneBy({ id: OWN }))!.name;
  // 王丽 2（姓名 + 邮箱）、Chen Qiang 2（徐汇按姓名、海淀按规则）、兜底店按规则归提的人（me）
  assert.deepEqual(p.assign, [
    { name: "王丽", count: 2 },
    { name: "Chen Qiang", count: 2 },
    { name: ownName, count: 1 },
  ]);
  assert.equal(p.none, 2);
  assert.deepEqual(p.unmatched, [
    { value: "张伟", count: 2 },
    { value: "李娜", count: 1 },
  ]);
});
