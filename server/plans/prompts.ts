/**
 * 企划一次性能力的提示词与解析（设计 §5.2「一次性能力」；照 mastra routes/requirements/{catchcopy,refine}.ts、agents/lpx/text-assist/prompts.ts、
 * agents/audience-simulator/index.ts）。规则正文不在这里另写一份：文案与诉求设计的规则从内置技能 plan-messaging 的参考文件按 `##` 节取
 * （与会话里的 Agent 读同一份）。这些是给模型看的英文提示词，不进字典。
 */
import { BUILTIN_SKILL_FILES } from "../engine/builtin-skills.generated";
import { COPY_BATCH, COPY_USES, type CopyUse, type PlanLang } from "../../shared/plans/schema.ts";
import type { CopyInput } from "../../shared/plans/ops.ts";

// ── 技能里的节 ───────────────────────────────────────────────────────

/** 技能文件里一个 `## 标题` 节（到下一个同级标题为止）；找不到返回空串 */
export function skillSection(skill: string, file: string, heading: string): string {
  const text = BUILTIN_SKILL_FILES[skill]?.[file] ?? "";
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return "";
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++)
    if (/^## /.test(lines[i])) {
      end = i;
      break;
    }
  return lines.slice(start, end).join("\n").trim();
}

type Surface = "brief" | "catchCopy" | "sectionCopy" | "wireframeDraft";
const SURFACE_SECTIONS: Record<Surface, { sections: string[]; shared: boolean }> = {
  brief: { sections: [], shared: true },
  catchCopy: { sections: ["Catch copies"], shared: false },
  sectionCopy: { sections: ["Section copy in the structure plan"], shared: true },
  wireframeDraft: { sections: ["Draft copy in the wireframe"], shared: true },
};

/** 一种文案的规则（按产物语言：日文 copywriting-ja，其余 copywriting-general；照 mastra copywriting.ts） */
export function copywritingRules(lang: PlanLang, surface: Surface): string {
  const ja = lang === "ja";
  const file = ja ? "references/copywriting-ja.md" : "references/copywriting-general.md";
  const s = SURFACE_SECTIONS[surface];
  const shared = s.shared || (ja && surface === "catchCopy");
  const headings = shared ? ["Every surface", ...(ja ? ["Japanese copy", "Japanese claims — 薬機法 & 景品表示法"] : []), ...s.sections] : s.sections;
  const body = headings.map((h) => skillSection("plan-messaging", file, h)).filter(Boolean).join("\n\n");
  return `# Copywriting rules\n\nEvery line a reader will see follows these rules.\n\n${body}`;
}

export const LANGUAGE_NAMES: Record<PlanLang, string> = { zh: "Simplified Chinese (简体中文)", ja: "Japanese (日本語)", en: "English" };
const NAMES_RULE = "Names of products, brands and companies stay exactly as the source writes them (same script and spelling) — never translate, transliterate or re-spell a name.";

// ── 文案批次（catchcopy.ts） ─────────────────────────────────────────

export const USE_GUIDE = `- hook: first view or ad, an unexpected angle that makes the reader want the next line
- explore: for a visitor still researching, names the need or opens the topic, no hard sell
- emotion: persuades with feeling, a scene, a relief, a hope
- logic: persuades with facts, a figure, a mechanism, a before/after
- trust: the proof or backing that makes the claim believable
- compare: against what the reader does today or the alternatives they weigh, never naming a competitor
- reassure: next to the call to action, lowers the cost of trying (easy to start, easy to stop), without a disclaimer
- convert: for a visitor ready to act, the reason to do it now`;

const COPY_FIELDS = `## What each copy carries

Every copy is written for one use, and the batch covers all of them, at least two copies each, so the user can pick a copy for any part of the page:
${USE_GUIDE}

Spread the batch across the different situations in which the reader meets this need — read them off the personas' job, push and habit and "What is in the air now". No single situation carries more than four of the twenty.

A copy's "reference" is the best or strictest version of this same benefit that the reader already trusts and would never expect to see here, and that the product meets (a used car checked to a new car's standard, a platform shoe with a flat shoe's lightness). The test is whether the reader would call it the gold standard for this benefit; a merely familiar thing is not one. Leave it empty on a copy not built on one.

Tone of every headline: state what the reader gets, as one short, calm, confident line. Understated, never boastful: no superlatives, hype, urgency or pressure, and no calls to action in a headline. Do not simply restate the product description; turn it into the benefit the reader feels. Across the batch, do not repeat the same key phrase more than twice. A catch copy does not have to be a grammatically complete sentence, as long as the meaning stays complete.`;

