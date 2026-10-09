/**
 * MCP Apps（规范 2026-01-26）宿主端的消息结构（交互卡片 §5.1）：JSON-RPC 2.0 信封与 Kumi 处理的请求参数。
 * 方法名与参数对照 @modelcontextprotocol/ext-apps 1.3.2 的 spec.types（tests/ui-host-browser.test.ts 用官方 App / AppBridge 做一致性测试）。
 */
import { z } from "zod";

export const PROTOCOL_VERSION = "2026-01-26";
/** Kumi 应用的扩展：hostCapabilities.extensions 里的键，外部 MCP 界面看不到 */
export const KUMI_EXTENSION = "ai.kumi/app";

export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  /** 应用自己的失败（权限、校验、平台错误……）：data 里带 status / code */
  server: -32000,
  /** 握手（ui/initialize）之前的请求 */
  notInitialized: -32002,
  /** 超过每个视图每分钟的请求上限 */
  rateLimited: -32003,
} as const;

const id = z.union([z.string().max(200), z.number()]);
/** JSON-RPC 2.0：请求（有 id + method）、通知（只有 method）、响应（有 id + result / error） */
export const envelope = z.union([
  z.object({ jsonrpc: z.literal("2.0"), id, method: z.string().max(200), params: z.unknown().optional() }),
  z.object({ jsonrpc: z.literal("2.0"), method: z.string().max(200), params: z.unknown().optional() }),
  z.object({ jsonrpc: z.literal("2.0"), id, result: z.unknown() }),
  z.object({ jsonrpc: z.literal("2.0"), id, error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }) }),
]);
export type Envelope = z.infer<typeof envelope>;

const contentBlock = z.object({ type: z.string() }).passthrough();
const obj = z.record(z.unknown());

/** 界面 → 宿主的请求与通知参数（只列 Kumi 处理的） */
export const params = {
  "ui/initialize": z.object({ protocolVersion: z.string(), appInfo: z.object({ name: z.string() }).passthrough(), appCapabilities: obj.optional() }).passthrough(),
  "tools/call": z.object({ name: z.string().min(1).max(200), arguments: obj.optional() }).passthrough(),
  "resources/read": z.object({ uri: z.string().min(1).max(2000) }).passthrough(),
  "ui/message": z.object({ role: z.literal("user"), content: z.array(contentBlock).min(1).max(20) }).passthrough(),
  "ui/update-model-context": z.object({ content: z.array(contentBlock).max(20).optional(), structuredContent: obj.optional() }).passthrough(),
  "ui/open-link": z.object({ url: z.string().min(1).max(4000) }).passthrough(),
  "ui/request-display-mode": z.object({ mode: z.enum(["inline", "fullscreen", "pip"]) }).passthrough(),
  "ui/notifications/size-changed": z.object({ width: z.number().optional(), height: z.number().optional() }).passthrough(),
  "notifications/message": z.object({ level: z.string().optional(), data: z.unknown().optional() }).passthrough(),
  "notifications/cancelled": z.object({ requestId: id, reason: z.string().optional() }).passthrough(),
  "kumi/invoke": z.object({ capability: z.string().min(1).max(100), args: z.unknown().optional() }).strict(),
  ping: z.unknown(),
} as const;

export type DisplayMode = "inline" | "fullscreen" | "pip";
/** Kumi 里的视图位置：会话里的卡片、右侧分栏、应用页 */
export type UiView = "inline" | "side" | "page";
/** MCP CallToolResult（只用到的字段） */
export type CallToolResult = { content?: { type: string; [k: string]: unknown }[]; structuredContent?: Record<string, unknown>; isError?: boolean; _meta?: Record<string, unknown> };
export type HostContext = {
  theme?: "light" | "dark";
  locale?: string;
  timeZone?: string;
  displayMode?: DisplayMode;
  availableDisplayModes?: DisplayMode[];
  containerDimensions?: { width?: number; maxWidth?: number; height?: number; maxHeight?: number };
  platform?: "web" | "desktop" | "mobile";
  [k: string]: unknown;
};

/** 协议里的显示模式：内联卡片是 inline；侧边分栏与应用页都是 fullscreen（Kumi 自己的 view 写在扩展里） */
export const displayModeOf = (view: UiView): DisplayMode => (view === "inline" ? "inline" : "fullscreen");
