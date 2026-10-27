/**
 * 「等你处理」前端的纯函数（docs/superpowers/specs/2026-10-26-d-design.md）：文案按界面语言写、等了多久、几点过期、分组、侧栏数字、首页一行、
 * DecisionRoute → 页面路由。页面、侧栏、首页、对话卡片都用这里的写法，三处一致。
 */
import { keepNumberWithUnit } from "../../../shared/i18n/index.ts";
import { DECISION_DEFAULT_URGENCY, decisionText, rankDecisions, type DecisionDesk, type DecisionGap, type DecisionItem, type DecisionKind, type DecisionRoute, type DecisionText } from "../../../shared/decisions.ts";
import type { Route } from "@/app/routes";
import { locale, localeTag, t } from "@/lib/i18n";

/** DecisionText → 界面语言的一句话（日文数字与单位不断开） */
export const tx = (x: DecisionText | undefined): string => {
  const s = decisionText(locale(), x);
  return locale() === "ja" ? keepNumberWithUnit(s) : s;
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** 等了多久：不到 1 分钟「刚刚」；分钟 / 小时 / 天 */
export function waitedText(since: number, now: number): string {
  const d = Math.max(0, now - since);
  if (d < MIN) return t("decisions::刚刚");
  if (d < HOUR) return t("decisions::等了 {n} 分钟", { n: Math.floor(d / MIN) });
  if (d < DAY) return t("decisions::等了 {n} 小时", { n: Math.floor(d / HOUR) });
  return t("decisions::等了 {n} 天", { n: Math.floor(d / DAY) });
}

/** 时刻：今天写「今天 23:00」、明天「明天 12:00」，再远写日期 */
export function whenText(at: number, now: number): string {
  const d = new Date(at);
  const n = new Date(now);
  const time = d.toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit", hour12: false });
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, n)) return t("decisions::今天 {time}", { time });
  if (sameDay(d, new Date(now + DAY))) return t("decisions::明天 {time}", { time });
  return d.toLocaleString(localeTag(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

/** 过期 / 截止：评审写「截止」，其余写「没处理就作废」 */
export function expiresText(item: Pick<DecisionItem, "kind" | "expiresAt">, now: number): string | null {
  if (!item.expiresAt) return null;
  const when = whenText(item.expiresAt, now);
  return item.kind === "review" ? t("decisions::{when} 截止", { when }) : t("decisions::{when} 前没处理就作废", { when });
}

/** 第二行：卡在哪 · 等了多久 · 过期（暖色的「还在花钱」单独画） */
export function blockerLine(item: DecisionItem, now: number): string {
  return [tx(item.blocker), waitedText(item.since, now), expiresText(item, now)].filter(Boolean).join(" · ");
}

/** 收起的行第二行（窄屏 / 有空再看）：有推荐写推荐与理由；有参考写参考；都没有写卡在哪 · 等了多久 · 截止（不留空行） */
export function collapsedLine(item: DecisionItem, now: number): string {
  if (item.recommendation) return t("decisions::推荐{text}：{reason}", { text: tx(item.recommendation.text), reason: tx(item.recommendation.reason) });
  // 收起时写出对照的是哪条（参考里的「这条」才指得到）
  if (item.reference) return item.reference.about ? t("decisions::参考 · 「{about}」：{text}", { about: item.reference.about, text: tx(item.reference.text) }) : t("decisions::参考：{text}", { text: tx(item.reference.text) });
  // 截止放在最前：手机上两行截断时最要紧的「几点前」不会被挤掉
  return [expiresText(item, now), tx(item.blocker), waitedText(item.since, now)].filter(Boolean).join(" · ");
}

/** hidden：本地已经拍板 / 正在等 5 秒的（不等重新取就从清单与数字里拿掉） */
export type DeskView = { blocking: DecisionItem[]; later: DecisionItem[]; blockingGaps: DecisionKind[]; laterGaps: DecisionKind[] };
export function deskView(desk: Pick<DecisionDesk, "items" | "gaps">, hidden: ReadonlySet<string> = new Set()): DeskView {
  const items = rankDecisions(desk.items.filter((x) => !hidden.has(x.id)));
  const gap = (u: "blocking" | "later") => desk.gaps.filter((g: DecisionGap) => DECISION_DEFAULT_URGENCY[g.kind] === u).map((g) => g.kind);
  return { blocking: items.filter((x) => x.urgency === "blocking"), later: items.filter((x) => x.urgency === "later"), blockingGaps: gap("blocking"), laterGaps: gap("later") };
}

/**
 * 侧栏：数字只数卡着的；有卡着的类取不到时「N+」；只剩不急的出项不出数；都没有不出这一项。
 * carry：每一类上次取到的卡着件数（store 记）。这次取不到的那几类沿用上次的件数（设计「取不到时沿用上次的数」，p2 打磨 5）；
 * 从来没取到过、又一件都不知道时不写「0+」，出项不出数（名字里写「有一部分暂时取不到」，见 badgeLabel）。
 */
export type BadgeView = { show: boolean; count: number; plus: boolean; text: string };
export function badgeView(desk: Pick<DecisionDesk, "items" | "gaps"> | null, hidden: ReadonlySet<string> = new Set(), fallback = 0, carry: Partial<Record<DecisionKind, readonly string[]>> = {}): BadgeView {
  if (!desk) return { show: fallback > 0, count: fallback, plus: false, text: fallback > 0 ? String(fallback) : "" };
  const v = deskView(desk, hidden);
  const plus = v.blockingGaps.length > 0;
  // 沿用上次取到的那几件，减掉其中本地刚拍过 / 正在等 5 秒的（只减上次那份里有的，不重复减更早拍过的）
  const count = v.blocking.length + v.blockingGaps.reduce((n, k) => n + (carry[k] ?? []).filter((id) => !hidden.has(id)).length, 0);
  return { show: count > 0 || plus || v.later.length > 0, count, plus, text: count ? `${count}${plus ? "+" : ""}` : "" };
}

/** 侧栏这一项的名字（读屏、悬停提示）：「3+ 项等你处理」/「等你处理（有一部分暂时取不到）」/「等你处理」 */
export function badgeLabel(b: Pick<BadgeView, "text" | "plus">): string {
  if (b.text) return t("{n} 项等你处理", { n: b.text });
  return b.plus ? t("nav::等你处理（有一部分暂时取不到）") : t("nav::等你处理");
}

/** 首页「今天」顶部一行 */
/** partial：卡着的某一类这次取不到、又一件都不知道——首页一行要写明，不能说成「只剩不急的」 */
export type HomeLine = { state: "blocking"; count: string; top: DecisionItem; later: number } | { state: "later"; later: number; partial?: true } | { state: "partial" } | { state: "none" };
export function homeLine(desk: Pick<DecisionDesk, "items" | "gaps"> | null, hidden: ReadonlySet<string> = new Set(), carry: Partial<Record<DecisionKind, readonly string[]>> = {}): HomeLine {
  if (!desk) return { state: "none" };
  const v = deskView(desk, hidden);
  // 件数与侧栏同一个算法（badgeView）：取不到的那一类沿用上次取到的件数
  if (v.blocking.length) return { state: "blocking", count: badgeView(desk, hidden, 0, carry).text, top: v.blocking[0], later: v.later.length };
  const partial = v.blockingGaps.length > 0;
  if (v.later.length) return { state: "later", later: v.later.length, ...(partial ? { partial: true as const } : {}) };
  return partial ? { state: "partial" } : { state: "none" };
}

/** DecisionRoute → 页面路由（与首页「今天」、通知同一个去处） */
export function routeOf(r: DecisionRoute): Route {
  switch (r.name) {
    case "chat":
      return { name: "chat", sessionId: r.sessionId };
    case "review":
      return { name: "review", reviewId: r.reviewId };
    case "automation":
      return { name: "automation", id: r.id };
    case "rules":
      return { name: "ontologyScene", id: r.ontologyId, rules: r.ruleId };
    case "ontology":
      return { name: "ontologyScene", id: r.ontologyId, ...(r.tab === "metrics" ? { tab: "metrics" as const } : { open: "pending" as const }) };
    case "connections":
      return { name: "connections", tab: "integrations", ...(r.integrationId ? { id: r.integrationId } : {}) };
    case "settings":
      return { name: "settings", tab: r.tab };
  }
}

/** 本地 5 秒等待：到点才真的拍板；这段时间里能撤销 */
export type Pending = { key: string; itemId: string; actionId?: string; receiptId?: string; input?: string; label: string; until: number };
export const secondsLeft = (p: Pick<Pending, "until">, now: number) => Math.max(0, Math.ceil((p.until - now) / 1000));
