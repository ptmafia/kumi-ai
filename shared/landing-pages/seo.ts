/**
 * 落地页的 SEO 与分享（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2；照 Ptengine publish/preflight-rules.ts、keywordsInput.ts，
 * 去掉 Ptengine 特有部分）：字段、归一、预检计分、AI 体检结果的形状与「过时」判断。服务端 server/landing-pages/seo.ts 与发布页 src/features/landing-pages/publish 共用。
 *
 * - 字段存在 landing_pages.settings.seo；一键优化的修补在 settings.seoFixes；AI 体检结果的正文在对象存储里，settings.aiCheck 只记 sha / 分数 / 草稿哈希（不进版本）；
 *   AI 后台任务的状态在 settings.aiTasks；页面体检的缓存指针在 settings.auditCache。
 * - 存版本时 seo + seoFixes 快照进对象存储（landing_page_versions.settingsSha），已发布页面的 SEO 随版本走。
 * - 图片字段（网站图标、分享图）存图片资产地址 /api/files/<图片资产>/<sha>.<ext>（与页面源里引用图片同一种写法：引用登记、读权限、发布带图都复用）。
 */
import { isImageAssetUrl } from "../images.ts";

export const SEO_TITLE_MAX = 80;
export const SEO_DESCRIPTION_MAX = 160;
export const SEO_KEYWORDS_MAX = 20;
export const SEO_KEYWORD_MAX = 50;
/** 建议长度（字符；照 Ptengine 的提示口径，只是提示，不拦） */
export const SEO_TITLE_SUGGEST: [number, number] = [30, 60];
export const SEO_DESCRIPTION_SUGGEST: [number, number] = [70, 160];
/** 「AI 按页面内容写」至少要的正文字数（不够时提示内容不够） */
export const SEO_WRITE_MIN_TEXT = 100;

export type LandingPageSeo = {
  /** 页面标题（必填：没填阻止发布） */
  title: string;
  description: string;
  /** 原样去重保序 */
  keywords: string[];
  /** 网站图标：图片资产地址；空 = 用设计规范的 Logo（有的话） */
  faviconUrl: string;
  /** 分享卡片：标题 / 描述留空时用页面标题 / 描述 */
  og: { title: string; description: string; imageUrl: string };
  /** 关闭搜索引擎收录（noindex）：投放专用页可关掉，避免和官网抢排名 */
  noIndex: boolean;
  /** 规范地址（https，留空 = 页面自己的地址） */
  canonical: string;
};

/** 一处改动（只给要改的字段；og 按字段合并） */
export type SeoPatch = Partial<Omit<LandingPageSeo, "og">> & { og?: Partial<LandingPageSeo["og"]> };

/** 一键优化：发布时注入 head 的修补（不改可见内容） */
export type SeoFixes = {
  /** 缺替代文字的图片：按 data-pt-id 补（用户写过的 alt 永远优先） */
  altFixes: { ptId: string; alt: string }[];
  /** 结构化数据（FAQPage、主实体）；关闭收录时不注入 */
  jsonLd: Record<string, unknown>[];
  addViewport: boolean;
  /** <html> 没写 lang 时补上 */
  htmlLang: string | null;
  generatedAt: number;
};

export type AiCheckSeverity = "high" | "medium" | "low";
export type AiCheckSeo = {
  score: number;
  issues: { severity: AiCheckSeverity; category: string; message: string; suggestion: string }[];
  /** 体检时草稿 HTML 的哈希（draftSha）：和现在的不一样 = 过时 */
  contentHash: string;
  generatedAt: number;
};
export type AiCheckGeo = {
  score: number;
  recommendations: { priority: "high" | "medium"; title: string; description: string }[];
  pageSummary: string;
  faq: { question: string; answer: string }[];
  jsonLd: Record<string, unknown>[];
  contentHash: string;
  generatedAt: number;
};
export type AiCheckKind = "seo" | "geo";
export const AI_CHECK_KINDS: readonly AiCheckKind[] = ["seo", "geo"];
export type AiCheckResults = { seo?: AiCheckSeo; geo?: AiCheckGeo };
/** settings.aiCheck 里的一项：结果正文在对象存储（sha），这里只留判断过时与显示分数要的小字段 */
export type AiCheckRef = { sha: string; score: number; contentHash: string; generatedAt: number };
export type AiCheckRefs = { seo?: AiCheckRef; geo?: AiCheckRef };

