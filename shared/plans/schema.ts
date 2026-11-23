/**
 * 企划（官方模块 plan）的草稿结构（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5.1、§5.4；概念 2026-11-20-kikaku-concept.md）。
 * 结构对应 Ptengine 的 WizardProposalContent（mastra lpx store 的 RequirementsResult / OutlineResult / WireframeResult），去掉 Ptengine 专有部分：
 *   intake       新建时的输入：LP 类型、引用（本体对象 / 背景记录 / Kumi 资产 + 逐项备注）、补充说明、附件、产物语言、设计规范、方法
 *   messaging    第 1 幕「诉求设计」：画像（JTBD 五栏）、前提信息卡（商品 / 竞品 / 渠道 / 数据 / 目标）、诉求轴、选择理由（benefit 卡）、时代气氛、文案池与核心文案
 *   outline      第 2 幕「构成」：诉求假设（storyline）、页面偏好、区块（角色、4 条要点、完稿文案）
 *   wireframe    第 3 幕「线框」：逐块 v4 HTML（name 与构成逐字一致）；公共骨架由服务端生成，不存
 *   handoffs     做成的页面（Task 11）
 * 三幕的 key 全仓统一 messaging | outline | wireframe（§5.4-11）。纯函数，前后端共用；normalize* 把任意输入收成合法形状（截长、去重、丢掉不认识的字段）。
 */

export const PLAN_ACTS = ["messaging", "outline", "wireframe"] as const;
export type PlanAct = (typeof PLAN_ACTS)[number];
export const isPlanAct = (v: unknown): v is PlanAct => typeof v === "string" && (PLAN_ACTS as readonly string[]).includes(v);

/** 产物语言（一次请求内固定，§5.4-10） */
export const PLAN_LANGS = ["zh", "en", "ja"] as const;
export type PlanLang = (typeof PLAN_LANGS)[number];
export const isPlanLang = (v: unknown): v is PlanLang => typeof v === "string" && (PLAN_LANGS as readonly string[]).includes(v);

/** 有专门技能的 LP 类型（lp-type-<key>）；也可以是用户自己写的类型名，或 other（交给 AI 判断） */
export const LP_TYPES = ["site", "long-form", "article", "survey", "catalog"] as const;
export type LpType = (typeof LP_TYPES)[number];
export const lpTypeSkillOf = (lpType: string | null | undefined): string | null => {
  const k = String(lpType ?? "").trim();
  return (LP_TYPES as readonly string[]).includes(k) ? `lp-type-${k}` : null;
};
/** 品味技能：日文页用 jp-page-taste，其他语言用 web-de-slop（二选一，§5.4-8） */
export const tasteSkillOf = (lang: PlanLang): string => (lang === "ja" ? "jp-page-taste" : "web-de-slop");

/** 画像 = JTBD：要完成的任务、推力、拉力、顾虑、习惯（mastra completeness.ts PERSONA_SLOTS） */
export const PERSONA_SLOTS = ["situation", "problems", "criteria", "worries", "habit"] as const;
/** 前提信息卡的固定栏位 */
export const FACET_SLOTS = {
  product: ["features", "credibility", "purchase", "functional", "emotional"],
  channel: ["source", "keywords", "device", "promise", "arrival"],
  goal: ["conversion", "success", "prior", "barrier"],
} as const;
export const FACETS = ["product", "competitor", "channel", "data", "goal", "benefit"] as const;
export type Facet = (typeof FACETS)[number];
export const COMPETITOR_KINDS = ["direct", "indirect", "baseline"] as const;
export type CompetitorKind = (typeof COMPETITOR_KINDS)[number];
export const MAX_PERSONAS = 3;
export const MIN_DIRECT = 2;
export const MIN_INDIRECT = 2;
export const MIN_AXES = 3;
export const MAX_AXES = 5;
export const MIN_BENEFITS = 2;

