/**
 * 发布 A/B 测试（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 22；设计 §4.2、§4.6；检查点 CP-8、CP-11、CP-15）。契约见 shared/abtests/publish.ts。
 *
 * - 发布确认卡（publishPlan）：界面的发布对话框与 Agent 的 abtest_publish（tc.forced：Solo、免确认名单都不放行）是同一份数据——页面会按两个版本的并集重新发布一次、
 *   测试在哪个 Ptengine 档案发布、真实访客按什么比例分到两个版本、改了哪几块、目标绑哪个 Ptengine 目标、提醒与阻止项。卡上内容的指纹在确认时带回，变了就不按旧卡发布。
 * - 编排（后台任务 lp_abtest_publish，键 = 测试 id；认领、心跳、崩溃接手由 scheduled_jobs 负责，另一个节点接着跑）：
 *   deploy → changes → create → verify → goal → publish，现在做到哪一步记在 ab_tests.stage 上（先记再做，崩溃后从这一步重做，每一步都幂等）：
 *     deploy  redeployLive（测试已进入发布中，自动按并集编译：原版正文逐字不动，只多了版本 B 要用的样式、图片、组件脚本；head 最前面是档案的追踪代码）；
 *     changes abTestChangeList（对照组 = 线上版本；页面在发布中冻结、版本 B 锁定，结果与确认卡上的一致）；
 *     create  engageId 已记在行上就跳过；否则先按幂等键问 Ptengine 建没建成（超时 / 进程中断后找回），没有才建，建成后条件写进行（status = publishing 且 engageId 为空）；
 *             Ptengine 还在建（5.0 ASSEMBLE_IN_PROGRESS / 状态 pending）就 5 秒后再看，最多等一分钟；
 *     verify  回读版本 B 的改动条数；对不上先换一次改动（engage.updateChanges），还对不上停在这一步（readback mismatch，不发布）；
 *     goal    回读绑定的目标；没绑上补写一次（engage.bindGoals），还没有停在这一步；
 *     publish Ptengine 里已经在投放（上次发布成功、回包丢了）就跳过，否则 publishEngageV4；最后 publishing → running。
 *   任一步失败：停在那一步，错误（错误码、源文案与参数，界面按语言翻译）记在行上，任务结束，等人「重试」（从这一步接着做）或「放弃发布」。
 *   中途失败不留半成品：页面已经按并集部署、测试没发布时，访客看到的就是原版（并集只多样式与脚本，Ptengine 没有下发改动）；重试按幂等键不会重复建草稿。
 * - 放弃发布（discardPublish，同一个后台任务 action = discard）：删掉 Ptengine 里的草稿（建过的话；engage.remove 经内部写门禁）→ 测试回到草稿（清掉 engageId 与幂等键）
 *   → 按单版重新部署（测试不再是进入发布的状态，并集自动撤掉，产物与没有测试时逐字节一致）。重新部署没成功时测试已是草稿、记着 discard_redeploy 的错误，可以再点一次。
 * - 幂等键 = 测试 id + 版本 B 修订号 + 这次发布的编号：放弃之后再发布是新的一次（Ptengine 里删掉的记录是软删除，4.0 同一个 id 再建会撞主键、5.0 同一个键会重放到删掉的那条）。
 * - 「开始发布」与「同一时刻发布原版新版本」：transitionAbTest（draft → publishing）在同一个事务里锁住页面行、核对线上版本还是测试的对照组；
 *   publish.ts markPublished 也先锁页面行再核对没有进入发布的测试——两边串行，不会出现「测试进入发布、对照组却已不是线上那一版」。
 * 权限：编辑者以上、对页面 edit、对档案 edit；要登录使用（Ptengine 5.0 的写不收 API Key）。开关 PTENGINE_ABTEST_WRITE 关着时确认卡就写明发布不了。
 */
import { createHash, randomBytes } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { AbTests, Assets, LandingPages, LandingPageVersions, Memberships, ScheduledJobs, type AbTestRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { AB_DEFAULT_WIN_RULE, settingsOfRow, trafficProblem, type AbTestStatus } from "../../shared/abtests/schema.ts";
import { summaryLines } from "../../shared/abtests/diff.ts";
import { AB_DISCARD_STAGES, AB_PUBLISH_STAGES, isPublishStage, problemText, type AbDiscardStage, type AbGoalBinding, type AbPublishBlock, type AbPublishPlan, type AbPublishProgress, type AbPublishStage } from "../../shared/abtests/publish.ts";
import type { AbTestError } from "../../shared/abtests/api.ts";

export const PUBLISH_JOB = "lp_abtest_publish";
const JOB_TIMEOUT_MS = 5 * 60_000;
/** Ptengine 还在建记录时多久再看一次、最多看几次（约一分钟） */
const BUSY_RETRY_MS = 5_000;
const BUSY_MAX_WAITS = 12;

type Payload = { v: 1; by: string; ui: Locale; action: "publish" | "discard"; seq: number; waits: number };
/** 同一个任务种类也跑测试中的改流量 / 停止（server/abtests/running.ts；键都是测试 id，同一个测试的这些操作串行） */
type AnyPayload = Payload | import("./running.ts").RunningPayload;
const parsePayload = (raw: string | null | undefined): AnyPayload | null => {
  try {
    const p = JSON.parse(String(raw ?? "")) as AnyPayload;
    return p && p.v === 1 && (p.action === "publish" || p.action === "discard" || p.action === "traffic" || p.action === "stop") && typeof p.by === "string" ? p : null;
  } catch {
    return null;
  }
};

/** 行上记的错误：错误码、源文案与参数（看的人按自己的语言翻译）、哪一步、什么时候 */
type StoredError = { stage: string | null; code: string; source: string; params?: Params; at: number; details?: Record<string, unknown> };

async function requireEditor(ctx: Context): Promise<void> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
}

