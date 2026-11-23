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
 */
import { createHash } from "node:crypto";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, OnsiteMessages, PtengineProfiles, ScheduledJobs, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, now, requireEdit, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { jsonOfRow, parseAudience, type OnsiteAudience, type OnsiteForm, type OnsiteStatus } from "../../shared/onsite/schema.ts";
import { kumiPagesOf, parseRules, type OnsiteRules } from "../../shared/onsite/rules.ts";
import { audienceText, deviceText, formLabel, frequencyText, noteText, pageLines, scheduleText, startText } from "../../shared/onsite/describe.ts";
import {
  ONSITE_CARD_NOTE,
  parseStage,
  stageKey,
  stagesOf,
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
import { ONSITE_JOB, ONSITE_SYNC_JOB } from "./jobs.ts";

const JOB_TIMEOUT_MS = 5 * 60_000;

/** 发布中 / 更新中：创意不能改（发布的就是确认卡上那一版） */
export const ONSITE_BUSY: readonly OnsiteStatus[] = ["publishing", "updating"];

type Payload = { v: 1; by: string; ui: Locale; action: OnsiteJobAction; rev: number; at: number; eventPages: string[]; seq: number };
type QueueInput = Omit<Payload, "v" | "seq" | "at"> & { at?: number };
const parsePayload = (raw: string | null | undefined): Payload | null => {
  try {
    const p = JSON.parse(String(raw ?? "")) as Payload;
    return p && p.v === 1 && typeof p.by === "string" && ["publish", "update", "follow", "revert", "stop"].includes(p.action) ? p : null;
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
  cannotDiscard: msg("现在不能放弃：Ptengine 里其实已经按这一份在投放了，点「重试」确认"),
  nothingStored: msg("找不到上一次生效的内容，没法恢复：请重试这次更新，或停止这条站内触达"),
  warnPlan: msg("这次没能确认档案的套餐：套餐不含站内触达或施策数用满时 Ptengine 会拒绝"),
  warnFormIframe: msg("弹窗里嵌的 Kumi 表单还在和 Ptengine 确认能不能显示：拿不准时在编辑器里改成按钮"),
  warnContrast: msg("弹窗里有 {n} 处文字和底色的对比度不够，访客可能看不清"),
  warnOverlap: msg("同一页另有一条投放中的弹窗「{name}」，可能同时出现：建议错开出现时机或合并"),
  warnLegacyPlan: msg("档案用的是旧套餐：施策数用满时 Ptengine 会拒绝"),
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
    ptengine: msg("onsite-field::投放结构"),
  } as Record<OnsiteChange["field"], string>,
  sep: msg("onsite-list::、"),
};

/** 前提检查不满足的原因（与前提检查的原因码一一对应；卡上一句话） */
const PREREQ: Record<string, string> = {
  onsite_audience_invalid: msg("这条的人群读不出来：重新选人群"),
  onsite_rules_invalid: msg("这条的投放规则不完整或互相矛盾：在「投放」里改好"),
  onsite_no_profile: msg("这条所属的 Ptengine 档案不在了、在回收站或没有共享给你"),
  onsite_profile_reconnect: msg("档案「{profile}」需要重新连接，暂时不能发布"),
  onsite_plan_unchecked: msg("这次没能读到档案「{profile}」的套餐，稍后重新检查"),
  onsite_plan_excludes_onsite: msg("档案「{profile}」的 Ptengine 套餐不含站内触达：到 Ptengine 升级套餐"),
  onsite_plan_campaign_limit: msg("档案「{profile}」的施策数已经用满：在 Ptengine 升级套餐或停掉不用的施策"),
  onsite_plan_excludes_audience: msg("档案「{profile}」的 Ptengine 套餐不含按人群投放：改成全部访客，或到 Ptengine 升级"),
  onsite_persona_unlinked: msg("从画像出发还没选人群：选一个推荐的人群，或改成条件人群"),
  onsite_persona_missing: msg("画像已经不在企划里了（改名、删除或企划进了回收站）：重新选人群"),
  onsite_segment_missing: msg("选的人群已经不在了：重新选一个"),
  onsite_segment_not_audience: msg("选的不是人群：重新选一个"),
  onsite_segment_other_profile: msg("选的人群属于别的档案：选这条所属档案的人群"),
  onsite_plan_excludes_js_trigger: msg("档案「{profile}」的 Ptengine 套餐不含 JS 触发：「页面里发生某件事」用不了，换一个出现时机"),
  onsite_plan_excludes_ab: msg("档案「{profile}」的 Ptengine 套餐不含 A/B 测试：先关掉 A/B 测试"),
  onsite_page_missing: msg("投放的 Kumi 页不在了，或你看不到"),
  onsite_page_not_on_domain: msg("投放的 Kumi 页还没发布到绑了档案的域名上：先把页面发布到你的域名"),
  onsite_page_no_profile: msg("投放的 Kumi 页所在域名还没归到 Ptengine 档案"),
  onsite_page_other_profile: msg("投放的 Kumi 页所在域名属于别的档案"),
  onsite_awaiting_registration: msg("档案「{profile}」还没开始采集这个页面所在的域名：等 Ptengine 登记好"),
  onsite_site_unchecked: msg("客户站还没检测追踪代码：先检测一次"),
  onsite_site_no_tracking: msg("客户站页面里没找到档案「{profile}」的追踪代码：装好后再检测"),
  onsite_sticky_slot_taken: msg("同一页的同一位置已经有一条悬浮条在投放：换个位置，或先停掉那一条"),
};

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

/** 比对用的关键字段（写进去的与回读的按同一种写法规范化） */
export type OnsiteKey = { engageType: string; name: string; conditions: string; usergroups: string; start: string; stop: string; schedule: string; terminals: string; creative: string; goals: string; structure: string };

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
  startsLater: boolean;
  at: number;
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

/** 写进去的内容 → 比对用的关键字段 */
export function keyOfInput(i: OnsiteRecordInput): OnsiteKey {
  const trig = (i.trigger ?? {}) as Record<string, unknown>;
  const terms = termsOf(i.terminals.map((t) => ({ type: t.type, status: t.status, popup: [t.layout] })));
  return {
    engageType: i.engageType,
    name: i.name,
    conditions: normConditions(i.conditions),
    usergroups: normGroups(i.usergroups),
    start: normItems(trig.start),
    stop: `${normItems(trig.stop)}|${normFreq(trig.frequency)}`,
    schedule: daterOf(i.schedule),
    terminals: terms.map((t) => `${t.type}:${t.status}`).join(","),
    creative: terms.map((t) => `${t.type}:${sha(canon(t.popup))}`).join(","),
    goals: i.goals.map((g) => g.id).sort().join(","),
    structure: "1/0",
  };
}
/** 回读的详情 → 比对用的关键字段（悬浮条也落在 popup 列表；stickybar 里有东西 = 在 Ptengine 里改过） */
export function keyOfDetail(d: OnsiteEngageDetail): OnsiteKey {
  const trig = (d.trigger ?? {}) as Record<string, unknown>;
  const terms = termsOf(d.terminals.map((t) => ({ type: t.type, status: t.status, popup: t.popup })));
  const stray = d.terminals.some((t) => Array.isArray(t.stickybar) && t.stickybar.length > 0);
  return {
    engageType: d.engageType,
    name: d.name,
    conditions: normConditions(d.conditions),
    usergroups: normGroups(d.usergroups),
    start: normItems(trig.start),
    stop: `${normItems(trig.stop)}|${normFreq(trig.frequency)}`,
    schedule: daterOf(d.schedule),
    terminals: terms.map((t) => `${t.type}:${t.status}`).join(","),
    creative: terms.map((t) => `${t.type}:${sha(canon(t.popup))}`).join(","),
    goals: [...d.goals].sort().join(","),
    structure: `${d.versions}/${d.controls}${stray ? "+stickybar" : ""}`,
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
  if (a.structure !== b.structure) out.add("ptengine");
  return [...out];
}

// ── 这一次要写的内容 ─────────────────────────────────────────────

type Spec = { input: OnsiteRecordInput; key: OnsiteKey; copy: string | null; eventPages: string[]; startsLater: boolean; rev: number; warnings: { rule: string; params?: Record<string, unknown> }[] };

const targetOf = (r: OnsiteMessageRow): OnsiteEngageTarget => ({ id: r.id, engageId: r.engageId, sid: r.sid, profileAssetId: r.profileAssetId, engageVersion: r.engageVersion });

/** 创意里的一句文案（标题；没有时第一段文字） */
async function copyOf(source: string): Promise<string | null> {
  const { core } = await import("../landing-pages/core.ts");
  const d = core.parse(source);
  const el = d.body?.querySelector("h1, h2, h3, [data-pt-type='heading']") ?? d.body?.querySelector("p, [data-pt-type='text']");
  const t = (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 80) : null;
}

/** Kumi 表单提交 / 档案已有的目标 → Ptengine 目标 id（4.0 只能绑 goal 表里的；复用 A/B 的目标映射 server/abtests/goals.ts） */
async function goalsOf(actor: Context, row: OnsiteMessageRow, rules: OnsiteRules, profileName: string): Promise<{ id: string; mode: "impression" }[]> {
  if (!rules.goal) return [];
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const G = await import("../abtests/goals.ts");
  const goals = G.bindable(await G.catalogGoals(actor, await loadProfile(actor, row.profileAssetId, "view"), "v4"), "v4");
  if (rules.goal.kind === "ptengine_goal") {
    const id = rules.goal.goalId;
    if (!goals.some((g) => g.id === id)) fail(409, T.goalGone, { profile: profileName }, { code: "onsite_goal_gone" });
    return [{ id, mode: "impression" }];
  }
  const g = G.goalForEvent(goals, "kumi_form_submit");
  if (!g) fail(409, T.goalUnmapped, { profile: profileName }, { code: "onsite_goal_unmapped", details: { goals: goals.slice(0, 50).map((x) => ({ id: x.id, name: x.name })) } });
  return [{ id: g!.id, mode: "impression" }];
}

/**
 * 这一次要写进 Ptengine 的内容（只读：编译信封、翻译规则、解析目标）。at = 这一次的时刻（排期「立即开始」按它写，同一次的各步算出的一样）。
 * revert：取上一次生效的完整内容（对象存储）。
 */
async function specOf(actor: Context, row: OnsiteMessageRow, rev: number, at: number, action: OnsiteJobAction): Promise<Spec> {
  if (action === "revert") {
    const ps = parsePublished(row.publishedSpec);
    if (!ps || !row.publishedInputSha) fail(409, T.nothingStored, undefined, { code: "onsite_revert_unavailable" });
    const { getBlobText } = await import("../blobs/store.ts");
    const input = JSON.parse(await getBlobText(row.workspaceId, row.publishedInputSha!)) as OnsiteRecordInput;
    return { input, key: ps!.key, copy: ps!.copy, eventPages: ps!.eventPages, startsLater: ps!.startsLater, rev: ps!.creativeRev, warnings: [] };
  }
  const { loadCreative } = await import("./creative.ts");
  const c = await loadCreative(actor, row.id, "view");
  if (c.rev !== rev) fail(409, T.creativeChanged, undefined, { code: "onsite_plan_changed" });
  if (c.blank) fail(409, T.empty, undefined, { code: "onsite_creative_empty" });
  const rules = parseRules(row.rules);
  if (!rules) fail(409, PREREQ.onsite_rules_invalid!, undefined, { code: "onsite_rules_invalid" });
  const { onsiteEngageTargeting } = await import("./rules.ts");
  const tr = await onsiteEngageTargeting(row.workspaceId, row, at);
  if (!tr.ok) fail(409, problemSource(tr.problem.code), tr.problem.params, { code: tr.problem.code });
  const t = (tr as Extract<typeof tr, { ok: true }>).value;
  const { buildEnvelope } = await import("./envelope.ts");
  const env = await buildEnvelope(actor, row.id, c.doc, { rev: c.rev, name: c.name, form: row.form as OnsiteForm, v5: false, trigger: { start: t.trigger.start, stop: t.trigger.stop } });
  const blocks = env.check.items.filter((i) => i.severity === "block");
  if (blocks.length || !env.layouts) fail(409, T.creativeBlocked, { n: Math.max(1, blocks.length) }, { code: "onsite_creative_blocked", details: { items: blocks } });
  const profileName = (await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: row.workspaceId }, select: { id: true, name: true } }))?.name ?? row.sid;
  const goals = await goalsOf(actor, row, rules!, profileName);
  const input: OnsiteRecordInput = {
    name: c.name,
    engageType: row.form === "sticky_bar" ? "STICKY_BAR" : "POPUP",
    conditions: t.conditions,
    usergroups: t.usergroups,
    trigger: t.trigger,
    schedule: t.schedule,
    terminals: t.terminals.map((x) => ({ type: x.type, status: x.status, layout: x.type === 2 ? env.layouts!.pc : env.layouts!.mobile })),
    goals,
  };
  return {
    input,
    key: keyOfInput(input),
    copy: await copyOf(c.doc.source),
    eventPages: t.jsTrigger ? kumiPagesOf(rules!) : [],
    startsLater: t.startsLater,
    rev: c.rev,
    warnings: env.check.items.filter((i) => i.severity === "warn").map((i) => ({ rule: i.rule, params: i.params })),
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
  const quota = prepared.length === 1 ? prepared[0]!.quota : null;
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
  return { plan: { ...plan, fingerprint: fingerprintOf(["publish", prepared.map((p) => [p.row.id, p.row.status, p.row.creativeRev, p.row.rules, p.row.audience, p.name, p.row.engageId, p.row.profileAssetId, p.engageVersion]), resumeFrom]) }, prepared };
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
  return { ...plan, patch, row, name, fingerprint: fingerprintOf(["update", row.id, row.status, row.creativeRev, row.rules, row.audience, name, row.engageId, row.publishedSpec, row.drift, patch, resync]) };
}

