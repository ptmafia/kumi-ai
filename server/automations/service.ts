// 按时间的自动化（设计 docs/superpowers/specs/2026-10-15-automations-design.md）：每天 / 每周几 / 每月几号 + 时刻（工作空间时区），
// 到点以创建者身份（按创建者当前的权限，不放大）让 Kumi 做一件事——运行一次，结果发给指定的人（站内通知；配了邮件服务也发邮件），可选存到资产库。
//
// - 定义：资产（类型 automation：名字、所有者、可见范围、分享复用资产模型）+ automations 表（计划、要求、收件人…）。
// - 调度：通用定时任务（server/engine/scheduler.ts）每个自动化一个任务（kind automation，key = 自动化 id），payload.slot 记应到时间。
//   一次到点只跑一次：automation_runs 的 (automationId, slotAt) 唯一——两个实例同时认领、重启后重试、处理函数重跑都撞同一行；
//   这一行在开会话前插入、会话 id 与运行 id 依次写回，重试时已有运行就接上，不再起第二个。
// - 错过的（服务停了、排队太久）：只补最近一次，且离应到时间不超过 6 小时（AUTOMATION_CATCHUP_MS）；更早的记一条「错过了」（slotDecision）。
// - 运行：automation 会话（确认方式固定「始终询问」，Solo 与免确认名单都不放行，轮数 ≤ 20、超时 ≤ 10 分钟——与自动规则请 Kumi 分析同一套，
//   server/engine/approval-mode.ts runIsAutomation、wiring.ts automationCapped）。写操作停在确认卡上，等了 1 分钟由已有的
//   approval_pending 提醒通知创建者去处理；没人处理按超时拒绝。计费按运行的用户（创建者）计量。
// - 结束（运行结束钩子；兜底在每次到点与读详情时对账）：完成 → 取回答写摘要、可选存成资产库里的消息、通知收件人；失败 → 写人话原因，
//   连续 3 次暂停（第 3 次只发一条合并的「已暂停」通知，不再说「下次到点会再试」）。
// - 通知谁（audience）：资产当前所有者与运行身份（创建者）里还在工作空间的；成员移出交接后资产归谁就通知谁。
//   两人都不能运行它（创建者降为查看者、资产还在他名下）时再加上工作空间所有者：所有者在自动化列表的「需要处理」里
//   只看到名字、创建人、暂停原因与时间（看不到每次做什么），可以「接管」（takeoverAutomation：资产所有者与运行身份换成自己、
//   写审计、通知原创建者）或删除（稳定性审查 I10 / I11）。
// - 权限：每次到点重新 authorize 创建者——离开工作空间 / 变成查看者就不跑，暂停并通知。
// - 额度：每个工作空间每天最多 AUTOMATION_RUNS_PER_DAY 次（缺省 50，手动「立刻运行一次」也算），「一天」按自动化时区的本地日
//   （稳定性审查 M11）；最多 AUTOMATIONS_PER_WORKSPACE 个（缺省 100）。
import { randomUUID } from "node:crypto";
import { In, IsNull, MoreThan } from "typeorm";
import { repo, tx } from "../db/data-source.ts";
import { AssetGrants, Assets, AutomationRuns, Automations, Memberships, Runs, Sessions, Users, type AutomationRow, type AutomationRunRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, type Context } from "../store";
import { log } from "../log";
import { msg, normalizeLocale, translate, type Locale } from "../../shared/i18n/index.ts";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import {
  AUTOMATION_ENV,
  AUTOMATION_ENV_DEFAULTS,
  AUTOMATION_FAILURES_TO_PAUSE,
  AUTOMATION_INSTRUCTION_MAX,
  nextSlot,
  normalizeSchedule,
  slotDecision,
  technicalReason,
  validTimezone,
  ymdInZone,
  type AutomationDef,
  type AutomationPausedReason,
  type AutomationRunStatus,
  type AutomationRunView,
  type AutomationSchedule,
  type AutomationStatus,
} from "../../shared/automations.ts";
import { consumeDailyQuota, ensureJob, registerJobKind, releaseDailyQuota, removeJob, schedulerNow } from "../engine/scheduler.ts";
import { notify } from "../assets/notifications";
import { createAsset, getAsset, onPurge, purgeAsset, shareAsset, type LoadedAsset } from "../assets/repo";
import { atLeast, permissionOf } from "../assets/acl";
import { plainExcerpt } from "../assets/codecs";
import { onRunFinished } from "../engine/run-hooks.ts";
import { registerMemberRemoved } from "../ontology/owners.ts";
import { workspaceTz } from "../ontology/rule-mail.ts";
import { mailConfigured, sendNoticeMail } from "../mail.ts";

export const AUTOMATION_JOB = "automation";
const JOB_TIMEOUT_MS = 2 * 60_000;
const SUMMARY_MAX = 280;

const envInt = (name: string, dflt: number) => {
  const raw = String(process.env[name] ?? "").trim();
  const n = Number(raw);
  return raw !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
};
/** 每个工作空间每天最多运行几次、最多几个按时间的自动化 */
export const automationLimits = () => ({
  runsPerDay: envInt(AUTOMATION_ENV.runsPerDay, AUTOMATION_ENV_DEFAULTS.runsPerDay),
  maxPerWorkspace: envInt(AUTOMATION_ENV.maxPerWorkspace, AUTOMATION_ENV_DEFAULTS.maxPerWorkspace),
});