const T = {
  writeOff: msg("Kumi 发布 A/B 测试到 Ptengine 还没有打开"),
  apiKey: msg("发布 A/B 测试要登录 Kumi 使用（不接受 API Key）"),
  notDraft: msg("这个 A/B 测试已经发布过了"),
  busy: msg("这个 A/B 测试正在发布，等这一次做完"),
  profileChanged: msg("页面所在域名现在绑的是另一个 Ptengine 档案，和建测试时的「{name}」不一样：删掉这个测试重新建"),
  engageChanged: msg("档案「{name}」能用的 A/B 测试发布方式变了（Ptengine 新版发布名单有调整）：删掉这个测试重新建"),
  profileNoEdit: msg("你对 Ptengine 档案「{name}」没有编辑权限：请档案的所有者共享编辑权限，或请有权限的人发布"),
  traffic: msg("两个版本的流量合计必须是 100%"),
  baseOutdated: msg("原版已经发布了新版本，这个 A/B 测试还在和旧的线上版本比：先把版本 B 对齐到新的线上版本"),
  variantIssue: msg("版本 B：{text}"),
  goalsUnavailable: msg("这次没能读到档案「{name}」的转化目标，稍后重试"),
  reconnect: msg("档案「{profile}」需要重新连接，暂时不能发布 A/B 测试"),
  notLive: msg("页面现在不在线上，或线上已经不是测试的原版：A/B 测试没有发布"),
  actorGone: msg("发起发布的人已经不在工作空间里了：请有编辑权限的人重新发布"),
  changesProblem: msg("版本 B 现在发布不了：{text}"),
  readback: msg("Ptengine 里版本 B 的改动只有 {got} 条，Kumi 写的是 {expected} 条：没有发布，稍后重试"),
  goalUnbound: msg("Ptengine 里的测试没有绑上转化目标「{name}」：没有发布，稍后重试"),
  stillBuilding: msg("Ptengine 一直没建好这个 A/B 测试的记录：稍后重试"),
  failedUnknown: msg("这一步没有完成，稍后重试"),
  deployFailed: msg("页面这次没能重新部署（发布服务暂时没有完成），稍后重试"),
  warnUnpublished: msg("原版有还没发布的改动：测试的原版是线上第 {v} 版，草稿里没发布的改动不会进测试"),
  warnHypothesis: msg("还没写假设：测完回看结论时用得上"),
  warnFlicker: msg("防闪烁关着：访客可能先看到原版、再跳成版本 B"),
  warnWinRate: msg("胜率门槛低于 {n}%：判出的胜者更可能只是偶然"),
  warnPlan: msg("这次没能确认档案的套餐：套餐不含 A/B 测试时 Ptengine 会拒绝发布"),
  variantName: msg("版本 B"),
  planChanged: msg("确认卡上的内容变了（版本 B、设置、档案或目标刚被改过）：请重新看一遍再发布"),
  blocked: msg("还不能发布这个 A/B 测试：{items}"),
  notFailed: msg("这个 A/B 测试现在没有失败的发布，不用重试"),
  cannotDiscard: msg("现在不能放弃发布：只有发布失败、停在某一步时才能放弃"),
};

/** 前提不满足的原因（与界面 PrereqDialog 同一组说法；确认卡上一句话） */
const PREREQ = {
  abtest_not_on_domain: msg("页面现在不在可以测试的域名上：先把页面发布到绑了 Ptengine 档案的域名"),
  abtest_no_profile: msg("页面所在的域名还没归到 Ptengine 档案（或档案没有共享给你）"),
  abtest_awaiting_registration: msg("档案「{profile}」还没开始采集页面所在的域名：等 Ptengine 登记好"),
  abtest_profile_reconnect: T.reconnect,
  abtest_plan_excludes_ab: msg("档案「{profile}」的 Ptengine 套餐不含 A/B 测试：升级后回到这里再发布"),
  abtest_profile_cannot_publish: msg("这个档案还不能发布 A/B 测试"),
};
const prereqSource = (code: string, _reason: string | null): string => PREREQ[code as keyof typeof PREREQ] ?? PREREQ.abtest_profile_cannot_publish;

