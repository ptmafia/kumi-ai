// 自动化的统一列表与详情（设计 docs/superpowers/specs/2026-10-15-automations-design.md）：按时间的（server/automations/service.ts）
// 与按条件的（本体自动规则，server/ontology/rules.ts）放在一起呈现与操作。按条件的操作一律调规则自己的服务函数（与 /api/ontology/rules 同一套），
// 不改规则的语义。
//   GET    /api/automations                 列表 + 计数（全部 / 我建的 / 运行中 / 已暂停）+ 工作空间所有者的「需要处理」（attention）
//   GET    /api/automations/:id             详情（按时间：定义 + 最近运行；按条件：规则 + 运行记录）；「需要处理」里的给所有者只有元信息（restricted）
//   POST   /api/automations/:id/pause | resume | run   暂停 / 恢复 / 立刻运行一次（按条件：立刻检查一次）；run 被跳过时如实返回 skipped + 原因；
//                                                     run 只有运行身份本人或工作空间所有者（带 { takeover: true }：先接管再运行）
//   POST   /api/automations/:id/takeover    接管（按时间的：改由自己的身份运行）
//   PATCH  /api/automations/:id             改按时间的（名字、要求、计划、收件人、存资产库、有效期）
//   DELETE /api/automations/:id
import type { IncomingMessage, ServerResponse } from "node:http";
import { In } from "typeorm";
import { z } from "zod";
import { fail, parse, requireInteractive, type Context } from "../store";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import { repo } from "../db/data-source.ts";
import { AutomationRuns, Automations, OntoRuleRuns, OntoRules, Users } from "../db/entities.ts";
import { listAssets } from "../assets/repo";
import { atLeast, type Level } from "../assets/acl";
import { sharingOf } from "../assets/repo";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import { ruleConditionText, ruleSentence, type RuleRunDetail } from "../../shared/ontology/rules.ts";
import type { AutomationAttention, AutomationCounts, AutomationDetail, AutomationList, AutomationListItem, AutomationRestricted, AutomationRunBrief } from "../../shared/automations.ts";
import {
  automationOrFail,
  deleteAutomation,
  noteCode,
  orphanAutomations,
  ownerMayHandle,
  recordOf,
  runAutomationNow,
  runViews,
  reconcileRuns,
  setAutomationStatus,
  takeoverAutomation,
  updateAutomation,
  type AutomationRecord,
} from "./service.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const j = <T>(s: string | null | undefined, d: T): T => {
  if (!s) return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};
const isRule = (id: string) => id.startsWith("rule_");
const isOwner = (ctx: Context) => ctx.role === "owner" && !ctx.apiKeyId;

async function names(ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await repo(Users).find({ where: { id: In(list) }, select: { id: true, name: true, email: true } });
  return new Map(rows.map((u) => [u.id, u.name || u.email || ""]));
}

// ---------------------------------------------------------------- 按时间

async function timeItems(ctx: Context): Promise<AutomationListItem[]> {
  const assets = await listAssets(asUser(ctx), { kinds: ["automation"] });
  if (!assets.length) return [];
  await reconcileRuns(ctx.workspaceId).catch(() => undefined);
  const rows = new Map((await repo(Automations).find({ where: { workspaceId: ctx.workspaceId, id: In(assets.map((a) => a.id)) } })).map((r) => [r.id, recordOf(r)]));
  const runs = await repo(AutomationRuns).find({ where: { workspaceId: ctx.workspaceId, automationId: In([...rows.keys()].concat("-")) }, order: { slotAt: "DESC" }, take: 1000 });
  const lastOf = new Map<string, (typeof runs)[number]>();
  for (const r of runs) if (!lastOf.has(r.automationId)) lastOf.set(r.automationId, r);
  const people = await names([...rows.values()].map((r) => r.createdBy));
  const out: AutomationListItem[] = [];
  for (const a of assets) {
    const rec = rows.get(a.id);
    if (!rec) continue;
    out.push(timeItem(ctx, rec, a.name, a.permission, lastOf.get(a.id) ?? null, people.get(rec.createdBy) ?? ""));
  }
  return out;
}

