/**
 * 名字与作用域（设计 §1.1.1）：公共类型用短名（campaign），场景里的类型、关系、指标……自动带「场景标识.」前缀（big_promo.initiative）。
 * 场景定义里既可以写全名，也可以写短名；引用公共本体的东西只写短名，并且公共类型要先列进 uses。
 */
import { ONTO_NAME, SCENARIO_SLUG, isMetricReuse, metricKey, type Layer, type OntologyDef } from "./types.ts";

export const SCOPE_SEP = ".";

/** 拆开「slug.name」；没有前缀时 scope 为 null */
export function parseName(full: string): { scope: string | null; local: string } {
  const i = full.indexOf(SCOPE_SEP);
  return i < 0 ? { scope: null, local: full } : { scope: full.slice(0, i), local: full.slice(i + 1) };
}

/** 本体里一个名字的全名：公共本体原样；场景加「slug.」前缀（已经带了就不再加） */
export function scopedName(layer: Layer, slug: string, name: string): string {
  if (layer === "core") return name;
  return name.startsWith(slug + SCOPE_SEP) ? name : slug + SCOPE_SEP + name;
}

/** 名字是否合法：公共本体是短名；场景可以是短名或带自己前缀的全名 */
export function isValidName(layer: Layer, slug: string, name: string): boolean {
  if (typeof name !== "string") return false;
  if (layer === "core") return ONTO_NAME.test(name);
  const { scope, local } = parseName(name);
  if (scope !== null && scope !== slug) return false;
  return ONTO_NAME.test(local);
}

export const isValidSlug = (slug: string) => SCENARIO_SLUG.test(slug);

export type NameKind = "type" | "link" | "measure" | "metric" | "action" | "constraint";
export type NameScope = { layer: Layer; slug: string; core?: OntologyDef | null };
export type Resolved = { name: string; layer: Layer };

function namesOf(def: OntologyDef | null | undefined, kind: NameKind): string[] {
  if (!def) return [];
  switch (kind) {
    case "type":
      return (def.types ?? []).map((t) => t.name);
    case "link":
      return (def.links ?? []).map((l) => l.name);
    case "measure":
      return (def.measures ?? []).map((m) => m.name);
    case "metric":
      return (def.metrics ?? []).filter((m) => !isMetricReuse(m)).map(metricKey);
    case "action":
      return (def.actions ?? []).map((a) => a.name);
    case "constraint":
      return (def.constraints ?? []).map((c) => c.name);
  }
}

/**
 * 在一个本体里解析引用：
 * - 公共本体：只在自己里找；
 * - 场景：先找自己的（全名或补上前缀），再找公共本体——类型必须已列进 uses，指标可以是 reuse 的。
 * 找不到返回 null。
 */
export function resolveName(def: OntologyDef, scope: NameScope, name: string, kind: NameKind = "type"): Resolved | null {
  if (typeof name !== "string" || !name) return null;
  const own = namesOf(def, kind);
  if (own.includes(name)) return { name, layer: scope.layer };
  if (scope.layer === "core") return null;
  const full = scopedName("scenario", scope.slug, name);
  if (own.includes(full)) return { name: full, layer: "scenario" };
  // 自己的名字之间可能写了全名，引用却写短名（或反过来）：按短名再比一次
  const local = parseName(name).scope === scope.slug ? parseName(name).local : null;
  if (local && own.includes(local)) return { name: local, layer: "scenario" };
  if (parseName(name).scope !== null) return null;
  if (kind === "type" && !(def.uses ?? []).includes(name)) return null;
  if (kind === "metric" && (def.metrics ?? []).some((m) => isMetricReuse(m) && m.reuse === name)) return { name, layer: "core" };
  return namesOf(scope.core, kind).includes(name) ? { name, layer: "core" } : null;
}

/** 找到类型定义（场景里引用公共类型时返回公共本体的定义） */
export function findType(def: OntologyDef, scope: NameScope, name: string) {
  const r = resolveName(def, scope, name, "type");
  if (!r) return undefined;
  const src = r.layer === scope.layer ? def : scope.core;
  return src?.types.find((t) => t.name === r.name);
}
