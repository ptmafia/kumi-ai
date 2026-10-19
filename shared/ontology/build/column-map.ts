/**
 * 「列 → 属性」的映射建议（计划 M2-3；§F.2 上传导入复用）：输入一张表（readTable 的结果）和目标对象类型，
 * 给每一列打分排出候选属性，附理由；再挑出类型对不上、像个人信息、必填没对上的地方。全部确定性：
 * - 名字：和属性的名字 / 标题 / 同义词一样（1.0）；内置三语同义词表里是同一个意思（0.85）；列名里含有属性标题（0.7）。
 *   「含有」对拉丁字母按整词比（「Tienda」不含「end」、「Hotel」不含「tel」，审计 #156），中日文这类不用空格分词的文字按子串；
 *   导入时模型给的 mapping 优先，这里的建议只在没给时用；
 * - 类型：画像出来的类型和属性类型合得上加一点，合不上大幅扣分并写进 typeConflicts；
 * - 取值：单选属性看有多少值能对上选项（平台名认 Facebook / FB / Meta 这类别名）；唯一 / 主键属性要求列里没有重复；
 * - 一列只对一个属性、一个属性只对一列：按得分从高到低分配，低于 0.5 的不建议。
 * 搭建模式在这个基础上补充判断（受限词表里选），用户在映射预览里确认后才导入。
 * 理由与问题都是 msg() 源文案 + 参数，三语字典在 shared/i18n/locales/{en,ja}/ontology.ts。
 */
import { msg } from "../../i18n/index.ts";
import type { MetricDef, ObjectTypeDef, OntologyDef, PiiLevel, PropertyDef, PropertyType } from "../types.ts";
import { isMetricReuse } from "../types.ts";
import type { SelectOption } from "../../tables.ts";
import { kindWord, normalizeHeader, profileTable, type BuildNote, type ColumnProfile, type PiiGuess, type TableProfile, type ValueKind } from "./profile.ts";
import type { Cell } from "./values.ts";
import { optionFromMap } from "./column-decl.ts";
import { fold } from "../../text/fold.ts";

/** 映射的目标：对象类型的属性，或周报核对用的指标 / 维度 */
export type MappingCandidate = {
  /** 属性名 / 指标名 / 维度名 */
  id: string;
  title: string;
  synonyms?: string[];
  description?: string;
  /** 期望的值类型（指标按 format 换算） */
  type?: PropertyType;
  options?: SelectOption[];
  unique?: boolean;
  required?: boolean;
  pii?: PiiLevel;
  /** metric：指标；dimension：指标的分组方式；property：对象类型的属性 */
  kind: "property" | "metric" | "dimension";
  /** 指标的格式（周报核对时决定能不能加总） */
  format?: MetricDef["format"];
};

export type ColumnCandidate = { id: string; title: string; score: number; reasons: BuildNote[] };

export type ColumnSuggestion = {
  column: string;
  kind: ValueKind;
  propertyType: PropertyType | null;
  /** 得分从高到低，最多 3 个（≥ 0.3） */
  candidates: ColumnCandidate[];
  /** 建议对上的属性（得分 ≥ 0.5、没被得分更高的列占用）；拿不准时为 null 并在 conflicts 里写明 */
  suggested: string | null;
  score: number;
  /** 这一列对建议属性的问题（类型、重复、个人信息、选项） */
  conflicts: BuildNote[];
  pii?: PiiGuess;
  /** 这次没能确认是不是个人信息（画像的 piiUnverified）：导入前要所有者同意 */
  piiUnverified?: true;
  /** 画像的说明（类型、空值、合计行……） */
  notes: BuildNote[];
  samples?: string[];
};

/**
 * code（checkMapping 给）：哪一类问题——unknown_column / unknown_property / duplicate / required，或者列对属性的
 * type / options / unique / pii / empty。上传导入（§F.2）按它区分：unique / options 只影响个别行，逐行校验时拦下那几行即可，不挡整次导入。
 */
export type MappingProblem = { column?: string; property?: string; note: BuildNote; severity?: "error" | "warn"; code?: MappingProblemCode };
export type MappingProblemCode = "unknown_column" | "unknown_property" | "duplicate" | "required" | "type" | "options" | "unique" | "pii" | "empty" | "number_format";
/** 只影响个别行的问题（逐行校验会拦下那几行）：上传导入不因它们挡住整次导入 */
export const ROW_LEVEL_PROBLEMS: readonly MappingProblemCode[] = ["options", "unique"];