/** AI 后台任务（AI 写 / AI 体检 / 一键优化；server/landing-pages/seo-ai.ts，定时任务种类 lp_seo_ai） */
export type AiTaskOp = "write" | "check" | "optimize";
export const AI_TASK_OPS: readonly AiTaskOp[] = ["write", "check", "optimize"];
export type AiTask = {
  id: string;
  status: "running" | "done" | "failed";
  startedAt: number;
  finishedAt?: number;
  /** AI 体检跑哪几项 */
  kinds?: AiCheckKind[];
  /** 一键优化要不要插入常见问题 */
  faq?: boolean;
  error?: string;
  /** 做成的改动（可撤回）；撤回过时 undone */
  revisions?: { rev: number; label: string }[];
  undone?: boolean;
  /** 给人看的补充（例如「你改过的字段没覆盖」「页面改过了，常见问题没插入」），按界面语言 */
  notes?: string[];
};
export type AiTasks = Partial<Record<AiTaskOp, AiTask>>;

/** 版本行里的快照（landing_page_versions.settings） */
export type SeoSnapshot = {
  seo: LandingPageSeo;
  seoFixes: SeoFixes | null;
  /** 发布用的网站图标原图（页面自己选的或设计规范 Logo）；没有时 null */
  favicon: string | null;
  /**
   * 迁移给这个功能之前发布的版本补的快照（1758000081400）：只用来比较「有没有没发布的修改」，发布时不改这一版原来的 head
   *（成品里没有 <title> 时只补标题，别的一概不注入）
   */
  legacy?: boolean;
};

export const emptySeo = (): LandingPageSeo => ({ title: "", description: "", keywords: [], faviconUrl: "", og: { title: "", description: "", imageUrl: "" }, noIndex: false, canonical: "" });

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const imageField = (v: unknown) => (typeof v === "string" && isImageAssetUrl(v) ? v.trim() : "");

/** 规范地址：只收 http(s) 绝对地址 */
export function cleanCanonical(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) return "";
  try {
    const u = new URL(v.trim());
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href.slice(0, 500) : "";
  } catch {
    return "";
  }
}

/**
 * 关键词输入并进已有的（照 Ptengine keywordsInput.ts）：中英文逗号都算分隔；按原样字符串去重（SEO 与 seo 是两个词，不替用户合并）；
 * 已有的在前，新加的按输入顺序追加。返回完整的新数组。
 */
export function mergeKeywords(existing: string[], input: string): string[] {
  const merged = [...existing];
  for (const part of input.split(/[,，]/).map((x) => x.trim().slice(0, SEO_KEYWORD_MAX)).filter(Boolean)) if (!merged.includes(part)) merged.push(part);
  return merged.slice(0, SEO_KEYWORDS_MAX);
}

export function normalizeSeo(raw: unknown): LandingPageSeo {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const og = (r.og && typeof r.og === "object" ? r.og : {}) as Record<string, unknown>;
  const kw = Array.isArray(r.keywords) ? mergeKeywords([], r.keywords.filter((k): k is string => typeof k === "string").join(",")) : typeof r.keywords === "string" ? mergeKeywords([], r.keywords) : [];
  return {
    title: str(r.title, SEO_TITLE_MAX),
    description: str(r.description, SEO_DESCRIPTION_MAX),
    keywords: kw,
    faviconUrl: imageField(r.faviconUrl),
    og: { title: str(og.title, SEO_TITLE_MAX), description: str(og.description, SEO_DESCRIPTION_MAX), imageUrl: imageField(og.imageUrl) },
    noIndex: r.noIndex === true,
    canonical: cleanCanonical(r.canonical),
  };
}

/** 一处改动并进现在的 SEO（og 按字段合并），再归一 */
export function patchSeo(cur: LandingPageSeo, patch: unknown): LandingPageSeo {
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const og = p.og && typeof p.og === "object" ? { ...cur.og, ...(p.og as object) } : cur.og;
  return normalizeSeo({ ...cur, ...p, og });
}

/**
 * JSON-LD 的上限：最多 4 段、单段 ≤ 6 KB、合计 ≤ 12 KB。一个落地页需要的是 FAQPage + 一个主实体（商品 / 服务 / 活动），
 * 4 段足够；合计上限让 seoFixes（放在 settings 与修订快照里、每次发布注入 head）始终是几 KB 的小数据。超出的按顺序丢掉。
 */