function timeItem(ctx: Context, rec: AutomationRecord, title: string, permission: Level, last: { slotAt: number; status: string; summary: string | null; note: string | null; finishedAt: number | null } | null, createdByName: string): AutomationListItem {
  return {
    id: rec.id,
    trigger: "time",
    title,
    description: rec.instruction.split("\n")[0].slice(0, 300),
    status: rec.status,
    pausedReason: rec.pausedReason,
    schedule: rec.schedule,
    timezone: rec.timezone,
    nextAt: rec.status === "active" ? rec.nextRunAt : null,
    last: last ? { at: Number(last.slotAt), status: last.status as AutomationRunBrief["status"], summary: last.summary ?? "", note: j<BuildNote | null>(last.note, null) } : null,
    createdBy: rec.createdBy,
    createdByName,
    mine: rec.createdBy === ctx.userId,
    canManage: atLeast(permission, "edit"),
    runNow: !atLeast(permission, "edit") ? "none" : rec.createdBy === ctx.userId ? "self" : isOwner(ctx) ? "takeover" : "none",
    recipients: rec.recipients.length,
  };
}

// ---------------------------------------------------------------- 按条件（本体自动规则）

type RuleEnv = { level: Level; name: string; tz: string; catalog: import("../../shared/ontology/rules.ts").ReadableCatalog | null };

async function ruleEnvs(ctx: Context, ontologyIds: string[]): Promise<Map<string, RuleEnv | null>> {
  const { ontologyAccess } = await import("../ontology/rules.ts");
  const { loadRuntime, unitOf } = await import("../ontology/runtime.ts");
  const out = new Map<string, RuleEnv | null>();
  for (const id of new Set(ontologyIds)) {
    const access = await ontologyAccess(asUser(ctx), id).catch(() => null);
    if (!access) {
      out.set(id, null);
      continue;
    }
    const rt = await loadRuntime(asUser(ctx), { ids: [id] }).catch(() => null);
    const u = rt ? unitOf(rt, id) : null;
    out.set(id, { level: access.level, name: access.asset.name, tz: access.tz, catalog: u ? { def: u.def, core: u.layer === "scenario" ? (rt!.core?.def ?? null) : null } : null });
  }
  return out;
}

/** 看得到的规则：能看到本体，并且是自己建的、提醒自己的（关注 / 通知名单里有自己）或自己能编辑这个本体（与规则抽屉的分组同一口径） */
async function conditionItems(ctx: Context, locale: Locale, only?: string): Promise<{ items: AutomationListItem[]; rules: Map<string, import("../ontology/rules.ts").RuleRecord> }> {
  const { ruleRecordOf } = await import("../ontology/rules.ts");
  const rows = (await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, ...(only ? { id: only } : {}) }, order: { createdAt: "ASC" } })).map(ruleRecordOf);
  const rules = new Map(rows.map((r) => [r.id, r]));
  if (!rows.length) return { items: [], rules };
  const envs = await ruleEnvs(ctx, rows.map((r) => r.ontologyId));
  const runs = await repo(OntoRuleRuns).find({ where: { workspaceId: ctx.workspaceId, ruleId: In(rows.map((r) => r.id)) }, order: { at: "DESC" }, take: 2000 });
  const lastOf = new Map<string, (typeof runs)[number]>();
  for (const r of runs) if (!lastOf.has(r.ruleId)) lastOf.set(r.ruleId, r);
  const people = await names(rows.flatMap((r) => [r.createdBy, ...r.then.flatMap((t) => ("notify" in t ? t.notify : []))]));
  const items: AutomationListItem[] = [];
  for (const r of rows) {
    const env = envs.get(r.ontologyId);
    if (!env) continue;
    const mine = r.createdBy === ctx.userId;
    const editor = atLeast(env.level, "edit");
    const forMe = r.followers.includes(ctx.userId) || r.then.some((t) => "notify" in t && t.notify.includes(ctx.userId));
    if (!mine && !editor && !forMe) continue;
    const last = lastOf.get(r.id);
    const d = last ? j<RuleRunDetail | null>(last.fired, null) : null;
    let sentence = r.title;
    try {
      if (env.catalog) sentence = ruleSentence(r, env.catalog, locale, { user: (id) => people.get(id), ...(mine ? {} : { creator: people.get(r.createdBy) }) });
    } catch {
      /* 句子拼不出来时用标题 */
    }
    // 句子开头的「每天 09:00 检查：」和时间那一列重复：去掉（三种语言都是「检查时间 + 冒号」开头）
    const condition = ruleConditionText(sentence);
    items.push({
      id: r.id,
      trigger: "condition",
      title: r.title,
      description: condition ? condition.charAt(0).toUpperCase() + condition.slice(1) : sentence,
      status: r.status,
      pausedReason: r.pausedReason,
      check: r.check,
      timezone: env.tz,
      ontologyId: r.ontologyId,
      ontologyName: env.name,
      nextAt: r.status === "active" ? r.nextCheckAt : r.status === "snoozed" ? r.snoozedUntil : null,
      last: last ? { at: Number(last.at), status: last.status as AutomationRunBrief["status"], count: d?.count ?? 0, note: j<BuildNote | null>(last.error, null) ?? d?.notes?.[0] ?? null } : null,
      createdBy: r.createdBy,
      createdByName: people.get(r.createdBy) ?? "",
      mine,
      canManage: mine || editor,
      // 立刻检查：运行身份本人；工作空间所有者（能编辑这个本体）先接管再检查
      runNow: mine ? "self" : editor && isOwner(ctx) ? "takeover" : "none",
    });
  }
  return { items, rules };
}

