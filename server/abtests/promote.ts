/**
 * A/B 测试收尾：推全版本 B、保留原版并结束、撤回推全、删除测试（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 24；设计 §4.4、§4.6；检查点 CP-9、CP-11）。
 * 契约与步骤说明见 shared/abtests/promote.ts 文件头。
 *
 * - 对真实访客生效的都要人确认：界面的确认对话框与 Agent 的 abtest_promote / abtest_keep_original / abtest_delete（tc.forced：Solo、免确认名单都不放行）是同一份卡；
 *   卡上内容的指纹在确认时带回，变了不按旧卡做（409 abtest_plan_changed，details.plan 是新卡）；开始推全的状态转换（测试中 → 推全中）绑定卡上的版本 B 修订号与对照组，
 *   与「测试中发布原版新版本」在同一把页面行锁里串行（server/abtests/service.ts transitionAbTest）。
 * - 编排（后台任务 lp_abtest_promote，键 = 测试 id；认领、心跳、崩溃接手由 scheduled_jobs 负责，换节点从记下的那一步接着做）：先记阶段再做，每一步幂等，
 *   失败停在那一步、原因记在行上（错误码、源文案与参数，界面按语言翻译；这次的判胜数记在错误的 args 上），等人「重试」。
 * - 推全那一版的成品带去重样式（promoteDedupStyle：同一 data-pt-id 的第二个块隐藏），只在测试推全中、部署的就是推全那一版时带；推全做完后的任何一次部署都不再带。
 *   这条样式也是回读的标记（data-kumi-promote="<版本>"）：回读线上 HTML 看到它，才算新成品生效了。
 * 权限：编辑者以上、对页面 edit；推全 / 保留原版还要对档案 edit、登录使用（Ptengine 的写不收 API Key）、开关 PTENGINE_ABTEST_WRITE 打开。撤回推全只动页面，不碰 Ptengine。
 */
import { createHash } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { AbTests, Assets, LandingPages, LandingPageVersions, Memberships, ScheduledJobs, type AbTestRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { AB_TEST_LIVE, type AbTestStatus } from "../../shared/abtests/schema.ts";
import { AB_KEEP_STAGES, AB_PROMOTE_STAGES, AB_UNDO_STAGES, endActionOf, endStagesOf, type AbDeletePlan, type AbEndAction, type AbEndProgress, type AbEndStage, type AbKeepPlan, type AbKeepStage, type AbPromotePlan, type AbPromoteStage, type AbResultNumbers, type AbUndoPromotePlan, type AbUndoStage } from "../../shared/abtests/promote.ts";
import type { AbConclusion } from "../../shared/abtests/report.ts";
import { AB_TRAFFIC_STAGES } from "../../shared/abtests/report.ts";

export const PROMOTE_JOB = "lp_abtest_promote";
const JOB_TIMEOUT_MS = 5 * 60_000;
/** 等新成品生效（CP-11）：回读看到新标记之后再等这么久（默认 5 分钟；测试与走查可调） */
const settleMs = () => (Number(process.env.ABTEST_PROMOTE_SETTLE_MS) >= 0 && process.env.ABTEST_PROMOTE_SETTLE_MS ? Number(process.env.ABTEST_PROMOTE_SETTLE_MS) : 5 * 60_000);
/** 回读线上 HTML：多久看一次、最多看几次（约 10 分钟还没看到新标记就停在这一步） */
const readbackEveryMs = () => (Number(process.env.ABTEST_PROMOTE_READBACK_MS) > 0 ? Number(process.env.ABTEST_PROMOTE_READBACK_MS) : 15_000);
const READBACK_MAX = 40;

const T = {
  notRunning: msg("这个 A/B 测试现在不在测试中"),
  busy: msg("这个 A/B 测试正在改流量、停止或收尾，等这一次做完"),
  pageNotLive: msg("页面现在不在线上，或线上已经不是这个测试的原版：没法推全"),
  planChanged: msg("确认卡上的内容变了（测试刚被改过、判胜结果变了或已经收尾了）：请重新看一遍再确认"),
  blocked: msg("现在做不了：{items}"),
  notFailed: msg("这个 A/B 测试现在没有停在某一步的收尾，不用重试"),
  actorGone: msg("发起的人已经不在工作空间里了：请有编辑权限的人重新操作"),
  pausedNot: msg("Ptengine 里这个 A/B 测试还没有停下（状态 {status}），稍后重试"),
  notLiveYet: msg("新页面一直没在线上生效（回读不到推全的这一版）：稍后重试"),
  failedUnknown: msg("这一步没有完成，稍后重试"),
  deployFailed: msg("页面这次没能重新发布（发布服务暂时没有完成），稍后重试"),
  warnNoWinner: msg("还没判出胜者：推全照现在的数记结论（「未判出胜者」）"),
  warnControlWon: msg("判出的是原版胜出：推全版本 B 会用上表现更差的版本"),
  warnBWonKeep: msg("判出的是版本 B 胜出：保留原版会放弃这次提升（结论照样记「版本 B 胜出」）"),
  warnDraft: msg("原版草稿里有还没发布的改动：推全后它们留在草稿里，版本 B 的块换进去"),
  promoteLabel: msg("推全 A/B 测试「{name}」：版本 B 写成页面"),
  undoLabel: msg("撤回推全：回到原版（第 {version} 版）"),
  notPromoted: msg("这个 A/B 测试没有推全，或推全已经撤回了"),
  undoPageChanged: msg("推全之后页面又发布过（现在线上是第 {now} 版）：撤回推全会把之后的改动也撤掉。要回到原版，请在发布页选第 {version} 版重新发布"),
  liveDelete: msg("A/B 测试还在进行中：先停止或推全，再删除"),
  noManage: msg("只有这个落地页的所有者或工作空间所有者能删除 A/B 测试"),
  apiKey: msg("删除 A/B 测试要登录 Kumi 使用（不接受 API Key）"),
  loginRequired: msg("改 A/B 测试要登录 Kumi 使用（不接受 API Key）"),
  noExit: msg("现在不能这样做：只有停在对应的那一步时才可以"),
  abandonLabel: msg("放弃推全：草稿回到推全前"),
  otherTest: msg("这个落地页现在有另一个没结束的 A/B 测试：撤回推全会把它正在比的原版换掉。先把那个测试结束或删掉，再撤回"),
};

async function requireEditor(ctx: Context): Promise<void> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
}
const fingerprintOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const isPromoteStage = (s: unknown): s is AbPromoteStage => (AB_PROMOTE_STAGES as readonly unknown[]).includes(s);
const isKeepStage = (s: unknown): s is AbKeepStage => (AB_KEEP_STAGES as readonly unknown[]).includes(s);
const isUndoStage = (s: unknown): s is AbUndoStage => (AB_UNDO_STAGES as readonly unknown[]).includes(s);
const isTrafficStage = (s: unknown) => (AB_TRAFFIC_STAGES as readonly unknown[]).includes(s);
const reread = async (r: AbTestRow): Promise<AbTestRow> => (await repo(AbTests).findOneBy({ id: r.id, workspaceId: r.workspaceId })) ?? r;

