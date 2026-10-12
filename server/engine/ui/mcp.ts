// 外部 MCP 界面（MCP Apps 宿主，交互卡片 §5.7）的服务端：工具结果拆分、界面资源预取与缓存、沙箱代理的源。
import { createHash } from "node:crypto";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { repo } from "../../db/data-source.ts";
import { McpUiResources } from "../../db/entities.ts";
import { fail, now, type Context } from "../../store";

export const MCP_UI_MIME = "text/html;profile=mcp-app";
export const MCP_UI_EXTENSION = "io.modelcontextprotocol/ui";
const RESULT_MAX = 120_000;
const KEEP_SHAS = 5;
const resourceMaxBytes = () => Math.max(1024, Number(process.env.MCP_UI_RESOURCE_MAX_BYTES) || 2 * 1024 * 1024);

/** 平台给外部 MCP 界面用的沙箱代理域名（与 Kumi、应用子域名都不同站）；没配时外部界面不可用 */
export const sandboxDomain = () => (process.env.MCP_APPS_SANDBOX_DOMAIN ?? "").trim().toLowerCase();

/** 工具的界面元数据：_meta.ui.resourceUri（兼容旧键 _meta["ui/resourceUri"]）与 visibility */
export function toolUiMeta(t: { _meta?: Record<string, unknown> } | undefined): { resourceUri?: string; visibility?: string[] } {
  const meta = t?._meta ?? {};
  const ui = (meta.ui ?? {}) as { resourceUri?: unknown; visibility?: unknown };
  const uri = typeof ui.resourceUri === "string" ? ui.resourceUri : typeof meta["ui/resourceUri"] === "string" ? (meta["ui/resourceUri"] as string) : undefined;
  const visibility = Array.isArray(ui.visibility) ? ui.visibility.filter((v): v is string => typeof v === "string") : undefined;
  return { ...(uri && uri.startsWith("ui://") ? { resourceUri: uri } : {}), ...(visibility ? { visibility } : {}) };
}
/** 只给界面的工具（visibility 里没有 model）不给 Agent */
export const visibleToModel = (t: { _meta?: Record<string, unknown> }) => {
  const v = toolUiMeta(t).visibility;
  return !v || v.includes("model");
};

type McpResult = { content?: { type: string; text?: unknown; data?: unknown; mimeType?: unknown }[]; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown>; isError?: boolean };

/**
 * MCP 工具结果 → harness 的工具结果（不论开没开界面）：模型拿 content 里的文字、图片；content 里没有文字时拿 structuredContent 的 JSON；
 * _meta 不给模型；超过 120 KB 截断。details 给界面（mcp_ui）或只记 structuredContent（mcp_result）。
 */
export function mcpToolResult(result: McpResult, details: Record<string, unknown> | undefined): AgentToolResult<any> {
  const blocks = (result.content ?? []).filter((c) => (c.type === "text" && typeof c.text === "string") || (c.type === "image" && typeof c.data === "string" && typeof c.mimeType === "string"));
  let content: { type: string; text?: string; data?: string; mimeType?: string }[] = blocks.some((c) => c.type === "text") ? (blocks as never) : [{ type: "text", text: JSON.stringify(result.structuredContent ?? null, null, 2) }, ...(blocks as never[])];
  let total = 0;
  content = content.map((c) => {
    if (c.type !== "text") return c;
    const room = Math.max(0, RESULT_MAX - total);
    const text = String(c.text);
    total += text.length;
    return text.length > room ? { type: "text", text: text.slice(0, room) + `\n（结果超过 ${RESULT_MAX / 1000} KB，已截断）` } : c;
  });
  const d = details ?? (result.structuredContent ? { kind: "mcp_result", structuredContent: result.structuredContent } : {});
  return { content: content as AgentToolResult<any>["content"], details: d };
}

/** 沙箱代理的源：https://<h>.<域名>（h = sha256(工作空间:MCP 资源) 前 16 位，不同空间、不同服务各一个源）；本机域名（*.localhost）用 http + Kumi 的端口 */
export function mcpProxyOrigin(workspaceId: string, mcpId: string): string {
  const domain = sandboxDomain();
  if (!domain) fail(400, "平台没有配置 MCP 界面的沙箱域名，请联系平台管理员");
  const h = createHash("sha256").update(`${workspaceId}:${mcpId}`).digest("hex").slice(0, 16);
  if (/(^|\.)localhost$/.test(domain)) {
    let port = process.env.PORT ?? "";
    try {
      port = new URL(process.env.KUMI_PUBLIC_URL ?? "").port || port;
    } catch {
      /* 没配公网地址就用监听端口 */
    }
    return `http://${h}.${domain}${port ? `:${port}` : ""}`;
  }
  return `https://${h}.${domain}`;
}

/**
 * 取界面资源并缓存（编译 MCP 工具时在后台做）：MIME 必须是 text/html;profile=mcp-app、不超过 MCP_UI_RESOURCE_MAX_BYTES；
 * 按 sha256 存（同一 URI 内容变了就是新 sha，审计能查到当时展示的是哪一版），同一 URI 只留最近 5 个。取不到返回 null（这次只显示文字）。
 */
export async function fetchUiResource(ctx: Context, mcpId: string, uri: string, client: { readResource(uri: string, o?: { timeoutMs?: number }): Promise<any> }): Promise<string | null> {
  try {
    const r = await client.readResource(uri, { timeoutMs: 15_000 });
    const c = (r?.contents ?? []).find((x: any) => x.uri === uri) ?? r?.contents?.[0];
    if (!c || String(c.mimeType ?? "").replace(/\s+/g, "") !== MCP_UI_MIME) return null;
    const html = typeof c.text === "string" ? c.text : typeof c.blob === "string" ? Buffer.from(c.blob, "base64").toString("utf8") : null;
    if (html === null || Buffer.byteLength(html) > resourceMaxBytes()) return null;
    const sha = createHash("sha256").update(html).digest("hex");
    const ui = (c._meta?.ui ?? {}) as { csp?: unknown; domain?: unknown; prefersBorder?: unknown };
    const meta = JSON.stringify({ ...(ui.csp ? { csp: ui.csp } : {}), ...(typeof ui.domain === "string" ? { domain: ui.domain } : {}), ...(typeof ui.prefersBorder === "boolean" ? { prefersBorder: ui.prefersBorder } : {}) });
    const rp = repo(McpUiResources);
    if (!(await rp.findOne({ where: { workspaceId: ctx.workspaceId, sha }, select: { sha: true } })))
      await rp.insert({ workspaceId: ctx.workspaceId, sha, mcpId, uri, html, meta, createdAt: now() }).catch(() => undefined);
    const all = await rp.find({ where: { workspaceId: ctx.workspaceId, mcpId, uri }, select: { sha: true, createdAt: true }, order: { createdAt: "DESC" } });
    for (const old of all.slice(KEEP_SHAS)) await rp.delete({ workspaceId: ctx.workspaceId, sha: old.sha });
    return sha;
  } catch {
    return null;
  }
}

export async function readUiResource(ctx: Context, mcpId: string, sha: string) {
  const row = await repo(McpUiResources).findOne({ where: { workspaceId: ctx.workspaceId, sha, mcpId } });
  if (!row) fail(404, "这个界面已经不在了");
  return row!;
}
