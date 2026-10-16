/**
 * 分组规则（计划 M2-7；设计 §3.7）：例如「名称以 2611_ 开头的广告活动 → 归入营销活动『双 11』」。
 * - applyGroupingRules(ctx)：对公共本体已发布的规则，实时取成员（广告活动），能明确判定的建手动关联
 *   （basis manual，evidence { rule, value }）；命中多个目标的不建，进待处理；已经人工归到别处的不动。
 * - previewGroupingRule(ctx, rule)：还没保存的规则先预览命中哪些（句子 + 命中列表 + 冲突 / 已归到别处）。
 * - confirmGroupingRule(ctx, rule, oids)：确认后才生效——把勾选的命中项关联上，规则写进公共本体草稿（发布后新活动自动归进来）。
 * 实时取数用运行者的凭据。
 */
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoObjects } from "../db/entities.ts";
import { ApiError, audit, fail, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { objectId } from "../../shared/ontology/ids.ts";
import { groupingRuleSentence, planGrouping, ruleEnds, ruleMatchProblem, ruleNameFor, type GroupingMember, type GroupingPlan, type GroupingTarget, type RuleEnds } from "../../shared/ontology/grouping.ts";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import { groupingRuleSchema } from "../../shared/ontology/schema.ts";
import { emptyDef, type GroupingRuleDef, type OntologyDef } from "../../shared/ontology/types.ts";
import { isPiiProperty, maskPii, maskedTitle } from "../../shared/ontology/pii.ts";
import { applyChanges } from "../../shared/ontology/diff.ts";
import { normalizeChange } from "../../shared/ontology/diff.ts";
import { loadInstanceRuntime } from "./catalog.ts";
import { getOntology, ontologyData } from "./defs.ts";
import { link, linkedIds } from "./links.ts";
import { fetchLive, type LiveSourceReport } from "./live.ts";
import { loadRuntime, type OntologyRuntime } from "./runtime.ts";
import { updateDraft } from "./auto-apply.ts";

/** 一次最多关联多少个（防误操作） */
export const GROUPING_LINK_MAX = 500;

type Loaded = { coreId: string; def: OntologyDef; rt: OntologyRuntime };

async function loadCore(ctx: Context): Promise<Loaded> {
  const a = await getOntology(ctx, "core", { need: "edit" });
  const data = ontologyData(a);
  if (!data.published) fail(400, "公共本体还没发布：发布后才能按分组规则归类", undefined, { code: "unpublished" });
  const rt = await loadRuntime(ctx, { ids: [a.id] });
  return { coreId: a.id, def: data.published!, rt };
}

const titleOf = (value: Record<string, unknown>, prop: string, fallback: string) => {
  const v = value[prop];
  return typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : fallback;
};

/** 团队维护对象的显示名：标题 / 主键是个人信息时打码（安全审计 P-1 复核；匹配规则仍按原值在服务端判断，只是不把原值带出去） */
const storedTitle = maskedTitle;

/** 成员（实时取，或团队维护的对象） */
async function membersOf(ctx: Context, l: Loaded, ends: RuleEnds): Promise<{ members: GroupingMember[]; truncated: boolean; errors: LiveSourceReport[] }> {
  const m = ends.member;
  if (m.origin === "source") {
    const r = await fetchLive(ctx, l.rt, m.name, { limit: 1000 });
    return {
      members: r.rows.map((row) => ({ oid: row._oid, title: titleOf(row, m.titleProperty, row._key), record: row })),
      truncated: r.truncated,
      errors: r.sources.filter((s) => s.error),
    };
  }
  const rows = await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, type: m.name, deletedAt: IsNull() }, take: 1000, select: { id: true, key: true, value: true } });
  return {
    members: rows.map((r) => {
      const record = JSON.parse(r.value || "{}");
      return { oid: r.id, title: storedTitle(m, record, r.key), record };
    }),
    truncated: rows.length >= 1000,
    errors: [],
  };
}

