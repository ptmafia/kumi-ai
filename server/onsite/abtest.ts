/**
 * 站内触达的可选 A/B：报告、判胜、判出胜者只提醒一次、结论里的 A/B（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 32；设计 §9.12；契约 shared/onsite/ab.ts）。
 * 全部复用第 3 期：
 *   - 报告只读 A/B 层：4.0 A/B 分析 getMultiVersionDetailReport（适配器 onsiteEngage.abReport，与落地页 A/B 同一个读法 v4AbReport），不读施策报告；
 *     目标 = 发布时绑在记录上的 Ptengine 转化目标（publishedSpec.key.goals[0]）；日期 = 这一轮 A/B 开始那天（abStartedAt）到今天（停止了到停止那天），档案时区、含两端。
 *   - 判胜：shared/abtests/winrule.ts judgeAbTest（CP-12 严格口径：每版曝光 ≥ 100、每版达成 ≥ max(30, 设定)、天数、胜率门槛），判胜条件就是规则里的 winRule（4.0 写进记录，两边同一口径）。
 *   - 两个版本：holdout 对照组 = Ptengine 对照组（`${记录 id}_control_group`，「不显示」）、版本 B = 原来的版本（「显示」）；creative 对照组 = 原版、版本 B = 版本 B（publishedSpec.versionIds）。
 *   - 判出胜者只提醒一次：条件写 abWonAt（只在这一轮、只记第一次，与 ab_tests.wonAt 同一做法）→ 本体「站内触达」的「A/B 判出胜者时间」→ 模板规则 onsite_ab_winner（crossing）。
 *   - 缓存：同一条、同一段日期 10 分钟（live-cache 作用域 onsite-ab:<id>，跨节点失效）；「刷新」每条每分钟一次（跨节点计数）。
 * 权限：对这条 view；数要对档案也有 view。取数出错不抛：state unavailable / reconnect 带原因。
 */
import { repo } from "../db/data-source.ts";
import { Assets, OnsiteMessages, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, now, type Context } from "../store";
import { log } from "../log";
import { rateLimit } from "../cluster/ratelimit.ts";
import { cacheGet, cacheKeyOf, cachePut, invalidateLiveScope, liveGeneration, liveScopeGeneration, singleFlight } from "../ontology/live-cache.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { abOf, type OnsiteAbOn } from "../../shared/onsite/rules.ts";
import { judgeAbTest, testDays, type AbJudgement, type AbReportRow } from "../../shared/abtests/winrule.ts";
import { AB_DEFAULT_TRAFFIC, AB_DEFAULT_WIN_RULE } from "../../shared/abtests/schema.ts";
import type { OnsiteAbKeep, OnsiteAbLearning, OnsiteAbReport } from "../../shared/onsite/ab.ts";
import type { EngageReport } from "../integrations/ptengine/engage/index.ts";
import type { LoadedProfile } from "../integrations/ptengine/profiles.ts";
import { parsePublished, type PublishedSpec } from "./publish.ts";
import { boundGoals } from "./report.ts";

export const ONSITE_AB_CACHE_MS = 10 * 60_000;
const REFRESH_WINDOW_MS = 60_000;
const scopeOf = (id: string) => `onsite-ab:${id}`;

const T = {
  noProfile: msg("数据要看档案「{name}」的，这个档案没有共享给你：请档案的所有者共享查看权限"),
  unavailable: msg("这次没能从 Ptengine 取到 A/B 测试的数据，稍后重试"),
  reconnect: msg("档案「{name}」需要重新连接，重新连接后才能看 A/B 测试的数据"),
  refreshThrottled: msg("刚刚刷新过，{n} 秒后再试"),
};

const targetOf = (r: OnsiteMessageRow) => ({ id: r.id, engageId: r.engageId, sid: r.sid, profileAssetId: r.profileAssetId, engageVersion: r.engageVersion });

/** 这条现在生效的 A/B（Ptengine 里在跑的那一份：上一次发布 / 更新写进去的规则）；没开为 null */
export const liveAbOf = (row: Pick<OnsiteMessageRow, "publishedSpec">): { ab: OnsiteAbOn; ps: PublishedSpec } | null => {
  const ps = parsePublished(row.publishedSpec);
  const ab = abOf(ps?.rules);
  return ps && ab ? { ab, ps } : null;
};

/** 这一轮 A/B 的日期范围：开始那天到今天（停止了到停止那天），档案时区、含两端 */
export async function abRange(row: Pick<OnsiteMessageRow, "abStartedAt" | "stoppedAt" | "status">, tz: string, at = now()): Promise<{ start: string; end: string } | null> {
  if (row.abStartedAt == null) return null;
  const { dayIn } = await import("../landing-pages/block-metrics.ts");
  const start = dayIn(Number(row.abStartedAt), tz);
  const endMs = row.status === "stopped" && row.stoppedAt != null && Number(row.stoppedAt) >= Number(row.abStartedAt) ? Number(row.stoppedAt) : at;
  const end = dayIn(endMs, tz);
  return { start, end: end < start ? start : end };
}

