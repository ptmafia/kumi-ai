// 对象层看到的定义目录（计划 M1-5）：把公共本体与场景的已发布定义摊平成「全名 → 类型 / 关系 / 验证规则 / 扩展」。
// 名字规则见 shared/ontology/names.ts：场景里的类型、关系、验证规则带「slug.」前缀；验证规则表达式里的 link.<名字> 按定义里写的名字解析。
// InstanceRuntime 是 M1-6 OntologyRuntime 的子集（core / scenarios / settings），两者可以互传。
import { repo } from "../db/data-source.ts";
import { IsNull } from "typeorm";
import { AssetOntologies, Assets } from "../db/entities.ts";
import { publishedVersion } from "./runtime-cache.ts";
import { parseExpr, type Expr } from "../../shared/ontology/expr.ts";
import { resolveName, scopedName, type NameScope } from "../../shared/ontology/names.ts";
import type { ConstraintDef, Layer, LinkDef, ObjectTypeDef, OntologyDef, PropertyDef } from "../../shared/ontology/types.ts";

export type InstanceRuntime = {
  core: { id: string; v: number; def: OntologyDef } | null;
  scenarios: { id: string; slug: string; v: number; def: OntologyDef; title?: string }[];
  settings?: { timezone?: string };
};

export type CatType = { name: string; def: ObjectTypeDef; ontologyId: string; layer: Layer; slug: string };
export type CatLink = { name: string; def: LinkDef; ontologyId: string; from: string; to: string };
/** 表达式里可用的关系：写在定义里的名字 → 存储名与方向（当前类型在 from 一侧 = out） */
export type LinkScope = Record<string, { link: string; dir: "out" | "in"; peer: string }>;
export type CatRule = {
  kind: "constraint" | "guard";
  name: string;
  /** 作用的类型（全名） */
  on: string;
  ontologyId: string;
  severity: "error" | "warn";
  message: string;
  expr: Expr;
  links: LinkScope;
  /** guard：只在属性变成 to 时检查 */
  guard?: { property: string; to: string };
  def?: ConstraintDef;
};
export type Catalog = {
  types: Map<string, CatType>;
  links: Map<string, CatLink>;
  rules: CatRule[];
  /** 场景 id → 公共类型 → 扩展属性 */
  extensions: Map<string, Map<string, PropertyDef[]>>;
  scenarios: Map<string, { id: string; slug: string }>;
  timezone: string;
};

const cache = new WeakMap<InstanceRuntime, Catalog>();

