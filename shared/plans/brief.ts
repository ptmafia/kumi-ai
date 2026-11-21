/**
 * 诉求设计的「简报」渲染（照 mastra agents/lpx/lib/requirements-brief.ts）：构成、线框、一次性能力、过时判定、交接后的回流都读同一份文字，
 * 标题与顺序和界面一致：01 前提信息（画像 → 商品 → 竞品 → 渠道 → 数据洞察 → 转化目标）、时代气氛、02 策略分析（诉求轴 → 选择理由）、03 价值主张。
 *   - 构成读带「已采用文案」的版本（reader outline）；
 *   - 线框读不带已采用文案的版本（reader wireframe：构成里的文案可能被人改过，给两份会拿第 1 幕的原文盖掉人改的），被避免的方向两边都读。
 * 出处在定稿里是完整 URL（界面能点），给下游的文字只写域名（sourceUrlsToDomains）。这些是给模型看的英文结构标签，不进字典。
 */
import { resolveCoreCopyId, type FacetCard, type Messaging, type PlanPoint } from "./schema.ts";

/** 栏位的英文名（与界面同一顺序） */
const SLOT_NAMES: Record<string, string> = {
  situation: "Job to be done (when… I want to… so I can…)",
  problems: "Push — what is wrong with how they do it now",
  criteria: "Pull — what draws them to a new way",
  worries: "Anxiety — what worries them about switching",
  habit: "Habit — how they cope today and why they might stay",
  features: "Features",
  credibility: "Track record and credibility",
  purchase: "Purchase decision factors",
  functional: "Functional value",
  emotional: "Emotional value",
  source: "Source",
  keywords: "Keywords and ad copy",
  device: "Device",
  promise: "What the ad promised",
  arrival: "Mood and awareness on arrival",
  conversion: "Conversion",
  success: "Success criteria",
  prior: "The step right before it",
  barrier: "What stands in the way",
};
const COMPETITOR_KIND: Record<string, string> = { direct: "Direct competitor", indirect: "Indirect competitor", baseline: "Category standard (table stakes, not an advantage)" };

const rowName = (r: PlanPoint) => (r.key && SLOT_NAMES[r.key]) || r.bullet;
const rows = (list: PlanPoint[]) => list.map((r) => `- ${rowName(r)}: ${[r.point, r.details].filter((v) => typeof v === "string" && v).join(" — ")}`).join("\n");
function card(title: string, f: FacetCard | undefined, body?: string): string {
  if (!f) return "";
  return `#### ${title} — ${f.title}\n${f.summary}\n${body ?? rows(f.points)}`;
}
const competitorRows = (ps: PlanPoint[]) => ps.map((p) => (p.kind === "baseline" ? `- ${COMPETITOR_KIND.baseline}: ${p.details || p.bullet}` : `- ${COMPETITOR_KIND[p.kind ?? "direct"]}: ${p.bullet} — ${p.details}`)).join("\n");
const benefitRows = (ps: PlanPoint[]) => ps.map((p) => `- ${p.bullet}\n  - Answers appeal axis: ${p.axis ?? ""}\n  - Proof: ${p.proof ?? p.details}\n  - Why it wins: ${p.edge ?? ""}`).join("\n");

const facetOf = (m: Messaging, name: string) => m.overview.find((f) => f.facet === name);

/** 01 前提信息：画像、商品、竞品、渠道、数据洞察、转化目标 */
function basicsParts(m: Messaging): string[] {
  return [
    m.personas.length ? `#### Personas\n${m.personas.map((p) => `- **${p.name}**\n${rows(p.analysis).replace(/^/gm, "  ")}`).join("\n")}` : "",
    card("Product", facetOf(m, "product")),
    card("Competitors", facetOf(m, "competitor"), competitorRows(facetOf(m, "competitor")?.points ?? [])),
    card("Traffic source", facetOf(m, "channel")),
    card("Data insights", facetOf(m, "data")),
    card("Conversion goal", facetOf(m, "goal")),
  ].filter(Boolean);
}

