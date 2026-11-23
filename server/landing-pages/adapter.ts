/**
 * 落地页的 AI 编辑层适配器（server/modules/adapter.ts 的契约；设计 §6.2、§6.3、§14-1）。
 * - read：源的结构摘要（区块 › 容器 › 叶子：data-pt-id、标签、类型、名字、文字开头、class 开头几个；页面记着设计规范时带 designSpec 摘要）；part = 某个 data-pt-id 取它的完整 HTML，part = theme 取主题块，
 *   part = settings 取 SEO 与分享设置（标题、描述、关键词、网站图标、分享卡片、收录、规范地址）与预检。
 * - applyChange：change = EditOp 数组（或 { ops }）。golden 自检不过 503；外链图片先存进媒体库并改写地址；ops.ts 补 id、护栏、校验，任一条不过整笔不生效（400 invalid_ops）。
 *   推给编辑器的是补好 id、改好图片地址的 ops（编辑器 aiApplyBlock 应用同一组，字节一致）。
 *   change = { settings: { title?, description?, keywords?, faviconUrl?, og?, noIndex?, canonical? } }：改 SEO 与分享（server/landing-pages/seo.ts），修订号同样 +1；
 *   这时快照只记改之前的这两项设置（SETTINGS_SNAPSHOT 前缀），撤回只换回设置；推给编辑器的事件带 settingsOnly（编辑器只接修订号，不重载画布）。
 *   change = { fonts: { add?: [{ family, source?: "google" | "library", weights? }], resolveMissing?: true } }：声明本页字体（server/fonts/declare.ts，
 *   与编辑器字体面板同一格式：字体库有就绑、Google 目录有就声明、都没有报没找到；resolveMissing 把页面引用了却没加载的字体按同一级联补上），
 *   修订号 +1；Google 链接在 <head> 里、op 表达不了，推给编辑器的事件带整份源（编辑器整份换上）。part = fonts 读本页字体、缺的字体与字体库。
 *   change = { code: { snippets?, disabledInherited? } }：改页面自己的代码标签 / 本页停用继承来的（server/landing-pages/code.ts，整份覆盖），修订号 +1，
 *   快照记改之前的代码（CODE_SNAPSHOT 前缀），撤回换回代码；改了即时对线上生效（托管页清缓存、边缘页重新部署），已发布的页面要先过确认卡（server/modules/tools.ts）。
 *   part = code 读继承来的（来自哪个文件夹、本页停用了没有）与页面自己的。文件夹上的代码不经 Agent 改（用户在资产库文件夹的「代码标签设置」里改）。
 * - restore（撤回）推整份源，编辑器整份换上；设置快照换回设置；代码快照换回代码。
 * - publish：publish 发布草稿 / pause 下线 / resume 重新发布最近一次发布的版本。确认卡给将发布的地址、托管方式、版本说明与阻止项。
 * - 版本 B（part / meta 带 variant: "b"，计划 2026-11-22-ptengine-native Task 19，server/abtests/variant.ts）：读写这一页现在的 A/B 测试的版本 B——
 *   修订号是版本 B 自己的（条件写在 variantDraftRev 上，只在草稿时），只能改块的内容、增删块、移动块；SEO、代码标签、字体、主题两版共用，
 *   改它们（或 op 碰到 <head>、页面根元素）整笔拒绝 400 abtest_variant_shared；修订记在测试的资产 id 下（revisionAssetId），可撤回。
 * 模块加载时注册；server/modules/tools.ts 静态 import 这个文件。
 */
import { fail, type Context } from "../store";
import { repo } from "../db/data-source.ts";
import { Assets, type LandingPageRow } from "../db/entities.ts";
import { publicBaseUrl } from "../oauth.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { registerModuleAdapter, staleRev, type ModuleAdapter } from "../modules/adapter.ts";
import { core, requireGolden } from "./core.ts";
import { applyOps, opCounts, OPS_EXAMPLE, OPS_SHAPE } from "./ops.ts";
import { blockerText, blockingRules, compileFor, mediaShasOf, pageIssues, syncPageImages } from "./compile.ts";
import { createPage, domainPlacementOf, loadPage, plannedFor, plannedHost, seoIssues, writeDraft } from "./service.ts";
import { casSettings, designSpecLogoUrl, parseSettingsSnapshot, seoChangeSummary, settingsOf, settingsSnapshot, writeSeoChange } from "./seo.ts";
import { preflightOf } from "../../shared/landing-pages/seo.ts";

/**
 * 一笔改动里的 op 数组：数组本身、{ ops }、或单独一个 op 对象（当成一步）；ops 被写成 JSON 字符串时先解析
 * （模型常把数组再包一层字符串；解析不了就原样交给 applyOps，按形状不对报错并给出期望形状）。
 */
