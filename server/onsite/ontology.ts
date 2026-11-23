/**
 * 站内触达进本体：「站内触达」「触达日成绩」（Ptengine 数据包 v6 的 Kumi 原生类型，server/ontology/packs/ptengine.ts；计划 Task 31；设计 §9.11）
 * 与两条提醒（已有的自动规则机制，server/ontology/rules.ts RULE_TEMPLATES.onsite_ctr_falling / onsite_no_views）。写法与 A/B 测试日成绩相同（server/abtests/ontology.ts）。
 *
 * - 日成绩：可恢复的定时任务 onsite_daily（键 = 站内触达 id；scheduled_jobs：认领、心跳、崩溃接手由调度器负责，多节点只有一个节点在跑这一条的同步）。
 *   每次：整段报告（这一轮开始投放那天到今天，server/onsite/report.ts，与数据页签同一份数）→ 写「站内触达」（属性 + 合计 + 点击率连续下降天数 + 没有曝光的提醒时间）
 *   → 还没定稿的日子写「触达日成绩」（对象编号由站内触达 + 日期定，重跑幂等）。最近两天的数 Ptengine 还会变，不定稿、下一次再写；定稿到哪天记在任务 payload（done）。
 *   投放中每小时一次（ONSITE_DAILY_INTERVAL_MS）；停止后再跑到停止那天定稿为止，然后任务删掉。以确认发布的人的身份读（不在了用建这条的人）。
 *   读取预算（每条投放中的站内触达每小时一次同步）：4.0 整段 = 合计 1 + 按设备 1 + 按天曝光 / 点击 / 关闭 3 + 每个绑定目标 1，「近 7 天」再加合计 1（投放不满 7 天时不加），
 *   即没有目标时 6 次只读 GraphQL；5.0 = 记录归属核对 1 + 合计 / 按天 / 按设备 3，「近 7 天」再加核对 1 + 合计 1。同一段日子 10 分钟内的重复读走缓存。
 * - 「24 小时没有曝光」：同一个任务里判断——投放中、这一轮开始投放已满 24 小时、曝光人数还是 0 → 条件写 onsite_messages.quietAt（只在为空或早于这一轮的 publishedAt 时写，
 *   多节点 / 重跑只记一次）；「站内触达」对象的「没有曝光提醒时间」读它，规则按它从空变成有值提醒（crossing）——每一轮投放只提醒一次。客户站可能没装上追踪代码。
 * - 本体还没有这两个类型时（数据包升级被权限挡住、进了草稿没发布）：每次同步前先试着升级（与 A/B 测试同一套：没有本体编辑权限时用系统身份放进草稿，只增不删、人确认过的本体
 *   一律等人发布）；原因与谁能处理写在数据页签（onsiteOntologyNote）。公共本体发布出这两个类型时（onPublished）把投放过的站内触达都排一次同步，日成绩补齐。
 * - 提醒：类型发布了才确保两条模板规则（只建一次；人删过就不再建）。通知上「看看」打开这条站内触达的数据页签（registerRuleItemLinker）。
 * - 可选 A/B（Task 32）：开着 A/B 的，同一个任务里再读一次 A/B 报告（server/onsite/abtest.ts，与数据页签顶上的面板同一份）判胜——
 *   第一次判出胜者条件写 abWonAt（只记一次），「站内触达」写「A/B 测试」「A/B 结果」「A/B 判出胜者时间」；模板规则 onsite_ab_winner 按判出胜者时间提醒负责人一次。
 */
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, OnsiteMessages, OntoObjects, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, now, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { audienceForDisplay, jsonOfRow, type OnsitePersonaRef } from "../../shared/onsite/schema.ts";
import { parseRules } from "../../shared/onsite/rules.ts";
import { ONSITE_QUIET_AFTER_MS, type OnsiteReport } from "../../shared/onsite/report.ts";
import type { AbJudgement } from "../../shared/abtests/winrule.ts";
import { ONSITE_DAILY_TYPE, ONSITE_TYPE } from "../ontology/packs/ptengine.ts";

export const ONSITE_DAILY_JOB = "onsite_daily";
/** 投放中多久同步一次（Ptengine 的施策数据约每小时更新；默认一小时） */
export const onsiteDailyIntervalMs = (): number => {
  const v = Number(process.env.ONSITE_DAILY_INTERVAL_MS);
  return Number.isFinite(v) && v >= 1000 ? v : 60 * 60_000;
};
/** 最近几天的数还会变：不定稿（今天与昨天） */
const UNSETTLED_DAYS = 2;