const storedError = (stage: string | null, e: unknown): StoredError => {
  if (e instanceof ApiError) return { stage, code: e.code ?? `http_${e.status}`, source: e.source, ...(e.params ? { params: e.params } : {}), at: now(), ...(e.details ? { details: e.details } : {}) };
  // 不是 ApiError（发布服务、对象存储这类下游的异常）：按步骤给一句人话，不把底层报错原文给人看
  return { stage, code: "error", source: stage === "deploy" || stage === "discard_redeploy" ? T.deployFailed : T.failedUnknown, at: now() };
};

/** 行上的错误 → 视图（按看的人的语言） */
export function errorView(raw: string | null, ui: Locale): AbTestError | null {
  if (!raw) return null;
  try {
    const e = JSON.parse(raw) as Partial<StoredError> & { message?: string };
    if (!e || typeof e.code !== "string") return null;
    const message = typeof e.source === "string" ? translate(ui, e.source, e.params) : String(e.message ?? "");
    return { stage: e.stage ?? null, code: e.code, message, at: Number(e.at) || 0 };
  } catch {
    return null;
  }
}

/** 测试视图里的发布进度（发布中 / 放弃发布的最后一步还没做完时；别的时候 null） */
export function progressOf(row: Pick<AbTestRow, "status" | "stage" | "error">, ui: Locale): AbPublishProgress | null {
  const discarding = (AB_DISCARD_STAGES as readonly string[]).includes(row.stage ?? "");
  if (row.status !== "publishing" && !(row.status === "draft" && discarding)) return null;
  const order: readonly (AbPublishStage | AbDiscardStage)[] = discarding ? AB_DISCARD_STAGES : AB_PUBLISH_STAGES;
  const stage = (order as readonly string[]).includes(row.stage ?? "") ? (row.stage as AbPublishStage | AbDiscardStage) : order[0]!;
  const err = errorView(row.error, ui);
  return {
    action: discarding ? "discard" : "publish",
    stage,
    done: order.slice(0, order.indexOf(stage)),
    failed: err ? { stage, code: err.code, message: err.message, liveInPtengine: engageLiveOf(row.error) } : null,
    running: !err,
  };
}

/** 停在「发布」这一步时 Ptengine 里是不是其实已经在投放（失败时读过一次详情，记在错误的 details 上） */
function engageLiveOf(raw: string | null): boolean {
  try {
    return (JSON.parse(raw ?? "null") as { details?: { engageLive?: unknown } } | null)?.details?.engageLive === true;
  } catch {
    return false;
  }
}

// ── 确认卡 ─────────────────────────────────────────

type PlanInternals = { row: AbTestRow; plan: AbPublishPlan; changes: unknown[]; binding: AbGoalBinding | null; name: string };

/**
 * 发布确认卡（与发布前检查同一套）：草稿 → 这次发布；发布失败停在某一步 → 接着做（resumeFrom）。别的状态拒绝（409 abtest_not_draft / abtest_publishing）。
 * 阻止项写在 blocking 里（不抛）：调用方决定怎么给人看（界面不放发布按钮；Agent 不出确认卡、原因交给模型）。
 */
export async function publishPlan(ctx: Context, id: string, ui: Locale): Promise<AbPublishPlan> {
  return (await planOf(ctx, id, ui)).plan;
}

