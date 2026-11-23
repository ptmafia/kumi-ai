/**
 * A/B 测试进本体：「A/B 测试」「测试版本」「测试日成绩」（Ptengine 数据包 v4 的 Kumi 原生类型，server/ontology/packs/ptengine.ts；计划 Task 23；设计 §4.5）
 * 与「A/B 测试判出胜者」提醒（已有的自动规则机制，server/ontology/rules.ts RULE_TEMPLATES.ab_test_winner）。
 *
 * - 日成绩：可恢复的定时任务 abtest_daily（键 = 测试 id；scheduled_jobs：认领、心跳、崩溃接手由调度器负责，多节点只有一个节点在跑这个测试的同步）。
 *   每次：① 整段报告（发布那天到今天）→ 判胜（shared/abtests/winrule.ts）→ 写「A/B 测试」与两个「测试版本」；② 还没定稿的日子逐天取报告（一天一次查询，起止同一天）
 *   → 写「测试日成绩」（每个版本一行）。最近两天的数 Ptengine 还会变，不定稿、下一次再写；定稿到哪天记在任务 payload（done），重启后接着写，不重复取已定稿的日子。
 *   写法与「落地页每日数据」相同（server/landing-pages/ontology.ts upsertNativeObjects：对象编号由主键定、只改变了的属性、类型没发布就跳过）。
 *   测试中每小时一次（ABTEST_DAILY_INTERVAL_MS）；结束后再跑到结束那天定稿为止，然后任务删掉。
 *   以发布的人的身份读 Ptengine（他此刻对档案要有 view）；他不在工作空间了改用建测试的人；都不行就等下一次。
 * - 本体还没有这几个类型时（数据包升级被权限挡住、进了草稿没发布）：每次同步前先试着升级（发布的人没有本体编辑权限时用系统身份把升级放进草稿——只增不删、
 *   人确认过的本体一律等人发布），草稿里有了就由能发布公共本体的人发布；原因与谁能处理写在测试面板（abOntologyNote）与本体页「待处理」。
 *   公共本体发布出这几个类型时（onPublished）把工作空间里发布过的测试都排一次同步，日成绩从发布那天补齐（结束了的测试也补）。
 * - 提醒：每次同步前确保公共本体里有一条「A/B 测试判出胜者」规则（规则模板，只建一次，类型发布了才建；发布的人是创建者，提醒发给每个测试的负责人 = 建测试的人；
 *   不想收的人在通知上点「不再提醒我」；人把这条规则删了就记进本体设置、不再自动建回）。第一次判出胜者时记下 ab_tests.wonAt（之后不清掉），
 *   规则按「判出胜者时间」从空变成有值提醒（crossing），数据波动让判胜进度来回时同一个测试也只提醒一次。通知上的「推全版本 B / 保留原版并结束」直接打开这个测试的结论处
 *   （registerRuleItemLinker：按对象认出它是哪个 A/B 测试资产、谁胜出）。
 */
import { randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { AbTests, Assets, Memberships, OntoObjects, type AbTestRow } from "../db/entities.ts";
import { ApiError, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { AB_TEST_ENDED, settingsOfRow, type AbTestStatus } from "../../shared/abtests/schema.ts";
import { judgeAbTest, testDays, type AbJudgement, type AbReportRow } from "../../shared/abtests/winrule.ts";
import { AB_DAILY_TYPE, AB_TEST_TYPE, AB_VARIANT_TYPE } from "../ontology/packs/ptengine.ts";
import type { AbOntologyNote } from "../../shared/abtests/report.ts";

export const ABTEST_DAILY_JOB = "abtest_daily";
/** 测试中多久同步一次（报告本身有延迟；默认一小时） */
export const abDailyIntervalMs = (): number => {
  const v = Number(process.env.ABTEST_DAILY_INTERVAL_MS);
  return Number.isFinite(v) && v >= 1000 ? v : 60 * 60_000;
};
/** 一次最多补几天（积压时下一次马上接着补） */
const DAYS_PER_RUN = 14;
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

const L = {
  variantControl: msg("abtest-variant::原版"),
  variantB: msg("abtest-variant::版本 B"),
  formGoal: msg("Kumi 表单提交"),
  ctaGoal: msg("点击按钮「{name}」"),
  ruleTitle: msg("A/B 测试判出胜者"),
  release: msg("第 {version} 版（{day}）"),
};

/**
 * 排一次同步：soon = 马上（发布成功、改流量、停止之后）。已经有任务时只改时间与序号（定稿到哪天、以谁的身份都留着）；
 * 序号变了，正在跑的那一次收尾时会马上再跑一次（不漏刚发生的变化）。
 */
export async function scheduleAbDaily(workspaceId: string, id: string, o: { soon?: boolean; by?: string; ui?: Locale } = {}): Promise<void> {
  const { ensureJob, getJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  const cur = await getJob(workspaceId, ABTEST_DAILY_JOB, id);
  const p = parse(cur?.payload);
  await ensureJob(workspaceId, ABTEST_DAILY_JOB, id, o.soon ? schedulerNow() : schedulerNow() + abDailyIntervalMs(), { ...p, ...(o.by ? { by: o.by } : {}), ...(o.ui ? { ui: o.ui } : {}), seq: randomUUID() } satisfies DailyPayload);
  kickScheduler();
}

/** 测试开始（发布成功）之后：本体类型与提醒规则、日成绩同步、版本 B 的区块配置。失败只记日志 */
export async function onAbTestRunning(actor: Context, id: string, ui: Locale): Promise<void> {
  const row = await repo(AbTests).findOneBy({ id, workspaceId: actor.workspaceId });
  if (!row) return;
  await ensureAbOntology(actor, ui);
  await scheduleAbDaily(actor.workspaceId, id, { soon: true, by: actor.userId, ui });
  await (await import("../landing-pages/blocks.ts")).queueBlockConfig(actor, row.pageId);
}

/** 已发布的公共本体里有没有这几个类型（日成绩、测试本身都要有） */
async function typesPublished(workspaceId: string): Promise<boolean> {
  const { loadInstanceRuntime, catalogOf } = await import("../ontology/catalog.ts");
  const cat = catalogOf(await loadInstanceRuntime(workspaceId));
  return [AB_TEST_TYPE, AB_DAILY_TYPE].every((n) => cat.types.get(n)?.def.origin === "native");
}

/** 公共本体草稿里有没有（数据包升级进了草稿等发布） */
async function typesInDraft(workspaceId: string): Promise<boolean> {
  const { getOntology, ontologyData } = await import("../ontology/defs.ts");
  try {
    const d = ontologyData(await getOntology(sysCtx(workspaceId), "core")).draft;
    return (d?.types ?? []).some((t) => t.name === AB_TEST_TYPE && !t.retired);
  } catch {
    return false;
  }
}

const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "", role: "owner", system: true });

/**
 * 本体里的 A/B 测试类型与判出胜者的提醒规则（测试开始时、每次同步前调；幂等，失败只记日志）：
 * 类型还没发布、草稿里也没有 → 升级 Ptengine 数据包（发布的人能改本体就以他的身份，否则用系统身份放进草稿；default-core.ts upgradePlatformPack：
 * 只增不删、人确认过的本体一律进草稿评审、草稿被拒掉后不会反复加回）；类型发布了 → 确保提醒规则（模板，人删过就不再建）。返回类型是否已发布
 */
export async function ensureAbOntology(actor: Context, ui: Locale): Promise<boolean> {
  const ws = actor.workspaceId;
  const err = (e: unknown) => (e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));
  try {
    if (!(await typesPublished(ws)) && !(await typesInDraft(ws))) {
      const { upgradePlatformPack } = await import("../ontology/default-core.ts");
      await upgradePlatformPack(actor, "ptengine", ui).catch((e) => log.warn("[abtests] Ptengine 数据包升级失败", { err: err(e) }));
      // 发布的人对公共本体没有编辑权限（升级什么都没做）：系统身份放进草稿，等能发布的人发布
      if (!(await typesPublished(ws)) && !(await typesInDraft(ws))) await upgradePlatformPack(sysCtx(ws), "ptengine", ui).catch((e) => log.warn("[abtests] Ptengine 数据包升级（系统身份）失败", { err: err(e) }));
    }
    if (!(await typesPublished(ws))) return false;
    await ensureWinRule(actor, ui).catch((e) => log.warn("[abtests] 判出胜者的提醒规则没建上", { err: err(e) }));
    return true;
  } catch (e) {
    log.warn("[abtests] 本体类型检查失败", { err: err(e) });
    return false;
  }
}

