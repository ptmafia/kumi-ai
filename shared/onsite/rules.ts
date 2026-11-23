/**
 * 站内触达的投放规则与条件人群（计划 2026-11-22-ptengine-native Task 28；设计 §9.7、§9.8），以及翻译成 Ptengine 体验记录字段的纯函数（4.0 / 5.0 共用）。
 * 服务端（server/onsite/*）、发布编排（Task 29）、界面（Task 30）共用。
 *
 * 规则（OnsiteRules，存在 onsite_messages.rules；严格读 parseRules，读坏了不发布）：
 *   pages      投到哪：Kumi 落地页（kind kumi_page，只记页面 id——发布 / 更新时按页面现在的地址生成「完全匹配」，页面换地址后跟着走）
 *              或客户站地址（kind url：等于 / 包含 / 开头是），可多条（任一命中）；一条只投一种（全是 Kumi 页或全是客户站地址）。
 *   exclude    客户站：地址包含这些的页面不出现（全部都不含才出现）。
 *   start      何时出现：进入页面后 N 秒（0 = 立即）/ 滚动到 N% / 想离开时（只电脑能判断；投到手机时手机上换成停留 N 秒）/ 没有操作 N 秒 /
 *              页面里发生某件事（只 Kumi 落地页：看完某块 N 秒没点、开始填表 N 秒没提交、点了某个按钮——Kumi 页注入脚本调 ptengine.showPopup，Ptengine 侧是 JS 触发）。
 *   stop       之后不再出现：关过一次 / 点过按钮 / 提交过表单（这位访客的这台浏览器上）。点关闭本来就收起；Ptengine 没有「N 秒后自动收起」，不提供。
 *   frequency  每次访问最多 1 次 / 每位访客只 1 次 / 每次打开页面都出现。（「每 N 天 1 次」Ptengine 存得下但投放端不执行，不提供。）
 *   schedule   开始（空 = 立即）/ 结束（空 = 一直投放），档案时区的当地时间 YYYY-MM-DDTHH:mm。
 *   device     全部 / 只电脑 / 只手机。
 *   placement  出现的位置：弹窗 center / bottom_right，悬浮条 top / bottom（创意编译用；同一位置两条悬浮条阻止）。
 *   goal       可选目标：Kumi 表单提交（发布编排映射成档案的转化目标）/ 档案已有的转化目标。
 *   ab         做成 A/B 测试（Task 32；前提检查按它要 A/B 套餐）：关 { enabled: false }，或开 { enabled: true, kind, traffic, winRule }——
 *              kind holdout「显示 vs 不显示」（对照组不显示，测这条到底有没有用）/ creative「两版创意」（版本 B 是同一条的创意修订，存在创意文档的 variant 里）；
 *              流量（对照组 / 版本 B 的百分比，合计 100）与判胜条件就是第 3 期 A/B 的同一套 schema（shared/abtests/schema.ts abTrafficSchema / abWinRuleSchema）。
 *              对照组 = 「不显示」（holdout）/ 原版（creative）；版本 B = 「显示」（holdout）/ 版本 B（creative）。
 *
 * 条件人群（OnsiteCondition[]，全部满足）：只收 Kumi 能确定翻译的一小组——新访客 / 回访、流量来源、UTM、着陆页、设备、国家 / 地区。
 * 更复杂的条件在 Ptengine 里建分群（回来就是本体里的一个人群）。
 *
 * 源码依据（Ptengine origin/develop，只读）：
 *   体验记录：backend src/components/engagev4/engagev4.graphql:12-15（USER_GROUP | CONDITION）、:120-123（usergroups { type, value }）；
 *   人群：老前端 apps/base/src/pages/experience/views/setting/ExperienceUserGroup.vue formatUsergroupParams（多个条目之间是「且」，一个 USER_GROUP 条目里多个分群是「或」）、
 *         utils/usergroup.utils.ts:90-111、:135-153（条件条目的默认字段、各 patternType 允许的比较符）、config/usergroup.config.ts:164-414、:451-487、:720-737
 *         （visitType NV/RV、sourceType 六种渠道、utm*、entryPage subType page / combinedPage、terminalType '2' 电脑 '1' 手机 '4' 平板、country 取 Ptengine 词表里的值）；
 *         backend engagev5/segment-condition-translator.ts:89-154、:250-255（5.0 条件 → 4.0 条目的字段 / 取值 / 比较符映射）。
 *   页面：SDK src/hooks/antiFlicker.ts:117-144、:192-257（外层数组「或」、when 里「且」，![()] 要全部都不含）、src/utils/url.ts:348-354（CombinedPage 比的是 协议 + 主机 + 路径）；
 *         前端 apps/x/.../config/urlMatch.ts:41-100（[() 包含、![() 不含、[( 开头是、== 完全匹配；[() / ![() 的值是数组）。
 *   触发：SDK src/components/popup.ts:95-96（弹窗 / 悬浮条读记录顶层的 trigger）、:142-147（start 空 = 立即）、:215-234（频次只认 session）、
 *         src/validator/validator.ts:11-205（UserStay / ScrollMatch / UserBlur（手机、平板不触发）/ UserStop / ShownByJs（按记录 id）/ 停止条件）；
 *         老前端 views/setting/ExperienceTrigger.vue:606-725（各条目写法）。
 *   排期：backend engagev5/contracts.ts:160-188（versionMeta start / stop '1' 立即 / 永不、'2' 指定）、老前端 ExperienceSchedule.vue:278-364
 *         （versionData 的 Dater 是 unix 秒的字符串，立即开始写现在往前 2 天，不结束就只写开始）、engagev4.service.ts:2243-2274、:2726-2764（指定开始走 saveAndScheduleEngageV4）。
 *   设备：backend src/common/common.enum.ts:81-96（终端 type 2 电脑 / 1 手机，status 1 开 / 0 关）。目标：engagev4.graphql:175-179（goals { id, mode }）。
 */
