/**
 * 设计规范（资产类型 design_spec，设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §4）的字段与规则，前后端共用。
 *
 * 字段照 Ptengine（mastra studio-asset-generator/kinds/design-spec.ts 的 designSpecSchema）：品牌名、Logo（文字 / 图片 / 附文 / 使用规则）、
 * 色彩（名称、hex、用途、占比，整数合计 100）、字体（角色、字体名、说明）、图片风格；Kumi 加了 tone（语气与禁用，AI 写文案时读）。
 * Logo 图片存图片资产 id（logoImageAssetId；读出时服务端补上地址 logoUrl），网站图标默认取它（server/landing-pages/seo.ts designSpecLogoUrl）。
 *
 * 保存前归一（normalizeSpec）：trim、丢非法 hex、丢空字体行、占比夹紧取整、禁用条目去空去重；
 * 校验（specErrors）：品牌名必填；有颜色时占比合计必须是 100。资产名（名称）在资产主表，由调用方一起校验。
 */

export type DesignSpecStatus = "draft" | "generating" | "generated" | "failed";
export const DESIGN_SPEC_STATUS: readonly DesignSpecStatus[] = ["draft", "generating", "generated", "failed"];

export type DesignSpecColor = { name: string; hex: string; usage: string; percentage: number };
export type DesignSpecFont = { role: string; family: string; note?: string };
export type DesignSpecLogoRules = { clearSpace?: string; minSize?: string; donts: string[] };

/** 解析的来源（重新解析用）：官网地址；或上传的品牌手册（PDF 抽出的文字在对象存储、首页图与手册图片是图片资产） */
export type DesignSpecSource = { kind: "url"; url: string } | { kind: "file"; name: string; textSha?: string; imageAssetIds: string[] };

export interface DesignSpecFields {
  brandName: string;
  logoText?: string;
  logoImageAssetId?: string;
  logoTagline?: string;
  logoRules: DesignSpecLogoRules;
  colors: DesignSpecColor[];
  fonts: DesignSpecFont[];
  imageryStyle?: string;
  /** 语气与禁用（AI 写文案时遵守；与本体里的品牌背景各自独立，不同步） */
  tone?: string;
  /** 解析来源网址（官网） */
  sourceUrl?: string;
  /** 解析来源（重新解析用） */
  source?: DesignSpecSource;
  /** 解析时的说明（例如站点靠脚本渲染、只解析到静态样式），手动保存后清掉 */
  parseNote?: string;
  /** 最近一次解析完成的时间 */
  parsedAt?: number;
}

/** 读出来的一套规范（GET /api/design-specs/:id） */
export interface DesignSpecRecord extends DesignSpecFields {
  id: string;
  name: string;
  status: DesignSpecStatus;
  error: string | null;
  /** 资产版本号（每存一次 +1）：保存时带回来做乐观锁；页面记着套用时的版本，比它新就提示「套用最新」 */
  version: number;
  /** Logo 图片现在的地址（/api/files/…）；没有或图片已删时 null */
  logoUrl: string | null;
  permission: "view" | "edit" | "manage";
  updatedAt: number;
  /** 用在哪：记着这套规范的落地页（只列调用人看得到的） */
  usedBy: { id: string; name: string; kind: "landing_page" }[];
  /** 另有几份调用人看不到的页面也记着它 */
  usedByHidden: number;
}

/** 列表 / 选择器里的一项（资产主表的摘要就够：品牌名、状态、前几个颜色） */
export interface DesignSpecOption {
  id: string;
  name: string;
  brandName: string;
  status: DesignSpecStatus;
  colors: string[];
  version: number;
  updatedAt: number;
}

export const HEX_RE = /^#?([0-9a-f]{6})$/i;
const SHORT_HEX_RE = /^#?([0-9a-f]{3})$/i;

/** #rgb / #rrggbb（可不带 #）→ #RRGGBB；不合法 null */
export function normalizeHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  const m = HEX_RE.exec(s);
  if (m) return `#${m[1]!.toUpperCase()}`;
  const k = SHORT_HEX_RE.exec(s);
  if (k) return `#${k[1]!.split("").map((c) => c + c).join("").toUpperCase()}`;
  return null;
}

