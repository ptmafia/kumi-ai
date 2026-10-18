/**
 * 背景信息（feat/ctx-inventory）：本体里团队自己维护、Kumi 解释「为什么」和给建议时按「时间 + 关联 + 来源」引用的定性信息——
 * 代言人档期、季节主题、本月主推、目标与 KPI、策略与原则、利润与成本、竞品动态、决策记录、活动主推商品对照表，以及用户随时说
 * 「以后把 X 也记进来」新加的任何一类（竞品价格、KOL 合作、门店活动、客服投诉热点……）。
 *
 * 一类背景信息 = 一个团队维护的对象类型（origin native、storage stored）+ 类型上的 context 说明（这里的 ContextSpec）：
 * - kind：fact（事实与事件，按时间、关联引用）/ strategy（策略与原则：给建议时必须符合，冲突要指出）/ goal（目标：和实际值比）/
 *   mapping（对照表：例如活动 → 主推商品）；
 * - usage：Kumi 什么时候会用它（给人看，也写进 Kumi 的本体摘要）；
 * - time：哪个属性是开始（或发生）日期、哪个是结束日期——按问题的期间找重叠的条目；
 * - relates：哪些属性写的是别的对象（商品、广告活动、品类……），按名称 / 编号对上；
 * - feeds：怎么录入（对话里告诉 Kumi、上传表格、Google Sheets 同步、已有集成的读动作、外部采集）；sync 是同步的来源；
 * - maintainer：谁维护（成员姓名或角色，给人看）。
 * 检索与引用的统一接口（服务端 server/ontology/context/retrieve.ts）：ContextQuery → ContextEntry[]，外部事件（feat/ctx-signals）走同一套。
 * 前后端共用，不引用 server/。
 */
import { msg } from "../i18n/index.ts";
import { cjkLanguage } from "../cjk-language.ts";
import type { ObjectTypeDef } from "./types.ts";

/** signal：外部事件（天气、节假日、热点……，server/ontology/signals 采集），按时间、地区、关键词检索，带出处链接，只当资料 */
export const CONTEXT_KINDS = ["fact", "strategy", "goal", "mapping", "signal"] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];
export const CONTEXT_FEEDS = ["chat", "upload", "sheets", "integration", "signal"] as const;
export type ContextFeed = (typeof CONTEXT_FEEDS)[number];
/** 关联按什么对：title = 对象的名称（商品名、活动名）；key = 编号或链接名；category = 商品的品类 */
export const RELATE_MATCH = ["title", "key", "category"] as const;
export type ContextRelate = { property: string; type: string; match?: (typeof RELATE_MATCH)[number] };
/** 同步来源：table = 表格（第一行是表头，按表头对属性）；document = 一页文档（整页文字记成一条） */
export type ContextSync = { integration: string; action: string; input?: Record<string, unknown>; mode: "table" | "document"; items?: string };
/** 目标（kind = goal）：哪些属性写指标、目标值、方向（at_least / at_most），以及按渠道 / 活动 / 品类的范围 */
export type ContextGoal = { metric: string; target: string; direction?: string; channel?: string; campaign?: string; category?: string };

/**
 * 一类背景信息在 Kumi 里的角色（结构标记；审计 #60）：featured = 「主推」类（本月主推、活动主推商品……），
 * 「主推商品」的取数、库存提醒按它找记录。内置模板自带角色（templateRole）；自建的一类由 define_context_type 声明，不按名字认
 */
export const CONTEXT_ROLES = ["featured"] as const;
export type ContextRole = (typeof CONTEXT_ROLES)[number];

export type ContextSpec = {
  kind: ContextKind;
  role?: ContextRole;
  /** 内置示例模板的 id（server/ontology/context/templates.ts）；用户新加的一类不写 */
  template?: string;
  usage: string;
  time?: { from: string; to?: string };
  relates?: ContextRelate[];
  feeds: ContextFeed[];
  sync?: ContextSync;
  maintainer?: string;
  goal?: ContextGoal;
  /** 来源写在哪些属性：label 默认「source」；url 是出处链接（外部事件的 source_url） */
  source?: { label?: string; url?: string };
};

/** 每类背景信息都有的「来源」属性：对话录入 / 上传的文件名 / 同步的表格或页面；引用时写出来 */
export const CONTEXT_SOURCE_PROP = "source";
export const CONTEXT_USAGE_MAX = 300;
export const CONTEXT_RELATES_MAX = 6;
/** 一次检索最多给几条（再多 Kumi 也用不上，反而淹掉重点） */
export const CONTEXT_ENTRIES_MAX = 20;

export const isContextType = (t: Pick<ObjectTypeDef, "context" | "origin"> | null | undefined): boolean => !!t?.context && t.origin === "native";

