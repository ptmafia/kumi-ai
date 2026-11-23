/**
 * 站内触达的 Ptengine 投放记录（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 29；设计 §9.10、§9.17；检查点 CP-18 / CP-19 / CP-21）。
 * 一条站内触达 = Ptengine 的一条 4.0 体验记录：engageType POPUP（弹窗）/ STICKY_BAR（悬浮条）、isABTest: false、engage_version '4.0'，
 * 一个版本（不是对照组、流量 1）、两个终端（PC 2 / 手机 1，开关按设备），每个终端的 popup 列表放一份 Kumi 编出的信封（server/onsite/envelope.ts）。
 * 只读源码依据（Ptengine origin/develop）：
 * - 建：createEngageV4（engagev4.graphql CreateEngageV4Input；service :160-247：input.id 当主键、isABTest → enableABTest、版本 / 终端 id 已存在时要属于这条，:169）。
 *   老前端建弹窗 / 悬浮条（ptengine-frontend apps/base/src/pages/experience/store/experience.create.store.ts:179-259、views/editor/useEditor.ts:87-127）：
 *   不开 A/B 时 versions = [一个版本，rate 1，两个终端都带 popup / stickybar 列表，status 按设备]。
 * - 悬浮条也落在 terminal.popup（编辑器产物 stickyMode float，见 server/onsite/envelope.ts 头注）；engageType 写 STICKY_BAR，让 Ptengine 的列表认得出是悬浮条——
 *   SDK 对 POPUP / STICKY_BAR 一样处理：读记录顶层的 trigger（ptengine-sdk src/modules/experience/popup/popup.ts:95-96 hasFrequencyTrigger），
 *   终端里的 popup / stickybar 两个列表都渲染（experienceRender.ts:74-91），JS 触发按记录 id 监听（validator/validator.ts:157-170 ShownByJs）。
 * - 改：updateEngageV4（gzip + base64；带 versions 整表替换）。投放中改了不会自己推到投放端（只有 SCHEDULED 会重新同步，service :1882-1903），要再发布一次——
 *   编排按回读的 hasSync 判断（server/onsite/publish.ts）。
 * - 发布：publishEngageV4（:1155-1230；publishCheck 要求排期没过期、终端带 popup，:1364-1395）；指定了将来的开始时间走 saveAndScheduleEngageV4（:2243-2295，回 Boolean；
 *   开始时间已过时直接按 RUNNING 发布）。排期到了由 Ptengine 的定时任务转 RUNNING、结束时间到了 pause（updateEngageV4StatusBySchedule，:2771-2840）。
 * - 停止：pauseEngageV4（:1434-1500；只停 RUNNING / SCHEDULED；从没跑过的回到 DRAFT，跑过的 PAUSE；恒回 true，回读状态）。
 * - 删除：deleteEngageV4（软删除；只删 DRAFT / PAUSE 的——投放中的先停止）。
 * 5.0 建不出不带对照组的纯投放（engagev5/contracts.ts:311 hasControl: true 字面量，PQ-22）、弹窗发布名单为空（PQ-23）：v5 一律拒绝（onsite_v5_unavailable），
 * 不用「对照组 0%」冒充纯投放。
 *
 * 可选 A/B（计划 Task 32，设计 §9.12；照老前端 4.0 的写法，ptengine-frontend apps/base/src/pages/experience/views/setting/ExperienceCreative.vue
 * handleRunTest / handleAddControlGroup / handleCloseAbtest、views/editor/useEditor.ts getNewVersion / getControlGroup、components/dialog/ExperienceCancelABTestDialog.vue）：
 * - 显示 vs 不显示（holdout）：版本 = [「显示」（原来那个版本，终端放弹窗）, 对照组（id `${记录 id}_control_group`、controlGroup true、没有终端）]——
 *   SDK 对弹窗 / 悬浮条的对照组预置一个空弹窗，触发条件满足时照样发曝光包、不渲染（ptengine-sdk src/modules/experience/experienceRender.ts:204-223 _controlGroup、
 *   popup/popup.ts:376-386），所以对照组的「看到的人」= 本该看到却没看到的人，目标达成率可以直接比。
 * - 两版创意（creative）：版本 = [原版, 版本 B]，都不是对照组、各两个终端各一份信封（版本 B 的信封套同一个外框、换成版本 B 的源）。
 * - 开着 A/B 时 enableABTest true（建记录 isABTest true）、trafficMode CUSTOM（按 Kumi 的比例；建记录时 Ptengine 强制 AVERAGE，update 改回），
 *   判胜门槛 calculateConfidence / calculateDays 写进记录（4.0 由 updateEngageV4 给了才改，engagev4.service.ts:1791-1797），Ptengine 自己的报告与 Kumi 同一口径。
 * - 结束 A/B（「保留胜出版本继续投放」= 停测）：版本只剩胜出的那一个（rate 1、id 不变）、enableABTest false——与老前端「关闭 A/B 测试」一样走
 *   deleteAndUpdateEngageVersions（engagev4.resolver.ts:304-333：先 saveDeletedVersionConfigs 把有数据的被删版本存下，报告里还看得到，再 updateEngageV4）；
 *   对照组不能被留下（老前端对话框里对照组不可选）：「不显示」胜出时只建议停止。凡是这次写入比 Ptengine 里现有的少了版本，都走这个接口。
 * - 版本 id 由 Kumi 记着（publishedSpec.versionIds）：原版 = onsiteVersionId(记录 id)，留下版本 B 后它就是新的原版；终端 id 由版本 id 派生（同一版本重写不变）。
 * - A/B 报告读 4.0 A/B 分析 getMultiVersionDetailReport（与落地页 A/B 同一个读法：v4.ts v4AbReport）。
 *
 * 每次调用的前置（不过就零请求）：写先看开关 PTENGINE_ONSITE_WRITE（默认关；proxy.ts 用途 onsite 的每个写字段再挡一次、正文按 onsiteMutationProblem 查）；
 * 按资产 id 重读 onsite_messages 行，调用方给的 engageId / sid / 档案 / 代际必须一致；档案按调用者的 Kumi 权限读（写 edit、读 view），sid 必须是行上的；
 * 对已有记录先按档案查列表核对 id 在这个 sid 名下（queryEngageV4ListWithIds）。写都记审计 onsite_message.engage（ok / failed / refused）。
 */
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { ApiError, audit, fail, type Context } from "../../../store";
import { msg } from "../../../../shared/i18n/index.ts";
import { repo } from "../../../db/data-source.ts";
import { OnsiteMessages, type OnsiteMessageRow } from "../../../db/entities.ts";
import { errorCodeOf } from "../client.ts";
import { callInternalGraphql, onsiteWriteGate, withPtengineSignal } from "../proxy.ts";
import { loadProfile, type LoadedProfile } from "../profiles.ts";
import { DELETE_MUTATION, DELETE_UPDATE_MUTATION, ENGAGE_ID_RE, ENGAGE_LIST_IDS_QUERY, ONSITE_DETAIL_QUERY, PAUSE_MUTATION, PUBLISH_MUTATION, SCHEDULE_MUTATION, V4_CREATE_MUTATION, V4_UPDATE_MUTATION } from "./wire.ts";
import { callProfileJson } from "../proxy.ts";
import type { DeliveryQuery, DeliveryReport, EngageReport, EngageReportQuery, EngageStatus } from "./common.ts";
import { v4AbReport, v4DeliveryReport } from "./v4.ts";
import { v5DeliveryReport } from "./v5.ts";
import { HARNESS_LIST_QUERY } from "./wire.ts";

