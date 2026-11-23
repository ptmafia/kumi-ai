/**
 * A/B 测试的报告与判胜（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 23；设计 §4.3；检查点 CP-12、CP-16）。契约见 shared/abtests/report.ts。
 *
 * - 只读 A/B 层：适配器 engage.abReport（5.0 data-query experience_abtest_report、4.0 getMultiVersionDetailReport），**不读** experience_report（那是站内触达的整体报告）。
 *   目标 = Ptengine 里这条记录绑着的目标（详情 goals[0]，发布编排「绑定目标」那一步绑的，与 Kumi 设置里的目标同一个）；日期 = 发布那天到今天（结束了到结束那天），档案时区、含两端。
 * - 判胜按 CP-12 的严格口径（shared/abtests/winrule.ts judgeAbTest）：曝光、达成用 Ptengine 的原始 UU，达成率与提升 Kumi 自己算，胜率取 Ptengine 算的。
 * - 区块成绩按版本切（server/landing-pages/block-metrics.ts variantBlockMetrics）只是解释层：取不到不影响报告。
 * - 在 Ptengine 打开报告（CP-16）：4.0 记录都给（老界面 /app/<sid>/experience/<id>/abTest）；5.0 记录在老界面看不到，只对开了新版分析的档案给
 *   （新界面 /ai/<sid>/experience/<id>，档案行上 CP-5 的只读探测结果 v5Status = enabled）。
 * - 缓存：同一个测试、同一段日期 10 分钟（server/ontology/live-cache.ts，作用域 ab:<测试 id>，跨节点失效）；「刷新」每个测试每分钟一次（跨节点计数）。
 * 权限：对页面 view（测试的可见范围跟随页面）；对档案还要 view 才有数（看不到档案时说明原因，不给数）。
 */
import { repo } from "../db/data-source.ts";
import { AbTests, Assets, LandingPages, type AbTestRow } from "../db/entities.ts";
import { ApiError, fail, now, type Context } from "../store";
import { log } from "../log";
import { rateLimit } from "../cluster/ratelimit.ts";
import { cacheGet, cacheKeyOf, cachePut, invalidateLiveScope, liveGeneration, liveScopeGeneration, singleFlight } from "../ontology/live-cache.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { settingsOfRow, type AbTestStatus } from "../../shared/abtests/schema.ts";
import { judgeAbTest, testDays, type AbReportRow } from "../../shared/abtests/winrule.ts";
import type { AbBlockExplain, AbConclusion, AbTestReport } from "../../shared/abtests/report.ts";
import type { EngageDetail, EngageReport } from "../integrations/ptengine/engage/index.ts";
import type { LoadedProfile } from "../integrations/ptengine/profiles.ts";

/** 报告缓存多久（Ptengine 的 A/B 数据本来就有延迟） */
export const AB_REPORT_CACHE_MS = 10 * 60_000;
const REFRESH_WINDOW_MS = 60_000;
const scopeOf = (id: string) => `ab:${id}`;
/** 报告有数的状态：发布之后（推全中、结束了也照样能看） */
const REPORTED: readonly AbTestStatus[] = ["running", "promoting", "promoted", "kept", "stopped"];

const T = {
  noProfile: msg("报告要看档案「{name}」的数据，这个档案没有共享给你：请档案的所有者共享查看权限"),
  unavailable: msg("这次没能从 Ptengine 取到报告，稍后重试"),
  reconnect: msg("档案「{name}」需要重新连接，重新连接后才能看报告"),
  refreshThrottled: msg("刚刚刷新过，{n} 秒后再试"),
  previewUnavailable: msg("测试在投放时才能在网站上看版本 B"),
};

/** 某一刻在这个时区是哪天（YYYY-MM-DD） */
async function dayOf(ms: number, tz: string): Promise<string> {
  const { dayIn } = await import("../landing-pages/block-metrics.ts");
  return dayIn(ms, tz);
}

/** 报告的日期范围：发布那天到今天（结束了到结束那天），档案时区 */
export async function reportRange(row: Pick<AbTestRow, "publishedAt" | "endedAt">, tz: string, at = now()): Promise<{ start: string; end: string } | null> {
  if (row.publishedAt == null) return null;
  const start = await dayOf(Number(row.publishedAt), tz);
  const end = await dayOf(row.endedAt != null ? Number(row.endedAt) : at, tz);
  return { start, end: end < start ? start : end };
}

/**
 * 在网站上看版本 B（设计 §4.8-1）：测试中时请 Ptengine 签一个预览 key（5.0 preview_inline_version / 4.0 previewKey，适配器 engage.preview），
 * 拼成页面线上地址 + 预览参数——打开的人在真实页面上看到版本 B（并集成品 + SDK 叠改动，与分到版本 B 的访客同一份），访客分流不受影响。
 * 只有能改这个测试的人（编辑者、页面 edit、档案 edit）能要；不在测试中 409 abtest_preview_unavailable。
 */
