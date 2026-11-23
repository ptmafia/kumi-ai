/**
 * 测试中的 A/B 测试：改流量、停止（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 23；设计 §4.3、§4.4「停止」、§4.6 确认卡分级）。契约见 shared/abtests/report.ts。
 *
 * - 都对真实访客生效，一律人确认：界面的确认对话框与 Agent 的 abtest_traffic / abtest_stop（tc.forced：Solo、免确认名单都不放行）是同一份卡（trafficPlan / stopPlan），
 *   卡上内容的指纹在确认时带回，变了就不按旧卡做（409 abtest_plan_changed）。
 * - 编排复用发布的后台任务 lp_abtest_publish（键 = 测试 id：同一个测试的发布、改流量、停止串行），action traffic / stop，现在做到哪一步记在 ab_tests.stage（先记再做、每步幂等）：
 *     traffic_save     engage.updateRates（Ptengine 只保存新比例）；
 *     traffic_publish  engage.publish（测试中的记录要再发布一次新比例才生效）→ 设置里的流量改成新比例、阶段清空；
 *     stop_pause       engage.pause（pauseEngageV4，回读状态是停止）→ 测试转「已停止」（让出这一页、页面解冻），可选记结论「未判出胜者」；
 *     stop_redeploy    redeployLive（测试已结束，并集自动撤掉、追踪代码回到平常的位置：页面恢复单版编译，与没有测试时逐字节一致）。
 *   任一步失败停在那一步、原因记在行上，等人「重试」（POST /ab-tests/:id/running/retry）。改流量停在「保存新比例」时还没对 Ptengine 生效，可以撤销（cancel）；
 *   停止随时可以发起（改流量失败卡着时也可以：停下总是安全的）。
 * 权限：编辑者以上、对页面 edit、对档案 edit、登录使用（与发布同一口径）。开关 PTENGINE_ABTEST_WRITE 关着时卡上写明做不了。
 */
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { AbTests, Assets, LandingPages, type AbTestRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { settingsOfRow } from "../../shared/abtests/schema.ts";
import { AB_STOP_STAGES, AB_TRAFFIC_STAGES, type AbConclusion, type AbRunningProgress, type AbStopPlan, type AbStopStage, type AbTrafficPlan, type AbTrafficStage } from "../../shared/abtests/report.ts";

type RunningStage = AbTrafficStage | AbStopStage;
const isTrafficStage = (s: unknown): s is AbTrafficStage => (AB_TRAFFIC_STAGES as readonly unknown[]).includes(s);
const isStopStage = (s: unknown): s is AbStopStage => (AB_STOP_STAGES as readonly unknown[]).includes(s);

const T = {
  apiKey: msg("改 A/B 测试要登录 Kumi 使用（不接受 API Key）"),
  writeOff: msg("Kumi 发布 A/B 测试到 Ptengine 还没有打开"),
  notRunning: msg("这个 A/B 测试现在不在测试中"),
  busy: msg("这个 A/B 测试正在改流量或停止，等这一次做完"),
  sameTraffic: msg("流量和现在一样，不用改"),
  traffic: msg("两个版本的流量都要在 1%–99% 之间，合计 100%"),
  profileNoEdit: msg("你对 Ptengine 档案「{name}」没有编辑权限：请档案的所有者共享编辑权限，或请有权限的人来做"),
  reconnect: msg("档案「{name}」需要重新连接，暂时改不了这个 A/B 测试"),
  planChanged: msg("确认卡上的内容变了（测试刚被改过或已经停了）：请重新看一遍再确认"),
  blocked: msg("现在做不了：{items}"),
  notFailed: msg("这个 A/B 测试现在没有停在某一步的操作，不用重试"),
  cannotCancel: msg("只有停在「保存新比例」这一步时才能撤销改流量"),
  actorGone: msg("发起的人已经不在工作空间里了：请有编辑权限的人重新操作"),
  hasWinner: msg("这个测试已经判出胜者，不能记「未判出胜者」：停止时不记结论，或用推全 / 保留原版来收尾"),
  pausedNot: msg("Ptengine 里这个 A/B 测试还没有停下（状态 {status}），稍后重试"),
  failedUnknown: msg("这一步没有完成，稍后重试"),
  deployFailed: msg("页面这次没能重新部署（发布服务暂时没有完成），稍后重试"),
};

async function requireEditor(ctx: Context): Promise<void> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
}

