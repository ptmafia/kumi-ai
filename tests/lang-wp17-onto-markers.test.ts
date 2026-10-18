// WP17 本体结构标记与多语言叫法（语言无关设计 3.1「本体」行；审计 #41 #58 #60 #61 #99 #101 #114 #124 #138 #147 #150）：
// - 结构标记：约束 excludeFromStats、背景类型 role、场景 kind、guidance from/to、指标 restatementDays——按结构判断，不看名字和说明用什么语言写；
// - 多语言叫法：发布后由模型生成、按版本存（onto_versions.labels），原文没变的沿用上一版；认用户的话的快路按「原名 + 各语言叫法」认。
// 这里走真实的发布与运行时（sqlite / pg），翻译换成假的（不调模型）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("lang-wp17-onto-markers");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
after(teardownTestDb);
const { saveDraft, getOntology, createScenario } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { clearRuntimeCache } = await import("../server/ontology/runtime-cache.ts");
const labelsMod = await import("../server/ontology/name-labels.ts");
const { labelSources, labelIn, cleanLabels, nameIn } = await import("../shared/ontology/name-labels.ts");
const { glossaryFor, displayName } = await import("../shared/ontology/term-dictionary.ts");
const { catalogEntries } = await import("../server/ontology/summary.ts");
const { lintDef } = await import("../shared/ontology/lint.ts");
const { validateDef } = await import("../shared/ontology/validate.ts");
const { contextTypeFromTemplate, contextTemplateOf } = await import("../server/ontology/context/templates.ts");
const { contextRole } = await import("../shared/ontology/context.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_lang_wp17", userId: "u_lang_wp17", name: "WP17" });

// ---------------------------------------------------------------- 假翻译：按词表给各语言叫法，记下每次被要求译哪些条目

const DICT: Record<string, Record<string, string[]>> = {
  "金卡": { en: ["Gold"], ko: ["골드"], es: ["oro"] },
  "银卡": { en: ["Silver"], ko: ["실버"], es: ["plata"] },
  "普通": { en: ["Regular"], ko: ["일반"], es: ["normal"] },
  "ROAS（平台口径）": { en: ["ROAS (platform)"], ko: ["ROAS(플랫폼)"], es: ["ROAS (plataforma)"] },
  "ROAS（归因口径）": { en: ["ROAS (attributed)"], ko: ["ROAS(귀속)"], es: ["ROAS (atribuido)"] },
  "归因口径": { en: ["attributed"], ko: ["귀속 기준"], es: ["atribuido"] },
  "平台口径": { en: ["platform-reported"], ko: ["플랫폼 기준"], es: ["plataforma"] },
  "花费": { en: ["spend"], ko: ["광고비"], es: ["gasto"] },
  "订单金额": { en: ["order amount"], ko: ["주문 금액"], es: ["importe de pedidos"] },
  "双11": { en: ["Singles' Day", "Double 11"], ko: ["광군제"], es: ["Día del Soltero"] },
  "双 11 投放": { en: ["Singles' Day campaigns", "Singles' Day"], ko: ["광군제 캠페인", "광군제"], es: ["campañas del Día del Soltero"] },
};
const asked: string[][] = [];
let failNext = false;
labelsMod._setLabelTranslatorForTests(async (_c, items) => {
  asked.push(items.map((x) => x.ref));
  if (failNext) {
    failNext = false;
    throw new Error("模型不可用");
  }
  const out: Record<string, unknown> = {};
  for (const it of items) {
    if (it.enOnly) out[it.ref] = { en: [`EN: ${it.text[0]}`] };
    else if (DICT[it.text[0]]) out[it.ref] = DICT[it.text[0]];
  }
  return out;
});
after(() => labelsMod._setLabelTranslatorForTests(null));