/** 文案的 8 种用途（按页面顺序；mastra types.ts CATCH_COPY_USES） */
export const COPY_USES = ["hook", "explore", "emotion", "logic", "trust", "compare", "reassure", "convert"] as const;
export type CopyUse = (typeof COPY_USES)[number];
export const COPY_STATUSES = ["candidate", "adopted", "avoided"] as const;
export type CopyStatus = (typeof COPY_STATUSES)[number];
/** 一批文案的条数 */
export const COPY_BATCH = 20;
/** 文案池最多留多少条（再多先请用户清掉避免的） */
export const COPIES_MAX = 200;

/** 构成区块的 14 种角色（mastra outline-designer） */
export const SECTION_PURPOSES = ["first-view", "empathy", "education", "solution", "product", "scenario", "comparison", "authority", "testimonial", "offer", "guarantee", "flow", "faq", "cta"] as const;
export type SectionPurpose = (typeof SECTION_PURPOSES)[number];
/** 离开条件（§5.4-9）：构成至少几块、线框至少几块 */
export const MIN_OUTLINE_SECTIONS = 3;
export const MIN_WIREFRAME_SECTIONS = 3;
export const MAX_SECTIONS = 20;

/** 页面偏好（mastra outline-preferences.ts） */
export const PREF_LEVELS = ["xshort", "short", "standard", "long", "xlong"] as const;
export type PrefLevel = (typeof PREF_LEVELS)[number];
export const PREF_APPROACHES = ["education", "leanEducation", "balanced", "leanSales", "sales"] as const;
export type PrefApproach = (typeof PREF_APPROACHES)[number];
export const HEADING_SLOTS = ["eyebrow", "theme", "claim"] as const;
export type HeadingSlot = (typeof HEADING_SLOTS)[number];
export const CTA_MODES = ["sentence", "shortWithNote", "custom", "short"] as const;
export type CtaMode = (typeof CTA_MODES)[number];
export type OutlinePreferences = {
  pageLength: PrefLevel;
  copyDensity: PrefLevel;
  copyLength: PrefLevel;
  approach: PrefApproach;
  headings: HeadingSlot[];
  headingsCustom?: string;
  cta: CtaMode;
  ctaCustom?: string;
};
export const DEFAULT_PREFERENCES: OutlinePreferences = { pageLength: "standard", copyDensity: "short", copyLength: "short", approach: "balanced", headings: ["theme"], cta: "shortWithNote" };

/** 引用：本体对象（含背景记录，它们也是本体对象）或 Kumi 资产；slot 是句子里的槽位（人・貨・場・目标・灵感・参考） */
export const REF_SLOTS = ["audience", "product", "channel", "goal", "inspiration", "reference"] as const;
export type RefSlot = (typeof REF_SLOTS)[number];
export type PlanRef = {
  kind: "object" | "asset";
  /** 本体对象的 _oid（存在库里的对象 / 背景记录），或资产 id；实时对象（集成里的商品等）没有 oid 时为空，内容取 fields 快照 */
  id?: string;
  /** 本体类型名（对象）或资产类型（资产） */
  type?: string;
  title: string;
  slot?: RefSlot;
  /** 「参考它的哪部分」 */
  note?: string;
  /** 实时对象挑选时的快照（没有 oid 时就用它） */
  fields?: Record<string, unknown>;
};
export const PLAN_STARTS = ["ready", "ad", "draft"] as const;
export type PlanStart = (typeof PLAN_STARTS)[number];
export type PlanIntake = {
  /** 三种起点：想清楚了 / 从在投广告开始 / 接着以前的构想 */
  start?: PlanStart;
  /** LP 类型：五类之一、other，或用户自己写的类型名 */
  lpType?: string;
  refs: PlanRef[];
  /** 补充说明（只属于这份企划；查证来源里也能改） */
  notes: string;
  /** 附件（文件 / 图片资产，例如广告截图、以前的构想） */
  attachments: { assetId: string; name: string }[];
  language: PlanLang;
  designSpecId?: string | null;
  /** 方法：内置预设 id（preset:<slug>）、团队的「方法」背景记录（object:<oid>），或空 = 交给 AI */
  methodology?: string | null;
};