export type MappingSuggestion = {
  /** 目标类型名（周报核对时是 "report"） */
  target: string;
  rows: number;
  totalRows: number[];
  columns: ColumnSuggestion[];
  /** 建议的映射：列 → 属性 */
  mapping: Record<string, string>;
  /** 必填 / 主键属性没对上列 */
  missingRequired: MappingProblem[];
  /** 建议的映射里类型对不上（整列或部分值） */
  typeConflicts: MappingProblem[];
  /** 看起来像个人信息的列（导入前要所有者确认；敏感信息不能导入） */
  piiColumns: (MappingProblem & { level: PiiGuess["level"] })[];
  notes: BuildNote[];
  profile: TableProfile;
};

type Table = { columns: string[]; rows: Record<string, Cell>[] };

// ---------------------------------------------------------------- 三语同义词表

/** 一个概念的各种叫法（规范化后比较：小写、去空白分隔符与括号单位） */
const CONCEPTS: Record<string, string[]> = {
  spend: ["spend", "cost", "adspend", "amountspent", "spent", "花费", "消耗", "广告花费", "投放花费", "广告费", "投放金额", "広告費", "費用", "消化金額", "コスト", "広告費用"],
  conversion_value: ["conversionvalue", "convvalue", "purchasevalue", "conversionsvalue", "转化价值", "转化金额", "コンバージョン値", "cv値", "購入値"],
  revenue: ["revenue", "sales", "gmv", "netsales", "totalsales", "收入", "销售额", "营收", "成交额", "成交金额", "订单金额", "实付金额", "売上", "売上高", "売上金額"],
  orders: ["orders", "ordercount", "purchases", "订单", "订单数", "订单量", "单量", "成交单数", "注文", "注文数", "受注数", "購入数"],
  roas: ["roas", "投产比", "投产", "广告支出回报", "广告回报率", "广告投资回报率"],
  cac: ["cac", "cpa", "获客成本", "新客成本", "单客成本", "獲得単価", "顧客獲得単価", "顧客獲得コスト"],
  new_customers: ["newcustomers", "newbuyers", "新客", "新客数", "新顾客", "新客户", "新規顧客", "新規顧客数", "新規"],
  returning_customers: ["returningcustomers", "repeatcustomers", "复购客户", "复购客户数", "老客", "老客数", "リピーター", "リピート顧客"],
  repeat_rate: ["repeatrate", "复购率", "回购率", "リピート率"],
  sessions: ["sessions", "visits", "会话", "会话数", "访问", "访问次数", "访问量", "セッション", "セッション数", "訪問数"],
  clicks: ["clicks", "点击", "点击数", "点击量", "クリック", "クリック数"],
  impressions: ["impressions", "展示", "展示数", "展现", "曝光", "インプレッション", "表示回数"],
  date: ["date", "day", "日期", "日付", "日", "天", "时间", "期间", "期間", "week", "周", "週", "月份", "month", "年月日"],
  platform: ["platform", "channel", "渠道", "平台", "媒体", "媒介", "投放渠道", "投放平台", "广告平台", "チャネル", "媒体名", "プラットフォーム"],
  campaign: ["campaign", "campaignname", "广告活动", "广告活动名称", "活动名称", "广告系列", "推广计划", "キャンペーン", "キャンペーン名"],
  campaign_id: ["campaignid", "活动id", "广告活动id", "广告活动编号", "キャンペーンid"],
  marketing_initiative: ["initiative", "marketinginitiative", "promotion", "营销活动", "大促", "促销活动", "施策", "プロモーション", "販促"],
  budget: ["budget", "预算", "予算"],
  start_date: ["startdate", "start", "开始日期", "开始", "开始时间", "開始日", "開始"],
  end_date: ["enddate", "end", "结束日期", "结束", "结束时间", "終了日", "終了"],
  code: ["code", "编号", "代码", "编码", "コード", "番号"],
  name: ["name", "title", "名称", "名字", "标题", "名前", "名称"],
  currency: ["currency", "币种", "货币", "通貨"],
  email: ["email", "mail", "emailaddress", "邮箱", "电子邮件", "邮件", "メール", "メールアドレス"],
  phone: ["phone", "mobile", "tel", "手机", "手机号", "电话", "電話", "電話番号", "携帯"],
  customer_id: ["customerid", "客户id", "客户编号", "会员id", "顧客id", "顧客番号", "会員id"],
  order_id: ["orderid", "ordernumber", "订单号", "订单编号", "注文番号", "注文id"],
  status: ["status", "状态", "ステータス", "状態"],
  owner: ["owner", "负责人", "担当", "担当者"],
};