type StoredError = { stage: string | null; code: string; source: string; params?: Params; at: number };
const storedError = (stage: string, e: unknown): StoredError => {
  if (e instanceof ApiError) return { stage, code: e.code ?? `http_${e.status}`, source: e.source, ...(e.params ? { params: e.params } : {}), at: now() };
  return { stage, code: "error", source: stage === "stop_redeploy" ? T.deployFailed : T.failedUnknown, at: now() };
};

/** 测试视图里改流量 / 停止的进度（stage 是这两种操作的某一步时；别的时候 null） */
export function runningOf(row: Pick<AbTestRow, "status" | "stage" | "error">, ui: Locale, targetB: number | null = null): AbRunningProgress | null {
  const stage = row.stage;
  if (!isTrafficStage(stage) && !isStopStage(stage)) return null;
  const order: readonly RunningStage[] = isTrafficStage(stage) ? AB_TRAFFIC_STAGES : AB_STOP_STAGES;
  let failed: AbRunningProgress["failed"] = null;
  if (row.error) {
    try {
      const e = JSON.parse(row.error) as Partial<StoredError>;
      if (typeof e.code === "string") failed = { stage, code: e.code, message: typeof e.source === "string" ? translate(ui, e.source, e.params) : translate(ui, T.failedUnknown) };
    } catch {
      failed = { stage, code: "error", message: translate(ui, T.failedUnknown) };
    }
  }
  return { action: isTrafficStage(stage) ? "traffic" : "stop", stage, done: order.slice(0, order.indexOf(stage)), failed, running: !failed, targetB };
}

/** 卡上共用的阻止项：开关、API Key、档案编辑权限、档案连接（推全 / 保留原版的卡也用，server/abtests/promote.ts） */
export async function commonBlocks(ctx: Context, row: AbTestRow, ui: Locale): Promise<{ blocking: { code: string; text: string }[]; profileName: string; url: string | null }> {
  const blocking: { code: string; text: string }[] = [];
  const block = (code: string, source: string, params?: Params) => blocking.push({ code, text: translate(ui, source, params) });
  const prof = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
  const profileName = prof?.name ?? row.sid;
  const { abtestWriteEnabled } = await import("../integrations/ptengine/proxy.ts");
  if (!abtestWriteEnabled()) block("ptengine_abtest_write_off", T.writeOff);
  if (ctx.apiKeyId) block("abtest_login_required", T.apiKey);
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const p = await loadProfile(ctx, row.profileAssetId, "edit").catch((e) => {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null;
    throw e;
  });
  if (!p) block("abtest_profile_no_edit", T.profileNoEdit, { name: profileName });
  else if (p.row.status === "reconnect") block("abtest_profile_reconnect", T.reconnect, { name: profileName });
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedUrl: true } });
  return { blocking, profileName, url: page?.publishedUrl ?? null };
}

const fingerprintOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

async function loadRunning(ctx: Context, id: string): Promise<{ row: AbTestRow; name: string }> {
  await requireEditor(ctx);
  const { loadAbTest } = await import("./service.ts");
  const { asset, row } = await loadAbTest(ctx, id, "edit");
  return { row, name: asset.name };
}

// ── 改流量 ─────────────────────────────────────────

/** 改流量的确认卡（b = 版本 B 的新百分比，原版 = 100 − b） */
export async function trafficPlan(ctx: Context, id: string, b: number, ui: Locale): Promise<AbTrafficPlan> {
  const { row, name } = await loadRunning(ctx, id);
  if (!Number.isInteger(b) || b < 1 || b > 99) fail(400, T.traffic, undefined, { code: "abtest_traffic_sum" });
  const settings = settingsOfRow(row.settings, row.engageVersion);
  const c = await commonBlocks(ctx, row, ui);
  if (row.status !== "running") c.blocking.unshift({ code: "abtest_not_running", text: translate(ui, T.notRunning) });
  else if (row.stage && !(isTrafficStage(row.stage) && row.error)) c.blocking.unshift({ code: "abtest_running_busy", text: translate(ui, T.busy) });
  if (b === settings.traffic.b && !isTrafficStage(row.stage)) c.blocking.push({ code: "abtest_traffic_same", text: translate(ui, T.sameTraffic) });
  const to = { control: 100 - b, b };
  return {
    testId: row.id,
    name,
    profile: { id: row.profileAssetId, name: c.profileName },
    url: c.url,
    from: { ...settings.traffic },
    to,
    blocking: c.blocking,
    fingerprint: fingerprintOf(["traffic", row.id, row.status, row.engageId, settings.traffic, to, row.stage]),
  };
}

