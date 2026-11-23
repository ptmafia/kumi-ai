/**
 * 构成（第 2 幕）界面的纯函数与叫法（设计 §5.3「构成」；照 Ptengine wiz/daiwari/{roles,outlinePreferences,daiwariDiff}.ts）：
 *   - 区块的 14 种角色（名字 + 一句说明）；
 *   - 页面偏好：四条五档滑轨 + 标题形式 + 按钮形式；「自定义」没写内容不能保存（prefsMissingCustom）；摘要一行；
 *   - 看板重排（moveSection：拖拽、上下移、键盘都用它）；
 *   - 差异审阅：把服务端算好的条目（新增 / 修改 / 删除 / 顺序 / 诉求假设 / 受众分析）排成一条「对照带」，
 *     逐项接受 / 拒绝后合成的结果就是 mergeItems（与服务端采用同一个函数：接受部分时以现在的定稿为基线）；
 *   - 上线数据：页面上线后每段旁的曝光率与平均停留、出处一行、点数字去编辑器数据层的地址（sectionMetricView / sectionMetricsSource / sectionDataRoute）。
 * 都不碰网络与 DOM，tests/plans-ui-model.test.ts 覆盖。
 */
import { t } from "@/lib/i18n";
import { DEFAULT_PREFERENCES, PREF_APPROACHES, PREF_LEVELS, type HeadingSlot, type Outline, type PlanDraft, type OutlinePreferences, type OutlineSection, type SectionPurpose } from "../../../shared/plans/schema.ts";
import { mergeItems, type CandidateItem } from "../../../shared/plans/ops.ts";
import type { PlanSectionMetrics } from "../../../shared/plans/schema.ts";
import { LP_EDITOR_DATA_LAYER, type Route } from "@/app/routes";
import { fmtDay, fmtPct, fmtSec } from "@/features/landing-pages/editor/block-data/model";

// ── 角色 ──────────────────────────────────────────────────────────────

/** 14 种角色的叫法与一句说明（照 Ptengine daiwari.roles） */
export const PURPOSE_LABEL: Record<SectionPurpose, { label: () => string; desc: () => string }> = {
  "first-view": { label: () => t("plan-role::首屏"), desc: () => t("抓住注意的一句话与主视觉") },
  empathy: { label: () => t("plan-role::共鸣"), desc: () => t("说出读者的困扰，让人读下去") },
  education: { label: () => t("plan-role::科普"), desc: () => t("讲清背景和怎么选") },
  solution: { label: () => t("plan-role::解决方案"), desc: () => t("从痛点过渡到答案") },
  product: { label: () => t("plan-role::商品"), desc: () => t("特点、成分、卖点") },
  scenario: { label: () => t("plan-role::使用场景"), desc: () => t("读者想象得到的使用画面") },
  comparison: { label: () => t("plan-role::比较"), desc: () => t("和竞品或现状对比") },
  authority: { label: () => t("plan-role::权威背书"), desc: () => t("数据、获奖、媒体报道") },
  testimonial: { label: () => t("plan-role::用户之声"), desc: () => t("用户评价与案例") },
  offer: { label: () => t("plan-role::优惠"), desc: () => t("价格、赠品、限时优惠") },
  guarantee: { label: () => t("plan-role::保障"), desc: () => t("退款、安全与安心") },
  flow: { label: () => t("plan-role::流程"), desc: () => t("使用或购买的步骤") },
  faq: { label: () => t("plan-role::常见问题"), desc: () => t("打消最后的疑虑") },
  cta: { label: () => t("plan-role::行动号召"), desc: () => t("请读者行动") },
};

/** 要点的四个标签（技能约定的顺序）：显示时没有标签的按位置补 */
export const BULLET_HINT = [() => t("要传达的内容"), () => t("想放置的元素"), () => t("为什么需要"), () => t("读完的心情")] as const;

