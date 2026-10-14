// 单一主助手的数据迁移（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.7；计划 §0.2-4 / S1-1）。
// 结构在迁移 1758000057000-SingleAssistant；数据在这里：服务启动时幂等执行（与计费的 ensureKumiConnections 同一做法——
// 迁移里拿不到资产层）。
//   1. 每个工作空间补建 Kumi 系统 Agent（server/engine/kumi.ts ensureKumiAgent）。
//   2. 删除示例 Agent「落地页诊断助手」（按三语名称 + 引用示例技能识别）：**先**把它的会话改归 Kumi，**再**删行——
//      onPurge("agent")（server/assets/hooks.ts）会删掉这个 Agent 名下的全部会话（计划 §0.2-5）。示例技能与示例工具保留。
//   3. 删除三个原搭建 Agent（工作空间设置 appBuilder / integrationBuilder / ontologyBuilder 记着的 Agent；计划 S2-6，设计 §3.7）：
//      **先**把它们的会话改归 Kumi 并写 sessions.build = { kind, active: false }（会话列表显示「搭建 · …」），指向它们的
//      自动规则「请 X 分析」改指 Kumi、应用的 Agent 插槽改绑 Kumi、评估记录与抽样策略删除
//      （eval_* 不在 purge 钩子里），**再**删行与设置键。runs.agentId 保持历史值。
import "../assets/hooks.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AppInstalls, Assets, EvalPolicies, EvalResults, EvalRuns, Memberships, OntoRules, SessionDigests, Sessions, Workspaces } from "../db/entities.ts";
import { log } from "../log.ts";
import { getAsset, purgeAsset, workspaceOwner } from "../assets/repo";
import { lockTree } from "../assets/paths";
import { transaction, type Context } from "../store";
import { ensureKumiAgent, ownerLocale } from "./kumi.ts";
import { EXAMPLE_AGENT, EXAMPLE_SKILL_NAME } from "../../shared/example-content.ts";
import { LOCALES, translate } from "../../shared/i18n/index.ts";
import type { AgentConfig, SessionBuild, SessionBuildKind } from "../../shared/types.ts";

const sysCtx = async (workspaceId: string): Promise<Context> => ({ workspaceId, userId: await workspaceOwner(workspaceId), role: "owner", system: true });

/**
 * 把 fromAgentId 名下的会话改归 toAgentId：sessions.agentId、会话资产摘要里的 agentId、对话摘要（session_digests）一起改；
 * runs.agentId 保持历史值（那一次是谁回答的）。build 给了时写进 sessions.build（原搭建 Agent的会话显示「搭建 · …」）。返回改了几个会话。
 */
export async function reassignAgentSessions(workspaceId: string, fromAgentId: string, toAgentId: string, o: { build?: SessionBuild } = {}): Promise<number> {
  const rows = await repo(Sessions).find({ where: { workspaceId, agentId: fromAgentId }, select: { id: true } });
  if (!rows.length) return 0;
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    await repo(Sessions).update({ workspaceId, id: In(part) }, { agentId: toAgentId, ...(o.build ? { build: JSON.stringify(o.build) } : {}) });
    await repo(SessionDigests).update({ workspaceId, sessionId: In(part) }, { agentId: toAgentId });
    const assets = await repo(Assets).find({ where: { workspaceId, id: In(part), kind: "conversation" }, select: { id: true, summary: true } });
    for (const a of assets) {
      let summary: Record<string, unknown> = {};
      try {
        summary = JSON.parse(a.summary || "{}");
      } catch {
        /* 坏数据当空 */
      }
      await repo(Assets).update({ id: a.id, workspaceId }, { summary: JSON.stringify({ ...summary, agentId: toAgentId }) });
    }
  }
  return ids.length;
}

/** 示例 Agent「落地页诊断助手」：名称是某种语言的示例名，且引用了示例技能（landing-page-diagnosis） */
async function exampleAgentIds(ctx: Context): Promise<string[]> {
  const names = new Set(LOCALES.map((l) => translate(l, EXAMPLE_AGENT.name)));
  const rows = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "agent", deletedAt: IsNull() }, select: { id: true, name: true } });
  const skills = await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "skill", name: EXAMPLE_SKILL_NAME }, select: { id: true } });
  const exampleSkills = new Set(skills.map((s) => s.id));
  const out: string[] = [];
  for (const r of rows.filter((x) => names.has(x.name))) {
    const a = await getAsset(ctx, r.id, { kinds: ["agent"] }).catch(() => null);
    const cfg = a?.data as AgentConfig | undefined;
    if (cfg && cfg.system !== "kumi" && (cfg.skillIds ?? []).some((id) => exampleSkills.has(id))) out.push(r.id);
  }
  return out;
}