/** 调用方手里的这条（onsite_messages 行的这几列）；每次都和库里的比 */
export type OnsiteEngageTarget = Pick<OnsiteMessageRow, "id" | "engageId" | "sid" | "profileAssetId" | "engageVersion">;

/** 写进 Ptengine 的投放内容（server/onsite/publish.ts specOf 组好：规则翻译 + 两端信封） */
export type OnsiteRecordInput = {
  name: string;
  engageType: "POPUP" | "STICKY_BAR";
  conditions: unknown[];
  usergroups: unknown[];
  trigger: unknown;
  schedule: unknown[];
  /** PC 2 / 手机 1：开关与那一端的弹窗信封（原版；holdout 时是「显示」那一版） */
  terminals: OnsiteTerminalInput[];
  goals: { id: string; mode: "impression" }[];
  /** Ptengine 里的版本 id：a = 原版（不做 A/B 时唯一的那个版本），b = 两版创意的版本 B（其余为 null） */
  versionIds: { a: string; b: string | null };
  /** 可选 A/B（Task 32）：null 不做；流量是百分比（对照组 / 版本 B），判胜门槛写进记录；两版创意带版本 B 两端的信封 */
  ab: null | { kind: "holdout" | "creative"; traffic: { control: number; b: number }; winRule: { minDays: number; minWinRate: number }; terminalsB: OnsiteTerminalInput[] | null };
};
export type OnsiteTerminalInput = { type: 1 | 2; status: 0 | 1; layout: unknown };