async function planOf(ctx: Context, id: string, ui: Locale): Promise<PlanInternals> {
  await requireEditor(ctx);
  const { loadAbTest, baseSourceOf } = await import("./service.ts");
  const { asset, row } = await loadAbTest(ctx, id, "edit");
  const failed = row.status === "publishing" && !!row.error && isPublishStage(row.stage);
  if (row.status === "publishing" && !failed) fail(409, T.busy, undefined, { code: "abtest_publishing", details: { stage: row.stage } });
  if (row.status !== "draft" && !failed) fail(409, T.notDraft, undefined, { code: "abtest_not_draft", details: { status: row.status } });
  const { loadPage } = await import("../landing-pages/service.ts");
  const { asset: pageAsset, row: page } = await loadPage(ctx, row.pageId, "edit");
  const settings = settingsOfRow(row.settings, row.engageVersion);
  const blocking: AbPublishBlock[] = [];
  const warnings: string[] = [];
  const block = (code: string, source: string, params?: Params, details?: Record<string, unknown>) => blocking.push({ code, text: translate(ui, source, params), ...(details ? { details } : {}) });
  const profAsset = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
  const profileName = profAsset?.name ?? row.sid;
  if (ctx.apiKeyId) block("abtest_login_required", T.apiKey);
  const { abtestWriteEnabled } = await import("../integrations/ptengine/proxy.ts");
  if (!abtestWriteEnabled()) block("ptengine_abtest_write_off", T.writeOff);
  // 前提（页面在档案域名上、档案连接正常、套餐、能发布）与建测试时同一套；发布中的测试（失败重试）页面冻结着，照样核对
  const { abTestPrereq } = await import("./prereq.ts");
  const prereq = await abTestPrereq(ctx, row.pageId);
  if (!prereq.ok && prereq.code === "abtest_plan_unchecked") warnings.push(translate(ui, T.warnPlan));
  else if (!prereq.ok) {
    block(prereq.code!, prereqSource(prereq.code!, prereq.reason), { profile: prereq.profile?.name ?? profileName }, { prereq });
  } else {
    if (prereq.profile && prereq.profile.id !== row.profileAssetId) block("abtest_profile_changed", T.profileChanged, { name: profileName });
    else if (prereq.engageVersion && prereq.engageVersion !== row.engageVersion) block("abtest_engage_version_changed", T.engageChanged, { name: profileName });
  }
  // 写 Ptengine 要对档案有编辑权限（适配器每次写还会再核）
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const prof = await loadProfile(ctx, row.profileAssetId, "edit").catch((e) => {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null;
    throw e;
  });
  if (!prof) block("abtest_profile_no_edit", T.profileNoEdit, { name: profileName });
  if (trafficProblem(settings.traffic)) block("abtest_traffic_sum", T.traffic);
  // 改动清单（对照组必须还是线上那一版）
  const { abTestChangeList } = await import("./diff.ts");
  let list: Awaited<ReturnType<typeof abTestChangeList>> | null = null;
  try {
    list = await abTestChangeList(ctx, row);
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "abtest_base_outdated")) throw e;
    block("abtest_base_outdated", T.baseOutdated, undefined, e.details);
  }
  if (list) {
    for (const p of list.problems) blocking.push({ code: "abtest_changes_problem", text: problemText(p, ui), details: { problem: p } });
    const { blockerText } = await import("../landing-pages/compile.ts");
    for (const rule of [...new Set(list.issues.map((i) => i.rule))]) block("abtest_variant_blocked", T.variantIssue, { text: blockerText(ui, rule) }, { rule });
  }
  // 转化目标（CP-8）：按页面目标对应的 ptengine.track 事件找档案里的目标；没有时让人从档案已有的目标里选；都没有就拦下
  let binding: AbGoalBinding | null = null;
  let goalLabel: string | null = null;
  if (prof) {
    const G = await import("./goals.ts");
    try {
      const goals = await G.catalogGoals(ctx, prof, row.engageVersion as "v5" | "v4");
      const { core } = await import("../landing-pages/core.ts");
      const { composeVariant, variantStored } = await import("./variant.ts");
      const base = await baseSourceOf(row);
      const r = G.resolveGoal(settings.goal, goals, { engageVersion: row.engageVersion as "v5" | "v4", profileName, base: core.parse(base), variant: core.parse(composeVariant(base, await variantStored(row))), ui });
      if ("binding" in r) binding = r.binding;
      else {
        goalLabel = r.label;
        block(r.block.code, r.block.source, r.block.params, r.block.details);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "ptengine_reconnect") block("abtest_profile_reconnect", T.reconnect, { profile: profileName });
      else if (e instanceof ApiError && e.code === "abtest_goals_unavailable") block("abtest_goals_unavailable", T.goalsUnavailable, { name: profileName });
      else throw e;
    }
  }
  // 提醒（不挡发布）
  const live = await repo(LandingPageVersions).findOne({ where: { pageId: page.id, version: row.baseVersion, workspaceId: ctx.workspaceId }, select: { pageId: true, version: true, sourceSha: true } });
  if (live && live.sourceSha !== page.draftSha) warnings.push(translate(ui, T.warnUnpublished, { v: row.baseVersion }));
  if (!settings.hypothesis.trim()) warnings.push(translate(ui, T.warnHypothesis));
  if (!settings.antiFlicker) warnings.push(translate(ui, T.warnFlicker));
  if (settings.winRule.minWinRate < AB_DEFAULT_WIN_RULE.minWinRate) warnings.push(translate(ui, T.warnWinRate, { n: AB_DEFAULT_WIN_RULE.minWinRate }));
  const changes = list?.changes ?? [];
  const resumeFrom = failed ? (row.stage as AbPublishStage) : null;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([row.id, row.variantDraftRev, row.baseVersion, settings, row.profileAssetId, row.engageVersion, createHash("sha256").update(JSON.stringify(changes)).digest("hex"), binding?.ptengine.id ?? null, resumeFrom, asset.name]))
    .digest("hex")
    .slice(0, 32);
  const plan: AbPublishPlan = {
    testId: row.id,
    name: asset.name,
    pageId: page.id,
    pageName: pageAsset.name,
    url: page.publishedUrl,
    profile: { id: row.profileAssetId, name: profileName, sid: row.sid },
    engageVersion: row.engageVersion as AbPublishPlan["engageVersion"],
    traffic: { ...settings.traffic },
    antiFlicker: settings.antiFlicker,
    goal: binding,
    goalLabel: binding?.label ?? goalLabel,
    summary: list ? summaryLines(list.entries, ui) : [],
    changeCount: list?.entries.length ?? 0,
    warnings,
    blocking,
    resumeFrom,
    fingerprint,
  };
  return { row, plan, changes, binding, name: asset.name };
}

