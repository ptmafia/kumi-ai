/**
 * 体验记录适配器：4.0（engage_version = '4.0'；名单外的档案，检查点 CP-15）。只读源码依据（backend src/components/engagev4，老前端 ptengine-frontend/apps/base/src）：
 * - 建：createEngageV4(input)（engagev4.graphql:143-158、281；resolver :42-65；service :160-247）。入参不压缩。input.id 给了就用它当主键（:186）——
 *   Kumi 用「档案 + 幂等键」算出固定的 uuid，重试时先按 id 查在不在（queryEngageV4ListWithIds）再决定建不建，不会多建。
 *   service 强制 trafficMode = AVERAGE、判胜门槛 95% / 7 天（:175-178），create 不收 goals：建完接着 updateEngageV4 写 trafficMode CUSTOM 与目标。
 *   版本照老前端（experience.create.store.ts:179-259、useEditor.ts:87-134）：[版本 B（PC 2 / 手机 1 两个终端、开着、inline = 改动清单）, 对照组（id `${记录 id}_control_group`、没有终端）]，
 *   rate 是 0–1 小数。schedule 必须给（publishCheck 直接读 schedule[0].versionData，:1359-1390）：用 backend 自己的默认（engagev4.common.ts:31-46 engageScheduleDefault，
 *   档案时区、马上开始、一直投放）。usergroups 空 = 全部访客；conditions = 只这一页（CombinedPage ==）。
 * - 改：updateEngageV4(gzipBase64Input)（resolver :258-280：Buffer.from(b64) → zlib.gunzipSync → JSON；老前端 utils/string.utils.ts:36-58 pako.gzip + btoa）。
 *   带 versions 时整表替换（service :1854-1869，带上原来的 id 才保留版本 id——报告按版本 id 统计），所以改流量时把读回来的版本与终端原样带上、只改 rate。
 *   运行中改了不会推到投放端（只有 SCHEDULED 会重新同步，:1882-1903），要再发布一次。
 * - 详情：getEngageV4(id)（:267，按 id 取、不比对 sid；不存在时解析器读 null.id 抛 500）——归属先用 queryEngageV4ListWithIds(profileId, ids)
 *   （engagev4-list.service.ts:319-356，按档案 + id 查）核对，再读详情、核对返回的 sid 与 engageVersion。
 * - 报告：getMultiVersionDetailReport(where)（report/engagev4-report.graphql:109-143、185；老前端 ExperienceAbtest.vue:1069-1089：日期 YYYY/MM/DD、multiBaseGoal engageGoal、goalID）：
 *   每个版本 view（曝光 UU）、engageGoalCount / engageGoalRate、uplift（对基线）、bestRate（胜率）、isControl。
 * - 预览：previewKey(data)（engage.graphql、engagev4-preview.service.ts:32-123；老前端 ExperiencePreviewQrCodeDialog.vue:236-281）→ JSON 字符串 { previewKey, inlineFlag, redirectFlag }。
 * - 发布 / 停止 / 推全走两代共用的 GraphQL（index.ts）。
 */
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { Context } from "../../../store";
import type { LoadedProfile } from "../profiles.ts";
import { ENGAGE_DETAIL_QUERY, ENGAGE_LIST_IDS_QUERY, pageRuleUrl, PREVIEW_KEY_MUTATION, V4_CREATE_MUTATION, V4_DELIVERY_CURVE_QUERY, V4_DELIVERY_INSIGHT_QUERY, V4_DELIVERY_METRICS_QUERY, V4_REPORT_QUERY, V4_UPDATE_MUTATION } from "./wire.ts";
import { asStatus, dayOf, daysBetween, editedInPtengine, emptyNumbers, engageMismatch, gql, num, numOrNull, variantChanges, type DeliveryNumbers, type DeliveryQuery, type DeliveryReport, type EngageDetail, type EngageImpl, type EngageReport, type EngageReportQuery } from "./common.ts";

