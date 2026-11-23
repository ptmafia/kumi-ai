/**
 * 站内触达的发布、更新投放、停止（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 29；设计 §9.10、§9.18 Q9；检查点 CP-18、CP-19、CP-21）。
 * 契约（确认卡、步骤、进度）见 shared/onsite/publish.ts。
 *
 * - 确认卡（publishPlan / updatePlan / stopPlan）：界面与 Agent 的 onsite_publish / onsite_update / onsite_stop（tc.forced：Solo、免确认名单都不放行）同一份数据——
 *   形式 + 一句文案、人群（名 + 规模）、页面、何时出现、频次、设备、排期、档案、「曝光计入档案的月投放人数配额」；批量列 N 条；更新投放只列改动、人群 / 页面变了高亮。
 *   指纹在确认时带回，并在状态转换的同一条条件写里核对卡上那一份（创意修订号、人群、规则、名称；server/onsite/service.ts transitionOnsite expect）。
 * - 编排（后台任务 onsite_publish，键 = 资产 id；认领、心跳、崩溃接手由 scheduled_jobs 负责）：步骤记在行上（stage「动作:步骤」，先记再做，崩溃 / 换节点从这一步重做，每一步幂等）：
 *     compile  编译信封（server/onsite/envelope.ts，阻止项拦下）+ 规则翻译（server/onsite/rules.ts onsiteEngageTargeting，时刻固定为这一次的开始时间：各步算出的排期一样）+ 目标；
 *              发布时复查同页同位置的悬浮条占位（assertNoBlockingConflict：这条已经在 publishing 里，两条同时发布时彼此都看得到）；
 *     record   建 / 整份重写 Ptengine 记录（幂等键 = 资产 id + 创意修订号：重试按它找回，不多建；engageId 条件写进行）；
 *     verify   回读核对类型、人群、页面规则、出现时机、排期、两端开关与信封哈希、名称、目标；不一致补写一次，仍不一致停下（不发布）；
 *     publish  Ptengine 里已经按这一份在投放（上次发布成功、回包丢了）就跳过；否则立即发布或排期（指定了将来的开始时间）；
 *              然后转成投放中 / 已排期（与回读的状态一致），记下这次生效的内容（publishedSpec + 完整内容存对象存储，放弃更新时原样恢复）；
 *     redeploy 出现时机是页面事件（或上一次是）：排 lp_code_redeploy 重新部署这些 Kumi 页（加上 / 去掉触发脚本，server/onsite/trigger.ts）。
 *   停止：pause（pauseEngageV4，回读状态）→ 转成已停止 → redeploy（去掉触发脚本）。
 *   任一步失败：停在那一步，错误（错误码、源文案与参数）记在行上，任务结束，等人「重试」（从这一步接着做）或「放弃」：
 *     发布：回到草稿 / 已停止（Ptengine 里的记录是草稿或已停止，访客看不到；Ptengine 其实已经在投放的只给重试）；
 *     更新投放 / 跟着页面地址更新：放弃 = 把 Ptengine 原样恢复成上一次生效的内容（revert），Kumi 的人群与规则回到那一份。
 * - 投放中改人群 / 页面 / 规则只走「更新投放」（setOnsiteTargeting 对投放中的拒绝）；改创意随时可以，发布 / 更新进行中不能改（server/onsite/creative.ts）。
 * - 页面换了地址（server/landing-pages/publish.ts markPublished 之后）：投放到这一页的几条排 follow（不出卡：是人改页面地址的后果，内容就是人确认过的那一份）。
 * 权限：编辑者以上、对这条 edit、对档案 edit；要登录使用（不收 API Key）。开关 PTENGINE_ONSITE_WRITE 关着时确认卡写明发布不了、零调用。
 *
 * 可选 A/B（计划 Task 32；设计 §9.12；契约 shared/onsite/ab.ts）：规则里开着 A/B 时，同一套发布 / 更新投放把记录写成两个版本（显示 vs 不显示 = 加对照组；
 * 两版创意 = 原版 + 版本 B，版本 B 的信封套同一个外框、换成创意文档 variant 的源），流量与判胜门槛写进记录；开 / 关 / 改 A/B 都是一次「更新投放」（卡上列「A/B 测试」这一项）。
 * 前提：要有 Ptengine 转化目标（判胜按它；弹窗里的 Kumi 表单进不了 Ptengine）、两版创意的版本 B 要有且和原版不一样——不满足时卡上是阻止项。
 * 结束 A/B（「保留胜出版本继续投放」= 停测）：确认卡 endAbPlan / startEndAb（Agent 的 onsite_ab_end 同一份，forced）→ 后台动作 end（步骤同更新投放）：
 * 记录只留下那一版（Ptengine deleteAndUpdateEngageVersions），两版创意留下版本 B 时它成为这条的创意（一笔可撤回的修订），结论（确认那一刻冻结）在做完时写进 learnings。
 * 「不显示」不能留下：卡上阻止、引导停止这条站内触达。
 */
import { createHash } from "node:crypto";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Forms, Memberships, OnsiteMessages, PtengineProfiles, ScheduledJobs, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { jsonOfRow, parseAudience, type OnsiteAudience, type OnsiteForm, type OnsiteStatus } from "../../shared/onsite/schema.ts";
import { abOf, kumiPagesOf, parseRules, type OnsiteAbOn, type OnsiteRules } from "../../shared/onsite/rules.ts";
import { abText, ONSITE_AB_VARIANT_LABEL, type OnsiteAbKeep } from "../../shared/onsite/ab.ts";
import type { OnsiteLearning } from "../../shared/onsite/report.ts";
import { audienceText, deviceText, formLabel, frequencyText, noteText, pageLines, scheduleText, startText } from "../../shared/onsite/describe.ts";
import {
  ONSITE_CARD_NOTE,
  ONSITE_PREREQ_TEXT,
  ONSITE_STAGE_LABEL,
  parseStage,
  stageKey,
  stagesOf,
  stopFingerprint,
  type OnsiteBlock,
  type OnsiteCardItem,
  type OnsiteChange,
  type OnsiteDrift,
  type OnsiteJobAction,
  type OnsitePlan,
  type OnsiteProgress,
  type OnsiteStage,
} from "../../shared/onsite/publish.ts";
import type { OnsiteTargetingInput } from "../../shared/onsite/api.ts";
import type { OnsiteRecordInput, OnsiteEngageDetail, OnsiteEngageTarget } from "../integrations/ptengine/engage/onsite.ts";
import { ONSITE_JOB, ONSITE_PAGE_FOLLOW_JOB, ONSITE_SYNC_JOB } from "./jobs.ts";

const JOB_TIMEOUT_MS = 5 * 60_000;

/** 发布中 / 更新中：创意不能改（发布的就是确认卡上那一版） */
export const ONSITE_BUSY: readonly OnsiteStatus[] = ["publishing", "updating"];

type Payload = { v: 1; by: string; ui: Locale; action: OnsiteJobAction; rev: number; at: number; eventPages: string[]; seq: number };
/** 正在结束 A/B（onsite_messages.abEnd）：留下哪一版、确认那一刻冻结的结论（做完时写进 learnings，放弃了就不写；样本不够时为 null） */
export type AbEndState = { keep: OnsiteAbKeep; learning: OnsiteLearning | null };
export const abEndOf = (raw: string | null | undefined): AbEndState | null => {
  const v = jsonOfRow<AbEndState | null>(raw, null);
  return v && (v.keep === "control" || v.keep === "b") ? v : null;
};
type QueueInput = Omit<Payload, "v" | "seq" | "at"> & { at?: number };
const parsePayload = (raw: string | null | undefined): Payload | null => {
  try {
    const p = JSON.parse(String(raw ?? "")) as Payload;
    return p && p.v === 1 && typeof p.by === "string" && ["publish", "update", "follow", "revert", "stop", "end"].includes(p.action) ? p : null;
  } catch {
    return null;
  }
};

/** 行上记的错误：错误码、源文案与参数（看的人按自己的语言翻译）、哪一步、什么时候 */
type StoredError = { code: string; message: string; params?: Params; stage: string; at: number; details?: Record<string, unknown> };

const T = {
  writeOff: msg("Kumi 发布站内触达到 Ptengine 还没有打开"),
  apiKey: msg("发布、更新、停止站内触达要登录 Kumi 使用（不接受 API Key）"),
  busy: msg("这条站内触达正在发布或更新，等这一次做完"),
  notDraft: msg("这条站内触达已经在投放了：改动走「更新投放」"),
  notLive: msg("这条站内触达现在没有在投放"),
  jobPending: msg("这条站内触达上一次的发布 / 更新停在了某一步：先重试或放弃，再做别的"),
  profileNoEdit: msg("你对 Ptengine 档案「{name}」没有编辑权限：请档案的所有者共享编辑权限，或请有权限的人发布"),
  v5: msg("Ptengine 新版（5.0）还不能建不带对照组的站内触达：这条按 4.0 发布，等 Ptengine 开放后再切换"),
  empty: msg("还没有写创意：先在编辑器里写好弹窗内容（或让 AI 生成草稿）再发布"),
  creativeBlocked: msg("弹窗没通过发布前检查（{n} 项）：在编辑器的「检查」里处理后再发布"),
  creativeChanged: msg("确认之后创意又改过了，确认卡上的已经不是这一版：请重新看一遍再发布"),
  planChanged: msg("确认卡上的内容变了（创意、人群、规则或名称刚被改过）：请重新看一遍再确认"),
  blocked: msg("还不能做这一步：{items}"),
  noChanges: msg("和正在投放的没有区别，不用更新"),
  goalUnmapped: msg("档案「{profile}」里还没有以 Kumi 表单提交（事件 kumi_form_submit）触发的转化目标：在 Ptengine 建一个，或把目标换成档案已有的转化目标"),
  goalGone: msg("选的转化目标在档案「{profile}」里已经不在了：重新选一个"),
  actorGone: msg("发起这一步的人已经不在工作空间里了：请有编辑权限的人重试"),
  readback: msg("Ptengine 里的投放记录和 Kumi 写的有 {n} 处不一致：为避免投错，没有开始投放。稍后重试"),
  notStarted: msg("Ptengine 没有开始投放这条站内触达（现在是 {status}）：稍后重试"),
  failedUnknown: msg("这一步没有完成，稍后重试"),
  deployFailed: msg("页面这次没能重新部署（发布服务暂时没有完成），稍后重试"),
  notFailed: msg("现在没有停在某一步的发布 / 更新，不用重试"),
  cannotDiscard: msg("现在不能放弃：Ptengine 里其实已经按这一份在投放了，点「重试」确认；要撤下就停止"),
  cannotDiscardUnknown: msg("现在读不到 Ptengine 里这条的状态，不能确定访客看不到：稍后重试，或停止这条"),
  nothingStored: msg("找不到上一次生效的内容，没法恢复：请重试这次更新，或停止这条站内触达"),
  warnPlan: msg("这次没能确认档案的套餐：套餐不含站内触达或施策数用满时 Ptengine 会拒绝"),
  warnFormIframe: msg("弹窗里嵌的 Kumi 表单还在和 Ptengine 确认能不能显示：拿不准时在编辑器里改成按钮"),
  warnContrast: msg("弹窗里有 {n} 处文字和底色的对比度不够，访客可能看不清"),
  warnOverlap: msg("同一页另有一条投放中的弹窗「{name}」，可能同时出现：建议错开出现时机或合并"),
  warnLegacyPlan: msg("档案用的是旧套餐：施策数用满时 Ptengine 会拒绝"),
  warnGoalKumiOnly: msg("目标是弹窗里的 Kumi 表单：按 Kumi 收到的答卷计数，不进 Ptengine 施策报告"),
  warnGoalAnyForm: msg("目标按档案里「Kumi 表单提交」转化目标计：数的是页面上任意 Kumi 表单的提交，不只这一份"),
  changeCreative: msg("弹窗内容有改动"),
  changePtengine: msg("在 Ptengine 里被改过的{fields}会改回 Kumi 的设置"),
  fieldNames: {
    audience: msg("onsite-field::人群"),
    pages: msg("onsite-field::页面"),
    creative: msg("onsite-field::弹窗内容"),
    start: msg("onsite-field::何时出现"),
    frequency: msg("onsite-field::频次"),
    device: msg("onsite-field::设备"),
    schedule: msg("onsite-field::排期"),
    placement: msg("onsite-field::位置"),
    name: msg("onsite-field::名称"),
    goal: msg("onsite-field::目标"),
    ab: msg("onsite-field::A/B 测试"),
    ptengine: msg("onsite-field::投放结构"),
  } as Record<OnsiteChange["field"], string>,
  sep: msg("onsite-list::、"),
};

/** 前提检查不满足的原因（与前提检查的原因码一一对应；卡上一句话）：与投放页签同一份（shared/onsite/publish.ts） */
const PREREQ = ONSITE_PREREQ_TEXT;

/** 规则翻译不了的原因（shared/onsite/rules.ts engageTargeting 的原因码） */
const PROBLEM: Record<string, string> = {
  onsite_rules_page_unpublished: msg("投放的 Kumi 页还没发布到域名上：先发布页面"),
  onsite_rules_end_passed: msg("排期的结束时间已经过了：改一个结束时间，或不设结束"),
  onsite_rules_bad_timezone: msg("档案的时区「{value}」认不出来：在 Ptengine 档案设置里改好时区"),
  onsite_rules_invalid: PREREQ.onsite_rules_invalid!,
  onsite_audience_invalid: PREREQ.onsite_audience_invalid!,
  onsite_persona_unlinked: PREREQ.onsite_persona_unlinked!,
  onsite_persona_missing: PREREQ.onsite_persona_missing!,
  onsite_segment_missing: PREREQ.onsite_segment_missing!,
  onsite_segment_not_audience: PREREQ.onsite_segment_not_audience!,
  onsite_segment_other_profile: PREREQ.onsite_segment_other_profile!,
};
const problemSource = (code: string): string => PROBLEM[code] ?? PREREQ.onsite_rules_invalid!;

async function requireEditor(ctx: Context): Promise<void> {
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
}
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

const storedError = (stage: string, e: unknown): StoredError => {
  if (e instanceof ApiError) return { stage, code: e.code ?? `http_${e.status}`, message: e.source, ...(e.params ? { params: e.params } : {}), at: now(), ...(e.details ? { details: e.details } : {}) };
  return { stage, code: "error", message: stage.endsWith(":redeploy") ? T.deployFailed : T.failedUnknown, at: now() };
};

