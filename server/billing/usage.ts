// 「用量」（计划 B8；设计 7.2）：按来源 / 成员 / Agent / 模型汇总 usage_events，导出明细 CSV。
//
// 谁看什么：所有者、编辑者看整个工作空间；成员、查看者只看自己（强制 userId = 自己），也不能按成员分组。
// 时间范围：本周期（积分周期，与余额一致）/ 上周期 / 近 30 天；按 (workspaceId, at) 索引查，[from, to) 左闭右开。
// 积分一律毫积分整数（行与合计都是精确值，四种分组的合计相等）；界面显示时向上取整到 1 积分。
// 自带 API Key 的调用（usage_events.managed = 0，积分 0）和 Kumi 模型一样按所选维度拆开（走查 12 N3：以前合成一行，全部走自带 Key
// 的工作空间四种分组看起来一模一样）：一行里全是自带 Key 的调用时 byok = true（界面积分列写「不扣积分」），混用时积分只算 Kumi 模型的。
// 平台托管沙箱合成一行「执行服务（分钟）」——四种分组都一样。
// tokens 口径（走查 12 N14，与 runs、CSV、会话页同一套）：inputTokens = 没命中缓存的输入（Anthropic 的 input_tokens），缓存命中、
// 缓存写入单列；合计 tokens = 输入 + 缓存命中 + 缓存写入 + 输出（= 会话里每条回复的 totalTokens）。calls = 模型请求次数。
// 不限额度（内部套餐）以权益的 monthlyCredits === null 为准（credits.ts creditsUnlimited；余额行的 overdraftLimit 不一定是极大值）。
// 分组很多时（40+ 个 Agent、很多成员）：按积分从高到低排、tokens 次之，界面里表格内部滚动、表头吸顶；超过 MAX_ROWS 行时尾部合成
// 「其余 N 项」一行（保护，正常用不到）。
// 预计用完（runOutAt）：工作空间的积分池按近 7 天的日均速度（工作空间不满 7 天按实际天数，至少 1 天）估算；
// 不限额、没在用、或够用到周期结束时为 null；已经用完时等于 now。
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { managedModel } from "../../shared/billing/models.ts";
import { CREDIT_MILLI, type CreditForecast, type UsageReport, type UsageRow, type UsageSource } from "../../shared/billing/types.ts";
import { totalTokens } from "../../shared/billing/credits.ts";
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, UsageEvents, Users, Workspaces } from "../db/entities.ts";
import { fail, type Context } from "../store.ts";
import { csvCell, auditTimeFormatter } from "../audit-view.ts";
import { billingNow } from "./clock.ts";
import { addMonths, creditsUnlimited, ensurePeriod, periodAt } from "./credits.ts";
import { subscriptionOf } from "./subscriptions.ts";
import { In } from "typeorm";
import type { IncomingMessage, ServerResponse } from "node:http";
import { requestLocale } from "../locale.ts";

export type UsageRange = "period" | "last_period" | "30d";
export type UsageBy = UsageReport["by"];
export const USAGE_RANGES: readonly UsageRange[] = ["period", "last_period", "30d"];
export const USAGE_BY: readonly UsageBy[] = ["source", "member", "agent", "model"];

/** GET /api/usage 的返回：UsageReport + 看的范围 + 工作空间本周期的积分池（毫积分；用于进度条） */
export type UsageResponse = UsageReport & {
  /** workspace = 整个工作空间（所有者、编辑者）；self = 只有自己（成员、查看者） */
  scope: "workspace" | "self";
  balance: { used: number; total: number; unlimited: boolean; periodStart: number; periodEnd: number };
  /** 本周期积分预测（工作空间的积分池）；成员、查看者不拆来源（bySource 为空）；不限额为 null */
  forecast: CreditForecast | null;
};

/** 导出明细的上限（行）：超出时最后一行写明已截断 */
export const USAGE_EXPORT_MAX = 100_000;
/** 分组行上限：超出的尾部合成「其余 N 项」 */
export const MAX_ROWS = 200;
const DAY_MS = 86_400_000;
const CSV_BATCH = 2000;