// ---------------------------------------------------------------- 列表 / 详情

const counts = (items: AutomationListItem[]): AutomationCounts => ({
  all: items.length,
  mine: items.filter((x) => x.mine).length,
  active: items.filter((x) => x.status === "active" || x.status === "snoozed").length,
  paused: items.filter((x) => x.status === "paused" || x.status === "expired").length,
});

export async function listAutomations(ctx: Context, locale: Locale): Promise<AutomationList> {
  const [time, cond] = await Promise.all([timeItems(ctx), conditionItems(ctx, locale)]);
  // 最近动过的在前：按时间的按创建顺序（资产列表的顺序），按条件的接在后面；前端再按状态分组
  const items = [...time, ...cond.items];
  const attention = await attentionItems(ctx, new Set(time.map((x) => x.id)));
  return { items, counts: counts(items), ...(attention.length ? { attention } : {}) };
}

/** 工作空间所有者的「需要处理」：看不到、也没人能运行的暂停自动化（只有元信息） */
async function attentionItems(ctx: Context, visible: Set<string>): Promise<AutomationAttention[]> {
  const rows = await orphanAutomations(ctx, visible);
  if (!rows.length) return [];
  const people = await names(rows.map((r) => r.createdBy));
  return rows.map((r) => ({ ...r, createdByName: people.get(r.createdBy) ?? "" }));
}

/** 侧栏数量（与列表的「全部」同一口径，不拼句子） */
export async function automationsTotal(ctx: Context): Promise<number> {
  const assets = await listAssets(asUser(ctx), { kinds: ["automation"] }).catch(() => []);
  const { ruleRecordOf } = await import("../ontology/rules.ts");
  const rows = (await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId } })).map(ruleRecordOf);
  if (!rows.length) return assets.length;
  const { ontologyAccess } = await import("../ontology/rules.ts");
  const levels = new Map<string, Level | null>();
  for (const id of new Set(rows.map((r) => r.ontologyId))) levels.set(id, (await ontologyAccess(asUser(ctx), id).catch(() => null))?.level ?? null);
  const n = rows.filter((r) => {
    const l = levels.get(r.ontologyId);
    if (!l) return false;
    return r.createdBy === ctx.userId || atLeast(l, "edit") || r.followers.includes(ctx.userId) || r.then.some((t) => "notify" in t && t.notify.includes(ctx.userId));
  }).length;
  return assets.length + n;
}

export async function automationDetail(ctx: Context, id: string, locale: Locale): Promise<AutomationDetail> {
  if (isRule(id)) {
    const { items } = await conditionItems(ctx, locale, id);
    if (!items.length) fail(404, "没有这个自动化");
    const { ruleRuns } = await import("../ontology/rule-routes.ts");
    return { ...items[0], ruleRuns: (await ruleRuns(ctx, id)).runs };
  }
  const { rec, asset } = await automationOrFail(ctx, id, "view");
  const runs = await runViews(ctx, rec);
  const last = runs[0] ? { slotAt: runs[0].slotAt, status: runs[0].status, summary: runs[0].summary, note: runs[0].note ? JSON.stringify(runs[0].note) : null, finishedAt: runs[0].finishedAt } : null;
  const people = await names([rec.createdBy, ...rec.recipients]);
  const sharing = atLeast(asset.permission, "manage") ? await sharingOf(asUser(ctx), id).catch(() => null) : null;
  return {
    ...timeItem(ctx, rec, asset.name, asset.permission, last, people.get(rec.createdBy) ?? ""),
    def: {
      title: asset.name,
      instruction: rec.instruction,
      schedule: rec.schedule,
      timezone: rec.timezone,
      recipients: rec.recipients,
      recipientNames: rec.recipients.map((u) => ({ id: u, name: people.get(u) ?? "" })),
      saveToLibrary: rec.saveToLibrary,
      writes: rec.writes,
      startsAt: rec.startsAt,
      endsAt: rec.endsAt,
    },
    runs,
    visibility: asset.visibility as AutomationDetail["visibility"],
    ...(sharing ? { sharedWith: sharing.grants.length } : {}),
    canShare: atLeast(asset.permission, "manage"),
  };
}

