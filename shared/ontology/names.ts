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

export type NameKind = "type" | "link" | "measure" | "metric" | "action" | "constraint" | "segment" | "guidance" | "groupingRule";
export type NameScope = { layer: Layer; slug: string; core?: OntologyDef | null };
export type Resolved = { name: string; layer: Layer };
/**
 * 统一的名字解析结果（走查 11 X2：读和写用同一套规则）。ok 时 name 是定义里实际存的写法（改 / 删时按它找）；
 * 找不到或有歧义时 candidates 是能写的名字（全名，带标题），给模型的退回文案直接列出来。
 */
export type RefResult = (Resolved & { ok: true }) | { ok: false; reason: "not_found" | "ambiguous"; name: string; candidates: string[] };

type Named = { name: string; title?: string };
function itemsOf(def: OntologyDef | null | undefined, kind: NameKind): Named[] {
  if (!def) return [];
  switch (kind) {
    case "type":
      return (def.types ?? []).map((t) => ({ name: t.name, title: t.title }));
    case "link":
      return (def.links ?? []).map((l) => ({ name: l.name, title: l.title }));
    case "measure":
      return (def.measures ?? []).map((m) => ({ name: m.name, title: m.title }));
    case "metric":
      return (def.metrics ?? []).filter((m) => !isMetricReuse(m)).map((m) => ({ name: metricKey(m), title: (m as { title?: string }).title }));
    case "action":
      return (def.actions ?? []).map((a) => ({ name: a.name, title: a.title }));
    case "constraint":
      return (def.constraints ?? []).map((c) => ({ name: c.name, title: (c as { title?: string }).title }));
    case "segment":
      return (def.segments ?? []).map((g) => ({ name: g.name, title: g.title }));
    case "guidance":
      return (def.guidance ?? []).map((g) => ({ name: g.name }));
    case "groupingRule":
      return (def.groupingRules ?? []).map((g) => ({ name: g.name }));
  }
}
const namesOf = (def: OntologyDef | null | undefined, kind: NameKind) => itemsOf(def, kind).map((x) => x.name);

/** 场景能用的公共本体的条目：类型要列进 uses；指标可以是 reuse 的或公共本体里有的；其余看公共本体里有没有 */
function coreItem(def: OntologyDef, scope: NameScope, kind: NameKind, name: string): boolean {
  if (kind === "type" && !(def.uses ?? []).includes(name)) return false;
  if (kind === "metric" && (def.metrics ?? []).some((m) => isMetricReuse(m) && m.reuse === name)) return true;
  return namesOf(scope.core, kind).includes(name);
}

/** 能写的名字（全名 + 标题）：自己的写全名，场景能用的公共本体的条目写公共本体里的名字。退回文案「可以写：…」用 */
export function refChoices(def: OntologyDef, scope: NameScope, kind: NameKind): string[] {
  const label = (n: string, title?: string) => (title && title !== n ? `${n}（${title}）` : n);
  const own = itemsOf(def, kind).map((x) => label(scopedName(scope.layer, scope.slug, x.name), x.title));
  if (scope.layer === "core") return own;
  const core = itemsOf(scope.core, kind)
    .filter((x) => coreItem(def, scope, kind, x.name))
    .map((x) => label(x.name, x.title));
  return [...new Set([...own, ...core])];
}

/**
 * 在一个本体里解析引用（统一规则；读工具、写工具、结构校验、structure-check 都走它）：
 * - 公共本体：只在自己里找；
 * - 场景：全名「slug.x」和短名「x」指同一个自己的条目（定义里存哪种写法都行）；
 *   短名、或者写成「slug.x」的公共本体条目，解析到场景能用的公共本体的条目（类型要已列进 uses，指标可以是 reuse 的）；
 * - 歧义：短名同时对上场景自己的类型和引用的公共本体类型时，不猜，返回 ambiguous 并列出两种写法。
 *   （度量 / 指标等场景自己的同名条目是有意覆盖公共本体的，自己的优先。）
 */
