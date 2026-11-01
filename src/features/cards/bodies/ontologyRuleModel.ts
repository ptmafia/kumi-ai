/**
 * 自动规则确认卡（ontology_rule，本体 P1 N7）的纯函数：试跑一行、现在符合的一行、费用、自动执行的警示、数据来源；
 * 卡上「修改」时收件人（通知负责人 / 只提醒我）与「同时请 Agent 分析」怎么写回参数 then。
 */
import { joinList, localeTag, t } from "@/lib/i18n";
import { msgSay, type TextMsg } from "@/features/ontology/readable";
import type { RuleBacktest, RulePreviewData, RuleThen } from "../../../../shared/ontology/rules";

/** 「10-31」这种短日期（按界面语言） */
export const shortDay = (day: string): string => new Date(`${day}T00:00:00Z`).toLocaleDateString(localeTag(), { month: "numeric", day: "numeric", timeZone: "UTC" });

const isFailed = (b: RulePreviewData["backtest"]): b is { failed: TextMsg } => !!b && "failed" in b;

/** 试跑的头一句：「按过去 30 天，这条规则会提醒 2 次：」/「一次也不会提醒」/ 出错的原因 */
export function backtestLine(b: RulePreviewData["backtest"]): { text: string; failed: boolean } | null {
  if (!b) return null;
  if (isFailed(b)) return { text: msgSay(b.failed), failed: true };
  // 库存只有当前值：不按历史回测，写现在的状态
  if ("currentOnly" in b) return { text: msgSay(b.currentOnly), failed: false };
  const r = b as RuleBacktest;
  if (!r.days) return { text: t("规则建好后从下一次检查开始算，现在还没有可以试跑的数据"), failed: false };
  if (!r.count) return { text: t("按过去 {days} 天的数据，这条规则一次也不会提醒", { days: r.days }), failed: false };
  return { text: r.count === 1 ? t("按过去 {days} 天的数据，这条规则会提醒 1 次：", { days: r.days }) : t("按过去 {days} 天的数据，这条规则会提醒 {n} 次：", { days: r.days, n: r.count }), failed: false };
}

/** 试跑里的一次：「10-31 春季拉新 A（负责人 Yuki）、品牌词 B 等 3 个」 */
export function fireLine(f: RuleBacktest["fires"][number]): string {
  const items = f.objects.map((o) => (o.owner ? t("{title}（负责人 {owner}）", { title: o.title, owner: o.owner }) : o.title));
  const list = joinList(items) + (f.more ? t("等 {n} 个", { n: f.objects.length + f.more }) : "");
  return t("{day} {list}", { day: shortDay(f.day), list });
}

/**
 * 现在符合的：按状态提醒（默认）「现在符合的 2 个，下一次检查就会提醒：宽楦系列 拉新、马拉松季 视频种草」；
 * 只在刚跌破时提醒的「现在符合的 1 个不会再补发通知：品牌词 B」
 */
export function currentLine(c: RulePreviewData["current"]): string | null {
  if (!c) return null;
  if (!c.count) return t("现在没有符合的");
  const list = joinList(c.titles) + (c.count > c.titles.length ? t("等") : "");
  if (c.byState) return c.count === 1 ? t("现在符合的 1 个，下一次检查就会提醒：{list}", { list }) : t("现在符合的 {n} 个，下一次检查就会提醒：{list}", { n: c.count, list });
  return c.count === 1 ? t("现在符合的 1 个不会再补发通知：{list}", { list }) : t("现在符合的 {n} 个不会再补发通知：{list}", { n: c.count, list });
}

/** 数据从哪来 */
/** 盯的是哪件：「只盯这件商品：「[Regina Pro] …」（链接名 boots-reginapro-black），现在可售 2,583 件」 */
export function watchingLine(w: NonNullable<RulePreviewData["watching"]>[number]): string {
  const stock = w.stock === undefined ? "" : w.stock === null ? t("，现在的库存取不到") : t("，现在可售 {n} 件", { n: w.stock.toLocaleString() });
  return t("只盯这件{type}：「{title}」（链接名 {key}）", { type: w.type, title: w.title, key: w.key }) + stock;
}

