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

/** 确认卡里「随时停」那一行（只说明去哪停：确认前还没有同步，不放链接，复评 I2） */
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
  rows.push([t(SYNC_STOP_ROW), t("开始同步后，在本体页「同步到 Kumi 的数据」里随时暂停，或停止并删除已同步的数据")]);
  const warnings = e.over ? [t("按估算会超过套餐存储额度：到上限时同步会暂停，已同步的照常能算。可以点「不，改成…」说从几个月前开始回填，或升级套餐")] : [];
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
  const rows = t("sync::{n} 条", { n: countText(v.rows) });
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
  // 正在更新时「立即更新」留在原位、变成禁用的「更新中…」（复评 N2：换走后鼠标下面成了「暂停」、键盘焦点丢失）
  return { primary: null, more: v.status === "ready" ? ["refresh", "pause", "stop"] : ["pause", "stop"] };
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
export const actionLabel = (a: SyncAction, v: SyncView) => (a === "resume" && v.status === "paused" ? t("automations::恢复") : a === "refresh" && v.updating ? t("更新中…") : t(SYNC_ACTION_LABEL[a]));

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
export const syncUserText = (v: SyncView): string => (v.syncUser?.me ? t("用你的连接") : v.syncUser?.name ? t("用{name}的连接", { name: v.syncUser.name }) : "");

// ---------------------------------------------------------------- 对话里的回填状态条

/** 这一轮里确认过的同步：那一步结束时还没同步完（回填中、出错、暂停）的类型，和这一组的编号（= 那一步的调用编号）；没有时 null */
export function syncFollowTypes(steps: readonly { id: string; toolName: string; status: string; result?: string }[]): { types: string[]; group: string } | null {
  const s = [...steps].reverse().find((x) => x.toolName === "sync_data" && x.status === "done" && x.result);
  if (!s) return null;
  try {
    const r = JSON.parse(s.result!) as { status?: string; types?: { type?: unknown }[] };
    // 那一步结束时还在回填、或已经出错 / 暂停：挂状态条（出错时写原因）；已同步完的不挂
    if (r.status === "ready" || !r.status) return null;
    const types = (r.types ?? []).map((x) => String(x.type ?? "")).filter(Boolean);
    return types.length ? { types, group: s.id } : null;
  } catch {
    return null;
  }
}

export type FollowState = { phase: "filling" | "error" | "paused"; tone: "info" | "warn"; text: string };

/**
 * 回答下面那条回填状态：回填中写进度与预计（天数取平均，预计取最慢的一类）；有一类出错 / 暂停时提醒色写原因（复评 C1：不能无声消失）。
 * 只在这一轮的问题还在等回填完接着回答（SyncView.pending 里有这一组）时才说「会在这里接着回答」；没有在等的问题时只说「修好后会自动接着同步」，
 * 而且只看第一次回填还没完的类型——早就回填完、之后才出错的旧对话不再冒出来（复评 N1）。都回填完、或停止并删除了时 null（不显示）。
 */
export function syncFollowText(views: SyncView[], follow: { types: string[]; group?: string }): FollowState | null {
  const mine = views.filter((v) => follow.types.includes(v.type));
  const waiting = !!follow.group && mine.some((v) => v.pending?.includes(follow.group!));
  const relevant = waiting ? mine : mine.filter((v) => v.status === "backfilling" || v.progress.done < v.progress.total);
  const broken = relevant.filter((v) => v.status === "error");
  if (broken.length) {
    const why = broken[0].error ? t(broken[0].error.message, broken[0].error.params) : t("同步出错了");
    const types = joinList(broken.map((v) => v.title));
    return { phase: "error", tone: "warn", text: waiting ? t("{types}同步出错：{reason} · 修好后会在这里接着回答", { types, reason: why }) : t("{types}同步出错：{reason} · 修好后会自动接着同步", { types, reason: why }) };
  }
  const paused = relevant.filter((v) => v.status === "paused");
  if (paused.length) {
    const types = joinList(paused.map((v) => v.title));
    return { phase: "paused", tone: "warn", text: waiting ? t("{types}同步已暂停 · 恢复后会在这里接着回答", { types }) : t("{types}同步已暂停 · 恢复后接着同步", { types }) };
  }
  const filling = relevant.filter((v) => v.status === "backfilling");
  if (!filling.length) return null;
  const done = Math.round(filling.reduce((n, v) => n + v.progress.done, 0) / filling.length);
  const total = Math.max(...filling.map((v) => v.progress.total));
  const seconds = Math.max(0, ...filling.map((v) => v.etaSeconds ?? 0));
  const eta = seconds ? t(" · 预计还要{time}", { time: minutesText(Math.max(1, Math.round(seconds / 60))) }) : "";
  return { phase: "filling", tone: "info", text: t("{types}回填中 · 已回填 {done} / {total} 天{eta}", { types: joinList(filling.map((v) => v.title)), done, total, eta }) };
}

/** 读屏播报（复评 I7）：只在开始回填、出错 / 暂停、回填完时说一句，天数变化不播；asked：这一轮的问题会接着回答 */
export function followAnnouncement(s: FollowState | null, titles: string[], asked: boolean): string {
  if (!s) return asked ? t("{types}回填完了，Kumi 会接着回答", { types: joinList(titles) }) : t("{types}回填完了，可以接着问了", { types: joinList(titles) });
  if (s.phase === "filling") return t("正在回填{types}", { types: joinList(titles) });
  return s.text;
}

/** 抽屉里的顺序固定按类型名（复评 I4：按更新时间排，点完按钮就跳位置） */
export const sortSyncViews = (views: SyncView[]): SyncView[] => [...views].sort((a, b) => a.title.localeCompare(b.title, locale()) || a.type.localeCompare(b.type));

/** 会话里在「回填完接着回答」之前的那些轮（它们的卡片是部分结果，复评 I5） */
export function syncSupersededTurns(turns: readonly { id: string; user?: { syncDone?: unknown } | null }[]): Set<string> {
  let last = -1;
  turns.forEach((t, i) => {
    if (t.user?.syncDone) last = i;
  });
  return new Set(turns.slice(0, Math.max(0, last)).map((t) => t.id));
}