/** 停止的确认卡（投放中 / 已排期）：停掉 Ptengine 里的投放；有页面事件触发时会重新发布这些页去掉触发代码 */
export async function stopPlan(ctx: Context, id: string, ui: Locale): Promise<OnsitePlan> {
  return (await stopPlanOf(ctx, id, ui)).plan;
}

async function stopPlanOf(ctx: Context, id: string, ui: Locale): Promise<{ plan: OnsitePlan; row: OnsiteMessageRow }> {
  const { row, name } = await loadEditable(ctx, id);
  if (ONSITE_BUSY.includes(row.status as OnsiteStatus) || (row.stage && parseStage(row.stage))) fail(409, row.error ? T.jobPending : T.busy, undefined, { code: row.error ? "onsite_job_pending" : "onsite_busy" });
  if (row.status !== "live" && row.status !== "scheduled") fail(409, T.notLive, undefined, { code: "onsite_not_live", details: { status: row.status } });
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
  item.pageEvent = !!ps?.eventPages.length;
  const plan: Omit<OnsitePlan, "fingerprint"> = { action: "stop", items: [item], profiles: [profile], quota: null, engageVersion: (row.engageVersion as "v4" | "v5" | null) ?? null, changes: [], resync: false, warnings: [], blocking, resumeFrom: null };
  return { plan: { ...plan, fingerprint: fingerprintOf(["stop", row.id, row.status, row.engageId, row.publishedSpec]) }, row };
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
      ...(row.engageId ? {} : { idemKey: `${row.id}.${row.creativeRev}` }),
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

/** 确认停止：投放中 / 已排期、没有别的步骤在做 → 记下「停止」这一步并排任务（条件写：状态、记录 id 还是卡上那一份） */
export async function startStop(ctx: Context, id: string, fingerprint: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { plan, row } = await stopPlanOf(ctx, id, ui);
  blockedFail(plan);
  if (fingerprint !== plan.fingerprint) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan } });
  const r = await repo(OnsiteMessages)
    .createQueryBuilder()
    .update()
    .set({ stage: stageKey("stop", "pause"), error: null, updatedAt: now() })
    .where(`id = :id AND "workspaceId" = :ws AND status = :s AND stage IS NULL AND "engageId" = :e AND COALESCE("publishedSpec", '') = :ps`, { id: row.id, ws: ctx.workspaceId, s: row.status, e: row.engageId, ps: row.publishedSpec ?? "" })
    .execute();
  if (!r.affected) fail(409, T.planChanged, undefined, { code: "onsite_plan_changed", details: { plan: await stopPlan(ctx, id, ui).catch(() => null) } });
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "stop", rev: row.creativeRev, eventPages: parsePublished(row.publishedSpec)?.eventPages ?? [] });
  await audit(ctx, "onsite_message.stop", row.id, { fingerprint }).catch(() => undefined);
}

