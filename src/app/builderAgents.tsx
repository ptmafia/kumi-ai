import { createContext, useContext } from "react";

/**
 * 内置构建助手（应用构建助手、集成构建助手、本体构建助手）的 Agent id：与首页 builderAgentIds(settings) 是同一个判断（工作空间设置里记着的 id）。
 * Shell 按 bootstrap 提供，拿不到 bootstrap 的深层组件（会话里的集成卡片、集成详情的「绑定到 Agent」）用 useBuilderAgentIds 读。
 */
const BuilderAgents = createContext<string[]>([]);
export const BuilderAgentsProvider = BuilderAgents.Provider;
export const useBuilderAgentIds = (): string[] => useContext(BuilderAgents);
