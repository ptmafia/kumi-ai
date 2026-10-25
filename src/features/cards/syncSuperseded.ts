import { createContext } from "react";

/**
 * 这一轮的卡片是回填中途先给的部分结果，后面已经有回填完接着回答的完整结果（S 按需同步，复评 I5）：
 * 会话按轮次给（Transcript），卡片的来源行不再写「回填中 · 预计还要…」，改成灰字「早先的部分结果」。
 */
export const SyncSupersededContext = createContext(false);
