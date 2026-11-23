/**
 * 落地页组件是资产（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §16）：v4 的库组件（源里只有 `data-pt-component="lib"` 壳 +
 * `data-pt-component-id`，渲染时由宿主交付目录项 `{ id, settings, html, css, js }`，core 的 components.CatalogEntry）。
 *
 * - 组件 = 资产 lp_component（明细 lp_components，id = 资产 id；改组件留资产版本）。默认私有，分享到工作空间后整个空间的落地页都能用。
 * - 目录（catalogFor）：按调用者的可见性取；不存在、没权限、进了回收站的一律算 missing（编辑器画占位）。
 * - 内置组件「Kumi 表单」（id kumi-form）：设置项 form = 表单资产 id。编译时换成表单内嵌（/f/embed.js 挂到容器上）；表单没发布 → 阻止发布（FORM_NOT_PUBLISHED）。
 * - 编译依赖（componentDeps）：源里引用的组件按「现在」的内容展开进成品（之后改组件不影响已发布的版本，重新发布才更新）；
 *   缺的组件 → COMPONENT_MISSING（阻止发布）。
 * - 引用关系（landing_page_components）：保存草稿、发布后按草稿 + 线上版本里的壳重算（组件与 Kumi 表单引用的表单都记）。
 * - saveComponent：Agent 工具 lp_component_save（任务 10）与「保存到组件库」用。html / css / js 有大小上限；html 不许带脚本与事件属性
 *   （脚本只放 js，只在组件沙箱与发布页里跑）；js 不许加载外部脚本。
 */
import { randomUUID } from "node:crypto";
import { In } from "typeorm";
import type { components } from "@ptengine/lp-editor-core";