/** 规则里的目标（团队维护的对象）：key → oid / 标题 */
async function targetsOf(ctx: Context, ends: RuleEnds, keys: string[]): Promise<Map<string, GroupingTarget>> {
  const ids = new Map(keys.map((k) => [objectId(ctx.workspaceId, ends.target.name, k), k]));
  const rows = ids.size ? await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, id: In([...ids.keys()]), deletedAt: IsNull() }, select: { id: true, key: true, value: true } }) : [];
  const out = new Map<string, GroupingTarget>();
  for (const k of keys) out.set(k, { key: k, oid: null, title: k });
  for (const r of rows) out.set(r.key, { key: r.key, oid: r.id, title: storedTitle(ends.target, JSON.parse(r.value || "{}"), r.key) });
  return out;
}

/** 成员现在归到了哪些目标（同一条关系） */
async function currentOf(ctx: Context, ends: RuleEnds, members: GroupingMember[]): Promise<Map<string, string[]>> {
  return linkedIds(ctx, ends.link.name, members.map((m) => m.oid), ends.memberIsFrom ? "out" : "in");
}

async function titlesOf(ctx: Context, ends: RuleEnds, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, id: In([...new Set(ids)]) }, select: { id: true, key: true, value: true } });
  return new Map(rows.map((r) => [r.id, storedTitle(ends.target, JSON.parse(r.value || "{}"), r.key)]));
}

async function plan(ctx: Context, l: Loaded, ends: RuleEnds, rules: GroupingRuleDef[]) {
  const { members, truncated, errors } = await membersOf(ctx, l, ends);
  const targets = await targetsOf(ctx, ends, [...new Set(rules.map((r) => r.target.key))]);
  const current = await currentOf(ctx, ends, members);
  const titles = await titlesOf(ctx, ends, [...current.values()].flat());
  const planned = planGrouping(rules, members, targets, current, (oid) => titles.get(oid) ?? oid);
  // 命中的值（预览里显示、写进关联依据）：规则按个人信息属性匹配时打码
  const matchProp = new Map(rules.map((r) => [r.name, ends.member.properties.find((x) => x.name === r.match.property)]));
  planned.link = planned.link.map((x) => {
    const p = matchProp.get(x.rule);
    return p && isPiiProperty(p) ? { ...x, value: String(maskPii(p, x.value)) } : x;
  });
  return { plan: planned, truncated, errors, targets };
}

async function linkAll(ctx: Context, ends: RuleEnds, items: GroupingPlan["link"]): Promise<{ linked: GroupingPlan["link"]; failed: { title: string; reason: string }[] }> {
  const irt = await loadInstanceRuntime(ctx.workspaceId);
  const linked: GroupingPlan["link"] = [];
  const failed: { title: string; reason: string }[] = [];
  for (const it of items.slice(0, GROUPING_LINK_MAX)) {
    const [from, to] = ends.memberIsFrom ? [it.member.oid, it.target.oid!] : [it.target.oid!, it.member.oid];
    try {
      await link(ctx, irt, ends.link.name, from, to, { evidence: { rule: it.rule, value: it.value.slice(0, 200) } });
      linked.push(it);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      failed.push({ title: it.member.title, reason: e.source });
    }
  }
  return { linked, failed };
}

export type GroupingRun = {
  linked: { member: string; target: string; rule: string }[];
  conflicts: { member: string; targets: string[] }[];
  unmatched: string[];
  missingTargets: { rule: string; key: string }[];
  failed: { title: string; reason: string }[];
  errors: LiveSourceReport[];
  truncated: boolean;
};

