// 外部 AI 客户端连接 Kumi 的三项权限（MCP 服务端设计 §4.4）：同意页、已连接的外部应用、确认卡共用一套叫法。
// 文案用函数取：MCP Apps 确认卡在宿主告诉语言之后才切语言，模块顶层求值会停在默认语言。
import { t } from "@/lib/i18n";

export const MCP_SCOPES = ["kumi:read", "kumi:run", "kumi:write"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const isMcpScope = (s: string): s is McpScope => (MCP_SCOPES as readonly string[]).includes(s);

/** 同意页上的名字与一句白话 */
export function scopeName(s: McpScope): string {
  return s === "kumi:read" ? t("查数和看背景（只读）") : s === "kumi:run" ? t("让 Kumi 助手替你做事") : t("提交写操作");
}

export function scopeHelp(s: McpScope): string {
  return s === "kumi:read"
    ? t("查业务对象、按 Kumi 的口径算指标、看背景信息，不会改动任何内容。")
    : s === "kumi:run"
      ? t("会用你的积分；Kumi 运行里要改东西时仍会问你。")
      : t("建自动化、改预算这类事，每次都要你在对话里或 Kumi 里点「允许」才执行。");
}

/** 列表里的短名 */
export function scopeShort(s: McpScope): string {
  return s === "kumi:read" ? t("只读") : s === "kumi:run" ? t("交给 Kumi 做事") : t("提交写操作");
}

/** 回跳地址的主机怎么写给人看：本机回环地址（服务端统一写成 localhost）是「这台电脑上的应用」，自定义 scheme 是系统打开的应用 */
export function redirectHostText(host: string): { host: string; note: string | null } {
  if (!host) return { host: "—", note: null };
  if (host === "localhost") return { host, note: t("这台电脑上的应用") };
  if (host.endsWith("://")) return { host, note: t("由系统打开的应用") };
  return { host, note: null };
}
