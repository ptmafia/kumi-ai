/**
 * A/B 测试资产（计划 2026-11-22-ptengine-native Task 19；设计 §4.1、§4.2、§4.5、§4.6）。资产类型 ab_test（类型名「A/B 测试」，资产名 = 测试名），
 * 明细 ab_tests（id = 资产 id）。可见范围跟随来源落地页（server/assets/acl.ts）：读要能看页面，改要能改页面。
 *
 * - 新建（createAbTest）：先过前提检查（prereq.ts，不满足 409 abtest_prereq），版本 B 草稿从线上版复制存对象存储；同一页同时只允许一个没结束的测试
 *   （ab_tests.activePageId 唯一索引，并发新建只有一个成功，CP-11）。from = 第 2 期 AI 区块建议：版本 B 预填这条建议的改动（一笔可撤回的修订），名称、假设取建议的标题与依据。
 * - 改草稿设置（updateAbTest）不影响访客，直接执行；只在草稿时，条件写（updatedAt 作版本），流量合计必须 100%。设置里没有受众。
 * - 状态转移（transitionAbTest）一律条件写，只按 shared/abtests/schema.ts 的转移表放行；阶段与错误记在行上，资产摘要同步改写。
 * - 版本 B 的编辑走落地页的 ModuleAdapter（part.variant = "b"，server/landing-pages/adapter.ts），编辑器保存走 saveVariant；修订进 module_revisions（assetId = 测试的资产 id），可撤回。
 * - 回收站：进行中的（发布中 / 测试中 / 推全中）不能进回收站、不能彻底删除（409 abtest_running，先停止）；进回收站让出这一页（activePageId 清空），
 *   恢复时这一页又有了别的测试就拒绝（409 abtest_page_busy）。落地页有进行中的测试时不能进回收站（409 abtest_page_running）；彻底删除落地页时它的测试一起删。
 */
import { In, IsNull, Not } from "typeorm";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { AbTests, Assets, ModuleRevisions, type AbTestRow } from "../db/entities.ts";
import { putBlob } from "../blobs/store.ts";
import { audit, authorize, fail, now, requireEdit, transaction, type Context } from "../store";
import { log } from "../log";
import { createAsset, getAsset, patchAsset } from "../assets/repo.ts";
import { lockTree } from "../assets/paths.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { AB_TEST_ACTIVE, AB_TEST_LIVE, AB_V5_FIXED_WIN, v5WinRuleChanged, abTestSettingsPatchSchema, canTransition, defaultAbSettings, settingsOfRow, trafficProblem, type AbEngageVersion, type AbGoal, type AbTestSettings, type AbTestSettingsPatch, type AbTestStatus } from "../../shared/abtests/schema.ts";
import type { AbChangedBlock, AbTestSummary, AbTestView, AbVariantSource } from "../../shared/abtests/api.ts";
import type { BlockSuggestion } from "../../shared/landing-pages/block-suggestions.ts";
import type { AbDiffProblem } from "../../shared/abtests/diff.ts";
import type { LandingPageIssue } from "../../shared/landing-pages/api.ts";
import { assertVariantEditable, changedBlocks, composeVariant, originalDraft, sharedProblem, sharedRefusal, variantSource, writeVariantDraft } from "./variant.ts";

export const AB_TEST_KIND = "ab_test" as const;

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

async function requireEditor(ctx: Context): Promise<void> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
}

function busy(id: string): never {
  fail(409, "这个落地页已经有一个没结束的 A/B 测试：同一页同时只能有一个，先把它结束或删掉", undefined, { code: "abtest_page_busy", details: { id } });
}