/** 「重试」：发布 / 更新 / 停止停在某一步失败了，从那一步接着做（已经人确认过） */
export async function retryJob(ctx: Context, id: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { row } = await loadEditable(ctx, id);
  const s = parseStage(row.stage);
  if (!s || !row.error) fail(409, T.notFailed, undefined, { code: "onsite_not_failed" });
  const S = await import("./service.ts");
  if (!(await S.noteOnsiteStage(ctx.workspaceId, row.id, row.status as OnsiteStatus, row.stage, null))) fail(409, T.busy, undefined, { code: "onsite_busy" });
  const job = await repo(ScheduledJobs).findOne({ where: { workspaceId: ctx.workspaceId, kind: ONSITE_JOB, key: row.id } });
  const old = parsePayload(job?.payload);
  await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: s!.action, rev: old?.rev ?? row.creativeRev, at: old?.at, eventPages: old?.eventPages ?? parsePublished(row.publishedSpec)?.eventPages ?? [] });
  await audit(ctx, "onsite_message.job_retry", row.id, { action: s!.action, stage: s!.stage }).catch(() => undefined);
}

/**
 * 「放弃」：只在停在某一步失败时（还在跑的不能半路放弃）。
 *   发布：回到草稿（第一次发布）/ 已停止（重新开始的）——Ptengine 里的记录是草稿或已停止，访客看不到；Ptengine 其实已经在投放了的不能放弃（只给重试）。
 *   更新投放 / 跟着页面地址更新：排「恢复」（revert）——Ptengine 原样恢复成上一次生效的内容，Kumi 的人群与规则回到那一份。
 *   停止、恢复本身：不能放弃（只给重试）。
 */