/** 字段长度上限（服务端也按它截） */
export const SPEC_LIMITS = { name: 120, brandName: 80, short: 120, rule: 400, text: 2000, colors: 12, fonts: 8, donts: 8 } as const;

const str = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.trim().slice(0, max);
  return s || undefined;
};
const clampPct = (n: unknown): number => {
  const x = Math.round(Number(n));
  return Number.isFinite(x) ? Math.min(100, Math.max(0, x)) : 0;
};

/** 一份空白规范（手动填写的起点） */
export const emptySpec = (): DesignSpecFields => ({ brandName: "", logoRules: { donts: [] }, colors: [], fonts: [] });

/**
 * 保存前归一：trim、丢非法 hex（短写展开、统一大写）、丢空字体行、占比夹紧到 0–100 的整数、禁用条目去空去重、超长截断。
 * 不改颜色顺序、不自动补齐占比（合计不对由校验拦下，让人自己决定怎么分）。
 */
export function normalizeSpec(raw: unknown): DesignSpecFields {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rules = (r.logoRules && typeof r.logoRules === "object" ? r.logoRules : {}) as Record<string, unknown>;
  const seenDont = new Set<string>();
  const donts = (Array.isArray(rules.donts) ? rules.donts : [])
    .map((d) => str(d, SPEC_LIMITS.rule))
    .filter((d): d is string => !!d && !seenDont.has(d) && !!seenDont.add(d))
    .slice(0, SPEC_LIMITS.donts);
  const colors = (Array.isArray(r.colors) ? r.colors : [])
    .map((c) => {
      const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
      const hex = normalizeHex(o.hex);
      return hex ? { name: str(o.name, SPEC_LIMITS.short) ?? "", hex, usage: str(o.usage, SPEC_LIMITS.rule) ?? "", percentage: clampPct(o.percentage) } : null;
    })
    .filter((c): c is DesignSpecColor => !!c)
    .slice(0, SPEC_LIMITS.colors);
  const fonts = (Array.isArray(r.fonts) ? r.fonts : [])
    .map((f) => {
      const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
      const role = str(o.role, SPEC_LIMITS.short) ?? "";
      const family = str(o.family, SPEC_LIMITS.short) ?? "";
      const note = str(o.note, SPEC_LIMITS.rule);
      return role || family ? { role, family, ...(note ? { note } : {}) } : null;
    })
    .filter((f): f is DesignSpecFont => !!f)
    .slice(0, SPEC_LIMITS.fonts);
  const out: DesignSpecFields = {
    brandName: str(r.brandName, SPEC_LIMITS.brandName) ?? "",
    logoRules: { ...(str(rules.clearSpace, SPEC_LIMITS.rule) ? { clearSpace: str(rules.clearSpace, SPEC_LIMITS.rule) } : {}), ...(str(rules.minSize, SPEC_LIMITS.rule) ? { minSize: str(rules.minSize, SPEC_LIMITS.rule) } : {}), donts },
    colors,
    fonts,
  };
  const opt = (k: "logoText" | "logoTagline" | "imageryStyle" | "tone" | "sourceUrl" | "parseNote", max: number) => {
    const v = str(r[k], max);
    if (v) out[k] = v;
  };
  opt("logoText", SPEC_LIMITS.short);
  opt("logoTagline", SPEC_LIMITS.short);
  opt("imageryStyle", SPEC_LIMITS.text);
  opt("tone", SPEC_LIMITS.text);
  opt("sourceUrl", 600);
  opt("parseNote", SPEC_LIMITS.rule);
  const logo = str(r.logoImageAssetId, 80);
  if (logo) out.logoImageAssetId = logo;
  if (typeof r.parsedAt === "number" && Number.isFinite(r.parsedAt)) out.parsedAt = r.parsedAt;
  const src = r.source as Record<string, unknown> | undefined;
  if (src?.kind === "url" && typeof src.url === "string" && /^https?:\/\//i.test(src.url)) out.source = { kind: "url", url: src.url.slice(0, 600) };
  else if (src?.kind === "file")
    out.source = {
      kind: "file",
      name: str(src.name, 200) ?? "",
      ...(typeof src.textSha === "string" && /^[a-f0-9]{64}$/.test(src.textSha) ? { textSha: src.textSha } : {}),
      imageAssetIds: (Array.isArray(src.imageAssetIds) ? src.imageAssetIds : []).filter((x): x is string => typeof x === "string").slice(0, 6),
    };
  return out;
}

/** 占比合计 */
export const colorTotal = (colors: Pick<DesignSpecColor, "percentage">[]): number => colors.reduce((s, c) => s + (Number(c.percentage) || 0), 0);

/** 有颜色时占比必须是 0–100 的整数、合计正好 100（没有颜色不算错：可以只写语气与字体） */
export function allocationValid(colors: Pick<DesignSpecColor, "percentage">[]): boolean {
  if (!colors.length) return true;
  return colors.every((c) => Number.isInteger(c.percentage) && c.percentage >= 0 && c.percentage <= 100) && colorTotal(colors) === 100;
}

/** 平均分配（最大余数：前面的多 1），合计正好 100 */
export function evenPercentages(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(100 / count);
  const rem = 100 - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
}

/**
 * 把占比补齐到 100：差额加到（或从）占比最大的那个颜色上扣；扣不够时按顺序从别的颜色扣。没有颜色原样返回。
 * 编辑态「补齐到 100」用。
 */
export function balanceTo100<T extends Pick<DesignSpecColor, "percentage">>(colors: T[]): T[] {
  if (!colors.length) return colors;
  const out = colors.map((c) => ({ ...c, percentage: clampPct(c.percentage) }));
  let diff = 100 - colorTotal(out);
  const order = out.map((c, i) => [c.percentage, i] as const).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
  for (const i of order) {
    if (!diff) break;
    const next = Math.min(100, Math.max(0, out[i]!.percentage + diff));
    diff -= next - out[i]!.percentage;
    out[i]!.percentage = next;
  }
  return out;
}

export type SpecError = "name_required" | "brand_required" | "allocation";

/** 保存前的校验（名称是资产名，调用方传进来）：品牌名必填、名称必填、有颜色时占比合计 100 */
export function specErrors(spec: Pick<DesignSpecFields, "brandName" | "colors">, name: string): SpecError[] {
  const out: SpecError[] = [];
  if (!name.trim()) out.push("name_required");
  if (!spec.brandName.trim()) out.push("brand_required");
  if (!allocationValid(spec.colors)) out.push("allocation");
  return out;
}

/** 有没有能用的内容（品牌名或任一颜色 / 字体 / 语气）：没有内容的草稿在选择器里不出现 */
export const hasContent = (s: Pick<DesignSpecFields, "brandName" | "colors" | "fonts" | "tone">): boolean => !!(s.brandName || s.colors.length || s.fonts.length || s.tone);

/** 去重后的字体名（按出现顺序，忽略大小写与首尾空白） */
export function specFamilies(s: Pick<DesignSpecFields, "fonts">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of s.fonts) {
    const name = f.family.trim();
    const key = name.toLowerCase().replace(/\s+/g, " ");
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/**
 * 给 AI 看的规范摘要（搭建落地页、写文案时带上）：品牌、颜色（hex 占比 名称·用途）、字体、Logo 规则的禁用、图片风格、语气与禁用。
 * 纯文本、有长度上限；字段名用英文键（给模型看，不随界面语言变）。
 */
export function specDigest(s: DesignSpecFields & { name?: string }): Record<string, unknown> {
  const cut = (v: string | undefined, n: number) => (v && v.length > n ? v.slice(0, n) + "…" : v);
  return {
    brandName: s.brandName,
    ...(s.name && s.name !== s.brandName ? { name: s.name } : {}),
    colors: s.colors.map((c) => `${c.hex} ${c.percentage}%${c.name || c.usage ? ` ${[c.name, c.usage].filter(Boolean).join(" · ")}` : ""}`),
    fonts: s.fonts.map((f) => `${f.role ? f.role + ": " : ""}${f.family}${f.note ? `（${f.note}）` : ""}`),
    ...(s.tone ? { tone: cut(s.tone, 800) } : {}),
    ...(s.logoRules.donts.length ? { logoDonts: s.logoRules.donts } : {}),
    ...(s.imageryStyle ? { imageryStyle: cut(s.imageryStyle, 400) } : {}),
  };
}