import { z } from "zod";
import type { OnsiteForm } from "./schema.ts";
import { AB_DEFAULT_TRAFFIC, AB_DEFAULT_WIN_RULE, abTrafficSchema, abWinRuleSchema, type AbTraffic, type AbWinRule } from "../abtests/schema.ts";

// i18n-ignore：结构 · 资产编号字符集（与语言无关）
const assetId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
// i18n-ignore：结构 · 档案当地时间的写法（与语言无关）
const LOCAL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const seconds = (max: number) => z.number().int().min(1).max(max);

export const URL_MATCHES = ["equals", "contains", "starts_with"] as const;
export type UrlMatch = (typeof URL_MATCHES)[number];

const urlText = z.string().trim().min(1).max(2048);
export const pageRuleSchema = z.union([
  z.object({ kind: z.literal("kumi_page"), pageId: assetId }).strict(),
  z.object({ kind: z.literal("url"), match: z.enum(URL_MATCHES), value: urlText }).strict(),
]);
export type OnsitePageRule = z.infer<typeof pageRuleSchema>;

/** 页面事件（只 Kumi 落地页；Task 29 注入脚本）：看完某块 N 秒没点 / 开始填表 N 秒没提交 / 点了某个按钮 */
export const pageEventSchema = z.union([
  z.object({ type: z.literal("block_idle"), blockId: z.string().min(1).max(128), seconds: seconds(600) }).strict(),
  z.object({ type: z.literal("form_idle"), seconds: seconds(600) }).strict(),
  z.object({ type: z.literal("click"), elementId: z.string().min(1).max(128) }).strict(),
]);
export type OnsitePageEvent = z.infer<typeof pageEventSchema>;

export const startSchema = z.union([
  z.object({ kind: z.literal("delay"), seconds: z.number().int().min(0).max(3600) }).strict(),
  z.object({ kind: z.literal("scroll"), percent: z.number().int().min(10).max(100).multipleOf(10) }).strict(),
  z.object({ kind: z.literal("exit_intent"), mobileSeconds: seconds(3600) }).strict(),
  z.object({ kind: z.literal("idle"), seconds: seconds(3600) }).strict(),
  z.object({ kind: z.literal("page_event"), event: pageEventSchema }).strict(),
]);
export type OnsiteStartRule = z.infer<typeof startSchema>;

export const ONSITE_FREQUENCIES = ["per_visit", "per_visitor", "every_view"] as const;
export type OnsiteFrequency = (typeof ONSITE_FREQUENCIES)[number];
export const ONSITE_DEVICES = ["all", "pc", "mobile"] as const;
export type OnsiteDevice = (typeof ONSITE_DEVICES)[number];
export const ONSITE_PLACEMENTS: Readonly<Record<OnsiteForm, readonly string[]>> = { popup: ["center", "bottom_right"], sticky_bar: ["top", "bottom"] };
export type OnsitePlacement = "center" | "bottom_right" | "top" | "bottom";

