// 先预览、后确认（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.7）的纯函数：前后端共用。
//   - resolvePreview：按声明把「这次要提交的参数」和 lookups 的结果映射成组件字段与影响面——预览只来自参数与读操作结果，
//     不由模型另写，所以和实际发出去的一致；
//   - changedPaths / withinEditable：修改后执行时比对改动，只允许落在 editable 里；
//   - previewCard：把确认卡上的预览包成卡片组件能渲染的样子（图片字符串换成 ImageRef，渠道规则照算）。
import { channelWarnings } from "../channel-rules.ts";
import type { PreviewComponent, PreviewImpactFormat, PreviewSpec, ResolvedCard, PreviewView } from "./types.ts";
import { getPointer, isObject, setPointer } from "./values.ts";

export const LOOKUP_REF = /^lookup:([a-z][a-z0-9_]{0,39})#((?:\/.*)?)$/;
export const LOOKUP_ID = /^[a-z][a-z0-9_]{0,39}$/;
export const PREVIEW_LOOKUP_TIMEOUT_MS = 5_000;

export type LookupOutcome = { ok: boolean; value?: unknown; error?: string };

/** 一个字段的值：/pointer → 参数；lookup:id#/pointer → 查数结果；其余是常量。取不到返回 undefined，失败的 lookup 标 failed */
function valueOf(ref: unknown, args: unknown, lookups: Record<string, LookupOutcome>): { value: unknown; failed?: boolean } {
  if (typeof ref !== "string") return { value: ref };
  if (ref.startsWith("/")) return { value: getPointer(args, ref) };
  const m = LOOKUP_REF.exec(ref);
  if (m) {
    const l = lookups[m[1]];
    if (!l || !l.ok) return { value: undefined, failed: true };
    return { value: getPointer(l.value, m[2]) };
  }
  return { value: ref };
}

/** lookup 的输入：值是 /pointer 的从参数里取，其余原样 */
export function lookupInput(input: Record<string, unknown> | undefined, args: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const x = typeof v === "string" && v.startsWith("/") ? getPointer(args, v) : v;
    if (x !== undefined) out[k] = x;
  }
  return out;
}

export function resolvePreview(
  spec: PreviewSpec,
  args: unknown,
  lookups: Record<string, LookupOutcome>,
): { data: Record<string, unknown>; impact: PreviewView["impact"]; fields: Record<string, string> } {
  const data: Record<string, unknown> = {};
  const fields: Record<string, string> = {};
  for (const [key, ref] of Object.entries(spec.fields)) {
    const v = valueOf(ref, args, lookups).value;
    if (v !== undefined) data[key] = v;
    if (typeof ref === "string" && ref.startsWith("/")) fields[key] = ref;
  }
  const impact = (spec.impact ?? []).map((i) => {
    const v = valueOf(i.value, args, lookups);
    return { label: i.label, value: v.value ?? null, ...(i.format ? { format: i.format as PreviewImpactFormat } : {}), ...(v.failed ? { failed: true } : {}) };
  });
  return { data, impact, fields };
}

/** 两份参数之间改了哪些路径（对象逐键比，数组与基本类型整体比），按路径排序 */
export function changedPaths(a: unknown, b: unknown, base = ""): string[] {
  if (isObject(a) && isObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    return keys.flatMap((k) => changedPaths(a[k], b[k], `${base}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`)).sort();
  }
  // 等长数组逐项比（例如本体变更清单只改第 3 条的名称：/changes/2/value/title）；长度变了算整个数组改了
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.flatMap((x, i) => changedPaths(x, b[i], `${base}/${i}`)).sort();
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [base || "/"];
}

/** 改动的路径是否落在某个可编辑路径之内（等于它或在它下面） */
export const withinEditable = (path: string, editable: string[]) => editable.some((e) => path === e || path.startsWith(e + "/"));

/** 把预览里改过的组件字段写回参数（界面「修改」用：字段 → 参数路径） */
export function applyFieldEdits(args: Record<string, unknown>, fields: Record<string, string>, edits: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(args);
  for (const [field, value] of Object.entries(edits)) if (fields[field]) setPointer(out, fields[field], value);
  return out;
}

