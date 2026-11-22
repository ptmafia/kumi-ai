// 域名界面的纯函数（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3–§3.5、§7 A–C；ptengine-native-design §2.2）：
// 状态文案与下一步、按档案分组与筛选、添加时的即时校验、按域名推荐档案、接入指引的复制格与逐条检测结果、证书阶段。
// 不调接口、不碰 DOM，tests/domains-ui-model.test.ts 直接测。
import { t } from "@/lib/i18n";
import { compareNames } from "../../../shared/match.ts";
import { coveredBy, hostToUnicode, isHostError, normalizeHost, parentDomains, type HostRules } from "../../../shared/domains/host.ts";
import type { DnsRecord, DomainCheckCode, DomainCheckDetail, DomainListItem, DomainNextAction, DomainStatus, DomainView, PtengineReg } from "../../../shared/domains/api.ts";

export type Tone = "ok" | "info" | "warn" | "err" | "neutral";

/** 行与指引里的动作：打开接入指引 / 重新签发 / 重新开始 / 归到一个档案 */
export type DomainAction = "guide" | "reissue" | "restart" | "bind_profile";

/**
 * 帮助站「域名连不上、证书没签好、档案删不掉」页（help/src/content/docs/<语言>/troubleshoot/domains.mdx）里按原因的稳定锚点。
 * 改这里要同步那三篇的 <Anchor id>（tests/domains-ui-model.test.ts 核对三种语言都有）。
 */
export const DOMAIN_HELP_SLUG = "troubleshoot/domains";
export const DOMAIN_HELP_ANCHORS = ["prevalidation", "prevalidation-unsupported", "cname-wrong-target", "hostname-taken", "hostname-taken-external", "hostname-rejected", "cert-failed", "caa-blocked", "cert-expired", "ownership", "hostname-blocked", "expired", "redirect", "not-found-page", "profile-has-domains"] as const;
export type DomainHelpAnchor = (typeof DOMAIN_HELP_ANCHORS)[number];

/** 按检测结果码找帮助站锚点；fix_dns（DNS 被改走）都落在 CNAME 那一节；没有对应小节时 null */
export function helpAnchorOf(d: Pick<DomainListItem, "status" | "lastCheckCode" | "nextAction">): DomainHelpAnchor | null {
  if (d.status === "expired") return "expired";
  switch (d.lastCheckCode) {
    case "CF_OWNERSHIP_PENDING":
    case "SSL_TXT_PENDING":
    case "CNAME_SWITCH_PENDING":
      return "prevalidation";
    case "PREVALIDATION_UNSUPPORTED":
      return "prevalidation-unsupported";
    case "CNAME_NOT_FOUND":
    case "CNAME_WRONG_TARGET":
      return "cname-wrong-target";
    case "HOSTNAME_TAKEN_KUMI":
      return "hostname-taken";
    case "HOSTNAME_TAKEN_EXTERNAL":
      return "hostname-taken-external";
    case "HOSTNAME_REJECTED":
      return "hostname-rejected";
    case "SSL_FAILED":
      return "cert-failed";
    case "CAA_BLOCKED":
      return "caa-blocked";
    case "SSL_EXPIRED":
      return "cert-expired";
    case "OWNERSHIP_NOT_FOUND":
    case "OWNERSHIP_MISMATCH":
      return "ownership";
    case "HOSTNAME_BLOCKED":
      return "hostname-blocked";
  }
  return d.nextAction === "fix_dns" ? "cname-wrong-target" : null;
}

export type StatusCopy = {
  tone: Tone;
  /** 状态名：等待 DNS 设置 / 证书签发中 / 已连接 / 需要处理 / 已过期 */
  label: string;
  /** 需要处理、已过期时的原因（写在状态名后面：「需要处理 · CNAME 不再指向 Kumi」） */
  reason: string | null;
  /** 第二行说明（可以没有） */
  hint: string | null;
  /**
   * 第二行末尾的动作链接（可以没有），按 kind 在产品里做（「怎么修 / 怎么解除」打开接入指引）。help = 帮助站里按原因的那一节：
   * 配了帮助站时 DomainStatus 在主动作后面另给次要的「看详细步骤」外链
   */
  action: { kind: DomainAction; label: string; help?: DomainHelpAnchor } | null;
};

export const STATUS_LABEL: Record<DomainStatus, string> = {
  dns_pending: t("等待 DNS 设置"),
  issuing: t("证书签发中"),
  cert_ready: t("证书已就绪，待切换 CNAME"),
  active: t("已连接"),
  attention: t("需要处理"),
  expired: t("已过期"),
};