/** 可选 A/B 的两种（设计 §9.12）：显示 vs 不显示 / 两版创意 */
export const ONSITE_AB_KINDS = ["holdout", "creative"] as const;
export type OnsiteAbKind = (typeof ONSITE_AB_KINDS)[number];
export const onsiteAbSchema = z.union([
  z.object({ enabled: z.literal(false) }).strict(),
  z.object({ enabled: z.literal(true), kind: z.enum(ONSITE_AB_KINDS), traffic: abTrafficSchema, winRule: abWinRuleSchema }).strict(),
]);
export type OnsiteAb = z.infer<typeof onsiteAbSchema>;
export type OnsiteAbOn = { enabled: true; kind: OnsiteAbKind; traffic: AbTraffic; winRule: AbWinRule };
/** 开着的 A/B（关着为 null） */
export const abOf = (r: Pick<OnsiteRules, "ab"> | null | undefined): OnsiteAbOn | null => (r?.ab.enabled ? (r.ab as OnsiteAbOn) : null);
/** 打开 A/B 时的默认：流量各一半、判胜条件与落地页 A/B 同一套默认（第 3 期） */
export const defaultAb = (kind: OnsiteAbKind): OnsiteAbOn => ({ enabled: true, kind, traffic: { ...AB_DEFAULT_TRAFFIC }, winRule: { ...AB_DEFAULT_WIN_RULE } });

export const rulesSchema = z
  .object({
    pages: z.array(pageRuleSchema).min(1).max(20),
    exclude: z.array(urlText).max(20),
    start: startSchema,
    stop: z.object({ closed: z.boolean(), clicked: z.boolean(), submitted: z.boolean() }).strict(),
    frequency: z.enum(ONSITE_FREQUENCIES),
    schedule: z.object({ start: z.string().regex(LOCAL_TIME_RE).nullable(), end: z.string().regex(LOCAL_TIME_RE).nullable() }).strict(),
    device: z.enum(ONSITE_DEVICES),
    placement: z.enum(["center", "bottom_right", "top", "bottom"]),
    goal: z.union([z.null(), z.object({ kind: z.literal("form"), formId: assetId }).strict(), z.object({ kind: z.literal("ptengine_goal"), goalId: z.string().min(1).max(64) }).strict()]),
    ab: onsiteAbSchema,
  })
  .strict();
export type OnsiteRules = z.infer<typeof rulesSchema>;

// ── 条件人群 ─────────────────────────────────────────────────────────

/** 流量来源（Ptengine sourceType 的六种渠道） */
export const SOURCE_CHANNELS = ["ad", "referral", "search", "social", "ai_search", "direct"] as const;
export type SourceChannel = (typeof SOURCE_CHANNELS)[number];
const SOURCE_TO_PT: Record<SourceChannel, string> = { ad: "Campaign", referral: "Referral", search: "SearchEngine", social: "SocialSite", ai_search: "AISearch", direct: "Direct" };
export const CONDITION_FIELDS = ["visitor", "source", "utm_source", "utm_medium", "utm_campaign", "landing_page", "device", "country"] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];
const values = z.array(z.string().trim().min(1).max(500)).min(1).max(20);

export const conditionSchema = z.union([
  z.object({ field: z.literal("visitor"), is: z.enum(["new", "returning"]) }).strict(),
  z.object({ field: z.literal("source"), op: z.enum(["is", "is_not"]), values: z.array(z.enum(SOURCE_CHANNELS)).min(1).max(6) }).strict(),
  z.object({ field: z.enum(["utm_source", "utm_medium", "utm_campaign"]), op: z.enum(["is", "is_not", "contains", "not_contains"]), values }).strict(),
  z.object({ field: z.literal("landing_page"), op: z.enum(["is", "contains", "starts_with", "not_contains"]), values }).strict(),
  z.object({ field: z.literal("device"), values: z.array(z.enum(["pc", "mobile", "tablet"])).min(1).max(3) }).strict(),
  // 国家 / 地区：值是 Ptengine 词表里的原值（界面从档案的词表里选），原样下发，不翻译
  z.object({ field: z.literal("country"), op: z.enum(["is", "is_not"]), values }).strict(),
]);
export type OnsiteCondition = z.infer<typeof conditionSchema>;
export const MAX_CONDITIONS = 8;
export const conditionsSchema = z.array(conditionSchema).min(1).max(MAX_CONDITIONS);

// ── 默认值、严格读 ─────────────────────────────────────────────────────

/** 新建时的规则（设计 §9.8 默认）：弹窗进入后 5 秒、悬浮条立即；每次访问 1 次；立即开始、不设结束；全部设备；弹窗居中、悬浮条顶部 */
export function defaultRules(form: OnsiteForm, pages: OnsitePageRule[]): OnsiteRules {
  return {
    pages,
    exclude: [],
    start: { kind: "delay", seconds: form === "popup" ? 5 : 0 },
    stop: { closed: false, clicked: false, submitted: false },
    frequency: "per_visit",
    schedule: { start: null, end: null },
    device: "all",
    placement: form === "popup" ? "center" : "top",
    goal: null,
    ab: { enabled: false },
  };
}