const img = (v: unknown) => (typeof v === "string" ? { url: v, trusted: false } : isObject(v) && typeof v.url === "string" ? { url: v.url, trusted: false } : isObject(v) && typeof v.assetId === "string" ? { assetId: v.assetId } : null);
const imgs = (v: unknown) => (Array.isArray(v) ? v.map(img).filter(Boolean) : v === undefined ? [] : [img(v)].filter(Boolean));
const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : isObject(x) && typeof x.text === "string" ? x.text : String(x))) : typeof v === "string" ? [v] : []);
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** 确认卡上的预览 → 卡片组件能渲染的数据（字段缺了给安全的默认值，不让预览渲染失败） */
export function previewCard(view: { component: PreviewComponent; data: PreviewView["data"] }, title = ""): ResolvedCard {
  const d = view.data;
  const s = (k: string) => (d[k] === undefined || d[k] === null ? "" : String(d[k]));
  let data: Record<string, unknown>;
  switch (view.component) {
    case "meta_ad":
      data = { pageName: s("pageName"), placement: d.placement === "story" ? "story" : "feed", primaryText: s("primaryText"), headline: d.headline !== undefined ? s("headline") : undefined, description: d.description !== undefined ? s("description") : undefined, media: imgs(d.media), cta: typeof d.cta === "string" ? d.cta : "LEARN_MORE", linkUrl: s("linkUrl"), displayUrl: d.displayUrl !== undefined ? s("displayUrl") : undefined, ...(d.pageAvatar ? { pageAvatar: img(d.pageAvatar) } : {}) };
      break;
    case "google_ad":
      data = { type: "responsive_search", headlines: strs(d.headlines), descriptions: strs(d.descriptions), finalUrl: s("finalUrl"), path1: d.path1 !== undefined ? s("path1") : undefined, path2: d.path2 !== undefined ? s("path2") : undefined };
      break;
    case "email":
      data = { fromName: s("fromName"), fromAddress: s("fromAddress"), subject: s("subject"), ...(d.preheader !== undefined ? { preheader: s("preheader") } : {}), ...(d.html !== undefined ? { html: s("html") } : {}), ...(d.text !== undefined ? { text: s("text") } : {}), ...(d.recipients !== undefined ? { recipients: num(d.recipients) } : {}), ...(d.sendAt !== undefined ? { sendAt: s("sendAt") } : {}) };
      break;
    case "channel_post":
      data = { platform: s("platform"), account: s("account"), text: s("text"), media: imgs(d.media), ...(d.link !== undefined ? { link: s("link") } : {}), ...(d.scheduledAt !== undefined ? { scheduledAt: s("scheduledAt") } : {}) };
      break;
    case "diff": {
      const rows = Array.isArray(d.rows) ? d.rows : [];
      data = {
        rows: rows.filter(isObject).map((r) => ({
          label: String(r.label ?? ""),
          before: num(r.before) ?? (r.before === undefined || r.before === null ? null : String(r.before)),
          after: num(r.after) ?? (r.after === undefined || r.after === null ? null : String(r.after)),
          ...(r.unit ? { unit: String(r.unit) } : {}),
          ...(Array.isArray(r.options) && r.options.length ? { options: r.options.filter(isObject).map((o) => ({ value: String(o.value ?? ""), label: String(o.label ?? o.value ?? "") })) } : {}),
        })),
      };
      break;
    }
    case "table": {
      const rows = Array.isArray(d.rows) ? d.rows.filter(isObject) : [];
      const columns = Array.isArray(d.columns) ? d.columns : Object.keys(rows[0] ?? {}).slice(0, 12).map((k) => ({ key: k, label: k, type: "text" }));
      data = { columns, rows, select: "none" };
      break;
    }
  }
  return { type: view.component, title, data: data as never, sources: [], actions: [], warnings: channelWarnings(view.component, data) };
}

/**
 * 前后对比里的一个值：单选 / 多选属性换成选项名（「paused」→「已暂停」；多选是 JSON 数组，逐个换、用顿号连起来）；
 * 不认识的值、没有选项时原样。
 */
export function diffValueText<T extends number | string | null>(v: T, options: { value: string; label: string }[] | undefined, sep = "、"): T | string {
  if (!options?.length || typeof v !== "string") return v;
  const label = (x: string) => options.find((o) => o.value === x)?.label || x;
  if (v.startsWith("[")) {
    try {
      const list = JSON.parse(v) as unknown;
      if (Array.isArray(list) && list.every((x) => typeof x === "string")) return (list as string[]).map(label).join(sep);
    } catch {
      // 不是 JSON：按单个值
    }
  }
  return label(v);
}