export function opsOf(change: unknown): unknown {
  const parsed = (v: unknown): unknown => {
    if (typeof v !== "string") return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  };
  const c = parsed(change);
  if (Array.isArray(c)) return c;
  if (c && typeof c === "object") {
    const o = c as { ops?: unknown; op?: unknown };
    if (o.ops !== undefined) return parsed(o.ops);
    if (typeof o.op === "string") return [c];
  }
  return c;
}

/** module_edit 的 change 是不是字体改动 */
type FontsChange = { add?: { family: string; source?: "google" | "library"; weights?: number[] }[]; resolveMissing?: boolean };
const fontsChange = (change: unknown): FontsChange | null => {
  const c = change && typeof change === "object" && !Array.isArray(change) ? (change as { fonts?: unknown }).fonts : undefined;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const f = c as { add?: unknown; resolveMissing?: unknown };
  const add = Array.isArray(f.add)
    ? f.add.flatMap((x) => {
        const o = typeof x === "string" ? { family: x } : (x as Record<string, unknown> | null);
        if (!o || typeof o.family !== "string" || !o.family.trim()) return [];
        return [{ family: o.family.trim().slice(0, 100), ...(o.source === "google" || o.source === "library" ? { source: o.source as "google" | "library" } : {}), ...(Array.isArray(o.weights) ? { weights: o.weights.filter((w): w is number => typeof w === "number").slice(0, 9) } : {}) }];
      }).slice(0, 20)
    : [];
  return { add, resolveMissing: f.resolveMissing === true };
};

/** 本页字体给 AI 看（part = fonts）：已声明的（用哪个 class）、页面引用了却没加载的、字体库里有的 */
async function fontsForAi(ctx: Parameters<ModuleAdapter<unknown>["read"]>[0], draft: string): Promise<Record<string, unknown>> {
  const { declaredOf } = await import("../../shared/fonts/declaration.ts");
  const { missingFontsOf } = await import("../../shared/fonts/usage.ts");
  const { listFonts, libraryFamilies } = await import("../fonts/service.ts");
  const doc = core.parse(draft);
  const declared = (declaredOf(doc) ?? []).map((d) => ({ family: d.family, source: d.source, weights: d.weights, class: `font-${d.token}` }));
  const missing = missingFontsOf(doc).map((m) => ({ family: m.family, weights: m.weights, elements: m.elements }));
  const library = libraryFamilies(await listFonts(ctx)).map((f) => ({ family: f.family, weights: [...new Set(f.faces.map((x) => x.weight))] }));
  return {
    declared,
    missing,
    library,
    // i18n-ignore：给模型看的说明
    note: "元素用 declared 里的 class（如 font-noto-sans-jp）设字体，字重用 font-bold 等；要新字体用 module_edit { fonts: { add: [{ family }] } }（字体库里有就绑定，Google 字体目录里有就声明），不要在 @theme 里自己写 --font-*（不会加载）。missing 是页面引用了却没加载的字体，{ fonts: { resolveMissing: true } } 按同一规则补上。",
  };
}

/** module_edit 的 change 是不是 SEO 与分享设置的改动 */
const settingsChange = (change: unknown): Record<string, unknown> | null =>
  change && typeof change === "object" && !Array.isArray(change) && (change as { settings?: unknown }).settings && typeof (change as { settings?: unknown }).settings === "object" ? ((change as { settings: Record<string, unknown> }).settings) : null;

/** module_edit 的 change 是不是代码标签的改动（{ code: { snippets?, disabledInherited? } }） */
export const codeChange = (change: unknown): { snippets?: unknown; disabledInherited?: unknown } | null => {
  const c = change && typeof change === "object" && !Array.isArray(change) ? (change as { code?: unknown }).code : undefined;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const o = c as { snippets?: unknown; disabledInherited?: unknown };
  return o.snippets === undefined && o.disabledInherited === undefined ? null : { ...(o.snippets !== undefined ? { snippets: o.snippets } : {}), ...(o.disabledInherited !== undefined ? { disabledInherited: o.disabledInherited } : {}) };
};

const userLocale = async (userId: string): Promise<Locale> => (await import("../forms/service.ts")).userLocale(userId);

type Node = { id: string; tag: string; type?: string; name?: string; text?: string; classes?: string; children?: Node[] };
const MAX_NODES = 600;

