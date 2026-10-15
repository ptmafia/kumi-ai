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
//   连续 3 次暂停并通知创建者。
// - 权限：每次到点重新 authorize 创建者——离开工作空间 / 变成查看者就不跑，暂停并通知（离开的通知工作空间所有者）。
// - 额度：每个工作空间每天最多 AUTOMATION_RUNS_PER_DAY 次（缺省 50，手动「立刻运行一次」也算），最多 AUTOMATIONS_PER_WORKSPACE 个（缺省 100）。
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
const T = {
  sessionName: msg("{title} · {date}"),
  reportName: msg("{title} {date}"),
  prompt: msg(
    "这是定时自动化「{title}」这一次的运行（{when}）。请按下面的要求完成，结果写成给收件人看的简报：先写结论，再写依据的数字。\n\n要求：{instruction}\n\n这是无人值守的定时运行：不要问问题，信息不全时按最合理的理解做并在结果里写明；需要改平台里的设置时照常调用动作，会停下等创建者确认，不要反复尝试。",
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

/** 改（需要编辑权限）。改了计划就按新计划排下一次 */
export async function updateAutomation(ctx: Context, id: string, p: AutomationPatch, o: { now?: number } = {}): Promise<AutomationRecord> {
  const now = o.now ?? schedulerNow();
  const { rec, asset } = await automationOrFail(ctx, id, "edit");
  // 收件人按创建者解析（「我」= 创建者）
  const creator = ctx.userId === rec.createdBy ? ctx : await authorize(rec.createdBy, ctx.workspaceId).catch(() => ctx);
  const c = await checkDraft(creator, {
    title: p.title ?? asset.name,
    instruction: p.instruction ?? rec.instruction,
    schedule: p.schedule ?? rec.schedule,
    recipients: p.recipients ?? rec.recipients,
    saveToLibrary: p.saveToLibrary ?? rec.saveToLibrary,
    writes: p.writes ?? rec.writes,
    endsAt: p.endsAt === undefined ? rec.endsAt : p.endsAt,
    startsAt: rec.startsAt,
  }, now);
  const scheduleChanged = JSON.stringify(c.schedule) !== JSON.stringify(rec.schedule) || c.endsAt !== rec.endsAt;
  const next = scheduleChanged ? c.next : rec.nextRunAt;
  await tx(async () => {
    await repo(Automations).update(
      { id, workspaceId: ctx.workspaceId },
      { instruction: c.instruction, schedule: JSON.stringify(c.schedule), recipients: JSON.stringify(c.recipients), saveToLibrary: c.saveToLibrary ? 1 : 0, writes: c.writes ? 1 : 0, endsAt: c.endsAt, nextRunAt: next, updatedAt: now },
    );
    if (c.title !== asset.name || p.instruction !== undefined || p.schedule !== undefined)
      await repo(Assets).update(
        { id, workspaceId: ctx.workspaceId },
        { name: c.title, description: c.instruction.split("\n")[0].slice(0, 300), summary: JSON.stringify({ trigger: "time", schedule: c.schedule }), updatedAt: now, updatedBy: ctx.userId },
      );
    if (scheduleChanged && rec.status === "active" && next !== null) {
      await removeJob(ctx.workspaceId, AUTOMATION_JOB, id);
      await ensureJob(ctx.workspaceId, AUTOMATION_JOB, id, next, { slot: next });
    }
  });
  await grantRecipients(creator, id, asset.ownerId, c.recipients);
  await audit(ctx, "automation.update", id, { fields: Object.keys(p) });
  return (await loadRow(ctx.workspaceId, id))!;
}

/** 暂停 / 恢复（需要编辑权限）。恢复：创建者要还在、能运行；清掉失败次数与原因，按计划排下一次 */
export async function setAutomationStatus(ctx: Context, id: string, status: "active" | "paused", o: { now?: number } = {}): Promise<AutomationRecord> {
  const now = o.now ?? schedulerNow();
  const { rec } = await automationOrFail(ctx, id, "edit");
  if (status === "active") {
    if (rec.status === "expired") fail(409, "这个自动化已过有效期：改一下有效期再恢复");
    // 创建者离开了 / 只能查看了：能管理它的人恢复时改由自己的身份运行（接管，按自己的权限，不放大）
    const creator = await authorize(rec.createdBy, ctx.workspaceId).catch(() => null);
    let takeover = false;
    if (!creator || creator.role === "viewer") {
      const { asset } = await automationOrFail(ctx, id, "manage").catch(() => ({ asset: null }));
      if (!asset || ctx.userId === rec.createdBy || ctx.role === "viewer") {
        if (!creator) fail(409, "创建者已经离开工作空间：能管理这个自动化的人恢复后，改由他的身份运行");
        fail(409, "创建者现在只能查看：能管理这个自动化的人恢复后，改由他的身份运行");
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

/** 删（需要管理权限：资产彻底删除，清理钩子删定义、运行记录与定时任务） */
export async function deleteAutomation(ctx: Context, id: string): Promise<void> {
  await automationOrFail(ctx, id, "manage");
  await purgeAsset(asUser(ctx), id);
  await audit(ctx, "automation.delete", id, {});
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

// 成员离开：暂停他建的、通知工作空间所有者；从别人的收件人里去掉他
registerMemberRemoved(async (ctx, userId) => {
  const now = schedulerNow();
  for (const r of (await repo(Automations).find({ where: { workspaceId: ctx.workspaceId } })).map(recordOf)) {
    if (r.createdBy === userId) {
      if (r.status === "active") await pause(r, { code: "member_left", message: NOTE.memberLeft }, now, await owners(ctx.workspaceId, userId));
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
  const creator = await authorize(rec.createdBy, ws).catch(() => null);
  if (!creator) {
    await finishRow(row, "skipped", { message: NOTE.memberLeft }, o.now);
    await pause(rec, { code: "member_left", message: NOTE.memberLeft }, o.now, await owners(ws, rec.createdBy));
    return row;
  }
  if (creator.role === "viewer") {
    await finishRow(row, "skipped", { message: NOTE.viewer }, o.now);
    await pause(rec, { code: "viewer", message: NOTE.viewer }, o.now, [rec.createdBy]);
    return row;
  }
  const { runsPerDay } = automationLimits();
  if (!(await consumeDailyQuota(ws, "automation_runs", runsPerDay, o.now))) {
    const note = { message: NOTE.quota, params: { n: runsPerDay } };
    await finishRow(row, "skipped", note, o.now);
    await notifyResult(rec, row, "skipped", note, [rec.createdBy]);
    return row;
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
      await notifyResult(rec, row, "skipped", note, [rec.createdBy]);
      return row;
    }
    const title = await assetName(ws, rec.id);
    const { createSession } = await import("../engine/sessions.ts");
    const name = translate(locale, T.sessionName, { title: title.slice(0, 60), date: localDate(slotAt, rec.timezone) }).slice(0, 120);
    const s = await createSession(asUser(creator), agentId, name, { kind: "automation", approvalMode: "ask" });
    await repo(AutomationRuns).update({ id: row.id }, { sessionId: s.id });
    const text = translate(locale, T.prompt, { title: title.slice(0, 80), when: whenText(rec, slotAt, locale), instruction: rec.instruction });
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
    if (!started) await releaseDailyQuota(ws, "automation_runs", o.now).catch(() => undefined);
  }
  return (await repo(AutomationRuns).findOne({ where: { id: row.id } }))!;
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

/** 摘要：回答的第一段结论（跳过标题、表格、代码块；表格压平后读不成句子），最多 SUMMARY_MAX 字 */
export function summaryOf(text: string): string {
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
  if (!(await finishRow(row, "done", text ? null : { message: NOTE.noAnswer }, now, { summary, cost }))) return;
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
  await notifyResult(rec, done, "done", null, recipients);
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
  await notifyResult(fresh, row, "failed", note, [fresh.createdBy]);
  if (failures >= AUTOMATION_FAILURES_TO_PAUSE && fresh.status === "active")
    await pause(fresh, { code: "failed", message: NOTE.failedPause, params: { n: failures } }, now, [fresh.createdBy]);
}

/** 站内通知：一次运行一条（收件人各一条；创建者的带会话链接） */
async function notifyResult(rec: AutomationRecord, row: Pick<AutomationRunRow, "id" | "slotAt" | "sessionId" | "assetId" | "summary">, status: "done" | "failed" | "skipped", note: BuildNote | null, to: string[]): Promise<void> {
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

/** 立刻运行一次（需要编辑权限；以创建者身份运行，计入每天的额度） */
export async function runAutomationNow(ctx: Context, id: string, o: { now?: number } = {}): Promise<AutomationRunRow> {
  const now = o.now ?? schedulerNow();
  const { rec } = await automationOrFail(ctx, id, "edit");
  if (rec.status !== "active") fail(409, "自动化已暂停：先恢复再运行");
  // 上一次还在跑（15 分钟内开始的；更早的「排队中」是被打断没开起来的，不挡）
  const busy = await repo(AutomationRuns).findOne({ where: { workspaceId: ctx.workspaceId, automationId: id, status: In(["queued", "running"]), createdAt: MoreThan(now - 15 * 60_000) } });
  if (busy) fail(409, "上一次还在运行：等它结束再试");
  await audit(ctx, "automation.run", id, {});
  return fireSlot(rec, now, { manual: true, now });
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
    else await slotRow(rec, d.skipped!, { manual: false, missed: d.missed, now: o.now, status: "missed", note: { message: NOTE.missed } });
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
  const sessionsVisible = ctx.userId === rec.createdBy;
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
    sessionId: sessionsVisible ? r.sessionId : null,
    note: j<BuildNote | null>(r.note, null),
    waiting: !!r.runId && waiting.has(r.runId),
  }));
}

/** 测试用 */
export const _internals = { slotRow, settleRun, pause };