/** 完稿文案的六个栏位（顺序即页面上的顺序） */
export const COPY_FIELDS = ["eyebrow", "headline", "claim", "description", "cta", "ctaNote"] as const;
export type CopyField = (typeof COPY_FIELDS)[number];
export const COPY_FIELD_LABEL: Record<CopyField, () => string> = {
  eyebrow: () => t("眉标"),
  headline: () => t("标题"),
  claim: () => t("主张句"),
  description: () => t("正文"),
  cta: () => t("按钮"),
  ctaNote: () => t("按钮下方说明"),
};

// ── 页面偏好 ─────────────────────────────────────────────────────────

export const SLIDERS = [
  { key: "pageLength", values: PREF_LEVELS },
  { key: "copyDensity", values: PREF_LEVELS },
  { key: "copyLength", values: PREF_LEVELS },
  { key: "approach", values: PREF_APPROACHES },
] as const;
export type SliderKey = (typeof SLIDERS)[number]["key"];

/** 标题形式三选一（照 Ptengine HEADING_MODES）：主题名词 / 一句主张 / 自定义（文字在 headingsCustom） */
export const HEADING_MODES = { theme: ["theme"], claim: ["claim"], custom: ["theme"] } as const satisfies Record<string, readonly HeadingSlot[]>;
export type HeadingMode = keyof typeof HEADING_MODES;
/** 按钮形式三选一（界面上不再列「只有短按钮」，存着的归到「短按钮 + 下方说明」） */
export const CTA_CHOICES = ["shortWithNote", "sentence", "custom"] as const;
export type CtaChoice = (typeof CTA_CHOICES)[number];

export function headingModeOf(p: Pick<OutlinePreferences, "headings" | "headingsCustom">): HeadingMode {
  if (p.headingsCustom?.trim()) return "custom";
  return p.headings.includes("theme") ? "theme" : "claim";
}

/** 读偏好一律经过这里：缺的用默认补齐，旧的组合归到现在的三种（界面显示的与存下去的一致） */
export function withPrefDefaults(p: Partial<OutlinePreferences> | null | undefined): OutlinePreferences {
  const merged: OutlinePreferences = { ...DEFAULT_PREFERENCES, ...(p ?? {}) } as OutlinePreferences;
  const mode = headingModeOf(merged);
  const cta: CtaChoice = (CTA_CHOICES as readonly string[]).includes(merged.cta) ? (merged.cta as CtaChoice) : "shortWithNote";
  const out: OutlinePreferences = { pageLength: merged.pageLength, copyDensity: merged.copyDensity, copyLength: merged.copyLength, approach: merged.approach, headings: [...HEADING_MODES[mode]], cta };
  if (mode === "custom" && merged.headingsCustom?.trim()) out.headingsCustom = merged.headingsCustom.trim();
  if (cta === "custom" && merged.ctaCustom?.trim()) out.ctaCustom = merged.ctaCustom.trim();
  return out;
}

/** 选了「自定义」却没写内容：不能保存（返回缺的是哪一项，界面写在按钮旁边） */
export function prefsMissingCustom(p: OutlinePreferences, headingMode: HeadingMode): "headings" | "cta" | null {
  if (headingMode === "custom" && !p.headingsCustom?.trim()) return "headings";
  if (p.cta === "custom" && !p.ctaCustom?.trim()) return "cta";
  return null;
}

/** 弹层里的草稿 → 存下去的偏好（自定义文字只在选了自定义时留下） */
export function finalizePrefs(p: OutlinePreferences, headingMode: HeadingMode): OutlinePreferences {
  return withPrefDefaults({ ...p, headings: [...HEADING_MODES[headingMode]], headingsCustom: headingMode === "custom" ? p.headingsCustom?.trim() : undefined, ctaCustom: p.cta === "custom" ? p.ctaCustom?.trim() : undefined });
}