const JSONLD_MAX = 4;
const JSONLD_BYTES = 6 * 1024;
const JSONLD_TOTAL = 12 * 1024;
/** 替代文字修补最多 40 条（一个落地页的内容图通常十几张；每条 ≤ 200 字） */
const ALT_FIXES_MAX = 40;
const jsonLdList = (v: unknown): Record<string, unknown>[] => {
  let total = 0;
  return (Array.isArray(v) ? v : v && typeof v === "object" ? [v] : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x) && JSON.stringify(x).length <= JSONLD_BYTES)
    .slice(0, JSONLD_MAX)
    .filter((x) => (total += JSON.stringify(x).length) <= JSONLD_TOTAL);
};
// i18n-ignore：结构 · data-pt-id 的格式（与语言无关）；不合规的修补不收
const PT_ID = /^[\w-]{1,64}$/;
// i18n-ignore：结构 · BCP-47 语言标签的格式（与语言无关）
const LANG_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export function normalizeFixes(raw: unknown): SeoFixes | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const altFixes = (Array.isArray(r.altFixes) ? r.altFixes : [])
    .filter((f): f is { ptId: string; alt: string } => !!f && typeof f === "object" && typeof (f as { ptId?: unknown }).ptId === "string" && typeof (f as { alt?: unknown }).alt === "string" && PT_ID.test((f as { ptId: string }).ptId))
    .slice(0, ALT_FIXES_MAX)
    .map((f) => ({ ptId: f.ptId, alt: str(f.alt, 200) }));
  const htmlLang = typeof r.htmlLang === "string" && LANG_TAG.test(r.htmlLang.trim()) ? r.htmlLang.trim() : null;
  return { altFixes, jsonLd: jsonLdList(r.jsonLd), addViewport: r.addViewport === true, htmlLang, generatedAt: typeof r.generatedAt === "number" ? r.generatedAt : 0 };
}

const score = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0);
const sev = (v: unknown): AiCheckSeverity => (v === "high" || v === "medium" || v === "low" ? v : "medium");

export function normalizeAiRefs(raw: unknown): AiCheckRefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const one = (x: unknown): AiCheckRef | undefined => {
    const o = x as Record<string, unknown> | undefined;
    return o && typeof o === "object" && typeof o.sha === "string" && /^[a-f0-9]{64}$/.test(o.sha) && typeof o.contentHash === "string"
      ? { sha: o.sha, score: score(o.score), contentHash: o.contentHash, generatedAt: typeof o.generatedAt === "number" ? o.generatedAt : 0 }
      : undefined;
  };
  const out: AiCheckRefs = {};
  const s = one(r.seo);
  const g = one(r.geo);
  if (s) out.seo = s;
  if (g) out.geo = g;
  return out;
}

export function normalizeAiTasks(raw: unknown): AiTasks {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: AiTasks = {};
  for (const op of AI_TASK_OPS) {
    const t = r[op] as Record<string, unknown> | undefined;
    if (!t || typeof t !== "object" || typeof t.id !== "string" || !["running", "done", "failed"].includes(String(t.status))) continue;
    out[op] = {
      id: t.id.slice(0, 64),
      status: t.status as AiTask["status"],
      startedAt: typeof t.startedAt === "number" ? t.startedAt : 0,
      ...(typeof t.finishedAt === "number" ? { finishedAt: t.finishedAt } : {}),
      ...(Array.isArray(t.kinds) ? { kinds: t.kinds.filter((k): k is AiCheckKind => k === "seo" || k === "geo") } : {}),
      ...(typeof t.faq === "boolean" ? { faq: t.faq } : {}),
      ...(typeof t.error === "string" ? { error: t.error.slice(0, 500) } : {}),
      ...(Array.isArray(t.revisions)
        ? { revisions: t.revisions.filter((x): x is { rev: number; label: string } => !!x && typeof x === "object" && Number.isInteger((x as { rev?: unknown }).rev)).slice(0, 4).map((x) => ({ rev: x.rev, label: String(x.label ?? "").slice(0, 200) })) }
        : {}),
      ...(t.undone === true ? { undone: true } : {}),
      ...(Array.isArray(t.notes) ? { notes: t.notes.filter((x): x is string => typeof x === "string").slice(0, 4).map((x) => x.slice(0, 300)) } : {}),
    };
  }
  return out;
}

export function normalizeAiCheck(raw: unknown): AiCheckResults {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: AiCheckResults = {};
  const s = r.seo as Record<string, unknown> | undefined;
  if (s && typeof s === "object" && typeof s.contentHash === "string")
    out.seo = {
      score: score(s.score),
      issues: (Array.isArray(s.issues) ? s.issues : [])
        .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
        .slice(0, 8)
        .map((i) => ({ severity: sev(i.severity), category: str(i.category, 60), message: str(i.message, 300), suggestion: str(i.suggestion, 400) }))
        .filter((i) => i.message),
      contentHash: s.contentHash,
      generatedAt: typeof s.generatedAt === "number" ? s.generatedAt : 0,
    };
  const g = r.geo as Record<string, unknown> | undefined;
  if (g && typeof g === "object" && typeof g.contentHash === "string")
    out.geo = {
      score: score(g.score),
      recommendations: (Array.isArray(g.recommendations) ? g.recommendations : [])
        .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
        .slice(0, 4)
        .map((i) => ({ priority: i.priority === "high" ? ("high" as const) : ("medium" as const), title: str(i.title, 120), description: str(i.description, 400) }))
        .filter((i) => i.title),
      pageSummary: str(g.pageSummary, 600),
      faq: (Array.isArray(g.faq) ? g.faq : [])
        .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
        .slice(0, 8)
        .map((i) => ({ question: str(i.question, 200), answer: str(i.answer, 600) }))
        .filter((i) => i.question && i.answer),
      jsonLd: jsonLdList(g.jsonLd),
      contentHash: g.contentHash,
      generatedAt: typeof g.generatedAt === "number" ? g.generatedAt : 0,
    };
  return out;
}