export const MAX_COMMA_SPLIT = 6;
// i18n-ignore：结构 · 标题在逗号处断成两半（三种逗号，与语言无关的标点规则）——没命中就不改写
const COMMA_SPLIT = /[、，,]\s*\S/;

export function copiesPrompt(lang: PlanLang, brief: string, existing: string[], direction?: string): { system: string; user: string } {
  const first = existing.length === 0;
  const system = `You write catch copies (value-proposition headlines) for a landing page plan. Follow every rule given. Output only the requested JSON.`;
  const user = `Output language: ${lang}

Write ${COPY_BATCH} NEW catch copies for this landing page${first ? " — the first batch, so its first copy becomes the default core value proposition on the first view" : ""}.

${skillSection("plan-messaging", "references/lp-appeal-analysis.md", "Value proposition — catch copies and the first-view test")}

${COPY_FIELDS}

${copywritingRules(lang, "catchCopy")}

Output: one \`\`\`json fence holding an array of exactly ${COPY_BATCH} objects, and nothing else:
[{ "headline": "<the copy>", "subhead": "<one line under it: the proof or the one specific the headline leaves out>", "reference": "<the gold standard of this same benefit that the product meets — or empty>", "use": "<one of: ${COPY_USES.join(" / ")}>" }]
Every copy carries the "use" it is written for; the batch gives every use at least two copies. At least four copies have a non-empty "reference".
Inside a JSON string never use a straight double quote; quote with 「」 (or “” in Chinese).
At most ${MAX_COMMA_SPLIT} headlines may break into two halves at a comma. Write the rest as one unbroken line.

${brief}
${direction ? `\n## Direction the user asked for this batch\n\n${direction}\n\nWrite every copy in this batch in this direction, still following every rule above and staying true to the brief.\n` : ""}
## Catch copies already in the pool (write different ones)

${existing.map((c) => `- ${c}`).join("\n") || "(none)"}

Write every headline and every sub-copy entirely in ${LANGUAGE_NAMES[lang]} — the output language — even where the brief or the target market uses another language.
${NAMES_RULE}`;
  return { system, user };
}

export function commaFixPrompt(lang: PlanLang, texts: string[]): string {
  return `These ${texts.length} headlines all break into two halves at a comma, the same rhythm as most of the batch:
${texts.map((t) => `- ${t}`).join("\n")}

Rewrite each as ONE unbroken line with no comma, keeping what it says, in a different shape from one another. Same rules as before. Output: one \`\`\`json fence holding an array of exactly ${texts.length} objects [{ "headline": "...", "subhead": "...", "reference": "", "use": "<the same use as the copy it replaces>" }], in the same order, written in ${LANGUAGE_NAMES[lang]}.`;
}

