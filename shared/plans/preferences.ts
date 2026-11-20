/**
 * 页面偏好（构成幕的四条五档滑轨 + 标题形式 + 按钮形式）给 AI 看的说明（照 mastra agents/lpx/lib/outline-preferences.ts renderOutlinePreferences）。
 * 每个维度一张表：加一个选项 = 表里一行。给模型看的英文，不进字典。
 */
import type { HeadingSlot, OutlinePreferences, PrefApproach, PrefLevel } from "./schema.ts";

const PAGE_LENGTH: Record<PrefLevel, string> = {
  xshort: "3–4 sections. Only what the reader needs to act.",
  short: "4–5 sections. Keep only the sections the reader cannot decide without.",
  standard: "6–8 sections.",
  long: "9–10 sections. Give each doubt the reader may have its own section.",
  xlong: "11–13 sections. Answer every doubt and every alternative in its own section.",
};
const COPY_DENSITY: Record<PrefLevel, string> = {
  xshort: "Minimal: each section is its heading plus one sentence; a list has at most 2 items.",
  short: "Light: each section makes one point — the description is 1–2 sentences, a list has at most 3 items.",
  standard: "Standard: the description is 2–4 sentences, a list has 3–5 items.",
  long: "Dense: the description is 4–6 sentences with the supporting detail, a list or FAQ has 5–8 items.",
  xlong: "Very dense: the description is 6–8 sentences covering reasons, conditions and examples; a list or FAQ has 8–10 items.",
};
const COPY_LENGTH: Record<PrefLevel, string> = {
  xshort: "Very short: every heading a few words, every sentence a single short clause; the page reads at a glance.",
  short: "Short: compact headings and short sentences; say each thing once and stop.",
  standard: "Standard: headings that name the point plainly, sentences of ordinary length.",
  long: "Longer: headings may carry a qualifier, sentences may carry the reason or condition with them.",
  xlong: "Long: fuller headings and sentences that explain as they go; still one idea per sentence.",
};
const APPROACH: Record<PrefApproach, string> = {
  education:
    "Nurturing: the page grows the reader's interest and trust for a decision they will make later. Most sections give the reader something useful now — how to understand the problem, how to judge the options — and let the product earn trust through it, made calmly. Buttons offer a low-commitment next step (learn more, save, sign up for updates), never buy now.",
  leanEducation: "Leans nurturing: most sections build interest and trust; the case for the product is made plainly and without urgency. Buttons are low-pressure.",
  balanced: "Balanced: build as much interest and trust as the reader needs, then make the case for the product.",
  leanSales: "Leans to selling: most sections make the case for this product — benefits, proof, the offer — with only the explanation the decision needs. Buttons sit wherever the reader may be ready.",
  sales: "Sales-driven: every section moves the reader toward the decision — benefits, proof, the offer, the reason to act now, reassurance next to the price. Buttons are frequent and direct, still without pressure tactics.",
};
const HEADING_SLOT_RULES: Record<HeadingSlot, string> = {
  eyebrow:
    "\"eyebrow\": a short benefit line above the heading — what the reader gains from this section, in a few words. It states a benefit; it never just names the section's category. Every section except the first view carries one; the user chose it, so it overrides any limit on eyebrows.",
  theme: "\"headline\" is the section's theme as a noun phrase — it ends in a noun, never in a verb or a full stop (in Japanese: 体言止め, never です／ます). It names what the section is about; it does not argue.",
  claim: "\"claim\": one short sentence directly under the heading that states what this section wants the reader to take away.",
};
const CTA_RULES: Record<"short" | "sentence" | "shortWithNote", string> = {
  short: "Short buttons: \"cta\" is the action only.",
  sentence: "Sentence buttons: \"cta\" is a short sentence that says what the reader gets by pressing it.",
  shortWithNote: "Short buttons with a line under them: \"cta\" is the action only, and \"ctaNote\" is one short line shown under the button that lowers the hurdle — what it costs, how long it takes, what happens next.",
};

function headingLayout(p: OutlinePreferences): string[] {
  if (p.headingsCustom)
    return [
      `The user described the heading form in their own words: «${p.headingsCustom}». Write every section's heading copy in that form: "headline" carries the section's heading; put a line above it in "eyebrow", or a line under it in "claim", only when the description asks for one — otherwise write neither key.`,
      "The first view keeps the core value proposition as its \"headline\", word for word — it is the page's slogan, not a section heading.",
    ];
  const has = (s: HeadingSlot) => p.headings.includes(s);
  const out: string[] = [];
  if (has("eyebrow")) out.push(HEADING_SLOT_RULES.eyebrow);
  if (has("theme")) {
    out.push(HEADING_SLOT_RULES.theme);
    if (has("claim")) out.push(HEADING_SLOT_RULES.claim, "Where the brief says to use an adopted catch copy as a section headline, put it in \"claim\" — the \"headline\" stays the noun-phrase theme.");
    else out.push("Where the brief says to use an adopted catch copy as a section headline, use it as the first sentence of \"description\" — the \"headline\" stays the noun-phrase theme. Write no \"claim\".");
  } else out.push("\"headline\" is the section's short claim — one sentence a reader can take away. Write no \"claim\".");
  out.push("The first view keeps the core value proposition as its \"headline\", word for word — it is the page's slogan, not a section heading.");
  return out;
}

function buttonLines(p: OutlinePreferences): string[] {
  if (p.cta === "custom") return [`- Buttons: the user described the button form in their own words: «${p.ctaCustom ?? ""}». "cta" is the button label in that form; write "ctaNote" only when the description asks for a line under or beside the button.`];
  return [`- Buttons: ${CTA_RULES[p.cta]}`, ...(p.cta === "shortWithNote" ? [] : ['  Write no "ctaNote".'])];
}

/** 构成要读的「## Page preferences」一节；没设偏好时空串 */
export function renderPreferences(p: OutlinePreferences | undefined): string {
  if (!p) return "";
  const bullets = [
    `- Page length: ${PAGE_LENGTH[p.pageLength]}`,
    `- Copy density: ${COPY_DENSITY[p.copyDensity]}`,
    `- Copy length: ${COPY_LENGTH[p.copyLength]}`,
    `- Content focus: ${APPROACH[p.approach]}`,
    `- Headings — each section's "copy" carries exactly these slots:`,
    ...headingLayout(p).map((l) => `  - ${l}`),
    ...buttonLines(p),
  ];
  return `## Page preferences (set by the user before this outline)\n\nThese decide the page's size and the shape of every section's "copy". When a methodology is given, it decides what each section argues and how; apply both — the methodology for the substance, these preferences for size and form. They override any default about section count, copy amount, line length, heading form or button wording.\n\n${bullets.join("\n")}`;
}
