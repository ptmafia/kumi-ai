// 单一主助手的数据迁移（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.7；计划 §0.2-4 / S1-1）。
// 结构在迁移 1758000057000-SingleAssistant；数据在这里：服务启动时幂等执行（与计费的 ensureKumiConnections 同一做法——
// 迁移里拿不到资产层）。
//   1. 每个工作空间补建 Kumi 系统 Agent（server/engine/kumi.ts ensureKumiAgent）。
//   2. 删除示例 Agent「落地页诊断助手」（按三语名称 + 引用示例技能识别）：**先**把它的会话改归 Kumi，**再**删行——
//      onPurge("agent")（server/assets/hooks.ts）会删掉这个 Agent 名下的全部会话（计划 §0.2-5）。示例技能与示例工具保留。
//   构建助手的会话改归与删除在 S2-6 补（reassignAgentSessions 复用）。
import "../assets/hooks.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, SessionDigests, Sessions, Workspaces } from "../db/entities.ts";
import { log } from "../log.ts";
import { getAsset, purgeAsset, workspaceOwner } from "../assets/repo";
import type { Context } from "../store";
import { ensureKumiAgent, ownerLocale } from "./kumi.ts";
import { EXAMPLE_AGENT, EXAMPLE_SKILL_NAME } from "../../shared/example-content.ts";
import { LOCALES, translate } from "../../shared/i18n/index.ts";
import type { AgentConfig, SessionBuild } from "../../shared/types.ts";

const sysCtx = async (workspaceId: string): Promise<Context> => ({ workspaceId, userId: await workspaceOwner(workspaceId), role: "owner", system: true });

/**
 * 把 fromAgentId 名下的会话改归 toAgentId：sessions.agentId、会话资产摘要里的 agentId、对话摘要（session_digests）一起改；
 * runs.agentId 保持历史值（那一次是谁回答的）。build 给了时写进 sessions.build（构建助手的会话显示「搭建 · …」）。返回改了几个会话。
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

/** 一个工作空间：补建 Kumi，示例 Agent 的会话改归 Kumi 后删掉示例 Agent。返回 Kumi id 与删掉的示例 Agent 数 */
export async function migrateWorkspaceToKumi(workspaceId: string): Promise<{ kumiId: string; removed: number }> {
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
  return { kumiId, removed };
}

/** 服务启动时：每个有所有者的工作空间迁到单一主助手（幂等）。返回补建 / 处理的工作空间数 */
export async function ensureKumiAgents(): Promise<{ workspaces: number; removed: number }> {
  const all = (await repo(Workspaces).find({ select: { id: true } })).map((w) => w.id);
  let workspaces = 0;
  let removed = 0;
  for (const id of all) {
    // 还没有成员的工作空间（建到一半）跳过：Kumi 行的所有者是工作空间所有者
    if (!(await repo(Memberships).existsBy({ workspaceId: id, role: "owner" }))) continue;
    try {
      const r = await migrateWorkspaceToKumi(id);
      workspaces++;
      removed += r.removed;
    } catch (e) {
      log.warn("迁到单一主助手失败", { workspaceId: id, err: e });
    }
  }
  if (removed) log.info("已删除示例 Agent（会话已改归 Kumi）", { count: removed });
  return { workspaces, removed };
}
