/**
 * 分组规则的纯逻辑（计划 §A.4 GroupingRuleDef、M2-7；设计 §3.7「按已发布的分组规则能明确判定的新活动归入营销活动」）。
 * 例：名称以「2611_」开头的广告活动 → 归入营销活动「双 11」。
 * - ruleEnds：规则用的人工关系哪一端是被归类的（成员，例如广告活动），哪一端是目标（例如营销活动）；
 * - ruleMatches：一个成员记录符不符合规则（前缀、正则、条件表达式同时满足）；
 * - planGrouping：一批成员 × 一组规则 → 要建的关系、已经归好的、命中多个目标的（冲突，不建）、没归进任何目标的；
 * - groupingRuleSentence：规则写成一句话（界面和 Agent 都用）；
 * - sourceVariants：UTM 来源的不同写法（Facebook / FB / fb）——命名漂移提醒用。
 * 前后端共用，不碰数据库。
 */
import { msg, type Params } from "../i18n/index.ts";
import { evalBool, parseExpr, type ExprRecord } from "./expr.ts";
import { regexProblem } from "./validate.ts";
import type { BuildNote } from "./build/profile.ts";
import type { GroupingRuleDef, LinkDef, ObjectTypeDef, OntologyDef } from "./types.ts";

export type RuleEnds = { link: LinkDef; member: ObjectTypeDef; target: ObjectTypeDef; /** 成员在关系的 from 一端 */ memberIsFrom: boolean };

/** 规则的两端；关系、类型找不到或者不是人工关系时返回 null */
export function ruleEnds(def: Pick<OntologyDef, "links" | "types">, rule: Pick<GroupingRuleDef, "link" | "target">): RuleEnds | null {
  const link = def.links.find((l) => l.name === rule.link);
  if (!link || link.basis !== "manual") return null;
  const target = def.types.find((t) => t.name === rule.target.type);
  if (!target) return null;
  const memberName = link.from === target.name ? link.to : link.to === target.name ? link.from : null;
  const member = memberName ? def.types.find((t) => t.name === memberName) : undefined;
  if (!member) return null;
  return { link, member, target, memberIsFrom: link.from === member.name };
}

/** 能用来建分组规则的人工关系：一端是团队维护的类型（目标），另一端是别的类型（成员） */
export function groupableLinks(def: Pick<OntologyDef, "links" | "types">): { link: LinkDef; member: ObjectTypeDef; target: ObjectTypeDef }[] {
  const out: { link: LinkDef; member: ObjectTypeDef; target: ObjectTypeDef }[] = [];
  for (const l of def.links) {
    if (l.basis !== "manual") continue;
    const from = def.types.find((t) => t.name === l.from);
    const to = def.types.find((t) => t.name === l.to);
    if (!from || !to || from.name === to.name) continue;
    // 目标是人工维护的那一端（营销活动）；两端都是时取 from
    if (from.origin === "native") out.push({ link: l, member: to, target: from });
    else if (to.origin === "native") out.push({ link: l, member: from, target: to });
  }
  return out;
}

const compiled = new Map<string, RegExp | null>();
function regexOf(src: string): RegExp | null {
  if (!compiled.has(src)) {
    let re: RegExp | null = null;
    if (!regexProblem(src))
      try {
        re = new RegExp(src);
      } catch {
        re = null;
      }
    compiled.set(src, re);
  }
  return compiled.get(src)!;
}

/** 规则的匹配条件写对了吗（至少一个条件、正则合法、表达式能解析） */
export function ruleMatchProblem(match: GroupingRuleDef["match"]): BuildNote | null {
  if (!match.prefix?.trim() && !match.regex?.trim() && !match.where?.trim()) return { message: msg("分组规则至少要写一个条件：开头是什么，或者符合什么写法") };
  if (match.regex && !regexOf(match.regex)) return { message: msg("「{regex}」不是能用的写法（正则不合法、超过 200 个字，或用了不支持的写法）"), params: { regex: match.regex.slice(0, 60) } };
  if (match.where)
    try {
      parseExpr(match.where);
    } catch {
      return { message: msg("条件「{where}」写得不对"), params: { where: match.where.slice(0, 60) } };
    }
  return null;
}

/** 一个成员记录符不符合规则（所有写了的条件都满足才算） */
export function ruleMatches(rule: Pick<GroupingRuleDef, "match">, record: Record<string, unknown>): boolean {
  const m = rule.match;
  const v = record[m.property];
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : null;
  if (m.prefix) {
    if (s === null || !s.startsWith(m.prefix)) return false;
  }
  if (m.regex) {
    const re = regexOf(m.regex);
    if (!re || s === null || !re.test(s)) return false;
  }
  if (m.where) {
    try {
      if (!evalBool(parseExpr(m.where), { this: record as ExprRecord })) return false;
    } catch {
      return false;
    }
  }
  return !!(m.prefix || m.regex || m.where);
}

export type GroupingMember = { oid: string; title: string; record: Record<string, unknown> };
/** 目标的实例：规则里的 key → 实例（不存在为 null） */
export type GroupingTarget = { key: string; oid: string | null; title: string };

