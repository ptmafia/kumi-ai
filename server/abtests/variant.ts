/**
 * 版本 B = 同一落地页的修订分支（计划 2026-11-22-ptengine-native Task 19；设计 §4.1）。
 *
 * - 草稿在对象存储（ab_tests.variantDraftSha），修订号 variantDraftRev 是乐观锁：写一律条件更新
 *   `… variantDraftRev = variantDraftRev + 1 WHERE id = ? AND variantDraftRev = ? AND status = 'draft'`，0 行 → 修订号过期（stale_rev）或已经不是草稿（abtest_variant_locked）。
 * - 两版共用：<head>（主题、字体、SEO 与分享、代码标签）以及 <html> / <body> 自身的属性。版本 B 只存 <body> 里的区块；读的时候把它放进原版**现在**的草稿外壳里
 *   （composeVariant），所以原版改了主题、字体、SEO，版本 B 跟着变。版本 B 的改动只要碰到共用部分就整笔拒绝（sharedProblem → 400 abtest_variant_shared）。
 * - 修订记在 module_revisions，assetId = A/B 测试的资产 id、rev = variantDraftRev（与页面自己的修订互不干扰），快照是改之前版本 B 的整份源，可撤回。
 * - 「B 改了」：按 data-pt-id 对比原版现在的草稿与版本 B 的顶层区块（<body> 的直接子元素，与企划段落对位同一口径）。
 */
import { putBlob, getBlobText } from "../blobs/store.ts";
import { repo } from "../db/data-source.ts";
import { AbTests, LandingPages, type AbTestRow } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { staleRev } from "../modules/adapter.ts";
import { core } from "../landing-pages/core.ts";
import type { AbChangedBlock } from "../../shared/abtests/api.ts";
import { declaredOf } from "../../shared/fonts/declaration.ts";

/** 两版共用、版本 B 不能改的部分（details.what）：SEO 与分享 / 代码标签 / 页面设置 / 字体 / 主题 / 其余 <head> 与页面根元素 */
export type SharedPart = "seo" | "code" | "settings" | "fonts" | "theme" | "head";

export function sharedRefusal(what: SharedPart): never {
  fail(400, "SEO、代码标签、页面设置、字体和主题是原版和版本 B 共用的：请在原版里改，两版一起生效", undefined, { code: "abtest_variant_shared", details: { what } });
}

/** 这一页现在占着的测试（没结束、不在回收站） */
export async function activeTestOf(workspaceId: string, pageId: string): Promise<AbTestRow | null> {
  return repo(AbTests).findOneBy({ workspaceId, activePageId: pageId });
}

/** 落地页现在的版本 B（编辑层 part.variant = "b" 用）：没有没结束的测试 404 */
export async function requireActiveTest(workspaceId: string, pageId: string): Promise<AbTestRow> {
  const t = await activeTestOf(workspaceId, pageId);
  if (!t) fail(404, "这个落地页现在没有 A/B 测试", undefined, { code: "abtest_not_found" });
  return t!;
}

/** 版本 B 只在草稿时能改（发布之后测试中的块两版都锁定，停止或推全后再改） */
export function assertVariantEditable(t: Pick<AbTestRow, "status">): void {
  if (t.status !== "draft") fail(409, "A/B 测试已经发布，版本 B 现在不能改：停止或推全之后再改", undefined, { code: "abtest_variant_locked", details: { status: t.status } });
}

export const variantStored = (t: Pick<AbTestRow, "workspaceId" | "variantDraftSha">): Promise<string> => getBlobText(t.workspaceId, t.variantDraftSha);

/** 版本 B 的整份源：原版 original 的外壳（<html>、<head>、<body> 自身的属性）+ 版本 B 的 <body> 内容 */
export function composeVariant(original: string, variant: string): string {
  const o = core.parse(original);
  const v = core.parse(variant);
  o.body.replaceChildren(...Array.from(v.body.childNodes).map((n) => o.importNode(n, true)));
  return core.serialize(o);
}

const attrsOf = (el: Element | null): string =>
  el
    ? Array.from(el.attributes)
        .map((a) => `${a.name}=${a.value}`)
        .sort()
        .join("\n")
    : "";

