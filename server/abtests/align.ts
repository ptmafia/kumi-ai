/**
 * 「对齐到新的线上版本」（计划 Task 21 评审 I1）：草稿阶段原版发布了新版本时，测试的对照组（baseVersion）已经不是线上那一版——
 * 把版本 B 相对旧对照组的改动按块重放到新的线上版本上，更新 baseVersion；一笔可撤回的修订（撤回时 baseVersion 一起回到旧的）。
 *
 * 重放（都按 data-pt-id，对象是 <body> 下的顶层区块，与「B 改了」同一套）：
 *   - B 改了的块：新线上版本里这块没变 → 换成 B 的；也变了 → 冲突 both_changed；新线上版本里没有了 → 冲突 removed_live；
 *   - B 删掉的块：新线上版本里没变 → 删；也变了 → 冲突 both_changed；
 *   - B 新增的块：插到它在 B 里的前一个块后面（不在就插到后一个块前面，都不在就放最后）；新线上版本里已经有同一个 id → 冲突 id_taken；
 *   - B 挪过的块：挪到它在 B 里的前一个块后面。
 *   新线上版本自己新增的块原样留着。
 * 有冲突且没给决定时不写，返回冲突清单让人决定（keep_b 用 B 的 / take_live 用线上的）；只在草稿时、条件写在 variantDraftRev 与 baseVersion 上。
 */