type DailyPayload = { by?: string; done?: string | null; seq?: string; ui?: Locale };
const parse = (raw: string | null | undefined): DailyPayload => {
  try {
    const p = JSON.parse(raw || "{}") as DailyPayload;
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
};
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });
const pct = (x: number | null | undefined, digits = 1) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100 * 10 ** digits) / 10 ** digits : null);
const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(Number(ms)).toISOString());

const L = {
  abTitle: msg("站内触达的 A/B 测试判出胜者"),
  ctrTitle: msg("站内触达点击率连续下降"),
  quietTitle: msg("站内触达 24 小时没有曝光"),
  all: msg("全部访客"),
  condition: msg("条件人群"),
  label: msg("{name} · {day}"),
};

/**
 * 排一次同步：soon = 马上（开始投放、更新投放、停止之后）。已经有任务时只改时间与序号（定稿到哪天、以谁的身份都留着）；
 * 序号变了，正在跑的那一次收尾时会马上再跑一次（不漏刚发生的变化）。
 */
export async function scheduleOnsiteDaily(workspaceId: string, id: string, o: { soon?: boolean; by?: string; ui?: Locale } = {}): Promise<void> {
  const { ensureJob, getJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  const cur = await getJob(workspaceId, ONSITE_DAILY_JOB, id);
  const p = parse(cur?.payload);
  await ensureJob(workspaceId, ONSITE_DAILY_JOB, id, o.soon ? schedulerNow() : schedulerNow() + onsiteDailyIntervalMs(), { ...p, ...(o.by ? { by: o.by } : {}), ...(o.ui ? { ui: o.ui } : {}), seq: randomUUID() } satisfies DailyPayload);
  kickScheduler();
}

/** 已发布的公共本体里有没有这两个类型 */
async function typesPublished(workspaceId: string): Promise<boolean> {
  const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
  const cat = catalogOf(await loadInstanceRuntime(workspaceId));
  return [ONSITE_TYPE, ONSITE_DAILY_TYPE].every((n) => cat.types.get(n)?.def.origin === "native");
}

/** 公共本体草稿里有没有（数据包升级进了草稿等发布） */
async function typesInDraft(workspaceId: string): Promise<boolean> {
  const { getOntology, ontologyData } = await import("../ontology/defs.ts");
  try {
    const d = ontologyData(await getOntology(sysCtx(workspaceId), "core")).draft;
    return (d?.types ?? []).some((t) => t.name === ONSITE_TYPE && !t.retired);
  } catch {
    return false;
  }
}

/**
 * 本体里的站内触达类型与两条提醒规则（开始投放时、每次同步前调；幂等，失败只记日志）。做法同 A/B 测试（server/abtests/ontology.ts ensureAbOntology）：
 * 类型还没发布、草稿里也没有 → 升级 Ptengine 数据包（能改本体就以发布的人的身份，否则系统身份放进草稿）；类型发布了 → 确保两条模板规则。返回类型是否已发布
 */
export async function ensureOnsiteOntology(actor: Context, ui: Locale): Promise<boolean> {
  const ws = actor.workspaceId;
  const err = (e: unknown) => (e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));
  try {
    if (!(await typesPublished(ws)) && !(await typesInDraft(ws))) {
      const { upgradePlatformPack } = await import("../ontology/default-core.ts");
      await upgradePlatformPack(actor, "ptengine", ui).catch((e) => log.warn("[onsite] Ptengine 数据包升级失败", { err: err(e) }));
      if (!(await typesPublished(ws)) && !(await typesInDraft(ws))) await upgradePlatformPack(sysCtx(ws), "ptengine", ui).catch((e) => log.warn("[onsite] Ptengine 数据包升级（系统身份）失败", { err: err(e) }));
    }
    if (!(await typesPublished(ws))) return false;
    const { ensureRuleTemplate } = await import("../ontology/rules.ts");
    await ensureRuleTemplate(actor, "onsite_ctr_falling", translate(ui, L.ctrTitle)).catch((e) => log.warn("[onsite] 点击率下降的提醒规则没建上", { err: err(e) }));
    await ensureRuleTemplate(actor, "onsite_no_views", translate(ui, L.quietTitle)).catch((e) => log.warn("[onsite] 没有曝光的提醒规则没建上", { err: err(e) }));
    await ensureRuleTemplate(actor, "onsite_ab_winner", translate(ui, L.abTitle)).catch((e) => log.warn("[onsite] A/B 判出胜者的提醒规则没建上", { err: err(e) }));
    return true;
  } catch (e) {
    log.warn("[onsite] 本体类型检查失败", { err: err(e) });
    return false;
  }
}

