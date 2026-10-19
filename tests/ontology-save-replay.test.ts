// 稳定性 S2（docs/product-review/stability-baseline-0932ccb2：deepseek save_ontology 79 次调用被退回 58 次）：
// 按基线搭建会话的工具序列与退回原因重建的典型错误批次回放——能确定的一次补全通过；补不了的一次列全（格式、名字、业务说明、结构），
// 每条带是第几条、什么问题、现在是什么、怎么改；改法只列和这一条相关的关系。另有「不该变」：影响数字的字段仍退回、引号里的字不动。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Value } from "typebox/value";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";
import { completeChange, newStructureProblems, normalizeLogic, shapeProblems, tidyChangeArg, withoutDuplicates as wd } from "../shared/ontology/structure-check.ts";
import { lintExpr } from "../shared/ontology/expr.ts";
import type { ChangeOp, OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-save-replay");
after(teardownTestDb);
const { saveDraft, getOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { planChangeSet, saveChangeSet } = await import("../server/ontology/change-set.ts");
const { changeSetParams, prepareChangeSetArgs } = await import("../server/ontology/change-tools.ts");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_replay", userId: "u_replay_owner", name: "R" });
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });

/** 基线 O1 / D2 里 deepseek 第一次提交的典型写法（达人投放）：每一处都是当时被退回的原因 */
const kolBatch = () => [
  // 类型缺 kind / origin / storage；属性类型写成 string / int；选项写成字符串
  { op: "add", kind: "type", name: "kol", value: { title: "达人", description: "合作的小红书达人", primaryKey: ["nickname"], titleProperty: "nickname", properties: [
    { name: "nickname", title: "昵称", type: "string", description: "达人昵称" },
    { name: "tier", title: "层级", type: "single_select", options: ["头部", "腰部", "尾部"], description: "按粉丝量分的层级" },
    { name: "fans", title: "粉丝数", type: "int", description: "粉丝数" },
  ] } },
  { op: "add", kind: "type", name: "kol_post", value: { title: "达人笔记", description: "达人发的一篇合作笔记", primaryKey: ["post_id"], titleProperty: "post_id", timeProperty: "publish_date", properties: [
    { name: "post_id", title: "笔记编号", type: "text", description: "笔记编号" },
    { name: "nickname", title: "达人", type: "text", description: "发笔记的达人昵称" },
    { name: "publish_date", title: "发布日期", type: "date", description: "发布日期" },
    { name: "cost", title: "费用", type: "currency", currency: "CNY", description: "这篇笔记的合作费用" },
    { name: "engagements", title: "互动", type: "number", description: "点赞收藏评论合计" },
  ] } },
  // 关系的字段平铺在变更外层（基线：changes.2.basis: schema is false）
  { op: "add", kind: "link", name: "post_kol", from: "kol_post", to: "kol", title: "发笔记的达人", inverseTitle: "达人的笔记", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["nickname"], to: ["nickname"] }, description: "按昵称对上达人" },
  // 度量：where 写筛选、表达式用 and；summary 当说明
  { op: "add", kind: "measure", name: "post_cost", value: { on: "kol_post", agg: "sum", property: "cost", title: "合作费用", where: "cost > 0 and engagements >= 0" } },
  { op: "add", kind: "measure", name: "post_eng", value: { on: "kol_post", agg: "sum", property: "engagements", title: "互动合计", summary: "所有笔记的互动加起来" } },
  // 指标：缺 type / format / grains / timezone / perspective，带了 unit、kind，分子写成「类型.度量」
  { op: "add", kind: "metric", name: "cpe", value: { title: "单次互动成本", description: "合作费用 ÷ 互动数，越低越划算", numerator: "kol_post.post_cost", denominator: "post_eng", dimensions: ["kol"], unit: "元", kind: "ratio_metric" } },
  // AI 指令缺 name
  { op: "add", kind: "guidance", name: "kol_tip", value: { text: "问达人性价比时先看单次互动成本" } },
  // 验证规则表达式用 and
  { op: "add", kind: "constraint", name: "cost_nonneg", value: { title: "费用和互动不能是负数", on: "kol_post", check: "cost >= 0 and engagements >= 0", severity: "warn", message: "费用和互动不能是负数", description: "录入时提醒负数" } },
];

