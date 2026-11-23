/**
 * 首页「今天」（体验北极星 ④「主动」，静态稿 ux-north-star §4）：输入框下最多 3 条值得看的事。前后端共用、纯函数。
 *
 * 边界（已定）：
 *   - 只来自确定的检测（server/today/detect.ts），不让模型找话题；这里只把检测结果按固定模板写成一句话（三语），
 *     写进句子的每个数字都要在检测结果里找得到（todayUnbacked，复用 shared/ontology/build/number-provenance.ts 的出处核对）；
 *   - 最多 3 条，按 todayScore 的确定规则排序，同一类最多 2 条；没有就不凑；
 *   - 自适应降频：某一类连续被忽略 3 天起改为每 3 天一次、6 天起每 7 天一次；点「不再提醒这类」就不再出现（可在「个性化」里恢复）。
 */
import { LOCALE_TAG, msg, type Locale, type Params } from "./i18n/index.ts";
import { addDays } from "./ontology/time.ts";
import { collectNumbers, shownNumbers, unbackedNumbers } from "./ontology/build/number-provenance.ts";
import type { MetricProvenance } from "./ontology/labels.ts";
import { displayName } from "./ontology/term-dictionary.ts";

/** 排序打平时按这个顺序（越靠前越先）；也是设置里的顺序 */
export const TODAY_KINDS = ["connection", "stock", "site", "rule", "pending", "goal", "anomaly", "onsite"] as const;
export type TodayKind = (typeof TODAY_KINDS)[number];
export const isTodayKind = (x: unknown): x is TodayKind => typeof x === "string" && (TODAY_KINDS as readonly string[]).includes(x);

/** 一次最多显示几条 */
export const TODAY_MAX = 3;
/** 同一类最多几条（3 条里至少留一个位置给别的类；别的类不够时再补） */
export const TODAY_SAME_KIND_MAX = 2;
/** 每次检测最多存几条候选（排序后截断；显示时再按偏好挑 3 条） */
export const TODAY_CANDIDATES_MAX = 12;

/** 设置里每一类的名字与说明（源文案，渲染时 t(x)） */
export const TODAY_KIND_LABEL: Record<TodayKind, string> = {
  connection: msg("today::连接需要重新授权"),
  stock: msg("today::主推商品库存"),
  site: msg("today::广告落地页"),
  rule: msg("today::自动规则提醒"),
  pending: msg("today::等你处理的事"),
  goal: msg("today::目标进度"),
  anomaly: msg("today::指标异常"),
  onsite: msg("today::站内触达方案"),
};
export const TODAY_KIND_HELP: Record<TodayKind, string> = {
  connection: msg("today::平台授权过期、数据取不到时提醒你重新连接。"),
  stock: msg("today::团队记下的主推商品缺货或库存低时提醒。"),
  site: msg("today::广告还在花钱、落地页却接不住时提醒：跳出率突然升高，或点了广告却没到网站。接好广告平台和 Ptengine 后才有。"),
  rule: msg("today::你建的或提醒你的自动规则最近 24 小时触发了。"),
  pending: msg("today::有评审、准备好的动作在等你，或你的自动化停了。"),
  goal: msg("today::目标与 KPI 落后、超出或已达成。"),
  anomaly: msg("today::昨天的关键指标和前 7 天均值比，差得明显时提醒。"),
  onsite: msg("today::本体里有值得对访客说的事（主推商品库存不多、当季主题开始）、相关的落地页正在投放时，给一张站内触达方案卡；你点「生成草稿」才会建，发布还要你确认。按方案卡投放的弹窗，商品卖完时提醒你停掉。"),
};

export type TodayFormat = "number" | "currency" | "percent" | "ratio";
export type TodayTone = "bad" | "warn" | "good" | "info";

/** 点了去哪（前端换成路由） */
export type TodayRoute =
  | { name: "chat"; sessionId: string }
  | { name: "review"; reviewId: string }
  | { name: "automation"; id: string }
  | { name: "automations"; tab: "paused" }
  | { name: "rules"; ontologyId: string; ruleId: string }
  | { name: "connection"; id: string; mcp: boolean };

/** 检测结果（只放写句子、点按钮要用的，都是检测时确定算出来的） */
export type TodayData =
  /** 自动规则命中：来自最近 24 小时给你的提醒（server/ontology/rules.ts 发的 ontology_rule 通知） */
  | {
      kind: "rule";
      ruleId: string;
      ontologyId: string;
      title: string;
      typeName?: string;
      typeTitle?: string;
      count: number;
      /** 命中的对象（最多 RULE_NOTIFY_LIST_MAX 个，带对象编号：「准备暂停」直接按编号出一张批量确认卡，不让人找编号）；values 是规则这次算的数（「metric:<指标>@<期间>」→ 值） */
      objects: TodayObject[];
      prepared?: number;
      action?: string;
      sessionId?: string;
      at: number;
    }
  /** 主推商品缺货 / 库存低：按「本月主推」类记录找到商品，直接读库存（server/ontology/context/stock.ts） */
  | { kind: "stock"; ontologyId: string; product: string; handle: string; level: "out" | "low"; available: number | null; variants: number; outVariants: number; threshold: number; record: string; at: number }
  /** 指标异常：昨天与前 7 天均值比（compute_metric 同一套计算，按天分组） */
  | {
      kind: "anomaly";
      ontologyId: string;
      metric: string;
      metricTitle: string;
      /** 昨天（本体时区） */
      day: string;
      value: number;
      mean: number;
      /** (昨天 − 均值) ÷ 均值 */
      change: number;
      /** |change| × 100（句子里写的百分比） */
      changePct: number;
      /** (昨天 − 均值) ÷ 标准差；标准差为 0 时 null */
      z: number | null;
      baseDays: number;
      format: TodayFormat;
      currency?: string;
      /** 这个指标高了好（up）还是低了好（down）；不知道 null */
      better: "up" | "down" | null;
      /** 指标的来源与口径（出处行按界面语言写成「ROAS（平台口径） · 平台口径 v1 · 实时 · 含 Meta」） */
      provenance: MetricProvenance;
      at: number;
    }
  /** 目标进度（背景信息里的「目标与 KPI」，server/ontology/context/retrieve.ts goalProgress） */
  | {
      kind: "goal";
      ontologyId: string;
      goal: string;
      metric: string;
      status: "behind" | "exceeded" | "at_risk" | "met";
      direction: "at_least" | "at_most";
      target: number;
      actual: number;
      projected: number | null;
      daysLeft: number;
      format: TodayFormat;
      currency?: string;
      at: number;
    }
  /**
   * 广告落地页（server/today/site.ts）：钱还在花、网站却接不住——bounce：活动带来的访问跳出率比前 7 天明显升高、广告没收量；
   * arrival：广告点击了，网站上按活动参数记到的访问比平时少一半以上。objects 按昨天花费从高到低，最多 5 个；count 是全部几个
   */
  | { kind: "site"; ontologyId: string; signal: "bounce" | "arrival"; day: string; count: number; objects: SiteObject[]; currency?: string; platforms: string[]; at: number }
  /** 等你处理：评审、准备好等你确认的动作、你的自动化 / 自动规则停了 */
  | { kind: "pending"; reviews: { id: string; name: string }[]; prepared: { sessionId: string; title: string; count: number }[]; paused: { kind: "automation" | "rule"; id: string; title: string; ontologyId?: string }[]; at: number }
  /** 连接需要重新授权（系统集成的授权被平台拒绝 / MCP 连接出错） */
  | { kind: "connection"; items: { id: string; name: string; mcp: boolean }[]; at: number }
  /**
   * 站内触达方案（计划 2026-11-22-ptengine-native Task 31；设计 §9.14、Q10）：本体信号（stock 主推商品库存不多 / season 当季主题刚开始）+ 一个正在投放、在档案域名上的 Kumi 落地页
   * → 人群 + 页面 + 一句文案 + 依据。只出卡：人点「生成草稿」才建草稿（server/onsite/proposals.ts 按这张卡建，不收客户端内容），发布还要确认；「不需要」= 今天先不看。
   * 文案不写具体件数（库存一直在变，弹窗投出去后数字就不对了）。同一商品的库存卡（主按钮「准备暂停」广告）在显示时不出 stock 方案卡（pickToday）：不一边劝停广告一边在页面上推它。
   * sold_out：按 stock 方案卡建的站内触达还在投，商品卖完了 → 提醒停掉（onsite 写这条；「停掉它」让 Kumi 出停止确认卡）。
   */
  | {
      kind: "onsite";
      signal: "stock" | "season" | "sold_out";
      ontologyId: string;
      page: { id: string; name: string };
      /** 人群：页面所在企划里已关联人群的画像（有就用它的人群）；没有时全部访客 */
      persona: { planId: string; name: string } | null;
      segment: { ontologyId: string; oid: string; name: string } | null;
      form: "popup" | "sticky_bar";
      /** stock / sold_out：商品名、商品 handle（对上同一商品的库存卡）、实时可售件数（只做依据，不写进文案）、按哪类记录 */
      product?: string;
      handle?: string;
      available?: number | null;
      /** sold_out：还在投的那条站内触达 */
      onsite?: { id: string; name: string };
      /** season：主题、季节、主推品类、开始日 */
      theme?: string;
      season?: string | null;
      categories?: string | null;
      from?: string | null;
      record: string;
      at: number;
    };