const newId = (p: string) => `${p}_${randomUUID().replaceAll("-", "")}`;
const sysCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const j = <T>(s: string | null | undefined, d: T): T => {
  if (!s) return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

// ---------------------------------------------------------------- 文案（服务端写的句子；界面按语言翻译 BuildNote）

export const NOTE = {
  memberLeft: msg("创建者已经离开工作空间，自动化暂停了"),
  viewer: msg("创建者现在只能查看，不能让 Kumi 运行，自动化暂停了"),
  quota: msg("今天的自动化运行次数用完了（每个工作空间每天 {n} 次），这次没有运行"),
  credits: msg("积分不足，这次没有运行；补充积分后下次到点照常运行"),
  missed: msg("服务当时不在线，错过了这一次；超过 6 小时的不补跑"),
  missedSome: msg("服务当时不在线，之前错过的 {n} 次没有补跑，只补了最近这一次"),
  failedPause: msg("连续 {n} 次没跑完，自动化暂停了；处理好原因后点「恢复」"),
  expired: msg("已过有效期，不再运行"),
  timeout: msg("运行超过时间上限，没跑完：可以把要求拆小一些"),
  cancelled: msg("这次运行被取消了"),
  interrupted: msg("服务重启打断了这次运行"),
  auth: msg("数据来源的授权过期了，重新连接后可恢复"),
  generic: msg("这次没跑完，下次到点会再试"),
  noAnswer: msg("运行完成了，但没有写出结论"),
  startFailed: msg("没能开始运行：{reason}"),
};

/** 没跑成的原因码（立刻运行的返回值里带上，界面按码处理、按语言写句子） */
export type AutomationSkipReason = "quota" | "credits" | "member_left" | "viewer" | "start_failed" | "failed";
export function noteCode(n: BuildNote | null | undefined): AutomationSkipReason | null {
  if (!n) return null;
  if (n.message === NOTE.quota) return "quota";
  if (n.message === NOTE.credits) return "credits";
  if (n.message === NOTE.memberLeft) return "member_left";
  if (n.message === NOTE.viewer) return "viewer";
  if (n.message === NOTE.startFailed) return "start_failed";
  return "failed";
}
const T = {
  sessionName: msg("{title} · {date}"),
  reportName: msg("{title} {date}"),
  prompt: msg(
    "这是一次定时自动化的运行（{when}）。请按下面的要求完成，结果写成给收件人看的简报：先写结论，再写依据的数字。\n\n要求：{instruction}\n\n这是无人值守的定时运行：不要问问题，信息不全时按最合理的理解做并在结果里写明；需要改平台里的设置时照常调用动作，会停下等创建者确认，不要反复尝试。",
  ),
  mailSubject: msg("Kumi · 自动化「{title}」的结果"),
  mailBody: msg("自动化「{title}」这次运行完成了：\n\n{summary}\n\n在 Kumi 里查看：{link}"),
};

// ---------------------------------------------------------------- 行 ↔ 记录

export type AutomationRecord = Omit<AutomationRow, "schedule" | "recipients" | "pausedReason" | "status" | "saveToLibrary" | "writes"> & {
  schedule: AutomationSchedule;
  recipients: string[];
  pausedReason: AutomationPausedReason | null;
  status: AutomationStatus;
  saveToLibrary: boolean;
  writes: boolean;
};
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export function recordOf(r: AutomationRow): AutomationRecord {
  return {
    ...r,
    schedule: j(r.schedule, { freq: "daily", time: "09:00" } as AutomationSchedule),
    recipients: j(r.recipients, [] as string[]),
    pausedReason: j(r.pausedReason, null),
    status: r.status as AutomationStatus,
    saveToLibrary: Number(r.saveToLibrary) === 1,
    writes: Number(r.writes) === 1,
    failures: Number(r.failures),
    startsAt: num(r.startsAt),
    endsAt: num(r.endsAt),
    nextRunAt: num(r.nextRunAt),
    lastRunAt: num(r.lastRunAt),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
  };
}

async function userLocale(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return normalizeLocale(String(u?.locale ?? "")) ?? "zh";
}

// ---------------------------------------------------------------- 草稿：校验与收件人

export type AutomationDraft = {
  title: string;
  instruction: string;
  schedule: unknown;
  /** 成员 id、邮箱、名字或「me / 我 / 自分」；不给 = 只发给创建者 */
  recipients?: string[];
  saveToLibrary?: boolean;
  writes?: boolean;
  /** 有效期：到这一天（工作空间时区，YYYY-MM-DD）为止；或毫秒 */
  endsAt?: string | number | null;
  startsAt?: string | number | null;
};

const ME = new Set(["me", "我", "自己", "creator", "自分", "私", "myself"]);

/** 收件人：成员 id / 邮箱 / 名字（不区分大小写）/「我」→ 成员 id；认不出的报错（列出能选的人） */
export async function resolveRecipients(ctx: Context, raw: string[] | undefined): Promise<string[]> {
  const list = (raw ?? []).map((x) => String(x ?? "").trim()).filter(Boolean);
  if (!list.length) return [ctx.userId];
  const members = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true } });
  const users = await repo(Users).find({ where: { id: In(members.map((m) => m.userId).concat("-")) }, select: { id: true, name: true, email: true } });
  const out: string[] = [];
  const unknown: string[] = [];
  for (const x of list) {
    const low = x.toLowerCase();
    if (ME.has(low)) {
      out.push(ctx.userId);
      continue;
    }
    const u = users.find((u) => u.id === x) ?? users.find((u) => (u.email ?? "").toLowerCase() === low) ?? users.find((u) => (u.name ?? "").toLowerCase() === low);
    if (u) out.push(u.id);
    else unknown.push(x.slice(0, 60));
  }
  if (unknown.length)
    throw new ApiError(400, msg("工作空间里找不到这些收件人：{names}。可以发给：{members}"), {
      params: { names: unknown.join("、"), members: users.map((u) => u.name || u.email).filter(Boolean).slice(0, 30).join("、") },
      code: "unknown_recipient",
    });
  return [...new Set(out)].slice(0, 50);
}

const dayStart = (v: string | number | null | undefined, tz: string, end: boolean): number | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) fail(400, "有效期要写成 YYYY-MM-DD（例如 2026-12-31）", undefined, { code: "bad_automation" });
  // 到那一天结束（工作空间时区）
  const t = Date.parse(`${m![1]}-${m![2]}-${m![3]}T00:00:00Z`);
  const off = (ms: number) => {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms));
    const g = (k: string) => Number(p.find((x) => x.type === k)?.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute")) - ms;
  };
  const base = t - off(t);
  return end ? base + 86_400_000 - 1 : base;
};

export type CheckedDraft = AutomationDef & { recipientNames: { id: string; name: string }[]; next: number | null };

/** 校验草稿（确认卡与建 / 改共用）：要求、计划、时区、收件人、有效期 */
export async function checkDraft(ctx: Context, d: AutomationDraft, now = schedulerNow()): Promise<CheckedDraft> {
  if (ctx.apiKeyId) fail(403, "自动化需要登录 Kumi");
  if (ctx.role === "viewer") fail(403, "查看者不能建自动化");
  const title = String(d.title ?? "").trim().slice(0, 120);
  if (!title) fail(400, "自动化要有一个名字", undefined, { code: "bad_automation" });
  const instruction = String(d.instruction ?? "").trim();
  if (!instruction) fail(400, "要写清楚每次让 Kumi 做什么", undefined, { code: "bad_automation" });
  if (instruction.length > AUTOMATION_INSTRUCTION_MAX) fail(400, "每次做什么最多 {n} 字", { n: AUTOMATION_INSTRUCTION_MAX }, { code: "bad_automation" });
  const schedule = normalizeSchedule(d.schedule);
  if (!schedule) fail(400, "时间要写成每天 / 每周几 / 每月几号 + HH:mm（例如每周一 10:00）", undefined, { code: "bad_schedule" });
  const tzRaw = await workspaceTz(ctx.workspaceId);
  const timezone = validTimezone(tzRaw) ? tzRaw : "UTC";
  const recipients = await resolveRecipients(ctx, d.recipients);
  const startsAt = dayStart(d.startsAt, timezone, false);
  const endsAt = dayStart(d.endsAt, timezone, true);
  if (endsAt !== null && endsAt <= now) fail(400, "有效期已经过了", undefined, { code: "bad_automation" });
  const next = firstSlot(schedule!, timezone, now, startsAt, endsAt);
  if (next === null) fail(400, "有效期内一次都不会运行，换个时间或延长有效期", undefined, { code: "bad_schedule" });
  const names = await userNames(recipients);
  return {
    title,
    instruction,
    schedule: schedule!,
    timezone,
    recipients,
    recipientNames: recipients.map((id) => ({ id, name: names.get(id) ?? "" })),
    saveToLibrary: d.saveToLibrary === true,
    writes: d.writes === true,
    startsAt,
    endsAt,
    next,
  };
}

/** 第一次：不早于 startsAt、晚于 now；过了 endsAt 就是 null */
function firstSlot(s: AutomationSchedule, tz: string, now: number, startsAt: number | null, endsAt: number | null): number | null {
  const t = nextSlot(s, tz, Math.max(now, (startsAt ?? 0) - 1));
  return t === null || (endsAt !== null && t > endsAt) ? null : t;
}

async function userNames(ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await repo(Users).find({ where: { id: In(list) }, select: { id: true, name: true, email: true } });
  return new Map(rows.map((u) => [u.id, u.name || u.email || ""]));
}

// ---------------------------------------------------------------- 建、改、暂停、删

async function loadRow(workspaceId: string, id: string): Promise<AutomationRecord | null> {
  const r = await repo(Automations).findOne({ where: { id, workspaceId } });
  return r ? recordOf(r) : null;
}

/** 读一个自动化（要能看到这个资产；need 是资产权限） */
export async function automationOrFail(ctx: Context, id: string, need: "view" | "edit" | "manage" = "view"): Promise<{ rec: AutomationRecord; asset: LoadedAsset }> {
  const asset = await getAsset(asUser(ctx), id, { kinds: ["automation"], need, withData: false });
  const rec = await loadRow(ctx.workspaceId, id);
  if (!rec) fail(404, "没有这个自动化");
  return { rec: rec!, asset };
}