// ── 开始 / 重试 / 放弃 ──────────────────────────────

async function queue(workspaceId: string, id: string, p: Omit<Payload, "v" | "seq" | "waits">): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, PUBLISH_JOB, id, schedulerNow(), { v: 1, ...p, seq: now(), waits: 0 } satisfies Payload);
  kickScheduler();
}

/**
 * 确认后开始发布（界面的发布对话框 / Agent 的确认卡确认之后）：fingerprint = 确认卡上的指纹（期间内容变了 409 abtest_plan_changed，带新的确认卡）。
 * 草稿 → 发布中（锁页面行 + 核对线上版本，见文件头）并排后台任务；发布失败停在某一步时 = 从那一步接着做。
 */
export async function startPublish(ctx: Context, id: string, fingerprint: string, ui: Locale): Promise<void> {
  const { row, plan, name } = await planOf(ctx, id, ui);
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "abtest_login_required" });
  if (plan.blocking.length) fail(409, T.blocked, { items: plan.blocking.map((b) => b.text).join("；") }, { code: "abtest_publish_blocked", details: { blocking: plan.blocking } });
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "abtest_plan_changed", details: { plan } });
  const S = await import("./service.ts");
  if (row.status === "draft") {
    const idemKey = `${row.id}.${row.variantDraftRev}.${randomBytes(4).toString("hex")}`;
    // 状态转换绑定确认卡：版本 B 修订号、设置、测试名都还是卡上那一份才转（与写版本 B / 改设置互斥）；幂等键用确认时的修订号
    const ok = await S.transitionAbTest(ctx.workspaceId, row.id, "draft", "publishing", { stage: "deploy", error: null, idemKey }, { variantRev: row.variantDraftRev, settings: row.settings, name });
    if (!ok) {
      const cur = await repo(AbTests).findOneBy({ id: row.id, workspaceId: ctx.workspaceId });
      const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedVersion: true } });
      if (cur?.status === "draft" && page && page.publishedVersion !== cur.baseVersion) fail(409, T.baseOutdated, undefined, { code: "abtest_base_outdated", details: { baseVersion: cur.baseVersion, publishedVersion: page.publishedVersion } });
      if (cur?.status === "draft") fail(409, T.planChanged, undefined, { code: "abtest_plan_changed", details: { plan: await publishPlan(ctx, row.id, ui) } });
      if (cur?.status === "publishing") fail(409, T.busy, undefined, { code: "abtest_publishing" });
      fail(409, T.notDraft, undefined, { code: "abtest_not_draft", details: { status: cur?.status ?? null } });
    }
  } else if (!(await S.noteAbTestStage(ctx.workspaceId, row.id, "publishing", row.stage, null))) fail(409, T.busy, undefined, { code: "abtest_publishing" });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "publish" });
  await audit(ctx, "ab_test.publish", row.id, { fingerprint, resumeFrom: plan.resumeFrom, engageVersion: row.engageVersion, sid: row.sid }).catch(() => undefined);
}

/** 「重试」：发布或放弃发布停在某一步失败了，从那一步接着做（发布已经人确认过；放弃发布不用确认） */
export async function retryPublish(ctx: Context, id: string, ui: Locale): Promise<void> {
  await requireEditor(ctx);
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "abtest_login_required" });
  const { loadAbTest, noteAbTestStage } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "edit");
  const p = progressOf(row, ui);
  if (!p?.failed) fail(409, T.notFailed, undefined, { code: "abtest_not_failed" });
  if (!(await noteAbTestStage(ctx.workspaceId, row.id, row.status as AbTestStatus, row.stage, null))) fail(409, T.busy, undefined, { code: "abtest_publishing" });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: p!.action });
  await audit(ctx, "ab_test.publish_retry", row.id, { action: p!.action, stage: p!.stage }).catch(() => undefined);
}

/**
 * 放弃发布：只在发布停在某一步失败时（还在跑的不能半路放弃）；或放弃之后页面没能恢复成单版（再点一次接着恢复）。
 * 删掉 Ptengine 里的草稿（建过的话）→ 测试回到草稿 → 页面按单版重新部署。
 */