const STATUS_TONE: Record<DomainStatus, Tone> = { dns_pending: "neutral", issuing: "info", cert_ready: "info", active: "ok", attention: "err", expired: "neutral" };

/** 需要处理的原因（按检测结果码；同一个码在列表与指引里同一个说法） */
function attentionReason(code: DomainCheckCode | null): string {
  switch (code) {
    case "CNAME_NOT_FOUND":
    case "CNAME_WRONG_TARGET":
      return t("CNAME 不再指向 Kumi");
    case "SSL_EXPIRED":
      return t("证书已过期");
    case "SSL_FAILED":
    case "CAA_BLOCKED":
      return t("证书签发失败");
    case "OWNERSHIP_NOT_FOUND":
    case "OWNERSHIP_MISMATCH":
      return t("所有权验证没通过");
    case "HOSTNAME_TAKEN_KUMI":
      return t("已被另一个 Kumi 工作空间使用");
    case "HOSTNAME_TAKEN_EXTERNAL":
      return t("正在别的平台上使用");
    case "HOSTNAME_REJECTED":
      return t("这个域名不能接入");
    case "HOSTNAME_BLOCKED":
      return t("已被停用");
    default:
      return t("打开接入指引查看原因");
  }
}

/**
 * 逐条检测（TXT · CNAME）的一句话摘要，列表第二行用；还没检测过时 null。
 * 预验证（txt：主机名正在别处使用）时 CNAME 指向别处是正常的，不报它，只提醒先别改 CNAME
 */
export function checkSummary(detail: DomainCheckDetail | null, validation: "http" | "txt" = "http"): string | null {
  if (!detail) return null;
  const txt = detail.ownership === "found" ? t("TXT 已检测到") : detail.ownership === "mismatch" ? t("TXT 值不一致") : t("TXT 还没检测到");
  if (validation === "txt") {
    const keep = t("网站照常访问，先别改 CNAME");
    return `${txt} · ${keep}`;
  }
  const cname = detail.cname === "ok" ? t("CNAME 已检测到") : detail.cname === "wrong_target" ? t("CNAME 指向了别处") : detail.cname === "a_record" ? t("查到的是 A 记录") : t("CNAME 还没检测到");
  return `${txt} · ${cname}`;
}

type StatusInput = Pick<DomainListItem, "status" | "lastCheckCode" | "checkDetail" | "nextAction" | "profileAssetId"> & Partial<Pick<DomainListItem, "redirectHost" | "validation" | "checkAt">>;

/** 详情（DomainView）→ 状态文案的输入（与列表项同一口径） */
export function statusInputOf(v: Pick<DomainView, "status" | "check" | "nextAction" | "profile" | "redirectHost" | "validation">): StatusInput {
  return { status: v.status, lastCheckCode: v.check.code, checkDetail: v.check.detail, nextAction: v.nextAction, profileAssetId: v.profile?.id ?? null, redirectHost: v.redirectHost, validation: v.validation, checkAt: v.check.at };
}

/**
 * 状态点 + 文案 + 下一步（列表行、指引标题旁、Task 8 详情共用）。下一步以服务端的 nextAction 为准：
 * set_dns / fix_dns / resolve_conflict → 接入指引；reissue → 重新签发；restart → 重新开始；wait / publish / contact_support 不给链接。
 * 已连接但没有档案时给「归到一个档案」（Q1：可以以后补绑）。
 */