test("回放（基线 O1 / D2 的典型错误批次）：能确定的全部补上，一次通过；写进草稿的就是标准写法", async () => {
  const plan = await planChangeSet(owner, { changes: kolBatch() });
  assert.equal(plan.ok, true, (plan as { refusal?: string }).refusal);
  const filled = (plan as { filled: string[] }).filled.join("\n");
  for (const re of [/挪进了 value/, /类型「kol」的 kind/, /类型「kol_post」的 kind（有时间属性/, /选项写成了文字/, /「string」按「text」/, /「int」按「number」/, /「where」按 filter/, /cost > 0 && engagements >= 0/, /type（ratio）/, /「unit」「kind」已去掉/, /只写度量名「post_cost」/, /显示格式/])
    assert.match(filled, re);
  await saveChangeSet(owner, { changes: kolBatch() }, { by: owner.userId, via: "assistant" });
  const d = ontologyData(await getOntology(owner, "core")).draft;
  const kol = d.types.find((t) => t.name === "kol")!;
  assert.deepEqual([kol.kind, kol.origin, kol.storage], ["entity", "native", "live"]);
  assert.deepEqual(kol.properties.find((p) => p.name === "tier")!.options, [{ value: "头部", label: "头部" }, { value: "腰部", label: "腰部" }, { value: "尾部", label: "尾部" }]);
  assert.equal(d.types.find((t) => t.name === "kol_post")!.kind, "event");
  const link = d.links.find((l) => l.name === "post_kol")!;
  assert.deepEqual([link.from, link.to, link.basis, link.cardinality], ["kol_post", "kol", "foreign_key", "many_to_one"]);
  const m = d.metrics.find((x) => "name" in x && x.name === "cpe") as Record<string, unknown>;
  assert.deepEqual([m.type, m.numerator, m.format, m.timezone], ["ratio", "post_cost", "currency", "UTC"]);
  assert.ok(!("unit" in m) && !("kind" in m));
  assert.equal(d.measures.find((x) => x.name === "post_cost")!.filter, "cost > 0 && engagements >= 0");
  assert.equal(d.guidance.find((g) => g.name === "kol_tip")!.text, "问达人性价比时先看单次互动成本");
  assert.equal(d.constraints.find((c) => c.name === "cost_nonneg")!.check, "cost >= 0 && engagements >= 0");
});

test("回放：补不了的问题一次列全——格式、缺业务说明、影响数字的字段、缺 on、表达式里的关系，每条写是第几条、现在是什么", async () => {
  const plan = await planChangeSet(owner, {
    changes: [
      { op: "frobnicate", kind: "metric", name: "x" },
      { op: "add", kind: "metric", name: "budget_per_k", value: { title: "千元预算", numerator: "budget_sum", denominator: "budget_sum", dimensions: [], scale: 1000 } },
      { op: "add", kind: "measure", name: "orphan", value: { agg: "sum", property: "budget", title: "孤儿度量" } },
      { op: "add", kind: "segment", name: "big_one", value: { title: "大活动", on: "initiative", where: "exists(link.budget_link)", description: "有关系的活动" } },
    ],
  });
  assert.equal(plan.ok, false);
  const r = (plan as { refusal: string }).refusal;
  assert.match(r, /全部问题，一次改完/);
  assert.match(r, /第 1 条（changes\[0\]\.op）：要求 "add" \/ "update" \/ "remove"，现在是 "frobnicate"/);
  assert.match(r, /第 2 条（changes\[1\]）指标「budget_per_k」：不支持「scale」[\s\S]*?multiplier: 1000/);
  assert.match(r, /第 3 条（changes\[2\]）度量「orphan」：缺 on/);
  assert.equal(r.match(/度量「orphan」/g)?.length, 1, "同一处缺字段不重复报（形状和结构校验各报一次）");
  assert.match(r, /第 4 条（changes\[3\]）分群「big_one」[\s\S]*?「initiative」（营销活动）还没有连着的关系/);
  assert.match(r, /no business description yet[\s\S]*changes\[1\]\.value\.description — metric "budget_per_k" \(千元预算\)/, "缺说明和结构问题在同一次退回里");
});