// ── 生效的内容与比对 ─────────────────────────────────────────────

/** 比对用的关键字段（写进去的与回读的按同一种写法规范化）；ab = A/B 开关与判胜门槛，structure = 版本（id、是不是对照组、流量），creative / terminals 按版本列 */
export type OnsiteKey = { engageType: string; name: string; conditions: string; usergroups: string; start: string; stop: string; schedule: string; terminals: string; creative: string; goals: string; structure: string; ab: string };

/** 最近一次写进 Ptengine 并生效的投放内容（onsite_messages.publishedSpec） */
export type PublishedSpec = {
  v: 1;
  name: string;
  creativeRev: number;
  copy: string | null;
  rules: OnsiteRules;
  audience: OnsiteAudience;
  personaRef: string | null;
  pageRefs: string[];
  key: OnsiteKey;
  /** 投放中带页面事件触发脚本的 Kumi 页 */
  eventPages: string[];
  /** 写进 Ptengine 页面规则时各 Kumi 页的地址（页面换地址 / 下线后按它比对：server/onsite/publish.ts reconcilePages） */
  pageUrls: Record<string, string | null>;
  startsLater: boolean;
  /** 确认这一份的人（跟着页面地址更新时用他的身份写 Ptengine） */
  by: string;
  at: number;
  /** Ptengine 里的版本 id（记录 id 换了就不再沿用）：a = 原版 / 唯一的版本，b = 两版创意的版本 B（Task 32） */
  versionIds: { engageId: string; a: string; b: string | null };
};
export const parsePublished = (raw: string | null | undefined): PublishedSpec | null => {
  const v = jsonOfRow<PublishedSpec | null>(raw, null);
  return v && v.v === 1 && v.key ? v : null;
};

/** 键排好序的 JSON（Ptengine 存回来键序可能不同） */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const asArr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Record<string, unknown>[]) : []);

/** 页面规则：外层「或」、when 里「且」；去掉 Ptengine 可能补的 uuid */
const normConditions = (v: unknown) => canon(asArr(v).map((c) => asArr(c.when).map((w) => ({ type: w.type, condition: w.condition, value: w.value }))));
/** 人群：分群按编号排好；条件条目只比类型、比较符、取值（Ptengine 回读时可能补字段） */
const normGroups = (v: unknown) =>
  canon(
    asArr(v).map((g) => {
      const val = g.value as Record<string, unknown> | unknown[] | null;
      if (g.type === "USER_GROUP") return { type: "USER_GROUP", value: (Array.isArray(val) ? val : []).map(String).sort() };
      const c = (val && typeof val === "object" && !Array.isArray(val) ? val : {}) as Record<string, unknown>;
      return { type: String(g.type), value: { type: c.type, condition: c.condition, value: c.value } };
    }),
  );
const normItems = (v: unknown) => canon(asArr(v).map((x) => ({ type: x.type, value: String(x.value), condition: String(x.condition ?? "") })));
const normFreq = (v: unknown) => {
  const f = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return f.type === "session" ? `session:${Number(f.times) || 1}` : "default";
};
const daterOf = (sch: unknown) => canon(asArr(asArr(sch)[0]?.versionData).filter((d) => d.type === "Dater").map((d) => (Array.isArray(d.value) ? d.value.map(String) : [])));
const termsOf = (t: { type: number; status: number; popup: unknown }[]) => [...t].sort((a, b) => a.type - b.type);
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
type KeyVersion = { id: string; control: boolean; rate: number; terminals: { type: number; status: number; popup: unknown }[] };
/** 版本的三项：结构（id、对照组、流量）、两端开关、两端信封哈希（放弹窗的版本按 id 排好） */
function versionKeys(vs: KeyVersion[], stray: boolean): Pick<OnsiteKey, "structure" | "terminals" | "creative"> {
  const shown = [...vs].filter((v) => !v.control).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const one = shown.length === 1;
  const tag = (id: string) => (one ? "" : `${id}=`);
  return {
    structure: `${vs.map((v) => `${v.id}:${v.control ? 1 : 0}:${r4(v.rate)}`).sort().join(",")}${stray ? "+stickybar" : ""}`,
    terminals: shown.map((v) => `${tag(v.id)}${termsOf(v.terminals).map((t) => `${t.type}:${t.status}`).join(",")}`).join(";"),
    creative: shown.map((v) => `${tag(v.id)}${termsOf(v.terminals).map((t) => `${t.type}:${sha(canon(t.popup))}`).join(",")}`).join(";"),
  };
}

/** 写进去的内容 → 比对用的关键字段（engageId：对照组的 id 由它定） */
export async function keyOfInput(i: OnsiteRecordInput, engageId: string): Promise<OnsiteKey> {
  const trig = (i.trigger ?? {}) as Record<string, unknown>;
  const { versionsOf } = await import("../integrations/ptengine/engage/onsite.ts");
  const vs = versionsOf(engageId, i).map((v) => ({ id: v.id, control: v.controlGroup, rate: v.rate, terminals: (v.terminals as { type: number; status: number; popup: unknown }[]).map((t) => ({ type: t.type, status: t.status, popup: t.popup })) }));
  return {
    engageType: i.engageType,
    name: i.name,
    conditions: normConditions(i.conditions),
    usergroups: normGroups(i.usergroups),
    start: normItems(trig.start),
    stop: `${normItems(trig.stop)}|${normFreq(trig.frequency)}`,
    schedule: daterOf(i.schedule),
    ...versionKeys(vs, false),
    goals: i.goals.map((g) => g.id).sort().join(","),
    ab: i.ab ? `on:${i.ab.winRule.minWinRate}:${i.ab.winRule.minDays}` : "off",
  };
}
/** 回读的详情 → 比对用的关键字段（悬浮条也落在 popup 列表；stickybar 里有东西 = 在 Ptengine 里改过） */
export function keyOfDetail(d: OnsiteEngageDetail): OnsiteKey {
  const trig = (d.trigger ?? {}) as Record<string, unknown>;
  const stray = d.versionList.some((v) => v.terminals.some((t) => Array.isArray(t.stickybar) && t.stickybar.length > 0));
  return {
    engageType: d.engageType,
    name: d.name,
    conditions: normConditions(d.conditions),
    usergroups: normGroups(d.usergroups),
    start: normItems(trig.start),
    stop: `${normItems(trig.stop)}|${normFreq(trig.frequency)}`,
    schedule: daterOf(d.schedule),
    ...versionKeys(d.versionList, stray),
    goals: [...d.goals].sort().join(","),
    ab: d.enableABTest ? `on:${d.calculateConfidence ?? ""}:${d.calculateDays ?? ""}` : "off",
  };
}
/** 两份关键字段不一样的地方（按卡上的字段名） */
export function diffKeys(a: OnsiteKey, b: OnsiteKey): OnsiteChange["field"][] {
  const out = new Set<OnsiteChange["field"]>();
  if (a.engageType !== b.engageType || a.creative !== b.creative) out.add("creative");
  if (a.name !== b.name) out.add("name");
  if (a.conditions !== b.conditions) out.add("pages");
  if (a.usergroups !== b.usergroups) out.add("audience");
  if (a.start !== b.start) out.add("start");
  if (a.stop !== b.stop) out.add("frequency");
  if (a.schedule !== b.schedule) out.add("schedule");
  if (a.terminals !== b.terminals) out.add("device");
  if (a.goals !== b.goals) out.add("goal");
  if (a.ab !== b.ab) out.add("ab");
  if (a.structure !== b.structure) out.add("ptengine");
  return [...out];
}

// ── 这一次要写的内容 ─────────────────────────────────────────────

type Spec = { input: OnsiteRecordInput; key: OnsiteKey; copy: string | null; eventPages: string[]; pageUrls: Record<string, string | null>; startsLater: boolean; rev: number; warnings: { rule: string; params?: Record<string, unknown> }[]; versionIds: PublishedSpec["versionIds"] };

const targetOf = (r: OnsiteMessageRow): OnsiteEngageTarget => ({ id: r.id, engageId: r.engageId, sid: r.sid, profileAssetId: r.profileAssetId, engageVersion: r.engageVersion });

/** 创意里的一句文案（标题；没有时第一段文字） */
async function copyOf(source: string): Promise<string | null> {
  const { core } = await import("../landing-pages/core.ts");
  const d = core.parse(source);
  const el = d.body?.querySelector("h1, h2, h3, [data-pt-type='heading']") ?? d.body?.querySelector("p, [data-pt-type='text']");
  const t = (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 80) : null;
}

type Goals = { goals: { id: string; mode: "impression" }[]; warnings: { rule: string }[] };

/**
 * 目标 → Ptengine 目标 id（4.0 只能绑 goal 表里的；复用 A/B 的目标映射 server/abtests/goals.ts）。
 * - 档案已有的转化目标：原样绑。
 * - Kumi 表单、就是弹窗里嵌的那份：表单在弹窗的 iframe 里，提交事件进不了 Ptengine——不绑 Ptengine 目标、不拦，
 *   按 Kumi 答卷计数（form_responses.meta.onsite，server/forms/public.ts 核对过来源），卡上提醒「不进 Ptengine 施策报告」。
 * - Kumi 表单在宿主页上（Kumi 页 embed / 客户站 embed.js）：映射成档案里以 kumi_form_submit 触发的转化目标；那个目标数的是这页上任意 Kumi 表单的提交，卡上写明。
 */
async function goalsOf(actor: Context, row: OnsiteMessageRow, rules: OnsiteRules, profileName: string, source: string): Promise<Goals> {
  if (!rules.goal) return { goals: [], warnings: [] };
  if (rules.goal.kind === "form") {
    const f = await repo(Forms).findOne({ where: { id: rules.goal.formId, workspaceId: row.workspaceId }, select: { id: true, code: true } });
    const { formCodesIn } = await import("../../shared/onsite/creative.ts");
    if (f && formCodesIn(source).includes(f.code)) return { goals: [], warnings: [{ rule: "ONSITE_GOAL_KUMI_ONLY" }] };
  }
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const G = await import("../abtests/goals.ts");
  const goals = G.bindable(await G.catalogGoals(actor, await loadProfile(actor, row.profileAssetId, "view"), "v4"), "v4");
  if (rules.goal.kind === "ptengine_goal") {
    const id = rules.goal.goalId;
    if (!goals.some((g) => g.id === id)) fail(409, T.goalGone, { profile: profileName }, { code: "onsite_goal_gone" });
    return { goals: [{ id, mode: "impression" }], warnings: [] };
  }
  const g = G.goalForEvent(goals, "kumi_form_submit");
  if (!g) fail(409, T.goalUnmapped, { profile: profileName }, { code: "onsite_goal_unmapped", details: { goals: goals.slice(0, 50).map((x) => ({ id: x.id, name: x.name })) } });
  return { goals: [{ id: g!.id, mode: "impression" }], warnings: [{ rule: "ONSITE_GOAL_ANY_FORM" }] };
}

/** 这条在 Ptengine 里的记录 id（还没建时按幂等键算出来的那一个：发布时就建它） */
async function engageIdOf(row: OnsiteMessageRow): Promise<string> {
  if (row.engageId) return row.engageId;
  const { onsiteRecordId } = await import("../integrations/ptengine/engage/onsite.ts");
  return onsiteRecordId(row.sid, row.idemKey ?? `${row.id}.1`);
}

/**
 * 这一次的版本 id：原版沿用上一次生效的（同一条记录时；没有就按记录 id 派生）；结束 A/B 留下两版创意的版本 B 时，它就是新的原版；
 * 两版创意的版本 B 沿用这一轮的（上一次生效的也是两版创意），否则按这一次的时刻新派生一个（不和以前结束的测试混数）。
 */
async function versionIdsOf(row: OnsiteMessageRow, ab: OnsiteAbOn | null, at: number, keep: OnsiteAbKeep | undefined): Promise<PublishedSpec["versionIds"]> {
  const engageId = await engageIdOf(row);
  const E = await import("../integrations/ptengine/engage/onsite.ts");
  const prev = parsePublished(row.publishedSpec)?.versionIds;
  const same = prev && prev.engageId === engageId ? prev : null;
  let a = same?.a ?? E.onsiteVersionId(engageId);
  if (keep === "b" && same?.b) a = same.b;
  const prevCreative = parsePublished(row.publishedSpec)?.rules.ab;
  const b = ab?.kind === "creative" ? (same?.b && prevCreative?.enabled && prevCreative.kind === "creative" ? same.b : E.onsiteVersionBId(a, at)) : null;
  return { engageId, a, b };
}

const AB_T = {
  goal: msg("A/B 测试按 Ptengine 里的转化目标判胜：在「目标」里选档案的转化目标（或页面上的 Kumi 表单）。弹窗里嵌的 Kumi 表单的提交进不了 Ptengine，对照组也没有弹窗可点"),
  variantMissing: msg("「两版创意」还没有版本 B：在创意页签切到「版本 B」改出另一版"),
  variantSame: msg("版本 B 和原版一模一样：在创意页签切到「版本 B」改出不一样的地方"),
  variantBlocked: msg("版本 B 没通过发布前检查（{n} 项）：在创意页签切到「版本 B」处理"),
};

/**
 * 这一次要写进 Ptengine 的内容（只读：编译信封、翻译规则、解析目标）。at = 这一次的时刻（排期「立即开始」按它写，同一次的各步算出的一样）。
 * revert：取上一次生效的完整内容（对象存储）。end（结束 A/B）：规则里的 A/B 已经关掉；keep = 留下哪一版（两版创意留下版本 B 时用版本 B 的源）。
 */