export function statusCopy(d: StatusInput, o: { canEdit?: boolean; hasProfiles?: boolean } = {}): StatusCopy {
  const canEdit = o.canEdit ?? true;
  const base = { tone: STATUS_TONE[d.status], label: STATUS_LABEL[d.status], reason: null, hint: null, action: null } satisfies StatusCopy;
  const guide = (label: string) => ({ kind: "guide" as const, label });
  // 「怎么修 / 怎么解除」：跳帮助站按原因的那一节
  const fix = (label: string, help: DomainHelpAnchor | null = helpAnchorOf(d)) => (help ? { kind: "guide" as const, label, help } : guide(label));
  switch (d.status) {
    case "dns_pending": {
      // 还没连上但已经看得出是冲突：被别的工作空间认领 / 主机名不被接受 → 当成要处理的问题说，不再写「等待」
      if (d.lastCheckCode === "HOSTNAME_TAKEN_KUMI" || d.lastCheckCode === "HOSTNAME_REJECTED")
        return { ...base, tone: "err", reason: attentionReason(d.lastCheckCode), action: fix(t("怎么解除")) };
      if (d.lastCheckCode === "CF_UNAVAILABLE") return { ...base, hint: t("检测服务暂时不通，Kumi 会自动重试"), action: guide(t("看接入指引")) };
      // 还没检测过（添加前看到的 DNS 只用来预估验证方式）：不出逐条摘要
      return { ...base, hint: (d.checkAt === null ? null : checkSummary(d.checkDetail, d.validation)) ?? t("Kumi 会自动检测"), action: d.validation === "txt" ? fix(t("看接入指引"), "prevalidation") : guide(t("看接入指引")) };
    }
    case "issuing":
      // 检测服务暂时不通：先说这个（比 TXT / CNAME 的说明优先，状态不变、Kumi 会自动重试）
      if (d.lastCheckCode === "CF_UNAVAILABLE") return { ...base, hint: t("检测服务暂时不通，Kumi 会自动重试"), action: guide(t("看接入指引")) };
      // 预验证（主机名正在别处使用）：先等两条 TXT 通过，现在别动 CNAME；客户自己的 Cloudflare 区不支持预验证 → 直接切 CNAME
      if (d.lastCheckCode === "CF_OWNERSHIP_PENDING" || d.lastCheckCode === "SSL_TXT_PENDING" || (d.validation === "txt" && d.lastCheckCode !== "CAA_BLOCKED" && d.lastCheckCode !== "PREVALIDATION_UNSUPPORTED"))
        return { ...base, label: t("等待 TXT 验证"), hint: t("加好接入指引里的 TXT 记录；现在先别改 CNAME"), action: fix(t("看接入指引"), "prevalidation") };
      // CNAME 已经指向 Kumi，但这个主机名正在别的平台（例如 Ptengine 落地页）上生效：要先在那边解除绑定
      if (d.lastCheckCode === "HOSTNAME_TAKEN_EXTERNAL") return { ...base, tone: "err", reason: attentionReason(d.lastCheckCode), action: fix(t("怎么解除")) };
      if (d.lastCheckCode === "PREVALIDATION_UNSUPPORTED") return { ...base, label: t("等待 CNAME"), tone: "warn", hint: t("这个域名不能提前签发证书：直接把 CNAME 切到 Kumi，几分钟内证书签好"), action: fix(t("看接入指引")) };
      // 所有权已证明、主机名已建，但 CNAME 还没指向 Kumi（或指向别的平台）：证书要等它
      if (d.checkDetail && d.checkDetail.cname !== "ok" && d.checkDetail.cname !== "a_record")
        return { ...base, label: t("等待 CNAME"), tone: d.checkDetail.cname === "wrong_target" ? "warn" : "neutral", hint: d.checkDetail.cname === "wrong_target" ? t("CNAME 指向了别处") : t("CNAME 还没检测到"), action: d.checkDetail.cname === "wrong_target" ? fix(t("怎么解除"), "cname-wrong-target") : guide(t("看接入指引")) };
      return { ...base, hint: t("通常几分钟，好了会通知你") };
    case "cert_ready":
      return { ...base, hint: t("证书已签好：现在把 CNAME 切到 Kumi，不会中断访问"), action: fix(t("看接入指引"), "prevalidation") };
    case "active":
      // C2：整域跳转到别的域名（这个域名上不发页面）
      if (d.redirectHost) return { ...base, hint: t("跳转到 {host}", { host: displayHost(d.redirectHost).primary }) };
      if (!d.profileAssetId && canEdit && o.hasProfiles) return { ...base, hint: null, action: { kind: "bind_profile", label: t("归到一个档案") } };
      return base;
    case "attention": {
      const reason = attentionReason(d.lastCheckCode);
      const next: DomainNextAction = d.nextAction;
      if (next === "reissue") {
        if (d.lastCheckCode === "CAA_BLOCKED") return { ...base, reason, hint: t("DNS 的 CAA 记录不允许签发"), action: guide(t("看要加的值")) };
        return { ...base, reason, action: canEdit ? { kind: "reissue", label: t("重新签发") } : null };
      }
      if (next === "contact_support") return { ...base, reason, hint: t("请联系 Kumi 支持") };
      if (next === "resolve_conflict") return { ...base, reason, action: fix(t("怎么解除")) };
      if (next === "set_dns") return { ...base, reason, hint: t("按接入指引检查 TXT 记录"), action: guide(t("看接入指引")) };
      return { ...base, reason, hint: t("页面暂时打不开"), action: fix(t("怎么修")) };
    }
    case "expired":
      return { ...base, reason: t("7 天内没完成验证"), action: canEdit ? { kind: "restart", label: t("domain::重新开始") } : null };
  }
}

