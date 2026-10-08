import { createContext, useContext } from "react";
import type { UiViewDetails } from "./inline";

/** 右侧分栏里打开的应用工具界面 */
export type SideAppView = { stepId: string; details: UiViewDetails; args: Record<string, unknown>; title: string };

/**
 * 会话页给应用工具界面的环境（交互卡片 §5.5、§5.6）：会话、能不能编辑、往会话发消息、右侧分栏。
 * 调试面板等没有提供时：只能查看，不能发消息、不能展开到侧边。
 */
export type AppViewEnv = {
  sessionId?: string;
  canEdit: boolean;
  sendMessage?: (source: { appRef: string; stepId: string }, text: string) => Promise<void>;
  /** 外部 MCP 界面的 ui/message：不直接发，只填进输入框，由用户看过后点发送（防提示注入替用户说话） */
  fillComposer?: (text: string) => void;
  openSide?: (v: SideAppView) => void;
  closeSide?: () => void;
  /** 当前在右侧分栏里的步骤 */
  sideStepId?: string | null;
};

export const AppViewEnvContext = createContext<AppViewEnv>({ canEdit: false });
export const useAppViewEnv = () => useContext(AppViewEnvContext);
