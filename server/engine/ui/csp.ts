// 外部 MCP 界面的内容安全策略（交互卡片 §5.7）：由资源元数据里的 _meta.ui.csp 生成，注入到沙箱代理里内层 iframe 的 HTML 头部。
// 默认什么都不许；connectDomains → connect-src，resourceDomains → script / style / img / font / media；frameDomains 一律不放（不许嵌套 iframe）。
// 域名只接受 https 主机名（可带 *. 通配），各最多 20 个；不合规的直接丢掉。
export type McpUiCsp = { connectDomains?: unknown; resourceDomains?: unknown; frameDomains?: unknown; baseUriDomains?: unknown };

const HOST = /^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i;
const MAX = 20;

function domains(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const d of v) {
    if (typeof d !== "string") continue;
    const x = d.trim().replace(/\/+$/, "");
    if (HOST.test(x) && !out.includes(x)) out.push(x);
    if (out.length >= MAX) break;
  }
  return out;
}

export function cspFor(meta: McpUiCsp | undefined): string {
  const res = domains(meta?.resourceDomains).join(" ");
  const conn = domains(meta?.connectDomains).join(" ");
  const sp = (s: string) => (s ? ` ${s}` : "");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${sp(res)}`,
    `style-src 'unsafe-inline'${sp(res)}`,
    `img-src data:${sp(res)}`,
    `font-src${res ? ` ${res}` : " 'none'"}`,
    `media-src${res ? ` ${res}` : " 'none'"}`,
    `connect-src${conn ? ` ${conn}` : " 'none'"}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}