/** 人确认后开始改流量（或改流量停在某一步失败时，按同一个新比例接着做） */
export async function startTraffic(ctx: Context, id: string, b: number, fingerprint: string, ui: Locale): Promise<void> {
  const plan = await trafficPlan(ctx, id, b, ui);
  if (plan.blocking.length) fail(409, T.blocked, { items: plan.blocking.map((x) => x.text).join("；") }, { code: "abtest_running_blocked", details: { blocking: plan.blocking } });
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "abtest_plan_changed", details: { plan } });
  // 条件写：还在测试中、没有别的操作在跑（失败停着的改流量换成这一次）
  const r = await repo(AbTests)
    .createQueryBuilder()
    .update()
    .set({ stage: "traffic_save", error: null, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status = 'running' AND (stage IS NULL OR (stage IN ('traffic_save', 'traffic_publish') AND error IS NOT NULL))`, { id, ws: ctx.workspaceId })
    .execute();
  if (!r.affected) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  await queueRunning(ctx.workspaceId, id, { by: ctx.userId, ui, action: "traffic", b });
  await audit(ctx, "ab_test.traffic", id, { from: plan.from, to: plan.to }).catch(() => undefined);
}

/** 撤销一次停在「保存新比例」的改流量（Ptengine 里还没生效）：清掉阶段，流量还是原来的 */
export async function cancelTraffic(ctx: Context, id: string): Promise<void> {
  const { row } = await loadRunning(ctx, id);
  if (row.stage !== "traffic_save" || !row.error) fail(409, T.cannotCancel, undefined, { code: "abtest_cannot_cancel" });
  const r = await repo(AbTests).update({ id: row.id, workspaceId: ctx.workspaceId, status: "running", stage: "traffic_save" }, { stage: null, error: null, updatedAt: now() });
  if (!r.affected) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  await (await import("../engine/scheduler.ts")).removeJob(ctx.workspaceId, (await import("./publish.ts")).PUBLISH_JOB, row.id).catch(() => undefined);
}

// ── 停止 ─────────────────────────────────────────

export async function stopPlan(ctx: Context, id: string, ui: Locale): Promise<AbStopPlan> {
  const { row, name } = await loadRunning(ctx, id);
  const c = await commonBlocks(ctx, row, ui);
  if (row.status !== "running") c.blocking.unshift({ code: "abtest_not_running", text: translate(ui, T.notRunning) });
  else if (row.stage && !isTrafficStage(row.stage) && !(isStopStage(row.stage) && row.error)) c.blocking.unshift({ code: "abtest_running_busy", text: translate(ui, T.busy) });
  // 现在的判胜结论（卡上提醒「判出胜者了」）：用缓存里的报告，取不到就不写
  let winner: AbStopPlan["winner"] = null;
  let days: number | null = null;
  try {
    const { abTestReport } = await import("./report.ts");
    const rep = await abTestReport(ctx, row.id, ui);
    winner = rep.judgement?.winner ?? null;
    days = rep.judgement?.days ?? null;
  } catch {
    /* 报告取不到不挡停止 */
  }
  return {
    testId: row.id,
    name,
    profile: { id: row.profileAssetId, name: c.profileName },
    url: c.url,
    winner,
    days,
    blocking: c.blocking,
    fingerprint: fingerprintOf(["stop", row.id, row.status, row.engageId, winner]),
  };
}

/** 人确认后开始停止；conclusion = 记一条结论「未判出胜者」（判出胜者时不收：409 abtest_stop_has_winner） */
export async function startStop(ctx: Context, id: string, fingerprint: string, conclusion: boolean, ui: Locale): Promise<void> {
  const plan = await stopPlan(ctx, id, ui);
  if (conclusion && plan.winner) fail(409, T.hasWinner, undefined, { code: "abtest_stop_has_winner", details: { winner: plan.winner } });
  if (plan.blocking.length) fail(409, T.blocked, { items: plan.blocking.map((x) => x.text).join("；") }, { code: "abtest_running_blocked", details: { blocking: plan.blocking } });
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "abtest_plan_changed", details: { plan } });
  const r = await repo(AbTests)
    .createQueryBuilder()
    .update()
    .set({ stage: "stop_pause", error: null, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status = 'running' AND (stage IS NULL OR stage IN ('traffic_save', 'traffic_publish') OR (stage = 'stop_pause' AND error IS NOT NULL))`, { id, ws: ctx.workspaceId })
    .execute();
  if (!r.affected) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  await queueRunning(ctx.workspaceId, id, { by: ctx.userId, ui, action: "stop", conclusion });
  await audit(ctx, "ab_test.stop", id, { conclusion: conclusion ? "no_winner" : null, winner: plan.winner }).catch(() => undefined);
}

