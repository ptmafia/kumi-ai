/**
 * 体验记录适配器：5.0（Experience Harness，engage_version = '5.0'）。只读源码依据（backend 本地 feat/mcp-asset 1c3238a54 与 origin/develop f06a8bb16 对照）：
 * - 建：POST /api/v1/experience/assemble_experience（engagev5.controller.ts:31、contracts.ts:285-330、assemble-tool.service.ts:647-856）。INLINE + inlineVariants（1 个 = 版本 B，
 *   device 'both' → PC 与手机两个终端都开）、对照组恒为 version[0]（hasControl 后端不读，:519-565）、rates = [对照组, 版本 B]（:275-328，给了就 trafficMode CUSTOM）、
 *   受众空 = 全部访客（:149-167）、投放范围 page.when（:124-126）、幂等键 idempotencyKey（assemble-idempotency.service.ts：草稿 id = UUIDv5(sid:key)，重放不写这次的正文）。
 *   目标 / 背景是「尽力而为」的后续写（5 秒预算，:775-886）、防闪烁不在 assemble 契约里——所以建完再同步调一次 update_experience 写防闪烁与目标。
 * - 建没建成：GET assemble_experience/status?idempotencyKey=（:167-177）→ done / pending / none。
 * - 改流量：POST update_experience_rates（mode CUSTOM，覆盖每个版本含对照组，合计 1；experience-tool.service.ts:114-173、770-846）。运行中改了 hasSync = false，要再发布才生效。
 * - 详情：GET /api/v1/experience/experience/:id（experience-tool.service.ts:275-315、396-463）：按请求头 sid 核对归属（不一致 403 / 新版 404 PTX_PROFILE_ACCESS_DENIED），
 *   不是 5.0 的 400；返回里没有 sid——归属由列表核对。
 * - 列表：GraphQL queryHarnessExperienceList(profileId)（engagev4-list.resolver.ts:42-47，按 sid 查 engage_version 不是 3.0 / 4.0 的）。
 * - 报告：POST /api/v1/data-query scenario experience_abtest_report（experience-abtest-report.scenario.ts、handler.ts:1020-1125；valueFormat raw：versionId、versionName、
 *   versionRate、viewUU、每个目标 <名>-goalUU / -goalRate / -uplift / -probabilityToBeBest，列按 metadata.column_meta 的 name / goalId 认，不按列标题）。
 *   要档案开通新版分析（ptengineV5，否则 403 PROFILE_NOT_AUTHORIZED）；业务错误是 HTTP 200 + status: "error"。
 * - 预览：POST preview_inline_version（experience-tool.service.ts:856-906）→ { previewKey: 'v4-<uuid>', inlineFlag }。
 * - 换版本 B 的改动：POST update_experience_creatives（origin/develop experience-tool.service.ts:682-790、contracts.ts:475-503）：整表重建，
 *   按 inlineVariants[i].versionId 沿用版本 id（对照组按 controlGroup 沿用）；不带 summary 会改名「变体 1」、不带 rates 会均分并改成 AVERAGE——两样都原样带上。
 * - 发布 / 停止 / 推全走两代共用的 GraphQL（index.ts）。
 */
import { createHash } from "node:crypto";
import type { Context } from "../../../store";
import { callProfileJson } from "../proxy.ts";
import type { LoadedProfile } from "../profiles.ts";
import { HARNESS_LIST_QUERY, V5_PATHS, v5Audience, v5Page } from "./wire.ts";
import { asStatus, dayOf, daysBetween, editedInPtengine, emptyNumbers, engageError, engageMismatch, gql, num, numOrNull, rest, variantChanges, type DeliveryNumbers, type DeliveryQuery, type DeliveryReport, type EngageDetail, type EngageImpl, type EngageListItem, type EngageReport } from "./common.ts";

/** Kumi 幂等键 → 5.0 幂等键（8–128 位 [A-Za-z0-9_-]；按档案区分） */
export const v5IdemKey = (sid: string, idemKey: string): string => `kumi_${createHash("sha256").update(`${sid}:${idemKey}`).digest("hex").slice(0, 40)}`;

type V5Detail = {
  id?: unknown;
  status?: unknown;
  engageVersion?: unknown;
  antiFlicker?: unknown;
  hasSync?: unknown;
  trafficMode?: unknown;
  goalBindings?: { id?: unknown }[];
  versions?: { id?: unknown; name?: unknown; rate?: unknown; controlGroup?: unknown; terminals?: unknown }[];
};

