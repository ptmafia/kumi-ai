import { createContext, useContext } from "react";
import { hiddenAgentIdsOf, type BuilderSettings } from "../../shared/builder-agents.ts";

/**
 * 内置构建助手（应用构建助手、集成构建助手、本体构建助手）的 Agent id：与首页 builderAgentIds(settings) 是同一个判断（工作空间设置里记着的 id）。
 * Shell 按 bootstrap 提供，拿不到 bootstrap 的深层组件（会话里的集成卡片、集成详情的「绑定到 Agent」）用 useBuilderAgentIds 读。
 */
const BuilderAgents = createContext<string[]>([]);
export const BuilderAgentsProvider = BuilderAgents.Provider;
export const useBuilderAgentIds = (): string[] => useContext(BuilderAgents);

/**
 * 不当普通 Agent 的 Agent id：内置构建助手（应用 / 集成 / 本体）+ 主助手 Kumi（工作空间设置里记着；同一份名单见 shared/builder-agents.ts hiddenAgentIdsOf）。
 * 原来放在首页的 lastAgent.ts，首页不再选 Agent 后搬到这里（单一主助手计划 S1-3）。
 */
export const builderAgentIds = (settings: BuilderSettings & { assistant?: { agentId?: unknown } | null }): string[] => hiddenAgentIdsOf(settings);