/** 结构摘要：body 下逐层，最多 MAX_NODES 个节点 */
export function outlineOf(source: string): { lang: string | null; theme: string; sections: Node[]; truncated: boolean } {
  const doc = core.parse(source);
  let n = 0;
  let truncated = false;
  const walk = (el: Element): Node | null => {
    const id = el.getAttribute("data-pt-id");
    if (!id) return null;
    if (++n > MAX_NODES) {
      truncated = true;
      return null;
    }
    const node: Node = { id, tag: el.tagName.toLowerCase() };
    const type = el.getAttribute("data-pt-type");
    if (type) node.type = type;
    const name = el.getAttribute("data-pt-name");
    if (name) node.name = name;
    const cls = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
    if (cls.length) node.classes = cls.slice(0, 8).join(" ") + (cls.length > 8 ? " …" : "");
    const kids: Node[] = [];
    for (const c of Array.from(el.querySelectorAll(":scope [data-pt-id]")).filter((x) => x.parentElement?.closest("[data-pt-id]") === el)) {
      const k = walk(c);
      if (k) kids.push(k);
    }
    if (kids.length) node.children = kids;
    else {
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text) node.text = text.length > 80 ? text.slice(0, 80) + "…" : text;
      const src = el.querySelector("img")?.getAttribute("src");
      if (src) node.text = `${node.text ? node.text + " " : ""}[img ${src.slice(0, 120)}]`;
    }
    return node;
  };
  const sections: Node[] = [];
  for (const s of Array.from(doc.body.children)) {
    const x = walk(s);
    if (x) sections.push(x);
  }
  return { lang: doc.documentElement.getAttribute("lang"), theme: doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "", sections, truncated };
}

export function opsSummary(ui: Locale, ops: Parameters<typeof opCounts>[0]): string[] {
  const c = opCounts(ops);
  const out: string[] = [];
  if (c.insert) out.push(translate(ui, msg("新增 {n} 处"), { n: c.insert }));
  if (c.replace) out.push(translate(ui, msg("替换 {n} 处"), { n: c.replace }));
  if (c.set) out.push(translate(ui, msg("修改 {n} 处"), { n: c.set }));
  if (c.move) out.push(translate(ui, msg("移动 {n} 处"), { n: c.move }));
  if (c.delete) out.push(translate(ui, msg("删除 {n} 处"), { n: c.delete }));
  return out;
}

