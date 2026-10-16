/**
 * 自动化列表与详情的纯函数（设计 docs/superpowers/specs/2026-10-15-automations-design.md）：时间怎么说、状态与原因（人话）、最近一次、筛选。
 * 按时间的与按条件的（本体自动规则）用同一套叫法：运行中 / 已暂停 / 已结束；原因不露实现细节（shared/implementation-leak.ts）。
 */
import { joinList, t } from "@/lib/i18n";
import { formatTime } from "@/lib/format";
import { msg } from "../../../shared/i18n";
import type { BuildNote } from "../../../shared/ontology/build/profile";
import { technicalReason, type AutomationListItem, type AutomationRunView, type AutomationSchedule } from "../../../shared/automations";
import type { AutomationTab } from "@/app/routes";

const WEEKDAY = [msg("weekday::周一"), msg("weekday::周二"), msg("weekday::周三"), msg("weekday::周四"), msg("weekday::周五"), msg("weekday::周六"), msg("weekday::周日")];
export const weekdayName = (d: number) => t(WEEKDAY[(d - 1 + 7) % 7]);

/** 浏览器所在时区和工作空间时区一样时不写时区 */
const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
};
const zoneSuffix = (tz: string | undefined) => (tz && tz !== localZone() ? t("（{tz}）", { tz }) : "");

/** 「每天 09:00」「每周一、周四 10:00」「每月 1、15 号 08:00」（时间是工作空间时区；和浏览器时区不同时带上时区） */
export function scheduleText(s: AutomationSchedule, tz?: string): string {
  const when =
    s.freq === "daily"
      ? t("每天 {time}", { time: s.time })
      : s.freq === "weekly"
        ? s.days.length === 7
          ? t("每天 {time}", { time: s.time })
          : t("每{days} {time}", { days: joinList(s.days.map(weekdayName)), time: s.time })
        : t("每月 {days} 号 {time}", { days: joinList(s.days.map(String)), time: s.time });
  return when + zoneSuffix(tz);
}

/** 自动规则的检查时间：daily@09:00 →「每天 09:00 检查」；hourly →「每小时检查」 */
export function checkText(check: string | undefined, tz?: string): string {
  if (check === "hourly") return t("每小时检查");
  const m = /^daily@(\d{2}:\d{2})$/.exec(check ?? "");
  return m ? t("每天 {time} 检查", { time: m[1] }) + zoneSuffix(tz) : t("每天检查");
}

export const whenText = (it: Pick<AutomationListItem, "trigger" | "schedule" | "check" | "timezone">) => (it.trigger === "time" && it.schedule ? scheduleText(it.schedule, it.timezone) : checkText(it.check, it.timezone));

/** 触发方式那一小行：「按时间 · 发给我」「按条件 · 公共本体」 */
export function triggerText(it: Pick<AutomationListItem, "trigger" | "recipients" | "mine" | "ontologyName">): string {
  if (it.trigger === "condition") return it.ontologyName ? t("按条件 · {name}", { name: it.ontologyName }) : t("按条件");
  const n = it.recipients ?? 1;
  return n <= 1 && it.mine ? t("按时间 · 发给我") : t("按时间 · 发给 {n} 人", { n });
}

/** 原因（BuildNote）→ 一句人话；带实现细节（工具名、字段名、路径、端口…）的换成通用说法 */
export function noteText(n: BuildNote | null | undefined): string {
  if (!n) return "";
  const text = t(n.message, n.params as never);
  return technicalReason(text) ? t("出了点问题，稍后会再试；一直不好就在对话里问 Kumi") : text;
}

export type StatusView = { label: string; tone: "ok" | "neutral" | "warn" | "info"; reason: string };

/** 状态：运行中 / 等你确认 / 已暂停（带原因与怎么恢复）/ 静默中 / 已结束 */
export function statusOf(it: Pick<AutomationListItem, "status" | "pausedReason" | "trigger" | "last">): StatusView {
  if (it.status === "paused") return { label: t("已暂停"), tone: it.pausedReason ? "warn" : "neutral", reason: noteText(it.pausedReason) };
  if (it.status === "expired") return { label: it.trigger === "time" ? t("已结束") : t("已到期"), tone: "neutral", reason: noteText(it.pausedReason) };
  if (it.status === "snoozed") return { label: t("静默中"), tone: "neutral", reason: "" };
  return { label: t("运行中"), tone: "ok", reason: "" };
}