async function specOf(actor: Context, row: OnsiteMessageRow, rev: number, at: number, action: OnsiteJobAction, keep?: OnsiteAbKeep): Promise<Spec> {
  if (action === "revert") {
    const ps = parsePublished(row.publishedSpec);
    if (!ps || !row.publishedInputSha) fail(409, T.nothingStored, undefined, { code: "onsite_revert_unavailable" });
    const { getBlobText } = await import("../blobs/store.ts");
    const input = JSON.parse(await getBlobText(row.workspaceId, row.publishedInputSha!)) as OnsiteRecordInput;
    return { input, key: ps!.key, copy: ps!.copy, eventPages: ps!.eventPages, pageUrls: ps!.pageUrls, startsLater: ps!.startsLater, rev: ps!.creativeRev, warnings: [], versionIds: ps!.versionIds };
  }
  const { loadCreative } = await import("./creative.ts");
  const c = await loadCreative(actor, row.id, "view");
  // 结束 A/B 留下两版创意的版本 B：这一次投的就是版本 B 的源（做完时它成为这条的创意）；已经换上了（做完前崩溃、重做）时修订号多 1、版本 B 没了
  const prevAb = action === "end" ? abOf(parsePublished(row.publishedSpec)?.rules) : null;
  const keepB = action === "end" && keep === "b" && prevAb?.kind === "creative";
  const promoted = keepB && !c.doc.variant && c.rev === rev + 1;
  if (c.rev !== rev && !promoted) fail(409, T.creativeChanged, undefined, { code: "onsite_plan_changed" });
  if (c.blank) fail(409, T.empty, undefined, { code: "onsite_creative_empty" });
  const rules = parseRules(row.rules);
  if (!rules) fail(409, PREREQ.onsite_rules_invalid!, undefined, { code: "onsite_rules_invalid" });
  const ab = abOf(rules);
  const doc = keepB && c.doc.variant ? { ...c.doc, source: c.doc.variant.source, variant: null } : c.doc;
  const { onsiteEngageTargeting, kumiPageUrls } = await import("./rules.ts");
  // 页面地址读一次：写进 Ptengine 的规则与记下的地址是同一份（之后换地址按它比对）
  const pageUrls = await kumiPageUrls(row.workspaceId, kumiPagesOf(rules!));
  const tr = await onsiteEngageTargeting(row.workspaceId, row, at, pageUrls);
  if (!tr.ok) fail(409, problemSource(tr.problem.code), tr.problem.params, { code: tr.problem.code });
  const t = (tr as Extract<typeof tr, { ok: true }>).value;
  const { buildEnvelope } = await import("./envelope.ts");
  const envOpts = { rev: c.rev, name: c.name, form: row.form as OnsiteForm, v5: false, trigger: { start: t.trigger.start, stop: t.trigger.stop } };
  const env = await buildEnvelope(actor, row.id, doc, envOpts);
  const blocks = env.check.items.filter((i) => i.severity === "block");
  if (blocks.length || !env.layouts) fail(409, T.creativeBlocked, { n: Math.max(1, blocks.length) }, { code: "onsite_creative_blocked", details: { items: blocks } });
  // 两版创意：版本 B 要有、和原版不一样、也过发布前检查（同一个外框、换成版本 B 的源）
  let envB: typeof env | null = null;
  if (ab?.kind === "creative") {
    if (!c.doc.variant) fail(409, AB_T.variantMissing, undefined, { code: "onsite_ab_variant_missing" });
    if (c.doc.variant!.source === c.doc.source) fail(409, AB_T.variantSame, undefined, { code: "onsite_ab_variant_same" });
    envB = await buildEnvelope(actor, row.id, { ...c.doc, source: c.doc.variant!.source }, envOpts);
    const blocksB = envB.check.items.filter((i) => i.severity === "block");
    if (blocksB.length || !envB.layouts) fail(409, AB_T.variantBlocked, { n: Math.max(1, blocksB.length) }, { code: "onsite_ab_variant_blocked", details: { items: blocksB } });
  }
  const profileName = (await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, name: true } }))?.name ?? row.sid;
  const g = await goalsOf(actor, row, rules!, profileName, doc.source);
  // A/B 判胜按记录上绑的 Ptengine 目标（与落地页 A/B 同一口径）：没有就做不了
  if (ab && !g.goals.length) fail(409, AB_T.goal, undefined, { code: "onsite_ab_goal_required" });
  const versionIds = await versionIdsOf(row, ab, at, keep);
  const terms = (e: typeof env) => t.terminals.map((x) => ({ type: x.type, status: x.status, layout: x.type === 2 ? e.layouts!.pc : e.layouts!.mobile }));
  const input: OnsiteRecordInput = {
    name: c.name,
    engageType: row.form === "sticky_bar" ? "STICKY_BAR" : "POPUP",
    conditions: t.conditions,
    usergroups: t.usergroups,
    trigger: t.trigger,
    schedule: t.schedule,
    terminals: terms(env),
    goals: g.goals,
    versionIds: { a: versionIds.a, b: versionIds.b },
    ab: ab ? { kind: ab.kind, traffic: ab.traffic, winRule: { minDays: ab.winRule.minDays, minWinRate: ab.winRule.minWinRate }, terminalsB: envB ? terms(envB) : null } : null,
  };
  return {
    input,
    key: await keyOfInput(input, versionIds.engageId),
    copy: await copyOf(doc.source),
    eventPages: t.jsTrigger ? kumiPagesOf(rules!) : [],
    pageUrls,
    startsLater: t.startsLater,
    rev: c.rev,
    warnings: [...env.check.items.filter((i) => i.severity === "warn").map((i) => ({ rule: i.rule, params: i.params })), ...g.warnings],
    versionIds,
  };
}

// ── 卡上的一条 ─────────────────────────────────────────────

async function pageInfo(workspaceId: string, rules: OnsiteRules): Promise<Record<string, { name: string; url: string | null }>> {
  const ids = kumiPagesOf(rules);
  if (!ids.length) return {};
  const { kumiPageUrls } = await import("./rules.ts");
  const urls = await kumiPageUrls(workspaceId, ids);
  const names = new Map((await repo(Assets).find({ where: { workspaceId, id: In(ids) }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
  return Object.fromEntries(ids.map((id) => [id, { name: names.get(id) ?? id, url: urls[id] ?? null }]));
}

async function segmentName(workspaceId: string, a: OnsiteAudience, sid: string): Promise<string | null> {
  const ref = a.source === "segment" ? a.segment : a.source === "persona" ? a.segment : null;
  if (!ref) return null;
  const { resolveSegment } = await import("./audience.ts");
  const r = await resolveSegment(workspaceId, ref, sid);
  return r.ok ? r.name || null : null;
}

type ItemParts = { rules: OnsiteRules; audience: OnsiteAudience; timeZone: string };

async function itemOf(row: OnsiteMessageRow, name: string, copy: string | null, parts: ItemParts, notes: string[], ui: Locale): Promise<OnsiteCardItem> {
  const r = parts.rules;
  return {
    id: row.id,
    name,
    form: row.form as OnsiteForm,
    formLabel: formLabel(ui, row.form as OnsiteForm, r.placement),
    copy,
    audience: { kind: parts.audience.source, label: audienceText(ui, parts.audience, await segmentName(row.workspaceId, parts.audience, row.sid)), size: null },
    pages: pageLines(ui, r, await pageInfo(row.workspaceId, r)),
    start: startText(ui, r),
    frequency: frequencyText(ui, r),
    device: deviceText(ui, r.device),
    schedule: scheduleText(ui, r, parts.timeZone),
    notes: notes.map((n) => noteText(ui, n, r)),
    pageEvent: r.start.kind === "page_event",
  };
}

const fingerprintOf = (v: unknown): string => sha(canon(v)).slice(0, 32);

/** 卡上各 Kumi 页现在的地址（进指纹：确认前页面换了地址，卡上写的页面就不是那一页了） */
async function urlsOf(workspaceId: string, rulesRaw: string | null): Promise<Record<string, string | null>> {
  const r = parseRules(rulesRaw);
  if (!r) return {};
  const { kumiPageUrls } = await import("./rules.ts");
  return kumiPageUrls(workspaceId, kumiPagesOf(r));
}

// ── 确认卡 ─────────────────────────────────────────────

type Prepared = { row: OnsiteMessageRow; name: string; item: OnsiteCardItem; blocking: OnsiteBlock[]; warnings: string[]; profile: { id: string; name: string; sid: string }; quota: OnsitePlan["quota"]; engageVersion: OnsitePlan["engageVersion"]; copy: string | null };

/**
 * 一条的卡：人群 / 规则（给了 override 用它：更新投放的提议）、档案、前提检查、编译与翻译（只读）、目标、冲突提醒。阻止项写进 blocking（不抛）。
 */
async function prepareItem(ctx: Context, row: OnsiteMessageRow, name: string, ui: Locale, override: Partial<OnsiteMessageRow> | null): Promise<Prepared> {
  const blocking: OnsiteBlock[] = [];
  const warnings: string[] = [];
  const block = (code: string, source: string, params?: Params, details?: Record<string, unknown>) => blocking.push({ id: row.id, code, text: translate(ui, source, params), ...(details ? { details } : {}) });
  const eff: OnsiteMessageRow = { ...row, ...(override ?? {}) };
  const prof = await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, sid: true, timeZone: true } });
  const profAsset = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, name: true } });
  const profile = { id: row.profileAssetId, name: profAsset?.name ?? row.sid, sid: row.sid };
  // 前提（按这一份人群与规则；更新投放按提议的）
  const { onsitePrereqFor } = await import("./prereq.ts");
  const pre = await onsitePrereqFor(ctx, row.id, override);
  let quota: OnsitePlan["quota"] = null;
  if (pre.plan) quota = { used: pre.plan.monthlyViewUsersUsed, limit: pre.plan.monthlyViewUsers };
  if (pre.planState === "legacy_unknown") warnings.push(translate(ui, T.warnLegacyPlan));
  if (!pre.ok && pre.code === "onsite_plan_unchecked") warnings.push(translate(ui, T.warnPlan));
  else if (!pre.ok) block(pre.code!, PREREQ[pre.code!] ?? PREREQ.onsite_rules_invalid!, { profile: profile.name }, { prereq: { code: pre.code, reason: pre.reason, actions: pre.actions } });
  for (const c of pre.conflicts) if (c.level === "warn") warnings.push(translate(ui, T.warnOverlap, { name: c.with.name }));
  const engageVersion = row.engageVersion ? (row.engageVersion as "v4" | "v5") : pre.engageVersion;
  if (engageVersion === "v5") block("onsite_v5_unavailable", T.v5);
  // 写 Ptengine 要对档案有编辑权限（适配器每次写还会再核）
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const canProfile = await loadProfile(ctx, row.profileAssetId, "edit").then(
    () => true,
    (e) => {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return false;
      throw e;
    },
  );
  if (!canProfile) block("onsite_profile_no_edit", T.profileNoEdit, { name: profile.name });
  // 编译与翻译（与编排 compile 同一个函数；只读）
  let copy: string | null = null;
  let notes: string[] = [];
  const rules = parseRules(eff.rules);
  const audience = parseAudience(eff.audience);
  if (pre.ok || pre.code === "onsite_plan_unchecked") {
    try {
      const s = await specOf(asUser(ctx), eff, eff.creativeRev, Date.now(), "publish");
      copy = s.copy;
      if (s.warnings.some((w) => w.rule === "ONSITE_FORM_IFRAME")) warnings.push(translate(ui, T.warnFormIframe));
      const contrast = s.warnings.filter((w) => w.rule === "ONSITE_CONTRAST").length;
      if (contrast) warnings.push(translate(ui, T.warnContrast, { n: contrast }));
      if (s.warnings.some((w) => w.rule === "ONSITE_GOAL_KUMI_ONLY")) warnings.push(translate(ui, T.warnGoalKumiOnly));
      if (s.warnings.some((w) => w.rule === "ONSITE_GOAL_ANY_FORM")) warnings.push(translate(ui, T.warnGoalAnyForm));
      const { onsiteEngageTargeting } = await import("./rules.ts");
      const tr = await onsiteEngageTargeting(row.workspaceId, eff);
      if (tr.ok) notes = tr.value.notes;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.code === "ptengine_reconnect") block("onsite_profile_reconnect", PREREQ.onsite_profile_reconnect!, { profile: profile.name });
      else block(e.code ?? "onsite_blocked", e.source, e.params, e.details);
    }
  } else {
    const { loadCreative } = await import("./creative.ts");
    copy = await loadCreative(asUser(ctx), row.id, "view").then((c) => (c.blank ? null : copyOf(c.doc.source)), () => null);
  }
  const item = await itemOf(eff, name, copy, { rules: rules ?? (await import("../../shared/onsite/rules.ts")).defaultRules(row.form as OnsiteForm, []), audience: audience ?? { source: "all" }, timeZone: prof?.timeZone || "Asia/Tokyo" }, notes, ui);
  return { row, name, item, blocking, warnings, profile, quota, engageVersion, copy };
}

/** 卡共用的阻止项：登录、写开关 */
async function commonBlocks(ctx: Context, ui: Locale): Promise<OnsiteBlock[]> {
  const out: OnsiteBlock[] = [];
  if (ctx.apiKeyId) out.push({ id: null, code: "onsite_login_required", text: translate(ui, T.apiKey) });
  const { onsiteWriteEnabled } = await import("../integrations/ptengine/proxy.ts");
  if (!onsiteWriteEnabled()) out.push({ id: null, code: "ptengine_onsite_write_off", text: translate(ui, T.writeOff) });
  return out;
}

async function loadEditable(ctx: Context, id: string): Promise<{ row: OnsiteMessageRow; name: string }> {
  await requireEditor(ctx);
  const { loadOnsite } = await import("./service.ts");
  const { asset, row } = await loadOnsite(ctx, id, "edit");
  return { row, name: asset.name };
}

/** 发布停在某一步（失败、等人）：接着做 */
const failedPublish = (row: OnsiteMessageRow): OnsiteStage | null => {
  const s = parseStage(row.stage);
  return row.status === "publishing" && row.error && s?.action === "publish" ? s.stage : null;
};

const mergeProfiles = (ps: Prepared[]) => [...new Map(ps.map((p) => [p.profile.id, p.profile])).values()];

/**
 * 发布确认卡（一条或企划里批量的 N 条）：草稿 / 已停止 → 这次发布；发布停在某一步失败 → 接着做（resumeFrom）。别的状态 409。
 * 阻止项写在 blocking（不抛）：界面不放按钮；Agent 不出卡、原因交给模型。
 */
export async function publishPlan(ctx: Context, ids: string[], ui: Locale): Promise<OnsitePlan> {
  return (await publishPlanOf(ctx, ids, ui)).plan;
}