/** 按已发布的分组规则归类（检查变化时跑；也可以单独调） */
export async function applyGroupingRules(ctx: Context): Promise<GroupingRun> {
  const l = await loadCore(ctx);
  const out: GroupingRun = { linked: [], conflicts: [], unmatched: [], missingTargets: [], failed: [], errors: [], truncated: false };
  const rules = l.def.groupingRules ?? [];
  const byLink = new Map<string, GroupingRuleDef[]>();
  for (const r of rules) byLink.set(`${r.link}\n${r.target.type}`, [...(byLink.get(`${r.link}\n${r.target.type}`) ?? []), r]);
  for (const group of byLink.values()) {
    const ends = ruleEnds(l.def, group[0]);
    if (!ends) continue;
    const p = await plan(ctx, l, ends, group);
    const r = await linkAll(ctx, ends, p.plan.link);
    out.linked.push(...r.linked.map((x) => ({ member: x.member.title, target: x.target.title, rule: x.rule })));
    out.failed.push(...r.failed);
    out.conflicts.push(...p.plan.conflicts.map((c) => ({ member: c.member.title, targets: c.targets.map((t) => t.title) })));
    out.unmatched.push(...p.plan.unmatched.map((m) => m.title));
    out.missingTargets.push(...p.plan.missingTargets);
    out.errors.push(...p.errors);
    out.truncated ||= p.truncated;
  }
  if (out.linked.length) await audit(ctx, "ontology.grouping.apply", l.coreId, { linked: out.linked.length, conflicts: out.conflicts.length });
  return out;
}

export type RuleInput = { link?: string; target: { type?: string; key: string }; match: GroupingRuleDef["match"]; name?: string; title?: string };

export type GroupingPreview = {
  rule: GroupingRuleDef;
  sentence: BuildNote;
  target: GroupingTarget;
  /** 会新关联的 */
  matches: { oid: string; title: string; value: string }[];
  already: { oid: string; title: string }[];
  elsewhere: { oid: string; title: string; current: string }[];
  /** 和已发布的其他规则一起看，命中多个营销活动的 */
  conflicts: { oid: string; title: string; targets: string[] }[];
  total: number;
  truncated: boolean;
  errors: LiveSourceReport[];
};

/** 补全规则（关系、目标类型默认取能分组的那条手动关联）并检查 */
function resolveRule(def: OntologyDef, input: RuleInput): { rule: GroupingRuleDef; ends: RuleEnds } {
  const links = def.links.filter((x) => x.basis === "manual");
  const linkName = input.link ?? links.find((x) => def.types.find((t) => t.name === (input.target.type ?? "") && (x.from === t.name || x.to === t.name)))?.name ?? links[0]?.name;
  const linkDef = def.links.find((x) => x.name === linkName);
  const targetType = input.target.type ?? (linkDef ? [linkDef.from, linkDef.to].find((n) => def.types.find((t) => t.name === n)?.origin === "native") : undefined);
  const name = input.name ?? ruleNameFor(input.target.key, (def.groupingRules ?? []).map((r) => r.name));
  const candidate = { name, ...(input.title?.trim() ? { title: input.title.trim() } : {}), link: linkName ?? "", target: { type: targetType ?? "", key: input.target.key }, match: input.match };
  const parsed = groupingRuleSchema.safeParse(candidate);
  if (!parsed.success) fail(400, "分组规则的格式不对", undefined, { code: "invalid_rule" });
  const rule = parsed.data as GroupingRuleDef;
  const ends = ruleEnds(def, rule);
  if (!ends) fail(400, "找不到能用来分组的手动关联：先在公共本体里建好「营销活动 包含 广告活动」这类关系并发布", undefined, { code: "no_grouping_link" });
  if (!ends!.member.properties.some((p) => p.name === rule.match.property && !p.retired)) fail(400, "「{type}」没有属性「{name}」", { type: ends!.member.title, name: rule.match.property }, { code: "unknown_prop" });
  const problem = ruleMatchProblem(rule.match);
  if (problem) throw new ApiError(400, problem.message, { params: problem.params, code: "invalid_rule" });
  return { rule, ends: ends! };
}