/** 主机名下面那行：哪天起可用 / 多久前添加（还剩几天）/ 最近检测 */
export function hostMeta(d: Pick<DomainListItem, "status" | "activeAt" | "createdAt" | "checkAt" | "expiresAt">, fmt: { day: (ms: number) => string; ago: (ms: number) => string; time: (ms: number) => string }, at = Date.now()): string {
  if (d.status === "active" && d.activeAt) return t("{day} 起可用", { day: fmt.day(d.activeAt) });
  if (d.status === "dns_pending" || d.status === "issuing" || d.status === "cert_ready") {
    const added = at - d.createdAt < 60_000 ? t("刚刚添加") : t("{time}添加", { time: fmt.ago(d.createdAt) });
    if (!d.expiresAt) return added;
    const days = Math.max(0, Math.ceil((d.expiresAt - at) / 86_400_000));
    const left = days <= 1 ? t("今天内要完成验证") : t("还剩 {n} 天", { n: days });
    return `${added} · ${left}`;
  }
  if (d.checkAt) return t("最近检测 {time}", { time: fmt.time(d.checkAt) });
  return t("{time}添加", { time: fmt.ago(d.createdAt) });
}

/** Ptengine 采集一栏（CP-2：covered 只说档案设置里看到了，不说「正在采集」） */
export function ptengineCell(reg: PtengineReg): { tone: Tone; label: string } {
  switch (reg) {
    case "covered":
      return { tone: "ok", label: t("已覆盖") };
    case "needs_action":
      return { tone: "warn", label: t("需要在 Ptengine 添加") };
    case "failed":
      return { tone: "err", label: t("登记失败") };
    default:
      return { tone: "neutral", label: t("没有档案") };
  }
}

/** 指引里两次详情之间有没有「真的变了」（状态、检测结果码、逐条结果、Ptengine 登记、档案）：变了才让列表重取，轮询本身不重取 */
export function viewChanged(a: Pick<DomainView, "status" | "check" | "ptengineReg" | "profile">, b: Pick<DomainView, "status" | "check" | "ptengineReg" | "profile">): boolean {
  return a.status !== b.status || a.check.code !== b.check.code || JSON.stringify(a.check.detail) !== JSON.stringify(b.check.detail) || a.ptengineReg !== b.ptengineReg || (a.profile?.id ?? null) !== (b.profile?.id ?? null);
}

/** 接入中（等待 DNS / 签发中 / 证书已就绪、等切 CNAME）：列表与指引定时刷新 */
export const isConnecting = (status: DomainStatus) => status === "dns_pending" || status === "issuing" || status === "cert_ready";
/** 接入中却卡在冲突上（被别的工作空间认领、不被接受、被别的平台占用）：等不来「已连接」，要先处理——不算「接入中」 */
export const hasSetupConflict = (d: Pick<DomainListItem, "status" | "lastCheckCode">) =>
  (d.status === "dns_pending" && (d.lastCheckCode === "HOSTNAME_TAKEN_KUMI" || d.lastCheckCode === "HOSTNAME_REJECTED")) || (d.status === "issuing" && d.lastCheckCode === "HOSTNAME_TAKEN_EXTERNAL");
/** 有接入中的行时列表每 30 秒刷新一次 */
export const POLL_MS = 30_000;
export const needsPolling = (items: Pick<DomainListItem, "status">[]) => items.some((d) => isConnecting(d.status));

// ---------------------------------------------------------------- 主机名的显示（同形字）

// i18n-ignore：结构 · 文字系统判定（拉丁 / 西里尔 / 希腊），只用于识别同形字，不是界面文案
const LATIN = /[a-z]/i, CYRILLIC = /[Ѐ-ӿ]/, GREEK = /[Ͱ-Ͽ]/;

/**
 * 给人看的写法：一般显示 Unicode；有一段里混着拉丁字母与西里尔 / 希腊字母（同形字，例 аpple.com）时只显示 punycode，
 * 防止看起来像别人的域名。纯西里尔、纯中文等单一文字的照常显示 Unicode。
 */
export function displayHost(ascii: string, unicode = hostToUnicode(ascii)): { primary: string; secondary: string | null; homograph: boolean } {
  if (unicode === ascii) return { primary: ascii, secondary: null, homograph: false };
  const homograph = unicode.split(".").some((l) => {
    const scripts = [LATIN.test(l), CYRILLIC.test(l), GREEK.test(l)].filter(Boolean).length;
    return scripts > 1;
  });
  return homograph ? { primary: ascii, secondary: null, homograph: true } : { primary: unicode, secondary: ascii, homograph: false };
}

// ---------------------------------------------------------------- 添加对话框：即时校验

