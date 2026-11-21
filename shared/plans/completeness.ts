/**
 * 企划的完整性校验（照 mastra api/lpx/routes/requirements/completeness.ts；设计 §5.2「校验在适配器里」）：
 * AI 写进候选之后，适配器按这里算缺项、写进工具结果，Agent 照着补写（最多两轮），仍缺的如实标出（候选与定稿上都带 gaps）。
 * 缺项写成给模型看的英文指令（每条点名要整份重发的对象：画像按名字、卡片按 facet），界面按 code 显示自己的文案。
 * 规则只做语言无关的确定性检查：栏位齐全、人数与条数、占位语（三语固定说法）、素材有实测数据信号却没有数据卡。
 */
import { COPY_BATCH, COPY_USES, FACET_SLOTS, MAX_PERSONAS, MIN_AXES, MIN_BENEFITS, MIN_DIRECT, MIN_INDIRECT, MIN_OUTLINE_SECTIONS, PERSONA_SLOTS, type Messaging, type Outline, type PlanCopy, type PlanPoint, type Wireframe } from "./schema.ts";

// i18n-ignore：结构 · 占位语（「留给别人补」的固定说法，中日英三语，mastra PLACEHOLDER 原样）——命中即视为空；没命中只是少报一条缺项，内容照常保存
const PLACEHOLDER = /需[^。；，、]{0,8}(?:补充|确认)|待(?:补充|确认)|未涵盖|要確認|要補足|未確認|確認が必要|\bTBD\b|not provided|to be confirmed/i;

/** 有内容、且不是「待补充」这类占位语 */
export const filled = (v: unknown): boolean => typeof v === "string" && v.trim().length > 0 && !PLACEHOLDER.test(v);
export const isPlaceholder = (v: unknown): boolean => typeof v === "string" && PLACEHOLDER.test(v);

// i18n-ignore：结构 · 实测数据的信号（百分比、样本量、营销指标、比率；价格与规格不算，mastra DATA_SIGNS 原样）——没命中就不要求数据卡，AI 照常按素材写
const DATA_SIGNS = /\d+(?:\.\d+)?\s*[%％]|\b[nN]\s*[=＝]\s*\d+|\b(?:CTR|CVR|CPA|CPC|ROAS|LTV|PV|UV|DAU|MAU)\b|跳出率|转化率|点击率|复购率|直帰率|離脱率|転換率|コンバージョン率|リピート率/;

/** 用户给的素材（引用内容 + 补充说明）里有没有实测数据（有就必须写数据卡） */
export function materialHasData(material: unknown): boolean {
  return DATA_SIGNS.test(typeof material === "string" ? material : JSON.stringify(material ?? ""));
}

export type PlanGap = { code: string; target?: string; slots?: string[]; n?: number; text: string };

function missingSlots(rows: PlanPoint[], slots: readonly string[]): string[] {
  return slots.filter((slot) => !rows.some((r) => r.key === slot && filled(r.details)));
}

/** 诉求设计的缺项；空数组 = 完整 */
export function messagingGaps(m: Messaging, o: { materialHasData?: boolean } = {}): PlanGap[] {
  const gaps: PlanGap[] = [];
  const card = (facet: string) => m.overview.find((f) => f.facet === facet);
  if (o.materialHasData && !m.overview.some((f) => f.facet === "data" && f.points.length))
    gaps.push({ code: "data_card_missing", text: 'The material contains data (figures, rates, survey or analytics results) but the "data" card is missing — write it from that data.' });
  if (!m.personas.length) gaps.push({ code: "no_persona", text: "No persona at all — write at least one persona." });
  if (m.personas.length > MAX_PERSONAS) gaps.push({ code: "too_many_personas", n: MAX_PERSONAS, text: `At most ${MAX_PERSONAS} personas.` });
  if (!m.zeitgeist.some((p) => filled(p.details))) gaps.push({ code: "zeitgeist_missing", text: 'The "zeitgeist" object is missing — research what is in the air now for this audience and write it.' });
  // 真实模型复测（Task 9）：首轮写完画像、卡片、诉求轴就停了，03 价值主张是空的——第一批文案也是诉求设计的一部分
  if (m.personas.length && !m.copies.some((c) => c.status !== "avoided"))
    gaps.push(
      m.copies.length
        ? { code: "copies_all_avoided", n: 20, text: 'Every copy in part 03 is marked "avoid" — none is usable. Write a new batch of 20 catch copies in other directions as a "copies" object (action "append"); keep away from the avoided ones.' }
        : { code: "copies_missing", n: 20, text: 'Part 03 (value proposition) is empty — write the first batch of 20 catch copies as a "copies" object (action "append") in this same proposal.' },
    );
  for (const p of m.personas) {
    const missing = missingSlots(p.analysis, PERSONA_SLOTS);
    if (missing.length) gaps.push({ code: "persona_slots", target: p.name, slots: missing, text: `Persona "${p.name}": missing ${missing.join(", ")}.` });
  }
  for (const [facet, slots] of Object.entries(FACET_SLOTS)) {
    const f = card(facet);
    if (!f) {
      gaps.push({ code: "card_missing", target: facet, text: `The "${facet}" card is missing.` });
      continue;
    }
    const missing = missingSlots(f.points, slots);
    if (!filled(f.summary)) missing.unshift("summary");
    if (missing.length) gaps.push({ code: "card_slots", target: facet, slots: missing, text: `The "${facet}" card: missing ${missing.join(", ")}.` });
  }
  const competitor = card("competitor");
  if (!competitor) gaps.push({ code: "card_missing", target: "competitor", text: 'The "competitor" card is missing.' });
  else {
    const count = (kind: PlanPoint["kind"]) => competitor.points.filter((p) => p.kind === kind && filled(p.bullet) && filled(p.details)).length;
    if (count("direct") < MIN_DIRECT) gaps.push({ code: "competitor_direct", n: MIN_DIRECT, text: `The "competitor" card needs at least ${MIN_DIRECT} direct competitors.` });
    if (count("indirect") < MIN_INDIRECT) gaps.push({ code: "competitor_indirect", n: MIN_INDIRECT, text: `The "competitor" card needs at least ${MIN_INDIRECT} indirect competitors.` });
    if (!competitor.points.some((p) => p.kind === "baseline" && (filled(p.details) || filled(p.bullet))))
      gaps.push({ code: "competitor_baseline", text: 'The "competitor" card is missing its category-standard (baseline) point.' });
  }
  if (m.axes.filter((r) => filled(r.bullet)).length < MIN_AXES) gaps.push({ code: "axes", n: MIN_AXES, text: `The appeal axes need at least ${MIN_AXES} entries.` });
  const benefit = card("benefit");
  const complete = (benefit?.points ?? []).filter((p) => filled(p.bullet) && filled(p.axis) && filled(p.proof) && filled(p.edge));
  if (complete.length < MIN_BENEFITS)
    gaps.push({ code: "benefits", n: MIN_BENEFITS, text: `The "benefit" card needs at least ${MIN_BENEFITS} reasons, each with bullet, axis, proof and edge filled in.` });
  return gaps;
}

