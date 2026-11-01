// 自动规则的抽屉与关得掉（本体 P1 设计 §4.7；计划 N7）：概览「管理 → 自动规则」抽屉、通知上的「静默 7 天」「不再提醒我」、
// 会话页头的「暂停这条规则」都走这里。建规则只从对话来（rule-tools.ts），这里没有「新建」。
//   GET    /api/ontology/:id/rules                  抽屉：我建的 / 提醒我的 / 其他人的（编辑者）+ 本月计数
//   PATCH  /api/ontology/rules/:ruleId              { status?, snooze?: { days, self? }, numbers?, follow?, mute? }
//   DELETE /api/ontology/rules/:ruleId
//   POST   /api/ontology/rules/:ruleId/copy | takeover | renew | start-auto（开始自动执行：结束试运行）
//   GET    /api/ontology/rules/:ruleId/runs         运行记录（最近 30 次）
import type { IncomingMessage, ServerResponse } from "node:http";
import { In } from "typeorm";
import { z } from "zod";
import { fail, parse, requireInteractive, type Context } from "../store";
import type { Locale } from "../../shared/i18n/index.ts";
import { atLeast } from "../assets/acl";
import { repo } from "../db/data-source.ts";
import { OntoRuleRuns, Users } from "../db/entities.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import {
  applyRuleNumbers,
  isRuleActionEntry,
  ruleInTrial,
  sameRuleAction,
  type RuleThen,
  ruleKnobs,
  ruleSentence,
  type ReadableCatalog,
  type RuleListItem,
  type RuleRunDetail,
  type RuleRunView,
  type RulesOverview,
  type AutomationInfo,
  type RuleRunAction,
} from "../../shared/ontology/rules.ts";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import { boundAgents } from "./defs.ts";
import { loadRuntime, unitOf } from "./runtime.ts";
import { copyRule, deleteRule, getRule, ontologyAccess, renewRule, rulesOf, setRuleFollow, setRuleStatus, snoozeRule, startRuleAuto, takeoverRule, updateRule, type RuleRecord } from "./rules.ts";
import { schedulerNow } from "../engine/scheduler.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const json = <T>(s: string | null | undefined, d: T): T => {
  if (!s) return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};
const monthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

async function catalogOf(ctx: Context, ontologyId: string): Promise<ReadableCatalog | null> {
  const rt = await loadRuntime(asUser(ctx), { ids: [ontologyId] }).catch(() => null);
  const u = rt ? unitOf(rt, ontologyId) : null;
  return u ? { def: u.def, core: u.layer === "scenario" ? (rt!.core?.def ?? null) : null } : null;
}

async function names(ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await repo(Users).find({ where: { id: In(list) }, select: { id: true, name: true, email: true } });
  return new Map(rows.map((u) => [u.id, u.name || u.email || u.id]));
}

