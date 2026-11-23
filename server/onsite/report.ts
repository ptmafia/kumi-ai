/**
 * 站内触达的数据页签（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31；设计 §9.11；检查点 CP-18、CP-22、CP-23）。契约见 shared/onsite/report.ts。
 *
 * - 曝光、点击、关闭、按天、按设备：适配器 onsiteEngage.deliveryReport（4.0 施策报告 / 5.0 experience_report，同一形状）。日期 = 第一次发布那天到今天
 *   （已停止到停止那天），档案时区、含两端；period 7d / 30d 取最后几天。
 * - 表单提交：Kumi 收到的答卷（form_responses.meta.onsite = 这条；提交时 server/forms/public.ts 核对过：同一个工作空间、这条的创意里嵌的就是这份表单）。
 *   弹窗里的 Kumi 表单在 iframe 里，Ptengine 记不到它的提交（CP-22 / CP-23：v1 不读 Ptengine 原生弹窗表单）。按设备按答卷的设备大类分（电脑 / 手机 / 其他）。
 * - 目标：弹窗里那份 Kumi 表单 → 达成 = Kumi 答卷 ÷ 曝光；档案里的转化目标（发布时绑上的，publishedSpec.key.goals）→ 读 Ptengine 的达成 UU。
 * - 缓存：同一条、同一段日期 10 分钟（server/ontology/live-cache.ts，作用域 onsite:<id>，跨节点失效）；「刷新」每条每分钟一次（跨节点计数）。
 * 权限：对这条 view；数要对档案也有 view（看不到时 state no_access，说明找谁）。取数出错不抛：state unavailable / reconnect 带原因（页签就地写「重试」）。
 */
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Audit, FormResponses, Forms, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, now, type Context } from "../store";
import { log } from "../log";
import { rateLimit } from "../cluster/ratelimit.ts";
import { cacheGet, cacheKeyOf, cachePut, invalidateLiveScope, liveGeneration, liveScopeGeneration, singleFlight } from "../ontology/live-cache.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { jsonOfRow } from "../../shared/onsite/schema.ts";
import { parseRules } from "../../shared/onsite/rules.ts";
import { ctrDownDays, numbersOf, ONSITE_MIN_SAMPLE, rateOf, type OnsiteDay, type OnsitePeriod, type OnsiteReport, type OnsiteStats } from "../../shared/onsite/report.ts";
import type { DeliveryReport } from "../integrations/ptengine/engage/index.ts";
import type { LoadedProfile } from "../integrations/ptengine/profiles.ts";

/** 报告缓存多久（Ptengine 的施策数据本来就约每小时更新） */
export const ONSITE_REPORT_CACHE_MS = 10 * 60_000;
const REFRESH_WINDOW_MS = 60_000;
export const reportScopeOf = (id: string) => `onsite:${id}`;

const T = {
  noProfile: msg("数据要看档案「{name}」的，这个档案没有共享给你：请档案的所有者共享查看权限"),
  unavailable: msg("这次没能从 Ptengine 取到数据，稍后重试"),
  reconnect: msg("档案「{name}」需要重新连接，重新连接后才能看数据"),
  refreshThrottled: msg("刚刚刷新过，{n} 秒后再试"),
  formGoal: msg("Kumi 表单「{name}」提交"),
  formGoalPlain: msg("Kumi 表单提交"),
  ptengineGoal: msg("Ptengine 转化目标"),
};

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
async function dayIn(ms: number, tz: string): Promise<string> {
  return (await import("../landing-pages/block-metrics.ts")).dayIn(ms, tz);
}

/** 这条投放过的日子：第一次发布那天到今天（已停止到停止那天）；period 取最后几天 */
export async function reportRange(row: Pick<OnsiteMessageRow, "publishedAt" | "stoppedAt" | "status">, tz: string, period: OnsitePeriod = "all", at = now()): Promise<{ start: string; end: string } | null> {
  if (row.publishedAt == null) return null;
  const first = await dayIn(Number(row.publishedAt), tz);
  const endMs = row.status === "stopped" && row.stoppedAt != null ? Number(row.stoppedAt) : at;
  let end = await dayIn(endMs, tz);
  if (end < first) end = first;
  const span = period === "7d" ? 7 : period === "30d" ? 30 : 0;
  const start = span && addDays(end, -(span - 1)) > first ? addDays(end, -(span - 1)) : first;
  return { start, end };
}