/** 数据页签上「日成绩还没进本体」的原因与谁能处理（类型已发布时 null） */
export async function onsiteOntologyNote(ctx: Context): Promise<OnsiteReport["ontology"]> {
  const ws = ctx.workspaceId;
  if (await typesPublished(ws)) return null;
  const { resolveOntologyId } = await import("../ontology/defs.ts");
  const { ontologyPublishers } = await import("../ontology/review-guard.ts");
  let ids: string[] = [];
  try {
    ids = await ontologyPublishers(ctx, await resolveOntologyId(sysCtx(ws), "core"));
  } catch {
    ids = [];
  }
  const { Users } = await import("../db/entities.ts");
  const { In } = await import("typeorm");
  const users = ids.length ? await repo(Users).find({ where: { id: In(ids.slice(0, 20)) }, select: { id: true, name: true } }) : [];
  return { state: (await typesInDraft(ws)) ? "draft" : "missing", publishers: users.map((u) => u.name).filter(Boolean), canPublish: ids.includes(ctx.userId) };
}

/** 开始投放（发布成功）之后：本体类型与提醒规则、日成绩同步。失败只记日志 */
export async function onOnsiteLive(actor: Context, id: string, ui: Locale): Promise<void> {
  await ensureOnsiteOntology(actor, ui).catch(() => false);
  await scheduleOnsiteDaily(actor.workspaceId, id, { soon: true, by: actor.userId, ui });
}

/** 以谁的身份读 Ptengine：确认发布的人 > 建这条的人（都要还在工作空间里） */
async function actorFor(row: OnsiteMessageRow, by: string | undefined): Promise<Context | null> {
  for (const u of [by, row.createdBy].filter((x): x is string => !!x && x !== "system")) {
    const m = await repo(Memberships).findOne({ where: { workspaceId: row.workspaceId, userId: u }, select: { userId: true, role: true } });
    if (m) return { workspaceId: row.workspaceId, userId: u, role: m.role as Context["role"] };
  }
  return null;
}

/** 名字、人群、画像、页面、何时出现、目标（「站内触达」对象上给人看的那几项） */
async function describeRow(row: OnsiteMessageRow, ui: Locale): Promise<Record<string, unknown>> {
  const ws = row.workspaceId;
  const rules = parseRules(row.rules);
  const pageIds = (rules?.pages ?? []).flatMap((x) => (x.kind === "kumi_page" ? [x.pageId] : []));
  const urls = (rules?.pages ?? []).flatMap((x) => (x.kind === "url" ? [x.value] : []));
  const persona = jsonOfRow<OnsitePersonaRef | null>(row.personaRef, null);
  const { In } = await import("typeorm");
  const ids = [row.id, row.profileAssetId, ...pageIds, ...(persona ? [persona.planId] : [])];
  const names = new Map((await repo(Assets).find({ where: { id: In(ids), workspaceId: ws }, select: { id: true, name: true, deletedAt: true } })).filter((a) => !a.deletedAt).map((a) => [a.id, a.name]));
  const a = audienceForDisplay(row.audience);
  const seg = a.source === "segment" ? a.segment : a.source === "persona" ? a.segment : null;
  let segName: string | null = null;
  let segId: string | null = null;
  if (seg) {
    const o = await repo(OntoObjects).findOne({ where: { id: seg.oid, workspaceId: ws }, select: { id: true, value: true, deletedAt: true } });
    const v = o && !o.deletedAt ? jsonOfRow<Record<string, unknown>>(o.value, {}) : null;
    segName = v ? String(v.name ?? "") || null : null;
    segId = v ? String(v.segment_id ?? "") || null : null;
  }
  const { startText } = await import("../../shared/onsite/describe.ts");
  const audience = a.source === "all" ? translate(ui, L.all) : a.source === "condition" ? translate(ui, L.condition) : (segName ?? (a.source === "persona" ? a.persona.name : null));
  let goal: string | null = null;
  if (rules?.goal?.kind === "form") goal = translate(ui, msg("Kumi 表单「{name}」提交"), { name: names.get(rules.goal.formId) ?? (await repo(Assets).findOne({ where: { id: rules.goal.formId, workspaceId: ws }, select: { id: true, name: true } }))?.name ?? rules.goal.formId });
  else if (rules?.goal?.kind === "ptengine_goal") goal = translate(ui, msg("Ptengine 转化目标"));
  const ps = jsonOfRow<{ copy?: string | null } | null>(row.publishedSpec, null);
  return {
    name: names.get(row.id) ?? row.id,
    form: row.form,
    status: row.status,
    copy: ps?.copy ?? null,
    audience,
    segment_name: segName,
    segment_id: segId,
    persona: persona?.name ?? null,
    plan_name: persona ? (names.get(persona.planId) ?? null) : null,
    pages: [...pageIds.map((p) => names.get(p) ?? p), ...urls].join(translate(ui, msg("onsite-list::、"))) || null,
    page_id: pageIds[0] ?? null,
    start_rule: rules ? startText(ui, rules) : null,
    goal,
    started_at: iso(row.publishedAt),
    stopped_at: row.status === "stopped" ? iso(row.stoppedAt) : null,
    owner: row.createdBy,
    site: row.sid,
    site_name: names.get(row.profileAssetId) ?? null,
    onsite_id: row.id,
  };
}