/**
 * 广告落地页（site，P 流）：一个广告活动昨天的广告数据（花费、点击）和网站上按活动参数对上的访问（访问、跳出率），与前 7 天比。
 * per100 / basePer100：每 100 次广告点击网站记到几次访问（昨天 / 前 7 天合计）
 */
export type SiteObject = { oid: string; title: string; utm: string; spend: number; clicks: number | null; visits: number; bounceRate: number | null; baseBounceRate: number | null; per100: number | null; basePer100: number | null };

/** 规则命中的一个对象：编号（_oid）、名字、规则这次算的数 */
export type TodayObject = { oid: string; title: string; values?: Record<string, number | null> };

export type TodayItem = { key: string; kind: TodayKind; score: number; tone: TodayTone; data: TodayData };

// ---------------------------------------------------------------- 排序（确定规则）

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * 重要性（0–100，越大越靠前）：
 *   连接要重新授权 95（不修就什么都取不到）；主推缺货 90 / 库存低 70；自动规则带准备好的动作 88 / 只提醒 72；
 *   等你处理（评审、待确认）80 / 只有停了的自动化 60；目标超出 / 落后 75 + 偏离程度（最多 +10）/ 已达成 35；
 *   指标异常 55 + |z| × 3（最多 +20），变差的再 +5。
 */
export function todayScore(d: TodayData): number {
  switch (d.kind) {
    case "connection":
      return 95;
    case "onsite":
      return d.signal === "sold_out" ? 86 : 62;
    case "stock":
      return d.level === "out" ? 90 : 70;
    case "site":
      return d.signal === "arrival" ? 85 : 80;
    case "rule":
      return d.prepared ? 88 : 72;
    case "pending":
      return d.reviews.length || d.prepared.length ? 80 : 60;
    case "goal": {
      if (d.status === "met") return 35;
      const off = d.target ? Math.abs((d.status === "at_risk" && d.projected !== null ? d.projected : d.actual) / d.target - 1) : 0;
      return 75 + clamp(Math.round(off * 20), 0, 10);
    }
    case "anomaly": {
      const z = d.z === null ? 4 : Math.abs(d.z);
      return 55 + clamp(Math.round(z * 3), 0, 20) + (anomalyTone(d) === "bad" ? 5 : 0);
    }
  }
}

function anomalyTone(d: Extract<TodayData, { kind: "anomaly" }>): TodayTone {
  if (!d.better) return "info";
  return (d.change > 0) === (d.better === "up") ? "good" : "bad";
}

export function todayTone(d: TodayData): TodayTone {
  switch (d.kind) {
    case "connection":
      return "bad";
    case "onsite":
      return d.signal === "sold_out" ? "warn" : "info";
    case "stock":
      return d.level === "out" ? "bad" : "warn";
    case "site":
      return "bad";
    case "rule":
      return "warn";
    case "pending":
      return "info";
    case "goal":
      return d.status === "met" ? "good" : d.status === "at_risk" ? "warn" : "bad";
    case "anomaly":
      return anomalyTone(d);
  }
}

/** 一条的稳定键：同一件事同一天是同一条（「今天先不看」按它记） */
export function todayKey(d: TodayData): string {
  switch (d.kind) {
    case "connection":
      return "connection:" + d.items.map((x) => x.id).sort().join(",");
    case "onsite":
      return d.signal === "sold_out" ? `onsite:sold_out:${d.onsite?.id ?? ""}:${d.handle ?? ""}`.slice(0, 280) : `onsite:${d.signal}:${d.page.id}:${d.signal === "stock" ? (d.product ?? "") : (d.theme ?? "")}`.slice(0, 280);
    case "stock":
      return `stock:${d.ontologyId}:${d.handle}:${d.level}`;
    case "site":
      return `site:${d.ontologyId}:${d.signal}:${d.day}`;
    case "rule":
      return `rule:${d.ruleId}:${d.at}`;
    case "pending":
      return "pending:" + [...d.reviews.map((x) => x.id), ...d.prepared.map((x) => x.sessionId), ...d.paused.map((x) => x.id)].sort().join(",");
    case "goal":
      return `goal:${d.ontologyId}:${d.goal}:${d.status}`;
    case "anomaly":
      return `anomaly:${d.ontologyId}:${d.metric}:${d.day}`;
  }
}

export const todayItem = (d: TodayData): TodayItem => ({ key: todayKey(d), kind: d.kind, score: todayScore(d), tone: todayTone(d), data: d });

/** 候选按重要性排好（打平按类的顺序、再按键），截到 TODAY_CANDIDATES_MAX */
export function rankToday(items: TodayItem[]): TodayItem[] {
  const order = (k: TodayKind) => TODAY_KINDS.indexOf(k);
  return [...items].sort((a, b) => b.score - a.score || order(a.kind) - order(b.kind) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).slice(0, TODAY_CANDIDATES_MAX);
}

// ---------------------------------------------------------------- 自适应降频

/** 一类的使用情况：ignored = 连续几次出现了却没人点（换天时结算）；lastShown = 最近一次出现在首页的日子；waiting = 那次出现之后还没点过 */
export type TodayKindState = { ignored: number; lastShown: string | null; waiting: boolean };
export type TodayPrefs = { muted: TodayKind[]; kinds: Partial<Record<TodayKind, TodayKindState>>; dismissed: Record<string, string> };
export const emptyTodayPrefs = (): TodayPrefs => ({ muted: [], kinds: {}, dismissed: {} });