type Catalog = components.Catalog;
type CatalogEntry = components.CatalogEntry;
type ComponentSettingSpec = components.ComponentSettingSpec;
import { repo } from "../db/data-source.ts";
import { getBlobText } from "../blobs/store.ts";
import { Forms, LandingPageComponents, LandingPages, LandingPageVersions, Users } from "../db/entities.ts";
import { createAsset, getAsset, updateAsset } from "../assets/repo.ts";
import { findVisible } from "../assets/query.ts";
import { fail, requireEdit, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { core } from "./core.ts";

export const FORM_COMPONENT_ID = "kumi-form";
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

const LIMITS = { html: 200 * 1024, css: 200 * 1024, js: 200 * 1024, settings: 50 };
const SETTING_TYPES = new Set(["text", "richtext", "number", "boolean", "enum", "url", "image", "list", "json"]);
const SETTING_ID = /^[a-z][a-z0-9_-]{0,63}$/i;

export type ComponentInput = { id?: string; name: string; html: string; css?: string; js?: string; settings?: unknown; defaultSettings?: unknown };
export type ComponentRecord = { id: string; name: string; html: string; css: string; js: string; settings: ComponentSettingSpec[]; defaultSettings: Record<string, unknown>; permission: string; updatedAt: number; usedBy: { id: string; name: string }[] };
export type ComponentSummary = { id: string; name: string; settings: number; hasJs: boolean; ownerName: string; updatedAt: number };

// ── 壳 ─────────────────────────────────────────────────────────────────

type Shell = { componentId: string; settings: Record<string, unknown>; ptId: string | null; el: Element };

export function shellsIn(root: Document | Element): Shell[] {
  const out: Shell[] = [];
  for (const el of Array.from(root.querySelectorAll('[data-pt-component="lib"][data-pt-component-id]'))) {
    let settings: Record<string, unknown> = {};
    try {
      const raw = JSON.parse(el.getAttribute("data-pt-component-settings") || "{}");
      if (raw && typeof raw === "object" && !Array.isArray(raw)) settings = raw;
    } catch {
      /* 坏设置按空 */
    }
    out.push({ componentId: el.getAttribute("data-pt-component-id")!, settings, ptId: el.getAttribute("data-pt-id"), el });
  }
  return out;
}

const formIdOf = (s: Shell) => (s.componentId === FORM_COMPONENT_ID && typeof s.settings.form === "string" ? s.settings.form : "");

/** 源里引用的组件 id 与 Kumi 表单引用的表单 id */
export function referencesIn(source: string): { components: string[]; forms: string[] } {
  const shells = shellsIn(core.parse(source));
  return { components: [...new Set(shells.map((s) => s.componentId).filter((id) => id !== FORM_COMPONENT_ID))], forms: [...new Set(shells.map(formIdOf).filter(Boolean))] };
}

// ── 目录 ───────────────────────────────────────────────────────────────

const FORM_SETTINGS: ComponentSettingSpec[] = [
  { id: "form", type: "text", default: "" },
  { id: "data-form", type: "text", default: "" },
];

/** 画布用的 Kumi 表单目录项（编辑器自己画表单预览） */
export const FORM_CANVAS_ENTRY: CatalogEntry = { id: FORM_COMPONENT_ID, settings: FORM_SETTINGS, html: '<div class="kumi-form-embed"></div>', css: ".kumi-form-embed{min-height:160px}", js: "" };

/** 发布用的 Kumi 表单目录项：加载 embed.js（api 模式），把每个容器挂成对应的表单 */
export function formPublishEntry(base: string): CatalogEntry {
  const src = JSON.stringify(`${base.replace(/\/+$/, "")}/f/embed.js`).replace(/</g, "\\u003c");
  return {
    id: FORM_COMPONENT_ID,
    settings: FORM_SETTINGS,
    html: '<div class="kumi-form-embed"></div>',
    css: ".kumi-form-embed{min-height:160px}",
    js:
      `var s=document.createElement("script");s.src=${src};s.async=true;s.setAttribute("data-mode","api");` +
      `s.onload=function(){var K=window.KumiForm;if(!K)return;document.querySelectorAll(".kumi-form-embed[data-form]").forEach(function(el){K.mount(el,el.getAttribute("data-form"),{channel:"embed"})})};document.head.appendChild(s);`,
  };
}

/**
 * 站内触达弹窗里的 Kumi 表单（计划 2026-11-22-ptengine-native Task 27，CP-22）：编译时只出一个带 data-form 的空容器、不带脚本——
 * 弹窗由 Ptengine 的追踪代码渲染，不跑组件脚本；容器随后由 server/onsite/envelope.ts 换成表单页的 iframe（地址带 onsite=<这条的 id>）。
 */
export const FORM_POPUP_ENTRY: CatalogEntry = { id: FORM_COMPONENT_ID, settings: FORM_SETTINGS, html: '<div class="kumi-form-embed"></div>', css: "", js: "" };

const parseJson = <T,>(s: unknown, fallback: T): T => {
  if (typeof s !== "string") return (s as T) ?? fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

const entryOf = (id: string, data: any): CatalogEntry => ({ id, settings: Array.isArray(data?.settings) ? data.settings : parseJson(data?.settings, []), html: String(data?.html ?? ""), css: String(data?.css ?? ""), js: String(data?.js ?? "") });

/** 按调用者的可见性取目录项；取不到（不存在 / 没权限 / 回收站）记进 missing */
export async function catalogFor(ctx: Context, ids: string[]): Promise<{ entries: Catalog; missing: string[] }> {
  const entries: Record<string, CatalogEntry> = {};
  const missing: string[] = [];
  for (const id of [...new Set(ids)].slice(0, 200)) {
    if (id === FORM_COMPONENT_ID) {
      entries[id] = FORM_CANVAS_ENTRY;
      continue;
    }
    const a = await getAsset(asUser(ctx), id, { kinds: ["lp_component"] }).catch(() => null);
    if (a) entries[id] = entryOf(id, a.data);
    else missing.push(id);
  }
  return { entries, missing };
}

// ── 编译依赖 ───────────────────────────────────────────────────────────

export type ComponentDeps = { catalog: Catalog; missing: string[]; forms: Map<string, string | null> };

/** 编译这份源要用的组件（按调用者可见性，现在的内容）与表单的公开码（没发布 / 看不到为 null） */
export async function componentDeps(ctx: Context, source: string, base = publicBaseUrl()): Promise<ComponentDeps> {
  const refs = referencesIn(source);
  const { entries, missing } = await catalogFor(ctx, refs.components);
  const catalog: Record<string, CatalogEntry> = { ...entries, [FORM_COMPONENT_ID]: formPublishEntry(base) };
  const forms = new Map<string, string | null>();
  for (const fid of refs.forms) {
    const a = await getAsset(asUser(ctx), fid, { kinds: ["form"], withData: false }).catch(() => null);
    const row = a ? await repo(Forms).findOne({ where: { id: fid, workspaceId: ctx.workspaceId }, select: { id: true, code: true, publishedVersion: true } }) : null;
    forms.set(fid, row?.publishedVersion && /^[a-z0-9]{10}$/.test(row.code) ? row.code : null);
  }
  return { catalog, missing, forms };
}

/** 编译前处理 Kumi 表单的壳：把表单的公开码写进设置（渲染成容器上的 data-form）。只改要导出的那份文档，不改源 */
export function prepareForms(doc: Document, forms: Map<string, string | null>): void {
  for (const s of shellsIn(doc)) {
    if (s.componentId !== FORM_COMPONENT_ID) continue;
    const code = forms.get(formIdOf(s));
    if (code) s.el.setAttribute("data-pt-component-settings", JSON.stringify({ ...s.settings, "data-form": code }));
  }
}

/** 组件相关的检查：缺的组件、没发布的表单（都阻止发布） */
export function componentIssues(doc: Document, deps: ComponentDeps) {
  const out: { rule: string; ptId?: string; params?: Record<string, string>; blocking: true; severity: "error" }[] = [];
  const missing = new Set(deps.missing);
  for (const s of shellsIn(doc)) {
    if (missing.has(s.componentId)) out.push({ rule: "COMPONENT_MISSING", ...(s.ptId ? { ptId: s.ptId } : {}), params: { componentId: s.componentId }, blocking: true, severity: "error" });
    else if (s.componentId === FORM_COMPONENT_ID && !deps.forms.get(formIdOf(s))) out.push({ rule: "FORM_NOT_PUBLISHED", ...(s.ptId ? { ptId: s.ptId } : {}), params: { formId: formIdOf(s) }, blocking: true, severity: "error" });
  }
  return out;
}

// ── 引用关系 ───────────────────────────────────────────────────────────

/** 按草稿 + 线上版本里的壳重算这份页面引用了哪些组件 / 表单 */
export async function recomputeUsage(workspaceId: string, pageId: string): Promise<void> {
  const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId }, select: { id: true, draftSha: true, publishedVersion: true } });
  if (!row) return;
  const ids = new Set<string>();
  const add = (source: string) => {
    const r = referencesIn(source);
    for (const id of [...r.components, ...r.forms]) if (id.length <= 64) ids.add(id);
  };
  add(await getBlobText(workspaceId, row.draftSha));
  if (row.publishedVersion) {
    const v = await repo(LandingPageVersions).findOne({ where: { pageId, version: row.publishedVersion }, select: { pageId: true, version: true, sourceSha: true } });
    if (v) add(await getBlobText(workspaceId, v.sourceSha));
  }
  await repo(LandingPageComponents).delete({ workspaceId, pageId });
  if (ids.size) await repo(LandingPageComponents).insert([...ids].map((componentId) => ({ pageId, componentId, workspaceId })));
}