/** 「重试」：改流量 / 停止停在某一步失败了，从那一步接着做 */
export async function retryRunning(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadRunning(ctx, id);
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "abtest_login_required" });
  const p = runningOf(row, ui);
  if (!p?.failed) fail(409, T.notFailed, undefined, { code: "abtest_not_failed" });
  const r = await repo(AbTests).update({ id: row.id, workspaceId: ctx.workspaceId, status: row.status, stage: row.stage! }, { error: null, updatedAt: now() });
  if (!r.affected) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  // 这次操作的参数（改流量的新比例、停止时要不要记结论）在失败时记在错误的 args 上（任务已经删了）
  const targetB = targetOf(row.error);
  await queueRunning(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: p!.action, ...(p!.action === "traffic" ? { b: targetB ?? settingsOfRow(row.settings, row.engageVersion).traffic.b } : { conclusion: conclusionWanted(row.error) }) });
  await audit(ctx, "ab_test.running_retry", row.id, { action: p!.action, stage: p!.stage }).catch(() => undefined);
}

/** 失败时把这次操作的参数也记在错误上（重试时接着用：改流量的新比例、停止时要不要记结论） */
const targetOf = (raw: string | null): number | null => {
  try {
    const b = (JSON.parse(raw ?? "null") as { args?: { b?: unknown } } | null)?.args?.b;
    return typeof b === "number" ? b : null;
  } catch {
    return null;
  }
};
const conclusionWanted = (raw: string | null): boolean => {
  try {
    return (JSON.parse(raw ?? "null") as { args?: { conclusion?: unknown } } | null)?.args?.conclusion === true;
  } catch {
    return false;
  }
};

// ── 后台任务（lp_abtest_publish 的 action traffic / stop）──────────────

export type RunningPayload = { v: 1; by: string; ui: Locale; action: "traffic" | "stop"; seq: number; waits: number; b?: number; conclusion?: boolean };

async function queueRunning(workspaceId: string, id: string, p: Omit<RunningPayload, "v" | "seq" | "waits">): Promise<void> {
  const { PUBLISH_JOB } = await import("./publish.ts");
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, PUBLISH_JOB, id, schedulerNow(), { v: 1, ...p, seq: now(), waits: 0 } satisfies RunningPayload);
  kickScheduler();
}

async function actorOf(workspaceId: string, userId: string): Promise<Context | null> {
  const { Memberships } = await import("../db/entities.ts");
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { userId: true, role: true } });
  return m ? { workspaceId, userId, role: m.role as Context["role"] } : null;
}

const reread = async (r: AbTestRow): Promise<AbTestRow> => (await repo(AbTests).findOneBy({ id: r.id, workspaceId: r.workspaceId })) ?? r;