// ── 预检计分（照 Ptengine preflight-rules.ts） ─────────────────────────────

export type PreflightKey = "title" | "description" | "keywords" | "favicon" | "ogImage";
export type PreflightRule = { key: PreflightKey; weight: number; blocking: boolean; skippable: boolean };
/** 顺序即界面顺序。title 是阻止项（20 分、不能跳过）；其余各 5 分、可以跳过 */
export const PREFLIGHT_RULES: readonly PreflightRule[] = [
  { key: "title", weight: 20, blocking: true, skippable: false },
  { key: "description", weight: 5, blocking: false, skippable: true },
  { key: "keywords", weight: 5, blocking: false, skippable: true },
  { key: "favicon", weight: 5, blocking: false, skippable: true },
  { key: "ogImage", weight: 5, blocking: false, skippable: true },
];

export type PreflightItem = { key: PreflightKey; ok: boolean; skipped: boolean; blocking: boolean; weight: number };
export type Preflight = { items: PreflightItem[]; score: number; blocked: boolean; failed: number };

/** 按现在的设置算每项过没过、分数（100 − 没跳过的失败项权重）与是否阻止发布。favicon 有设计规范 Logo 兜底时算过 */
export function preflightOf(seo: LandingPageSeo, o: { defaultFavicon?: boolean; skipped?: ReadonlySet<PreflightKey> } = {}): Preflight {
  const ok: Record<PreflightKey, boolean> = {
    title: !!seo.title.trim(),
    description: !!seo.description.trim(),
    keywords: seo.keywords.length > 0,
    favicon: !!seo.faviconUrl || !!o.defaultFavicon,
    ogImage: !!seo.og.imageUrl,
  };
  const items = PREFLIGHT_RULES.map((r) => ({ key: r.key, ok: ok[r.key], skipped: r.skippable && !!o.skipped?.has(r.key), blocking: r.blocking, weight: r.weight }));
  let s = 100;
  for (const i of items) if (!i.ok && !i.skipped) s -= i.weight;
  return { items, score: Math.max(0, Math.min(100, s)), blocked: items.some((i) => !i.ok && i.blocking), failed: items.filter((i) => !i.ok && !i.skipped).length };
}

/** 长度提示：短 / 正好 / 长（只是提示） */
export function lengthHint(n: number, [min, max]: [number, number]): "empty" | "short" | "ok" | "long" {
  if (!n) return "empty";
  return n < min ? "short" : n > max ? "long" : "ok";
}

/** 分数档：≥80 好、≥50 中、其余差（AI 体检与预检共用） */
export const scoreBand = (s: number): "good" | "mid" | "low" => (s >= 80 ? "good" : s >= 50 ? "mid" : "low");

/** 体检结果过时了没有（结果是对另一份草稿做的） */
export const isStale = (r: { contentHash: string } | undefined, draftHash: string): boolean => !!r && r.contentHash !== draftHash;

/** 页面体检的缓存指针（结果正文在对象存储；key = 草稿哈希 + SEO 快照 + 对外地址的哈希） */
export type AuditCacheRef = { key: string; sha: string; at: number };
export function normalizeAuditCache(raw: unknown): AuditCacheRef | null {
  const r = raw as Record<string, unknown> | null;
  return r && typeof r === "object" && typeof r.key === "string" && typeof r.sha === "string" && /^[a-f0-9]{64}$/.test(r.sha) && typeof r.at === "number" ? { key: r.key.slice(0, 128), sha: r.sha, at: r.at } : null;
}

/** 分享卡片实际显示的标题 / 描述（留空时用页面的） */
export const shareTitle = (seo: LandingPageSeo) => seo.og.title || seo.title;
export const shareDescription = (seo: LandingPageSeo) => seo.og.description || seo.description;

/** 版本快照的比较键（判断草稿和线上版本的 SEO 是否不同） */
export const snapshotKey = (s: Pick<SeoSnapshot, "seo" | "seoFixes" | "favicon">): string => JSON.stringify([s.seo, s.seoFixes ? { ...s.seoFixes, generatedAt: 0 } : null, s.favicon]);