/** 抽屉：看得到本体的人都能打开；只列和自己有关的（我建的、提醒我的），编辑者另有其他人的 */
export async function rulesOverview(ctx: Context, ontologyRef: string, locale: Locale): Promise<RulesOverview> {
  const access = await ontologyAccess(ctx, ontologyRef);
  const editor = atLeast(access.level, "edit");
  const all = await rulesOf(ctx.workspaceId, access.ontologyId);
  const now = schedulerNow();
  const cat = all.length ? await catalogOf(ctx, access.ontologyId) : null;
  const runs = all.length ? await repo(OntoRuleRuns).find({ where: { workspaceId: ctx.workspaceId, ruleId: In(all.map((r) => r.id)) }, order: { at: "DESC" } }) : [];
  const agents = new Map((await boundAgents(asUser(ctx), [access.ontologyId]).catch(() => [])).map((a) => [a.id, a.name]));
  // 「在会话里修改」交给 Kumi（单一主助手 S1-4：不依赖绑定了这个本体的 Agent）；规则请 Kumi 分析时句子里写 Kumi
  const { kumiAgentId, KUMI_NAME } = await import("../engine/kumi.ts");
  const kumi = await kumiAgentId(ctx).catch(() => null);
  if (kumi) agents.set(kumi, KUMI_NAME);
  const people = await names([...all.map((r) => r.createdBy), ...all.flatMap((r) => r.then.flatMap((t) => ("notify" in t ? t.notify : [])))]);
  const today = dateInZone(now, access.tz);
  const start = monthStart(now);
  const out: RuleListItem[] = [];
  for (const r of all) {
    const mine = r.createdBy === ctx.userId;
    const mineRuns = runs.filter((x) => x.ruleId === r.id);
    const notifiedMe = mineRuns.some((x) => (json<RuleRunDetail | null>(x.fired, null)?.recipients ?? {})[ctx.userId]) || r.followers.includes(ctx.userId) || r.muted.includes(ctx.userId) || r.then.some((t) => "notify" in t && t.notify.includes(ctx.userId));
    const group: RuleListItem["group"] | null = mine ? "mine" : notifiedMe ? "forMe" : editor ? "others" : null;
    if (!group) continue;
    const month = { notified: 0, agentRuns: 0, agentCost: 0, actions: 0 };
    let todayFired = 0;
    // 试运行：保留的运行记录里「本来会自动执行」的对象数——只算现在这组动作与参数的（改了参数重新试运行后，旧的不算）
    const trialActions = r.then.filter((t): t is Extract<RuleThen, { action: string }> => "action" in t && t.mode === "auto" && t.trial === true);
    let wouldAuto = 0;
    for (const x of mineRuns) {
      wouldAuto += json<RuleRunAction[]>(x.actions, []).filter((a) => isRuleActionEntry(a) && a.trial === true && trialActions.some((t) => sameRuleAction(t, a))).length;
      const d = json<RuleRunDetail | null>(x.fired, null);
      const count = d?.count ?? 0;
      if (Number(x.at) >= start) {
        month.notified += count > 0 ? 1 : 0;
        if (x.sessionId && json<RuleRunAction[]>(x.actions, []).some((a) => "analysis" in a)) month.agentRuns++;
        month.agentCost += Number(x.cost ?? 0);
        month.actions += json<RuleRunAction[]>(x.actions, []).filter((a) => isRuleActionEntry(a) && a.status === "done").length;
      }
      if (count > 0 && dateInZone(Number(x.at), access.tz) === today) todayFired++;
    }
    const sentence = cat ? ruleSentence(r, cat, locale, { user: (id) => people.get(id), agent: (id) => agents.get(id), ...(mine ? {} : { creator: people.get(r.createdBy) }) }) : r.title;
    const notifyOnly = r.then.every((t) => "notify" in t);
    out.push({
      id: r.id,
      ontologyId: r.ontologyId,
      title: r.title,
      sentence,
      status: r.status,
      snoozedUntil: r.snoozedUntil,
      expiresAt: r.expiresAt,
      pausedReason: r.pausedReason,
      createdBy: r.createdBy,
      createdByName: people.get(r.createdBy) ?? "",
      group,
      canManage: mine || editor,
      canTakeover: editor && !mine,
      following: r.followers.includes(ctx.userId),
      muted: r.muted.includes(ctx.userId),
      mySnoozeUntil: (r.snoozes[ctx.userId] ?? 0) > now ? r.snoozes[ctx.userId] : null,
      notifyOnly,
      hasAuto: r.then.some((t) => "action" in t && t.mode === "auto"),
      trial: ruleInTrial(r.then) ? { wouldAuto } : null,
      limits: r.limits,
      updatedAt: r.updatedAt,
      knobs: cat && (mine || editor) ? ruleKnobs(r, cat, locale) : [],
      month: { ...month, agentCost: Math.round(month.agentCost * 100) / 100 },
      todayFired,
      lastRunAt: mineRuns[0] ? Number(mineRuns[0].at) : null,
    });
  }
  return { rules: out, editAgent: kumi ? { id: kumi, name: KUMI_NAME } : null };
}

/** 运行记录（最近 30 次）：看得到这条规则的人 */
export async function ruleRuns(ctx: Context, ruleId: string): Promise<{ runs: RuleRunView[] }> {
  const r = await getRule(asUser(ctx), ruleId);
  const rows = await repo(OntoRuleRuns).find({ where: { workspaceId: ctx.workspaceId, ruleId: r.id }, order: { at: "DESC", id: "DESC" }, take: 30 });
  return {
    runs: rows.map((x) => {
      const d = json<RuleRunDetail | null>(x.fired, null);
      const acts = json<RuleRunAction[]>(x.actions, []).filter(isRuleActionEntry);
      const objects = (d?.objects ?? []).slice(0, 20).map((o) => ({ oid: o.oid, title: o.title }));
      return {
        id: x.id,
        at: Number(x.at),
        status: x.status as RuleRunView["status"],
        hits: Number(x.hits),
        count: d?.count ?? 0,
        objects,
        more: Math.max(0, (d?.count ?? 0) - objects.length),
        baseline: !!d?.baseline,
        notes: d?.notes ?? [],
        error: json<BuildNote | null>(x.error, null),
        recipients: Object.keys(d?.recipients ?? {}).length,
        sessionId: x.sessionId,
        reviewIds: json<string[]>(x.reviewIds, []),
        actions: acts.map((a) => ({ title: a.title, actionTitle: a.actionTitle, status: a.status, ...(a.trial ? { trial: true as const } : {}) })),
        cost: x.cost === null ? null : Number(x.cost),
      };
    }),
  };
}