export function catalogOf(rt: InstanceRuntime): Catalog {
  const hit = cache.get(rt);
  if (hit) return hit;
  const cat: Catalog = { types: new Map(), links: new Map(), rules: [], extensions: new Map(), scenarios: new Map(), timezone: rt.settings?.timezone || "UTC" };
  const units: { id: string; layer: Layer; slug: string; def: OntologyDef }[] = [];
  if (rt.core) units.push({ id: rt.core.id, layer: "core", slug: "core", def: rt.core.def });
  for (const s of rt.scenarios) {
    units.push({ id: s.id, layer: "scenario", slug: s.slug, def: s.def });
    cat.scenarios.set(s.id, { id: s.id, slug: s.slug });
  }
  const coreDef = rt.core?.def ?? null;
  const scopeOf = (u: (typeof units)[number]): NameScope => ({ layer: u.layer, slug: u.slug, core: coreDef });
  const typeName = (u: (typeof units)[number], name: string) => resolveName(u.def, scopeOf(u), name, "type")?.name ?? null;
  for (const u of units)
    for (const t of u.def.types ?? []) {
      if (t.retired) continue;
      const name = scopedName(u.layer, u.slug, t.name);
      cat.types.set(name, { name, def: { ...t, name }, ontologyId: u.id, layer: u.layer, slug: u.slug });
    }
  const unitLinks = new Map<string, LinkScope>();
  for (const u of units) {
    for (const l of u.def.links ?? []) {
      const from = typeName(u, l.from);
      const to = typeName(u, l.to);
      if (!from || !to) continue;
      const name = scopedName(u.layer, u.slug, l.name);
      cat.links.set(name, { name, def: l, ontologyId: u.id, from, to });
    }
    if (u.layer === "scenario") {
      const ext = new Map<string, PropertyDef[]>();
      for (const [coreType, e] of Object.entries(u.def.extends ?? {})) ext.set(coreType, e.properties ?? []);
      cat.extensions.set(u.id, ext);
    }
  }
  /** 在一个本体单元里，类型 t 能用的关系 */
  const linkScope = (u: (typeof units)[number], t: string): LinkScope => {
    const key = `${u.id}\n${t}`;
    const hit = unitLinks.get(key);
    if (hit) return hit;
    const out: LinkScope = {};
    for (const l of u.def.links ?? []) {
      const c = cat.links.get(scopedName(u.layer, u.slug, l.name));
      if (!c) continue;
      if (c.from === t) out[l.name] = { link: c.name, dir: "out", peer: c.to };
      else if (c.to === t) out[l.name] = { link: c.name, dir: "in", peer: c.from };
    }
    unitLinks.set(key, out);
    return out;
  };
  for (const u of units) {
    for (const c of u.def.constraints ?? []) {
      const on = typeName(u, c.on);
      if (!on) continue;
      let expr: Expr;
      try {
        expr = parseExpr(c.check);
      } catch {
        continue; // 发布前已校验；坏的跳过
      }
      cat.rules.push({ kind: "constraint", name: scopedName(u.layer, u.slug, c.name), on, ontologyId: u.id, severity: c.severity, message: c.message, expr, links: linkScope(u, on), def: c });
    }
    for (const t of u.def.types ?? []) {
      const on = scopedName(u.layer, u.slug, t.name);
      for (const p of t.properties)
        for (const [i, g] of (p.transitions?.guards ?? []).entries()) {
          let expr: Expr;
          try {
            expr = parseExpr(g.check);
          } catch {
            continue;
          }
          cat.rules.push({ kind: "guard", name: `${on}.${p.name}.guard${i + 1}`, on, ontologyId: u.id, severity: "error", message: g.message, expr, links: linkScope(u, on), guard: { property: p.name, to: g.to } });
        }
    }
  }
  cache.set(rt, cat);
  return cat;
}

/** 场景：按 id 或 slug 找 */
export function scenarioOf(cat: Catalog, idOrSlug: string | undefined | null): { id: string; slug: string } | null {
  if (!idOrSlug) return null;
  return cat.scenarios.get(idOrSlug) ?? [...cat.scenarios.values()].find((s) => s.slug === idOrSlug) ?? null;
}

/** 规则是否适用于「在场景 scenarioId 里写类型 type」：公共本体的规则总是适用；场景的规则只在该场景里适用（场景自己的类型总是适用） */
export function rulesFor(cat: Catalog, type: string, scenarioId?: string | null): CatRule[] {
  const t = cat.types.get(type);
  return cat.rules.filter((r) => r.on === type && (r.ontologyId === t?.ontologyId || (!!scenarioId && r.ontologyId === scenarioId)));
}

/**
 * 对象层用的运行时：工作空间里公共本体与全部场景（不在回收站里的）的已发布定义。M1-6 的 loadRuntime 按 Agent 绑定裁剪，
 * 这里是不裁剪的版本（对象接口、资产库用）。本体 id 是资产 id（ontology_…），与 onto_versions / onto_objects.ontologyId 一致。
 */
export async function loadInstanceRuntime(workspaceId: string): Promise<InstanceRuntime> {
  const assets = await repo(Assets).find({ where: { workspaceId, kind: "ontology", deletedAt: IsNull() }, select: { id: true, name: true, locatorId: true } });
  let core: InstanceRuntime["core"] = null;
  const scenarios: InstanceRuntime["scenarios"] = [];
  let timezone: string | undefined;
  for (const a of assets) {
    if (!a.locatorId) continue;
    const d = await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, layer: true, slug: true, v: true, settings: true } });
    const v = Number(d?.v) || 0;
    if (!d || v < 1) continue;
    const pub = await publishedVersion(workspaceId, a.id, v);
    if (!pub) continue;
    if (d.layer === "core") {
      core = { id: a.id, v, def: pub.def };
      try {
        timezone = (JSON.parse(d.settings || "{}") as { timezone?: string }).timezone;
      } catch {
        /* 坏设置当没有 */
      }
    } else scenarios.push({ id: a.id, slug: d.slug, v, def: pub.def, title: a.name });
  }
  scenarios.sort((x, y) => x.slug.localeCompare(y.slug));
  return { core, scenarios, settings: { timezone } };
}