export async function abTestPreviewLink(ctx: Context, id: string): Promise<{ url: string }> {
  const { loadAbTest } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "edit");
  const page = row.status === "running" && row.engageId ? await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedUrl: true } }) : null;
  if (!page?.publishedUrl) fail(409, T.previewUnavailable, undefined, { code: "abtest_preview_unavailable" });
  const { engage } = await import("../integrations/ptengine/engage/index.ts");
  return { url: (await engage.preview(ctx, row, { baseUrl: page!.publishedUrl! })).url };
}

/** 在 Ptengine 打开报告的地址（CP-16）；不给时 null */
export async function ptengineReportUrl(row: Pick<AbTestRow, "engageVersion" | "engageId" | "sid">, p: Pick<LoadedProfile["row"], "v5Status">): Promise<string | null> {
  if (!row.engageId) return null;
  if (row.engageVersion === "v5" && p.v5Status !== "enabled") return null;
  const { ptengineAppUrl } = await import("../integrations/ptengine/profiles.ts");
  // ptengineAppUrl = <界面主机>/<sid>：老界面挂在 /app/、新界面挂在 /ai/（ptengine-frontend apps/base .env VITE_BASE_URL、frontend-base apps/x .env VITE_BASE_URL）
  const origin = ptengineAppUrl(row.sid).replace(/\/[^/]+$/, "");
  const id = encodeURIComponent(row.engageId);
  return row.engageVersion === "v4" ? `${origin}/app/${row.sid}/experience/${id}/abTest` : `${origin}/ai/${row.sid}/experience/${id}`;
}

/** Ptengine 的报告 → 判胜的输入（对照组 / 版本 B；Ptengine 回来的版本对不上 Kumi 建的形状时只取认得出的两个） */
export function rowsOf(r: EngageReport, d: Pick<EngageDetail, "versions">, goalId: string): AbReportRow[] {
  const control = d.versions.find((v) => v.control);
  const b = d.versions.find((v) => !v.control);
  const out: AbReportRow[] = [];
  for (const [key, ver] of [
    ["control", control],
    ["b", b],
  ] as const) {
    if (!ver) continue;
    const v = r.versions.find((x) => x.id === ver.id);
    const g = v?.goals.find((x) => x.goalId === goalId) ?? v?.goals[0];
    out.push({ key, versionId: ver.id, visitors: v?.views ?? 0, conversions: g?.conversions ?? 0, winRate: g?.probability ?? null });
  }
  return out;
}

type Raw = { detail: EngageDetail; report: EngageReport; goalId: string; goalName: string | null; at: number };

/** 取一段日期的原始报告（缓存、同查询合并）；dayOnly：只要一天（日成绩），不查目标名 */
export async function rawReport(ctx: Context, row: AbTestRow, range: { start: string; end: string }, o: { dayOnly?: boolean } = {}): Promise<Raw> {
  const ws = ctx.workspaceId;
  const scope = scopeOf(row.id);
  const key = `abrep:${cacheKeyOf({ ws, id: row.id, engageId: row.engageId, range, day: !!o.dayOnly })}`;
  const hit = cacheGet<Raw>(key);
  if (hit) return hit.value;
  const gen = liveGeneration(ws);
  const scopeGen = liveScopeGeneration(ws, scope);
  return singleFlight(
    ws,
    key,
    undefined,
    async () => {
      const { engage } = await import("../integrations/ptengine/engage/index.ts");
      const detail = await engage.detail(ctx, row);
      const goalId = detail.goals[0] ?? "";
      const report = await engage.abReport(ctx, row, { ...(goalId ? { goalId } : {}), start: range.start, end: range.end });
      let goalName: string | null = null;
      if (!o.dayOnly && goalId) {
        const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
        const { catalogGoals } = await import("./goals.ts");
        goalName = await catalogGoals(ctx, await loadProfile(ctx, row.profileAssetId, "view"), row.engageVersion as "v5" | "v4")
          .then((list) => list.find((g) => g.id === goalId)?.name ?? null)
          .catch(() => null);
      }
      const value: Raw = { detail, report, goalId, goalName, at: now() };
      cachePut(ws, key, value, { at: value.at, ttlMs: AB_REPORT_CACHE_MS, gen, rows: report.versions.length, scope, scopeGen });
      return value;
    },
    undefined,
    { scope },
  );
}

export const conclusionOf = (raw: string | null | undefined): AbConclusion | null => {
  try {
    const c = JSON.parse(raw ?? "null") as AbConclusion | null;
    return c && typeof c.kind === "string" ? c : null;
  } catch {
    return null;
  }
};

/**
 * 报告（GET /ab-tests/:id/report）。取数出错不抛：state unavailable / reconnect 带原因（面板就地写「重试」），只有权限问题照常抛（看不到页面 404）。
 */
