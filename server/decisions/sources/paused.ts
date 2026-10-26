/**
 * 「等你处理」· 停了的自动化与自动规则（有空再看）：我建的、最近 14 天里停的（首页「今天」等你处理同一口径，server/today/detect.ts）。
 * 推荐恢复；理由 = 停的原因（系统停的写原因，手动停的写「是手动停的」）。恢复的撤回 = 再停；「不要了」= 不再提（一直停着，在「自动化」里随时恢复）。
 */
import { In, IsNull, MoreThanOrEqual } from "typeorm";
import { msg } from "../../../shared/i18n/index.ts";
import { dt, type DecisionItem, type DecisionText } from "../../../shared/decisions.ts";
import { repo } from "../../db/data-source.ts";
import { Assets, Automations, OntoRules } from "../../db/entities.ts";
import { registerDecisionSource } from "../registry.ts";
import { json } from "./common.ts";

export const PAUSED_LOOKBACK_MS = 14 * 86_400_000;
/** 「不要了」：放很久（等于不再提），撤回马上回来 */
const NEVER_DAYS = 3650;

const md = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};
const reasonOf = (raw: string | null, since: number): DecisionText => {
  const r = json<{ message?: string; params?: Record<string, string | number> } | null>(raw, null);
  return r?.message ? { m: r.message, ...(r.params ? { p: r.params } : {}) } : dt(msg("decisions::{date} 手动停的，之后到点都没跑；恢复后按原来的时间接着跑"), { date: md(since) });
};

registerDecisionSource({
  kind: "paused",
  async list(ctx, now) {
    if (ctx.role === "viewer") return [];
    const out: DecisionItem[] = [];
    const autos = await repo(Automations).find({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, status: "paused", updatedAt: MoreThanOrEqual(now - PAUSED_LOOKBACK_MS) }, select: { id: true, pausedReason: true, updatedAt: true }, take: 20 });
    const names = new Map((autos.length ? await repo(Assets).find({ where: { id: In(autos.map((a) => a.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true } }) : []).map((a) => [a.id, a.name]));
    for (const a of autos) {
      if (!names.has(a.id)) continue;
      out.push(item(now, `automation:${a.id}`, names.get(a.id)!, dt(msg("decisions::自动化停了，到点不会再发")), reasonOf(a.pausedReason, Number(a.updatedAt)), Number(a.updatedAt), { name: "automation", id: a.id }));
    }
    const rules = await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, status: "paused", updatedAt: MoreThanOrEqual(now - PAUSED_LOOKBACK_MS) }, select: { id: true, title: true, ontologyId: true, pausedReason: true, updatedAt: true }, take: 20 });
    const live = new Set((rules.length ? await repo(Assets).find({ where: { id: In([...new Set(rules.map((r) => r.ontologyId))]), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true } }) : []).map((a) => a.id));
    for (const r of rules) if (live.has(r.ontologyId)) out.push(item(now, `rule:${r.id}`, r.title, dt(msg("decisions::自动规则停了，不会再检查")), reasonOf(r.pausedReason, Number(r.updatedAt)), Number(r.updatedAt), { name: "rules", ontologyId: r.ontologyId, ruleId: r.id }));
    return out;
  },
  async decide(ctx, { item: it, action, now }) {
    const [, kind, id] = it.id.split(":");
    if (action.id !== "resume") throw new Error("unknown action");
    if (kind === "automation") await (await import("../../automations/service.ts")).setAutomationStatus(ctx, id, "active", { now });
    else await (await import("../../ontology/rules.ts")).setRuleStatus(ctx, id, "active", { now });
    return { done: dt(msg("decisions::已恢复，按原来的时间接着跑")), revert: { label: dt(msg("decisions::再停")), data: { kind, id } } };
  },
  async revert(ctx, { data, now }) {
    const { kind, id } = data as { kind: string; id: string };
    if (kind === "automation") await (await import("../../automations/service.ts")).setAutomationStatus(ctx, id, "paused", { now });
    else await (await import("../../ontology/rules.ts")).setRuleStatus(ctx, id, "paused", { now });
    return { done: dt(msg("decisions::已经又停了")) };
  },
});

function item(now: number, ref: string, name: string, blocker: DecisionText, reason: DecisionText, since: number, link: DecisionItem["link"]): DecisionItem {
  const days = Math.floor((now - since) / 86_400_000);
  return {
    id: `paused:${ref}`,
    kind: "paused",
    urgency: "later",
    title: days >= 1 ? dt(msg("decisions::「{name}」停了 {n} 天"), { name, n: days }) : dt(msg("decisions::「{name}」停了"), { name }),
    blocker,
    since,
    score: 40,
    recommendation: { text: dt(msg("decisions::恢复")), reason, actionId: "resume" },
    actions: [
      { id: "resume", label: dt(msg("decisions::恢复")), undo: "revert" },
      { id: "defer", label: dt(msg("decisions::不要了")), undo: "none", deferDays: NEVER_DAYS },
    ],
    link,
  };
}