export type HostInput =
  | { state: "empty" }
  | { state: "error"; message: string }
  | {
      state: "ok";
      ascii: string;
      unicode: string;
      /** 输入里带了协议 / 路径 / 端口 / 结尾的点，已去掉 */
      cleaned: boolean;
      /** 中文等 Unicode 域名：会按 punycode 添加 */
      punycode: boolean;
      /** 同形字：只显示 punycode */
      homograph: boolean;
    };

const HOST_ERROR_COPY = {
  empty: () => t("请输入域名"),
  too_long: () => t("域名太长了（最多 253 个字符，每一段最多 63 个）"),
  invalid: () => t("这不是一个可以接入的域名：请输入像 lp.brand.com 这样的完整域名"),
  ip: () => t("不能用 IP 地址，请输入域名"),
  localhost: () => t("不能用 localhost，请输入公网上的域名"),
  wildcard: () => t("不支持通配符域名，请输入具体的域名，例如 lp.brand.com"),
  port: () => t("域名里不能带端口"),
  reserved: () => t("这是 Kumi 提供的地址，不需要添加：落地页默认就能用 Kumi 地址发布"),
} as const;

/**
 * 输入框的即时校验（格式规则同服务端，公共后缀表只在服务端：co.uk 这类后缀本身、未知后缀提交时由服务端拒绝）。
 * 顶级域是中文等非拉丁字母（.中国、.рф）的暂不支持，单独说清楚。
 */