/** 「站内触达」的值（c 为 null = 还没取到报告：只写这条本身的属性；ab = 这一轮 A/B 的判胜，没开 / 没取到为 null） */
export async function onsiteObject(row: OnsiteMessageRow, c: Pick<OnsiteReport, "totals" | "goal" | "ctrDownDays"> | null, ui: Locale, ab: { kind: "holdout" | "creative"; judgement: AbJudgement | null } | null = null): Promise<Record<string, unknown>> {
  const base = await describeRow(row, ui);
  const quiet = row.quietAt != null && row.publishedAt != null && Number(row.quietAt) >= Number(row.publishedAt);
  const { abResultText } = await import("../../shared/onsite/ab.ts");
  return {
    ...base,
    no_views_alert_at: quiet ? iso(row.quietAt) : null,
    ab_kind: ab?.kind ?? null,
    ab_result: ab?.judgement ? abResultText(ui, ab.kind, ab.judgement) : null,
    ab_winner_found_at: ab && row.abStartedAt != null && row.abWonAt != null ? iso(row.abWonAt) : null,
    ...(c?.totals
      ? {
          views: c.totals.views,
          clicks: c.totals.clicks,
          closes: c.totals.closes,
          submits: c.totals.submits,
          click_rate: pct(c.totals.clickRate),
          close_rate: pct(c.totals.closeRate),
          submit_rate: c.totals.views > 0 ? pct(c.totals.submits / c.totals.views, 2) : null,
          goal_rate: c.goal ? pct(c.goal.rate, 2) : null,
          ctr_down_days: c.ctrDownDays,
        }
      : {}),
  };
}

/**
 * 「24 小时没有曝光」：投放中（含更新投放中）、这一轮开始投放已满 24 小时、曝光还是 0 → 记下时间（条件写：为空或早于这一轮的 publishedAt 时才写，多节点 / 重跑只记一次）。
 * 返回现在行上的 quietAt
 */
export async function markQuiet(row: OnsiteMessageRow, views: number, at = now()): Promise<number | null> {
  if ((row.status !== "live" && row.status !== "updating") || row.publishedAt == null || views > 0 || at - Number(row.publishedAt) < ONSITE_QUIET_AFTER_MS) return row.quietAt;
  if (row.quietAt != null && Number(row.quietAt) >= Number(row.publishedAt)) return row.quietAt;
  await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ quietAt: at })
    .where(`id = :id AND "workspaceId" = :ws AND status IN ('live', 'updating') AND "publishedAt" = :pub AND ("quietAt" IS NULL OR "quietAt" < :pub)`, { id: row.id, ws: row.workspaceId, pub: row.publishedAt })
    .execute();
  return (await repo(OnsiteMessages).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, quietAt: true } }))?.quietAt ?? null;
}