async function publishPlanOf(ctx: Context, ids: string[], ui: Locale): Promise<{ plan: OnsitePlan; prepared: Prepared[] }> {
  if (!ids.length || ids.length > 10 || new Set(ids).size !== ids.length) fail(400, "一次发布 1–10 条不同的站内触达", undefined, { code: "onsite_batch_invalid" });
  const prepared: Prepared[] = [];
  let resumeFrom: OnsiteStage | null = null;
  for (const id of ids) {
    const { row, name } = await loadEditable(ctx, id);
    const resume = failedPublish(row);
    if (row.status === "publishing" && !resume) fail(409, T.busy, undefined, { code: "onsite_busy", details: { id } });
    if (row.status !== "draft" && row.status !== "stopped" && !resume) fail(409, T.notDraft, undefined, { code: "onsite_not_draft", details: { id, status: row.status } });
    if (resume && ids.length > 1) fail(409, T.jobPending, undefined, { code: "onsite_job_pending", details: { id } });
    resumeFrom = resume;
    prepared.push(await prepareItem(ctx, row, name, ui, null));
  }
  const blocking = [...(await commonBlocks(ctx, ui)), ...prepared.flatMap((p) => p.blocking)];
  // 配额按档案：批量里都是同一个档案时照样给（卡上「本月已用 N / M 人」），跨档案时不给数字
  const quota = prepared.length && prepared.every((p) => p.profile.id === prepared[0]!.profile.id) ? prepared[0]!.quota : null;
  const plan: Omit<OnsitePlan, "fingerprint"> = {
    action: "publish",
    items: prepared.map((p) => p.item),
    profiles: mergeProfiles(prepared),
    quota,
    engageVersion: prepared[0]!.engageVersion,
    changes: [],
    resync: false,
    warnings: [...new Set(prepared.flatMap((p) => p.warnings))],
    blocking,
    resumeFrom,
  };
  // 指纹按库里的这一份（不含按语言写好的文字：会话与界面可能是不同语言看的同一张卡）
  const urls = await Promise.all(prepared.map((p) => urlsOf(p.row.workspaceId, p.row.rules)));
  return { plan: { ...plan, fingerprint: fingerprintOf(["publish", prepared.map((p, i) => [p.row.id, p.row.status, p.row.creativeRev, p.row.rules, p.row.audience, p.name, p.row.engageId, p.row.profileAssetId, p.engageVersion, urls[i]]), resumeFrom]) }, prepared };
}

/** 两份人群 / 规则之间改了什么（更新投放卡只列改动；人群 / 页面高亮） */
async function changesOf(row: OnsiteMessageRow, name: string, ps: PublishedSpec, next: { rules: OnsiteRules; audience: OnsiteAudience; copy: string | null }, tz: string, ui: Locale): Promise<OnsiteChange[]> {
  const out: OnsiteChange[] = [];
  const add = (field: OnsiteChange["field"], before: string, after: string, highlight = false) => {
    if (before !== after) out.push({ field, label: translate(ui, T.fieldNames[field]), before, after, highlight });
  };
  const [segBefore, segAfter] = [await segmentName(row.workspaceId, ps.audience, row.sid), await segmentName(row.workspaceId, next.audience, row.sid)];
  if (canon(ps.audience) !== canon(next.audience)) {
    const b = audienceText(ui, ps.audience, segBefore);
    const a = audienceText(ui, next.audience, segAfter);
    out.push({ field: "audience", label: translate(ui, T.fieldNames.audience), before: b, after: a === b ? `${a} ·` : a, highlight: true });
  }
  if (canon([ps.rules.pages, ps.rules.exclude]) !== canon([next.rules.pages, next.rules.exclude])) {
    const info = await pageInfo(row.workspaceId, { ...next.rules, pages: [...ps.rules.pages, ...next.rules.pages] });
    out.push({ field: "pages", label: translate(ui, T.fieldNames.pages), before: pageLines(ui, ps.rules, info).join("\n"), after: pageLines(ui, next.rules, info).join("\n"), highlight: true });
  }
  if (row.creativeRev !== ps.creativeRev) out.push({ field: "creative", label: translate(ui, T.fieldNames.creative), before: ps.copy ?? "—", after: next.copy && next.copy !== ps.copy ? next.copy : translate(ui, T.changeCreative), highlight: false });
  add("start", startText(ui, ps.rules), startText(ui, next.rules));
  add("frequency", frequencyText(ui, ps.rules), frequencyText(ui, next.rules));
  add("device", deviceText(ui, ps.rules.device), deviceText(ui, next.rules.device));
  add("schedule", scheduleText(ui, ps.rules, tz), scheduleText(ui, next.rules, tz));
  add("placement", formLabel(ui, row.form as OnsiteForm, ps.rules.placement), formLabel(ui, row.form as OnsiteForm, next.rules.placement));
  add("name", ps.name, name);
  add("goal", canon(ps.rules.goal), canon(next.rules.goal));
  // A/B 测试（Task 32）：开 / 关 / 换方式 / 改流量或判胜条件——访客被分成几组、看到什么都变了，高亮
  if (canon(ps.rules.ab) !== canon(next.rules.ab)) out.push({ field: "ab", label: translate(ui, T.fieldNames.ab), before: abText(ui, ps.rules.ab), after: abText(ui, next.rules.ab), highlight: true });
  return out;
}

/**
 * 更新投放的确认卡（投放中 / 已排期）：input 是提议的人群 / 规则（不给 = 不改；只改了创意时也走这里）；resync = 在 Ptengine 里被改过、用 Kumi 的设置盖回。
 * 只列改动（人群 / 页面变了高亮）；什么都没改时阻止（onsite_no_changes）。
 */
export async function updatePlan(ctx: Context, id: string, input: Omit<OnsiteTargetingInput, "baseUpdatedAt" | "siteUrl"> & { resync?: boolean }, ui: Locale): Promise<OnsitePlan & { patch: Partial<OnsiteMessageRow>; row: OnsiteMessageRow; name: string }> {
  const { row, name } = await loadEditable(ctx, id);
  if (ONSITE_BUSY.includes(row.status as OnsiteStatus) || (row.stage && parseStage(row.stage))) fail(409, row.error ? T.jobPending : T.busy, undefined, { code: row.error ? "onsite_job_pending" : "onsite_busy" });
  if (row.status !== "live" && row.status !== "scheduled") fail(409, T.notLive, undefined, { code: "onsite_not_live", details: { status: row.status } });
  const { checkTargeting } = await import("./rules.ts");
  const patch = await checkTargeting(ctx, row, { ...(input.audience ? { audience: input.audience } : {}), ...(input.rules ? { rules: input.rules } : {}) });
  for (const k of ["siteUrl", "siteCheck", "siteCheckedAt"] as const) delete patch[k];
  const p = await prepareItem(ctx, row, name, ui, patch);
  const ps = parsePublished(row.publishedSpec);
  const eff = { ...row, ...patch };
  const nextRules = parseRules(eff.rules);
  const nextAudience = parseAudience(eff.audience);
  const tz = (await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, timeZone: true } }))?.timeZone || "Asia/Tokyo";
  const changes = ps && nextRules && nextAudience ? await changesOf(row, name, ps, { rules: nextRules, audience: nextAudience, copy: p.copy }, tz, ui) : [];
  const drift = jsonOfRow<OnsiteDrift | null>(row.drift, null);
  const resync = !!input.resync && !!drift?.fields.length;
  if (resync) {
    const sep = translate(ui, T.sep);
    changes.push({ field: "ptengine", label: translate(ui, T.fieldNames.ptengine), before: "", after: translate(ui, T.changePtengine, { fields: drift!.fields.map((f) => translate(ui, T.fieldNames[f])).join(sep) }), highlight: drift!.fields.includes("audience") || drift!.fields.includes("pages") });
  }
  const blocking = [...(await commonBlocks(ctx, ui)), ...p.blocking];
  if (!changes.length) blocking.push({ id: row.id, code: "onsite_no_changes", text: translate(ui, T.noChanges) });
  const plan: Omit<OnsitePlan, "fingerprint"> = { action: "update", items: [p.item], profiles: [p.profile], quota: p.quota, engageVersion: p.engageVersion, changes, resync, warnings: p.warnings, blocking, resumeFrom: null };
  return { ...plan, patch, row, name, fingerprint: fingerprintOf(["update", row.id, row.status, row.creativeRev, row.rules, row.audience, name, row.engageId, row.publishedSpec, row.drift, patch, resync, await urlsOf(row.workspaceId, eff.rules)]) };
}

/**
 * 能不能停：投放中 / 已排期（没有步骤在做，或停在某一步失败了）；更新投放停在某一步失败；发布停在某一步失败、Ptengine 里已经建了记录（可能已经在投放）。
 * 正在跑的步骤不能半路停（等它做完或停下）；停止本身停在去掉触发代码那一步只给重试。
 */
function stoppable(row: OnsiteMessageRow): boolean {
  const s = parseStage(row.stage);
  if (s && !row.error) return false;
  if (s?.action === "stop") return false;
  if (row.status === "live" || row.status === "scheduled") return true;
  if (row.status === "updating") return !!s;
  if (row.status === "publishing") return !!s && !!row.engageId;
  return false;
}

/** 停止要重新部署的 Kumi 页：上一次生效的带触发脚本的页，加上（更新停在半路时）这次规则里要带的页 */
function stopPages(row: OnsiteMessageRow): string[] {
  const ps = parsePublished(row.publishedSpec);
  const r = parseRules(row.rules);
  return [...new Set([...(ps?.eventPages ?? []), ...(r && r.start.kind === "page_event" ? kumiPagesOf(r) : [])])];
}

/** 停止的确认卡（投放中 / 已排期，或发布 / 更新停在某一步失败）：停掉 Ptengine 里的投放；有页面事件触发时会重新发布这些页去掉触发代码 */
/** 停止卡；c = 停止时记不记结论（默认不记）与备注，进指纹（stopFingerprint） */
export async function stopPlan(ctx: Context, id: string, ui: Locale, c: { record?: boolean; note?: string | null } = {}): Promise<OnsitePlan> {
  return (await stopPlanOf(ctx, id, ui, c)).plan;
}

async function stopPlanOf(ctx: Context, id: string, ui: Locale, c: { record?: boolean; note?: string | null } = {}): Promise<{ plan: OnsitePlan; row: OnsiteMessageRow }> {
  const { row, name } = await loadEditable(ctx, id);
  if (!stoppable(row)) {
    if (parseStage(row.stage)) fail(409, row.error ? T.jobPending : T.busy, undefined, { code: row.error ? "onsite_job_pending" : "onsite_busy" });
    fail(409, T.notLive, undefined, { code: "onsite_not_live", details: { status: row.status } });
  }
  const blocking = await commonBlocks(ctx, ui);
  const profAsset = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, name: true } });
  const profile = { id: row.profileAssetId, name: profAsset?.name ?? row.sid, sid: row.sid };
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  if (!(await loadProfile(ctx, row.profileAssetId, "edit").then(() => true, () => false))) blocking.push({ id: row.id, code: "onsite_profile_no_edit", text: translate(ui, T.profileNoEdit, { name: profile.name }) });
  const ps = parsePublished(row.publishedSpec);
  const rules = ps?.rules ?? parseRules(row.rules) ?? (await import("../../shared/onsite/rules.ts")).defaultRules(row.form as OnsiteForm, []);
  const audience = ps?.audience ?? parseAudience(row.audience) ?? { source: "all" as const };
  const tz = (await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, timeZone: true } }))?.timeZone || "Asia/Tokyo";
  const item = await itemOf(row, name, ps?.copy ?? null, { rules, audience, timeZone: tz }, [], ui);
  item.pageEvent = stopPages(row).length > 0;
  const record = c.record === true;
  const conclusion = { record, note: record && c.note?.trim() ? c.note.trim().slice(0, 500) : null };
  const plan: Omit<OnsitePlan, "fingerprint"> = { action: "stop", items: [item], profiles: [profile], quota: null, engageVersion: (row.engageVersion as "v4" | "v5" | null) ?? null, changes: [], resync: false, warnings: [], blocking, resumeFrom: null, conclusion };
  return { plan: { ...plan, fingerprint: stopFingerprint(fingerprintOf(["stop", row.id, row.status, row.stage, row.error, row.engageId, row.publishedSpec, await urlsOf(row.workspaceId, ps ? JSON.stringify(ps.rules) : row.rules)]), record) }, row };
}

// ── 结束可选 A/B（Task 32）─────────────────────────────────