export const landingPageAdapter: ModuleAdapter<unknown> = {
  id: "landing_page",

  async create(ctx, input) {
    const ui = await userLocale(ctx.userId);
    return createPage(ctx, { name: input.name, ...(typeof input.initial === "string" && input.initial.trim() ? { source: input.initial } : {}), ...(input.designSpecId ? { designSpecId: input.designSpecId } : {}) }, ui);
  },

  async read(ctx, id, q) {
    if (q?.variant === "b") return readVariant(ctx, id, q.part?.trim());
    const { row } = await loadPage(ctx, id);
    const part = q?.part?.trim();
    if (!part) {
      // 页面记着设计规范时带上它的摘要（配色、字体、语气与禁用）：AI 改文案、加区块时遵守（server/design-spec/landing.ts）
      const spec = await (await import("../design-spec/landing.ts")).pageSpecForAi(ctx, settingsOf(row)).catch(() => null);
      const { rebaseFontUrls } = await import("../../shared/fonts/files.ts");
      return { rev: row.draftRev, content: { ...outlineOf(rebaseFontUrls(row.draft, publicBaseUrl())), ...(spec ? { designSpec: spec } : {}) } };
    }
    // 字体资产地址按当前访问地址下发（库里不改；AI 把主题 / 片段原样写回时也是这个地址）
    const { rebaseFontUrls } = await import("../../shared/fonts/files.ts");
    const doc = core.parse(rebaseFontUrls(row.draft, publicBaseUrl()));
    if (part === "theme") return { rev: row.draftRev, content: { theme: doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "" } };
    if (part === "fonts") return { rev: row.draftRev, content: { fonts: await fontsForAi(ctx, row.draft) } };
    if (part === "code") {
      const v = await (await import("./code.ts")).pageCodeView(ctx, row.id);
      // i18n-ignore：给模型看的说明
      const note = "inherited 是文件夹继承来的（只读；disabledOnPage 为真表示本页停用了），snippets 是本页自己的。改本页用 module_edit { code: { snippets?, disabledInherited? } }（整份覆盖）；文件夹上的代码请用户在资产库文件夹的「代码标签设置」里改。";
      return { rev: row.draftRev, content: { code: { inherited: v.inherited, snippets: v.snippets, disabledInherited: v.disabledInherited, published: v.published }, note } };
    }
    if (part === "settings") {
      const s = settingsOf(row);
      const defaultFavicon = await designSpecLogoUrl(ctx, row.settings).catch(() => null);
      const pf = preflightOf(s.seo, { defaultFavicon: !!defaultFavicon });
      return { rev: row.draftRev, content: { settings: s.seo, ...(defaultFavicon ? { defaultFaviconUrl: defaultFavicon } : {}), preflight: { score: pf.score, blocked: pf.blocked, missing: pf.items.filter((i) => !i.ok).map((i) => i.key) } } };
    }
    const el = core.guards.findById(doc, part);
    if (!el) fail(404, "页面里没有 data-pt-id 为「{id}」的元素", { id: part.slice(0, 80) }, { code: "part_not_found" });
    return { rev: row.draftRev, content: { id: part, html: core.serialize(el!) } };
  },

  async applyChange(ctx, id, baseRev, change, label, meta) {
    if (meta?.variant === "b") return applyVariant(ctx, id, baseRev, change);
    const cc = codeChange(change);
    if (cc) {
      const { row } = await loadPage(ctx, id, "edit");
      if (row.draftRev !== baseRev) staleRev(row.draftRev);
      const C = await import("./code.ts");
      const ui = await userLocale(ctx.userId);
      const w = await C.writePageCode(ctx, row.id, cc, { bumpFrom: baseRev, unchangedFails: true, via: "ai" });
      const apply = await C.applyToPage(ctx, row.id, ui);
      return { rev: w.rev, summary: C.codeChangeSummary(ui, w.before, w.code, apply), event: { settingsOnly: true, code: true } };
    }
    const sc = settingsChange(change);
    if (sc) {
      const { row } = await loadPage(ctx, id, "edit");
      if (row.draftRev !== baseRev) staleRev(row.draftRev);
      // 修订由调用方（module_edit / 发布页）记：这里只写设置、修订号 +1
      const seo = sc.seo && typeof sc.seo === "object" ? sc.seo : sc;
      const w = await writeSeoChange(ctx, row.id, baseRev, { seo }, { label: String(label ?? ""), source: "ai", record: false });
      const ui = await userLocale(ctx.userId);
      const summary = seoChangeSummary(ui, w.before.seo, w.settings.seo);
      return { rev: w.rev, summary: summary.length ? summary : [translate(ui, "没有变化")], event: { settingsOnly: true } };
    }
    const fc = fontsChange(change);
    if (fc) {
      await requireGolden();
      const { row } = await loadPage(ctx, id, "edit");
      if (row.draftRev !== baseRev) staleRev(row.draftRev);
      const D = await import("../fonts/declare.ts");
      const doc = core.parse(row.draft);
      const added = fc.add?.length ? await D.declareFamiliesOn(ctx, doc, fc.add) : { changed: false, declared: [], library: [], missed: [] };
      const resolved = fc.resolveMissing ? await D.resolveMissingOn(ctx, doc) : { changed: false, declared: [], library: [], missed: [] };
      const ui = await userLocale(ctx.userId);
      const summary: string[] = [];
      const google = [...added.declared, ...resolved.declared];
      const lib = [...added.library, ...resolved.library];
      const missed = [...new Set([...added.missed, ...resolved.missed])];
      if (google.length) summary.push(translate(ui, msg("声明了 Google 字体：{list}"), { list: google.join("、") }));
      if (lib.length) summary.push(translate(ui, msg("用上了字体库里的字体：{list}"), { list: lib.join("、") }));
      if (missed.length) summary.push(translate(ui, msg("没找到这些字体（字体库和 Google 字体里都没有）：{list}"), { list: missed.join("、") }));
      // 没有要写的（都已声明，或一个都没找到）：不记修订，把情况说清
      if (!added.changed && !resolved.changed) fail(400, "字体没有变化：{detail}", { detail: summary.join("；") || translate(ui, msg("要的字体本页都已经声明过了")) }, { code: "fonts_unchanged", details: { missed } });
      const source = core.serialize(doc);
      const rev = await writeDraft(ctx, row.id, baseRev, source);
      // <head> 里的 Google 链接 op 表达不了：编辑器整份换上
      return { rev, summary, event: { source: (await import("../../shared/fonts/files.ts")).rebaseFontUrls(source, publicBaseUrl()) } };
    }
    await requireGolden();
    const { row } = await loadPage(ctx, id, "edit");
    if (row.draftRev !== baseRev) staleRev(row.draftRev);
    const raw = opsOf(change);
    const { localizeOps } = await import("./media.ts");
    const r = applyOps(row.draft, await localizeOps(ctx, row.id, raw, row.draft));
    if (!r.ok) {
      // 形状不对（不是数组、某一步缺字段）：带上期望的形状与一条示例，模型照着改对再交
      const shape = r.code === "INVALID_OPS" || r.code === "INVALID_OP" ? { expected: OPS_SHAPE, example: OPS_EXAMPLE } : {};
      fail(400, "这笔改动没有生效：第 {n} 步没通过校验（{code}），整笔都没有改", { n: r.index + 1, code: r.code }, { code: "invalid_ops", details: { index: r.index, rule: r.code, ...(r.ptId ? { ptId: r.ptId } : {}), ...(r.params ? { params: r.params } : {}), ...shape } });
    }
    const rev = await writeDraft(ctx, row.id, baseRev, r.source);
    const ui = await userLocale(ctx.userId);
    const summary = opsSummary(ui, r.ops);
    // 这笔改动引用了没加载的字体（例如在主题里自己写了 --font-*）：提示用 fonts.resolveMissing 补上（op 里不自动补：推给编辑器的 op 要与库里一致）
    const { missingFontsOf } = await import("../../shared/fonts/usage.ts");
    const had = new Set(missingFontsOf(core.parse(row.draft)).map((m) => m.family.toLowerCase()));
    const fresh = missingFontsOf(core.parse(r.source)).filter((m) => !had.has(m.family.toLowerCase())).map((m) => m.family);
    if (fresh.length) summary.push(translate(ui, msg("这些字体还没加载：{list}。用 module_edit 的 { fonts: { resolveMissing: true } } 补上（字体库或 Google 字体里有的会自动声明）"), { list: fresh.join("、") }));
    return { rev, summary: summary.length ? summary : [translate(ui, "没有变化")], event: { ops: r.ops } };
  },

  async snapshot(ctx, id, change, part) {
    if (part?.variant === "b") {
      await loadPage(ctx, id);
      const V = await import("../abtests/variant.ts");
      const t = await V.requireActiveTest(ctx.workspaceId, id);
      const v = await V.variantSource(t);
      return { rev: v.rev, snapshot: v.source, revisionAssetId: t.id };
    }
    const { row } = await loadPage(ctx, id);
    // 撤回前（module_undo 传 { $undoOf: 被撤那一笔的快照 }）：记和它同一种快照
    const undoOf = change && typeof change === "object" && typeof (change as { $undoOf?: unknown }).$undoOf === "string" ? (change as { $undoOf: string }).$undoOf : null;
    const C = await import("./code.ts");
    if (codeChange(change) || (undoOf !== null && undoOf.startsWith(C.CODE_SNAPSHOT))) return { rev: row.draftRev, snapshot: C.codeSnapshot(settingsOf(row).code) };
    if (settingsChange(change) || (undoOf !== null && parseSettingsSnapshot(undoOf))) return { rev: row.draftRev, snapshot: settingsSnapshot(settingsOf(row)) };
    // 字体改动与 op 改动一样记整份源（撤回换回源）
    return { rev: row.draftRev, snapshot: row.draft };
  },

  async restore(ctx, id, snapshot, baseRev, part) {
    if (part?.variant === "b") {
      await loadPage(ctx, id, "edit");
      const V = await import("../abtests/variant.ts");
      const t = await V.requireActiveTest(ctx.workspaceId, id);
      V.assertVariantEditable(t);
      if (t.variantDraftRev !== baseRev) staleRev(t.variantDraftRev);
      // 快照是那时版本 B 的整份源：只取它的区块，外壳（两版共用）永远是原版现在的
      const rev = await V.writeVariantDraft(ctx, t, baseRev, snapshot);
      const source = V.composeVariant((await V.originalDraft(ctx.workspaceId, id)).draft, snapshot);
      return { rev, event: { variant: "b", source: (await import("../../shared/fonts/files.ts")).rebaseFontUrls(source, publicBaseUrl()) }, revisionAssetId: t.id };
    }
    const { row } = await loadPage(ctx, id, "edit");
    if (row.draftRev !== baseRev) staleRev(row.draftRev);
    const C = await import("./code.ts");
    const prevCode = C.parseCodeSnapshot(snapshot);
    if (prevCode) {
      const w = await C.writePageCode(ctx, row.id, { snippets: prevCode.snippets, disabledInherited: prevCode.disabledInherited }, { bumpFrom: baseRev, restoring: true, via: "undo" });
      if (w.changed) await C.applyToPage(ctx, row.id, await userLocale(ctx.userId));
      return { rev: w.rev, event: { settingsOnly: true, code: true } };
    }
    const prev = parseSettingsSnapshot(snapshot);
    if (prev) {
      const w = await casSettings(ctx, row.id, (cur) => ({ ...cur, seo: prev.seo, seoFixes: prev.seoFixes }), { bumpFrom: baseRev });
      await syncPageImages(ctx, row.id, row.draft).catch(() => undefined);
      return { rev: w.rev, event: { settingsOnly: true } };
    }
    const rev = await writeDraft(ctx, row.id, baseRev, snapshot);
    // 撤回的是「从企划更新」那一笔（页面撤回、module_undo 都走这里，baseRev 就是被撤的那笔）：来源企划的摘要与写入源换回更新前的
    const link = settingsOf(row).plan;
    if (link?.updateRev === baseRev && link.prevDigest)
      await casSettings(ctx, row.id, (cur) => (cur.plan?.updateRev === baseRev && cur.plan.prevDigest ? { ...cur, plan: { ...cur.plan, digest: cur.plan.prevDigest, sourceSha: cur.plan.prevSourceSha ?? null, copySha: cur.plan.prevCopySha ?? null, updateRev: null, prevDigest: null, prevSourceSha: null, prevCopySha: null } } : cur), { touch: false }).catch(() => undefined);
    // 推给编辑器的整份源：字体地址按当前访问地址（库里不改）
    return { rev, event: { source: (await import("../../shared/fonts/files.ts")).rebaseFontUrls(snapshot, publicBaseUrl()) } };
  },

  async publish(ctx, id, action, note, target) {
    const ui = await userLocale(ctx.userId);
    const P = await import("./publish.ts");
    if (action === "pause") {
      await P.unpublishPage(ctx, id, ui);
      return { status: "draft" };
    }
    // target：这次发到别的地址（Agent 的 module_publish 带 domainId / path）；不给照页面记着的地址
    const r = action === "resume" ? await P.republishLast(ctx, id, ui) : await P.publishPage(ctx, id, { ...(note ? { note } : {}), ...(target ?? {}) }, ui);
    return { url: r.url, version: r.version, status: "published" };
  },

  async publishPreview(ctx, id, action, target) {
    const { row } = await loadPage(ctx, id, "edit");
    // 投在这一页上的站内触达：下线 / 离开客户域名会停止（或从投放页面里去掉这一页），换到别的客户域名地址会跟着更新（server/onsite/publish.ts pageAddressChanged）
    const O = () => import("../onsite/publish.ts");
    const ui = await userLocale(ctx.userId);
    // 这次发到别的客户域名地址（只随 publish；Agent 的 module_publish 带 domainId / path）：地址按目标算，旧地址怎么处理照页面现在的
    const moving = action === "publish" && !!target?.domainId;
    // domainId = null（Agent 的 module_publish）：这次发回 Kumi 默认地址、离开客户域名——不做域名地址校验，确认卡写明旧客户地址怎么处理
    const toKumi = action === "publish" && target?.domainId === null;
    // 发布 / 恢复上线前的地址校验与真正发布同一套（域名状态、域名权限、路径、占用）：不满足时确认卡直接给阻止项，而不是确认后才 409
    const addr = (moving || (row.domainId && !toKumi)) && action !== "pause" ? await (await import("./publish.ts")).previewPlacement(ctx, row, ui, moving ? target : {}) : null;
    const addrBlocking = addr?.blocking ? [addr.blocking] : [];
    const { fullUrl } = await import("../../shared/domains/path.ts");
    const place = moving ? (addr?.place ? { id: addr.place.domainId, host: addr.place.host, path: addr.place.path, profileAssetId: addr.place.profileAssetId } : null) : toKumi ? null : await domainPlacementOf(row);
    const domain = place ? { domain: { id: place.id, profileAssetId: place.profileAssetId } } : {};
    const planned = moving && place ? { host: "edge" as const, url: fullUrl(place.host, place.path, (await import("../engine/cloudflare-platform.ts")).domainEdge()) } : toKumi ? await plannedHost(ctx, row.slug, publicBaseUrl()) : await plannedFor(ctx, row, publicBaseUrl());
    const hostLine = place
      ? translate(ui, msg("发布到客户域名 {host}"), { host: (await import("../../shared/domains/host.ts")).hostToUnicode(place.host) })
      : translate(ui, planned.host === "edge" ? msg("发布到工作空间的应用发布地址") : msg("由 Kumi 托管"));
    // 发到客户域名：旧地址怎么处理、装不装 Ptengine 追踪代码（确认卡上写清楚）
    const domainLines = place ? await domainPreviewLines(ctx, row, place, planned.url, ui) : toKumi ? await leaveDomainLines(row, ui) : [];
    if (addr?.place?.attention) domainLines.push(translate(ui, msg("域名需要处理：发布后访客暂时可能打不开")));
    if (action === "publish" && row.publishedVersion && row.domainId) {
      if (toKumi) domainLines.push(...(await (await O()).onsitePageLines(ctx, row.id, "leave", ui)));
      else if (moving && addr?.place && (addr.place.domainId !== row.domainId || addr.place.path !== row.path)) domainLines.push(...(await (await O()).onsitePageLines(ctx, row.id, "move", ui)));
    }
    // 应用发布地址经边缘 KV 的映射找到页面（各地缓存 1 分钟）：第一次上线或换了地址时说清楚
    if (!place && planned.host === "edge" && planned.url !== row.publishedUrl) domainLines.push(translate(ui, msg("应用发布地址最多 1 分钟内在各地生效")));
    if (action === "pause") {
      if (!row.publishedVersion) return { summary: [], blocking: [translate(ui, msg("落地页还没有发布"))] };
      return { url: row.publishedUrl ?? undefined, summary: [translate(ui, msg("下线后这个地址就打不开了，随时可以重新发布")), ...(await (await O()).onsitePageLines(ctx, row.id, "pause", ui))], blocking: [] };
    }
    if (action === "resume") {
      if (row.publishedVersion) return { url: row.publishedUrl ?? undefined, summary: [], blocking: [translate(ui, msg("落地页已经在线上了"))] };
      return { url: planned.url, summary: [hostLine, translate(ui, msg("重新发布最近一次发布的版本")), ...domainLines], blocking: addrBlocking, ...domain };
    }
    const c = await compileFor(ctx, row.draft);
    const rules = blockingRules([...c.issues, ...pageIssues(row.draft, await mediaShasOf(ctx.workspaceId, row.id)), ...seoIssues(settingsOf(row).seo)]);
    const summary = [hostLine, row.publishedVersion ? translate(ui, msg("把现在的草稿存成新版本并替换线上的第 {version} 版"), { version: row.publishedVersion }) : translate(ui, msg("首次发布：把现在的草稿存成第一个线上版本")), ...domainLines];
    // 页面引用了却没加载的字体：提醒一句，不挡发布（编辑器打开时会按字体库 → Google 字体自动补，Agent 可以 module_edit { fonts: { resolveMissing: true } }）
    const { missingFontsOf } = await import("../../shared/fonts/usage.ts");
    const missing = missingFontsOf(core.parse(row.draft)).map((m) => m.family);
    if (missing.length) summary.push(translate(ui, msg("这些字体没有加载，访客会看到默认字体：{list}"), { list: missing.slice(0, 6).join("、") }));
    return { url: planned.url, summary, blocking: [...addrBlocking, ...rules.map((r) => blockerText(ui, r))], ...domain };
  },

  async stats(ctx, id, period) {
    const { pageStats } = await import("./exports.ts");
    return pageStats(ctx, id, period ?? {});
  },
};

