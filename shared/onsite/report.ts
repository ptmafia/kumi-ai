/**
 * 站内触达的数据页签、结论与回流（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31；设计 §9.11）——前后端共用的契约与纯函数。
 *
 *   GET    /api/onsite-messages/:id/report?period=all|30d|7d[&refresh=1]  → OnsiteReport（对这条 view；数要对档案也有 view，看不到时 state no_access 说明原因）
 *   GET    /api/onsite-messages/stats?ids=a,b,…                           → { items: OnsiteStats[] }（资产库专用列「近 7 天」：与 period=7d 同一口径，日成绩同步时算好，不调 Ptengine）
 *   POST   /api/onsite-messages/:id/learnings  { note? }                  → OnsiteLearningView（手动「记一条结论」：编辑者以上 + 这条 edit；投放过才行）
 *   DELETE /api/onsite-messages/:id/learnings/:lid                        → { ok: true }（删掉一条结论）
 *   POST   /api/onsite-messages/:id/insights   {}                         → OnsiteInsights（AI 解读：1–2 条建议，每条带依据；编辑者以上 + edit）
 *   POST   /api/onsite-messages/:id/insights/:key/adopt { baseRev }       → { rev, label }（采用文案建议 = 一笔可撤回的创意修订；规则 / 人群建议由界面打开「更新投放」或改草稿）
 *   POST   /api/onsite-messages/:id/insights/:key/undo  { rev }           → { rev }（撤回采用的那一笔）
 *   POST   /api/onsite-messages/proposals/draft { key }                   → { id }（「今天」方案卡「生成草稿」：按服务端存的那张卡建草稿并生成，不收客户端给的内容）
 * 停止卡（POST …/:id/stop）多收 { conclusion?: boolean, note?: string }：停止时记一条结论（不带 = 不记；记不记进指纹 stopFingerprint；曝光不到 100 人不记，回 learning: small_sample）。
 * GET …/:id/stop-plan?conclusion=1 出「记结论」的那张卡（指纹按它算）。
 *
 * 数从哪来（CP-18 / CP-22 / CP-23）：曝光、点击、关闭、按天、按设备读 Ptengine（4.0 施策报告 / 5.0 experience_report，同一形状）；
 * 表单提交按 Kumi 收到的答卷数（form_responses.meta.onsite = 这条，提交时核对过来源）——弹窗里的 Kumi 表单在 iframe 里，Ptengine 记不到；
 * 目标是弹窗里那份 Kumi 表单时达成 = Kumi 答卷；是 Ptengine 转化目标时读 Ptengine。率都在去重人数上由 Kumi 算。
 */
import { msg } from "../i18n/index.ts";
import type { OnsiteUpdateInput } from "./api.ts";
import { abLearningClause } from "./ab.ts";

/** 曝光人数少于这个数时「数据还少，先不下结论」（与 A/B 判胜每版至少 100 人同一个门槛，shared/abtests/winrule.ts PROB_MIN_SAMPLE） */
export const ONSITE_MIN_SAMPLE = 100;
/** 「点击率连续下降」：一天至少这么多曝光才算进趋势（样本太少的日子跳过，不算断） */
export const ONSITE_TREND_MIN_VIEWS = 30;
/** 发布多久后还没有曝光就提醒「可能没装上」 */
export const ONSITE_QUIET_AFTER_MS = 24 * 3_600_000;
/** 一条站内触达最多记几条结论 */
export const ONSITE_LEARNINGS_MAX = 20;

export const ONSITE_PERIODS = ["all", "30d", "7d"] as const;
export type OnsitePeriod = (typeof ONSITE_PERIODS)[number];

/** 一组数（去重人数）与率；率在曝光为 0 时 null */
export type OnsiteNumbers = { views: number; clicks: number; closes: number; clickRate: number | null; closeRate: number | null };
export type OnsiteDay = OnsiteNumbers & { day: string; submits: number; goal: number | null };
export type OnsiteGoalView = {
  /** kumi_form：弹窗里那份 Kumi 表单（按 Kumi 答卷数）；ptengine：档案里的转化目标（读 Ptengine） */
  source: "kumi_form" | "ptengine";
  label: string;
  conversions: number;
  rate: number | null;
};
export type OnsiteReportProblem = { code: string; message: string };

