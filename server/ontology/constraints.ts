// 验证规则（设计 §1.4、§1.9；计划 M1-5）：
// - checkWrite：写入前对单个对象在 JS 里检查——对象级表达式、一跳跨对象（link 聚合）、状态流转与 guards；字段级在 normalize.ts。
//   error → 调用方拒绝；warn → 调用方写入并记违反（onto_violations）。
// - fullCheckSql：把一条验证规则编成 SQL，对已存对象全量找违反者（发布前检查用）。
// - ontologyDataCheck：发布时的数据检查（加必填 / 唯一、改类型或收紧取值、去类型、加 error 验证规则），由 M1-4 的 registerPublishCheck 调用。
import { msg, type Params } from "../../shared/i18n/index.ts";
import { evalBool, exprRefs, type ExprRecord } from "../../shared/ontology/expr.ts";
import { issue, type Issue } from "../../shared/ontology/issues.ts";
import { scopedName } from "../../shared/ontology/names.ts";
import type { Layer, ObjectTypeDef, OntologyDef, PropertyDef } from "../../shared/ontology/types.ts";
import { IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoObjects } from "../db/entities.ts";
import { dialect, scanRaw, Sql } from "../engine/tables/query.ts";
import { compileExprSql, jsonProp, objectSqlTarget, type TargetProperty } from "./expr-sql.ts";
import { catalogOf, rulesFor, type Catalog, type CatRule, type InstanceRuntime } from "./catalog.ts";
import { normalizeProp } from "./normalize.ts";
import { objectTarget } from "./target.ts";

export type RuleHit = { name: string; kind: "constraint" | "guard" | "transition"; severity: "error" | "warn"; message: string; params?: Params; property?: string };
export type CheckResult = { errors: RuleHit[]; warnings: RuleHit[] };

/** 关系名（写在定义里的）→ 对端对象；live 对端没有存储行，只有 _oid */
export type LinkPeers = (name: string) => ExprRecord[];

/** 某条规则要用到的关系（存储名 + 方向），用来预取对端 */
export function linksUsed(rules: CatRule[]): { link: string; dir: "out" | "in"; names: string[] }[] {
  const out = new Map<string, { link: string; dir: "out" | "in"; names: string[] }>();
  for (const r of rules)
    for (const n of exprRefs(r.expr).links) {
      const l = r.links[n];
      if (!l) continue;
      const k = `${l.link}\n${l.dir}`;
      const hit = out.get(k) ?? { link: l.link, dir: l.dir, names: [] };
      if (!hit.names.includes(n)) hit.names.push(n);
      out.set(k, hit);
    }
  return [...out.values()];
}

/**
 * 写入前检查一个对象。next / old 是属性值（含扩展值）加系统字段；old 为 null 表示新建。
 * links：按「存储名 + 方向」取对端（写关系时传入变更后的集合）。
 */