/** 版本 B 的读（part 同原版：不给 = 结构摘要，data-pt-id = 局部完整 HTML；主题、字体、代码标签、SEO 与分享两版共用，请读原版） */
async function readVariant(ctx: Context, id: string, part: string | undefined): Promise<{ rev: number; content: unknown }> {
  await loadPage(ctx, id);
  const V = await import("../abtests/variant.ts");
  if (part === "theme" || part === "fonts" || part === "code" || part === "settings") V.sharedRefusal(part === "settings" ? "seo" : part);
  const t = await V.requireActiveTest(ctx.workspaceId, id);
  const v = await V.variantSource(t);
  const { rebaseFontUrls } = await import("../../shared/fonts/files.ts");
  const source = rebaseFontUrls(v.source, publicBaseUrl());
  if (!part) return { rev: v.rev, content: { variant: "b", abTestId: t.id, ...outlineOf(source) } };
  const el = core.guards.findById(core.parse(source), part);
  if (!el) fail(404, "页面里没有 data-pt-id 为「{id}」的元素", { id: part.slice(0, 80) }, { code: "part_not_found" });
  return { rev: v.rev, content: { variant: "b", abTestId: t.id, id: part, html: core.serialize(el!) } };
}

/** 版本 B 的一笔改动：只收 op 数组；SEO / 代码标签 / 字体改动与碰到 <head>、页面根元素的 op 一律拒绝（两版共用） */
async function applyVariant(ctx: Context, id: string, baseRev: number, change: unknown): Promise<Awaited<ReturnType<ModuleAdapter<unknown>["applyChange"]>>> {
  const V = await import("../abtests/variant.ts");
  if (codeChange(change)) V.sharedRefusal("code");
  if (settingsChange(change)) V.sharedRefusal("seo");
  if (fontsChange(change)) V.sharedRefusal("fonts");
  await requireGolden();
  await loadPage(ctx, id, "edit");
  const t = await V.requireActiveTest(ctx.workspaceId, id);
  V.assertVariantEditable(t);
  if (t.variantDraftRev !== baseRev) staleRev(t.variantDraftRev);
  const cur = await V.variantSource(t);
  const { localizeOps } = await import("./media.ts");
  const r = applyOps(cur.source, await localizeOps(ctx, id, opsOf(change), cur.source));
  if (!r.ok) {
    const shape = r.code === "INVALID_OPS" || r.code === "INVALID_OP" ? { expected: OPS_SHAPE, example: OPS_EXAMPLE } : {};
    fail(400, "这笔改动没有生效：第 {n} 步没通过校验（{code}），整笔都没有改", { n: r.index + 1, code: r.code }, { code: "invalid_ops", details: { index: r.index, rule: r.code, ...(r.ptId ? { ptId: r.ptId } : {}), ...(r.params ? { params: r.params } : {}), ...shape } });
  }
  const what = V.sharedProblem(cur.source, r.source);
  if (what) V.sharedRefusal(what);
  const rev = await V.writeVariantDraft(ctx, t, baseRev, r.source);
  const ui = await userLocale(ctx.userId);
  const summary = opsSummary(ui, r.ops);
  return { rev, summary: summary.length ? summary : [translate(ui, "没有变化")], event: { variant: "b", ops: r.ops }, revisionAssetId: t.id };
}

