/**
 * 投放中 / 已排期的站内触达与 Ptengine 同步（计划 2026-11-22-ptengine-native Task 29；设计 §9.8「两边改乱」、§9.10「结束时间到了由 Ptengine 自动停止，Kumi 同步状态」）。
 * 可恢复的后台任务 onsite_sync（键 = 资产 id；发布 / 更新投放完成时排上，停止后删掉），间隔 ONSITE_SYNC_INTERVAL_MS（默认 10 分钟），也可手动「立即同步」：
 *   - 状态：Ptengine 里已经停了（排期结束 updateEngageV4StatusBySchedule 自动 pause、或有人在 Ptengine 里停了 / 删了）→ Kumi 转成已停止并写明原因，
 *     出现时机是页面事件的排重新部署去掉触发脚本；已排期的到了开始时间（Ptengine 转 RUNNING）→ 投放中。
 *   - 「在 Ptengine 里被改过」：回读的关键字段（server/onsite/publish.ts keyOfDetail）与上一次生效的内容比，不一样就记在行上（drift），给两种处理：
 *     用 Kumi 的设置重新发布（= 更新投放卡，resync：forced 确认）/ 以 Ptengine 为准更新 Kumi（adoptPtengine：只改 Kumi 自己的设置、不对外写，直接执行）。
 *     以 Ptengine 为准只收 Kumi 能确定读回来的改动（名称、页面地址规则、人群（分群 / 条件）、出现时机、频次与收起、设备、排期）；弹窗内容、目标、投放结构
 *     （多了版本 / 对照组 / 悬浮条列表）读不回来，如实列出，让人选「用 Kumi 的设置重新发布」或在 Ptengine 里改回去。
 */
import { repo } from "../db/data-source.ts";
import { Memberships, OntoObjects, OnsiteMessages, PtengineProfiles, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, audit, fail, now, type Context } from "../store";
import { log } from "../log";
import { rateLimit } from "../cluster/ratelimit.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { jsonOfRow, type OnsiteAudience, type OnsiteStatus } from "../../shared/onsite/schema.ts";
import { exactPageUrl, instantToLocalText, kumiPagesOf, type OnsiteCondition, type OnsitePageRule, type OnsiteRules } from "../../shared/onsite/rules.ts";
import type { OnsiteChange, OnsiteDrift } from "../../shared/onsite/publish.ts";
import type { OnsiteEngageDetail } from "../integrations/ptengine/engage/onsite.ts";
import { ONSITE_SYNC_JOB } from "./jobs.ts";
import { diffKeys, keyOfDetail, parsePublished, type PublishedSpec } from "./publish.ts";

export const onsiteSyncIntervalMs = (): number => Math.max(60_000, Number(process.env.ONSITE_SYNC_INTERVAL_MS) || 600_000);
type SyncPayload = { v: 1; by: string };

const T = {
  ended: msg("排期结束，Ptengine 已停止投放"),
  stoppedThere: msg("在 Ptengine 里被停止了"),
  deletedThere: msg("在 Ptengine 里被删掉了"),
  notLive: msg("这条站内触达现在没有在投放"),
  busy: msg("这条站内触达正在发布或更新，等这一次做完"),
  noDrift: msg("Ptengine 里没有和 Kumi 不一样的地方，不用处理"),
  cannotAdopt: msg("这些在 Ptengine 里的改动 Kumi 读不回来：{fields}。用 Kumi 的设置重新发布，或在 Ptengine 里改回去"),
  throttled: msg("刚同步过，{n} 秒后可以再同步一次"),
  sep: msg("onsite-list::、"),
};
const FIELD: Record<OnsiteChange["field"], string> = {
  ab: msg("onsite-field::A/B 测试"),
  audience: msg("onsite-field::人群"),
  pages: msg("onsite-field::页面"),
  creative: msg("onsite-field::弹窗内容"),
  start: msg("onsite-field::何时出现"),
  frequency: msg("onsite-field::频次"),
  device: msg("onsite-field::设备"),
  schedule: msg("onsite-field::排期"),
  placement: msg("onsite-field::位置"),
  name: msg("onsite-field::名称"),
  goal: msg("onsite-field::目标"),
  ptengine: msg("onsite-field::投放结构"),
};