/** 最近一次：「今天 09:00 · 命中 3 个」「10/13 10:00 · 已完成」+ 下面一小行（摘要 / 原因） */
export function lastText(it: Pick<AutomationListItem, "trigger" | "last" | "nextAt">, now = Date.now()): { line: string; sub: string; tone: "ok" | "neutral" | "warn" } {
  const l = it.last;
  if (!l) return { line: t("还没运行过"), sub: it.nextAt ? t("下次 {time}", { time: formatTime(it.nextAt, now) }) : "", tone: "neutral" };
  const when = formatTime(l.at, now);
  const note = noteText(l.note ?? null);
  if (it.trigger === "condition") {
    if (l.status === "ok") return l.count ? { line: t("{when} · 命中 {n} 个", { when, n: l.count }), sub: t("已提醒"), tone: "ok" } : { line: t("{when} · 没有新命中", { when }), sub: "", tone: "neutral" };
    if (l.status === "failed") return { line: t("{when} · 检查出错", { when }), sub: note, tone: "warn" };
    if (l.status === "paused") return { line: t("{when} · 没有检查", { when }), sub: note, tone: "neutral" };
    return { line: t("{when} · 跳过了", { when }), sub: note, tone: "neutral" };
  }
  switch (l.status) {
    case "done":
      return { line: t("{when} · 已完成", { when }), sub: l.summary ?? "", tone: "ok" };
    case "running":
    case "queued":
      return { line: t("{when} · 正在运行", { when }), sub: "", tone: "neutral" };
    case "failed":
      return { line: t("{when} · 没跑完", { when }), sub: note, tone: "warn" };
    case "missed":
      return { line: t("{when} · 错过了", { when }), sub: note, tone: "neutral" };
    default:
      return { line: t("{when} · 没有运行", { when }), sub: note, tone: "warn" };
  }
}

/** 一次运行（详情的「最近运行」）：状态标签与说明 */
export function runView(r: AutomationRunView): { label: string; tone: "ok" | "neutral" | "warn" | "info"; detail: string } {
  if (r.waiting) return { label: t("等你确认"), tone: "info", detail: t("运行里有一步要改设置，在会话里确认后接着做") };
  switch (r.status) {
    case "done":
      return { label: t("已完成"), tone: "ok", detail: r.summary || noteText(r.note) };
    case "running":
    case "queued":
      return { label: t("正在运行"), tone: "neutral", detail: "" };
    case "failed":
      return { label: t("没跑完"), tone: "warn", detail: noteText(r.note) };
    case "missed":
      return { label: t("错过了"), tone: "neutral", detail: noteText(r.note) };
    default:
      return { label: t("没有运行"), tone: "warn", detail: noteText(r.note) };
  }
}

/** 筛选（全部 / 我建的 / 运行中 / 已暂停） */
export function filterItems(items: AutomationListItem[], tab: AutomationTab): AutomationListItem[] {
  if (tab === "mine") return items.filter((x) => x.mine);
  if (tab === "active") return items.filter((x) => x.status === "active" || x.status === "snoozed");
  if (tab === "paused") return items.filter((x) => x.status === "paused" || x.status === "expired");
  return items;
}

/** 列表顺序：有问题的（暂停且有原因）在前，其次运行中，最后已暂停 / 已结束；同组按下一次时间 */
export function sortItems(items: AutomationListItem[]): AutomationListItem[] {
  const rank = (x: AutomationListItem) => (x.status === "paused" && x.pausedReason ? 0 : x.status === "active" || x.status === "snoozed" ? 1 : 2);
  return [...items].sort((a, b) => rank(a) - rank(b) || (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity));
}

/** 空状态与页头下的「也可以直接在对话里说」：营销场景的例子（点了预填进 Kumi） */
export const EXAMPLES = [msg("每天早上 9 点帮我盯 Meta，ROAS 低于 1 就提醒我"), msg("每周一 10 点把上周投放复盘发给我"), msg("日预算花到 90% 时告诉我")];

/** 在对话里修改：预填给 Kumi 的一句话 */
export const editPrompt = (title: string) => t("修改自动化「{title}」：", { title });

/** 接管「需要处理」里的自动化前的说明：会发生什么、对谁有影响 */
export const takeoverText = (creator: string) =>
  creator
    ? t("接管后改由你的身份运行，你会看到并能修改它每次做什么；{name}会收到通知、保留查看。接管后它仍是暂停的，确认没问题再恢复。", { name: creator })
    : t("接管后改由你的身份运行，你会看到并能修改它每次做什么。接管后它仍是暂停的，确认没问题再恢复。");

/** 工作空间所有者立刻运行 / 检查别人的自动化前的说明（不能用别人的身份立刻跑一次：先接管） */
export const runAsTakeoverText = (runner: string, cond: boolean) =>
  cond
    ? runner
      ? t("现在以「{name}」的身份运行。立刻检查会改为以你的身份运行（之后到点也是），按你的权限取数；{name}会收到通知。", { name: runner })
      : t("立刻检查会改为以你的身份运行（之后到点也是），按你的权限取数；原创建者会收到通知。")
    : runner
      ? t("现在以「{name}」的身份运行。立刻运行会改为以你的身份运行（之后到点也是），按你的权限取数、结果照常发给收件人；{name}会收到通知。", { name: runner })
      : t("立刻运行会改为以你的身份运行（之后到点也是），按你的权限取数、结果照常发给收件人；原创建者会收到通知。");

/** 删除「需要处理」里的自动化前的说明 */
export const orphanDeleteText = (creator: string) =>
  creator ? t("这个自动化和它的运行记录会一起删掉；{name}会收到通知。已经存到资产库的结果保留。", { name: creator }) : t("这个自动化和它的运行记录会一起删掉。已经存到资产库的结果保留。");
