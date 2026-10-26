/**
 * 「等你处理」· 自动规则准备好的动作（挂起的确认，detached）：同一条规则同一次检查准备的同一种动作合成一件（「暂停 2 个」）。
 * 只给动作所在会话的主人（规则创建者）；过期的不列。推荐 = 准备好的动作；理由 = 规则这次命中了谁；落地页检测里这些活动昨天还在花钱时写「还在花钱」。
 * 允许：逐个走 decideApproval（套餐检查、以点的人身份重新计划、要评审的提交评审）；界面先等 5 秒。
 * 恢复原样：逐个用反向动作按执行前的值做回去（rule-respond.ts restorePrepared），界面同样先等 5 秒。
 */
import { In, MoreThan } from "typeorm";
import { msg } from "../../../shared/i18n/index.ts";
import { deferAction, dt, type DecisionItem } from "../../../shared/decisions.ts";
import { amountText } from "../../../shared/number-text.ts";
import type { TodayItem } from "../../../shared/today.ts";
import { repo } from "../../db/data-source.ts";
import { Actions, HomeToday, OntoRules, Runs, Sessions } from "../../db/entities.ts";
import { fail } from "../../store.ts";
import { registerDecisionSource } from "../registry.ts";
import { json } from "./common.ts";

const DAY = 86_400_000;
const tagOf = (currency: string) => (currency === "CNY" ? "zh-CN" : currency === "JPY" ? "ja-JP" : "en-US");

type Group = { key: string; ruleId: string; runId: string; action: string; actionTitle: string; rows: { id: string; title: string; oid?: string; integration: boolean; createdAt: number; expiresAt: number | null }[]; sessionId: string };

/** 我的会话里还没过期、没处理的规则准备动作，按（规则, 检查, 动作）分组 */
async function myGroups(ctx: { workspaceId: string; userId: string }, now: number): Promise<Group[]> {
  const sessions = await repo(Sessions).find({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, archived: false, updatedAt: MoreThan(now - 7 * DAY) }, select: { id: true }, take: 200 });
  if (!sessions.length) return [];
  const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId: In(sessions.map((s) => s.id)) }, select: { id: true, sessionId: true } });
  if (!runs.length) return [];
  const sessionOf = new Map(runs.map((r) => [r.id, r.sessionId]));
  const rows = await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), detached: 1, status: "awaiting_approval" }, order: { createdAt: "ASC" } });
  const { metaOf } = await import("../../ontology/rule-respond.ts");
  const groups = new Map<string, Group>();
  for (const r of rows) {
    if (r.expiresAt != null && Number(r.expiresAt) <= now) continue;
    const meta = metaOf(r);
    if (!meta || meta.undoOf) continue;
    const key = `${meta.runId}:${meta.action}`;
    const g = groups.get(key) ?? { key, ruleId: meta.ruleId, runId: meta.runId, action: meta.action, actionTitle: meta.actionTitle, rows: [], sessionId: sessionOf.get(r.runId)! };
    const preview = json<{ data?: { ontologyAction?: { integration?: unknown; object?: { _oid?: string } } } } | null>(r.preview, null);
    g.rows.push({ id: r.id, title: meta.title, oid: preview?.data?.ontologyAction?.object?._oid ?? json<{ object?: string }>(r.args, {}).object, integration: !!preview?.data?.ontologyAction?.integration, createdAt: Number(r.createdAt), expiresAt: r.expiresAt == null ? null : Number(r.expiresAt) });
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** 落地页检测（首页「今天」site）里这些活动昨天的花费合计 */
async function spendOf(ctx: { workspaceId: string; userId: string }, oids: string[]): Promise<{ amount: number; currency: string } | null> {
  const row = await repo(HomeToday).findOne({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId }, select: { workspaceId: true, items: true } });
  let amount = 0;
  let currency = "";
  for (const it of json<TodayItem[]>(row?.items, [])) {
    if (it.data.kind !== "site") continue;
    for (const o of it.data.objects) if (oids.includes(o.oid) && o.spend > 0) amount += o.spend;
    currency ||= it.data.currency ?? "";
  }
  return amount > 0 && currency ? { amount, currency } : null;
}