/** 固定的 uuid（档案 + Kumi 幂等键 → sha256 前 16 字节，按 RFC 4122 标成 v5 形状） */
export function v4EngageId(sid: string, idemKey: string): string {
  const b = createHash("sha256").update(`kumi-ab:${sid}:${idemKey}`).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** 版本 B 与终端的 uuid（由记录 id 派生，重试时一样） */
const childId = (engageId: string, what: string) => v4EngageId(engageId, what);
export const controlIdOf = (engageId: string) => `${engageId}_control_group`;

/** gzip + base64（与 Ptengine 老前端 pako.gzip + btoa 同一结果形态；后端 zlib.gunzipSync 解） */
export const gzipBase64 = (v: unknown): string => gzipSync(Buffer.from(JSON.stringify(v), "utf8")).toString("base64");

/** backend engageScheduleDefault（engagev4.common.ts:31-46 + common.constant.ts:832-848 EngageScheduleDefault.VERSION_META） */
function scheduleDefault(timeZone: string): unknown[] {
  const iso = new Date().toISOString();
  const local = iso.replace("T", " ").slice(0, 19);
  return [
    {
      timezone: { profile: timeZone, useVisitor: false },
      versionData: [],
      versionMeta: {
        start: "1",
        stop: "1",
        delivery: "1",
        time: ["00:00", "23:59"],
        week: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((code) => ({ status: true, code })),
        startDate: iso,
        startDateStr: local,
        stopDate: iso,
        stopDateStr: local,
      },
    },
  ];
}

type V4Version = { id?: unknown; name?: unknown; rate?: unknown; controlGroup?: unknown; terminals?: { id?: unknown; type?: unknown; status?: unknown; inline?: unknown }[] };
type V4Engage = { id?: unknown; sid?: unknown; status?: unknown; engageVersion?: unknown; antiFlicker?: unknown; hasSync?: unknown; trafficMode?: unknown; goals?: { id?: unknown }[]; versions?: V4Version[] };

async function rawDetail(ctx: Context, p: LoadedProfile, engageId: string): Promise<V4Engage> {
  const e = await gql<V4Engage | null>(ctx, p, ENGAGE_DETAIL_QUERY, { id: engageId }, "getEngageV4");
  if (!e || e.id !== engageId || e.sid !== p.row.sid || e.engageVersion !== "4.0" || !Array.isArray(e.versions)) throw engageMismatch("detail");
  return e;
}

/**
 * 读回现在的版本与终端（整表替换要原样带回），按 patch 改 rate 或版本 B 的 inline。先看 Ptengine 里有没有被改过（多了版本、某一端关了、两端改动不一样……）：
 * 改过就停下（不把人在 Ptengine 里的改动盖掉），409 abtest_engage_mismatch（edited_in_ptengine）。
 */
async function keptVersions(ctx: Context, p: LoadedProfile, engageId: string, patch: (v: V4Version) => { rate?: number; inline?: unknown[] }) {
  const e = await rawDetail(ctx, p, engageId);
  if (editedInPtengine(e.versions!)) throw engageMismatch("edited_in_ptengine");
  return e.versions!.map((v) => {
    const x = patch(v);
    return {
      id: String(v.id),
      name: String(v.name ?? ""),
      rate: x.rate ?? num(v.rate),
      controlGroup: v.controlGroup === true,
      terminals: v.controlGroup === true ? [] : (v.terminals ?? []).map((t) => ({ id: String(t.id), type: t.type, status: t.status, inline: x.inline ?? t.inline, engageVersionID: String(v.id) })),
    };
  });
}

export const v4: EngageImpl = {
  async create(ctx, p, input) {
    const id = v4EngageId(p.row.sid, input.idemKey);
    const exists = await this.owns(ctx, p, id);
    if (!exists) {
      const variantId = childId(id, "variant");
      const url = pageRuleUrl(input.baseUrl);
      const made = await gql<{ id?: unknown; sid?: unknown; engageVersion?: unknown } | null>(
        ctx,
        p,
        V4_CREATE_MUTATION,
        {
          input: {
            id,
            name: input.name,
            engageType: "INLINE",
            isABTest: true,
            engageVersion: "4.0",
            schedule: scheduleDefault(p.row.timeZone || "Asia/Tokyo"),
            conditions: [{ when: [{ type: "CombinedPage", condition: "==", value: url }] }],
            baseURL: input.baseUrl,
            usergroups: [],
            trigger: { start: [], stop: [], frequency: { type: "default" } },
            versions: [
              {
                id: variantId,
                name: input.variantName,
                rate: input.rates.variant,
                controlGroup: false,
                terminals: [2, 1].map((type) => ({ id: childId(id, `terminal-${type}`), type, status: 1, inline: input.changes, engageVersionID: variantId })),
              },
              { id: controlIdOf(id), name: "Control", rate: input.rates.control, controlGroup: true, terminals: [] },
            ],
            templateSource: {},
            antiFlicker: input.antiFlicker,
          },
        },
        "createEngageV4",
      );
      if (!made || made.id !== id || made.sid !== p.row.sid || made.engageVersion !== "4.0") throw engageMismatch("created");
    }
    // create 不收 trafficMode / 目标 / 判胜条件（service 强制 AVERAGE、写默认 95 / 7）：再写一次（重放时也写，结果一样）
    const rule = input.winRule ? { calculateConfidence: Math.round(input.winRule.confidence), calculateDays: Math.round(input.winRule.days) } : {};
    const ok = await gql<boolean>(ctx, p, V4_UPDATE_MUTATION, { gzipBase64Input: gzipBase64({ id, trafficMode: "CUSTOM", goals: input.goals.map((g) => ({ id: g.id, mode: g.mode ?? "impression" })), ...rule }) }, "updateEngageV4");
    if (ok !== true) throw engageMismatch("update");
    return { engageId: id, replayed: exists };
  },

  async bindGoals(ctx, p, d, goals) {
    const ok = await gql<boolean>(ctx, p, V4_UPDATE_MUTATION, { gzipBase64Input: gzipBase64({ id: d.id, goals: goals.map((g) => ({ id: g.id, mode: g.mode ?? "impression" })) }) }, "updateEngageV4");
    if (ok !== true) throw engageMismatch("update");
  },

  async status(ctx, p, idemKey) {
    const id = v4EngageId(p.row.sid, idemKey);
    return (await this.owns(ctx, p, id)) ? { state: "done", engageId: id } : { state: "none" };
  },

  async owns(ctx, p, engageId) {
    return (await this.list(ctx, p, [engageId])).some((x) => x.id === engageId);
  },

  async list(ctx, p, ids) {
    if (!ids.length) return [];
    const list = await gql<{ engageConfig?: { id?: unknown } }[] | null>(ctx, p, ENGAGE_LIST_IDS_QUERY, { profileId: p.row.sid, engageIdList: ids }, "queryEngageV4ListWithIds");
    return (Array.isArray(list) ? list : []).map((x) => x?.engageConfig?.id).filter((x): x is string => typeof x === "string").map((id) => ({ id }));
  },

  async detail(ctx, p, engageId) {
    const e = await rawDetail(ctx, p, engageId);
    return {
      id: engageId,
      status: asStatus(e.status),
      engageVersion: "4.0",
      antiFlicker: e.antiFlicker === true,
      hasSync: e.hasSync !== false,
      trafficMode: typeof e.trafficMode === "string" ? e.trafficMode : null,
      goals: (e.goals ?? []).map((g) => String(g?.id ?? "")).filter(Boolean),
      versions: e.versions!.map((v) => ({ id: String(v?.id ?? ""), name: String(v?.name ?? ""), rate: num(v?.rate), control: v?.controlGroup === true, changes: v?.controlGroup === true ? [] : variantChanges(v?.terminals) })),
      edited: editedInPtengine(e.versions!),
    } satisfies EngageDetail;
  },

  async updateRates(ctx, p, d, rates) {
    // 整表替换：版本与终端原样带上（id 不变），只改 rate
    const versions = await keptVersions(ctx, p, d.id, (v) => ({ rate: v.controlGroup === true ? rates.control : rates.variant }));
    const ok = await gql<boolean>(ctx, p, V4_UPDATE_MUTATION, { gzipBase64Input: gzipBase64({ id: d.id, trafficMode: "CUSTOM", versions }) }, "updateEngageV4");
    if (ok !== true) throw engageMismatch("update");
  },

  async updateChanges(ctx, p, d, changes) {
    // 整表替换：只把版本 B 两端的 inline 换掉，其余（id、名字、流量、对照组）原样
    const versions = await keptVersions(ctx, p, d.id, (v) => (v.controlGroup === true ? {} : { inline: changes }));
    const ok = await gql<boolean>(ctx, p, V4_UPDATE_MUTATION, { gzipBase64Input: gzipBase64({ id: d.id, versions }) }, "updateEngageV4");
    if (ok !== true) throw engageMismatch("update");
  },

  async report(ctx, p, d, q) {
    return v4AbReport((query, variables, field) => gql(ctx, p, query, variables, field), p, d.id, q);
  },

  async previewKey(ctx, p, d) {
    const variant = d.versions.find((v) => !v.control);
    if (!variant) throw engageMismatch("versions");
    const previewId = randomBytes(4).toString("hex");
    const raw = await gql<string>(ctx, p, PREVIEW_KEY_MUTATION, { data: { engageConfig: { engageId: d.id, engageVersion: "4.0", engageVersionId: variant.id, previewId }, sid: p.row.sid, uid: p.row.accountId, isNotInEditor: true } }, "previewKey");
    let r: { previewKey?: unknown; inlineFlag?: unknown } = {};
    try {
      r = JSON.parse(String(raw));
    } catch {
      throw engageMismatch("preview");
    }
    if (typeof r.previewKey !== "string" || !/^v\d+-/.test(r.previewKey)) throw engageMismatch("preview");
    return { previewKey: r.previewKey, inlineFlag: r.inlineFlag === true };
  },
};

/**
 * 4.0 A/B 分析（落地页 A/B 与站内触达的可选 A/B 共用，计划 Task 23 / Task 32）：getMultiVersionDetailReport(where)，日期 YYYY/MM/DD、multiBaseGoal engageGoal + goalID
 * （老前端 ExperienceAbtest.vue:1069-1089）；每个版本 view（曝光 UU）、engageGoalCount / engageGoalRate、uplift、bestRate（胜率）、isControl。
 * run = 调用方的只读 GraphQL（落地页 A/B 走 A/B 的门禁，站内触达走站内触达的）。
 */
export async function v4AbReport(run: GqlRun, p: LoadedProfile, engageId: string, q: EngageReportQuery): Promise<EngageReport> {
  const fmt = (s: string | undefined, fallback: Date) => (s ?? fallback.toISOString().slice(0, 10)).replace(/-/g, "/");
  const rows = await run<{ versionId?: unknown; versionRate?: unknown; name?: unknown; isControl?: unknown; view?: unknown; engageGoalCount?: unknown; engageGoalRate?: unknown; uplift?: unknown; bestRate?: unknown }[] | null>(
    V4_REPORT_QUERY,
    { where: { profileId: p.row.sid, engageID: engageId, startTime: fmt(q.start, new Date(Date.now() - 90 * 86_400_000)), endTime: fmt(q.end, new Date()), ...(q.goalId ? { goalID: q.goalId, multiBaseGoal: "engageGoal" } : { multiBaseGoal: "engageView" }), showDelVersions: false } },
    "getMultiVersionDetailReport",
  );
  return {
    versions: (Array.isArray(rows) ? rows : []).map((r) => ({
      id: String(r?.versionId ?? ""),
      name: String(r?.name ?? ""),
      control: num(r?.isControl) === 1,
      rate: num(r?.versionRate),
      views: num(r?.view),
      goals: q.goalId ? [{ goalId: q.goalId, conversions: num(r?.engageGoalCount), rate: num(r?.engageGoalRate), uplift: numOrNull(r?.uplift), probability: numOrNull(r?.bestRate) }] : [],
    })),
  } satisfies EngageReport;
}

// ── 站内触达的施策报告（计划 Task 31；CP-18：v1 站内触达走 4.0，报告读 4.0 施策报告）──────────────
/**
 * 只读源码依据（backend src/components/engagev4/report/engagev4-report.service.ts；老前端 apps/base/src/pages/experience/views/report/ExperienceOverview.vue、
 * models/experience/useExperienceReport{Metrics,Curve,Table}.ts、hooks/report.hooks.ts:1012 DAY_FORMAT_TEMPLATE 'YYYY/MM/DD'）：
 * - 合计 getEngageV4MetricsReport({ profileId, engageID, startTime, endTime, multiVersion: false })（:111-150）：engageView = 曝光 UU，engageClick / engageClose / engageSubmit = 点击 / 关闭 / 提交 UU
 *   （engagev4-es.service.ts:288-325 parseMetrics），goal[].number = 每个绑定目标的达成 UU；
 * - 按天 getEngageV4CurveData({ …, funName, goalID, groupBy: 'day', multiVersion: false })（:1856-1871、:2783-2850）：一次一个指标，每天一项 { date 'yyyy/MM/dd', userCount }——
 *   funName engageView / engageClick / engageClose 时 userCount 是那个事件的 UU，engageGoal（带 goalID）时是目标达成 UU；
 * - 按设备 getEngageV4InsightReport({ …, versionId: '', funName: 'terminalType', filter: null })（:2084-2101、:2540-2575）：每个 dev_type 一行（name 1 手机 / 2 PC / 4 平板，
 *   elasticsearch-param.ts EngageV4ConditionMapping.TERMINAL_TYPE → conditionDict DEV_TYPE），指标同合计。
 * 率（点击率 = 点击 UU ÷ 曝光 UU，与 parseMetrics 同口径）由 Kumi 在 UU 上算，不取 Ptengine 的率。
 */
export type GqlRun = <T>(query: string, variables: Record<string, unknown>, field: string) => Promise<T>;
type V4Metrics = { name?: unknown; engageView?: unknown; engageClick?: unknown; engageClose?: unknown; engageSubmit?: unknown; goal?: { goalId?: unknown; number?: unknown }[] | null };

function v4Numbers(m: V4Metrics | null | undefined, goalIds: string[]): DeliveryNumbers {
  return {
    views: num(m?.engageView),
    clicks: num(m?.engageClick),
    closes: num(m?.engageClose),
    submits: num(m?.engageSubmit),
    goals: goalIds.map((goalId) => ({ goalId, conversions: num((m?.goal ?? []).find((g) => String(g?.goalId ?? "") === goalId)?.number) })),
  };
}
const addInto = (a: DeliveryNumbers, b: DeliveryNumbers): DeliveryNumbers => ({ views: a.views + b.views, clicks: a.clicks + b.clicks, closes: a.closes + b.closes, submits: a.submits + b.submits, goals: a.goals.map((g) => ({ goalId: g.goalId, conversions: g.conversions + (b.goals.find((x) => x.goalId === g.goalId)?.conversions ?? 0) })) });

export async function v4DeliveryReport(run: GqlRun, p: LoadedProfile, engageId: string, q: DeliveryQuery): Promise<DeliveryReport> {
  const fmt = (d: string) => d.replace(/-/g, "/");
  const base = { profileId: p.row.sid, engageID: engageId, startTime: fmt(q.start), endTime: fmt(q.end) };
  const curve = async (funName: string, goalID = "") => {
    const r = await run<{ id?: unknown; data?: { date?: unknown; userCount?: unknown }[] }[] | null>(V4_DELIVERY_CURVE_QUERY, { where: { ...base, funName, goalID, multiVersion: false, groupBy: "day" } }, "getEngageV4CurveData");
    const out = new Map<string, number>();
    for (const pt of (Array.isArray(r) ? r[0]?.data : null) ?? []) {
      const d = dayOf(pt?.date);
      if (d) out.set(d, num(pt?.userCount));
    }
    return out;
  };
  if (q.totalsOnly) {
    const metrics = await run<V4Metrics[] | null>(V4_DELIVERY_METRICS_QUERY, { where: { ...base, multiVersion: false } }, "getEngageV4MetricsReport");
    return { totals: v4Numbers(Array.isArray(metrics) ? metrics[0] : null, q.goalIds), days: [], devices: { pc: emptyNumbers(q.goalIds), mobile: emptyNumbers(q.goalIds), other: null } };
  }
  const [metrics, insight, views, clicks, closes, ...goalCurves] = await Promise.all([
    run<V4Metrics[] | null>(V4_DELIVERY_METRICS_QUERY, { where: { ...base, multiVersion: false } }, "getEngageV4MetricsReport"),
    run<V4Metrics[] | null>(V4_DELIVERY_INSIGHT_QUERY, { where: { ...base, versionId: "", funName: "terminalType", filter: null } }, "getEngageV4InsightReport"),
    curve("engageView"),
    curve("engageClick"),
    curve("engageClose"),
    ...q.goalIds.map((g) => curve("engageGoal", g)),
  ]);
  const devices = { pc: emptyNumbers(q.goalIds), mobile: emptyNumbers(q.goalIds), other: null as DeliveryNumbers | null };
  for (const row of Array.isArray(insight) ? insight : []) {
    const n = v4Numbers(row, q.goalIds);
    const key = String(row?.name ?? "");
    if (key === "2") devices.pc = addInto(devices.pc, n);
    else if (key === "1") devices.mobile = addInto(devices.mobile, n);
    else devices.other = addInto(devices.other ?? emptyNumbers(q.goalIds), n);
  }
  return {
    totals: v4Numbers(Array.isArray(metrics) ? metrics[0] : null, q.goalIds),
    days: daysBetween(q.start, q.end).map((day) => ({
      day,
      views: views.get(day) ?? 0,
      clicks: clicks.get(day) ?? 0,
      closes: closes.get(day) ?? 0,
      submits: 0,
      goals: q.goalIds.map((goalId, i) => ({ goalId, conversions: goalCurves[i]?.get(day) ?? 0 })),
    })),
    devices,
  };
}
