// 限流（设计 §9.3）：计数在数据库里（server/cluster/ratelimit.ts），多个节点合计受同一个上限约束。超限时 MCP 返回工具错误（人话），不回 HTTP 429——
// 部分客户端遇到 429 会整条连接报错。OAuth 端点照常 429（server/oauth-server/）。
import { envInt } from "../oauth-server/common.ts";
import { giveBack, rateLimit, _resetRateLimitsForTests } from "../cluster/ratelimit.ts";

export const LIMITS = {
  rpm: () => envInt("KUMI_MCP_RPM", 120),
  dataRpm: () => envInt("KUMI_MCP_DATA_RPM", 60),
  runsConcurrent: () => envInt("KUMI_MCP_RUNS_CONCURRENT", 2),
  runsPerHour: () => envInt("KUMI_MCP_RUNS_PER_HOUR", 30),
  writesPerHour: () => envInt("KUMI_MCP_WRITES_PER_HOUR", 20),
  userRpm: () => envInt("KUMI_MCP_USER_RPM", 240),
};

const MINUTE = 60_000;
const HOUR = 3_600_000;
const take = async (key: string, limit: number, windowMs: number) => (await rateLimit(`mcp:${key}`, limit, windowMs)).ok;

export type Limited = { limit: number; per: "minute" | "hour"; what: "requests" | "data" | "runs" | "writes" | "concurrent" };

/** 每个请求（任意方法）：grant 每分钟、用户每分钟 */
export async function takeRequest(grantId: string, userId: string): Promise<Limited | null> {
  if (!(await take(`grant:${grantId}`, LIMITS.rpm(), MINUTE))) return { limit: LIMITS.rpm(), per: "minute", what: "requests" };
  if (!(await take(`user:${userId}`, LIMITS.userRpm(), MINUTE))) {
    await giveBack(`mcp:grant:${grantId}`);
    return { limit: LIMITS.userRpm(), per: "minute", what: "requests" };
  }
  return null;
}
/** 取数类工具（compute / query / search / fetch） */
export const takeData = async (grantId: string): Promise<Limited | null> => ((await take(`data:${grantId}`, LIMITS.dataRpm(), MINUTE)) ? null : { limit: LIMITS.dataRpm(), per: "minute", what: "data" });
/** 写操作提交 */
export const takeWrite = async (grantId: string): Promise<Limited | null> => ((await take(`writes:${grantId}`, LIMITS.writesPerHour(), HOUR)) ? null : { limit: LIMITS.writesPerHour(), per: "hour", what: "writes" });
/** ask_kumi 每小时 */
export const takeRun = async (grantId: string): Promise<Limited | null> => ((await take(`runs:${grantId}`, LIMITS.runsPerHour(), HOUR)) ? null : { limit: LIMITS.runsPerHour(), per: "hour", what: "runs" });
export const giveRun = (grantId: string): Promise<void> => giveBack(`mcp:runs:${grantId}`);

/** 测试用：清空计数 */
export async function _resetMcpLimitsForTests(): Promise<void> {
  await _resetRateLimitsForTests("mcp:");
}