// ── 组件资产 ───────────────────────────────────────────────────────────

/** 设置项契约：id 合法且不重复、类型认得、默认值类型对（enum 的默认值在取值里） */
function checkSettings(raw: unknown): ComponentSettingSpec[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > LIMITS.settings) fail(400, "组件的设置项格式不对", undefined, { code: "invalid_component" });
  const seen = new Set<string>();
  const out: ComponentSettingSpec[] = [];
  for (const s of raw as any[]) {
    const ok =
      s &&
      typeof s === "object" &&
      typeof s.id === "string" &&
      SETTING_ID.test(s.id) &&
      !/^on/i.test(s.id) &&
      !seen.has(s.id) &&
      SETTING_TYPES.has(s.type) &&
      (s.type === "number" ? typeof s.default === "number" : s.type === "boolean" ? typeof s.default === "boolean" : s.type === "list" ? Array.isArray(s.default) : s.type === "json" ? s.default !== undefined : typeof s.default === "string") &&
      (s.type !== "enum" || (Array.isArray(s.values) && s.values.every((v: unknown) => typeof v === "string") && s.values.includes(s.default)));
    if (!ok) fail(400, "组件的设置项格式不对", undefined, { code: "invalid_component", details: { setting: typeof s?.id === "string" ? s.id.slice(0, 64) : null } });
    seen.add(s.id);
    out.push(s.type === "enum" ? { id: s.id, type: "enum", values: s.values, default: s.default } : ({ id: s.id, type: s.type, default: s.default } as ComponentSettingSpec));
  }
  return out;
}

