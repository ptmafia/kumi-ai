/**
 * 自动规则抽屉与概览「管理」一行（本体 P1 N7）的纯函数：分组、现状一句话、状态、本月计数、运行记录一行。
 * 没有规则时「自动规则」一行不出现（计划 §I.2）；建规则只从对话来，这里没有「新建」。
 */
import { localeTag, t } from "@/lib/i18n";
import { formatTime } from "@/lib/format";
import { msg } from "../../../shared/i18n";
import type { BuildNote } from "../../../shared/ontology/build/profile";
import { rulesRowSummary, type RuleListItem, type RuleRunView } from "../../../shared/ontology/rules";

/** 抽屉与概览「管理」一行的标题：一组规则（英文复数），和单条的「自动规则」分开 */
export const RULES_TITLE = msg("rules-title::自动规则");

export const RULE_GROUPS = ["mine", "forMe", "others"] as const;
const GROUP_TITLE = { mine: () => t("rules::我建的"), forMe: () => t("rules::提醒我的"), others: () => t("rules::其他人的") };

/** 抽屉里的分组（空组不出现）；其他人的只有编辑者看得到（服务端已按权限给） */
export function groupRules(rules: RuleListItem[]): { group: (typeof RULE_GROUPS)[number]; title: string; items: RuleListItem[] }[] {
  return RULE_GROUPS.map((g) => ({ group: g, title: GROUP_TITLE[g](), items: rules.filter((r) => r.group === g) })).filter((g) => g.items.length > 0);
}

const noteText = (n: BuildNote | null | undefined) => (n ? t(n.message, n.params as never) : "");

/** 概览「管理 → 自动规则」的现状；没有规则返回 null（这一行不出现） */
export function rulesRowStatus(rules: RuleListItem[] | null): { text: string; warn: boolean } | null {
  if (!rules?.length) return null;
  const s = rulesRowSummary(rules);
  const parts = [s.running === 1 ? t("1 条在运行") : t("{n} 条在运行", { n: s.running })];
  if (s.firedToday) parts.push(s.firedToday === 1 ? t("今天提醒 1 次") : t("今天提醒 {n} 次", { n: s.firedToday }));
  if (s.problem) parts.push(t("有规则停了：{reason}", { reason: noteText(s.problem) }));
  else if (s.paused) parts.push(s.paused === 1 ? t("1 条已暂停") : t("{n} 条已暂停", { n: s.paused }));
  return { text: parts.join(" · "), warn: !!s.problem };
}

const day = (ms: number) => new Date(ms).toLocaleDateString(localeTag(), { month: "numeric", day: "numeric" });

/** 一条规则的状态：在运行 / 已暂停 / 静默到 10-19 / 已到期；只对自己静默、不再提醒我也写出来 */
export function ruleStatus(r: Pick<RuleListItem, "status" | "snoozedUntil" | "expiresAt" | "mySnoozeUntil" | "muted" | "pausedReason"> & { trial?: RuleListItem["trial"] }, now = Date.now()): { text: string; tone: "ok" | "neutral" | "warn" } {
  if (r.status === "expired") return { text: t("已到期"), tone: "warn" };
  if (r.status === "paused") return { text: r.pausedReason ? t("已暂停：{reason}", { reason: noteText(r.pausedReason) }) : t("已暂停"), tone: r.pausedReason ? "warn" : "neutral" };
  if (r.status === "snoozed" && r.snoozedUntil) return { text: t("静默到 {day}", { day: day(r.snoozedUntil) }), tone: "neutral" };
  if (r.muted) return { text: t("在运行 · 不再提醒你"), tone: "neutral" };
  if (r.mySnoozeUntil && r.mySnoozeUntil > now) return { text: t("在运行 · 对你静默到 {day}", { day: day(r.mySnoozeUntil) }), tone: "neutral" };
  if (r.trial) return { text: t("试运行中"), tone: "neutral" };
  if (r.expiresAt) return { text: t("在运行 · {day} 到期", { day: day(r.expiresAt) }), tone: "ok" };
  return { text: t("在运行"), tone: "ok" };
}