export async function previewGroupingRule(ctx: Context, input: RuleInput): Promise<GroupingPreview> {
  const l = await loadCore(ctx);
  const { rule, ends } = resolveRule(l.def, input);
  const others = (l.def.groupingRules ?? []).filter((r) => r.name !== rule.name && r.link === rule.link && r.target.type === rule.target.type);
  const p = await plan(ctx, l, ends, [rule, ...others]);
  const target = p.targets.get(rule.target.key)!;
  if (!target.oid) fail(400, "找不到{type}「{key}」：先建好它再设规则", { type: ends.target.title, key: rule.target.key }, { code: "target_missing" });
  const mine = (oid: string | null) => oid === target.oid;
  const propTitle = ends.member.properties.find((x) => x.name === rule.match.property)?.title ?? rule.match.property;
  return {
    rule,
    sentence: groupingRuleSentence(rule, { member: ends.member.title, prop: propTitle, target: ends.target.title, targetName: target.title }),
    target,
    matches: p.plan.link.filter((x) => mine(x.target.oid)).map((x) => ({ oid: x.member.oid, title: x.member.title, value: x.value })),
    already: p.plan.already.filter((x) => mine(x.target.oid)).map((x) => ({ oid: x.member.oid, title: x.member.title })),
    elsewhere: p.plan.elsewhere.filter((x) => mine(x.target.oid)).map((x) => ({ oid: x.member.oid, title: x.member.title, current: x.current })),
    conflicts: p.plan.conflicts.filter((c) => c.targets.some((t) => mine(t.oid))).map((c) => ({ oid: c.member.oid, title: c.member.title, targets: c.targets.map((t) => t.title) })),
    total: p.plan.link.length + p.plan.already.length + p.plan.elsewhere.length + p.plan.conflicts.length + p.plan.unmatched.length,
    truncated: p.truncated,
    errors: p.errors,
  };
}

/** 确认：关联勾选的命中项（不给 oids = 全部命中项），规则写进公共本体草稿 */
export async function confirmGroupingRule(ctx: Context, input: RuleInput, oids?: string[]): Promise<{ rule: GroupingRuleDef; linked: number; failed: { title: string; reason: string }[]; ruleSaved: boolean }> {
  const l = await loadCore(ctx);
  const resolved = resolveRule(l.def, input);
  const { ends } = resolved;
  const others = (l.def.groupingRules ?? []).filter((r) => r.name !== resolved.rule.name && r.link === resolved.rule.link && r.target.type === resolved.rule.target.type);
  const p = await plan(ctx, l, ends, [resolved.rule, ...others]);
  // 没写标题：用目标的名字（「双 11」），列表和待处理里不露出规则标识
  const rule: GroupingRuleDef = resolved.rule.title ? resolved.rule : { ...resolved.rule, title: p.targets.get(resolved.rule.target.key)?.title ?? resolved.rule.target.key };
  const pick = oids ? new Set(oids) : null;
  const items = p.plan.link.filter((x) => x.rule === rule.name && (!pick || pick.has(x.member.oid)));
  const r = await linkAll(ctx, ends, items);
  let ruleSaved = false;
  await updateDraft(ctx, l.coreId, (draft) => {
    const have = (draft.groupingRules ?? []).find((x) => x.name === rule.name);
    if (have && JSON.stringify(have) === JSON.stringify(rule)) return draft;
    ruleSaved = true;
    return applyChanges(draft ?? emptyDef(), [normalizeChange({ op: have ? "update" : "add", kind: "groupingRule", name: rule.name, value: rule, ...(have ? { before: have } : {}) })]);
  });
  await audit(ctx, "ontology.grouping.apply", l.coreId, { rule: rule.name, linked: r.linked.length });
  return { rule, linked: r.linked.length, failed: r.failed, ruleSaved };
}

export const GROUPING_TEXT = {
  grouped: msg("按分组规则把 {n} 个{member}归进了{target}：{summary}"),
  conflict: msg("{member}「{name}」同时符合几条分组规则（{targets}），没有自动归类"),
  ungrouped: msg("有 {n} 个{member}没归进任何{target}：{names}"),
  missingTarget: msg("分组规则「{rule}」指向的「{key}」不存在了，这条规则现在不起作用"),
} as const;