/** 收件人能看到这个自动化（查看权限的授权）：分享对话框照常能改 */
async function grantRecipients(ctx: Context, assetId: string, ownerId: string, recipients: string[]): Promise<void> {
  const others = recipients.filter((u) => u !== ownerId);
  if (!others.length) return;
  const existing = await repo(AssetGrants).find({ where: { assetId } });
  const keep = existing.map((g) => ({ userId: g.userId, permission: g.permission as "view" | "edit" | "manage" }));
  const add = others.filter((u) => !keep.some((g) => g.userId === u)).map((userId) => ({ userId, permission: "view" as const }));
  if (!add.length) return;
  await shareAsset(asUser(ctx), assetId, { grants: [...keep, ...add] }).catch((e) => log.warn("自动化给收件人授权失败", { assetId, err: e }));
}

export async function automationCount(workspaceId: string): Promise<number> {
  return repo(Automations).countBy({ workspaceId });
}

/** 建（对话里确认后由 create_automation 调用；也给接口用） */
export async function createAutomation(ctx: Context, d: AutomationDraft, o: { now?: number; via?: "tool" | "api" } = {}): Promise<AutomationRecord> {
  const now = o.now ?? schedulerNow();
  const c = await checkDraft(ctx, d, now);
  const { maxPerWorkspace } = automationLimits();
  if ((await automationCount(ctx.workspaceId)) >= maxPerWorkspace)
    fail(409, "这个工作空间的按时间自动化已经有 {n} 个，到上限了：先删掉不用的", { n: maxPerWorkspace }, { code: "automation_limit" });
  const asset = await createAsset(asUser(ctx), "automation", c.title, { schedule: c.schedule, description: c.instruction.split("\n")[0].slice(0, 300) }, { visibility: "private" });
  const row: AutomationRow = {
    id: asset.id,
    workspaceId: ctx.workspaceId,
    createdBy: ctx.userId,
    instruction: c.instruction,
    schedule: JSON.stringify(c.schedule),
    timezone: c.timezone,
    recipients: JSON.stringify(c.recipients),
    saveToLibrary: c.saveToLibrary ? 1 : 0,
    writes: c.writes ? 1 : 0,
    status: "active",
    pausedReason: null,
    failures: 0,
    startsAt: c.startsAt,
    endsAt: c.endsAt,
    nextRunAt: c.next,
    lastRunAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await tx(async () => {
    await repo(Automations).insert(row);
    await ensureJob(ctx.workspaceId, AUTOMATION_JOB, asset.id, c.next!, { slot: c.next });
  });
  await grantRecipients(ctx, asset.id, ctx.userId, c.recipients);
  await audit(ctx, "automation.create", asset.id, { title: c.title, schedule: c.schedule, recipients: c.recipients.length, saveToLibrary: c.saveToLibrary, via: o.via ?? "api" });
  return recordOf(row);
}

export type AutomationPatch = Partial<Pick<AutomationDraft, "title" | "instruction" | "schedule" | "recipients" | "saveToLibrary" | "writes" | "endsAt">>;

/**
 * 运行身份（安全修复：编辑者借创建者身份读私有内容）：会影响「每次做什么、结果去哪」的字段。别人（不是运行身份本人）改了其中任何一个，
 * 运行身份就换成改的人——之后按改的人当时的权限运行。名字、时间、有效期不影响执行内容与去向，不换（名字不进给模型的要求，见 T.prompt）。
 */
export const AUTOMATION_EXEC_FIELDS = ["instruction", "recipients", "saveToLibrary", "writes"] as const;
type ExecField = (typeof AUTOMATION_EXEC_FIELDS)[number];
const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
/** 改完后执行内容或去向变了的字段 */
export function execChanges(rec: Pick<AutomationRecord, ExecField>, next: Pick<AutomationRecord, ExecField>): ExecField[] {
  const out: ExecField[] = [];
  if (next.instruction !== rec.instruction) out.push("instruction");
  if (!sameSet(next.recipients, rec.recipients)) out.push("recipients");
  if (next.saveToLibrary !== rec.saveToLibrary) out.push("saveToLibrary");
  if (next.writes !== rec.writes) out.push("writes");
  return out;
}

/**
 * 运行身份换成 ctx（改了执行内容 / 所有者确认后立刻运行）：在调用方的事务里写 createdBy、审计 automation.run_as，
 * 通知原运行身份「你的『X』已被 Y 修改，之后以 Y 的身份运行」。资产所有者与分享不变（原创建者还能看、能改回来——改回来就换回他）。
 */
async function switchRunner(ctx: Context, rec: AutomationRecord, name: string, o: { via: "edit" | "run"; fields?: string[]; now: number }): Promise<void> {
  await repo(Automations).update(
    { id: rec.id, workspaceId: ctx.workspaceId },
    { createdBy: ctx.userId, updatedAt: o.now, ...(rec.pausedReason && ORPHAN_CODES.has(rec.pausedReason.code) ? { pausedReason: null } : {}) },
  );
  await audit(ctx, "automation.run_as", rec.id, { from: rec.createdBy, to: ctx.userId, via: o.via, ...(o.fields ? { fields: o.fields } : {}) });
  if ((await members(ctx.workspaceId, [rec.createdBy])).length)
    await notify({ workspaceId: ctx.workspaceId, userId: rec.createdBy, actorId: ctx.userId, kind: "run_as_changed", assetId: rec.id, data: { name, assetKind: "automation", via: o.via } });
}

/**
 * 确认卡用：这次修改会不会把运行身份换成 ctx（不是运行身份本人、改了执行内容或去向）。会换时返回原运行身份的名字。
 */
export async function runAsChangeOf(ctx: Context, rec: AutomationRecord, next: Pick<AutomationRecord, ExecField>): Promise<{ from: string; fromName: string } | null> {
  if (ctx.system || ctx.userId === rec.createdBy || !execChanges(rec, next).length) return null;
  return { from: rec.createdBy, fromName: (await userNames([rec.createdBy])).get(rec.createdBy) ?? "" };
}

/** 改（需要编辑权限）。改了计划就按新计划排下一次 */
export async function updateAutomation(ctx: Context, id: string, p: AutomationPatch, o: { now?: number } = {}): Promise<AutomationRecord> {
  const now = o.now ?? schedulerNow();
  const { rec, asset } = await automationOrFail(ctx, id, "edit");
  // 不是运行身份本人、改了执行内容或去向：运行身份换成自己（服务端强制，不靠界面）。这时按自己解析与校验（「我」= 自己；
  // 自己是查看者 / 用 API Key 在这里就拒绝）；否则收件人按运行身份解析（「我」= 运行身份）
  const other = !ctx.system && ctx.userId !== rec.createdBy;
  const touchesExec = AUTOMATION_EXEC_FIELDS.some((k) => p[k] !== undefined);
  const creator = !other || touchesExec ? ctx : await authorize(rec.createdBy, ctx.workspaceId).catch(() => ctx);
  // 已过有效期、这次没改有效期（只改名字、要求…）：不按「有效期已经过了」拦，有效期原样保留、不排下一次
  const keepPastEnd = rec.status === "expired" && p.endsAt === undefined;
  const checked = await checkDraft(creator, {
    title: p.title ?? asset.name,
    instruction: p.instruction ?? rec.instruction,
    schedule: p.schedule ?? rec.schedule,
    recipients: p.recipients ?? rec.recipients,
    saveToLibrary: p.saveToLibrary ?? rec.saveToLibrary,
    writes: p.writes ?? rec.writes,
    endsAt: keepPastEnd ? null : p.endsAt === undefined ? rec.endsAt : p.endsAt,
    startsAt: rec.startsAt,
  }, now);
  const c = keepPastEnd ? { ...checked, endsAt: rec.endsAt, next: null } : checked;
  const scheduleChanged = !keepPastEnd && (JSON.stringify(c.schedule) !== JSON.stringify(rec.schedule) || c.endsAt !== rec.endsAt);
  const next = scheduleChanged ? c.next : rec.nextRunAt;
  // 过了有效期的延长了有效期（稳定性审查 I9）：回到运行中，按计划排下一次
  const revive = rec.status === "expired" && scheduleChanged && next !== null;
  const changes = other ? execChanges(rec, c) : [];
  await tx(async () => {
    await repo(Automations).update(
      { id, workspaceId: ctx.workspaceId },
      {
        instruction: c.instruction, schedule: JSON.stringify(c.schedule), recipients: JSON.stringify(c.recipients), saveToLibrary: c.saveToLibrary ? 1 : 0, writes: c.writes ? 1 : 0, endsAt: c.endsAt, nextRunAt: next, updatedAt: now,
        ...(revive ? { status: "active", pausedReason: null, failures: 0 } : {}),
      },
    );
    if (c.title !== asset.name || p.instruction !== undefined || p.schedule !== undefined)
      await repo(Assets).update(
        { id, workspaceId: ctx.workspaceId },
        { name: c.title, description: c.instruction.split("\n")[0].slice(0, 300), summary: JSON.stringify({ trigger: "time", schedule: c.schedule }), updatedAt: now, updatedBy: ctx.userId },
      );
    if (scheduleChanged && (rec.status === "active" || revive) && next !== null) {
      await removeJob(ctx.workspaceId, AUTOMATION_JOB, id);
      await ensureJob(ctx.workspaceId, AUTOMATION_JOB, id, next, { slot: next });
    }
    if (changes.length) await switchRunner(ctx, rec, c.title, { via: "edit", fields: changes, now });
  });
  await grantRecipients(creator, id, asset.ownerId, c.recipients);
  await audit(ctx, "automation.update", id, { fields: Object.keys(p), ...(revive ? { revived: true } : {}) });
  return (await loadRow(ctx.workspaceId, id))!;
}

/** 暂停 / 恢复（需要编辑权限）。恢复：创建者要还在、能运行；清掉失败次数与原因，按计划排下一次 */
export async function setAutomationStatus(ctx: Context, id: string, status: "active" | "paused", o: { now?: number } = {}): Promise<AutomationRecord> {
  const now = o.now ?? schedulerNow();
  const { rec } = await automationOrFail(ctx, id, "edit").catch(async (e) => {
    // 工作空间所有者在「需要处理」里看得到、但还没接管的：先接管（显式操作），不直接恢复
    if (e instanceof ApiError && e.status === 404 && (await ownerMayHandle(ctx, id)))
      fail(409, "这个自动化要先接管：接管后改由你的身份运行，才能恢复", undefined, { code: "takeover_required" });
    throw e;
  });
  if (status === "active") {
    // 过了有效期：有效期已经延长（还有下一次）就照常恢复（稳定性审查 I9），否则提示改有效期
    if (rec.status === "expired" && firstSlot(rec.schedule, rec.timezone, now, rec.startsAt, rec.endsAt) === null) fail(409, "这个自动化已过有效期：改一下有效期再恢复");
    // 创建者离开了 / 只能查看了：能管理它的人恢复时改由自己的身份运行（接管，按自己的权限，不放大）
    const creator = await authorize(rec.createdBy, ctx.workspaceId).catch(() => null);
    let takeover = false;
    if (!creator || creator.role === "viewer") {
      const { asset } = await automationOrFail(ctx, id, "manage").catch(() => ({ asset: null }));
      if (!asset || ctx.userId === rec.createdBy || ctx.role === "viewer") {
        if (!creator) fail(409, "创建者已经离开工作空间：能管理这个自动化的人恢复后，改由对方的身份运行");
        fail(409, "创建者现在只能查看：能管理这个自动化的人恢复后，改由对方的身份运行");
      }
      takeover = true;
    }
    const next = firstSlot(rec.schedule, rec.timezone, now, rec.startsAt, rec.endsAt);
    await repo(Automations).update(
      { id, workspaceId: ctx.workspaceId },
      { status: next === null ? "expired" : "active", failures: 0, pausedReason: null, nextRunAt: next, updatedAt: now, ...(takeover ? { createdBy: ctx.userId } : {}) },
    );
    if (takeover) await audit(ctx, "automation.takeover", id, { from: rec.createdBy });
    await removeJob(ctx.workspaceId, AUTOMATION_JOB, id);
    if (next !== null) await ensureJob(ctx.workspaceId, AUTOMATION_JOB, id, next, { slot: next });
  } else {
    await repo(Automations).update({ id, workspaceId: ctx.workspaceId }, { status: "paused", pausedReason: null, updatedAt: now });
    await removeJob(ctx.workspaceId, AUTOMATION_JOB, id);
  }
  await audit(ctx, status === "active" ? "automation.resume" : "automation.pause", id, {});
  return (await loadRow(ctx.workspaceId, id))!;
}

/** 删（需要管理权限：资产彻底删除，清理钩子删定义、运行记录与定时任务）。工作空间所有者也能删「需要处理」里的（通知原创建者） */
export async function deleteAutomation(ctx: Context, id: string): Promise<void> {
  const orphan = await automationOrFail(ctx, id, "manage").then(
    () => null,
    async (e) => {
      if (e instanceof ApiError && e.status === 404 && (await ownerMayHandle(ctx, id))) return (await loadRow(ctx.workspaceId, id))!;
      throw e;
    },
  );
  if (!orphan) {
    await purgeAsset(asUser(ctx), id);
    await audit(ctx, "automation.delete", id, {});
    return;
  }
  const name = await assetName(ctx.workspaceId, id);
  const owner = (await repo(Assets).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, ownerId: true } }))?.ownerId ?? "";
  await purgeAsset({ ...ctx, system: true }, id);
  await audit(ctx, "automation.delete", id, { name, from: orphan.createdBy, via: "owner" });
  for (const u of await members(ctx.workspaceId, [orphan.createdBy, owner]))
    await notify({ workspaceId: ctx.workspaceId, userId: u, actorId: ctx.userId, kind: "automation_takeover", assetId: id, data: { name, assetKind: "automation", deleted: true } });
}

