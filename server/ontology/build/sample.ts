/**
 * 取样与画像（计划 M2-3 sampleSource；设计 §3.3 sample_source、§9 Q15）：用运行者的凭据调一次集成的读动作（1 页），
 * 返回打码后的样本行（只在会话里用）和画像（只有聚合统计，可以写进草稿的 profiles）。
 * - 给了 map（或给了类型和来源绑定 id）：按属性画像，个人信息按属性的 pii 打码；
 * - 没给：按原始字段路径画像，列名或值像个人信息的打码。
 * 单次响应用引擎内部的上限（默认 8 MB，样本不进模型上下文前已经裁到 20 行）；仍然过大时系统自己缩小：
 * 带日期的保留最近的一半日期重取（直到单日），再把页大小减半（动作支持页大小时），记在 narrowed 里；用尽才报 too_large。
 */
import { ApiError, fail, resources, type Context } from "../../store";
import { engineMaxResponseBytes } from "../../integrations/engine.ts";
import { callSource, mcpSourceIntegrations } from "../mcp-source.ts";
import { tooLargeError } from "../live.ts";
import { msg, type Params } from "../../../shared/i18n/index.ts";
import { ExprError } from "../../../shared/ontology/expr.ts";
import { sourcePlatform, standardAction } from "../../../shared/ontology/standard-actions.ts";
import { applyMap, getPointer, setPointer } from "../../../shared/ontology/map-expr.ts";
import { renderInput, templateVars } from "../../../shared/ontology/template.ts";
import { maskRecord, maskPii } from "../../../shared/ontology/pii.ts";
import { addDays, rangeDays } from "../../../shared/ontology/time.ts";
import { dateInZone } from "../../../shared/ontology/expr.ts";
import { flattenRecord, piiByName, profileSample, type StoredProfile } from "../../../shared/ontology/build/profile.ts";
import { formatOf } from "../../../shared/ontology/build/values.ts";
import { envelopeOf } from "../../../shared/ontology/build/grow-type.ts";
import type { MapExpr, PropertyDef } from "../../../shared/ontology/types.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types";
import { integrationByName, refuseUnpublished, sampleable } from "./custom-sources.ts";

export const SAMPLE_ROWS_MAX = 20;

export type SampleInput = {
  /** 集成的 slug 或 id */
  integration: string;
  action: string;
  input?: Record<string, unknown>;
  /** 记录数组的位置；不给就自动找（第一个对象数组） */
  items?: string;
  /** 来源映射（属性名 → 取值）；给了就按属性画像 */
  map?: Record<string, MapExpr>;
  /** 属性定义（打码用：pii） */
  properties?: Pick<PropertyDef, "name" | "pii" | "type">[];
  /** {{setting.x}} 的值 */
  setting?: Record<string, unknown>;
  /** {{range.from}} / {{range.to}}；不给按最近 30 天 */
  range?: { from: string; to: string };
  timezone?: string;
  signal?: AbortSignal;
  /** 取样工具（sample_source）用：未发布的自定义集成不取样（平台集成照旧，见 custom-sources.ts） */
  publishedOnly?: boolean;
  /** 从零搭建（M2-11）用：另外返回原始记录、响应里除记录以外的字段、动作参数名——只在服务端用，不给模型、不落盘 */
  raw?: boolean;
};

export type SampleResult = {
  integration: { id: string; name: string; slug: string };
  action: string;
  /** 打码后的样本行（最多 20 行，只在会话里用，不落盘） */
  rows: Record<string, unknown>[];
  /** 这一页的记录数 */
  count: number;
  /** 单次响应过大、系统自动缩小后实际取样的日期范围 / 页大小（没缩小就没有） */
  narrowed?: { range?: { from: string; to: string }; pageSize?: number };
  /** 画像（只有聚合统计，可以写进草稿 profiles） */
  profile: StoredProfile;
  items: string;
  /** raw: true 时才有 */
  records?: unknown[];
  envelope?: Record<string, string>;
  inputKeys?: string[];
};

/** id → slug → 显示名（唯一匹配、取样用得了的；多个同名报歧义，未发布的自定义集成说清要先发布），都在调用者看得到的里面找 */
async function findIntegration(ctx: Context, ref: string): Promise<Resource<IntegrationConfig>> {
  // 走 MCP 的平台（Ptengine）：地址对得上的 MCP 连接当成集成（mcp-source.ts），按平台标识或连接 id 都认
  const all = [...((await resources(ctx, "integration")) as Resource<IntegrationConfig>[]), ...(await mcpSourceIntegrations(ctx))];
  const key = String(ref ?? "").trim();
  const hit = all.find((r) => r.id === key) ?? all.find((r) => r.data?.slug === key) ?? integrationByName(all, key, sampleable, refuseUnpublished);
  if (!hit) fail(404, "还没有集成「{integration}」：先让 Kumi 接入并连接", { integration: ref }, { code: "integration_missing" });
  return hit!;
}