/** 同步一次（任务处理函数；测试里也直接调）。返回下一次的时间与新的 payload（null = 做完了，删掉任务） */
export async function runOnsiteDaily(workspaceId: string, id: string, payload: string | null | undefined): Promise<{ nextRunAt: number | null; payload?: DailyPayload; wrote: { message: number; days: string[]; quiet: boolean } }> {
  const { schedulerNow } = await import("../engine/scheduler.ts");
  const p = parse(payload);
  const ui: Locale = p.ui ?? "zh";
  const wrote = { message: 0, days: [] as string[], quiet: false };
  let row = await repo(OnsiteMessages).findOneBy({ id, workspaceId });
  if (!row?.engageId || row.publishedAt == null || row.status === "draft") return { nextRunAt: null, wrote };
  const ended = row.status === "stopped";
  const later = schedulerNow() + onsiteDailyIntervalMs();
  const actor = await actorFor(row, p.by);
  if (!actor) {
    log.warn("[onsite] 日成绩没人能读 Ptengine（确认发布的人与建这条的人都不在工作空间了）", { id });
    return ended ? { nextRunAt: null, wrote } : { nextRunAt: later, payload: p, wrote };
  }
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const prof = await loadProfile(actor, row.profileAssetId, "view").catch(() => null);
  if (!prof) return ended ? { nextRunAt: null, wrote } : { nextRunAt: later, payload: p, wrote };
  const tz = prof.row.timeZone || "UTC";
  await ensureOnsiteOntology(actor, ui);
  const R = await import("./report.ts");
  const range = (await R.reportRange(row, tz))!;
  const raw = await R.rawDelivery(actor, row, range, R.boundGoals(row));
  const c = await R.composeReport(row, raw, range, tz, ui);
  // 24 小时没有曝光：同一个任务里判断（只记一次）
  const before = row.quietAt;
  const quietAt = await markQuiet(row, c.totals?.views ?? 0);
  if (quietAt !== before) {
    wrote.quiet = true;
    row = { ...row, quietAt };
  }
  // 「近 7 天」三项（资产库专用列）：与数据页签「近 7 天」同一口径——Ptengine 7 天去重人数 + 同一段日子的 Kumi 答卷。
  // 读取预算：投放不满 7 天时就是上面那一份（不再读）；否则只读合计（4.0 一次 MetricsReport / 5.0 一次不分维度的查询），不读按天、按设备
  try {
    const r7 = (await R.reportRange(row, tz, "7d"))!;
    const c7 = r7.start === range.start && r7.end === range.end ? c : await R.composeReport(row, await R.rawDelivery(actor, row, r7, R.boundGoals(row), { totalsOnly: true }), r7, tz, ui);
    const t7 = c7.totals!;
    await repo(OnsiteMessages).update({ id: row.id, workspaceId }, { recentStats: JSON.stringify({ views: t7.views, clicks: t7.clicks, clickRate: t7.clickRate, submits: t7.submits, start: r7.start, end: r7.end, at: now() }) });
  } catch (e) {
    log.warn("[onsite] 近 7 天三项没算出来", { id, err: e instanceof Error ? e.message : String(e) });
  }
  // 可选 A/B（Task 32）：判胜（与数据页签顶上的面板同一份），第一次判出胜者只记一次；取不到不挡日成绩
  let ab: { kind: "holdout" | "creative"; judgement: AbJudgement | null } | null = null;
  const A = await import("./abtest.ts");
  const live = A.liveAbOf(row);
  if (live && row.abStartedAt != null) {
    ab = { kind: live.ab.kind, judgement: null };
    try {
      const r = await A.abJudge(actor, row, tz);
      if (r) {
        ab.judgement = r.judgement;
        const wonAt = await A.markAbWon(row, r.judgement);
        if (wonAt !== row.abWonAt) row = { ...row, abWonAt: wonAt };
      }
    } catch (e) {
      log.warn("[onsite] A/B 判胜这次没取到", { id, err: e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e) });
    }
  }
  const { upsertNativeObjects } = await import("../landing-pages/ontology.ts");
  const written = await upsertNativeObjects(workspaceId, [{ type: ONSITE_TYPE, value: await onsiteObject(row, c, ui, ab) }]);
  if (written.has(ONSITE_TYPE)) wrote.message = 1;
  // 还没定稿的日子写「触达日成绩」（定稿的不再重写）
  const today = (await import("../landing-pages/block-metrics.ts")).dayIn(Date.now(), tz);
  const settledUntil = addDays(today, -UNSETTLED_DAYS);
  let done: string | null = p.done && p.done >= range.start ? p.done : null;
  const name = String((await repo(Assets).findOne({ where: { id: row.id, workspaceId }, select: { id: true, name: true } }))?.name ?? row.id);
  const siteName = (await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId }, select: { id: true, name: true } }))?.name ?? null;
  const todo = c.days.filter((d) => !done || d.day > done);
  let typeMissing = false;
  if (todo.length) {
    const w = await upsertNativeObjects(
      workspaceId,
      todo.map((d) => ({
        type: ONSITE_DAILY_TYPE,
        value: { onsite_id: row!.id, site: row!.sid, site_name: siteName, label: translate(ui, L.label, { name, day: d.day }), onsite_name: name, day: d.day, views: d.views, clicks: d.clicks, closes: d.closes, submits: d.submits, goal_conversions: d.goal, click_rate: pct(d.clickRate) },
      })),
    );
    // 「触达日成绩」还没发布进本体（数据包升级在草稿里等人确认）：先不定稿，类型发布时（onPublished）会再排一次、从头补齐
    if (!w.has(ONSITE_DAILY_TYPE)) typeMissing = true;
    else {
      wrote.days = todo.map((d) => d.day);
      for (const d of todo) if (d.day <= settledUntil) done = d.day;
    }
  }
  const next: DailyPayload = { ...p, done };
  // 停止了：定稿到停止那天就做完；本体里没有日成绩类型时也先不等（类型发布时会补）
  if (ended && (typeMissing || (done !== null && done >= range.end) || range.end <= settledUntil)) return { nextRunAt: null, wrote };
  return { nextRunAt: later, payload: next, wrote };
}

