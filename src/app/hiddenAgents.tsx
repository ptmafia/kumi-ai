import { createContext, useContext } from "react";
import { hiddenAgentIdsOf } from "../../shared/assistant.ts";

/**
 * 不当普通 Agent 列出的 Agent id：主助手 Kumi（工作空间设置 assistant.agentId；同一份名单见 shared/assistant.ts hiddenAgentIdsOf）。
 * Shell 按 bootstrap 提供，拿不到 bootstrap 的深层组件用 useHiddenAgentIds 读。
 */
const HiddenAgents = createContext<string[]>([]);
export const HiddenAgentsProvider = HiddenAgents.Provider;
export const useHiddenAgentIds = (): string[] => useContext(HiddenAgents);

/** 工作空间设置 → 不当普通 Agent 列出的 id */
export const hiddenAgentIds = (settings: unknown): string[] => hiddenAgentIdsOf(settings);