export function sourcesLine(s: RulePreviewData["sources"]): string | null {
  if (!s) return null;
  if ("native" in s) return t("读 Kumi 里的数据，不调用广告平台");
  return t("实时查询 {platforms} · 每次检查约 {n} 次调用", { platforms: joinList(s.platforms), n: s.calls });
}

/** 请 Agent 分析的费用（只在打开时写）；quota 给了时带上整个工作空间每天的上限（按套餐；0 = 套餐不含） */
export const costLine = (a: NonNullable<RulePreviewData["agent"]>, quota?: RulePreviewData["quota"]): string =>
  quota?.workspace === 0
    ? t("请「{agent}」分析：当前套餐不含自动规则请 Agent 分析，升级套餐后可用", { agent: a.name })
    : quota
      ? t("请「{agent}」分析：这条规则每天最多 {n} 次（整个工作空间每天合计最多 {ws} 次），按 Agent 的模型计费，记在你名下", { agent: a.name, n: a.perDay, ws: quota.workspace })
      : t("请「{agent}」分析：每天最多 {n} 次，按 Agent 的模型计费，记在你名下", { agent: a.name, n: a.perDay });

/** 费用上限（没打开请 Agent 分析时也写一句，真实模型走查 11 一般 10）：不花模型费用；打开后每天最多几次（按套餐） */
export const quotaLine = (quota: RulePreviewData["quota"]): string | null =>
  !quota
    ? null
    : quota.workspace === 0
      ? t("没有请 Agent 分析，不花模型费用；当前套餐不含自动规则请 Agent 分析")
      : t("没有请 Agent 分析，不花模型费用；要是打开，这条规则每天最多分析 {n} 次（整个工作空间每天合计最多 {ws} 次）", { n: quota.perRule, ws: quota.workspace });

/** 试运行的说明（设计 2026-11-01）：自动执行先准备好等确认，人点了「开始自动执行」才直接执行 */
export const autoTrialNote = (): string => t("先试运行：命中时准备好等你确认，记下本来会自动执行的；你在「自动规则」里点「开始自动执行」后才直接执行。");

/** 自动执行的警示 */
export const autoWarning = (a: NonNullable<RulePreviewData["auto"]>): string =>
  a.platforms.length ? t("会在没有人确认的情况下改 {platforms} 里的设置（{actions}）", { platforms: joinList(a.platforms), actions: joinList(a.actions) }) : t("会在没有人确认的情况下执行「{actions}」", { actions: joinList(a.actions) });

// ── 修改：收件人与请 Agent 分析（写回参数 then） ──

const thenOf = (args: Record<string, unknown>): RuleThen[] => (Array.isArray(args.then) ? (args.then as RuleThen[]) : []);

/** 现在通知谁：owner（负责人）/ creator（只提醒我）/ other（别的写法，卡上不改） */
export function recipientsOf(args: Record<string, unknown>): "owner" | "creator" | "other" {
  const n = thenOf(args).filter((x): x is { notify: string[] } => "notify" in x).flatMap((x) => x.notify);
  if (n.length === 1 && n[0] === "owner") return "owner";
  if (!n.length || (n.length === 1 && n[0] === "creator")) return "creator";
  return "other";
}
export function setRecipients(args: Record<string, unknown>, to: "owner" | "creator"): Record<string, unknown> {
  const rest = thenOf(args).filter((x) => !("notify" in x));
  return { ...args, then: [{ notify: [to] }, ...rest] };
}
export const agentOn = (args: Record<string, unknown>, agentId: string): boolean => thenOf(args).some((x) => "agent" in x && x.agent === agentId);
export function setAgent(args: Record<string, unknown>, a: { id: string; ask: string }, on: boolean): Record<string, unknown> {
  const rest = thenOf(args).filter((x) => !("agent" in x));
  return { ...args, then: on ? [...rest, { agent: a.id, ask: a.ask || t("看看原因，给出建议") }] : rest };
}