export type RulesProblem = { code: string; params?: Record<string, string | number> };

/**
 * 规则之间的约束（schema 之外）：一条只投一种页面；排除只给客户站；页面事件只给 Kumi 页；位置与形式对得上；结束晚于开始。
 * 返回第一个问题（原因码见 shared/onsite/api.ts 的 onsite_rules_*），没有问题 null。
 */
export function rulesProblem(r: OnsiteRules, form: OnsiteForm): RulesProblem | null {
  const kumi = r.pages.filter((p) => p.kind === "kumi_page").length;
  if (kumi && kumi !== r.pages.length) return { code: "onsite_rules_mixed_pages" };
  if (kumi && r.exclude.length) return { code: "onsite_rules_exclude_kumi" };
  if (!kumi && r.start.kind === "page_event") return { code: "onsite_rules_page_event_site" };
  if (new Set(r.pages.map((p) => (p.kind === "kumi_page" ? p.pageId : `${p.match}:${p.value}`))).size !== r.pages.length) return { code: "onsite_rules_duplicate_page" };
  for (const p of r.pages) if (p.kind === "url" && p.match !== "contains" && !/^https?:\/\/[^\s/?#]+/i.test(p.value)) return { code: "onsite_rules_bad_url", params: { value: p.value.slice(0, 200) } };
  if (!ONSITE_PLACEMENTS[form].includes(r.placement)) return { code: "onsite_rules_placement" };
  for (const t of [r.schedule.start, r.schedule.end]) if (t && !validLocal(t)) return { code: "onsite_rules_bad_time", params: { value: t } };
  if (r.schedule.start && r.schedule.end && r.schedule.end <= r.schedule.start) return { code: "onsite_rules_end_before_start" };
  const ab = abOf(r);
  if (ab && ab.traffic.control + ab.traffic.b !== 100) return { code: "onsite_rules_ab_traffic" };
  return null;
}

/** 严格读（发布、前提检查、翻译用）：不是合法的规则就 null——绝不把读坏的规则当成「全部页面」投出去 */
export function parseRules(raw: string | null | undefined): OnsiteRules | null {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "");
  } catch {
    return null;
  }
  const r = rulesSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** 严格读条件人群 */
export function parseConditions(v: unknown): OnsiteCondition[] | null {
  const r = conditionsSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** 规则里的 Kumi 页（onsite_messages.pageRefs 与它保持一致） */
export const kumiPagesOf = (r: Pick<OnsiteRules, "pages">): string[] => r.pages.flatMap((p) => (p.kind === "kumi_page" ? [p.pageId] : []));

// ── 时间：档案时区的当地时间 ↔ 时刻 ─────────────────────────────────────

function validLocal(t: string): boolean {
  const [d, hm] = t.split("T");
  const [y, m, day] = d!.split("-").map(Number);
  const [h, mi] = hm!.split(":").map(Number);
  const x = new Date(Date.UTC(y!, m! - 1, day!, h!, mi!));
  return x.getUTCFullYear() === y && x.getUTCMonth() === m! - 1 && x.getUTCDate() === day && h! < 24 && mi! < 60;
}

/** 某时刻在时区里的当地时间（毫秒，按 UTC 读出来的「墙上时间」） */
function wallMs(at: number, timeZone: string): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
}

/** 档案时区的当地时间（YYYY-MM-DDTHH:mm）→ 时刻（毫秒）。夏令时跳过的那一小时按跳过后的时刻 */
export function localToInstant(local: string, timeZone: string): number {
  const [d, hm] = local.split("T");
  const [y, m, day] = d!.split("-").map(Number);
  const [h, mi] = hm!.split(":").map(Number);
  const wall = Date.UTC(y!, m! - 1, day!, h!, mi!);
  let t = wall - (wallMs(wall, timeZone) - wall);
  // 再校正一次（跨夏令时边界时第一次的偏移不准）
  t = wall - (wallMs(t, timeZone) - t);
  return t;
}

/** 时刻 → 档案时区的「YYYY-MM-DD HH:mm:ss」（Ptengine 的 startDateStr / stopDateStr） */
export function instantToLocalText(at: number, timeZone: string): string {
  return new Date(wallMs(at, timeZone)).toISOString().replace("T", " ").slice(0, 19);
}

// ── 翻译成 Ptengine 字段（4.0 / 5.0 共用）──────────────────────────────

/** 服务端解析好的人群：全部访客 / 一个 Ptengine 分群（编号）/ 条件 */
export type ResolvedAudience = { kind: "all" } | { kind: "group"; groupId: string } | { kind: "conditions"; conditions: OnsiteCondition[] };

export type EngageEnv = {
  /** 规则里每个 Kumi 页现在的地址（还没发布在域名上时 null → 翻译失败） */
  pageUrls: Record<string, string | null>;
  /** 档案时区（IANA） */
  timeZone: string;
  now: number;
};

type When = { type: "URL" | "CombinedPage"; condition: string; value: string | string[] };
type TriggerItem = { type: string; value: string | number | boolean; condition: string };

/** 翻译结果：发布编排（Task 29）直接拼进 createEngageV4 / updateEngageV4 的 input，或 5.0 assemble 的节点 */
export type EngageTargeting = {
  conditions: { when: When[] }[];
  usergroups: { type: "USER_GROUP" | "CONDITION"; value: unknown }[];
  trigger: { start: TriggerItem[]; stop: TriggerItem[]; frequency: { type: "default" } | { type: "session"; times: number } };
  schedule: unknown[];
  /** 终端开关（type 2 电脑 / 1 手机）；创意（Task 27 / 29）按它给打开的终端放弹窗 */
  terminals: { type: 1 | 2; status: 0 | 1 }[];
  /** 档案已有的转化目标（updateEngageV4 的 goals）；Kumi 表单提交由发布编排映射 */
  goals: { id: string; mode: "impression" }[];
  formGoal: string | null;
  /** 出现时机是页面事件：Ptengine 侧是 JS 触发（ptengine.showPopup(<体验记录 id>)，SDK 按记录 id 监听），Kumi 页要注入脚本 */
  jsTrigger: boolean;
  /** 指定了将来的开始时间：发布走「排期」（saveAndScheduleEngageV4），否则立即发布 */
  startsLater: boolean;
  /** 翻译时做的替换（界面如实说明）：exit_intent_mobile_dwell 手机上换成停留 N 秒；exit_intent_pc_dwell 投到全部设备时电脑上也会在停留 N 秒时出现（取先到的） */
  notes: string[];
};

export type TranslateResult = { ok: true; value: EngageTargeting } | { ok: false; problem: RulesProblem };

/** Kumi 页 / 客户站的「完全匹配」：去掉查询串与片段（带 UTM 进来的访客也命中；Ptengine CombinedPage 同口径），保留协议 */
export const exactPageUrl = (u: string): string => u.replace(/[?#].*$/, "");

function pageConditions(r: OnsiteRules, env: EngageEnv): { conditions: { when: When[] }[] } | { problem: RulesProblem } {
  const exclude: When[] = r.exclude.length ? [{ type: "URL", condition: "![()]", value: [...r.exclude] }] : [];
  const out: { when: When[] }[] = [];
  for (const p of r.pages) {
    let w: When;
    if (p.kind === "kumi_page") {
      const url = env.pageUrls[p.pageId];
      if (!url) return { problem: { code: "onsite_rules_page_unpublished", params: { pageId: p.pageId } } };
      w = { type: "CombinedPage", condition: "==", value: exactPageUrl(url) };
    } else if (p.match === "equals") w = { type: "CombinedPage", condition: "==", value: exactPageUrl(p.value) };
    else if (p.match === "contains") w = { type: "URL", condition: "[()]", value: [p.value] };
    else w = { type: "URL", condition: "[(", value: p.value };
    // 外层数组「或」：每个页面一组，排除条件每组都带（when 里「且」）
    out.push({ when: [w, ...exclude] });
  }
  return { conditions: out };
}

/** 条件人群的一个条目（4.0：老前端 getDefaultValue 的字段；uuid 由位置定，回读比对稳定） */
function v4Condition(c: OnsiteCondition, i: number): Record<string, unknown> {
  const base = (type: string, patternType: string, condition: string, value: string[], extra: Record<string, unknown> = {}) => ({
    uuid: `kumi-cond-${i + 1}`,
    type,
    value,
    condition,
    ...extra,
    matchRange: "current_session",
    timeRange: "current_session",
    timeDays: "7",
    timeWithToday: true,
    occurCondition: ">=",
    occurTimes: 1,
    propertyType: "STATIC",
    patternType,
    subjects: null,
  });
  const OP: Record<string, string> = { is: "==", is_not: "!=", contains: "[()]", not_contains: "![()]", starts_with: "[(" };
  switch (c.field) {
    case "visitor":
      return base("visitType", "STRING-B", "==", [c.is === "new" ? "NV" : "RV"]);
    case "source":
      return base("sourceType", "STRING-B", OP[c.op]!, c.values.map((v) => SOURCE_TO_PT[v]));
    case "utm_source":
    case "utm_medium":
    case "utm_campaign":
      return base({ utm_source: "utmSource", utm_medium: "utmMedium", utm_campaign: "utmCampaign" }[c.field], "STRING-A", OP[c.op]!, [...c.values]);
    case "landing_page":
      // 「是」= 不含查询参数的完全匹配（combinedPage）；其余按带查询参数的地址比
      return base("entryPage", "STRING-C", OP[c.op]!, c.op === "is" ? c.values.map(exactPageUrl) : [...c.values], { subType: c.op === "is" ? "combinedPage" : "page" });
    case "device":
      return base("terminalType", "STRING-B", "==", c.values.map((v) => ({ pc: "2", mobile: "1", tablet: "4" })[v]));
    case "country":
      return base("country", "STRING-C", OP[c.op]!, [...c.values]);
  }
}

function usergroupsOf(a: ResolvedAudience): EngageTargeting["usergroups"] {
  // 全部访客：不限（空数组；与 Kumi 的 A/B 测试、Ptengine 5.0 buildUsergroups → [] 同一写法）
  if (a.kind === "all") return [];
  if (a.kind === "group") return [{ type: "USER_GROUP", value: [a.groupId] }];
  // 多个条件 = 多个条目，条目之间「且」
  return a.conditions.map((c, i) => ({ type: "CONDITION", value: v4Condition(c, i) }));
}

function startOf(r: OnsiteRules): { start: TriggerItem[]; notes: string[]; js: boolean } {
  const s = r.start;
  const stay = (n: number): TriggerItem => ({ type: "UserStay", value: String(n), condition: ">=" });
  switch (s.kind) {
    case "delay":
      return { start: s.seconds === 0 ? [] : [stay(s.seconds)], notes: [], js: false };
    case "scroll":
      return { start: [{ type: "ScrollMatch", value: `${s.percent}%`, condition: ">=" }], notes: [], js: false };
    case "idle":
      return { start: [{ type: "UserStop", value: String(s.seconds), condition: ">=" }], notes: [], js: false };
    case "page_event":
      return { start: [{ type: "ShownByJs", value: true, condition: "" }], notes: [], js: true };
    case "exit_intent": {
      // 想离开只在电脑上能判断（SDK 在手机、平板上不触发）：投到手机时加「停留 N 秒」；多个出现条件取先到的
      if (r.device === "pc") return { start: [{ type: "UserBlur", value: true, condition: "==" }], notes: [], js: false };
      if (r.device === "mobile") return { start: [stay(s.mobileSeconds)], notes: ["exit_intent_mobile_dwell"], js: false };
      return { start: [{ type: "UserBlur", value: true, condition: "==" }, stay(s.mobileSeconds)], notes: ["exit_intent_mobile_dwell", "exit_intent_pc_dwell"], js: false };
    }
  }
}

function stopOf(r: OnsiteRules): TriggerItem[] {
  const out: TriggerItem[] = [];
  if (r.frequency === "per_visitor") out.push({ type: "SeenTimes", value: 1, condition: ">" });
  if (r.stop.closed) out.push({ type: "CloseTimes", value: "1", condition: ">" });
  if (r.stop.clicked) out.push({ type: "ClickButton", value: true, condition: "==" });
  if (r.stop.submitted) out.push({ type: "FormSubmitted", value: true, condition: "==" });
  return out;
}

const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** 是不是 Intl 认得的 IANA 时区（档案时区读坏了时翻译给原因码，而不是抛错） */
export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return !!tz;
  } catch {
    return false;
  }
}

function scheduleOf(r: OnsiteRules, env: EngageEnv): { schedule: unknown[]; startsLater: boolean } | { problem: RulesProblem } {
  const tz = env.timeZone;
  if (!validTimeZone(tz)) return { problem: { code: "onsite_rules_bad_timezone", params: { value: String(tz).slice(0, 64) } } };
  const startAt = r.schedule.start ? localToInstant(r.schedule.start, tz) : null;
  const endAt = r.schedule.end ? localToInstant(r.schedule.end, tz) : null;
  if (endAt !== null && endAt <= env.now) return { problem: { code: "onsite_rules_end_passed" } };
  // 立即开始：开始写现在往前 2 天（老前端同一写法，避免投放端时钟差）
  const from = startAt !== null && startAt > env.now ? startAt : env.now - 2 * 86_400_000;
  const sec = (ms: number) => String(Math.floor(ms / 1000));
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    startsLater: startAt !== null && startAt > env.now,
    schedule: [
      {
        timezone: { profile: tz, useVisitor: false },
        versionData: [{ type: "Dater", value: endAt !== null ? [sec(from), sec(endAt)] : [sec(from)], condition: "" }],
        versionMeta: {
          start: startAt !== null ? "2" : "1",
          stop: endAt !== null ? "2" : "1",
          delivery: "1",
          time: ["00:00", "23:59"],
          week: WEEK.map((code) => ({ status: true, code })),
          startDate: iso(startAt ?? env.now),
          startDateStr: instantToLocalText(startAt ?? env.now, tz),
          stopDate: iso(endAt ?? env.now),
          stopDateStr: instantToLocalText(endAt ?? env.now, tz),
        },
      },
    ],
  };
}

