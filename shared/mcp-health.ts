// MCP 连接健康与「用到时才提醒」（server/mcp-health.ts、server/engine/mcp-notice.ts）前后端共用的形状。

/** auth = 凭据无效或已过期（OAuth 型可以重新授权）；unreachable = 其余连不上（地址、超时、服务出错） */
export type McpProblem = "auth" | "unreachable";

/** 一个 MCP 连接最近一次连不上（GET /mcp/health 的一项；连上了就没有这一项） */
export type McpHealthInfo = { problem: McpProblem; /** 给人看的一句原因（简体中文原文，前端 serverText 翻译） */ reason: string; failedAt: number };

/**
 * 会话里的「用到时才提醒」：run_notice 事件 data.mcp（模型调用了这个 MCP 的工具、因连不上没做成；同一运行同一服务只发一次）。
 * reauth：OAuth 型、且原因是凭据无效或已过期——提醒里给「重新授权」；否则给「去检查连接」。
 */
export type McpNoticeServer = { id: string; name: string; reauth: boolean; reason: string };

/** run_notice 的 data.mcp → 形状对就返回（前端解析事件用；不对返回 null） */
export function parseMcpNotice(v: unknown): McpNoticeServer | null {
  const o = v as Partial<McpNoticeServer> | null;
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !o.id || typeof o.name !== "string") return null;
  return { id: o.id, name: o.name, reauth: o.reauth === true, reason: typeof o.reason === "string" ? o.reason : "" };
}
