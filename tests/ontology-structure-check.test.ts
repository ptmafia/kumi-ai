// 写入前的结构检查（真实模型走查 8，阻断 2 / 严重 4、5）：save_ontology 出确认卡之前跑和发布检查同一套校验，不合格带改法退回；
// 能确定的先补上（propose_type_from_data 提议过的类型、指标时区）；验证规则只支持写入时的检查，「排除测试单」写法直接拒绝；
// validateDef 不再露出「{name}」占位符；发布检查列出形状问题而不是崩掉。三库都跑（DB 部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";
import { interpolate } from "../shared/i18n/index.ts";
import { validateDef } from "../shared/ontology/validate.ts";
import { completeChange, newStructureProblems, shapeIssues, shapeProblems } from "../shared/ontology/structure-check.ts";
import type { ChangeOp, OntologyDef } from "../shared/ontology/types.ts";

/** 达人 + 合作（走查 8 的从零搭建） */
const kolDef = (): OntologyDef =>
  ({
    types: [
      { name: "influencer", title: "达人", description: "合作的达人", kind: "entity", origin: "native", storage: "live", primaryKey: ["nickname"], titleProperty: "nickname", properties: [
        { name: "nickname", title: "昵称", type: "text", description: "达人昵称" },
        { name: "platform", title: "平台", type: "text", description: "所在平台" },
      ] },
      { name: "collaboration", title: "合作", description: "一次合作", kind: "event", origin: "native", storage: "live", primaryKey: ["influencer_name", "campaign"], titleProperty: "campaign", timeProperty: "publish_date", properties: [
        { name: "influencer_name", title: "达人", type: "text", description: "合作的达人昵称" },
        { name: "campaign", title: "活动", type: "text", description: "活动名" },
        { name: "publish_date", title: "发布日期", type: "date", description: "发布日期" },
        { name: "cost", title: "费用", type: "number", description: "合作费用" },
        { name: "engagements", title: "互动", type: "number", description: "互动数" },
      ] },
    ],
    links: [{ name: "collaboration_influencer", from: "collaboration", to: "influencer", title: "合作的达人", inverseTitle: "达人的合作", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["influencer_name"], to: ["nickname"] }, description: "按昵称对上" }],
    constraints: [],
    guidance: [],
    measures: [],
    metrics: [],
    actions: [],
  }) as unknown as OntologyDef;

const with_ = (d: OntologyDef, patch: Partial<OntologyDef>) => ({ ...d, ...patch }) as OntologyDef;
const core = { layer: "core" as const, slug: "core" };

test("validateDef：没写类型名时不露出「{name}」，说清是哪一条缺什么", () => {
  const raw = with_(kolDef(), {
    constraints: [{ name: "test_rows_excluded", check: "true", severity: "error", message: "x" } as never],
    measures: [{ name: "cost", agg: "sum", property: "cost", title: "费用" } as never],
    links: [{ name: "l", title: "a", inverseTitle: "b", cardinality: "many_to_one", basis: "manual" } as never],
  });
  const texts = validateDef(raw, core).map((i) => interpolate(i.message, i.params as never));
  for (const t of texts) assert.doesNotMatch(t, /\{\w+\}/, t);
  assert.ok(texts.includes("验证规则「test_rows_excluded」没写作用于哪个类型（on）"), texts.join("\n"));
  assert.ok(texts.includes("度量「cost」没写作用于哪个类型（on）"));
  assert.ok(texts.some((t) => /关系「l」没写从哪个类型连出/.test(t)));
});

test("validateDef 扫一遍：缺各种字段的草稿，所有文案都没有没替换的占位符", () => {
  const raw = with_(kolDef(), {
    types: [...kolDef().types, { name: "x", title: "X", kind: "event", origin: "native", storage: "live", primaryKey: [], properties: [] } as never],
    metrics: [{ name: "m", title: "M", description: "d", type: "ratio", dimensions: ["nope"], grains: [], timezone: "", perspective: "ours", format: "number" } as never],
    groupingRules: [{ name: "g", link: "missing", target: {}, match: {} } as never],
    guidance: [{ name: "gd", text: "t", on: "missing" } as never],
  });
  const all = validateDef(raw, core).map((i) => interpolate(i.message, i.params as never));
  assert.ok(all.length > 3);
  for (const t of all) assert.doesNotMatch(t, /\{\w+\}/, t);
});

