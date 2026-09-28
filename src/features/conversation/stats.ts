import type { Run, Session } from "../../../shared/types";

/** 页头统计是整场会话的累计值（spec §7.1）；只有存在真实模型运行时才显示 token，不显示成本。 */
export function sessionStats(runs: Run[]) {
  const live = runs.some((r) => r.mode === "live");
  return {
    turns: runs.reduce((a, r) => a + (r.turns || 0), 0),
    toolCalls: runs.reduce((a, r) => a + (r.toolCalls || 0), 0),
    tokens: live ? runs.reduce((a, r) => a + (r.inputTokens || 0) + (r.outputTokens || 0), 0) : null,
  };
}

/** 标题以 bootstrap 为准：侧栏改名、自动命名后，bootstrap 刷新即生效；会话页自己加载的那份只作兜底。 */
export const sessionTitle = (fromBootstrap?: Session, loaded?: Session) => fromBootstrap?.name ?? loaded?.name ?? "会话";
