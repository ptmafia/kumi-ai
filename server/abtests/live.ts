/**
 * 测试进行中的原版（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 23；设计 §4.3「编辑器：测试中的块两版都锁定，其余块照常可改，发布后两版一起变」）。
 *
 * - 锁定：测试进入发布后（发布中 / 测试中 / 推全中），「测试中的块」= 版本 B 相对对照组改了 / 删了 / 挪了的顶层区块（按 data-pt-id，与「B 改了」同一套）。
 *   版本 B 整个只读（variant.ts assertVariantEditable）；原版里这些块也不能改（writeDraft 前 assertLockedUntouched：这一笔动了它们 → 409 abtest_block_locked，
 *   编辑器保存、AI 改、撤回都走 writeDraft）。别的块照常改。
 * - 发布原版新版本（测试中）：Ptengine 只在访客浏览器里把版本 B 的那几块换进去（改动清单按 data-pt-id 写），原版其余块变了，版本 B 的访客看到的也跟着变——
 *   条件是改动清单完全不变。prepareLiveRebase：把版本 B 按块重放到新版本上（align.ts replayVariant：测试中的块用 B 的，其余跟新版本），
 *   测试中的块在新版本里变了 → 冲突，拒绝（409 abtest_block_locked）；重放后的改动清单与线上的逐字相同才放行。不同时按差异种类说原因：
 *   结构一样、只是测试中的块的成品 HTML 变了（主题、字体、图片说明等两版共用的设置改了它）→ 409 abtest_block_locked（details.reason output_changed）；
 *   其余（动了版本 B 新块旁边的参照块等）→ 409 abtest_page_live（reason changes_differ）。
 *   在原版里挪动测试中的块（整块位置）不算改它：两个版本一起挪（Ptengine 按 data-pt-id 找块，不按位置）。
 *   applyLiveRebase：在记新线上版本的同一个事务、同一把页面行锁里（publish.ts markPublished），条件写版本 B 与对照组（只在测试中、没有别的操作、修订号与对照组都没变时），
 *   记一笔版本 B 的修订（来源 abtest_rebase）。Ptengine 里的改动清单不用动。发布中 / 推全中 / 正在改流量或停止时照旧冻结（abtest_page_live）。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AbTests, LandingPages, LandingPageVersions, type AbTestRow, type LandingPageVersionRow } from "../db/entities.ts";
import { putBlob } from "../blobs/store.ts";
import { ApiError, fail, now, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { AB_TEST_LIVE } from "../../shared/abtests/schema.ts";
import { core } from "../landing-pages/core.ts";
import { changedBlocks, composeVariant, variantStored } from "./variant.ts";

const T = {
  locked: msg("「{blocks}」正在 A/B 测试中，两个版本都不能改：停止或推全之后再改"),
  frozen: msg("这页正在 A/B 测试：结束或推全之后再发布新版本、换地址或下线"),
  anchors: msg("这次改动会让 Ptengine 里版本 B 的改动对不上（版本 B 新加的块旁边的参照块被删了或挪了）：先把这一处改回来，或停止测试之后再发布"),
  busy: msg("这页的 A/B 测试正在改流量或停止，等这一步做完再发布"),
  output: msg("「{blocks}」正在 A/B 测试中：这次发布让它在成品里的样子变了（主题、字体、图片说明这些两个版本共用的设置改了），两个版本比的就不再是同一件事。先把共用设置改回来，或停止测试之后再发布"),
};

/** 这一页进入发布的测试（发布中 / 测试中 / 推全中） */
export async function liveTestOfPage(workspaceId: string, pageId: string): Promise<AbTestRow | null> {
  return repo(AbTests).findOneBy({ workspaceId, activePageId: pageId, status: In([...AB_TEST_LIVE]) });
}

async function versionOf(row: Pick<AbTestRow, "workspaceId" | "pageId">, version: number): Promise<LandingPageVersionRow> {
  const v = await repo(LandingPageVersions).findOneBy({ workspaceId: row.workspaceId, pageId: row.pageId, version });
  if (!v) fail(404, "找不到这个测试的基线版本", undefined, { code: "abtest_not_found" });
  return v!;
}

/** 测试中的块（对照组 → 版本 B：改了 / 删了 / 挪了的顶层区块；版本 B 新增的块不在原版里）、它们的名字与对照组里的整段 HTML */
export async function lockedBlocks(row: AbTestRow): Promise<{ id: string; name: string; base: string | null }[]> {
  const { versionSource } = await import("../landing-pages/service.ts");
  const base = await versionSource(await versionOf(row, row.baseVersion));
  const list = changedBlocks(base, composeVariant(base, await variantStored(row))).filter((c) => c.change !== "added");
  const html = blocksOf(base, list.map((c) => c.id));
  return list.map((c) => ({ id: c.id, name: c.name, base: html.get(c.id) ?? null }));
}