export const SLIDER_LABEL: Record<SliderKey, { label: () => string; min: () => string; max: () => string }> = {
  pageLength: { label: () => t("页面长度"), min: () => t("plan-pref::短"), max: () => t("plan-pref::长") },
  copyDensity: { label: () => t("文案量"), min: () => t("plan-pref::少"), max: () => t("plan-pref::多") },
  copyLength: { label: () => t("文案长度"), min: () => t("plan-pref::短"), max: () => t("plan-pref::长") },
  approach: { label: () => t("内容取向"), min: () => t("plan-pref::培育"), max: () => t("plan-pref::销售") },
};
/** 每一档的说明（滑轨右上角）与摘要里的短说法 */
export const LEVEL_HINT: Record<SliderKey, Record<string, { hint: () => string; short: () => string }>> = {
  pageLength: {
    xshort: { hint: () => t("3–4 块"), short: () => t("短页") },
    short: { hint: () => t("4–5 块"), short: () => t("偏短的页") },
    standard: { hint: () => t("6–8 块"), short: () => t("标准长度的页") },
    long: { hint: () => t("9–10 块"), short: () => t("偏长的页") },
    xlong: { hint: () => t("11–13 块"), short: () => t("长页") },
  },
  copyDensity: {
    xshort: { hint: () => t("每块一句话"), short: () => t("文案很少") },
    short: { hint: () => t("每块一个要点"), short: () => t("文案偏少") },
    standard: { hint: () => t("每块 2–4 句"), short: () => t("文案适中") },
    long: { hint: () => t("带上理由"), short: () => t("文案偏多") },
    xlong: { hint: () => t("每块讲透"), short: () => t("文案很多") },
  },
  copyLength: {
    xshort: { hint: () => t("一眼读完"), short: () => t("句子很短") },
    short: { hint: () => t("一句只说一件事"), short: () => t("句子偏短") },
    standard: { hint: () => t("平实完整"), short: () => t("句子适中") },
    long: { hint: () => t("带上原因或条件"), short: () => t("句子偏长") },
    xlong: { hint: () => t("边讲边解释"), short: () => t("句子很长") },
  },
  approach: {
    education: { hint: () => t("以培育兴趣与信任为主"), short: () => t("培育为主") },
    leanEducation: { hint: () => t("先培育，带一点销售"), short: () => t("偏培育") },
    balanced: { hint: () => t("培育与销售各半"), short: () => t("培育与销售均衡") },
    leanSales: { hint: () => t("先销售，讲清必要的"), short: () => t("偏销售") },
    sales: { hint: () => t("以销售为主"), short: () => t("销售为主") },
  },
};
export const HEADING_MODE_LABEL: Record<HeadingMode, { label: () => string; example: () => string }> = {
  theme: { label: () => t("区块主题"), example: () => t("名词短语，例如「安心的售后」") },
  claim: { label: () => t("一句主张"), example: () => t("一句话，例如「第一天就能上手」") },
  custom: { label: () => t("plan-pref::自定义"), example: () => t("自己写标题的形式") },
};
export const CTA_LABEL: Record<CtaChoice, { label: () => string; example: () => string }> = {
  shortWithNote: { label: () => t("短按钮 + 下方说明"), example: () => t("例如「立即开始」，下面写「1 分钟 · 免费」") },
  sentence: { label: () => t("句子按钮"), example: () => t("例如「免费领取完整指南」") },
  custom: { label: () => t("plan-pref::自定义"), example: () => t("自己写按钮的形式") },
};

/** 偏好的一行摘要（设置卡片上直接写出当前选择） */
export function summarizePreferences(p: OutlinePreferences): string {
  const mode = headingModeOf(p);
  return [
    ...SLIDERS.map(({ key }) => LEVEL_HINT[key][p[key]]?.short() ?? ""),
    mode === "custom" ? t("自定义标题") : HEADING_MODE_LABEL[mode].label(),
    p.cta === "custom" ? t("自定义按钮") : (CTA_LABEL[p.cta as CtaChoice]?.label() ?? ""),
  ]
    .filter(Boolean)
    .join(t("plan-sentence::、"));
}

// ── 看板 ─────────────────────────────────────────────────────────────