export async function discardJob(ctx: Context, id: string, ui: Locale): Promise<void> {
  if (ctx.apiKeyId) fail(403, T.apiKey, undefined, { code: "onsite_login_required" });
  const { row } = await loadEditable(ctx, id);
  const p = progressOf(row, ui);
  if (!p?.failed || !p.canDiscard) fail(409, T.cannotDiscard, undefined, { code: "onsite_cannot_discard", details: { status: row.status, stage: row.stage } });
  const S = await import("./service.ts");
  if (p!.action === "publish") {
    const back: OnsiteStatus = parsePublished(row.publishedSpec) ? "stopped" : "draft";
    if (!(await S.transitionOnsite(ctx.workspaceId, row.id, "publishing", back, { stage: null, error: null, ...(back === "stopped" ? { stoppedAt: row.stoppedAt ?? now() } : {}) }))) fail(409, T.busy, undefined, { code: "onsite_busy" });
    const { removeJob } = await import("../engine/scheduler.ts");
    await removeJob(ctx.workspaceId, ONSITE_JOB, row.id);
  } else {
    if (!(await S.noteOnsiteStage(ctx.workspaceId, row.id, "updating", stageKey("revert", "compile"), null))) fail(409, T.busy, undefined, { code: "onsite_busy" });
    const ps = parsePublished(row.publishedSpec);
    await queue(ctx.workspaceId, row.id, { by: ctx.userId, ui, action: "revert", rev: ps?.creativeRev ?? row.creativeRev, eventPages: parsePublished(row.publishedSpec)?.eventPages ?? [] });
  }
  await audit(ctx, "onsite_message.job_discard", row.id, { action: p!.action, stage: p!.stage }).catch(() => undefined);
}