/** 改前 before 与改后 after（都是整份源）之间有没有动到两版共用的部分；没动 null。字体声明写在主题与 <head> 的 Google 字体链接里，先认字体再认主题 */
export function sharedProblem(before: string, after: string): SharedPart | null {
  const b = core.parse(before);
  const a = core.parse(after);
  if (JSON.stringify(declaredOf(b)) !== JSON.stringify(declaredOf(a))) return "fonts";
  const theme = (d: Document) => d.querySelector('style[data-pt-id="theme"]')?.outerHTML ?? "";
  if (theme(b) !== theme(a)) return "theme";
  if (core.serialize(b.head) !== core.serialize(a.head) || attrsOf(b.documentElement) !== attrsOf(a.documentElement) || attrsOf(b.body) !== attrsOf(a.body)) return "head";
  return null;
}

/** 原版现在的草稿（库里的 sha → 对象存储） */
export async function originalDraft(workspaceId: string, pageId: string): Promise<{ draft: string; draftRev: number }> {
  const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId }, select: { id: true, draftSha: true, draftRev: true } });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { draft: await getBlobText(workspaceId, row!.draftSha), draftRev: row!.draftRev };
}

/** 版本 B 现在的整份源（放进原版现在的外壳里）与修订号 */
export async function variantSource(t: AbTestRow): Promise<{ rev: number; source: string }> {
  const { draft } = await originalDraft(t.workspaceId, t.pageId);
  return { rev: t.variantDraftRev, source: composeVariant(draft, await variantStored(t)) };
}

/**
 * 写版本 B（条件写在 variantDraftRev 上，只在草稿时）：先存对象存储再条件更新 sha（没写成的内容由保留期回收）。
 * 写成后重算页面的图片引用（版本 B 用到的图片也登记在页面名下：发布时并集编译要带上，server/landing-pages/compile.ts syncPageImages）。
 */