export function checkWrite(
  rt: InstanceRuntime | Catalog,
  type: string,
  next: ExprRecord,
  old: ExprRecord | null,
  o: { peers?: (link: string, dir: "out" | "in") => ExprRecord[]; scenarioId?: string | null; now?: number; timezone?: string } = {},
): CheckResult {
  const cat = "rules" in rt && Array.isArray((rt as Catalog).rules) ? (rt as Catalog) : catalogOf(rt as InstanceRuntime);
  const errors: RuleHit[] = [];
  const warnings: RuleHit[] = [];
  const t = cat.types.get(type);
  // 状态流转
  for (const p of t?.def.properties ?? []) {
    if (p.retired || !p.transitions || !old) continue;
    const from = old[p.name];
    const to = next[p.name];
    if (from === null || from === undefined || to === null || to === undefined || from === to) continue;
    const allowed = p.transitions.allowed[String(from)] ?? [];
    if (!allowed.includes(String(to)))
      errors.push({
        name: `${type}.${p.name}`,
        kind: "transition",
        severity: "error",
        property: p.name,
        message: allowed.length ? msg("「{column}」不能从「{from}」改成「{to}」（可以改成：{allowed}）") : msg("「{column}」是「{from}」时不能再改"),
        params: { column: p.title || p.name, from: String(from), to: String(to), allowed: allowed.join(", ") },
      });
  }
  for (const r of rulesFor(cat, type, o.scenarioId)) {
    if (r.guard) {
      const to = next[r.guard.property];
      if (to !== r.guard.to || (old && old[r.guard.property] === r.guard.to)) continue;
    }
    let ok: boolean;
    try {
      ok = evalBool(r.expr, {
        this: next,
        old,
        link: (name) => {
          const l = r.links[name];
          return l && o.peers ? o.peers(l.link, l.dir) : [];
        },
        now: o.now,
        timezone: o.timezone ?? cat.timezone,
      });
    } catch {
      ok = false;
    }
    if (ok) continue;
    const hit: RuleHit = { name: r.name, kind: r.kind, severity: r.severity, message: r.message, ...(r.guard ? { property: r.guard.property } : {}) };
    (r.severity === "error" ? errors : warnings).push(hit);
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------- 全量检查（SQL）

const targetProps = (t: ObjectTypeDef): TargetProperty[] => t.properties.filter((p) => !p.retired).map((p) => ({ name: p.name, type: p.type === "phone" || p.type === "identifier" ? "text" : p.type, slot: p.slot }));

/**
 * 一条验证规则 → 找违反者的 SQL（只看已存、未删的对象）。规则作用在公共类型上但出自场景（用到扩展属性）时返回 null：
 * 扩展值在 onto_extensions，P0 不做全量检查。
 */
export function fullCheckSql(workspaceId: string, cat: Catalog, rule: CatRule, o: { count?: boolean; limit?: number; now?: number } = {}): { sql: string; params: unknown[] } | null {
  const t = cat.types.get(rule.on);
  if (!t || rule.guard) return null;
  if (t.ontologyId !== rule.ontologyId) return null;
  const s = new Sql(dialect());
  const links: Record<string, { link: string; dir: "out" | "in"; properties: TargetProperty[] }> = {};
  for (const [name, l] of Object.entries(rule.links)) {
    const peer = cat.types.get(l.peer);
    links[name] = { link: l.link, dir: l.dir, properties: peer ? targetProps(peer.def) : [] };
  }
  const target = objectSqlTarget(s, { alias: "r", properties: targetProps(t.def), links, now: o.now, timezone: cat.timezone });
  const head = `${s.q("onto_objects")} r WHERE r.${s.q("workspaceId")} = ${s.p(workspaceId)} AND r.${s.q("type")} = ${s.p(rule.on)} AND r.${s.q("deletedAt")} IS NULL`;
  const cond = compileExprSql(rule.expr, s, target);
  const sql = o.count ? `SELECT COUNT(*) AS n FROM ${head} AND NOT (${cond})` : `SELECT r.${s.q("id")} AS id FROM ${head} AND NOT (${cond}) ORDER BY r.${s.q("id")} LIMIT ${Math.max(1, Math.min(o.limit ?? 100, 1000))}`;
  return { sql, params: s.params };
}

const run = (sql: string, params: unknown[]) => repo(OntoObjects).query(sql, params) as Promise<Record<string, unknown>[]>;

/** 违反一条验证规则的对象：数量与前若干个 id */
export async function violators(workspaceId: string, cat: Catalog, rule: CatRule, limit = 20): Promise<{ count: number; ids: string[] } | null> {
  const c = fullCheckSql(workspaceId, cat, rule, { count: true });
  const l = fullCheckSql(workspaceId, cat, rule, { limit });
  if (!c || !l) return null;
  const n = Number((await run(c.sql, c.params))[0]?.n ?? 0);
  const ids = n ? (await run(l.sql, l.params)).map((x) => String(x.id)) : [];
  return { count: n, ids };
}

// ---------------------------------------------------------------- 发布时的数据检查

export type DataCheckInput = {
  workspaceId: string;
  ontologyId: string;
  layer: Layer;
  slug: string;
  prev: OntologyDef | null;
  next: OntologyDef;
  /** 场景发布时：公共本体的已发布定义 */
  core?: { id: string; def: OntologyDef } | null;
};
export type DataCheckResult = { problems: Issue[]; warnings: Issue[] };

const SCAN_MAX = 50_000;
const FIELD_KEYS: (keyof PropertyDef)[] = ["type", "required", "options", "min", "max", "pattern", "maxLength"];
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * 已存对象对新定义的检查（设计 §1.9）：
 * - 加必填、改类型、收紧选项 / 范围 / 长度 / 正则：逐个对象按新定义规范化，有不合法的 → problem（拒绝发布），写明类型、属性、数量；
 * - 加唯一（属性或组合）：已有重复 → problem；
 * - 去掉类型：有对象 → warning（发布后软删，30 天后彻底删除）；
 * - 新加或改过的 error 验证规则：有违反 → warning（不拒绝，「N 个对象违反……发布后它们不能再被修改，直到改正」）。
 * 只看本本体定义的、团队维护（native）类型；来源类型 P0 没有已存对象。
 */
export async function ontologyDataCheck(input: DataCheckInput): Promise<DataCheckResult> {
  const problems: Issue[] = [];
  const warnings: Issue[] = [];
  const { workspaceId, layer, slug } = input;
  const rt: InstanceRuntime =
    layer === "core"
      ? { core: { id: input.ontologyId, v: 0, def: input.next }, scenarios: [] }
      : { core: input.core ? { id: input.core.id, v: 0, def: input.core.def } : null, scenarios: [{ id: input.ontologyId, slug, v: 0, def: input.next }] };
  const cat = catalogOf(rt);
  const full = (n: string) => scopedName(layer, slug, n);
  const prevTypes = new Map((input.prev?.types ?? []).filter((t) => !t.retired).map((t) => [full(t.name), t]));
  const countAlive = async (type: string) => repo(OntoObjects).count({ where: { workspaceId, type, deletedAt: IsNull() } });

  // 去掉的类型
  for (const [name, t] of prevTypes) {
    if (cat.types.has(name) || t.origin !== "native") continue;
    const n = await countAlive(name);
    if (n) warnings.push(issue("type_removed_data", `types.${t.name}`, msg("去掉类型「{type}」：{n} 个对象会在发布后删除，30 天后彻底删除"), { type: t.title || t.name, n }, "warn"));
  }

  for (const ct of cat.types.values()) {
    if (ct.ontologyId !== input.ontologyId || ct.def.origin !== "native") continue;
    const before = prevTypes.get(ct.name) ?? (ct.def.renamedFrom ? prevTypes.get(full(ct.def.renamedFrom)) : undefined);
    if (!before) continue;
    const beforeProps = new Map(before.properties.filter((p) => !p.retired).map((p) => [p.name, p]));
    const tightened = ct.def.properties.filter((p) => {
      if (p.retired) return false;
      const b = beforeProps.get(p.name) ?? (p.renamedFrom ? beforeProps.get(p.renamedFrom) : undefined);
      if (!b) return !!p.required;
      return FIELD_KEYS.some((k) => !sameJson(p[k], b[k]));
    });
    if (tightened.length) {
      const bad = new Map<string, number>();
      for await (const r of scanRaw(objectTarget(workspaceId, before), {}, SCAN_MAX)) {
        for (const p of tightened) {
          const src = beforeProps.has(p.name) ? p.name : p.renamedFrom;
          const old = src ? r[src] : null;
          try {
            const v = normalizeProp(p, old);
            if (v === undefined && p.required) throw new Error("required");
          } catch {
            bad.set(p.name, (bad.get(p.name) ?? 0) + 1);
          }
        }
      }
      for (const p of tightened) {
        const k = bad.get(p.name);
        if (k)
          problems.push(issue("data_invalid", `types.${ct.def.name}.properties.${p.name}`, msg("「{type}」有 {n} 个对象的「{property}」不符合新的定义，先改正这些对象再发布"), { type: ct.def.title || ct.name, property: p.title || p.name, n: k }));
      }
    }
    // 新加的唯一（属性 / 组合）
    const groups: string[][] = [];
    for (const p of ct.def.properties) if (!p.retired && p.unique && !(beforeProps.get(p.name)?.unique)) groups.push([p.name]);
    const beforeUniques = new Set((before.uniques ?? []).map((u) => [...u].sort().join(",")));
    for (const u of ct.def.uniques ?? []) if (!beforeUniques.has([...u].sort().join(","))) groups.push(u);
    for (const g of groups) {
      const s = new Sql(dialect());
      const exprs = g.map((name) => {
        const p = ct.def.properties.find((x) => x.name === name)!;
        const kind = p.type === "number" || p.type === "currency" || p.type === "percentage" ? "num" : p.type === "boolean" ? "bool" : "text";
        return jsonProp(s, "r", name, kind);
      });
      const sql = `SELECT COUNT(*) AS n FROM (SELECT ${exprs.map((e, i) => `${e} AS g${i}`).join(", ")} FROM ${s.q("onto_objects")} r WHERE r.${s.q("workspaceId")} = ${s.p(workspaceId)} AND r.${s.q("type")} = ${s.p(ct.name)} AND r.${s.q("deletedAt")} IS NULL AND ${exprs.map((e) => `${e} IS NOT NULL`).join(" AND ")} GROUP BY ${exprs.join(", ")} HAVING COUNT(*) > 1) d`;
      const dup = Number((await run(sql, s.params))[0]?.n ?? 0);
      if (dup)
        problems.push(
          issue("data_duplicate", `types.${ct.def.name}`, msg("「{type}」的「{properties}」改成唯一，但已有 {n} 组重复的值，先改正再发布"), {
            type: ct.def.title || ct.name,
            properties: g.map((n) => ct.def.properties.find((p) => p.name === n)?.title || n).join(", "),
            n: dup,
          }),
        );
    }
  }

  // 新加或改过的 error 验证规则
  const prevChecks = new Map((input.prev?.constraints ?? []).map((c) => [full(c.name), c]));
  for (const r of cat.rules) {
    if (r.kind !== "constraint" || r.ontologyId !== input.ontologyId || r.severity !== "error" || !r.def) continue;
    const b = prevChecks.get(r.name);
    if (b && b.check === r.def.check && b.on === r.def.on && b.severity === "error") continue;
    const t = cat.types.get(r.on);
    if (!t || t.def.origin !== "native") continue;
    const v = await violators(workspaceId, cat, r);
    if (v?.count)
      warnings.push(issue("constraint_violations", `constraints.${r.def.name}`, msg("{n} 个对象违反验证规则「{name}」，发布后它们不能再被修改，直到改正"), { n: v.count, name: r.def.name }, "warn"));
  }
  return { problems, warnings };
}
