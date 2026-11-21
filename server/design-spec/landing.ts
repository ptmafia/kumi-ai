/**
 * 设计规范用在落地页上（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §4「映射到主题」「用在哪」）：
 *
 * - 新建落地页（空白页、搭建会话里 module_create）：选了规范用它，没选（undefined）用工作空间最近的一套，"none" 不用（照 Figma 还原）；
 *   规范的颜色合进初始源的主题块（shared/design-spec/theme.ts），字体在服务端直接写进页面（server/fonts/declare.ts：字体库有就绑、Google 目录有就声明，
 *   与编辑器字体面板同一格式），页面 settings 记下规范 id 与版本。
 * - 编辑器「套用设计规范」：一笔 AI 编辑层事务——module_revisions 记一条修订（快照 = 套用前的源），草稿条件写（修订号 +1），
 *   返回同一组 op 给编辑器应用（进撤销栈，⌘Z 能撤）；颜色没变化时不写草稿、只更新记着的规范与版本（幂等）。字体由打开着的编辑器按规范声明
 *   （Google 字体的 <head> 链接只能经编辑器的字体事务写，op 写不了；级联同服务端：字体库 / Google 目录 / 未命中）。
 * - 页面记着规范与套用时的版本：规范之后改了（版本更新）不自动改页面，GET 落地页时带 designSpec.stale，编辑器提示「套用最新规范」。
 * - 给 AI 的摘要（specDigest）：module_create 的结果、module_read 的结构摘要里带上（配色、字体、语气与禁用），AI 写文案时遵守。
 */