const SKIP = new Set(["script", "style", "noscript", "template"]);
/** 一份源里这些顶层区块的整段 HTML（没有的为 null） */
function blocksOf(source: string, ids: string[]): Map<string, string | null> {
  const doc = core.parse(source);
  const top = new Map(Array.from(doc.body?.children ?? []).filter((el) => !SKIP.has(el.localName) && el.getAttribute("data-pt-id")).map((el) => [el.getAttribute("data-pt-id")!, core.serialize(el)]));
  return new Map(ids.map((id) => [id, top.get(id) ?? null]));
}

/** 原版这一笔写入有没有动测试中的块（writeDraft 之前调；没有进入发布的测试时什么都不做）。before = 现在的草稿 */
export async function assertLockedUntouched(ctx: Context, pageId: string, before: string, after: string, ui: Locale = "zh"): Promise<void> {
  const t = await liveTestOfPage(ctx.workspaceId, pageId);
  // 推全中：测试已经结束比较（推全把版本 B 写进草稿也走这里），不再锁块；线上版本在推全做完之前仍冻结（prepareLiveRebase 只放行测试中）
  if (!t || t.status === "promoting") return;
  const locked = await lockedBlocks(t);
  if (!locked.length) return;
  const ids = locked.map((b) => b.id);
  const a = blocksOf(before, ids);
  const b = blocksOf(after, ids);
  // 改回对照组的样子（测试开始前草稿里改过、现在还原）不算动：两个版本比的还是同一件事
  const touched = locked.filter((x) => a.get(x.id) !== b.get(x.id) && b.get(x.id) !== x.base);
  if (touched.length) throw lockedError(touched, ui);
}

const lockedError = (blocks: { id: string; name: string }[], ui: Locale) =>
  new ApiError(409, T.locked, { params: { blocks: blocks.map((b) => b.name).join(translate(ui, msg("、"))) }, code: "abtest_block_locked", details: { blocks: blocks.map((b) => b.id) } });

export type LiveRebase = { testId: string; fromVersion: number; toVersion: number; rev: number; sha: string; size: number; before: string; rebases: string };

/** 测试期间原版发布过的新版本（ab_tests.rebases；坏数据当没有） */
export function rebasesOf(raw: string | null | undefined): { from: number; to: number; at: number }[] {
  try {
    const v = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is { from: number; to: number; at: number } => !!x && typeof x === "object" && Number.isInteger((x as { to?: unknown }).to) && typeof (x as { at?: unknown }).at === "number") : [];
  } catch {
    return [];
  }
}

/**
 * 两份改动清单只有 HTML 内容不同（条数、类型、选择器、插入 / 挪动方式都一样）时，返回内容变了的那些块的编号（替换写的是块自己；
 * 插入写的是锚点，取不到新块编号时用 HTML 里第一个 data-pt-id）；结构不同返回 null。
 */
export function outputOnlyChanged(a: readonly unknown[], b: readonly unknown[]): string[] | null {
  if (a.length !== b.length) return null;
  const ids: string[] = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as { type: number; elementContent?: { html: { string: string }; selector: { string: string } } };
    const y = b[i] as typeof x;
    const blank = (c: typeof x) => JSON.stringify(c.elementContent ? { ...c, elementContent: { ...c.elementContent, html: null } } : c);
    if (blank(x) !== blank(y)) return null;
    if (JSON.stringify(x) === JSON.stringify(y) || !y.elementContent) continue;
    const html = y.elementContent.html.string;
    const own = /^\s*<[^>]*\bdata-pt-id="([^"]+)"/.exec(html)?.[1];
    const sel = /data-pt-id="([^"]+)"/.exec(y.elementContent.selector.string)?.[1];
    const id = own ?? sel;
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * 发布原版新版本之前（页面挂着进入发布的测试时）：能不能放行、放行时版本 B 重放成什么。没有进入发布的测试返回 null。
 * 测试不在「测试中」或正在改流量 / 停止 → 冻结（abtest_page_live）；测试中的块在新版本里变了 → abtest_block_locked；重放后改动清单变了 → abtest_page_live。
 */