export const SANDBOX_KEY = "sandbox";
export const REST_KEY = "rest";

export const SOURCE_LABEL: Record<UsageSource, string> = {
  conversation: msg("usage::会话"),
  app: msg("usage::应用"),
  api: msg("usage::API Key"),
  eval: msg("usage::评估"),
  builder: msg("usage::搭建"),
  draft: msg("usage::Agent 起草"),
  title: msg("usage::会话标题"),
  sandbox: msg("执行服务（分钟）"),
  rule: msg("usage::自动规则"),
  compare: msg("usage::变更前后对比"),
  gap: msg("usage::整理没对上的叫法"),
  memory: msg("usage::记忆整理"),
  mcp: msg("usage::外部 AI 客户端"),
  intent: msg("usage::意图判断"),
  form_report: msg("usage::表单 AI 报告"),
  form_translate: msg("usage::表单 AI 翻译"),
  image_alt: msg("usage::图片替代文字"),
  lp_seo: msg("usage::落地页 SEO 与体检"),
  design_spec: msg("usage::解析设计规范"),
  image_gen: msg("usage::AI 生图"),
  plan_ai: msg("usage::企划 AI"),
};
const SANDBOX_LABEL = msg("执行服务（分钟）");
const NO_AGENT_LABEL = msg("usage::不属于某个 Agent");
const GONE_MEMBER_LABEL = msg("usage::已移出的成员");
const GONE_MEMBER_NAMED = msg("usage::{name}（已移出）");
const GONE_AGENT_LABEL = msg("usage::已删除的 Agent");
const REST_LABEL = msg("usage::其余 {n} 项");

/** 成员、查看者只看自己 */
export const usageSelfOnly = (ctx: Context): boolean => ctx.role === "member" || ctx.role === "viewer";

/** 时间范围 → [from, to)。本周期 / 上周期按积分周期（ensurePeriod 与余额同一个周期）切 */
export async function usageRange(workspaceId: string, range: UsageRange, at: number = billingNow()): Promise<{ from: number; to: number }> {
  if (range === "30d") return { from: at - 30 * DAY_MS, to: at };
  const b = await ensurePeriod(workspaceId, at);
  const start = Number(b.periodStart);
  const end = Number(b.periodEnd);
  if (range === "period") return { from: start, to: end };
  const anchor = Number((await subscriptionOf(workspaceId)).periodStart) || 0;
  // 周期按订阅开始日每月同日切（31 日在小月取月末）：能按 anchor 算就按 anchor 算，否则往前推一个月
  const prev = anchor && start - 1 >= anchor ? periodAt(anchor, start - 1) : { start: addMonths(start, -1), end: start };
  return { from: prev.start, to: start };
}

type Agg = { credits: number; input: number; output: number; cacheRead: number; cacheWrite: number; minutes: number; calls: number; managedCalls: number };
const zero = (): Agg => ({ credits: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, minutes: 0, calls: 0, managedCalls: 0 });
const n = (v: unknown) => Number(v) || 0;

const GROUP_COL: Record<UsageBy, string> = { source: "e.source", member: "e.userId", agent: "e.agentId", model: "e.model" };

/** 名字：成员（工作空间里的 + 已移出但用过的）、Agent（含已删除）、模型（Kumi 模型用目录里的名字） */
async function labelsFor(workspaceId: string, by: UsageBy, keys: string[], locale: Locale): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!keys.length) return out;
  if (by === "source") for (const k of keys) out.set(k, translate(locale, SOURCE_LABEL[k as UsageSource] ?? k));
  if (by === "model") for (const k of keys) out.set(k, managedModel(k)?.label ?? k);
  if (by === "member") {
    const ids = keys.filter(Boolean);
    const users = ids.length ? await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true, email: true } }) : [];
    const inWs = new Set((ids.length ? await repo(Memberships).find({ where: { workspaceId, userId: In(ids) }, select: { userId: true } }) : []).map((m) => m.userId));
    for (const u of users) out.set(u.id, inWs.has(u.id) ? u.name || u.email : translate(locale, GONE_MEMBER_NAMED, { name: u.name || u.email }));
    for (const k of keys) if (!out.has(k)) out.set(k, translate(locale, GONE_MEMBER_LABEL));
  }
  if (by === "agent") {
    const ids = keys.filter(Boolean);
    const agents = ids.length ? await repo(Assets).find({ where: { workspaceId, id: In(ids) }, select: { id: true, name: true } }) : [];
    for (const a of agents) out.set(a.id, a.name);
    for (const k of keys) if (!out.has(k)) out.set(k, translate(locale, k ? GONE_AGENT_LABEL : NO_AGENT_LABEL));
  }
  return out;
}