export type GroupingPlan = {
  /** 要建的关系（一个成员只命中一个目标，且还没归到别处） */
  link: { member: GroupingMember; rule: string; target: GroupingTarget; value: string }[];
  /** 已经归到这个目标了 */
  already: { member: GroupingMember; target: GroupingTarget }[];
  /** 已经归到别的目标了（人工改过的不动） */
  elsewhere: { member: GroupingMember; current: string; target: GroupingTarget }[];
  /** 命中多个目标（不建，进提议） */
  conflicts: { member: GroupingMember; targets: GroupingTarget[] }[];
  /** 没命中任何规则、也没归到任何目标 */
  unmatched: GroupingMember[];
  /** 目标实例不存在的规则 */
  missingTargets: { rule: string; key: string }[];
};

/**
 * 一批成员按规则分组。current：成员 oid → 已经归到的目标 oid（同一条关系）。
 * 一个成员命中的规则指向同一个目标算一个；指向不同目标算冲突。
 */
export function planGrouping(rules: GroupingRuleDef[], members: GroupingMember[], targets: Map<string, GroupingTarget>, current: Map<string, string[]>, titleOf: (oid: string) => string = (x) => x): GroupingPlan {
  const plan: GroupingPlan = { link: [], already: [], elsewhere: [], conflicts: [], unmatched: [], missingTargets: [] };
  for (const r of rules) {
    const t = targets.get(r.target.key);
    if (!t?.oid) plan.missingTargets.push({ rule: r.name, key: r.target.key });
  }
  for (const m of members) {
    const hits = new Map<string, { rule: GroupingRuleDef; target: GroupingTarget }>();
    for (const r of rules) {
      const t = targets.get(r.target.key);
      if (!t?.oid || !ruleMatches(r, m.record)) continue;
      if (!hits.has(t.oid)) hits.set(t.oid, { rule: r, target: t });
    }
    const cur = current.get(m.oid) ?? [];
    if (!hits.size) {
      if (!cur.length) plan.unmatched.push(m);
      continue;
    }
    if (hits.size > 1) {
      plan.conflicts.push({ member: m, targets: [...hits.values()].map((h) => h.target) });
      continue;
    }
    const [hit] = [...hits.values()];
    if (cur.includes(hit.target.oid!)) plan.already.push({ member: m, target: hit.target });
    else if (cur.length) plan.elsewhere.push({ member: m, current: titleOf(cur[0]), target: hit.target });
    else plan.link.push({ member: m, rule: hit.rule.name, target: hit.target, value: String(m.record[hit.rule.match.property] ?? "") });
  }
  return plan;
}

/** 规则写成一句话：名称以「2611_」开头的广告活动 → 归入营销活动「双 11」 */
export function groupingRuleSentence(rule: Pick<GroupingRuleDef, "match">, o: { member: string; prop: string; target: string; targetName: string }): BuildNote {
  const m = rule.match;
  const params: Params = { member: o.member, prop: o.prop, target: o.target, name: o.targetName };
  let message: string;
  if (m.prefix && m.regex) message = msg("{prop}以「{prefix}」开头、并且符合「{regex}」的{member} → 归入{target}「{name}」");
  else if (m.prefix) message = msg("{prop}以「{prefix}」开头的{member} → 归入{target}「{name}」");
  else if (m.regex) message = msg("{prop}符合「{regex}」的{member} → 归入{target}「{name}」");
  else message = msg("满足条件的{member} → 归入{target}「{name}」");
  if (m.prefix) params.prefix = m.prefix;
  if (m.regex) params.regex = m.regex;
  return { message, params };
}

/** 规则名：按目标 key 生成（不和已有的重名） */
export function ruleNameFor(targetKey: string, taken: string[]): string {
  const base = `group_${targetKey.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "rule"}`.slice(0, 34);
  let name = /^[a-z]/.test(base) ? base : `g${base}`;
  for (let i = 2; taken.includes(name); i++) name = `${base}_${i}`;
  return name;
}

// ---------------------------------------------------------------- 命名漂移

const SOURCE_ALIASES: Record<string, string> = { fb: "facebook", ig: "instagram", insta: "instagram", goog: "google", yt: "youtube", tt: "tiktok", li: "linkedin" };

/** 来源写法规范成同一个（facebook.com、m.facebook.com、FB、Facebook → facebook） */
export function canonicalSource(v: string): string {
  let s = v.trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/^(www|m|l|lm)\./, "").replace(/\.(com|net|jp|cn|co\.jp)(\/.*)?$/, "");
  return SOURCE_ALIASES[s] ?? s;
}

/** 同一个来源有几种写法（只列有两种以上写法的；(not set) 之类不算） */
export function sourceVariants(values: string[]): string[][] {
  const groups = new Map<string, Set<string>>();
  for (const v of values) {
    if (typeof v !== "string" || !v.trim() || /^\(.*\)$/.test(v.trim())) continue;
    const k = canonicalSource(v);
    if (!groups.has(k)) groups.set(k, new Set());
    groups.get(k)!.add(v.trim());
  }
  return [...groups.values()].filter((g) => g.size > 1).map((g) => [...g].sort());
}