export type OnsiteEngageDetail = {
  id: string;
  status: EngageStatus;
  hasSync: boolean;
  /** 跑过（firstRunTime 有值）：停止时 Ptengine 记成 PAUSE，没跑过的回到 DRAFT */
  ran: boolean;
  engageType: string;
  engageVersion: string;
  name: string;
  conditions: unknown;
  usergroups: unknown;
  trigger: unknown;
  schedule: unknown;
  goals: string[];
  /** 版本数、对照组数（不做 A/B 时 Kumi 写的是 1 / 0；多了就是在 Ptengine 里改过） */
  versions: number;
  controls: number;
  /** 第一个不是对照组的版本的终端（不做 A/B 时就是唯一的那个） */
  terminals: { type: number; status: number; popup: unknown; stickybar: unknown }[];
  /** A/B（Task 32）：开没开、流量模式、判胜门槛；每个版本的 id、流量、是不是对照组、终端 */
  enableABTest: boolean;
  trafficMode: string | null;
  calculateConfidence: number | null;
  calculateDays: number | null;
  versionList: { id: string; rate: number; control: boolean; terminals: { type: number; status: number; popup: unknown; stickybar: unknown }[] }[];
};

/** 固定的记录 id（档案 + Kumi 幂等键 → sha256 前 16 字节，按 RFC 4122 标成 v5 形状）；与 A/B 测试的前缀分开 */
export function onsiteRecordId(sid: string, idemKey: string): string {
  const b = createHash("sha256").update(`kumi-onsite:${sid}:${idemKey}`).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** 版本与终端的 id（由记录 id 派生：重写时 id 不变，Ptengine 的报告按版本 id 统计） */
export const onsiteVersionId = (engageId: string) => onsiteRecordId(engageId, "version");
/** 两版创意的版本 B 的 id：由原版 id 与这一轮 A/B 开始的时刻派生（每一轮新的一个，不和以前结束的测试的版本 B 混数） */
export const onsiteVersionBId = (versionA: string, round: number) => onsiteRecordId(versionA, `version-b:${round}`);
/** 对照组的 id（老前端 getControlGroup 的写法：关了 A/B 再开时还是这一个，数据接得上） */
export const onsiteControlId = (engageId: string) => `${engageId}_control_group`;
/** 终端 id 由版本 id 派生：留下版本 B 后它的终端 id 不变（Ptengine 校验终端属于哪个版本，engagev4.service.ts validateVersionAndTerminalOwnership） */
const terminalId = (versionId: string, type: number) => onsiteRecordId(versionId, `terminal-${type}`);

const gzipBase64 = (v: unknown): string => gzipSync(Buffer.from(JSON.stringify(v), "utf8")).toString("base64");

// ── 错误 ─────────────────────────────────────────────────────────

/** Ptengine 的回答 → Kumi 的错误（站内触达的说法；形状与 A/B 同一套：平铺 Ptx 异常、errors[].extensions.code、HTTP 状态） */
export function onsiteEngageError(status: number, json: unknown, p: LoadedProfile): ApiError {
  const body = json as { message?: unknown; error?: { message?: unknown } } | null;
  const code = errorCodeOf(json);
  const message = String(body?.message ?? body?.error?.message ?? "").slice(0, 200);
  const details = { ptengineCode: code || null, httpStatus: status };
  // 施策数到上限（CREATE_CAMPAIGN / EDIT_CAMPAIGN，privilege.check.guard.ts:30-40；HTTP 200）：与前提检查同一个原因码
  if (code === "PTX_PACKAGE_LIMIT_ERROR") return new ApiError(409, msg("Ptengine 档案「{name}」的套餐里施策数已经用满（或不含站内触达）：在 Ptengine 升级套餐或停掉不用的施策后再试"), { params: { name: p.asset.name }, code: "onsite_plan_campaign_limit", details });
  if (code === "PTX_FORBIDDEN" || code === "FORBIDDEN" || (status === 403 && !code))
    return new ApiError(403, msg("你在 Ptengine 档案「{name}」里的角色不能做这一步：发布、停止站内触达要 Owner、Admin 或 Publisher"), { params: { name: p.asset.name }, code: "onsite_engage_forbidden", details });
  if (code === "PTX_PROFILE_ACCESS_DENIED" || code === "PTX_RESOURCE_NOT_FOUND" || status === 404) return new ApiError(404, msg("在 Ptengine 档案「{name}」里找不到这条站内触达的投放记录"), { params: { name: p.asset.name }, code: "onsite_engage_not_found", details });
  if (status >= 500 || status === 429 || status === 0) return new ApiError(502, msg("Ptengine 这次没有完成这一步，稍后重试"), { code: "onsite_engage_unavailable", details });
  return new ApiError(409, msg("Ptengine 没有接受这一步（{code}）：{message}"), { params: { code: code || `HTTP ${status}`, message: message || "—" }, code: "onsite_engage_rejected", details: { ...details, message } });
}
export const onsiteMismatch = (what: string): ApiError => new ApiError(409, msg("Ptengine 里这条站内触达的投放记录和 Kumi 记着的不一致，已停止，没有写入"), { code: "onsite_engage_mismatch", details: { what } });

async function ogql<T>(ctx: Context, p: LoadedProfile, query: string, variables: Record<string, unknown>, field: string): Promise<T> {
  const r = await callInternalGraphql(ctx, p, { query, variables }, { purpose: "onsite" });
  const body = r.json as { data?: Record<string, unknown> | null; errors?: unknown[]; status?: unknown } | null;
  if (r.status >= 300 || (!!body && (body.status === "error" || !!body.errors?.length))) throw onsiteEngageError(r.status, body, p);
  if (!body?.data || !(field in body.data)) throw onsiteEngageError(502, body, p);
  return body.data[field] as T;
}

const STATUSES: EngageStatus[] = ["DRAFT", "RUNNING", "PAUSE", "SCHEDULED", "DELETED"];
const asStatus = (v: unknown): EngageStatus => {
  if (STATUSES.includes(v as EngageStatus)) return v as EngageStatus;
  throw onsiteMismatch("status");
};

// ── 前置与审计 ─────────────────────────────────────────────────────

type Op = "write" | "publish" | "schedule" | "pause" | "remove" | "detail" | "status" | "report";
const WRITES = new Set<Op>(["write", "publish", "schedule", "pause", "remove"]);

/** 5.0 建不出纯投放（PQ-22 / PQ-23）：不调任何 5.0 接口 */
function v5Unavailable(): never {
  fail(409, "Ptengine 新版（5.0）还不能建不带对照组的站内触达：这条按 4.0 发布，等 Ptengine 开放后再切换", undefined, { code: "onsite_v5_unavailable" });
}

async function prepare(ctx: Context, t: OnsiteEngageTarget, op: Op): Promise<{ row: OnsiteMessageRow; p: LoadedProfile }> {
  if (WRITES.has(op)) onsiteWriteGate();
  const row = await repo(OnsiteMessages).findOneBy({ id: t.id, workspaceId: ctx.workspaceId });
  if (!row) fail(404, "找不到资产，或资产不属于当前工作空间");
  if (row!.sid !== t.sid || row!.profileAssetId !== t.profileAssetId || (row!.engageVersion ?? null) !== (t.engageVersion ?? null) || (row!.engageId ?? null) !== (t.engageId ?? null)) throw onsiteMismatch("asset_record");
  // 5.0 建不出纯投放：写与回读核对一律不做；报告只读（开关将来打开后建出的 5.0 记录照样读 experience_report）
  if (row!.engageVersion === "v5" && op !== "report") v5Unavailable();
  const p = await loadProfile(ctx, row!.profileAssetId, WRITES.has(op) ? "edit" : "view");
  if (p.row.sid !== row!.sid) throw onsiteMismatch("sid");
  return { row: row!, p };
}

async function owns(ctx: Context, p: LoadedProfile, id: string): Promise<boolean> {
  const list = await ogql<{ engageConfig?: { id?: unknown } }[] | null>(ctx, p, ENGAGE_LIST_IDS_QUERY, { profileId: p.row.sid, engageIdList: [id] }, "queryEngageV4ListWithIds");
  return (Array.isArray(list) ? list : []).some((x) => x?.engageConfig?.id === id);
}

async function owned(ctx: Context, row: OnsiteMessageRow, p: LoadedProfile): Promise<string> {
  const id = row.engageId;
  if (!id) fail(409, "这条站内触达还没有在 Ptengine 里建投放记录", undefined, { code: "onsite_engage_missing" });
  if (!ENGAGE_ID_RE.test(id!)) throw onsiteMismatch("engage_id");
  if (!(await owns(ctx, p, id!))) throw new ApiError(404, msg("在 Ptengine 档案「{name}」里找不到这条站内触达的投放记录"), { params: { name: p.asset.name }, code: "onsite_engage_not_found", details: { what: "not_in_profile" } });
  return id!;
}

const AUDITED = new WeakSet<object>();
const errCode = (e: unknown) => (e instanceof ApiError ? e.code : "error");

async function audited<T>(ctx: Context, t: OnsiteEngageTarget, op: Op, run: () => Promise<T>, extra: (r: T) => Record<string, unknown> = () => ({})): Promise<T> {
  const base = { op, sid: t.sid, profileAssetId: t.profileAssetId, engageId: t.engageId };
  try {
    const r = await run();
    await audit(ctx, "onsite_message.engage", t.id, { ...base, result: "ok", ...extra(r) });
    return r;
  } catch (e) {
    await audit(ctx, "onsite_message.engage", t.id, { ...base, result: "failed", code: errCode(e), ptengineCode: e instanceof ApiError ? ((e.details as { ptengineCode?: unknown } | undefined)?.ptengineCode ?? null) : null });
    if (e && typeof e === "object") AUDITED.add(e);
    throw e;
  }
}
/** 写的入口：前置没过（开关、记录对不上、5.0、归属……）也记审计 refused，照样抛 */
async function writeOp<T>(ctx: Context, t: OnsiteEngageTarget, op: Op, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!(e && typeof e === "object" && AUDITED.has(e))) await audit(ctx, "onsite_message.engage", String(t.id ?? ""), { op, sid: t.sid, profileAssetId: t.profileAssetId, engageId: t.engageId ?? null, result: "refused", code: errCode(e) });
    throw e;
  }
}