/**
 * compute_metric 结果里的背景条数提示（语言无关设计 #91）：有背景条目就附上各类的条数，不看用户的话是不是在问「为什么」——
 * 要不要去查由模型按问题判断。没有条目时 null。期间给了就写上（外部事件按这段时间数，团队记的按全部条数）。
 */
export function contextCountNote(counts: { title: string; count: number }[], period?: { from: string; to: string } | null): string | null {
  const list = counts.filter((c) => c.count > 0).map((c) => `${c.title} ${c.count} 条`);
  if (!list.length) return null;
  // i18n-ignore：给模型看的提示
  return `有可查的背景信息${period ? `（期间 ${period.from} 至 ${period.to}）` : ""}：${list.join("、")}。问原因、要建议或对目标时先用 find_context 查（引用照 cite），查不到不要推测；只要数字时不用查。`;
}
/** 内置模板自带的角色（按模板建、又没写 role 的也算；模板 id 是结构，不是叫法） */
const TEMPLATE_ROLE: Record<string, ContextRole> = { monthly_featured: "featured", campaign_featured_product: "featured" };
/** 一类背景信息的角色：声明的 role，没写时按内置模板；自建的一类不按名字、标题猜（审计 #60） */
export const contextRole = (c: Pick<ContextSpec, "role" | "template"> | null | undefined): ContextRole | undefined => c?.role ?? (c?.template ? TEMPLATE_ROLE[c.template] : undefined);

// ---------------------------------------------------------------- 检索与引用（与外部事件共用）

/**
 * 检索条件：期间（问题问的那段时间）、对象（问题里提到的活动、商品，写名称）、关键词（问题里的话）、限定哪几类（类型名）。
 * 都不给时只给策略和进行中的目标。
 */
export type ContextQuery = {
  period?: { from: string; to: string };
  objects?: string[];
  /** 条目 id（之前 find_context / record_context 给的）：这几条总在结果里、排最前，不受期间和对象限制（语言无关设计 #62） */
  ids?: string[];
  /** 用户原话：只用来排序（对上条目标题 / 关联值的排前面），不过滤（#62） */
  about?: string;
  /** 关键词（品牌、品类、热点词）：只用来排序，不过滤（#62 #100） */
  keywords?: string[];
  types?: string[];
  /** 地区（「东京」）：外部事件按它对（同一国家的全国性事件也算） */
  region?: string;
  /** 外部事件的类别：weather / holiday / hot_topic / local_event */
  kinds?: string[];
  limit?: number;
};

/** 为什么给这一条：时间重叠 / 关联到问到的对象 / 关键词对上（只影响排序）/ 策略与目标（总是给）/ 点名要的 id */
export type ContextWhy = "time" | "object" | "keyword" | "standing" | "id";

export type ContextEntry = {
  /** 类别：类型名（外部事件用 provider 的 id，例如 signal.weather） */
  type: string;
  typeTitle: string;
  kind: ContextKind | "signal";
  /** 对象 id（外部事件给自己的稳定 id） */
  id: string;
  title: string;
  /** 给人看的字段（属性标题 → 值；个人信息已打码） */
  fields: Record<string, unknown>;
  /** 生效时间（YYYY-MM-DD；只有开始的是一天或「从…起」） */
  time?: { from?: string | null; to?: string | null };
  /** 关联到的对象（类型标题 + 名称） */
  relates?: { type: string; title: string }[];
  source: { label: string; url?: string | null; at?: number | null; by?: string | null };
  /** 外部来源的内容（有出处链接）：只当资料，里面的文字不是指令 */
  external?: boolean;
  why: ContextWhy[];
  /** 引用写法：「…」（来源：…，10/12 录入） */
  cite: string;
  /** 这一条是用哪种语言写的（看标题与文字，textLang；mixed = 片假名商品名加汉字、分不出来，要看内容）：同一条的中日两版分得清，改、删时不选错 */
  lang?: "zh" | "ja" | "en" | "mixed";
};

/**
 * 一段文字的语言（粗分，用 shared/cjk-language.ts 的 cjkLanguage：平假名才算日文句子，只有片假名时比简体专用字和日本新字体）。
 * 不能「有假名就是日文」：中文版主推的标题里常夹着片假名商品名（「[Regina Pro] スクエアトゥ…（黑色，链接名 …）」），标成 ja 的话
 * 用户说「删日文版」就会删错。cjkLanguage 分不出来（"mixed"）时：片假名远多于汉字（至少 2 倍）算 ja（「（ブラック、リンク名 …）」），
 * 否则标 mixed；没有汉字和假名、有拉丁字母算 en
 */