/** 读一个测试（权限跟随页面：view / edit）；返回资产与行 */
export async function loadAbTest(ctx: Context, id: string, need: "view" | "edit" = "view"): Promise<{ asset: Awaited<ReturnType<typeof getAsset>>; row: AbTestRow }> {
  const asset = await getAsset(asUser(ctx), String(id ?? ""), { need, kinds: [AB_TEST_KIND], withData: false });
  if (need !== "view") await requireEditor(ctx);
  const row = await repo(AbTests).findOneBy({ id: asset.id, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { asset, row: row! };
}

const summaryData = (r: Pick<AbTestRow, "pageId" | "status" | "engageVersion">) => ({ pageId: r.pageId, status: r.status, engageVersion: r.engageVersion });

/** 资产列表里的摘要（状态变了重写） */
async function rewriteSummary(workspaceId: string, r: Pick<AbTestRow, "id" | "pageId" | "status" | "engageVersion">): Promise<void> {
  const { summarize } = await import("../assets/codecs.ts");
  await repo(Assets).update({ id: r.id, workspaceId }, { summary: JSON.stringify(summarize(AB_TEST_KIND, summaryData(r))), updatedAt: now() });
}

function summaryOf(name: string, r: AbTestRow): AbTestSummary {
  return { id: r.id, name, pageId: r.pageId, status: r.status as AbTestStatus, engageVersion: r.engageVersion as AbEngageVersion, createdAt: Number(r.createdAt), updatedAt: Number(r.updatedAt) };
}

export async function abTestView(ctx: Context, id: string, ui: Locale = "zh"): Promise<AbTestView> {
  const { asset, row } = await loadAbTest(ctx, id, "view");
  const { errorView, progressOf } = await import("./publish.ts");
  const prof = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, name: true, deletedAt: true } });
  const { LandingPages } = await import("../db/entities.ts");
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedVersion: true } });
  const publishedVersion = page?.publishedVersion ?? null;
  return {
    ...summaryOf(asset.name, row),
    stage: row.stage,
    error: errorView(row.error, ui),
    publish: progressOf(row, ui),
    settings: settingsOfRow(row.settings, row.engageVersion),
    profile: { id: row.profileAssetId, sid: row.sid, name: prof && !prof.deletedAt ? prof.name : null },
    engageId: row.engageId,
    variantRev: row.variantDraftRev,
    baseVersion: row.baseVersion,
    planId: row.planId,
    origin: row.origin,
    createdBy: row.createdBy,
    publishedAt: row.publishedAt == null ? null : Number(row.publishedAt),
    endedAt: row.endedAt == null ? null : Number(row.endedAt),
    permission: asset.permission === "none" ? "view" : (asset.permission as AbTestView["permission"]),
    publishedVersion,
    // 只有草稿会对齐：进入发布后线上版本不能再变（publish.ts assertNoLiveTest）
    baseOutdated: row.status === "draft" && publishedVersion != null && publishedVersion !== row.baseVersion,
    running: (await import("./running.ts")).runningOf(row, ui, targetBOf(row.error)),
    conclusion: (await import("./report.ts")).conclusionOf(row.conclusion),
    end: await (await import("./promote.ts")).endOf(row, ui),
    promotedVersion: row.promotedVersion ?? null,
    undoneAt: row.undoneAt == null ? null : Number(row.undoneAt),
  };
}

/** 改流量停在某一步失败时，这次要改成的比例（记在错误的 args 上） */
function targetBOf(raw: string | null): number | null {
  try {
    const b = (JSON.parse(raw ?? "null") as { args?: { b?: unknown } } | null)?.args?.b;
    return typeof b === "number" ? b : null;
  } catch {
    return null;
  }
}