test("形状：度量缺 on / property 写成「类型.属性」、指标缺 dimensions、验证规则写成排除规则，各自写清改法", () => {
  const before = kolDef();
  const after = with_(before, {
    measures: [{ name: "cost_sum", agg: "sum", property: "collaboration.cost", title: "合作费用" } as never],
    metrics: [{ name: "cpe", title: "单次互动成本", description: "费用 ÷ 互动", type: "ratio", numerator: "cost_sum", denominator: "eng", grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency" } as never],
    constraints: [{ name: "test_rows_excluded", description: "测试单不计", type: "exclusion", target: "collaboration", condition: "influencer_name in ['路人甲']" } as never],
  });
  const p = shapeProblems(before, after);
  const text = p.map((x) => `${x.what}：${x.problem}。${x.fix}`).join("\n");
  assert.match(text, /度量「cost_sum」：property 写成了「collaboration.cost」.*"on": "collaboration", "property": "cost"/);
  assert.match(text, /指标「cpe」：缺 dimensions.*\["influencer", "influencer.platform"\]/);
  assert.match(text, /验证规则「test_rows_excluded」：不支持「type」「target」「condition」.*给度量写 filter.*先用选择题问用户/);
  // 没动的条目不查
  assert.deepEqual(shapeProblems(after, after), []);
});

test("形状（复测 P1-1）：数据源里深层字段写错，退回写出完整路径、要什么类型、现在是什么，不笼统说「sources 写法不对」", () => {
  const before = kolDef();
  const typeWith = (src: Record<string, unknown>) => {
    const t = structuredClone(before.types[1]) as unknown as Record<string, unknown>;
    t.storage = "live";
    t.sources = [{ id: "meta_insights", integration: "meta-ads", action: "get_insights", input: {}, items: "data", map: { campaign: "campaign_name" }, ...src }];
    return with_(before, { types: [before.types[0], t as never] });
  };
  const bad = shapeProblems(before, typeWith({ rangeChunkDays: 31, pack: { platform: "meta", version: true } }));
  assert.equal(bad.length, 1, JSON.stringify(bad));
  assert.match(bad[0].problem, /sources\[0\]\.pack\.version/);
  assert.match(bad[0].fix, /要写成字符串（现在是true/);
  assert.doesNotMatch(bad[0].fix, /rangeChunkDays/);
  // 两处都错时逐条报
  const two = shapeProblems(before, typeWith({ rangeChunkDays: "abc", pack: { platform: "meta", version: true } }));
  assert.deepEqual(two.map((p) => p.problem).sort(), ["的 sources[0].pack.version 写法不对", "的 sources[0].rangeChunkDays 写法不对"]);
});

test("补全（复测 P1-1）：按天分段写成 \"31\"、数据包版本写成 1 这类类型确定的抄错直接改对，不退回", () => {
  const t = structuredClone(kolDef().types[1]) as unknown as Record<string, unknown>;
  t.sources = [{ id: "meta_insights", integration: "meta-ads", action: "get_insights", input: {}, items: "data", map: {}, rangeChunkDays: "31", pack: { platform: "meta", version: 1 } }];
  const { change } = completeChange({ id: "c1", op: "update", kind: "type", name: "collaboration", value: t } as unknown as ChangeOp, { draft: kolDef() });
  const src = ((change as { value: { sources: Record<string, unknown>[] } }).value.sources)[0];
  assert.equal(src.rangeChunkDays, 31);
  assert.deepEqual(src.pack, { platform: "meta", version: "1" });
  assert.equal(shapeProblems(kolDef(), with_(kolDef(), { types: [kolDef().types[0], (change as unknown as { value: never }).value] })).length, 0);
  // 3008 上真实的那条：op update、kind source（改一个数据源），value 是数据源本身
  const one = completeChange({ id: "3e22ff5b2ed4", op: "update", kind: "source", name: "meta_insights", type: "ad_spend_daily", value: { id: "meta_insights", integration: "meta-ads", action: "get_insights", input: {}, items: "/data", map: {}, rangeChunkDays: 31, pack: { platform: "meta", version: 1 } } } as unknown as ChangeOp, { draft: kolDef() });
  assert.deepEqual((one.change as { value: { pack: unknown } }).value.pack, { platform: "meta", version: "1" });
});

test("语义：引用写了标题、维度对不上，改法列出类型名和能用的维度", () => {
  const before = kolDef();
  const after = with_(before, {
    measures: [
      { name: "cost_sum", on: "合作", agg: "sum", property: "cost", title: "合作费用" },
      { name: "eng_sum", on: "collaboration", agg: "sum", property: "engagements", title: "互动数" },
    ] as never,
    metrics: [{ name: "cpe", title: "单次互动成本", description: "费用 ÷ 互动", type: "ratio", numerator: "eng_sum", denominator: "eng_sum", dimensions: ["platform"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" }] as never,
  });
  const p = newStructureProblems(before, after, core);
  const text = p.map((x) => `${x.what}：${x.problem}。改法：${x.fix}`).join("\n");
  assert.match(text, /「合作」是标题，引用要写类型名 "collaboration"/);
  assert.match(text, /维度「platform」对不上.*influencer\.platform/);
  // 草稿原有的问题不拦
  assert.deepEqual(newStructureProblems(after, after, core), []);
});

test("补全：propose_type_from_data 提议过的类型按记录补 titleProperty 等；指标补时区、币种；「类型.属性」的度量拆开", () => {
  const proposed = kolDef().types[1];
  const { titleProperty: _t, primaryKey: _p, kind: _k, ...rewritten } = proposed as unknown as Record<string, unknown>;
  const c: ChangeOp = { id: "", op: "add", kind: "type", name: "collaboration", value: { ...rewritten, properties: (proposed.properties as unknown as Record<string, unknown>[]).map(({ type: _x, ...p }) => p) } } as ChangeOp;
  const r = completeChange(c, { draft: kolDef(), proposed: { collaboration: proposed } });
  const v = r.change.value as Record<string, any>;
  assert.equal(v.titleProperty, "campaign");
  assert.deepEqual(v.primaryKey, ["influencer_name", "campaign"]);
  assert.equal(v.properties[3].type, "number");
  assert.ok(r.filled.some((x) => /titleProperty/.test(x)));
  const m = completeChange({ id: "", op: "add", kind: "metric", name: "cpe", value: { name: "cpe", format: "currency" } } as ChangeOp, { draft: kolDef(), timezone: "Asia/Shanghai", currency: "CNY" });
  assert.equal((m.change.value as any).timezone, "Asia/Shanghai");
  assert.equal((m.change.value as any).currency, "CNY");
  const ms = completeChange({ id: "", op: "add", kind: "measure", name: "cost_sum", value: { name: "cost_sum", agg: "sum", property: "collaboration.cost", title: "费用" } } as ChangeOp, { draft: kolDef() });
  assert.deepEqual([(ms.change.value as any).on, (ms.change.value as any).property], ["collaboration", "cost"]);
});

test("发布检查的形状问题：给人看的源文案用标题和业务话，字段名只在路径里（走查 9）", () => {
  const raw = with_(kolDef(), { constraints: [{ name: "test_rows_excluded", type: "exclusion", description: "测试单不算" } as never] });
  const list = shapeIssues(raw);
  const t = list.map((i) => interpolate(i.message, i.params as never));
  assert.ok(t.includes("验证规则「测试单不算」还没定作用于哪类东西"), t.join("\n"));
  assert.ok(list.some((i) => i.path === "constraints.test_rows_excluded.on"));
  assert.ok(t.every((s) => !/\b(on|check|severity|message)\b/.test(s)), t.join("\n"));
});

// ── DB：save_ontology 的计划（确认卡之前）──

await setupTestDb("ontology-structure-check");
after(teardownTestDb);
const { saveDraft, getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { planChangeSet, saveChangeSet } = await import("../server/ontology/change-set.ts");
const { writeBuildMeta } = await import("../server/ontology/builder-tools.ts");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_struct", userId: "u_struct_owner", name: "S" });
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });

test("save_ontology：结构问题在确认卡之前退回（不写草稿），改法写清；提议过的类型丢了 titleProperty 自动补上", async () => {
  const bad = await planChangeSet(owner, {
    changes: [
      { op: "add", kind: "measure", name: "budget_x", value: { name: "budget_x", agg: "sum", property: "budget", title: "预算" } },
      { op: "add", kind: "constraint", name: "test_rows_excluded", value: { name: "test_rows_excluded", description: "测试单不算", type: "exclusion", condition: "code == 'T'" } },
    ],
  });
  assert.equal(bad.ok, false);
  const refusal = (bad as { refusal: string }).refusal;
  assert.match(refusal, /还不能保存/);
  assert.match(refusal, /度量「budget_x」：缺 on/);
  assert.match(refusal, /验证规则「test_rows_excluded」：不支持「type」「condition」/);
  const draft = ontologyData(await getOntology(owner, "core")).draft;
  assert.ok(!draft.measures.some((m) => m.name === "budget_x"), "没写进草稿");

  // 提议过的类型：模型只传了 name / title / description / properties
  const proposed = { name: "promo_code", title: "优惠码", description: "发出去的优惠码", kind: "entity", origin: "native", storage: "live", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "优惠码", type: "text", description: "码" }] };
  await writeBuildMeta(owner, "core", (d) => ({ build: { ...((d.build as object) ?? {}), scratch: { proposed: { promo_code: proposed } } } }));
  const args = { changes: [{ op: "add", kind: "type", name: "promo_code", value: { name: "promo_code", title: "优惠码", description: "发出去的优惠码", properties: [{ name: "code", title: "优惠码", description: "码" }] } }] };
  const ok = await planChangeSet(owner, args);
  assert.equal(ok.ok, true, (ok as { refusal?: string }).refusal);
  await saveChangeSet(owner, args, { by: owner.userId, via: "assistant" });
  const t = ontologyData(await getOntology(owner, "core")).draft.types.find((x) => x.name === "promo_code")!;
  assert.equal(t.titleProperty, "code");
  assert.equal(t.properties[0].type, "text");
});

// ── 基准问题的引用（走查 8：引用写了「达人」报「还没有『达人』这类数据」，其实数据已导入） ──

test("可答性：引用写标题、同义词也认；解析不了时报「引用不对」，不报「没有数据」", async () => {
  const { answerability, REASON_BAD_TYPE_REF } = await import("../shared/ontology/answerability.ts");
  const def = with_(kolDef(), {
    measures: [{ name: "cost_sum", on: "collaboration", agg: "sum", property: "cost", title: "合作费用" }] as never,
    metrics: [{ name: "cost_total", title: "合作费用", synonyms: ["花费"], description: "d", type: "simple", measure: "cost_sum", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" }] as never,
  });
  const scope = { layer: "core" as const, slug: "core", core: null };
  const avail = { cost_total: { live: true } };
  const hints = { labelFor: () => null, platformFor: () => null };
  const r = answerability(def, scope, [{ id: "a", input: "哪个达人最贵", ontologyRefs: { types: ["达人", "合作"], metrics: ["花费"] } }], avail, undefined, hints);
  assert.equal(r.cases[0].status, "answerable", JSON.stringify(r.cases[0]));
  const bad = answerability(def, scope, [{ id: "b", input: "达人粉丝", ontologyRefs: { types: ["博主"], metrics: [] } }], avail, undefined, hints);
  assert.equal(bad.cases[0].reasons[0].message, REASON_BAD_TYPE_REF);
  const text = interpolate(bad.cases[0].reasons[0].message, bad.cases[0].reasons[0].params);
  assert.match(text, /引用不对：本体里没有叫「博主」的类型.*达人（influencer）/);
  assert.doesNotMatch(text, /还没有/);
});

test("save_benchmark_questions 之前：引用的标题换成名字，解析不了的列出改法", async () => {
  const { normalizeBenchmarkRefs } = await import("../server/ontology/benchmark.ts");
  const r = await normalizeBenchmarkRefs(owner, "core", [
    { input: "活动预算合计", ontologyRefs: { types: ["营销活动"], metrics: ["预算合计"] } },
    { input: "博主有多少", ontologyRefs: { types: ["博主"], metrics: [] } },
  ]);
  assert.deepEqual(r.cases[0].ontologyRefs, { types: ["initiative"], metrics: ["budget_total"] });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /「博主有多少」的类型「博主」找不到：写类型名，现有 .*initiative（营销活动）/);
});

test("去连接账号的做法给 Markdown 链接（会话里能点），不是裸地址、不放反引号", async () => {
  const { handoffText } = await import("../server/ontology/builder-tools.ts");
  const { nextText } = await import("../server/ontology/tools.ts");
  const url = "#/connections/integrations?id=integration_abc";
  for (const text of [handoffText({ kind: "connect", integrationId: "integration_abc", connectUrl: url }), nextText({ kind: "connect", integrationId: "integration_abc", connectUrl: url })]) {
    assert.ok(text.includes(`[去连接账号](${url})`), text);
    assert.doesNotMatch(text, /`/);
    assert.doesNotMatch(text.replace(`(${url})`, ""), /#\/connections/, "地址只出现在 Markdown 链接里");
  }
});

// ── 按单个对象拆的维度由服务端兜底（合作 → 达人：指标自动带上「influencer」） ──

test("entityDimensions：度量所在类型多对一指向实体类型，维度里没有这个实体本身就补上（只加类型，不展开属性）", async () => {
  const { entityDimensions } = await import("../shared/ontology/structure-check.ts");
  const def = with_(kolDef(), {
    measures: [{ name: "cost_sum", on: "collaboration", agg: "sum", property: "cost", title: "合作费用" }] as never,
  });
  const m = { name: "cpe", type: "simple", measure: "cost_sum", dimensions: ["influencer.platform"] } as never;
  assert.deepEqual(entityDimensions(def, core, m), [{ name: "influencer", title: "达人" }]);
  assert.deepEqual(entityDimensions(def, core, { ...(m as object), dimensions: ["influencer"] } as never), [], "已经有了不再加");
  // 度量在「一」的那边（达人）：没有多对一指向别的实体，不加
  const d2 = with_(def, { measures: [{ name: "fans", on: "influencer", agg: "count", title: "达人数" }] as never });
  assert.deepEqual(entityDimensions(d2, core, { name: "n", type: "simple", measure: "fans", dimensions: [] } as never), []);
});

test("save_ontology：指标自动带上按「达人」拆，确认卡条目上写明；取消（noAutoDimensions）就不加", async () => {
  const d0 = ontologyData(await getOntology(owner, "core"));
  await saveDraft(owner, "core", { definition: { ...kolDef(), build: d0.draft.build } as never, expectedDraftHash: d0.draftHash });
  const args = {
    changes: [
      { op: "add", kind: "measure", name: "cost_sum", value: { name: "cost_sum", on: "collaboration", agg: "sum", property: "cost", title: "合作费用" } },
      { op: "add", kind: "metric", name: "cost_total", value: { name: "cost_total", title: "合作费用", description: "合作费用加起来", type: "simple", measure: "cost_sum", dimensions: ["influencer.platform"], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" } },
    ],
  };
  const p = await planChangeSet(owner, args);
  assert.equal(p.ok, true, (p as { refusal?: string }).refusal);
  if (!p.ok) return;
  const metric = p.target.after.metrics.find((x) => "name" in x && x.name === "cost_total") as { dimensions: string[] };
  assert.deepEqual(metric.dimensions, ["influencer.platform", "influencer"]);
  const item = p.data.groups.flatMap((g) => g.items).find((i) => i.kind === "metric")!;
  assert.deepEqual(item.autoDimensions, [{ name: "influencer", title: "达人" }]);
  const off = await planChangeSet(owner, { ...args, noAutoDimensions: [1] });
  assert.equal(off.ok, true);
  if (!off.ok) return;
  assert.deepEqual((off.target.after.metrics.find((x) => "name" in x && x.name === "cost_total") as { dimensions: string[] }).dimensions, ["influencer.platform"]);
  const offItem = off.data.groups.flatMap((g) => g.items).find((i) => i.kind === "metric")!;
  assert.deepEqual(offItem.autoDimensions, [{ name: "influencer", title: "达人", off: true }], "取消后卡上仍能看到并恢复");
  // 保存后写进草稿的也带上
  await saveChangeSet(owner, args, { by: owner.userId, via: "assistant" });
  const saved = ontologyData(await getOntology(owner, "core")).draft.metrics.find((x) => "name" in x && x.name === "cost_total") as { dimensions: string[] };
  assert.deepEqual(saved.dimensions, ["influencer.platform", "influencer"]);
});

test("形状：分群（P1 N1）也在写入前查——缺条件、期间写错，各自写清改法；发布检查同样给人看的话", () => {
  const before = kolDef();
  const after = with_(before, {
    segments: [
      { name: "hot", title: "高潜合作", on: "collaboration" } as never,
      { name: "warm", title: "近期合作", on: "collaboration", where: "cost > 0", window: "7d" } as never,
    ],
  });
  const p = shapeProblems(before, after);
  const text = p.map((x) => `${x.what}：${x.problem}。${x.fix}`).join("\n");
  assert.match(text, /分群「hot」：缺 where.*metric\('platform_roas'\)/);
  assert.match(text, /分群「warm」：的 window 写法不对.*last_7_days/);
  assert.deepEqual(shapeProblems(after, after), [], "没动的不查");
  const issues = shapeIssues(after);
  assert.ok(issues.some((i) => i.path === "segments.hot.where" && /还没写条件/.test(i.message)));
});