/** 发布时绑上的 Ptengine 目标（publishedSpec.key.goals：逗号分隔的目标 id） */
export function boundGoals(row: Pick<OnsiteMessageRow, "publishedSpec">): string[] {
  const ps = jsonOfRow<{ key?: { goals?: string } } | null>(row.publishedSpec, null);
  return String(ps?.key?.goals ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

const targetOf = (r: OnsiteMessageRow) => ({ id: r.id, engageId: r.engageId, sid: r.sid, profileAssetId: r.profileAssetId, engageVersion: r.engageVersion });

type Raw = { report: DeliveryReport; goalName: string | null; at: number };

/** 一段日期的原始报告（缓存、同查询合并） */
export async function rawDelivery(ctx: Context, row: OnsiteMessageRow, range: { start: string; end: string }, goalIds: string[], o: { totalsOnly?: boolean } = {}): Promise<Raw> {
  const ws = ctx.workspaceId;
  const scope = reportScopeOf(row.id);
  const totalsOnly = o.totalsOnly === true;
  const key = `onsiterep:${cacheKeyOf({ ws, id: row.id, engageId: row.engageId, range, goalIds, totalsOnly })}`;
  const hit = cacheGet<Raw>(key);
  if (hit) return hit.value;
  const gen = liveGeneration(ws);
  const scopeGen = liveScopeGeneration(ws, scope);
  return singleFlight(
    ws,
    key,
    undefined,
    async () => {
      const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
      const report = await onsiteEngage.deliveryReport(ctx, targetOf(row), { start: range.start, end: range.end, goalIds, totalsOnly });
      let goalName: string | null = null;
      if (goalIds[0]) {
        const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
        const { catalogGoals } = await import("../abtests/goals.ts");
        goalName = await catalogGoals(ctx, await loadProfile(ctx, row.profileAssetId, "view"), (row.engageVersion as "v4" | "v5" | null) ?? "v4")
          .then((list) => list.find((g) => g.id === goalIds[0])?.name ?? null)
          .catch(() => null);
      }
      const value: Raw = { report, goalName, at: now() };
      cachePut(ws, key, value, { at: value.at, ttlMs: ONSITE_REPORT_CACHE_MS, gen, rows: report.days.length, scope, scopeGen });
      return value;
    },
    undefined,
    { scope },
  );
}

type Submits = { total: number; byDay: Map<string, number>; byDevice: { pc: number; mobile: number; other: number } };

/**
 * Kumi 收到的、从这条弹窗里提交的完整答卷（form_responses.meta.onsite = 这条），按档案时区的日子与设备大类分；range 给了只算这段日子。
 * meta 是 JSON 文本：先按包含这条 id 粗筛，再逐份解析核对（id 里的 `_` 在 LIKE 里是通配符，粗筛只多不少）。
 */
export async function kumiSubmissions(workspaceId: string, id: string, since: number, tz: string, range: { start: string; end: string } | null): Promise<Submits> {
  const rows = await repo(FormResponses)
    .createQueryBuilder("r")
    .select(["r.id", "r.meta", "r.device", "r.updatedAt"])
    .where(`r."workspaceId" = :ws AND r.status = 'complete' AND r."updatedAt" >= :since AND r.meta LIKE :pat`, { ws: workspaceId, since, pat: `%${id}%` })
    .getMany();
  const out: Submits = { total: 0, byDay: new Map(), byDevice: { pc: 0, mobile: 0, other: 0 } };
  for (const r of rows) {
    if (jsonOfRow<Record<string, unknown>>(r.meta, {}).onsite !== id) continue;
    const day = await dayIn(Number(r.updatedAt), tz);
    if (range && (day < range.start || day > range.end)) continue;
    out.total++;
    out.byDay.set(day, (out.byDay.get(day) ?? 0) + 1);
    if (r.device === "desktop") out.byDevice.pc++;
    else if (r.device === "mobile") out.byDevice.mobile++;
    else out.byDevice.other++;
  }
  return out;
}

/** 弹窗里嵌的 Kumi 表单（创意源里的 data-form；目标是表单时优先它） */
async function popupForm(row: OnsiteMessageRow): Promise<{ id: string; name: string; isGoal: boolean } | null> {
  const rules = parseRules(row.rules);
  let codes: string[] = [];
  try {
    const { getBlobText } = await import("../blobs/store.ts");
    const { decodeCreative } = await import("../../shared/onsite/creative.ts");
    const { formCodesIn } = await import("../../shared/onsite/creative.ts");
    const doc = row.creativeSha ? decodeCreative(await getBlobText(row.workspaceId, row.creativeSha)) : null;
    codes = doc ? formCodesIn(doc.source) : [];
  } catch {
    codes = [];
  }
  if (!codes.length) return null;
  const forms = await repo(Forms).find({ where: { workspaceId: row.workspaceId, code: In(codes) }, select: { id: true, code: true } });
  const goalId = rules?.goal?.kind === "form" ? rules.goal.formId : null;
  const f = forms.find((x) => x.id === goalId) ?? forms[0];
  if (!f) return null;
  const a = await repo(Assets).findOne({ where: { id: f.id, workspaceId: row.workspaceId }, select: { id: true, name: true } });
  return { id: f.id, name: a?.name ?? f.code, isGoal: f.id === goalId };
}

/** 投放期间人群 / 页面 / 时机改过的日子（「更新投放」生效那天；字段取确认时的卡） */
async function changesOf(row: OnsiteMessageRow, tz: string): Promise<OnsiteReport["changes"]> {
  const rows = await repo(Audit).find({ where: { workspaceId: row.workspaceId, target: row.id, action: In(["onsite_message.update", "onsite_message.updated"]) }, order: { seq: "ASC" }, take: 200, select: { seq: true, action: true, detail: true, createdAt: true } });
  const out: OnsiteReport["changes"] = [];
  let pending: string[] = [];
  for (const r of rows) {
    if (r.action === "onsite_message.update") {
      pending = jsonOfRow<{ fields?: unknown }>(r.detail, {}).fields as string[];
      if (!Array.isArray(pending)) pending = [];
      continue;
    }
    const fields = pending.filter((f) => f === "audience" || f === "pages" || f === "start" || f === "creative" || f === "frequency");
    if (fields.length) out.push({ day: await dayIn(Number(r.createdAt), tz), fields });
    pending = [];
  }
  return out;
}

/**
 * 在 Ptengine 打开施策报告：4.0 老界面 /app/<sid>/experience/<id>/report；5.0 不给——新界面的 Experience 区按登录邮箱白名单放行
 * （frontend-base apps/x ExperienceGate + VITE_EXPERIENCE_EMAILS，生产与 staging 都是 @ptmind.com），客户打开是 404（Task 33 核对，同 A/B 的 ptengineReportUrl）
 */
async function ptengineUrl(row: OnsiteMessageRow): Promise<string | null> {
  if (!row.engageId || row.engageVersion === "v5") return null;
  const { ptengineAppUrl } = await import("../integrations/ptengine/profiles.ts");
  const origin = ptengineAppUrl(row.sid).replace(/\/[^/]+$/, "");
  return `${origin}/app/${row.sid}/experience/${encodeURIComponent(row.engageId)}/report`;
}

const canEditOf = (ctx: Context, permission: string) => !ctx.apiKeyId && ctx.role !== "viewer" && ctx.role !== "member" && (permission === "edit" || permission === "manage");

/** 数据页签（GET /onsite-messages/:id/report） */
export async function onsiteReport(ctx: Context, id: string, ui: Locale, o: { period?: OnsitePeriod; refresh?: boolean } = {}): Promise<OnsiteReport> {
  const { loadOnsite } = await import("./service.ts");
  const { asset, row } = await loadOnsite(ctx, id, "view");
  const period = o.period ?? "all";
  const { learningsView } = await import("./learning.ts");
  const base: OnsiteReport = {
    id: row.id,
    state: "not_started",
    problem: null,
    period,
    range: null,
    totals: null,
    goal: null,
    days: [],
    devices: null,
    form: null,
    smallSample: false,
    changes: [],
    ctrDownDays: 0,
    quiet: row.quietAt != null && row.publishedAt != null && Number(row.quietAt) >= Number(row.publishedAt) && (row.status === "live" || row.status === "updating"),
    learnings: await learningsView(row),
    canEdit: canEditOf(ctx, String(asset.permission)),
    ontology: null,
    openInPtengine: null,
    profileId: row.profileAssetId,
    fetchedAt: now(),
  };
  if (!row.engageId || row.publishedAt == null) return base;
  base.ontology = await (await import("./ontology.ts")).onsiteOntologyNote(ctx).catch(() => null);
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  let p: LoadedProfile;
  try {
    p = await loadProfile(ctx, row.profileAssetId, "view");
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 403)) throw e;
    const prof = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
    return { ...base, state: "no_access", problem: { code: "onsite_profile_no_access", message: translate(ui, T.noProfile, { name: prof?.name ?? row.sid }) } };
  }
  const tz = p.row.timeZone || "UTC";
  const range = (await reportRange(row, tz, period))!;
  const out: OnsiteReport = { ...base, range: { ...range, timeZone: tz }, openInPtengine: await ptengineUrl(row), changes: (await changesOf(row, tz)).filter((c) => c.day >= range.start && c.day <= range.end) };
  if (o.refresh) {
    const rl = await rateLimit(`onsite-report-refresh:${row.id}`, 1, REFRESH_WINDOW_MS);
    if (!rl.ok) throw new ApiError(429, T.refreshThrottled, { params: { n: rl.retryAfter }, code: "onsite_report_throttled", retryAfter: rl.retryAfter });
    await invalidateLiveScope(ctx.workspaceId, reportScopeOf(row.id));
  }
  const goalIds = boundGoals(row);
  let raw: Raw;
  try {
    raw = await rawDelivery(ctx, row, range, goalIds);
  } catch (e) {
    const code = e instanceof ApiError ? (e.code ?? `http_${e.status}`) : "error";
    log.warn("[onsite] 数据没取到", { id: row.id, code });
    if (code === "ptengine_reconnect") return { ...out, state: "reconnect", problem: { code, message: translate(ui, T.reconnect, { name: p.asset.name }) } };
    return { ...out, state: "unavailable", problem: { code, message: e instanceof ApiError && e.status < 500 && e.code?.startsWith("onsite_engage") ? translate(ui, e.source, e.params) : translate(ui, T.unavailable) } };
  }
  const c = await composeReport(row, raw, range, tz, ui);
  // 「24 小时没有曝光」只在现在还是 0 曝光时写（提醒记下的时间不清，但有了曝光就不再说没装上）；数据页签与 onsite_report 工具共用这一个字段
  return { ...out, ...c, quiet: out.quiet && (c.totals?.views ?? 0) === 0, state: "ready", fetchedAt: raw.at };
}