import { fail, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { specDigest, specFamilies, type DesignSpecFields } from "../../shared/design-spec/schema.ts";
import { themeWithSpec } from "../../shared/design-spec/theme.ts";
import type { LandingPageDesignSpec, LandingPageSettings } from "../../shared/landing-pages/api.ts";
import { latestSpecId, specForUse, specSummaries } from "./service.ts";

export type UsedSpec = { id: string; name: string; version: number; fields: DesignSpecFields };

/**
 * 新建页面用哪套规范：给了 id 用它（要看得到、有内容），undefined 用最近的一套，"none" / null 不用。
 * 都不挡建页：选的那套读不到了（进了回收站、没权限、正在解析）时不套，unavailable 为 true 由调用方说明；最近的一套读不出来时不套。
 */
export async function specForNewPage(ctx: Context, choice: string | null | undefined): Promise<{ spec: UsedSpec | null; unavailable?: boolean }> {
  if (choice === "none" || choice === null) return { spec: null };
  if (choice) {
    const spec = await specForUse(ctx, choice).catch(() => null);
    return spec ? { spec } : { spec: null, unavailable: true };
  }
  const id = await latestSpecId(ctx).catch(() => null);
  return { spec: id ? await specForUse(ctx, id).catch(() => null) : null };
}

/**
 * 源的主题块合上规范的颜色（没有主题块或颜色没变化时原样返回）。fontsFor：新建页面时同时在服务端写规范的字体（调用人的字体库 + Google 目录），
 * fonts 报写了哪些、哪些没找到；不给时只合颜色（编辑器里套用：字体由编辑器写）。
 */
export async function sourceWithSpec(source: string, fields: DesignSpecFields, o: { fontsFor?: Context } = {}): Promise<{ source: string; changed: boolean; theme: string | null; fonts?: { declared: string[]; missed: string[] } }> {
  const { core } = await import("../landing-pages/core.ts");
  const doc = core.parse(source);
  const el = doc.querySelector('style[data-pt-id="theme"]');
  if (!el) return { source, changed: false, theme: null };
  const r = themeWithSpec(el.textContent ?? "", fields);
  if (r.changed) el.textContent = r.theme;
  let fonts: { declared: string[]; missed: string[] } | undefined;
  let fontsChanged = false;
  const families = specFamilies(fields);
  if (o.fontsFor && families.length) {
    const f = await (await import("../fonts/declare.ts")).declareFamiliesOn(o.fontsFor, doc, families);
    fonts = { declared: [...f.library, ...f.declared], missed: f.missed };
    fontsChanged = f.changed;
  }
  const changed = r.changed || fontsChanged;
  return { source: changed ? core.serialize(doc) : source, changed, theme: el.textContent ?? r.theme, ...(fonts ? { fonts } : {}) };
}

/** 新建页面时 settings 里记的规范 */
export const settingsForSpec = (spec: UsedSpec): Pick<LandingPageSettings, "designSpecId" | "designSpecVersion"> => ({
  designSpecId: spec.id,
  designSpecVersion: spec.version,
});

/** 给 AI 看的规范（module_create 结果、module_read 结构摘要） */
export function aiSpec(spec: UsedSpec): Record<string, unknown> {
  return {
    id: spec.id,
    ...specDigest({ ...spec.fields, name: spec.name }),
    // i18n-ignore：给模型看的说明
    note: "页面用这套设计规范：主题里有规范色 --color-brand-1…N（按占比）、--color-primary、--color-accent（CTA 色），区块里用这些 token（bg-primary、text-accent、bg-brand-2…）；字体按 fonts；文案遵守 tone 与禁用（本体里的品牌背景照旧也读）。",
  };
}

/** 页面记着的规范的现状（GET 落地页）；没有记、看不到或已删 null */
export async function pageSpecState(ctx: Context, s: Pick<LandingPageSettings, "designSpecId" | "designSpecVersion">): Promise<LandingPageDesignSpec | null> {
  if (!s.designSpecId) return null;
  const o = (await specSummaries(ctx, [s.designSpecId]).catch(() => new Map())).get(s.designSpecId);
  if (!o) return null;
  return { id: o.id, name: o.name, brandName: o.brandName, status: o.status, version: o.version, stale: s.designSpecVersion !== null && o.version > s.designSpecVersion && o.status !== "generating" };
}

/** 页面记着的规范给 AI 读（module_read）；读不到 null */
export async function pageSpecForAi(ctx: Context, s: Pick<LandingPageSettings, "designSpecId">): Promise<Record<string, unknown> | null> {
  if (!s.designSpecId) return null;
  const spec = await specForUse(ctx, s.designSpecId).catch(() => null);
  return spec ? aiSpec(spec) : null;
}

export type ApplyResult = {
  rev: number;
  /** 编辑器应用的同一组 op（颜色没变化时为空：只更新了记着的规范） */
  ops: unknown[];
  label: string;
  changed: boolean;
  /** 规范要声明的字体（编辑器按 Google 目录 / 字体库认，都没有的提示未命中） */
  fonts: string[];
  designSpec: LandingPageDesignSpec | null;
};

/**
 * 编辑器「套用设计规范」：一笔 AI 编辑层事务（见文件头）。baseRev 不是现在的修订号 409 stale_rev（编辑器先存掉没存的改动再调）。
 * 套用后页面记着这套规范与它现在的版本（「套用最新」提示随之消失）；字体由编辑器这次声明。
 */
export async function applySpecToPage(ctx: Context, pageId: string, specId: string, baseRev: number, ui: Locale): Promise<ApplyResult> {
  const { loadPage } = await import("../landing-pages/service.ts");
  const { landingPageAdapter } = await import("../landing-pages/adapter.ts");
  const { recordRevision } = await import("../modules/revisions.ts");
  const { staleRev } = await import("../modules/adapter.ts");
  const { casSettings } = await import("../landing-pages/seo.ts");
  const { row } = await loadPage(ctx, pageId, "edit");
  if (row.draftRev !== baseRev) staleRev(row.draftRev);
  const spec = await specForUse(ctx, specId);
  const label = translate(ui, msg("套用设计规范「{name}」"), { name: spec.name });
  const merged = await sourceWithSpec(row.draft, spec.fields);
  if (merged.theme === null) fail(400, "这个页面没有主题块，套用不了设计规范", undefined, { code: "lp_no_theme" });
  let rev = row.draftRev;
  let ops: unknown[] = [];
  if (merged.changed) {
    const r = await landingPageAdapter.applyChange(ctx, row.id, baseRev, { ops: [{ op: "set", id: "theme", text: merged.theme }] }, label);
    // 与 AI 编辑同一种修订（source ai）：发布页 / 修订记录里能按同一条规则撤回（server/landing-pages/seo.ts undoRevisions）
    await recordRevision(ctx, { assetId: row.id, rev: r.rev, label, source: "ai", snapshot: row.draft });
    rev = r.rev;
    ops = ((r.event as { ops?: unknown[] } | undefined)?.ops ?? []) as unknown[];
  }
  const w = await casSettings(ctx, row.id, (cur) => ({ ...cur, designSpecId: spec.id, designSpecVersion: spec.version }));
  return { rev, ops, label, changed: merged.changed, fonts: specFamilies(spec.fields), designSpec: await pageSpecState(ctx, w.settings) };
}
