/**
 * 连接改了地址时密钥怎么办（安全复审 G；遗留 b 扩到自定义 HTTP 工具与模型连接）：服务端保存（server/api.ts、server/mcp.ts）
 * 与表单提示（src/features/connections/form.ts、src/features/settings/providers/providerForm.ts）共用这一个判定。
 */

/** 地址的来源（协议 + 主机 + 端口）；解析不了（或没有来源，如 builtin:xxx）时原样 */
export const originOf = (url: unknown): string => {
  try {
    const o = new URL(String(url ?? "")).origin;
    return o === "null" ? String(url ?? "") : o;
  } catch {
    return String(url ?? "");
  }
};

/**
 * 保存连接时密钥栏写什么（undefined = 不动，"" = 清空，其它 = 新密钥）。
 *   - 地址的来源（协议 / 主机 / 端口）变了：清空 Bearer 密钥与 OAuth 凭据（同一列）——不能把给 A 服务的凭据带到 B 服务去；
 *     同一次请求里给了新密钥（非空）就用新的。OAuth 连接换了来源一律清空，要重新授权；
 *   - 来源没变：OAuth 连接的凭据归授权流程管（一直是 OAuth 时不动，改成 OAuth 时清空）；从 OAuth 改成别的且没给密钥时清空；其余照请求。
 * 没有 auth 的连接（HTTP 工具、模型连接）只看来源。
 */
export function mcpSecretOnSave(old: { url?: unknown; auth?: unknown } | null, next: { url?: unknown; auth?: unknown }, given: string | undefined): string | undefined {
  const wasOauth = old?.auth === "oauth";
  const isOauth = next.auth === "oauth";
  if (old && originOf(old.url) !== originOf(next.url)) return !isOauth && given ? given : "";
  if (isOauth && wasOauth) return undefined;
  if (isOauth && !wasOauth) return "";
  if (!isOauth && wasOauth && given === undefined) return "";
  return given;
}

/** 各类连接的地址在 data 里的字段：MCP / HTTP 工具是 url，模型连接是 baseUrl（内置服务商没有地址，按服务商算：builtin:<服务商>） */
export const connectionUrlOf = (kind: string, data: unknown): unknown => {
  const d = (data ?? {}) as { url?: unknown; baseUrl?: unknown; protocol?: unknown; builtinProvider?: unknown };
  if (kind !== "provider") return d.url;
  return d.protocol === "builtin" ? `builtin:${String(d.builtinProvider ?? "")}` : d.baseUrl;
};

/** 按连接种类算保存时的密钥栏（mcp / tool / provider 走同一判定，其它照请求） */
export function connectionSecretOnSave(kind: string, oldData: unknown | null, data: unknown, given: string | undefined): string | undefined {
  if (kind !== "mcp" && kind !== "tool" && kind !== "provider") return given;
  const auth = (d: unknown) => (kind === "mcp" ? (d as { auth?: unknown } | null)?.auth : undefined);
  return mcpSecretOnSave(oldData ? { url: connectionUrlOf(kind, oldData), auth: auth(oldData) } : null, { url: connectionUrlOf(kind, data), auth: auth(data) }, given);
}