async function failAt(row: AbTestRow, stage: RunningStage, e: unknown, args: Record<string, unknown>): Promise<{ nextRunAt: null }> {
  log.warn("[abtests] 改流量 / 停止停在一步", { workspaceId: row.workspaceId, id: row.id, stage, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
  await repo(AbTests).update({ id: row.id, workspaceId: row.workspaceId, stage }, { error: JSON.stringify({ ...storedError(stage, e), args }), updatedAt: now() });
  return { nextRunAt: null };
}

export async function runTraffic(sys: Context, key: string, p: RunningPayload, signal: AbortSignal): Promise<{ nextRunAt: number | null }> {
  let row = await repo(AbTests).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || row.status !== "running" || !isTrafficStage(row.stage) || row.error) return { nextRunAt: null };
  const b = Number(p.b);
  const args = { b };
  if (!Number.isInteger(b) || b < 1 || b > 99) return failAt(row, row.stage, new ApiError(400, T.traffic, { code: "abtest_traffic_sum" }), args);
  const actor = await actorOf(sys.workspaceId, p.by);
  if (!actor) return failAt(row, row.stage, new ApiError(409, T.actorGone, { code: "abtest_publish_actor" }), args);
  const { engage } = await import("../integrations/ptengine/engage/index.ts");
  for (const stage of AB_TRAFFIC_STAGES.slice(AB_TRAFFIC_STAGES.indexOf(row.stage as AbTrafficStage))) {
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    // 先记再做（崩溃 / 超时后从这一步重做；两步都幂等）
    if (row.stage !== stage) {
      const r = await repo(AbTests).update({ id: row.id, workspaceId: row.workspaceId, status: "running", stage: row.stage! }, { stage, updatedAt: now() });
      if (!r.affected) return { nextRunAt: null };
      row = await reread(row);
    }
    try {
      if (stage === "traffic_save") await engage.updateRates(actor, row, { control: (100 - b) / 100, variant: b / 100 });
      else await engage.publish(actor, row);
    } catch (e) {
      if (signal.aborted) throw e;
      return failAt(row, stage, e, args);
    }
  }
  // 生效了：设置里的流量跟上（条件写：还在测试中、还是这一次操作）
  const next = { ...settingsOfRow(row.settings, row.engageVersion), traffic: { control: 100 - b, b } };
  await repo(AbTests).update({ id: row.id, workspaceId: row.workspaceId, status: "running", stage: "traffic_publish" }, { stage: null, error: null, settings: JSON.stringify(next), updatedAt: now() });
  await afterChange(sys.workspaceId, row.id);
  await audit(actor, "ab_test.traffic_applied", row.id, { b }).catch(() => undefined);
  return { nextRunAt: null };
}

export async function runStop(sys: Context, key: string, p: RunningPayload, signal: AbortSignal): Promise<{ nextRunAt: number | null }> {
  let row = await repo(AbTests).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || !isStopStage(row.stage) || row.error) return { nextRunAt: null };
  const args = { conclusion: !!p.conclusion };
  const actor = await actorOf(sys.workspaceId, p.by);
  if (row.status === "running" && row.stage === "stop_pause") {
    if (!actor) return failAt(row, "stop_pause", new ApiError(409, T.actorGone, { code: "abtest_publish_actor" }), args);
    try {
      const { engage } = await import("../integrations/ptengine/engage/index.ts");
      const r = await engage.pause(actor, row);
      if (r.status !== "PAUSE" && r.status !== "DELETED") throw new ApiError(502, T.pausedNot, { params: { status: r.status }, code: "abtest_pause_unconfirmed" });
    } catch (e) {
      if (signal.aborted) throw e;
      return failAt(row, "stop_pause", e, args);
    }
    // 记结论时连同写进本体的背景记录（那一刻的数冻结；server/abtests/learning.ts）
    let conclusion: AbConclusion | null = null;
    if (p.conclusion) {
      const { resultNumbers } = await import("./promote.ts");
      const { learningOf } = await import("./learning.ts");
      const numbers = await resultNumbers(actor!, row.id, p.ui);
      const record = await learningOf(row, { ...numbers, winner: null }, "stopped", p.ui).catch((e) => (log.warn("[abtests] 结论的背景记录没写成", { id: row!.id, err: e instanceof Error ? e.message : String(e) }), null));
      conclusion = { kind: "no_winner", note: null, by: p.by, at: now(), record };
    }
    const { transitionAbTest } = await import("./service.ts");
    // 测试结束：让出这一页（页面解冻），之后的重新部署按单版编译
    if (!(await transitionAbTest(sys.workspaceId, row.id, "running", "stopped", { stage: "stop_redeploy", error: null, ...(conclusion ? { conclusion: JSON.stringify(conclusion) } : {}) }))) return { nextRunAt: null };
    row = await reread(row);
    await audit(actor, "ab_test.stopped", row.id, { engageId: row.engageId, conclusion: conclusion?.kind ?? null }).catch(() => undefined);
  }
  if (row.status !== "stopped" || row.stage !== "stop_redeploy") return { nextRunAt: null };
  if (signal.aborted) throw signal.reason ?? new Error("aborted");
  try {
    const { redeployLive } = await import("../landing-pages/publish.ts");
    await redeployLive(actor ?? { ...sys }, row.pageId, p.ui);
  } catch (e) {
    if (signal.aborted) throw e;
    return failAt(row, "stop_redeploy", e, args);
  }
  await repo(AbTests).update({ id: row.id, workspaceId: row.workspaceId, status: "stopped", stage: "stop_redeploy" }, { stage: null, error: null, updatedAt: now() });
  await afterChange(sys.workspaceId, row.id);
  return { nextRunAt: null };
}

/** 改完之后：报告缓存失效（所有节点）、本体里的「A/B 测试」对象跟上、日成绩再同步一次 */
async function afterChange(workspaceId: string, id: string): Promise<void> {
  const { invalidateLiveScope } = await import("../ontology/live-cache.ts");
  await invalidateLiveScope(workspaceId, `ab:${id}`).catch(() => undefined);
  await (await import("./ontology.ts")).scheduleAbDaily(workspaceId, id, { soon: true }).catch((e) => log.warn("[abtests] 排日成绩同步失败", { id, err: e instanceof Error ? e.message : String(e) }));
}