/** 测试面板上「日成绩还没进本体」的原因与谁能处理（类型已发布时 null） */
export async function abOntologyNote(ctx: Context): Promise<AbOntologyNote | null> {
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

/** 公共本体里的「A/B 测试判出胜者」规则（模板，只建一次）；类型还没发布（数据包升级进了草稿）时不建，等下一个测试开始再试 */
export async function ensureWinRule(ctx: Context, ui: Locale): Promise<string | null> {
  const { ensureRuleTemplate } = await import("../ontology/rules.ts");
  return ensureRuleTemplate(ctx, "ab_test_winner", translate(ui, L.ruleTitle));
}

/** 这个测试的转化目标叫什么（本体里给人看）：Ptengine 目标名 > Kumi 的说法 */
function goalLabelOf(row: AbTestRow, ptengineName: string | null, ui: Locale): string | null {
  const g = settingsOfRow(row.settings, row.engageVersion).goal;
  if (ptengineName) return ptengineName;
  if (!g) return null;
  if (g.kind === "form_submit") return translate(ui, L.formGoal);
  if (g.kind === "cta_click") return translate(ui, L.ctaGoal, { name: g.ptId });
  return null;
}

const pct = (x: number | null | undefined, digits = 1) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100 * 10 ** digits) / 10 ** digits : null);
const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(Number(ms)).toISOString());

/** 「A/B 测试」与两个「测试版本」的值（judgement 为 null = 还没取到报告：只写测试本身的属性） */
export async function testObjects(row: AbTestRow, j: AbJudgement | null, o: { goalName: string | null; ui: Locale; tz?: string }): Promise<{ type: string; value: Record<string, unknown> }[]> {
  const ws = row.workspaceId;
  const names = new Map((await repo(Assets).find({ where: [{ id: row.id }, { id: row.pageId }, { id: row.profileAssetId }], select: { id: true, name: true, workspaceId: true } })).filter((a) => a.workspaceId === ws).map((a) => [a.id, a.name]));
  const settings = settingsOfRow(row.settings, row.engageVersion);
  const name = names.get(row.id) ?? row.id;
  const site = { site: row.sid, site_name: names.get(row.profileAssetId) ?? null, test_id: row.id };
  const { conclusionOf } = await import("./report.ts");
  const c = conclusionOf(row.conclusion);
  const b = j?.versions.find((v) => v.key === "b");
  const test: Record<string, unknown> = {
    ...site,
    name,
    page_id: row.pageId,
    page_name: names.get(row.pageId) ?? null,
    plan_id: row.planId,
    status: row.status,
    hypothesis: settings.hypothesis || null,
    goal: goalLabelOf(row, o.goalName, o.ui),
    traffic_b: settings.traffic.b,
    started_at: iso(row.publishedAt),
    ended_at: iso(row.endedAt),
    owner: row.createdBy,
    conclusion: c?.kind ?? null,
    winner_found_at: iso(row.wonAt),
    original_releases: await releasesText(row, o.tz ?? "UTC", o.ui),
    ...(j
      ? {
          judgement: j.status,
          winner: j.winner,
          leader: j.leader,
          win_rate: j.leader ? pct(j.versions.find((v) => v.key === j.leader)?.winRate) : null,
          uplift: pct(b?.uplift),
          days: j.days,
          estimate_days: j.status === "winner" ? 0 : j.estimateDays,
        }
      : {}),
  };
  const out: { type: string; value: Record<string, unknown> }[] = [{ type: AB_TEST_TYPE, value: test }];
  for (const v of j?.versions ?? []) {
    const label = translate(o.ui, v.key === "b" ? L.variantB : L.variantControl);
    out.push({
      type: AB_VARIANT_TYPE,
      value: {
        ...site,
        label: `${name} · ${label}`,
        test_name: name,
        variant: v.key,
        traffic: v.key === "b" ? settings.traffic.b : settings.traffic.control,
        visitors: v.visitors,
        conversions: v.conversions,
        conversion_rate: pct(v.rate, 2),
        uplift: v.key === "b" ? pct(v.uplift) : null,
        win_rate: j!.winRateAvailable ? pct(v.winRate) : null,
        is_winner: j!.winner === v.key,
      },
    });
  }
  return out;
}

/** 测试期间原版发布过的新版本（「第 5 版（2026-11-20）、第 6 版（…）」）；没有为 null */
async function releasesText(row: AbTestRow, tz: string, ui: Locale): Promise<string | null> {
  const { rebasesOf } = await import("./live.ts");
  const list = rebasesOf(row.rebases);
  if (!list.length) return null;
  const { dayIn } = await import("../landing-pages/block-metrics.ts");
  return list.map((r) => translate(ui, L.release, { version: r.to, day: dayIn(r.at, tz) })).join(translate(ui, msg("、")));
}