/** 一条要点：栏位 key、标签、结论短句（中日 ≤20 字 / 英 ≤8 词）、详情（含出处完整 URL） */
export type PlanPoint = { key?: string; bullet: string; point?: string; details: string; kind?: CompetitorKind; axis?: string; proof?: string; edge?: string };
export type Persona = { name: string; analysis: PlanPoint[] };
export type FacetCard = { facet: Facet; title: string; summary: string; points: PlanPoint[] };
export type PlanCopy = { id: string; text: string; subhead?: string; reference?: string; use?: CopyUse; status: CopyStatus };
export type Messaging = { personas: Persona[]; overview: FacetCard[]; axes: PlanPoint[]; zeitgeist: PlanPoint[]; copies: PlanCopy[]; coreCopyId?: string };

export type SectionCopy = { eyebrow?: string; headline: string; claim?: string; description: string; cta?: string; ctaNote?: string };
export type OutlineSection = { name: string; purpose: SectionPurpose; bullets: PlanPoint[]; copy: SectionCopy };
/**
 * 受众分析（构成幕顶上的人群卡，照 Ptengine AudienceAnalysisCard）：AI 产出、人可以改；下一轮构成以改过的为准。
 * traffic：这群人的冷 / 热流量构成（百分比）与出处——只在企划素材里有实测数据时才留（服务端在 AI 交的时候核对，没有数据就丢掉），界面有它才显示。
 */
export type AudienceTraffic = { cold: number; warm: number; source: string };
export type AudienceGroup = { name: string; analysis: PlanPoint[]; traffic?: AudienceTraffic };
export const MAX_AUDIENCE = 4;
export type Outline = { storyline: string; preferences?: OutlinePreferences; audience: AudienceGroup[]; sections: OutlineSection[]; /** 生成这一版构成时输入的摘要（过时判定，§5.4-2） */ inputDigest?: string };

export type WireframeSection = { name: string; html: string };
export type Wireframe = { sections: WireframeSection[]; inputDigest?: string };

export type PlanHandoff = { pageId: string; planRev: number; at: number; act: PlanAct };
/**
 * 画像 ↔ 人群（计划 2026-11-22-ptengine-native Task 28；设计 §9.7、§9.13）：画像对应到本体里的哪个「人群」（Ptengine 分群）。可选——没有关联时不写这一项，企划与原来一样。
 * 站内触达从画像出发时用它；关联 / 取消是一笔企划修订（可撤回）。按画像名对应（画像在企划里按名字唯一）；画像不在了，关联随之不算。
 */
export type PersonaAudience = { persona: string; segment: { ontologyId: string; oid: string }; name: string };
export type PlanDraft = { v: 1; intake: PlanIntake; messaging: Messaging; outline: Outline; wireframe: Wireframe; handoffs: PlanHandoff[]; personaAudiences?: PersonaAudience[] };
export type PlanActContent = { messaging: Messaging; outline: Outline; wireframe: Wireframe };

/**
 * 构成的上线数据（计划 2026-11-22-ptengine-native Task 17；server/plans/handoff.ts planSectionMetrics）：这份企划做成的页面上线、区块数据接上之后，
 * 每个企划段落对应的区块在线上这一版的曝光率与平均停留（与编辑器数据层同一份数：同一页、同一版、同一设备、同一段日期）。
 * range：这一版上线不到 14 天时就是「这一版上线以来」（since_version），否则「近 14 天」（custom，到今天，按档案时区）。
 * device：取数据多的那种设备（看到首屏的人多的那个）。sections 只列对得上企划段落的区块（按段落名）；ratio 是 0–1。
 */
