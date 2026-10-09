// 应用工具界面在会话里的纯逻辑（交互卡片 §5.5）：认出 app_ui 结果、能不能内联、高度、实例上限。
import type { CallToolResult } from "./schema";

/** 应用工具结果里给界面的部分（server/engine/tools.ts appToolResult） */
export type AppUiDetails = {
  kind: "app_ui";
  v: 1;
  appRef: string;
  appVersion: number;
  tool: string;
  entry: string;
  prefersBorder?: boolean;
  height?: number;
  result: CallToolResult;
};

/** 外部 MCP 工具结果里给界面的部分（server/engine/ui/mcp.ts）：界面 HTML 按 sha 存在 Kumi，经沙箱代理显示 */
export type McpUiDetails = {
  kind: "mcp_ui";
  v: 1;
  mcpId: string;
  resourceUri: string;
  resourceSha: string;
  result: CallToolResult;
};
export type UiViewDetails = AppUiDetails | McpUiDetails;

export function appUiOf(s: { status: string; details?: unknown }): UiViewDetails | null {
  const d = s.details as UiViewDetails | undefined;
  if (s.status !== "done" || !d) return null;
  if (d.kind === "app_ui" && typeof d.appRef === "string" && typeof d.entry === "string") return d;
  if (d.kind === "mcp_ui" && typeof d.mcpId === "string" && /^[a-f0-9]{64}$/.test(String(d.resourceSha))) return d;
  return null;
}

/** 同一会话里「同一个界面」的键：应用 × 工具，或 MCP 服务 × 界面资源（只有最新的结果自动加载） */
export const viewKeyOf = (d: UiViewDetails) => (d.kind === "app_ui" ? `app\0${d.appRef}\0${d.tool}` : `mcp\0${d.mcpId}\0${d.resourceUri}`);

/**
 * 会话里能不能内联渲染这个应用：只接受 https、与 Kumi 不同源，而且必须是子域名形式发布——
 * 路径形式（https://<分发 Worker>/<应用名>/）所有应用共用一个源，宿主按源认不出是哪个应用。
 */
export function inlineSupported(appUrl: string, hostOrigin: string): boolean {
  try {
    const u = new URL(appUrl);
    return u.protocol === "https:" && u.origin !== hostOrigin && (u.pathname === "/" || u.pathname === "");
  } catch {
    return false;
  }
}

export const INLINE_MIN_HEIGHT = 120;
export const INLINE_MAX_HEIGHT = 560;
/** 内联高度夹在 [120, min(560, 70vh)] */
export const clampInlineHeight = (h: number, viewportHeight: number) => Math.round(Math.max(INLINE_MIN_HEIGHT, Math.min(h, INLINE_MAX_HEIGHT, viewportHeight * 0.7)));

/** 一个会话同时最多这么多个活的内联视图 */
export const MAX_LIVE_VIEWS = 4;
/** 离开视口（超过一屏）这么久就卸载，保留占位与高度 */
export const OFFSCREEN_UNLOAD_MS = 10_000;

/** 活的视图超过上限时要卸载的：不在视口里的、最久没进过视口的先卸 */
export function pickEvictions(live: { id: string; lastSeen: number; visible: boolean }[], max = MAX_LIVE_VIEWS): string[] {
  const extra = live.length - max;
  if (extra <= 0) return [];
  return live
    .filter((v) => !v.visible)
    .sort((a, b) => a.lastSeen - b.lastSeen)
    .slice(0, extra)
    .map((v) => v.id);
}