/** 等后台生成的叫法落库（发布事务提交后在后台跑） */
async function labelsOf(ontologyId: string, v: number) {
  for (let i = 0; i < 100; i++) {
    const l = await labelsMod.storedLabels(ctx.workspaceId, ontologyId, v);
    if (l) return l;
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
}

// ---------------------------------------------------------------- 公共本体：会员等级（金卡 / 银卡）、订单金额、两个口径的 ROAS

const level = { name: "level", title: "会员等级", type: "single_select", required: true, description: "会员的等级", options: [{ value: "regular", label: "普通" }, { value: "silver", label: "银卡" }, { value: "gold", label: "金卡" }] };
const coreDef = {
  types: [
    { name: "member", title: "会员", description: "会员", kind: "entity", origin: "native", storage: "stored", primaryKey: ["member_no"], titleProperty: "member_no", properties: [{ name: "member_no", title: "会员号", type: "identifier", required: true, description: "会员号" }, level] },
    {
      name: "order", title: "订单", description: "订单", kind: "event", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "order_no", timeProperty: "order_date",
      properties: [
        { name: "order_no", title: "订单号", type: "identifier", required: true, description: "订单号" },
        { name: "member_no", title: "会员号", type: "identifier", required: true, description: "会员号" },
        { name: "order_date", title: "下单日期", type: "date", required: true, description: "日期" },
        { name: "amount", title: "订单金额", type: "currency", currency: "CNY", description: "金额" },
        { name: "spend", title: "花费", type: "currency", currency: "CNY", description: "带来这单的广告花费" },
        { name: "platform_value", title: "平台转化价值", type: "currency", currency: "CNY", description: "平台自报" },
      ],
    },
  ],
  links: [{ name: "order_member", from: "order", to: "member", title: "属于", inverseTitle: "有", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["member_no"], to: ["member_no"] }, description: "按会员号对应" }],
  constraints: [],
  guidance: [{ name: "d11_rule", on: "order", text: "双 11 期间 ROAS<1 不加预算。", triggers: ["双11"], from: "2026-11-01", to: "2026-11-11" }],
  measures: [
    { name: "amount", on: "order", agg: "sum", property: "amount", title: "订单金额" },
    { name: "spend", on: "order", agg: "sum", property: "spend", title: "花费" },
    { name: "platform_value", on: "order", agg: "sum", property: "platform_value", title: "平台转化价值" },
  ],
  metrics: [
    { name: "order_amount", title: "订单金额", synonyms: [], description: "订单金额合计", type: "simple", measure: "amount", dimensions: ["member", "member.level", "date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency" },
    { name: "spend_total", title: "花费", description: "花费合计", type: "simple", measure: "spend", dimensions: ["date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "platform", format: "currency" },
    { name: "roas_platform", title: "ROAS（平台口径）", variantLabel: "平台口径", synonyms: ["ROAS"], description: "平台转化价值 ÷ 花费", type: "ratio", numerator: "platform_value", denominator: "spend", dimensions: ["date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "platform", format: "ratio" },
    { name: "roas_attr", title: "ROAS（归因口径）", variantLabel: "归因口径", synonyms: ["ROAS"], description: "订单金额 ÷ 花费", type: "ratio", numerator: "amount", denominator: "spend", dimensions: ["date"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", counterpart: "roas_platform", format: "ratio" },
  ],
  actions: [],
};
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: coreDef as never, expectedDraftHash: cur.data.draftHash });
await publish(ctx, "core");
const coreId = (await getOntology(ctx, "core")).id;
const irt = await loadInstanceRuntime(ctx.workspaceId);
await insertObject(ctx, irt, "member", { member_no: "M1", level: "gold" });
await insertObject(ctx, irt, "member", { member_no: "M2", level: "silver" });
await insertObject(ctx, irt, "order", { order_no: "o1", member_no: "M1", order_date: "2026-11-05", amount: 300, spend: 100, platform_value: 400 });
await insertObject(ctx, irt, "order", { order_no: "o2", member_no: "M2", order_date: "2026-11-05", amount: 200, spend: 100, platform_value: 100 });

// 场景：双 11 投放（大促类，kind: promo）
const sc = await createScenario(ctx, { name: "双 11 投放", slug: "d11", description: "2026 年双 11 大促的投放复盘。", uses: ["order"], kind: "promo" });
{
  const c = await getOntology(ctx, sc.id);
  assert.equal(c.data.draft.kind, "promo", "新建场景时声明的种类写进草稿");
  await saveDraft(ctx, sc.id, { definition: { ...c.data.draft, description: "2026 年双 11 大促的投放复盘。", metrics: [{ reuse: "order_amount" }] } as never, expectedDraftHash: c.data.draftHash });
  await publish(ctx, sc.id);
}

test("发布后在后台生成这一版的多语言叫法、存进版本：指标、口径名、类型、单选选项、触发词、场景名，场景说明另给英文", async () => {
  const l = await labelsOf(coreId, 1);
  assert.ok(l, "公共本体 v1 有叫法");
  assert.deepEqual(l!.items["option:member.level:gold"], { en: ["Gold"], ko: ["골드"], es: ["oro"] });
  assert.deepEqual(l!.items["variant:roas_attr"]?.es, ["atribuido"]);
  assert.deepEqual(l!.items["trigger:双11"]?.ko, ["광군제"]);
  const s = await labelsOf(sc.id, 1);
  assert.deepEqual(s!.items.scenario?.ko, ["광군제 캠페인", "광군제"]);
  assert.equal(s!.items["describe:scenario"]?.en?.[0], "EN: 2026 年双 11 大促的投放复盘。");
  clearRuntimeCache();
  const rt = await loadRuntime(ctx, { ids: [coreId, sc.id] });
  assert.ok(rt.core?.labels && rt.scenarios[0].labels, "运行时带上叫法");
  assert.equal(catalogEntries(rt).find((e) => e.slug === "d11")?.kind, "promo", "目录条目带场景种类（审计 #99）");
});

test("原文没变的条目沿用上一版的叫法，只译新的、改过的；一批失败只丢那一批（下次再补）", async () => {
  await labelsOf(coreId, 1);
  asked.length = 0;
  const c = await getOntology(ctx, "core");
  const def = structuredClone(c.data.draft) as typeof coreDef;
  def.types[0].properties[1] = { ...level, options: [...level.options, { value: "vip", label: "黑卡" }] } as never;
  await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: c.data.draftHash });
  await publish(ctx, "core");
  const l2 = await labelsOf(coreId, 2);
  assert.deepEqual(asked.flat(), ["option:member.level:vip"], "只译新加的「黑卡」");
  assert.deepEqual(l2!.items["option:member.level:gold"]?.ko, ["골드"], "金卡沿用上一版");
  // 失败：不抛错、不记原文摘要（下次补）
  failNext = true;
  // 这一版重新生成：译好的沿用（这一版自己存的那份），只再问没译过的；这次没有要译的
  asked.length = 0;
  const again = await labelsMod.generateLabels(ctx, { ontologyId: coreId, v: 2, def: def as never, layer: "core", title: "公共本体" });
  assert.deepEqual(asked.flat(), []);
  assert.equal(again?.incomplete, undefined);
  // 新加一个选项、这一批失败：存下其余的，标 incomplete（之后再补）；全都没译出来时不存
  def.types[0].properties[1] = { ...level, options: [...level.options, { value: "vip", label: "黑卡" }, { value: "vvip", label: "钻石卡" }] } as never;
  failNext = true;
  const out = await labelsMod.generateLabels(ctx, { ontologyId: coreId, v: 2, def: def as never, layer: "core", title: "公共本体" });
  assert.equal(out?.incomplete, true);
  assert.deepEqual(out?.items["option:member.level:gold"]?.ko, ["골드"]);
  failNext = true;
  const none = await labelsMod.generateLabels(ctx, { ontologyId: "nope", v: 1, def: { types: [], metrics: [{ name: "x", title: "新指标", description: "" }], guidance: [], constraints: [] } as never, layer: "core", title: "x" });
  assert.equal(none, null);
});

test("条目清洗：只留认得的条目与语言、字符串，每种语言最多 3 个；个人信息属性的选项不送去翻译", () => {
  const clean = cleanLabels({ "metric:a": { en: ["A", "A", "B", "C", "D"], xx: ["?"], ko: "에이" }, "metric:zzz": { en: ["no"] }, bad: 3 }, new Set(["metric:a"]), ["en", "ko"]);
  assert.deepEqual(clean, { "metric:a": { en: ["A", "B", "C"], ko: ["에이"] } });
  const src = labelSources({ types: [{ name: "m", title: "会员", properties: [{ name: "tier", title: "等级", type: "single_select", pii: "personal", options: [{ value: "x", label: "秘密" }] }] }], metrics: [], guidance: [], constraints: [] } as never, { layer: "core" });
  assert.ok(!src.some((s) => s.ref.startsWith("option:")), "pii 属性的选项不送");
  assert.equal(labelIn({ pt: ["Ouro"] }, "pt-BR"), "Ouro", "按语言主干对");
});

test("审计 #61：问「골드 회원 매출」「ventas de miembros oro」却没按会员等级筛：结果写明是全部的合计（选项按多语言叫法认）", async () => {
  await labelsOf(coreId, 2);
  clearRuntimeCache();
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const { metricResult } = await import("../server/ontology/tools.ts");
  const period = { from: "2026-11-01", to: "2026-11-11" };
  const warned = async (userText: string, extra: Record<string, unknown> = {}) => ((await metricResult(ctx, rt, { metric: "order_amount", period, ...extra } as never, { userText })) as { answerNotes: string[] }).answerNotes.some((n) => /「金卡」/.test(n) && /合计/.test(n));
  assert.ok(await warned("골드 회원 매출"));
  assert.ok(await warned("ventas de miembros oro"));
  assert.ok(await warned("金卡会员的订单金额"), "原名照旧");
  assert.equal(await warned("골드 회원 매출", { filters: { "member.level": "gold" } }), false, "按它筛了");
  assert.equal(await warned("전체 매출"), false, "没提到某个选项");
  assert.equal(await warned("golden week sales"), false, "拉丁字母按整词：gold 不认 golden");
});

test("审计 #58：取数结果按结构挂提醒——期间和说明的时段重叠就附上（「광군제 ROAS」任何语言都一样）", async () => {
  clearRuntimeCache();
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const { metricResult } = await import("../server/ontology/tools.ts");
  const notes = async (period: { from: string; to: string }, userText: string) => (((await metricResult(ctx, rt, { metric: "order_amount", period } as never, { userText })) as { notes?: { name: string }[] }).notes ?? []).map((n) => n.name);
  assert.deepEqual(await notes({ from: "2026-11-05", to: "2026-11-06" }, "광군제 기간 매출"), ["d11_rule"]);
  assert.deepEqual(await notes({ from: "2026-10-01", to: "2026-10-07" }, "ROAS en el Día del Soltero"), ["d11_rule"], "期间不重叠时按触发词的多语言叫法认");
  assert.deepEqual(await notes({ from: "2026-10-01", to: "2026-10-07" }, "지난주 매출"), []);
});

test("审计 #147 / #150：同义词按多语言叫法认；给模型的译名对照用本体的叫法（韩语、西语也有）", async () => {
  clearRuntimeCache();
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const { metricsNamedBySynonym } = await import("../server/ontology/basis.ts");
  assert.deepEqual(metricsNamedBySynonym(rt, "지난주 광고비", new Set([coreId])).map((x) => x.metric.name), ["spend_total"]);
  const { termDict } = labelsMod;
  assert.deepEqual(glossaryFor(["ROAS（归因口径）的数"], "ko", termDict(rt, "ko")), [["ROAS（归因口径）", "ROAS(귀속)"]]);
  assert.deepEqual(glossaryFor(["会员等级：金卡"], "es", termDict(rt, "es")).find(([z]) => z === "金卡"), ["金卡", "oro"]);
  assert.equal(displayName("ROAS（归因口径）", "en", termDict(rt, "en")), "ROAS (attributed)", "英文先用本体的叫法，词表补位");
  assert.equal(displayName("ROAS（归因口径）", "en"), "ROAS (attributed basis (last click))", "没有叫法时照旧用词表");
});

test("审计 #138：快速通道认口径看视角（结构字段）和本体的各语言叫法；花钱类按结构认（是 ROAS 这类比率的分母）", async () => {
  clearRuntimeCache();
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const { fastCatalog, fastBasisOf } = await import("../server/engine/fast-answer.ts");
  const { entries } = await fastCatalog(rt, coreId);
  assert.equal(entries.find((e) => e.name === "spend_total")?.spendVerb, true, "花费是 ROAS 的分母");
  assert.ok(!entries.find((e) => e.name === "order_amount")?.spendVerb, "订单金额是分子，不是花钱类");
  assert.ok(entries.find((e) => e.name === "order_amount")?.options?.some((o) => o.value === "gold" && o.label === "골드"), "选项的各语言叫法也认");
  const { familyOf } = await import("../server/ontology/basis.ts");
  const fam = familyOf(rt, "roas_attr")!;
  assert.equal(fastBasisOf("roas atribuido de ayer", fam, rt)?.metric, "roas_attr");
  assert.equal(fastBasisOf("platform-reported ROAS yesterday", fam, rt)?.metric, "roas_platform", "视角 platform 的常见说法");
  assert.equal(fastBasisOf("ROAS yesterday", fam, rt), null, "没指明口径");
});

test("审计 #114：resolve 没找到对象、说的是场景名的多语言叫法（「광군제」）时认出是场景", async () => {
  clearRuntimeCache();
  const rt = await loadRuntime(ctx, { ids: [coreId, sc.id] });
  const { scenarioNamed } = await import("../server/ontology/tools.ts");
  assert.equal(scenarioNamed(rt, "광군제")?.slug, "d11");
  assert.equal(scenarioNamed(rt, "Singles' Day")?.slug, "d11");
  assert.equal(scenarioNamed(rt, "블랙프라이데이"), null);
});

test("审计 #60：背景信息的「主推」类按结构标记 role 认；内置模板自带 role", () => {
  const tpl = contextTemplateOf("monthly_featured")!;
  assert.equal(contextTypeFromTemplate(tpl, { has: () => true }).context?.role, "featured");
  assert.equal(contextRole({ template: "campaign_featured_product" }), "featured", "按模板建、没写 role 的也算（模板 id 是结构）");
  assert.equal(contextRole({ template: "spokesperson" }), undefined);
  assert.equal(contextRole({ role: "featured" }), "featured");
});

test("审计 #101 / #124：guidance 的时段要是真实日期、开始不晚于结束；回补窗口只看 restatementDays", () => {
  const base = { types: [], links: [], constraints: [], measures: [], metrics: [], actions: [] };
  const issues = (g: Record<string, unknown>) => validateDef({ ...base, guidance: [{ name: "g", text: "x", ...g }] } as never, { layer: "core", slug: "core" } as never).filter((i) => i.code === "guidance_period");
  assert.equal(issues({ from: "2026-11-01", to: "2026-11-11" }).length, 0);
  assert.equal(issues({ from: "2026-11-11", to: "2026-11-01" }).length, 1, "开始晚于结束");
  assert.equal(issues({ from: "2026-02-30" }).length, 1, "不是真实的日期");
  assert.ok(lintDef(coreDef as never).every((i) => i.code !== "lint_no_backfill_note"), "没有来自广告平台的类型");
  assert.ok(nameIn("광군제", "광군제의 ROAS"), "谚文按子串（助词连写）");
});
