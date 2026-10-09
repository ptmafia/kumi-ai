// 应用工具（spec 2026-10-06 §8.3）：Kumi 侧的调用。签发应用令牌（工具回调 Kumi 用）、签名请求、经分发 Worker 调到
// 用户 Worker 里的 tools.js；结果交给 Agent。工具编译在 server/engine/tools.ts 的 compileTools 末尾。
import { fail, sha, type Context } from "../../store";
import { readLimited } from "../../network";
import { effectiveScopes, type AppInstallState, type LoadedApp } from "./installs";
import { issueAppToken, revokeAppToken } from "./tokens";
import { signToolRequest } from "./tool-sign";

export const APP_TOOL_TIMEOUT_MS = Math.max(1000, Number(process.env.APP_TOOL_TIMEOUT_MS) || 30_000);
const RESULT_MAX = 256 * 1024;
const RESPONSE_MAX = 1024 * 1024;

/** harness 工具名：app_<应用名可读部分>_<4 位哈希>__<工具名>，≤ 64，只含字母数字下划线 */
export function appToolName(app: Pick<LoadedApp, "ref" | "name">, tool: string): string {
  // 8 位哈希（审查 M9：4 位会撞）；超长时截应用名部分，工具名完整保留（工具名 ≤ 40）
  const tail = `${sha(app.ref).slice(0, 8)}__${tool}`;
  const room = Math.max(0, 64 - "app_".length - tail.length - 1);
  const slug = app.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, Math.min(16, room)).replace(/_+$/, "");
  return `app_${slug ? `${slug}_` : ""}${tail}`;
}

/** 出网白名单：manifest.network + Kumi 公网主机（工具要回调 Kumi） */
function allowListOf(app: LoadedApp): string[] {
  const hosts = new Set(app.manifest.network);
  const pub = process.env.KUMI_PUBLIC_URL;
  if (pub) {
    try {
      hosts.add(new URL(pub).hostname.toLowerCase());
    } catch {
      /* 地址不合法就不加 */
    }
  }
  return [...hosts];
}

export async function callAppTool(ctx: Context, app: LoadedApp, install: AppInstallState, tool: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
  const spec = app.manifest.tools.find((t) => t.name === tool);
  if (!spec) fail(404, "应用没有声明工具 {tool}", { tool });
  const secret = process.env.CF_DISPATCH_SECRET;
  if (!secret) fail(400, "应用工具暂不可用（平台未配置），请联系平台管理员");
  const pub = process.env.KUMI_PUBLIC_URL;
  // 只读工具（effect:"read"）的令牌是只读的：作者声明 read 免审批，就不能借令牌写东西（审查 I5）
  const token = pub ? await issueAppToken(ctx, app.ref, effectiveScopes(app, install), APP_TOOL_TIMEOUT_MS + 30_000, { readOnly: spec!.effect === "read" }) : undefined;
  try {
    return await sendToolCall(app, tool, args, pub, token, signal);
  } finally {
    if (token) await revokeAppToken(token).catch(() => {});
  }
}

/**
 * 工具调用发往的地址：应用的发布地址。APP_TOOL_URL_TEMPLATE（只给本地开发 / 走查：发布地址是子域名、本机解析不了时）
 * 把它换成这个模板，{name} = 发布地址的应用名（子域名的第一段）。生产环境设置了会拒绝启动（server/config.ts）。
 */
function toolBaseUrl(appUrl: string): string {
  const tpl = process.env.APP_TOOL_URL_TEMPLATE;
  if (!tpl) return appUrl;
  try {
    return tpl.replace("{name}", new URL(appUrl).hostname.split(".")[0]);
  } catch {
    return appUrl;
  }
}

async function sendToolCall(app: LoadedApp, tool: string, args: unknown, pub: string | undefined, token: string | undefined, signal?: AbortSignal): Promise<unknown> {
  const secret = process.env.CF_DISPATCH_SECRET!;
  const body = JSON.stringify({ args: args ?? {}, kumi: pub && token ? { url: pub, token, ref: app.ref } : null });
  const headers = { "content-type": "application/json", ...signToolRequest(secret, app.scriptName, allowListOf(app), body, Date.now(), `/__kumi/tools/${tool}`) };
  const timeout = AbortSignal.timeout(APP_TOOL_TIMEOUT_MS);
  let r: Response;
  try {
    // 不跟随重定向：tools.js 能改写包装器的响应，跟随就成了从 Kumi 服务端发起、带着令牌的内网请求（审查 I2）
    r = await fetch(new URL(`__kumi/tools/${tool}`, toolBaseUrl(app.url)), { method: "POST", headers, body, redirect: "manual", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    if (timeout.aborted) fail(504, "应用工具超过 {seconds} 秒没有返回", { seconds: Math.round(APP_TOOL_TIMEOUT_MS / 1000) });
    fail(502, "调用应用工具失败：{error}", { error: (e as Error).message });
  }
  if (r!.status >= 300 && r!.status < 400) fail(502, "应用工具返回了重定向，已拒绝");
  let text: string;
  try {
    // 先限量读再判断 256 KB：不把任意大的响应整个读进共享进程的内存
    text = await readLimited(r!, RESPONSE_MAX);
  } catch (e) {
    if ((e as Error).message.includes("大小")) fail(502, "应用工具的返回超过大小限制（1 MB）");
    fail(502, "应用工具的返回读取失败：{error}", { error: (e as Error).message });
  }
  let out: { ok?: boolean; result?: unknown; error?: string };
  try {
    out = JSON.parse(text!);
  } catch {
    fail(502, "应用工具返回了无法识别的内容（HTTP {status}）", { status: r!.status });
  }
  if (!out!.ok) {
    const status = r!.status >= 400 && r!.status < 500 && r!.status !== 404 ? r!.status : 502;
    // 应用自己返回的错误原样转给调用方（应用作者的文案，不翻译）
    if (out!.error) fail(status, out!.error);
    fail(status, "应用工具调用失败（HTTP {status}）", { status: r!.status });
  }
  const result = out!.result;
  const serialized = JSON.stringify(result ?? null);
  if (Buffer.byteLength(serialized) > RESULT_MAX) return { truncated: true, note: "结果超过 256 KB，已截断", preview: serialized.slice(0, 64 * 1024) };
  return result;
}

/** MCP 的工具结果（交互卡片 §5.3）：content 给模型，structuredContent / _meta 给界面 */
export type CallToolResult = { content: { type: string; [k: string]: unknown }[]; structuredContent?: Record<string, unknown>; isError?: boolean; _meta?: Record<string, unknown> };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * tools.js 的返回值 → CallToolResult：已经是这个形状（有 content 数组或 structuredContent 对象）时原样使用（只留认识的字段）；
 * 否则照旧包成一段 JSON 文本。
 */
export function toCallToolResult(value: unknown): CallToolResult {
  if (isObj(value) && (Array.isArray(value.content) || isObj(value.structuredContent))) {
    const content = Array.isArray(value.content) ? value.content.filter((c): c is CallToolResult["content"][number] => isObj(c) && typeof c.type === "string") : [];
    return {
      content,
      ...(isObj(value.structuredContent) ? { structuredContent: value.structuredContent } : {}),
      ...(value.isError === true ? { isError: true } : {}),
      ...(isObj(value._meta) ? { _meta: value._meta } : {}),
    };
  }
  return { content: [{ type: "text", text: JSON.stringify(value ?? null) }] };
}
