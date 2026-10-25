// 已验证宿主白名单（设计 §7.2 第 4 层、D11）：只有同时满足
//   ① 客户端声明了 MCP Apps 扩展（io.modelcontextprotocol/ui，支持 text/html;profile=mcp-app）；
//   ② clientInfo.name 在这里（实测确认「只给界面的工具不进模型的工具列表」且「结果 _meta 不进模型上下文」）；
//   ③ 工作空间没关「在外部客户端里直接确认」
// 时，写工具结果才带一次性确认凭据、才登记 kumi_confirm_decide。保证不了就不显示「允许」，只给「在 Kumi 里确认」。
// clientInfo 是客户端程序自报的：伪造它的是客户端程序本身而不是模型，这一威胁靠 OAuth 同意与「高风险只在 Kumi 确认」兜底（威胁模型 T3）。
// 运维可以用 KUMI_MCP_TRUSTED_HOSTS（逗号分隔的 clientInfo.name）追加——只加实测通过的宿主。

/** 初始白名单：ChatGPT（官方文档明确隐藏 visibility 不含 model 的工具，并在用户批准前不把参数交给界面） */
export const VERIFIED_HOSTS: readonly string[] = ["chatgpt", "openai-mcp"];

const norm = (s: string) => s.trim().toLowerCase();

/** clientInfo.name 在不在白名单（大小写、首尾空白不敏感；完全相等，不做前缀匹配） */
export function isVerifiedHost(name: string | undefined | null): boolean {
  if (!name) return false;
  const extra = String(process.env.KUMI_MCP_TRUSTED_HOSTS ?? "")
    .split(",")
    .map(norm)
    .filter(Boolean);
  const n = norm(name);
  return [...VERIFIED_HOSTS.map(norm), ...extra].includes(n);
}

/** 是不是 ChatGPT（确认卡资源的 _meta.ui.domain 只给它，设计 2026-10-25-m G7） */
export function isChatGptHost(name: string | undefined | null): boolean {
  return !!name && ["chatgpt", "openai-mcp"].includes(norm(name));
}

/** MCP Apps 扩展的 id 与界面资源的 MIME */
export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const UI_MIME = "text/html;profile=mcp-app";

/** 客户端能力里有没有 MCP Apps 扩展（并支持 mcp-app 的 HTML） */
export function supportsUi(caps: Record<string, unknown> | undefined | null): boolean {
  const ext = (caps as { extensions?: Record<string, { mimeTypes?: unknown }> } | undefined)?.extensions?.[UI_EXTENSION];
  if (!ext) return false;
  const types = Array.isArray(ext.mimeTypes) ? ext.mimeTypes : [];
  return types.length === 0 || types.includes(UI_MIME);
}
