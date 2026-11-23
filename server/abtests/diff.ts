/**
 * 版本 B 的块级差分 → Ptengine INLINE 改动清单（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 21；线格式与上限见 shared/abtests/diff.ts）。
 *
 * - 对照组 = 建测试时的线上版本（baseVersion；Task 19 评审 M9），分类与「B 改了」同一套（variant.ts changedBlocks：<body> 下按 data-pt-id，LIS 判挪位）。
 * - 改 / 新增的块写版本 B 成品里那一块的 outerHTML（compileFor 编出的成品，图片与发布产物一样改成相对路径 img/<sha>.<ext>、补替代文字）；
 *   线上页是并集编译的（server/abtests/union.ts），这些 class、组件、图片在页面上都有。
 * - 定位只用 [data-pt-id="…"]，并核对它在对照组成品里恰好一个（改 / 删 / 挪 / 作邻居的块）、在版本 B 成品里恰好一个（改 / 新增的块）。
 * - 顺序：按版本 B 里的先后逐块（新增 → 插到紧挨着的前一个区块后面 / 紧挨着的后一个没挪的区块前面；改 → replace；挪 → 同样的锚点），
 *   最后是删掉的块（display:none）。锚点按版本 B 里真实的 DOM 邻接（<body> 下没有 data-pt-id 的元素也算邻居，不跨过它）。
 *   前一块若是刚插进来的，SDK 找不到目标时会等它出现（ptengine-sdk inline.delay），所以按文档顺序写就能串起来。
 * - 超上限、定位不到、没有锚点、改 / 新增的块里有 <script>（innerHTML 插进来的脚本不执行）、没有改动 → problems（不能发布）；
 *   版本 B 自己的阻止项（编译失败、找不到的图片）→ issues（同样不能发布，草稿阶段在测试侧提示）。
 * - 对照组必须还是线上那一版：原版在草稿阶段发布了新版本时 409 abtest_base_outdated，先「对齐到新的线上版本」（align.ts）。
 */
import { core } from "../landing-pages/core.ts";
import type { Context } from "../store";
import type { AbTestRow } from "../db/entities.ts";
import type { LandingPageIssue } from "../../shared/landing-pages/api.ts";
import { fillImageAlts, rewriteImagesForPublish } from "../../shared/images.ts";
import { AB_BLOCK_MAX_BYTES, AB_CHANGES_MAX_BYTES, changesBytes, PT_ID_RE, ptSelector, toWire, utf8Bytes, type AbDiffEntry, type AbDiffProblem, type AbPlainChange, type AbWireChange } from "../../shared/abtests/diff.ts";
import { changedBlocks, composeVariant, variantStored } from "./variant.ts";

/** issues：版本 B 自己的阻止项（编译失败、找不到的图片；与发布同一套规则） */
export type AbChangeList = { changes: AbWireChange[]; entries: AbDiffEntry[]; problems: AbDiffProblem[]; bytes: number; issues: LandingPageIssue[] };

const SKIP = new Set(["script", "style", "noscript", "template"]);
const topBlocks = (doc: Document): Element[] => Array.from(doc.body?.children ?? []).filter((el) => !!el.getAttribute("data-pt-id") && !SKIP.has(el.localName));
const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 块里一段段的文字（叶子元素的文字，按先后） */
function texts(el: Element | undefined): string[] {
  if (!el) return [];
  const out: string[] = [];
  const walk = (e: Element) => {
    const kids = Array.from(e.children).filter((k) => !SKIP.has(k.localName));
    if (!kids.length) {
      const t = (e.textContent ?? "").replace(/\s+/g, " ").trim();
      if (t) out.push(t);
      return;
    }
    kids.forEach(walk);
  };
  walk(el);
  return out;
}

/** 改了的那段文字（第一处不同）；文字一样（只改了样式 / 结构）时 null */
function firstTextChange(a: Element | undefined, b: Element | undefined): { before: string; after: string } | null {
  const x = texts(a);
  const y = texts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return { before: clip(x[i] ?? ""), after: clip(y[i] ?? "") };
  return null;
}

/** 成品里恰好一个 [data-pt-id=id] 的元素 */
function only(doc: Document, id: string): Element | null {
  const els = doc.querySelectorAll(ptSelector(id));
  return els.length === 1 ? els[0]! : null;
}

/**
 * 差分（纯函数，测试直接调）：base / variant 是两份整份源（版本 B 已套好对照组的外壳），baseCompiled / variantCompiled 是两份成品，
 * alts 是图片替代文字（按 sha，与发布产物 finalizeHtml 同一份）。
 */