// ── 读 ─────────────────────────────────────────────────────────

type RawEngage = {
  id?: unknown; sid?: unknown; name?: unknown; status?: unknown; engageVersion?: unknown; engageType?: unknown; enableABTest?: unknown; hasSync?: unknown; firstRunTime?: unknown;
  trafficMode?: unknown; calculateConfidence?: unknown; calculateDays?: unknown;
  schedule?: unknown; conditions?: unknown; trigger?: unknown; usergroups?: unknown; goals?: { id?: unknown }[];
  versions?: { id?: unknown; rate?: unknown; controlGroup?: unknown; terminals?: { type?: unknown; status?: unknown; popup?: unknown; stickybar?: unknown }[] }[];
};

async function rawDetail(ctx: Context, p: LoadedProfile, id: string): Promise<OnsiteEngageDetail> {
  const e = await ogql<RawEngage | null>(ctx, p, ONSITE_DETAIL_QUERY, { id }, "getEngageV4");
  if (!e || e.id !== id || e.sid !== p.row.sid || e.engageVersion !== "4.0" || !Array.isArray(e.versions)) throw onsiteMismatch("detail");
  const versions = e.versions.filter(Boolean);
  const main = versions.find((v) => v.controlGroup !== true);
  const term = (t: { type?: unknown; status?: unknown; popup?: unknown; stickybar?: unknown } | null | undefined) => ({ type: Number(t?.type), status: Number(t?.status), popup: t?.popup ?? null, stickybar: t?.stickybar ?? null });
  const intOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    id,
    status: asStatus(e.status),
    hasSync: e.hasSync !== false,
    ran: e.firstRunTime !== null && e.firstRunTime !== undefined && e.firstRunTime !== "" && e.firstRunTime !== 0,
    engageType: String(e.engageType ?? ""),
    engageVersion: String(e.engageVersion),
    name: String(e.name ?? ""),
    conditions: e.conditions ?? null,
    usergroups: e.usergroups ?? [],
    trigger: e.trigger ?? null,
    schedule: e.schedule ?? null,
    goals: (e.goals ?? []).map((g) => String(g?.id ?? "")).filter(Boolean),
    versions: versions.length,
    controls: versions.filter((v) => v.controlGroup === true).length,
    terminals: (main?.terminals ?? []).map(term),
    enableABTest: e.enableABTest === true,
    trafficMode: typeof e.trafficMode === "string" ? e.trafficMode : null,
    calculateConfidence: intOrNull(e.calculateConfidence),
    calculateDays: intOrNull(e.calculateDays),
    versionList: versions.map((v) => ({ id: String(v.id ?? ""), rate: typeof v.rate === "number" ? v.rate : Number(v.rate ?? 0), control: v.controlGroup === true, terminals: (v.terminals ?? []).map(term) })),
  };
}