/** 已删除的三个原搭建 Agent在工作空间设置里的键 → 它们的会话改归 Kumi 后标成哪种搭建 */
export const RETIRED_BUILDER_KEYS: Record<string, SessionBuildKind> = { appBuilder: "app", integrationBuilder: "integration", ontologyBuilder: "ontology" };

const jsonOf = <T>(raw: string | null | undefined, fallback: T): T => {
  try {
    const v = JSON.parse(raw || "");
    return v ?? fallback;
  } catch {
    return fallback;
  }
};

/**
 * 删除原搭建 Agent（S2-6）：会话改归 Kumi（标「搭建 · …」）→ 规则改指 Kumi → 应用插槽改绑 Kumi → 评估删除 → 删行 → 删设置键。
 * 设置键里记着、行已经不在的也清键。幂等：没有这些键时什么也不做。返回删掉的助手数。
 */
export async function retireBuilderAgents(workspaceId: string, kumiId: string): Promise<number> {
  const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  const settings = jsonOf<Record<string, unknown>>(ws?.settings, {});
  const found = Object.entries(RETIRED_BUILDER_KEYS)
    .map(([key, kind]) => ({ key, kind, id: (settings[key] as { agentId?: unknown } | undefined)?.agentId }))
    .filter((x) => x.key in settings);
  if (!found.length) return 0;
  const ctx = await sysCtx(workspaceId);
  const ids = found.map((x) => x.id).filter((x): x is string => typeof x === "string" && !!x && x !== kumiId);
  let removed = 0;
  for (const f of found) {
    if (typeof f.id !== "string" || !f.id || f.id === kumiId) continue;
    // 先改会话归属（onPurge("agent") 会删掉它名下的会话），标成已结束的搭建
    await reassignAgentSessions(workspaceId, f.id, kumiId, { build: { kind: f.kind, active: false } });
  }
  if (ids.length) {
    // 自动规则「请 X 分析」：改指 Kumi（rule-respond 的 analysisAgent 认 Kumi）
    for (const r of await repo(OntoRules).find({ where: { workspaceId }, select: { id: true, then: true } })) {
      const then = jsonOf<Record<string, unknown>[]>(r.then, []);
      if (!Array.isArray(then) || !then.some((t) => typeof t?.agent === "string" && ids.includes(t.agent as string))) continue;
      const next = then.map((t) => (typeof t?.agent === "string" && ids.includes(t.agent as string) ? { ...t, agent: kumiId } : t));
      await repo(OntoRules).update({ id: r.id, workspaceId }, { then: JSON.stringify(next) });
    }
    // 应用的 Agent 插槽：绑着原搭建 Agent的改绑 Kumi（插槽默认由 Kumi 回答）；能用应用工具的 Agent 名单里去掉它们
    await rebindAppSlotsToKumi(workspaceId, kumiId, new Set(ids));
    // 评估记录与抽样策略（不在 purge 钩子里）
    const runIds = (await repo(EvalRuns).find({ where: { workspaceId, agentId: In(ids) }, select: { id: true } })).map((r) => r.id);
    if (runIds.length) await repo(EvalResults).delete({ workspaceId, evalRunId: In(runIds) });
    await repo(EvalResults).delete({ workspaceId, agentId: In(ids) });
    await repo(EvalRuns).delete({ workspaceId, agentId: In(ids) });
    await repo(EvalPolicies).delete({ workspaceId, agentId: In(ids) });
    for (const id of ids) {
      const exists = await repo(Assets).existsBy({ id, workspaceId, kind: "agent" });
      if (!exists) continue;
      try {
        await purgeAsset(ctx, id);
        removed++;
      } catch (e) {
        log.warn("删除原搭建 Agent失败，下次启动再试", { workspaceId, agentId: id, err: e });
        return removed;
      }
    }
  }
  // 最后删设置键（行删不掉时留着键，下次启动再试）。读改写在工作空间锁内：不覆盖同时写进来的别的设置（设置保存、Kumi 设置、别的实例）
  await transaction(async () => {
    await lockTree(workspaceId);
    const fresh = jsonOf<Record<string, unknown>>((await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } }))?.settings, {});
    for (const k of Object.keys(RETIRED_BUILDER_KEYS)) delete fresh[k];
    await repo(Workspaces).update({ id: workspaceId }, { settings: JSON.stringify(fresh) });
  });
  return removed;
}