// ── 判胜数、去重样式、回读 ─────────────────────────────────

/** 现在的判胜数（报告缓存；取不到全为 null）：胜出 / 领先的版本、它的胜率、版本 B 的提升、天数 */
export async function resultNumbers(ctx: Context, id: string, ui: Locale): Promise<AbResultNumbers> {
  const { abTestReport } = await import("./report.ts");
  const rep = await abTestReport(ctx, id, ui).catch(() => null);
  const j = rep?.judgement;
  if (!j) return { winner: null, leader: null, winRate: null, uplift: null, days: null };
  const key = j.winner ?? j.leader;
  const v = key ? j.versions.find((x) => x.key === key) : undefined;
  return { winner: j.winner, leader: j.leader, winRate: j.winRateAvailable && v && v.winRate != null ? v.winRate : null, uplift: j.versions.find((x) => x.key === "b")?.uplift ?? null, days: j.days };
}

/**
 * 推全那一版的去重样式（server/landing-pages/publish.ts edgePage 调）：测试推全中、部署的就是推全写成的那一版时给一段 <style>，否则 null。
 * 推全到停掉记录之间，访客可能拿到「新成品 + 仍在下发的插入改动」：版本 B 新加的块会出现两次——同一 data-pt-id 的第二个块隐藏（两块都是 <body> 下的兄弟，~ 选得到）。
 * 替换、隐藏、移动类改动作用在已经是版本 B 的页面上结果不变，不用管。data-kumi-promote 是回读的标记。
 */
export async function promoteDedupStyle(workspaceId: string, pageId: string, version: number, versionSource: string): Promise<string | null> {
  const t = await repo(AbTests).findOne({ where: { workspaceId, activePageId: pageId, status: "promoting" }, select: { id: true, workspaceId: true, pageId: true, baseVersion: true, promotedVersion: true } });
  if (!t || t.promotedVersion == null || t.promotedVersion !== version) return null;
  const { baseSourceOf } = await import("./service.ts");
  const { changedBlocks } = await import("./variant.ts");
  const added = changedBlocks(await baseSourceOf(t), versionSource)
    .filter((c) => c.change === "added")
    .map((c) => c.id)
    .filter((id) => /^[A-Za-z][\w-]{0,79}$/.test(id));
  const css = added.map((id) => `[data-pt-id="${id}"]~[data-pt-id="${id}"]{display:none!important}`).join("");
  return `<style data-kumi-promote="${version}">${css}</style>`;
}

/** 线上 HTML 里有没有推全这一版的标记（回读；测试换成本地边缘） */
const defaultLiveFetch = async (url: string): Promise<string> => {
  const { safeFetch, readLimited } = await import("../network.ts");
  const u = new URL(url);
  u.searchParams.set("kumi_check", Date.now().toString(36));
  const r = await safeFetch(u.toString(), { method: "GET", headers: { "cache-control": "no-cache", accept: "text/html" }, timeoutMs: 15_000 });
  return r.ok ? await readLimited(r, 4_000_000) : "";
};
let liveFetch = defaultLiveFetch;
/** 测试换成本地边缘；不传恢复原样 */
export function _setLiveFetchForTests(f: ((url: string) => Promise<string>) | undefined): void {
  liveFetch = f ?? defaultLiveFetch;
}
const hasMarker = (html: string, version: number) => html.includes(`data-kumi-promote="${version}"`);

/** 推全写回发布时（publish.ts markPublished，在页面行锁里）：测试还在推全中、正在「按单版重新发布」、要记的就是推全那一版才放行，否则冻结 */
export async function assertPromoteRelease(ctx: Context, r: { testId: string; version: number }): Promise<void> {
  const t = await repo(AbTests).findOne({ where: { id: r.testId, workspaceId: ctx.workspaceId }, select: { id: true, status: true, stage: true, promotedVersion: true } });
  if (!t || t.status !== "promoting" || t.stage !== "promote_deploy" || t.promotedVersion !== r.version) fail(409, "这页正在 A/B 测试：结束或推全之后再发布新版本、换地址或下线", undefined, { code: "abtest_page_live", details: { id: r.testId, status: t?.status ?? null } });
}

// ── 进度视图 ───────────────────────────────────────────

type StoredError = { stage: string; code: string; source: string; params?: Params; at: number; args?: Record<string, unknown> };
const storedError = (stage: AbEndStage, e: unknown, args: Record<string, unknown>): StoredError => {
  if (e instanceof ApiError) return { stage, code: e.code ?? `http_${e.status}`, source: e.source, ...(e.params ? { params: e.params } : {}), at: now(), args };
  return { stage, code: "error", source: stage === "promote_deploy" || stage === "keep_redeploy" || stage === "undo_deploy" ? T.deployFailed : T.failedUnknown, at: now(), args };
};

/** 测试视图里推全 / 保留原版 / 撤回推全的进度（stage 是这三种操作的某一步时；别的时候 null） */
export async function endOf(row: Pick<AbTestRow, "id" | "workspaceId" | "status" | "stage" | "error" | "pageId" | "baseVersion">, ui: Locale): Promise<AbEndProgress | null> {
  const action = endActionOf(row.stage);
  if (!action) return null;
  const stage = row.stage as AbEndStage;
  const order = endStagesOf(action);
  let failed: AbEndProgress["failed"] = null;
  if (row.error) {
    try {
      const e = JSON.parse(row.error) as Partial<StoredError>;
      failed = { stage, code: typeof e.code === "string" ? e.code : "error", message: typeof e.source === "string" ? translate(ui, e.source, e.params) : translate(ui, T.failedUnknown) };
    } catch {
      failed = { stage, code: "error", message: translate(ui, T.failedUnknown) };
    }
  }
  let waitUntil: number | null = null;
  if (stage === "promote_settle" && !failed) {
    const job = await repo(ScheduledJobs).findOne({ where: { workspaceId: row.workspaceId, kind: PROMOTE_JOB, key: row.id }, select: { id: true, payload: true } });
    const p = parsePayload(job?.payload);
    if (p?.verifiedAt) waitUntil = p.verifiedAt + settleMs();
  }
  const exits: AbEndProgress["exits"] = [];
  if (failed && stage === "promote_settle" && failed.code === "abtest_promote_not_live") exits.push("skip_wait");
  if (failed && (stage === "promote_write" || stage === "promote_deploy")) {
    const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedVersion: true } });
    if (page?.publishedVersion === row.baseVersion) exits.push("abandon");
  }
  if (failed && action === "undo") exits.push("cancel_undo");
  return { action, stage, done: order.slice(0, order.indexOf(stage)) as AbEndStage[], failed, running: !failed, waitUntil, exits };
}

