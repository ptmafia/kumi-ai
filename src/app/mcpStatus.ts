import type { Resource } from "../../shared/types";
import type { Tone } from "@/components/StatusPill";
import { t } from "@/lib/i18n";

/**
 * MCP 服务的状态，连接页（src/features/connections）和 Agent 编辑器的"能力"分区（src/features/agents/capabilities.ts）
 * 共用这一份判断（spec §2 成功标准 5：同一件事只有一种写法）。不依赖 @/api，node 测试可以直接 import。
 */

/**
 * OAuth 连接的授权状态（裁定 M3-2）。服务端在「授权」一开始就把动态注册的 client 信息和 PKCE verifier 写进 secret 列
 * （server/oauth.ts 的 saveClientInformation / saveCodeVerifier，m3-facts §3.2 实测），所以 hasSecret 为真不等于授权完成：
 * - pending：还没发起过授权；
 * - unconfirmed：发起过，但还没用这份凭证连上过服务（授权页可能被关掉了）；
 * - authorized：连接测试成功过。
 */
export type McpAuthState = "none" | "pending" | "unconfirmed" | "authorized";
export function mcpAuthState(r: Pick<Resource, "data" | "hasSecret">): McpAuthState {
  if (r.data?.auth !== "oauth") return "none";
  if (!r.hasSecret) return "pending";
  return r.data?.status === "connected" ? "authorized" : "unconfirmed";
}

/**
 * 一个词概括的连接状态（编辑器里给每个 MCP 服务一个标签）：待授权 > 连接失败 > 待确认 > 已连接 > 未验证。
 * 待授权和连接失败时 Agent 运行时调不到它（unavailable）；待确认可能已经授权完成，只是还没测过，不算不可用。
 */
export type McpConnState = { tone: Tone; label: string; unavailable: boolean };
export function mcpConnState(r: Pick<Resource, "data" | "hasSecret">): McpConnState {
  const auth = mcpAuthState(r);
  if (auth === "pending") return { tone: "warn", label: t("待授权"), unavailable: true };
  if (r.data?.status === "error") return { tone: "err", label: t("连接失败"), unavailable: true };
  if (auth === "unconfirmed") return { tone: "warn", label: t("待确认"), unavailable: false };
  if (r.data?.status === "connected") return { tone: "ok", label: t("已连接"), unavailable: false };
  return { tone: "neutral", label: t("未验证"), unavailable: false };
}

/** "N / M 个工具已选"：已勾选的 / 连接测试发现的（显示时配 tabular-nums）。 */
export function mcpToolsText(r: Pick<Resource, "data">): string {
  const d = (r.data ?? {}) as { tools?: unknown[]; enabledTools?: unknown[] };
  return t("{selected} / {total} 个工具已选", { selected: d.enabledTools?.length ?? 0, total: d.tools?.length ?? 0 });
}