/** 近 7 天的速度估算积分池什么时候用完（见文件头）：与 creditForecast 同一口径 */
export async function estimateRunOut(workspaceId: string, at: number = billingNow()): Promise<number | null> {
  return (await creditForecast(workspaceId, { at, locale: "zh", sources: false }))?.runOutAt ?? null;
}

const big = (v: number) => BigInt(Math.round(v));
/** used + 窗口用量 × 剩余 ÷ 窗口（整数运算） */
const project = (used: number, windowUsed: number, remaining: number, window: number) => used + Number((big(windowUsed) * big(remaining)) / big(window));

/** 按来源汇总 [from, to) 的积分（毫积分）：沙箱分钟一律记在 sandbox */
async function creditsBySource(workspaceId: string, from: number, to: number): Promise<Map<string, number>> {
  const raws = await repo(UsageEvents)
    .createQueryBuilder("e")
    .select("e.kind", "kind")
    .addSelect("e.source", "source")
    .addSelect("COALESCE(SUM(e.credits), 0)", "credits")
    .where("e.workspaceId = :ws AND e.at >= :from AND e.at < :to", { ws: workspaceId, from, to })
    .groupBy("e.kind")
    .addGroupBy("e.source")
    .getRawMany<{ kind: string; source: string; credits: string | number }>();
  const out = new Map<string, number>();
  for (const r of raws) {
    const key = r.kind === "sandbox" ? SANDBOX_KEY : String(r.source);
    out.set(key, (out.get(key) ?? 0) + n(r.credits));
  }
  return out;
}

/**
 * 本周期积分预测（B 定价透明；shared/billing/types.ts CreditForecast）。不限额（内部套餐）返回 null。
 * 速度窗口同 runOutAt：近 7 天，工作空间不满 7 天按实际天数、至少 1 天；窗口可以跨上一周期（只用于速度），「已用」只算本周期。
 * sources = false 时不拆来源（成员看用量页、只要 runOutAt 时）。
 */
export async function creditForecast(workspaceId: string, o: { at?: number; locale: Locale; sources?: boolean }): Promise<CreditForecast | null> {
  const at = o.at ?? billingNow();
  const b = await ensurePeriod(workspaceId, at);
  if (await creditsUnlimited(workspaceId)) return null;
  const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, createdAt: true } });
  const age = ws ? at - Number(ws.createdAt) : 7 * DAY_MS;
  const window = Math.max(DAY_MS, Math.min(7 * DAY_MS, age));
  const periodStart = Number(b.periodStart);
  const periodEnd = Number(b.periodEnd);
  const remaining = Math.max(0, periodEnd - at);
  const [inPeriod, inWindow] = await Promise.all([creditsBySource(workspaceId, periodStart, at), creditsBySource(workspaceId, at - window, at)]);
  const sum = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0);
  const used = sum(inPeriod);
  const windowUsed = sum(inWindow);
  const available = Number(b.included) + Number(b.purchased);
  let runOutAt: number | null = null;
  if (available <= 0) runOutAt = at;
  else if (windowUsed > 0) {
    // 整数运算：剩余 ÷ 速度 = 剩余 × 窗口 ÷ 用量
    const t = at + Number((big(available) * big(window)) / big(windowUsed));
    runOutAt = t >= periodEnd ? null : t;
  }
  const bySource: CreditForecast["bySource"] = [];
  if (o.sources !== false) {
    for (const key of new Set([...inPeriod.keys(), ...inWindow.keys()])) {
      const u = inPeriod.get(key) ?? 0;
      const w = inWindow.get(key) ?? 0;
      if (u <= 0 && w <= 0) continue;
      bySource.push({ key, label: translate(o.locale, SOURCE_LABEL[key as UsageSource] ?? key), used: u, projected: project(u, w, remaining, window) });
    }
    bySource.sort((x, y) => y.projected - x.projected || y.used - x.used || x.key.localeCompare(y.key));
  }
  return { windowDays: Math.max(1, Math.floor(window / DAY_MS)), used, projected: project(used, windowUsed, remaining, window), available, runOutAt, periodEnd, bySource };
}