export type OnsiteReport = {
  id: string;
  /**
   * not_started 还没投放过（草稿 / 发布中第一次）；ready 有数；unavailable 这次没取到（problem 写原因，可重试）；reconnect 档案要重新连接；
   * no_access 对档案没有查看权限（problem 写找谁）
   */
  state: "not_started" | "ready" | "unavailable" | "reconnect" | "no_access";
  problem: OnsiteReportProblem | null;
  period: OnsitePeriod;
  range: { start: string; end: string; timeZone: string } | null;
  totals: (OnsiteNumbers & { submits: number }) | null;
  goal: OnsiteGoalView | null;
  days: OnsiteDay[];
  devices: { pc: OnsiteNumbers & { submits: number }; mobile: OnsiteNumbers & { submits: number }; other: (OnsiteNumbers & { submits: number }) | null } | null;
  /** 表单提交来自哪份 Kumi 表单（弹窗里嵌的）；没有表单时 null */
  form: { id: string; name: string } | null;
  /** 曝光人数少于 ONSITE_MIN_SAMPLE：「数据还少，先不下结论」，率照写但不比较 */
  smallSample: boolean;
  /** 投放期间人群 / 页面 / 时机改过（更新投放生效的那天）：趋势上标分界 */
  changes: { day: string; fields: string[] }[];
  /** 点击率连续下降了几天（按天、曝光够的日子）；没有下降 0 */
  ctrDownDays: number;
  /** 发布 24 小时后还没有曝光（客户站可能没装上追踪代码） */
  quiet: boolean;
  learnings: OnsiteLearningView[];
  /** 能不能记结论 / 让 AI 解读（编辑者以上 + 这条 edit） */
  canEdit: boolean;
  /** 本体「触达日成绩」还没开始写的原因（数据包升级在草稿里等人发布；与 A/B 测试同一种说明） */
  ontology: { state: "draft" | "missing"; publishers: string[]; canPublish: boolean } | null;
  /** 在 Ptengine 打开施策报告（4.0 老界面）；5.0 只对开了新版的档案给 */
  openInPtengine: string | null;
  /** 投放用的档案（资产 id；档案要重新连接时「去重新连接」打开它） */
  profileId: string;
  fetchedAt: number;
};

/** 资产库「站内触达」专用列：近 7 天三项（与数据页签「近 7 天」同一口径；还没同步过时曝光 / 点击率 null） */
export type OnsiteStats = { id: string; views: number | null; clickRate: number | null; submits: number };

/** 一条结论（停止时或手动记的；那一刻的数冻结） */
export type OnsiteLearning = {
  id: string;
  /** stop 停止时、manual 手动、ab_end 结束 A/B 时（Task 32） */
  trigger: "stop" | "manual" | "ab_end";
  at: number;
  by: string;
  /** 一句话（记的人的语言）：「对「回访的换季敏感」人群，在「CICA 页」离开时弹出「试用装只剩 300 份」：点击率 12%，提交率 6.2%，14 天 214 条线索」 */
  sentence: string;
  note: string | null;
  form: "popup" | "sticky_bar";
  copy: string | null;
  /** 挂到哪里（检索用的名字；人群是本体对象、画像是企划画像、页面是落地页或客户站网址） */
  segment: { oid: string; name: string } | null;
  persona: { planId: string; name: string; plan: string | null } | null;
  pages: { id: string | null; name: string }[];
  start: string | null;
  numbers: { views: number; clickRate: number | null; closeRate: number | null; submits: number; submitRate: number | null; goal: { label: string; rate: number | null } | null; days: number };
  from: string | null;
  to: string | null;
  /** 这一轮开着 A/B 时的结果（Task 32；样本不够时不带，那一句只写整条的数） */
  ab?: import("./ab.ts").OnsiteAbLearning | null;
};
export type OnsiteLearningView = OnsiteLearning & { byName: string | null };

/** AI 解读的一条建议 */
export type OnsiteInsightChange =
  /** 文案：按 data-pt-id 换文字（标题 / 正文 / 按钮） */
  | { kind: "copy"; texts: { id: string; before: string; after: string }[] }
  /** 出现时机 / 频次（整份规则里只换这一项） */
  | { kind: "timing"; start?: unknown; frequency?: string }
  /** 收窄人群：换成档案里一个真实的人群对象 */
  | { kind: "audience"; segment: { ontologyId: string; oid: string; name: string } };
export type OnsiteInsightEvidence = { kind: "metric"; metric: "views" | "clickRate" | "closeRate" | "submitRate" | "goalRate" | "pcClickRate" | "mobileClickRate" | "ctrDownDays"; label: string; value: string } | { kind: "object"; id: string; label: string };
export type OnsiteInsight = {
  key: string;
  title: string;
  why: string;
  evidence: OnsiteInsightEvidence[];
  change: OnsiteInsightChange;
  /** open 还没处理；adopted 采用了（rev = 那一笔创意修订）；undone 撤回了；stale 文案在这之后改过，不能直接采用 */
  status: "open" | "adopted" | "undone" | "stale";
  rev: number | null;
};
export type OnsiteInsights = { at: number; creativeRev: number; items: OnsiteInsight[]; smallSample: boolean };
/** 页签上的解读：时机 / 人群建议带上要改成的投放设置（投放中打开「更新投放」卡，草稿直接采用） */
export type OnsiteInsightsView = Omit<OnsiteInsights, "items"> & { items: (OnsiteInsight & { input: OnsiteUpdateInput | null })[] };