// ── 确认卡 ─────────────────────────────────────────

async function pageOf(ctx: Context, row: AbTestRow) {
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedVersion: true, publishedUrl: true, host: true, draftSha: true, draftRev: true } });
  const asset = await repo(Assets).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
  return { page, name: asset?.name ?? row.pageId };
}

/** 原版草稿和线上那一版不一样（有没发布的改动） */
async function draftDiffers(ctx: Context, pageId: string, draftSha: string | null | undefined, version: number | null | undefined): Promise<boolean> {
  if (!version || !draftSha) return false;
  const v = await repo(LandingPageVersions).findOne({ where: { pageId, version, workspaceId: ctx.workspaceId }, select: { pageId: true, version: true, sourceSha: true } });
  return !!v && v.sourceSha !== draftSha;
}

async function loadForEnd(ctx: Context, id: string) {
  await requireEditor(ctx);
  const { loadAbTest } = await import("./service.ts");
  return loadAbTest(ctx, id, "edit");
}

/** 推全版本 B 的确认卡（测试中 → 这次推全；推全停在某一步失败 → 接着做） */
export async function promotePlan(ctx: Context, id: string, ui: Locale): Promise<AbPromotePlan> {
  const { asset, row } = await loadForEnd(ctx, id);
  const { commonBlocks } = await import("./running.ts");
  const c = await commonBlocks(ctx, row, ui);
  const resumeFrom = row.status === "promoting" && row.error && isPromoteStage(row.stage) ? row.stage : null;
  const block = (code: string, source: string, params?: Params) => c.blocking.unshift({ code, text: translate(ui, source, params) });
  const { page, name: pageName } = await pageOf(ctx, row);
  if (!resumeFrom) {
    if (row.status !== "running") block("abtest_not_running", T.notRunning);
    else if (row.stage && !(isTrafficStage(row.stage) && row.error)) block("abtest_running_busy", T.busy);
    else if (!page || page.publishedVersion !== row.baseVersion || page.host !== "edge") block("abtest_page_not_live", T.pageNotLive);
  }
  const result = await resultNumbers(ctx, row.id, ui);
  const warnings: string[] = [];
  if (result.winner === "control") warnings.push(translate(ui, T.warnControlWon));
  else if (result.winner !== "b") warnings.push(translate(ui, T.warnNoWinner));
  if (!resumeFrom && (await draftDiffers(ctx, row.pageId, page?.draftSha, page?.publishedVersion))) warnings.push(translate(ui, T.warnDraft));
  let summary: string[] = [];
  try {
    const { abTestChangeList } = await import("./diff.ts");
    const { summaryLines } = await import("../../shared/abtests/diff.ts");
    summary = summaryLines((await abTestChangeList(ctx, row)).entries, ui);
  } catch {
    summary = [];
  }
  const { learningOf } = await import("./learning.ts");
  const sentence = (await learningOf(row, result, "promoted", ui)).sentence;
  return {
    testId: row.id,
    name: asset.name,
    profile: { id: row.profileAssetId, name: c.profileName },
    url: c.url,
    page: { id: row.pageId, name: pageName },
    result,
    sentence,
    blocking: c.blocking,
    warnings,
    fingerprint: fingerprintOf(["promote", row.id, row.status, row.stage, row.engageId, row.variantDraftRev, row.baseVersion, page?.publishedVersion ?? null, result.winner, resumeFrom]),
    fromVersion: row.baseVersion,
    summary,
    resumeFrom,
  };
}

/** 保留原版并结束的确认卡 */
export async function keepPlan(ctx: Context, id: string, ui: Locale): Promise<AbKeepPlan> {
  const { asset, row } = await loadForEnd(ctx, id);
  const { commonBlocks } = await import("./running.ts");
  const c = await commonBlocks(ctx, row, ui);
  const resumeFrom = row.error && isKeepStage(row.stage) && ((row.status === "running" && row.stage === "keep_pause") || (row.status === "kept" && row.stage !== "keep_pause")) ? row.stage : null;
  if (!resumeFrom) {
    if (row.status !== "running") c.blocking.unshift({ code: "abtest_not_running", text: translate(ui, T.notRunning) });
    else if (row.stage && !(isTrafficStage(row.stage) && row.error)) c.blocking.unshift({ code: "abtest_running_busy", text: translate(ui, T.busy) });
  }
  const result = await resultNumbers(ctx, row.id, ui);
  const warnings = result.winner === "b" ? [translate(ui, T.warnBWonKeep)] : [];
  const { page, name: pageName } = await pageOf(ctx, row);
  const { learningOf } = await import("./learning.ts");
  const sentence = (await learningOf(row, result, "kept", ui)).sentence;
  return {
    testId: row.id,
    name: asset.name,
    profile: { id: row.profileAssetId, name: c.profileName },
    url: c.url,
    page: { id: row.pageId, name: pageName },
    result,
    sentence,
    blocking: c.blocking,
    warnings,
    fingerprint: fingerprintOf(["keep", row.id, row.status, row.stage, row.engageId, page?.publishedVersion ?? null, result.winner, resumeFrom]),
    resumeFrom,
  };
}

/** 撤回推全的确认卡：只在已推全、撤回还没做、页面线上仍是推全那一版时能确认（之后又发布过就拦下，说清怎么回到原版） */
export async function undoPlan(ctx: Context, id: string, ui: Locale): Promise<AbUndoPromotePlan> {
  const { asset, row } = await loadForEnd(ctx, id);
  const { page, name: pageName } = await pageOf(ctx, row);
  const blocking: { code: string; text: string }[] = [];
  const resuming = row.status === "promoted" && !!row.error && isUndoStage(row.stage);
  if (row.status !== "promoted" || row.undoneAt != null || row.promotedVersion == null) blocking.push({ code: "abtest_not_promoted", text: translate(ui, T.notPromoted) });
  else if (row.stage && !resuming) blocking.push({ code: "abtest_running_busy", text: translate(ui, T.busy) });
  else if (!resuming && page?.publishedVersion !== row.promotedVersion) blocking.push({ code: "abtest_undo_page_changed", text: translate(ui, T.undoPageChanged, { now: page?.publishedVersion ?? "—", version: row.baseVersion }) });
  // 同一页已经有别的没结束的测试（推全后又建的）：它的对照组是现在的线上版本，撤回推全会把它正在比的原版换掉
  if (!blocking.length) {
    const other = await repo(AbTests).findOne({ where: { workspaceId: ctx.workspaceId, activePageId: row.pageId }, select: { id: true } });
    if (other && other.id !== row.id) blocking.push({ code: "abtest_page_busy", text: translate(ui, T.otherTest) });
  }
  return {
    testId: row.id,
    name: asset.name,
    page: { id: row.pageId, name: pageName },
    url: page?.publishedUrl ?? null,
    promotedVersion: row.promotedVersion ?? 0,
    originalVersion: row.baseVersion,
    blocking,
    fingerprint: fingerprintOf(["undo", row.id, row.status, row.stage, row.promotedVersion, row.undoneAt, page?.publishedVersion ?? null]),
  };
}