/** 登记定时任务种类 onsite_daily 与提醒通知上的「看看」（server/index.ts 启动时调用；只有 worker 节点认领任务） */
export async function registerOnsiteDailyJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(ONSITE_DAILY_JOB, {
    timeoutMs: 5 * 60_000,
    rerunDelayMs: 2_000,
    async handler(ctx, job) {
      const r = await runOnsiteDaily(ctx.workspaceId, job.key, job.payload);
      if (r.nextRunAt === null) return { nextRunAt: null };
      return { nextRunAt: r.nextRunAt, payload: r.payload, expectPayload: job.payload };
    },
  });
  const { onPublished } = await import("../ontology/publish.ts");
  onPublished(afterCorePublished as never);
  const { registerRuleItemLinker } = await import("../ontology/rules.ts");
  registerRuleItemLinker(ONSITE_TYPE, async (workspaceId, oids) => {
    const { In } = await import("typeorm");
    const rows = await repo(OntoObjects).find({ where: { workspaceId, id: In(oids) }, select: { id: true, value: true } });
    const out = new Map<string, { kind: string; id: string; intent?: string }>();
    for (const r of rows) {
      const v = jsonOfRow<Record<string, unknown>>(r.value, {});
      if (typeof v.onsite_id === "string") out.set(r.id, { kind: "onsite_message", id: v.onsite_id, intent: "data" });
    }
    return out;
  });
}

/** 公共本体这次发布第一次带上「触达日成绩」：投放过的站内触达都排一次同步（日成绩补齐，停了的也补；提醒规则跟着建） */
async function afterCorePublished(input: { ctx: Context; ontology: { layer: string }; published: { types?: { name: string }[] } | null; next: { types?: { name: string }[] } }): Promise<void> {
  if (input.ontology.layer !== "core") return;
  const had = (input.published?.types ?? []).some((t) => t.name === ONSITE_DAILY_TYPE);
  const has = (input.next.types ?? []).some((t) => t.name === ONSITE_DAILY_TYPE);
  if (had || !has) return;
  const { Not, IsNull } = await import("typeorm");
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId: input.ctx.workspaceId, engageId: Not(IsNull()), publishedAt: Not(IsNull()) }, select: { id: true } });
  for (const r of rows) await scheduleOnsiteDaily(input.ctx.workspaceId, r.id, { soon: true });
}