/**
 * 规则 + 人群 → Ptengine 体验记录的投放字段（纯函数；4.0 createEngageV4 / updateEngageV4 直接用，5.0 assemble 的页面、触发、排期同形，人群见 v5AudienceNode）。
 * 翻不了（Kumi 页还没发布在域名上、结束时间已过、规则互相矛盾）返回原因码。
 */
export function engageTargeting(r: OnsiteRules, form: OnsiteForm, audience: ResolvedAudience, env: EngageEnv): TranslateResult {
  const bad = rulesProblem(r, form);
  if (bad) return { ok: false, problem: bad };
  const pages = pageConditions(r, env);
  if ("problem" in pages) return { ok: false, problem: pages.problem };
  const sch = scheduleOf(r, env);
  if ("problem" in sch) return { ok: false, problem: sch.problem };
  const st = startOf(r);
  return {
    ok: true,
    value: {
      conditions: pages.conditions,
      usergroups: usergroupsOf(audience),
      trigger: { start: st.start, stop: stopOf(r), frequency: r.frequency === "per_visit" ? { type: "session", times: 1 } : { type: "default" } },
      schedule: sch.schedule,
      terminals: [
        { type: 2, status: r.device === "mobile" ? 0 : 1 },
        { type: 1, status: r.device === "pc" ? 0 : 1 },
      ],
      goals: r.goal?.kind === "ptengine_goal" ? [{ id: r.goal.goalId, mode: "impression" }] : [],
      formGoal: r.goal?.kind === "form" ? r.goal.formId : null,
      jsTrigger: st.js,
      startsLater: sch.startsLater,
      notes: st.notes,
    },
  };
}