/**
 * 页面换了地址（发布到别的域名 / 路径、下线）：投放到这一页的几条排 follow——按页面现在的地址重写 Ptengine 的页面规则（不出卡：内容是人确认过的那一份，
 * 跟着人改页面地址走）。正在做别的步骤的跳过（那一步完成时用的就是新地址）；页面下线了翻译会失败，停在那一步说明（人决定停止或换页面）。
 */
export async function followPageAddress(ctx: Context, pageId: string, ui: Locale): Promise<void> {
  const { liveOnsiteForPage } = await import("./rules.ts");
  const ids = await liveOnsiteForPage(ctx.workspaceId, pageId);
  for (const id of ids) {
    const row = await repo(OnsiteMessages).findOneBy({ id, workspaceId: ctx.workspaceId });
    if (!row || (row.status !== "live" && row.status !== "scheduled") || row.stage) continue;
    const S = await import("./service.ts");
    if (!(await S.transitionOnsite(ctx.workspaceId, row.id, row.status as OnsiteStatus, "updating", { stage: stageKey("follow", "compile"), error: null }))) continue;
    await queue(ctx.workspaceId, row.id, { by: ctx.userId || row.createdBy, ui, action: "follow", rev: row.creativeRev, eventPages: parsePublished(row.publishedSpec)?.eventPages ?? [] });
    await audit(ctx, "onsite_message.follow", row.id, { pageId }).catch(() => undefined);
  }
}