/** Ptengine 的报告 → 判胜的输入（对照组 / 版本 B，按 Kumi 记着的版本 id 认） */
export function abRowsOf(r: EngageReport, live: { ab: OnsiteAbOn; ps: PublishedSpec }, goalId: string): AbReportRow[] {
  const v = live.ps.versionIds;
  const ids: Record<OnsiteAbKeep, string | null> = live.ab.kind === "holdout" ? { control: `${v.engageId}_control_group`, b: v.a } : { control: v.a, b: v.b };
  const out: AbReportRow[] = [];
  for (const key of ["control", "b"] as const) {
    const id = ids[key];
    if (!id) continue;
    const x = r.versions.find((y) => y.id === id);
    const g = x?.goals.find((y) => y.goalId === goalId) ?? x?.goals[0];
    out.push({ key, versionId: id, visitors: x?.views ?? 0, conversions: g?.conversions ?? 0, winRate: g?.probability ?? null });
  }
  return out;
}

type Raw = { report: EngageReport; goalName: string | null; at: number };

/** 一段日期的 A/B 报告（缓存、同查询合并） */
async function rawAb(ctx: Context, row: OnsiteMessageRow, range: { start: string; end: string }, goalId: string, o: { goalName?: boolean } = {}): Promise<Raw> {
  const ws = ctx.workspaceId;
  const scope = scopeOf(row.id);
  const key = `onsiteab:${cacheKeyOf({ ws, id: row.id, engageId: row.engageId, range, goalId, name: !!o.goalName })}`;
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
      const report = await onsiteEngage.abReport(ctx, targetOf(row), { goalId, start: range.start, end: range.end });
      let goalName: string | null = null;
      if (o.goalName) {
        const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
        const { catalogGoals } = await import("../abtests/goals.ts");
        goalName = await catalogGoals(ctx, await loadProfile(ctx, row.profileAssetId, "view"), "v4")
          .then((list) => list.find((g) => g.id === goalId)?.name ?? null)
          .catch(() => null);
      }
      const value: Raw = { report, goalName, at: now() };
      cachePut(ws, key, value, { at: value.at, ttlMs: ONSITE_AB_CACHE_MS, gen, rows: report.versions.length, scope, scopeGen });
      return value;
    },
    undefined,
    { scope },
  );
}

/** 判胜一次（日成绩同步、结论、确认卡都用它；取数出错照常抛）。没开 A/B / 还没开始 / 没绑目标时 null */
export async function abJudge(ctx: Context, row: OnsiteMessageRow, tz: string, o: { goalName?: boolean } = {}): Promise<{ judgement: AbJudgement; range: { start: string; end: string }; goal: { id: string; name: string | null }; live: { ab: OnsiteAbOn; ps: PublishedSpec }; at: number } | null> {
  const live = liveAbOf(row);
  const goalId = boundGoals(row)[0];
  const range = await abRange(row, tz);
  if (!live || !goalId || !range || !row.engageId) return null;
  const raw = await rawAb(ctx, row, range, goalId, o);
  const judgement = judgeAbTest({ rows: abRowsOf(raw.report, live, goalId), rule: live.ab.winRule, days: testDays(range.start, range.end) });
  return { judgement, range, goal: { id: goalId, name: raw.goalName }, live, at: raw.at };
}

/**
 * 第一次判出胜者：条件写 abWonAt（只在投放中 / 更新中、这一轮开始之后、还没记过时写；多节点 / 重跑只记一次）。返回现在行上的 abWonAt。
 * 判胜进度在判出 / 没判出之间来回也不清（与 A/B 测试 wonAt 同一做法：只提醒一次）。
 */
export async function markAbWon(row: OnsiteMessageRow, j: AbJudgement, at = now()): Promise<number | null> {
  if (j.status !== "winner" || row.abStartedAt == null || (row.status !== "live" && row.status !== "updating")) return row.abWonAt;
  if (row.abWonAt != null) return row.abWonAt;
  await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ abWonAt: at })
    .where(`id = :id AND "workspaceId" = :ws AND status IN ('live', 'updating') AND "abStartedAt" = :start AND "abWonAt" IS NULL`, { id: row.id, ws: row.workspaceId, start: row.abStartedAt })
    .execute();
  return (await repo(OnsiteMessages).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, abWonAt: true } }))?.abWonAt ?? null;
}

/**
 * 结论里的 A/B（那一刻冻结）：样本不够（有版本曝光不到 100 人、达成不到门槛——judgeAbTest insufficient）时 null，不记 A/B 的结论（样本太少容易带偏以后的企划）。
 * kept = 结束测试时留下的那一版（停止时为 null）。
 */