/** 连续忽略几次起降频 */
export const TODAY_SLOW_AFTER = 3;
export const TODAY_SLOWER_AFTER = 6;

/** 一类现在多少天出现一次：1（每天）/ 3 / 7 */
export function todayCadence(s: TodayKindState | undefined): 1 | 3 | 7 {
  const n = s?.ignored ?? 0;
  return n >= TODAY_SLOWER_AFTER ? 7 : n >= TODAY_SLOW_AFTER ? 3 : 1;
}

const dayNumber = (ymd: string) => Math.round(Date.parse(ymd + "T00:00:00Z") / 86_400_000);

/** 这一类今天能不能出现：没关掉，且距上次出现够了间隔（今天已经出现过的照常出现，同一天里不忽隐忽现） */
export function todayAllowed(p: TodayPrefs, kind: TodayKind, day: string): boolean {
  if (p.muted.includes(kind)) return false;
  const s = p.kinds[kind];
  const gap = todayCadence(s);
  if (gap === 1 || !s?.lastShown || s.lastShown === day) return true;
  return dayNumber(day) - dayNumber(s.lastShown) >= gap;
}

const state = (p: TodayPrefs, kind: TodayKind): TodayKindState => ({ ignored: 0, lastShown: null, waiting: false, ...p.kinds[kind] });

/** 首页显示了这几类（每天第一次显示时结算上一次：出现了却没点 → 连续忽略 +1） */
export function todaySeen(p: TodayPrefs, kinds: TodayKind[], day: string): TodayPrefs {
  const next: TodayPrefs = { ...p, kinds: { ...p.kinds } };
  for (const k of new Set(kinds)) {
    const s = state(p, k);
    if (s.lastShown === day) continue;
    next.kinds[k] = { ignored: s.waiting ? s.ignored + 1 : s.ignored, lastShown: day, waiting: true };
  }
  return next;
}

export type TodayFeedback = "open" | "dismiss" | "mute" | "unmute" | "reset";

/**
 * 用户的反馈：open（点了「看看」之类）→ 连续忽略清零；dismiss（今天先不看）→ 这一条今天不再出现、算一次忽略；
 * mute（不再提醒这类）→ 这一类不再出现；unmute / reset（在「个性化」里恢复）→ 重新出现、恢复每天。
 * 只留最近 7 天的「今天先不看」。
 */
export function todayFeedback(p: TodayPrefs, action: TodayFeedback, kind: TodayKind, o: { key?: string; day: string }): TodayPrefs {
  const next: TodayPrefs = { muted: [...p.muted], kinds: { ...p.kinds }, dismissed: {} };
  for (const [k, d] of Object.entries(p.dismissed)) if (dayNumber(o.day) - dayNumber(d) < 7) next.dismissed[k] = d;
  const s = state(p, kind);
  if (action === "open") next.kinds[kind] = { ...s, ignored: 0, waiting: false };
  if (action === "dismiss") {
    if (o.key) next.dismissed[o.key] = o.day;
    next.kinds[kind] = { ...s, ignored: s.ignored + 1, waiting: false };
  }
  if (action === "mute" && !next.muted.includes(kind)) next.muted.push(kind);
  if (action === "unmute" || action === "reset") {
    next.muted = next.muted.filter((k) => k !== kind);
    next.kinds[kind] = { ignored: 0, lastShown: s.lastShown, waiting: false };
  }
  return next;
}

/** 从排好的候选里挑今天要显示的：关掉的类、没到间隔的类、今天先不看的不要；同一类最多 2 条（别的类不够再补）；最多 3 条 */
/** 按角色优先的板块（个人记忆里的 role，shared/onboarding.ts ROLE_TODAY_KINDS）排序时加的分：同等重要时先放这几类，盖不过连接断了这类要紧的 */
export const TODAY_PREFER_BOOST = 10;

export function pickToday(items: TodayItem[], p: TodayPrefs, day: string, max = TODAY_MAX, prefer: readonly TodayKind[] = []): TodayItem[] {
  const boosted = prefer.length ? items.map((x) => (prefer.includes(x.kind) ? { ...x, score: x.score + TODAY_PREFER_BOOST } : x)) : items;
  const original = new Map(items.map((x) => [x.key, x]));
  const allowed = rankToday(boosted).filter((x) => todayAllowed(p, x.kind, day) && p.dismissed[x.key] !== day);
  // 同一商品的库存卡（主按钮「准备暂停」广告）在显示：不再出在页面上推它的站内触达方案卡（两张卡方向相反）
  const pausing = new Set(allowed.flatMap((x) => (x.data.kind === "stock" ? [x.data.handle] : [])));
  const ok = allowed.filter((x) => !(x.data.kind === "onsite" && x.data.signal === "stock" && x.data.handle && pausing.has(x.data.handle)));
  const out: TodayItem[] = [];
  const per = new Map<TodayKind, number>();
  const rest: TodayItem[] = [];
  for (const x of ok) {
    if (out.length >= max) break;
    if ((per.get(x.kind) ?? 0) >= TODAY_SAME_KIND_MAX) {
      rest.push(x);
      continue;
    }
    out.push(x);
    per.set(x.kind, (per.get(x.kind) ?? 0) + 1);
  }
  for (const x of rest) if (out.length < max) out.push(x);
  return rankToday(out).map((x) => original.get(x.key) ?? x);
}

// ---------------------------------------------------------------- 写成一句话（固定模板，三语）

export type Tr = (source: string, params?: Params) => string;

/** 数字按格式与语言写：金额带币种、百分比、比值两位小数 */
export function todayNumber(v: number, format: TodayFormat, locale: Locale, currency?: string): string {
  const tag = LOCALE_TAG[locale];
  try {
    if (format === "currency" && currency) return new Intl.NumberFormat(tag, { style: "currency", currency, maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 }).format(v);
    if (format === "percent") return new Intl.NumberFormat(tag, { style: "percent", maximumFractionDigits: 1 }).format(v);
    if (format === "ratio") return new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  } catch {
    /* 不认识的币种：按数字写 */
  }
  return new Intl.NumberFormat(tag, { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 }).format(v);
}
/** 百分比（句子里的变化幅度，0.183 → 18.3%） */
const pct = (v: number, locale: Locale) => new Intl.NumberFormat(LOCALE_TAG[locale], { style: "percent", maximumFractionDigits: 1 }).format(Math.abs(v));

export type TodayActionId = "look" | "why" | "prepare_pause" | "confirm" | "review" | "reconnect" | "open" | "adjust" | "draft" | "dismiss";
/**
 * 点了以后在对话里接着做的那一条（首页「今天」的检测结果）：发消息时带上，服务端按它找回这一条（对象编号、数字），
 * Kumi 不用重新找、不用问编号——look 直接给答案（server/today/brief.ts），prepare_pause 直接出一张批量确认卡
 */