/** 一天的「测试日成绩」（每个版本一行） */
function dailyObjects(row: AbTestRow, name: string, siteName: string | null, day: string, rows: AbReportRow[], ui: Locale): { type: string; value: Record<string, unknown> }[] {
  return rows.map((r) => {
    const label = translate(ui, r.key === "b" ? L.variantB : L.variantControl);
    return {
      type: AB_DAILY_TYPE,
      value: { test_id: row.id, site: row.sid, site_name: siteName, label: `${name} · ${label} · ${day}`, test_name: name, variant: r.key, day, visitors: r.visitors, conversions: r.conversions, conversion_rate: r.visitors > 0 ? Math.round((r.conversions / r.visitors) * 10000) / 100 : null },
    };
  });
}

/** 以谁的身份读 Ptengine：发布的人 > 建测试的人（都要还在工作空间里） */
async function actorFor(row: AbTestRow, by: string | undefined): Promise<Context | null> {
  for (const u of [by, row.createdBy].filter((x): x is string => !!x)) {
    const m = await repo(Memberships).findOne({ where: { workspaceId: row.workspaceId, userId: u }, select: { userId: true, role: true } });
    if (m) return { workspaceId: row.workspaceId, userId: u, role: m.role as Context["role"] };
  }
  return null;
}

/** 同步一次（任务处理函数；测试里也直接调）。返回下一次的时间与新的 payload（null = 做完了，删掉任务） */
export async function runAbDaily(workspaceId: string, id: string, payload: string | null | undefined): Promise<{ nextRunAt: number | null; payload?: DailyPayload; wrote: { tests: number; days: string[] } }> {
  const { schedulerNow } = await import("../engine/scheduler.ts");
  const p = parse(payload);
  const ui: Locale = p.ui ?? "zh";
  const wrote = { tests: 0, days: [] as string[] };
  const row = await repo(AbTests).findOneBy({ id, workspaceId });
  if (!row?.engageId || row.publishedAt == null) return { nextRunAt: null, wrote };
  const ended = AB_TEST_ENDED.includes(row.status as AbTestStatus);
  const later = schedulerNow() + abDailyIntervalMs();
  const actor = await actorFor(row, p.by);
  if (!actor) {
    log.warn("[abtests] 日成绩没人能读 Ptengine（发布的人与建测试的人都不在工作空间了）", { id });
    return ended ? { nextRunAt: null, wrote } : { nextRunAt: later, payload: p, wrote };
  }
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const prof = await loadProfile(actor, row.profileAssetId, "view").catch(() => null);
  if (!prof) return ended ? { nextRunAt: null, wrote } : { nextRunAt: later, payload: p, wrote };
  const tz = prof.row.timeZone || "UTC";
  // 本体类型（没发布时试着升级）与判出胜者的提醒规则：每次同步前补一次（测试开始时那次可能被权限挡住、类型还在草稿里）
  await ensureAbOntology(actor, ui);
  const R = await import("./report.ts");
  const range = (await R.reportRange(row, tz))!;
  const { upsertNativeObjects } = await import("../landing-pages/ontology.ts");
  // ① 整段报告 → 判胜 → 「A/B 测试」与「测试版本」
  const raw = await R.rawReport(actor, row, range);
  const j = judgeAbTest({ rows: R.rowsOf(raw.report, raw.detail, raw.goalId), rule: settingsOfRow(row.settings, row.engageVersion).winRule, days: testDays(range.start, range.end) });
  // 第一次判出胜者：记下时间（之后数据波动也不清掉；提醒按它只发一次）。只在测试中记（条件写：多节点 / 重跑只记第一次）
  if (j.status === "winner" && row.status === "running" && row.wonAt == null) {
    const { now } = await import("../store");
    await repo(AbTests).createQueryBuilder().update().set({ wonAt: now() }).where(`id = :id AND "workspaceId" = :ws AND status = 'running' AND "wonAt" IS NULL`, { id: row.id, ws: workspaceId }).execute();
    row.wonAt = (await repo(AbTests).findOne({ where: { id: row.id, workspaceId }, select: { id: true, wonAt: true } }))?.wonAt ?? row.wonAt;
  }
  const written = await upsertNativeObjects(workspaceId, await testObjects(row, j, { goalName: raw.goalName, ui, tz }));
  if (written.has(AB_TEST_TYPE)) wrote.tests = 1;
  // ② 还没定稿的日子逐天写「测试日成绩」
  const today = (await import("../landing-pages/block-metrics.ts")).dayIn(Date.now(), tz);
  const settledUntil = addDays(today, -UNSETTLED_DAYS);
  let done: string | null = p.done && p.done >= range.start ? p.done : null;
  let day = done ? addDays(done, 1) : range.start;
  const names = new Map((await repo(Assets).find({ where: [{ id: row.id }, { id: row.profileAssetId }], select: { id: true, name: true, workspaceId: true } })).filter((a) => a.workspaceId === workspaceId).map((a) => [a.id, a.name]));
  let n = 0;
  let typeMissing = false;
  for (; day <= range.end && n < DAYS_PER_RUN; day = addDays(day, 1), n++) {
    const d = await R.rawReport(actor, row, { start: day, end: day }, { dayOnly: true });
    const w = await upsertNativeObjects(workspaceId, dailyObjects(row, names.get(row.id) ?? row.id, names.get(row.profileAssetId) ?? null, day, R.rowsOf(d.report, d.detail, d.goalId), ui));
    // 「测试日成绩」还没发布进本体（数据包升级在草稿里等人确认）：不往下取，下一次再看
    if (!w.has(AB_DAILY_TYPE)) {
      typeMissing = true;
      break;
    }
    wrote.days.push(day);
    // 定稿：最近两天之前的才定稿（连续推进；Ptengine 最近两天的数还会变）
    if (day <= settledUntil) done = day;
  }
  const next: DailyPayload = { ...p, done };
  const backlog = !typeMissing && day <= range.end;
  // 结束了：定稿到结束那天就做完；本体里没有日成绩类型时也先不等——类型发布时（onPublished）会把发布过的测试都再排一次，从头补齐
  if (ended && (typeMissing || (done !== null && done >= range.end))) return { nextRunAt: null, wrote };
  return { nextRunAt: backlog ? schedulerNow() + 5_000 : later, payload: next, wrote };
}