/**
 * 发回 Kumi 默认地址（module_publish 的 domainId = null）时确认卡多几行：页面现在在客户域名上的，旧客户地址下线（访客打开是 404，
 * 印出去的链接、广告要换成新地址）；Ptengine 追踪代码跟着域名所属的档案，回到 Kumi 地址后不再自动装。不在客户域名上的什么都不加。
 */
async function leaveDomainLines(row: LandingPageRow, ui: Locale): Promise<string[]> {
  const place = await domainPlacementOf(row);
  if (!place) return [];
  const { fullUrl } = await import("../../shared/domains/path.ts");
  const { hostToUnicode } = await import("../../shared/domains/host.ts");
  const old = row.publishedVersion && row.publishedUrl ? row.publishedUrl : fullUrl(place.host, place.path, (await import("../engine/cloudflare-platform.ts")).domainEdge());
  const out = [
    row.publishedVersion
      ? translate(ui, msg("离开客户域名 {host}：原来的地址 {url} 会下线，访客打开会看到 404；印出去的链接和广告要换成新地址"), { host: hostToUnicode(place.host), url: old })
      : translate(ui, msg("不再使用客户域名 {host} 上记着的地址 {url}，这个路径会让出来"), { host: hostToUnicode(place.host), url: old }),
  ];
  if (place.profileAssetId) out.push(translate(ui, msg("Ptengine 追踪代码跟着域名所属的档案：回到 Kumi 地址后不再自动装，需要时在代码标签里加")));
  return out;
}

