// 元数据（设计 §4.1）：RFC 9728 受保护资源元数据（路径插入式 + 根路径回退）与 RFC 8414 授权服务元数据（openid-configuration 同内容）。
// 地址一律按 KUMI_PUBLIC_URL（mcpBase）拼，不信任 Host 头（生产）。
import { SCOPES, resourceOf } from "./common.ts";

export function protectedResourceMetadata(base: string) {
  return {
    resource: resourceOf(base),
    authorization_servers: [base],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Kumi",
    resource_documentation: `${base}/#/settings/connected-apps`,
  };
}

export function authorizationServerMetadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    // offline_access：Claude 看到它才在授权请求里追加（Kumi 总是发刷新令牌）；受保护资源元数据不带
    scopes_supported: [...SCOPES, "offline_access"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${base}/#/settings/connected-apps`,
  };
}

/** 受保护资源元数据的地址（401 的 WWW-Authenticate 里给它） */
export const resourceMetadataUrl = (base: string) => `${base}/.well-known/oauth-protected-resource/mcp`;

/**
 * 401 / 403 的 WWW-Authenticate 头。401 默认要全部 scope：Claude 等客户端按它申请权限，只要只读的话同意页上写操作默认不勾、
 * 写工具不出现在工具列表里，用户第一次提交写操作就走不通（设计 2026-10-25-m G2）。同意页仍按角色收紧、用户可以去掉；写操作每次另要人确认。
 */
export function bearerChallenge(base: string, o: { scope?: string; error?: "invalid_token" | "insufficient_scope"; description?: string } = {}): string {
  const parts = [`resource_metadata="${resourceMetadataUrl(base)}"`, `scope="${o.scope ?? SCOPES.join(" ")}"`];
  if (o.error) parts.unshift(`error="${o.error}"`);
  if (o.description) parts.push(`error_description="${o.description.replace(/["\\]/g, "")}"`);
  return `Bearer ${parts.join(", ")}`;
}