test("改法只列这一条作用的类型连着的关系；点名的关系存在但连的是别的类型时说清连的是谁", () => {
  const def = {
    ...baseDef(),
    types: [...baseDef().types, ...["a", "b", "c"].map((n) => ({ name: n, title: n.toUpperCase(), description: n, kind: "entity", origin: "native", storage: "live", primaryKey: ["id"], titleProperty: "id", properties: [{ name: "id", title: "编号", type: "text", description: "编号" }] }))],
    links: [
      { name: "a_b", from: "a", to: "b", title: "a 的 b", inverseTitle: "b 的 a", cardinality: "many_to_one", basis: "manual", description: "x" },
      { name: "b_c", from: "b", to: "c", title: "b 的 c", inverseTitle: "c 的 b", cardinality: "many_to_one", basis: "manual", description: "x" },
    ],
  } as unknown as OntologyDef;
  const after = { ...def, constraints: [{ name: "need_b", on: "c", check: "exists(link.a_b)", severity: "warn", message: "m", description: "d" }] } as unknown as OntologyDef;
  const p = newStructureProblems(def, after, { layer: "core", slug: "core", checkExpr: lintExpr as never });
  const fix = p.map((x) => x.fix).join("\n");
  assert.match(fix, /「a_b」连的是 a → b，不连「c」/);
  assert.match(fix, /「c」（C）连着的关系只有：b_c（b → c）/);
  assert.doesNotMatch(fix, /a_b（a → b）/, "不列和这一条无关的关系");
});

test("参数校验这一层不再退回平铺字段与别名：整理后通过 save_ontology 的参数 schema", () => {
  const raw = { changes: [{ op: "create", kind: "relation", name: "post_kol", from: "kol_post", to: "kol", basis: "manual" }, JSON.stringify({ op: "add", kind: "metric", name: "m", type: "simple", value: { measure: "x" } })] };
  const prepared = prepareChangeSetArgs(raw) as { changes: Record<string, unknown>[] };
  assert.ok(Value.Check(changeSetParams, prepared), JSON.stringify([...Value.Errors(changeSetParams, prepared)].slice(0, 3)));
  assert.deepEqual(prepared.changes[0], { op: "add", kind: "link", name: "post_kol", value: { from: "kol_post", to: "kol", basis: "manual" } });
  assert.deepEqual(prepared.changes[1], { op: "add", kind: "metric", name: "m", value: { measure: "x", type: "simple" } });
  // 不该变：属性的 type 是所属类型，留在外层
  const prop = tidyChangeArg({ op: "add", kind: "property", type: "kol", name: "city", value: { name: "city", title: "城市", type: "text" } }, 0).value;
  assert.deepEqual(prop, { op: "add", kind: "property", type: "kol", name: "city", value: { name: "city", title: "城市", type: "text" } });
  // 不该变：删除只要 op / kind / name，多余的去掉
  assert.deepEqual(tidyChangeArg({ op: "remove", kind: "link", name: "x", from: "a" }, 0).value, { op: "remove", kind: "link", name: "x" });
});

test("不该变：表达式里引号中的 and / or 不动；已经是 && 的不动；not in 不乱改", () => {
  assert.equal(normalizeLogic("name == 'black and white' or tier == \"A or B\""), "name == 'black and white' || tier == \"A or B\"");
  assert.equal(normalizeLogic("cost >= 0 && x != 1 || !(y in ['a'])"), "cost >= 0 && x != 1 || !(y in ['a'])");
  assert.equal(normalizeLogic("status = 'paid' AND cost <> 0"), "status == 'paid' && cost != 0");
  assert.equal(normalizeLogic("not (a == 1)"), "!(a == 1)");
  assert.equal(normalizeLogic("a & b | c"), "a && b || c");
});

test("不该变：影响数字的字段（乘数、指标上的 filter、期间）不悄悄丢掉，仍退回；update 没写的必填字段按原样补、写了的照改", () => {
  const ctx = { draft: baseDef(), timezone: "Asia/Shanghai", currency: "CNY" };
  const keep = completeChange({ id: "", op: "add", kind: "metric", name: "m", value: { name: "m", title: "M", description: "d", type: "simple", measure: "budget_sum", dimensions: [], filter: "x > 0", scale: 1000, period: "last_7_days" } } as ChangeOp, ctx).change.value as Record<string, unknown>;
  assert.deepEqual([keep.filter, keep.scale, keep.period], ["x > 0", 1000, "last_7_days"], "留给形状检查退回");
  const upd = completeChange({ id: "", op: "update", kind: "metric", name: "budget_total", value: { title: "预算总额" } } as ChangeOp, ctx).change.value as Record<string, unknown>;
  assert.equal(upd.title, "预算总额");
  assert.deepEqual([upd.type, upd.measure, upd.format, upd.currency, upd.description], ["simple", "budget_sum", "currency", "CNY", "所有营销活动的预算加起来"], "必填的（含按类型必填的度量、金额的币种）按原样补");
  const upd2 = completeChange({ id: "", op: "update", kind: "metric", name: "budget_total", value: { title: "预算总额", synonyms: ["预算"] } } as ChangeOp, { ...ctx, draft: { ...baseDef(), metrics: [{ ...(baseDef().metrics[0] as object), counterpart: "x" }] } as never }).change.value as Record<string, unknown>;
  assert.equal(upd2.counterpart, undefined, "可选字段照旧整条替换（没写 = 去掉），不悄悄补回");
  // 已经写对的不动、不出补全说明
  const ok = completeChange({ id: "", op: "add", kind: "guidance", name: "g", value: { name: "g", text: "t" } } as ChangeOp, ctx);
  assert.deepEqual(ok.filled, []);
});

