/**
 * 按需同步的界面逻辑（S，设计 §5「全部状态」§6「文案」）：确认卡的几行、本体页「同步到 Kumi 的数据」一行的现状、抽屉里每个类型的状态与按钮。
 * 纯函数（node 测试直接加载）；服务端形状见 shared/ontology/sync.ts（SyncView）与 shared/ontology/sync-card.ts（SyncCardData）。
 */
import { joinList, locale, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import type { Tone } from "@/components/StatusPill";
import type { SyncCardData } from "../../../shared/ontology/sync-card";
import type { SyncKind, SyncView } from "../../../shared/ontology/sync";

export const SYNC_TITLE = msg("同步到 Kumi 的数据");

/** 整数按界面语言分组（32,000）：条数和上限都写全，不缩写（「3.2 万 条」读着别扭，三语也不一致） */
export function countText(n: number): string {
  const l = locale();
  return new Intl.NumberFormat(l === "zh" ? "zh-CN" : l === "ja" ? "ja-JP" : "en-US").format(Math.round(n));
}

const percentText = (r: number) => `${r < 0.01 && r > 0 ? "<1" : Math.round(r * 100)}%`;

/** 「大约 6 分钟」/「不到 1 分钟」；超过 90 分钟写小时 */
export function minutesText(minutes: number): string {
  if (minutes <= 1) return t("不到 1 分钟");
  if (minutes > 90) return t("约 {h} 小时", { h: Math.round(minutes / 6) / 10 });
  return t("约 {n} 分钟", { n: minutes });
}

/** 之后怎么更新（按类型的种类） */
export function cadenceText(kind: SyncKind): string {
  return kind === "event" ? t("每小时更新最近 3 天，每天重新核对最近 35 天（退款、取消、平台回补）") : t("每天整体更新一次");
}

const itemText = (x: SyncCardData["items"][number]) => (x.platforms.length ? t("{type}（{platforms}）", { type: x.title, platforms: joinList(x.platforms) }) : x.title);

/** 带年份的日期，按界面语言（2025/9/25、9/25/2025） */
export function dayText(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return new Intl.DateTimeFormat(locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : "en-US", { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** 确认卡里「随时停」那一行：可以点，直接打开本体页的同步抽屉 */
export const SYNC_STOP_ROW = msg("随时停");

/** 确认卡的几行：[标题, 内容]；warnings：会超过容量时的提醒 */
export function syncCardRows(d: SyncCardData): { rows: [string, string][]; note: string; warnings: string[] } {
  const todo = d.items.filter((x) => !x.already);
  const already = d.items.filter((x) => x.already);
  const rows: [string, string][] = [];
  rows.push([t("同步"), joinList(todo.map(itemText)) + (already.length ? t("；{types} 已在同步，不重复", { types: joinList(already.map((x) => x.title)) }) : "")]);
  rows.push([t("回填"), t("从 {from} 起（约 {months} 个月）；从最近的日期往前补，补好的部分先能用", { from: dayText(d.from), months: d.months })]);
  const e = d.estimate;
  const size =
    e.rows === null
      ? e.limit === null
        ? t("条数开始同步后才知道")
        : t("条数开始同步后才知道；套餐存储额度已用 {used} / {limit} 条", { used: countText(e.used), limit: countText(e.limit) })
      : e.limit === null || e.percent === null
        ? t("约 {rows} 条（你的套餐不限存储条数）", { rows: countText(e.rows) })
        : t("约 {rows} 条，占套餐存储额度的 {percent}（同步后 {after} / {limit} 条）", { rows: countText(e.rows), percent: percentText(e.percent), after: countText(e.used + e.rows), limit: countText(e.limit) });
  rows.push([t("预计"), e.minutes ? t("{size} · 回填{time}", { size, time: minutesText(e.minutes) }) : size]);
  const kinds = [...new Set(todo.map((x) => x.kind))];
  rows.push([t("之后"), kinds.length === 1 ? cadenceText(kinds[0]) : joinList(todo.map((x) => t("{type}{cadence}", { type: x.title, cadence: cadenceText(x.kind) })))]);
  rows.push([t("用谁的连接"), t("你的 {platforms} 连接", { platforms: joinList(d.platforms) })]);
  rows.push([t("谁能用"), t("能用本体的成员都能用这些数据算")]);
  rows.push([t(SYNC_STOP_ROW), t("在「同步到 Kumi 的数据」里暂停，或停止并删除已同步的数据")]);
  const warnings = e.over ? [t("按估算会超过套餐存储额度：到上限时同步会暂停，已同步的照常能算。可以先缩短回填，或升级套餐")] : [];
  return { rows, note: t("邮箱、手机这类个人信息不存"), warnings };
}

// ---------------------------------------------------------------- 本体页

export type SyncState = { label: string; tone: Tone; detail: string };

const timeText = (ms: number) => new Intl.DateTimeFormat(locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : "en-US", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));

/** 一个类型现在怎么样：标签、色调、一句话 */
export function syncState(v: SyncView): SyncState {
  if (v.status === "backfilling") {
    const p = v.progress;
    const eta = v.etaSeconds ? t("，预计还要{time}", { time: minutesText(Math.max(1, Math.round(v.etaSeconds / 60))) }) : "";
    return { label: t("sync::回填中"), tone: "info", detail: v.kind === "snapshot" ? t("第一次取数中{eta}", { eta }) : t("已回填 {done} / {total} 天{eta}", { done: p.done, total: p.total, eta }) };
  }
  if (v.status === "paused") {
    if (v.pausedReason === "quota") return { label: t("sync::已暂停"), tone: "warn", detail: v.error ? t(v.error.message, v.error.params) : t("本体对象数到了套餐上限，同步已暂停；已同步的数据照常能算") };
    if (v.paused) return { label: t("sync::已暂停"), tone: "neutral", detail: t("{name} {time} 暂停 · 已同步的数据照常能算，不再更新", { name: v.paused.by, time: timeText(v.paused.at) }) };
    return { label: t("sync::已暂停"), tone: "neutral", detail: t("已同步的数据照常能算，不再更新") };
  }
  if (v.status === "error") {
    const why = v.error ? t(v.error.message, v.error.params) : t("同步出错了");
    // 连接失效：任务留着隔一阵自己再试（server/ontology/sync.ts），连好后不用点
    const code = v.error?.code;
    return { label: t("sync::出错"), tone: "err", detail: code === "not_connected" ? t("{reason}。重新连好后会自动接着同步", { reason: why }) : code === "setup_required" ? t("{reason}。补好后会自动接着同步", { reason: why }) : why };
  }
  if (v.updating) return { label: t("sync::正在更新"), tone: "info", detail: v.asOf ? t("正在取最新的数据 · 数据截至 {time}", { time: timeText(v.asOf) }) : t("正在取最新的数据") };
  return { label: t("sync::已同步"), tone: "ok", detail: v.asOf ? (v.nextAt ? t("数据截至 {time} · 下次更新 {next}", { time: timeText(v.asOf), next: timeText(v.nextAt) }) : t("数据截至 {time}", { time: timeText(v.asOf) })) : "" };
}

/** 范围与条数一行：「2025-09-25 至 2026-10-25 · 3.2 万条」 */
export function syncRangeText(v: SyncView): string {
  const rows = t("{n} 条", { n: countText(v.rows) });
  if (v.kind === "snapshot" || !v.coveredFrom) return rows;
  return t("{from} 至 {to} · {rows}", { from: dayText(v.coveredFrom), to: dayText(v.coveredTo ?? v.coveredFrom), rows });
}

export type SyncAction = "pause" | "resume" | "refresh" | "stop" | "takeover" | "connect" | "plan";

/** 每个类型能点的按钮（成员、查看者没有）：出错按下一步给一个主按钮 */
export function syncActions(v: SyncView, canManage: boolean): { primary: SyncAction | null; more: SyncAction[] } {
  if (!canManage) return { primary: null, more: [] };
  if (v.status === "error") {
    const next = v.error?.next?.kind;
    const primary: SyncAction = next === "takeover" ? "takeover" : next === "connect" ? "connect" : "resume";
    // 去连接之后回来点「重试」接着同步；同步用的不是自己的连接时还可以换成自己的
    if (primary === "connect") return { primary, more: v.syncUser?.me ? ["resume", "stop"] : ["resume", "takeover", "stop"] };
    return { primary, more: ["stop"] };
  }
  if (v.status === "paused") return { primary: v.pausedReason === "quota" ? "plan" : "resume", more: v.pausedReason === "quota" ? ["resume", "stop"] : ["stop"] };
  return { primary: null, more: v.status === "ready" && !v.updating ? ["refresh", "pause", "stop"] : ["pause", "stop"] };
}

export const SYNC_ACTION_LABEL: Record<SyncAction, string> = {
  pause: msg("sync::暂停"),
  resume: msg("sync::重试"),
  refresh: msg("立即更新"),
  stop: msg("停止并删除"),
  takeover: msg("换成用我的连接"),
  connect: msg("去连接"),
  plan: msg("查看套餐"),
};

/** 「恢复」与「重试」：暂停的写恢复，出错的写重试 */
export const actionLabel = (a: SyncAction, v: SyncView) => (a === "resume" && v.status === "paused" ? t("automations::恢复") : t(SYNC_ACTION_LABEL[a]));

/** 本体页「管理」里那一行的现状：没有同步的类型时 null（不显示这一行） */
export function syncRowStatus(views: SyncView[] | null): { text: string; warn: boolean } | null {
  if (!views?.length) return null;
  const bad = views.filter((v) => v.status === "error" || (v.status === "paused" && v.pausedReason === "quota"));
  if (bad.length) return { text: t("{n} 类数据 · {k} 类要处理", { n: views.length, k: bad.length }), warn: true };
  const filling = views.filter((v) => v.status === "backfilling").length;
  if (filling) return { text: t("{n} 类数据 · {k} 类回填中", { n: views.length, k: filling }), warn: false };
  const paused = views.filter((v) => v.status === "paused").length;
  if (paused) return { text: t("{n} 类数据 · {k} 类已暂停", { n: views.length, k: paused }), warn: false };
  return { text: t("{n} 类数据 · 都已更新", { n: views.length }), warn: false };
}

/** 用谁的连接：自己的写「用你的连接」 */
export const syncUserText = (v: SyncView): string => (v.syncUser?.me ? t("用你的连接") : v.syncUser?.name ? t("用 {name} 的连接", { name: v.syncUser.name }) : "");

// ---------------------------------------------------------------- 对话里的回填状态条

/** 这一轮里确认过的同步、那一步结束时还在回填的类型（sync_data 的结果）；没有时 [] */
export function syncFollowTypes(steps: readonly { toolName: string; status: string; result?: string }[]): string[] {
  const s = [...steps].reverse().find((x) => x.toolName === "sync_data" && x.status === "done" && x.result);
  if (!s) return [];
  try {
    const r = JSON.parse(s.result!) as { status?: string; types?: { type?: unknown }[] };
    if (r.status !== "backfilling") return [];
    return (r.types ?? []).map((x) => String(x.type ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

/** 「订单、每日广告花费回填中 · 已回填 100 / 366 天 · 预计还要约 3 分钟」：天数取平均，预计取最慢的一类；都回填完时 null（不显示） */
export function syncFollowText(views: SyncView[], types: string[]): string | null {
  const mine = views.filter((v) => types.includes(v.type));
  const filling = mine.filter((v) => v.status === "backfilling");
  if (!filling.length) return null;
  const done = Math.round(filling.reduce((n, v) => n + v.progress.done, 0) / filling.length);
  const total = Math.max(...filling.map((v) => v.progress.total));
  const seconds = Math.max(0, ...filling.map((v) => v.etaSeconds ?? 0));
  const eta = seconds ? t(" · 预计还要{time}", { time: minutesText(Math.max(1, Math.round(seconds / 60))) }) : "";
  return t("{types}回填中 · 已回填 {done} / {total} 天{eta}", { types: joinList(filling.map((v) => v.title)), done, total, eta });
}