// i18n-ignore：结构 · js 里加载外部脚本的写法（import()、importScripts、带 http(s) 地址的 src 赋值、<script 标签）；没命中就照常保存。
// 只是提示性的拦截（挡住常见写法、给 AI 一个明确的拒收理由），不是安全边界：JS 能拼出任意地址。真正的边界是组件脚本只在
// 组件沙箱（画布）与发布页（Kumi 托管页的 CSP：script-src 只认成品里的脚本哈希与 Kumi 自己的源）里运行
const EXTERNAL_SCRIPT = /<script|importScripts\s*\(|\bimport\s*\(\s*["'`]?\s*(?:https?:)?\/\/|\.src\s*=\s*["'`]\s*(?:https?:)?\/\/|setAttribute\s*\(\s*["']src["']\s*,\s*["'`]\s*(?:https?:)?\/\//i;

/** html / css / js 的护栏 */
function checkCode(input: ComponentInput): { html: string; css: string; js: string } {
  const html = String(input.html ?? "").trim();
  const css = String(input.css ?? "");
  const js = String(input.js ?? "");
  if (!html || Buffer.byteLength(html) > LIMITS.html || Buffer.byteLength(css) > LIMITS.css || Buffer.byteLength(js) > LIMITS.js)
    fail(400, "组件的 HTML、CSS、JS 各不能超过 200KB，HTML 不能为空", undefined, { code: "invalid_component" });
  const frag = core.parseFragment(core.parse("<!DOCTYPE html><html><head></head><body></body></html>"), html);
  const roots = Array.from(frag.childNodes).filter((n) => n.nodeType === 1 || (n.nodeType === 3 && (n.textContent ?? "").trim()));
  if (roots.length !== 1 || roots[0]!.nodeType !== 1) fail(400, "组件的 HTML 要有且只有一个根元素", undefined, { code: "invalid_component" });
  if (core.guards.rejectExecutableContent(frag)) fail(400, "组件的 HTML 里不能有脚本或事件属性，脚本请写在 JS 里", undefined, { code: "invalid_component" });
  if (EXTERNAL_SCRIPT.test(js) || /<\/?script/i.test(css)) fail(400, "组件的脚本不能加载外部脚本", undefined, { code: "invalid_component" });
  return { html, css, js };
}

/** 建或改一个组件（改 = 新版本）；返回组件 id。编辑者以上，改别人的组件要有编辑权限 */
export async function saveComponent(ctx: Context, input: ComponentInput): Promise<{ id: string; version?: number }> {
  requireEdit(ctx);
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!name) fail(400, "组件要有名字", undefined, { code: "invalid_component" });
  const code = checkCode(input);
  const settings = checkSettings(input.settings);
  const defaults = input.defaultSettings && typeof input.defaultSettings === "object" && !Array.isArray(input.defaultSettings) ? (input.defaultSettings as Record<string, unknown>) : Object.fromEntries(settings.map((s) => [s.id, s.default]));
  const data = { ...code, settings, defaultSettings: defaults };
  if (input.id) {
    if (input.id === FORM_COMPONENT_ID) fail(400, "内置组件不能修改", undefined, { code: "invalid_component" });
    // 先核对是组件、且能编辑：updateAsset 只看编辑权限不看类型，传别的资产的 id 会先把它改掉
    await getAsset(asUser(ctx), input.id, { kinds: ["lp_component"], need: "edit", withData: false });
    const a = await updateAsset(asUser(ctx), input.id, { name, data });
    return { id: a.id, ...(typeof (a as { version?: unknown }).version === "number" ? { version: (a as { version: number }).version } : {}) };
  }
  const id = `lp_component_${randomUUID().replaceAll("-", "")}`;
  const a = await createAsset(asUser(ctx), "lp_component", name, data, { id, locatorId: id });
  return { id: a.id };
}

export async function listComponents(ctx: Context, q?: string | null): Promise<ComponentSummary[]> {
  const assets = await findVisible(asUser(ctx), { kinds: ["lp_component"] });
  const needle = (q ?? "").trim().toLowerCase();
  const hits = needle ? assets.filter((a) => a.name.toLowerCase().includes(needle) || (a.description ?? "").toLowerCase().includes(needle)) : assets;
  const ownerIds = [...new Set(hits.map((a) => a.ownerId))];
  const owners = new Map(ownerIds.length ? (await repo(Users).find({ where: { id: In(ownerIds) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  return hits
    .map((a) => {
      const s = (a.summary ?? {}) as { settings?: number; hasJs?: boolean };
      return { id: a.id, name: a.name, settings: Number(s.settings ?? 0), hasJs: !!s.hasJs, ownerName: owners.get(a.ownerId) ?? "", updatedAt: a.updatedAt };
    })
    .sort((x, y) => y.updatedAt - x.updatedAt);
}

/** 组件详情：内容 + 用到它的落地页（只列调用者看得到的） */
export async function getComponent(ctx: Context, id: string): Promise<ComponentRecord> {
  const a = await getAsset(asUser(ctx), id, { kinds: ["lp_component"] });
  const uses = await repo(LandingPageComponents).find({ where: { workspaceId: ctx.workspaceId, componentId: a.id } });
  const pages = uses.length ? await findVisible(asUser(ctx), { kinds: ["landing_page"] }) : [];
  const usedIds = new Set(uses.map((u) => u.pageId));
  const d = a.data ?? {};
  return {
    id: a.id,
    name: a.name,
    html: String(d.html ?? ""),
    css: String(d.css ?? ""),
    js: String(d.js ?? ""),
    settings: Array.isArray(d.settings) ? d.settings : [],
    defaultSettings: d.defaultSettings && typeof d.defaultSettings === "object" ? d.defaultSettings : {},
    permission: a.permission,
    updatedAt: a.updatedAt,
    usedBy: pages.filter((p) => usedIds.has(p.id)).map((p) => ({ id: p.id, name: p.name })),
  };
}