import { repo } from "../db/data-source.ts";
import { AbTests, LandingPages, LandingPageVersions } from "../db/entities.ts";
import { putBlob } from "../blobs/store.ts";
import { fail, now, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { core } from "../landing-pages/core.ts";
import { assertVariantEditable, changedBlocks, composeVariant, variantStored } from "./variant.ts";
import type { AbAlignConflict, AbAlignResult } from "../../shared/abtests/api.ts";

// i18n-ignore：结构 · 对齐修订的 origin 写法 abtest_align:<旧版本>:<新版本>（不是自然语言；没命中就不是对齐那一笔，撤回时不动 baseVersion）
export const ALIGN_ORIGIN_RE = /^abtest_align:(\d+):(\d+)$/;
const SKIP = new Set(["script", "style", "noscript", "template"]);
const topBlocks = (doc: Document): Element[] => Array.from(doc.body?.children ?? []).filter((el) => !!el.getAttribute("data-pt-id") && !SKIP.has(el.localName));
const byId = (doc: Document) => new Map(topBlocks(doc).map((el) => [el.getAttribute("data-pt-id")!, el]));

/** 重放（纯函数）：oldBase / newBase / variant 都是整份源；返回新的版本 B 整份源（newBase 的外壳）与冲突 */
export function replayVariant(oldBase: string, newBase: string, variant: string, resolutions: Record<string, "keep_b" | "take_live"> = {}): { source: string; conflicts: AbAlignConflict[] } {
  const changes = changedBlocks(oldBase, variant);
  const O = byId(core.parse(oldBase));
  const vDoc = core.parse(variant);
  const V = byId(vDoc);
  const out = core.parse(newBase);
  const N = byId(out);
  const same = (a: Element | undefined, b: Element | undefined) => !!a && !!b && core.serialize(a) === core.serialize(b);
  const conflicts: AbAlignConflict[] = [];
  const decide = (id: string, name: string, kind: AbAlignConflict["kind"]): "keep_b" | "take_live" | null => {
    const r = resolutions[id];
    if (r === "keep_b" || r === "take_live") return r;
    conflicts.push({ id, name, kind });
    return null;
  };
  const cur = (id: string) => Array.from(out.body.children).find((el) => el.getAttribute("data-pt-id") === id);
  const clone = (id: string) => out.importNode(V.get(id)!, true);
  // 放到它在 B 里的位置：前一个块后面 > 后一个块前面 > 最后
  const place = (el: Element, id: string) => {
    const v = V.get(id)!;
    const prev = v.previousElementSibling?.getAttribute("data-pt-id");
    const p = prev ? cur(prev) : undefined;
    if (p && p !== el) return void p.after(el);
    const next = v.nextElementSibling?.getAttribute("data-pt-id");
    const n = next ? cur(next) : undefined;
    if (n && n !== el) return void n.before(el);
    out.body.append(el);
  };
  const kind = new Map(changes.map((c) => [c.id, c]));
  for (const v of topBlocks(vDoc)) {
    const id = v.getAttribute("data-pt-id")!;
    const c = kind.get(id);
    if (!c) continue;
    if (c.change === "added") {
      if (N.has(id)) {
        const d = decide(id, c.name, "id_taken");
        if (d === "keep_b") cur(id)!.replaceWith(clone(id));
        continue;
      }
      place(clone(id), id);
      continue;
    }
    if (c.change === "modified") {
      if (!N.has(id)) {
        const d = decide(id, c.name, "removed_live");
        if (d === "keep_b") place(clone(id), id);
        continue;
      }
      if (!same(O.get(id), N.get(id))) {
        const d = decide(id, c.name, "both_changed");
        if (d !== "keep_b") continue;
      }
      cur(id)!.replaceWith(clone(id));
    }
    if (c.moved && cur(id)) place(cur(id)!, id);
  }
  for (const c of changes.filter((x) => x.change === "removed")) {
    if (!N.has(c.id)) continue;
    if (!same(O.get(c.id), N.get(c.id)) && decide(c.id, c.name, "both_changed") !== "keep_b") continue;
    cur(c.id)?.remove();
  }
  return { source: core.serialize(out), conflicts };
}

/** POST /ab-tests/:id/align：把版本 B 对齐到现在的线上版本（编辑者以上、页面 edit；只在草稿） */
export async function alignAbTest(ctx: Context, id: string, resolutions: Record<string, "keep_b" | "take_live">, ui: Locale): Promise<AbAlignResult> {
  const { loadAbTest } = await import("./service.ts");
  const { row } = await loadAbTest(ctx, id, "edit");
  assertVariantEditable(row);
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: ctx.workspaceId }, select: { id: true, publishedVersion: true } });
  const live = page?.publishedVersion ?? null;
  if (live == null) fail(409, "落地页现在没有线上版本，没法对齐", undefined, { code: "lp_not_published" });
  if (live === row.baseVersion) return { aligned: true, conflicts: [], baseVersion: row.baseVersion, rev: row.variantDraftRev };
  const { versionSource } = await import("../landing-pages/service.ts");
  const ver = async (version: number) => {
    const v = await repo(LandingPageVersions).findOneBy({ workspaceId: ctx.workspaceId, pageId: row.pageId, version });
    if (!v) fail(404, "找不到这个测试的基线版本", undefined, { code: "abtest_not_found" });
    return versionSource(v!);
  };
  const oldBase = await ver(row.baseVersion);
  const newBase = await ver(live!);
  const before = composeVariant(oldBase, await variantStored(row));
  const r = replayVariant(oldBase, newBase, before, resolutions);
  if (r.conflicts.length) return { aligned: false, conflicts: r.conflicts, baseVersion: row.baseVersion, rev: row.variantDraftRev };
  // 条件写：版本 B 与对照组一起换（只在草稿、修订号与 baseVersion 都还是读到的那个）
  const ref = await putBlob(ctx.workspaceId, r.source);
  const res = await repo(AbTests)
    .createQueryBuilder()
    .update()
    .set({ variantDraftSha: ref.sha, variantDraftSize: ref.size, variantDraftRev: () => `"variantDraftRev" + 1`, baseVersion: live!, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND "variantDraftRev" = :rev AND "baseVersion" = :base AND status = 'draft'`, { id: row.id, ws: ctx.workspaceId, rev: row.variantDraftRev, base: row.baseVersion })
    .execute();
  if (!res.affected) fail(409, "设置在别处同时改了，请刷新后再改", undefined, { code: "stale_rev" });
  const rev = row.variantDraftRev + 1;
  const { recordRevision } = await import("../modules/revisions.ts");
  // 快照 = 对齐前的版本 B（整份源）；origin 记新旧对照组（撤回时 baseVersion 一起回去）
  await recordRevision(ctx, { assetId: row.id, rev, label: translate(ui, msg("对齐到线上版本 v{version}"), { version: live! }), source: "user", snapshot: before, origin: `abtest_align:${row.baseVersion}:${live}` });
  const { syncPageImages } = await import("../landing-pages/compile.ts");
  const { originalDraft } = await import("./variant.ts");
  await syncPageImages(ctx, row.pageId, (await originalDraft(ctx.workspaceId, row.pageId)).draft).catch(() => undefined);
  return { aligned: true, conflicts: [], baseVersion: live!, rev };
}

/** 撤回「对齐」那一笔时 baseVersion 回到旧的（只在还是对齐后的那个时） */
export async function undoAlignBase(workspaceId: string, testId: string, origin: string | null | undefined): Promise<void> {
  const m = ALIGN_ORIGIN_RE.exec(origin ?? "");
  if (!m) return;
  await repo(AbTests).update({ id: testId, workspaceId, baseVersion: Number(m[2]), status: "draft" }, { baseVersion: Number(m[1]), updatedAt: now() });
}