/** 一页的测试（新的在前；页面 view；在回收站里的不列） */
export async function listPageAbTests(ctx: Context, pageId: string): Promise<AbTestSummary[]> {
  const { loadPage } = await import("../landing-pages/service.ts");
  const { row: page } = await loadPage(ctx, pageId, "view");
  const rows = await repo(AbTests).find({ where: { workspaceId: ctx.workspaceId, pageId: page.id }, order: { createdAt: "DESC" } });
  if (!rows.length) return [];
  const assets = await repo(Assets).find({ where: { id: In(rows.map((r) => r.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true } });
  const names = new Map(assets.map((a) => [a.id, a.name]));
  return rows.filter((r) => names.has(r.id)).map((r) => summaryOf(names.get(r.id)!, r));
}

/** 默认目标：页面记着的 Ptengine 转化目标（发布页 / 编辑器「区块数据」里选的）> 页面上有 Kumi 表单 → 表单提交 > 没有（发布前检查会拦） */
function defaultGoal(settings: { analysisGoal?: string | null }, draft: string): AbGoal | null {
  if (settings.analysisGoal) return { kind: "ptengine_goal", goalId: settings.analysisGoal };
  return draft.includes('data-pt-component-id="kumi-form"') ? { kind: "form_submit" } : null;
}

export type FromSuggestion = { sessionId: string; stepId: string; key: string };

/** 新建 A/B 测试（编辑者以上、对页面 edit） */
export async function createAbTest(ctx: Context, pageId: string, input: { from?: FromSuggestion }, ui: Locale): Promise<AbTestView> {
  await requireEditor(ctx);
  const { loadPage, versionSource } = await import("../landing-pages/service.ts");
  const { settingsOf } = await import("../landing-pages/seo.ts");
  const { asset: pageAsset, row: page } = await loadPage(ctx, pageId, "edit");
  const { abTestPrereq } = await import("./prereq.ts");
  const prereq = await abTestPrereq(ctx, page.id);
  if (!prereq.ok || !prereq.engageVersion || !prereq.profile) fail(409, "这个落地页现在还不能做 A/B 测试：先按提示处理", undefined, { code: "abtest_prereq", details: { prereq } });
  const existing = await repo(AbTests).findOne({ where: { workspaceId: ctx.workspaceId, activePageId: page.id }, select: { id: true } });
  if (existing) busy(existing.id);
  // 版本 B 从线上版复制（前提检查保证页面已发布在档案域名上）
  const { LandingPageVersions } = await import("../db/entities.ts");
  const live = await repo(LandingPageVersions).findOne({ where: { pageId: page.id, version: page.publishedVersion! }, select: { pageId: true, version: true, workspaceId: true, sourceSha: true } });
  if (!live) fail(409, "这个落地页现在还不能做 A/B 测试：先按提示处理", undefined, { code: "abtest_prereq", details: { prereq } });
  const liveSource = await versionSource(live!);
  // 来自 AI 区块建议：先取建议（看不到会话、建议不在 404），再在版本 B 上核对它碰到的块
  const S = input.from ? await suggestionFor(ctx, page.id, input.from) : null;
  const pageSettings = settingsOf(page);
  const settings: AbTestSettings = { ...defaultAbSettings(defaultGoal(pageSettings, page.draft)), ...(S?.suggestion.why ? { hypothesis: S.suggestion.why.slice(0, 2000) } : {}) };
  const name = (S?.suggestion.title ?? translate(ui, msg("「{name}」A/B 测试"), { name: pageAsset.name })).slice(0, 200);
  // 建议的改动先在线上版上算好（碰到的块与建议时不一样、改动不合规、碰到共用部分都在建任何东西之前拒绝，不留半个测试）
  const suggested = S ? await suggestedVariant(ctx, page.id, liveSource, S, ui) : null;
  const ref = await putBlob(ctx.workspaceId, suggested?.source ?? liveSource);
  const t = now();
  let id = "";
  try {
    await transaction(async () => {
      const a = await createAsset(asUser(ctx), AB_TEST_KIND, name, { pageId: page.id, status: "draft", engageVersion: prereq.engageVersion }, { visibility: "private" });
      id = a.id;
      await repo(AbTests).insert({
        id: a.id,
        workspaceId: ctx.workspaceId,
        pageId: page.id,
        activePageId: page.id,
        profileAssetId: prereq.profile!.id,
        sid: prereq.profile!.sid,
        engageId: null,
        engageVersion: prereq.engageVersion!,
        status: "draft",
        stage: null,
        error: null,
        variantDraftSha: ref.sha,
        variantDraftSize: ref.size,
        // 带建议的：第 1 版是线上版、第 2 版是这条建议（一笔可撤回的修订，见下）
        variantDraftRev: suggested ? 2 : 1,
        baseVersion: page.publishedVersion!,
        settings: JSON.stringify(settings),
        idemKey: null,
        planId: pageSettings.plan?.planAssetId ?? null,
        origin: S ? S.origin.slice(0, 160) : null,
        createdBy: ctx.userId || "system",
        createdAt: t,
        updatedAt: t,
        publishedAt: null,
        endedAt: null,
      });
      if (S && suggested) {
        const { recordRevision } = await import("../modules/revisions.ts");
        await recordRevision(ctx, { assetId: a.id, rev: 2, label: suggested.label, source: "ai", snapshot: liveSource, sessionId: S.sessionId, origin: S.origin });
      }
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      const other = await repo(AbTests).findOne({ where: { workspaceId: ctx.workspaceId, activePageId: page.id }, select: { id: true } });
      busy(other?.id ?? "");
    }
    throw e;
  }
  await audit(ctx, "ab_test.create", id, { pageId: page.id, engageVersion: prereq.engageVersion, ...(S ? { origin: S.origin } : {}) }).catch(() => undefined);
  if (suggested) {
    const { syncPageImages } = await import("../landing-pages/compile.ts");
    await syncPageImages(ctx, page.id, page.draft).catch(() => undefined);
  }
  return abTestView(ctx, id);
}

type SuggestionHit = { suggestion: BlockSuggestion; origin: string; sessionId: string };

async function suggestionFor(ctx: Context, pageId: string, from: FromSuggestion): Promise<SuggestionHit> {
  const B = await import("../landing-pages/block-tools.ts");
  const { suggestionOrigin } = await import("../../shared/landing-pages/block-suggestions.ts");
  const d = await B.findSuggestions(ctx, pageId, from.sessionId, from.stepId);
  const s = d.suggestions.find((x) => x.key === from.key);
  if (!s) fail(404, "找不到这条建议，刷新页面后再试", undefined, { code: "suggestion_not_found" });
  return { suggestion: s!, origin: suggestionOrigin(from.stepId, s!.key), sessionId: from.sessionId };
}

/**
 * 建议的改动应用到线上版上（与采用建议同一套：碰到的块与建议时不一样 → 409 suggestion_stale；op 校验、外链图片入库同 module_edit；
 * 碰到两版共用的部分 → 400 abtest_variant_shared）。返回版本 B 的第 2 版与修订标签（来源与依据）。
 */
async function suggestedVariant(ctx: Context, pageId: string, liveSource: string, S: SuggestionHit, ui: Locale): Promise<{ source: string; label: string }> {
  const B = await import("../landing-pages/block-tools.ts");
  const { core } = await import("../landing-pages/core.ts");
  const stale = B.staleBlocksOf(ui, null, core.parse(liveSource), S.suggestion);
  if (stale.length) fail(409, "建议之后这些地方被改过了：{blocks}。这条是按旧内容写的，没有采用", { blocks: stale.join(translate(ui, msg("、"))) }, { code: "suggestion_stale", details: { blocks: stale } });
  const { applyOps } = await import("../landing-pages/ops.ts");
  const { localizeOps } = await import("../landing-pages/media.ts");
  const r = applyOps(liveSource, await localizeOps(ctx, pageId, S.suggestion.ops, liveSource));
  if (!r.ok) fail(409, "建议之后这些地方被改过了：{blocks}。这条是按旧内容写的，没有采用", { blocks: r.ptId ?? r.code }, { code: "suggestion_stale", details: { blocks: [r.ptId ?? r.code] } });
  const what = sharedProblem(liveSource, r.source);
  if (what) sharedRefusal(what);
  return { source: r.source, label: B.adoptLabel(ui, S.suggestion) };
}

/** 改名称与草稿设置（不影响访客，直接执行）：只在草稿时；设置整项替换，条件写 */
export async function updateAbTest(ctx: Context, id: string, patch: { name?: string; settings?: AbTestSettingsPatch }): Promise<AbTestView> {
  const { row } = await loadAbTest(ctx, id, "edit");
  if (row.status !== "draft") fail(409, "A/B 测试已经发布：测试中的流量、停止、推全请在测试面板里操作", undefined, { code: "abtest_not_draft", details: { status: row.status } });
  if (patch.settings) {
    const p = abTestSettingsPatchSchema.parse(patch.settings);
    if (p.traffic && trafficProblem(p.traffic)) fail(400, "两个版本的流量合计必须是 100%", undefined, { code: "abtest_traffic_sum" });
    // 新版（5.0）测试的胜率门槛与天数由 Ptengine 固定（shared/abtests/schema.ts AB_V5_FIXED_WIN）：改成别的值拒绝
    if (p.winRule && v5WinRuleChanged(p.winRule, row.engageVersion))
      fail(400, "新版测试的判胜门槛由 Ptengine 固定：胜率 {rate}%、至少 {days} 天，不能改（每版至少达成可以改）", { rate: AB_V5_FIXED_WIN.minWinRate, days: AB_V5_FIXED_WIN.minDays }, { code: "abtest_v5_win_rule_fixed", details: { fixed: AB_V5_FIXED_WIN } });
    for (let attempt = 0; ; attempt++) {
      const cur = attempt ? (await repo(AbTests).findOneBy({ id: row.id, workspaceId: ctx.workspaceId }))! : row;
      if (cur.status !== "draft") fail(409, "A/B 测试已经发布：测试中的流量、停止、推全请在测试面板里操作", undefined, { code: "abtest_not_draft", details: { status: cur.status } });
      const next: AbTestSettings = { ...settingsOfRow(cur.settings, cur.engageVersion), ...p };
      const r = await repo(AbTests)
        .createQueryBuilder()
        .update()
        .set({ settings: JSON.stringify(next), updatedAt: Math.max(now(), Number(cur.updatedAt) + 1) })
        .where(`id = :id AND "workspaceId" = :ws AND status = 'draft' AND "updatedAt" = :at`, { id: row.id, ws: ctx.workspaceId, at: cur.updatedAt })
        .execute();
      if (r.affected) break;
      if (attempt >= 4) fail(409, "设置在别处同时改了，请刷新后再改", undefined, { code: "stale_version" });
    }
  }
  if (patch.name !== undefined) await patchAsset(asUser(ctx), row.id, { name: patch.name });
  return abTestView(ctx, row.id);
}

/**
 * 状态转移（Task 20–24 的发布、推全、结束都经这里）：只按转移表放行，条件写 WHERE status = from；结束时让出这一页（activePageId 清空）。
 * patch 里可以带阶段、错误、engageId、idemKey、时间。被别人抢先（状态已经不是 from）返回 false，什么都不写。
 */
export async function transitionAbTest(
  workspaceId: string,
  id: string,
  from: AbTestStatus,
  to: AbTestStatus,
  patch: Partial<Pick<AbTestRow, "stage" | "error" | "engageId" | "idemKey" | "publishedAt" | "endedAt" | "conclusion">> = {},
  /** 开始发布时：确认卡上看到的版本 B 修订号、设置原文与测试名——确认之后任何一样被改过（版本 B 写入会加修订号、设置写入会换原文）都不转，调用方退回新卡 */
  expect?: { variantRev: number; settings: string; name: string },
  /**
   * 开始推全（running → promoting，server/abtests/promote.ts）：确认卡上的版本 B 修订号与对照组；没有别的操作在跑（stage 为空，或改流量停在某一步失败）。
   * 与「测试中发布原版新版本」（publish.ts markPublished → live.ts applyLiveRebase）串行：同样先锁页面行，锁内条件读到的是对方提交之后的状态。
   */
  promote?: { variantRev: number; baseVersion: number },
): Promise<boolean> {
  if (!canTransition(from, to)) throw new Error(`A/B 测试不能从 ${from} 转到 ${to}`);
  const ended = !AB_TEST_ACTIVE.includes(to);
  // 开始对外写（草稿 → 发布中）：对照组（baseVersion）必须还是线上那一版。与「发布原版新版本」（server/landing-pages/publish.ts markPublished）串行——
  // 两边都先锁住页面行（pg：SELECT … FOR UPDATE；sqlite 单写者），锁内的条件读到的是对方提交之后的状态：
  // 原版先发布了新版本 → 这里条件不成立、返回 false（调用方报 abtest_base_outdated，先对齐）；这里先转入发布 → 原版的发布看到进入发布的测试、409 abtest_page_live
  const going = from === "draft" && to === "publishing";
  const write = () =>
    repo(AbTests)
      .createQueryBuilder()
      .update()
      .set({ ...patch, status: to, updatedAt: now(), ...(ended ? { activePageId: null, endedAt: patch.endedAt ?? now() } : {}) })
      .where(`id = :id AND "workspaceId" = :ws AND status = :from`, { id, ws: workspaceId, from })
      // 从草稿出发（开始对外写）：测试与它的页面都不在回收站里才转
      .andWhere(
        from === "draft"
          ? `NOT EXISTS (SELECT 1 FROM "assets" ta WHERE ta.id = "ab_tests".id AND ta."deletedAt" IS NOT NULL) AND EXISTS (SELECT 1 FROM "assets" pa WHERE pa.id = "ab_tests"."pageId" AND pa."deletedAt" IS NULL)`
          : "1 = 1",
      )
      .andWhere(going ? `EXISTS (SELECT 1 FROM "landing_pages" lp WHERE lp.id = "ab_tests"."pageId" AND lp."publishedVersion" = "ab_tests"."baseVersion")` : "1 = 1")
      .andWhere(
        expect ? `"variantDraftRev" = :xrev AND "settings" = :xsettings AND EXISTS (SELECT 1 FROM "assets" na WHERE na.id = "ab_tests".id AND na.name = :xname)` : "1 = 1",
        expect ? { xrev: expect.variantRev, xsettings: expect.settings, xname: expect.name } : {},
      )
      .andWhere(
        promote ? `"variantDraftRev" = :prev AND "baseVersion" = :pbase AND (stage IS NULL OR (stage IN ('traffic_save', 'traffic_publish') AND error IS NOT NULL))` : "1 = 1",
        promote ? { prev: promote.variantRev, pbase: promote.baseVersion } : {},
      )
      .execute();
  const lockPage = async () => {
    const { getDataSource } = await import("../db/data-source.ts");
    if (getDataSource().options.type === "better-sqlite3") return;
    const t = await repo(AbTests).findOne({ where: { id, workspaceId }, select: { id: true, pageId: true } });
    const { LandingPages } = await import("../db/entities.ts");
    if (t) await repo(LandingPages).createQueryBuilder("lp").setLock("pessimistic_write").where("lp.id = :id", { id: t.pageId }).getOne();
  };
  // 从草稿出发时拿目录结构锁（与进回收站、恢复、彻底删除同一把，server/assets/paths.ts lockTree）：锁内的条件读到的是它们提交之后的状态，
  // 「测试 / 页面刚进回收站」与「开始发布」不会交错；转入发布时再锁页面行（见上）
  const r = from === "draft" ? await transaction(async () => (await lockTree(workspaceId), going ? await lockPage() : undefined, await write())) : promote ? await transaction(async () => (await lockPage(), await write())) : await write();
  if (!r.affected) return false;
  const row = await repo(AbTests).findOne({ where: { id, workspaceId }, select: { id: true, pageId: true, status: true, engageVersion: true } });
  if (row) await rewriteSummary(workspaceId, row);
  return true;
}

/** 同一状态里记阶段 / 错误（条件写：状态还是 status 才写）。error 是发布编排记的（server/abtests/publish.ts：错误码、源文案与参数、哪一步、时间），视图按语言翻译 */
export async function noteAbTestStage(workspaceId: string, id: string, status: AbTestStatus, stage: string | null, error: Record<string, unknown> | object | null): Promise<boolean> {
  const r = await repo(AbTests).update({ id, workspaceId, status }, { stage, error: error ? JSON.stringify(error) : null, updatedAt: now() });
  return !!r.affected;
}

// ── 版本 B（编辑器）──────────────────────────────────

export async function getVariant(ctx: Context, id: string): Promise<AbVariantSource> {
  const { row } = await loadAbTest(ctx, id, "view");
  const v = await variantSource(row);
  const { rebaseFontUrls } = await import("../../shared/fonts/files.ts");
  const { publicBaseUrl } = await import("../oauth.ts");
  return { rev: v.rev, source: rebaseFontUrls(v.source, publicBaseUrl()) };
}

/**
 * 编辑器保存版本 B（PUT /ab-tests/:id/variant）：同落地页的保存——外链图片存进媒体库并改写地址、normalize + 结构校验、条件写——
 * 另外核对两版共用的部分没动（动了 400 abtest_variant_shared），记一条 source "user" 的修订（assetId = 测试）。
 */
export async function saveVariant(ctx: Context, id: string, baseRev: number, raw: unknown, ui: Locale): Promise<{ rev: number; source?: string }> {
  const { row } = await loadAbTest(ctx, id, "edit");
  assertVariantEditable(row);
  const { checkedSource } = await import("../landing-pages/service.ts");
  const { staleRev } = await import("../modules/adapter.ts");
  if (row.variantDraftRev !== baseRev) staleRev(row.variantDraftRev);
  const cur = await variantSource(row);
  let source = checkedSource(raw);
  const { localizeSource } = await import("../landing-pages/media.ts");
  source = (await localizeSource(ctx, row.pageId, source, cur.source)).source;
  // 只收区块：交来的外壳（<head>、页面根元素）要与原版现在的一致——字体地址先按同一个主机比（下发时按访问地址改写过）；
  // 不一致多半是原版的共用部分刚被改过（编辑器里拿的是旧外壳），请刷新；要改共用部分在原版里改
  const { rebaseFontUrls } = await import("../../shared/fonts/files.ts");
  const norm = (x: string) => rebaseFontUrls(x, "http://kumi.invalid");
  const what = sharedProblem(norm(cur.source), norm(source));
  if (what) fail(409, "原版的共用部分刚被改过，请刷新后再改（版本 B 只保存区块；SEO、代码标签、字体、主题请在原版里改）", undefined, { code: "abtest_shell_changed", details: { what } });
  const stored = composeVariant(cur.source, source);
  const rev = await writeVariantDraft(ctx, row, baseRev, stored);
  const { recordRevision } = await import("../modules/revisions.ts");
  await recordRevision(ctx, { assetId: row.id, rev, label: translate(ui, msg("编辑器里的修改")), source: "user", snapshot: cur.source });
  return { rev, ...(stored !== raw ? { source: stored } : {}) };
}

/** 撤回版本 B 的一笔修订（之后又有改动时拒绝）；撤回那一笔记同一个来源 */
export async function undoVariantRevision(ctx: Context, id: string, rev: number): Promise<AbVariantSource> {
  const { row } = await loadAbTest(ctx, id, "edit");
  assertVariantEditable(row);
  const R = await import("../modules/revisions.ts");
  const target = await repo(ModuleRevisions).findOneBy({ workspaceId: ctx.workspaceId, assetId: row.id, rev });
  if (!target || R.isUndoRevision(target)) fail(404, "找不到这笔可以撤回的改动", undefined, { code: "revision_not_found" });
  const later = await R.revisionsAfter(ctx.workspaceId, row.id, rev);
  if (later.length || row.variantDraftRev !== rev) fail(409, "撤回不了：这一笔之后又有改动。请直接修改", undefined, { code: "undo_blocked", details: { currentRev: row.variantDraftRev } });
  const snap = await R.revisionSnapshot(target!);
  const { landingPageAdapter } = await import("../landing-pages/adapter.ts");
  const before = await landingPageAdapter.snapshot(ctx, row.pageId, undefined, { variant: "b" });
  const out = await landingPageAdapter.restore(ctx, row.pageId, snap, rev, { variant: "b" });
  await R.recordRevision(ctx, { assetId: row.id, rev: out.rev, label: R.UNDO_LABEL_PREFIX + target!.label, source: target!.source === "user" ? "user" : "ai", snapshot: before.snapshot, origin: target!.origin ?? null });
  // 撤回「对齐到线上版本」：对照组一起回到旧的（server/abtests/align.ts）
  await (await import("./align.ts")).undoAlignBase(ctx.workspaceId, row.id, target!.origin);
  return getVariant(ctx, row.id);
}

/**
 * 「B 改了」：建测试时的线上版本（baseVersion）vs 版本 B——发布时对照组就是线上版本（不是原版现在的草稿），
 * 所以原版草稿里没发布的改动不算「B 改了」（Task 22 的发布前检查要提醒「原版有没发布的改动」）
 */
export async function abTestChanges(ctx: Context, id: string): Promise<{ blocks: AbChangedBlock[]; anchors: { id: string; name: string; for: string[] }[]; baseOutdated: boolean; publishedVersion: number | null; problems: AbDiffProblem[]; issues: LandingPageIssue[] }> {
  const { row } = await loadAbTest(ctx, id, "view");
  const baseSrc = await baseSourceOf(row);
  const variantSrc = (await variantSource(row)).source;
  const blocks = changedBlocks(baseSrc, variantSrc);
  const anchors = (await import("./variant.ts")).anchorBlocks(baseSrc, variantSrc);
  const { LandingPages } = await import("../db/entities.ts");
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedVersion: true } });
  const publishedVersion = page?.publishedVersion ?? null;
  const { abTestChangeList, baseOutdated } = await import("./diff.ts");
  if (baseOutdated(row, publishedVersion)) return { blocks, anchors, baseOutdated: true, publishedVersion, problems: [], issues: [] };
  // 版本 B 现在发布不了的原因（草稿阶段不影响原版发布，在测试侧提示）
  const list = await abTestChangeList(ctx, row);
  return { blocks, anchors, baseOutdated: false, publishedVersion, problems: list.problems, issues: list.issues };
}