const END = {
  off: msg("这条现在没有在做 A/B 测试"),
  keepControl: msg("「不显示」不能留下继续投放：要不再给访客看这条，就停止这条站内触达"),
  after: msg("结束 A/B 测试，只留「{name}」继续投放"),
  promote: msg("版本 B 成为这条的创意（一笔修订，能在创意页签撤销）"),
  learn: msg("结论写进本体：「{sentence}」"),
  noLearn: msg("A/B 测试的样本还不够（每版至少 100 人看到、达成数也要够），这次不记结论"),
  noData: msg("A/B 测试的数这次没取到：结束照常，结论不记"),
  winner: msg("「{winner}」胜出：胜率 {p}，「{b}」的目标达成率比「{control}」{u}"),
  pending: msg("样本够了，还在等胜率或天数：现在还不是结论"),
  insufficient: msg("样本还不够：每版至少 100 人看到、达成数也要够才判得出胜者"),
  notWinner: msg("留下的不是胜出的那一版（「{winner}」胜出）"),
  noWinnerYet: msg("还没判出胜者：现在结束，留下的就是你选的这一版"),
  pending2: msg("这条有还没投出去的创意改动，或在 Ptengine 里被改过：先更新投放或放弃没投出去的改动，再结束 A/B 测试"),
};
const pctText = (x: number | null | undefined) => (typeof x === "number" && Number.isFinite(x) ? `${Math.round(x * 1000) / 10}%` : "—");
const signedPct = (x: number | null | undefined) => (typeof x === "number" && Number.isFinite(x) ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(Math.round(x * 1000) / 10)}%` : "—");

type EndPrepared = { plan: OnsitePlan; row: OnsiteMessageRow; name: string };

/**
 * 结束 A/B 的确认卡（界面「保留胜出版本继续投放…」/ Agent 的 onsite_ab_end 同一份，forced）：投放中 / 已排期、开着 A/B、没有步骤在做。
 * 写明：A/B 测试 → 只留哪一版继续投放、两版创意留下版本 B 时它成为这条的创意、现在的判胜结论、这次记不记结论（样本不够不记）。「不显示」不能留下（阻止，引导停止）。
 */
export async function endAbPlan(ctx: Context, id: string, keep: OnsiteAbKeep, ui: Locale): Promise<OnsitePlan> {
  return (await endAbPlanOf(ctx, id, keep, ui)).plan;
}

async function endAbPlanOf(ctx: Context, id: string, keep: OnsiteAbKeep, ui: Locale): Promise<EndPrepared> {
  const { row, name } = await loadEditable(ctx, id);
  if (ONSITE_BUSY.includes(row.status as OnsiteStatus) || (row.stage && parseStage(row.stage))) fail(409, row.error ? T.jobPending : T.busy, undefined, { code: row.error ? "onsite_job_pending" : "onsite_busy" });
  if (row.status !== "live" && row.status !== "scheduled") fail(409, T.notLive, undefined, { code: "onsite_not_live", details: { status: row.status } });
  const A = await import("./abtest.ts");
  const live = A.liveAbOf(row);
  if (!live) fail(409, END.off, undefined, { code: "onsite_ab_off" });
  const { ab, ps } = live!;
  const blocking = await commonBlocks(ctx, ui);
  const profAsset = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, name: true } });
  const profile = { id: row.profileAssetId, name: profAsset?.name ?? row.sid, sid: row.sid };
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  if (!(await loadProfile(ctx, row.profileAssetId, "edit").then(() => true, () => false))) blocking.push({ id: row.id, code: "onsite_profile_no_edit", text: translate(ui, T.profileNoEdit, { name: profile.name }) });
  if (ab.kind === "holdout" && keep === "control") blocking.push({ id: row.id, code: "onsite_ab_keep_control", text: translate(ui, END.keepControl) });
  // 有没投出去的创意改动（改了原版或版本 B）或在 Ptengine 里被改过：结束时写进去的就不是访客现在看到、判胜比的那两版——先处理
  if (row.creativeRev !== ps.creativeRev || jsonOfRow<OnsiteDrift | null>(row.drift, null)?.fields.length) blocking.push({ id: row.id, code: "onsite_ab_end_pending", text: translate(ui, END.pending2) });
  const names = ONSITE_AB_VARIANT_LABEL[ab.kind];
  const keepLabel = translate(ui, names[keep]);
  // 现在的判胜（与数据页签同一份）与这次会记的结论
  const tz = (await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, timeZone: true } }))?.timeZone || "Asia/Tokyo";
  let verdict = translate(ui, END.noData);
  const facts: string[] = [];
  const warnings: string[] = [];
  let learning = false;
  try {
    const j = await A.abJudge(ctx, row, tz);
    if (j) {
      const v = j.judgement;
      const w = v.winner ? v.versions.find((x) => x.key === v.winner) : null;
      verdict =
        v.status === "winner" && v.winner
          ? translate(ui, END.winner, { winner: translate(ui, names[v.winner]), p: pctText(w?.winRate), b: translate(ui, names.b), control: translate(ui, names.control), u: signedPct(v.versions.find((x) => x.key === "b")?.uplift) })
          : translate(ui, v.status === "pending" ? END.pending : END.insufficient);
      if (v.status === "winner" && v.winner && v.winner !== keep) warnings.push(translate(ui, END.notWinner, { winner: translate(ui, names[v.winner]) }));
      if (v.status !== "winner") warnings.push(translate(ui, END.noWinnerYet));
      const { abEndLearning } = await import("./learning.ts");
      const l = await abEndLearning(ctx, row, keep, ui).catch(() => null);
      learning = !!l;
      facts.push(l ? translate(ui, END.learn, { sentence: l.sentence }) : translate(ui, END.noLearn));
    } else facts.push(translate(ui, END.noLearn));
  } catch {
    facts.push(translate(ui, END.noData));
  }
  const changes: OnsiteChange[] = [{ field: "ab", label: translate(ui, T.fieldNames.ab), before: abText(ui, ab), after: translate(ui, END.after, { name: keepLabel }), highlight: true }];
  if (ab.kind === "creative" && keep === "b") {
    const { loadCreative } = await import("./creative.ts");
    const c = await loadCreative(asUser(ctx), row.id, "view");
    changes.push({ field: "creative", label: translate(ui, T.fieldNames.creative), before: ps.copy ?? "—", after: c.doc.variant ? ((await copyOf(c.doc.variant.source)) ?? translate(ui, T.changeCreative)) : translate(ui, T.changeCreative), highlight: false });
    facts.push(translate(ui, END.promote));
  }
  const item = await itemOf(row, name, ps.copy, { rules: ps.rules, audience: ps.audience, timeZone: tz }, [], ui);
  const plan: Omit<OnsitePlan, "fingerprint"> = { action: "end_ab", items: [item], profiles: [profile], quota: null, engageVersion: (row.engageVersion as "v4" | "v5" | null) ?? null, changes, resync: false, warnings, blocking, resumeFrom: null, facts: [verdict, ...facts], ab: { kind: ab.kind, keep, keepLabel, verdict, learning } };
  return { plan: { ...plan, fingerprint: fingerprintOf(["end_ab", row.id, row.status, row.creativeRev, row.rules, row.audience, name, row.engageId, row.publishedSpec, keep, await urlsOf(row.workspaceId, row.rules)]) }, row, name };
}

/**
 * 确认结束 A/B：卡上那一份还在（条件写绑定创意修订号、规则、人群、名称、没有步骤在做）→ 更新投放中，规则里的 A/B 关掉、记下留哪一版与那一刻冻结的结论（abEnd）→ 排后台动作 end。
 * Ptengine 在做完那一步之前一直按两个版本投放；失败可重试或放弃（放弃 = 恢复成 A/B 还在跑的那一份）。
 */
export async function startEndAb(ctx: Context, id: string, keep: OnsiteAbKeep, fingerprint: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { plan, row, name } = await endAbPlanOf(ctx, id, keep, ui);
  blockedFail(plan);
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan } });
  const rules = parseRules(row.rules)!;
  const { abEndLearning } = await import("./learning.ts");
  const learning = plan.ab?.learning ? await abEndLearning(ctx, row, keep, ui).catch(() => null) : null;
  const S = await import("./service.ts");
  const write: Parameters<typeof S.transitionOnsite>[4] = { stage: stageKey("end", "compile"), error: null, rules: JSON.stringify({ ...rules, ab: { enabled: false } }), abEnd: JSON.stringify({ keep, learning } satisfies AbEndState) };
  if (!(await S.transitionOnsite(ctx.workspaceId, row.id, row.status as OnsiteStatus, "updating", write, expectOf(row, name), { stageNull: true }))) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan: await endAbPlan(ctx, id, keep, ui).catch(() => null) } });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "end", rev: row.creativeRev, eventPages: parsePublished(row.publishedSpec)?.eventPages ?? [] });
  await audit(ctx, "onsite_message.ab_end", row.id, { fingerprint, keep, learning: !!learning }).catch(() => undefined);
}

// ── 开始 / 重试 / 放弃 ─────────────────────────────────

async function queue(workspaceId: string, id: string, p: QueueInput): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  const t = now();
  await ensureJob(workspaceId, ONSITE_JOB, id, schedulerNow(), { v: 1, ...p, at: p.at ?? t, seq: t } satisfies Payload);
  kickScheduler();
}

const blockedFail = (plan: OnsitePlan): void => {
  if (plan.blocking.length) fail(409, T.blocked, { items: plan.blocking.map((b) => b.text).join("；") }, { code: "onsite_blocked", details: { blocking: plan.blocking } });
};
const expectOf = (row: OnsiteMessageRow, name: string) => ({ creativeRev: row.creativeRev, rules: row.rules, audience: row.audience, name });

/**
 * 确认发布（界面的发布对话框 / Agent 的确认卡确认之后）：fingerprint = 确认卡上的指纹（变了 409 onsite_plan_changed，带新卡）。
 * 每条：草稿 / 已停止 → 发布中（条件写绑定卡上那一份：创意修订号、人群、规则、名称），幂等键 = 资产 id + 创意修订号；一条转不过去就把前面已转的退回去，整批不发。
 * 发布停在某一步时 = 从那一步接着做。
 */
export async function startPublish(ctx: Context, ids: string[], fingerprint: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { plan, prepared } = await publishPlanOf(ctx, ids, ui);
  blockedFail(plan);
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan } });
  const S = await import("./service.ts");
  const started: { row: OnsiteMessageRow; from: OnsiteStatus }[] = [];
  // 转换绑定的是算卡时读到的那一份（不再重读：期间被改过的转不过去）
  for (const { row, name } of prepared) {
    const resume = failedPublish(row);
    if (resume) {
      if (!(await S.noteOnsiteStage(ctx.workspaceId, row.id, "publishing", row.stage, null))) fail(409, T.busy, undefined, { code: "onsite_busy" });
      started.push({ row, from: "publishing" });
      continue;
    }
    const from = row.status as OnsiteStatus;
    const patch = {
      stage: stageKey("publish", "compile"),
      error: null,
      // 幂等键 = 资产 id.代数：同一代里重试 / 换了创意都找回同一条记录；记录在 Ptengine 里没了（engageId 清掉）时代数加一（nextIdem）
      ...(row.engageId ? {} : { idemKey: row.idemKey ?? `${row.id}.1` }),
      ...(row.engageVersion ? {} : { engageVersion: plan.engageVersion ?? "v4" }),
    };
    if (!(await S.transitionOnsite(ctx.workspaceId, row.id, from, "publishing", patch, expectOf(row, name)))) {
      // 卡变了：前面已经转进发布中的退回去（还没排任务、没对外写）
      for (const s of started) if (s.from !== "publishing") await S.transitionOnsite(ctx.workspaceId, s.row.id, "publishing", s.from, { stage: null, error: null, idemKey: s.row.idemKey, engageVersion: s.row.engageVersion });
      fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan: await publishPlan(ctx, ids, ui).catch(() => null) } });
    }
    started.push({ row, from });
  }
  for (const s of started) {
    await queue(ctx.workspaceId, s.row.id, { by: ctx.userId, ui, action: "publish", rev: s.row.creativeRev, eventPages: parsePublished(s.row.publishedSpec)?.eventPages ?? [] });
    await audit(ctx, "onsite_message.publish", s.row.id, { fingerprint, resume: s.from === "publishing", sid: s.row.sid, batch: ids.length }).catch(() => undefined);
  }
}

/** 确认更新投放：投放中 / 已排期 → 更新投放中，提议的人群 / 规则在同一条条件写里写进行（绑定卡上那一份）；排任务 */
export async function startUpdate(ctx: Context, id: string, input: Omit<OnsiteTargetingInput, "baseUpdatedAt" | "siteUrl"> & { resync?: boolean }, fingerprint: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { patch, row, name, ...card } = await updatePlan(ctx, id, input, ui);
  blockedFail(card);
  if (fingerprint !== card.fingerprint) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan: card } });
  const S = await import("./service.ts");
  const write: Parameters<typeof S.transitionOnsite>[4] = { stage: stageKey("update", "compile"), error: null };
  for (const k of ["rules", "audience", "personaRef", "pageRefs"] as const) if (patch[k] !== undefined) (write as Record<string, unknown>)[k] = patch[k];
  if (!(await S.transitionOnsite(ctx.workspaceId, row.id, row.status as OnsiteStatus, "updating", write, expectOf(row, name)))) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan: card } });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "update", rev: row.creativeRev, eventPages: parsePublished(row.publishedSpec)?.eventPages ?? [] });
  await audit(ctx, "onsite_message.update", row.id, { fingerprint, fields: card.changes.map((c) => c.field), resync: card.resync }).catch(() => undefined);
}

/**
 * 确认停止 → 记下「停止」这一步并排任务。条件写绑定卡上看到的那一份：状态、步骤与错误（停在半路的那一步）、记录 id、上一次生效的内容。
 * 停在半路的发布 / 更新：停止接替它（那一步不再做）。
 */
export async function startStop(ctx: Context, id: string, fingerprint: string, ui: Locale, o: { conclusion?: boolean; note?: string | null } = {}): Promise<{ learning: "recorded" | "no_data" | "small_sample" | "unavailable" | "off" }> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const record = o.conclusion === true;
  const { plan, row } = await stopPlanOf(ctx, id, ui, { record, note: o.note ?? null });
  blockedFail(plan);
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan } });
  if (!(await markStop(row))) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan: await stopPlan(ctx, id, ui, { record, note: o.note ?? null }).catch(() => null) } });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "stop", rev: row.creativeRev, eventPages: stopPages(row) });
  await audit(ctx, "onsite_message.stop", row.id, { fingerprint, from: row.stage, conclusion: record }).catch(() => undefined);
  // 停止时记一条结论（勾了才记；Task 31）：那一刻的数冻结，尽力而为——没有曝光、曝光不到 100 人、数取不到都不挡停止（之后可以在数据页签手动记）
  if (!record || !row.engageId || row.publishedAt == null) return { learning: "off" };
  const r = await (await import("./learning.ts")).recordStopLearning(ctx, row, o.note ?? null, ui);
  return { learning: r.learning ? "recorded" : (r.skipped ?? "unavailable") };
}

/** 记下「停止」这一步（条件写：状态、步骤、错误、记录 id、生效内容都还是读到的那一份） */
async function markStop(row: OnsiteMessageRow): Promise<boolean> {
  const r = await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ stage: stageKey("stop", "pause"), error: null, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status = :s AND COALESCE(stage, '') = :stg AND COALESCE(error, '') = :err AND "engageId" = :e AND COALESCE("publishedSpec", '') = :ps`, {
      id: row.id,
      ws: row.workspaceId,
      s: row.status,
      stg: row.stage ?? "",
      err: row.error ?? "",
      e: row.engageId,
      ps: row.publishedSpec ?? "",
    })
    .execute();
  return !!r.affected;
}

/** 下一代幂等键（Ptengine 里的记录没了、engageId 清掉时：再发布建一条新的，不撞软删除的旧主键） */
export function nextIdem(id: string, cur: string | null): string {
  const n = cur?.startsWith(`${id}.`) ? Number(cur.slice(id.length + 1)) : NaN;
  return `${id}.${Number.isInteger(n) && n > 0 ? n + 1 : 2}`;
}

/** 停在某一步时要接着做的那几页（停在「重新部署」时失败记下的页；别的步骤按上一次生效的） */
function pagesToResume(row: OnsiteMessageRow, action: OnsiteJobAction): string[] {
  const e = jsonOfRow<StoredError | null>(row.error, null);
  const pages = e?.details?.pages;
  if (Array.isArray(pages)) return pages.filter((x): x is string => typeof x === "string");
  return action === "stop" ? stopPages(row) : (parsePublished(row.publishedSpec)?.eventPages ?? []);
}

