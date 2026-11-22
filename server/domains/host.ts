// 主机名的公共后缀规则（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3、§3.5）：只给服务端用——公共后缀表（tldts）不打进前端包，
// 前端即时校验只用 shared/domains/host.ts 的格式规则，最终以这里为准（添加域名的接口、接入指引、Ptengine 登记的主域）。
import { parse } from "tldts";
import { isHostError, normalizeHost, type HostError, type HostRules, type NormalizedHost } from "../../shared/domains/host.ts";

/** 特殊用途的顶级域（RFC 6761 / 6762 / 7686 / 8375 / 9476 与 ICANN 保留的 .internal）：公网 DNS 上签不了证书，不能当客户域名 */
const SPECIAL_TLDS = new Set(["local", "localhost", "internal", "test", "example", "invalid", "onion", "alt", "arpa", "home", "lan", "corp", "intranet", "private"]);

/**
 * 格式规则之外再按公共后缀表拒绝：后缀不是已知的 ICANN 后缀（.local / .internal / .test 等）、特殊用途顶级域（.onion 等）、
 * 主机本身就是公共后缀（co.uk、github.io 这类私有后缀也算）→ invalid。本地云（allowLocalhost）放行 *.localhost。
 */
export function normalizeHostStrict(input: string, rules: HostRules = {}): NormalizedHost | { error: HostError } {
  const r = normalizeHost(input, rules);
  if (isHostError(r)) return r;
  const tld = r.ascii.slice(r.ascii.lastIndexOf(".") + 1);
  if (rules.allowLocalhost && tld === "localhost") return r;
  if (SPECIAL_TLDS.has(tld) || !parse(r.ascii).isIcann) return { error: "invalid" };
  if (parse(r.ascii, { allowPrivateDomains: true }).publicSuffix === r.ascii) return { error: "invalid" };
  return r;
}

/** 主域（可注册域名，按公共后缀表）：lp.brand.co.uk → brand.co.uk；取不出（本身就是公共后缀、IP）时返回主机自己 */
export function registrableDomain(host: string): string {
  const h = String(host ?? "").trim().toLowerCase().replace(/\.+$/, "");
  return parse(h, { allowPrivateDomains: true }).domain || h;
}

/** 根域名（主机就是主域）：接入指引要提示 ALIAS / CNAME 拉平 */
export const isApex = (host: string): boolean => {
  const h = String(host ?? "").trim().toLowerCase().replace(/\.+$/, "");
  return !!h && registrableDomain(h) === h;
};