/** 详情（回读核对、同步状态、「在 Ptengine 里被改过」比对）；在 Ptengine 里被删了 → 404 onsite_engage_not_found */
export async function detail(ctx: Context, t: OnsiteEngageTarget): Promise<OnsiteEngageDetail> {
  const { row, p } = await prepare(ctx, t, "detail");
  return rawDetail(ctx, p, await owned(ctx, row, p));
}

/** 按幂等键问「建没建成」（建记录那一步超时 / 进程中断后找回） */
export async function status(ctx: Context, t: OnsiteEngageTarget, idemKey: string): Promise<{ state: "done"; engageId: string } | { state: "none" }> {
  const { p } = await prepare(ctx, t, "status");
  const id = onsiteRecordId(p.row.sid, idemKey);
  return (await owns(ctx, p, id)) ? { state: "done", engageId: id } : { state: "none" };
}

// ── 写 ─────────────────────────────────────────────────────────

/** 一个版本的两个终端（各一份信封） */
const terminalsOf = (vid: string, ts: OnsiteTerminalInput[]) => ts.map((x) => ({ id: terminalId(vid, x.type), type: x.type, status: x.status, popup: [x.layout], engageVersionID: vid }));
/** 流量（百分比）→ Ptengine 的 0–1 小数 */
const rate = (pct: number) => Math.round(pct * 100) / 10_000;

