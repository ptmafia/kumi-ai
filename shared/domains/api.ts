// 域名（资产类型 domain，设计 docs/superpowers/specs/2026-11-22-domains.md §3.2–§3.5）前后端共用的取值与常量。
import type { DomainEdge } from "./path.ts";

/**
 * 状态机（§3.4；第 1 期整改 C3 不停机迁移）：等待 DNS → 证书签发中 →（预验证：证书已签好，等客户切 CNAME → cert_ready）→ 已连接；
 * 曾经可用后出问题 → 需要处理；7 天没完成（等待 DNS / 签发中 / 等切 CNAME）→ 已过期。
 */
export const DOMAIN_STATUSES = ["dns_pending", "issuing", "cert_ready", "active", "attention", "expired"] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

/**
 * Ptengine 采集的覆盖状态（§3.5）：没绑档案 / 档案的采集域名已覆盖 / 需要人去登记 / 登记失败。
 * 「是不是 Kumi 登记进去的」另看 DomainView.ptengineRegisteredAt（批次 3 评审 I2：登记来源与覆盖状态分开；Ptengine 那边删掉后重新检查退回 needs_action）
 */
export const PTENGINE_REG_STATES = ["none", "covered", "needs_action", "failed"] as const;
export type PtengineReg = (typeof PTENGINE_REG_STATES)[number];

/**
 * 登记到档案后多久开始采集，文案写「通常 N 分钟」（检查点 CP-3：Ptengine 重建 {sid}.js 约 1 分钟 + CDN 5 分钟；
 * Ptengine 答复后只改这个常量，不改文案）
 */
export const PTENGINE_REG_DELAY_MIN = 5;
/** 添加 / 换档案后多久仍是 needs_action 就提醒一次（domain_check 顺带检查） */
export const PTENGINE_REG_REMIND_AFTER_MS = 24 * 3_600_000;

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
  // C3 预验证（主机名已在别处使用时：先用 TXT 验证主机名与证书，证书签好再切 CNAME）：
  //   CF_OWNERSHIP_PENDING 主机名的 TXT（_cf-custom-hostname）还没验证通过；SSL_TXT_PENDING 证书的 TXT（_acme-challenge）还没验证通过；
  //   CNAME_SWITCH_PENDING 证书已签好，CNAME 还没切到 Kumi（cert_ready 时）；PREVALIDATION_UNSUPPORTED 这个主机名在客户自己的 Cloudflare 区里，
  //   不支持预验证（官方文档：pre-validation 不支持已在 Cloudflare 上的区）——只能直接切 CNAME（切换后几分钟内证书签好）
  "CF_OWNERSHIP_PENDING",
  "SSL_TXT_PENDING",
  "CNAME_SWITCH_PENDING",
  "PREVALIDATION_UNSUPPORTED",
] as const;
export type DomainCheckCode = (typeof DOMAIN_CHECK_CODES)[number];

/**
 * 接入指引里的一条 DNS 记录（记录值由服务端下发，前端不拼，同 Ptengine）：
 * name 是完整记录名；hostLabel 是在主域的 DNS 后台里填的「主机记录」（根域名为 @）。
 * purpose：verify = Kumi 的所有权 TXT（_kumi-verify）；cf_ownership = 预验证的主机名 TXT（_cf-custom-hostname）；ssl = 预验证的证书 TXT（_acme-challenge）；
 *   cname = 指向 Kumi 的 CNAME。afterCert：预验证时 CNAME 要等证书签好（status = cert_ready）再切，之前先别动（切了会中断现在的网站）。
 * 预验证的两条 TXT 分阶段出现（评审 I-1）：Kumi 的 TXT 通过、认领之后才建自定义主机名，那时才给 cf_ownership；证书 TXT 的值再晚几秒（DomainView.pendingRecords 列出还没出现的）。
 */
export type DnsRecord = { type: "TXT" | "CNAME"; name: string; hostLabel: string; value: string; purpose: "verify" | "cf_ownership" | "ssl" | "cname"; afterCert?: true };