/** 「重试」：发布 / 更新 / 停止停在某一步失败了，从那一步接着做（已经人确认过） */
export async function retryJob(ctx: Context, id: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { row } = await loadEditable(ctx, id);
  const s = parseStage(row.stage);
  if (!s || !row.error) fail(409, T.notFailed, undefined, { code: "onsite_not_failed" });
  const S = await import("./service.ts");
  if (!(await S.noteOnsiteStage(ctx.workspaceId, row.id, row.status as OnsiteStatus, row.stage, null))) fail(409, T.busy, undefined, { code: "onsite_busy" });
  // 修订号：恢复按上一次生效的那一版；别的按这条现在的（发布 / 更新进行中创意改不了，就是确认的那一版）。时刻按这次重试
  const rev = s!.action === "revert" ? (parsePublished(row.publishedSpec)?.creativeRev ?? row.creativeRev) : row.creativeRev;
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: s!.action, rev, eventPages: pagesToResume(row, s!.action) });
  await audit(ctx, "onsite_message.job_retry", row.id, { action: s!.action, stage: s!.stage }).catch(() => undefined);
}

/**
 * 能不能放弃（同步核对：停在「开始投放」时当场读一次 Ptengine 的状态——已经在投放 / 已排期，或读不到，都只给重试；要撤下走停止）。
 * 返回 null = 可以；否则不能放弃的原因。
 */
async function discardProblem(ctx: Context, row: OnsiteMessageRow, p: OnsiteProgress): Promise<{ source: string; code: string } | null> {
  if (!p.failed || !p.canDiscard) return { source: T.cannotDiscard, code: "onsite_cannot_discard" };
  if (p.action !== "publish" || p.stage !== "publish" || !row.engageId) return null;
  const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
  const st = await onsiteEngage.detail(ctx, targetOf(row)).then(
    (d) => d.status,
    (e) => (e instanceof ApiError && e.code === "onsite_engage_not_found" ? "GONE" : null),
  );
  if (st === null) return { source: T.cannotDiscardUnknown, code: "onsite_discard_unknown" };
  if (st === "RUNNING" || st === "SCHEDULED") return { source: T.cannotDiscard, code: "onsite_cannot_discard" };
  return null;
}

/**
 * 「放弃」：只在停在某一步失败时（还在跑的不能半路放弃）。
 *   发布：回到草稿（第一次发布）/ 已停止（重新开始的）——Ptengine 里的记录是草稿或已停止，访客看不到；停在「开始投放」时当场核对 Ptengine 没在投放（discardProblem）。
 *   更新投放 / 跟着页面地址更新：排「恢复」（revert）——Ptengine 原样恢复成上一次生效的内容，Kumi 的人群与规则回到那一份。
 *   停止、恢复本身：不能放弃（只给重试）。
 */
export async function discardJob(ctx: Context, id: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { row } = await loadEditable(ctx, id);
  const p = progressOf(row, ui);
  const bad = p ? await discardProblem(ctx, row, p) : { source: T.cannotDiscard, code: "onsite_cannot_discard" };
  if (bad) fail(409, bad.source, undefined, { code: bad.code, details: { status: row.status, stage: row.stage } });
  const S = await import("./service.ts");
  if (p!.action === "publish") {
    const back: OnsiteStatus = parsePublished(row.publishedSpec) ? "stopped" : "draft";
    // 条件写绑定读到的那一步与错误（期间被重试了就不退）
    if (!(await S.transitionOnsite(ctx.workspaceId, row.id, "publishing", back, { stage: null, error: null, ...(back === "stopped" ? { stoppedAt: row.stoppedAt ?? now() } : {}) }, null, { at: { stage: row.stage, error: row.error } }))) fail(409, T.busy, undefined, { code: "onsite_busy" });
    const { removeJob } = await import("../engine/scheduler.ts");
    await removeJob(ctx.workspaceId, ONSITE_JOB, row.id);
  } else {
    if (!(await S.noteOnsiteStage(ctx.workspaceId, row.id, "updating", stageKey("revert", "compile"), null))) fail(409, T.busy, undefined, { code: "onsite_busy" });
    const ps = parsePublished(row.publishedSpec);
    await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "revert", rev: ps?.creativeRev ?? row.creativeRev, eventPages: pagesToResume(row, "revert") });
  }
  await audit(ctx, "onsite_message.job_discard", row.id, { action: p!.action, stage: p!.stage }).catch(() => undefined);
}

// ── Agent：删除、重试、放弃的确认卡（onsite_delete / onsite_job，forced）──────────────

const ACT = {
  deleteFact: msg("移到回收站：{days} 天内可以恢复，之后彻底删除"),
  deleteRecord: msg("Ptengine 里 Kumi 建的那条记录（草稿 / 已停止，访客看不到）在彻底删除时一起删掉"),
  deleteNever: msg("还没发布过：Ptengine 里没有它的记录"),
  notDeletable: msg("这条还在投放（或正在发布 / 更新）：先停止，再删除"),
  retryFact: msg("从停下的那一步接着做（「{stage}」）：前面做完的不会重做，Ptengine 里不会多建"),
  retryWhy: msg("上次停下的原因：{message}"),
  discardPublish: msg("放弃这次发布：回到{back}，Ptengine 里的记录是草稿或已停止，访客看不到"),
  discardUpdate: msg("放弃这次改动：Ptengine 原样恢复成上一次生效的内容，Kumi 的人群与规则回到那一份"),
  backDraft: msg("onsite-back::草稿"),
  backStopped: msg("onsite-back::已停止"),
};

/** 删除的确认卡（只草稿 / 已停止；与资产库「移到回收站」同一个动作） */
export async function deletePlan(ctx: Context, id: string, ui: Locale): Promise<OnsitePlan> {
  const { row, name } = await loadEditable(ctx, id);
  if (row.status !== "draft" && row.status !== "stopped") fail(409, ACT.notDeletable, undefined, { code: "onsite_live", details: { status: row.status } });
  const { TRASH_DAYS } = await import("../assets/repo.ts");
  const tz = (await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, timeZone: true } }))?.timeZone || "Asia/Tokyo";
  const ps = parsePublished(row.publishedSpec);
  const rules = ps?.rules ?? parseRules(row.rules) ?? (await import("../../shared/onsite/rules.ts")).defaultRules(row.form as OnsiteForm, []);
  const item = await itemOf(row, name, ps?.copy ?? null, { rules, audience: ps?.audience ?? parseAudience(row.audience) ?? { source: "all" }, timeZone: tz }, [], ui);
  const facts = [translate(ui, ACT.deleteFact, { days: TRASH_DAYS }), translate(ui, row.engageId ? ACT.deleteRecord : ACT.deleteNever)];
  const blocking: OnsiteBlock[] = ctx.apiKeyId ? [{ id: null, code: "onsite_login_required", text: translate(ui, T.apiKey) }] : [];
  const plan: Omit<OnsitePlan, "fingerprint"> = { action: "delete", items: [item], profiles: [], quota: null, engageVersion: null, changes: [], resync: false, warnings: [], blocking, resumeFrom: null, facts };
  return { ...plan, fingerprint: fingerprintOf(["delete", row.id, row.status, row.engageId, name]) };
}

/** 确认删除：卡上那一份还在（状态、记录、名称）→ 移到回收站（投放中的由回收站钩子再拦一次） */
export async function startDelete(ctx: Context, id: string, fingerprint: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const plan = await deletePlan(ctx, id, ui);
  blockedFail(plan);
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan } });
  const { trashAsset } = await import("../assets/repo.ts");
  await trashAsset(asUser(ctx), id);
}

/** 重试 / 放弃的确认卡（停在某一步失败时）：写明会怎样；放弃不了的（Ptengine 里已经在投放、读不到状态）写成阻止项 */
export async function jobPlan(ctx: Context, id: string, op: "retry" | "discard", ui: Locale): Promise<OnsitePlan> {
  const { row, name } = await loadEditable(ctx, id);
  const p = progressOf(row, ui);
  if (!p?.failed) fail(409, T.notFailed, undefined, { code: "onsite_not_failed" });
  const blocking = await commonBlocks(ctx, ui);
  const facts: string[] = [];
  if (op === "retry") {
    facts.push(translate(ui, ACT.retryFact, { stage: translate(ui, ONSITE_STAGE_LABEL[p!.action]![p!.stage] ?? p!.stage) }), translate(ui, ACT.retryWhy, { message: p!.failed!.message }));
  } else {
    const bad = await discardProblem(ctx, row, p!);
    if (bad) blocking.push({ id: row.id, code: bad.code, text: translate(ui, bad.source) });
    facts.push(p!.action === "publish" ? translate(ui, ACT.discardPublish, { back: translate(ui, parsePublished(row.publishedSpec) ? ACT.backStopped : ACT.backDraft) }) : translate(ui, ACT.discardUpdate));
  }
  const tz = (await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, timeZone: true } }))?.timeZone || "Asia/Tokyo";
  const rules = parseRules(row.rules) ?? (await import("../../shared/onsite/rules.ts")).defaultRules(row.form as OnsiteForm, []);
  const item = await itemOf(row, name, parsePublished(row.publishedSpec)?.copy ?? null, { rules, audience: parseAudience(row.audience) ?? { source: "all" }, timeZone: tz }, [], ui);
  const plan: Omit<OnsitePlan, "fingerprint"> = { action: op, items: [item], profiles: [], quota: null, engageVersion: (row.engageVersion as "v4" | "v5" | null) ?? null, changes: [], resync: false, warnings: [], blocking, resumeFrom: p!.stage, facts };
  return { ...plan, fingerprint: fingerprintOf([op, row.id, row.status, row.stage, row.error]) };
}

/** 确认重试 / 放弃（Agent）：卡上那一步与错误还是现在的（期间被人重试 / 放弃了就不做） */
export async function startJob(ctx: Context, id: string, op: "retry" | "discard", fingerprint: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const plan = await jobPlan(ctx, id, op, ui);
  blockedFail(plan);
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan } });
  await (op === "retry" ? retryJob : discardJob)(ctx, id, ui);
}

// ── 页面换地址 / 下线 ─────────────────────────────────────────────

/** 投在这一页上的站内触达（规则或上一次生效的规则里有这一页）：页面发布 / 换地址 / 下线对话框与 module_publish 确认卡写明影响 */
export type OnsiteOnPage = { id: string; name: string; status: OnsiteStatus; onlyThisPage: boolean };

