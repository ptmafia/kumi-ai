/**
 * 本体界面的纯逻辑（计划 M1-9，src/features/ontology/model.ts）：状态文案、场景筛选、场景标识建议、
 * 草稿差异的标记与分组、变更摘要、发布摘要（口径版本、暂不可算）、回滚确认文案、导入解析。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  changeSummary,
  detailStatus,
  diffMarks,
  draftChanges,
  filterScenarios,
  groupChanges,
  isEmptyDef,
  listDetailsToggleLabel,
  metricBumps,
  parseImport,
  publishBlockedReason,
  publishHeadline,
  relatedOf,
  rollbackCopy,
  scenarioCounts,
  scenarioTypeGroups,
  slugProblem,
  statusOf,
  suggestSlug,
  summaryStatus,
  typeOrigin,
  unavailableMetrics,
} from "../src/features/ontology/model.ts";
import { diffDefs } from "../shared/ontology/diff.ts";
import { emptyDef, type OntologyDef } from "../shared/ontology/types.ts";
import { definitionHash } from "../shared/ontology/version.ts";
import { coreDef, mut, prop } from "./helpers/ontology-defs.ts";

const summary = (x: Record<string, unknown> = {}) =>
  ({ id: "o1", name: "大促复盘", description: "双 11 复盘", ownerId: "u1", layer: "scenario", slug: "big_promo", v: 0, dirty: false, types: 0, metrics: 0, actions: 0, uses: 0, agents: 0, publishedAt: null, updatedAt: 1, permission: "edit", ...x }) as any;
const detail = (draft: OntologyDef, published: OntologyDef | null, v: number, x: Record<string, unknown> = {}) =>
  ({ data: { layer: "core", slug: "core", draft, published, v, draftHash: definitionHash(draft), publishedHash: published ? definitionHash(published) : null }, canPublish: true, canEdit: true, ...x }) as any;

test("状态：空的、草稿、有未发布的修改、已发布", () => {
  assert.equal(statusOf({ v: 0, dirty: false, empty: true }).label, "还是空的");
  assert.equal(statusOf({ v: 0, dirty: false, empty: false }).label, "草稿");
  assert.deepEqual(statusOf({ v: 3, dirty: true, empty: false }), { key: "dirty", label: "有未发布的修改", tone: "warn" });
  assert.deepEqual(statusOf({ v: 3, dirty: false, empty: false }), { key: "published", label: "已发布", tone: "ok" });
  assert.ok(isEmptyDef(emptyDef()));
  assert.ok(!isEmptyDef({ ...emptyDef(), uses: ["campaign"] }), "只引用了公共类型的场景不算空");
  const def = coreDef();
  assert.equal(detailStatus(detail(def, null, 0)).key, "draft");
  assert.equal(detailStatus(detail(def, def, 2)).key, "published");
  assert.equal(detailStatus(detail(mut(def, (d) => d.guidance.push({ name: "x", text: "y" })), coreDef(), 2)).key, "dirty");
  assert.equal(summaryStatus(summary({ v: 0 })).key, "empty");
  assert.equal(summaryStatus(summary({ v: 0, uses: 2 })).key, "draft");
});

test("发布按钮：空的、没有修改、没有权限时写明原因；公共本体只有所有者能发布", () => {
  const def = coreDef();
  assert.equal(publishBlockedReason(detail(emptyDef(), null, 0)), "草稿还是空的");
  assert.equal(publishBlockedReason(detail(def, def, 1)), "没有未发布的修改");
  assert.equal(publishBlockedReason(detail(def, null, 0, { canPublish: false })), "公共本体由工作空间所有者发布");
  assert.equal(publishBlockedReason(detail(def, null, 0)), null);
});

test("场景列表：按名称 / 标识搜索，「只看我负责的」", () => {
  const list = [summary(), summary({ id: "o2", name: "投放优化", slug: "ads_opt", ownerId: "u2" })];
  assert.deepEqual(filterScenarios(list, { q: "", mine: false, userId: "u1" }).map((s) => s.id), ["o1", "o2"]);
  assert.deepEqual(filterScenarios(list, { q: "", mine: true, userId: "u1" }).map((s) => s.id), ["o1"]);
  assert.deepEqual(filterScenarios(list, { q: "ads_opt", mine: false, userId: "u1" }).map((s) => s.id), ["o2"]);
  assert.deepEqual(filterScenarios(list, { q: "投放", mine: true, userId: "u1" }), []);
  // 单一主助手 S1-4：不再是「在用的 Agent」，而是「限定使用它的 Agent」；没有时不写（Kumi 不受限制）
  // 乔布斯评审 P2-10：「引用 N 个公共类型」对营销人太重，默认收起，展开「版本与发布状态」时才写
  assert.deepEqual(scenarioCounts(summary({ uses: 4, types: 1, metrics: 2, actions: 0, agents: 3 })), ["1 个对象类型", "2 个指标", "0 个动作", "3 个 Agent 限定使用"]);
  assert.deepEqual(scenarioCounts(summary({ uses: 4, types: 1, metrics: 2, actions: 0, agents: 0 }), { details: true }), ["引用 4 个公共类型", "1 个对象类型", "2 个指标", "0 个动作"]);
});

test("本体列表的「版本与发布状态」开关（乔布斯评审 P2-10）：默认收起；收起时有待处理就把数写在开关上（能编辑的人），展开后写「收起」", () => {
  assert.equal(listDetailsToggleLabel({ expanded: false, pending: 0, editable: true }), "显示版本与发布状态");
  assert.equal(listDetailsToggleLabel({ expanded: false, pending: 3, editable: true }), "显示版本与发布状态（3 项待处理）");
  assert.equal(listDetailsToggleLabel({ expanded: false, pending: 3, editable: false }), "显示版本与发布状态");
  assert.equal(listDetailsToggleLabel({ expanded: true, pending: 3, editable: true }), "收起版本与发布状态");
});

test("场景标识：英文名给建议，中文名留空；不合法时说明怎么改", () => {
  assert.equal(suggestSlug("Big Promo 2026"), "big_promo_2026");
  assert.equal(suggestSlug("大促复盘"), "");
  assert.equal(suggestSlug("2026 Promo"), "promo");
  assert.equal(suggestSlug("a".repeat(40)).length, 24);
  assert.equal(slugProblem(""), "请填写标识");
  assert.equal(slugProblem("core"), "「core」留给公共本体，请换一个");
  assert.match(slugProblem("Big-Promo")!, /小写字母开头/);
  assert.equal(slugProblem("big_promo"), null);
});

test("草稿差异：从没发布过全部是新增；改属性把类型标成修改；删除的条目也标出来", () => {
  const def = coreDef();
  const first = diffMarks(diffDefs(null, def));
  assert.equal(first.types.get("campaign"), "added");
  assert.equal(first.metrics.get("platform_roas"), "added");
  assert.equal(first.links.get("initiative_campaigns"), "added");
  assert.equal(first.properties.size, 0, "新类型的属性不单独标");
  const next = mut(coreDef(), (d) => {
    d.types[0].properties.push(prop("objective", "text"));
    d.types[1].synonyms = ["日花费"];
    d.links = d.links.filter((l) => l.name !== "initiative_campaigns");
    d.constraints[0].message = "结束日期要晚于开始日期";
  });
  const m = diffMarks(diffDefs(def, next));
  assert.equal(m.types.get("campaign"), "changed");
  assert.equal(m.properties.get("campaign/objective"), "added");
  assert.equal(m.types.get("ad_spend_daily"), "changed", "同义词改动也标在类型上");
  assert.equal(m.links.get("initiative_campaigns"), "removed");
  assert.equal(m.constraints.get("dates_ordered"), "changed");
  assert.equal(m.types.has("marketing_initiative"), false, "没动的类型不标");
  assert.equal(draftChanges(detail(next, def, 1)).length, diffDefs(def, next).length);
});

test("变更摘要：按新增 / 修改 / 删除一句话写清数量", () => {
  const def = coreDef();
  assert.equal(changeSummary(diffDefs(null, def).filter((c) => c.kind === "type" || c.kind === "metric")), "新增 3 个对象类型、2 个指标");
  // 走查 12：和指标一起改的计算方式（度量）并进指标，不另计「4 个度量」；只改计算方式时写「计算方式」
  assert.equal(changeSummary(diffDefs(null, def).filter((c) => c.kind === "measure" || c.kind === "metric")), "新增 2 个指标");
  assert.equal(changeSummary(diffDefs(null, def).filter((c) => c.kind === "measure")), "新增 2 处计算方式");
  const next = mut(coreDef(), (d) => {
    d.types[0].properties.push(prop("objective", "text"));
    d.links.pop();
  });
  assert.equal(changeSummary(diffDefs(def, next)), "新增 1 个属性；删除 1 条关系");
  assert.equal(changeSummary([]), "");
});

test("差异分组：按页签分组，条目用标题（属性写「类型 · 属性」）", () => {
  const def = coreDef();
  const next = mut(coreDef(), (d) => d.types[0].properties.push(prop("objective", "text", { title: "目标" })));
  const groups = groupChanges(diffDefs(def, next), next, def);
  assert.deepEqual(groups, [{ section: "types", label: "对象类型", items: [{ id: groups[0].items[0].id, mark: "added", label: "广告活动 · 目标" }] }]);
  const firstGroups = groupChanges(diffDefs(null, def), def, null);
  const label = (sec: string) => firstGroups.find((g) => g.section === sec)!.items.map((i) => i.label);
  assert.deepEqual(label("links"), ["每日花费 属于 → 广告活动", "营销活动 包含 → 广告活动"], "关系写两端");
  // 走查 12：指标写一句口径；度量叫「计算方式」，排在用它的指标下面（缩进）
  const metrics = firstGroups.find((g) => g.section === "metrics")!.items;
  assert.deepEqual(metrics.map((i) => [i.label, !!i.under]), [
    ["ROAS（平台口径） = 转化价值 ÷ 花费", false],
    ["计算方式：花费", true],
    ["计算方式：转化价值", true],
    ["花费 = 每日花费的 spend 合计", false],
  ]);
  assert.deepEqual(label("constraints"), ["结束日期不能早于开始日期", "日本市场的金额单位是 JPY，不要换算"], "验证规则写给人看的那句话");
  assert.ok(label("other").includes("本体的说明"));
  const all = firstGroups.map((g) => g.section);
  assert.deepEqual(all, ["types", "links", "metrics", "constraints", "actions", "other"]);
});

test("发布摘要：版本号与变更、口径版本变化、暂不可算的指标与原因；回滚写清从哪个版本来", () => {
  const def = coreDef();
  const check = {
    v: 4,
    plan: {
      changes: diffDefs(null, def).filter((c) => c.kind === "type"),
      metricVersions: { platform_roas: { from: 2, to: 3 }, spend_total: { from: 1, to: 1 }, new_one: { from: null, to: 1 } },
      availability: { platform_roas: { live: false, reason: "要先把数据同步存储下来才能算，这项功能还没开放" }, spend_total: { live: true } },
    },
  } as any;
  assert.equal(publishHeadline(check), "将发布 v4：新增 3 个对象类型");
  assert.equal(publishHeadline(check, 2), "将把 v2 的定义发布为 v4：新增 3 个对象类型");
  assert.equal(publishHeadline({ v: 2, plan: { changes: [] } } as any), "将发布 v2");
  assert.deepEqual(metricBumps(check, def), [{ name: "platform_roas", title: "ROAS（平台口径）", from: 2, to: 3 }]);
  assert.deepEqual(unavailableMetrics(check, def), [{ name: "platform_roas", title: "ROAS（平台口径）", reason: "要先把数据同步存储下来才能算，这项功能还没开放" }]);
});

test("回滚确认：有未发布的修改时写明会被替换", () => {
  const dirty = rollbackCopy({ from: 2, next: 5, dirty: true });
  assert.equal(dirty.title, "回滚到 v2？");
  assert.match(dirty.description, /当前未发布的修改会被替换/);
  assert.match(dirty.description, /发布为 v5/);
  assert.doesNotMatch(rollbackCopy({ from: 2, next: 5, dirty: false }).description, /被替换/);
});

test("导入：导出的文件与直接的定义都认；不是 JSON、形状不对时说明", () => {
  const def = coreDef();
  const exported = parseImport(JSON.stringify({ format: "kumi.ontology/1", name: "公共本体", layer: "core", definition: def }));
  assert.ok(exported.ok);
  assert.equal(exported.ok && exported.def.types.length, 3);
  assert.equal(exported.ok && exported.name, "公共本体");
  const raw = parseImport(JSON.stringify(def));
  assert.ok(raw.ok);
  const bad = parseImport("{nope");
  assert.deepEqual(bad, { ok: false, error: "不是合法的 JSON" });
  const arr = parseImport("[]");
  assert.equal(arr.ok, false);
  const shape = parseImport(JSON.stringify({ types: [{ name: "x" }] }));
  assert.equal(shape.ok, false);
  assert.ok(!shape.ok && shape.issues && shape.issues.length > 0, "形状不对时列出问题");
});

test("对象类型：来源写法、相关指标与动作、场景页的两组", () => {
  const def = coreDef();
  assert.equal(typeOrigin(def.types[0]), "实时 · 来自 meta-ads");
  assert.equal(typeOrigin(def.types[2]), "团队维护");
  const rel = relatedOf(def, "ad_spend_daily");
  assert.deepEqual(rel.metrics.map((m) => m.name).sort(), ["platform_roas", "spend_total"]);
  assert.deepEqual(relatedOf(def, "marketing_initiative").actions.map((a) => a.name), ["create_initiative"]);
  assert.deepEqual(relatedOf(def, "marketing_initiative").constraints.map((c) => c.name), ["dates_ordered"]);
  const scenario = { ...emptyDef(), uses: ["campaign", "ghost"], extends: { campaign: { properties: [prop("promo_tag", "text")] } } };
  const g = scenarioTypeGroups(scenario, def);
  assert.equal(g.own.length, 0);
  assert.deepEqual(g.referenced.map((r) => [r.name, r.type?.title ?? null, r.extension]), [["campaign", "广告活动", 1], ["ghost", null, 0]]);
});

test("发布检查缺集成：列出要接入的集成与标准读动作，给集成构建助手预填", async () => {
  const { integrationIssues, integrationPrefill } = await import("../src/features/ontology/model.ts");
  const def = coreDef();
  const problems = [
    { code: "integration_missing", params: { id: "meta_campaigns", slug: "meta-ads" } },
    { code: "integration_missing", params: { id: "meta_insights", slug: "meta-ads" } },
    { code: "integration_draft", params: { id: "x", slug: "google-ads" } },
    { code: "pk_changed", params: {} },
  ] as any[];
  const r = integrationIssues(problems, def);
  assert.deepEqual(r.missing, [{ slug: "meta-ads", actions: ["get_insights", "list_campaigns"] }]);
  assert.deepEqual(r.unready, ["google-ads"]);
  assert.equal(integrationPrefill(r.missing), "接入 meta-ads，给本体用：按标准读动作 get_insights、list_campaigns 建");
});

test("发布检查缺集成：问题清单前先用一句话说缺哪几个集成、下一步点哪里（M1-11 走查：9 条「不存在」看不出要做什么）", async () => {
  const { missingIntegrationsLine } = await import("../src/features/ontology/model.ts");
  assert.equal(missingIntegrationsLine([]), null);
  assert.equal(missingIntegrationsLine([{ slug: "meta-ads" }]), "还没有接入系统集成 meta-ads。点左下角「接入数据」建好后再发布。");
  assert.equal(
    missingIntegrationsLine(["meta-ads", "google-ads", "shopify", "ga4"].map((slug) => ({ slug }))),
    "还没有接入 4 个系统集成：meta-ads、google-ads、shopify、ga4。点左下角「接入数据」建好后再发布。",
  );
});

test("变更列表里负责人、分群、引用的公共类型写业务名，不露 store 这类标识（走查 11 G6）", () => {
  const core: OntologyDef = { ...emptyDef(), types: [{ name: "store", title: "门店", kind: "entity", origin: "native", storage: "stored", primaryKey: ["store_name"], properties: [{ name: "store_name", title: "门店名", type: "text" }] }] } as never;
  const withOwner: OntologyDef = { ...core, types: [{ ...core.types[0], owner: { kind: "fixed", users: ["u1"] } }] } as never;
  const labels = groupChanges(diffDefs(core, withOwner), withOwner, core).flatMap((g) => g.items.map((i) => i.label));
  assert.ok(labels.length > 0);
  assert.ok(labels.every((l) => !/\bstore\b/.test(l)), labels.join(" / "));
  assert.ok(labels.some((l) => l.includes("门店")), labels.join(" / "));
  // 场景里引用的公共类型：从公共本体里找标题
  const scene: OntologyDef = { ...emptyDef(), uses: ["store"] } as never;
  const sceneLabels = groupChanges(diffDefs(null, scene), scene, null, core).flatMap((g) => g.items.map((i) => i.label));
  assert.ok(sceneLabels.every((l) => !/\bstore\b/.test(l)), sceneLabels.join(" / "));
});

test("差异分组（复测 P2）：分群单独一组「分群」，不列在「指标」下面", () => {
  const def = coreDef();
  const next = mut(coreDef(), (d) => {
    (d as { segments?: unknown[] }).segments = [{ name: "low_roas", title: "需要关注的 Meta 活动", on: "ad_campaign", where: "roas < 1.5", description: "ROAS 低于 1.5" }];
  });
  const groups = groupChanges(diffDefs(def, next), next, def);
  assert.deepEqual(groups.map((g) => [g.section, g.label]), [["segments", "分群"]]);
  assert.equal(groups.find((g) => g.section === "metrics"), undefined);
});

test("看旧版本与对比（稳定性 M22）：defCountsLine 写清几类东西；versionCompare 给从旧版本到当前版本的增删改，按页签分组、用业务名", async () => {
  const { readFileSync } = await import("node:fs");
  const { defCountsLine, versionCompare } = await import("../src/features/ontology/model.ts");
  const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8"));
  assert.equal(defCountsLine(dtc), `${dtc.types.length} 个对象类型 · ${dtc.links.length} 条关系 · ${dtc.metrics.length} 个指标 · ${dtc.constraints.length} 条验证规则`);
  assert.equal(defCountsLine({ types: [], links: [], constraints: [], metrics: [] }), "还没有内容");
  // v1：少一个指标、第一个类型叫旧名字；当前（v2）= dtc
  const v1 = structuredClone(dtc);
  const gone = v1.metrics.pop();
  v1.types[0].title = "旧的类型名";
  const same = versionCompare(dtc, dtc);
  assert.equal(same.changes.length, 0);
  assert.equal(same.summary, "");
  const cmp = versionCompare(v1, dtc);
  assert.match(cmp.summary, /新增 1 个指标/);
  assert.match(cmp.summary, /修改 1 个对象类型/);
  const groups = groupChanges(cmp.changes, dtc, v1);
  const metrics = groups.find((g) => g.section === "metrics")!;
  assert.ok(metrics.items.some((x) => x.mark === "added" && x.label.includes(gone.title)), JSON.stringify(metrics));
  const types = groups.find((g) => g.section === "types")!;
  assert.ok(types.items.some((x) => x.mark === "changed" && x.label.includes(dtc.types[0].title)), JSON.stringify(types));
});