type HarnessItem = { id?: unknown; sid?: unknown; name?: unknown; status?: unknown; engageVersion?: unknown };

async function harnessList(ctx: Context, p: LoadedProfile): Promise<HarnessItem[]> {
  const list = await gql<HarnessItem[] | null>(ctx, p, HARNESS_LIST_QUERY, { profileId: p.row.sid }, "queryHarnessExperienceList");
  return Array.isArray(list) ? list : [];
}

export const v5: EngageImpl = {
  async create(ctx, p, input) {
    const r = await rest<{ experienceDraftId?: unknown; idempotentReplay?: unknown }>(ctx, p, {
      method: "POST",
      path: V5_PATHS.assemble,
      body: {
        brief: { summary: input.name, scene: "other", rawGoal: "" },
        audience: v5Audience(),
        page: v5Page(input.baseUrl),
        inlineVariants: [{ changes: input.changes, summary: input.variantName, device: "both" }],
        inlineBaseUrl: input.baseUrl,
        hasControl: true,
        rates: [input.rates.control, input.rates.variant],
        ...(input.goals.length ? { goalBindings: input.goals.map((g) => ({ id: g.id, source: g.source ?? "ptx", mode: g.mode ?? "impression" })) } : {}),
        ...(input.hypothesis?.trim() ? { context: { hypothesis: input.hypothesis.trim().slice(0, 1000), createdVia: "kumi" } } : {}),
        idempotencyKey: v5IdemKey(p.row.sid, input.idemKey),
      },
    });
    const id = typeof r.experienceDraftId === "string" ? r.experienceDraftId : "";
    if (!id || !(await this.owns(ctx, p, id))) throw engageMismatch("created");
    // 防闪烁与目标：assemble 里不收 / 只是尽力而为，同步再写一次
    await rest(ctx, p, { method: "POST", path: V5_PATHS.update, body: { experienceId: id, patch: { antiFlicker: input.antiFlicker, goalBindings: input.goals.map((g) => ({ id: g.id, source: g.source ?? "ptx", mode: g.mode ?? "impression" })) } } });
    return { engageId: id, replayed: r.idempotentReplay === true };
  },

  async bindGoals(ctx, p, d, goals) {
    await rest(ctx, p, { method: "POST", path: V5_PATHS.update, body: { experienceId: d.id, patch: { goalBindings: goals.map((g) => ({ id: g.id, source: g.source ?? "ptx", mode: g.mode ?? "impression" })) } } });
  },

  async status(ctx, p, idemKey) {
    const r = await rest<{ state?: unknown; experienceDraftId?: unknown }>(ctx, p, { method: "GET", path: V5_PATHS.assembleStatus, query: { idempotencyKey: v5IdemKey(p.row.sid, idemKey) } });
    if (r.state === "done" && typeof r.experienceDraftId === "string") return { state: "done", engageId: r.experienceDraftId };
    return r.state === "pending" ? { state: "pending" } : { state: "none" };
  },

  async owns(ctx, p, engageId) {
    return (await harnessList(ctx, p)).some((x) => x.id === engageId && x.sid === p.row.sid && x.engageVersion === "5.0");
  },

  async list(ctx, p, ids) {
    const want = new Set(ids);
    return (await harnessList(ctx, p))
      .filter((x) => x.sid === p.row.sid && typeof x.id === "string" && (!ids.length || want.has(x.id)))
      .map((x): EngageListItem => ({ id: x.id as string, name: String(x.name ?? ""), status: asStatus(x.status), engageVersion: String(x.engageVersion ?? "") }));
  },

  async detail(ctx, p, engageId) {
    const d = await rest<V5Detail>(ctx, p, { method: "GET", path: `${V5_PATHS.detail}${engageId}` });
    if (d.id !== engageId || d.engageVersion !== "5.0" || !Array.isArray(d.versions)) throw engageMismatch("detail");
    return {
      id: engageId,
      status: asStatus(d.status),
      engageVersion: "5.0",
      antiFlicker: d.antiFlicker === true,
      hasSync: d.hasSync !== false,
      trafficMode: typeof d.trafficMode === "string" ? d.trafficMode : null,
      goals: (d.goalBindings ?? []).map((g) => String(g?.id ?? "")).filter(Boolean),
      versions: d.versions.map((v) => ({ id: String(v?.id ?? ""), name: String(v?.name ?? ""), rate: num(v?.rate), control: v?.controlGroup === true, changes: v?.controlGroup === true ? [] : variantChanges(v?.terminals) })),
      edited: editedInPtengine(d.versions),
    } satisfies EngageDetail;
  },

  async updateRates(ctx, p, d, rates) {
    const control = d.versions.find((v) => v.control);
    const variant = d.versions.find((v) => !v.control);
    if (!control || !variant || d.versions.length !== 2) throw engageMismatch("versions");
    await rest(ctx, p, { method: "POST", path: V5_PATHS.rates, body: { experienceId: d.id, mode: "CUSTOM", rates: [{ versionId: control.id, rate: rates.control }, { versionId: variant.id, rate: rates.variant }] } });
  },

  async updateChanges(ctx, p, d, changes) {
    const control = d.versions.find((v) => v.control);
    const variant = d.versions.find((v) => !v.control);
    if (!control || !variant) throw engageMismatch("versions");
    await rest(ctx, p, { method: "POST", path: V5_PATHS.creatives, body: { experienceId: d.id, inlineVariants: [{ versionId: variant.id, changes, summary: variant.name, device: "both" }], rates: [control.rate, variant.rate] } });
  },

  async report(ctx, p, d, q) {
    const timeRange = q.start && q.end ? { key: "custom", startTime: q.start, endTime: q.end } : undefined;
    const r = await callProfileJson(ctx, p, {
      kind: "rest",
      method: "POST",
      path: "/api/v1/data-query",
      body: { profile_id: p.row.sid, scenario: "experience_abtest_report", source: "kumi-abtest", include_debug: false, params: { experienceId: d.id, valueFormat: "raw", ...(timeRange ? { timeRange } : {}) } },
    });
    const body = r.json as { status?: unknown; results?: { rows?: unknown[][]; metadata?: { column_meta?: { name?: string; goalId?: string }[] } }[] } | null;
    if (r.status >= 300 || !body || body.status !== "success") throw engageError(r.status >= 300 ? r.status : 200, body, p);
    const res = body.results?.[0];
    const meta = res?.metadata?.column_meta ?? [];
    const col = (name: string) => meta.findIndex((m) => m?.name === name);
    const goalIds = [...new Set(meta.map((m) => m?.goalId).filter((g): g is string => typeof g === "string"))].filter((g) => !q.goalId || g === q.goalId);
    const goalCol = (goalId: string, suffix: string) => meta.findIndex((m) => m?.goalId === goalId && typeof m.name === "string" && m.name.endsWith(suffix) && !m.name.includes("-goalValue"));
    const controlIds = new Set(d.versions.filter((v) => v.control).map((v) => v.id));
    const rows = Array.isArray(res?.rows) ? res!.rows! : [];
    return {
      versions: rows.map((row) => {
        const id = String(row[col("versionId")] ?? "");
        return {
          id,
          name: String(row[col("versionName")] ?? ""),
          control: controlIds.has(id),
          rate: num(row[col("versionRate")]),
          views: num(row[col("viewUU")]),
          goals: goalIds.map((g) => ({ goalId: g, conversions: num(row[goalCol(g, "-goalUU")]), rate: num(row[goalCol(g, "-goalRate")]), uplift: numOrNull(row[goalCol(g, "-uplift")]), probability: numOrNull(row[goalCol(g, "-probabilityToBeBest")]) })),
        };
      }),
    } satisfies EngageReport;
  },

  async previewKey(ctx, p, d, changes) {
    const variant = d.versions.find((v) => !v.control);
    if (!variant) throw engageMismatch("versions");
    const r = await rest<{ previewKey?: unknown; inlineFlag?: unknown }>(ctx, p, { method: "POST", path: V5_PATHS.preview, body: { experienceId: d.id, versionId: variant.id, variant: { changes: changes ?? variant.changes, summary: variant.name, device: "both" } } });
    if (typeof r.previewKey !== "string" || !/^v\d+-/.test(r.previewKey)) throw engageMismatch("preview");
    return { previewKey: r.previewKey, inlineFlag: r.inlineFlag === true };
  },
};

