/**
 * 「让 Agent 用它」（走查 K-03、K-04）：模型连接测试成功后，一次把现有 Agent 换到这个连接上。纯函数，node 测试直接加载。
 * 候选：我能编辑（edit / manage）、还没用这个连接的 Agent；默认勾上还在用演示模型、或所用连接已被删除的——
 * 已经选了别的真实模型的 Agent 列出来但不勾，换不换由人决定。
 */
import type { AgentConfig, Resource } from "../../../../shared/types";

/** builtin：内置的 Agent（批 2 前的搭建用 Agent）——对话框里单独分组为「内置助手」放最后，仍可勾选 */
export type ApplyCandidate = { agent: Resource<AgentConfig>; checked: boolean; builtin?: boolean };

const canEditAsset = (r: Resource) => r.permission === "edit" || r.permission === "manage";

export function applyModelCandidates(resources: Resource[], providerId: string, builderIds: string[] = []): ApplyCandidate[] {
  const providers = new Set(resources.filter((r) => r.kind === "provider").map((r) => r.id));
  // 主助手 Kumi 的模型在「工作空间设置 → Kumi 助手」里设，不在这里换
  return (resources.filter((r) => r.kind === "agent" && canEditAsset(r) && (r.data as AgentConfig | undefined)?.system !== "kumi") as Resource<AgentConfig>[])
    .filter((a) => a.data?.providerId !== providerId)
    .map((agent) => {
      const current = agent.data?.providerId ?? "demo";
      return { agent, checked: current === "demo" || !providers.has(current), ...(builderIds.includes(agent.id) ? { builtin: true } : {}) };
    });
}

/** 换连接时一并清掉「模型名称覆盖」：那是给旧连接写的模型名，留着会让新连接调一个它没有的模型 */
export const withProvider = (data: AgentConfig, providerId: string): AgentConfig => ({ ...data, providerId, model: "" });