// ── 修后复测发现（sonnet O1 / O2 的退回）──

test("复测 sonnet O1：场景里的指标引用公共本体的度量能保存（以前 lintDef 不知道公共本体，报「找不到度量」，列出的现有度量里却有它）", async () => {
  const { createScenario } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  // 另一个工作空间：公共本体只有 baseDef，发布后建场景（场景按已发布的公共本体解析）
  const { ctx: o2 } = await seedWorkspace({ workspaceId: "ws_replay_sc", userId: "u_replay_sc", name: "R2" });
  const c0 = await getOntology(o2, "core");
  await saveDraft(o2, "core", { definition: baseDef(), expectedDraftHash: c0.data.draftHash });
  await publish(o2, "core", { expectedDraftHash: ontologyData(await getOntology(o2, "core")).draftHash });
  const sc = await createScenario(o2, { name: "预算复盘", slug: "budget_rv", description: "复盘", uses: ["initiative"] });
  const owner2 = o2;
  const p = await planChangeSet(owner2, { target: sc.id, changes: [{ op: "add", kind: "metric", name: "budget_avg", value: { title: "平均预算", description: "预算合计 ÷ 预算合计（测试）", type: "ratio", numerator: "budget_sum", denominator: "budget_sum", dimensions: [], grains: ["day"] } }] });
  assert.equal(p.ok, true, (p as { refusal?: string }).refusal);
  // 不该变：真的不存在的度量照样退回
  const bad = await planChangeSet(owner2, { target: sc.id, changes: [{ op: "add", kind: "metric", name: "nope", value: { title: "不存在", description: "d", type: "simple", measure: "no_such_measure", dimensions: [], grains: ["day"] } }] });
  assert.equal(bad.ok, false);
  assert.match((bad as { refusal: string }).refusal, /找不到度量「no_such_measure」/);
});

test("复测 sonnet O1#3 / O2#3：类型没写显示名用主键里的文字属性；AI 指令的正文写在 description 里按 text；场景引用不存在的类型时列出公共本体能引用的类型", () => {
  const ctx = { draft: baseDef() };
  const t = completeChange({ id: "", op: "add", kind: "type", name: "creator_sales", value: { title: "达人成交", description: "d", primaryKey: ["display_name", "campaign"], properties: [{ name: "display_name", title: "达人昵称", type: "text" }, { name: "campaign", title: "活动", type: "text" }, { name: "orders", title: "单数", type: "number" }] } } as ChangeOp, ctx);
  assert.equal((t.change.value as Record<string, unknown>).titleProperty, "display_name");
  const kept = completeChange({ id: "", op: "add", kind: "type", name: "x", value: { title: "X", primaryKey: ["id"], titleProperty: "name", properties: [{ name: "id", title: "编号", type: "text" }] } } as ChangeOp, ctx);
  assert.equal((kept.change.value as Record<string, unknown>).titleProperty, "name", "不该变：写了的不动");
  const g = completeChange({ id: "", op: "add", kind: "guidance", name: "repurchase_rate_guide", value: { title: "复购率怎么算", description: "被问到复购率时：分子是复购会员", triggers: ["复购率"] } } as ChangeOp, ctx);
  assert.equal((g.change.value as Record<string, unknown>).text, "被问到复购率时：分子是复购会员");
  const core = { ...baseDef(), types: [...baseDef().types, { name: "member", title: "会员", kind: "entity", origin: "native", storage: "live", primaryKey: ["id"], titleProperty: "id", properties: [{ name: "id", title: "编号", type: "text" }] }] } as unknown as OntologyDef;
  const before = { types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [], uses: [] } as unknown as OntologyDef;
  const after = { ...before, uses: ["points.member"] } as unknown as OntologyDef;
  const fix = newStructureProblems(before, after, { layer: "scenario", slug: "member_rp", core, checkExpr: lintExpr as never }).map((x) => x.fix).join("\n");
  assert.match(fix, /「points.member」是别的场景里的类型，这个场景引用不了[\s\S]*在这个场景里建自己的类型[\s\S]*不要为了共用把它搬进公共本体/);
  assert.match(fix, /公共本体里能引用的：initiative（营销活动）、member（会员）/);
});