registerDecisionSource({
  kind: "rule_action",
  async list(ctx, now) {
    if (ctx.role === "viewer") return [];
    const groups = await myGroups(ctx, now);
    if (!groups.length) return [];
    const rules = new Map((await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, id: In([...new Set(groups.map((g) => g.ruleId))]) }, select: { id: true, title: true } })).map((r) => [r.id, r.title]));
    const { entitlements } = await import("../../billing/subscriptions.ts");
    const canWrite = (await entitlements(ctx.workspaceId)).writeActions;
    const out: DecisionItem[] = [];
    for (const g of groups) {
      const n = g.rows.length;
      const names = { names: g.rows.map((r) => r.title) };
      const rule = rules.get(g.ruleId) ?? "";
      const spend = await spendOf(ctx, g.rows.map((r) => r.oid ?? "").filter(Boolean));
      const expires = g.rows.map((r) => r.expiresAt).filter((x): x is number => x !== null);
      const blocked = g.rows.some((r) => r.integration) && !canWrite;
      const reason = spend
        ? dt(msg("decisions::自动规则「{rule}」这次命中了 {n} 个，Kumi 准备好了「{action}」；这些活动昨天合计花了 {amount}"), { rule, n, action: g.actionTitle, amount: amountText(spend.amount, spend.currency, tagOf(spend.currency)) })
        : dt(msg("decisions::自动规则「{rule}」这次命中了 {n} 个，Kumi 准备好了「{action}」"), { rule, n, action: g.actionTitle });
      out.push({
        id: `rule_action:${g.key}`,
        kind: "rule_action",
        urgency: "blocking",
        title: dt(msg("decisions::{action} {n} 个：{names}"), { action: g.actionTitle, n }, names),
        blocker: dt(msg("decisions::自动规则「{rule}」准备好的"), { rule }),
        since: Math.min(...g.rows.map((r) => r.createdAt)),
        ...(expires.length ? { expiresAt: Math.min(...expires) } : {}),
        ...(spend ? { hot: dt(msg("decisions::还在花钱：昨天 {amount}"), { amount: amountText(spend.amount, spend.currency, tagOf(spend.currency)) }) } : {}),
        score: 90,
        recommendation: blocked
          ? { text: dt(msg("decisions::{action}要升级套餐（写回广告平台）"), { action: g.actionTitle }), reason, actionId: "plan" }
          : { text: dt(msg("decisions::{action} {names}"), { action: g.actionTitle }, names), reason, source: dt(msg("decisions::自动规则 · {rule}"), { rule }), actionId: "approve" },
        actions: blocked
          ? [{ id: "plan", label: dt(msg("decisions::看套餐")), undo: "none", open: { name: "settings", tab: "billing" } }, { id: "reject", label: dt(msg("decisions::不做")), undo: "none" }, deferAction()]
          : [{ id: "approve", label: dt(msg("decisions::{action}这 {n} 个"), { action: g.actionTitle, n }), undo: "delay" }, { id: "reject", label: dt(msg("decisions::不做")), undo: "none" }, deferAction()],
        link: { name: "chat", sessionId: g.sessionId },
      });
    }
    return out;
  },
  async decide(ctx, { item, action, now }) {
    const g = (await myGroups(ctx, now)).find((x) => `rule_action:${x.key}` === item.id);
    if (!g) fail(409, "这件事已经处理过了，或者已经不需要你定了");
    const { decideApproval } = await import("../../engine/approval.ts");
    if (action.id === "reject") {
      for (const r of g!.rows) await decideApproval(ctx, r.id, false, "").catch(() => undefined);
      return { done: dt(msg("decisions::没有{action}，这 {n} 个照旧"), { action: g!.actionTitle, n: g!.rows.length }) };
    }
    const ok: string[] = [];
    const failed: string[] = [];
    for (const r of g!.rows) {
      try {
        await decideApproval(ctx, r.id, true);
        const row = await repo(Actions).findOneBy({ id: r.id, workspaceId: ctx.workspaceId });
        const st = json<{ outcome?: { status?: string } }>(row?.result, {}).outcome?.status;
        if (st === "done") ok.push(r.id);
        else failed.push(r.id);
      } catch (e) {
        // 第一个就被拦下（套餐、权限）：什么都没做，原样报错，这件事还在
        if (!ok.length && !failed.length) throw e;
        failed.push(r.id);
      }
    }
    if (!ok.length) return { done: dt(msg("decisions::没有做成：去会话里看原因")), link: item.link };
    const done = failed.length ? dt(msg("decisions::{ok} 个已{action}，{failed} 个没成，去会话里看原因"), { ok: ok.length, failed: failed.length, action: g!.actionTitle }) : dt(msg("decisions::已{action} {n} 个"), { action: g!.actionTitle, n: ok.length });
    return { done, revert: { label: dt(msg("decisions::恢复原样")), data: { actionIds: ok } } };
  },
  async revert(ctx, { data }) {
    const { restorePrepared } = await import("../../ontology/rule-respond.ts");
    const ids = ((data as { actionIds?: string[] })?.actionIds ?? []).slice(0, 50);
    let n = 0;
    let title = "";
    for (const id of ids) {
      const r = await restorePrepared(ctx, id);
      title = r.title;
      n++;
    }
    return { done: dt(msg("decisions::已恢复原样：{action} {n} 个"), { action: title, n }) };
  },
});
