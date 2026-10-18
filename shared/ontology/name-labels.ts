/**
 * 本体的多语言叫法（语言无关设计 3.1「本体」行；计划 WP17，审计 #58 #61 #114 #138 #147 #150）。
 *
 * 本体里的名字多半只用团队自己的语言写（「金卡」「双 11」「ROAS（归因口径）」）。用户用别的语言问（「골드 회원」「광군제」「atribuido」）时，
 * 认叫法的快路（维度选项没筛选的提醒、场景名、触发词、同义词、快速通道的口径叫法、给模型的译名对照）以前只认中英日词表。
 * 现在本体发布后由模型把这些名字译成产品支持的语言，按版本存（server/ontology/name-labels.ts 生成与存取），快路按「原名 + 各语言叫法」认。
 * 叫法只用来认用户的话、给参考译名，不用来做别的决定：认不出时照旧交给模型（声明、提问卡）。
 *
 * 条目（ref，按本体里的本地名字）：
 * - metric:<指标名>        指标标题与同义词
 * - variant:<指标名>       口径名（variantLabel，「归因口径」）
 * - type:<类型名>          类型标题
 * - option:<类型名>.<属性名>:<值>  单选属性的选项（「金卡」）
 * - trigger:<触发词>       AI 指令 / 验证规则的触发词（「双11」）
 * - scenario               场景名（只在场景）
 * 纯函数，前后端共用，不引用 server/。
 */
import { isMetricReuse, type MetricDef, type OntologyDef } from "./types.ts";
import { isContextType } from "./context.ts";
import { normalizeText } from "./normalize-text.ts";
import { fold } from "../text/fold.ts";
import type { TermDict } from "./term-dictionary.ts";

/** 生成叫法的语言（产品支持的 11 种；不按工作空间猜语言——猜不准的时候宁可多几种） */
export const LABEL_LANGS = ["en", "zh", "ja", "ko", "es", "de", "fr", "pt", "th", "vi", "id"] as const;
export type LabelLang = (typeof LABEL_LANGS)[number];
/** 每种语言最多几个叫法（第一个是最常用的说法） */
export const LABELS_PER_LANG = 3;
/** 一套本体最多给多少个条目生成叫法（超出的按顺序截掉：指标、口径、场景、触发词在前，类型、选项在后） */
export const LABEL_ITEMS_MAX = 400;

/** 一个条目在各语言里的叫法 */
export type LabelSet = Partial<Record<string, string[]>>;
export type OntologyLabels = {
  langs: string[];
  at: number;
  items: Record<string, LabelSet>;
  /** 生成时的原文摘要（原文变了才重新生成那一条） */
  src: Record<string, string>;
  /** 有几批没译出来（之后再补） */
  incomplete?: boolean;
};

/** 要生成叫法的一个条目：原文（第一个是名字，后面是同义词） */
export type LabelSource = { ref: string; text: string[] };

const uniq = (xs: (string | undefined | null)[]) => [...new Set(xs.map((x) => (x ?? "").trim()).filter(Boolean))];

/** 一套本体里要生成叫法的条目（确定性顺序） */
export function labelSources(def: OntologyDef, unit: { layer: "core" | "scenario"; title?: string }): LabelSource[] {
  const out: LabelSource[] = [];
  if (unit.layer === "scenario" && unit.title?.trim()) out.push({ ref: "scenario", text: [unit.title.trim()] });
  for (const m of def.metrics ?? []) {
    if (isMetricReuse(m)) continue;
    const d = m as MetricDef;
    out.push({ ref: `metric:${d.name}`, text: uniq([d.title, ...(d.synonyms ?? [])]).slice(0, 4) });
    if (d.variantLabel?.trim()) out.push({ ref: `variant:${d.name}`, text: [d.variantLabel.trim()] });
  }
  const triggers = uniq([...(def.guidance ?? []).flatMap((g) => g.triggers ?? []), ...(def.constraints ?? []).flatMap((c) => c.triggers ?? [])]);
  for (const t of triggers) out.push({ ref: `trigger:${t}`, text: [t] });
  for (const t of def.types ?? []) {
    if (t.retired) continue;
    out.push({ ref: `type:${t.name}`, text: uniq([t.title, ...(t.synonyms ?? [])]).slice(0, 3) });
  }
  for (const t of def.types ?? []) {
    if (t.retired || isContextType(t)) continue;
    for (const p of t.properties ?? []) {
      if (p.retired || p.type !== "single_select" || (p.pii && p.pii !== "none")) continue;
      for (const o of (p.options ?? []).slice(0, 20)) {
        const name = (o.label || o.value || "").trim();
        if (name) out.push({ ref: `option:${t.name}.${p.name}:${o.value}`, text: [name] });
      }
    }
  }
  return out.slice(0, LABEL_ITEMS_MAX);
}

