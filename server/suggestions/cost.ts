/**
 * 建议补上「花多少」（流 g，设计 §4）：同类搭建在这个空间最近 90 天的平均积分（接入 / 补动作看接入搭建会话，看板看应用搭建会话，
 * 技能看技能搭建会话，定时报告看自动化每次运行）；没有记录时用固定估计（shared/suggestions.ts SUGGEST_COST_DEFAULT）。
 * 看板另要 1 个应用名额：名额与做应用的前置条件在这里一起查（不抛错）。
 */
import { In, Like, MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Runs, Sessions } from "../db/entities.ts";
import type { Context } from "../store.ts";
import { SUGGEST_COST_DEFAULT, type SuggestionKind } from "../../shared/suggestions.ts";

const DAY = 86_400_000;
const SAMPLE = 30;
const BUILD_OF: Partial<Record<SuggestionKind, string>> = { connection: "integration", action: "integration", dashboard: "app", skill: "skill" };

/** 一次大约多少积分（整数，至少 1） */
export async function estimateCredits(workspaceId: string, kind: SuggestionKind, now = Date.now()): Promise<number> {
  try {
    const since = now - 90 * DAY;
    const build = BUILD_OF[kind];
    const sessions = await repo(Sessions).find({
      where: build ? { workspaceId, createdAt: MoreThan(since), build: Like(`%"kind":"${build}"%`) } : { workspaceId, createdAt: MoreThan(since), kind: "automation" },
      order: { createdAt: "DESC" },
      take: SAMPLE,
      select: { id: true },
    });
    if (!sessions.length) return SUGGEST_COST_DEFAULT[kind];
    const runs = await repo(Runs).find({ where: { workspaceId, sessionId: In(sessions.map((s) => s.id)) }, select: { id: true, sessionId: true, credits: true } });
    const per = new Map<string, number>();
    for (const r of runs) per.set(r.sessionId, (per.get(r.sessionId) ?? 0) + Number(r.credits || 0));
    const spent = [...per.values()].filter((v) => v > 0);
    if (!spent.length) return SUGGEST_COST_DEFAULT[kind];
    return Math.max(1, Math.round(spent.reduce((a, b) => a + b, 0) / spent.length / 1000));
  } catch {
    return SUGGEST_COST_DEFAULT[kind];
  }
}

/** 看板要的应用名额：能不能做、已用几个、上限（null = 不限）、做不了的原因 */
export async function appSlot(ctx: Context): Promise<{ ok: boolean; used: number; limit: number | null; why?: "slots" | "not_ready" }> {
  const { entitlements } = await import("../billing/subscriptions.ts");
  const { appCount } = await import("../billing/limits.ts");
  const { createReadiness } = await import("../engine/apps/creation.ts");
  const [ent, used, ready] = await Promise.all([entitlements(ctx.workspaceId), appCount(ctx.workspaceId), createReadiness(ctx).catch(() => null)]);
  const limit = typeof ent.apps === "number" ? ent.apps : null;
  if (limit !== null && used + 1 > limit) return { ok: false, used, limit, why: "slots" };
  if (!ready?.canCreate) return { ok: false, used, limit, why: "not_ready" };
  return { ok: true, used, limit };
}