export function checkHostInput(input: string, rules: HostRules): HostInput {
  const raw = String(input ?? "").trim();
  if (!raw) return { state: "empty" };
  const r = normalizeHost(raw, rules);
  if (isHostError(r)) {
    const bare = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[/?#:]/)[0].replace(/\.+$/, "");
    const tld = bare.slice(bare.lastIndexOf(".") + 1);
    // i18n-ignore：结构 · 非 ASCII 字符
    if (r.error === "invalid" && bare.includes(".") && /[^\x00-\x7f]/.test(tld)) return { state: "error", message: t("暂不支持非拉丁字母的顶级域（例如 .中国、.рф）；顶级域之前的部分可以用中文") };
    return { state: "error", message: HOST_ERROR_COPY[r.error]() };
  }
  const shown = displayHost(r.ascii, r.unicode);
  const typed = raw.toLowerCase().replace(/\.+$/, "");
  return { state: "ok", ascii: r.ascii, unicode: r.unicode, cleaned: typed !== r.ascii && typed !== r.unicode.toLowerCase(), punycode: r.unicode !== r.ascii, homograph: shown.homograph };
}

// ---------------------------------------------------------------- 档案：按域名推荐、Ptengine 采集预判

export type ProfileOption = { id: string; name: string; domains: string[]; editable: boolean };

/**
 * 按域名推荐档案（§3.3-2）：档案的采集域名覆盖这个主机（与 SDK 同口径，最具体的那条胜出）；其次是主机是档案某个域名
 * （去掉 www.）的上级或同级子域（lp.brand.com 对 www.brand.com）。只在能编辑的档案里挑；两个档案打平时不猜，让人选。
 */
export function suggestProfile(host: string, profiles: ProfileOption[]): string | null {
  const parents = parentDomains(host);
  let best: { id: string; score: number } | null = null;
  let tie = false;
  for (const p of profiles) {
    if (!p.editable) continue;
    let score = 0;
    for (const raw of p.domains) {
      const d = raw.replace(/^https:\/\//, "");
      if (coveredBy(host, [raw])) score = Math.max(score, 1000 + d.length);
      else {
        const base = d.replace(/^www\./, "");
        if (base.includes(".") && (parents.includes(base) || base.endsWith(`.${host}`))) score = Math.max(score, base.length);
      }
    }
    if (!score) continue;
    if (!best || score > best.score) (best = { id: p.id, score }), (tie = false);
    else if (score === best.score) tie = true;
  }
  return best && !tie ? best.id : null;
}

/** 添加前预判 Ptengine 采集：covered = 档案采集域名里已有它或它的上级（给出命中的那条），否则需要在 Ptengine 里添加 */
export function coverageOf(host: string, profileDomains: string[]): { covered: true; domain: string } | { covered: false } {
  const hit = profileDomains.filter((d) => coveredBy(host, [d])).sort((a, b) => b.length - a.length)[0];
  return hit ? { covered: true, domain: hit.replace(/^https:\/\//, "") } : { covered: false };
}

// ---------------------------------------------------------------- 列表：按档案分组、搜索、筛选

export type StatusFilter = "all" | "attention" | "connecting" | "active" | "expired";
export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: t("全部状态") },
  { value: "attention", label: t("需要处理") },
  { value: "connecting", label: t("接入中") },
  { value: "active", label: t("已连接") },
  { value: "expired", label: t("已过期") },
];

const matchesStatus = (d: StatusInput, f: StatusFilter) => {
  if (f === "all") return true;
  const problem = d.status === "attention" || hasSetupConflict(d);
  if (f === "attention") return problem;
  if (f === "connecting") return !problem && isConnecting(d.status);
  return d.status === f;
};

/** 不属于任何档案的那一组（Q1） */
export const UNBOUND = "__none";

export type DomainGroup<T> = { key: string; name: string; domains: string[]; items: T[] };

/**
 * 按档案分组（档案名排序，没有档案的一组放最后；档案看不到的按「看不到的档案」一组）、按主机名 / 档案名搜索、按档案与状态筛选。
 * 只有一组时不出组标题（showHeaders = false）。
 */
export function groupDomains<T extends DomainListItem>(items: T[], profiles: { id: string; name: string; domains: string[] }[], o: { q: string; profile: string; status: StatusFilter; lang: string }): { groups: DomainGroup<T>[]; showHeaders: boolean; shown: number } {
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const q = o.q.trim().toLowerCase();
  const map = new Map<string, DomainGroup<T>>();
  let shown = 0;
  for (const d of items) {
    const key = d.profileAssetId ? (byId.has(d.profileAssetId) ? d.profileAssetId : `hidden:${d.profileAssetId}`) : UNBOUND;
    const p = d.profileAssetId ? byId.get(d.profileAssetId) : undefined;
    if (o.profile !== "all" && o.profile !== key) continue;
    if (!matchesStatus(d, o.status)) continue;
    if (q && ![d.host, d.unicode, p?.name ?? ""].some((s) => s.toLowerCase().includes(q))) continue;
    const name = key === UNBOUND ? t("未归属档案") : (p?.name ?? t("看不到的档案"));
    if (!map.has(key)) map.set(key, { key, name, domains: p?.domains ?? [], items: [] });
    map.get(key)!.items.push(d);
    shown++;
  }
  const groups = [...map.values()].sort((a, b) => (a.key === UNBOUND ? 1 : b.key === UNBOUND ? -1 : compareNames(a.name, b.name, o.lang)));
  // 不分组：只有一组、且不是「未归属」与别的档案混排的情况；筛到一个档案时也不需要组标题
  const distinct = new Set(items.map((d) => d.profileAssetId ?? UNBOUND)).size;
  return { groups, showHeaders: distinct > 1 && o.profile === "all", shown };
}

// ---------------------------------------------------------------- 接入指引：复制格、逐条检测、证书阶段

export type CopyCell = { display: string; copy: string; title: string };
export type RecordRow = { type: DnsRecord["type"]; purpose: DnsRecord["purpose"]; purposeLabel: string; afterCert: boolean; host: CopyCell; value: CopyCell };

/** 每条记录是做什么的（类型下面那行小字） */
export const PURPOSE_LABEL: Record<DnsRecord["purpose"], () => string> = {
  verify: () => t("证明所有权"),
  cf_ownership: () => t("验证主机名"),
  ssl: () => t("验证证书"),
  cname: () => t("指向 Kumi"),
};

/**
 * 记录表格的格子：主机记录显示并复制「主机记录」（根域名是 @），悬停看完整记录名（有的服务商要填完整名）；记录值显示、复制、悬停都是全文。
 * 记录值由服务端下发，前端不拼。afterCert = 预验证的 CNAME：证书签好再切。
 */
export function copyCells(records: DnsRecord[]): RecordRow[] {
  return records.map((r) => ({
    type: r.type,
    purpose: r.purpose,
    purposeLabel: PURPOSE_LABEL[r.purpose](),
    afterCert: !!r.afterCert,
    host: { display: r.hostLabel, copy: r.hostLabel, title: t("完整记录名：{name}", { name: r.name }) },
    value: { display: r.value, copy: r.value, title: r.value },
  }));
}

/**
 * 预验证分阶段给出的记录还没出现时的占位行（评审 I-1）：主机名的 TXT 要等 Kumi 的 TXT 通过（认领）才有；证书的 TXT 在那之后几秒才有。
 * 插在 Kumi 的 TXT 之后、CNAME 之前（与服务端给出后的顺序一致）。waiting = 还在等所有权验证（「验证所有权后给出」），否则「生成中」
 */
export type PendingRow = { purpose: "cf_ownership" | "ssl"; purposeLabel: string; label: string; waiting: boolean };
export function pendingRows(v: Pick<DomainView, "pendingRecords" | "ownershipAt">): PendingRow[] {
  return v.pendingRecords.map((p) => {
    const waiting = !v.ownershipAt;
    return { purpose: p, purposeLabel: PURPOSE_LABEL[p](), waiting, label: waiting ? t("验证所有权后给出") : t("生成中") };
  });
}

export type RecordCheck = { tone: Tone; label: string; note: string | null };

/**
 * 每条记录的检测结果（按用途）：
 *   verify（Kumi 的 TXT）：还没检测到 / 已检测到 / 值不一致；证明过所有权之后算已检测到；
 *   cf_ownership / ssl（预验证的两条 TXT）：按检测结果码——CF_OWNERSHIP_PENDING 时主机名那条还没通过，SSL_TXT_PENDING 时主机名那条已通过、证书那条还没；证书签好（cert_ready / active）都算通过；
 *   cname：已检测到 / 指向了别处（实际值）/ A 记录；预验证（afterCert）在证书签好之前写「证书签好后再切」，签好后写「现在切换」。
 */
export function recordChecks(v: Pick<DomainView, "status" | "check" | "ownershipAt" | "records" | "validation"> & { isApex?: boolean }): Record<DnsRecord["purpose"], RecordCheck> {
  // 还没检测过时不看 detail（那是添加前预估验证方式时看到的 DNS），一律「还没检测」
  const never = !v.check.at;
  const d = never ? null : v.check.detail;
  const waiting = { tone: "neutral" as const, label: never ? t("还没检测") : t("还没检测到"), note: never ? t("刚添加的记录通常几分钟生效") : null };
  const ok = { tone: "ok" as const, label: t("已检测到"), note: null };
  const verify: RecordCheck =
    v.ownershipAt || d?.ownership === "found"
      ? ok
      : d?.ownership === "mismatch"
        ? { tone: "err", label: t("值不一致"), note: t("查到的验证值不是上面这条，可能是另一个工作空间的，或者抄错了：换成上面这一条") }
        : waiting;
  const certDone = v.status === "cert_ready" || v.status === "active";
  const code = v.check.code;
  const txtPending = { tone: "neutral" as const, label: t("还没检测到"), note: null };
  const cfOwnership: RecordCheck = certDone || code === "SSL_TXT_PENDING" ? ok : txtPending;
  const ssl: RecordCheck = certDone ? ok : code === "SSL_TXT_PENDING" ? txtPending : { tone: "neutral", label: t("等上一条通过"), note: null };
  const target = v.records.find((r) => r.purpose === "cname")?.value ?? "";
  const afterCert = v.records.some((r) => r.purpose === "cname" && r.afterCert);
  let cname: RecordCheck;
  if (v.status === "active" || d?.cname === "ok") cname = ok;
  else if (afterCert && v.status === "cert_ready") cname = { tone: "info", label: t("现在切换"), note: t("证书已签好：把这个主机名现在的记录换成上面这条 CNAME，切换不会中断访问") };
  else if (afterCert) cname = { tone: "neutral", label: t("证书签好后再切"), note: null };
  else if (d?.cname === "wrong_target")
    cname = { tone: "err", label: t("指向了别处"), note: t("现在指向 {actual}，应为 {target}。如果这个域名之前用在别的平台（例如 Ptengine 落地页），请先在那边解除绑定", { actual: d.cnameValue ?? "?", target }) };
  // A 记录：根域名做了 CNAME 拉平时正常；子域名上的 A 记录是原来的网站，要换成 CNAME
  else if (d?.cname === "a_record" && v.isApex === false) cname = { tone: "warn", label: t("查到的是 A 记录"), note: t("现在是指向 {ip} 的 A 记录：删掉它，换成上面这条 CNAME", { ip: d.a.join(", ") || "?" }) };
  else if (d?.cname === "a_record") cname = { tone: "warn", label: t("查到的是 A 记录"), note: t("根域名做了 CNAME 拉平时会这样显示，不一定有问题；以证书能否签发为准，Kumi 会继续检测") };
  else cname = { ...waiting, note: waiting.note ?? t("DNS 生效通常要几分钟") };
  return { verify, cf_ownership: cfOwnership, ssl, cname };
}

/** 进度的三步：一般是 证明所有权 → 指向 Kumi → 签发证书；预验证（不停机）是 证明所有权 → 签发证书 → 切换 CNAME */
export function stepNames(validation: "http" | "txt"): string[] {
  return validation === "txt" ? [t("证明所有权"), t("签发证书"), t("切换 CNAME")] : [t("证明所有权"), t("指向 Kumi"), t("签发证书")];
}

/** 三步进度：done = 已完成的步数（正在等的是第 done 步，0 起）；failed = 卡住的那一步要处理 */
export function setupSteps(v: Pick<DomainView, "status" | "ownershipAt" | "check" | "validation">): { done: number; failed: boolean } {
  if (v.status === "active") return { done: 3, failed: false };
  const owned = !!v.ownershipAt;
  // 预验证：TXT 证明所有权 → 两条 TXT 签好证书（issuing）→ 证书已就绪、等切 CNAME（cert_ready）
  if (v.status === "cert_ready") return { done: 2, failed: false };
  if (v.validation === "txt" && (v.status === "issuing" || v.status === "dns_pending")) return { done: owned ? 1 : 0, failed: false };
  // CNAME 已指向 Kumi，但主机名在别的平台上生效：卡在第 3 步「签发证书」
  if (v.status === "issuing" && v.check.code === "HOSTNAME_TAKEN_EXTERNAL") return { done: 2, failed: true };
  if (v.status === "issuing") return { done: v.check.detail?.cname === "ok" ? 2 : 1, failed: false };
  // 需要处理：CNAME 被改走时卡在第 2 步「指向 Kumi」（不能还打着勾），证书类问题卡在第 3 步
  if (v.status === "attention") return { done: v.check.code === "CNAME_WRONG_TARGET" || v.check.code === "CNAME_NOT_FOUND" ? (owned ? 1 : 0) : owned ? 2 : 1, failed: true };
  return { done: owned ? 1 : 0, failed: false };
}

/** 证书（与 DNS 无关的那部分）：签发中 / 就绪 / 失败（可重新签发）/ 过期 / CAA 挡住 / 被停用；还没到证书这一步时 null */
export type CertPhase = "issuing" | "ready" | "failed" | "expired" | "caa" | "blocked" | null;
export function certPhase(v: Pick<DomainView, "status" | "check">): CertPhase {
  if (v.status === "active") return "ready";
  // 预验证还在等 TXT、不能预验证改切 CNAME 的、被别的平台占用的：指引里各有专门的说明块，不说「签发中」
  if (v.status === "issuing") return v.check.code === "CAA_BLOCKED" ? "caa" : v.check.code === "CF_OWNERSHIP_PENDING" || v.check.code === "SSL_TXT_PENDING" || v.check.code === "PREVALIDATION_UNSUPPORTED" || v.check.code === "HOSTNAME_TAKEN_EXTERNAL" ? null : "issuing";
  if (v.status === "attention") {
    if (v.check.code === "SSL_FAILED") return "failed";
    if (v.check.code === "SSL_EXPIRED") return "expired";
    if (v.check.code === "CAA_BLOCKED") return "caa";
    if (v.check.code === "HOSTNAME_BLOCKED") return "blocked";
  }
  return null;
}

/** CAA 挡住时要加的记录值（证书签发机构；与 DNS 里写法一致，界面只当记录值展示） */
export const CAA_VALUES = ['0 issue "pki.goog"', '0 issue "letsencrypt.org"'];

/** 撒花只在第一次看到「已连接」时出现一次（本机记住看过的域名） */
export const CELEBRATED_KEY = "kumi-domain-celebrated";

// ---------------------------------------------------------------- 域名的访问设置：整域跳转（C2）与自己的 404 页（C4）

export type RedirectOption = { host: string; label: string };

/**
 * 「跳转到另一个域名」能选的域名：同一工作空间里另一个已连接、自己没有再跳转的域名（与服务端同一口径：只收已连接的，
 * 目标自己在跳转时拒绝 domain_redirect_chain；有别的域名跳到本域名时整个下拉锁住，服务端拒绝 domain_redirected_here）。按显示名排序。
 */
export function redirectTargets(items: Pick<DomainListItem, "id" | "host" | "unicode" | "status" | "redirectHost">[], selfId: string): RedirectOption[] {
  return items
    .filter((d) => d.id !== selfId && d.status === "active" && !d.redirectHost)
    .map((d) => ({ host: d.host, label: displayHost(d.host, d.unicode).primary }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** 设置接口的就地错误码 → 写在哪一行（跳转 / 404 页）；不是这几种时 null（交给通用提示） */
export function routingErrorField(code: string | undefined): "redirect" | "notFound" | null {
  if (code === "domain_redirect_self" || code === "domain_redirect_target" || code === "domain_redirect_chain" || code === "domain_redirected_here" || code === "domain_has_pages") return "redirect";
  if (code === "domain_redirects" || code === "domain_not_found_page_invalid") return "notFound";
  return null;
}