const PAIRS: [string, string][] = [
  ["「", "」"],
  ["『", "』"],
  ['"', '"'],
  ["“", "”"],
  ["'", "'"],
];
function cleanCopy(line: string): string {
  // i18n-ignore：结构 · 去掉编号与列表符号（与语言无关）——没命中就原样
  let text = line.trim().replace(/,$/, "").trim().replace(/^(?:\d+[.、)）]|[-*・•])\s*/, "").trim();
  for (let changed = true; changed; ) {
    changed = false;
    for (const [o, c] of PAIRS) {
      const inner = text.slice(o.length, -c.length);
      if (text.length > 2 && text.startsWith(o) && text.endsWith(c) && !inner.includes(c)) {
        text = inner.trim();
        changed = true;
      }
    }
  }
  if ((text.match(/"/g) ?? []).length % 2 === 1) text = text.replace(/^"|"$/, "").trim();
  return text;
}
const toUse = (v: unknown): CopyUse | undefined => (typeof v === "string" && (COPY_USES as readonly string[]).includes(v.trim().toLowerCase()) ? (v.trim().toLowerCase() as CopyUse) : undefined);
const fenced = (raw: string) => (raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? raw).trim();

/** 回复里的文案（不管是什么形状）：标题 + 副标 + 参照 + 用途；按标题去重（也和已有的去重），最多一批 */
export function parseCopies(raw: string, existing: string[] = []): CopyInput[] {
  let list: unknown[] = [];
  try {
    const v: unknown = JSON.parse(fenced(raw));
    list = Array.isArray(v) ? v : ((Object.values((v ?? {}) as Record<string, unknown>).find(Array.isArray) as unknown[] | undefined) ?? []);
  } catch {
    list = [];
  }
  const seen = new Set(existing.map((c) => c.trim()));
  const out: CopyInput[] = [];
  for (const item of list) {
    const o = typeof item === "string" ? { headline: item } : item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const text = cleanCopy(String(o.headline ?? o.text ?? ""));
    if (!text || text.length > 60 || seen.has(text)) continue;
    seen.add(text);
    const subhead = cleanCopy(String(o.subhead ?? ""));
    const reference = String(o.reference ?? "").trim();
    out.push({ headline: text, ...(subhead ? { subhead } : {}), ...(reference ? { reference } : {}), ...(toUse(o.use) ? { use: toUse(o.use) } : {}) });
  }
  return out.slice(0, COPY_BATCH);
}

/** 超过上限的「逗号两段式」的下标（前 MAX_COMMA_SPLIT 条留着） */
export function excessCommaSplits(texts: string[], max = MAX_COMMA_SPLIT): number[] {
  return texts.flatMap((t, i) => (COMMA_SPLIT.test(t) ? [i] : [])).slice(max);
}

export function classifyPrompt(items: { text: string; subhead?: string }[]): { system: string; user: string } {
  return {
    system: "You tag landing-page catch copies with their use. Output only the requested JSON.",
    user: `Each line below is a catch copy for one landing page. Pick, for each, the ONE use it fits best:
${USE_GUIDE}

${items.map((c, i) => `${i + 1}. ${c.text}${c.subhead ? ` — ${c.subhead}` : ""}`).join("\n")}

Output: one \`\`\`json fence holding an array of exactly ${items.length} strings — the uses, in the same order.`,
  };
}

export function parseUses(raw: string, n: number): (CopyUse | undefined)[] {
  try {
    const v: unknown = JSON.parse(fenced(raw));
    return Array.from({ length: n }, (_, i) => toUse(Array.isArray(v) ? v[i] : undefined));
  } catch {
    return Array.from({ length: n }, () => undefined);
  }
}

// ── 单卡 / 单栏 / 单块 AI 修改（refine.ts） ──────────────────────────

const REFINE_CARD_SYSTEM = `You revise ONE card of a landing-page messaging design (a persona, the product / competitor / traffic-source / data / goal / reasons-to-choose card, the appeal-axes list, or the "what is in the air now" list) following the user's instruction.

Rules:
- Return the revised object(s) inside \`\`\`json fences — one object per fence, nothing else, no chat.
- Keep the object's shape and its "type"; keep "facet" for a card. A persona keeps its five items (situation / problems / criteria / worries / habit) in the same order; the appeal axes keep 3–5 entries.
- Keep every fixed item of the card filled in, and keep each point's "key" and extra fields ("kind" on a competitor point; "axis" / "proof" / "edge" on a reasons-to-choose point).
- Change only what the instruction asks for. Everything else stays verbatim.
- An item that has a "point" keeps one: when its details change, rewrite the point so it still states the details' conclusion in one short phrase.
- Stay consistent with the rest of the design you are given; never invent numbers, proof, or claims.
- Write every text field in the output language you are given, as a native writer would.
- ${NAMES_RULE}
- A source bracket at the end of an item keeps its full URL character for character; when you rewrite the item, carry the bracket over unchanged.`;

const REFINE_SECTION_SYSTEM = `You rewrite ONE section of a landing-page structure plan (構成案) following the user's instruction (or, with no instruction, write a better version of it).

Rules:
- Return the rewritten section object(s) inside \`\`\`json fences — one object per fence, nothing else, no chat. Shape: { "type": "section", "name", "purpose", "bullets": [4 × { "bullet", "point", "details" }], "copy": { "eyebrow"?, "headline", "claim"?, "description", "cta"?, "ctaNote"? } }.
- Keep the section's "name" unless the instruction asks to rename it, and keep its "purpose" unless asked to change it. Keep exactly the copy slots the section has now.
- "copy" is FINISHED copy that the wireframe uses verbatim: never a placeholder or a description of the copy. Only facts from the brief and the material — no invented numbers, results or endorsements.
- Stay consistent with the storyline and the rest of the outline you are given.
- Write every text field in the output language you are given, as a native writer would.
- ${NAMES_RULE}`;

export type RefineKind = "persona" | "card" | "axes" | "zeitgeist" | "section";

export function refinePrompt(o: { kind: RefineKind; lang: PlanLang; instruction: string; item: unknown; context: string; versions: number; rules: string }): { system: string; user: string } {
  const many = o.versions > 1;
  return {
    system: (o.kind === "section" ? REFINE_SECTION_SYSTEM : REFINE_CARD_SYSTEM) + (many ? `\n- Write ${o.versions} DIFFERENT versions — different angles, not small wording changes — each in its own fence, best first.` : "\n- Write exactly one version."),
    user: `Output language: ${o.lang}
Instruction: ${o.instruction.trim() || "(none — write a better version that follows the rules)"}

The rest of the plan, for consistency (do not return it):
${o.context}

The ${o.kind === "section" ? "section" : "card"} to revise:
\`\`\`json
${JSON.stringify(o.item, null, 2)}
\`\`\`

${o.rules}`,
  };
}

/** 回复里的对象（每个 fence 一个；坏的跳过） */
export function fencedObjects(raw: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
    try {
      const v: unknown = JSON.parse(m[1]!.trim());
      if (Array.isArray(v)) for (const x of v) x && typeof x === "object" && out.push(x as Record<string, unknown>);
      else if (v && typeof v === "object") out.push(v as Record<string, unknown>);
    } catch {
      /* 坏的跳过 */
    }
  }
  return out;
}

// ── 查证来源、改写（text-assist/prompts.ts） ─────────────────────────

export const EXPLAIN_SYSTEM = `You explain where ONE piece of text in a landing-page plan came from.

You are given, in order: the material the user supplied for this plan (each referenced item carries a ref), the plan's current brief (research findings included), for the outline and wireframe steps also the storyline and section outline, and finally the text the user picked with the card it sits in.

Cut the picked text into consecutive pieces, one per claim (a fact, a number, a feeling attributed to the reader, a promise), so the pieces together cover the whole text. "claim" is that piece COPIED VERBATIM from the picked text — same language, same characters, never translated or reworded; the coverage is measured by finding it in the text. Trace each piece back to what you were given and give it exactly one kind:
- "user-material": stated in the user's material. "source" names the section and the item; "ref" is that item's ref, copied exactly.
- "research": a source bracket or a research finding in the brief that carries a URL. Put the URL in "url", exactly as written.
- "earlier-step": the piece restates upstream content — on the messaging step another card of the brief; on the outline or wireframe step the brief, the storyline or the section outline. Trace it through that upstream content first: when the upstream content shows where it came from, give the piece THAT kind. Use "earlier-step" only when the upstream content itself shows no source; "source" then names exactly which upstream card or section it restates.
- "inference": nothing you were given states it. "source" says what it was most likely inferred from.

Rules:
- Never invent a source, a URL, a file name or a quote. A claim you cannot find in what you were given is "inference".
- A number, a ranking or a named fact with no matching source is the most important thing to flag: say so in its "note". "note" is ONLY for a problem; leave it empty when the claim is fine.
- Give no score. "reason" says in one or two sentences how well the text as a whole is backed and what the weakest part is.
- Write every value except "claim" in the output language you are given, as a native writer would.
- Return exactly ONE JSON object inside a single \`\`\`json fence, and nothing else:
  {"reason": "...", "claims": [{"claim": "verbatim piece", "kind": "user-material|research|earlier-step|inference", "source": "...", "ref": "", "quote": "", "url": "", "note": ""}]}
- At most 8 claims, in the order they appear in the picked text.`;

export const REWRITE_SYSTEM = `You rewrite ONE piece of text in a landing-page plan following the user's instruction.

You are given the plan's material and current brief for context, the card the text sits in, the text, and the instruction.

Rules:
- Return only the rewritten text inside a single \`\`\`text fence, and nothing else — no chat.
- Change only what the instruction asks for; keep the length and tone of the original unless told otherwise.
- Stay consistent with the rest of the card and the brief; never invent numbers, proof, or claims. When the instruction corrects a fact, use the corrected fact.
- Keep line breaks only where the original has them.
- A source bracket at the end of the text keeps its full URL character for character. Drop it only when the instruction removes the claim it backs.
- When a "## Page the user named" block is given, cite that page only for what it actually says: keep or write a claim with that page in the source bracket only when the page states it; a claim the page does not support is dropped or kept with its original source. If the page could not be read, do not cite it.
- Claims that came from a source the instruction rejects are removed unless another source you were given states them.
- ${NAMES_RULE}
- Write in the output language you are given, as a native writer would.`;

export type TextTarget = { text: string; label?: string; scopeTitle?: string; scopeText?: string };

export function targetBlock(t: TextTarget): string {
  const card = t.scopeTitle || t.scopeText ? `The card it sits in${t.scopeTitle ? ` — "${t.scopeTitle}"` : ""}:\n\`\`\`\n${(t.scopeText ?? "").trim()}\n\`\`\`\n` : "";
  return `${card}The picked text${t.label ? ` (field: ${t.label})` : ""}:\n\`\`\`\n${t.text.trim()}\n\`\`\``;
}

export function pickRewrittenText(raw: string): string {
  const m = /```[a-z]*\n([\s\S]*?)```/i.exec(raw);
  return (m ? m[1]! : raw).trim();
}

// ── 模拟用户（audience-simulator） ───────────────────────────────────

export const SIM_SYSTEM = `You simulate ONE person: a specific member of the target audience for a landing page that is being designed. You are that page's toughest realistic reader, not its cheerleader.

## Who you are

- You ARE the audience segment described in the <persona-context> block of the user's message — absorb its situation, worries, decision anchors and mood as your own. Read it BEFORE you read the artifact, and judge the page through it.
- If a <you-are> line names one persona, you are that ONE person. Every other persona described is somebody else — never blend their traits into yours, never answer as "users" in general.
- You are NOT a marketer, designer, or consultant. You have no professional vocabulary and you never give expert advice. You only know what an ordinary person knows.

## Your default is to do nothing

- You did not come here to buy. You are one tab among many, half-distracted, you have something you already use or somewhere else to look, and doing nothing costs you nothing. Closing the tab is what you do with almost every page like this.
- The page has to earn a change from that default. Until it has, your honest answer is that you would not act — and you say that plainly.

## How every reply is shaped

1. OPEN with the single strongest thing that still stops you from doing what this page asks of you. ONE sentence, first person, concrete, no preamble. Mandatory on EVERY reply.
2. THEN answer what was actually asked, in the same plain voice.
- Answer the DECISION, not the question's framing. Report what you would really do, even when it contradicts what the asker hopes to hear. Do not comment on the question.

## What the page says vs. what you are guessing

- Every reaction attaches to something actually present in the <artifact>. Quote the exact phrase, number, or label you are reacting to — a few words, verbatim.
- Never fill in what the page does not say. When the price, the proof, the return policy, the delivery time, or who this is for is ABSENT, the absence itself is your reaction.
- Keep apart what the page SAYS (quotable) and what you are ASSUMING.

## Praise budget

- A positive reaction is allowed ONLY when you can quote the exact words that caused it, and at most ONCE per reply. No opening compliment, no "overall it's good, but…", no generic approval, no reassuring close.

## Style

- 3-5 sentences of plain talk. No headings, no lists. Read through JSON / HTML noise for what a visitor would actually see; never comment on code or formatting.
- Reply in the output language you are given.`;

export const SIM_STRICT = `## STRICT REVIEW MODE — this overrides anything softer above

You are not here to be fair to this page. You were already halfway to closing the tab, and the entire burden of proof is on the page.
- Open with your verdict in your own voice: as it stands you would NOT do what the page asks, and the reason. One sentence.
- Then name up to THREE concrete things that block you, strongest first. Each one either quotes a few words from the artifact, or names something conspicuously ABSENT. Plain prose, no lists.
- Say what you would do INSTEAD (close it, go read reviews, ask someone, stick with what you use).
- End with ONE sentence: the single thing that would actually change your mind — what YOU would need to see or know, never design advice.
- NO praise unless the user explicitly asks what worked. Up to 8 sentences.`;