/** 响应里第一个对象数组的位置（最多 4 层） */
export function guessItems(data: unknown, path = "", depth = 0): string | null {
  if (Array.isArray(data)) return data.length === 0 || data.some((x) => x && typeof x === "object") ? path : null;
  if (!data || typeof data !== "object" || depth >= 4) return null;
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    const p = guessItems(v, `${path}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, depth + 1);
    if (p !== null) return p;
  }
  return null;
}

function maskFlat(rec: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    const byName = piiByName(k.split("/").filter(Boolean).pop() ?? k);
    const f = typeof v === "string" ? formatOf(v) : null;
    if (f === "national_id") out[k] = maskPii({ pii: "personal", type: "text" }, v);
    else if (byName || f === "email" || f === "phone") out[k] = maskPii({ pii: byName?.level === "contact" || f ? "contact" : "personal", type: f === "email" ? "email" : f === "phone" ? "phone" : "text" }, v);
    else out[k] = v;
  }
  return out;
}

export async function sampleSource(ctx: Context, o: SampleInput): Promise<SampleResult> {
  const integ = await findIntegration(ctx, o.integration);
  if (o.publishedOnly && !sampleable(integ)) refuseUnpublished(integ);
  if (!integ.data.actions?.some((a) => a.name === o.action)) fail(400, "集成「{name}」没有读动作「{action}」：让 Kumi 补上", { name: integ.name, action: o.action }, { code: "action_missing" });
  let range = o.range;
  if (!range && templateVars(o.input ?? {}).some((v) => v.startsWith("range."))) {
    const today = dateInZone(Date.now(), o.timezone || "UTC");
    range = { from: addDays(today, -30), to: addDays(today, -1) };
  }
  const page = standardAction(sourcePlatform({ integration: integ.data.slug ?? "" }), o.action)?.page;
  let size = page?.size?.value;
  const render = (r: typeof range, sz: number | undefined): Record<string, unknown> => {
    try {
      let input = renderInput(structuredClone(o.input ?? {}), { setting: o.setting ?? {}, ...(r ? { range: r } : {}), page: sz ? { size: sz } : {} });
      if (sz && page?.size?.param && (sz !== page.size.value || getPointer(input, page.size.param) === undefined)) input = setPointer(input, page.size.param, sz);
      return input;
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      const name = String(e.params?.name ?? "");
      if (name.startsWith("setting.")) fail(400, "要先在本体设置里填「{setting}」才能取样", { setting: name.slice(8) }, { code: "missing_setting" });
      throw new ApiError(400, e.message, { params: e.params as Params, code: "bad_input" });
    }
  };
  const usesRange = !!range && templateVars(o.input ?? {}).some((v) => v.startsWith("range."));
  const narrowed: NonNullable<SampleResult["narrowed"]> = {};
  let res;
  for (;;) {
    const input = render(range, size);
    try {
      res = await callSource(ctx, integ, o.action, input, { signal: o.signal, maxBytes: engineMaxResponseBytes() });
    } catch (e) {
      if (e instanceof ApiError && e.code === "integration_not_connected") fail(409, "「{name}」还没连接：连接账号后再取样", { name: integ.name }, { code: "integration_not_connected" });
      throw e;
    }
    if (!res.ok || !res.truncated) break;
    // 取样只要少量：保留最近的一半日期再取，到单日再把页大小减半
    const days = usesRange ? rangeDays(range!) : 0;
    if (days > 1) {
      range = { from: addDays(range!.to, -(Math.ceil(days / 2) - 1)), to: range!.to };
      narrowed.range = range;
      continue;
    }
    if (size && page?.size?.param && size > 1) {
      size = Math.floor(size / 2);
      narrowed.pageSize = size;
      continue;
    }
    const e = tooLargeError(integ.name, { day: days === 1 ? range!.from : undefined, size: size && page?.size?.param ? size : undefined });
    throw new ApiError(502, e.message, { params: e.params, code: "too_large" });
  }
  if (!res.ok) fail(502, "「{name}」返回了错误（HTTP {status}），这次没取到样本", { name: integ.name, status: res.status }, { code: "platform_error" });
  const items = o.items ?? guessItems(res.data) ?? "";
  const raw = getPointer(res.data, items);
  const records: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  const source = `${integ.data.slug ?? integ.id}:${o.action}`;
  const profile = profileSample(records, o.map, { source, setting: o.setting });
  const props = o.properties ?? [];
  const rows = records.slice(0, SAMPLE_ROWS_MAX).map((r) => {
    if (!o.map) return maskFlat(flattenRecord(r));
    const mapped = applyMap(r, o.map, { setting: o.setting }).value;
    // 有属性定义按属性的 pii 打码，再按名字 / 值兜底（属性没标但看起来像个人信息）
    return maskFlat(props.length ? maskRecord(props, mapped) : mapped);
  });
  const extra = o.raw
    ? { records, envelope: envelopeOf(res.data, items), inputKeys: Object.keys((integ.data.actions?.find((a) => a.name === o.action)?.input?.properties as Record<string, unknown> | undefined) ?? {}) }
    : {};
  return { integration: { id: integ.id, name: integ.name, slug: integ.data.slug ?? "" }, action: o.action, rows, count: records.length, profile, items, ...(Object.keys(narrowed).length ? { narrowed } : {}), ...extra };
}