/** 排同步（发布 / 更新完成时；已经排着的保留较早的时间） */
export async function scheduleOnsiteSync(workspaceId: string, id: string, by: string, o: { soon?: boolean } = {}): Promise<void> {
  const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, ONSITE_SYNC_JOB, id, schedulerNow() + (o.soon ? 0 : onsiteSyncIntervalMs()), { v: 1, by } satisfies SyncPayload);
}

async function actorFor(row: OnsiteMessageRow, by: string | undefined): Promise<Context | null> {
  for (const u of [by, row.createdBy].filter((x): x is string => !!x && x !== "system")) {
    const m = await repo(Memberships).findOne({ where: { workspaceId: row.workspaceId, userId: u }, select: { userId: true, role: true } });
    if (m) return { workspaceId: row.workspaceId, userId: u, role: m.role as Context["role"] };
  }
  return null;
}

const targetOf = (r: OnsiteMessageRow) => ({ id: r.id, engageId: r.engageId, sid: r.sid, profileAssetId: r.profileAssetId, engageVersion: r.engageVersion });

/** Ptengine 里已经停了 / 删了：Kumi 转成已停止，写明原因；带页面事件触发脚本的页排重新部署（去掉脚本） */
async function endedInPtengine(actor: Context, row: OnsiteMessageRow, code: "onsite_schedule_ended" | "onsite_stopped_in_ptengine" | "onsite_deleted_in_ptengine"): Promise<void> {
  const S = await import("./service.ts");
  const ps = parsePublished(row.publishedSpec);
  const source = code === "onsite_schedule_ended" ? T.ended : code === "onsite_deleted_in_ptengine" ? T.deletedThere : T.stoppedThere;
  // 只在没有步骤在做时转（读详情到这里之间被人开始了停止 / 更新：交给那一步）；记录没了清掉 engageId、幂等键进下一代（再发布建新记录）
  const { nextIdem } = await import("./publish.ts");
  const ok = await S.transitionOnsite(
    row.workspaceId,
    row.id,
    row.status as OnsiteStatus,
    "stopped",
    { stage: null, error: JSON.stringify({ code, message: source, stage: null, at: now() }), drift: null, ...(code === "onsite_deleted_in_ptengine" ? { engageId: null, idemKey: nextIdem(row.id, row.idemKey) } : {}) },
    null,
    { stageNull: true },
  );
  if (!ok) return;
  await audit(actor, "onsite_message.ended", row.id, { code, engageId: row.engageId }).catch(() => undefined);
  // 本体里的状态跟上、日成绩定稿到停止那天（Task 31）
  await (await import("./ontology.ts")).scheduleOnsiteDaily(row.workspaceId, row.id, { soon: true }).catch(() => undefined);
  if (ps?.eventPages.length) {
    const { queuePageRedeploy } = await import("../landing-pages/code.ts");
    const { userLocale } = await import("../forms/service.ts");
    const ui = await userLocale(actor.userId).catch(() => "zh" as Locale);
    for (const pageId of ps.eventPages) await queuePageRedeploy({ ...actor, system: true }, pageId, ui);
  }
}

/**
 * 同步一次（任务处理函数；「立即同步」与测试也直接调）：返回下一次的时间（null = 不再同步：已经不在投放）。
 * 正在发布 / 更新 / 停止的（行上有步骤）这次跳过、照常排下一次。
 */