// ── 站内触达的报告（计划 Task 31；5.0 记录时用——站内触达现在只建 4.0，PQ-22 / 23 答复后开放 5.0 再接上）──────────────
/**
 * 只读源码依据（backend src/components/ai-platform/data-query/scenario-registry/scenarios/experience-report.scenario.ts、services/experience-report.service.ts）：
 * POST /api/v1/data-query scenario experience_report（整条体验合计，不分版本）。结果 columns / rows / metadata.column_meta：viewUU、[clickUU / closeUU]（弹窗类）、[submitUU]（有表单）、
 * 每个目标 `<目标名>-goalUU`（column_meta 带 goalId，按 goalId 认列，不按目标名）；dimension 给 date 时第一列 dimensionValue 是日子（趋势），给 terminalType 时是
 * session_device_type 的值（PC / Smartphone / Tablet，elasticsearch-param.ts DeviceTypeStringMap）。timeRange 用 { key: "custom", startTime, endTime }（含两端，与 A/B 报告同一写法）。
 * 业务错误是 HTTP 200 + status: "error"；要档案开通新版分析（ptengineV5）。
 */
export type DataQueryCall = (body: Record<string, unknown>) => Promise<{ status: number; json: unknown }>;
type DqResult = { rows?: unknown[][]; metadata?: { column_meta?: Record<string, { goalId?: string } | undefined> | { name?: string; goalId?: string }[] } };