const CONCEPT_OF = new Map<string, string>();
for (const [c, words] of Object.entries(CONCEPTS)) for (const w of words) CONCEPT_OF.set(normalizeHeader(w), c);

/** 名字拆成词：先拆驼峰、去掉括号里的单位，fold 后按非字母数字切开，拉丁字母和别的文字、数字之间也切开 */
function wordsOfName(name: string): string[] {
  const s = fold(name.normalize("NFKC").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[（(【[][^）)】\]]*[）)】\]]/g, " "));
  return s.match(/\p{Script=Latin}+|\p{N}+|[^\p{Script=Latin}\p{N}\s\p{P}\p{S}]+/gu) ?? [];
}
const LATIN_WORD = /^[a-z0-9]+$/;

/**
 * 名字里含不含这个词（w 是 normalizeHeader 过的）：拉丁字母的词要是一个或几个相邻的整词连起来（「Amount Spent」含 amountspent、
 * 「Tienda」不含 end、「Hotel」不含 tel）；中日文等不用空格的文字按子串
 */
export function nameContains(name: string, w: string): boolean {
  if (!w) return false;
  if (!LATIN_WORD.test(w)) return normalizeHeader(name).includes(w);
  const toks = wordsOfName(name);
  for (let i = 0; i < toks.length; i++) {
    let acc = "";
    for (let j = i; j < toks.length && acc.length < w.length; j++) {
      acc += toks[j];
      if (acc === w) return true;
    }
  }
  return false;
}

/** 一个名字对应哪个概念：完全一样优先，其次「包含」（最长的词胜出，至少 2 个字；拉丁字母按整词） */
function conceptsOf(name: string, partial: boolean): string[] {
  const n = normalizeHeader(name);
  if (!n) return [];
  const exact = CONCEPT_OF.get(n);
  if (exact) return [exact];
  if (!partial) return [];
  let best: [string, number] | null = null;
  for (const [w, c] of CONCEPT_OF) if (w.length >= 2 && (!best || w.length > best[1]) && nameContains(name, w)) best = [c, w.length];
  return best ? [best[0]] : [];
}

/** 候选的概念：名字 / 标题 / 同义词整体对上的；再加上名字最后一段（spend_date → date）作为弱对应 */
function candidateConcepts(c: MappingCandidate): { strong: Set<string>; weak: Set<string> } {
  const strong = new Set<string>();
  for (const s of [c.id, c.title, ...(c.synonyms ?? [])]) for (const x of conceptsOf(s, false)) strong.add(x);
  const weak = new Set<string>();
  const parts = c.id.split(/[._]/).filter(Boolean);
  if (parts.length > 1) for (const x of conceptsOf(parts[parts.length - 1], false)) weak.add(x);
  for (const x of conceptsOf(c.title, true)) weak.add(x);
  return { strong, weak };
}

// ---------------------------------------------------------------- 类型是否合得上

const NUMERIC: ValueKind[] = ["number", "currency", "percent"];

/** good：合得上；ok：能读但不理想（例如数字当文字）；bad：合不上 */
export function typeFit(kind: ValueKind, want: PropertyType | undefined): "good" | "ok" | "bad" {
  if (!want || kind === "empty") return "ok";
  switch (want) {
    case "number":
    case "currency":
    case "percentage":
      return NUMERIC.includes(kind) ? "good" : "bad";
    case "date":
      return kind === "date" || kind === "date_range" ? "good" : kind === "datetime" ? "ok" : "bad";
    case "datetime":
      return kind === "datetime" || kind === "date" ? "good" : "bad";
    case "boolean":
      return kind === "boolean" ? "good" : "bad";
    case "email":
      return kind === "email" ? "good" : "bad";
    case "phone":
      return kind === "phone" ? "good" : kind === "number" ? "ok" : "bad";
    case "identifier":
      return kind === "text" || kind === "number" ? "good" : kind === "email" || kind === "phone" ? "ok" : "bad";
    case "single_select":
    case "multi_select":
      return kind === "text" || kind === "boolean" ? "good" : "ok";
    case "text":
    case "long_text":
      return kind === "text" || kind === "url" ? "good" : "ok";
    default:
      return "ok";
  }
}