// ---------------------------------------------------------------- 没人能运行的：通知谁、所有者接管

/** 这些人里还在工作空间的（去重、保持顺序） */
async function members(workspaceId: string, ids: string[]): Promise<string[]> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return [];
  const ok = new Set((await repo(Memberships).find({ where: { workspaceId, userId: In(list) }, select: { userId: true } })).map((m) => m.userId));
  return list.filter((u) => ok.has(u));
}

/** 能让 Kumi 运行它：还在工作空间、不是查看者 */
async function canRun(workspaceId: string, userId: string): Promise<boolean> {
  if (!userId) return false;
  const m = await repo(Memberships).findOne({ where: { workspaceId, userId }, select: { userId: true, role: true } });
  return !!m && m.role !== "viewer";
}

const assetOwnerOf = async (workspaceId: string, id: string) =>
  (await repo(Assets).findOne({ where: { id, workspaceId, deletedAt: IsNull() }, select: { id: true, ownerId: true } }))?.ownerId ?? null;

/**
 * 通知谁：资产当前所有者与运行身份（创建者）里还在工作空间的（成员移出交接后资产归谁就通知谁）。
 * withOwners：两人都不能运行它时（创建者降为查看者、资产还在他名下）再加上工作空间所有者——他们能接管或删除。
 */
async function audience(rec: AutomationRecord, o: { withOwners?: boolean } = {}): Promise<string[]> {
  const owner = await assetOwnerOf(rec.workspaceId, rec.id);
  const base = await members(rec.workspaceId, [owner ?? "", rec.createdBy]);
  if (!o.withOwners) return base;
  if ((owner && (await canRun(rec.workspaceId, owner))) || (await canRun(rec.workspaceId, rec.createdBy))) return base;
  return [...new Set([...base, ...(await owners(rec.workspaceId, ""))])];
}