// ── 开始 / 重试 ─────────────────────────────────────

/** confirmedAt：人确认收尾的那一刻——测试的结束时间按它算（之后的过渡与等生效里版本 B 已是 100%，不算进测试成绩） */
type Payload = { v: 1; by: string; ui: Locale; action: AbEndAction; seq: number; waits: number; numbers?: AbResultNumbers; verifiedAt?: number; confirmedAt?: number };
function parsePayload(raw: string | null | undefined): Payload | null {
  try {
    const p = JSON.parse(String(raw ?? "")) as Payload;
    return p && p.v === 1 && (p.action === "promote" || p.action === "keep" || p.action === "undo") && typeof p.by === "string" ? p : null;
  } catch {
    return null;
  }
}

async function queue(workspaceId: string, id: string, p: Omit<Payload, "v" | "seq" | "waits">): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, PROMOTE_JOB, id, schedulerNow(), { v: 1, ...p, seq: now(), waits: 0 } satisfies Payload);
  kickScheduler();
}

const planChanged = (plan: unknown): never => fail(409, T.planChanged, undefined, { code: "abtest_plan_changed", details: { plan } });
const blockedBy = (blocking: { code: string; text: string }[]): never => fail(409, T.blocked, { items: blocking.map((b) => b.text).join("；") }, { code: "abtest_running_blocked", details: { blocking } });

/** 人确认后开始推全（或推全停在某一步失败时接着做） */
export async function startPromote(ctx: Context, id: string, fingerprint: string, ui: Locale): Promise<void> {
  const plan = await promotePlan(ctx, id, ui);
  if (plan.blocking.length) blockedBy(plan.blocking);
  if (fingerprint !== plan.fingerprint) planChanged(plan);
  const { loadAbTest, noteAbTestStage, transitionAbTest } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "edit");
  if (plan.resumeFrom) {
    if (!(await noteAbTestStage(ctx.workspaceId, row.id, "promoting", row.stage, null))) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  } else {
    // 测试中 → 推全中：绑定卡上的版本 B 修订号与对照组、没有别的操作在跑；锁页面行，与测试中发布原版新版本串行
    const ok = await transitionAbTest(ctx.workspaceId, row.id, "running", "promoting", { stage: "promote_write", error: null }, undefined, { variantRev: row.variantDraftRev, baseVersion: row.baseVersion });
    if (!ok) planChanged(await promotePlan(ctx, id, ui));
  }
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "promote", numbers: plan.result, confirmedAt: plan.resumeFrom ? (argsOf(row.error).confirmedAt ?? now()) : now() });
  await audit(ctx, "ab_test.promote", row.id, { fingerprint, resumeFrom: plan.resumeFrom, result: plan.result }).catch(() => undefined);
}

/** 人确认后开始保留原版并结束（或停在某一步失败时接着做） */
export async function startKeep(ctx: Context, id: string, fingerprint: string, ui: Locale): Promise<void> {
  const plan = await keepPlan(ctx, id, ui);
  if (plan.blocking.length) blockedBy(plan.blocking);
  if (fingerprint !== plan.fingerprint) planChanged(plan);
  const { loadAbTest, noteAbTestStage } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "edit");
  if (plan.resumeFrom) {
    if (!(await noteAbTestStage(ctx.workspaceId, row.id, row.status as AbTestStatus, row.stage, null))) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  } else {
    const r = await repo(AbTests)
      .createQueryBuilder()
      .update()
      .set({ stage: "keep_pause", error: null, updatedAt: now() })
      .where(`id = :id AND "workspaceId" = :ws AND status = 'running' AND (stage IS NULL OR (stage IN ('traffic_save', 'traffic_publish') AND error IS NOT NULL))`, { id: row.id, ws: ctx.workspaceId })
      .execute();
    if (!r.affected) planChanged(await keepPlan(ctx, id, ui));
  }
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "keep", numbers: plan.result, confirmedAt: plan.resumeFrom ? (argsOf(row.error).confirmedAt ?? now()) : now() });
  await audit(ctx, "ab_test.keep", row.id, { fingerprint, resumeFrom: plan.resumeFrom, result: plan.result }).catch(() => undefined);
}

/** 人确认后开始撤回推全 */
export async function startUndo(ctx: Context, id: string, fingerprint: string, ui: Locale): Promise<void> {
  const plan = await undoPlan(ctx, id, ui);
  if (plan.blocking.length) blockedBy(plan.blocking);
  if (fingerprint !== plan.fingerprint) planChanged(plan);
  const { loadAbTest, noteAbTestStage } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "edit");
  if (row.stage && isUndoStage(row.stage) && row.error) {
    if (!(await noteAbTestStage(ctx.workspaceId, row.id, "promoted", row.stage, null))) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  } else {
    const r = await repo(AbTests)
      .createQueryBuilder()
      .update()
      .set({ stage: "undo_write", error: null, updatedAt: now() })
      .where(`id = :id AND "workspaceId" = :ws AND status = 'promoted' AND stage IS NULL AND "undoneAt" IS NULL AND "promotedVersion" = :pv`, { id: row.id, ws: ctx.workspaceId, pv: plan.promotedVersion })
      .execute();
    if (!r.affected) planChanged(await undoPlan(ctx, id, ui));
  }
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "undo" });
  await audit(ctx, "ab_test.promote_undo", row.id, { fingerprint, promotedVersion: plan.promotedVersion, originalVersion: plan.originalVersion }).catch(() => undefined);
}

/** 「重试」：推全 / 保留原版 / 撤回推全停在某一步失败了，从那一步接着做（已经人确认过） */
export async function retryEnd(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadForEnd(ctx, id);
  const p = await endOf(row, ui);
  if (!p?.failed) fail(409, T.notFailed, undefined, { code: "abtest_not_failed" });
  if (p!.action !== "undo" && ctx.apiKeyId) fail(403, T.loginRequired, undefined, { code: "abtest_login_required" });
  const a = argsOf(row.error);
  const r = await repo(AbTests).update({ id: row.id, workspaceId: ctx.workspaceId, status: row.status, stage: row.stage! }, { error: null, updatedAt: now() });
  if (!r.affected) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: p!.action, ...(a.numbers ? { numbers: a.numbers } : {}), ...(a.confirmedAt ? { confirmedAt: a.confirmedAt } : {}) });
  await audit(ctx, "ab_test.end_retry", row.id, { action: p!.action, stage: p!.stage }).catch(() => undefined);
}