const TYPE_WORD: Partial<Record<PropertyType, string>> = {
  number: msg("build::数字"),
  currency: msg("build::金额"),
  percentage: msg("build::百分比"),
  date: msg("build::日期"),
  datetime: msg("build::日期时间"),
  boolean: msg("build::是 / 否"),
  email: msg("build::邮箱"),
  phone: msg("build::电话"),
  identifier: msg("build::编号"),
  single_select: msg("build::选项"),
  multi_select: msg("build::选项"),
  text: msg("build::文字"),
  long_text: msg("build::文字"),
};
export const typeWord = (t: PropertyType | undefined) => (t && TYPE_WORD[t]) || msg("build::文字");

// ---------------------------------------------------------------- 选项

// i18n-ignore：平台名的快路（中英日写法）；别的写法（페이스북、구글、틱톡）由模型在导入的 columnRules[列].optionMap 里给，服务端核对目标是选项（审计 #126）
/** 平台选项的常见别名（渠道列里写 Facebook / FB / 抖音……） */
const OPTION_ALIASES: Record<string, string[]> = {
  meta: ["meta", "facebook", "fb", "instagram", "ig", "metaads", "facebookads"],
  google_ads: ["googleads", "google", "adwords", "谷歌", "グーグル", "googleadwords"],
  shopify: ["shopify"],
  ga4: ["ga4", "googleanalytics", "analytics"],
  ptengine: ["ptengine", "ptmind"],
  tiktok: ["tiktok", "抖音", "ティックトック"],
};

/**
 * 选项匹配：值或标题（规范化后）对上就返回选项的值；平台选项认常见别名。上传导入整理单选值也用它。
 * declared：模型声明的「原值 → 选项」（columnRules[列].optionMap，已核对目标是选项；目标写的是标题时换成值），先按它
 */
export function optionMatcher(options: SelectOption[], declared?: Record<string, string>): (v: string) => string | null {
  const map = new Map<string, string>();
  for (const o of options) {
    map.set(normalizeHeader(o.value), o.value);
    if (o.label) map.set(normalizeHeader(o.label), o.value);
    for (const a of OPTION_ALIASES[o.value] ?? []) map.set(normalizeHeader(a), o.value);
  }
  const valueOf = (t: string) => options.find((o) => o.value === t)?.value ?? options.find((o) => o.label === t)?.value ?? null;
  return (v) => {
    const d = optionFromMap(declared, v);
    return (d !== null ? valueOf(d) : null) ?? map.get(normalizeHeader(v)) ?? null;
  };
}

// ---------------------------------------------------------------- 打分

/** 一列对一个候选的问题：type = 类型 / 取值对不上；error 会挡住导入，warn 只提醒 */
type Conflict = { note: BuildNote; category: "type" | "options" | "unique" | "pii" | "empty"; severity: "error" | "warn" };
type Scored = { column: ColumnProfile; cand: MappingCandidate; score: number; reasons: BuildNote[]; conflicts: Conflict[] };

function distinctValues(table: Table, column: string, skip: Set<number>): string[] {
  const out = new Set<string>();
  table.rows.forEach((r, i) => {
    if (skip.has(i + 1)) return;
    const v = r[column];
    if (v !== null && v !== undefined && String(v).trim() !== "") out.add(String(v).trim());
  });
  return [...out];
}

/** 列名 → 模型声明的「原值 → 选项」（导入的 columnRules[列].optionMap） */
type OptionMaps = Record<string, Record<string, string> | undefined>;