/** 本月计数：「本月：提醒 14 次 · 自动分析 6 次（约 $1.80）· 自动执行 2 次」（没有的项不写） */
export function monthText(m: RuleListItem["month"]): string {
  const parts = [m.notified === 1 ? t("提醒 1 次") : t("提醒 {n} 次", { n: m.notified })];
  const runs = m.agentRuns === 1 ? t("自动分析 1 次") : t("自动分析 {n} 次", { n: m.agentRuns });
  if (m.agentRuns) parts.push(m.agentCost ? t("{runs}（约 ${cost}）", { runs, cost: m.agentCost.toFixed(2) }) : runs);
  if (m.actions) parts.push(m.actions === 1 ? t("自动执行 1 次") : t("自动执行 {n} 次", { n: m.actions }));
  return t("本月：{list}", { list: parts.join(" · ") });
}

/** 运行记录的一行：「11-13 09:00 · 提醒了 1 个：新品测试 C」/「第一次检查，只记下现在符合的 1 个」/ 跳过、失败的原因 */
export function runLine(r: RuleRunView): string {
  const when = formatTime(r.at);
  if (r.error) return t("{when} · {reason}", { when, reason: noteText(r.error) });
  if (r.status !== "ok") return t("{when} · {reason}", { when, reason: r.notes.map(noteText).join(t("rules::；")) || t("没有检查") });
  if (r.baseline) return t("{when} · 第一次检查，只记下现在符合的 {n} 个，不补发通知", { when, n: r.hits });
  if (!r.count) return t("{when} · 符合 {n} 个，没有新的", { when, n: r.hits });
  // 一个数字；名单另外给（runNames，「看名单」展开），不铺名字墙
  return t("{when} · 提醒了 {n} 个", { when, n: r.count });
}

/** 运行记录里这次提醒了谁（「看名单」展开看）：记下的名字与没记下的个数 */
export function runNames(r: RuleRunView): { names: string[]; more: number } {
  return { names: r.objects.map((o) => o.title).filter(Boolean), more: r.more };
}

/** 运行记录里这次做了什么（准备了 / 已执行 / 提交评审 …） */
const ACTION_STATUS: Record<RuleRunView["actions"][number]["status"], string> = {
  prepared: msg("rules::准备好等确认"),
  done: msg("rules::已执行"),
  unknown: msg("rules::结果不明"),
  failed: msg("rules::执行失败"),
  review: msg("rules::已提交评审"),
  skipped: msg("rules::没做"),
  rejected: msg("rules::被拒绝"),
  expired: msg("rules::已过期"),
};
export const runActionText = (a: RuleRunView["actions"][number]) =>
  a.trial
    ? t("{action}「{object}」· {status}（试运行，本来会自动执行）", { action: a.actionTitle, object: a.title, status: t(ACTION_STATUS[a.status]) })
    : t("{action}「{object}」· {status}", { action: a.actionTitle, object: a.title, status: t(ACTION_STATUS[a.status]) });

/** 试运行的一句话（设计 2026-11-01）：本来会自动执行几次；还没有时说清命中后会怎样 */
export const trialText = (trial: NonNullable<RuleListItem["trial"]>): string =>
  trial.wouldAuto > 0
    ? t("试运行：本来会自动执行 {n} 次，都先准备好等你确认了。看过觉得对，就可以开始自动执行。", { n: trial.wouldAuto })
    : t("试运行：命中时先准备好等你确认，记下本来会自动执行的。看过觉得对，再开始自动执行。");

/** 「开始自动执行」确认框的说明：之后不再等确认、每次 / 每天上限、能撤回、能暂停 */
export const startAutoText = (limits: RuleListItem["limits"]): string =>
  t("之后命中时直接执行，不再等你确认：每次最多 {run} 个、每天最多 {day} 次。执行过的可以在会话里撤回；想停随时关掉开关。", { run: limits.actionsPerRun, day: limits.actionsPerDay });