const ORPHAN_CODES = new Set(["viewer", "member_left"]);

/** 没人能处理：因为创建者不能运行而暂停，且资产所有者也不能运行它（还在查看者名下 / 不在工作空间） */
async function orphaned(rec: AutomationRecord, ownerId: string | null): Promise<boolean> {
  if (rec.status !== "paused" || !rec.pausedReason || !ORPHAN_CODES.has(rec.pausedReason.code)) return false;
  return !(ownerId && (await canRun(rec.workspaceId, ownerId)));
}

/** 工作空间所有者（登录用户）能处理这个看不到的自动化：在「需要处理」里（只给元信息、能接管或删除） */
export async function ownerMayHandle(ctx: Context, id: string): Promise<boolean> {
  if (ctx.role !== "owner" || ctx.apiKeyId || !ctx.userId || ctx.userId === "system") return false;
  const rec = await loadRow(ctx.workspaceId, id);
  if (!rec) return false;
  return orphaned(rec, await assetOwnerOf(ctx.workspaceId, id));
}

export type AutomationOrphan = { id: string; title: string; createdBy: string; pausedReason: AutomationPausedReason | null; pausedAt: number };

/** 「需要处理」：工作空间所有者看不到、也没人能运行的暂停自动化（只有名字、创建人、暂停原因与时间；不含每次做什么） */
export async function orphanAutomations(ctx: Context, visible: Set<string>): Promise<AutomationOrphan[]> {
  if (ctx.role !== "owner" || ctx.apiKeyId) return [];
  const rows = (await repo(Automations).find({ where: { workspaceId: ctx.workspaceId, status: "paused" }, order: { updatedAt: "DESC" }, take: 200 })).map(recordOf).filter((r) => !visible.has(r.id));
  if (!rows.length) return [];
  const assets = new Map((await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, id: In(rows.map((r) => r.id)), deletedAt: IsNull() }, select: { id: true, name: true, ownerId: true } })).map((a) => [a.id, a]));
  const out: AutomationOrphan[] = [];
  for (const r of rows) {
    const a = assets.get(r.id);
    if (!a || !(await orphaned(r, a.ownerId))) continue;
    out.push({ id: r.id, title: a.name, createdBy: r.createdBy, pausedReason: r.pausedReason, pausedAt: r.updatedAt });
  }
  return out;
}

/**
 * 接管：改由自己的身份运行——资产所有者与运行身份换成自己，清掉暂停原因（状态不变：暂停的仍暂停，看过每次做什么再恢复）。
 * 谁能接管：能管理它的人（创建者不能运行它时）；工作空间所有者（「需要处理」里的，接管前看不到每次做什么）。
 * 原创建者 / 原所有者还在工作空间的保留查看权限、收到通知。写审计。
 */
export async function takeoverAutomation(ctx: Context, id: string, o: { now?: number } = {}): Promise<AutomationRecord> {
  if (ctx.apiKeyId) fail(403, "自动化需要登录 Kumi");
  const now = o.now ?? schedulerNow();
  const rec = await loadRow(ctx.workspaceId, id);
  const row = await repo(Assets).findOne({ where: { id, workspaceId: ctx.workspaceId, deletedAt: IsNull() } });
  if (!rec || !row || row.kind !== "automation") fail(404, "没有这个自动化");
  const level = await permissionOf(asUser(ctx), row!);
  if (atLeast(level, "view")) {
    if (!atLeast(level, "manage")) fail(403, "只有能管理这个自动化的人可以接管");
    if (rec!.createdBy === ctx.userId) fail(409, "这个自动化已经用你的身份运行");
    if (await canRun(ctx.workspaceId, rec!.createdBy)) fail(409, "创建者还能运行它，不需要接管");
  } else if (!(await ownerMayHandle(ctx, id))) fail(404, "没有这个自动化");
  if (ctx.role === "viewer") fail(403, "查看者不能接管自动化");
  const formerOwner = row!.ownerId;
  const keep = (await members(ctx.workspaceId, [rec!.createdBy, formerOwner])).filter((u) => u !== ctx.userId);
  await tx(async () => {
    await repo(Assets).update({ id, workspaceId: ctx.workspaceId }, { ownerId: ctx.userId, updatedBy: ctx.userId, updatedAt: now });
    await repo(AssetGrants).delete({ assetId: id, userId: ctx.userId });
    const has = new Set((await repo(AssetGrants).find({ where: { assetId: id, userId: In(keep.concat("-")) }, select: { userId: true } })).map((g) => g.userId));
    const add = keep.filter((u) => !has.has(u));
    if (add.length) await repo(AssetGrants).insert(add.map((userId) => ({ assetId: id, userId, permission: "view", grantedBy: ctx.userId, createdAt: now })));
    await repo(Automations).update(
      { id, workspaceId: ctx.workspaceId },
      { createdBy: ctx.userId, failures: 0, updatedAt: now, ...(rec!.pausedReason && ORPHAN_CODES.has(rec!.pausedReason.code) ? { pausedReason: null } : {}) },
    );
  });
  await audit(ctx, "automation.takeover", id, { from: rec!.createdBy, owner: formerOwner, via: "takeover" });
  const name = row!.name;
  for (const u of keep) await notify({ workspaceId: ctx.workspaceId, userId: u, actorId: ctx.userId, kind: "automation_takeover", assetId: id, data: { name, assetKind: "automation" } });
  return (await loadRow(ctx.workspaceId, id))!;
}

onPurge("automation", async (ctx, a) => {
  await repo(AutomationRuns).delete({ workspaceId: ctx.workspaceId, automationId: a.id });
  await repo(Automations).delete({ workspaceId: ctx.workspaceId, id: a.id });
  await removeJob(ctx.workspaceId, AUTOMATION_JOB, a.id);
});

async function pause(rec: AutomationRecord, reason: AutomationPausedReason, now: number, notifyTo: string[]): Promise<void> {
  const status = reason.code === "expired" ? "expired" : "paused";
  const r = await repo(Automations).update({ id: rec.id, workspaceId: rec.workspaceId, status: "active" }, { status, pausedReason: JSON.stringify(reason), updatedAt: now });
  await removeJob(rec.workspaceId, AUTOMATION_JOB, rec.id);
  if (!r.affected) return;
  const name = await assetName(rec.workspaceId, rec.id);
  for (const u of new Set(notifyTo))
    await notify({ workspaceId: rec.workspaceId, userId: u, actorId: "system", kind: "automation_paused", assetId: rec.id, data: { name, assetKind: "automation", reason: reason.code, note: { message: reason.message, ...(reason.params ? { params: reason.params } : {}) } } });
  await audit({ workspaceId: rec.workspaceId, userId: "system", role: "owner" }, "automation.pause", rec.id, { reason: reason.code });
}

async function assetName(workspaceId: string, id: string): Promise<string> {
  const a = await repo(Assets).findOne({ where: { id, workspaceId }, select: { id: true, name: true } });
  return a?.name ?? "";
}

async function owners(workspaceId: string, except: string): Promise<string[]> {
  return (await repo(Memberships).find({ where: { workspaceId, role: "owner" }, select: { userId: true } })).map((m) => m.userId).filter((u) => u !== except);
}

// 成员离开：暂停他建的、通知资产现在归谁（交接的接收人）；从别人的收件人里去掉他
registerMemberRemoved(async (ctx, userId) => {
  const now = schedulerNow();
  for (const r of (await repo(Automations).find({ where: { workspaceId: ctx.workspaceId } })).map(recordOf)) {
    if (r.createdBy === userId) {
      if (r.status === "active") await pause(r, { code: "member_left", message: NOTE.memberLeft }, now, await audience(r, { withOwners: true }));
    } else if (r.recipients.includes(userId)) {
      await repo(Automations).update({ id: r.id }, { recipients: JSON.stringify(r.recipients.filter((u) => u !== userId)) });
    }
  }
});