export async function runOnsiteSync(workspaceId: string, id: string, by?: string): Promise<{ nextRunAt: number | null; ended?: string; drift?: OnsiteDrift | null }> {
  const { schedulerNow } = await import("../engine/scheduler.ts");
  const later = schedulerNow() + onsiteSyncIntervalMs();
  const row = await repo(OnsiteMessages).findOneBy({ id, workspaceId });
  if (!row || (row.status !== "live" && row.status !== "scheduled") || !row.engageId) return { nextRunAt: null };
  if (row.stage) return { nextRunAt: later };
  const actor = await actorFor(row, by);
  if (!actor) return { nextRunAt: later };
  const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
  let d: OnsiteEngageDetail;
  try {
    d = await onsiteEngage.detail(actor, targetOf(row));
  } catch (e) {
    if (e instanceof ApiError && e.code === "onsite_engage_not_found") {
      await endedInPtengine(actor, row, "onsite_deleted_in_ptengine");
      return { nextRunAt: null, ended: "onsite_deleted_in_ptengine" };
    }
    log.warn("[onsite] 同步没读到 Ptengine", { id, err: e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e) });
    return { nextRunAt: later };
  }
  const ps = parsePublished(row.publishedSpec);
  if (d.status === "PAUSE" || d.status === "DRAFT" || d.status === "DELETED") {
    const prof = await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId }, select: { id: true, timeZone: true } });
    const end = ps?.rules.schedule.end ?? null;
    const { localToInstant } = await import("../../shared/onsite/rules.ts");
    const ended = end && localToInstant(end, prof?.timeZone || "Asia/Tokyo") <= Date.now() ? "onsite_schedule_ended" : d.status === "DELETED" ? "onsite_deleted_in_ptengine" : "onsite_stopped_in_ptengine";
    await endedInPtengine(actor, row, ended);
    return { nextRunAt: null, ended };
  }
  // 已排期的到了开始时间
  if (row.status === "scheduled" && d.status === "RUNNING") {
    const S = await import("./service.ts");
    await S.transitionOnsite(workspaceId, row.id, "scheduled", "live", {});
  }
  // 在 Ptengine 里被改过
  const fields = ps ? diffKeys(ps.key, keyOfDetail(d)) : [];
  const prev = jsonOfRow<OnsiteDrift | null>(row.drift, null);
  const drift: OnsiteDrift | null = fields.length ? { fields, at: prev && prev.fields.join() === fields.join() ? prev.at : now() } : null;
  await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ drift: drift ? JSON.stringify(drift) : null, syncedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status IN (:...st) AND stage IS NULL`, { id: row.id, ws: workspaceId, st: ["live", "scheduled"] })
    .execute();
  if (drift && (!prev || prev.fields.join() !== fields.join())) await audit(actor, "onsite_message.drift", row.id, { fields }).catch(() => undefined);
  return { nextRunAt: later, drift };
}

/** 「立即同步」（成员以上、看得到这条；同一条每分钟一次，跨节点） */
export async function syncOnsiteNow(ctx: Context, id: string, ui: Locale) {
  const { loadOnsite, onsiteView } = await import("./service.ts");
  const { row } = await loadOnsite(ctx, id, "view");
  const { ROLE_RANK } = await import("../store");
  if (ROLE_RANK[ctx.role] < ROLE_RANK.member) fail(403, "查看者不能同步，请联系工作空间的成员或管理者");
  const rl = await rateLimit(`onsite-sync:${row.id}`, 1, 60_000);
  if (!rl.ok) fail(429, T.throttled, { n: rl.retryAfter }, { code: "onsite_sync_throttled", details: { retryAfter: rl.retryAfter } });
  if (row.status !== "live" && row.status !== "scheduled") fail(409, T.notLive, undefined, { code: "onsite_not_live" });
  await runOnsiteSync(ctx.workspaceId, row.id, ctx.userId);
  return onsiteView(ctx, id, ui);
}

export async function registerOnsiteSyncJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(ONSITE_SYNC_JOB, {
    timeoutMs: 60_000,
    async handler(sys, job) {
      const p = jsonOfRow<SyncPayload | null>(job.payload, null);
      const r = await runOnsiteSync(sys.workspaceId, job.key, p?.by);
      return { nextRunAt: r.nextRunAt };
    },
  });
}

// ── 以 Ptengine 为准更新 Kumi ─────────────────────────────────────────────

/** Ptengine 的条目 → Kumi 规则（读不回来的返回 null） */
const items = (v: unknown): { type: string; value: string; condition: string }[] =>
  (Array.isArray(v) ? v : []).filter((x) => x && typeof x === "object").map((x) => ({ type: String((x as Record<string, unknown>).type), value: String((x as Record<string, unknown>).value), condition: String((x as Record<string, unknown>).condition ?? "") }));

export function startFromPtengine(trigger: unknown, device: OnsiteRules["device"], cur: OnsiteRules["start"]): OnsiteRules["start"] | null {
  const s = items((trigger as Record<string, unknown> | null)?.start);
  const num = (v: string) => (/^\d+$/.test(v) ? Number(v) : NaN);
  if (!s.length) return { kind: "delay", seconds: 0 };
  if (s.length === 1 && s[0]!.type === "UserStay") {
    const n = num(s[0]!.value);
    if (!Number.isInteger(n) || n < 1 || n > 3600) return null;
    return device === "mobile" && cur.kind === "exit_intent" ? { kind: "exit_intent", mobileSeconds: n } : { kind: "delay", seconds: n };
  }
  if (s.length === 1 && s[0]!.type === "ScrollMatch") {
    const n = Number(s[0]!.value.replace("%", ""));
    return Number.isInteger(n) && n >= 10 && n <= 100 && n % 10 === 0 ? { kind: "scroll", percent: n } : null;
  }
  if (s.length === 1 && s[0]!.type === "UserStop") {
    const n = num(s[0]!.value);
    return Number.isInteger(n) && n >= 1 && n <= 3600 ? { kind: "idle", seconds: n } : null;
  }
  if (s.length === 1 && s[0]!.type === "ShownByJs") return cur.kind === "page_event" ? cur : null;
  if (s[0]!.type === "UserBlur" && (s.length === 1 || (s.length === 2 && s[1]!.type === "UserStay"))) {
    const n = s.length === 2 ? num(s[1]!.value) : cur.kind === "exit_intent" ? cur.mobileSeconds : 15;
    return Number.isInteger(n) && n >= 1 && n <= 3600 ? { kind: "exit_intent", mobileSeconds: n } : null;
  }
  return null;
}

export function frequencyFromPtengine(trigger: unknown): Pick<OnsiteRules, "frequency" | "stop"> | null {
  const t = (trigger ?? {}) as Record<string, unknown>;
  const stop = items(t.stop);
  const f = (t.frequency ?? {}) as Record<string, unknown>;
  if (stop.some((x) => !["SeenTimes", "CloseTimes", "ClickButton", "FormSubmitted"].includes(x.type))) return null;
  const perVisitor = stop.some((x) => x.type === "SeenTimes");
  const frequency: OnsiteRules["frequency"] = perVisitor ? "per_visitor" : f.type === "session" ? "per_visit" : "every_view";
  return { frequency, stop: { closed: stop.some((x) => x.type === "CloseTimes"), clicked: stop.some((x) => x.type === "ClickButton"), submitted: stop.some((x) => x.type === "FormSubmitted") } };
}

export function deviceFromPtengine(terminals: { type: number; status: number }[]): OnsiteRules["device"] | null {
  const on = (t: number) => terminals.some((x) => x.type === t && x.status === 1);
  return on(2) && on(1) ? "all" : on(2) ? "pc" : on(1) ? "mobile" : null;
}

export function scheduleFromPtengine(schedule: unknown, timeZone: string): OnsiteRules["schedule"] | null {
  const s = (Array.isArray(schedule) ? schedule[0] : null) as { versionData?: { type?: unknown; value?: unknown }[]; versionMeta?: { start?: unknown; stop?: unknown } } | null;
  const dater = s?.versionData?.find((d) => d?.type === "Dater");
  const v = Array.isArray(dater?.value) ? dater!.value.map(Number) : [];
  if (!s || !v.length || v.some((x) => !Number.isFinite(x))) return null;
  const local = (sec: number) => instantToLocalText(sec * 1000, timeZone).slice(0, 16).replace(" ", "T");
  return { start: s.versionMeta?.start === "2" ? local(v[0]!) : null, end: v.length >= 2 && s.versionMeta?.stop === "2" ? local(v[1]!) : null };
}

/** 页面规则：CombinedPage == → 等于（或这条原来的 Kumi 页，地址就是它现在的地址）；URL [() → 包含；URL [( → 开头是；每组第二项 ![() → 排除 */
export function pagesFromPtengine(conditions: unknown, cur: OnsiteRules, kumiUrls: Record<string, string | null>): Pick<OnsiteRules, "pages" | "exclude"> | null {
  const groups = (Array.isArray(conditions) ? conditions : []).map((c) => (c && typeof c === "object" && Array.isArray((c as { when?: unknown }).when) ? ((c as { when: Record<string, unknown>[] }).when) : null));
  if (!groups.length || groups.some((g) => !g || !g.length)) return null;
  const pages: OnsitePageRule[] = [];
  let exclude: string[] | null = null;
  const byUrl = new Map(Object.entries(kumiUrls).filter((e): e is [string, string] => !!e[1]).map(([id, u]) => [exactPageUrl(u), id]));
  for (const g of groups) {
    const [w, ex] = g!;
    const ev = ex && ex.type === "URL" && ex.condition === "![()]" && Array.isArray(ex.value) ? (ex.value as unknown[]).map(String) : ex ? null : [];
    if (ev === null || g!.length > 2) return null;
    if (exclude !== null && exclude.join("\n") !== ev.join("\n")) return null;
    exclude = ev;
    const value = Array.isArray(w!.value) ? String((w!.value as unknown[])[0] ?? "") : String(w!.value ?? "");
    if (!value) return null;
    if (w!.type === "CombinedPage" && w!.condition === "==") {
      const pageId = byUrl.get(value);
      pages.push(pageId ? { kind: "kumi_page", pageId } : { kind: "url", match: "equals", value });
    } else if (w!.type === "URL" && w!.condition === "[()]") pages.push({ kind: "url", match: "contains", value });
    else if (w!.type === "URL" && w!.condition === "[(") pages.push({ kind: "url", match: "starts_with", value });
    else return null;
  }
  // 一条只投一种：原来是 Kumi 页的，读回来也得全是 Kumi 页（换成别的地址 Kumi 认不出是哪一页）
  const kumi = pages.filter((p) => p.kind === "kumi_page").length;
  if (kumi && kumi !== pages.length) return null;
  if (kumiPagesOf(cur).length && !kumi) return null;
  return { pages, exclude: kumi ? [] : (exclude ?? []) };
}

/** 4.0 条件条目 → Kumi 的条件人群（shared/onsite/rules.ts v4Condition 的反向；认不出的返回 null） */
function conditionFromPtengine(v: Record<string, unknown>): OnsiteCondition | null {
  const vals = Array.isArray(v.value) ? (v.value as unknown[]).map(String) : [];
  const OP: Record<string, string> = { "==": "is", "!=": "is_not", "[()]": "contains", "![()]": "not_contains", "[(": "starts_with" };
  const op = OP[String(v.condition)];
  const SRC: Record<string, string> = { Campaign: "ad", Referral: "referral", SearchEngine: "search", SocialSite: "social", AISearch: "ai_search", Direct: "direct" };
  switch (v.type) {
    case "visitType":
      return vals.length === 1 && (vals[0] === "NV" || vals[0] === "RV") ? { field: "visitor", is: vals[0] === "NV" ? "new" : "returning" } : null;
    case "sourceType":
      return (op === "is" || op === "is_not") && vals.length && vals.every((x) => SRC[x]) ? ({ field: "source", op, values: vals.map((x) => SRC[x]!) } as OnsiteCondition) : null;
    case "utmSource":
    case "utmMedium":
    case "utmCampaign":
      return op && op !== "starts_with" && vals.length ? ({ field: v.type === "utmSource" ? "utm_source" : v.type === "utmMedium" ? "utm_medium" : "utm_campaign", op, values: vals } as OnsiteCondition) : null;
    case "entryPage":
      return op && op !== "is_not" && vals.length ? ({ field: "landing_page", op, values: vals } as OnsiteCondition) : null;
    case "terminalType":
      return vals.length && vals.every((x) => ["2", "1", "4"].includes(x)) ? { field: "device", values: vals.map((x) => (x === "2" ? "pc" : x === "1" ? "mobile" : "tablet")) as ("pc" | "mobile" | "tablet")[] } : null;
    case "country":
      return (op === "is" || op === "is_not") && vals.length ? ({ field: "country", op, values: vals } as OnsiteCondition) : null;
  }
  return null;
}

/** 人群：空 = 全部访客；一个分群 → 本体里这个档案的人群对象（画像起点的保留画像、换成这个人群）；条件条目 → 条件人群 */
export async function audienceFromPtengine(workspaceId: string, usergroups: unknown, cur: OnsiteAudience, sid: string): Promise<OnsiteAudience | null> {
  const gs = (Array.isArray(usergroups) ? usergroups : []).filter((g) => g && typeof g === "object") as { type?: unknown; value?: unknown }[];
  if (!gs.length) return { source: "all" };
  if (gs.length === 1 && gs[0]!.type === "USER_GROUP") {
    const ids = Array.isArray(gs[0]!.value) ? (gs[0]!.value as unknown[]).map(String) : [];
    if (ids.length !== 1) return null;
    const { AUDIENCE_TYPE } = await import("../ontology/packs/ptengine.ts");
    const objs = await repo(OntoObjects).find({ where: { workspaceId, type: AUDIENCE_TYPE }, select: { id: true, ontologyId: true, value: true, deletedAt: true } });
    const hit = objs.find((o) => {
      if (o.deletedAt) return false;
      const v = jsonOfRow<{ segment_id?: unknown; site?: unknown }>(o.value, {});
      return String(v.segment_id ?? "") === ids[0] && String(v.site ?? "") === sid;
    });
    if (!hit) return null;
    const segment = { ontologyId: hit.ontologyId, oid: hit.id };
    return cur.source === "persona" ? { ...cur, segment } : { source: "segment", segment };
  }
  if (gs.every((g) => g.type === "CONDITION")) {
    const conds = gs.map((g) => (g.value && typeof g.value === "object" ? conditionFromPtengine(g.value as Record<string, unknown>) : null));
    return conds.every(Boolean) && conds.length <= 8 ? { source: "condition", conditions: conds as OnsiteCondition[] } : null;
  }
  return null;
}

/**
 * 以 Ptengine 为准更新 Kumi（在 Ptengine 里被改过时的第二种处理；只改 Kumi 自己的设置、不对外写，直接执行；编辑者以上 + 对这条 edit）：
 * 读回 Ptengine 现在的投放，能确定读回来的字段写进 Kumi 的规则 / 人群 / 名称，上一次生效的内容换成 Ptengine 现在这一份（之后不再标「被改过」）；
 * 有读不回来的（弹窗内容、目标、投放结构，或认不出的条目）整笔不做，409 onsite_drift_unadoptable 列出是哪些。
 */
export async function adoptPtengine(ctx: Context, id: string, ui: Locale) {
  const { loadOnsite, onsiteView } = await import("./service.ts");
  const { row, asset } = await loadOnsite(ctx, id, "edit");
  if (row.status !== "live" && row.status !== "scheduled") fail(409, T.notLive, undefined, { code: "onsite_not_live" });
  if (row.stage) fail(409, T.busy, undefined, { code: "onsite_busy" });
  const ps = parsePublished(row.publishedSpec);
  const drift = jsonOfRow<OnsiteDrift | null>(row.drift, null);
  if (!ps || !drift?.fields.length) fail(409, T.noDrift, undefined, { code: "onsite_no_drift" });
  const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
  const d = await onsiteEngage.detail(ctx, targetOf(row));
  const fields = diffKeys(ps!.key, keyOfDetail(d));
  if (!fields.length) {
    await repo(OnsiteMessages).update({ id: row.id, workspaceId: ctx.workspaceId }, { drift: null, syncedAt: now() });
    return onsiteView(ctx, id, ui);
  }
  const prof = await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, timeZone: true } });
  const tz = prof?.timeZone || "Asia/Tokyo";
  const rules: OnsiteRules = { ...ps!.rules };
  let audience: OnsiteAudience = ps!.audience;
  let name: string | null = null;
  const bad: OnsiteChange["field"][] = [];
  for (const f of fields) {
    if (f === "name") name = d.name.trim().slice(0, 200) || null;
    else if (f === "start") {
      const s = startFromPtengine(d.trigger, rules.device, rules.start);
      if (s) rules.start = s;
      else bad.push(f);
    } else if (f === "frequency") {
      const x = frequencyFromPtengine(d.trigger);
      if (x) Object.assign(rules, x);
      else bad.push(f);
    } else if (f === "device") {
      const x = deviceFromPtengine(d.terminals);
      if (x) rules.device = x;
      else bad.push(f);
    } else if (f === "schedule") {
      const x = scheduleFromPtengine(d.schedule, tz);
      if (x) rules.schedule = x;
      else bad.push(f);
    } else if (f === "pages") {
      const { kumiPageUrls } = await import("./rules.ts");
      const x = pagesFromPtengine(d.conditions, ps!.rules, await kumiPageUrls(ctx.workspaceId, kumiPagesOf(ps!.rules)));
      if (x) Object.assign(rules, x);
      else bad.push(f);
    } else if (f === "audience") {
      const x = await audienceFromPtengine(ctx.workspaceId, d.usergroups, ps!.audience, row.sid);
      if (x) audience = x;
      else bad.push(f);
    } else bad.push(f);
  }
  if (bad.length) fail(409, T.cannotAdopt, { fields: bad.map((f) => translate(ui, FIELD[f])).join(translate(ui, T.sep)) }, { code: "onsite_drift_unadoptable", details: { fields: bad } });
  const { rulesProblem } = await import("../../shared/onsite/rules.ts");
  const problem = rulesProblem(rules, row.form as "popup" | "sticky_bar");
  if (problem) fail(409, T.cannotAdopt, { fields: translate(ui, FIELD.pages) }, { code: "onsite_drift_unadoptable", details: { fields: ["pages"], problem } });
  // 上一次生效的内容换成 Ptengine 现在这一份（关键字段与完整内容都按回读的）
  const key = keyOfDetail(d);
  const pageRefs = kumiPagesOf(rules);
  // 带页面触发脚本的页跟着改过的出现时机 / 页面走（变了的页排重新部署：加上 / 去掉脚本）
  const eventPages = rules.start.kind === "page_event" ? pageRefs : [];
  const { kumiPageUrls } = await import("./rules.ts");
  const nextPs: PublishedSpec = { ...ps!, rules, audience, pageRefs, eventPages, pageUrls: await kumiPageUrls(ctx.workspaceId, pageRefs), name: name ?? ps!.name, key, at: now() };
  const { putBlob } = await import("../blobs/store.ts");
  const { getBlobText } = await import("../blobs/store.ts");
  const old = row.publishedInputSha ? (JSON.parse(await getBlobText(ctx.workspaceId, row.publishedInputSha)) as Record<string, unknown>) : {};
  const input = { ...old, name: d.name, conditions: d.conditions, usergroups: d.usergroups, trigger: d.trigger, schedule: d.schedule, terminals: d.terminals.map((t) => ({ type: t.type, status: t.status, layout: Array.isArray(t.popup) ? t.popup[0] : null })) };
  const inputSha = (await putBlob(ctx.workspaceId, JSON.stringify(input))).sha;
  const r = await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ rules: JSON.stringify(rules), audience: JSON.stringify(audience), pageRefs: JSON.stringify(pageRefs), publishedSpec: JSON.stringify(nextPs), publishedInputSha: inputSha, drift: null, syncedAt: now(), updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status IN (:...st) AND stage IS NULL AND COALESCE("publishedSpec", '') = :ps`, { id: row.id, ws: ctx.workspaceId, st: ["live", "scheduled"], ps: row.publishedSpec ?? "" })
    .execute();
  if (!r.affected) fail(409, T.busy, undefined, { code: "onsite_busy" });
  if (name && name !== asset.name) {
    const { patchAsset } = await import("../assets/repo.ts");
    await patchAsset({ ...ctx, trusted: false }, row.id, { name });
  }
  await audit(ctx, "onsite_message.drift_adopted", row.id, { fields }).catch(() => undefined);
  const redeploy = [...new Set([...ps!.eventPages, ...eventPages])].filter((p) => ps!.eventPages.includes(p) !== eventPages.includes(p));
  if (redeploy.length) {
    const { queuePageRedeploy } = await import("../landing-pages/code.ts");
    for (const pageId of redeploy) await queuePageRedeploy({ ...ctx, system: true }, pageId, ui);
  }
  return onsiteView(ctx, id, ui);
}
