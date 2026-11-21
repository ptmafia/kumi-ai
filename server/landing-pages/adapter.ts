/**
 * 落地页的 AI 编辑层适配器（server/modules/adapter.ts 的契约；设计 §6.2、§6.3、§14-1）。
 * - read：源的结构摘要（区块 › 容器 › 叶子：data-pt-id、标签、类型、名字、文字开头、class 开头几个；页面记着设计规范时带 designSpec 摘要）；part = 某个 data-pt-id 取它的完整 HTML，part = theme 取主题块，
 *   part = settings 取 SEO 与分享设置（标题、描述、关键词、网站图标、分享卡片、收录、规范地址）与预检。
 * - applyChange：change = EditOp 数组（或 { ops }）。golden 自检不过 503；外链图片先存进媒体库并改写地址；ops.ts 补 id、护栏、校验，任一条不过整笔不生效（400 invalid_ops）。
 *   推给编辑器的是补好 id、改好图片地址的 ops（编辑器 aiApplyBlock 应用同一组，字节一致）。
 *   change = { settings: { title?, description?, keywords?, faviconUrl?, og?, noIndex?, canonical? } }：改 SEO 与分享（server/landing-pages/seo.ts），修订号同样 +1；
 *   这时快照只记改之前的这两项设置（SETTINGS_SNAPSHOT 前缀），撤回只换回设置；推给编辑器的事件带 settingsOnly（编辑器只接修订号，不重载画布）。
 * - restore（撤回）推整份源，编辑器整份换上；设置快照换回设置。
 * - publish：publish 发布草稿 / pause 下线 / resume 重新发布最近一次发布的版本。确认卡给将发布的地址、托管方式、版本说明与阻止项。
 * 模块加载时注册；server/modules/tools.ts 静态 import 这个文件。
 */
import { fail } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { registerModuleAdapter, staleRev, type ModuleAdapter } from "../modules/adapter.ts";
import { core, requireGolden } from "./core.ts";
import { applyOps, opCounts, OPS_EXAMPLE, OPS_SHAPE } from "./ops.ts";
import { blockerText, blockingRules, compileFor, mediaShasOf, pageIssues, syncPageImages } from "./compile.ts";
import { createPage, loadPage, plannedHost, seoIssues, writeDraft } from "./service.ts";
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

/** module_edit 的 change 是不是 SEO 与分享设置的改动 */
const settingsChange = (change: unknown): Record<string, unknown> | null =>
  change && typeof change === "object" && !Array.isArray(change) && (change as { settings?: unknown }).settings && typeof (change as { settings?: unknown }).settings === "object" ? ((change as { settings: Record<string, unknown> }).settings) : null;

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

function opsSummary(ui: Locale, ops: Parameters<typeof opCounts>[0]): string[] {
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
    const { row } = await loadPage(ctx, id);
    const part = q?.part?.trim();
    if (!part) {
      // 页面记着设计规范时带上它的摘要（配色、字体、语气与禁用）：AI 改文案、加区块时遵守（server/design-spec/landing.ts）
      const spec = await (await import("../design-spec/landing.ts")).pageSpecForAi(ctx, settingsOf(row)).catch(() => null);
      return { rev: row.draftRev, content: { ...outlineOf(row.draft), ...(spec ? { designSpec: spec } : {}) } };
    }
    const doc = core.parse(row.draft);
    if (part === "theme") return { rev: row.draftRev, content: { theme: doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "" } };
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

  async applyChange(ctx, id, baseRev, change, label) {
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
    return { rev, summary: summary.length ? summary : [translate(ui, "没有变化")], event: { ops: r.ops } };
  },

  async snapshot(ctx, id, change) {
    const { row } = await loadPage(ctx, id);
    if (settingsChange(change)) return { rev: row.draftRev, snapshot: settingsSnapshot(settingsOf(row)) };
    return { rev: row.draftRev, snapshot: row.draft };
  },

  async restore(ctx, id, snapshot, baseRev) {
    const { row } = await loadPage(ctx, id, "edit");
    if (row.draftRev !== baseRev) staleRev(row.draftRev);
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
    return { rev, event: { source: snapshot } };
  },

  async publish(ctx, id, action, note) {
    const ui = await userLocale(ctx.userId);
    const P = await import("./publish.ts");
    if (action === "pause") {
      await P.unpublishPage(ctx, id, ui);
      return { status: "draft" };
    }
    const r = action === "resume" ? await P.republishLast(ctx, id, ui) : await P.publishPage(ctx, id, { ...(note ? { note } : {}) }, ui);
    return { url: r.url, version: r.version, status: "published" };
  },

  async publishPreview(ctx, id, action) {
    const { row } = await loadPage(ctx, id, "edit");
    const ui = await userLocale(ctx.userId);
    const planned = await plannedHost(ctx, row.slug, publicBaseUrl());
    const hostLine = translate(ui, planned.host === "edge" ? msg("发布到工作空间的应用发布地址") : msg("由 Kumi 托管"));
    if (action === "pause") {
      if (!row.publishedVersion) return { summary: [], blocking: [translate(ui, msg("落地页还没有发布"))] };
      return { url: row.publishedUrl ?? undefined, summary: [translate(ui, msg("下线后这个地址就打不开了，随时可以重新发布"))], blocking: [] };
    }
    if (action === "resume") {
      if (row.publishedVersion) return { url: row.publishedUrl ?? undefined, summary: [], blocking: [translate(ui, msg("落地页已经在线上了"))] };
      return { url: planned.url, summary: [hostLine, translate(ui, msg("重新发布最近一次发布的版本"))], blocking: [] };
    }
    const c = await compileFor(ctx, row.draft);
    const rules = blockingRules([...c.issues, ...pageIssues(row.draft, await mediaShasOf(ctx.workspaceId, row.id)), ...seoIssues(settingsOf(row).seo)]);
    const summary = [hostLine, row.publishedVersion ? translate(ui, msg("把现在的草稿存成新版本并替换线上的第 {version} 版"), { version: row.publishedVersion }) : translate(ui, msg("首次发布：把现在的草稿存成第一个线上版本"))];
    // 新建时套了设计规范、字体还没声明（编辑器第一次打开时才写进页面）：提醒一句，不挡发布
    if (settingsOf(row).designSpecFontsPending) summary.push(translate(ui, msg("设计规范的字体还没写进页面：在编辑器里打开一次这个页面就会写入，现在发布先用默认字体")));
    return { url: planned.url, summary, blocking: rules.map((r) => blockerText(ui, r)) };
  },

  async stats(ctx, id, period) {
    const { pageStats } = await import("./exports.ts");
    return pageStats(ctx, id, period ?? {});
  },
};

registerModuleAdapter(landingPageAdapter);
