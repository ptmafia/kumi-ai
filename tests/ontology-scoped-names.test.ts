// 走查 11 X2：场景前缀名字读写一致。describe_ontology / compute_metric 给的是全名（mp.order_amount_total_metric），
// 场景草稿里有的存短名、有的存全名；写入（propose_ontology_changes / save_ontology 共用的 planChangeSet）按同一套规则解析：
// 全名、短名、引用的公共本体类型名都认，update 不会变成「重名」，表达式里的 metric('全名') / link.全名 也认；
// 对不上时退回文案列出能写的名字；有歧义时报错并列出写法。读工具（describe / 指标 / 分群）同一套规则。三库都跑（DB 部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";
import { lookupKey, resolveRef } from "../shared/ontology/names.ts";
import { canonicalizeChanges, canonicalizeExpr } from "../shared/ontology/change-names.ts";
import { normalizeChange } from "../shared/ontology/diff.ts";
import type { ChangeOp, OntologyDef } from "../shared/ontology/types.ts";

/** 会员积分场景（和走查 11 的 member_points_11 一样：类型存全名，关系 / 度量 / 指标存短名） */
const scenarioDef = (): OntologyDef =>
  ({
    uses: ["initiative"],
    types: [
      {
        name: "mp.member", title: "会员", description: "一位注册会员", kind: "entity", origin: "native", storage: "stored", primaryKey: ["member_no"], titleProperty: "member_no",
        properties: [
          { name: "member_no", title: "会员号", type: "identifier", description: "会员编号" },
          { name: "level", title: "等级", type: "text", description: "会员等级" },
        ],
      },
      {
        name: "mp.points_record", title: "积分流水", description: "一条积分流水", kind: "event", origin: "native", storage: "stored", primaryKey: ["record_id"], titleProperty: "record_id", timeProperty: "record_date",
        properties: [
          { name: "record_id", title: "流水号", type: "identifier", description: "流水编号" },
          { name: "member_no", title: "会员号", type: "text", description: "哪位会员" },
          { name: "record_date", title: "发生日期", type: "date", description: "哪天发生" },
          { name: "record_type", title: "类型", type: "text", description: "获得或兑换" },
          { name: "points", title: "积分", type: "number", description: "积分数" },
          { name: "order_amount", title: "订单金额", type: "currency", currency: "CNY", description: "这笔订单多少钱" },
        ],
      },
    ],
    links: [{ name: "mp_points_record_member", title: "属于", inverseTitle: "有", description: "流水属于哪位会员", from: "mp.points_record", to: "mp.member", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["member_no"], to: ["member_no"] } }],
    constraints: [],
    guidance: [],
    measures: [
      { name: "order_amount_total", title: "订单金额合计", description: "订单金额加起来", on: "mp.points_record", agg: "sum", property: "order_amount", time: "record_date" },
      { name: "earned_points", title: "获得积分", description: "获得的积分", on: "mp.points_record", agg: "sum", property: "points", time: "record_date", filter: "record_type == '获得'" },
      { name: "redeemed_points", title: "兑换积分", description: "兑换掉的积分", on: "mp.points_record", agg: "sum", property: "points", time: "record_date", filter: "record_type == '兑换'" },
    ],
    metrics: [
      { name: "order_amount_total_metric", title: "订单金额合计", description: "会员一共买了多少", type: "simple", measure: "order_amount_total", dimensions: ["mp.member", "mp.member.level"], grains: ["day", "month"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" },
      { name: "points_redeem_rate", title: "积分兑换率", description: "兑换 ÷ 获得", type: "ratio", numerator: "redeemed_points", denominator: "earned_points", dimensions: ["mp.member", "mp.member.level"], grains: ["day", "month"], timezone: "Asia/Shanghai", perspective: "ours", format: "percent" },
    ],
    actions: [],
  }) as unknown as OntologyDef;

const scope = (core: OntologyDef | null = baseDef()) => ({ layer: "scenario" as const, slug: "mp", core });
const ch = (c: Record<string, unknown>) => normalizeChange(c as never) as ChangeOp;

test("resolveRef：全名、短名、草稿里存哪种写法都指同一个；误加前缀的公共本体类型也认；对不上列出能写的名字", () => {
  const d = scenarioDef();
  for (const n of ["mp.member", "member"]) assert.deepEqual(resolveRef(d, scope(), n, "type"), { ok: true, name: "mp.member", layer: "scenario" });
  for (const n of ["mp.order_amount_total_metric", "order_amount_total_metric"]) assert.deepEqual(resolveRef(d, scope(), n, "metric"), { ok: true, name: "order_amount_total_metric", layer: "scenario" });
  assert.deepEqual(resolveRef(d, scope(), "mp.mp_points_record_member", "link"), { ok: true, name: "mp_points_record_member", layer: "scenario" });
  assert.deepEqual(resolveRef(d, scope(), "initiative", "type"), { ok: true, name: "initiative", layer: "core" });
  assert.deepEqual(resolveRef(d, scope(), "mp.initiative", "type"), { ok: true, name: "initiative", layer: "core" });
  const miss = resolveRef(d, scope(), "mp.nope", "metric");
  assert.equal(miss.ok, false);
  assert.ok(!miss.ok && miss.candidates.includes("mp.order_amount_total_metric（订单金额合计）"), JSON.stringify(miss));
  assert.ok(!miss.ok && miss.candidates.includes("budget_total（预算合计）"), "公共本体指标也列出");
});

test("resolveRef：短名同时对上场景自己的类型和引用的公共本体类型时报歧义，列出两种写法", () => {
  const d = scenarioDef();
  d.types.push({ ...d.types[0], name: "mp.initiative", title: "场景活动" });
  const r = resolveRef(d, scope(), "initiative", "type");
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.reason === "ambiguous" && r.candidates.some((c) => c.startsWith("mp.initiative")) && r.candidates.some((c) => c.startsWith("initiative")), JSON.stringify(r));
  assert.deepEqual(resolveRef(d, scope(), "mp.initiative", "type"), { ok: true, name: "mp.initiative", layer: "scenario" });
});