export function abLearningOf(j: AbJudgement, live: { ab: OnsiteAbOn }, goal: string | null, kept: OnsiteAbKeep | null): OnsiteAbLearning | null {
  if (j.status === "insufficient") return null;
  const v = (k: OnsiteAbKeep) => j.versions.find((x) => x.key === k);
  const w = j.winner ? v(j.winner) : null;
  return {
    kind: live.ab.kind,
    winner: j.winner,
    winRate: w?.winRate ?? null,
    uplift: v("b")?.uplift ?? null,
    goal,
    visitors: { control: v("control")?.visitors ?? 0, b: v("b")?.visitors ?? 0 },
    rates: { control: v("control")?.rate ?? null, b: v("b")?.rate ?? null },
    kept,
    days: j.days,
  };
}

/** 「站内触达 A/B 判出胜者」提醒规则（公共本体里那一条模板规则）：有就给 id */
async function reminderOf(workspaceId: string): Promise<OnsiteAbReport["reminder"]> {
  const { OntoRules } = await import("../db/entities.ts");
  const { RULE_TEMPLATES } = await import("../ontology/rules.ts");
  const want = JSON.stringify(RULE_TEMPLATES.onsite_ab_winner.when);
  const hit = (await repo(OntoRules).find({ where: { workspaceId }, select: { id: true, ontologyId: true, when: true } })).find((r) => r.when === want);
  return hit ? { ruleId: hit.id, ontologyId: hit.ontologyId } : null;
}

const canEditOf = (ctx: Context, permission: string) => !ctx.apiKeyId && ctx.role !== "viewer" && ctx.role !== "member" && (permission === "edit" || permission === "manage");

/** A/B 报告（GET /onsite-messages/:id/ab-report）：数据页签顶上的进行中面板（复用第 3 期 AbResultPanel） */
export async function onsiteAbReport(ctx: Context, id: string, ui: Locale, o: { refresh?: boolean } = {}): Promise<OnsiteAbReport> {
  const { loadOnsite } = await import("./service.ts");
  const { asset, row } = await loadOnsite(ctx, id, "view");
  const live = liveAbOf(row);
  const base: OnsiteAbReport = {
    id: row.id,
    kind: live?.ab.kind ?? null,
    state: "not_started",
    problem: null,
    range: null,
    goal: null,
    rule: live?.ab.winRule ?? { ...AB_DEFAULT_WIN_RULE },
    traffic: live?.ab.traffic ?? { ...AB_DEFAULT_TRAFFIC },
    judgement: null,
    wonAt: row.abWonAt ?? null,
    reminder: live ? await reminderOf(ctx.workspaceId) : null,
    openInPtengine: null,
    canEnd: !!live && canEditOf(ctx, String(asset.permission)) && (row.status === "live" || row.status === "scheduled") && !row.stage,
    fetchedAt: now(),
  };
  if (!live || row.abStartedAt == null || !row.engageId) return base;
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
  const range = (await abRange(row, tz))!;
  const { ptengineReportUrl } = await import("../abtests/report.ts");
  const out: OnsiteAbReport = { ...base, range: { ...range, timeZone: tz }, openInPtengine: await ptengineReportUrl({ engageVersion: row.engageVersion ?? "v4", engageId: row.engageId, sid: row.sid }, p.row) };
  if (o.refresh) {
    const rl = await rateLimit(`onsite-ab-refresh:${row.id}`, 1, REFRESH_WINDOW_MS);
    if (!rl.ok) throw new ApiError(429, T.refreshThrottled, { params: { n: rl.retryAfter }, code: "onsite_ab_report_throttled", retryAfter: rl.retryAfter });
    await invalidateLiveScope(ctx.workspaceId, scopeOf(row.id));
  }
  try {
    const r = await abJudge(ctx, row, tz, { goalName: true });
    if (!r) return out;
    return { ...out, state: "ready", goal: r.goal, judgement: r.judgement, fetchedAt: r.at };
  } catch (e) {
    const code = e instanceof ApiError ? (e.code ?? `http_${e.status}`) : "error";
    log.warn("[onsite] A/B 报告没取到", { id: row.id, code });
    if (code === "ptengine_reconnect") return { ...out, state: "reconnect", problem: { code, message: translate(ui, T.reconnect, { name: p.asset.name }) } };
    return { ...out, state: "unavailable", problem: { code, message: e instanceof ApiError && e.status < 500 && e.code?.startsWith("onsite_engage") ? translate(ui, e.source, e.params) : translate(ui, T.unavailable) } };
  }
}

/** 报告缓存失效（结束 A/B、停止之后：所有节点） */
export const invalidateAbReport = (workspaceId: string, id: string) => invalidateLiveScope(workspaceId, scopeOf(id));