/** Ptengine 的数 + Kumi 的答卷 → 页签上的数（日成绩同步也用它） */
export async function composeReport(row: OnsiteMessageRow, raw: Raw, range: { start: string; end: string }, tz: string, ui: Locale): Promise<Pick<OnsiteReport, "totals" | "goal" | "days" | "devices" | "form" | "smallSample" | "ctrDownDays">> {
  const r = raw.report;
  const sub = await kumiSubmissions(row.workspaceId, row.id, Number(row.publishedAt ?? 0) - 86_400_000, tz, range);
  const form = await popupForm(row);
  const goalIds = boundGoals(row);
  // 目标：发布时绑了 Ptengine 目标 → 读 Ptengine；没绑、目标是弹窗里那份 Kumi 表单 → Kumi 答卷
  const kumiGoal = !goalIds.length && !!form?.isGoal;
  const goalConv = (n: { goals: { goalId: string; conversions: number }[] }) => n.goals.find((g) => g.goalId === goalIds[0])?.conversions ?? 0;
  const goal: OnsiteReport["goal"] = goalIds.length
    ? { source: "ptengine", label: raw.goalName ?? translate(ui, T.ptengineGoal), conversions: goalConv(r.totals), rate: rateOf(goalConv(r.totals), r.totals.views) }
    : kumiGoal
      ? { source: "kumi_form", label: translate(ui, T.formGoal, { name: form!.name }), conversions: sub.total, rate: rateOf(sub.total, r.totals.views) }
      : null;
  const days: OnsiteDay[] = r.days.map((d) => {
    const s = sub.byDay.get(d.day) ?? 0;
    return { day: d.day, ...numbersOf(d), submits: s, goal: goalIds.length ? goalConv(d) : kumiGoal ? s : null };
  });
  const dev = (n: DeliveryReport["devices"]["pc"], s: number) => ({ ...numbersOf(n), submits: s });
  return {
    totals: { ...numbersOf(r.totals), submits: sub.total },
    goal,
    days,
    devices: { pc: dev(r.devices.pc, sub.byDevice.pc), mobile: dev(r.devices.mobile, sub.byDevice.mobile), other: r.devices.other || sub.byDevice.other ? dev(r.devices.other ?? { views: 0, clicks: 0, closes: 0, submits: 0, goals: [] }, sub.byDevice.other) : null },
    form: form ? { id: form.id, name: form.name } : null,
    smallSample: r.totals.views < ONSITE_MIN_SAMPLE,
    ctrDownDays: ctrDownDays(r.days),
  };
}