/** GET /api/usage */
export async function usageReport(ctx: Context, o: { range: UsageRange; by: UsageBy; locale: Locale; now?: number }): Promise<UsageResponse> {
  const self = usageSelfOnly(ctx);
  if (self && o.by === "member") fail(403, "成员和查看者只能看自己的用量，不能按成员查看");
  const at = o.now ?? billingNow();
  const range = await usageRange(ctx.workspaceId, o.range, at);
  const col = GROUP_COL[o.by];
  const qb = repo(UsageEvents)
    .createQueryBuilder("e")
    .select("e.kind", "kind")
    .addSelect("e.managed", "managed")
    .addSelect(col, "k")
    .addSelect("COALESCE(SUM(e.credits), 0)", "credits")
    .addSelect("COALESCE(SUM(e.inputTokens), 0)", "input")
    .addSelect("COALESCE(SUM(e.cacheWriteTokens), 0)", "cachewrite")
    .addSelect("COALESCE(SUM(e.cacheReadTokens), 0)", "cacheread")
    .addSelect("COALESCE(SUM(e.outputTokens), 0)", "output")
    .addSelect("COUNT(*)", "calls")
    .addSelect("COALESCE(SUM(e.minutes), 0)", "minutes")
    .where("e.workspaceId = :ws AND e.at >= :from AND e.at < :to", { ws: ctx.workspaceId, from: range.from, to: range.to });
  if (self) qb.andWhere("e.userId = :uid", { uid: ctx.userId });
  const raws = await qb.groupBy("e.kind").addGroupBy("e.managed").addGroupBy(col).getRawMany<Record<string, unknown>>();

  const groups = new Map<string, Agg>();
  for (const r of raws) {
    const sandbox = r.kind === "sandbox";
    const key = sandbox ? SANDBOX_KEY : `k:${r.k ?? ""}`;
    const g = groups.get(key) ?? zero();
    g.credits += n(r.credits);
    g.input += n(r.input);
    g.cacheWrite += n(r.cachewrite);
    g.cacheRead += n(r.cacheread);
    g.output += n(r.output);
    g.minutes += n(r.minutes);
    if (!sandbox) {
      g.calls += n(r.calls);
      if (n(r.managed)) g.managedCalls += n(r.calls);
    }
    groups.set(key, g);
  }
  const keys = [...groups.keys()].filter((k) => k.startsWith("k:")).map((k) => k.slice(2));
  const labels = await labelsFor(ctx.workspaceId, o.by, keys, o.locale);
  const row = (key: string, label: string, g: Agg): UsageRow => ({
    key,
    label,
    credits: g.credits,
    inputTokens: g.input,
    cacheReadTokens: g.cacheRead,
    cacheWriteTokens: g.cacheWrite,
    outputTokens: g.output,
    minutes: g.minutes,
    calls: g.calls,
    byok: g.calls > 0 && g.managedCalls === 0 && g.credits === 0,
  });
  let rows: UsageRow[] = [];
  for (const [key, g] of groups) {
    if (key === SANDBOX_KEY) rows.push(row(SANDBOX_KEY, translate(o.locale, SANDBOX_LABEL), g));
    else rows.push(row(key.slice(2), labels.get(key.slice(2)) ?? key.slice(2), g));
  }
  rows.sort((a, b) => b.credits - a.credits || totalTokens(b) - totalTokens(a) || b.minutes - a.minutes || a.label.localeCompare(b.label));
  if (rows.length > MAX_ROWS) {
    const rest = rows.slice(MAX_ROWS - 1);
    const sum = rest.reduce(
      (s, r) => ({ credits: s.credits + r.credits, input: s.input + r.inputTokens, output: s.output + r.outputTokens, cacheRead: s.cacheRead + r.cacheReadTokens, cacheWrite: s.cacheWrite + r.cacheWriteTokens, minutes: s.minutes + r.minutes, calls: s.calls + r.calls, managedCalls: s.managedCalls + (r.byok ? 0 : r.calls) }),
      zero(),
    );
    rows = [...rows.slice(0, MAX_ROWS - 1), row(REST_KEY, translate(o.locale, REST_LABEL, { n: rest.length }), sum)];
  }

  const b = await ensurePeriod(ctx.workspaceId, at);
  const used = Number(b.usedThisPeriod);
  const forecast = await creditForecast(ctx.workspaceId, { at, locale: o.locale, sources: !self });
  return {
    range,
    by: o.by,
    total: rows.reduce((s, r) => s + r.credits, 0),
    rows,
    runOutAt: forecast?.runOutAt ?? null,
    forecast,
    scope: self ? "self" : "workspace",
    balance: {
      used,
      total: used + Number(b.included) + Number(b.purchased),
      unlimited: await creditsUnlimited(ctx.workspaceId),
      periodStart: Number(b.periodStart),
      periodEnd: Number(b.periodEnd),
    },
  };
}

