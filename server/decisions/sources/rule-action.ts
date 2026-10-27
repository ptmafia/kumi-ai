/**
 * 「等你处理」· 自动规则准备好的动作（挂起的确认，detached）：同一条规则同一次检查准备的同一种动作合成一件（「暂停 2 个」）。
 * 只给动作所在会话的主人（规则创建者）；过期的不列。推荐 = 准备好的动作；理由 = 规则这次命中了谁；落地页检测里这些活动昨天还在花钱时写「还在花钱」。
 * 允许：逐个走 decideApproval（套餐检查、以点的人身份重新计划、要评审的提交评审）；界面先等 5 秒。
 * 恢复原样：逐个用反向动作按执行前的值做回去（rule-respond.ts restorePrepared），界面同样先等 5 秒。
 * 重新做（p2「又要暂停」）：恢复原样之后按原来的动作再做一次（rule-respond.ts redoPrepared），界面同样先等 5 秒；之后又能恢复原样。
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
  // 先取工作空间里还在等的挂起确认（量小，有索引），再对到运行 → 会话 → 是不是我的
  const pending = await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, detached: 1, status: "awaiting_approval", createdAt: MoreThan(now - 7 * DAY) }, order: { createdAt: "ASC" }, take: 500 });
  if (!pending.length) return [];
  const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, id: In([...new Set(pending.map((r) => r.runId))]) }, select: { id: true, sessionId: true } });
  const mine = new Set((runs.length ? await repo(Sessions).find({ where: { workspaceId: ctx.workspaceId, id: In([...new Set(runs.map((r) => r.sessionId))]), createdBy: ctx.userId, archived: false }, select: { id: true } }) : []).map((x) => x.id));
  const sessionOf = new Map(runs.filter((r) => mine.has(r.sessionId)).map((r) => [r.id, r.sessionId]));
  const rows = pending.filter((r) => sessionOf.has(r.runId));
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

/** 落地页检测（首页「今天」site）里这些活动昨天的情况：花费合计、跳出率（昨天 vs 前 7 天），按活动 */
type Site = { amount: number; currency: string; signal: "bounce" | "arrival"; day: string; objects: { title: string; bounce: number | null; base: number | null }[] };
async function siteOf(ctx: { workspaceId: string; userId: string }, oids: string[]): Promise<Site | null> {
  const row = await repo(HomeToday).findOne({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId }, select: { workspaceId: true, items: true } });
  let out: Site | null = null;
  for (const it of json<TodayItem[]>(row?.items, [])) {
    if (it.data.kind !== "site") continue;
    for (const o of it.data.objects) {
      if (!oids.includes(o.oid) || !(o.spend > 0)) continue;
      out ??= { amount: 0, currency: it.data.currency ?? "", signal: it.data.signal, day: it.data.day, objects: [] };
      out.amount += o.spend;
      out.objects.push({ title: o.title, bounce: o.bounceRate, base: o.baseBounceRate });
    }
  }
  return out && out.amount > 0 && out.currency ? out : null;
}
const pct = (v: number | null) => (v === null ? "—" : `${(Math.round(v * 1000) / 10).toString()}%`);
const md = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;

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
      const site = await siteOf(ctx, g.rows.map((r) => r.oid ?? "").filter(Boolean));
      const amount = site ? amountText(site.amount, site.currency, tagOf(site.currency)) : "";
      const expires = g.rows.map((r) => r.expiresAt).filter((x): x is number => x !== null);
      const blocked = g.rows.some((r) => r.integration) && !canWrite;
      // 理由带数：落地页检测里有这些活动时写每个的跳出率（前 7 天 → 昨天）与昨天合计花费；没有时写规则命中了几个
      const bounce = site?.signal === "bounce" && site.objects.some((o) => o.bounce !== null) ? site.objects.map((o) => `${o.title} ${pct(o.base)} → ${pct(o.bounce)}`) : [];
      const reason = bounce.length
        ? dt(msg("decisions::跳出率（前 7 天 → 昨天）：{rates}；昨天合计还花了 {amount}"), { amount }, undefined, { rates: bounce })
        : site
          ? dt(msg("decisions::点了广告却没几次到网站；这些活动昨天合计还花了 {amount}"), { amount })
          : dt(msg("decisions::自动规则「{rule}」这次命中了 {n} 个，Kumi 准备好了「{action}」"), { rule, n, action: g.actionTitle });
      const source = site ? dt(msg("decisions::广告落地页 · {day} 与前 7 天比"), { day: md(site.day) }) : dt(msg("decisions::自动规则「{rule}」"), { rule });
      // 标题写要定的那件事（有落地页数据时写问题本身），推荐写对谁做什么，按钮写动作——三处不重复
      const title = site
        ? site.signal === "bounce"
          ? dt(msg("decisions::{n} 个广告活动落地页接不住"), { n })
          : dt(msg("decisions::{n} 个广告活动点了却没到网站"), { n })
        : dt(msg("decisions::自动规则「{rule}」命中 {n} 个，准备好了{action}"), { rule, n, action: g.actionTitle });
      out.push({
        id: `rule_action:${g.key}`,
        kind: "rule_action",
        urgency: "blocking",
        title,
        blocker: dt(msg("decisions::自动规则「{rule}」准备好的"), { rule }),
        since: Math.min(...g.rows.map((r) => r.createdAt)),
        ...(expires.length ? { expiresAt: Math.min(...expires) } : {}),
        ...(site ? { hot: dt(msg("decisions::还在花钱：昨天 {amount}"), { amount }) } : {}),
        score: 90,
        refs: g.rows.map((r) => r.oid ?? "").filter(Boolean),
        recommendation: blocked
          ? { text: dt(msg("decisions::{action}要升级套餐（写回广告平台）"), { action: g.actionTitle }), reason, actionId: "plan" }
          : { text: dt(msg("decisions::{action}：{names}"), { action: g.actionTitle }, names), reason, source, actionId: "approve" },
        actions: blocked
          ? [{ id: "plan", label: dt(msg("decisions::看套餐")), undo: "none", open: { name: "settings", tab: "billing" } }, { id: "reject", label: dt(msg("decisions::不{action}"), { action: g.actionTitle }), undo: "none" }, deferAction()]
          : [{ id: "approve", label: dt(msg("decisions::{action}这 {n} 个"), { action: g.actionTitle, n }), undo: "delay" }, { id: "reject", label: dt(msg("decisions::不{action}"), { action: g.actionTitle }), undo: "none" }, deferAction()],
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
    const reviewed: string[] = [];
    const failed: string[] = [];
    for (const r of g!.rows) {
      try {
        await decideApproval(ctx, r.id, true);
        const row = await repo(Actions).findOneBy({ id: r.id, workspaceId: ctx.workspaceId });
        const st = json<{ outcome?: { status?: string } }>(row?.result, {}).outcome?.status;
        if (st === "done") ok.push(r.id);
        else if (st === "review") reviewed.push(r.id);
        else failed.push(r.id);
      } catch (e) {
        // 第一个就被拦下（套餐、权限）：什么都没做，原样报错，这件事还在
        if (!ok.length && !failed.length) throw e;
        failed.push(r.id);
      }
    }
    if (!ok.length && reviewed.length && !failed.length) return { done: dt(msg("decisions::要先评审：已提交 {n} 个，评审通过后执行"), { n: reviewed.length }), link: item.link };
    if (!ok.length) return { done: dt(msg("decisions::没有做成：去会话里看原因")), link: item.link };
    const okNames = { names: g!.rows.filter((r) => ok.includes(r.id)).map((r) => r.title) };
    const done = failed.length ? dt(msg("decisions::{ok} 个已{action}，{failed} 个没成，去会话里看原因"), { ok: ok.length, failed: failed.length, action: g!.actionTitle }) : dt(msg("decisions::已{action}：{names}"), { action: g!.actionTitle }, okNames);
    // 「恢复原样」写成反向动作本身（「恢复广告活动」）；取不到反向动作时写「恢复原样」
    const { inverseTitleOf } = await import("../../ontology/rule-respond.ts");
    const inv = await inverseTitleOf(ctx, ok[0]).catch(() => null);
    const revert = { label: inv ? dt(msg("decisions::{action}"), { action: inv }) : dt(msg("decisions::恢复原样")), data: { actionIds: ok, names: okNames.names, action: g!.actionTitle } };
    // 恢复原样之后又要再做一次（p2）：「重新暂停广告活动」
    return { done, revert, redo: { label: dt(msg("decisions::重新{action}"), { action: g!.actionTitle }) } };
  },
  async revert(ctx, { data }) {
    const { restorePrepared } = await import("../../ontology/rule-respond.ts");
    const ids = ((data as { actionIds?: string[] })?.actionIds ?? []).slice(0, 50);
    // 逐个恢复：已经恢复过的跳过（上次做到一半可以重试）；出错的记下接着做别的；一个都没成才报错
    const names: string[] = [];
    const reviewed: string[] = [];
    let title = "";
    let failed = 0;
    let first: unknown = null;
    for (const id of ids) {
      try {
        const r = await restorePrepared(ctx, id);
        if (r.title) title = r.title;
        (r.status === "review" ? reviewed : names).push(r.object);
      } catch (e) {
        failed++;
        first ??= e;
      }
    }
    if (!names.length && !reviewed.length && first) throw first;
    // 有没成的：报错（回执不算撤回，按钮还在），再点一次只做没恢复的那几个
    if (failed) fail(409, "{ok} 个已恢复，{failed} 个没成，再点一次接着恢复，或去会话里看原因", { ok: names.length + reviewed.length, failed });
    if (reviewed.length) return { done: dt(msg("decisions::恢复要先评审：已提交 {n} 个，评审通过后执行"), { n: reviewed.length }), redo: false as const };
    return { done: dt(msg("decisions::已{action}：{names}"), { action: title }, { names }) };
  },
  async redo(ctx, { data }) {
    const { redoPrepared, inverseTitleOf } = await import("../../ontology/rule-respond.ts");
    const d = (data ?? {}) as { actionIds?: string[]; action?: string };
    const ids = (d.actionIds ?? []).slice(0, 50);
    // 逐个重新做：已经是执行后的样子的跳过；出错的记下接着做别的；一个都没成才报错（回执仍是撤回过的，可以再点）
    const names: string[] = [];
    const reviewed: string[] = [];
    let title = d.action ?? "";
    let failed = 0;
    let first: unknown = null;
    for (const id of ids) {
      try {
        const r = await redoPrepared(ctx, id);
        if (r.title) title = r.title;
        (r.status === "review" ? reviewed : names).push(r.object);
      } catch (e) {
        failed++;
        first ??= e;
      }
    }
    if (!names.length && !reviewed.length && first) throw first;
    if (failed) fail(409, "{ok} 个已重新做，{failed} 个没成，再点一次接着做，或去会话里看原因", { ok: names.length + reviewed.length, failed });
    if (reviewed.length && !names.length) return { done: dt(msg("decisions::要先评审：已提交 {n} 个，评审通过后执行"), { n: reviewed.length }) };
    const inv = await inverseTitleOf(ctx, ids[0]).catch(() => null);
    return {
      done: dt(msg("decisions::已重新{action}：{names}"), { action: title }, { names }),
      revert: { label: inv ? dt(msg("decisions::{action}"), { action: inv }) : dt(msg("decisions::恢复原样")), data: { actionIds: ids, names, action: title } },
    };
  },
});