// ── 修后复测发现（deepseek O1 的退回）──

test("复测 deepseek O1：指标里直接写度量定义——提出来成同一批的度量（参数整理这一步），一次通过；同名同内容只提一次；已经是名字的不动", async () => {
  const raw = {
    changes: [
      { op: "add", kind: "metric", name: "cost_per_budget", value: { title: "预算消耗比", description: "预算合计 ÷ 预算合计（测试）", type: "ratio", numerator: { on: "initiative", agg: "sum", property: "budget" }, denominator: { name: "budget_cnt", on: "initiative", agg: "count", title: "活动数" }, dimensions: [], grains: ["day"] } },
      { op: "add", kind: "metric", name: "budget_per_initiative", value: { title: "每个活动的预算", description: "预算合计 ÷ 活动数", type: "ratio", numerator: "budget_sum", denominator: { name: "budget_cnt", on: "initiative", agg: "count", title: "活动数" }, dimensions: [], grains: ["day"] } },
    ],
  };
  const prepared = prepareChangeSetArgs(raw) as { changes: Record<string, any>[] };
  assert.deepEqual(prepared.changes.map((c) => `${c.kind}:${c.name}`), ["measure:cost_per_budget_num", "measure:budget_cnt", "metric:cost_per_budget", "metric:budget_per_initiative"]);
  assert.equal(prepared.changes[2].value.numerator, "cost_per_budget_num");
  assert.equal(prepared.changes[3].value.denominator, "budget_cnt");
  assert.deepEqual(prepareChangeSetArgs(prepared), prepared, "再整理一次不变（确认卡改过的参数再过一遍也一样）");
  const p = await planChangeSet(owner, prepared as never);
  assert.equal(p.ok, true, (p as { refusal?: string }).refusal);
});

test("复测 deepseek O1：场景里度量筛选用公共本体里连着引用类型的关系（exists(link.x)）能保存；不连这个类型的照旧退回", async () => {
  const { createScenario } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ctx: o3 } = await seedWorkspace({ workspaceId: "ws_replay_link", userId: "u_replay_link", name: "R3" });
  const def = {
    ...baseDef(),
    types: [...baseDef().types, ...["kol", "post", "other"].map((n) => ({ name: n, title: n.toUpperCase(), description: n, kind: "entity", origin: "native", storage: "live", primaryKey: ["id"], titleProperty: "id", properties: [{ name: "id", title: "编号", type: "text", description: "编号" }, { name: "kol_id", title: "达人", type: "text", description: "达人" }, { name: "cost", title: "费用", type: "number", description: "费用" }] }))],
    links: [
      { name: "post_kol", from: "post", to: "kol", title: "达人", inverseTitle: "笔记", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["kol_id"], to: ["id"] }, description: "按达人编号对上" },
      { name: "other_kol", from: "other", to: "kol", title: "达人", inverseTitle: "其他", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["kol_id"], to: ["id"] }, description: "按达人编号对上" },
    ],
  };
  const c0 = await getOntology(o3, "core");
  await saveDraft(o3, "core", { definition: def as never, expectedDraftHash: c0.data.draftHash });
  await publish(o3, "core", { expectedDraftHash: ontologyData(await getOntology(o3, "core")).draftHash });
  const sc = await createScenario(o3, { name: "达人复盘", slug: "kol_rv", description: "复盘", uses: ["kol", "post"] });
  const ok = await planChangeSet(o3, { target: sc.id, changes: [{ op: "add", kind: "measure", name: "post_cost_matched", value: { on: "post", agg: "sum", property: "cost", title: "对上达人的费用", filter: "exists(link.post_kol)" } }] });
  assert.equal(ok.ok, true, (ok as { refusal?: string }).refusal);
  const bad = await planChangeSet(o3, { target: sc.id, changes: [{ op: "add", kind: "measure", name: "post_cost_other", value: { on: "post", agg: "sum", property: "cost", title: "x", filter: "exists(link.other_kol)" } }] });
  assert.equal(bad.ok, false, "不该变：关系不连这个类型照旧退回");
  assert.match((bad as { refusal: string }).refusal, /「other_kol」连的是 other → kol，不连「post」/);
});