/** 毫积分 → 「12.345」（整数运算，不经浮点） */
export function milliText(milli: number): string {
  const m = Math.round(milli);
  const sign = m < 0 ? "-" : "";
  const a = Math.abs(m);
  return `${sign}${Math.floor(a / CREDIT_MILLI)}.${String(a % CREDIT_MILLI).padStart(3, "0")}`;
}

/**
 * GET /api/usage/export.csv：明细（一行一次模型请求 / 一段沙箱分钟），按时间从新到旧，UTF-8 带 BOM，逐批写出。
 * 最多 USAGE_EXPORT_MAX 行，超出时最后一行写明「已达到导出上限，请缩小时间范围」。成员、查看者只导出自己的。
 */
export async function* usageCsv(ctx: Context, o: { range: UsageRange; locale: Locale; tz: string | null; now?: number; max?: number }): AsyncGenerator<string> {
  const self = usageSelfOnly(ctx);
  const max = o.max ?? USAGE_EXPORT_MAX;
  const at = o.now ?? billingNow();
  const range = await usageRange(ctx.workspaceId, o.range, at);
  const time = auditTimeFormatter(o.tz);
  const header = [
    translate(o.locale, "时间"),
    translate(o.locale, "usage::成员"),
    translate(o.locale, "usage::来源"),
    translate(o.locale, "Agent"),
    translate(o.locale, "usage::模型"),
    translate(o.locale, "自带 API Key"),
    translate(o.locale, "输入 tokens"),
    translate(o.locale, "缓存命中 tokens"),
    translate(o.locale, "缓存写入 tokens"),
    translate(o.locale, "输出 tokens"),
    translate(o.locale, "执行服务（分钟）"),
    translate(o.locale, "积分"),
    translate(o.locale, "运行 ID"),
  ];
  const users = new Map<string, string>();
  const agents = new Map<string, string>();
  const yes = translate(o.locale, "是");
  const no = translate(o.locale, "否");
  let cursor: { at: number; id: string } | null = null;
  let written = 0;
  let first = true;
  for (;;) {
    const take = Math.min(CSV_BATCH, max - written);
    const qb = repo(UsageEvents)
      .createQueryBuilder("e")
      .where("e.workspaceId = :ws AND e.at >= :from AND e.at < :to", { ws: ctx.workspaceId, from: range.from, to: range.to });
    if (self) qb.andWhere("e.userId = :uid", { uid: ctx.userId });
    if (cursor) qb.andWhere("(e.at < :cat OR (e.at = :cat AND e.id < :cid))", { cat: cursor.at, cid: cursor.id });
    const rows = await qb.orderBy("e.at", "DESC").addOrderBy("e.id", "DESC").take(take + (written + take >= max ? 1 : 0)).getMany();
    const more = rows.length > take;
    const page = rows.slice(0, take);
    // 名字按批补
    const uids = [...new Set(page.map((r) => r.userId))].filter((u) => !users.has(u));
    if (uids.length) for (const u of await repo(Users).find({ where: { id: In(uids) }, select: { id: true, name: true, email: true } })) users.set(u.id, u.name || u.email);
    const aids = [...new Set(page.map((r) => r.agentId).filter((a): a is string => !!a))].filter((a) => !agents.has(a));
    if (aids.length) for (const a of await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(aids) }, select: { id: true, name: true } })) agents.set(a.id, a.name);
    let chunk = first ? "﻿" + header.map(csvCell).join(",") + "\r\n" : "";
    first = false;
    for (const r of page) {
      const sandbox = r.kind === "sandbox";
      chunk +=
        [
          time(Number(r.at)),
          users.get(r.userId) ?? r.userId,
          translate(o.locale, SOURCE_LABEL[r.source as UsageSource] ?? r.source),
          r.agentId ? (agents.get(r.agentId) ?? r.agentId) : "",
          sandbox ? "" : r.model ? (managedModel(r.model)?.label ?? r.model) : "",
          sandbox ? "" : n(r.managed) ? no : yes,
          n(r.inputTokens),
          n(r.cacheReadTokens),
          n(r.cacheWriteTokens),
          n(r.outputTokens),
          n(r.minutes),
          milliText(n(r.credits)),
          r.runId ?? "",
        ]
          .map(csvCell)
          .join(",") + "\r\n";
    }
    written += page.length;
    if (more && written >= max) chunk += csvCell(translate(o.locale, "已达到导出上限 {n} 行，请缩小时间范围后再导出", { n: max.toLocaleString("en-US") })) + "\r\n";
    yield chunk;
    if (page.length < take || written >= max) return;
    const last = page[page.length - 1];
    cursor = { at: Number(last.at), id: last.id };
  }
}

