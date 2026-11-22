// 域名所有权验证的 token 与接入指引的两条 DNS 记录（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3）。
//
// token = HMAC(主密钥派生的 domain-verify 密钥, "domain-verify:v1:<workspaceId>:<host>") 的前 32 位十六进制：按工作空间推导、不入库。
// 换工作空间就换 token：旧工作空间留下的悬空 CNAME / TXT 对别的工作空间无效（谁先证明所有权谁得到，避免抢注）。
import { createHmac } from "node:crypto";
import { derivedKey } from "../store.ts";
import { registrableDomain } from "../../shared/domains/host.ts";
import { VERIFY_RECORD_PREFIX, type DnsRecord } from "../../shared/domains/api.ts";

export function verifyToken(workspaceId: string, host: string): string {
  return createHmac("sha256", derivedKey("domain-verify")).update(`domain-verify:v1:${workspaceId}:${host}`).digest("hex").slice(0, 32);
}

/** TXT 记录值（kumi-verify=<token>）：检测时与 _kumi-verify.<host> 或主域上同名记录的值比对 */
export const verifyValue = (workspaceId: string, host: string): string => `kumi-verify=${verifyToken(workspaceId, host)}`;

/** 主机相对主域的那一段（在 DNS 后台里填的「主机记录」）：lp.brand.co.uk → lp；根域名 → "" */
function relative(host: string): string {
  const apex = registrableDomain(host);
  return host === apex ? "" : host.slice(0, -(apex.length + 1));
}

/**
 * 接入指引的两条记录，一次给全（用户登录一次 DNS 后台就能改完）：
 *   TXT   _kumi-verify.lp → kumi-verify=<token>
 *   CNAME lp              → <CF_SAAS_CNAME_TARGET>（根域名为 @，要靠 DNS 服务商的 ALIAS / CNAME 拉平）
 */
export function dnsRecords(workspaceId: string, host: string, cnameTarget: string): DnsRecord[] {
  const rel = relative(host);
  return [
    { type: "TXT", name: `${VERIFY_RECORD_PREFIX}.${host}`, hostLabel: rel ? `${VERIFY_RECORD_PREFIX}.${rel}` : VERIFY_RECORD_PREFIX, value: verifyValue(workspaceId, host) },
    { type: "CNAME", name: host, hostLabel: rel || "@", value: cnameTarget },
  ];
}
