/**
 * 取数进度的人话（三语）：工作卡片上进行中这一步的说明（server/ontology/live-progress.ts → 运行事件 tool_progress）。
 * 只写用户看得懂的：平台名、已取几段、等几秒、第几次拆小、几件商品，加上这一步已用的时间。
 * 读屏另给一句粗的（announceText）：只在「在做什么」变了时才变（段数、秒数不算），配 aria-live="polite"，不每次都打断。
 */
import { joinList, locale, t } from "@/lib/i18n";
import type { LiveProgressItem } from "../../../shared/live-progress";
import type { StepProgress } from "./types";
import { formatElapsed } from "./runActivity";

const fetching = (platform: string) => t("正在从 {platform} 取数…", { platform });

/** 限流的等待已经过去了（按推送时刻算）：改写成「正在取数」，不让「等 5 秒」一直挂着 */
const waitOver = (it: Extract<LiveProgressItem, { kind: "wait" }>, at: number, now: number) => now >= at + it.seconds * 1000;

function itemText(it: LiveProgressItem, at: number, now: number): string {
  switch (it.kind) {
    case "fetch":
      return it.total > 1 ? t("正在从 {platform} 取数 · 已取 {done}/{total} 段", { platform: it.platform, done: it.done, total: it.total }) : fetching(it.platform);
    case "wait":
      return waitOver(it, at, now) ? fetching(it.platform) : t("{platform} 限流，等 {seconds} 秒后继续", { platform: it.platform, seconds: it.seconds });
    case "split":
      return t("数据量大，拆小了再取（第 {n} 次）", { n: it.attempt });
    case "sync":
      return it.seconds
        ? t("正在同步 {platform}：已回填 {done}/{total} 天，预计还要约 {minutes} 分钟", { platform: it.platform, done: it.done, total: it.total, minutes: Math.max(1, Math.round(it.seconds / 60)) })
        : t("正在同步 {platform}：已回填 {done}/{total} 天", { platform: it.platform, done: it.done, total: it.total });
    case "read":
      return it.count === 1 ? t("从 {platform} 读 1 件商品的库存", { platform: it.platform }) : t("从 {platform} 读 {count} 件商品的库存", { platform: it.platform, count: it.count });
  }
}

/** 几个平台同时在取：用分号隔开（中日文全角） */
// i18n-ignore：标点，按界面语言选
const joinItems = (parts: string[]) => [...new Set(parts)].join(locale() === "en" ? "; " : "；");

/**
 * 每个平台显示哪一条：限流等待还没结束时显示等待（同一平台别的几路报的段数先不显示），结束了显示那一条取数状态；
 * 只剩已经结束的等待时写「正在从 X 取数…」
 */
function shown(p: StepProgress, now: number): LiveProgressItem[] {
  const out: LiveProgressItem[] = [];
  const platforms = [...new Set(p.items.map((it) => it.platform))];
  for (const platform of platforms) {
    const mine = p.items.filter((it) => it.platform === platform);
    const wait = mine.find((it): it is Extract<LiveProgressItem, { kind: "wait" }> => it.kind === "wait");
    const other = mine.find((it) => it.kind !== "wait");
    out.push(wait && !waitOver(wait, p.at, now) ? wait : (other ?? wait!));
  }
  return out;
}

type SyncItem = Extract<LiveProgressItem, { kind: "sync" }>;

/**
 * 回填进度（sync_data 等回填时）：几类合成一句——「正在同步订单、每日广告花费 · 已回填 40 / 366 天 · 预计还要约 1 分钟 · 已用 1 秒」。
 * 天数取各类的平均（窗口相同），预计取最慢的一类；数字格式和本体页同步抽屉一致；用时写明「已用」，不和预计连读成「1 分 1 秒」
 */
function syncText(items: SyncItem[], elapsed: string): string {
  const types = joinList(items.map((it) => it.platform));
  const done = Math.round(items.reduce((n, it) => n + it.done, 0) / items.length);
  const total = Math.max(...items.map((it) => it.total));
  const seconds = Math.max(0, ...items.map((it) => it.seconds ?? 0));
  const eta = seconds ? t(" · 预计还要约 {minutes} 分钟", { minutes: Math.max(1, Math.round(seconds / 60)) }) : "";
  return t("正在同步{types} · 已回填 {done} / {total} 天{eta} · 已用 {elapsed}", { types, done, total, eta, elapsed });
}

/** 看得见的那一行：各平台在做什么 · 这一步已用的时间 */
export function progressText(p: StepProgress, now: number): string {
  const elapsed = formatElapsed(Math.max(0, now - p.since));
  const items = shown(p, now);
  if (items.length && items.every((it) => it.kind === "sync")) return syncText(items as SyncItem[], elapsed);
  const what = joinItems(items.map((it) => itemText(it, p.at, now)));
  return `${what} · ${elapsed}`;
}

/** 读屏用的一句：只说在做什么（不带段数、秒数），变了才播 */
export function announceText(p: StepProgress, now: number): string {
  return joinItems(
    shown(p, now).map((it) => {
      if (it.kind === "fetch" || (it.kind === "wait" && waitOver(it, p.at, now))) return fetching(it.platform);
      if (it.kind === "wait") return t("{platform} 限流，稍后继续", { platform: it.platform });
      if (it.kind === "split") return t("数据量大，拆小了再取");
      if (it.kind === "sync") return t("正在同步{types}", { types: it.platform });
      return itemText(it, p.at, now);
    }),
  );
}