/** 登记定时任务种类 abtest_daily 与提醒通知上的「打开测试」（server/index.ts 启动时调用；只有 worker 节点认领任务） */
export async function registerAbTestDailyJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(ABTEST_DAILY_JOB, {
    timeoutMs: 5 * 60_000,
    rerunDelayMs: 2_000,
    async handler(ctx, job) {
      const r = await runAbDaily(ctx.workspaceId, job.key, job.payload);
      if (r.nextRunAt === null) return { nextRunAt: null };
      return { nextRunAt: r.nextRunAt, payload: r.payload, expectPayload: job.payload };
    },
  });
  const { onPublished } = await import("../ontology/publish.ts");
  onPublished(afterCorePublished as never);
  const { registerRuleItemLinker } = await import("../ontology/rules.ts");
  registerRuleItemLinker(AB_TEST_TYPE, async (workspaceId, oids) => {
    const { In } = await import("typeorm");
    const rows = await repo(OntoObjects).find({ where: { workspaceId, id: In(oids) }, select: { id: true, value: true } });
    const out = new Map<string, { kind: string; id: string; intent?: string }>();
    for (const r of rows) {
      let v: Record<string, unknown> = {};
      try {
        v = JSON.parse(r.value) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof v.test_id !== "string") continue;
      out.set(r.id, { kind: "ab_test", id: v.test_id, ...(v.winner === "b" ? { intent: "promote" } : v.winner === "control" ? { intent: "keep" } : {}) });
    }
    return out;
  });
}

/** 测试结束等状态变化后，马上把「A/B 测试」对象跟上（不等下一次同步；报告取不到时只写测试本身的属性） */
export async function writeTestObjectNow(workspaceId: string, id: string, ui: Locale = "zh"): Promise<void> {
  const row = await repo(AbTests).findOneBy({ id, workspaceId });
  if (!row) return;
  const { upsertNativeObjects } = await import("../landing-pages/ontology.ts");
  const { PtengineProfiles } = await import("../db/entities.ts");
  const tz = (await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId }, select: { id: true, timeZone: true } }))?.timeZone || "UTC";
  await upsertNativeObjects(workspaceId, (await testObjects(row, null, { goalName: null, ui, tz })).slice(0, 1));
}

/** 公共本体这次发布第一次带上 A/B 测试的类型：工作空间里发布过的测试都排一次同步（日成绩从发布那天补齐，结束了的也补；提醒规则跟着建） */
async function afterCorePublished(input: { ctx: Context; ontology: { layer: string }; published: { types?: { name: string }[] } | null; next: { types?: { name: string }[] } }): Promise<void> {
  if (input.ontology.layer !== "core") return;
  const had = (input.published?.types ?? []).some((t) => t.name === AB_DAILY_TYPE);
  const has = (input.next.types ?? []).some((t) => t.name === AB_DAILY_TYPE);
  if (had || !has) return;
  const { Not, IsNull } = await import("typeorm");
  const rows = await repo(AbTests).find({ where: { workspaceId: input.ctx.workspaceId, engageId: Not(IsNull()), publishedAt: Not(IsNull()) }, select: { id: true } });
  for (const r of rows) await scheduleAbDaily(input.ctx.workspaceId, r.id, { soon: true });
}