// ---------------------------------------------------------------- 到点：跑一次

/** 一次运行的行（同一 slot 唯一）：已经有了返回已有的 */
async function slotRow(rec: AutomationRecord, slotAt: number, o: { manual: boolean; missed: number; now: number; status?: AutomationRunStatus; note?: BuildNote | null }): Promise<{ row: AutomationRunRow; fresh: boolean }> {
  const id = newId("arun");
  const ins = await repo(AutomationRuns)
    .createQueryBuilder()
    .insert()
    .values({ id, workspaceId: rec.workspaceId, automationId: rec.id, slotAt, manual: o.manual ? 1 : 0, status: o.status ?? "queued", startedAt: null, finishedAt: o.status && o.status !== "queued" ? o.now : null, sessionId: null, runId: null, summary: null, recipients: null, assetId: null, note: o.note ? JSON.stringify(o.note) : null, missed: o.missed, cost: null, createdAt: o.now })
    .orIgnore()
    .execute();
  void ins;
  const row = (await repo(AutomationRuns).findOne({ where: { automationId: rec.id, slotAt } }))!;
  return { row, fresh: row.id === id };
}

async function finishRow(row: AutomationRunRow, status: AutomationRunStatus, note: BuildNote | null, now: number, extra: Partial<AutomationRunRow> = {}): Promise<boolean> {
  const r = await repo(AutomationRuns).update({ id: row.id, status: In(["queued", "running"]) }, { status, note: note ? JSON.stringify(note) : null, finishedAt: now, ...extra });
  return !!r.affected;
}

const localDate = (ms: number, tz: string) => ymdInZone(ms, tz).slice(5).replace("-", "/");

/** 时间的一句话（写进首条消息给模型看，按创建者语言） */
function whenText(rec: AutomationRecord, slot: number, locale: Locale): string {
  const local = new Intl.DateTimeFormat(locale === "en" ? "en-US" : locale === "ja" ? "ja-JP" : "zh-CN", { timeZone: rec.timezone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(slot));
  return `${local} ${rec.timezone}`;
}

/**
 * 跑一次（到点或手动）。返回这一次的运行行。同一 slot 只会起一个运行：已经开始了就接上（不重复起）。
 * 不抛错：失败写进运行记录（人话原因）。
 */
export async function fireSlot(rec: AutomationRecord, slotAt: number, o: { manual: boolean; missed?: number; now: number }): Promise<AutomationRunRow> {
  const ws = rec.workspaceId;
  const missedNote = o.missed ? { message: NOTE.missedSome, params: { n: o.missed } } : null;
  const { row } = await slotRow(rec, slotAt, { manual: o.manual, missed: o.missed ?? 0, now: o.now, note: missedNote });
  if (row.status !== "queued") return row;
  // 重试接上：会话已经建了的，看里面有没有这次的运行
  if (row.sessionId) {
    const run = await repo(Runs).findOne({ where: { workspaceId: ws, sessionId: row.sessionId }, order: { createdAt: "ASC" }, select: { id: true, createdAt: true } });
    if (run) {
      await repo(AutomationRuns).update({ id: row.id, status: "queued" }, { status: "running", runId: run.id, startedAt: Number(run.createdAt) });
      return (await repo(AutomationRuns).findOne({ where: { id: row.id } }))!;
    }
  }
  const reread = async () => (await repo(AutomationRuns).findOne({ where: { id: row.id } }))!;
  const creator = await authorize(rec.createdBy, ws).catch(() => null);
  if (!creator) {
    await finishRow(row, "skipped", { message: NOTE.memberLeft }, o.now);
    await pause(rec, { code: "member_left", message: NOTE.memberLeft }, o.now, await audience(rec, { withOwners: true }));
    return reread();
  }
  if (creator.role === "viewer") {
    await finishRow(row, "skipped", { message: NOTE.viewer }, o.now);
    await pause(rec, { code: "viewer", message: NOTE.viewer }, o.now, await audience(rec, { withOwners: true }));
    return reread();
  }
  const { runsPerDay } = automationLimits();
  if (!(await consumeDailyQuota(ws, "automation_runs", runsPerDay, o.now, rec.timezone))) {
    const note = { message: NOTE.quota, params: { n: runsPerDay } };
    await finishRow(row, "skipped", note, o.now);
    await notifyResult(rec, row, "skipped", note, await audience(rec));
    return reread();
  }
  let started = false;
  try {
    const locale = await userLocale(rec.createdBy);
    const { kumiAgentId } = await import("../engine/kumi.ts");
    const agentId = await kumiAgentId(creator, locale);
    const { creditsExhaustedFor } = await import("../ontology/rule-respond.ts");
    if (await creditsExhaustedFor(creator, agentId)) {
      const note = { message: NOTE.credits };
      await finishRow(row, "skipped", note, o.now);
      await notifyResult(rec, row, "skipped", note, await audience(rec));
      return reread();
    }
    const title = await assetName(ws, rec.id);
    const { createSession } = await import("../engine/sessions.ts");
    const name = translate(locale, T.sessionName, { title: title.slice(0, 60), date: localDate(slotAt, rec.timezone) }).slice(0, 120);
    const s = await createSession(asUser(creator), agentId, name, { kind: "automation", approvalMode: "ask" });
    await repo(AutomationRuns).update({ id: row.id }, { sessionId: s.id });
    // 名字不进给模型的要求：名字谁能改都不换运行身份，进了要求就成了能借运行身份做事的口子
    const text = translate(locale, T.prompt, { when: whenText(rec, slotAt, locale), instruction: rec.instruction });
    const { runWithHarness } = await import("../engine/wiring.ts");
    // 名额满了排队（server/engine/run-queue.ts），不因为同一时刻别的运行多就失败；有空位时自动开始
    const r = await runWithHarness(asUser(creator), agentId, s.id, { kind: "prompt", text, locale }, { queue: true });
    started = true;
    await repo(AutomationRuns).update({ id: row.id, status: "queued" }, { status: "running", runId: r.runId, startedAt: o.now });
  } catch (e) {
    log.warn("自动化没能开始运行", { automationId: rec.id, err: e });
    const note = { message: NOTE.startFailed, params: { reason: humanReason(e) } };
    if (await finishRow(row, "failed", note, o.now)) await onRunFailed(rec, row, note, o.now);
  } finally {
    if (!started) await releaseDailyQuota(ws, "automation_runs", o.now, rec.timezone).catch(() => undefined);
  }
  return reread();
}

/** 报错 → 一句人话（不露实现细节：带工具名、字段名、路径、端口的一律换成通用说法） */
export function humanReason(e: unknown): string {
  const raw = e instanceof ApiError ? translate("zh", e.source, e.params as never) : String(e instanceof Error ? e.message : e ?? "");
  const text = raw.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!text || technicalReason(text)) return translate("zh", NOTE.generic);
  return text;
}

/** 运行的终态 → 运行记录的状态与原因 */
function runOutcome(status: string, error: string | null): { status: AutomationRunStatus; note: BuildNote | null } {
  if (status === "completed") return { status: "done", note: null };
  const e = String(error ?? "");
  if (status === "cancelled") return { status: "failed", note: { message: NOTE.cancelled } };
  if (status === "interrupted") return { status: "failed", note: { message: NOTE.interrupted } };
  if (/超时|timeout|time limit|上限/i.test(e)) return { status: "failed", note: { message: NOTE.timeout } };
  if (/积分|credit/i.test(e)) return { status: "failed", note: { message: NOTE.credits } };
  if (/授权|过期|unauthori[sz]ed|401|invalid.?token|reconnect|重新连接/i.test(e)) return { status: "failed", note: { message: NOTE.auth } };
  return { status: "failed", note: { message: NOTE.generic } };
}