export async function abTestReport(ctx: Context, id: string, ui: Locale, o: { refresh?: boolean } = {}): Promise<AbTestReport> {
  const { loadAbTest } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "view");
  const settings = settingsOfRow(row.settings, row.engageVersion);
  const base: AbTestReport = {
    testId: row.id,
    state: "not_started",
    problem: null,
    range: null,
    goal: null,
    rule: settings.winRule,
    traffic: settings.traffic,
    judgement: null,
    blocks: null,
    openInPtengine: null,
    conclusion: conclusionOf(row.conclusion),
    reminder: await reminderOf(ctx.workspaceId),
    rebases: await rebasesView(row, "UTC"),
    ontology: null,
    fetchedAt: now(),
  };
  if (!REPORTED.includes(row.status as AbTestStatus) || !row.engageId || row.publishedAt == null) return base;
  {
    const { abOntologyNote } = await import("./ontology.ts");
    base.ontology = await abOntologyNote(ctx).catch(() => null);
  }
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  let p: LoadedProfile;
  try {
    p = await loadProfile(ctx, row.profileAssetId, "view");
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 403)) throw e;
    const prof = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
    return { ...base, state: "unavailable", problem: { code: "abtest_profile_no_access", message: translate(ui, T.noProfile, { name: prof?.name ?? row.sid }) } };
  }
  const tz = p.row.timeZone || "UTC";
  const range = (await reportRange(row, tz))!;
  const out: AbTestReport = { ...base, range: { ...range, timeZone: tz }, rebases: await rebasesView(row, tz), openInPtengine: await ptengineReportUrl(row, p.row) };
  if (o.refresh) {
    const rl = await rateLimit(`ab-report-refresh:${row.id}`, 1, REFRESH_WINDOW_MS);
    if (!rl.ok) throw new ApiError(429, T.refreshThrottled, { params: { n: rl.retryAfter }, code: "abtest_report_throttled", retryAfter: rl.retryAfter });
    await invalidateLiveScope(ctx.workspaceId, scopeOf(row.id));
  }
  let raw: Raw;
  try {
    raw = await rawReport(ctx, row, range);
  } catch (e) {
    const code = e instanceof ApiError ? (e.code ?? `http_${e.status}`) : "error";
    log.warn("[abtests] 报告没取到", { id: row.id, code });
    if (code === "ptengine_reconnect") return { ...out, state: "reconnect", problem: { code, message: translate(ui, T.reconnect, { name: p.asset.name }) } };
    return { ...out, state: "unavailable", problem: { code, message: e instanceof ApiError && e.status < 500 && e.code?.startsWith("abtest_engage") ? translate(ui, e.source, e.params) : translate(ui, T.unavailable) } };
  }
  const judgement = judgeAbTest({ rows: rowsOf(raw.report, raw.detail, raw.goalId), rule: settings.winRule, days: testDays(range.start, range.end) });
  let blocks: AbBlockExplain | null = null;
  try {
    const { variantBlockMetrics } = await import("../landing-pages/block-metrics.ts");
    blocks = await variantBlockMetrics(ctx, row, raw.detail, range);
  } catch (e) {
    log.warn("[abtests] 区块成绩按版本切没取到", { id: row.id, err: e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e) });
    blocks = { state: "unavailable", device: null, rows: [], headline: null };
  }
  return { ...out, state: "ready", goal: raw.goalId ? { id: raw.goalId, name: raw.goalName } : null, judgement, blocks, fetchedAt: raw.at };
}

/** 测试期间原版发布过的新版本（第几版、哪天） */
async function rebasesView(row: AbTestRow, tz: string): Promise<AbTestReport["rebases"]> {
  const { rebasesOf } = await import("./live.ts");
  const list = rebasesOf(row.rebases);
  if (!list.length) return [];
  const { dayIn } = await import("../landing-pages/block-metrics.ts");
  return list.map((r) => ({ version: r.to, day: dayIn(r.at, tz) }));
}

/** 公共本体里的「A/B 测试判出胜者」规则（模板）：有就给 id */
async function reminderOf(workspaceId: string): Promise<AbTestReport["reminder"]> {
  const { OntoRules } = await import("../db/entities.ts");
  const { RULE_TEMPLATES } = await import("../ontology/rules.ts");
  const want = JSON.stringify(RULE_TEMPLATES.ab_test_winner.when);
  const hit = (await repo(OntoRules).find({ where: { workspaceId }, select: { id: true, ontologyId: true, when: true } })).find((r) => r.when === want);
  return hit ? { ruleId: hit.id, ontologyId: hit.ontologyId } : null;
}

/** 测试的行（后台任务用；不查权限） */
export async function abTestRow(workspaceId: string, id: string): Promise<AbTestRow | null> {
  return repo(AbTests).findOneBy({ id, workspaceId });
}