// ---------------------------------------------------------------- HTTP

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void };

const pick = <T extends string>(v: string | null, all: readonly T[], def: T): T => {
  if (v === null || v === "") return def;
  if (!(all as readonly string[]).includes(v)) fail(400, "时间范围或分组方式不正确");
  return v as T;
};

/** GET /api/usage?range=&by= · GET /api/usage/export.csv?range=&tz=（所有角色；成员、查看者只看自己）。处理了返回 true */
export async function handleUsageApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  if (parts[0] !== "usage" || method !== "GET") return false;
  const range = pick(url.searchParams.get("range"), USAGE_RANGES, "period");
  if (parts.length === 1) {
    const by = pick(url.searchParams.get("by"), USAGE_BY, "source");
    h.send(res, await usageReport(ctx, { range, by, locale: requestLocale(req) }));
    return true;
  }
  if (parts.length === 2 && parts[1] === "export.csv") {
    const chunks = usageCsv(ctx, { range, locale: requestLocale(req), tz: url.searchParams.get("tz") });
    // 先拿到第一块再写响应头：出错时还能按普通错误返回
    const first = await chunks.next();
    const day = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="usage-${day}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (!first.done) res.write(first.value);
    for await (const c of chunks) {
      if (res.destroyed || res.writableEnded) break;
      if (!res.write(c)) await new Promise<void>((r) => { const done = () => { res.off("drain", done); res.off("close", done); r(); }; res.on("drain", done); res.on("close", done); });
    }
    if (!res.writableEnded) res.end();
    return true;
  }
  return false;
}