export async function v5DeliveryReport(call: DataQueryCall, errorOf: (status: number, body: unknown) => Error, p: LoadedProfile, engageId: string, q: DeliveryQuery): Promise<DeliveryReport> {
  const one = async (dimension: string | null) => {
    const r = await call({ profile_id: p.row.sid, scenario: "experience_report", source: "kumi-onsite", include_debug: false, params: { experienceId: engageId, timeRange: { key: "custom", startTime: q.start, endTime: q.end }, limit: 400, ...(dimension ? { dimension } : {}) } });
    const body = r.json as { status?: unknown; results?: DqResult[] } | null;
    if (r.status >= 300 || !body || body.status !== "success") throw errorOf(r.status >= 300 ? r.status : 200, body);
    const res = body.results?.[0];
    // column_meta：服务端是「列名 → 说明」的对象（experience-report.service.ts:204-213）；也认数组写法
    const metaRaw = res?.metadata?.column_meta ?? {};
    const meta: { name: string; goalId?: string }[] = Array.isArray(metaRaw) ? metaRaw.map((m) => ({ name: String(m?.name ?? ""), goalId: m?.goalId })) : Object.entries(metaRaw).map(([name, m]) => ({ name, goalId: m?.goalId }));
    const col = (name: string) => meta.findIndex((m) => m.name === name);
    const goalCol = (goalId: string) => meta.findIndex((m) => m.goalId === goalId && m.name.endsWith("-goalUU"));
    const numbers = (row: unknown[]): DeliveryNumbers => ({
      views: num(row[col("viewUU")]),
      clicks: num(row[col("clickUU")]),
      closes: num(row[col("closeUU")]),
      submits: num(row[col("submitUU")]),
      goals: q.goalIds.map((goalId) => ({ goalId, conversions: goalCol(goalId) >= 0 ? num(row[goalCol(goalId)]) : 0 })),
    });
    const key = col("dimensionValue");
    return (Array.isArray(res?.rows) ? res!.rows! : []).map((row) => ({ key: key >= 0 ? String(row[key] ?? "") : "", n: numbers(row) }));
  };
  // limit 400：按天的行数可能超过默认的 100 行（投放超过 100 天）；daysBetween 最多 400 天
  if (q.totalsOnly) return { totals: (await one(null))[0]?.n ?? emptyNumbers(q.goalIds), days: [], devices: { pc: emptyNumbers(q.goalIds), mobile: emptyNumbers(q.goalIds), other: null } };
  const [total, byDay, byDevice] = await Promise.all([one(null), one("date"), one("terminalType")]);
  const days = new Map(byDay.map((r) => [dayOf(r.key), r.n] as const));
  const devices = { pc: emptyNumbers(q.goalIds), mobile: emptyNumbers(q.goalIds), other: null as DeliveryNumbers | null };
  for (const r of byDevice) {
    const k = r.key.toLowerCase();
    if (k === "pc" || k === "2") devices.pc = r.n;
    else if (k === "smartphone" || k === "mobile" || k === "1") devices.mobile = r.n;
    else if (r.n.views > 0) devices.other = r.n;
  }
  return {
    totals: total[0]?.n ?? emptyNumbers(q.goalIds),
    days: daysBetween(q.start, q.end).map((day) => ({ day, ...(days.get(day) ?? emptyNumbers(q.goalIds)), submits: 0 })),
    devices,
  };
}