export type TodayAsk = { key: string; intent: "look" | "prepare_pause" };
export const TODAY_ASK_INTENTS = ["look", "prepare_pause"] as const;
/** prompt：发给 Kumi 的那句话（用户气泡里显示的就是它，短句，不带名单）；today：带上的这一条 */
/** draft：「生成草稿」（站内触达方案卡：按这一条的键在服务端建草稿并生成，然后打开编辑页）；dismiss：「不需要」（= 今天先不看） */
export type TodayActionView = { id: TodayActionId; label: string; primary: boolean } & ({ prompt: string; today?: TodayAsk } | { route: TodayRoute } | { draft: string } | { dismiss: true });
/** list：展开看的名单（规则命中的对象名，标题里不再列名字）；why：为什么提醒这一条（「为什么提醒」展开的一句，h 流 2.2） */
export type TodayView = { title: string; detail: string; actions: TodayActionView[]; list?: string[]; why: string };

/** 「09:00」/「10/16 09:00」：同一天只写时间 */
function whenText(at: number, now: number, locale: Locale, timeZone?: string): string {
  const tag = LOCALE_TAG[locale];
  const day = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const time = new Intl.DateTimeFormat(tag, { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at));
  if (day(at) === day(now)) return time;
  const md = new Intl.DateTimeFormat(tag, { timeZone, month: "numeric", day: "numeric" }).format(new Date(at));
  return `${md} ${time}`;
}

/** 「10/16」这样的日期（YYYY-MM-DD） */
const mdText = (ymd: string, locale: Locale) => new Intl.DateTimeFormat(LOCALE_TAG[locale], { timeZone: "UTC", month: "numeric", day: "numeric" }).format(new Date(ymd + "T00:00:00Z"));

/** 指标名去掉括号里的口径（「ROAS（平台口径）」→「ROAS」）：口径只在「怎么算的」里说一次 */
export const plainMetricTitle = (t: string): string => {
  const m = /^(.*?)\s*[（(][^（）()]+[）)]\s*$/.exec(t);
  return m && m[1].trim() ? m[1].trim() : t;
};
/** 中日文里以英数开头的指标名前面空一格：「昨天 ROAS 2.10」「昨天花费 ¥12,850」 */
const spaced = (title: string, locale: Locale) => (locale !== "en" && /^[A-Za-z0-9]/.test(title) ? " " + title : title);

/**
 * 一条怎么写、按钮做什么。tr 是翻译函数（界面传 t，服务端传 translate 绑定语言）；now / timeZone 只用来写时间。
 * 每条一句话（title）+ 一行出处（detail：来自哪条规则 / 哪条记录 / 哪个口径、什么时候），一两个按钮。
 */