export async function discardPublish(ctx: Context, id: string, ui: Locale): Promise<void> {
  await requireEditor(ctx);
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "abtest_login_required" });
  const { loadAbTest, noteAbTestStage } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "edit");
  const p = progressOf(row, ui);
  const ok = !!p?.failed && !p.failed.liveInPtengine && (p.action === "publish" || p.stage === "discard_delete" || p.stage === "discard_redeploy");
  if (!ok) fail(409, T.cannotDiscard, undefined, { code: "abtest_cannot_discard", details: { status: row.status, stage: row.stage } });
  const stage: AbDiscardStage = p!.action === "discard" ? (p!.stage as AbDiscardStage) : "discard_delete";
  if (!(await noteAbTestStage(ctx.workspaceId, row.id, row.status as AbTestStatus, stage, null))) fail(409, T.busy, undefined, { code: "abtest_publishing" });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "discard" });
  await audit(ctx, "ab_test.publish_discard", row.id, { stage: row.stage, engageId: row.engageId }).catch(() => undefined);
}

// ── 后台任务 ───────────────────────────────────────

/** 以发起的人的身份做事（按他此刻在工作空间里的角色）；已经不在工作空间了返回 null */
async function actorOf(workspaceId: string, userId: string): Promise<Context | null> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { userId: true, role: true } });
  return m ? { workspaceId, userId, role: m.role as Context["role"] } : null;
}

class Wait extends Error {}
/** Ptengine 还在建：稍后再看（不是失败） */
const isBusy = (e: unknown) => e instanceof ApiError && e.code === "abtest_engage_busy";

const reread = async (r: AbTestRow): Promise<AbTestRow> => (await repo(AbTests).findOneBy({ id: r.id, workspaceId: r.workspaceId })) ?? r;

/** 建成后把 Ptengine 记录 id 记进行（只在还在发布中、还没记过时）；别处已经记了别的 id → 记录对不上 */
async function setEngageId(row: AbTestRow, engageId: string): Promise<AbTestRow> {
  await repo(AbTests).createQueryBuilder().update().set({ engageId, updatedAt: now() }).where(`id = :id AND "workspaceId" = :ws AND status = 'publishing' AND "engageId" IS NULL`, { id: row.id, ws: row.workspaceId }).execute();
  const cur = await reread(row);
  if (cur.engageId !== engageId) {
    const { engageMismatch } = await import("../integrations/ptengine/engage/common.ts");
    throw engageMismatch("asset_record");
  }
  return cur;
}

/** 发布的一步（row 是最新的行；返回最新的行） */
async function runStage(actor: Context, row: AbTestRow, stage: AbPublishStage, ui: Locale): Promise<AbTestRow> {
  const { engage } = await import("../integrations/ptengine/engage/index.ts");
  const settings = settingsOfRow(row.settings, row.engageVersion);
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedVersion: true, publishedUrl: true, host: true } });
  if (!page || page.publishedVersion !== row.baseVersion || page.host !== "edge" || !page.publishedUrl) fail(409, T.notLive, undefined, { code: "abtest_page_not_live" });
  const changeList = async () => {
    const { abTestChangeList } = await import("./diff.ts");
    const list = await abTestChangeList(actor, row);
    const first = list.problems[0] ? problemText(list.problems[0], ui) : list.issues[0] ? (await import("../landing-pages/compile.ts")).blockerText(ui, list.issues[0].rule) : null;
    if (first) fail(409, T.changesProblem, { text: first }, { code: "abtest_changes_problem" });
    return list;
  };
  const goalOf = async () => {
    const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
    const prof = await loadProfile(actor, row.profileAssetId, "edit");
    const G = await import("./goals.ts");
    const { core } = await import("../landing-pages/core.ts");
    const { composeVariant, variantStored } = await import("./variant.ts");
    const { baseSourceOf } = await import("./service.ts");
    const base = await baseSourceOf(row);
    const r = G.resolveGoal(settings.goal, await G.catalogGoals(actor, prof, row.engageVersion as "v5" | "v4"), { engageVersion: row.engageVersion as "v5" | "v4", profileName: prof.asset.name, base: core.parse(base), variant: core.parse(composeVariant(base, await variantStored(row))), ui });
    if ("block" in r) fail(409, r.block.source, r.block.params, { code: r.block.code });
    return (r as { binding: AbGoalBinding }).binding;
  };
  const variantOf = (d: { versions: { control: boolean; changes: unknown[] }[] }) => d.versions.find((v) => !v.control);
  switch (stage) {
    case "deploy": {
      const { redeployLive } = await import("../landing-pages/publish.ts");
      await redeployLive(actor, row.pageId, ui);
      return row;
    }
    case "changes":
      await changeList();
      return row;
    case "create": {
      if (row.engageId) return row;
      if (!row.idemKey) fail(409, T.failedUnknown, undefined, { code: "abtest_idem_missing" });
      const st = await engage.status(actor, row, row.idemKey!);
      if (st.state === "done") return setEngageId(row, st.engageId);
      if (st.state === "pending") throw new Wait();
      const list = await changeList();
      const goal = await goalOf();
      const name = (await repo(Assets).findOne({ where: { id: row.id, workspaceId: row.workspaceId }, select: { id: true, name: true } }))?.name ?? row.id;
      const made = await engage.create(actor, row, {
        name,
        hypothesis: settings.hypothesis,
        baseUrl: page!.publishedUrl!,
        variantName: translate(ui, T.variantName),
        changes: list.changes,
        rates: { control: settings.traffic.control / 100, variant: settings.traffic.b / 100 },
        goals: [{ id: goal.ptengine.id, source: goal.ptengine.source }],
        antiFlicker: settings.antiFlicker,
        winRule: { confidence: settings.winRule.minWinRate, days: settings.winRule.minDays },
        idemKey: row.idemKey!,
      });
      return setEngageId(row, made.engageId);
    }
    case "verify": {
      const list = await changeList();
      let d = await engage.detail(actor, row);
      if (d.status !== "DRAFT") return row;
      if ((variantOf(d)?.changes.length ?? -1) === list.changes.length) return row;
      // 对不上（重放的草稿、Ptengine 吞了改动）：先换一次改动，再读
      await engage.updateChanges(actor, row, list.changes);
      d = await engage.detail(actor, row);
      const got = variantOf(d)?.changes.length ?? 0;
      if (got !== list.changes.length) fail(409, T.readback, { got, expected: list.changes.length }, { code: "abtest_readback_mismatch", details: { got, expected: list.changes.length } });
      return row;
    }
    case "goal": {
      let d = await engage.detail(actor, row);
      if (d.status !== "DRAFT") return row;
      const goal = await goalOf();
      if (d.goals.includes(goal.ptengine.id)) return row;
      await engage.bindGoals(actor, row, [{ id: goal.ptengine.id, source: goal.ptengine.source }]);
      d = await engage.detail(actor, row);
      if (!d.goals.includes(goal.ptengine.id)) fail(409, T.goalUnbound, { name: goal.ptengine.name || goal.ptengine.id }, { code: "abtest_goal_unbound" });
      return row;
    }
    case "publish": {
      const d = await engage.detail(actor, row);
      if (d.status === "RUNNING" || d.status === "SCHEDULED") return row;
      await engage.publish(actor, row);
      return row;
    }
  }
}

