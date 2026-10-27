/**
 * 变更分类（计划 §A.7「classifyChange 规则」，设计 §3.7 / §3.8）：
 * - auto：加可选的非个人信息属性（名字与样本都不像个人信息）；加同义词；补空着的说明（≤ 300 字）；
 *   说明 / 验证规则只加了触发词（P1 E3）；
 *   单选属性加选项（只放宽）；加外键关系且两端类型都已发布。
 * - 收窄一律 review（Semantica 建议 4）：选项、关系端点、基数、同义词、触发词、来源映射收成旧集合的真子集，
 *   以及字段从有值改成空——上面的 auto 规则都只认「旧的全在、只多不少」，其余改动落到 review。
 * - owner：任何来源类型改成落盘（storage: stored）；团队维护的类型新增 contact / personal 属性；改 piiAccess。
 *   P0 里 owner 一律不能发布（同步与存储同意还没开放）；例外：所有者已同意保存的个人信息属性（上传导入的同意，
 *   onto_consents，计划 M2-10）不再归为 owner，按涉及个人信息归为 review。
 * - review：其余一律——指标、验证规则、动作、身份规则、分组规则、关系依据、个人信息分级、已有来源映射的改动、任何删除。
 */
import { sameJson } from "./hash.ts";
import { parseOwner } from "./diff.ts";
import { parseName } from "./names.ts";
import { isPhoneNumber, nationalIdOf } from "../pii-formats.ts";
import { isMetricReuse, type ChangeClass, type ChangeOp, type Layer, type LinkDef, type MetricDef, type ObjectTypeDef, type OntologyDef, type OwnerDef, type PiiLevel, type PropertyDef, type SourceBinding } from "./types.ts";

export const AUTO_DESCRIPTION_MAX = 300;

/** 名字里出现就当作个人信息的词（按下划线 / 驼峰拆开后整词匹配） */
const PII_TOKENS = new Set([
  "email", "mail", "phone", "mobile", "tel", "telephone", "cellphone", "address", "addr", "street", "zip", "zipcode", "postcode", "postal",
  "birthday", "birthdate", "dob", "openid", "unionid", "wechat", "weixin", "ssn", "passport", "idcard", "ip", "firstname", "lastname",
  "fullname", "nickname", "realname", "surname", "gender",
]);
const PII_PAIRS = [["first", "name"], ["last", "name"], ["full", "name"], ["real", "name"], ["nick", "name"], ["id", "card"], ["ip", "address"]];
// i18n-ignore：类型名是英文机器名，按它认「人」类类型（快路：命中即确定要评审；没命中时自动应用前再问决策服务 pii_columns）
const PERSON_TYPE = /(person|people|customer|contact|member|user|lead|buyer|recipient|subscriber|patient|employee)/;