export function todayView(item: TodayItem, o: { tr: Tr; locale: Locale; now: number; timeZone?: string }): TodayView {
  const { tr, locale } = o;
  const d = item.data;
  const when = (at: number) => whenText(at, o.now, locale, o.timeZone);
  switch (d.kind) {
    case "rule": {
      // 标题只写结论（几个、哪条提醒）；名字放进展开的名单（list），窄屏也不会把数字挤掉
      const type = d.typeTitle || tr("today::对象");
      const title = d.count ? tr("today::{n} 个{type}：{title}", { n: d.count, type, title: d.title }) : tr("today::「{title}」有新的提醒", { title: d.title });
      const detail = tr("today::来自你的提醒 · {when}", { when: when(d.at) });
      const actions: TodayActionView[] = [];
      if (d.prepared && d.sessionId) actions.push({ id: "confirm", label: tr("today::去确认"), primary: true, route: { name: "chat", sessionId: d.sessionId } });
      else if (d.typeName === "campaign" && d.objects.length)
        actions.push({ id: "prepare_pause", label: tr("today::准备暂停"), primary: true, prompt: tr("today::准备暂停「{title}」提醒的 {n} 个{type}", { title: d.title, n: d.count, type }), today: { key: item.key, intent: "prepare_pause" } });
      // 「看看」开一个对话直接给答案（复用这次的检测结果），不跳到规则设置；已经有会话的去会话
      actions.unshift(
        d.sessionId
          ? { id: "look", label: tr("today::看看"), primary: false, route: { name: "chat", sessionId: d.sessionId } }
          : { id: "look", label: tr("today::看看"), primary: false, prompt: tr("today::看看「{title}」提醒的 {n} 个{type}", { title: d.title, n: d.count, type }), today: { key: item.key, intent: "look" } },
      );
      const list = d.objects.map((x) => x.title).filter(Boolean);
      const why = tr("today::你的自动规则「{title}」条件满足了。规则在「自动化」里，随时能停、能改。", { title: d.title });
      return { title, detail, actions, why, ...(list.length ? { list } : {}) };
    }
    case "stock": {
      const title =
        d.level === "out"
          ? tr("today::主推商品「{product}」缺货了", { product: d.product })
          : d.outVariants > 0
            ? tr("today::主推商品「{product}」有 {n} 个款式缺货", { product: d.product, n: d.outVariants })
            : tr("today::主推商品「{product}」库存低：可售 {n} 件", { product: d.product, n: d.available ?? 0 });
      const detail = tr("today::按「{record}」记录 · 实时库存 · {when}", { record: d.record, when: when(d.at) });
      return {
        title,
        detail,
        why: tr("today::这件商品记在「{record}」里，是正在主推的；库存不够时广告还在推它，钱就白花了。", { record: d.record }),
        actions: [
          { id: "look", label: tr("today::看看"), primary: false, prompt: tr("today::主推商品「{product}」现在库存怎么样？哪些在投的广告活动还在推它？", { product: d.product }) },
          { id: "prepare_pause", label: tr("today::准备暂停"), primary: true, prompt: tr("today::把还在推主推商品「{product}」的在投广告活动准备暂停，先给我确认", { product: d.product }) },
        ],
      };
    }
    case "site":
      return siteView(item.key, d, o);
    case "anomaly": {
      const value = todayNumber(d.value, d.format, locale, d.currency);
      const mean = todayNumber(d.mean, d.format, locale, d.currency);
      const p = pct(d.change, locale);
      const metric = spaced(plainMetricTitle(displayName(d.metricTitle, locale)), locale);
      const title = d.change < 0 ? tr("today::昨天{metric} {value}，比前 7 天均值 {mean} 低 {pct}", { metric, value, mean, pct: p }) : tr("today::昨天{metric} {value}，比前 7 天均值 {mean} 高 {pct}", { metric, value, mean, pct: p });
      const platforms = d.provenance?.platforms?.length ? d.provenance.platforms.join(tr("、")) : "";
      const detail = platforms ? tr("today::{platforms} · {day} 与前 7 天比", { platforms, day: mdText(d.day, locale) }) : tr("today::{day} 与前 7 天比", { day: mdText(d.day, locale) });
      // 发给 Kumi 的那句话带上提醒自己的数与对比期间（3008 2026-10-25：只带变化幅度时模型自己除错了，回答「并没有高 16.1%」）
      const askParams = { day: d.day, metric: d.metricTitle, value, mean, from: addDays(d.day, -7), to: addDays(d.day, -1), pct: p };
      const ask = d.change < 0 ? tr("today::昨天（{day}）{metric}是 {value}，比前 7 天（{from}–{to}）均值 {mean} 低了 {pct}，为什么？", askParams) : tr("today::昨天（{day}）{metric}是 {value}，比前 7 天（{from}–{to}）均值 {mean} 高了 {pct}，为什么？", askParams);
      const why = d.change < 0 ? tr("today::昨天比前 7 天均值低了 {pct}，超出了平时的波动（变化超过 15%，且超过平时波动的 2 倍才提醒）。", { pct: p }) : tr("today::昨天比前 7 天均值高了 {pct}，超出了平时的波动（变化超过 15%，且超过平时波动的 2 倍才提醒）。", { pct: p });
      return { title, detail, why, actions: [{ id: "why", label: tr("today::看原因"), primary: true, prompt: ask }] };
    }
    case "goal": {
      // 数字放在前半句（窄屏只显示一行时也看得到），目标名放进出处行
      const actual = todayNumber(d.actual, d.format, locale, d.currency);
      const target = todayNumber(d.target, d.format, locale, d.currency);
      const projected = d.projected !== null ? todayNumber(d.projected, d.format, locale, d.currency) : "";
      const metric = plainMetricTitle(d.metric);
      const title =
        d.status === "met"
          ? tr("today::{metric} {actual}，已达成目标 {target}", { metric, actual, target })
          : d.status === "exceeded"
            ? tr("today::{metric} {actual}，已超出上限 {target}", { metric, actual, target })
            : d.status === "at_risk"
              ? tr("today::{metric}期末约 {projected}，会超出上限 {target}", { metric: spaced(metric, locale).trimStart() + (locale !== "en" && /[A-Za-z0-9]$/.test(metric) ? " " : ""), projected, target })
              : tr("today::{metric} {actual}，还没到目标 {target}", { metric, actual, target });
      const left = d.daysLeft > 0 ? tr("today::还剩 {n} 天", { n: d.daysLeft }) : tr("today::已到期");
      const pace = d.projected !== null && d.status !== "at_risk" && d.daysLeft > 0 ? tr("today::按现在的节奏期末约 {projected}", { projected }) : "";
      const detail = [tr("today::「{goal}」", { goal: d.goal }), left, pace].filter(Boolean).join(" · ");
      const actions: TodayActionView[] =
        d.status === "met"
          ? // 已达成：首页这一条就是答案，「看看」带上这一条，对话里直接用同一份进度（r14：点了还要等 78 秒重算、数还和首页差 0.01）
            [{ id: "look", label: tr("today::看看"), primary: false, prompt: tr("today::「{goal}」现在进度怎么样？", { goal: d.goal }), today: { key: item.key, intent: "look" } }]
          : [{ id: "adjust", label: tr("today::看怎么调"), primary: true, prompt: tr("today::「{goal}」现在进度怎么样？离目标还差多少、该怎么调？", { goal: d.goal }) }];
      const why =
        d.status === "met"
          ? tr("today::「{goal}」是团队记下的目标，Kumi 每天对一次进度：已经达成。", { goal: d.goal })
          : d.status === "exceeded"
            ? tr("today::「{goal}」是团队记下的目标，Kumi 每天对一次进度：已经超出上限。", { goal: d.goal })
            : d.status === "at_risk"
              ? tr("today::「{goal}」是团队记下的目标，Kumi 每天对一次进度：按现在的节奏，期末会超出上限。", { goal: d.goal })
              : tr("today::「{goal}」是团队记下的目标，Kumi 每天对一次进度：时间已经过了一部分，进度还没跟上。", { goal: d.goal });
      return { title, detail, actions, why };
    }
    case "pending": {
      const parts: string[] = [];
      if (d.reviews.length) parts.push(d.reviews.length === 1 ? tr("today::「{name}」在等你评审", { name: d.reviews[0].name }) : tr("today::{n} 个评审在等你", { n: d.reviews.length }));
      const preparedN = d.prepared.reduce((a, x) => a + x.count, 0);
      if (preparedN) parts.push(d.prepared.length === 1 && preparedN === 1 ? tr("today::「{name}」准备好的动作在等你确认", { name: d.prepared[0].title }) : tr("today::{n} 个准备好的动作在等你确认", { n: preparedN }));
      if (d.paused.length) parts.push(d.paused.length === 1 ? tr("today::「{name}」停了", { name: d.paused[0].title }) : tr("today::{n} 个自动化停了", { n: d.paused.length }));
      const title = parts.join(tr("today::；"));
      const detail = d.paused.length && !d.reviews.length && !preparedN ? tr("today::停了的自动化不会再运行，看看原因后可以恢复") : tr("today::处理完这一条会自动消失");
      const actions: TodayActionView[] = [];
      if (d.reviews.length) actions.push({ id: "review", label: tr("today::去评审"), primary: true, route: { name: "review", reviewId: d.reviews[0].id } });
      else if (d.prepared.length) actions.push({ id: "confirm", label: tr("today::去确认"), primary: true, route: { name: "chat", sessionId: d.prepared[0].sessionId } });
      if (d.paused.length) {
        const p = d.paused[0];
        actions.push({ id: "open", label: tr("today::看看"), primary: !actions.length, route: d.paused.length > 1 ? { name: "automations", tab: "paused" } : p.kind === "rule" ? { name: "rules", ontologyId: p.ontologyId ?? "", ruleId: p.id } : { name: "automation", id: p.id } });
      }
      const why = d.reviews.length || preparedN ? tr("today::这些事要你拍板才会继续，Kumi 不会替你做决定。") : tr("today::停了的自动化不会再替你做事，看看原因再决定要不要恢复。");
      return { title, detail, actions, why };
    }
    case "onsite":
      return onsiteView(item.key, d, o);
    case "connection": {
      const title = d.items.length === 1 ? tr("today::「{name}」的连接需要重新授权", { name: d.items[0].name }) : tr("today::{n} 个连接需要重新授权", { n: d.items.length });
      return {
        title,
        detail: tr("today::授权过期后，用到它的指标、自动规则都取不到数据"),
        why: tr("today::平台拒绝了 Kumi 的授权，不重新授权，这些数 Kumi 一个都取不到。"),
        actions: [{ id: "reconnect", label: tr("today::重新授权"), primary: true, route: { name: "connection", id: d.items[0].id, mcp: d.items[0].mcp } }],
      };
    }
  }
}