test("复测 deepseek O2：类型缺显示名时形状检查的「缺 titleProperty」和结构校验的「没有标题属性」只报一条", () => {
  const before = { types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] } as unknown as OntologyDef;
  const after = { ...before, types: [{ name: "points_record", title: "积分流水", description: "d", kind: "entity", origin: "native", storage: "live", primaryKey: [], properties: [{ name: "id", title: "编号", type: "text", description: "x" }] }] } as unknown as OntologyDef;
  const { shapeProblems: sp, withoutDuplicates } = { shapeProblems, withoutDuplicates: wd };
  const all = withoutDuplicates(sp(before, after), newStructureProblems(before, after, { layer: "core", slug: "core", checkExpr: lintExpr as never }));
  const title = all.filter((p) => /titleProperty|标题属性/.test(`${p.problem}${p.what}`));
  assert.equal(title.length, 1, JSON.stringify(all.map((p) => `${p.what}：${p.problem}`)));
});

test("复测 deepseek O1：场景里给引用的公共类型加新列——只加在这个场景里（场景扩展），不当成改公共本体扣下；度量能用这一列", async () => {
  const { createScenario } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ctx: o4 } = await seedWorkspace({ workspaceId: "ws_replay_ext", userId: "u_replay_ext", name: "R4" });
  const c0 = await getOntology(o4, "core");
  await saveDraft(o4, "core", { definition: baseDef(), expectedDraftHash: c0.data.draftHash });
  await publish(o4, "core", { expectedDraftHash: ontologyData(await getOntology(o4, "core")).draftHash });
  const sc = await createScenario(o4, { name: "活动复盘", slug: "ini_rv", description: "复盘", uses: ["initiative"] });
  const p = await planChangeSet(o4, {
    target: sc.id,
    changes: [
      { op: "add", kind: "property", type: "initiative", name: "order_amount", value: { name: "order_amount", title: "成交金额", type: "currency", currency: "CNY", description: "这次活动带来的成交金额" } },
      { op: "add", kind: "measure", name: "ini_orders", value: { on: "initiative", agg: "sum", property: "order_amount", title: "成交金额合计" } },
    ],
  });
  assert.equal(p.ok, true, (p as { refusal?: string }).refusal);
  if (!p.ok) return;
  assert.equal(p.heldCore, undefined, "没有扣下的公共本体条目");
  assert.ok(p.filled.some((f) => /只加在这个场景里/.test(f)));
  assert.deepEqual(p.data.groups.flatMap((g) => g.items.map((i) => i.kind)).sort(), ["extension", "measure"]);
  await saveChangeSet(o4, { target: sc.id, changes: [{ op: "add", kind: "property", type: "initiative", name: "order_amount", value: { name: "order_amount", title: "成交金额", type: "currency", currency: "CNY", description: "这次活动带来的成交金额" } }] }, { by: o4.userId, via: "assistant" });
  assert.ok(ontologyData(await getOntology(o4, sc.id)).draft.extends?.initiative?.properties.some((x) => x.name === "order_amount"), "写进场景扩展");
  assert.ok(!ontologyData(await getOntology(o4, "core")).draft.types[0].properties.some((x) => x.name === "order_amount"), "公共本体不变");
  // 不该变：改公共类型已有的属性仍是改公共本体，照旧扣下
  const upd = await planChangeSet(o4, { target: sc.id, changes: [{ op: "update", kind: "property", type: "initiative", name: "budget", value: { name: "budget", title: "预算（元）", type: "currency", currency: "CNY", description: "改个名" } }] });
  assert.equal(upd.ok, false);
  assert.match((upd as { refusal: string }).refusal, /改的是公共本体/);
});

test("复测 deepseek O2：场景里提交来自集成的新类型——没随场景保存，说明只能放公共本体、单独提交、发布后场景用 uses 引用（不说「不要顺手改公共本体」）", async () => {
  const { heldCoreNote } = await import("../server/ontology/change-set.ts");
  const integ = heldCoreNote({ coreId: "c", coreName: "公共本体", titles: ["member_order"], changes: [{ op: "add", kind: "type", name: "member_order", value: { origin: "source", title: "会员订单" } } as never] });
  assert.match(integ, /来自集成的类型[\s\S]*只能放在公共本体[\s\S]*不传 target[\s\S]*publish_ontology[\s\S]*"kind": "uses"/);
  assert.doesNotMatch(integ, /不要因为搭场景顺手改公共本体/);
  const edit = heldCoreNote({ coreId: "c", coreName: "公共本体", titles: ["ROAS（平台口径）"], changes: [{ op: "update", kind: "metric", name: "platform_roas", value: {} } as never] });
  assert.match(edit, /不要因为搭场景顺手改公共本体/, "不该变：改公共本体已有的定义照旧");
});