export async function writeVariantDraft(ctx: Context, t: Pick<AbTestRow, "id" | "pageId">, baseRev: number, source: string): Promise<number> {
  const ref = await putBlob(ctx.workspaceId, source);
  const r = await repo(AbTests)
    .createQueryBuilder()
    .update()
    .set({ variantDraftSha: ref.sha, variantDraftSize: ref.size, variantDraftRev: () => `"variantDraftRev" + 1`, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND "variantDraftRev" = :rev AND status = 'draft'`, { id: t.id, ws: ctx.workspaceId, rev: baseRev })
    .execute();
  if (!r.affected) {
    const cur = await repo(AbTests).findOne({ where: { id: t.id, workspaceId: ctx.workspaceId }, select: { id: true, status: true, variantDraftRev: true } });
    if (!cur) fail(404, "找不到资产，或资产不属于当前工作空间");
    assertVariantEditable(cur!);
    staleRev(cur!.variantDraftRev);
  }
  const { syncPageImages } = await import("../landing-pages/compile.ts");
  const { draft } = await originalDraft(ctx.workspaceId, t.pageId);
  await syncPageImages(ctx, t.pageId, draft).catch((e) => console.warn("[abtests] 重算图片引用失败：" + (e instanceof Error ? e.message : String(e))));
  return baseRev + 1;
}

/** 页面图片引用要额外算上的文字：这一页没结束的测试的版本 B（syncPageImages 用；没有时空串） */
export async function variantImageText(workspaceId: string, pageId: string): Promise<string> {
  const t = await activeTestOf(workspaceId, pageId);
  return t ? await variantStored(t).catch(() => "") : "";
}

// ── 「B 改了」 ─────────────────────────────────────

/** 顶层区块：<body> 下带 data-pt-id 的直接子元素（与企划段落对位同一口径，server/landing-pages/blocks.ts planSectionsOf） */
function topBlocks(doc: Document): Element[] {
  return Array.from(doc.body?.children ?? []).filter((el) => !!el.getAttribute("data-pt-id") && !["script", "style", "noscript", "template"].includes(el.localName));
}

const blockName = (el: Element): string => {
  const own = el.getAttribute("data-pt-name")?.trim();
  if (own) return own.slice(0, 80);
  const h = el.querySelector("h1,h2,h3")?.textContent?.replace(/\s+/g, " ").trim();
  return h ? h.slice(0, 60) : el.getAttribute("data-pt-id")!;
};

/** 最长递增子序列里的下标（判断哪些区块「挪了位置」：不在里面的就是挪过的） */
function lisIndexes(seq: number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = new Array(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]!]! < seq[i]!) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const out = new Set<number>();
  for (let k = tails.length ? tails[tails.length - 1]! : -1; k >= 0; k = prev[k]!) out.add(k);
  return out;
}

/** 原版 base 与版本 B variant（整份源）之间按 data-pt-id 比出的区块改动，按版本 B 里的顺序（删掉的排在最后） */
/**
 * 版本 B 新加 / 挪了的块挨着的原版块（改动清单里插入 / 挪动写的参照块，同 diff.ts anchorOf：前一个元素是区块就跟在它后面，
 * 否则在后一个两边都有、自己没挪的块前面）。测试中在原版里删掉或挪走这些块，版本 B 的改动就对不上（编辑器上就地提醒）。
 */
export function anchorBlocks(base: string, variant: string): { id: string; name: string; for: string[] }[] {
  const changes = changedBlocks(base, variant);
  const kind = new Map(changes.map((c) => [c.id, c]));
  const v = topBlocks(core.parse(variant));
  const vIds = new Set(v.map((el) => el.getAttribute("data-pt-id")!));
  const bIds = new Set(topBlocks(core.parse(base)).map((el) => el.getAttribute("data-pt-id")!));
  const out = new Map<string, { id: string; name: string; for: string[] }>();
  for (const el of v) {
    const id = el.getAttribute("data-pt-id")!;
    const c = kind.get(id);
    if (!c || (c.change !== "added" && !c.moved)) continue;
    const prev = el.previousElementSibling?.getAttribute("data-pt-id");
    const next = el.nextElementSibling?.getAttribute("data-pt-id");
    const anchor = prev && vIds.has(prev) ? prev : next && vIds.has(next) && bIds.has(next) && !kind.get(next)?.moved ? next : null;
    // 参照块自己也是版本 B 新加的：原版里没有它，原版改不到
    if (!anchor || !bIds.has(anchor)) continue;
    const a = out.get(anchor) ?? { id: anchor, name: blockName(v.find((x) => x.getAttribute("data-pt-id") === anchor)!), for: [] };
    a.for.push(c.name);
    out.set(anchor, a);
  }
  return [...out.values()];
}

export function changedBlocks(base: string, variant: string): AbChangedBlock[] {
  const b = topBlocks(core.parse(base));
  const v = topBlocks(core.parse(variant));
  const bById = new Map(b.map((el) => [el.getAttribute("data-pt-id")!, el]));
  const vIds = new Set(v.map((el) => el.getAttribute("data-pt-id")!));
  const baseOrder = new Map(b.map((el, i) => [el.getAttribute("data-pt-id")!, i]));
  // 两边都有的块：按版本 B 的顺序排出它们在原版里的位置，不在最长递增子序列里的就是挪过的
  const common = v.filter((el) => bById.has(el.getAttribute("data-pt-id")!));
  const keep = lisIndexes(common.map((el) => baseOrder.get(el.getAttribute("data-pt-id")!)!));
  const moved = new Set(common.filter((_, i) => !keep.has(i)).map((el) => el.getAttribute("data-pt-id")!));
  const out: AbChangedBlock[] = [];
  for (const el of v) {
    const id = el.getAttribute("data-pt-id")!;
    const old = bById.get(id);
    if (!old) {
      out.push({ id, name: blockName(el), change: "added", moved: false });
      continue;
    }
    const modified = core.serialize(old) !== core.serialize(el);
    if (modified) out.push({ id, name: blockName(el), change: "modified", moved: moved.has(id) });
    else if (moved.has(id)) out.push({ id, name: blockName(el), change: "moved", moved: true });
  }
  for (const el of b) {
    const id = el.getAttribute("data-pt-id")!;
    if (!vIds.has(id)) out.push({ id, name: blockName(el), change: "removed", moved: false });
  }
  return out;
}