/** 失败时记在错误上的这次操作的参数（判胜数、确认时间） */
function argsOf(raw: string | null): { numbers?: AbResultNumbers; confirmedAt?: number } {
  try {
    const a = (JSON.parse(raw ?? "null") as StoredError | null)?.args ?? {};
    return { ...(a.numbers ? { numbers: a.numbers as AbResultNumbers } : {}), ...(typeof a.confirmedAt === "number" ? { confirmedAt: a.confirmedAt } : {}) };
  } catch {
    return {};
  }
}

/** 失败出口之一：回读一直看不到新页面时，人确认后跳过等待、接着停掉 Ptengine 里的测试 */
export async function skipWait(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadForEnd(ctx, id);
  if (ctx.apiKeyId) fail(403, T.loginRequired, undefined, { code: "abtest_login_required" });
  const p = await endOf(row, ui);
  if (!p?.exits.includes("skip_wait")) fail(409, T.noExit, undefined, { code: "abtest_no_exit" });
  const a = argsOf(row.error);
  const r = await repo(AbTests).update({ id: row.id, workspaceId: ctx.workspaceId, status: "promoting", stage: "promote_settle" }, { stage: "promote_pause", error: null, updatedAt: now() });
  if (!r.affected) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "promote", ...(a.numbers ? { numbers: a.numbers } : {}), ...(a.confirmedAt ? { confirmedAt: a.confirmedAt } : {}) });
  await audit(ctx, "ab_test.promote_skip_wait", row.id, {}).catch(() => undefined);
}

/** 失败出口之一：写回 / 重新发布没做成、页面还是原版时放弃推全——草稿里刚写的版本 B 撤回（之后没人再改过才撤），测试回到测试中 */
export async function abandonPromote(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadForEnd(ctx, id);
  const p = await endOf(row, ui);
  if (!p?.exits.includes("abandon")) fail(409, T.noExit, undefined, { code: "abtest_no_exit" });
  const { ModuleRevisions } = await import("../db/entities.ts");
  const rev = await repo(ModuleRevisions).findOne({ where: { workspaceId: ctx.workspaceId, assetId: row.pageId, origin: `abtest_promote:${row.id}` }, order: { rev: "DESC" } });
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, draftRev: true, draftSha: true } });
  if (rev && page && page.draftRev === rev.rev) {
    const R = await import("../modules/revisions.ts");
    const { writeDraft, withDraft } = await import("../landing-pages/service.ts");
    const full = await repo(LandingPages).findOneBy({ id: row.pageId, workspaceId: ctx.workspaceId });
    const current = (await withDraft(full!)).draft;
    const nrev = await writeDraft(ctx, row.pageId, page.draftRev, await R.revisionSnapshot(rev));
    await R.recordRevision(ctx, { assetId: row.pageId, rev: nrev, label: translate(ui, T.abandonLabel), source: "user", snapshot: current, origin: `abtest_unpromote:${row.id}` });
  }
  const { transitionAbTest } = await import("./service.ts");
  if (!(await transitionAbTest(ctx.workspaceId, row.id, "promoting", "running", { stage: null, error: null, promotedVersion: null }))) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  const { removeJob } = await import("../engine/scheduler.ts");
  await removeJob(ctx.workspaceId, PROMOTE_JOB, row.id).catch(() => undefined);
  await audit(ctx, "ab_test.promote_abandoned", row.id, { stage: row.stage }).catch(() => undefined);
}

/** 失败出口之一：撤回推全没做成时不撤了（测试仍是已推全，页面保持现在的样子） */
export async function cancelUndo(ctx: Context, id: string, ui: Locale): Promise<void> {
  const { row } = await loadForEnd(ctx, id);
  const p = await endOf(row, ui);
  if (!p?.exits.includes("cancel_undo")) fail(409, T.noExit, undefined, { code: "abtest_no_exit" });
  const r = await repo(AbTests).update({ id: row.id, workspaceId: ctx.workspaceId, status: "promoted", stage: row.stage! }, { stage: null, error: null, updatedAt: now() });
  if (!r.affected) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
  await audit(ctx, "ab_test.promote_undo_cancelled", row.id, { stage: row.stage }).catch(() => undefined);
}

// ── 删除测试 ───────────────────────────────────────

/** 删除测试的确认卡（不可逆）：进行中的要先停止；Ptengine 里还有记录时随后删除（经内部写门禁的后台任务） */
export async function deletePlan(ctx: Context, id: string, ui: Locale): Promise<AbDeletePlan> {
  await requireEditor(ctx);
  const { loadAbTest } = await import("./service.ts");
  const { asset, row } = await loadAbTest(ctx, id, "edit");
  const blocking: { code: string; text: string }[] = [];
  if (ctx.apiKeyId) blocking.push({ code: "abtest_login_required", text: translate(ui, T.apiKey) });
  if (asset.permission !== "manage") blocking.push({ code: "abtest_delete_forbidden", text: translate(ui, T.noManage) });
  if (AB_TEST_LIVE.includes(row.status as AbTestStatus)) blocking.push({ code: "abtest_running", text: translate(ui, T.liveDelete) });
  // Ptengine 里的记录：档案还在 Kumi 里才删得了（档案不在了记录留在 Ptengine，卡上不说要删）
  const prof = row.engageId ? await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } }) : null;
  // Ptengine 那条随后由后台删（server/abtests/remote-delete.ts）：暂时删不掉不挡 Kumi 这边
  const remote = !!row.engageId && !!prof && !prof.deletedAt;
  const page = await repo(Assets).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, name: true, deletedAt: true } });
  const { hasLearning } = await import("./learning.ts");
  return {
    testId: row.id,
    name: asset.name,
    status: row.status,
    page: page && !page.deletedAt ? { id: page.id, name: page.name } : null,
    remote,
    conclusion: hasLearning(row),
    blocking,
    fingerprint: fingerprintOf(["delete", row.id, row.status, row.stage, row.engageId, remote, hasLearning(row)]),
  };
}

/**
 * 人确认后删除测试：Ptengine 里的记录先同步试删一次，再彻底删除测试资产（server/assets/repo.ts purgeAsset → hooks → service.ts purgeAbTestRows：
 * 没删成的 Ptengine 记录排后台删除、排清理版本 B 的区块配置、删明细与修订）。
 * 不可逆，不进回收站。
 */