export function diffBlocks(base: string, variant: string, baseCompiled: string, variantCompiled: string, alts: ReadonlyMap<string, string> = new Map()): AbChangeList {
  const classes = changedBlocks(base, variant);
  const problems: AbDiffProblem[] = [];
  const entries: AbDiffEntry[] = [];
  const plain: AbPlainChange[] = [];
  if (!classes.length) return { changes: [], entries, problems: [{ kind: "no_changes" }], bytes: 2, issues: [] };
  const bSrc = core.parse(base);
  const vSrc = core.parse(variant);
  const bOut = core.parse(baseCompiled);
  const vOut = core.parse(variantCompiled);
  const bSrcById = new Map(topBlocks(bSrc).map((el) => [el.getAttribute("data-pt-id")!, el]));
  const inBase = (id: string) => bSrcById.has(id);
  const kind = new Map(classes.map((c) => [c.id, c]));
  const vSrcById = new Map(topBlocks(vSrc).map((el) => [el.getAttribute("data-pt-id")!, el]));
  const order = [...vSrcById.keys()];
  // 块名与「B 改了」同一个取法（data-pt-name > 第一个 h1–h3 > id）
  const blockName = (id: string): string => {
    const known = kind.get(id)?.name;
    if (known) return known;
    const el = vSrcById.get(id) ?? bSrcById.get(id);
    return el?.getAttribute("data-pt-name")?.trim().slice(0, 80) || el?.querySelector("h1,h2,h3")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 60) || id;
  };
  const addressable = (id: string, name: string, inBaseOut: boolean, inVariantOut: boolean): boolean => {
    const okId = PT_ID_RE.test(id);
    if (!okId || (inBaseOut && !only(bOut, id)) || (inVariantOut && !only(vOut, id))) {
      if (!problems.some((p) => p.kind === "block_unaddressable" && p.id === id)) problems.push({ kind: "block_unaddressable", id, name });
      return false;
    }
    return true;
  };
  const html = (id: string): string => rewriteImagesForPublish(fillImageAlts(only(vOut, id)!.outerHTML, alts));
  // 锚点按版本 B 里真实的 DOM 邻接（<body> 下没有 data-pt-id 的元素也算邻居）：紧挨着的前一个元素是区块 → 插 / 挪到它后面（它这时已经就位：
  // 两边都有，或按文档顺序先处理过）；否则紧挨着的后一个元素是两边都有、自己没挪的区块 → 插 / 挪到它前面；都不是 → 没有锚点（不能发布）
  const anchorOf = (id: string): { id: string; where: "before" | "after" } | null => {
    const el = vSrcById.get(id)!;
    const prev = el.previousElementSibling?.getAttribute("data-pt-id");
    if (prev && vSrcById.has(prev)) return { id: prev, where: "after" };
    const next = el.nextElementSibling?.getAttribute("data-pt-id");
    if (next && vSrcById.has(next) && inBase(next) && !kind.get(next)?.moved) return { id: next, where: "before" };
    return null;
  };
  const scripted = (id: string, name: string) => {
    if (only(vOut, id)?.querySelector("script")) problems.push({ kind: "block_has_script", id, name });
  };
  order.forEach((id) => {
    const c = kind.get(id);
    if (!c) return;
    const name = blockName(id);
    if (c.change === "added") {
      const a = anchorOf(id);
      if (!a) return void problems.push({ kind: "no_anchor", id, name });
      if (!addressable(id, name, false, true) || !addressable(a.id, blockName(a.id), inBase(a.id), !inBase(a.id))) return;
      scripted(id, name);
      const h = html(id);
      const bytes = utf8Bytes(h);
      if (bytes > AB_BLOCK_MAX_BYTES) problems.push({ kind: "block_too_large", id, name, bytes, limit: AB_BLOCK_MAX_BYTES });
      plain.push({ type: "elementContent", selector: ptSelector(a.id), html: h, mode: a.where });
      entries.push({ id, name, change: "added", moved: false, anchor: { name: blockName(a.id), where: a.where }, bytes });
      return;
    }
    if (c.change === "modified") {
      if (!addressable(id, name, true, true)) return;
      scripted(id, name);
      const h = html(id);
      const bytes = utf8Bytes(h);
      if (bytes > AB_BLOCK_MAX_BYTES) problems.push({ kind: "block_too_large", id, name, bytes, limit: AB_BLOCK_MAX_BYTES });
      plain.push({ type: "elementContent", selector: ptSelector(id), html: h, mode: "replace" });
      const t = firstTextChange(bSrcById.get(id), vSrcById.get(id));
      entries.push({ id, name, change: "modified", moved: c.moved, ...(t ?? {}), bytes });
    }
    if (c.moved) {
      const a = anchorOf(id);
      if (!a) return void problems.push({ kind: "no_anchor", id, name });
      if (!addressable(id, name, true, false) || !addressable(a.id, blockName(a.id), inBase(a.id), !inBase(a.id))) return;
      plain.push({ type: "elementMove", selector: ptSelector(id), targetSelector: ptSelector(a.id), mode: a.where });
      if (c.change === "moved") entries.push({ id, name, change: "moved", moved: true, anchor: { name: blockName(a.id), where: a.where } });
      else entries[entries.length - 1]!.anchor = { name: blockName(a.id), where: a.where };
    }
  });
  for (const c of classes.filter((x) => x.change === "removed")) {
    const name = blockName(c.id);
    if (!addressable(c.id, name, true, false)) continue;
    plain.push({ type: "elementStyle", selector: ptSelector(c.id), property: "display", value: "none", important: true });
    entries.push({ id: c.id, name, change: "removed", moved: false });
  }
  const changes = plain.map(toWire);
  const bytes = changesBytes(changes);
  if (bytes > AB_CHANGES_MAX_BYTES) problems.push({ kind: "changes_too_large", bytes, limit: AB_CHANGES_MAX_BYTES });
  return { changes, entries, problems, bytes, issues: [] };
}