test("复测 deepseek D2：另立口径的指标——原因写在变更外层 / 写成 variantReason 时搬进定义，口径名没写时用标题括号里的；还缺时改法写清写在 value 里", () => {
  const ctx = { draft: baseDef() };
  const base = { title: "客单价（店铺订单口径）", description: "d", type: "simple", measure: "budget_sum", dimensions: [], grains: ["day"], variantOf: "budget_total" };
  const a = completeChange({ id: "", op: "add", kind: "metric", name: "aov2", reason: "按店铺订单算", value: { ...base } } as ChangeOp, ctx).change.value as Record<string, unknown>;
  assert.deepEqual([a.reason, a.variantLabel], ["按店铺订单算", "店铺订单口径"]);
  const b = completeChange({ id: "", op: "add", kind: "metric", name: "aov3", value: { ...base, variantReason: "店铺订单更准" } } as ChangeOp, ctx).change.value as Record<string, unknown>;
  assert.equal(b.reason, "店铺订单更准");
  assert.ok(!("variantReason" in b));
  // 不该变：写了的不动；不是另立口径的指标不补 reason
  const c = completeChange({ id: "", op: "add", kind: "metric", name: "aov4", reason: "外层", value: { ...base, reason: "里面", variantLabel: "我的口径" } } as ChangeOp, ctx).change.value as Record<string, unknown>;
  assert.deepEqual([c.reason, c.variantLabel], ["里面", "我的口径"]);
  const d = completeChange({ id: "", op: "add", kind: "metric", name: "plain", reason: "外层", value: { title: "预算（测试）", description: "d", type: "simple", measure: "budget_sum", dimensions: [], grains: ["day"] } } as ChangeOp, ctx).change.value as Record<string, unknown>;
  assert.equal(d.reason, undefined);
  const after = { ...baseDef(), metrics: [...baseDef().metrics, { name: "aov5", title: "客单价", description: "d", type: "simple", measure: "budget_sum", dimensions: [], grains: ["day"], timezone: "UTC", perspective: "ours", format: "number", variantOf: "budget_total" }] } as unknown as OntologyDef;
  const fix = newStructureProblems(baseDef(), after, { layer: "core", slug: "core", checkExpr: lintExpr as never }).map((x) => x.fix).join("\n");
  assert.match(fix, /value 里写 variantLabel[\s\S]*变更外层的 reason 不算/);
});

test("复测 deepseek O1：一条扩展里写一组属性——参数整理时拆成每个属性一条；没拆就提交时退回说明写法，不再报服务端异常；group 写成中文时去掉不退回", async () => {
  const { createScenario } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ctx: o5 } = await seedWorkspace({ workspaceId: "ws_replay_ext2", userId: "u_replay_ext2", name: "R5" });
  const c0 = await getOntology(o5, "core");
  await saveDraft(o5, "core", { definition: baseDef(), expectedDraftHash: c0.data.draftHash });
  await publish(o5, "core", { expectedDraftHash: ontologyData(await getOntology(o5, "core")).draftHash });
  const sc = await createScenario(o5, { name: "活动复盘", slug: "ini_rv2", description: "复盘", uses: ["initiative"] });
  const batch = { op: "add", kind: "extension", type: "initiative", name: "小红书复盘的成交与标题", group: "结构", value: { description: "补的字段", properties: [{ name: "revenue", title: "成交金额", type: "currency", currency: "CNY", description: "带来的成交" }, { name: "note_title", title: "笔记标题", type: "text", description: "标题" }] } };
  const raw = await planChangeSet(o5, { target: sc.id, changes: [batch] });
  assert.equal(raw.ok, false);
  assert.match((raw as { refusal: string }).refusal, /扩展一条变更只写一个属性/);
  const prepared = prepareChangeSetArgs({ target: sc.id, changes: [batch] }) as { changes: Record<string, any>[] };
  assert.deepEqual(prepared.changes.map((c) => `${c.kind}:${c.name}`), ["extension:revenue", "extension:note_title"]);
  assert.equal(prepared.changes[0].group, undefined, "group 写错时去掉");
  const ok = await planChangeSet(o5, prepared as never);
  assert.equal(ok.ok, true, (ok as { refusal?: string }).refusal);
});