async function runPublish(sys: Context, key: string, p: Payload, signal: AbortSignal): Promise<{ nextRunAt: number | null; payload?: unknown }> {
  const S = await import("./service.ts");
  let row = await repo(AbTests).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || row.status !== "publishing" || row.error) return { nextRunAt: null };
  const actor = await actorOf(sys.workspaceId, p.by);
  let stage: AbPublishStage = isPublishStage(row.stage) ? row.stage : "deploy";
  const failAt = async (e: unknown) => {
    log.warn("[abtests] 发布停在一步", { workspaceId: sys.workspaceId, id: row!.id, stage, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
    const err = storedError(stage, e);
    // 停在「发布」这一步：Ptengine 可能其实已经发布了（回包丢了 / 超时）——读一次详情记下，已在投放就只给「重试」（跳过发布进入测试中），不给放弃
    if (stage === "publish" && actor && row!.engageId) {
      const { engage } = await import("../integrations/ptengine/engage/index.ts");
      const live = await engage
        .detail(actor, row!)
        .then((d) => d.status === "RUNNING" || d.status === "SCHEDULED")
        .catch(() => false);
      if (live) err.details = { ...(err.details ?? {}), engageLive: true };
    }
    await S.noteAbTestStage(sys.workspaceId, row!.id, "publishing", stage, err);
    return { nextRunAt: null };
  };
  if (!actor) return failAt(new ApiError(409, T.actorGone, { code: "abtest_publish_actor" }));
  for (let i = AB_PUBLISH_STAGES.indexOf(stage); i < AB_PUBLISH_STAGES.length; i++) {
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    stage = AB_PUBLISH_STAGES[i]!;
    // 先记再做：崩溃 / 超时后从这一步重做（每一步幂等）；被人放弃 / 别处改了状态就收手
    if (row.stage !== stage && !(await S.noteAbTestStage(sys.workspaceId, row.id, "publishing", stage, null))) return { nextRunAt: null };
    row = await reread(row);
    if (row.status !== "publishing" || row.error) return { nextRunAt: null };
    try {
      row = await runStage(actor, row, stage, p.ui);
    } catch (e) {
      if (signal.aborted) throw e;
      if (e instanceof Wait || isBusy(e)) {
        if (p.waits + 1 >= BUSY_MAX_WAITS) return failAt(new ApiError(502, T.stillBuilding, { code: "abtest_engage_busy" }));
        return { nextRunAt: now() + BUSY_RETRY_MS, payload: { ...p, waits: p.waits + 1 } };
      }
      return failAt(e);
    }
  }
  const ok = await S.transitionAbTest(sys.workspaceId, row.id, "publishing", "running", { stage: null, error: null, publishedAt: now() });
  if (ok) {
    await audit({ ...actor }, "ab_test.published", row.id, { engageId: row.engageId, engageVersion: row.engageVersion, sid: row.sid }).catch(() => undefined);
    // 测试中：日成绩开始同步、判出胜者的提醒规则、版本 B 的区块配置（Task 23；都不影响发布结果）
    await (await import("./ontology.ts")).onAbTestRunning(actor, row.id, p.ui).catch((e) => log.warn("[abtests] 测试开始后的本体与提醒没接上", { id: row!.id, err: e instanceof Error ? e.message : String(e) }));
  }
  return { nextRunAt: null };
}

async function runDiscard(sys: Context, key: string, p: Payload, signal: AbortSignal): Promise<{ nextRunAt: number | null; payload?: unknown }> {
  const S = await import("./service.ts");
  let row = await repo(AbTests).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || row.error) return { nextRunAt: null };
  const actor = await actorOf(sys.workspaceId, p.by);
  const stage = row.stage as AbDiscardStage;
  const failAt = async (st: AbDiscardStage, e: unknown) => {
    log.warn("[abtests] 放弃发布停在一步", { workspaceId: sys.workspaceId, id: key, stage: st, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
    await S.noteAbTestStage(sys.workspaceId, key, row!.status as AbTestStatus, st, storedError(st, e));
    return { nextRunAt: null };
  };
  if (stage === "discard_delete" && row.status === "publishing") {
    if (!actor) return failAt("discard_delete", new ApiError(409, T.actorGone, { code: "abtest_publish_actor" }));
    try {
      const { engage } = await import("../integrations/ptengine/engage/index.ts");
      // 建草稿那一步超时 / 中断时 Ptengine 可能已经建好了、行上还没记 id：先按幂等键找回再删，不留孤儿草稿
      if (!row.engageId && row.idemKey) {
        const st = await engage.status(actor, row, row.idemKey);
        if (st.state === "pending") {
          if (p.waits + 1 >= BUSY_MAX_WAITS) return failAt("discard_delete", new ApiError(502, T.stillBuilding, { code: "abtest_engage_busy" }));
          return { nextRunAt: now() + BUSY_RETRY_MS, payload: { ...p, waits: p.waits + 1 } } as { nextRunAt: number };
        }
        if (st.state === "done") row = await setEngageId(row, st.engageId);
      }
      if (row.engageId) await engage.remove(actor, row);
    } catch (e) {
      if (signal.aborted) throw e;
      if (e instanceof Wait || isBusy(e)) {
        if (p.waits + 1 >= BUSY_MAX_WAITS) return failAt("discard_delete", new ApiError(502, T.stillBuilding, { code: "abtest_engage_busy" }));
        return { nextRunAt: now() + BUSY_RETRY_MS, payload: { ...p, waits: p.waits + 1 } } as { nextRunAt: number };
      }
      return failAt("discard_delete", e);
    }
    // 测试回到草稿（Ptengine 里已经没有它了）：清掉记录 id 与这次发布的幂等键，下次发布是新的一次
    if (!(await S.transitionAbTest(sys.workspaceId, key, "publishing", "draft", { stage: "discard_redeploy", error: null, engageId: null, idemKey: null }))) return { nextRunAt: null };
    row = await reread(row);
  }
  if (row.status !== "draft" || row.stage !== "discard_redeploy") return { nextRunAt: null };
  if (signal.aborted) throw signal.reason ?? new Error("aborted");
  try {
    // 测试已是草稿：页面恢复单版编译（与没有测试时逐字节一致）
    const { redeployLive } = await import("../landing-pages/publish.ts");
    await redeployLive(actor ?? { ...sys }, row.pageId, p.ui);
  } catch (e) {
    if (signal.aborted) throw e;
    return failAt("discard_redeploy", e);
  }
  await S.noteAbTestStage(sys.workspaceId, key, "draft", null, null);
  return { nextRunAt: null };
}

/** 登记后台任务 lp_abtest_publish（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerAbTestPublishJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(PUBLISH_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      if (!p) return { nextRunAt: null };
      if (p.action === "traffic" || p.action === "stop") {
        const R = await import("./running.ts");
        return p.action === "traffic" ? R.runTraffic(sys, job.key, p, o.signal) : R.runStop(sys, job.key, p, o.signal);
      }
      if (p.action === "discard") return runDiscard(sys, job.key, p as Payload, o.signal);
      return runPublish(sys, job.key, p as Payload, o.signal);
    },
  });
}

/** 这个测试的发布任务还在不在（测试 / 界面用） */
export async function publishJobOf(workspaceId: string, id: string) {
  return repo(ScheduledJobs).findOne({ where: { workspaceId, kind: PUBLISH_JOB, key: id } });
}