export async function onsiteOnPage(workspaceId: string, pageId: string): Promise<OnsiteOnPage[]> {
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId, status: In(["publishing", "scheduled", "live", "updating"]) }, select: { id: true, status: true, rules: true, pageRefs: true, publishedSpec: true } });
  const hit = rows.filter((r) => jsonOfRow<string[]>(r.pageRefs, []).includes(pageId) || (parsePublished(r.publishedSpec)?.pageRefs ?? []).includes(pageId));
  if (!hit.length) return [];
  const names = new Map((await repo(Assets).find({ where: { workspaceId, id: In(hit.map((r) => r.id)), deletedAt: IsNull() }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
  return hit
    .filter((r) => names.has(r.id))
    .map((r) => {
      const rules = parseRules(r.rules);
      return { id: r.id, name: names.get(r.id)!, status: r.status as OnsiteStatus, onlyThisPage: !rules || rules.pages.every((p) => p.kind === "kumi_page" && p.pageId === pageId) };
    });
}

/** 给看页面的人：投在这一页上的几条（看不到的那几条不写名字） */
export async function onsiteOnPageFor(ctx: Context, pageId: string): Promise<{ id: string; name: string | null; onlyThisPage: boolean }[]> {
  const { getAsset } = await import("../assets/repo.ts");
  const out: { id: string; name: string | null; onlyThisPage: boolean }[] = [];
  for (const o of await onsiteOnPage(ctx.workspaceId, pageId)) {
    const seen = await getAsset(ctx, o.id, { withData: false }).then(() => true, () => false);
    out.push({ id: o.id, name: seen ? o.name : null, onlyThisPage: o.onlyThisPage });
  }
  return out;
}

const PAGE_TEXT = {
  hidden: msg("{n} 条你看不到的"),
  follow: msg("这一页上有 {n} 条站内触达会跟着新地址更新：{names}"),
  stopPause: msg("下线会同时停止投在这一页上的 {n} 条站内触达：{names}"),
  stopLeave: msg("离开客户域名后，投在这一页上的 {n} 条站内触达会同时停止：{names}"),
  removed: msg("{names}还投在别的页面：只从投放页面里去掉这一页"),
};

/**
 * 页面发布 / 换地址 / 下线的确认卡（module_publish）写明投在这一页上的站内触达会怎样（与发布页对话框同一套说法）：
 * move = 换到另一个客户域名地址（跟着更新）；pause = 下线、leave = 离开客户域名（只投这一页的停止，还投在别的页的从规则里去掉这一页）。
 */
export async function onsitePageLines(ctx: Context, pageId: string, kind: "move" | "pause" | "leave", ui: Locale): Promise<string[]> {
  const list = await onsiteOnPageFor(ctx, pageId);
  if (!list.length) return [];
  const sep = translate(ui, T.sep);
  const names = (xs: typeof list) => {
    const seen = xs.filter((x) => x.name).map((x) => `「${x.name}」`);
    const hidden = xs.length - seen.length;
    return [...seen, ...(hidden ? [translate(ui, PAGE_TEXT.hidden, { n: hidden })] : [])].join(sep);
  };
  if (kind === "move") return [translate(ui, PAGE_TEXT.follow, { n: list.length, names: names(list) })];
  const stop = list.filter((x) => x.onlyThisPage);
  const keep = list.filter((x) => !x.onlyThisPage);
  return [
    ...(stop.length ? [translate(ui, kind === "pause" ? PAGE_TEXT.stopPause : PAGE_TEXT.stopLeave, { n: stop.length, names: names(stop) })] : []),
    ...(keep.length ? [translate(ui, PAGE_TEXT.removed, { names: names(keep) })] : []),
  ];
}

/**
 * 页面换了地址 / 下线 / 离开了客户域名（server/landing-pages/publish.ts 写页面行的事务提交之后）：投在这一页上的几条按现在的页面地址对齐（reconcilePages）。
 * 页面对话框与 module_publish 确认卡已经写明影响（「会跟着新地址更新」/「下线会同时停止它们」），人确认的就是这些后果：
 *   跟着更新用上一次确认发布 / 更新的人的身份写 Ptengine（他不在工作空间了用改页面的人，并审计）；下线导致的停止用下线的人。
 * 有哪一条没对齐上（读写出错）就整页排一次可恢复任务 onsite_page_follow 稍后再对齐（对齐按当时的地址比对，重复做无副作用）。不抛错：不影响这次发布。
 */
export async function followPageAddress(ctx: Context, pageId: string, ui: Locale): Promise<void> {
  try {
    await pageAddressChanged(ctx.workspaceId, pageId, { userId: ctx.userId, ui });
  } catch (e) {
    log.warn("[onsite] 页面换了地址，站内触达没对齐上，排后台再对齐", { pageId, err: e instanceof Error ? e.message : String(e) });
    const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
    await ensureJob(ctx.workspaceId, ONSITE_PAGE_FOLLOW_JOB, pageId, schedulerNow() + PAGE_FOLLOW_RETRY_MS, { by: ctx.userId, ui } satisfies PageFollowPayload).catch((err) =>
      log.warn("[onsite] 排页面地址对齐任务失败", { pageId, err: err instanceof Error ? err.message : String(err) }),
    );
  }
}

type PageFollowPayload = { by: string; ui: Locale };
/** 当场没对齐上时多久之后再试（再失败由定时任务按它的退避重试） */
const PAGE_FOLLOW_RETRY_MS = 60_000;

/** 投在这一页上的每一条都试一次；有没对齐上的，全部试完后抛出第一个错误 */
async function pageAddressChanged(workspaceId: string, pageId: string, mover: { userId: string; ui: Locale }): Promise<void> {
  let first: unknown = null;
  for (const o of await onsiteOnPage(workspaceId, pageId)) {
    await reconcilePages(workspaceId, o.id, { ...mover, pageId }).catch((e) => {
      log.warn("[onsite] 页面换了地址，这条没对齐上", { id: o.id, pageId, err: e instanceof Error ? e.message : String(e) });
      first ??= e;
    });
  }
  if (first) throw first;
}

/**
 * 这条的 Kumi 页地址和上一次写进 Ptengine 的对不上时对齐（只在投放中 / 已排期、没有步骤在做时；正在做的那一步结束时 runJob 会再调一次）：
 *   有页面不在客户域名上了（下线 / 离开域名）：规则里只剩这些页 → 停止；还有别的页 → 从规则里去掉这些页，按剩下的跟着更新；
 *   地址变了 → 跟着更新（follow）。
 * mover = 改页面的人（下线导致的停止用他；跟着更新优先用上一次确认的人）。
 */
export async function reconcilePages(workspaceId: string, id: string, mover: { userId: string; ui: Locale; pageId?: string }): Promise<void> {
  const row = await repo(OnsiteMessages).findOneBy({ id, workspaceId });
  if (!row || (row.status !== "live" && row.status !== "scheduled") || row.stage) return;
  const ps = parsePublished(row.publishedSpec);
  const rules = parseRules(row.rules);
  if (!ps || !rules) return;
  const ids = kumiPagesOf(rules);
  if (!ids.length) return;
  const { kumiPageUrls } = await import("./rules.ts");
  const urls = await kumiPageUrls(workspaceId, ids);
  const lost = ids.filter((p) => !urls[p]);
  const moved = ids.some((p) => urls[p] && urls[p] !== (ps.pageUrls[p] ?? null));
  if (!lost.length && !moved) return;
  const S = await import("./service.ts");
  const sys: Context = { workspaceId, userId: mover.userId, role: "editor", system: true };
  if (lost.length && rules.pages.every((p) => p.kind === "kumi_page" && lost.includes(p.pageId))) {
    // 投的页都不在了：停止（人确认下线时已经看到「下线会同时停止它们」）
    if (!(await markStop(row))) return;
    await queue(workspaceId, row.id, { by: mover.userId, ui: mover.ui, action: "stop", rev: row.creativeRev, eventPages: stopPages(row) });
    await audit(sys, "onsite_message.stop", row.id, { reason: "page_unpublished", pageId: mover.pageId ?? null, pages: lost }).catch(() => undefined);
    return;
  }
  // 跟着更新：去掉不在了的页（规则、页面引用一起改），按现在的地址重写 Ptengine 的页面规则
  const keep = lost.length ? { ...rules, pages: rules.pages.filter((p) => !(p.kind === "kumi_page" && lost.includes(p.pageId))) } : rules;
  const write: Parameters<typeof S.transitionOnsite>[4] = { stage: stageKey("follow", "compile"), error: null };
  if (lost.length) Object.assign(write, { rules: JSON.stringify(keep), pageRefs: JSON.stringify(kumiPagesOf(keep)) });
  if (!(await S.transitionOnsite(workspaceId, row.id, row.status as OnsiteStatus, "updating", write, null, { stageNull: true }))) return;
  const confirmer = ps.by && (await actorOf(workspaceId, ps.by)) ? ps.by : null;
  const by = confirmer ?? mover.userId;
  await queue(workspaceId, row.id, { by, ui: mover.ui, action: "follow", rev: row.creativeRev, eventPages: ps.eventPages });
  await audit(sys, "onsite_message.follow", row.id, { pageId: mover.pageId ?? null, removed: lost, by, confirmerGone: !confirmer }).catch(() => undefined);
}

// ── 进度 ─────────────────────────────────────────────

/** 停在「开始投放」这一步时 Ptengine 里是不是其实已经在投放（失败时读过一次详情，记在错误的 details 上） */
const liveOf = (raw: string | null): boolean => jsonOfRow<{ details?: { engageLive?: unknown } } | null>(raw, null)?.details?.engageLive === true;

/** 进度视图（行上的 stage / error；没在做时 null） */
export function progressOf(row: Pick<OnsiteMessageRow, "status" | "stage" | "error" | "engageId">, ui: Locale): OnsiteProgress | null {
  const s = parseStage(row.stage);
  if (!s) return null;
  const order = stagesOf(s.action);
  const e = jsonOfRow<StoredError | null>(row.error, null);
  const failed = e && typeof e.code === "string" ? { stage: s.stage, code: e.code, message: e.message ? translate(ui, e.message, e.params) : e.code, liveInPtengine: liveOf(row.error) } : null;
  const canDiscard = !!failed && !failed.liveInPtengine && s.stage !== "redeploy" && (s.action === "publish" || s.action === "update" || s.action === "follow" || s.action === "end");
  const canStop = !!failed && s.action !== "stop" && (row.status === "live" || row.status === "scheduled" || row.status === "updating" || (row.status === "publishing" && !!row.engageId));
  return { action: s.action, stage: s.stage, stages: [...order], done: order.slice(0, order.indexOf(s.stage)), failed, running: !failed, canDiscard, canStop };
}

// ── 后台任务 ─────────────────────────────────────────────

async function actorOf(workspaceId: string, userId: string): Promise<Context | null> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { userId: true, role: true } });
  return m ? { workspaceId, userId, role: m.role as Context["role"] } : null;
}
const ONSITE_LIVE_ANY: readonly OnsiteStatus[] = ["publishing", "scheduled", "live", "updating"];
const reread = async (r: OnsiteMessageRow): Promise<OnsiteMessageRow> => (await repo(OnsiteMessages).findOneBy({ id: r.id, workspaceId: r.workspaceId })) ?? r;

/** 每个动作在各步时这条应该是什么状态（不是就收手：被人放弃 / 别处改了） */
function statusFor(action: OnsiteJobAction, stage: OnsiteStage, row: OnsiteMessageRow): boolean {
  // 停止可以接替停在半路的发布 / 更新（stoppable）
  if (action === "stop") return stage === "redeploy" ? row.status === "stopped" : ONSITE_LIVE_ANY.includes(row.status as OnsiteStatus);
  if (stage === "redeploy") return row.status === "live" || row.status === "scheduled";
  return row.status === (action === "publish" ? "publishing" : "updating");
}

/** 建成后把 Ptengine 记录 id 记进行（只在发布中、还没记过时）；别处已经记了别的 id → 记录对不上 */
async function setEngageId(row: OnsiteMessageRow, engageId: string): Promise<OnsiteMessageRow> {
  if (row.engageId === engageId) return row;
  await repo(OnsiteMessages).createQueryBuilder().update().set({ engageId, updatedAt: now() }).where(`id = :id AND "workspaceId" = :ws AND status = 'publishing' AND "engageId" IS NULL`, { id: row.id, ws: row.workspaceId }).execute();
  const cur = await reread(row);
  if (cur.engageId !== engageId) {
    const { onsiteMismatch } = await import("../integrations/ptengine/engage/onsite.ts");
    throw onsiteMismatch("asset_record");
  }
  return cur;
}

/** 发布 / 更新完成：转成投放中 / 已排期，记下这次生效的内容；有页面要重新部署时停在 redeploy */
async function finish(actor: Context, row: OnsiteMessageRow, p: Payload, spec: Spec, d: OnsiteEngageDetail): Promise<OnsiteMessageRow> {
  const S = await import("./service.ts");
  const to: OnsiteStatus = d.status === "SCHEDULED" ? "scheduled" : "live";
  const ending = p.action === "end" ? abEndOf(row.abEnd) : null;
  // 结束 A/B 留下两版创意的版本 B：版本 B 成为这条的创意（一笔可撤回的修订；更新投放中创意被锁，只有这一步能写；崩溃重做时已经写过就跳过），生效的修订号跟上
  if (ending?.keep === "b" && abOf(parsePublished(row.publishedSpec)?.rules)?.kind === "creative") {
    const rev = await promoteVariant(actor, row, p.ui);
    if (rev !== null) spec = { ...spec, rev };
  }
  const redeploy = [...new Set([...p.eventPages, ...spec.eventPages])];
  let publishedSpec = row.publishedSpec;
  let inputSha = row.publishedInputSha;
  if (p.action !== "revert") {
    const { putBlob } = await import("../blobs/store.ts");
    inputSha = (await putBlob(row.workspaceId, JSON.stringify(spec.input))).sha;
    const rules = parseRules(row.rules)!;
    // 确认的人：发布 / 更新 = 这次确认的人；跟着页面地址更新 = 沿用上一次确认的人
    const by = p.action === "follow" ? (parsePublished(row.publishedSpec)?.by ?? p.by) : p.by;
    const ps: PublishedSpec = { v: 1, name: spec.input.name, creativeRev: spec.rev, copy: spec.copy, rules, audience: parseAudience(row.audience) ?? { source: "all" }, personaRef: row.personaRef, pageRefs: jsonOfRow<string[]>(row.pageRefs, []), key: spec.key, eventPages: spec.eventPages, pageUrls: spec.pageUrls, startsLater: spec.startsLater, by, at: now(), versionIds: spec.versionIds };
    publishedSpec = JSON.stringify(ps);
  }
  const ps = parsePublished(publishedSpec);
  // A/B 这一轮从什么时候算（Task 32）：开始投放、或这次把 A/B 打开 / 换了方式 / 换了版本时从现在起算，判出胜者的时间清掉；关掉了都清空；别的更新沿用
  const before = parsePublished(row.publishedSpec);
  const abNow = abOf(ps?.rules);
  const abBefore = p.action === "publish" ? null : abOf(before?.rules);
  const newRound = !!abNow && (!abBefore || abBefore.kind !== abNow.kind || before?.versionIds.b !== ps?.versionIds.b || before?.versionIds.a !== ps?.versionIds.a || before?.versionIds.engageId !== ps?.versionIds.engageId);
  const abPatch = !abNow ? { abStartedAt: null, abWonAt: null } : newRound ? { abStartedAt: now(), abWonAt: null } : {};
  const patch: Parameters<typeof S.transitionOnsite>[4] = {
    stage: redeploy.length ? stageKey(p.action, "redeploy") : null,
    error: null,
    publishedSpec,
    publishedInputSha: inputSha,
    drift: null,
    ...(p.action === "publish" ? { publishedAt: now(), publishedRev: spec.rev } : p.action === "revert" ? {} : { publishedRev: spec.rev }),
    // 放弃更新：Kumi 的人群与规则回到上一次生效的那一份
    ...(p.action === "revert" && ps ? { rules: JSON.stringify(ps.rules), audience: JSON.stringify(ps.audience), personaRef: ps.personaRef, pageRefs: JSON.stringify(ps.pageRefs) } : {}),
    ...abPatch,
    // 结束 A/B 做完 / 放弃更新恢复：清掉正在结束的那一份
    ...(p.action === "end" || p.action === "revert" ? { abEnd: null } : {}),
  };
  const from = row.status as OnsiteStatus;
  if (!(await S.transitionOnsite(row.workspaceId, row.id, from, to, patch))) return reread(row);
  await audit(actor, p.action === "publish" ? "onsite_message.published" : p.action === "revert" ? "onsite_message.reverted" : p.action === "end" ? "onsite_message.ab_ended" : "onsite_message.updated", row.id, { engageId: row.engageId, status: to, rev: spec.rev, ...(ending ? { keep: ending.keep } : {}) }).catch(() => undefined);
  // 结束 A/B：确认那一刻冻结的结论写进 learnings（样本不够时卡上已经写明不记、这里是 null）
  if (ending?.learning) await (await import("./learning.ts")).appendLearningOnce(row, ending.learning).catch((e: unknown) => log.warn("[onsite] 结束 A/B 的结论没记上", { id: row.id, err: e instanceof Error ? e.message : String(e) }));
  const { scheduleOnsiteSync } = await import("./sync.ts");
  await scheduleOnsiteSync(row.workspaceId, row.id, p.by).catch((e) => log.warn("[onsite] 同步任务没排上", { id: row.id, err: e instanceof Error ? e.message : String(e) }));
  // 日成绩进本体与两条提醒（Task 31）：本体类型 / 规则、马上同步一次
  await (await import("./ontology.ts")).onOnsiteLive(actor, row.id, p.ui).catch((e) => log.warn("[onsite] 日成绩同步没排上", { id: row.id, err: e instanceof Error ? e.message : String(e) }));
  return reread(row);
}