/** 原文摘要（条目的原文没变就沿用上一版的叫法） */
export const sourceKey = (s: LabelSource): string => s.text.join("\u0001");

/** 一个条目全部语言的叫法（去重；不含原文） */
export function labelNames(set: LabelSet | undefined): string[] {
  if (!set) return [];
  return uniq(Object.values(set).flatMap((xs) => xs ?? []));
}

/** 一个条目在某种语言里的第一个叫法（没有返回 undefined）；lang 按语言主干对（pt-BR → pt） */
export function labelIn(set: LabelSet | undefined, lang: string): string | undefined {
  if (!set) return undefined;
  const base = lang.toLowerCase().split(/[-_]/)[0];
  return (set[lang] ?? set[base])?.find((x) => !!x?.trim())?.trim();
}

/** 模型返回的叫法清洗：只留认得的条目与语言、字符串、每种语言最多 LABELS_PER_LANG 个、每个最多 60 字 */
/**
 * 模型回的 JSON（第一个 { 到最后一个 }）；末尾多了右括号时（实测长回复偶尔多一个）逐个去掉再读，最多 3 个。读不出来抛错（这一批照用原文、之后再补）
 */
export function parseModelJson(text: string): Record<string, unknown> {
  let body = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  for (let i = 0; ; i++) {
    try {
      return JSON.parse(body) as Record<string, unknown>;
    } catch (e) {
      if (i >= 3 || !body.endsWith("}}")) throw e;
      body = body.slice(0, -1);
    }
  }
}

/** o.max：每个叫法最多几个字（默认 60；场景说明的英文一句用更长的上限，WP16：截到 60 字会丢掉活动日期） */
export function cleanLabels(raw: unknown, refs: Set<string>, langs: readonly string[], o: { max?: number } = {}): Record<string, LabelSet> {
  const max = o.max ?? 60;
  const out: Record<string, LabelSet> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [ref, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!refs.has(ref) || !v || typeof v !== "object") continue;
    const set: LabelSet = {};
    for (const lang of langs) {
      const x = (v as Record<string, unknown>)[lang];
      const list = (Array.isArray(x) ? x : typeof x === "string" ? [x] : []).filter((s): s is string => typeof s === "string").map((s) => s.trim().slice(0, max)).filter(Boolean);
      if (list.length) set[lang] = [...new Set(list)].slice(0, LABELS_PER_LANG);
    }
    if (Object.keys(set).length) out[ref] = set;
  }
  return out;
}

/** 编好的整词正则（叫法多，每次取数都要比几百次） */
const WORD_RE = new Map<string, RegExp>();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * 一个叫法在这句话里出现了没有：只由拉丁字母、数字、空格、常见标点组成的按词首认（fold 后比：大小写、重音不论；「refund」认「refunds」，「sale」不认「wholesale」），
 * 其余（汉字、假名、谚文、泰文……词和词之间不一定有空格、助词连写）按规范化后的子串认；不到 2 个字不认
 */
