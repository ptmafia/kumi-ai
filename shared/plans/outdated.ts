/**
 * 「上游变了，下游标已过时」的输入摘要（设计 §5.4-2；照 mastra api/lpx/lib/digest.ts 的 outlineInputDigest / wireframeInputDigest）。
 *   构成 = { 所引用本体对象 / 背景记录 / 资产的内容, 企划的输入（类型、说明、方法、语言）, 诉求设计渲染后的简报（reader outline：含核心文案、采用 / 避免、诉求轴） }
 *   线框 = { 同上的引用内容与输入, 构成（区块，不含诉求假设 storyline）, 简报 }
 * 两边的简报都用完整渲染（含核心文案与已采用文案，同 mastra wireframeInputDigest 用默认 reader）：换核心文案时线框也过时。
 * 用的是**渲染后的简报**：只往文案池里追加没采用的候选不改变简报，下游不过时；改核心文案、采用 / 避免、改卡片会。
 * 这里只拼出要哈希的规范文本（键顺序固定），哈希在服务端算（server/plans/refs.ts）；refsKey 是服务端按引用的现内容算好的摘要。
 */
import { renderBrief } from "./brief.ts";
import type { PlanDraft } from "./schema.ts";

/** 企划自己的输入里影响下游的部分（不含附件名之外的展示信息） */
function intakeKey(d: PlanDraft) {
  const i = d.intake;
  return { lpType: i.lpType ?? null, notes: i.notes, language: i.language, methodology: i.methodology ?? null, attachments: i.attachments.map((a) => a.assetId) };
}

export function outlineDigestInput(d: PlanDraft, refsKey: string): string {
  return JSON.stringify({ refs: refsKey, intake: intakeKey(d), brief: renderBrief(d.messaging, "outline") });
}

export function wireframeDigestInput(d: PlanDraft, refsKey: string): string {
  const outline = d.outline.sections.map((s) => ({ name: s.name, purpose: s.purpose, bullets: s.bullets, copy: s.copy }));
  return JSON.stringify({ refs: refsKey, intake: intakeKey(d), outline, preferences: d.outline.preferences ?? null, brief: renderBrief(d.messaging, "outline") });
}

/** 诉求设计这一幕的输入（引用与企划输入）：诉求设计的候选在审阅期间输入变了也要作废 */
export function messagingDigestInput(d: PlanDraft, refsKey: string): string {
  return JSON.stringify({ refs: refsKey, intake: intakeKey(d) });
}