test("lookupKey（运行时的全名索引）：全名原样、短名、标题都认；两个场景同一个短名时报歧义", () => {
  const m = new Map<string, { title: string }>([
    ["campaign", { title: "广告活动" }],
    ["a.member", { title: "会员" }],
    ["b.member", { title: "会员 B" }],
    ["a.order_total", { title: "订单合计" }],
  ]);
  const t = (v: { title: string }) => [v.title];
  assert.deepEqual(lookupKey(m, "campaign", t), { ok: true, name: "campaign", layer: "core" });
  assert.deepEqual(lookupKey(m, "order_total", t), { ok: true, name: "a.order_total", layer: "scenario" });
  assert.deepEqual(lookupKey(m, "a.campaign", t), { ok: true, name: "campaign", layer: "core" });
  assert.deepEqual(lookupKey(m, "订单合计", t), { ok: true, name: "a.order_total", layer: "scenario" });
  const amb = lookupKey(m, "member", t);
  assert.ok(!amb.ok && amb.reason === "ambiguous" && amb.candidates.length === 2, JSON.stringify(amb));
  const none = lookupKey(m, "nope", t);
  assert.ok(!none.ok && none.reason === "not_found" && none.candidates.includes("a.member（会员）"));
});

test("canonicalizeChanges：update 的全名换成草稿里存的短名（不再变成两条重名）；表达式里的 metric('全名') / link.全名 换掉", () => {
  const d = scenarioDef();
  const r = canonicalizeChanges(
    [
      ch({ op: "update", kind: "measure", name: "mp.redeemed_points", type: "mp.points_record", value: { ...d.measures[2], name: "mp.redeemed_points", filter: "record_type == '兑换' && exists(link.mp.mp_points_record_member)" } }),
      ch({ op: "add", kind: "segment", name: "high_value", value: { name: "high_value", title: "高价值会员", on: "mp.member", where: "metric('mp.order_amount_total_metric', 'last_month') > 1000" } }),
      ch({ op: "add", kind: "owner", type: "member", name: "member", value: { rules: [{ match: { property: "level", where: "level == '金卡'" }, user: "u" }] } }),
      ch({ op: "update", kind: "description", name: "type/member", value: "x" }),
    ],
    d,
    scope(),
  );
  assert.deepEqual(r.problems, []);
  assert.equal(r.changes[0].name, "redeemed_points");
  assert.equal((r.changes[0].value as { name: string }).name, "redeemed_points");
  assert.equal((r.changes[0].value as { filter: string }).filter, "record_type == '兑换' && exists(link.mp_points_record_member)");
  assert.equal((r.changes[1].value as { where: string }).where, "metric('order_amount_total_metric', 'last_month') > 1000");
  assert.equal(r.changes[2].type, "mp.member");
  assert.equal(r.changes[3].name, "type/mp.member");
  // 字符串字面量里的 link.x 不动
  assert.equal(canonicalizeExpr("note == 'link.mp.mp_points_record_member'", d, scope()), "note == 'link.mp.mp_points_record_member'");
});

