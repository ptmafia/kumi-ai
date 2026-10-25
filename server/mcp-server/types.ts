// 对外工具的统一形状（server/mcp-server/server.ts 登记、调度）。
import type { Context } from "../store.ts";
import type { Locale } from "../../shared/i18n/index.ts";
import type { Scope } from "../oauth-server/common.ts";
import type { McpSettings } from "../oauth-server/grants.ts";
import type { ToolResult } from "./format.ts";

/** 发起这次请求的客户端（2026-07-28：每个请求的 _meta 自带；旧版：initialize 时声明） */
export type ClientView = {
  name: string;
  version: string;
  capabilities: Record<string, unknown>;
  /** 声明了 MCP Apps 扩展 */
  ui: boolean;
  /** 支持的 elicitation 模式（空对象 = 只有 form，规范的旧写法） */
  elicitation: { form: boolean; url: boolean };
  /** clientInfo.name 在已验证宿主白名单里 */
  verifiedHost: boolean;
  era: "modern" | "legacy";
};

/** 解密后的多轮往返状态（requestState，server/mcp-server/state.ts） */
export type McpState = {
  v: 1;
  /** grant id（换了 grant 一律不认） */
  g: string;
  /** 工具名 */
  t: string;
  /** 参数哈希 */
  h: string;
  /** 过期时间（毫秒） */
  e: number;
  /** 这次往返在等什么：confirm 写操作的确认 · run ask_kumi 的运行 */
  k: "confirm" | "run";
  /** 动作 id（确认）/ 运行 id（运行） */
  a?: string;
  r?: string;
  /** 运行里在等的那一步（确认或提问）的动作 id */
  p?: string;
  /** 这一轮问的是什么：form / url / answer */
  m?: "form" | "url" | "answer";
};

export type ToolCall = {
  /** 这次调用的工具名 */
  tool: string;
  ctx: Context;
  lang: Locale;
  base: string;
  args: Record<string, any>;
  signal: AbortSignal;
  client: ClientView;
  settings: McpSettings;
  /** 发一条进度（没给 progressToken 时什么都不做） */
  progress: (message: string) => void;
  /** 多轮往返的回答（只来自协议层，模型碰不到） */
  inputResponses?: Record<string, unknown>;
  state: McpState | null;
};

/** 多轮往返：要客户端先问人再重发 */
export type InputRequiredOut = { resultType: "input_required"; inputRequests?: Record<string, unknown>; requestState?: string };

export type McpTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  /** 四个注解都显式给出（ChatGPT 目录要求；含义见设计 2026-10-25-m §3：按「确认后会发生什么」标，不因为有确认就标成非破坏性） */
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  /** 要哪个 scope */
  scope: Scope;
  /** 只给界面（MCP Apps，_meta.ui.visibility: ["app"]） */
  appOnly?: boolean;
  /** 取数类（compute / query / search / fetch）：另算每分钟上限 */
  data?: boolean;
  _meta?: Record<string, unknown>;
  /** 这次请求里登不登记（例如只给白名单宿主的确认工具）；不给 = 总登记 */
  available?: (o: { client: ClientView; settings: McpSettings; ctx: Context }) => boolean;
  run: (c: ToolCall) => Promise<ToolResult | InputRequiredOut>;
};