export async function deleteAbTest(ctx: Context, id: string, fingerprint: string, ui: Locale): Promise<void> {
  const plan = await deletePlan(ctx, id, ui);
  if (plan.blocking.length) blockedBy(plan.blocking);
  if (fingerprint !== plan.fingerprint) planChanged(plan);
  // Ptengine 那条先同步试一次（短超时）：成了就不再排后台任务；没成照常删 Kumi 这边，由彻底删除的钩子排后台删除
  if (plan.remote) {
    const row = await repo(AbTests).findOneBy({ id, workspaceId: ctx.workspaceId });
    if (row?.engageId) {
      const { engage } = await import("../integrations/ptengine/engage/index.ts");
      const okNow = await Promise.race([
        engage.remove({ ...ctx, trusted: false }, row, { ended: true }).then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((r) => setTimeout(() => r(false), 8_000).unref?.()),
      ]);
      if (okNow) await repo(AbTests).update({ id, workspaceId: ctx.workspaceId, engageId: row.engageId }, { engageId: null });
    }
  }
  const { purgeAsset } = await import("../assets/repo.ts");
  await purgeAsset({ ...ctx, trusted: false }, id);
  await audit(ctx, "ab_test.delete", id, { name: plan.name, remote: plan.remote, status: plan.status }).catch(() => undefined);
}

// ── 后台任务 ───────────────────────────────────────

async function actorOf(workspaceId: string, userId: string): Promise<Context | null> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { userId: true, role: true } });
  return m ? { workspaceId, userId, role: m.role as Context["role"] } : null;
}