/**
 * 两版创意留下版本 B：创意文档的原版换成版本 B 的源、去掉版本 B（一笔修订，撤销能回到两版都在的那一份）。
 * 更新投放中写创意被锁（writeCreative 拒 onsite_busy），这里直接按修订号条件写；版本 B 已经没了（重做）就跳过。
 */
async function promoteVariant(actor: Context, row: OnsiteMessageRow, ui: Locale): Promise<number | null> {
  const { loadCreative } = await import("./creative.ts");
  const c = await loadCreative(actor, row.id, "view");
  if (!c.doc.variant) return c.rev;
  const { encodeCreative } = await import("../../shared/onsite/creative.ts");
  const { putBlob } = await import("../blobs/store.ts");
  const next = { ...c.doc, source: c.doc.variant.source, variant: null };
  const blob = await putBlob(row.workspaceId, encodeCreative(next));
  const r = await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ creativeSha: blob.sha, creativeRev: () => `"creativeRev" + 1`, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND "creativeRev" = :rev AND status = 'updating'`, { id: row.id, ws: row.workspaceId, rev: c.rev })
    .execute();
  if (!r.affected) return null;
  const { recordRevision } = await import("../modules/revisions.ts");
  await recordRevision(actor, { assetId: row.id, rev: c.rev + 1, label: translate(ui, msg("结束 A/B 测试：留下版本 B 作为这条的创意")), source: "user", snapshot: encodeCreative(c.doc), origin: "onsite_ab_end" });
  return c.rev + 1;
}

/** 重新部署这些 Kumi 页（排 lp_code_redeploy：任务在库里，崩溃 / 换节点照样做完） */
async function redeployPages(actor: Context, pages: string[], ui: Locale): Promise<void> {
  const { queuePageRedeploy } = await import("../landing-pages/code.ts");
  for (const pageId of pages) await queuePageRedeploy({ ...actor, system: true }, pageId, ui);
}

async function runPublishLike(actor: Context, row: OnsiteMessageRow, p: Payload, stage: OnsiteStage, specCache: { v: Spec | null }): Promise<OnsiteMessageRow> {
  const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
  const spec = async () => (specCache.v ??= await specOf(actor, row, p.rev, p.at, p.action, p.action === "end" ? abEndOf(row.abEnd)?.keep : undefined));
  switch (stage) {
    case "compile":
      await spec();
      // 发布时复查同页同位置的悬浮条占位（这条已经在 publishing / updating 里：两条同时发布时彼此都看得到）
      if (p.action !== "revert") await (await import("./rules.ts")).assertNoBlockingConflict(row.workspaceId, row.id);
      return row;
    case "record": {
      const s = await spec();
      if (!row.engageId && p.action === "publish" && row.idemKey) {
        // 上次建记录超时 / 中断时 Ptengine 可能已经建好、行上还没记 id：按幂等键找回再写（write 自己也按同一个 id 先查）
        const st = await onsiteEngage.status(actor, targetOf(row), row.idemKey);
        if (st.state === "done") row = await setEngageId(row, st.engageId);
      }
      const r = await onsiteEngage.write(actor, targetOf(row), row.idemKey, s.input);
      return row.engageId ? row : setEngageId(row, r.engageId);
    }
    case "verify": {
      const s = await spec();
      let diff = diffKeys(s.key, keyOfDetail(await onsiteEngage.detail(actor, targetOf(row))));
      if (!diff.length) return row;
      // 对不上（重放的旧内容、Ptengine 吞了一部分）：整份重写一次再读
      await onsiteEngage.write(actor, targetOf(row), row.idemKey, s.input);
      diff = diffKeys(s.key, keyOfDetail(await onsiteEngage.detail(actor, targetOf(row))));
      if (diff.length) fail(409, T.readback, { n: diff.length }, { code: "onsite_readback_mismatch", details: { fields: diff } });
      return row;
    }
    case "publish": {
      const s = await spec();
      let d = await onsiteEngage.detail(actor, targetOf(row));
      const want = s.startsLater ? "SCHEDULED" : "RUNNING";
      const already = d.hasSync && (d.status === want || (want === "SCHEDULED" && d.status === "RUNNING"));
      if (!already) {
        await (s.startsLater ? onsiteEngage.schedule(actor, targetOf(row)) : onsiteEngage.publish(actor, targetOf(row)));
        d = await onsiteEngage.detail(actor, targetOf(row));
      }
      if (d.status !== "RUNNING" && d.status !== "SCHEDULED") fail(502, T.notStarted, { status: d.status }, { code: "onsite_publish_not_live", details: { status: d.status } });
      return finish(actor, row, p, s, d);
    }
    default:
      return row;
  }
}

async function runStopStage(actor: Context, row: OnsiteMessageRow, p: Payload, stage: OnsiteStage): Promise<OnsiteMessageRow> {
  if (stage !== "pause") return row;
  const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
  let gone = false;
  try {
    const d = await onsiteEngage.detail(actor, targetOf(row));
    if (d.status === "RUNNING" || d.status === "SCHEDULED") {
      const r = await onsiteEngage.pause(actor, targetOf(row));
      if (r.status === "RUNNING" || r.status === "SCHEDULED") fail(502, T.failedUnknown, undefined, { code: "onsite_pause_not_done", details: { status: r.status } });
    }
  } catch (e) {
    // 在 Ptengine 里已经删掉了：访客本来就看不到，按已停止记
    if (!(e instanceof ApiError && e.code === "onsite_engage_not_found")) throw e;
    gone = true;
  }
  const S = await import("./service.ts");
  const pages = [...new Set([...p.eventPages, ...stopPages(row)])];
  // 停在半路的结束 A/B 被停止接替：那一份不再做（规则里的 A/B 回到上一次生效的，abEnd 清掉）
  const endingAb = abEndOf(row.abEnd) ? { abEnd: null, ...(parsePublished(row.publishedSpec) ? { rules: JSON.stringify(parsePublished(row.publishedSpec)!.rules) } : {}) } : {};
  if (!(await S.transitionOnsite(row.workspaceId, row.id, row.status as OnsiteStatus, "stopped", { stage: pages.length ? stageKey("stop", "redeploy") : null, error: null, drift: null, ...endingAb, ...(gone ? { engageId: null, idemKey: nextIdem(row.id, row.idemKey) } : {}) }))) return reread(row);
  await audit(actor, "onsite_message.stopped", row.id, { engageId: row.engageId, gone }).catch(() => undefined);
  const { removeJob } = await import("../engine/scheduler.ts");
  await removeJob(row.workspaceId, ONSITE_SYNC_JOB, row.id);
  // 本体里的状态跟上、日成绩定稿到停止那天（Task 31）
  await (await import("./ontology.ts")).scheduleOnsiteDaily(row.workspaceId, row.id, { soon: true, ui: p.ui }).catch(() => undefined);
  return reread(row);
}

/** 恢复（放弃更新）时上一次生效的那一份已经结束了：排期的结束时间过了（回读前就能算出） */
async function revertEnded(row: OnsiteMessageRow): Promise<boolean> {
  const end = parsePublished(row.publishedSpec)?.rules.schedule.end;
  if (!end) return false;
  const prof = await repo(PtengineProfiles).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, timeZone: true } });
  const { localToInstant } = await import("../../shared/onsite/rules.ts");
  return localToInstant(end, prof?.timeZone || "Asia/Tokyo") <= Date.now();
}

/**
 * 恢复做不下去、但访客本来就看不到了（Ptengine 里的记录已经不在、或上一次那一份的排期已经结束）：按已停止收尾——
 * Kumi 的人群与规则回到上一次生效的那一份（与恢复成功一样），去掉页面触发脚本（停在 redeploy 接着做）。
 */
async function endRevert(actor: Context, row: OnsiteMessageRow, p: Payload, why: "gone" | "ended"): Promise<OnsiteMessageRow> {
  const S = await import("./service.ts");
  const ps = parsePublished(row.publishedSpec);
  const pages = [...new Set([...p.eventPages, ...stopPages(row)])];
  const back = ps ? { rules: JSON.stringify(ps.rules), audience: JSON.stringify(ps.audience), personaRef: ps.personaRef, pageRefs: JSON.stringify(ps.pageRefs) } : {};
  const gone = why === "gone" ? { engageId: null, idemKey: nextIdem(row.id, row.idemKey) } : {};
  if (!(await S.transitionOnsite(row.workspaceId, row.id, "updating", "stopped", { stage: pages.length ? stageKey("revert", "redeploy") : null, error: null, drift: null, abEnd: null, ...back, ...gone }))) return reread(row);
  await audit(actor, "onsite_message.stopped", row.id, { engageId: row.engageId, reason: why === "gone" ? "revert_record_gone" : "revert_schedule_ended" }).catch(() => undefined);
  const { removeJob } = await import("../engine/scheduler.ts");
  await removeJob(row.workspaceId, ONSITE_SYNC_JOB, row.id);
  return reread(row);
}

async function runJob(sys: Context, key: string, p: Payload, signal: AbortSignal): Promise<{ nextRunAt: number | null; payload?: unknown }> {
  const S = await import("./service.ts");
  let row = await repo(OnsiteMessages).findOneBy({ id: key, workspaceId: sys.workspaceId });
  if (!row || row.error) return { nextRunAt: null };
  let cur = parseStage(row.stage);
  if (!cur || cur.action !== p.action || !statusFor(cur.action, cur.stage, row)) return { nextRunAt: null };
  const actor = await actorOf(sys.workspaceId, p.by);
  let stage: OnsiteStage = cur.stage;
  const failAt = async (e: unknown) => {
    log.warn("[onsite] 停在一步", { workspaceId: sys.workspaceId, id: row!.id, action: p.action, stage, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
    const err = storedError(stageKey(p.action, stage), e);
    // 停在「开始投放」：Ptengine 可能其实已经开始了（回包丢了）——读一次详情记下，已在投放就只给「重试」，不给放弃
    if (p.action === "publish" && stage === "publish" && actor && row!.engageId) {
      const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
      const live = await onsiteEngage
        .detail(actor, targetOf(row!))
        .then((d) => d.status === "RUNNING" || d.status === "SCHEDULED")
        .catch(() => false);
      if (live) err.details = { ...(err.details ?? {}), engageLive: true };
    }
    await S.noteOnsiteStage(sys.workspaceId, row!.id, row!.status as OnsiteStatus, stageKey(p.action, stage), err as unknown as Record<string, unknown>);
    return { nextRunAt: null };
  };
  if (!actor) return failAt(new ApiError(409, T.actorGone, { code: "onsite_actor_gone" }));
  const order = stagesOf(p.action);
  const specCache: { v: Spec | null } = { v: null };
  for (let i = order.indexOf(stage); i < order.length; i++) {
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    stage = order[i]!;
    if (stage === "redeploy") break;
    // 先记再做：崩溃 / 超时后从这一步重做（每一步幂等）；被人放弃 / 别处改了状态就收手
    const k = stageKey(p.action, stage);
    if (row.stage !== k && !(await S.noteOnsiteStage(sys.workspaceId, row.id, row.status as OnsiteStatus, k, null))) return { nextRunAt: null };
    row = await reread(row);
    cur = parseStage(row.stage);
    if (row.error || cur?.stage !== stage || !statusFor(p.action, stage, row)) return { nextRunAt: null };
    try {
      if (p.action === "revert" && stage === "compile" && (await revertEnded(row))) {
        row = await endRevert(actor, row, p, "ended");
        break;
      }
      row = p.action === "stop" ? await runStopStage(actor, row, p, stage) : await runPublishLike(actor, row, p, stage, specCache);
    } catch (e) {
      if (signal.aborted) throw e;
      if (p.action === "revert" && e instanceof ApiError && e.code === "onsite_engage_not_found") {
        row = await endRevert(actor, row, p, "gone");
        break;
      }
      return failAt(e);
    }
  }
  // 最后一步：重新部署页面（加上 / 去掉触发脚本）。转换已经做完：这时的状态是投放中 / 已排期 / 已停止
  row = await reread(row);
  cur = parseStage(row.stage);
  if (cur?.stage === "redeploy" && cur.action === p.action && !row.error) {
    stage = "redeploy";
    const ps = parsePublished(row.publishedSpec);
    const pages = [...new Set([...p.eventPages, ...(p.action === "stop" ? [] : (ps?.eventPages ?? []))])];
    try {
      await redeployPages(actor, pages, p.ui);
    } catch (e) {
      if (signal.aborted) throw e;
      // 记下要部署的页：重试从这几页接着做（这时生效的内容已经换成新的，旧的页单靠它算不出来）
      const err = e instanceof ApiError ? e : new ApiError(502, T.deployFailed, { code: "error" });
      err.details = { ...(err.details ?? {}), pages };
      return failAt(err);
    }
    await S.noteOnsiteStage(sys.workspaceId, row.id, row.status as OnsiteStatus, null, null);
  }
  // 做的过程中页面换了地址 / 下线（那时这条在忙、没对齐）：按现在的地址再对齐一次
  if (p.action !== "stop") await reconcilePages(sys.workspaceId, row.id, { userId: p.by, ui: p.ui }).catch((e) => log.warn("[onsite] 收尾时没对齐页面地址", { id: row.id, err: e instanceof Error ? e.message : String(e) }));
  return { nextRunAt: null };
}

/** 登记后台任务 onsite_publish（server/index.ts 启动时调用；只有 worker 节点认领） */
export async function registerOnsitePublishJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(ONSITE_JOB, {
    timeoutMs: JOB_TIMEOUT_MS,
    async handler(sys, job, o) {
      const p = parsePayload(job.payload);
      if (!p) return { nextRunAt: null };
      return runJob(sys, job.key, p, o.signal);
    },
  });
  // 页面换地址后当场没对齐上的：再对齐一次（出错抛出，按定时任务的退避重试）
  registerJobKind(ONSITE_PAGE_FOLLOW_JOB, {
    timeoutMs: 60_000,
    async handler(sys, job) {
      const p = jsonOfRow<Partial<PageFollowPayload>>(job.payload, {});
      if (typeof p.by !== "string" || !p.by) return { nextRunAt: null };
      await pageAddressChanged(sys.workspaceId, job.key, { userId: p.by, ui: p.ui ?? "zh" });
      return { nextRunAt: null };
    },
  });
}

/** 这条的编排任务还在不在（测试 / 界面用） */
export async function onsiteJobOf(workspaceId: string, id: string) {
  return repo(ScheduledJobs).findOne({ where: { workspaceId, kind: ONSITE_JOB, key: id } });
}