/** force：名字对不上也照样检查类型与取值（检查给定映射时用） */
function scorePair(table: Table, totals: Set<number>, col: ColumnProfile, cand: MappingCandidate, force = false, optionMaps?: OptionMaps): Scored {
  const reasons: BuildNote[] = [];
  const conflicts: Conflict[] = [];
  const h = normalizeHeader(col.column.replace(/_\d+$/, (m) => (col.duplicateOf ? "" : m)));
  const title = cand.title || cand.id;
  let score = 0;
  const rawNames = [cand.id, cand.title, ...(cand.synonyms ?? [])].filter(Boolean);
  const names = rawNames.map(normalizeHeader);
  const { strong, weak } = candidateConcepts(cand);
  const colConcepts = conceptsOf(col.column, false);
  const colPartial = conceptsOf(col.column, true);
  if (h && names.slice(0, 2).includes(h)) (score = 1), reasons.push({ message: msg("列名和「{title}」一样"), params: { title } });
  else if (h && names.slice(2).includes(h)) (score = 0.95), reasons.push({ message: msg("列名是「{title}」的另一种叫法"), params: { title } });
  else if (colConcepts.some((c) => strong.has(c))) (score = 0.85), reasons.push({ message: msg("「{column}」和「{title}」是同一个意思"), params: { column: col.column, title } });
  else if (h.length >= 2 && rawNames.some((x) => normalizeHeader(x).length >= 2 && (nameContains(col.column, normalizeHeader(x)) || nameContains(x, h)))) (score = 0.7), reasons.push({ message: msg("列名里有「{title}」"), params: { title } });
  else if (colPartial.some((c) => strong.has(c) || weak.has(c))) (score = 0.6), reasons.push({ message: msg("「{column}」和「{title}」意思相近"), params: { column: col.column, title } });
  if (!score && !force) return { column: col, cand, score: 0, reasons, conflicts };

  // 类型
  // 按值认成编号 / 类别的整数列（画像里是文字）对数字属性：数照样读得出来，不算类型对不上（只是不理想）
  const codeAsNumber = col.roleBy === "values" && (col.role === "identifier" || col.role === "dimension") && (cand.type === "number" || cand.type === "currency" || cand.type === "percentage");
  // 没设日期格式的 Excel 日期序号（整列都在 1954–2119 的序号范围里）对日期属性：导入时按序号读成日期（coerceCell），不算对不上
  const serialAsDate = (cand.type === "date" || cand.type === "datetime") && col.kind === "number" && !!col.numeric && col.numeric.min >= 20000 && col.numeric.max <= 80000;
  const fit = codeAsNumber || serialAsDate ? "ok" : typeFit(col.kind, cand.type);
  const want = typeWord(cand.type);
  if (col.kind === "empty") {
    score *= 0.5;
    conflicts.push({ category: "empty", severity: "warn", note: { message: msg("「{column}」是空的，导入后「{title}」也是空的"), params: { column: col.column, title } } });
  } else if (fit === "good") {
    score = Math.min(1, score + 0.1);
    reasons.push({ message: msg("值是{kind}，和「{title}」要的类型一致"), params: { kind: kindWord(col.kind), title } });
  } else if (fit === "bad") {
    score *= 0.4;
    conflicts.push({ category: "type", severity: "error", note: { message: msg("「{column}」里是{kind}，「{title}」要的是{want}"), params: { column: col.column, kind: kindWord(col.kind), title, want } } });
  }
  if (fit !== "bad" && col.mismatched)
    conflicts.push({ category: "type", severity: "warn", note: { message: msg("「{column}」有 {n} 个值读不成{want}（第 {rows} 行），导入时这些格会空着"), params: { column: col.column, n: col.mismatched, want, rows: col.mismatchedRows.join("、") } } });

  // 选项
  if (cand.options?.length && col.kind !== "empty") {
    const match = optionMatcher(cand.options, optionMaps?.[col.column]);
    const values = distinctValues(table, col.column, totals);
    const hit = values.filter((v) => match(v) !== null);
    const share = values.length ? hit.length / values.length : 0;
    if (share >= 0.8) {
      score = Math.min(1, score + 0.05);
      reasons.push({ message: msg("{pct} 的值能对上「{title}」的选项"), params: { pct: `${Math.round(share * 100)}%`, title } });
    }
    if (hit.length < values.length) {
      const miss = values.filter((v) => match(v) === null);
      conflicts.push({ category: "options", severity: "error", note: { message: msg("「{column}」里有 {n} 种值不在「{title}」的选项里：{values}"), params: { column: col.column, n: miss.length, title, values: col.pii ? "***" : miss.slice(0, 3).join("、") + (miss.length > 3 ? "…" : "") } } });
      if (share < 0.5) score *= 0.6;
    }
  }
  // 唯一
  if (cand.unique && col.kind !== "empty" && !col.unique && col.count - col.nulls > 1) {
    score *= 0.7;
    conflicts.push({ category: "unique", severity: "error", note: { message: msg("「{column}」有重复的值，不能当「{title}」（每行要不同）"), params: { column: col.column, title } } });
  }
  // 个人信息
  if (col.pii && (!cand.pii || cand.pii === "none") && cand.kind === "property")
    conflicts.push({ category: "pii", severity: "warn", note: { message: msg("「{column}」看起来是个人信息，「{title}」没标成个人信息：导入后不会打码"), params: { column: col.column, title } } });
  return { column: col, cand, score: Math.round(score * 100) / 100, reasons, conflicts };
}

