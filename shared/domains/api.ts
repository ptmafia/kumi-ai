// 域名（资产类型 domain，设计 docs/superpowers/specs/2026-11-22-domains.md §3.2–§3.5）前后端共用的取值与常量。

/** 状态机（§3.4）：等待 DNS → 证书签发中 → 已连接；曾经可用后出问题 → 需要处理；7 天没完成所有权验证 → 已过期 */
export const DOMAIN_STATUSES = ["dns_pending", "issuing", "active", "attention", "expired"] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

/** Ptengine 采集登记（§3.5）：没绑档案 / 档案的采集域名已覆盖 / Kumi 已登记 / 需要人去登记 / 登记失败 */
export const PTENGINE_REG_STATES = ["none", "covered", "registered", "needs_action", "failed"] as const;
export type PtengineReg = (typeof PTENGINE_REG_STATES)[number];

/** 逐条检测的结果码（§3.4，domains.lastCheckCode） */
export const DOMAIN_CHECK_CODES = [
  "OWNERSHIP_NOT_FOUND",
  "OWNERSHIP_MISMATCH",
  "CNAME_NOT_FOUND",
  "CNAME_WRONG_TARGET",
  "HOSTNAME_TAKEN_KUMI",
  "HOSTNAME_TAKEN_EXTERNAL",
  "CAA_BLOCKED",
  "SSL_FAILED",
  "CF_UNAVAILABLE",
] as const;
export type DomainCheckCode = (typeof DOMAIN_CHECK_CODES)[number];

/**
 * 接入指引里的一条 DNS 记录（记录值由服务端下发，前端不拼，同 Ptengine）：
 * name 是完整记录名；hostLabel 是在主域的 DNS 后台里填的「主机记录」（根域名为 @）。
 */
export type DnsRecord = { type: "TXT" | "CNAME"; name: string; hostLabel: string; value: string };

/** 资产列表里的冗余摘要（assets.summary，server/assets/codecs.ts summarize）：列表、⌘K 不读明细 */
export type DomainSummary = { unicode: string; status: DomainStatus; ptengineReg: PtengineReg; profileAssetId: string | null };

/** 每个工作空间最多几个域名（用户确认 Q3：先限 20 个，不单独计费） */
export const DOMAINS_PER_WORKSPACE = 20;
/** 每个域名下最多几个已发布页面（一个主机一条 KV，远小于 25MB 上限，§3.6） */
export const DOMAIN_MAX_PAGES = 500;
/** 添加后多久没通过所有权验证就过期，释放主机名（§3.4） */
export const DOMAIN_VERIFY_WINDOW_MS = 7 * 86_400_000;
/** TXT 记录的前缀：_kumi-verify.<host>（也接受主域上的同名记录） */
export const VERIFY_RECORD_PREFIX = "_kumi-verify";