/** 抽屉、通知、会话页头上的一次改动 */
const patchBody = z
  .object({
    status: z.enum(["active", "paused"]).optional(),
    snooze: z.object({ days: z.number().int().min(0).max(90), self: z.boolean().optional() }).strict().optional(),
    numbers: z.record(z.string().max(20), z.union([z.number(), z.string().max(10)])).optional(),
    follow: z.boolean().optional(),
    mute: z.boolean().optional(),
  })
  .strict();

export async function patchRule(ctx: Context, ruleId: string, b: z.infer<typeof patchBody>): Promise<RuleRecord> {
  let r: RuleRecord | null = null;
  if (b.numbers && Object.keys(b.numbers).length) {
    const rule = await getRule(asUser(ctx), ruleId);
    const cat = await catalogOf(ctx, rule.ontologyId);
    if (!cat) fail(409, "这个本体还没发布，不能改自动规则");
    let next;
    try {
      next = applyRuleNumbers(rule, cat!, b.numbers);
    } catch {
      fail(400, "数字不对：阈值要写数字，检查时间写成 HH:mm（例如 09:00）");
    }
    r = await updateRule(asUser(ctx), ruleId, { when: next!.when, check: next!.check });
  }
  if (b.status) r = await setRuleStatus(asUser(ctx), ruleId, b.status);
  // 不写 self（通知上的「静默 7 天」）：创建者静默整条，其他收件人只静默自己
  if (b.snooze) r = await snoozeRule(asUser(ctx), ruleId, b.snooze.days, { self: b.snooze.self ?? (await getRule(asUser(ctx), ruleId)).createdBy !== ctx.userId });
  if (b.follow !== undefined || b.mute !== undefined) r = await setRuleFollow(asUser(ctx), ruleId, { follow: b.follow, mute: b.mute });
  return r ?? (await getRule(asUser(ctx), ruleId));
}

/** automation 会话的页头：哪条规则、这次为什么（最近一次带这个会话的运行记录） */
export async function automationInfo(ctx: Context, sessionId: string, ruleIdHint?: string): Promise<AutomationInfo | null> {
  const run = await repo(OntoRuleRuns).findOne({ where: { workspaceId: ctx.workspaceId, sessionId }, order: { at: "DESC" } });
  const ruleId = run?.ruleId ?? ruleIdHint;
  if (!ruleId) return null;
  let rule: RuleRecord;
  try {
    rule = await getRule(asUser(ctx), ruleId);
  } catch {
    return null;
  }
  const d = run ? json<RuleRunDetail | null>(run.fired, null) : null;
  const access = await ontologyAccess(ctx, rule.ontologyId).catch(() => null);
  const why = d && d.count ? { count: d.count, titles: d.objects.slice(0, 3).map((o) => o.title) } : null;
  return { ruleId: rule.id, ontologyId: rule.ontologyId, title: rule.title, status: rule.status, canManage: rule.createdBy === ctx.userId || (!!access && atLeast(access.level, "edit")), why };
}

export async function handleRulesApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, locale: Locale, h: Helpers): Promise<boolean> {
  // /ontology/:id/rules
  if (parts.length === 3 && parts[2] === "rules" && parts[1] !== "rules" && method === "GET") {
    h.send(res, await rulesOverview(ctx, parts[1], locale));
    return true;
  }
  if (parts[1] !== "rules" || !parts[2]) return false;
  const ruleId = parts[2];
  if (parts.length === 3 && method === "PATCH") {
    requireInteractive(ctx);
    const b = parse(patchBody, await h.json(req, 5_000));
    const r = await patchRule(ctx, ruleId, b);
    h.send(res, { id: r.id, status: r.status, snoozedUntil: r.snoozedUntil });
    return true;
  }
  if (parts.length === 3 && method === "DELETE") {
    requireInteractive(ctx);
    await deleteRule(asUser(ctx), ruleId);
    h.send(res, { ok: true });
    return true;
  }
  if (parts.length === 4 && method === "POST" && ["copy", "takeover", "renew", "start-auto"].includes(parts[3])) {
    requireInteractive(ctx);
    const body = parts[3] === "start-auto" ? ((await h.json(req, 1_000).catch(() => null)) as { updatedAt?: unknown } | null) : null;
    const expectedUpdatedAt = typeof body?.updatedAt === "number" ? body.updatedAt : undefined;
    const fn = parts[3] === "copy" ? copyRule : parts[3] === "takeover" ? takeoverRule : parts[3] === "start-auto" ? (c: Context, rid: string) => startRuleAuto(c, rid, { expectedUpdatedAt }) : renewRule;
    const r = await fn(asUser(ctx), ruleId);
    h.send(res, { id: r.id, status: r.status, expiresAt: r.expiresAt });
    return true;
  }
  if (parts.length === 4 && parts[3] === "runs" && method === "GET") {
    h.send(res, await ruleRuns(ctx, ruleId));
    return true;
  }
  return false;
}