/** 详情；「需要处理」里的给工作空间所有者只有元信息（接管前看不到每次做什么） */
async function detailOrRestricted(ctx: Context, id: string, locale: Locale): Promise<AutomationDetail | AutomationRestricted> {
  try {
    return await automationDetail(ctx, id, locale);
  } catch (e) {
    if (!isRule(id) && (e as { status?: number })?.status === 404 && (await ownerMayHandle(ctx, id))) return restricted(ctx, id);
    throw e;
  }
}

async function restricted(ctx: Context, id: string): Promise<AutomationRestricted> {
  const item = (await attentionItems(ctx, new Set())).find((x) => x.id === id);
  if (!item) fail(404, "没有这个自动化");
  return { ...item!, trigger: "time", status: "paused", restricted: true };
}

const runBody = z.object({ takeover: z.boolean().optional() }).strict();

const patchBody = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    instruction: z.string().trim().min(1).max(4000).optional(),
    schedule: z.object({ freq: z.enum(["daily", "weekly", "monthly"]), days: z.array(z.number().int()).max(31).optional(), time: z.string().max(5) }).optional(),
    recipients: z.array(z.string().max(200)).max(50).optional(),
    saveToLibrary: z.boolean().optional(),
    endsAt: z.union([z.string().max(10), z.null()]).optional(),
  })
  .strict();

export async function handleAutomationsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, locale: Locale, h: Helpers): Promise<boolean> {
  if (parts.length === 1 && method === "GET") {
    h.send(res, await listAutomations(ctx, locale));
    return true;
  }
  const id = parts[1];
  if (!id) return false;
  if (parts.length === 2 && method === "GET") {
    h.send(res, await detailOrRestricted(ctx, id, locale));
    return true;
  }
  if (parts.length === 3 && method === "POST" && parts[2] === "takeover") {
    requireInteractive(ctx);
    if (isRule(id)) fail(400, "自动规则在本体的「自动规则」里接管");
    const r = await takeoverAutomation(ctx, id);
    h.send(res, { id: r.id, status: r.status, nextAt: r.status === "active" ? r.nextRunAt : null });
    return true;
  }
  if (parts.length === 3 && method === "POST" && ["pause", "resume", "run"].includes(parts[2])) {
    requireInteractive(ctx);
    // 立刻运行 / 检查：工作空间所有者不是运行身份时带 { takeover: true }（界面先确认「之后以你的身份运行」）
    const takeover = parts[2] === "run" ? parse(runBody, (await h.json(req, 2_000).catch(() => null)) ?? {}).takeover === true : false;
    if (isRule(id)) {
      const R = await import("../ontology/rules.ts");
      const r = parts[2] === "run" ? await R.checkRuleNow(asUser(ctx), id, { takeover }) : await R.setRuleStatus(asUser(ctx), id, parts[2] === "pause" ? "paused" : "active");
      h.send(res, { id: r.id, status: r.status, nextAt: r.status === "active" ? r.nextCheckAt : null });
      return true;
    }
    if (parts[2] === "run") {
      const run = await runAutomationNow(ctx, id, { takeover });
      // 没跑成（额度用完、积分不足、没能开始…）如实返回原因码与一句人话（稳定性审查 M10）
      const note = j<BuildNote | null>(run.note, null);
      const off = run.status === "skipped" || run.status === "failed";
      h.send(res, { id, runId: run.id, status: run.status, ...(off && note ? { reason: noteCode(note), message: translate(locale, note.message, note.params as never) } : {}) });
      return true;
    }
    const r = await setAutomationStatus(ctx, id, parts[2] === "pause" ? "paused" : "active");
    h.send(res, { id: r.id, status: r.status, nextAt: r.status === "active" ? r.nextRunAt : null });
    return true;
  }
  if (parts.length === 2 && method === "PATCH") {
    requireInteractive(ctx);
    if (isRule(id)) fail(400, "自动规则在对话里修改");
    const b = parse(patchBody, await h.json(req, 20_000));
    const r = await updateAutomation(ctx, id, b);
    h.send(res, { id: r.id, status: r.status, nextAt: r.nextRunAt });
    return true;
  }
  if (parts.length === 2 && method === "DELETE") {
    requireInteractive(ctx);
    if (isRule(id)) await (await import("../ontology/rules.ts")).deleteRule(asUser(ctx), id);
    else await deleteAutomation(ctx, id);
    h.send(res, { ok: true });
    return true;
  }
  return false;
}