/** 把 from 位置的区块挪到 to（拖拽、上下移、键盘重排都用它）；越界或原地不动时原样返回 */
export function moveSection<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x!);
  return next;
}

/** 新区块的名字：页面内唯一（「新区块」「新区块 2」…） */
export function uniqueSectionName(sections: readonly { name: string }[], base: string): string {
  const taken = new Set(sections.map((s) => s.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

/**
 * 区块改名（看板上改标题）：不能空、不能和别的区块重名（重名在归一时会被并掉）；线框里同名的那块一起改名，逐块对应不断。
 * 返回要写的部分，或不能改的原因。
 */
export function renameSectionPatch(d: Pick<PlanDraft, "outline" | "wireframe">, index: number, raw: string): { outline: Outline; wireframe?: PlanDraft["wireframe"] } | { error: "empty" | "duplicate" | "missing" } {
  const name = raw.trim();
  const old = d.outline.sections[index];
  if (!old) return { error: "missing" };
  if (!name) return { error: "empty" };
  if (d.outline.sections.some((s, i) => i !== index && s.name === name)) return { error: "duplicate" };
  const outline = { ...d.outline, sections: d.outline.sections.map((s, i) => (i === index ? { ...s, name } : s)) };
  if (old.name === name || !d.wireframe.sections.some((w) => w.name === old.name)) return { outline };
  return { outline, wireframe: { ...d.wireframe, sections: d.wireframe.sections.map((w) => (w.name === old.name ? { ...w, name } : w)) } };
}

/** 删一块：线框里同名的那块一起删（线框不能多出构成里没有的块） */
export function removeSectionPatch(d: Pick<PlanDraft, "outline" | "wireframe">, name: string): { outline: Outline; wireframe?: PlanDraft["wireframe"] } {
  const outline = { ...d.outline, sections: d.outline.sections.filter((s) => s.name !== name) };
  return d.wireframe.sections.some((w) => w.name === name) ? { outline, wireframe: { ...d.wireframe, sections: d.wireframe.sections.filter((w) => w.name !== name) } } : { outline };
}

// ── 差异审阅 ─────────────────────────────────────────────────────────

export type ReviewRow =
  | { kind: "storyline"; id: string; before: string; after: string }
  | { kind: "audience"; id: string; before: Outline["audience"]; after: Outline["audience"] }
  | { kind: "order"; id: string; before: string[]; after: string[] }
  | { kind: "same"; section: OutlineSection }
  | { kind: "replace"; id: string; before: OutlineSection; after: OutlineSection }
  | { kind: "insert"; id: string; after: OutlineSection }
  | { kind: "delete"; id: string; before: OutlineSection };

/**
 * 对照带：先是诉求假设、受众分析、顺序（有变化时），再按提案里的顺序排区块（没变的、修改、新增），
 * 删掉的插在它原来前一块的后面——从上往下读就是「采用之后页面的样子 + 被拿掉的」。
 */
export function reviewRows(def: Outline, cand: Outline, items: readonly CandidateItem[]): ReviewRow[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const rows: ReviewRow[] = [];
  if (byId.has("storyline")) rows.push({ kind: "storyline", id: "storyline", before: def.storyline, after: cand.storyline });
  if (byId.has("audience")) rows.push({ kind: "audience", id: "audience", before: def.audience, after: cand.audience });
  if (byId.has("order")) rows.push({ kind: "order", id: "order", before: def.sections.map((s) => s.name), after: cand.sections.map((s) => s.name) });
  const tape: ReviewRow[] = [];
  for (const s of cand.sections) {
    const it = byId.get(`section:${s.name}`);
    const before = def.sections.find((x) => x.name === s.name);
    if (it?.op === "replace" && before) tape.push({ kind: "replace", id: it.id, before, after: s });
    else if (it?.op === "add") tape.push({ kind: "insert", id: it.id, after: s });
    else tape.push({ kind: "same", section: s });
  }
  def.sections.forEach((s, i) => {
    const it = byId.get(`section:${s.name}`);
    if (it?.op !== "remove") return;
    // 放在原来前一块（还在对照带里的）后面；前面没有就放最前
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = tape.findIndex((r) => (r.kind === "same" ? r.section.name : r.kind === "delete" ? r.before.name : r.kind === "replace" || r.kind === "insert" ? r.after.name : "") === def.sections[j]!.name);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    tape.splice(at, 0, { kind: "delete", id: it.id, before: s });
  });
  return [...rows, ...tape];
}

/** 逐项接受 / 拒绝之后的构成（= 服务端采用的结果；全接受就是提案本身，部分接受以现在的定稿为基线） */
export function reviewResult(def: Outline, cand: Outline, accepted: Iterable<string>): Outline {
  return mergeItems("outline", def, cand, [...accepted]) as Outline;
}

// ── 构成的上线数据（Task 17）────────────────────────────────────────────

/** 段落头部的出处一行：「上线数据 · 落地页「春季试用」第 3 版 · 近 14 天 · PC」；这一版上线不到 14 天时写「这一版上线以来（11-20 起）」 */
export function sectionMetricsSource(sm: PlanSectionMetrics, today?: string): string {
  const range = sm.range.kind === "custom" ? t("近 {n} 天", { n: daysBetween(sm.range.from, sm.range.to) }) : t("这一版上线以来（{day} 起）", { day: fmtDay(sm.range.from, today) });
  return t("上线数据 · 落地页「{page}」第 {v} 版 · {range} · {device}", { page: sm.pageName, v: sm.version, range, device: sm.device === "phone" ? t("手机") : "PC" });
}
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/**
 * 一段旁边的数字（与编辑器数据层同一种写法：fmtPct / fmtSec）：曝光率与平均停留；样本不足照样给数并注明；还没人看到 / 这台设备上没有只写状态。
 * 对不上任何区块（企划之后改了段落名、这段没做进页面）→ null，不显示。label 是读屏与悬停用的完整说法。
 */
export function sectionMetricView(sm: PlanSectionMetrics, name: string): { blockId: string; text: string; label: string; note: string | null } | null {
  const m = sm.sections.find((x) => x.section === name);
  if (!m) return null;
  const where = t("页面第 {n} 块", { n: m.position });
  if (m.status === "no_data" || m.status === "not_tracked" || m.impressionRate === null || m.avgStaySec === null) {
    const text = m.status === "not_tracked" ? t("这台设备上没有这块") : t("还没人看到这块");
    return { blockId: m.blockId, text, label: t("{where}：{text}。在编辑器里看", { where, text }), note: null };
  }
  const text = t("曝光 {rate} · 停留 {stay}", { rate: fmtPct(m.impressionRate), stay: fmtSec(m.avgStaySec) });
  const note = m.status === "low_sample" ? t("样本不足") : null;
  return { blockId: m.blockId, text, label: t("{where}：曝光率 {rate}，平均停留 {stay}{note}。在编辑器里看这一块", { where, rate: fmtPct(m.impressionRate), stay: fmtSec(m.avgStaySec), note: note ? t("（曝光不到 100 次，样本不足）") : "" }), note };
}

/** 点数字去的地方：编辑器的区块数据层，同一设备、同一段日期，定位到那一块（不给块就只打开数据层） */
export function sectionDataRoute(sm: PlanSectionMetrics, blockId?: string): Route {
  return {
    name: "landingPageEdit",
    id: sm.pageId,
    section: LP_EDITOR_DATA_LAYER,
    at: { ...(blockId ? { block: blockId } : {}), device: sm.device, ...(sm.range.kind === "custom" ? { from: sm.range.from, to: sm.range.to } : {}) },
  };
}

/** 页面上记着段落、但构成里已经没有这个名字的块数（企划之后改了段落名、删了段落）：出处行写「N 段已改名，对不上区块」 */
export function unmatchedSections(sm: PlanSectionMetrics, names: readonly string[]): number {
  const have = new Set(names);
  return new Set(sm.sections.filter((x) => !have.has(x.section)).map((x) => x.section)).size;
}