/**
 * 写进 Ptengine 的版本（版本名不出现在 Kumi 界面上，只在 Ptengine 的列表 / 报告里看得到；用中性的 A / B / Control，与语言无关）：
 * 不做 A/B：[原版 rate 1]；显示 vs 不显示：[显示（原版）, 对照组]；两版创意：[原版, 版本 B]。
 */
export function versionsOf(engageId: string, input: OnsiteRecordInput): { id: string; name: string; rate: number; controlGroup: boolean; terminals: unknown[] }[] {
  const a = input.versionIds.a;
  const ab = input.ab;
  if (!ab) return [{ id: a, name: "Kumi", rate: 1, controlGroup: false, terminals: terminalsOf(a, input.terminals) }];
  if (ab.kind === "holdout")
    return [
      { id: a, name: "Kumi · Show", rate: rate(ab.traffic.b), controlGroup: false, terminals: terminalsOf(a, input.terminals) },
      { id: onsiteControlId(engageId), name: "Kumi · Control", rate: rate(ab.traffic.control), controlGroup: true, terminals: [] },
    ];
  const b = input.versionIds.b!;
  return [
    { id: a, name: "Kumi · A", rate: rate(ab.traffic.control), controlGroup: false, terminals: terminalsOf(a, input.terminals) },
    { id: b, name: "Kumi · B", rate: rate(ab.traffic.b), controlGroup: false, terminals: terminalsOf(b, ab.terminalsB ?? []) },
  ];
}

/** updateEngageV4 的正文：投放字段 + 版本 + 目标 + A/B 开关、流量模式、判胜门槛 */
function updateBody(id: string, input: OnsiteRecordInput): Record<string, unknown> {
  const ab = input.ab;
  return {
    id,
    name: input.name,
    engageType: input.engageType,
    schedule: input.schedule,
    conditions: input.conditions,
    usergroups: input.usergroups,
    trigger: input.trigger,
    versions: versionsOf(id, input),
    goals: input.goals,
    enableABTest: !!ab,
    ...(ab ? { trafficMode: "CUSTOM", calculateConfidence: ab.winRule.minWinRate, calculateDays: ab.winRule.minDays } : {}),
  };
}

/**
 * 建或整份重写这条的投放记录（草稿状态写进 Ptengine；不发布）：还没有记录 → 按幂等键算出固定 id，先按 id 查在不在（重试不多建），不在才 createEngageV4；
 * 然后 updateEngageV4 把全部投放内容（含目标）写一遍——重放、补写、更新投放都走这一条（结果一样）。返回记录 id 与这次是不是新建的。
 * 已在 Ptengine 里被改过的也照样盖回（人已经在确认卡上确认了用 Kumi 的设置）。
 */