// 回答里给指标标的口径版本括注：「（花费 · 平台口径 v1）」「（ROAS（平台口径）· 平台口径 v1）」「(Spend · Platform definition v1)」——
// 括号里同时有「·」和版本号 vN（允许一层嵌套括号）。对话里有卡片「来源：」承接，摘要进通知 / 邮件正文时就是看不懂的内部标签（稳定性反馈 M26）
// 每段限长（这种括注都很短），模型写出超长括号时不会回溯爆炸
const PAREN_INNER = String.raw`(?:[^（）()\n]|[（(][^（）()\n]{0,40}[）)]){0,60}?`;
const SOURCE_TAG = new RegExp(String.raw`\s?[（(]${PAREN_INNER}·${PAREN_INNER}\bv\d+${PAREN_INNER}[）)]`, "g");
const stripSourceTags = (s: string) => s.replace(SOURCE_TAG, "");

/** 摘要：回答的第一段结论（跳过标题、表格、代码块；表格压平后读不成句子；去掉口径版本括注），最多 SUMMARY_MAX 字 */
export function summaryOf(answer: string): string {
  const text = stripSourceTags(answer);
  const blocks = text.replace(/```[\s\S]*?```/g, "\n\n").split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split("\n").filter((l) => l.trim() && !/^\s*(#{1,6}\s|\||[-*_]{3,}\s*$)/.test(l));
    const one = plainExcerpt(lines.join("\n"), SUMMARY_MAX);
    if (one) return one;
  }
  return plainExcerpt(text, SUMMARY_MAX);
}

/** 运行结束（钩子或对账）：只有一个处理方能把 running 改成终态，赢的那个做后续（存资产、通知、邮件） */
export async function settleRun(row: AutomationRunRow, now = schedulerNow()): Promise<void> {
  if (!row.runId) return;
  const run = await repo(Runs).findOne({ where: { id: row.runId, workspaceId: row.workspaceId }, select: { id: true, status: true, error: true, cost: true, sessionId: true } });
  // 还在排队（server/engine/run-queue.ts）或在跑：等它结束
  if (!run || run.status === "running" || run.status === "awaiting_approval" || run.status === "queued") return;
  const rec = await loadRow(row.workspaceId, row.automationId);
  const outcome = runOutcome(run.status, run.error);
  const cost = Number(run.cost ?? 0);
  if (outcome.status !== "done") {
    if (!(await finishRow(row, "failed", outcome.note, now, { cost }))) return;
    if (rec) await onRunFailed(rec, row, outcome.note!, now);
    return;
  }
  // 回答：这次运行最后一次取数之后的助手文字（与评估同一取法）
  let text = "";
  try {
    const creator = await authorize(rec?.createdBy ?? "", row.workspaceId).catch(() => sysCtx(row.workspaceId));
    const { readSessionDetail } = await import("../engine/session-read.ts");
    const { answerTextOf } = await import("../../shared/eval-gate.ts");
    const detail = await readSessionDetail(creator, run.sessionId, { maskMemory: true });
    text = answerTextOf(detail.messages.filter((m) => m.runId === run.id) as never).trim();
  } catch (e) {
    log.warn("读自动化运行的回答失败", { runId: run.id, err: e });
  }
  const summary = text ? summaryOf(text) : "";
  // 补跑的：完成后照样留着「之前错过的 N 次没有补跑」（稳定性审查 M13），通知里也带上
  const missed = Number(row.missed ?? 0);
  const doneNote: BuildNote | null = !text ? { message: NOTE.noAnswer } : missed > 0 ? { message: NOTE.missedSome, params: { n: missed } } : null;
  if (!(await finishRow(row, "done", doneNote, now, { summary, cost }))) return;
  if (!rec) return;
  await repo(Automations).update({ id: rec.id }, { failures: 0, lastRunAt: now });
  // 存到资产库：创建者名下的消息（正文是回答原文）；收件人有查看权限
  let assetId: string | null = null;
  const recipients = await currentMembers(rec.workspaceId, rec.recipients);
  if (rec.saveToLibrary && text) {
    try {
      const creator = await authorize(rec.createdBy, rec.workspaceId);
      const locale = await userLocale(rec.createdBy);
      const title = await assetName(rec.workspaceId, rec.id);
      const a = await createAsset(asUser(creator), "message", translate(locale, T.reportName, { title: title.slice(0, 80), date: localDate(Number(row.slotAt), rec.timezone) }).slice(0, 120), { content: text, sessionId: run.sessionId, agentId: "" });
      assetId = a.id;
      const others = recipients.filter((u) => u !== rec.createdBy);
      if (others.length) await repo(AssetGrants).insert(others.map((userId) => ({ assetId: a.id, userId, permission: "view", grantedBy: rec.createdBy, createdAt: Date.now() })));
    } catch (e) {
      log.warn("自动化的结果没能存到资产库", { automationId: rec.id, err: e });
    }
  }
  await repo(AutomationRuns).update({ id: row.id }, { assetId, recipients: JSON.stringify(recipients) });
  const done = { ...row, assetId, sessionId: run.sessionId, summary };
  await notifyResult(rec, done, "done", doneNote, recipients);
  await mailResult(rec, done, recipients);
}

async function currentMembers(workspaceId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await repo(Memberships).find({ where: { workspaceId, userId: In(ids) }, select: { userId: true } });
  const ok = new Set(rows.map((r) => r.userId));
  return ids.filter((u) => ok.has(u));
}

async function onRunFailed(rec: AutomationRecord, row: AutomationRunRow, note: BuildNote, now: number): Promise<void> {
  const fresh = await loadRow(rec.workspaceId, rec.id);
  if (!fresh) return;
  const failures = fresh.failures + 1;
  await repo(Automations).update({ id: rec.id }, { failures, lastRunAt: now });
  const to = await audience(fresh);
  // 这次失败触发暂停：只发一条合并的「已暂停」（连续几次、怎么恢复），不再发「下次到点会再试」（稳定性审查 M12）
  if (failures >= AUTOMATION_FAILURES_TO_PAUSE && fresh.status === "active") await pause(fresh, { code: "failed", message: NOTE.failedPause, params: { n: failures } }, now, to);
  else await notifyResult(fresh, row, "failed", note, to);
}

/** 站内通知：一次运行一条（收件人各一条；创建者的带会话链接） */
async function notifyResult(rec: AutomationRecord, row: Pick<AutomationRunRow, "id" | "slotAt" | "sessionId" | "assetId" | "summary">, status: "done" | "failed" | "skipped" | "missed", note: BuildNote | null, to: string[]): Promise<void> {
  const name = await assetName(rec.workspaceId, rec.id);
  for (const u of new Set(to))
    await notify({
      workspaceId: rec.workspaceId,
      userId: u,
      actorId: "system",
      kind: "automation",
      assetId: rec.id,
      data: {
        name,
        assetKind: "automation",
        runId: row.id,
        status,
        at: Number(row.slotAt),
        ...(row.summary ? { summary: row.summary } : {}),
        ...(note ? { note } : {}),
        ...(row.assetId ? { reportId: row.assetId } : {}),
        ...(u === rec.createdBy && row.sessionId ? { sessionId: row.sessionId } : {}),
      },
    });
}

/** 邮件（部署配了邮件服务、收件人没关「自动规则邮件」）：完成的结果发一封 */
async function mailResult(rec: AutomationRecord, row: Pick<AutomationRunRow, "summary">, to: string[]): Promise<void> {
  if (!mailConfigured() || !to.length) return;
  const members = await repo(Memberships).find({ where: { workspaceId: rec.workspaceId, userId: In(to) } });
  const on = members.filter((m) => (m.ruleMail ?? 1) !== 0).map((m) => m.userId);
  if (!on.length) return;
  const users = await repo(Users).find({ where: { id: In(on) } });
  const name = await assetName(rec.workspaceId, rec.id);
  const base = String(process.env.KUMI_PUBLIC_URL ?? "").replace(/\/+$/, "");
  for (const u of users) {
    if (!u.email) continue;
    const locale = normalizeLocale(String(u.locale ?? "")) ?? "zh";
    await sendNoticeMail({
      to: u.email,
      subject: translate(locale, T.mailSubject, { title: name }),
      text: translate(locale, T.mailBody, { title: name, summary: row.summary || "—", link: `${base}/#/automations/${rec.id}` }),
      locale,
    });
  }
}

/** 对账：还记着 running 的运行，实际已经结束了的（结束钩子没跑到：重启、别的实例）补上结束处理 */
export async function reconcileRuns(workspaceId: string, automationId?: string): Promise<void> {
  const rows = await repo(AutomationRuns).find({ where: { workspaceId, status: "running", ...(automationId ? { automationId } : {}) }, take: 50 });
  for (const r of rows) await settleRun(r).catch((e) => log.warn("自动化运行对账失败", { runId: r.id, err: e }));
}

// 运行结束钩子：automation 会话里、记在 automation_runs 的运行
onRunFinished(async (e) => {
  const row = await repo(AutomationRuns).findOne({ where: { workspaceId: e.workspaceId, runId: e.runId } });
  if (!row) return;
  await settleRun(row);
});

/**
 * 立刻运行一次（需要编辑权限，计入每天的额度）。只有运行身份本人或工作空间所有者能触发——不能「用别人的身份立刻跑一次」：
 * 所有者不是运行身份时先接管（takeover: true，界面上先确认「之后以你的身份运行，原创建者会收到通知」）再运行。
 * 选接管而不是「这一次用所有者身份跑」：要求和收件人是别人写的，用所有者的数据跑一次就会发给别人选的收件人；
 * 接管让这件事是显式的、写审计、通知原创建者，之后到点运行与这一次是同一个身份。
 */
export async function runAutomationNow(ctx: Context, id: string, o: { now?: number; takeover?: boolean } = {}): Promise<AutomationRunRow> {
  const now = o.now ?? schedulerNow();
  const { rec, asset } = await automationOrFail(ctx, id, "edit");
  if (rec.status !== "active") fail(409, "自动化已暂停：先恢复再运行");
  const other = ctx.userId !== rec.createdBy;
  if (other && (ctx.role !== "owner" || ctx.apiKeyId)) fail(403, "只有运行身份本人或工作空间所有者可以立刻运行；改过它要做的事之后就由你的身份运行", undefined, { code: "not_runner" });
  if (other && !o.takeover) fail(409, "立刻运行会改为以你的身份运行，原创建者会收到通知：确认后再运行", undefined, { code: "run_as_required" });
  // 上一次还在跑（15 分钟内开始的；更早的「排队中」是被打断没开起来的，不挡）
  const busy = await repo(AutomationRuns).findOne({ where: { workspaceId: ctx.workspaceId, automationId: id, status: In(["queued", "running"]), createdAt: MoreThan(now - 15 * 60_000) } });
  if (busy) fail(409, "上一次还在运行：等它结束再试");
  if (other) {
    if (!(await canRun(ctx.workspaceId, ctx.userId))) fail(403, "查看者不能运行自动化");
    await tx(() => switchRunner(ctx, rec, asset.name, { via: "run", now }));
  }
  await audit(ctx, "automation.run", id, {});
  return fireSlot(other ? { ...rec, createdBy: ctx.userId } : rec, now, { manual: true, now });
}

// ---------------------------------------------------------------- 定时任务

registerJobKind(AUTOMATION_JOB, {
  timeoutMs: JOB_TIMEOUT_MS,
  async handler(ctx, job, o) {
    const rec = await loadRow(ctx.workspaceId, job.key);
    if (!rec || rec.status !== "active") return { nextRunAt: null };
    const alive = await repo(Assets).findOne({ where: { id: rec.id, workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true } });
    if (!alive) return { nextRunAt: null };
    await reconcileRuns(ctx.workspaceId, rec.id);
    const slot = Number(j<{ slot?: number }>(job.payload, {}).slot ?? job.nextRunAt);
    if (rec.endsAt !== null && slot > rec.endsAt) {
      await pause(rec, { code: "expired", message: NOTE.expired }, o.now, []);
      return { nextRunAt: null };
    }
    const d = slotDecision(rec.schedule, rec.timezone, slot, o.now);
    if (d.run !== null) await fireSlot(rec, d.run, { manual: false, missed: d.missed, now: o.now });
    else {
      // 超过补跑窗口：只记「错过了」，并告诉该处理的人（同一个点重试不重复通知）
      const note = { message: NOTE.missed };
      const m = await slotRow(rec, d.skipped!, { manual: false, missed: d.missed, now: o.now, status: "missed", note });
      if (m.fresh) await notifyResult(rec, m.row, "missed", note, await audience(rec));
    }
    const after = Math.max(o.now, d.run ?? d.skipped ?? o.now);
    const next = nextSlot(rec.schedule, rec.timezone, after);
    if (next === null || (rec.endsAt !== null && next > rec.endsAt)) {
      await repo(Automations).update({ id: rec.id }, { nextRunAt: null, lastRunAt: o.now });
      await pause({ ...rec, status: "active" }, { code: "expired", message: NOTE.expired }, o.now, []);
      return { nextRunAt: null };
    }
    await repo(Automations).update({ id: rec.id }, { nextRunAt: next, lastRunAt: o.now });
    return { nextRunAt: next, payload: { slot: next } };
  },
});

// ---------------------------------------------------------------- 读：运行记录

export async function runViews(ctx: Context, rec: AutomationRecord, limit = 30): Promise<AutomationRunView[]> {
  await reconcileRuns(ctx.workspaceId, rec.id);
  const rows = await repo(AutomationRuns).find({ where: { workspaceId: ctx.workspaceId, automationId: rec.id }, order: { slotAt: "DESC" }, take: limit });
  const runIds = rows.map((r) => r.runId).filter((x): x is string => !!x);
  const waiting = new Set(runIds.length ? (await repo(Runs).find({ where: { id: In(runIds), status: "awaiting_approval" }, select: { id: true } })).map((r) => r.id) : []);
  const people = await userNames(rows.flatMap((r) => j<string[]>(r.recipients, [])));
  const assetIds = rows.map((r) => r.assetId).filter((x): x is string => !!x);
  const assets = new Map(assetIds.length ? (await repo(Assets).find({ where: { id: In(assetIds), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true } })).map((a) => [a.id, a.name]) : []);
  // 会话链接只给会话的主人（运行身份换过人时，之前的会话还是原运行身份的）
  const sessionIds = rows.map((r) => r.sessionId).filter((x): x is string => !!x);
  const ownSessions = new Set(sessionIds.length ? (await repo(Sessions).find({ where: { id: In(sessionIds), workspaceId: ctx.workspaceId, createdBy: ctx.userId }, select: { id: true } })).map((x) => x.id) : []);
  return rows.map((r) => ({
    id: r.id,
    slotAt: Number(r.slotAt),
    startedAt: num(r.startedAt),
    finishedAt: num(r.finishedAt),
    status: r.status as AutomationRunStatus,
    manual: Number(r.manual) === 1,
    summary: r.summary ?? "",
    recipients: j<string[]>(r.recipients, []).map((id) => ({ id, name: people.get(id) ?? "" })),
    assetId: r.assetId && assets.has(r.assetId) ? r.assetId : null,
    assetName: r.assetId ? (assets.get(r.assetId) ?? null) : null,
    sessionId: r.sessionId && ownSessions.has(r.sessionId) ? r.sessionId : null,
    note: j<BuildNote | null>(r.note, null),
    waiting: !!r.runId && waiting.has(r.runId),
  }));
}

/** 测试用 */
export const _internals = { slotRow, settleRun, pause, audience };