/**
 * 自定义主机名的验证方式（domains.cfValidation；C3）：http = 主机名与证书靠 CNAME 指过来后自动验证（新子域名，没有在用的网站）；
 * txt = 预验证——这个主机名已经在别处解析（CNAME 指向别处或有 A 记录，正在用的网站）：先用 Kumi 的 TXT 证明所有权（认领），再建自定义主机名、用两条 TXT 验证主机名与证书，证书签好再切 CNAME，不停机。
 * ownership / ssl 是域名服务给的记录（ssl 可能暂时为空）。
 */
export type DomainCfValidation = {
  method: "http" | "txt";
  ownership: { name: string; value: string } | null;
  ssl: { name: string; value: string }[];
  /** 本来要预验证，但主机名在客户自己的 Cloudflare 区里不支持，已改成 http：客户直接切 CNAME（切换后几分钟内签好证书） */
  prevalidationUnsupported?: true;
};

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

/** 下一步该做什么（界面主按钮）：改 DNS / 等证书 / 切 CNAME（预验证的证书已签好）/ 发布页面 / 修 DNS / 重新签发 / 重新开始 / 联系支持 / 换个主机名 / 已设跳转（不发页面） */
export type DomainNextAction = "set_dns" | "wait" | "switch_cname" | "publish" | "fix_dns" | "reissue" | "restart" | "contact_support" | "resolve_conflict" | "redirecting";

/** 用着这个域名的已发布页面（看不到的页面只计数） */
export type DomainPageRef = { id: string; name: string; path: string; url: string | null };

/**
 * 详情里的 Ptengine 采集登记（server/domains/ptengine-reg.ts；设计 §3.5）：
 *   apiEnabled：开关 PTENGINE_TRACKING_DOMAINS_API（Ptengine 登记接口上线前关着，界面只给手动引导 + 重新检查）；
 *   delayMinutes：「通常 N 分钟」的 N；settingsUrl：在 Ptengine 里打开这个档案（没绑档案 / 看不到档案为 null）；
 *   profileStatus：所绑档案的连接状态（reconnect 时登记与重新检查暂停）；
 *   canRegister：开关开、needs_action / failed、调用者是编辑者以上且对档案有 edit——界面给「登记」/「重试登记」；
 *   removeOption：删除确认里可以多一个「同时从档案移除 {ptengineRegDomain}」（Kumi 登记的、工作空间里没有同主域的别的域名、开关开），默认不勾；
 *   remindedAt：24 小时提醒发过的时间。
 */
export type DomainPtengine = {
  apiEnabled: boolean;
  delayMinutes: number;
  settingsUrl: string | null;
  profileStatus: "connected" | "reconnect" | null;
  canRegister: boolean;
  removeOption: boolean;
  remindedAt: number | null;
};

/**
 * POST /api/domains/:id/ptengine/recheck 的结论（检查点 CP-2：只说「Ptengine 档案设置里看到了 / 没看到」，不承诺一定在采集）：
 *   covered 看到了 / not_found 还没看到 / reconnect 档案连接失效 / not_visible 连接账号已看不到这个档案；
 *   domain 是比对的主域；seen 是这次读到的档案采集域名；message 是按请求语言写好的一句话。
 */
