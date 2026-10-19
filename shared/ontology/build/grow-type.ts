/**
 * 没有模板时，从数据「长出」一个对象类型（计划 M2-11「从零搭建」）：一份上传的表格、资产库里的表格，或者集成里一个读动作的样本
 * → 新类型的变更集草案：属性与属性类型、主键（及候选）、标题属性、事件还是实体、个人信息标记、业务说明初稿、和已有类型的关系，
 * 以及每个判断的依据。全部确定性，不调模型：
 * - 列的画像、类型、个人信息复用 M2-3 的 profileTable；生成的映射再用 suggestColumnMapping / checkMapping 核一遍；
 * - 关系用 M2-3 的 scoreLinks 算覆盖率（这一列的值能对上对方主键的比例），够 50% 才提关系；
 * - 来源样本按 JSON Pointer 路径摊平（profile.ts 的 flattenRecord），map 就是路径；分页按响应里的字段名和动作参数名给建议。
 * 名字（属性名）只按一张常用词表和拉丁字母列名给初稿，搭建模式可以用 columns 改名、改标题、跳过；说明是初稿，助手按业务改写。
 * 列的含义不按列名猜（WP11）：编号按值的特征认（不重复、等长的整数，带前导 0 的数字），发生时间、某一周期的数、币种、空值写法、
 * 是 / 否写法由模型在 columns[] 里声明（role / periodGrain / currency / blankTokens / boolMap），服务端先按值核对（column-decl.ts）；
 * 两个日期列逐行「前 ≤ 后」是起止时间（不当发生时间）。只有「每一条的名字」保留中英日列名的快路（TITLE_LIKE），声明 role:"title" 优先。
 * 按出现频次与非空率定结构（Semantica 调研建议 5）：上传的表格少于 GROW_MIN_ROWS 行不单独建类型（不给变更，除非 allowFewRows）；
 * 团队维护类型的列全有值设必填、≥ 95% 只建议必填（设了必填，空着的那几行导入会被拒）；< 50% 设可选、说明里写明，不当名字、时间、关系用。
 * 说明文字按 locale 写进定义（定义里的说明是给人看的内容）。
 */
import { interpolate, msg, stripContext, translate, type Locale, type Params } from "../../i18n/index.ts";
import { applyMap } from "../map-expr.ts";
import { maskRecord } from "../pii.ts";
import { isDeclaredPii, maxPii, type ColumnPii } from "../../pii-columns.ts";
import type { DeclaredPiiLevel } from "../../declared/types.ts";
import { diffDefs } from "../diff.ts";
import { VAGUE_NAMES } from "../lint.ts";
import { AUTO_KEY, ONTO_NAME, emptyDef, type ChangeOp, type LinkDef, type ObjectTypeDef, type OntologyDef, type PageSpec, type PropertyDef, type PropertyType, type SourceBinding } from "../types.ts";
import { flattenRecord, kindWord, noteText, normalizeHeader, profileTable, type BuildNote, type ColumnProfile, type TableProfile } from "./profile.ts";
import { checkMapping, suggestColumnMapping, type MappingProblem } from "./column-map.ts";
import { scoreLinks, LOW_COVERAGE } from "./links-score.ts";
import { isBlankCell, parseDateLike, type Cell } from "./values.ts";
import { declaredForProfile, rulesOfDecls, type ColumnRules } from "./column-decl.ts";
import type { ColumnRole, PeriodGrain, TypeKind } from "../../declared/types.ts";
import type { BoolMap } from "./values.ts";
import { pinyin } from "pinyin-pro";

export type GrowColumn = {
  column: string;
  name?: string;
  title?: string;
  description?: string;
  skip?: boolean;
  /** 模型声明这一列是不是个人信息（只升不降：和规则、决策服务取更严的） */
  pii?: DeclaredPiiLevel;
  /** 列的角色（WP11；服务端已按值核对）：identifier / title / event_time / measure / dimension */
  role?: ColumnRole;
  /** 这一列是某一个周期的数（「本周发言数」）：周期多长 */
  periodGrain?: PeriodGrain;
  /** 金额的币种（ISO 4217） */
  currency?: string;
  /** 这一列里当「没填」的写法 */
  blankTokens?: string[];
  /** 是 / 否各是哪几个写法 */
  boolMap?: BoolMap;
};

/** 可以对上的已有类型：它的主键（只支持单个属性）和主键的值 */
export type LinkTarget = { type: string; title: string; key: string; keyTitle: string; primaryKey: string[]; values: Cell[] };

export type GrowInput = {
  /** 表格（上传的文件 / 资产库表格） */
  table?: { columns: string[]; rows: Record<string, Cell>[] };
  /** 平台样本记录（集成读动作的一页） */
  records?: unknown[];
  /** 类型名（英文小写、下划线），例如 influencer */
  name: string;
  /** 给人看的名字，例如「达人」 */
  title: string;
  description?: string;
  synonyms?: string[];
  /** 文件名或「集成 · 动作」，写进说明 */
  sourceLabel: string;
  locale: Locale;
  /** 金额列没写币种时用（本体设置的币种） */
  currency?: string;
  origin?: "native" | "source";
  /** 来源类型的绑定（集成 slug、动作、items、input、分页） */
  source?: { integration: string; action: string; items: string; input?: Record<string, unknown>; page?: PageSpec; id?: string };
  /** 改名、改标题、写说明、跳过某列 */
  columns?: GrowColumn[];
  /** 指定主键（列名，1–3 个） */
  primaryKey?: string[];
  linkTargets?: LinkTarget[];
  /** 生成变更集时对照的草稿（不传 = 空） */
  base?: OntologyDef;
  /** 表格行数少于 GROW_MIN_ROWS 时也照样建（用户确认要单独建） */
  allowFewRows?: boolean;
  /** 决策服务判的档位（列名 → 档位，server/ontology/pii-columns.ts）；和列名规则、columns[].pii 取更严的 */
  pii?: Record<string, ColumnPii>;
  /** 模型声明：每一行是长期存在的东西（entity）还是发生过的一件事（event）；不声明按结构定 */
  kind?: TypeKind;
  /** 模型声明的合计行（数据行号，从 1 开始，已经核对过） */
  totalRows?: number[];
  /** 工作空间所在地区（ISO 两位）：分不清日月顺序的日期按它读，电话按它先认 */
  region?: string;
};