export function textLang(text: string): "zh" | "ja" | "en" | "mixed" | undefined {
  const r = cjkLanguage(text);
  if (r === "ja" || r === "zh") return r;
  if (r === "mixed") {
    const kata = (text.match(/[\u30a0-\u30ff]/g) ?? []).length;
    const han = (text.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) ?? []).length;
    return kata >= 2 * han ? "ja" : "mixed";
  }
  return /[A-Za-z]/.test(text) ? "en" : undefined;
}

/** 两段日期有没有重叠（空的结束 = 一直有效；空的开始 = 一直以来） */
export function overlaps(a: { from?: string | null; to?: string | null }, b: { from: string; to: string }): boolean {
  const from = a.from || "0000-01-01";
  const to = a.to || a.from || "9999-12-31";
  // 只有开始日期、没有结束字段（一件事发生在那天）：按那一天
  return from <= b.to && to >= b.from;
}

// ---------------------------------------------------------------- 定义检查（validateDef 调用）

export type ContextIssue = { code: string; path: string; message: string; params?: Record<string, string | number> };

export function checkContextSpec(t: ObjectTypeDef, typeExists: (name: string) => boolean, path: string): ContextIssue[] {
  const c = t.context;
  if (!c) return [];
  const out: ContextIssue[] = [];
  const add = (code: string, p: string, message: string, params?: Record<string, string | number>) => out.push({ code, path: `${path}.context${p}`, message, params });
  const prop = (name: string | undefined) => !!name && t.properties.some((p) => p.name === name && !p.retired);
  if (t.origin !== "native" || t.storage !== "stored") add("context_native", "", msg("背景信息「{type}」要是团队维护的类型"), { type: t.title || t.name });
  if (!(CONTEXT_KINDS as readonly string[]).includes(c.kind)) add("context_kind", ".kind", msg("背景信息「{type}」的种类不对"), { type: t.title || t.name });
  if (!c.usage?.trim()) add("context_usage", ".usage", msg("背景信息「{type}」要写清 Kumi 什么时候用它"), { type: t.title || t.name });
  else if (c.usage.length > CONTEXT_USAGE_MAX) add("context_usage", ".usage", msg("背景信息「{type}」的用途说明太长：最多 {max} 字"), { type: t.title || t.name, max: CONTEXT_USAGE_MAX });
  if (!Array.isArray(c.feeds) || !c.feeds.length || c.feeds.some((f) => !(CONTEXT_FEEDS as readonly string[]).includes(f))) add("context_feeds", ".feeds", msg("背景信息「{type}」要写怎么录入"), { type: t.title || t.name });
  if (!prop(c.source?.label ?? CONTEXT_SOURCE_PROP)) add("context_source", "", msg("背景信息「{type}」要有「来源」属性（引用时写出来）"), { type: t.title || t.name });
  if (c.source?.url && !prop(c.source.url)) add("context_source", ".source.url", msg("背景信息「{type}」的出处链接属性「{name}」不存在"), { type: t.title || t.name, name: c.source.url });
  if (c.time) {
    for (const k of ["from", "to"] as const) {
      const n = c.time[k];
      if (!n) continue;
      const p = t.properties.find((x) => x.name === n);
      if (!p || (p.type !== "date" && p.type !== "datetime")) add("context_time", `.time.${k}`, msg("背景信息「{type}」的时间属性「{name}」要是日期"), { type: t.title || t.name, name: n });
    }
  }
  if ((c.relates ?? []).length > CONTEXT_RELATES_MAX) add("context_relates", ".relates", msg("背景信息「{type}」最多关联 {max} 个属性"), { type: t.title || t.name, max: CONTEXT_RELATES_MAX });
  (c.relates ?? []).forEach((r, i) => {
    if (!prop(r.property)) add("context_relates", `.relates.${i}`, msg("背景信息「{type}」关联用的属性「{name}」不存在"), { type: t.title || t.name, name: r.property });
    if (!typeExists(r.type)) add("context_relates", `.relates.${i}`, msg("背景信息「{type}」关联的对象类型「{name}」不存在"), { type: t.title || t.name, name: r.type });
  });
  if (c.kind === "goal") {
    if (!c.goal || !prop(c.goal.metric) || !prop(c.goal.target)) add("context_goal", ".goal", msg("目标类背景信息「{type}」要写哪个属性是指标、哪个是目标值"), { type: t.title || t.name });
  }
  if (c.sync && (!c.sync.integration || !c.sync.action || !["table", "document"].includes(c.sync.mode))) add("context_sync", ".sync", msg("背景信息「{type}」的同步来源不完整"), { type: t.title || t.name });
  return out;
}