// ── 纯函数 ─────────────────────────────────────────────────────

export const rateOf = (n: number, d: number): number | null => (d > 0 ? n / d : null);
export const numbersOf = (x: { views: number; clicks: number; closes: number }): OnsiteNumbers => ({ views: x.views, clicks: x.clicks, closes: x.closes, clickRate: rateOf(x.clicks, x.views), closeRate: rateOf(x.closes, x.views) });

/**
 * 点击率连续下降了几天：按天、只看曝光 ≥ ONSITE_TREND_MIN_VIEWS 的日子（样本少的跳过、不算断），从最近一天往前数严格下降的次数。
 * 例：12% → 10% → 9% → 7% 是 3（「连续 3 天下降」）。最近一个够格的日子比前一个高或持平就是 0。
 */
export function ctrDownDays(days: { views: number; clicks: number }[]): number {
  const rates = days.filter((d) => d.views >= ONSITE_TREND_MIN_VIEWS).map((d) => d.clicks / d.views);
  let n = 0;
  for (let i = rates.length - 1; i > 0; i--) {
    if (rates[i]! < rates[i - 1]!) n++;
    else break;
  }
  return n;
}

/** 百分比写法（0.1234 → 12.3%；没有 —） */
export const pctText = (v: number | null, digits = 1): string => (v === null || !Number.isFinite(v) ? "—" : `${(Math.round(v * 100 * 10 ** digits) / 10 ** digits).toFixed(digits).replace(/\.0+$/, "")}%`);

/** 结论那一句的源文案（服务端 translate、界面 t 都能用） */
export const LEARNING_TEXT = {
  sentence: msg("onsite-learning::对{who}，{where}，{when}{what}：{numbers}"),
  segment: msg("onsite-learning::「{name}」人群"),
  persona: msg("onsite-learning::「{name}」画像"),
  condition: msg("onsite-learning::条件人群"),
  all: msg("onsite-learning::全部访客"),
  page: msg("onsite-learning::在「{page}」"),
  pages: msg("onsite-learning::在「{page}」等 {n} 个页面"),
  noPage: msg("onsite-learning::在投放的页面上"),
  popup: msg("onsite-learning::弹出「{copy}」"),
  sticky: msg("onsite-learning::显示悬浮条「{copy}」"),
  popupNoCopy: msg("onsite-learning::弹出弹窗"),
  stickyNoCopy: msg("onsite-learning::显示悬浮条"),
  numbers: msg("onsite-learning::{days} 天曝光 {views} 人，点击率 {ctr}"),
  submits: msg("onsite-learning::，表单提交 {submits} 条（提交率 {sr}）"),
  goal: msg("onsite-learning::，「{goal}」达成率 {gr}"),
  ab: msg("onsite-learning::{sentence}；{ab}"),
} as const;

/** 写成一句话（tr = 服务端 translate 绑定语言 / 界面 t）：「对「回访的换季敏感」人群，在「CICA 页」，想离开时弹出「试用装只剩 300 份」：14 天曝光 3,400 人，点击率 12%，表单提交 214 条（提交率 6.3%）」 */
export function learningSentence(l: Pick<OnsiteLearning, "segment" | "persona" | "pages" | "form" | "copy" | "numbers" | "ab"> & { audience: "all" | "segment" | "persona" | "condition"; startText: string }, tr: (s: string, p?: Record<string, string | number>) => string, numberText: (n: number) => string = String): string {
  const L = LEARNING_TEXT;
  const who = l.segment ? tr(L.segment, { name: l.segment.name }) : l.persona ? tr(L.persona, { name: l.persona.name }) : l.audience === "condition" ? tr(L.condition) : tr(L.all);
  const first = l.pages[0]?.name;
  const where = !first ? tr(L.noPage) : l.pages.length > 1 ? tr(L.pages, { page: first, n: l.pages.length }) : tr(L.page, { page: first });
  const copy = l.copy?.trim();
  const what = l.form === "sticky_bar" ? (copy ? tr(L.sticky, { copy }) : tr(L.stickyNoCopy)) : copy ? tr(L.popup, { copy }) : tr(L.popupNoCopy);
  const n = l.numbers;
  let numbers = tr(L.numbers, { days: n.days, views: numberText(n.views), ctr: pctText(n.clickRate) });
  if (n.submits > 0) numbers += tr(L.submits, { submits: numberText(n.submits), sr: pctText(n.submitRate) });
  if (n.goal && n.goal.rate !== null) numbers += tr(L.goal, { goal: n.goal.label, gr: pctText(n.goal.rate) });
  const sentence = tr(L.sentence, { who, where, when: l.startText, what, numbers });
  // 这一轮开着 A/B（Task 32）：接上 A/B 的结论（谁胜出、提升多少、留下了哪一版）
  return l.ab ? tr(L.ab, { sentence, ab: abLearningClause(l.ab, tr) }) : sentence;
}