export type PlanSectionMetric = { section: string; blockId: string; position: number; status: "ok" | "low_sample" | "no_data" | "not_tracked"; impressionRate: number | null; avgStaySec: number | null; impressions: number | null };
export type PlanSectionMetrics = {
  pageId: string;
  pageName: string;
  version: number;
  device: "pc" | "phone";
  range: { kind: "since_version" | "custom"; from: string; to: string };
  sections: PlanSectionMetric[];
};

/** 列表进度（§5.4-9）：诉求设计中 / 构成中 / 线框中 / 完成（交接过即完成，不锁定） */
export const PLAN_STAGES = ["messaging", "outline", "wireframe", "done"] as const;
export type PlanStage = (typeof PLAN_STAGES)[number];

// ── 归一 ─────────────────────────────────────────────────────────────

const LIM = { name: 120, bullet: 200, point: 120, details: 4000, title: 200, summary: 1200, copy: 300, headline: 300, description: 3000, html: 200_000, notes: 8000, note: 600, story: 3000 } as const;
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v).slice(0, max) : "");
const opt = (v: unknown, max: number): string | undefined => str(v, max) || undefined;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined);

export function normalizePoint(raw: unknown): PlanPoint {
  const p = obj(raw);
  const out: PlanPoint = { bullet: str(p.bullet ?? p.label, LIM.bullet), details: str(p.details, LIM.details) };
  const key = opt(p.key, 40);
  if (key) out.key = key;
  const point = opt(p.point, LIM.point);
  if (point) out.point = point;
  const kind = oneOf(COMPETITOR_KINDS, p.kind);
  if (kind) out.kind = kind;
  for (const k of ["axis", "proof", "edge"] as const) {
    const v = opt(p[k], LIM.details);
    if (v) out[k] = v;
  }
  return out;
}
const points = (v: unknown, max = 40): PlanPoint[] => arr(v).slice(0, max).map(normalizePoint).filter((p) => p.bullet || p.details || p.point);

export function normalizePersona(raw: unknown): Persona | null {
  const p = obj(raw);
  const name = str(p.name, LIM.name);
  if (!name) return null;
  return { name, analysis: points(p.analysis, 10) };
}
export function normalizeFacet(raw: unknown): FacetCard | null {
  const f = obj(raw);
  const facet = oneOf(FACETS, f.facet);
  if (!facet) return null;
  return { facet, title: str(f.title, LIM.title) || facet, summary: str(f.summary, LIM.summary), points: points(f.points) };
}
export function normalizeCopy(raw: unknown): PlanCopy | null {
  const c = obj(raw);
  const id = str(c.id, 80);
  const text = str(c.text ?? c.headline, LIM.copy);
  if (!id || !text) return null;
  const out: PlanCopy = { id, text, status: oneOf(COPY_STATUSES, c.status) ?? "candidate" };
  const subhead = opt(c.subhead, LIM.copy);
  if (subhead) out.subhead = subhead;
  const reference = opt(c.reference, LIM.copy);
  if (reference) out.reference = reference;
  const use = oneOf(COPY_USES, c.use);
  if (use) out.use = use;
  return out;
}
const uniqueBy = <T>(xs: T[], key: (x: T) => string): T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)));
};

export function normalizeMessaging(raw: unknown): Messaging {
  const m = obj(raw);
  const personas = uniqueBy(arr(m.personas).map(normalizePersona).filter((p): p is Persona => !!p), (p) => p.name).slice(0, MAX_PERSONAS);
  const overview = uniqueBy(arr(m.overview).map(normalizeFacet).filter((f): f is FacetCard => !!f), (f) => f.facet);
  overview.sort((a, b) => FACETS.indexOf(a.facet) - FACETS.indexOf(b.facet));
  const copies = uniqueBy(arr(m.copies).map(normalizeCopy).filter((c): c is PlanCopy => !!c), (c) => c.id).slice(0, COPIES_MAX);
  const out: Messaging = { personas, overview, axes: points(m.axes, MAX_AXES + 3), zeitgeist: points(m.zeitgeist, 10), copies };
  const core = str(m.coreCopyId, 80);
  if (core && copies.some((c) => c.id === core)) out.coreCopyId = core;
  return out;
}