/**
 * 5.0 assemble 的人群节点（backend engagev5/assemble-tool.service.ts:128-167 buildUsergroups：userSegmentId / segmentDefinition 二选一）。
 * 5.0 的分群编号指 user_segment 表，与 4.0 的 usergroup 表不是同一套：本体「人群」现在同步的是 4.0 的分群，拿它当 userSegmentId 会投给别的人群或投不出去——
 * 所以按分群投放一律翻不了（onsite_v5_segment_unsupported，发布编排记到行上、绝不静默误投）；PTENGINE_ONSITE_V5 打开前要先同步 5.0 的分群（userSegments，上线清单）。
 * 「着陆页开头是」5.0 没有对应的比较符：onsite_v5_condition_unsupported。
 */
export function v5AudienceNode(a: ResolvedAudience): { ok: true; node: Record<string, unknown> } | { ok: false; problem: RulesProblem } {
  const node = (extra: Record<string, unknown>) => ({ node: "audience", segmentDefinition: { logic: "and", conditions: [] }, reach: 0, summary: "", userSegmentDescription: "", userSegmentId: "", ...extra });
  if (a.kind === "all") return { ok: true, node: node({}) };
  if (a.kind === "group") return { ok: false, problem: { code: "onsite_v5_segment_unsupported" } };
  const OP: Record<string, string> = { is: "equal", is_not: "notEqual", contains: "contain", not_contains: "notContain" };
  const FIELD: Record<ConditionField, string> = {
    visitor: "pt:visitUserType",
    source: "pt:visitSourceType",
    utm_source: "pt:visitUtmSource",
    utm_medium: "pt:visitUtmMedium",
    utm_campaign: "pt:visitUtmCampaign",
    landing_page: "pt:visitLandingPageUrl",
    device: "pt:visitDeviceType",
    country: "pt:visitCountry",
  };
  const conditions: Record<string, unknown>[] = [];
  for (const c of a.conditions) {
    const op = c.field === "visitor" || c.field === "device" ? "equal" : OP[c.op];
    if (!op) return { ok: false, problem: { code: "onsite_v5_condition_unsupported", params: { field: c.field } } };
    const value = c.field === "visitor" ? [c.is === "new" ? "1" : "0"] : c.field === "device" ? c.values.map((v) => (v === "mobile" ? "phone" : v)) : c.field === "source" ? c.values.map((v) => SOURCE_TO_PT[v]) : [...c.values];
    conditions.push({ fieldCategory: "visitProperty", field: FIELD[c.field], operator: op, value, timeRange: { key: "current_session" } });
  }
  return { ok: true, node: node({ segmentDefinition: { logic: "and", conditions } }) };
}