export async function write(ctx: Context, t: OnsiteEngageTarget, idemKey: string | null, input: OnsiteRecordInput): Promise<{ engageId: string; created: boolean }> {
  return writeOp(ctx, t, "write", async () => {
    const { row, p } = await prepare(ctx, t, "write");
    let id: string;
    let created = false;
    if (row.engageId) id = await owned(ctx, row, p);
    else {
      if (!idemKey) fail(409, "这次发布没有幂等键", undefined, { code: "onsite_idem_missing" });
      id = onsiteRecordId(p.row.sid, idemKey!);
      if (!(await owns(ctx, p, id))) {
        await audited(ctx, t, "write", async () => {
          const made = await ogql<{ id?: unknown; sid?: unknown; engageVersion?: unknown } | null>(
            ctx,
            p,
            V4_CREATE_MUTATION,
            {
              input: {
                id,
                name: input.name,
                engageType: input.engageType,
                isABTest: !!input.ab,
                engageVersion: "4.0",
                schedule: input.schedule,
                conditions: input.conditions,
                usergroups: input.usergroups,
                trigger: input.trigger,
                versions: versionsOf(id, input),
                templateSource: {},
                antiFlicker: false,
              },
            },
            "createEngageV4",
          );
          if (!made || made.id !== id || made.sid !== p.row.sid || made.engageVersion !== "4.0") throw onsiteMismatch("created");
        }, () => ({ engageId: id, created: true }));
        created = true;
      }
    }
    // create 不收目标、流量模式与判胜门槛；整份再写一遍（重放 / 补写 / 更新投放同一条）。
    // 这次比 Ptengine 里现有的少了版本（结束 A/B 只留胜出的、换了 A/B 方式）：走 deleteAndUpdateEngageVersions，被删的版本有数据时 Ptengine 存下它的配置，报告里还看得到
    const body = updateBody(id, input);
    const keep = new Set((body.versions as { id: string }[]).map((v) => v.id));
    const dropped = created ? [] : (await rawDetail(ctx, p, id)).versionList.map((v) => v.id).filter((v) => v && !keep.has(v));
    await audited(ctx, { ...t, engageId: id }, "write", async () => {
      const ok = dropped.length
        ? await ogql<boolean>(ctx, p, DELETE_UPDATE_MUTATION, { profileId: p.row.sid, engageId: id, versionIds: dropped, gzipBase64Input: gzipBase64(body) }, "deleteAndUpdateEngageVersions")
        : await ogql<boolean>(ctx, p, V4_UPDATE_MUTATION, { gzipBase64Input: gzipBase64(body) }, "updateEngageV4");
      if (ok !== true) throw onsiteMismatch("update");
    }, () => ({ engageId: id, ...(dropped.length ? { dropped } : {}) }));
    return { engageId: id, created };
  });
}

/** 开始投放（publishEngageV4，回读状态） */
export async function publish(ctx: Context, t: OnsiteEngageTarget): Promise<{ status: EngageStatus }> {
  return writeOp(ctx, t, "publish", async () => {
    const { row, p } = await prepare(ctx, t, "publish");
    const id = await owned(ctx, row, p);
    return audited(ctx, t, "publish", async () => {
      const r = await ogql<{ id?: unknown; status?: unknown } | null>(ctx, p, PUBLISH_MUTATION, { id }, "publishEngageV4");
      if (!r || r.id !== id) throw onsiteMismatch("published");
      return { status: asStatus(r.status) };
    }, (r) => ({ status: r.status }));
  });
}

/** 排期发布（指定了将来的开始时间；saveAndScheduleEngageV4 回 false = 没接受：排期或内容不对），回读状态 */
export async function schedule(ctx: Context, t: OnsiteEngageTarget): Promise<{ status: EngageStatus }> {
  return writeOp(ctx, t, "schedule", async () => {
    const { row, p } = await prepare(ctx, t, "schedule");
    const id = await owned(ctx, row, p);
    return audited(ctx, t, "schedule", async () => {
      const ok = await ogql<boolean>(ctx, p, SCHEDULE_MUTATION, { id }, "saveAndScheduleEngageV4");
      if (ok !== true) fail(409, "Ptengine 没有接受这条站内触达的排期（开始或结束时间不对，或者弹窗内容缺了）", undefined, { code: "onsite_schedule_rejected" });
      return { status: (await rawDetail(ctx, p, id)).status };
    }, (r) => ({ status: r.status }));
  });
}

/** 停止投放（pauseEngageV4 恒回 true：回读状态——跑过的 PAUSE，从没跑过的回到 DRAFT）。在 Ptengine 里被改过也照样停（停下总是安全的） */
export async function pause(ctx: Context, t: OnsiteEngageTarget): Promise<{ status: EngageStatus }> {
  return writeOp(ctx, t, "pause", async () => {
    const { row, p } = await prepare(ctx, t, "pause");
    const id = await owned(ctx, row, p);
    return audited(ctx, t, "pause", async () => {
      await ogql<boolean>(ctx, p, PAUSE_MUTATION, { id }, "pauseEngageV4");
      return { status: (await rawDetail(ctx, p, id)).status };
    }, (r) => ({ status: r.status }));
  });
}

/**
 * 删掉一条已经和 Kumi 行脱钩的记录（站内触达彻底删除 / 工作空间删除后：调用方带着当时的 sid、记录 id、档案）。经内部写门禁；档案按调用者权限读、sid 对得上；
 * 只删草稿 / 已停止的（投放中 409 onsite_engage_live）；已经不在这个档案名下当作删过。回读列表确认删掉了。审计记在站内触达 id 上。
 * o.signal：取消时在途的 Ptengine 请求当场中止、后面的不再发出（工作空间删除限时尽力删，server/workspace-delete.ts）。
 */