/** 建测试时的线上版本的源（版本 B 从它复制；发布时的对照组） */
export async function baseSourceOf(row: Pick<AbTestRow, "workspaceId" | "pageId" | "baseVersion">): Promise<string> {
  const { LandingPageVersions } = await import("../db/entities.ts");
  const v = await repo(LandingPageVersions).findOne({ where: { pageId: row.pageId, version: row.baseVersion, workspaceId: row.workspaceId }, select: { pageId: true, version: true, workspaceId: true, sourceSha: true } });
  if (!v) fail(404, "找不到这个测试的基线版本", undefined, { code: "abtest_not_found" });
  const { versionSource } = await import("../landing-pages/service.ts");
  return versionSource(v!);
}

// ── 回收站与彻底删除（server/assets/hooks.ts 登记）────────────

function running(status: string): never {
  fail(409, "A/B 测试还在进行中：先停止或推全，再删除", undefined, { code: "abtest_running", details: { status } });
}

/** 测试进回收站：进行中的拦下；草稿与结束的让出这一页 */
export async function beforeTrashAbTest(ctx: Context, id: string): Promise<void> {
  // 条件写：状态不在进行中才让出这一页；0 行 = 正在进行（或已被并发转走）→ 拦下（回收站在目录结构锁里，与从草稿出发的转移串行）
  const r = await repo(AbTests).update({ id, workspaceId: ctx.workspaceId, status: Not(In([...AB_TEST_LIVE])) }, { activePageId: null });
  if (r.affected) return;
  const row = await repo(AbTests).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, status: true } });
  if (row) running(row.status);
}