/** 站内触达方案卡：一句文案是标题（按检测到的事实写，不编），人群与页面、依据在出处行；「生成草稿」/「不需要」 */
function onsiteView(key: string, d: Extract<TodayData, { kind: "onsite" }>, o: { tr: Tr; locale: Locale; now: number; timeZone?: string }): TodayView {
  const { tr } = o;
  if (d.signal === "sold_out") {
    const name = d.onsite?.name ?? "";
    return {
      title: tr("today::「{product}」卖完了，站内触达「{name}」还在推它", { product: d.product ?? "", name }),
      detail: [tr("today::按「{record}」记录 · 实时库存", { record: d.record }), tr("today::投放在「{page}」", { page: d.page.name })].join(" · "),
      why: tr("today::这条站内触达是按「{product}」库存不多的方案卡做的；商品已经卖完，访客点进来也买不到，先停掉，补货后可以重新开始。", { product: d.product ?? "" }),
      actions: [
        { id: "prepare_pause", label: tr("today::停掉它"), primary: true, prompt: tr("today::「{product}」卖完了，把还在投放的站内触达「{name}」停掉，先给我确认", { product: d.product ?? "", name }) },
        { id: "dismiss", label: tr("today::不需要"), primary: false, dismiss: true },
      ],
    };
  }
  const copy =
    d.signal === "stock"
      ? tr("today::{product}库存不多了", { product: d.product ?? "" })
      : d.categories
        ? tr("today::{theme}：{categories}", { theme: d.theme ?? "", categories: d.categories })
        : (d.theme ?? "");
  const who = d.segment ? tr("today::「{name}」人群", { name: d.segment.name }) : d.persona ? tr("today::「{name}」画像", { name: d.persona.name }) : tr("today::全部访客");
  const form = d.form === "sticky_bar" ? tr("today::悬浮条") : tr("today::弹窗");
  const title = tr("today::在「{page}」对{who}弹一句「{copy}」", { page: d.page.name, who, copy });
  const basis =
    d.signal === "stock"
      ? tr("today::依据：「{record}」的主推商品「{product}」库存不多", { record: d.record, product: d.product ?? "" })
      : d.from
        ? tr("today::依据：季节主题「{theme}」{day} 开始", { theme: d.theme ?? "", day: mdText(d.from, o.locale) })
        : tr("today::依据：季节主题「{theme}」开始了", { theme: d.theme ?? "" });
  const detail = [tr("today::站内触达方案 · {form}", { form }), basis].join(" · ");
  const why =
    d.signal === "stock"
      ? tr("today::「{product}」记在「{record}」里正在主推，库存已经不多；「{page}」正在投放，告诉还在犹豫的访客「库存不多了」，常常能推一把（不写具体件数：库存一直在变）。卖完时 Kumi 会提醒你停掉。Kumi 只给方案：点「生成草稿」才会建，发布还要你确认。", { product: d.product ?? "", record: d.record, page: d.page.name })
      : tr("today::当季主题「{theme}」刚开始，「{page}」正在投放：在页面上提一句当季主题，让访客知道现在该看什么。Kumi 只给方案：点「生成草稿」才会建，发布还要你确认。", { theme: d.theme ?? "", page: d.page.name });
  return {
    title,
    detail,
    why,
    actions: [
      { id: "draft", label: tr("today::生成草稿"), primary: true, draft: key },
      { id: "dismiss", label: tr("today::不需要"), primary: false, dismiss: true },
    ],
  };
}

/**
 * 广告落地页的一条：一个活动写名字和数，多个活动写几个、名字和数进展开的名单。
 * 没到站（arrival）可能只是活动参数丢了、广告其实在带来生意：主按钮先「检查落地页」，暂停是次要的（设计复核 C2）
 */
function siteView(key: string, d: Extract<TodayData, { kind: "site" }>, o: { tr: Tr; locale: Locale }): TodayView {
  const { tr, locale } = o;
  const one = d.objects.length === 1 && d.count === 1 ? d.objects[0] : null;
  const platforms = d.platforms.join(" × ");
  const num = (v: number) => todayNumber(v, "number", locale);
  const money = (v: number) => todayNumber(v, "currency", locale, d.currency);
  const rate = (v: number | null) => (v === null ? "" : todayNumber(v, "percent", locale));
  const bounce = d.signal === "bounce";
  let title: string;
  let detail: string;
  let look: string;
  let pause: string;
  if (one) {
    title = bounce
      ? tr("today::「{campaign}」落地页跳出率升到 {rate}，广告还在花钱", { campaign: one.title, rate: rate(one.bounceRate) })
      : tr("today::「{campaign}」昨天广告点击 {clicks} 次，网站只记到 {visits} 次访问", { campaign: one.title, clicks: num(one.clicks ?? 0), visits: num(one.visits) });
    detail = bounce
      ? tr("today::昨天花费 {spend} · 前 7 天跳出率 {base} · {platforms}", { spend: money(one.spend), base: rate(one.baseBounceRate), platforms })
      : tr("today::昨天花费 {spend} · 平时每 100 次点击约 {n} 次到站 · {platforms}", { spend: money(one.spend), n: num(Math.round(one.basePer100 ?? 0)), platforms });
    look = bounce ? tr("today::看看「{campaign}」落地页跳出率为什么升高", { campaign: one.title }) : tr("today::检查「{campaign}」的落地页：点了广告为什么没到网站？", { campaign: one.title });
    pause = tr("today::准备暂停「{campaign}」", { campaign: one.title });
  } else {
    title = bounce ? tr("today::{n} 个广告活动的落地页跳出率升高，广告还在花钱", { n: d.count }) : tr("today::{n} 个广告活动点了广告却没到网站", { n: d.count });
    detail = tr("today::{platforms} · {day} 与前 7 天比", { platforms, day: mdText(d.day, locale) });
    look = bounce ? tr("today::看看落地页跳出率升高的 {n} 个广告活动", { n: d.count }) : tr("today::检查点了广告却没到网站的 {n} 个广告活动的落地页", { n: d.count });
    // 名单比总数少（超过显示上限）：写清只暂停名单里花费最高的这几个（代码复核 I3）
    const m = d.objects.length;
    pause =
      m < d.count
        ? bounce
          ? tr("today::准备暂停落地页跳出率升高、昨天花费最高的 {n} 个广告活动", { n: m })
          : tr("today::准备暂停点了广告却没到网站、昨天花费最高的 {n} 个广告活动", { n: m })
        : bounce
          ? tr("today::准备暂停落地页跳出率升高的 {n} 个广告活动", { n: m })
          : tr("today::准备暂停点了广告却没到网站的 {n} 个广告活动", { n: m });
  }
  const actions: TodayActionView[] = [
    { id: "look", label: bounce ? tr("today::看看") : tr("today::检查落地页"), primary: !bounce, prompt: look, today: { key, intent: "look" } },
    { id: "prepare_pause", label: tr("today::准备暂停"), primary: bounce, prompt: pause, today: { key, intent: "prepare_pause" } },
  ];
  // 名单带上数（一眼看出哪个更严重，设计复核 I4）
  const list = one
    ? undefined
    : d.objects.map((x) =>
        bounce
          ? tr("today::{campaign} · 跳出率 {base} → {rate} · 昨天花费 {spend}", { campaign: x.title, base: rate(x.baseBounceRate), rate: rate(x.bounceRate), spend: money(x.spend) })
          : tr("today::{campaign} · 点击 {clicks} → 到站 {visits} · 昨天花费 {spend}", { campaign: x.title, clicks: num(x.clicks ?? 0), visits: num(x.visits), spend: money(x.spend) }),
      );
  // 为什么提醒（「为什么提醒」展开的一句，h 流 2.2）
  const why = bounce
    ? tr("today::广告没收量，活动带来的访问却比平时更快离开：钱还在花，落地页没接住。昨天跳出率比前 7 天高 15 个百分点以上、至少 30 次访问才提醒。")
    : tr("today::广告点击了，网站上按活动参数却记不到相应的访问：落地页可能打不开，或跳转时丢了活动参数。比平时少一半以上、昨天至少 50 次点击才提醒。");
  return { title, detail, actions, why, ...(list ? { list } : {}) };
}

/**
 * 一条里能核对的数：检测结果里的全部数值（不含时间），加上名字里本来就有的数（目标「Q4 GMV 1,000 万」、商品「T 恤 2.0」、
 * 口径名）——名字是照抄的，不是算出来的；要核的是模板按格式写出来的数（值、均值、变化幅度、目标值）。
 */