test("canonicalizeChanges：update / remove 对不上已有的条目时退回，列出能写的名字", () => {
  const r = canonicalizeChanges([ch({ op: "update", kind: "metric", name: "mp.order_amount", value: {} })], scenarioDef(), scope());
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /没有指标「mp\.order_amount」。可以写：.*mp\.order_amount_total_metric（订单金额合计）/);
});

// ── DB：绑定场景的 Agent 用 describe_ontology 返回的名字提议分群 / 改口径 / 加负责人规则，都能出确认卡 ──

await setupTestDb("ontology-scoped-names");
after(teardownTestDb);
const { saveDraft, getOntology, createScenario, ontologyData } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { planChangeSet } = await import("../server/ontology/change-set.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { ontologyReadApi } = await import("../server/ontology/tools.ts");
const { findMetric } = await import("../server/ontology/metrics.ts");
const { ctx: owner, userId } = await seedWorkspace({ workspaceId: "ws_scoped_names", userId: "u_scoped_owner", name: "S" });
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");
const sc = await createScenario(owner, { name: "会员积分", slug: "mp", uses: ["initiative"] });
await saveDraft(owner, sc.id, { definition: scenarioDef(), expectedDraftHash: (await getOntology(owner, sc.id)).data.draftHash });
await publish(owner, sc.id);
const rt = await loadRuntime(owner, { ids: [sc.id] });
const api = ontologyReadApi(owner, rt);

test("读工具：全名、短名、标题都认，和写入同一套规则", async () => {
  const byFull = (await api.describe({ type: "mp.member" })) as { type: { name: string } };
  const byShort = (await api.describe({ type: "member" })) as { type: { name: string } };
  assert.equal(byShort.type.name, byFull.type.name);
  assert.equal(findMetric(rt, "order_amount_total_metric").name, "mp.order_amount_total_metric");
  assert.equal(findMetric(rt, "mp.order_amount_total_metric").name, "mp.order_amount_total_metric");
});

test("绑定场景的 Agent：用 describe 返回的全名提议分群、改口径、加负责人规则，都能出确认卡", async () => {
  const typeInfo = (await api.describe({ type: "member" })) as { type: { name: string }; links: { name: string }[] };
  const metricInfo = (await api.describe({ metric: "订单金额合计" })) as { metric: { name: string } };
  const rate = (await api.describe({ metric: "积分兑换率" })) as { metric: Record<string, unknown> & { name: string } };
  const member = typeInfo.type.name;
  const link = typeInfo.links[0].name;
  assert.equal(member, "mp.member");
  assert.equal(link, "mp.mp_points_record_member");
  assert.equal(metricInfo.metric.name, "mp.order_amount_total_metric");

  // 分群：条件里写指标全名
  const seg = await planChangeSet(owner, {
    target: sc.id,
    changes: [{ op: "add", kind: "segment", name: "high_value_member", value: { name: "high_value_member", title: "高价值会员", description: "上个月订单金额合计超过 1000 元的会员", on: member, where: `metric('${metricInfo.metric.name}', 'last_month') > 1000`, window: "last_month" } }],
  });
  assert.ok(seg.ok, seg.ok ? "" : seg.refusal);

  // 改口径：度量、指标的 update 都写全名；度量 filter 里的关系写全名
  const def = scenarioDef();
  const { version: _v, availability: _a, ...rateDef } = { ...(def.metrics[1] as Record<string, unknown>) };
  const redo = await planChangeSet(owner, {
    target: sc.id,
    changes: [
      { op: "update", kind: "measure", name: "mp.redeemed_points", type: "mp.points_record", value: { ...def.measures[2], name: "mp.redeemed_points", filter: `record_type == '兑换' && exists(link.${link})` } },
      { op: "update", kind: "measure", name: "mp.earned_points", type: "mp.points_record", value: { ...def.measures[1], name: "mp.earned_points", filter: `record_type == '获得' && exists(link.${link})` } },
      { op: "update", kind: "metric", name: rate.metric.name, value: { ...rateDef, name: rate.metric.name, description: "只算对得上会员的流水：兑换 ÷ 获得" } },
    ],
  });
  assert.ok(redo.ok, redo.ok ? "" : redo.refusal);
  if (redo.ok) {
    assert.equal(redo.target.after.measures.length, 3, "update 没有变成新加的一条");
    assert.equal(redo.target.after.metrics.length, 2);
    assert.match(redo.target.after.measures.find((m) => m.name === "redeemed_points")!.filter!, /exists\(link\.mp_points_record_member\)/);
  }

  // 负责人规则：类型写全名
  const own = await planChangeSet(owner, {
    target: sc.id,
    changes: [{ op: "add", kind: "owner", type: member, name: member, value: { rules: [{ match: { property: "level", where: "level == '金卡'" }, user: userId }] } }],
  });
  assert.ok(own.ok, own.ok ? "" : own.refusal);
  if (own.ok) assert.ok(own.target.after.types.find((t) => t.name === "mp.member")!.owner, "负责人写在场景自己的类型上");
  // 草稿没被写（只是计划）
  assert.equal(ontologyData(await getOntology(owner, sc.id)).draft.segments, undefined);
});

test("写错名字时退回文案给出正确写法", async () => {
  const bad = await planChangeSet(owner, {
    target: sc.id,
    changes: [{ op: "add", kind: "segment", name: "big", value: { name: "big", title: "大额会员", description: "订单多的会员", on: "mp.member", where: "metric('订单金额', 'last_month') > 1000" } }],
  });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.refusal, /能用的指标：.*mp\.order_amount_total_metric（订单金额合计）/, bad.refusal);
});