export async function removeRecord(ctx: Context, rec: { onsiteId: string; sid: string; engageId: string; profileAssetId: string }, o: { signal?: AbortSignal } = {}): Promise<void> {
  const t: OnsiteEngageTarget = { id: rec.onsiteId, engageId: rec.engageId, sid: rec.sid, profileAssetId: rec.profileAssetId, engageVersion: "v4" };
  return withPtengineSignal(o.signal, () => writeOp(ctx, t, "remove", async () => {
    onsiteWriteGate();
    const p = await loadProfile(ctx, rec.profileAssetId, "edit");
    if (p.row.sid !== rec.sid) throw onsiteMismatch("sid");
    if (!ENGAGE_ID_RE.test(rec.engageId)) throw onsiteMismatch("engage_id");
    if (!(await owns(ctx, p, rec.engageId))) return;
    const d = await rawDetail(ctx, p, rec.engageId);
    if (d.status === "DELETED") return;
    if (d.status !== "DRAFT" && d.status !== "PAUSE") fail(409, "Ptengine 里这条站内触达还在投放，不能删：先停止", undefined, { code: "onsite_engage_live", details: { status: d.status } });
    await audited(ctx, t, "remove", async () => {
      await ogql<unknown>(ctx, p, DELETE_MUTATION, { id: rec.engageId }, "deleteEngageV4");
      if (await owns(ctx, p, rec.engageId)) throw onsiteMismatch("deleted");
    });
  }));
}

/**
 * 这条的报告（只读；计划 Task 31，CP-18）：4.0 记录读施策报告（getEngageV4MetricsReport / CurveData / InsightReport），5.0 记录读 data-query experience_report——
 * 两代同一形状（common.ts DeliveryReport）。前置照读：按资产 id 重读行核对、档案 view、sid、记录在这个档案名下（4.0 列表 / 5.0 新版列表）。错误按站内触达的说法。
 */
export async function deliveryReport(ctx: Context, t: OnsiteEngageTarget, q: DeliveryQuery): Promise<DeliveryReport> {
  const { row, p } = await prepare(ctx, t, "report");
  if (row.engageVersion === "v5") {
    const id = row.engageId;
    if (!id) fail(409, "这条站内触达还没有在 Ptengine 里建投放记录", undefined, { code: "onsite_engage_missing" });
    if (!ENGAGE_ID_RE.test(id!)) throw onsiteMismatch("engage_id");
    const list = await ogql<{ id?: unknown; sid?: unknown }[] | null>(ctx, p, HARNESS_LIST_QUERY, { profileId: p.row.sid }, "queryHarnessExperienceList");
    if (!(Array.isArray(list) ? list : []).some((x) => x?.id === id && x?.sid === p.row.sid))
      throw new ApiError(404, msg("在 Ptengine 档案「{name}」里找不到这条站内触达的投放记录"), { params: { name: p.asset.name }, code: "onsite_engage_not_found", details: { what: "not_in_profile" } });
    return v5DeliveryReport((body) => callProfileJson(ctx, p, { kind: "rest", method: "POST", path: "/api/v1/data-query", body }), (status, body) => onsiteEngageError(status, body, p), p, id!, q);
  }
  const id = await owned(ctx, row, p);
  return v4DeliveryReport((query, variables, field) => ogql(ctx, p, query, variables, field), p, id, q);
}

/**
 * 这条的 A/B 报告（只读；Task 32）：4.0 A/B 分析 getMultiVersionDetailReport，与落地页 A/B 同一个读法（v4.ts v4AbReport）——每个版本的曝光 UU、目标达成 UU、胜率。
 * 前置照读（按资产 id 重读行核对、档案 view、sid、记录在这个档案名下）；5.0 记录不读（站内触达的写只走 4.0）。
 */
export async function abReport(ctx: Context, t: OnsiteEngageTarget, q: EngageReportQuery): Promise<EngageReport> {
  const { row, p } = await prepare(ctx, t, "report");
  if (row.engageVersion === "v5") v5Unavailable();
  const id = await owned(ctx, row, p);
  return v4AbReport((query, variables, field) => ogql(ctx, p, query, variables, field), p, id, q);
}

export const onsiteEngage = { write, status, detail, publish, schedule, pause, removeRecord, deliveryReport, abReport };