// ---------------------------------------------------------------- 候选

/** 对象类型 → 映射候选（停用的属性不算） */
export function propertyCandidates(t: Pick<ObjectTypeDef, "properties" | "primaryKey">): MappingCandidate[] {
  const pk = t.primaryKey ?? [];
  return (t.properties ?? [])
    .filter((p) => !p.retired)
    .map((p: PropertyDef) => ({
      id: p.name,
      title: p.title || p.name,
      ...(p.synonyms?.length ? { synonyms: p.synonyms } : {}),
      ...(p.description ? { description: p.description } : {}),
      type: p.type,
      ...(p.options?.length ? { options: p.options } : {}),
      ...(p.unique || (pk.length === 1 && pk[0] === p.name) ? { unique: true } : {}),
      ...(p.required || pk.includes(p.name) ? { required: true } : {}),
      ...(p.pii ? { pii: p.pii } : {}),
      kind: "property" as const,
    }));
}

const FORMAT_TYPE: Record<MetricDef["format"], PropertyType> = { currency: "currency", number: "number", percent: "percentage", ratio: "number" };

/**
 * 周报核对用的受限词表：指标（名字 / 标题 / 同义词）+ 指标的分组方式（日期、渠道、广告活动、营销活动……）。
 * 搭建模式提出的「周报列 → 候选」只能在这里面选。
 */