export async function prepareLiveRebase(ctx: Context, pageId: string, next: LandingPageVersionRow, ui: Locale): Promise<LiveRebase | null> {
  const t = await liveTestOfPage(ctx.workspaceId, pageId);
  if (!t) return null;
  if (t.status !== "running") fail(409, T.frozen, undefined, { code: "abtest_page_live", details: { id: t.id, status: t.status } });
  if (t.stage) fail(409, T.busy, undefined, { code: "abtest_page_live", details: { id: t.id, status: t.status, stage: t.stage } });
  if (next.version === t.baseVersion) return null;
  const { versionSource, versionCompiled } = await import("../landing-pages/service.ts");
  const oldBase = await versionSource(await versionOf(t, t.baseVersion));
  const newBase = await versionSource(next);
  const before = composeVariant(oldBase, await variantStored(t));
  const { replayVariant } = await import("./align.ts");
  const r = replayVariant(oldBase, newBase, before);
  if (r.conflicts.length) {
    const names = new Map(changedBlocks(oldBase, before).map((c) => [c.id, c.name]));
    throw lockedError(r.conflicts.map((c) => ({ id: c.id, name: names.get(c.id) ?? c.name })), ui);
  }
  // 改动清单必须逐字不变（Ptengine 里的那份不用改）
  const { abTestChangeList, diffBlocks } = await import("./diff.ts");
  const { compileFor } = await import("../landing-pages/compile.ts");
  const { altsOf } = await import("../images/service.ts");
  const old = await abTestChangeList(ctx, t);
  const out = await compileFor(ctx, r.source);
  const fresh = out.document ? diffBlocks(newBase, r.source, (await versionCompiled(next)) ?? "", out.document, await altsOf(ctx.workspaceId, pageId)) : null;
  if (!fresh || fresh.problems.length || JSON.stringify(fresh.changes) !== JSON.stringify(old.changes)) {
    // 拒绝原因按差异种类分开：改动清单的结构（改哪几块、插在哪、挪到哪）没变、只是测试中的块的成品 HTML 变了 → 共用设置改了它的样子；其余 → 参照块被删 / 挪
    const changed = fresh && !fresh.problems.length ? outputOnlyChanged(old.changes, fresh.changes) : null;
    if (changed?.length) {
      const names = new Map(changedBlocks(oldBase, before).map((c) => [c.id, c.name]));
      const added = new Map(changedBlocks(oldBase, before).filter((c) => c.change === "added").map((c) => [c.id, c.name]));
      const blocks = [...new Set(changed.map((id) => names.get(id) ?? added.get(id) ?? id))];
      fail(409, T.output, { blocks: blocks.join(translate(ui, msg("、"))) }, { code: "abtest_block_locked", details: { id: t.id, reason: "output_changed", blocks: changed } });
    }
    fail(409, T.anchors, undefined, { code: "abtest_page_live", details: { id: t.id, status: t.status, reason: "changes_differ" } });
  }
  const ref = await putBlob(ctx.workspaceId, r.source);
  const rebases = JSON.stringify([...rebasesOf(t.rebases), { from: t.baseVersion, to: next.version, at: now() }].slice(-50));
  return { testId: t.id, fromVersion: t.baseVersion, toVersion: next.version, rev: t.variantDraftRev, sha: ref.sha, size: ref.size, before, rebases };
}

/**
 * 记新线上版本的同一个事务里（页面行已锁）：条件写版本 B 与对照组。没写成（期间测试被停 / 转了推全 / 改了流量 / 版本 B 变了）→ 冻结拒绝（调用方撤回刚部署的内容）。
 */
export async function applyLiveRebase(ctx: Context, plan: LiveRebase): Promise<void> {
  const r = await repo(AbTests)
    .createQueryBuilder()
    .update()
    .set({ variantDraftSha: plan.sha, variantDraftSize: plan.size, variantDraftRev: () => `"variantDraftRev" + 1`, baseVersion: plan.toVersion, rebases: plan.rebases, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status = 'running' AND stage IS NULL AND "variantDraftRev" = :rev AND "baseVersion" = :base`, { id: plan.testId, ws: ctx.workspaceId, rev: plan.rev, base: plan.fromVersion })
    .execute();
  if (!r.affected) fail(409, T.frozen, undefined, { code: "abtest_page_live", details: { id: plan.testId } });
}

/** 提交之后：记一笔版本 B 的修订（不可撤回到对照组之外：撤回只在草稿时可用）、同步图片引用 */
export async function afterLiveRebase(ctx: Context, plan: LiveRebase, ui: Locale): Promise<void> {
  const { recordRevision } = await import("../modules/revisions.ts");
  await recordRevision(ctx, { assetId: plan.testId, rev: plan.rev + 1, label: translate(ui, msg("跟着原版第 {version} 版更新（测试中的块不变）"), { version: plan.toVersion }), source: "user", snapshot: plan.before, origin: `abtest_rebase:${plan.fromVersion}:${plan.toVersion}` }).catch(() => undefined);
  const page = await repo(LandingPages).findOne({ where: { id: (await repo(AbTests).findOne({ where: { id: plan.testId }, select: { id: true, pageId: true } }))?.pageId ?? "" }, select: { id: true } });
  if (page) {
    const { syncPageImages } = await import("../landing-pages/compile.ts");
    const { originalDraft } = await import("./variant.ts");
    await syncPageImages(ctx, page.id, (await originalDraft(ctx.workspaceId, page.id)).draft).catch(() => undefined);
  }
  // 本体「A/B 测试」的「测试期间原版发布」马上跟上
  await (await import("./ontology.ts")).writeTestObjectNow(ctx.workspaceId, plan.testId, ui).catch(() => undefined);
}