/**
 * 应用插槽的绑定改绑 Kumi（2026-10-14 走查：迁移后应用要求重新选 Agent）：指向 gone 里的 Agent、或指向已经不存在的 Agent 的插槽
 * 改成 Kumi；toolAgents 里同样的 id 去掉。幂等：没有这样的绑定时不写。返回改了几行安装记录。
 */
export async function rebindAppSlotsToKumi(workspaceId: string, kumiId: string, gone: Set<string> = new Set()): Promise<number> {
  const rows = await repo(AppInstalls).find({ where: { workspaceId }, select: { id: true, agentBindings: true, toolAgents: true } });
  if (!rows.length) return 0;
  const live = new Set((await repo(Assets).find({ where: { workspaceId, kind: "agent", deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
  const dead = (id: unknown) => typeof id !== "string" || gone.has(id) || !live.has(id);
  let changed = 0;
  for (const row of rows) {
    const b = jsonOf<Record<string, string>>(row.agentBindings, {});
    const t = jsonOf<string[]>(row.toolAgents, []);
    const nb = Object.fromEntries(Object.entries(b && typeof b === "object" ? b : {}).map(([slot, id]) => [slot, dead(id) ? kumiId : id]));
    const nt = Array.isArray(t) ? t.filter((id) => !dead(id)) : [];
    if (JSON.stringify(nb) === JSON.stringify(b) && nt.length === (Array.isArray(t) ? t.length : 0)) continue;
    await repo(AppInstalls).update({ id: row.id, workspaceId }, { agentBindings: JSON.stringify(nb), toolAgents: JSON.stringify(nt) });
    changed++;
  }
  return changed;
}

/** 一个工作空间：补建 Kumi，示例 Agent 的会话改归 Kumi 后删掉示例 Agent，删除原搭建 Agent。返回 Kumi id 与删掉的示例 Agent / 原搭建 Agent数 */
export async function migrateWorkspaceToKumi(workspaceId: string): Promise<{ kumiId: string; removed: number; builders: number }> {
  const kumiId = await ensureKumiAgent({ workspaceId }, await ownerLocale(workspaceId));
  const ctx = await sysCtx(workspaceId);
  let removed = 0;
  for (const id of await exampleAgentIds(ctx)) {
    // 先改会话归属，再删行（onPurge("agent") 会删掉它名下的会话）
    await reassignAgentSessions(workspaceId, id, kumiId);
    try {
      await purgeAsset(ctx, id);
      removed++;
    } catch (e) {
      log.warn("删除示例 Agent 失败，下次启动再试", { workspaceId, agentId: id, err: e });
    }
  }
  const builders = await retireBuilderAgents(workspaceId, kumiId);
  // 指向已删除 Agent（示例 Agent、原搭建 Agent、用户删掉的）的应用插槽改绑 Kumi
  await rebindAppSlotsToKumi(workspaceId, kumiId);
  return { kumiId, removed, builders };
}

/** 服务启动时：每个有所有者的工作空间迁到单一主助手（幂等）。返回补建 / 处理的工作空间数 */
export async function ensureKumiAgents(): Promise<{ workspaces: number; removed: number; builders: number }> {
  const all = (await repo(Workspaces).find({ select: { id: true } })).map((w) => w.id);
  let workspaces = 0;
  let removed = 0;
  let builders = 0;
  for (const id of all) {
    // 还没有成员的工作空间（建到一半）跳过：Kumi 行的所有者是工作空间所有者
    if (!(await repo(Memberships).existsBy({ workspaceId: id, role: "owner" }))) continue;
    try {
      const r = await migrateWorkspaceToKumi(id);
      workspaces++;
      removed += r.removed;
      builders += r.builders;
    } catch (e) {
      log.warn("迁到单一主助手失败", { workspaceId: id, err: e });
    }
  }
  if (removed) log.info("已删除示例 Agent（会话已改归 Kumi）", { count: removed });
  if (builders) log.info("已删除原搭建 Agent（会话已改归 Kumi，标为搭建）", { count: builders });
  return { workspaces, removed, builders };
}