export function reportVocabulary(def: Pick<OntologyDef, "metrics" | "types" | "links" | "measures">): MappingCandidate[] {
  const out: MappingCandidate[] = [];
  const metrics = (def.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[];
  for (const m of metrics) out.push({ id: m.name, title: m.title || m.name, ...(m.synonyms?.length ? { synonyms: m.synonyms } : {}), description: m.description, type: FORMAT_TYPE[m.format] ?? "number", kind: "metric", format: m.format });
  const dims = new Set<string>();
  for (const m of metrics) for (const d of m.dimensions ?? []) dims.add(d);
  const types = def.types ?? [];
  for (const d of [...dims].sort()) {
    if (d === "date") {
      out.push({ id: "date", title: msg("build::日期"), type: "date", kind: "dimension" });
      continue;
    }
    const head = d.split(".")[0];
    const tail = d.split(".")[1];
    // 属性（platform）：取第一个有这个属性的度量类型
    const measureTypes = (def.measures ?? []).map((ms) => types.find((t) => t.name === ms.on)).filter(Boolean) as ObjectTypeDef[];
    const prop = !tail ? measureTypes.map((t) => t.properties.find((p) => p.name === d)).find(Boolean) : undefined;
    if (prop) {
      out.push({ id: d, title: prop.title || d, ...(prop.synonyms?.length ? { synonyms: prop.synonyms } : {}), type: prop.type, ...(prop.options?.length ? { options: prop.options } : {}), kind: "dimension" });
      continue;
    }
    const ty = types.find((t) => t.name === head) ?? types.find((t) => t.name === (def.links ?? []).find((l) => l.name === head)?.to);
    const tp = tail && ty ? ty.properties.find((p) => p.name === tail) : undefined;
    out.push({ id: d, title: tp ? `${ty!.title} · ${tp.title}` : ty?.title || d, ...(ty?.synonyms?.length && !tail ? { synonyms: ty.synonyms } : {}), type: tp?.type ?? "text", ...(tp?.options?.length ? { options: tp.options } : {}), kind: "dimension" });
  }
  return out;
}

// ---------------------------------------------------------------- 入口

/**
 * 给一张表的每一列提出映射候选（通用：上传导入用对象类型的属性，周报核对用 reportVocabulary）。
 * target 可以是对象类型（取它的属性）或者现成的候选列表。
 * o.samples：每列附前 N 个值（打码），只在会话里用；o.profile：已经算好的画像（不传就现算）。
 */
/** 像个人信息的列：对到没标个人信息的属性时如实写「按原样保存、Agent 能看到原值」（走查 11 S5：助手说只看打码值，实际明文） */
function piiNote(column: string, what: string, cand: MappingCandidate | undefined): BuildNote {
  if (cand && cand.kind === "property" && (!cand.pii || cand.pii === "none"))
    return { message: msg("「{column}」看起来是个人信息（{what}），但对应的「{title}」没标成个人信息：导入后按原样保存，界面和 Agent 都能看到原值；要打码，先把「{title}」标成个人信息"), params: { column, what, title: cand.title } };
  return { message: msg("「{column}」看起来是个人信息（{what}）：导入前要由工作空间所有者确认，Agent 只能看到打码后的值"), params: { column, what } };
}

/** 像个人信息、但建议对到的属性没标个人信息的列：导入后按原样保存、Agent 能看到原值（场景引用公共类型时先问用户要不要标，走查 11 S5） */
export function unmarkedPiiColumns(table: Table, target: Pick<ObjectTypeDef, "name" | "properties" | "primaryKey">, o: { profile?: TableProfile } = {}): { column: string; property: string; title: string }[] {
  const s = suggestColumnMapping(table, target, o.profile ? { profile: o.profile } : {});
  return s.piiColumns.flatMap((c) => {
    const col = c.column;
    if (c.level === "sensitive" || !col) return [];
    const p = target.properties.find((x) => !x.retired && x.name === s.mapping[col]);
    return p && (!p.pii || p.pii === "none") ? [{ column: col, property: p.name, title: p.title || p.name }] : [];
  });
}

export function suggestColumnMapping(
  table: Table,
  target: Pick<ObjectTypeDef, "name" | "properties" | "primaryKey"> | { name: string; candidates: MappingCandidate[] },
  o: { samples?: number; profile?: TableProfile; optionMaps?: OptionMaps } = {},
): MappingSuggestion {
  const cands = "candidates" in target ? target.candidates : propertyCandidates(target);
  const typeName = "candidates" in target ? "" : target.name;
  const profile = o.profile ?? profileTable(table, { samples: o.samples, typeName });
  const totals = new Set(profile.totalRows);
  const scored = profile.columns.map((c) => cands.map((cand) => scorePair(table, totals, c, cand, false, o.optionMaps)).filter((s) => s.score >= 0.3).sort((a, b) => b.score - a.score || a.cand.id.localeCompare(b.cand.id)));

  // 分配：得分从高到低，一列一个、一个属性一列；并列第一（差 < 0.05）的列拿不准，不建议
  const all = scored.flat().filter((s) => s.score >= 0.5).sort((a, b) => b.score - a.score || a.column.index - b.column.index);
  const usedCol = new Set<string>();
  const usedCand = new Set<string>();
  const mapping: Record<string, string> = {};
  const ambiguous = new Map<string, Scored[]>();
  for (const s of all) {
    if (usedCol.has(s.column.column) || usedCand.has(s.cand.id)) continue;
    const rivals = scored[s.column.index].filter((x) => x !== s && !usedCand.has(x.cand.id) && s.score - x.score < 0.05 && x.score >= 0.5);
    usedCol.add(s.column.column);
    if (rivals.length) {
      ambiguous.set(s.column.column, [s, ...rivals]);
      continue;
    }
    usedCand.add(s.cand.id);
    mapping[s.column.column] = s.cand.id;
  }

  const columns: ColumnSuggestion[] = profile.columns.map((c) => {
    const list = scored[c.index];
    const chosen = mapping[c.column] ? list.find((s) => s.cand.id === mapping[c.column])! : null;
    const conflicts = chosen ? chosen.conflicts.map((x) => x.note) : [];
    const amb = ambiguous.get(c.column);
    if (amb) conflicts.push({ message: msg("「{column}」可能是 {options}，拿不准，需要你选"), params: { column: c.column, options: amb.map((s) => `「${s.cand.title}」`).join(" / ") } });
    return {
      column: c.column,
      kind: c.kind,
      propertyType: c.propertyType,
      candidates: list.slice(0, 3).map((s) => ({ id: s.cand.id, title: s.cand.title, score: s.score, reasons: s.reasons })),
      suggested: chosen?.cand.id ?? null,
      score: chosen?.score ?? 0,
      conflicts,
      ...(c.pii ? { pii: c.pii } : {}),
      ...(c.piiUnverified ? { piiUnverified: true as const } : {}),
      notes: c.notes,
      ...(c.samples ? { samples: c.samples } : {}),
    };
  });

  const typeConflicts: MappingProblem[] = [];
  for (const col of columns) {
    if (!col.suggested) continue;
    const s = scored[profile.columns.find((c) => c.column === col.column)!.index].find((x) => x.cand.id === col.suggested)!;
    for (const x of s.conflicts) if (x.category === "type" || x.category === "options") typeConflicts.push({ column: col.column, property: col.suggested, note: x.note });
  }
  const mappedCands = new Set(Object.values(mapping));
  const missingRequired: MappingProblem[] = cands
    .filter((c) => c.required && !mappedCands.has(c.id))
    .map((c) => ({ property: c.id, note: { message: msg("「{title}」是必填的，表里没找到对应的列"), params: { title: c.title } } }));
  const piiColumns = profile.columns
    .filter((c) => c.pii)
    .map((c) => ({
      column: c.column,
      level: c.pii!.level,
      note:
        c.pii!.level === "sensitive"
          ? { message: msg("「{column}」看起来是{what}，本体不能存这类信息，导入时会跳过"), params: { column: c.column, what: c.pii!.what } }
          : piiNote(c.column, c.pii!.what, cands.find((x) => x.id === mapping[c.column])),
    }));
  const notes = [...profile.notes];
  const mapped = Object.keys(mapping).length;
  if (profile.columns.length) notes.push({ message: msg("{mapped} / {total} 列找到了对应的属性"), params: { mapped, total: profile.columns.length } });
  // 样例只放在 columns 里（会话里给人看），profile 里不重复带
  const bare: TableProfile = { ...profile, columns: profile.columns.map(({ samples: _s, ...c }) => c) };
  return { target: target.name, rows: profile.rows, totalRows: profile.totalRows, columns, mapping, missingRequired, typeConflicts, piiColumns, notes, profile: bare };
}

/**
 * 检查一份给定的映射（搭建模式或用户改过之后）：列和属性存在吗、类型合不合、必填齐不齐、个人信息。
 * 和 suggestColumnMapping 同一套判断，给「改完再预览」用。
 */
export function checkMapping(
  table: Table,
  target: Pick<ObjectTypeDef, "name" | "properties" | "primaryKey"> | { name: string; candidates: MappingCandidate[] },
  mapping: Record<string, string>,
  o: { profile?: TableProfile; optionMaps?: OptionMaps } = {},
): { ok: boolean; problems: MappingProblem[]; piiColumns: MappingSuggestion["piiColumns"] } {
  const cands = "candidates" in target ? target.candidates : propertyCandidates(target);
  const typeName = "candidates" in target ? "" : target.name;
  const profile = o.profile ?? profileTable(table, { typeName });
  const totals = new Set(profile.totalRows);
  const problems: MappingProblem[] = [];
  const seen = new Map<string, string>();
  for (const [column, id] of Object.entries(mapping)) {
    const col = profile.columns.find((c) => c.column === column);
    const cand = cands.find((c) => c.id === id);
    if (!col) {
      problems.push({ column, severity: "error", code: "unknown_column", note: { message: msg("表里没有「{column}」这一列"), params: { column } } });
      continue;
    }
    if (!cand) {
      problems.push({ column, property: id, severity: "error", code: "unknown_property", note: { message: msg("「{name}」不在可选的属性里"), params: { name: id } } });
      continue;
    }
    if (seen.has(id)) problems.push({ column, property: id, severity: "error", code: "duplicate", note: { message: msg("「{a}」和「{b}」都对到了「{title}」，只能留一列"), params: { a: seen.get(id)!, b: column, title: cand.title } } });
    seen.set(id, column);
    // 名字对不上不算问题（人可以决定）；类型、取值、唯一、个人信息照样检查
    for (const x of scorePair(table, totals, col, cand, true, o.optionMaps).conflicts) problems.push({ column, property: id, severity: x.severity, code: x.category, note: x.note });
  }
  const mapped = new Set(Object.entries(mapping).filter(([column]) => profile.columns.some((c) => c.column === column)).map(([, id]) => id));
  for (const c of cands) if (c.required && !mapped.has(c.id)) problems.push({ property: c.id, severity: "error", code: "required", note: { message: msg("「{title}」是必填的，表里没找到对应的列"), params: { title: c.title } } });
  const piiColumns = suggestColumnMapping(table, target, { profile, ...(o.optionMaps ? { optionMaps: o.optionMaps } : {}) }).piiColumns.filter((p) => p.column && p.column in mapping);
  const blocking = problems.some((p) => p.severity === "error");
  return { ok: !blocking, problems, piiColumns };
}
