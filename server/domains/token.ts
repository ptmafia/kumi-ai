// 域名所有权验证的 token 与接入指引的两条 DNS 记录（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3）。
//
// token = HMAC(主密钥派生的 domain-verify 密钥, "domain-verify:v1:<workspaceId>:<host>") 的前 32 位十六进制：按工作空间推导、不入库。
// 换工作空间就换 token：旧工作空间留下的悬空 CNAME / TXT 对别的工作空间无效（谁先证明所有权谁得到，避免抢注）。
import { createHmac } from "node:crypto";
import { derivedKey } from "../store.ts";
import { registrableDomain } from "./host.ts";
import { VERIFY_RECORD_PREFIX, type DnsRecord, type DomainCfValidation } from "../../shared/domains/api.ts";

/**
 * 统一成小写 ascii（punycode）主机名再算：同一个域名的 Unicode 写法、大小写、结尾的点都得到同一个 token。
 * 转不成合法主机名的直接抛错（调用方应先经 normalizeHostStrict），免得算出一个永远对不上的 token。
 */
export function asciiHost(host: string): string {
  const raw = String(host ?? "").trim().toLowerCase().replace(/\.+$/, "");
  let h = "";
  try {
    h = new URL(`http://${raw}/`).hostname;
  } catch {
    /* 下面按不合法处理 */
  }
  // i18n-ignore：结构 · ascii 主机名的字符集
  if (!h || !/^[a-z0-9.-]+$/.test(h)) throw new Error(`不是合法的主机名：${host}`);
  return h;
}

export function verifyToken(workspaceId: string, host: string): string {
  return createHmac("sha256", derivedKey("domain-verify")).update(`domain-verify:v1:${workspaceId}:${asciiHost(host)}`).digest("hex").slice(0, 32);
}

/** TXT 记录值（kumi-verify=<token>）：检测时与 _kumi-verify.<host> 或主域上同名记录的值比对 */
export const verifyValue = (workspaceId: string, host: string): string => `kumi-verify=${verifyToken(workspaceId, host)}`;

/** 主机相对主域的那一段（在 DNS 后台里填的「主机记录」）：lp.brand.co.uk → lp；根域名 → "" */
function relative(host: string): string {
  const apex = registrableDomain(host);
  return host === apex ? "" : host.slice(0, -(apex.length + 1));
}

/** 完整记录名在主域 DNS 后台里填的「主机记录」：_acme-challenge.lp.brand.com → _acme-challenge.lp；主域本身 → @ */
function labelOf(name: string, host: string): string {
  const apex = registrableDomain(host);
  return name === apex ? "@" : name.endsWith(`.${apex}`) ? name.slice(0, -(apex.length + 1)) : name;
}

/**
 * 接入指引的记录，一次给全（用户登录一次 DNS 后台就能改完）：
 *   TXT   _kumi-verify.lp → kumi-verify=<token>                      （Kumi 的所有权验证）
 *   预验证（validation.method = txt，C3）另加：
 *   TXT   _cf-custom-hostname.lp → <域名服务给的值>                   （主机名预验证）
 *   TXT   _acme-challenge.lp → <域名服务给的值>                       （证书预验证；值暂时没有时不列）
 *   CNAME lp              → <CF_SAAS_CNAME_TARGET>（根域名为 @，要靠 DNS 服务商的 ALIAS / CNAME 拉平）；预验证时标 afterCert：证书签好再切
 */
export function dnsRecords(workspaceId: string, rawHost: string, cnameTarget: string, validation: DomainCfValidation | null = null): DnsRecord[] {
  const host = asciiHost(rawHost);
  const rel = relative(host);
  const txt = validation?.method === "txt";
  return [
    { type: "TXT", name: `${VERIFY_RECORD_PREFIX}.${host}`, hostLabel: rel ? `${VERIFY_RECORD_PREFIX}.${rel}` : VERIFY_RECORD_PREFIX, value: verifyValue(workspaceId, host), purpose: "verify" },
    ...(txt && validation!.ownership ? [{ type: "TXT" as const, name: validation!.ownership.name, hostLabel: labelOf(validation!.ownership.name, host), value: validation!.ownership.value, purpose: "cf_ownership" as const }] : []),
    ...(txt ? validation!.ssl.map((r) => ({ type: "TXT" as const, name: r.name, hostLabel: labelOf(r.name, host), value: r.value, purpose: "ssl" as const })) : []),
    { type: "CNAME", name: host, hostLabel: rel || "@", value: cnameTarget, purpose: "cname", ...(txt ? { afterCert: true as const } : {}) },
  ];
}