// ── 冲突检查 ─────────────────────────────────────────────────────────

/** 参与冲突比较的一条（服务端从库里读出来：已经解析出 Kumi 页的地址、人群的比较键） */
export type ConflictItem = { id: string; name: string; form: OnsiteForm; placement: OnsitePlacement; pages: OnsitePageRule[]; exclude: string[]; pageUrls: Record<string, string | null>; audienceKey: string };
/**
 * popup_same_audience 同页同人群的弹窗（提醒）；popup_overlapping_audience 同页、一边是全部访客（另一边的人群全被它包含，同一次访问里可能都出现；提醒）；
 * sticky_same_slot 同页同位置的悬浮条（阻止）。
 */
export type OnsiteConflict =
  | { kind: "popup_same_audience" | "popup_overlapping_audience"; level: "warn"; with: { id: string; name: string } }
  | { kind: "sticky_same_slot"; level: "block"; with: { id: string; name: string } };

const norm = (u: string) => exactPageUrl(u.trim()).replace(/^(https?:\/\/)www\./i, "$1").replace(/\/+$/, "").toLowerCase();

/** 一条页面规则能不能命中这个地址 */
function ruleHits(p: OnsitePageRule, url: string, pageUrls: Record<string, string | null>): boolean {
  if (p.kind === "kumi_page") return !!pageUrls[p.pageId] && norm(pageUrls[p.pageId]!) === norm(url);
  if (p.match === "equals") return norm(p.value) === norm(url);
  if (p.match === "contains") return url.toLowerCase().includes(p.value.toLowerCase());
  return norm(url).startsWith(norm(p.value));
}

