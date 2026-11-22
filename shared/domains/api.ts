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
  // Task 3 补充：证书过期（曾经可用）、主机名不被接受（格式 / 配额）、被策略封禁（不能重新签发，要联系支持）
  "SSL_EXPIRED",
  "HOSTNAME_REJECTED",
  "HOSTNAME_BLOCKED",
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

/**
 * 一次检测里逐条看到的结果（domains.lastCheckDetail 存这份 JSON；接入指引按它给每条记录标「已检测到 / 还没检测到」）：
 *   ownership：TXT 找到了本工作空间的值 / 找到了 kumi-verify 但值不对（多半是别的工作空间的或抄错了）/ 没有；
 *   cname：指向 Kumi / 没有 / 指向别处（cnameValue 是实际值）/ 只有 A 记录（可能做了 CNAME 拉平）；
 *   dnsFailed：这次 DNS 查询本身失败（不代表记录被撤，只影响诊断文案）。
 */
export type DomainCheckDetail = {
  ownership: "found" | "mismatch" | "missing";
  cname: "ok" | "missing" | "wrong_target" | "a_record";
  cnameValue: string | null;
  a: string[];
  dnsFailed?: boolean;
};

/** 下一步该做什么（界面主按钮）：改 DNS / 等证书 / 发布页面 / 修 DNS / 重新签发 / 重新开始 / 联系支持 / 换个主机名 */
export type DomainNextAction = "set_dns" | "wait" | "publish" | "fix_dns" | "reissue" | "restart" | "contact_support" | "resolve_conflict";

/** 用着这个域名的已发布页面（看不到的页面只计数） */
export type DomainPageRef = { id: string; name: string; path: string; url: string | null };

/** GET /api/domains/:id */
export type DomainView = {
  id: string;
  host: string;
  unicode: string;
  isApex: boolean;
  status: DomainStatus;
  profile: { id: string; name: string | null } | null;
  records: DnsRecord[];
  check: { at: number | null; code: DomainCheckCode | null; detail: DomainCheckDetail | null };
  cert: { cfStatus: string | null; sslStatus: string | null };
  ownershipAt: number | null;
  activeAt: number | null;
  ptengineReg: PtengineReg;
  ptengineRegDomain: string | null;
  pages: DomainPageRef[];
  hiddenPages: number;
  nextAction: DomainNextAction;
  /** 下一次后台检测的时间（没有排就 null） */
  nextCheckAt: number | null;
  /** 还没连上时：到这个时间没完成就过期 */
  expiresAt: number | null;
  permission: "view" | "edit" | "manage";
  createdAt: number;
  /** 改所属档案后这个域名上页面的后台重新部署进度（与代码标签同一个任务 lp_code_redeploy；没有过为 null） */
  redeploy: import("../landing-pages/code.ts").RedeployState | null;
};

/** GET /api/domains：enabled = 平台配齐了自定义域名；used / limit 是这个工作空间的个数与上限 */
export type DomainListItem = { id: string; host: string; unicode: string; status: DomainStatus; profileAssetId: string | null; ptengineReg: PtengineReg; lastCheckCode: DomainCheckCode | null; activeAt: number | null; pages: number; permission: "view" | "edit" | "manage" };
export type DomainList = { enabled: boolean; items: DomainListItem[]; used: number; limit: number };