export function normalizePreferences(raw: unknown): OutlinePreferences | undefined {
  if (raw === undefined || raw === null) return undefined;
  const p = obj(raw);
  const headings = uniqueBy(arr(p.headings).map((h) => oneOf(HEADING_SLOTS, h)).filter((h): h is HeadingSlot => !!h), (h) => h);
  const out: OutlinePreferences = {
    pageLength: oneOf(PREF_LEVELS, p.pageLength) ?? DEFAULT_PREFERENCES.pageLength,
    copyDensity: oneOf(PREF_LEVELS, p.copyDensity) ?? DEFAULT_PREFERENCES.copyDensity,
    copyLength: oneOf(PREF_LEVELS, p.copyLength) ?? DEFAULT_PREFERENCES.copyLength,
    approach: oneOf(PREF_APPROACHES, p.approach) ?? DEFAULT_PREFERENCES.approach,
    headings: headings.length ? headings : [...DEFAULT_PREFERENCES.headings],
    cta: oneOf(CTA_MODES, p.cta) ?? DEFAULT_PREFERENCES.cta,
  };
  const hc = opt(p.headingsCustom, 200);
  if (hc) out.headingsCustom = hc;
  const cc = opt(p.ctaCustom, 200);
  if (cc) out.ctaCustom = cc;
  // 自定义按钮形式没填：退回默认（界面上「自定义未填不能保存」，这里兜底）
  if (out.cta === "custom" && !out.ctaCustom) out.cta = DEFAULT_PREFERENCES.cta;
  return out;
}

export function normalizeSectionCopy(raw: unknown): SectionCopy {
  const c = obj(raw);
  const out: SectionCopy = { headline: str(c.headline, LIM.headline), description: str(c.description, LIM.description) };
  for (const k of ["eyebrow", "claim", "cta", "ctaNote"] as const) {
    const v = opt(c[k], LIM.headline);
    if (v) out[k] = v;
  }
  return out;
}
export function normalizeSection(raw: unknown): OutlineSection | null {
  const s = obj(raw);
  const name = str(s.name, LIM.name);
  if (!name) return null;
  return { name, purpose: oneOf(SECTION_PURPOSES, s.purpose) ?? "product", bullets: points(s.bullets, 8), copy: normalizeSectionCopy(s.copy) };
}
export function normalizeTraffic(raw: unknown): AudienceTraffic | undefined {
  const t = obj(raw);
  const cold = Number(t.cold);
  const warm = Number(t.warm);
  const source = str(t.source, LIM.title);
  if (!Number.isFinite(cold) || !Number.isFinite(warm) || cold < 0 || warm < 0 || cold + warm <= 0 || !source) return undefined;
  // 统一成合计 100 的整数百分比
  const c = Math.round((cold / (cold + warm)) * 100);
  return { cold: c, warm: 100 - c, source };
}
export function normalizeAudience(raw: unknown): AudienceGroup | null {
  const a = obj(raw);
  const name = str(a.name, LIM.name);
  if (!name) return null;
  const out: AudienceGroup = { name, analysis: points(a.analysis, 12) };
  const traffic = normalizeTraffic(a.traffic);
  if (traffic) out.traffic = traffic;
  return out;
}
export function normalizeOutline(raw: unknown): Outline {
  const o = obj(raw);
  const out: Outline = { storyline: str(o.storyline, LIM.story), audience: uniqueBy(arr(o.audience).map(normalizeAudience).filter((a): a is AudienceGroup => !!a), (a) => a.name).slice(0, MAX_AUDIENCE), sections: uniqueBy(arr(o.sections).map(normalizeSection).filter((s): s is OutlineSection => !!s), (s) => s.name).slice(0, MAX_SECTIONS) };
  const prefs = normalizePreferences(o.preferences);
  if (prefs) out.preferences = prefs;
  const d = opt(o.inputDigest, 128);
  if (d) out.inputDigest = d;
  return out;
}
export function normalizeWireframe(raw: unknown): Wireframe {
  const w = obj(raw);
  const out: Wireframe = {
    sections: uniqueBy(
      arr(w.sections)
        .map((x) => obj(x))
        .map((x) => ({ name: str(x.name, LIM.name), html: typeof x.html === "string" ? x.html.slice(0, LIM.html) : "" }))
        .filter((x) => x.name),
      (x) => x.name,
    ).slice(0, MAX_SECTIONS),
  };
  const d = opt(w.inputDigest, 128);
  if (d) out.inputDigest = d;
  return out;
}