/** 两条规则会不会落在同一页：拿一边的具体地址（完全匹配 / Kumi 页 / 开头是的前缀）去试另一边；两边都是「包含」时同一个片段才算 */
function pagesOverlap(a: ConflictItem, b: ConflictItem): boolean {
  const samples = (x: ConflictItem): string[] =>
    x.pages.flatMap((p) => (p.kind === "kumi_page" ? (x.pageUrls[p.pageId] ? [x.pageUrls[p.pageId]!] : []) : p.match === "contains" ? [] : [p.value])).filter((u) => !x.exclude.some((e) => u.includes(e)));
  const hitBy = (u: string, y: ConflictItem) => y.pages.some((p) => ruleHits(p, u, y.pageUrls)) && !y.exclude.some((e) => u.includes(e));
  if (samples(a).some((u) => hitBy(u, b)) || samples(b).some((u) => hitBy(u, a))) return true;
  const contains = (x: ConflictItem) => x.pages.flatMap((p) => (p.kind === "url" && p.match === "contains" ? [p.value.toLowerCase()] : []));
  return contains(a).some((c) => contains(b).includes(c));
}

/**
 * 这条与已经在投放（投放中 / 已排期 / 发布中 / 更新中）的几条冲不冲突：
 *   同一页、同一人群已有弹窗，或一边是全部访客 → 提醒（可能在同一次访问里都出现）；同一页、同一位置已有悬浮条 → 阻止（同一位置只能有一条）。
 */
export function onsiteConflicts(me: ConflictItem, others: ConflictItem[]): OnsiteConflict[] {
  const out: OnsiteConflict[] = [];
  for (const o of others) {
    if (o.id === me.id || !pagesOverlap(me, o)) continue;
    if (me.form === "sticky_bar" && o.form === "sticky_bar" && me.placement === o.placement) out.push({ kind: "sticky_same_slot", level: "block", with: { id: o.id, name: o.name } });
    else if (me.form === "popup" && o.form === "popup" && me.audienceKey === o.audienceKey) out.push({ kind: "popup_same_audience", level: "warn", with: { id: o.id, name: o.name } });
    else if (me.form === "popup" && o.form === "popup" && (me.audienceKey === "all" || o.audienceKey === "all")) out.push({ kind: "popup_overlapping_audience", level: "warn", with: { id: o.id, name: o.name } });
  }
  return out;
}