// ── 进度 ─────────────────────────────────────────────

/** 停在「开始投放」这一步时 Ptengine 里是不是其实已经在投放（失败时读过一次详情，记在错误的 details 上） */
const liveOf = (raw: string | null): boolean => jsonOfRow<{ details?: { engageLive?: unknown } } | null>(raw, null)?.details?.engageLive === true;

/** 进度视图（行上的 stage / error；没在做时 null） */
export function progressOf(row: Pick<OnsiteMessageRow, "status" | "stage" | "error">, ui: Locale): OnsiteProgress | null {
  const s = parseStage(row.stage);
  if (!s) return null;
  const order = stagesOf(s.action);
  const e = jsonOfRow<StoredError | null>(row.error, null);
  const failed = e && typeof e.code === "string" ? { stage: s.stage, code: e.code, message: e.message ? translate(ui, e.message, e.params) : e.code, liveInPtengine: liveOf(row.error) } : null;
  const canDiscard = !!failed && !failed.liveInPtengine && s.stage !== "redeploy" && (s.action === "publish" || s.action === "update" || s.action === "follow");
  return { action: s.action, stage: s.stage, stages: [...order], done: order.slice(0, order.indexOf(s.stage)), failed, running: !failed, canDiscard };
}

// ── 后台任务 ─────────────────────────────────────────────

async function actorOf(workspaceId: string, userId: string): Promise<Context | null> {
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { userId: true, role: true } });
  return m ? { workspaceId, userId, role: m.role as Context["role"] } : null;
}
const reread = async (r: OnsiteMessageRow): Promise<OnsiteMessageRow> => (await repo(OnsiteMessages).findOneBy({ id: r.id, workspaceId: r.workspaceId })) ?? r;