export function normalizeRef(raw: unknown): PlanRef | null {
  const r = obj(raw);
  const kind = r.kind === "asset" ? "asset" : r.kind === "object" ? "object" : null;
  const title = str(r.title, LIM.title);
  const id = opt(r.id, 120);
  if (!kind || (!id && !title)) return null;
  const out: PlanRef = { kind, title: title || id! };
  if (id) out.id = id;
  const type = opt(r.type, 80);
  if (type) out.type = type;
  const slot = oneOf(REF_SLOTS, r.slot);
  if (slot) out.slot = slot;
  const note = opt(r.note, LIM.note);
  if (note) out.note = note;
  if (r.fields && typeof r.fields === "object" && !Array.isArray(r.fields)) {
    const json = JSON.stringify(r.fields);
    if (json.length <= 8000) out.fields = r.fields as Record<string, unknown>;
  }
  return out;
}
export function normalizeIntake(raw: unknown, fallbackLang: PlanLang = "zh"): PlanIntake {
  const i = obj(raw);
  const out: PlanIntake = {
    refs: uniqueBy(arr(i.refs).map(normalizeRef).filter((r): r is PlanRef => !!r), (r) => `${r.kind}:${r.id ?? r.title}:${r.slot ?? ""}`).slice(0, 40),
    notes: str(i.notes, LIM.notes),
    attachments: uniqueBy(
      arr(i.attachments)
        .map((a) => obj(a))
        .map((a) => ({ assetId: str(a.assetId, 80), name: str(a.name, 200) }))
        .filter((a) => a.assetId),
      (a) => a.assetId,
    ).slice(0, 20),
    language: isPlanLang(i.language) ? i.language : fallbackLang,
  };
  const start = oneOf(PLAN_STARTS, i.start);
  if (start) out.start = start;
  const lpType = opt(i.lpType, 80);
  if (lpType) out.lpType = lpType;
  if (i.designSpecId === null || typeof i.designSpecId === "string") out.designSpecId = i.designSpecId ? str(i.designSpecId, 80) : null;
  if (i.methodology === null || typeof i.methodology === "string") out.methodology = i.methodology ? str(i.methodology, 120) : null;
  return out;
}

export function normalizeHandoffs(raw: unknown): PlanHandoff[] {
  return arr(raw)
    .map((x) => obj(x))
    .map((h) => ({ pageId: str(h.pageId, 80), planRev: Math.max(0, Math.floor(Number(h.planRev) || 0)), at: Math.max(0, Math.floor(Number(h.at) || 0)), act: oneOf(PLAN_ACTS, h.act) ?? "wireframe" }))
    .filter((h) => h.pageId)
    .slice(0, 100);
}

export function emptyDraft(lang: PlanLang = "zh"): PlanDraft {
  return { v: 1, intake: normalizeIntake({}, lang), messaging: normalizeMessaging({}), outline: normalizeOutline({}), wireframe: normalizeWireframe({}), handoffs: [] };
}