export function nameIn(name: string, text: string, o: { /** 拉丁字母的叫法要整词（「Meta」不认「Metadata」） */ whole?: boolean } = {}): boolean {
  const raw = fold(name).trim();
  if (normalizeText(name).length < 2) return false;
  if (/^[\p{Script=Latin}\p{N}\s.'’&+-]+$/u.test(raw)) {
    const hay = fold(text);
    if (!hay.includes(raw[0])) return false;
    const key = `${o.whole ? 1 : 0}\u0000${raw}`;
    let re = WORD_RE.get(key);
    if (!re) {
      re = new RegExp(`(?<![\\p{L}\\p{N}])${esc(raw).replace(/\s+/g, "\\s*")}${o.whole ? "(?![\\p{L}\\p{N}])" : ""}`, "u");
      if (WORD_RE.size > 5000) WORD_RE.clear();
      WORD_RE.set(key, re);
    }
    return re.test(hay);
  }
  return normalizeText(text).includes(normalizeText(name));
}

// ---------------------------------------------------------------- 运行时查（按本体运行时的形状，只要用到的字段）

/** 场景说明的英文写法（意图判断的候选用，WP16）：条目名 */
export const DESCRIBE_REF = "describe:scenario";

/** 运行时里带叫法的单元（server/ontology/runtime.ts 的 RuntimeUnit） */
export type LabelledUnit = { id: string; layer: "core" | "scenario"; slug: string; def: Pick<OntologyDef, "types">; labels?: OntologyLabels | null };
export type LabelledRuntime = { core: LabelledUnit | null; scenarios: LabelledUnit[] };
type RtTypes = LabelledRuntime & { types: Map<string, { name: string; ontologyId: string }> };
type RtMetric = { ontologyId: string; def: { name: string } };

const unitById = (rt: LabelledRuntime, id: string): LabelledUnit | null => (rt.core?.id === id ? rt.core : (rt.scenarios?.find((s) => s.id === id) ?? null));
const localName = (u: LabelledUnit | null, full: string) => (u && u.layer === "scenario" && full.startsWith(`${u.slug}.`) && !(u.def.types ?? []).some((t) => t.name === full) ? full.slice(u.slug.length + 1) : full);

/** 指标的叫法（各语言） */
export function metricLabels(rt: LabelledRuntime, m: RtMetric): LabelSet | undefined {
  return unitById(rt, m.ontologyId)?.labels?.items[`metric:${m.def.name}`];
}
/** 口径名的叫法（各语言） */
export function variantLabels(rt: LabelledRuntime, m: RtMetric): LabelSet | undefined {
  return unitById(rt, m.ontologyId)?.labels?.items[`variant:${m.def.name}`];
}
/** 类型的叫法 */
export function typeLabels(rt: RtTypes, typeName: string): LabelSet | undefined {
  const t = rt.types.get(typeName);
  return t ? unitById(rt, t.ontologyId)?.labels?.items[`type:${t.name}`] : undefined;
}
/** 单选选项的叫法：类型（运行时全名）、属性、选项值 */
export function optionLabels(rt: RtTypes, typeName: string, prop: string, value: string): LabelSet | undefined {
  const t = rt.types.get(typeName);
  if (!t) return undefined;
  const u = unitById(rt, t.ontologyId);
  return u?.labels?.items[`option:${t.name}.${prop}:${value}`] ?? u?.labels?.items[`option:${localName(u, t.name)}.${prop}:${value}`];
}
/** 触发词的叫法（这个单元里的） */
export function triggerLabels(u: Pick<LabelledUnit, "labels">, trigger: string): LabelSet | undefined {
  return u.labels?.items[`trigger:${trigger.trim()}`];
}
/** 场景名的叫法 */
export function scenarioLabels(u: Pick<LabelledUnit, "labels">): LabelSet | undefined {
  return u.labels?.items.scenario;
}
/** 场景说明的英文写法（意图判断的候选用） */
export function scenarioDescriptionEn(u: Pick<LabelledUnit, "labels">): string | undefined {
  return u.labels?.items[DESCRIBE_REF]?.en?.[0];
}

/**
 * 给译名用的对照（term-dictionary 的 TermDict）：这个运行时里各单元条目的原名 → 某种语言的第一个叫法（审计 #150）。
 * 只取名字类条目（指标、口径、类型、选项、场景、触发词），不含场景说明
 */
export function termDict(rt: LabelledRuntime, lang: string): TermDict {
  const pairs: [string, string][] = [];
  const seen = new Set<string>();
  for (const u of [...(rt.core ? [rt.core] : []), ...(rt.scenarios ?? [])]) {
    const l = u.labels;
    if (!l) continue;
    for (const [ref, set] of Object.entries(l.items)) {
      if (ref === DESCRIBE_REF) continue;
      const source = (l.src[ref] ?? "").split("\u0001")[0]?.trim();
      const to = labelIn(set, lang);
      if (!source || !to || seen.has(source)) continue;
      seen.add(source);
      pairs.push([source, to]);
    }
  }
  return { lang, pairs };
}

/** 原名 + 全部语言的叫法（认用户的话用） */
export const namesWith = (original: (string | undefined)[], set: LabelSet | undefined): string[] => [...new Set([...original.map((x) => (x ?? "").trim()), ...labelNames(set)].filter(Boolean))];