/**
 * 发到客户域名的确认卡多几行：旧地址（/s/ 301 过来；别的客户域名上的旧地址下线；应用发布地址 301 过来）、
 * 追踪代码（装哪个档案的 / 代码标签里已有 / 没绑档案）
 */
async function domainPreviewLines(ctx: Context, row: LandingPageRow, place: { profileAssetId: string | null }, url: string, ui: Locale): Promise<string[]> {
  const out: string[] = [];
  if (row.publishedVersion && row.publishedUrl && row.publishedUrl !== url)
    out.push(
      row.host === "kumi"
        ? translate(ui, msg("原来的 Kumi 地址会 301 跳转到新地址，印出去的链接不会失效"))
        : row.domainId
          ? translate(ui, msg("原来的地址 {url} 会下线"), { url: row.publishedUrl })
          : // 应用发布地址经 KV script:<脚本> 301 到客户地址（server/landing-pages/edge.ts）
            translate(ui, msg("原来的应用发布地址会 301 到新地址")),
    );
  else if (!row.domainId || !row.publishedVersion) out.push(translate(ui, msg("Kumi 默认地址会 301 跳转到这个地址")));
  const C = await import("./code.ts");
  const t = await C.trackingFor(ctx.workspaceId, place.profileAssetId, (await C.effectiveCodeFor(ctx.workspaceId, row)).parts);
  const name = t.profile ? ((await repo(Assets).findOne({ where: { id: t.profile.id }, select: { id: true, name: true } }))?.name ?? "") : "";
  if (t.state === "injected") out.push(translate(ui, msg("页面会装上 Ptengine 档案「{name}」的追踪代码"), { name }));
  else if (t.state === "code_tag") out.push(translate(ui, msg("代码标签里已经有档案「{name}」的 Ptengine 追踪代码，不重复安装"), { name }));
  else out.push(translate(ui, msg("这个域名没有绑定 Ptengine 档案，不装追踪代码")));
  return out;
}

registerModuleAdapter(landingPageAdapter);