/** 从回收站恢复：草稿重新占这一页（这一页已有别的没结束的测试 → 409 abtest_page_busy） */
export async function beforeRestoreAbTest(ctx: Context, id: string): Promise<void> {
  const row = await repo(AbTests).findOneBy({ id, workspaceId: ctx.workspaceId });
  if (!row || !AB_TEST_ACTIVE.includes(row.status as AbTestStatus)) return;
  const other = await repo(AbTests).findOne({ where: { workspaceId: ctx.workspaceId, activePageId: row.pageId, id: Not(row.id) }, select: { id: true } });
  if (other) busy(other.id);
  try {
    await repo(AbTests).update({ id, workspaceId: ctx.workspaceId }, { activePageId: row.pageId });
  } catch (e) {
    // 并发里别的测试刚占了这一页（唯一索引）：pg 的事务这时已中止，不再查是哪一个
    if (isUniqueViolation(e)) busy("");
    throw e;
  }
}

/**
 * 测试彻底删除（删除测试、回收站里彻底删除、彻底删除落地页时连带）：Ptengine 里 Kumi 建的记录（草稿 / 已停止的；经内部写门禁，engage.remove）、
 * 明细行与版本 B 的修订（对象存储里的草稿与快照由保留期回收）、Ptengine 里版本 B 的区块配置（排清理）。结论（背景信息）在明细行上，随之删除。
 * Ptengine 里的记录删不掉（开关关着、档案要重新连接、Ptengine 暂时不可用、没有权限）时整个删除不做、原因照抛；档案已经不在 Kumi 里时记录留在 Ptengine。
 */