/** 原版在草稿阶段发布了新版本：测试的对照组（baseVersion）已经不是线上那一版 */
export function baseOutdated(row: Pick<AbTestRow, "baseVersion">, publishedVersion: number | null | undefined): boolean {
  return publishedVersion != null && publishedVersion !== row.baseVersion;
}

export async function assertBaseCurrent(row: Pick<AbTestRow, "workspaceId" | "pageId" | "baseVersion">): Promise<void> {
  const { repo } = await import("../db/data-source.ts");
  const { LandingPages } = await import("../db/entities.ts");
  const { fail } = await import("../store");
  const page = await repo(LandingPages).findOne({ where: { id: row.pageId, workspaceId: row.workspaceId }, select: { id: true, publishedVersion: true } });
  if (baseOutdated(row, page?.publishedVersion))
    fail(409, "原版已经发布了新版本，这个 A/B 测试还在和旧的线上版本比：先把版本 B 对齐到新的线上版本", undefined, { code: "abtest_base_outdated", details: { baseVersion: row.baseVersion, publishedVersion: page!.publishedVersion } });
}

/**
 * 一个 A/B 测试现在的改动清单（Task 22 发布编排、确认卡、测试侧提示用）：对照组 = 线上那一版（baseVersion，必须还是线上那一版）的源与存下的成品，
 * 版本 B = 存下的区块套这一版的外壳、按 ctx 的可见性编译（与并集编译同一套）。版本 B 编不出来时 changes 为空、issues 里写原因（不抛错，测试侧要能提示）。
 */
export async function abTestChangeList(ctx: Context, row: Pick<AbTestRow, "workspaceId" | "pageId" | "baseVersion" | "variantDraftSha">): Promise<AbChangeList> {
  const { repo } = await import("../db/data-source.ts");
  const { LandingPageVersions } = await import("../db/entities.ts");
  const { versionCompiled, versionSource } = await import("../landing-pages/service.ts");
  const { compileFor, mediaShasOf, pageIssues } = await import("../landing-pages/compile.ts");
  const { altsOf } = await import("../images/service.ts");
  const { fail } = await import("../store");
  await assertBaseCurrent(row);
  const v = await repo(LandingPageVersions).findOneBy({ workspaceId: row.workspaceId, pageId: row.pageId, version: row.baseVersion });
  if (!v) fail(404, "找不到这个测试的基线版本", undefined, { code: "abtest_not_found" });
  const base = await versionSource(v!);
  const baseCompiled = (await versionCompiled(v!)) ?? "";
  const variant = composeVariant(base, await variantStored(row));
  const out = await compileFor(ctx, variant);
  const issues = [...out.issues, ...pageIssues(variant, await mediaShasOf(row.workspaceId, row.pageId))].filter((i) => i.blocking);
  if (!baseCompiled || !out.document) {
    if (!issues.some((i) => i.rule === "COMPILE_FAILED")) issues.push({ rule: "COMPILE_FAILED", params: { reason: baseCompiled ? "variant" : "base" }, blocking: true, severity: "error" });
    return { changes: [], entries: [], problems: [], bytes: 2, issues };
  }
  return { ...diffBlocks(base, variant, baseCompiled, out.document, await altsOf(row.workspaceId, row.pageId)), issues };
}