async function failAt(row: AbTestRow, stage: AbEndStage, e: unknown, args: Record<string, unknown>): Promise<{ nextRunAt: null }> {
  log.warn("[abtests] 收尾停在一步", { workspaceId: row.workspaceId, id: row.id, stage, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
  await repo(AbTests).update({ id: row.id, workspaceId: row.workspaceId, stage }, { error: JSON.stringify(storedError(stage, e, args)), updatedAt: now() });
  return { nextRunAt: null };
}

/** 先记再做：把阶段推到下一步（条件写：状态与上一步都还是读到的那个、没有错误）；被别处改了返回 null */
async function advance(row: AbTestRow, status: AbTestStatus, stage: AbEndStage): Promise<AbTestRow | null> {
  if (row.stage === stage) return row;
  const r = await repo(AbTests)
    .createQueryBuilder()
    .update()
    .set({ stage, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status = :status AND stage = :from AND error IS NULL`, { id: row.id, ws: row.workspaceId, status, from: row.stage })
    .execute();
  return r.affected ? reread(row) : null;
}

/** 版本 B 写进页面草稿：在现在的草稿上按块重放（版本 B 的块换进去，原版草稿里别的没发布的改动留着）；已经写过（重放结果与草稿相同）就不写 */
async function writeDraftAs(actor: Context, pageId: string, base: string, target: string, label: string, origin: string, keepB: boolean): Promise<void> {
  const { withDraft, writeDraft } = await import("../landing-pages/service.ts");
  const { recordRevision } = await import("../modules/revisions.ts");
  for (let attempt = 0; attempt < 4; attempt++) {
    const page = await repo(LandingPages).findOneBy({ id: pageId, workspaceId: actor.workspaceId });
    if (!page) fail(404, "找不到资产，或资产不属于当前工作空间");
    const current = (await withDraft(page!)).draft;
    let next = target;
    if (keepB) {
      const { replayVariant } = await import("./align.ts");
      const { changedBlocks } = await import("./variant.ts");
      const keep = Object.fromEntries(changedBlocks(base, target).map((c) => [c.id, "keep_b" as const]));
      next = replayVariant(base, current, target, keep).source;
    }
    if (next === current) {
      // 上次写了草稿、还没记修订就崩了：补记一笔（快照 = 写之前的样子，就是 base），撤回才有依据
      const { ModuleRevisions } = await import("../db/entities.ts");
      if (!(await repo(ModuleRevisions).exists({ where: { workspaceId: actor.workspaceId, assetId: pageId, origin } }))) {
        await recordRevision(actor, { assetId: pageId, rev: page!.draftRev, label, source: "user", snapshot: base, origin }).catch((e) => log.warn("[abtests] 补记修订失败", { pageId, err: e instanceof Error ? e.message : String(e) }));
      }
      return;
    }
    try {
      const rev = await writeDraft(actor, pageId, page!.draftRev, next);
      await recordRevision(actor, { assetId: pageId, rev, label, source: "user", snapshot: current, origin });
      return;
    } catch (e) {
      // 草稿刚被别处保存（修订号过期）：按新的草稿再来一次
      if (e instanceof ApiError && e.code === "stale_rev" && attempt < 3) continue;
      throw e;
    }
  }
}

/** 推全把版本 B 写成的新版本：同一份源已经存过（崩溃后重做）就用那一版 */
async function promotedVersionOf(actor: Context, row: AbTestRow, source: string, note: string, ui: Locale): Promise<number> {
  const { putBlob } = await import("../blobs/store.ts");
  const ref = await putBlob(actor.workspaceId, source);
  const { MoreThan } = await import("typeorm");
  const { COMPILER_VERSION } = await import("../landing-pages/compile.ts");
  const have = await repo(LandingPageVersions).findOne({ where: { pageId: row.pageId, workspaceId: actor.workspaceId, sourceSha: ref.sha, version: MoreThan(row.baseVersion), compilerVersion: COMPILER_VERSION }, order: { version: "DESC" }, select: { pageId: true, version: true } });
  if (have) return have.version;
  const page = await repo(LandingPages).findOneBy({ id: row.pageId, workspaceId: actor.workspaceId });
  if (!page) fail(404, "找不到资产，或资产不属于当前工作空间");
  const { createVersion } = await import("../landing-pages/service.ts");
  const v = await createVersion(actor, page!, source, note.slice(0, 500));
  if (v.issues && JSON.parse(v.issues).some((i: { blocking?: boolean }) => i.blocking)) {
    const { blockerText } = await import("../landing-pages/compile.ts");
    const first = (JSON.parse(v.issues) as { rule: string; blocking?: boolean }[]).find((i) => i.blocking)!;
    fail(409, "版本 B 现在发布不了：{text}", { text: blockerText(ui, first.rule) }, { code: "abtest_changes_problem" });
  }
  return v.version;
}

/**
 * 过渡那一步（只是让还拿到旧成品的访客也看到版本 B）：除了鉴权与网络这类重试就会好的失败，一律跳过并记审计（两代都是）——
 * 5.0 上 Ptengine 不支持（CP-9）、不在新版名单、记录在 Ptengine 里被人改过、回 false……都不该挡住停记录。
 */
const RETRY_CODES = new Set(["ptengine_reconnect", "abtest_engage_forbidden", "abtest_engage_unavailable", "abtest_engage_busy", "abtest_login_required"]);
function transitionSkippable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return !RETRY_CODES.has(e.code ?? "") && e.status !== 401 && e.status !== 403 && e.status < 500 && e.status !== 429;
}

type StepOut = { wait: number; payload: Partial<Payload> } | void;

async function promoteStage(actor: Context, row: AbTestRow, stage: AbPromoteStage, p: Payload): Promise<StepOut> {
  const { engage } = await import("../integrations/ptengine/engage/index.ts");
  const { schedulerNow } = await import("../engine/scheduler.ts");
  const name = (await repo(Assets).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, name: true } }))?.name ?? row.id;
  switch (stage) {
    case "promote_write": {
      if (row.promotedVersion != null) return;
      const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedVersion: true, host: true } });
      if (!page || page.publishedVersion !== row.baseVersion || page.host !== "edge") fail(409, T.pageNotLive, undefined, { code: "abtest_page_not_live" });
      const { baseSourceOf } = await import("./service.ts");
      const { composeVariant, variantStored } = await import("./variant.ts");
      const base = await baseSourceOf(row);
      // 推全的那一版 = 对照组的外壳 + 版本 B 的区块（访客在版本 B 看到的就是它）
      const promoted = composeVariant(base, await variantStored(row));
      const label = translate(p.ui, T.promoteLabel, { name });
      const version = await promotedVersionOf(actor, row, promoted, label, p.ui);
      await writeDraftAs(actor, row.pageId, base, promoted, label, `abtest_promote:${row.id}`, true);
      await repo(AbTests).createQueryBuilder().update().set({ promotedVersion: version, updatedAt: now() }).where(`id = :id AND "workspaceId" = :ws AND status = 'promoting' AND stage = 'promote_write' AND "promotedVersion" IS NULL`, { id: row.id, ws: row.workspaceId }).execute();
      if ((await reread(row)).promotedVersion !== version) fail(409, T.busy, undefined, { code: "abtest_running_busy" });
      return;
    }
    case "promote_deploy": {
      const v = row.promotedVersion!;
      const { publishPage } = await import("../landing-pages/publish.ts");
      await publishPage(actor, row.pageId, { version: v, promote: { testId: row.id, version: v } }, p.ui);
      const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedVersion: true } });
      if (page?.publishedVersion !== v) fail(409, T.pageNotLive, undefined, { code: "abtest_page_not_live" });
      return;
    }
    case "promote_transition": {
      try {
        await engage.stopOthers(actor, row, "variant");
      } catch (e) {
        if (!transitionSkippable(e)) throw e;
        log.info("[abtests] 推全过渡跳过（CP-9）", { id: row.id, engageVersion: row.engageVersion, code: (e as ApiError).code });
        await audit(actor, "ab_test.promote_transition_skipped", row.id, { engageVersion: row.engageVersion, code: (e as ApiError).code }).catch(() => undefined);
      }
      return;
    }
    case "promote_settle": {
      const t = schedulerNow();
      if (!p.verifiedAt) {
        const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedUrl: true } });
        const html = page?.publishedUrl ? await liveFetch(page.publishedUrl).catch(() => "") : "";
        if (!hasMarker(html, row.promotedVersion!)) {
          if (p.waits + 1 >= READBACK_MAX) fail(502, T.notLiveYet, undefined, { code: "abtest_promote_not_live" });
          return { wait: t + readbackEveryMs(), payload: { waits: p.waits + 1 } };
        }
        p.verifiedAt = t;
      }
      if (t < p.verifiedAt + settleMs()) return { wait: p.verifiedAt + settleMs(), payload: { verifiedAt: p.verifiedAt, waits: 0 } };
      return;
    }
    case "promote_pause": {
      // 已经停了（上次停下了、回包丢了 / 有人在 Ptengine 里停了）就不再写
      const before = await engage.detail(actor, row);
      if (before.status === "PAUSE" || before.status === "DELETED") return;
      const r = await engage.pause(actor, row);
      if (r.status !== "PAUSE" && r.status !== "DELETED") fail(502, T.pausedNot, { status: r.status }, { code: "abtest_pause_unconfirmed" });
      return;
    }
    case "promote_record":
      return;
  }
}

/** 收尾做完：结论（record = 写进本体的背景记录）+ 状态转换，然后本体对象、报告缓存跟上 */
async function conclude(actor: Context, row: AbTestRow, p: Payload, to: "promoted" | "kept"): Promise<AbConclusion> {
  const numbers = p.numbers ?? (await resultNumbers(actor, row.id, p.ui));
  const { learningOf, conclusionKindOf } = await import("./learning.ts");
  const record = await learningOf({ ...row, endedAt: row.endedAt ?? p.confirmedAt ?? now() }, numbers, to, p.ui);
  return { kind: conclusionKindOf(numbers), note: null, by: p.by, at: now(), record };
}

async function afterEnd(workspaceId: string, id: string, ui: Locale): Promise<void> {
  const { invalidateLiveScope } = await import("../ontology/live-cache.ts");
  await invalidateLiveScope(workspaceId, `ab:${id}`).catch(() => undefined);
  const O = await import("./ontology.ts");
  await O.writeTestObjectNow(workspaceId, id, ui).catch(() => undefined);
  await O.scheduleAbDaily(workspaceId, id, { soon: true }).catch((e) => log.warn("[abtests] 排日成绩同步失败", { id, err: e instanceof Error ? e.message : String(e) }));
}

async function runPromote(sys: Context, key: string, p: Payload, signal: AbortSignal) {
  let row = await repo(AbTests).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || row.status !== "promoting" || row.error || !isPromoteStage(row.stage)) return { nextRunAt: null };
  const args = { numbers: p.numbers ?? null, confirmedAt: p.confirmedAt ?? null };
  const actor = await actorOf(sys.workspaceId, p.by);
  if (!actor) return failAt(row, row.stage, new ApiError(409, T.actorGone, { code: "abtest_publish_actor" }), args);
  for (const stage of AB_PROMOTE_STAGES.slice(AB_PROMOTE_STAGES.indexOf(row.stage as AbPromoteStage))) {
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    const next = await advance(row, "promoting", stage);
    if (!next) return { nextRunAt: null };
    row = next;
    try {
      if (stage === "promote_record") {
        const conclusion = await conclude(actor, row, p, "promoted");
        const { transitionAbTest } = await import("./service.ts");
        if (!(await transitionAbTest(sys.workspaceId, row.id, "promoting", "promoted", { stage: null, error: null, conclusion: JSON.stringify(conclusion), endedAt: p.confirmedAt ?? now() }))) return { nextRunAt: null };
        await audit(actor, "ab_test.promoted", row.id, { engageId: row.engageId, promotedVersion: row.promotedVersion, conclusion: conclusion.kind }).catch(() => undefined);
        await afterEnd(sys.workspaceId, row.id, p.ui);
        return { nextRunAt: null };
      }
      const out = await promoteStage(actor, row, stage, p);
      if (out) return { nextRunAt: out.wait, payload: { ...p, ...out.payload } };
      row = await reread(row);
    } catch (e) {
      if (signal.aborted) throw e;
      return failAt(row, stage, e, args);
    }
  }
  return { nextRunAt: null };
}

async function runKeep(sys: Context, key: string, p: Payload, signal: AbortSignal) {
  let row = await repo(AbTests).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || row.error || !isKeepStage(row.stage)) return { nextRunAt: null };
  const args = { numbers: p.numbers ?? null, confirmedAt: p.confirmedAt ?? null };
  const actor = await actorOf(sys.workspaceId, p.by);
  if (row.status === "running" && row.stage === "keep_pause") {
    if (!actor) return failAt(row, "keep_pause", new ApiError(409, T.actorGone, { code: "abtest_publish_actor" }), args);
    try {
      const { engage } = await import("../integrations/ptengine/engage/index.ts");
      const before = await engage.detail(actor, row);
      if (before.status !== "PAUSE" && before.status !== "DELETED") {
        const r = await engage.pause(actor, row);
        if (r.status !== "PAUSE" && r.status !== "DELETED") fail(502, T.pausedNot, { status: r.status }, { code: "abtest_pause_unconfirmed" });
      }
    } catch (e) {
      if (signal.aborted) throw e;
      return failAt(row, "keep_pause", e, args);
    }
    const { transitionAbTest } = await import("./service.ts");
    // 测试结束：让出这一页（页面解冻），之后的重新部署按单版编译
    if (!(await transitionAbTest(sys.workspaceId, row.id, "running", "kept", { stage: "keep_redeploy", error: null, endedAt: p.confirmedAt ?? now() }))) return { nextRunAt: null };
    row = await reread(row);
    await audit(actor, "ab_test.kept", row.id, { engageId: row.engageId }).catch(() => undefined);
  }
  if (row.status !== "kept") return { nextRunAt: null };
  if (row.stage === "keep_redeploy") {
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    try {
      const { redeployLive } = await import("../landing-pages/publish.ts");
      await redeployLive(actor ?? { ...sys }, row.pageId, p.ui);
    } catch (e) {
      if (signal.aborted) throw e;
      return failAt(row, "keep_redeploy", e, args);
    }
    const next = await advance(row, "kept", "keep_record");
    if (!next) return { nextRunAt: null };
    row = next;
  }
  if (row.stage !== "keep_record") return { nextRunAt: null };
  try {
    const conclusion = await conclude(actor ?? { ...sys }, row, p, "kept");
    await repo(AbTests).update({ id: row.id, workspaceId: row.workspaceId, status: "kept", stage: "keep_record" }, { stage: null, error: null, conclusion: JSON.stringify(conclusion), updatedAt: now() });
  } catch (e) {
    if (signal.aborted) throw e;
    return failAt(row, "keep_record", e, args);
  }
  await afterEnd(sys.workspaceId, row.id, p.ui);
  return { nextRunAt: null };
}

async function runUndo(sys: Context, key: string, p: Payload, signal: AbortSignal) {
  let row = await repo(AbTests).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || row.status !== "promoted" || row.error || !isUndoStage(row.stage)) return { nextRunAt: null };
  const actor = await actorOf(sys.workspaceId, p.by);
  if (!actor) return failAt(row, row.stage, new ApiError(409, T.actorGone, { code: "abtest_publish_actor" }), {});
  if (row.stage === "undo_write") {
    try {
      // 确认之后页面又发布过：不撤（会把之后的改动也撤掉）
      const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedVersion: true } });
      if (page?.publishedVersion !== row.promotedVersion) fail(409, T.undoPageChanged, { now: page?.publishedVersion ?? "—", version: row.baseVersion }, { code: "abtest_undo_page_changed" });
      const { versionSource } = await import("../landing-pages/service.ts");
      const ver = async (version: number) => {
        const v = await repo(LandingPageVersions).findOneBy({ pageId: row!.pageId, version, workspaceId: row!.workspaceId });
        if (!v) fail(404, "找不到这个测试的基线版本", undefined, { code: "abtest_not_found" });
        return versionSource(v!);
      };
      const original = await ver(row.baseVersion);
      const promoted = await ver(row.promotedVersion!);
      // 草稿按块重放：推全改了的块换回原版的，推全之后在草稿里做的别的改动留着
      await writeDraftAs(actor, row.pageId, promoted, original, translate(p.ui, T.undoLabel, { version: row.baseVersion }), `abtest_unpromote:${row.id}`, true);
    } catch (e) {
      if (signal.aborted) throw e;
      return failAt(row, "undo_write", e, {});
    }
    const next = await advance(row, "promoted", "undo_deploy");
    if (!next) return { nextRunAt: null };
    row = next;
  }
  if (signal.aborted) throw signal.reason ?? new Error("aborted");
  try {
    // 重新发布前再核对一次：线上仍是推全那一版（或上次已经发布了原版、回包丢了）才发
    const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedVersion: true } });
    if (page?.publishedVersion !== row.promotedVersion && page?.publishedVersion !== row.baseVersion) fail(409, T.undoPageChanged, { now: page?.publishedVersion ?? "—", version: row.baseVersion }, { code: "abtest_undo_page_changed" });
    const { publishPage } = await import("../landing-pages/publish.ts");
    await publishPage(actor, row.pageId, { version: row.baseVersion }, p.ui);
  } catch (e) {
    if (signal.aborted) throw e;
    return failAt(row, "undo_deploy", e, {});
  }
  await repo(AbTests).update({ id: row.id, workspaceId: row.workspaceId, status: "promoted", stage: "undo_deploy" }, { stage: null, error: null, undoneAt: now(), updatedAt: now() });
  await audit(actor, "ab_test.promote_undone", row.id, { originalVersion: row.baseVersion, promotedVersion: row.promotedVersion }).catch(() => undefined);
  await afterEnd(sys.workspaceId, row.id, p.ui);
  return { nextRunAt: null };
}

/** 登记后台任务 lp_abtest_promote（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerAbTestPromoteJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(PROMOTE_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      if (!p) return { nextRunAt: null };
      return p.action === "promote" ? runPromote(sys, job.key, p, o.signal) : p.action === "keep" ? runKeep(sys, job.key, p, o.signal) : runUndo(sys, job.key, p, o.signal);
    },
  });
}

/** 这个测试的收尾任务还在不在（测试 / 界面用） */
export async function promoteJobOf(workspaceId: string, id: string) {
  return repo(ScheduledJobs).findOne({ where: { workspaceId, kind: PROMOTE_JOB, key: id } });
}