export async function purgeAbTestRows(ctx: Context, id: string): Promise<void> {
  const row = await repo(AbTests).findOneBy({ id, workspaceId: ctx.workspaceId });
  if (row && AB_TEST_LIVE.includes(row.status as AbTestStatus)) running(row.status);
  if (row?.engageId) {
    const prof = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ctx.workspaceId }, select: { id: true, deletedAt: true } });
    if (prof && !prof.deletedAt) {
      const { engage } = await import("../integrations/ptengine/engage/index.ts");
      await engage.remove({ ...ctx, trusted: false }, row, { ended: true });
    }
  }
  // 版本 B 在 Ptengine 里的那一桶区块配置：排清理（快照在对象存储里，行删掉之前读）
  if (row?.variantBlocksSha) await (await import("../landing-pages/blocks.ts")).queueVariantBlockCleanup(ctx.workspaceId, row).catch((e) => log.warn("[abtests] 版本 B 的区块配置清理没排上", { id, err: e instanceof Error ? e.message : String(e) }));
  await transaction(async () => {
    await repo(ModuleRevisions).delete({ workspaceId: ctx.workspaceId, assetId: id });
    await repo(AbTests).delete({ id, workspaceId: ctx.workspaceId });
  });
}

/** 落地页进回收站 / 彻底删除前：有进行中的测试就拦（真实访客还在被分到两个版本，先停止） */
export async function assertPageHasNoLiveTest(ctx: Context, pageId: string, name: string): Promise<void> {
  const live = await repo(AbTests).findOne({ where: { workspaceId: ctx.workspaceId, pageId, status: In([...AB_TEST_LIVE]) }, select: { id: true, status: true } });
  if (live) fail(409, "「{name}」上的 A/B 测试还在进行中：先停止或推全，再删除页面", { name }, { code: "abtest_page_running", details: { id: live.id, status: live.status } });
}