/** 每个动作在各步时这条应该是什么状态（不是就收手：被人放弃 / 别处改了） */
function statusFor(action: OnsiteJobAction, stage: OnsiteStage, row: OnsiteMessageRow): boolean {
  if (action === "stop") return stage === "redeploy" ? row.status === "stopped" : row.status === "live" || row.status === "scheduled";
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
  const redeploy = [...new Set([...p.eventPages, ...spec.eventPages])];
  let publishedSpec = row.publishedSpec;
  let inputSha = row.publishedInputSha;
  if (p.action !== "revert") {
    const { putBlob } = await import("../blobs/store.ts");
    inputSha = (await putBlob(row.workspaceId, JSON.stringify(spec.input))).sha;
    const rules = parseRules(row.rules)!;
    const ps: PublishedSpec = { v: 1, name: spec.input.name, creativeRev: spec.rev, copy: spec.copy, rules, audience: parseAudience(row.audience) ?? { source: "all" }, personaRef: row.personaRef, pageRefs: jsonOfRow<string[]>(row.pageRefs, []), key: spec.key, eventPages: spec.eventPages, startsLater: spec.startsLater, at: now() };
    publishedSpec = JSON.stringify(ps);
  }
  const ps = parsePublished(publishedSpec);
  const patch: Parameters<typeof S.transitionOnsite>[4] = {
    stage: redeploy.length ? stageKey(p.action, "redeploy") : null,
    error: null,
    publishedSpec,
    publishedInputSha: inputSha,
    drift: null,
    ...(p.action === "publish" ? { publishedAt: now(), publishedRev: spec.rev } : p.action === "revert" ? {} : { publishedRev: spec.rev }),
    // 放弃更新：Kumi 的人群与规则回到上一次生效的那一份
    ...(p.action === "revert" && ps ? { rules: JSON.stringify(ps.rules), audience: JSON.stringify(ps.audience), personaRef: ps.personaRef, pageRefs: JSON.stringify(ps.pageRefs) } : {}),
  };
  const from = row.status as OnsiteStatus;
  if (!(await S.transitionOnsite(row.workspaceId, row.id, from, to, patch))) return reread(row);
  await audit(actor, p.action === "publish" ? "onsite_message.published" : p.action === "revert" ? "onsite_message.reverted" : "onsite_message.updated", row.id, { engageId: row.engageId, status: to, rev: spec.rev }).catch(() => undefined);
  const { scheduleOnsiteSync } = await import("./sync.ts");
  await scheduleOnsiteSync(row.workspaceId, row.id, p.by).catch((e) => log.warn("[onsite] 同步任务没排上", { id: row.id, err: e instanceof Error ? e.message : String(e) }));
  return reread(row);
}

/** 重新部署这些 Kumi 页（排 lp_code_redeploy：任务在库里，崩溃 / 换节点照样做完） */
async function redeployPages(actor: Context, pages: string[], ui: Locale): Promise<void> {
  const { queuePageRedeploy } = await import("../landing-pages/code.ts");
  for (const pageId of pages) await queuePageRedeploy({ ...actor, system: true }, pageId, ui);
}

async function runPublishLike(actor: Context, row: OnsiteMessageRow, p: Payload, stage: OnsiteStage, specCache: { v: Spec | null }): Promise<OnsiteMessageRow> {
  const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
  const spec = async () => (specCache.v ??= await specOf(actor, row, p.rev, p.at, p.action));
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
  const ps = parsePublished(row.publishedSpec);
  const pages = [...new Set([...p.eventPages, ...(ps?.eventPages ?? [])])];
  if (!(await S.transitionOnsite(row.workspaceId, row.id, row.status as OnsiteStatus, "stopped", { stage: pages.length ? stageKey("stop", "redeploy") : null, error: null, drift: null, ...(gone ? { engageId: null } : {}) }))) return reread(row);
  await audit(actor, "onsite_message.stopped", row.id, { engageId: row.engageId, gone }).catch(() => undefined);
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
      row = p.action === "stop" ? await runStopStage(actor, row, p, stage) : await runPublishLike(actor, row, p, stage, specCache);
    } catch (e) {
      if (signal.aborted) throw e;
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
      return failAt(e);
    }
    await S.noteOnsiteStage(sys.workspaceId, row.id, row.status as OnsiteStatus, null, null);
  }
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
}

/** 这条的编排任务还在不在（测试 / 界面用） */
export async function onsiteJobOf(workspaceId: string, id: string) {
  return repo(ScheduledJobs).findOne({ where: { workspaceId, kind: ONSITE_JOB, key: id } });
}