/** 出处写完整 URL 存着（界面能点），给下游模型只写域名 */
export function sourceUrlsToDomains(text: string): string {
  return text.replace(/https?:\/\/(?:www\.)?([^\s/?#、，,）)]+)[^\s、，,）)]*/g, "$1");
}

/** 只有 01 前提信息（交接后给落地页 AI 与数据分析当背景，§5.4-6）；没有时空串 */
export function renderBasics(m: Messaging): string {
  return sourceUrlsToDomains(basicsParts(m).join("\n\n"));
}

/**
 * 交接后给落地页 AI 当背景的 01 前提信息，截到 max 个字符以内（落地页搭建会话的系统提示里，不让一份塞满的企划撑爆）：
 * 按画像 → 转化目标 → 流量渠道 → 商品 → 竞品 → 数据洞察的优先级放，放不下的部分截断并标出。
 */
export function renderBasicsCapped(m: Messaging, max = 5000): string {
  const byName = basicsParts(m);
  const pick = (head: string) => byName.find((p) => p.startsWith(`#### ${head}`)) ?? "";
  const ordered = ["Personas", "Conversion goal", "Traffic source", "Product", "Competitors", "Data insights"].map(pick).filter(Boolean).map(sourceUrlsToDomains);
  const out: string[] = [];
  let used = 0;
  for (const part of ordered) {
    const room = max - used - (out.length ? 2 : 0);
    if (room <= 80) break;
    const piece = part.length <= room ? part : `${part.slice(0, room - 2)}…`;
    out.push(piece);
    used += piece.length + (out.length > 1 ? 2 : 0);
  }
  return out.join("\n\n");
}

export type BriefReader = "outline" | "wireframe";

/** 整份简报；reader 决定带不带已采用文案（见文件头） */
export function renderBrief(m: Messaging, reader: BriefReader = "outline"): string {
  const chosen = reader === "outline";
  const axisRows = m.axes.map((a, i) => `${i + 1}. ${a.bullet} — ${a.details}`);
  const benefit = facetOf(m, "benefit");
  const parts = [
    "### 01 Brief",
    ...basicsParts(m),
    m.zeitgeist.length ? `#### What is in the air now (this audience, this market)\n${rows(m.zeitgeist)}` : "",
    "### 02 Strategy",
    axisRows.length ? `#### Appeal axes\n${axisRows.join("\n")}` : "",
    card("Reasons to choose this product", benefit, benefitRows(benefit?.points ?? [])),
  ];
  const coreId = resolveCoreCopyId(m);
  const core = chosen ? m.copies.find((c) => c.id === coreId) : undefined;
  const others = chosen ? m.copies.filter((c) => c.status === "adopted" && c.id !== coreId) : [];
  const avoided = m.copies.filter((c) => c.status === "avoided" && c.id !== coreId);
  if (core || others.length || avoided.length) {
    parts.push("### 03 Value proposition");
    if (core) parts.push(`#### Core value proposition (first view, chosen by the user)\n- Headline: ${core.text}${core.subhead ? `\n- Sub-copy: ${core.subhead}` : ""}`);
    if (others.length) parts.push(`#### Other catch copies the user chose (use as section headlines; the [use] says where each fits)\n${others.map((c) => `- ${c.use ? `[${c.use}] ` : ""}${c.text}${c.subhead ? ` — ${c.subhead}` : ""}`).join("\n")}`);
    if (avoided.length) parts.push(`#### Catch copies the user rejected (do not use them, and do not write in their direction)\n${avoided.map((c) => `- ${c.text}${c.subhead ? ` — ${c.subhead}` : ""}`).join("\n")}`);
  }
  return sourceUrlsToDomains(parts.filter(Boolean).join("\n\n"));
}