/** 上传的表格少于几行不单独建类型 */
export const GROW_MIN_ROWS = 3;
/** 非空率到这个比例建议必填 */
export const GROW_REQUIRED_FILL = 0.95;
/** 非空率低于这个比例的列设为可选、不当名字 / 时间 / 关系用 */
export const GROW_SPARSE_FILL = 0.5;

export type GrownProperty = { column: string; property: string; title: string; type: PropertyType; pii?: "contact" | "personal"; key?: boolean; linkTo?: string; /** 非空率（0–1） */ fill: number; /** 非空率 < 50% */ sparse?: true; why: BuildNote[] };
export type GrownLink = { column: string; property: string; to: string; toTitle: string; coverage: number; matched: number; rows: number; why: BuildNote; link?: LinkDef };

export type GrowResult = {
  type: ObjectTypeDef;
  /** 列 → 属性（导入用；跳过的列为 null） */
  mapping: Record<string, string | null>;
  /** 用 M2-3 的 checkMapping 核过的问题（应为空） */
  mappingProblems: MappingProblem[];
  properties: GrownProperty[];
  skipped: { column: string; why: BuildNote }[];
  primaryKey: { properties: string[]; why: BuildNote; candidates: { columns: string[]; why: BuildNote }[] };
  kind: { kind: "entity" | "event"; timeProperty?: string; why: BuildNote };
  titleProperty: { property: string; why: BuildNote };
  links: GrownLink[];
  /** 表格行数太少，没给变更（Semantica 建议 5） */
  tooFew?: { rows: number; min: number };
  /** 变更集草案（对照 base；类型 + 关系），可以原样交给 save_ontology */
  changes: ChangeOp[];
  /** 来源样本按新映射取出的值（个人信息已打码；验证映射用，只在会话里） */
  mapped: Record<string, unknown>[];
  /** 导入时逐格用的声明（blankTokens / boolMap），发布后导入时原样带上 */
  columnRules: ColumnRules;
  /** 声明了 periodGrain 的属性：属性名 → 周期（保存时核对改名有没有丢掉周期） */
  periodProps: Record<string, PeriodGrain>;
  /** 属性名没有可用的拉丁字母、用了 field_N 的列 */
  unnamed: string[];
  profile: TableProfile;
  notes: BuildNote[];
  /**
   * 声明了 periodGrain 的列（某一个周期的数）、却没有日期列（真实模型走查 9：「本周发言数」长成了长期存在的东西，下周上传会覆盖）：
   * 要问用户加不加一个周期日期（每次上传填这周一 / 这个月 1 号），按周期一条一条存。
   */
  period?: {
    columns: string[];
    grain: "day" | "week" | "month";
    /**
     * 表里有日期列（每行是一件事，例如一篇内容的发布日期），这一列却是某一周期的数（真实模型走查 10：「本周新增关注」被模型直接改名成「新增关注」）：
     * 这一列是哪个周期的数（发布那一周、还是上传时的这一周）要问用户，不能静默改名。值是那个日期列的列名。
     */
    dated?: string;
  };
};

// ---------------------------------------------------------------- 属性名

/** 常用列名 → 属性名（中日英；按规范化后的列名整词匹配，再按包含的最长词匹配） */
const WORDS: [string, string][] = [
  ["昵称", "display_name"], ["名称", "name"], ["名字", "name"], ["标题", "title"], ["タイトル", "title"],
  ["平台", "platform"], ["渠道", "channel"], ["媒体", "media"],
  ["粉丝数", "followers"], ["粉丝", "followers"], ["フォロワー数", "followers"], ["フォロワー", "followers"],
  ["报价", "quote_price"], ["价格", "price"], ["単価", "unit_price"], ["价钱", "price"],
  ["联系人微信", "contact_wechat"], ["微信", "wechat"], ["联系人", "contact_name"], ["电话", "phone"], ["手机", "phone"], ["邮箱", "email"],
  ["达人", "influencer"], ["博主", "influencer"], ["kol", "influencer"], ["インフルエンサー", "influencer"],
  ["活动名称", "campaign_name"], ["活动", "campaign"], ["キャンペーン", "campaign"],
  ["发布日期", "publish_date"], ["发布时间", "published_at"], ["投稿日", "publish_date"], ["日期", "date"], ["日付", "date"], ["时间", "time"],
  ["开始日期", "start_date"], ["结束日期", "end_date"],
  ["曝光", "impressions"], ["曝光量", "impressions"], ["インプレッション", "impressions"], ["互动", "engagements"], ["互动量", "engagements"], ["エンゲージメント", "engagements"],
  ["点赞", "likes"], ["点赞数", "likes"], ["评论", "comments"], ["评论数", "comments"], ["收藏", "saves"], ["分享", "shares"], ["转发", "shares"],
  ["阅读", "views"], ["阅读量", "views"], ["浏览", "views"], ["播放", "plays"], ["播放量", "plays"], ["点击", "clicks"], ["转化", "conversions"],
  ["费用", "cost"], ["花费", "spend"], ["费用元", "cost"], ["金额", "amount"], ["预算", "budget"], ["予算", "budget"], ["收入", "revenue"], ["销售额", "sales"], ["売上", "sales"],
  ["订单数", "orders"], ["数量", "quantity"], ["编号", "code"], ["账号", "handle"], ["门店", "store"], ["店铺", "store"], ["店舗", "store"],
  ["城市", "city"], ["地区", "region"], ["备注", "note"], ["状态", "status"], ["类型", "category"], ["分类", "category"], ["链接", "url"],
  ["负责人", "owner_name"], ["品牌", "brand"], ["产品", "product"], ["商品", "product"], ["客户", "customer"], ["会员", "member"],
  ["社群", "community"], ["群名", "group_name"], ["成员数", "members"], ["人数", "people"],
  // 真实模型走查 9：门店、B2B 线索、私域社群的常见列（以前生成 field_1、field_6）
  ["公司", "company"], ["企业", "company"], ["阶段", "stage"], ["店长", "store_manager"], ["群主", "group_owner"], ["负责销售", "sales_owner"], ["销售", "sales"],
  ["开业", "opened"], ["预计", "expected"], ["成交", "deal"], ["创建", "created"], ["来源", "source"], ["到店人数", "visitors"], ["到店", "visit"],
  ["发言数", "messages"], ["发言", "messages"], ["下单数", "orders"], ["下单", "orders"], ["单数", "orders"], ["线索", "lead"], ["商机", "opportunity"],
  ["本周", "weekly"], ["本月", "monthly"], ["今日", "daily"], ["每周", "weekly"], ["每月", "monthly"], ["转化", "conversions"], ["客单价", "avg_order_value"],
  ["名", "name"], ["数", "count"], ["额", "amount"], ["率", "rate"], ["量", "volume"],
];
const WORD_MAP = new Map(WORDS.map(([k, v]) => [normalizeHeader(k), v]));
const WORDS_BY_LEN = [...WORD_MAP.entries()].sort((a, b) => b[0].length - a[0].length);