function tokens(name: string): string[] {
  // 名字没写（形状不对的条目也会走到这里）：当成空，不抛错
  return String(name ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * 属性名像个人信息吗（typeName 用来判断裸的 name：在「人」类的类型上才算）。快路：命中即确定要评审；
 * 没命中不代表不是——自动应用前服务端再问决策服务（ClassifyOptions.piiLooks）。
 */
export function nameLooksPersonal(name: string, typeName = ""): boolean {
  const ts = tokens(name);
  if (ts.some((t) => PII_TOKENS.has(t))) return true;
  for (const [a, b] of PII_PAIRS) {
    const i = ts.indexOf(a);
    if (i >= 0 && ts[i + 1] === b) return true;
  }
  if (ts.includes("name")) {
    const owner = ts.filter((t) => t !== "name");
    if (owner.some((t) => PERSON_TYPE.test(t))) return true;
    if (owner.length === 0 && PERSON_TYPE.test(typeName.toLowerCase())) return true;
  }
  return false;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;

/** 样本值像个人信息吗（邮箱、电话、证件号；电话与证件号按结构认，shared/pii-formats.ts） */
export function samplesLookPersonal(samples: unknown[] | undefined): boolean {
  return (samples ?? []).some((s) => {
    if (typeof s !== "string") return false;
    const v = s.trim();
    return EMAIL.test(v) || isPhoneNumber(v) || nationalIdOf(v) !== null;
  });
}

const isPersonalPii = (p: PiiLevel | undefined) => p === "contact" || p === "personal";
const hasPii = (p: { pii?: PiiLevel } | undefined) => !!p?.pii && p.pii !== "none";

function samplesOf(c: ChangeOp): unknown[] | undefined {
  if (c.evidence?.samples) return c.evidence.samples;
  return Array.isArray(c.evidence?.preview) ? (c.evidence?.preview as unknown[]) : undefined;
}

/** 这条变更涉及个人信息（加带 pii 的属性、改 pii 分级、改 piiAccess……） */
export function touchesPii(c: ChangeOp): boolean {
  if (c.kind === "setting") return c.name === "piiAccess";
  if (c.kind === "property" || c.kind === "extension") {
    const v = c.value as PropertyDef | undefined;
    const b = c.before as PropertyDef | undefined;
    return hasPii(v) || hasPii(b) || (!!v && !!b && (v.pii ?? "none") !== (b.pii ?? "none"));
  }
  if (c.kind === "type") return [c.value, c.before].some((t) => (t as ObjectTypeDef | undefined)?.properties?.some(hasPii));
  return false;
}

/** 必须评审：指标、身份、分组、动作，以及涉及个人信息的；分群只有改、删要评审（新增确认即生效，P1 N1） */
export const mustReview = (c: ChangeOp) => (c.kind === "segment" ? c.op !== "add" : c.kind === "owner" ? !ownerOnlyAdds(c) : ["metric", "identity", "grouping", "action"].includes(c.group)) || touchesPii(c);

/**
 * 负责人（P1 N2）只新增：第一次给类型配负责人，或者只在规则末尾追加（属性、继承、已有规则都没变）。
 * 只影响通知发给谁和「我负责的」，不改口径 → 确认即生效；改、删要评审。
 */
export function ownerOnlyAdds(c: Pick<ChangeOp, "kind" | "op" | "value" | "before">): boolean {
  if (c.kind !== "owner" || c.op === "remove") return false;
  if (c.op === "add" || !c.before) return true;
  const a = c.before as OwnerDef;
  const b = (c.value ?? {}) as OwnerDef;
  if ((a.property ?? null) !== (b.property ?? null) || (a.byName ?? null) !== (b.byName ?? null) || (a.from ?? null) !== (b.from ?? null)) return false;
  const ar = a.rules ?? [];
  const br = b.rules ?? [];
  return br.length > ar.length && ar.every((r, i) => JSON.stringify(r) === JSON.stringify(br[i]));
}

/**
 * 分类的附加信息：
 * - piiConsented：所有者已同意保存的个人信息属性（onto_consents，计划 M2-10）——有同意的不再归为 owner（仍然必须评审）；
 * - piiLooks：服务端另外判出像个人信息、或这次没能确认的新属性（决策服务 pii_columns，server/ontology/pii-columns.ts piiLooksForAdds；
 *   计划 WP3 #104）——不自动应用，改为评审（只升不降：规则认出的照旧）。
 */
export type ClassifyOptions = { piiConsented?: (type: string, property: string) => boolean; piiLooks?: (type: string, property: string) => boolean };

export function classifyChange(c: ChangeOp, published: OntologyDef | null, layer: Layer, o: ClassifyOptions = {}): ChangeClass {
  const pubType = (name: string | undefined) => (name ? published?.types.find((t) => t.name === name) : undefined);
  const consented = (type: string | undefined, prop: string) => !!type && !!o.piiConsented?.(type, prop);

  // ── owner ──
  if (c.kind === "setting") return c.name === "piiAccess" ? "owner" : "review";
  if (c.kind === "type" && c.op !== "remove") {
    const v = c.value as Partial<ObjectTypeDef> | undefined;
    const origin = v?.origin ?? pubType(c.name)?.origin;
    if (origin === "source" && v?.storage === "stored") return "owner";
    if (c.op === "add" && origin === "native" && v?.properties?.some((p) => !p.retired && isPersonalPii(p.pii) && !consented(c.name, p.name))) return "owner";
  }
  if (c.kind === "property" && c.op !== "remove" && isPersonalPii((c.value as PropertyDef | undefined)?.pii)) {
    const t = pubType(c.type);
    if ((!t || t.origin === "native") && !consented(c.type, (c.value as PropertyDef).name)) return "owner";
  }
  if (c.kind === "extension" && c.op !== "remove" && isPersonalPii((c.value as PropertyDef | undefined)?.pii)) return "owner";

  // ── review：删除、必须评审的 ──
  if (c.op === "remove") return "review";
  // 背景信息（shared/ontology/context.ts）：新加一类团队维护的定性信息（没有个人信息，上面已经判过）只新增、不改任何口径，确认即生效
  if (c.kind === "type" && c.op === "add" && (c.value as ObjectTypeDef | undefined)?.context && (c.value as ObjectTypeDef).origin === "native") return "auto";
  // 分群（P1 N1）：新增只加不改口径，确认即生效；改、删会影响用到它的自动规则和应用，要评审
  if (c.kind === "segment") return c.op === "add" ? "auto" : "review";
  // 负责人（P1 N2）：新增负责人、只追加规则 → 确认即生效；改、删要评审
  if (c.kind === "owner") return ownerOnlyAdds(c) ? "auto" : "review";
  if (mustReview(c)) return "review";

  // ── auto ──
  switch (c.kind) {
    case "property":
    case "extension": {
      const p = c.value as PropertyDef | undefined;
      if (!p) return "review";
      if (c.op === "add") {
        const safe = !p.required && !p.unique && !p.transitions && !hasPii(p) && !nameLooksPersonal(p.name, c.type) && !samplesLookPersonal(samplesOf(c)) && !o.piiLooks?.(c.type ?? "", p.name);
        return safe ? "auto" : "review";
      }
      return c.kind === "property" && optionsOnlyWidened(c.before as PropertyDef | undefined, p) ? "auto" : "review";
    }
    case "synonym": {
      const before = (c.before as string[] | undefined) ?? [];
      const after = (c.value as string[] | undefined) ?? [];
      if (!before.every((s) => after.includes(s))) return "review";
      // 指标上新加的叫法正好是别的指标的标题主干（给 MER 加上「ROAS」）：这是把这个叫法定成团队口径（server/ontology/basis.ts teamBasis），
      // 全队的问答、首页、自动规则都会改按它算——要评审，不自动生效
      const owner = parseOwner(c.name);
      if (owner?.kind === "metric") {
        const fold = (x: string) => x.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
        const base = (t: string) => fold(/^(.*?)[（(][^（）()]+[）)]\s*$/.exec(t)?.[1] ?? t);
        const others = new Set((published?.metrics ?? []).filter((m) => !isMetricReuse(m) && (m as MetricDef).name !== owner.metric).map((m) => base((m as MetricDef).title ?? "")));
        if (after.filter((s) => !before.includes(s)).some((s) => fold(s).length >= 2 && others.has(fold(s)))) return "review";
      }
      return "auto";
    }
    case "description": {
      const v = typeof c.value === "string" ? c.value : "";
      const owner = parseOwner(c.name);
      return c.op === "add" && !c.before && v.length <= AUTO_DESCRIPTION_MAX && owner !== null ? "auto" : "review";
    }
    case "source":
      // 来源只是给新属性补了映射（已有的取值、入参、翻页都没变）：只新增，不改口径（检查变化、数据包更新，计划 M2-7）
      return c.op === "update" && mapOnlyExtended(c.before as SourceBinding | undefined, c.value as SourceBinding | undefined) ? "auto" : "review";
    case "guidance":
    case "constraint":
      // 只改了触发词（P1 E3）：和同义词同级，只影响什么时候提醒，不改口径
      return c.op === "update" && onlyTriggersChanged(c.before, c.value) ? "auto" : "review";
    case "link": {
      if (c.op !== "add") return "review";
      const l = c.value as LinkDef | undefined;
      if (!l || l.basis !== "foreign_key" || !l.foreignKey) return "review";
      return endpointPublished(l.from) && endpointPublished(l.to) ? "auto" : "review";
    }
    default:
      return "review";
  }

  function endpointPublished(name: string): boolean {
    if (!published) return false;
    if (published.types.some((t) => t.name === name || (layer === "scenario" && parseName(t.name).local === name))) return true;
    // 场景里引用的公共类型：公共本体总是用最新已发布版本，已引用（uses）即视为已发布
    return layer === "scenario" && (published.uses ?? []).includes(name);
  }
}

/** 说明 / 验证规则只是加了触发词（其余字段都没变；原有的触发词都还在——去掉、换掉、收窄要评审，Semantica 建议 4） */
function onlyTriggersChanged(before: unknown, after: unknown): boolean {
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return false;
  const { triggers: bt, ...br } = before as { triggers?: string[] };
  const { triggers: at, ...ar } = after as { triggers?: string[] };
  const next = new Set(at ?? []);
  return sameJson(br, ar) && !sameJson(bt ?? [], at ?? []) && (bt ?? []).every((x) => next.has(x));
}

/** 单选属性只是加了选项（其余都没变） */
function optionsOnlyWidened(before: PropertyDef | undefined, after: PropertyDef): boolean {
  if (!before || before.type !== "single_select" || after.type !== "single_select") return false;
  const { options: bo, ...br } = before;
  const { options: ao, ...ar } = after;
  if (!sameJson(br, ar)) return false;
  const values = new Set((ao ?? []).map((o) => o.value));
  const old = bo ?? [];
  return old.every((o) => values.has(o.value) && sameJson(o, (ao ?? []).find((x) => x.value === o.value))) && (ao ?? []).length > old.length;
}

/** 来源只多了映射键（已有的键、入参、翻页、过滤都没变；数据包版本号可以变） */
function mapOnlyExtended(before: SourceBinding | undefined, after: SourceBinding | undefined): boolean {
  if (!before || !after) return false;
  const { map: bm, pack: bp, ...br } = before;
  const { map: am, pack: ap, ...ar } = after;
  if (!sameJson(br, ar) || bp?.platform !== ap?.platform) return false;
  const added = Object.keys(am).filter((k) => !(k in bm));
  return added.length > 0 && Object.keys(bm).every((k) => k in am && sameJson(bm[k], am[k]));
}
