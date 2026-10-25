/**
 * 本体设置（计划 M1-12 第 1 项）：设置项从定义里读——来源绑定的 input、map 的 find 条件、下推筛选模板里引用的 {{setting.<key>}}。
 * 每一项：字段名（key）、用在哪个集成的哪个调用参数、哪些对象类型的实时查询要用（说明）、必填（有来源用它）、类型（文本）。
 * 设置存在公共本体上（PATCH /api/ontology/core { settings }），保存后立即生效，不进草稿、不用重新发布；场景用公共本体的设置。
 */
import { parseHash, type Route } from "@/app/routes";
import { go, replaceRoute } from "@/app/useRoute";
import { joinList, t } from "@/lib/i18n";
import type { MapExpr, OntologyDef, SourceBinding } from "../../../shared/ontology/types.ts";

export type SettingUse = { integration: string; params: string[]; types: string[] };
export type SettingField = {
  key: string;
  /** 有来源用它（没填时实时查询这个来源会失败） */
  required: boolean;
  /** 只有文本：设置里不放密钥，账号 ID 之类按文本存 */
  type: "text";
  uses: SettingUse[];
  value: string;
  missing: boolean;
};

const REF = /\{\{\s*setting\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const keysIn = (s: string) => [...s.matchAll(REF)].map((m) => m[1]);

/** 取一个值里所有字符串引用的设置项，带上它在 input 里的位置（顶层参数名） */
function walk(v: unknown, path: string[], out: { key: string; param: string }[]) {
  if (typeof v === "string") {
    for (const key of keysIn(v)) out.push({ key, param: path.join("/") });
  } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, String(i)], out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, [...path, k], out);
}

const mapRefs = (map: Record<string, MapExpr>) =>
  Object.values(map ?? {}).flatMap((m) => (m && typeof m === "object" && "find" in m && m.find ? Object.values(m.find.where ?? {}).flatMap((w) => keysIn(String(w))) : []));

/** 一个来源绑定用到的设置项（input、map 的 find 条件、下推筛选模板里的 {{setting.x}}） */
export function settingKeysOfSource(s: Pick<SourceBinding, "input" | "map" | "filters">): string[] {
  const refs: { key: string; param: string }[] = [];
  walk(s.input ?? {}, [], refs);
  return [...new Set([...refs.map((r) => r.key), ...mapRefs(s.map), ...(s.filters ?? []).flatMap((f) => keysIn(f.template ?? ""))])];
}

/**
 * 跟着别的设置一起带上的值（选 Ptengine 站点时带上站点域名，用来和广告落地页对上）：不单独列成一项；
 * 手改那一项（不是从列表里选）时清掉，免得留着旧站点的域名
 */
export const COMPANION_SETTINGS: Record<string, string> = { ptengine_site_domain: "ptengine_profile_id" };
export const companionsOf = (key: string): string[] => Object.entries(COMPANION_SETTINGS).filter(([, parent]) => parent === key).map(([k]) => k);

/**
 * 表单字段：定义（草稿、已发布，按顺序合并）里引用到的设置项在前，按第一次出现的顺序；
 * 已经填过、但定义里没有来源再用的放后面（可选，可以清空）；要定位的 focus 不在里面时也加上（例如场景的来源用到）。
 */
export function settingFields(defs: (OntologyDef | null | undefined)[], values: Record<string, string>, focus?: string): SettingField[] {
  const byKey = new Map<string, Map<string, { params: Set<string>; types: Set<string> }>>();
  const touch = (key: string, integration: string, type: string, param?: string) => {
    if (!byKey.has(key)) byKey.set(key, new Map());
    const m = byKey.get(key)!;
    if (!m.has(integration)) m.set(integration, { params: new Set(), types: new Set() });
    const u = m.get(integration)!;
    if (param) u.params.add(param);
    u.types.add(type);
  };
  for (const def of defs)
    for (const ty of def?.types ?? [])
      for (const s of ty.sources ?? []) {
        const refs: { key: string; param: string }[] = [];
        walk(s.input ?? {}, [], refs);
        for (const r of refs) touch(r.key, s.integration, ty.title || ty.name, r.param);
        for (const key of mapRefs(s.map)) touch(key, s.integration, ty.title || ty.name);
        for (const f of s.filters ?? []) for (const key of keysIn(f.template ?? "")) touch(key, s.integration, ty.title || ty.name, f.param.replace(/^\//, ""));
      }
  const field = (key: string, required: boolean, uses: SettingUse[]): SettingField => {
    const value = values[key] ?? "";
    return { key, required, type: "text", uses, value, missing: required && !value.trim() };
  };
  const out = [...byKey.entries()].map(([key, m]) => field(key, true, [...m.entries()].map(([integration, u]) => ({ integration, params: [...u.params], types: [...u.types] }))));
  if (focus && !byKey.has(focus)) out.push(field(focus, true, []));
  for (const key of Object.keys(values)) if (!byKey.has(key) && key !== focus && !COMPANION_SETTINGS[key]) out.push(field(key, false, []));
  return out;
}

/** 字段的说明行：「调用 meta-ads 时填进参数 ad_account_id」（用于哪些类型另见 settingTypes：类型标题是用户写的，界面单独标成用户内容） */
export function settingHelp(f: SettingField): string {
  if (!f.required) return t("定义里已经没有来源用它，可以清空。");
  if (!f.uses.length) return t("实时查询要用它。");
  return f.uses
    .map((u) => (u.params.length ? t("调用 {integration} 时填进参数 {params}", { integration: u.integration, params: joinList(u.params) }) : t("调用 {integration} 时用它", { integration: u.integration })))
    .reduce((a, b) => t("{a}；{b}", { a, b }));
}

/** 哪些对象类型的实时查询用它（类型标题） */
export const settingTypes = (f: SettingField): string[] => [...new Set(f.uses.flatMap((u) => u.types))];

/** 「去填写」去哪：公共本体页上就地打开设置（保留页签、对象），其他地方跳到公共本体再打开 */
export function settingsRoute(key: string, current: Route): Route {
  return current.name === "ontologyCore" ? { ...current, settings: key } : { name: "ontologyCore", settings: key };
}

/** 打开本体设置并定位到 key：已经在公共本体页上就地打开（替换地址，不堆历史），否则跳过去 */
export function openSettings(key: string) {
  const current = parseHash(window.location.hash);
  const next = settingsRoute(key, current);
  if (current.name === "ontologyCore") replaceRoute(next);
  else go(next);
}