export function resolveRef(def: OntologyDef, scope: NameScope, name: string, kind: NameKind = "type"): RefResult {
  const miss = (reason: "not_found" | "ambiguous", candidates = refChoices(def, scope, kind)): RefResult => ({ ok: false, reason, name: String(name ?? ""), candidates });
  if (typeof name !== "string" || !name) return miss("not_found");
  const own = namesOf(def, kind);
  if (scope.layer === "core") return own.includes(name) ? { ok: true, name, layer: "core" } : miss("not_found");
  const { scope: prefix, local } = parseName(name);
  const want = prefix === null ? scopedName("scenario", scope.slug, name) : prefix === scope.slug ? name : null;
  const ownHit = own.includes(name) ? name : want ? own.find((n) => scopedName("scenario", scope.slug, n) === want) : undefined;
  // 公共本体条目：短名，或误加了本场景前缀的「slug.store」
  const coreName = prefix === null ? name : prefix === scope.slug ? local : null;
  const coreHit = coreName && coreItem(def, scope, kind, coreName) ? coreName : undefined;
  if (ownHit && coreHit && prefix === null && kind === "type") {
    const own1 = scopedName("scenario", scope.slug, ownHit);
    return miss("ambiguous", [`${own1}（场景自己的）`, `${coreHit}（引用的公共本体类型）`]);
  }
  if (ownHit) return { ok: true, name: ownHit, layer: "scenario" };
  if (coreHit) return { ok: true, name: coreHit, layer: "core" };
  return miss("not_found");
}

/** 兼容旧接口：解析不了（找不到或有歧义）返回 null */
export function resolveName(def: OntologyDef, scope: NameScope, name: string, kind: NameKind = "type"): Resolved | null {
  const r = resolveRef(def, scope, name, kind);
  return r.ok ? { name: r.name, layer: r.layer } : null;
}

/** 找到类型定义（场景里引用公共类型时返回公共本体的定义） */
export function findType(def: OntologyDef, scope: NameScope, name: string) {
  const r = resolveName(def, scope, name, "type");
  if (!r) return undefined;
  const src = r.layer === scope.layer ? def : scope.core;
  return src?.types.find((t) => t.name === r.name);
}

/** 退回文案：「x」找不到 / 有歧义，可以写哪些（给模型看的中文） */
export function refProblemText(r: Extract<RefResult, { ok: false }>, what: string): string {
  const list = r.candidates.slice(0, 30).join("、") || "（还没有）";
  return r.reason === "ambiguous" ? `${what}「${r.name}」有歧义，可能是：${list}。写全名区分` : `没有${what}「${r.name}」。可以写：${list}（全名、短名都行）`;
}

/**
 * 在一组全名（运行时 / 对象层的索引：公共本体原样，场景「slug.x」）里按统一规则找一个（走查 11 X2：读工具和写工具同一套）：
 * 1. 全名原样命中就是它（公共本体条目的全名就是短名）；
 * 2. 短名「x」→ 各场景的「slug.x」；误加了场景前缀的公共本体名「slug.store」→「store」；
 * 3. 都没有时按标题、同义词（titles 给了才比）。
 * 第 2、3 步对上不止一个时是歧义：不猜，返回候选（全名，带标题）。
 */
export function lookupKey<T>(map: ReadonlyMap<string, T>, name: string, titles?: (v: T) => (string | undefined)[]): RefResult {
  const label = (k: string) => {
    const t = titles?.(map.get(k) as T)?.[0];
    return t && t !== k ? `${k}（${t}）` : k;
  };
  const all = () => [...map.keys()].map(label);
  const n = typeof name === "string" ? name.trim() : "";
  if (!n) return { ok: false, reason: "not_found", name: String(name ?? ""), candidates: all() };
  if (map.has(n)) return { ok: true, name: n, layer: parseName(n).scope === null ? "core" : "scenario" };
  const slugs = new Set([...map.keys()].map((k) => parseName(k).scope).filter((s): s is string => !!s));
  const hits = new Set<string>();
  const { scope, local } = parseName(n);
  if (scope === null) for (const s of slugs) if (map.has(`${s}${SCOPE_SEP}${n}`)) hits.add(`${s}${SCOPE_SEP}${n}`);
  if (scope !== null && slugs.has(scope) && map.has(local) && parseName(local).scope === null) hits.add(local);
  if (!hits.size && titles) {
    const low = n.toLowerCase();
    for (const [k, v] of map) if (titles(v).some((x) => typeof x === "string" && x.trim().toLowerCase() === low)) hits.add(k);
  }
  if (hits.size === 1) {
    const k = [...hits][0];
    return { ok: true, name: k, layer: parseName(k).scope === null ? "core" : "scenario" };
  }
  return hits.size ? { ok: false, reason: "ambiguous", name: n, candidates: [...hits].map(label) } : { ok: false, reason: "not_found", name: n, candidates: all() };
}