const HAN = /\p{Script=Han}/u;

/**
 * 不在词表里的中文列名：按词表从左到右切词（最长的先），每个词换成英文；词表里没有的汉字用拼音（真实模型走查 9：
 * 「公司」「阶段」生成了 field_1、field_6）。例如「预计成交日期」→ expected_deal_date，「核销码」→ hexiaoma。单字词（名、数、额……）只在后面没有别的字时当后缀用。
 */
function segmentName(n: string): string | null {
  const parts: string[] = [];
  let pinyinRun = "";
  const flush = () => {
    if (!pinyinRun) return;
    const py = (pinyin(pinyinRun, { toneType: "none", type: "array", v: true, nonZh: "removed" }) as string[]).join("");
    if (py) parts.push(py);
    pinyinRun = "";
  };
  let i = 0;
  while (i < n.length) {
    const rest = n.slice(i);
    const hit = WORDS_BY_LEN.find(([k]) => rest.startsWith(k) && (k.length >= 2 || (k.length === 1 && i > 0 && rest.length === 1)));
    if (hit) {
      flush();
      if (parts.at(-1) !== hit[1]) parts.push(hit[1]);
      i += hit[0].length;
      continue;
    }
    const ch = n[i];
    if (HAN.test(ch)) pinyinRun += ch;
    else {
      flush();
      const m = /^[a-z0-9]+/i.exec(rest);
      if (m) {
        parts.push(m[0].toLowerCase());
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  flush();
  const out = slug(parts.join("_"));
  return out && /^[a-z]/.test(out) ? out : out ? `c_${out}` : null;
}

/** 一个列名（或 JSON Pointer 路径）→ 属性名初稿；拿不准时返回 null */
function nameGuess(column: string): string | null {
  if (column.startsWith("/")) {
    const segs = column.split("/").slice(1).map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~")).filter((s) => !/^\d+$/.test(s));
    return slug(segs.join("_"));
  }
  const n = normalizeHeader(column);
  const hit = WORD_MAP.get(n);
  if (hit) return hit;
  // 拉丁字母（带重音的也算：Fecha de publicación → fecha_de_publicacion、Mã đơn hàng → ma_don_hang，审计 #152）
  const latin = latinOf(column);
  const ascii = slug(latin);
  if (ascii && /[a-z]/.test(ascii) && !/[^\x00-\x7f]/.test(latin)) return ascii;
  if (HAN.test(n)) return segmentName(n);
  for (const [k, v] of WORDS_BY_LEN) if (k.length >= 2 && n.includes(k)) return v;
  return ascii && /^[a-z]/.test(ascii) ? ascii : null;
}

/** 拉丁字母去掉重音（大小写保留，给 slug 拆驼峰）；别的文字原样 */
const latinOf = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[ßđĐøØłŁæÆœŒıħþ]/g, (c) => ({ ß: "ss", đ: "d", Đ: "D", ø: "o", Ø: "O", ł: "l", Ł: "L", æ: "ae", Æ: "AE", œ: "oe", Œ: "OE", ı: "i", ħ: "h", þ: "th" })[c] ?? c)
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC");

const slug = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

/** 列名 → 属性名（含糊的名字加前缀；没有可用的英文就是 field_N） */
export function propertyNameOf(column: string, index = 0): string {
  let n = nameGuess(column) ?? "";
  if (!n || !/^[a-z]/.test(n)) n = n ? `f_${n}` : `field_${index + 1}`;
  if (VAGUE_NAMES.has(n)) n = `record_${n}`;
  return n.slice(0, 40).replace(/_+$/, "");
}

// ---------------------------------------------------------------- 分页建议

export type PagingSuggestion = { page: PageSpec; why: BuildNote };

const CURSOR_RESP = /(next_?cursor|cursor|next_?page_?token|next_?token|page_?token|end_?cursor|after)$/i;
const HAS_MORE = /(has_?more|has_?next(_?page)?|more)$/i;
const PAGE_RESP = /(^|\/)(page|page_?no|page_?num|current_?page)$/i;
const TOTAL_RESP = /(^|\/)(total|total_?count|count|total_?results|total_?pages)$/i;
const CURSOR_IN = /^(cursor|after|page_?token|next_?token|continuation|start_?cursor)$/i;
const PAGE_IN = /^(page|page_?no|page_?num|page_?index)$/i;
const OFFSET_IN = /^(offset|skip|start)$/i;
const SIZE_IN = /^(page_?size|per_?page|limit|size|count|first|max_?results|num)$/i;

/**
 * 非标准动作的分页建议：envelope 是响应里除记录数组以外的字段（JSON Pointer → 值的类型），inputKeys 是动作参数名。
 * 游标（响应给下一页游标、参数里有 cursor）> 页码 > 偏移；都没有就只取第一页。
 */
export function suggestPaging(envelope: Record<string, string>, inputKeys: string[], input: Record<string, unknown> = {}): PagingSuggestion {
  const paths = Object.keys(envelope);
  const sizeKey = inputKeys.find((k) => SIZE_IN.test(k));
  const sizeVal = sizeKey ? Number(input[sizeKey]) : NaN;
  const size = sizeKey ? { size: { param: `/${sizeKey}`, value: Number.isFinite(sizeVal) && sizeVal > 0 ? sizeVal : 50 } } : {};
  const cursorIn = inputKeys.find((k) => CURSOR_IN.test(k));
  const cursorOut = paths.find((p) => CURSOR_RESP.test(p) && envelope[p] !== "boolean" && envelope[p] !== "number");
  const more = paths.find((p) => HAS_MORE.test(p) && envelope[p] === "boolean");
  if (cursorIn && cursorOut)
    return {
      page: { style: "cursor", param: `/${cursorIn}`, next: cursorOut, ...(more ? { hasNext: more } : {}), ...size },
      why: { message: msg("响应里有下一页的游标「{next}」，动作参数里有「{param}」：按游标翻页"), params: { next: cursorOut, param: cursorIn } },
    };
  const pageIn = inputKeys.find((k) => PAGE_IN.test(k));
  if (pageIn && (paths.some((p) => PAGE_RESP.test(p) || TOTAL_RESP.test(p)) || more))
    return { page: { style: "page", param: `/${pageIn}`, ...size }, why: { message: msg("动作参数里有页码「{param}」：按页码翻页，取到不满一页为止"), params: { param: pageIn } } };
  const offsetIn = inputKeys.find((k) => OFFSET_IN.test(k));
  const total = paths.find((p) => TOTAL_RESP.test(p) && envelope[p] === "number");
  if (offsetIn)
    return { page: { style: "offset", param: `/${offsetIn}`, ...(total ? { total } : {}), ...size }, why: { message: msg("动作参数里有偏移「{param}」：按偏移翻页"), params: { param: offsetIn } } };
  return { page: { style: "none", param: "" }, why: { message: msg("响应里看不出怎么翻页：只取第一页（一次最多一页的记录）") } };
}

/** 响应里除记录数组以外的字段：JSON Pointer → 值的类型（只看前三层） */
export function envelopeOf(data: unknown, items: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (v: unknown, path: string, depth: number) => {
    if (path === items) return;
    if (v === null) out[path] = "null";
    else if (Array.isArray(v)) out[path] = "array";
    else if (typeof v === "object") {
      if (depth >= 3) return;
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, `${path}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, depth + 1);
    } else if (path) out[path] = typeof v;
  };
  walk(data, "", 0);
  return out;
}

// ---------------------------------------------------------------- 长出类型

// i18n-ignore：「每一条的名字」的快路（中英日列名，审计 #153 保留）；声明 role:"title" 优先
const TITLE_LIKE = /(名称|昵称|名字|标题|名前|タイトル|^name$|_name$|title|nickname|handle)/i;
/** 接口字段名里的发生时间（created_at、publishedAt）：只用于平台样本的 JSON Pointer 路径 */
const MACHINE_TIME = /^[a-z0-9_]*_at$|^[a-z][a-zA-Z0-9]*At$/;
const DATE_TYPES = new Set<PropertyType>(["date", "datetime"]);
const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;

/** 已有类型（例如上一份上传的「达人名单」）作为关系的对方：取它的主键那一列的值 */
export function linkTargetFromTable(table: { columns: string[]; rows: Record<string, Cell>[] }, o: Omit<LinkTarget, "values"> & { column: string }): LinkTarget {
  const { column, ...rest } = o;
  return { ...rest, values: table.rows.map((r) => r[column] ?? null) };
}

/** 平台样本 → 表格（列 = JSON Pointer 路径；列表里的值不展开） */
function tableOfRecords(records: unknown[]): { table: { columns: string[]; rows: Record<string, Cell>[] }; arrays: string[] } {
  const flat = records.map((r) => flattenRecord(r));
  const columns: string[] = [];
  const arrays = new Set<string>();
  for (const r of flat)
    for (const k of Object.keys(r)) {
      if (/\/\d+(\/|$)/.test(k)) {
        arrays.add(k.replace(/\/\d+(\/.*)?$/, ""));
        continue;
      }
      if (!columns.includes(k) && columns.length < 120) columns.push(k);
    }
  return { table: { columns, rows: flat.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null]))) }, arrays: [...arrays] };
}

export function growType(input: GrowInput): GrowResult {
  const locale = input.locale;
  const tr = (m: string, p?: Params) => (locale === "zh" ? interpolate(stripContext(m), p) : translate(locale, m, p));
  const say = (n: BuildNote) => noteText(n, locale);
  const join = (parts: string[]) => parts.filter(Boolean).join(locale === "en" ? " " : "");
  const origin = input.origin ?? (input.records ? "source" : "native");
  const fromRecords = input.records ? tableOfRecords(input.records) : null;
  const table = fromRecords?.table ?? input.table ?? { columns: [], rows: [] };
  const overrides = new Map((input.columns ?? []).map((c) => [c.column, c]));
  // 个人信息：决策服务 ∪ 模型声明（画像里再和规则取更严的，只升不降）
  const pii: Record<string, ColumnPii> = { ...(input.pii ?? {}) };
  for (const c of input.columns ?? []) if (isDeclaredPii(c.pii)) pii[c.column] = maxPii(pii[c.column], c.pii);
  const declared = declaredForProfile(input.columns);
  const profile = profileTable(table, { samples: 3, typeName: input.name, ...(Object.keys(pii).length ? { pii } : {}), ...(Object.keys(declared).length ? { declared } : {}), ...(input.totalRows?.length ? { totalRows: input.totalRows } : {}), ...(input.region ? { region: input.region } : {}) });
  const skipped: GrowResult["skipped"] = [];
  const notes: BuildNote[] = [...profile.notes];
  for (const a of fromRecords?.arrays ?? []) notes.push({ message: msg("「{column}」是一组值（列表），先不放进来；要用的话告诉我取哪一个"), params: { column: a } });

  // 1. 要放进来的列
  const kept: { col: ColumnProfile; name: string; title: string }[] = [];
  const taken = new Set<string>();
  const unnamed: string[] = [];
  profile.columns.forEach((col, i) => {
    const ov = overrides.get(col.column);
    if (ov?.skip) return skipped.push({ column: col.column, why: { message: msg("按你的要求没放进来") } });
    if (col.kind === "empty") return skipped.push({ column: col.column, why: { message: msg("「{column}」全是空的，没放进来"), params: { column: col.column } } });
    if (col.pii?.level === "sensitive") return skipped.push({ column: col.column, why: { message: msg("「{column}」看起来是健康、宗教等敏感信息，本体不能存，没放进来"), params: { column: col.column } } });
    let name = ov?.name && ONTO_NAME.test(ov.name) ? ov.name : propertyNameOf(col.column, i);
    if (!ov?.name && /^field_\d+$/.test(name)) unnamed.push(col.column);
    for (let k = 2; taken.has(name); k++) name = `${name.slice(0, 37)}_${k}`;
    taken.add(name);
    const title = ov?.title?.trim() || (col.column.startsWith("/") ? col.column.split("/").filter(Boolean).pop()! : col.column).slice(0, 80);
    kept.push({ col, name, title });
  });
  const byColumn = new Map(kept.map((k) => [k.col.column, k]));
  const present = (k: { col: ColumnProfile }) => k.col.nulls === 0 && k.col.count > 0;
  const fillOf = (c: ColumnProfile) => (c.count > 0 ? Math.round(((c.count - c.nulls) / c.count) * 1e4) / 1e4 : 0);
  const sparse = (k: { col: ColumnProfile }) => fillOf(k.col) < GROW_SPARSE_FILL;

  // 2. 关系：每个对方类型找能对上它主键的列（覆盖率 ≥ 50% 才建）
  const links: GrownLink[] = [];
  const linkCols = new Map<string, LinkTarget>();
  for (const target of input.linkTargets ?? []) {
    let best: { k: (typeof kept)[number]; s: ReturnType<typeof scoreLinks> } | null = null;
    for (const k of kept) {
      if (k.col.pii || sparse(k) || ["date", "datetime", "currency", "percent", "boolean"].includes(k.col.kind) || linkCols.has(k.col.column)) continue;
      const s = scoreLinks(table.rows.map((r) => ({ v: r[k.col.column] ?? null })), "v", target.values.map((v) => ({ v })), "v", { normalize: { lower: true }, titles: { a: input.title, b: target.title, field: k.title } });
      if (s.matched > 0 && (!best || s.overall > best.s.overall)) best = { k, s };
    }
    if (!best) continue;
    const ok = best.s.overall >= LOW_COVERAGE && target.primaryKey.length === 1;
    const base = { column: best.k.col.column, property: best.k.name, to: target.type, toTitle: target.title, coverage: best.s.coverage, matched: best.s.matched, rows: best.s.rows };
    if (!ok) {
      links.push({ ...base, why: { message: msg("「{column}」和「{to}」的「{key}」只对上 {pct}，先不建关系"), params: { column: best.k.col.column, to: target.title, key: target.keyTitle, pct: pct(best.s.overall) } } });
      continue;
    }
    linkCols.set(best.k.col.column, target);
    const lname = slug(`${input.name}_${target.type}`).slice(0, 40);
    links.push({
      ...base,
      why: { message: msg("「{column}」的值有 {pct} 能对上「{to}」的「{key}」"), params: { column: best.k.col.column, pct: pct(best.s.overall), to: target.title, key: target.keyTitle } },
      link: {
        name: lname,
        from: input.name,
        to: target.type,
        title: tr(msg("link-verb::属于")),
        inverseTitle: tr(msg("link-verb::有")),
        cardinality: "many_to_one",
        basis: "foreign_key",
        foreignKey: { from: [best.k.name], to: target.primaryKey },
        description: tr(msg("每条「{from}」按「{column}」自动对应到一个「{to}」（{pct} 的行能对上，对不上的不算进「{to}」）。"), { from: input.title, column: best.k.title, to: target.title, pct: pct(best.s.overall) }),
      },
    });
  }

  // 3. 主键
  const colOf = (c: string) => byColumn.get(c) ?? kept.find((k) => k.name === c || k.col.column === c);
  // 编号：声明的 identifier，或按值的特征认出的（不重复、等长的整数，带前导 0 的数字；审计 #34，不看列名）
  const isCode = (k: (typeof kept)[number]) => k.col.role === "identifier";
  const isTitle = (k: (typeof kept)[number]) => (k.col.role === "title" && k.col.roleBy === "declared") || (k.col.roleBy !== "declared" && TITLE_LIKE.test(k.col.column));
  const keyable = (k: (typeof kept)[number]) => present(k) && !k.col.pii && !["currency", "percent", "boolean"].includes(k.col.kind) && (k.col.kind !== "number" || linkCols.has(k.col.column)) && !(k.col.role === "measure" && k.col.roleBy === "declared");
  const candidates: GrowResult["primaryKey"]["candidates"] = [];
  const singles = kept.filter((k) => keyable(k) && k.col.unique && !DATE_TYPES.has(k.col.propertyType as PropertyType));
  singles.sort((a, b) => Number(b.col.roleBy === "declared" && isCode(b)) - Number(a.col.roleBy === "declared" && isCode(a)) || Number(isCode(b)) - Number(isCode(a)) || Number(isTitle(b)) - Number(isTitle(a)));
  for (const k of singles.slice(0, 3)) candidates.push({ columns: [k.col.column], why: { message: msg("「{columns}」每一行都不一样、没有空值，用它区分每一条"), params: { columns: k.col.column } } });
  const uniqueTogether = (ks: (typeof kept)[number][]) => {
    const seen = new Set<string>();
    for (const r of table.rows) {
      if (Object.values(r).every((v) => isBlankCell(v))) continue;
      const key = ks.map((k) => String(r[k.col.column] ?? "").trim().toLowerCase()).join("\u0000");
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return seen.size >= 2;
  };
  if (!singles.length) {
    const pool = kept.filter((k) => keyable(k)).sort((a, b) => Number(linkCols.has(b.col.column)) - Number(linkCols.has(a.col.column)) || Number(DATE_TYPES.has(a.col.propertyType as PropertyType)) - Number(DATE_TYPES.has(b.col.propertyType as PropertyType)));
    outer: for (let size = 2; size <= 3; size++) {
      const pick = (start: number, acc: (typeof kept)[number][]): (typeof kept)[number][] | null => {
        if (acc.length === size) return uniqueTogether(acc) ? acc : null;
        for (let i = start; i < pool.length; i++) {
          const hit = pick(i + 1, [...acc, pool[i]]);
          if (hit) return hit;
        }
        return null;
      };
      const combo = pick(0, []);
      if (combo) {
        const columns = combo.map((k) => k.col.column);
        candidates.push({ columns, why: { message: msg("没有单独一列能区分每一条；「{columns}」合起来每行都不一样，用它们一起区分"), params: { columns: columns.join(" + ") } } });
        break outer;
      }
    }
  }
  let pkCols: (typeof kept)[number][] = [];
  let pkWhy: BuildNote;
  const asked = (input.primaryKey ?? []).map(colOf).filter((k): k is (typeof kept)[number] => !!k).slice(0, 3);
  if (asked.length) {
    pkCols = asked;
    pkWhy = { message: msg("按你的要求用「{columns}」区分每一条"), params: { columns: asked.map((k) => k.col.column).join(" + ") } };
  } else if (candidates.length) {
    pkCols = candidates[0].columns.map((c) => byColumn.get(c)!);
    pkWhy = candidates[0].why;
  } else if (origin === "native") {
    pkWhy = { message: msg("没有能区分每一条的列：每次导入都按新的一条加进去（同一份文件导两次会重复）") };
  } else {
    pkCols = kept.filter((k) => present(k) && !k.col.pii).slice(0, 1);
    pkWhy = { message: msg("样本里没有每行都不一样的字段，先用「{columns}」区分；取到更多数据后再核一次"), params: { columns: pkCols.map((k) => k.col.column).join(" + ") || "—" } };
  }
  // 发生时间（审计 #86，不看列名）：声明了 role:"event_time" 的列；没声明时按结构——两个日期列逐行「前 ≤ 后」是起止时间、不是发生时间，
  // 声明了 kind:"event"、或者没有单独一列能区分每一条时，剩下的第一个日期列是发生时间；声明了 kind:"entity" 就没有发生时间
  const dateCols = kept.filter((k) => DATE_TYPES.has(k.col.propertyType as PropertyType) && !k.col.pii && !sparse(k));
  const ranged = rangeColumns(table, dateCols.map((k) => k.col.column));
  const declaredTime = kept.find((k) => k.col.role === "event_time" && k.col.roleBy === "declared" && DATE_TYPES.has(k.col.propertyType as PropertyType));
  // 平台样本的字段名（created_at、published_at、postedAt）：接口里的命名约定（机器写法），和用户的语言无关
  const machineTime = origin === "source" ? dateCols.find((k) => !ranged.has(k.col.column) && MACHINE_TIME.test(k.col.column.split("/").pop() ?? "")) : undefined;
  const structuralTime = (pkLen: number) => machineTime ?? (input.kind === "event" || pkLen !== 1 ? dateCols.find((k) => !ranged.has(k.col.column)) : undefined);
  // 事件类数据：区分每一条要带上日期，不然下个月同名的活动会覆盖这一条（真实模型走查 10：门店活动的主键是「门店 + 活动名」）。
  // 用户指定的不改，只提醒；单独一列编号（活动编号、订单号）本身就能区分，不加
  const happened = input.kind === "entity" ? undefined : (declaredTime ?? structuralTime(pkCols.length));
  const idOnly = pkCols.length === 1 && isCode(pkCols[0]);
  if (happened && pkCols.length && !idOnly && !pkCols.includes(happened)) {
    // 单独一列就能区分的（线索的公司名）只提醒：别的类型要按这一列对上它，加了日期就对不上了
    if (asked.length || pkCols.length === 1) notes.push({ message: msg("「{columns}」里没有日期：同一个{title}换个日子再发生会覆盖上一条，建议把「{date}」也加进来区分每一条"), params: { columns: pkCols.map((k) => k.col.column).join(" + "), title: input.title, date: happened.col.column } });
    else if (pkCols.length < 3) {
      pkCols = [...pkCols, happened];
      pkWhy = { message: msg("「{columns}」合起来区分每一条：带上日期，同一个{title}换个日子再发生不会覆盖上一条"), params: { columns: pkCols.map((k) => k.col.column).join(" + "), title: input.title } };
    } else notes.push({ message: msg("「{columns}」里没有日期：同一个{title}换个日子再发生会覆盖上一条，建议把「{date}」也加进来区分每一条"), params: { columns: pkCols.map((k) => k.col.column).join(" + "), title: input.title, date: happened.col.column } });
  }
  const pkSet = new Set(pkCols.map((k) => k.name));
  const primaryKey = pkCols.length ? pkCols.map((k) => k.name) : [AUTO_KEY];

  // 4. 标题属性
  const titleCol =
    kept.find((k) => k.col.role === "title" && k.col.roleBy === "declared") ??
    kept.find((k) => isTitle(k) && !k.col.pii && !sparse(k) && !linkCols.has(k.col.column) && ["text", "url"].includes(k.col.kind)) ??
    pkCols.find((k) => k.col.kind === "text") ??
    kept.find((k) => k.col.kind === "text" && !k.col.pii && !sparse(k)) ??
    kept[0];
  const titleWhy: BuildNote = { message: msg("用「{column}」当每一条的名字"), params: { column: titleCol?.col.column ?? "—" } };

  // 5. 属性
  const properties: GrownProperty[] = [];
  const props: PropertyDef[] = kept.map((k) => {
    const c = k.col;
    let type: PropertyType = (c.propertyType ?? "text") as PropertyType;
    const target = linkCols.get(c.column);
    // 区分每一条的列、名字列、对应别的类型的列：不做成选项（以后来了新值也能导入）
    if (type === "single_select" && (pkSet.has(k.name) || target || k === titleCol)) type = "text";
    if (type === "identifier" && target) type = "text";
    const why: BuildNote[] = [...c.notes];
    const p: PropertyDef = { name: k.name, title: k.title, type };
    if (type === "single_select") {
      const vals = [...new Set(table.rows.map((r) => r[c.column]).filter((v) => !isBlankCell(v)).map((v) => String(v).trim()))].slice(0, 50);
      p.options = vals.map((v) => ({ value: v }));
    }
    if (type === "currency") {
      const cur = overrides.get(c.column)?.currency ?? c.numeric?.currencies[0] ?? (c.unit && /^[A-Z]{3}$/.test(c.unit) ? c.unit : input.currency);
      if (cur) p.currency = cur;
    }
    const pii = c.pii && c.pii.level !== "sensitive" ? c.pii.level : undefined;
    if (pii) p.pii = pii;
    // 非空率（Semantica 建议 5）：团队维护的类型全有值的设必填；≥ 95% 只建议；< 50% 可选
    const fill = fillOf(c);
    if ((pkSet.has(k.name) || k === titleCol || (origin === "native" && fill === 1)) && c.nulls === 0) p.required = true;
    else if (fill >= GROW_REQUIRED_FILL && fill < 1) why.push({ message: msg("「{column}」有 {pct} 的行有值：建议设为必填，先把空着的 {empty} 行补上"), params: { column: c.column, pct: pct(fill), empty: c.nulls } });
    if (fill < GROW_SPARSE_FILL) why.push({ message: msg("「{column}」只有 {pct} 的行有值：设为可选，不当名字、时间或关系用"), params: { column: c.column, pct: pct(fill) } });
    const kindText = type === "single_select" ? tr(msg("只有这几种取值：{options}"), { options: (p.options ?? []).map((o) => o.value).join(" / ") }) : (locale === "zh" ? stripContext(kindWord(c.kind)) : translate(locale, kindWord(c.kind))) + (type === "currency" && p.currency ? ` (${p.currency})` : "");
    const ov = overrides.get(c.column);
    p.description =
      ov?.description?.trim() ||
      join([
        origin === "source" ? tr(msg("取自「{column}」：{kind}。"), { column: c.column, kind: kindText }) : tr(msg("「{column}」列：{kind}。"), { column: c.column, kind: kindText }),
        pkSet.has(k.name) ? tr(msg("用它区分每一条。")) : "",
        target ? tr(msg("按它自动对应到「{to}」。"), { to: target.title }) : "",
        pii ? tr(msg("这是个人信息：要工作空间所有者同意后才能保存，Agent 只能看到打码后的值。")) : "",
        fill < GROW_SPARSE_FILL ? tr(msg("只有 {pct} 的行有值。"), { pct: pct(fill) }) : "",
      ]);
    if (pkSet.has(k.name)) why.push(pkWhy);
    if (target) why.push(links.find((l) => l.to === target.type)!.why);
    properties.push({ column: c.column, property: k.name, title: k.title, type, ...(pii ? { pii } : {}), ...(pkSet.has(k.name) ? { key: true } : {}), ...(target ? { linkTo: target.type } : {}), fill, ...(fill < GROW_SPARSE_FILL ? { sparse: true as const } : {}), why });
    return p;
  });

  // 6. 事件还是实体
  const dateProps = kept.filter((k) => DATE_TYPES.has(props.find((p) => p.name === k.name)!.type) && !k.col.pii && !sparse(k));
  const eventDate = input.kind === "entity" ? undefined : (declaredTime ?? structuralTime(pkCols.length));
  const kind: GrowResult["kind"] = eventDate
    ? { kind: "event", timeProperty: eventDate.name, why: { message: msg("有日期列「{column}」：每一条是一件发生过的事，按它算「上个月」这类时间"), params: { column: eventDate.col.column } } }
    : { kind: "entity", why: { message: dateProps.length ? msg("日期列只是起止时间：每一条是一个长期存在的东西") : msg("没有日期列：每一条是一个长期存在的东西") } };

  // 6b. 声明了 periodGrain 的列（某一个周期的数，审计 #66）：没有日期列时每次上传会覆盖上一次，提示加一个周期日期；
  // 有日期列时是哪个周期的数要问用户（不静默改名）
  const periodCols = kept.filter((k) => overrides.get(k.col.column)?.periodGrain && !DATE_TYPES.has(props.find((p) => p.name === k.name)!.type));
  const periodProps: Record<string, PeriodGrain> = Object.fromEntries(periodCols.map((k) => [k.name, overrides.get(k.col.column)!.periodGrain!]));
  let period: GrowResult["period"];
  if (periodCols.length) {
    const grain = overrides.get(periodCols[0].col.column)!.periodGrain!;
    const cols = periodCols.filter((k) => overrides.get(k.col.column)!.periodGrain === grain).map((k) => k.col.column);
    if (!dateProps.length) {
      period = { columns: cols, grain };
      notes.push({ message: msg("「{columns}」是某一个周期的数，表里没有日期：每次上传会覆盖上一次的数。要按周期存的话，加一个日期列（例如每次上传填这个周期第一天的日期）"), params: { columns: cols.join("」「") } });
    } else {
      const dated = (eventDate ?? dateProps[0]).col.column;
      period = { columns: cols, grain, dated };
      notes.push({ message: msg("「{columns}」是某一个周期的数，每行的日期是「{date}」：这个周期是哪一周 / 哪个月（跟着「{date}」，还是上传时的那一段）要先问清楚"), params: { columns: cols.join("」「"), date: dated } });
    }
  }

  // 7. 类型
  const rows = profile.rows;
  const typeDesc =
    input.description?.trim() ||
    join([
      origin === "source" ? tr(msg("{title}：实时取自「{source}」，不存副本。"), { title: input.title, source: input.sourceLabel }) : tr(msg("{title}：团队维护的数据，来自上传的「{file}」（{rows} 行）。"), { title: input.title, file: input.sourceLabel, rows }),
      kind.kind === "event" ? tr(msg("每一条是一件发生过的事，按「{time}」算时间。"), { time: eventDate!.title }) : "",
    ]);
  const type: ObjectTypeDef = {
    name: input.name,
    title: input.title,
    ...(input.synonyms?.length ? { synonyms: input.synonyms } : {}),
    description: typeDesc,
    kind: kind.kind,
    origin,
    primaryKey,
    titleProperty: titleCol?.name ?? primaryKey[0],
    ...(kind.timeProperty ? { timeProperty: kind.timeProperty } : {}),
    properties: props,
    storage: origin === "source" ? "live" : "stored",
  };
  const mapping: Record<string, string | null> = Object.fromEntries(profile.columns.map((c) => [c.column, byColumn.get(c.column)?.name ?? null]));
  let mapped: Record<string, unknown>[] = [];
  if (origin === "source" && input.source) {
    const map = Object.fromEntries(kept.map((k) => [k.name, k.col.column]));
    const binding: SourceBinding = {
      id: input.source.id ?? slug(`${input.source.integration}_${input.source.action}`).slice(0, 40),
      integration: input.source.integration,
      action: input.source.action,
      input: input.source.input ?? {},
      items: input.source.items,
      map,
      ...(input.source.page && input.source.page.style !== "none" ? { page: input.source.page } : {}),
    };
    type.sources = [binding];
    mapped = (input.records ?? []).slice(0, 10).map((r) => maskRecord(props, applyMap(r, map).value));
  }

  // 8. 用 M2-3 的映射检查核一遍（新类型对这份表：应该一列一个属性、类型合得上）
  let mappingProblems: MappingProblem[] = [];
  if (origin === "native") {
    const active = Object.fromEntries(Object.entries(mapping).filter((e): e is [string, string] => !!e[1]));
    mappingProblems = checkMapping(table, type, active, { profile }).problems.filter((p) => p.severity !== "warn" && p.code !== "pii");
    const sug = suggestColumnMapping(table, type, { profile });
    const unsure = Object.entries(active).filter(([c, p]) => sug.mapping[c] && sug.mapping[c] !== p);
    for (const [c] of unsure) notes.push({ message: msg("「{column}」和别的属性也很像，导入时再核一下对应关系"), params: { column: c } });
  }

  const base = input.base ?? emptyDef();
  const next: OntologyDef = { ...base, types: [...base.types.filter((t) => t.name !== type.name), type], links: [...base.links.filter((l) => !links.some((x) => x.link?.name === l.name)), ...links.flatMap((l) => (l.link ? [l.link] : []))] };
  const reason = origin === "source" ? tr(msg("从「{source}」的样本长出「{title}」"), { source: input.sourceLabel, title: input.title }) : tr(msg("从「{file}」长出「{title}」"), { file: input.sourceLabel, title: input.title });
  // 行太少（上传的表格；平台样本只是一页，不按行数拦）：不单独建类型
  const tooFew = origin === "native" && !input.allowFewRows && profile.rows < GROW_MIN_ROWS ? { rows: profile.rows, min: GROW_MIN_ROWS } : undefined;
  if (tooFew) notes.push({ message: msg("「{file}」只有 {rows} 行，太少，先不单独建类型：可以并进已有类型当属性，或者先不放"), params: { file: input.sourceLabel, rows: profile.rows } });
  const changes = tooFew
    ? []
    : diffDefs(base, next)
    .filter((c) => (c.kind === "type" && c.name === type.name) || (c.kind === "link" && links.some((l) => l.link?.name === c.name)) || ((c.kind === "property" || c.kind === "source") && c.type === type.name))
    .map((c) => {
      const l = c.kind === "link" ? links.find((x) => x.link?.name === c.name) : undefined;
      return { ...c, reason: l ? say(l.why) : reason, evidence: l ? { coverage: l.coverage } : { profile: input.sourceLabel } };
    });

  return {
    type,
    mapping,
    mappingProblems,
    properties,
    skipped,
    primaryKey: { properties: primaryKey, why: pkWhy, candidates },
    kind,
    titleProperty: { property: type.titleProperty, why: titleWhy },
    links,
    ...(tooFew ? { tooFew } : {}),
    changes,
    mapped,
    columnRules: rulesOfDecls(input.columns),
    periodProps,
    unnamed,
    profile,
    notes,
    ...(period ? { period } : {}),
  };
}

/**
 * 起止时间的列（审计 #86：「Fecha de inicio / 시작일」不按列名认）：两个日期列，两列都有值的行里前一列总是 ≤ 后一列、至少一行 <，
 * 并且至少两行——这一对是一段时间的开始和结束，不是「这一条发生的时间」
 */
export function rangeColumns(table: { rows: Record<string, Cell>[] }, columns: string[]): Set<string> {
  const out = new Set<string>();
  const ymd = (v: Cell | undefined) => (v === null || v === undefined ? null : (parseDateLike(v)?.ymd ?? null));
  const days = columns.map((c) => table.rows.map((r) => ymd(r[c])));
  for (let a = 0; a < columns.length; a++)
    for (let b = 0; b < columns.length; b++) {
      if (a === b) continue;
      let both = 0;
      let less = 0;
      let bad = false;
      for (let i = 0; i < table.rows.length && !bad; i++) {
        const x = days[a][i];
        const y = days[b][i];
        if (!x || !y) continue;
        both++;
        if (x > y) bad = true;
        else if (x < y) less++;
      }
      if (!bad && both >= 2 && less > 0) (out.add(columns[a]), out.add(columns[b]));
    }
  return out;
}