test("复测 deepseek O1：表达式里 link. 后面写成对方类型名时换成两者之间唯一那条关系；没写 op 有 value 按新增；不该变：关系名照旧、两条关系时不猜", () => {
  const def = { ...baseDef(), types: [...baseDef().types, { name: "kol", title: "达人" }, { name: "post", title: "笔记" }], links: [{ name: "post_kol", from: "post", to: "kol" }] } as unknown as OntologyDef;
  const ctx = { draft: def };
  const m = (filter: string, d = ctx) => (completeChange({ id: "", op: "add", kind: "measure", name: "x", value: { on: "post", agg: "count", title: "x", filter } } as ChangeOp, d).change.value as Record<string, unknown>).filter;
  assert.equal(m("exists(link.kol) && name != 'link.kol'"), "exists(link.post_kol) && name != 'link.kol'");
  assert.equal(m("exists(link.post_kol)"), "exists(link.post_kol)");
  const two = { draft: { ...def, links: [...def.links, { name: "post_kol_2", from: "post", to: "kol" }] } as unknown as OntologyDef };
  assert.equal(m("exists(link.kol)", two), "exists(link.kol)", "两条关系时不猜");
  assert.equal((tidyChangeArg({ kind: "metric", name: "m", value: { measure: "x" } }, 0).value as Record<string, unknown>).op, "add");
  assert.equal((tidyChangeArg({ kind: "metric", name: "m" }, 0).value as Record<string, unknown>).op, undefined, "没有 value 时不猜");
});

test("复测 deepseek D1：AI 指令的名字写成归属写法（metric/watch_roas）——名字取后半段加 _note（不猜挂在哪个指标上）；不该变：正常名字不动", () => {
  const t = tidyChangeArg({ op: "add", kind: "guidance", name: "metric/watch_roas", value: { name: "metric/watch_roas", text: "盯 ROAS 时先看花费" } }, 0).value as Record<string, any>;
  assert.equal(t.name, "watch_roas_note");
  assert.deepEqual([t.value.name, t.value.metric, t.value.text], ["watch_roas_note", undefined, "盯 ROAS 时先看花费"]);
  const ok = tidyChangeArg({ op: "add", kind: "guidance", name: "roas_tip", value: { text: "x" } }, 0).value as Record<string, any>;
  assert.equal(ok.name, "roas_tip");
  const desc = tidyChangeArg({ op: "add", kind: "description", name: "metric/platform_roas", value: "说明" }, 0).value as Record<string, any>;
  assert.equal(desc.name, "metric/platform_roas", "说明 / 同义词的归属写法照旧");
});

test("复测 deepseek D2：中文写成度量 / 指标 / AI 指令的名字——换成英文名、同一批里的引用一起改、中文留作标题，一次通过；新名字避开公共本体已有的名字；不该变：合法名字、类型和属性不改", async () => {
  const { autoNames } = await import("../server/ontology/build/auto-names.ts");
  const r = autoNames([
    { op: "add", kind: "measure", name: "订单笔数", value: { on: "order", agg: "count" } },
    { op: "add", kind: "metric", name: "客单价", value: { type: "ratio", numerator: "budget_sum", denominator: "订单笔数" } },
    { op: "add", kind: "metric", name: "double_aov", value: { type: "derived", expr: "metric('客单价') * 2" } },
    { op: "add", kind: "type", name: "会员", value: {} },
  ], ["avg_order_value"]);
  const [m, k, d, t] = r.changes as Record<string, any>[];
  assert.match(m.name, /^[a-z][a-z0-9_]*$/);
  assert.equal(m.value.title, "订单笔数");
  assert.notEqual(k.name, "avg_order_value", "避开已有的名字");
  assert.match(k.name, /^avg_order_value_\d$/);
  assert.equal(k.value.denominator, m.name);
  assert.equal(d.value.expr, `metric('${k.name}') * 2`);
  assert.equal(d.name, "double_aov");
  assert.equal(t.name, "会员", "类型不改（名字连着数据）");
  const p = await planChangeSet(owner, { changes: [{ op: "add", kind: "measure", name: "预算条数", value: { on: "initiative", agg: "count" } }, { op: "add", kind: "metric", name: "预算条数合计", value: { description: "活动条数", type: "simple", measure: "预算条数", dimensions: [], grains: ["day"] } }] });
  assert.equal(p.ok, true, (p as { refusal?: string }).refusal);
  if (p.ok) assert.ok(p.filled.some((f) => /中文写成了名字/.test(f)));
});