/**
 * 资产库专用列「近 7 天」（GET /onsite-messages/stats?ids=…）：与数据页签「近 7 天」同一口径——日成绩同步（onsite_daily）每次按 period 7d 算好存在
 * onsite_messages.recentStats（曝光 = Ptengine 7 天去重人数、点击率 = 点击人数 ÷ 曝光人数、表单提交 = 同一段日子的 Kumi 答卷），列表不调 Ptengine。
 * 还没同步过时曝光 / 点击率为 null（界面写「—」），表单提交按同一段日子现数 Kumi 答卷。只给调用者看得到的条目。
 */
export async function onsiteStats(ctx: Context, ids: string[]): Promise<OnsiteStats[]> {
  const uniq = [...new Set(ids)].slice(0, 100);
  if (!uniq.length) return [];
  const assets = await repo(Assets).find({ where: { id: In(uniq), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true } });
  const { permissionsOf, atLeast } = await import("../assets/acl.ts");
  const perms = await permissionsOf({ ...ctx, trusted: false }, assets as never);
  const ok = assets.filter((a) => a.kind === "onsite_message" && atLeast(perms.get(a.id) ?? "none", "view")).map((a) => a.id);
  if (!ok.length) return [];
  const { OnsiteMessages, PtengineProfiles } = await import("../db/entities.ts");
  const rows = await repo(OnsiteMessages).find({ where: { id: In(ok), workspaceId: ctx.workspaceId } });
  const tzs = new Map((await repo(PtengineProfiles).find({ where: { workspaceId: ctx.workspaceId, id: In([...new Set(rows.map((r) => r.profileAssetId))]) }, select: { id: true, timeZone: true } })).map((p) => [p.id, p.timeZone || "UTC"]));
  const out: OnsiteStats[] = [];
  for (const r of rows) {
    const s = jsonOfRow<{ views?: number; clickRate?: number | null; submits?: number } | null>(r.recentStats, null);
    if (s && typeof s.views === "number") {
      out.push({ id: r.id, views: s.views, clickRate: s.clickRate ?? null, submits: Number(s.submits) || 0 });
      continue;
    }
    const tz = tzs.get(r.profileAssetId) ?? "UTC";
    const range = r.publishedAt == null ? null : await reportRange(r, tz, "7d");
    out.push({ id: r.id, views: null, clickRate: null, submits: range ? (await kumiSubmissions(ctx.workspaceId, r.id, Number(r.publishedAt) - 86_400_000, tz, range)).total : 0 });
  }
  return out;
}
