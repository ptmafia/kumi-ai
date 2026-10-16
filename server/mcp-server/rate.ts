// 限流（设计 §9.3；进程内，多实例各算各的，与 API Key 一致）。超限时 MCP 返回工具错误（人话），不回 HTTP 429——
// 部分客户端遇到 429 会整条连接报错。OAuth 端点照常 429（server/oauth-server/）。
import { Window, envInt } from "../oauth-server/common.ts";

export const LIMITS = {
  rpm: () => envInt("KUMI_MCP_RPM", 120),
  dataRpm: () => envInt("KUMI_MCP_DATA_RPM", 60),
  runsConcurrent: () => envInt("KUMI_MCP_RUNS_CONCURRENT", 2),
  runsPerHour: () => envInt("KUMI_MCP_RUNS_PER_HOUR", 30),
  writesPerHour: () => envInt("KUMI_MCP_WRITES_PER_HOUR", 20),
  userRpm: () => envInt("KUMI_MCP_USER_RPM", 240),
};

const perGrant = new Window(LIMITS.rpm, 60_000);
const perUser = new Window(LIMITS.userRpm, 60_000);
const data = new Window(LIMITS.dataRpm, 60_000);
const runs = new Window(LIMITS.runsPerHour, 3_600_000);
const writes = new Window(LIMITS.writesPerHour, 3_600_000);

export type Limited = { limit: number; per: "minute" | "hour"; what: "requests" | "data" | "runs" | "writes" | "concurrent" };

/** 每个请求（任意方法）：grant 每分钟、用户每分钟 */
export function takeRequest(grantId: string, userId: string): Limited | null {
  if (!perGrant.take(grantId)) return { limit: LIMITS.rpm(), per: "minute", what: "requests" };
  if (!perUser.take(userId)) {
    perGrant.give(grantId);
    return { limit: LIMITS.userRpm(), per: "minute", what: "requests" };
  }
  return null;
}
/** 取数类工具（compute / query / search / fetch） */
export const takeData = (grantId: string): Limited | null => (data.take(grantId) ? null : { limit: LIMITS.dataRpm(), per: "minute", what: "data" });
/** 写操作提交 */
export const takeWrite = (grantId: string): Limited | null => (writes.take(grantId) ? null : { limit: LIMITS.writesPerHour(), per: "hour", what: "writes" });
/** ask_kumi 每小时 */
export const takeRun = (grantId: string): Limited | null => (runs.take(grantId) ? null : { limit: LIMITS.runsPerHour(), per: "hour", what: "runs" });
export const giveRun = (grantId: string) => runs.give(grantId);

/** 测试用：清空计数 */
export function _resetMcpLimitsForTests(): void {
  for (const w of [perGrant, perUser, data, runs, writes]) w.clear();
}