/** 彻底删除落地页时：它的测试一起彻底删除（系统身份，含回收站里的） */
export async function purgePageAbTests(ctx: Context, pageId: string): Promise<void> {
  const rows = await repo(AbTests).find({ where: { workspaceId: ctx.workspaceId, pageId }, select: { id: true } });
  if (!rows.length) return;
  const { purgeAsset } = await import("../assets/repo.ts");
  const sys: Context = { ...ctx, role: "owner", system: true };
  for (const r of rows) {
    const exists = await repo(Assets).findOne({ where: { id: r.id, workspaceId: ctx.workspaceId }, select: { id: true } });
    if (exists) await purgeAsset(sys, r.id);
    else await purgeAbTestRows(sys, r.id);
  }
}

/** 版本 B 的整份源（Task 21 并集编译、Task 22 差分用）：原版现在的外壳 + 版本 B 的区块 */
export async function variantForCompile(workspaceId: string, id: string): Promise<{ rev: number; source: string; original: string }> {
  const row = await repo(AbTests).findOneBy({ id, workspaceId });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  const { draft } = await originalDraft(workspaceId, row!.pageId);
  const { variantStored } = await import("./variant.ts");
  return { rev: row!.variantDraftRev, source: composeVariant(draft, await variantStored(row!)), original: draft };
}
