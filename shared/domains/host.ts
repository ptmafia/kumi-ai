// 域名的主机名规则（设计 docs/superpowers/specs/2026-11-22-domains.md §1.2、§3.3、§3.5）：前后端共用的纯函数。
//
// - normalizeHost：输入（可以带协议 / 路径，可以是 Unicode）→ 小写 punycode 的 ascii 与给人看的 unicode 两种写法；
//   格式规则同 Ptengine（同一条正则 + ≤ 253），另加：每段 ≤ 63、不以 - 开头结尾；拒绝 IP、localhost、通配符、Kumi 自己的域名及其子域。
// - registrableDomain / isApex：按公共后缀表（tldts）取主域；lp.brand.co.uk → brand.co.uk。
// - parentDomains / coveredBy：与 Ptengine SDK 同一口径——把主机展开成自己和所有上级域名，任何一个在档案的采集域名里就算覆盖。
import { getDomain } from "tldts";

/** 主机名的错误码（界面按码给文案，服务端按码回 400） */
export type HostError = "empty" | "too_long" | "invalid" | "ip" | "localhost" | "wildcard" | "reserved";
export type NormalizedHost = { ascii: string; unicode: string };

export type HostRules = {
  /** Kumi 自己的域名（KUMI_PUBLIC_URL、应用发布域、SaaS 区）：它们本身与子域都不收 */
  reserved?: readonly string[];
  /** 本地云与测试：客户域名用 *.localhost（浏览器解析到本机）。只在 SaaS 区的 CNAME 目标本身在 .localhost 下时打开（server/engine/cloudflare-platform.ts） */
  allowLocalhost?: boolean;
};

/** 主机名最长 253（DNS 上限，Ptengine 同） */
export const HOST_MAX = 253;
// i18n-ignore：结构 · 与 Ptengine 添加域名同一条格式正则（DomainManagementPanel.tsx / IAM rules.ts）
const HOST_RE = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
// i18n-ignore：结构 · 点分十进制 IPv4
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/** 去掉协议、路径、查询、片段与结尾的点，小写；不做合法性判断 */
function strip(input: string): string {
  return String(input ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .split(/[/?#]/)[0]
    .replace(/\.+$/, "");
}

/** Unicode → punycode（WHATWG URL 的 IDNA，浏览器与 Node 一致）；不合法返回 null */
function toAscii(s: string): string | null {
  try {
    return new URL(`http://${s}/`).hostname;
  } catch {
    return null;
  }
}

export function normalizeHost(input: string, rules: HostRules = {}): NormalizedHost | { error: HostError } {
  const s = strip(input);
  if (!s) return { error: "empty" };
  if (s.includes("*")) return { error: "wildcard" };
  if (s.startsWith("[") || (s.match(/:/g)?.length ?? 0) > 1) return { error: "ip" };
  // 端口、账号信息都不是主机名的一部分
  if (/[:@\s\\]/.test(s)) return { error: "invalid" };
  if (IPV4_RE.test(s)) return { error: "ip" };
  const ascii = toAscii(s);
  if (!ascii) return { error: "invalid" };
  // URL 会把 0x7f.1、2130706433 之类也解释成 IPv4
  if (IPV4_RE.test(ascii) || ascii.startsWith("[")) return { error: "ip" };
  if (ascii === "localhost" || (ascii.endsWith(".localhost") && !rules.allowLocalhost)) return { error: "localhost" };
  if (ascii.length > HOST_MAX) return { error: "too_long" };
  if (!HOST_RE.test(ascii) || ascii.split(".").some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return { error: "invalid" };
  for (const r of rules.reserved ?? []) {
    const own = String(r).trim().toLowerCase().replace(/\.+$/, "");
    if (own && (ascii === own || ascii.endsWith(`.${own}`))) return { error: "reserved" };
  }
  return { ascii, unicode: hostToUnicode(ascii) };
}

export const isHostError = (v: NormalizedHost | { error: HostError }): v is { error: HostError } => "error" in v;

/** 主域（可注册域名，按公共后缀表）：lp.brand.co.uk → brand.co.uk；取不出（本身就是公共后缀、IP）时返回主机自己 */
export function registrableDomain(host: string): string {
  const h = strip(host);
  return getDomain(h, { allowPrivateDomains: true }) || h;
}

/** 根域名（主机就是主域）：接入指引要提示 ALIAS / CNAME 拉平 */
export const isApex = (host: string): boolean => {
  const h = strip(host);
  return !!h && registrableDomain(h) === h;
};

/** 主机自己和所有上级域名（不含顶级域本身）：a.b.brand.com → [a.b.brand.com, b.brand.com, brand.com] */
export function parentDomains(host: string): string[] {
  const labels = strip(host).split(".").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join("."));
  return out;
}

/** 档案的采集域名规范成 ascii 主机（去协议 / 路径 / 端口；Unicode 转 punycode）；不合法的丢掉 */
function profileHost(d: string): string {
  const s = strip(d).split(":")[0];
  return (s && toAscii(s)) || "";
}

/**
 * 主机是否已被档案的采集域名覆盖（与 Ptengine SDK 同一口径：主机或任一上级域名在列表里）：
 * a.b.brand.com 被 brand.com 覆盖；brand.com.cn 不被 brand.com 覆盖；www.brand.com 不覆盖 lp.brand.com。
 */
export function coveredBy(host: string, profileDomains: readonly string[]): boolean {
  const set = new Set(profileDomains.map(profileHost).filter(Boolean));
  const h = profileHost(host);
  return !!h && parentDomains(h).some((p) => set.has(p));
}

// ---------------------------------------------------------------- punycode → Unicode（RFC 3492 解码，只用于显示）

const BASE = 36, T_MIN = 1, T_MAX = 26, SKEW = 38, DAMP = 700, INITIAL_BIAS = 72, INITIAL_N = 128;

function adapt(delta: number, numPoints: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digit(c: number): number {
  if (c >= 48 && c <= 57) return c - 22; // 0-9 → 26-35
  if (c >= 97 && c <= 122) return c - 97; // a-z → 0-25
  if (c >= 65 && c <= 90) return c - 65;
  return BASE;
}

/** 一段 punycode（不含 xn-- 前缀）解码；坏数据返回 null */
function decodeLabel(input: string): string | null {
  const out: number[] = [];
  const b = input.lastIndexOf("-");
  for (let j = 0; j < Math.max(b, 0); j++) {
    const c = input.charCodeAt(j);
    if (c >= 0x80) return null;
    out.push(c);
  }
  let n = INITIAL_N, bias = INITIAL_BIAS, i = 0;
  for (let idx = b > 0 ? b + 1 : 0; idx < input.length; ) {
    const old = i;
    for (let w = 1, k = BASE; ; k += BASE) {
      if (idx >= input.length) return null;
      const dg = digit(input.charCodeAt(idx++));
      if (dg >= BASE) return null;
      i += dg * w;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (dg < t) break;
      w *= BASE - t;
      if (!Number.isSafeInteger(i) || !Number.isSafeInteger(w)) return null;
    }
    bias = adapt(i - old, out.length + 1, old === 0);
    n += Math.floor(i / (out.length + 1));
    if (n > 0x10ffff) return null;
    i %= out.length + 1;
    out.splice(i++, 0, n);
  }
  return String.fromCodePoint(...out);
}

/** ascii（punycode）主机 → 给人看的 Unicode 写法；解不开的段原样保留 */
export function hostToUnicode(ascii: string): string {
  return ascii
    .split(".")
    .map((l) => (l.startsWith("xn--") ? (decodeLabel(l.slice(4)) ?? l) : l))
    .join(".");
}