test("按名字、场景标识读本体（构建助手 get_ontology 同一个入口）；重名时列出候选，找不到时列出现有的", async () => {
  assert.equal((await getOntology(owner, "会员积分")).id, sc.id);
  assert.equal((await getOntology(owner, "mp")).id, sc.id);
  assert.equal((await getOntology(owner, sc.id)).id, sc.id);
  const twin = await createScenario(owner, { name: "会员积分", slug: "mp_two" });
  await assert.rejects(getOntology(owner, "会员积分"), (e: any) => e.status === 400 && /（mp_two，/.test(e.params?.list) && /（mp，/.test(e.params?.list));
  assert.equal((await getOntology(owner, "mp_two")).id, twin.id);
  await assert.rejects(getOntology(owner, "没有这个"), (e: any) => e.status === 404 && /会员积分/.test(e.params?.list));
});

test("create_scenario：标识冲突、和公共本体类型同名在出确认卡之前就退回（不等用户同意后才报错）", async () => {
  const { compileOntologyChangeTools } = await import("../server/ontology/change-tools.ts");
  const { CallRefused } = await import("../server/engine/approval.ts");
  const kit = { check: async () => {}, markReadOnly: () => {}, markIdempotent: () => {}, textResult: (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v) }], details: {} }) } as never;
  const tc = { ctx: owner, agentId: "a", sessionId: "s", labels: new Map(), approvalPolicy: new Map() } as any;
  compileOntologyChangeTools(tc, kit);
  const preview = tc.previews.get("create_scenario");
  await assert.rejects(preview({ name: "会员积分 2", slug: "mp" }), (e: any) => e instanceof CallRefused && /已有标识为「mp」/.test(e.message) && /再调 create_scenario/.test(e.message));
  await assert.rejects(preview({ name: "活动", slug: "initiative" }), (e: any) => e instanceof CallRefused && /和公共本体的类型/.test(e.message));
  assert.equal(await preview({ name: "新场景", slug: "fresh_one", uses: ["initiative"] }), undefined);
});