export type PtengineRecheckResult = "covered" | "not_found" | "reconnect" | "not_visible";
export type PtengineRecheck = { result: PtengineRecheckResult; domain: string | null; seen: string[]; message: string };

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
  /** Kumi 经 Ptengine 接口把主域登记进档案的时间（null = 不是 Kumi 登记的）；登记后 ptengineReg 是 covered */
  ptengineRegisteredAt: number | null;
  pages: DomainPageRef[];
  hiddenPages: number;
  /** 下线了、但还记着这个域名地址的页面（看得到的；恢复上线回到原址，别人要用这个路径时会让出） */
  offlinePages: DomainPageRef[];
  nextAction: DomainNextAction;
  /** 下一次后台检测的时间（没有排就 null） */
  nextCheckAt: number | null;
  /** 还没连上时：到这个时间没完成就过期 */
  expiresAt: number | null;
  permission: "view" | "edit" | "manage";
  createdAt: number;
  /** 改所属档案后这个域名上页面的后台重新部署进度（与代码标签同一个任务 lp_code_redeploy；没有过为 null） */
  redeploy: import("../landing-pages/code.ts").RedeployState | null;
  /** Ptengine 采集登记的辅助信息（ptengineReg / ptengineRegDomain 之外） */
  ptengine: DomainPtengine;
  /** C3：验证方式（http = 切 CNAME 后自动验证；txt = 预验证，证书签好再切 CNAME，不停机）；还没建主机名时按现在的 DNS 预估 */
  validation: "http" | "txt";
  /**
   * 预验证分阶段给出的记录里还没出现的（评审 I-1）：cf_ownership（_cf-custom-hostname）要等 Kumi 的 TXT 通过、认领之后才建主机名才有；
   * ssl（_acme-challenge）在那之后几秒才有值。http 方式恒为空。界面：先只给 verify + cname（afterCert），列表里的这几项显示「验证所有权后给出」/「生成中」
   */
  pendingRecords: ("cf_ownership" | "ssl")[];
  /** C2：整域 301 到的主机（同一工作空间的另一个域名）；没设 null。设了就不能再发页面（发布报 lp_domain_redirects） */
  redirectHost: string | null;
  /** C2：跳到这个域名的别的域名（看得到的主机名） */
  redirectedFrom: string[];
  /** C4：这个域名自己的 404 页（发布在本域名上的页面）；没设 null。页面下线 / 换域名时自动清空 */
  notFoundPage: { id: string; name: string; path: string } | null;
};

/** PUT /api/domains/:id/routing（编辑者 + 域名 edit）：给了的字段才改，null = 取消 */
export type DomainRoutingInput = { redirectHost?: string | null; notFoundPageId?: string | null };

/**
 * GET /api/domains：enabled = 平台配齐了自定义域名；used / limit 是这个工作空间的个数与上限；
 * rules = 添加对话框即时校验用的格式规则（shared/domains/host.ts normalizeHost 的 reserved / allowLocalhost，与服务端同一份）；
 * ptengineApi = Ptengine 登记接口开关（PTENGINE_TRACKING_DOMAINS_API，打开后添加对话框给登记勾选）。
 * 列表项带最近一次检测（时间、逐条结果）、下一步与过期时间，资产库的域名列表不必逐个取详情。
 */
export type DomainListItem = {
  id: string;
  host: string;
  unicode: string;
  status: DomainStatus;
  profileAssetId: string | null;
  ptengineReg: PtengineReg;
  lastCheckCode: DomainCheckCode | null;
  activeAt: number | null;
  pages: number;
  permission: "view" | "edit" | "manage";
  createdAt: number;
  checkAt: number | null;
  checkDetail: DomainCheckDetail | null;
  nextAction: DomainNextAction;
  expiresAt: number | null;
  /** C2：整域跳转到的主机；没设 null */
  redirectHost: string | null;
  /** C3：验证方式（同 DomainView.validation）：列表的状态说明按它写（预验证时 CNAME 指向别处是正常的） */
  validation: "http" | "txt";
};
export type DomainList = {
  enabled: boolean;
  items: DomainListItem[];
  used: number;
  limit: number;
  rules: { reserved: string[]; allowLocalhost: boolean };
  /** 客户域名对外的协议与端口（生产 https；本地云跟本地边缘）：发布页拼完整地址用 */
  edge: DomainEdge;
  ptengineApi: boolean;
  /** 调用人能添加域名（编辑者以上） */
  canAdd: boolean;
};

/** GET /api/domains/:id/path-check?path=&pageId= */
export type DomainPathCheck = { path: string; status: "available" | "taken" | "invalid" | "reserved" | "too_long" };