/**
 * 一批文案的检查（catchcopy 路由的约定）：每种用途至少 2 条、至少 4 条带 reference、标题非空不重复、不是占位语。
 * 只针对这一批（batch），不看历史文案。
 */
export function copyBatchGaps(batch: Pick<PlanCopy, "text" | "use" | "reference">[]): PlanGap[] {
  const gaps: PlanGap[] = [];
  if (batch.length < COPY_BATCH) gaps.push({ code: "copies_count", n: COPY_BATCH, text: `A batch has ${COPY_BATCH} copies; this one has ${batch.length}.` });
  const missingUses = COPY_USES.filter((u) => batch.filter((c) => c.use === u).length < 2);
  if (missingUses.length) gaps.push({ code: "copies_uses", slots: missingUses, text: `Every use needs at least two copies; short: ${missingUses.join(", ")}.` });
  if (batch.filter((c) => filled(c.reference)).length < 4) gaps.push({ code: "copies_reference", n: 4, text: 'At least four copies carry a non-empty "reference".' });
  if (batch.some((c) => !filled(c.text))) gaps.push({ code: "copies_placeholder", text: "Some copies are empty or placeholders." });
  return gaps;
}

const nonEmpty = (v: unknown) => typeof v === "string" && v.trim().length > 0;

/**
 * 构成的缺项：至少 3 块、有诉求假设、每块有标题与正文（完稿）和 4 条要点。
 * 这里不按占位语判：权威区块里调研到的监修 / 认证候选按 lp-structure-plan 要写明「要確認」交给客户确认（那是有意的标注，不是没写完）。
 */
export function outlineGaps(o: Outline): PlanGap[] {
  const gaps: PlanGap[] = [];
  if (o.sections.length < MIN_OUTLINE_SECTIONS) gaps.push({ code: "sections_count", n: MIN_OUTLINE_SECTIONS, text: `The outline needs at least ${MIN_OUTLINE_SECTIONS} sections.` });
  if (o.sections.length && !nonEmpty(o.storyline)) gaps.push({ code: "storyline", text: 'The storyline is missing — emit the "storyline" object.' });
  for (const s of o.sections) {
    const missing: string[] = [];
    if (!nonEmpty(s.copy.headline)) missing.push("copy.headline");
    if (!nonEmpty(s.copy.description)) missing.push("copy.description");
    if (s.bullets.length < 4) missing.push("bullets (4)");
    if (missing.length) gaps.push({ code: "section_slots", target: s.name, slots: missing, text: `Section "${s.name}": missing ${missing.join(", ")} (finished copy).` });
  }
  return gaps;
}

/** 线框的缺项：构成的每一块都要有、名字逐字一致、不多不少 */
export function wireframeGaps(w: Wireframe, outline: Outline): PlanGap[] {
  const gaps: PlanGap[] = [];
  const names = outline.sections.map((s) => s.name);
  const have = new Set(w.sections.map((s) => s.name));
  const missing = names.filter((n) => !have.has(n));
  if (missing.length) gaps.push({ code: "wf_missing", slots: missing, text: `Wireframe sections missing for: ${missing.map((n) => `"${n}"`).join(", ")}.` });
  // 构成里确认过的标题与按钮文案要逐字出现在对应的线框块里（不拦，写进缺项让 AI 补）
  const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, "");
  for (const s of outline.sections) {
    const wf = w.sections.find((x) => x.name === s.name);
    if (!wf) continue;
    const text = plain(wf.html);
    const lost = (["headline", "cta"] as const).filter((k) => s.copy[k] && !text.includes(s.copy[k]!.replace(/\s+/g, "")));
    if (lost.length) gaps.push({ code: "wf_copy_missing", target: s.name, slots: lost, text: `Wireframe section "${s.name}": the confirmed ${lost.join(" and ")} from the outline (${lost.map((k) => JSON.stringify(s.copy[k])).join(", ")}) must appear verbatim — re-emit it with replace-wf-section.` });
  }
  const extra = w.sections.map((s) => s.name).filter((n) => !names.includes(n));
  if (extra.length) gaps.push({ code: "wf_extra", slots: extra, text: `Wireframe sections not in the outline (names must match the outline verbatim): ${extra.map((n) => `"${n}"`).join(", ")}.` });
  return gaps;
}