export function todayFacts(item: TodayItem): number[] {
  const out = collectNumbers(item.data);
  const walk = (v: unknown, depth = 0): void => {
    if (depth > 6) return;
    if (typeof v === "string") for (const n of shownNumbers(v)) out.push(n.percent ? n.value / 100 : n.value);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(item.data);
  return out;
}

/**
 * 句子里找不到出处的数字（标题、出处行、点按钮时发给 Kumi 的那句话）：服务端存之前按三种语言各写一遍再核，有就不存这一条。
 * 与确认卡、选择题选项同一套核对（number-provenance.ts：带币种、百分比、带小数或 ≥ 1000 的数要能在结果里找到）。
 */
export function todayUnbacked(item: TodayItem, o: { tr: Tr; locale: Locale; now: number; timeZone?: string }): string[] {
  const v = todayView(item, o);
  return unbackedNumbers([v.title, v.detail, ...v.actions.map((a) => ("prompt" in a ? a.prompt : ""))], todayFacts(item));
}

// ---------------------------------------------------------------- 昨天的数（h 流 2.1：无配置也有内容）

/**
 * 「今天」顶部一行「昨天的数」的一格：全量检测给异常算的同一组关键指标（目标里的优先，再按 ROAS、花费、销售额、订单），
 * 不论有没有异常都留下来。mean / change：前 7 天至少 5 天有值、均值不为 0 时才有（不够时只写昨天的值）。
 */
export type TodayPulse = { metric: string; title: string; ontologyId: string; day: string; value: number; mean: number | null; change: number | null; format: TodayFormat; currency?: string; better: "up" | "down" | null; platforms: string[] };
export type PulseView = { label: string; value: string; delta: string | null; tone: TodayTone; prompt: string };
/** 一格最多放几个指标（与异常检测看的指标数一致） */
export const TODAY_PULSE_MAX = 3;
/** 变化小于这个比例写「和平时差不多」 */
const PULSE_FLAT = 0.005;

/** 一格怎么写：名字（去掉口径）、值、「比平时 +3%」、好坏、点了追问的那句话（带上数与对比期间，同「看原因」） */
export function pulseView(p: TodayPulse, o: { tr: Tr; locale: Locale }): PulseView {
  const { tr, locale } = o;
  const value = todayNumber(p.value, p.format, locale, p.currency);
  let delta: string | null = null;
  let tone: TodayTone = "info";
  if (p.change !== null && p.mean !== null) {
    if (Math.abs(p.change) < PULSE_FLAT) delta = tr("today::和平时差不多");
    else {
      // 与指标异常那一条同一精度（最多 1 位小数），同一个数两处写法一样
      const pctText = pct(p.change, locale);
      delta = tr("today::比平时 {delta}", { delta: (p.change > 0 ? "+" : "−") + pctText });
      if (p.better) tone = (p.change > 0) === (p.better === "up") ? "good" : "bad";
    }
  }
  // 指标名是本体里的（建的人的语言）：按界面语言换成词典里的叫法（「花费」→ spend / 広告費），同首页其余地方
  const metric = displayName(p.title, locale);
  const prompt =
    p.mean !== null
      ? tr("today::昨天（{day}）{metric}是 {value}，前 7 天（{from}–{to}）均值 {mean}，帮我拆开看看哪里变了", { day: p.day, metric, value, mean: todayNumber(p.mean, p.format, locale, p.currency), from: addDays(p.day, -7), to: addDays(p.day, -1) })
      : tr("today::昨天（{day}）{metric}是 {value}，帮我拆开看看", { day: p.day, metric, value });
  const label = plainMetricTitle(metric);
  // 英文词典里的叫法是小写（spend）：放在格子标题上首字母大写
  return { label: locale === "en" ? label.charAt(0).toUpperCase() + label.slice(1) : label, value, delta, tone, prompt };
}

/** GET /home/today */
export type TodayResponse = {
  /** pending：第一次打开，后台正在看（几秒后再取）；ready：已经看过 */
  status: "pending" | "ready";
  items: TodayItem[];
  /** 这份结果什么时候看的（整点增量也算） */
  computedAt: number | null;
  /** 有的数据这次没取到（平台限流、超时），下一次整点会再试 */
  partial: boolean;
  /** 没取到的是哪些（哪一类、哪个平台、为什么；整类都没取到时 whole）；界面按 todayGapsView 写成一行 */
  gaps: TodayGap[];
  /** 有没有可看的东西（有已发布的本体，或有过检测结果）；没有时首页显示起步卡（h 流 2.4） */
  hasData: boolean;
  /** 昨天的数（上一次全量检测；没有时空或没有） */
  pulse?: TodayPulse[];
  /** 真的还没有数据（没有看得到的已发布口径、也没有任何条目）：首页显示起步卡（h 流 2.4） */
  noData?: boolean;
};

// ---------------------------------------------------------------- 没取到的数据（fix/today-partial）

/** 一项没取到的：哪一类检测、哪个平台（认不出为 null）、为什么、这一类是不是整个都没取到（那这一类的提醒这次不会出现） */
export type TodayGapReason = "timeout" | "rate_limited" | "auth" | "setup" | "error";
export type TodayGap = { check: TodayKind; platform: string | null; reason: TodayGapReason; whole: boolean };

/** 来源名里认平台（显示名照写） */
const PLATFORMS: [RegExp, string][] = [
  [/shopify/i, "Shopify"],
  [/google\s*ads|google_ads/i, "Google Ads"],
  [/\bga4\b|google analytics/i, "GA4"],
  [/ptengine/i, "Ptengine"],
  [/\bmeta\b|facebook|instagram/i, "Meta"],
];
const platformIn = (s: string): string | null => PLATFORMS.find(([re]) => re.test(s))?.[1] ?? null;

/**
 * 检测里的一个错误 → 一项没取到的：错误可以是来源报告（{ source, code, status?, detail? }，compute_metric 的 sourceErrors）、
 * 「来源名：错误码」的字符串（库存取数），或者异常。原因：超时（超时 / 中止）> 限流（rate_limited / 429）> 平台那边缺权限或没开通（setup_required，
 * 连接是好的，C 成熟连接）> 授权（auth_failed / not_connected / 401 / 403）> 出错。
 */
export function todayGapOf(check: TodayKind, e: unknown, o: { whole?: boolean; platform?: string | null } = {}): TodayGap {
  const r = e && typeof e === "object" && !(e instanceof Error) ? (e as { source?: unknown; code?: unknown; status?: unknown; message?: unknown; detail?: { status?: unknown; timeout?: unknown } }) : null;
  const text = r ? [r.source, r.code, r.message].map((x) => String(x ?? "")).join(" ") : e instanceof Error ? `${e.name} ${e.message}` : String(e ?? "");
  const status = Number(r?.status ?? r?.detail?.status) || 0;
  const reason: TodayGapReason =
    r?.detail?.timeout === true || status === 504 || /timeout|timed out|aborted|abort|unreachable|HTTP 50[24]\b|超时|中止|タイムアウト/i.test(text)
      ? "timeout"
      : /rate_limited|rate limit|too many|限流/i.test(text) || status === 429
        ? "rate_limited"
        : /setup_required/i.test(text)
          ? "setup"
          : /auth_failed|not_connected|unauthori|forbidden|授权/i.test(text) || status === 401 || status === 403
            ? "auth"
            : "error";
  const platform = (r && typeof r.source === "string" ? platformIn(r.source) : null) ?? platformIn(text) ?? o.platform ?? null;
  return { check, platform, reason, whole: !!o.whole };
}

/** 同一类、同一平台、同一原因只留一项（有一项是整类没取到就算整类）；按提醒的先后排（库存在目标、异常前面），同一类里整类没取到的在前 */
export function mergeTodayGaps(gaps: TodayGap[]): TodayGap[] {
  const out: TodayGap[] = [];
  for (const x of gaps) {
    const hit = out.find((y) => y.check === x.check && y.platform === x.platform && y.reason === x.reason);
    if (hit) hit.whole ||= x.whole;
    else out.push({ ...x });
  }
  const order = (k: TodayKind) => TODAY_KINDS.indexOf(k);
  return out.map((x, i) => ({ x, i })).sort((a, b) => order(a.x.check) - order(b.x.check) || Number(b.x.whole) - Number(a.x.whole) || a.i - b.i).map((y) => y.x);
}

/** 每一类检测没取到时说的是什么数据（人话：「库存」「关键指标」，不写「指标数据」） */
const GAP_WHAT: Record<TodayKind, string> = {
  stock: msg("today::库存"),
  site: msg("today::落地页数据"),
  anomaly: msg("today::关键指标"),
  goal: msg("today::目标进度"),
  rule: msg("today::提醒"),
  pending: msg("today::待处理事项"),
  connection: msg("today::连接状态"),
  onsite: msg("today::站内触达方案"),
};
/** 为什么没取到（只在展开的列表里写；一行里不写原因） */
const GAP_REASON: Record<TodayGapReason, string> = {
  timeout: msg("today::平台这次响应太慢"),
  rate_limited: msg("today::平台这会儿请求太多"),
  auth: msg("today::授权过期了，要重新连接"),
  setup: msg("today::连接是好的，但平台那边缺权限或没开通"),
  error: msg("today::平台这次出错了"),
};

/**
 * 写成一行（最多点名 2 项，其余写「等 N 项」）与完整列表（展开 / 悬停看：每项为什么没取到、哪一类这次没法提醒）。
 *   一项：「Shopify 库存这次没取到，下个整点再看」；
 *   多项：「Shopify 库存、Meta 关键指标等 3 项这次没取到，下个整点再看」。
 * 没有时 line 为 null。
 */
export function todayGapsView(gaps: TodayGap[], tr: Tr): { line: string | null; full: string[] } {
  const list = mergeTodayGaps(gaps);
  if (!list.length) return { line: null, full: [] };
  const label = (x: TodayGap) => (x.platform ? tr("today::{platform} {what}", { platform: x.platform, what: tr(GAP_WHAT[x.check]) }) : tr(GAP_WHAT[x.check]));
  // 同一类、同一平台、不同原因合成一项（一行里只说「什么没取到」）
  const names = [...new Set(list.map(label))];
  const named = names.slice(0, 2).join(tr("、"));
  const head = names.length > 2 ? tr("today::{items}等 {n} 项", { items: named, n: names.length }) : named;
  const line = tr("today::{what}这次没取到，下个整点再看", { what: head });
  const full = list.map((x) => {
    const one = tr("today::{what}：{reason}", { what: label(x), reason: tr(GAP_REASON[x.reason]) });
    return x.whole ? tr("today::{gap}，这次没法提醒「{kind}」", { gap: one, kind: tr(TODAY_KIND_LABEL[x.check]) }) : one;
  });
  return { line, full };
}

/** GET /home/today/prefs：每一类关没关、现在多久出现一次 */
export type TodayPrefsView = { kinds: { kind: TodayKind; muted: boolean; cadence: 1 | 3 | 7 }[] };
export const todayPrefsView = (p: TodayPrefs): TodayPrefsView => ({ kinds: TODAY_KINDS.map((kind) => ({ kind, muted: p.muted.includes(kind), cadence: todayCadence(p.kinds[kind]) })) });

// ---------------------------------------------------------------- 对话里问「今天」（P0-5）

/**
 * 「今天有什么要注意的 / 今天怎么样」这一类问法（中英日）：对话里先复用首页「今天」的检测结果（同一口径、同一数字），
 * 不从头重算。只认整句是这个意思的（去掉语气词后整句匹配）；问具体指标的（「今天花了多少」「今天 ROAS 怎么样」）不算。
 */
const TODAY_INTENT_CJK: RegExp[] = [
  // 中文：今天 / 今日（的）+ 有什么要注意 / 需要关注 / 值得看 / 重点 / 情况 / 怎么样 / 提醒
  /^(今天|今日)(的)?(有(什么|啥|哪些)(事|事情|情况|问题|变化|异常|动静)?(需要|要|值得|得)?(我)?(注意|关注|留意|看|处理|跟进|知道)?(的)?(事|事情|地方|东西)?|(有什么|有啥)?(重点|要点|提醒|情况|异常|变化)|(整体|总体|大盘|投放|生意|店铺|数据)?(情况|表现)?(怎么样|如何|咋样|好吗|还好吗)|(要|需要)?(注意|关注|留意)(什么|啥|哪些)(事|地方)?)$/,
  /^有(什么|啥|哪些)(事|事情|情况)?(需要|要|值得)(我)?(注意|关注|留意|处理)(的)?(事|事情|地方)?(今天|今日)?$/,
  // 日文
  /^(今日|きょう)(は|の)?(何|なに)か?(注意|気をつけ|気にし|チェック|確認|見)(する|して|る|て|た)?(べき|ておく|ておくべき)?(こと|点|ところ)?(は|が)?(ある|あります)?$/,
  /^(今日|きょう)の(注意点|ポイント|状況|様子|ハイライト|アラート)(は)?$/,
  /^(今日|きょう)は?(どう|どんな感じ)(だった|かな)?$/,
];
const TODAY_INTENT_EN: RegExp[] = [
  /^(what|anything)( (should|do) (i|we)| (i|we) should| to| worth| that needs?)? ?(need to )?(watch|look at|pay attention to|know|check|focus on|keep an eye on|notice)( (about|on|for))? today$/,
  /^(how (are|is) (things|everything|it|business|we) (going|doing|looking)|what'?s (important|up|new|going on)|any (alerts|issues|updates)|what needs (my )?attention) today$/,
  /^today'?s? (highlights|priorities|alerts|summary|briefing)$/,
];
const TODAY_FILLER_CJK = /(请|麻烦|帮我|给我|跟我|你|我们|一下|看看|说说|讲讲|告诉我|吗|呢|吧|啊|呀|嘛|ですか|でしょうか|教えてください|教えて|ください)/g;
const TODAY_FILLER_EN = /\b(please|can you|could you|tell me|for me|hey kumi|kumi)\b/g;

export function todayIntent(text: string): boolean {
  const t = String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[,，.。!！?？、~～:：;；"“”‘’「」…]+/g, " ")
    .trim();
  if (!t || t.length > 40) return false;
  if (/[぀-ヿ一-鿿]/.test(t)) {
    const tight = t.replace(TODAY_FILLER_CJK, "").replace(/\s+/g, "");
    return TODAY_INTENT_CJK.some((re) => re.test(tight));
  }
  const en = t.replace(TODAY_FILLER_EN, " ").replace(/\s+/g, " ").trim();
  return TODAY_INTENT_EN.some((re) => re.test(en));
}