export function normalizeDraft(raw: unknown, fallbackLang: PlanLang = "zh"): PlanDraft {
  const d = obj(raw);
  const messaging = normalizeMessaging(d.messaging);
  const out: PlanDraft = { v: 1, intake: normalizeIntake(d.intake, fallbackLang), messaging, outline: normalizeOutline(d.outline), wireframe: normalizeWireframe(d.wireframe), handoffs: normalizeHandoffs(d.handoffs) };
  const links = normalizePersonaAudiences(d.personaAudiences, messaging.personas);
  if (links.length) out.personaAudiences = links;
  return out;
}

// i18n-ignore：结构 · 资产 / 本体对象编号的字符集（与语言无关）
const REF_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
/** 画像 ↔ 人群：只留现在还在的画像、每个画像一条、编号合法的 */
export function normalizePersonaAudiences(raw: unknown, personas: Persona[]): PersonaAudience[] {
  const names = new Set(personas.map((p) => p.name));
  const out: PersonaAudience[] = [];
  for (const x of arr(raw)) {
    const o = obj(x);
    const seg = obj(o.segment);
    const persona = str(o.persona, LIM.name);
    const ontologyId = str(seg.ontologyId, 128);
    const oid = str(seg.oid, 128);
    if (!names.has(persona) || !REF_ID_RE.test(ontologyId) || !REF_ID_RE.test(oid) || out.some((y) => y.persona === persona)) continue;
    out.push({ persona, segment: { ontologyId, oid }, name: str(o.name, 200) });
  }
  return out;
}

export function parseDraft(text: string | null | undefined, fallbackLang: PlanLang = "zh"): PlanDraft {
  try {
    return normalizeDraft(JSON.parse(text || "{}"), fallbackLang);
  } catch {
    return emptyDraft(fallbackLang);
  }
}

// ── 进度与离开条件 ─────────────────────────────────────────────────

/** 核心文案：有效指定 → 第一条采用 → 第一条非避免（概念 §5-4；mastra resolveCoreCopyId） */
export function resolveCoreCopyId(m: Pick<Messaging, "copies" | "coreCopyId">): string | undefined {
  const c = m.copies;
  return (c.find((x) => x.id === m.coreCopyId && x.status !== "avoided") ?? c.find((x) => x.status === "adopted") ?? c.find((x) => x.status !== "avoided"))?.id;
}

/** 线框是不是生成完了：构成的每一块都有对应的线框块（名字逐字一致），也没有多出来的 */
export function wireframeComplete(d: Pick<PlanDraft, "outline" | "wireframe">): boolean {
  const names = d.outline.sections.map((s) => s.name);
  const wf = new Set(d.wireframe.sections.map((s) => s.name));
  return names.length > 0 && names.every((n) => wf.has(n)) && d.wireframe.sections.every((s) => names.includes(s.name) && s.html.trim().length > 0);
}

export type LeaveState = { messaging: boolean; outline: boolean; wireframe: boolean };
/** 离开每一幕的条件（§5.4-9）：诉求设计 ≥1 画像；构成 ≥3 块；线框 ≥3 块且生成完 */
export function leaveState(d: PlanDraft): LeaveState {
  return {
    messaging: d.messaging.personas.length >= 1,
    outline: d.outline.sections.length >= MIN_OUTLINE_SECTIONS,
    wireframe: d.wireframe.sections.length >= MIN_WIREFRAME_SECTIONS && wireframeComplete(d),
  };
}

/** 列表进度：交接过即完成；否则走到了哪一幕（有内容的最后一幕） */
export function stageOf(d: PlanDraft): PlanStage {
  if (d.handoffs.length) return "done";
  if (d.wireframe.sections.length) return "wireframe";
  if (d.outline.sections.length) return "outline";
  return "messaging";
}
