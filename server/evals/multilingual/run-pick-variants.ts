// E-decide-pick 的写法对照（计划 WP16）：同一批 pick 文字、同一组候选（带英文写法），换题目的说明 /「都不相关」的写法 / 加一道判断题，看各语言的准确率、选错、拿不准。
// 只用核对通过（keep）的文字和原文。逐条结果写进 results/pick-variants.<名字>.jsonl，汇总打到标准输出。变体定义在 VARIANTS 里；线上采用的那一份要同步进
// server/engine/decide/kinds/ontology-pick.ts（采用后 run-decide.ts --variant jev 即线上写法）。
// 用法：DATA_DIR=<3008 库只读副本> npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/run-pick-variants.ts --variants base,a [--langs ko,es]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { NO_ONTOLOGY, readOntologyPick, type OntologyPick } from "../../engine/durable/classifier.ts";
import { candidateLine, NONE_CRITERION, PICK_INSTRUCTIONS, PICK_THRESHOLDS, type PickCandidate } from "../../engine/decide/kinds/ontology-pick.ts";
import { LANGS, isLang } from "./langs.ts";
import { loadSpecs, loadTexts, usable } from "./schema.ts";
import { RESULTS, jevCall, pickCandidatesFor, pickCorrect, pickWrong } from "./run-decide.ts";

type Variant = { instructions: string; none: string; extra?: ClassifierContext["questions"]; read?: (r: ClassifierResult, base: OntologyPick | null) => OntologyPick | null };

const A_INSTR =
  "A marketing analytics assistant has saved business scenarios. Each is a fixed dataset: most cover one past promotion or campaign event, some track one ongoing area (search ads, store orders, inventory...). Which scenario's data does the user's message need? Choose a scenario when the message names it or clearly points to it through its synonyms, dates, segments or metrics; a scenario that tracks an ongoing area also answers questions about recent periods in that area. When the message asks about promotions or sales events in general (comparing them, 'which promotion', 'our big sales', 'during the promotions', 'across our promotions') without naming one, spread the probability evenly across all the promotion scenarios instead of choosing 'no specific scenario'.";
const A_NONE =
  "No specific scenario: everyday questions about the shared live advertising data for a recent period across all ads (today, yesterday, last week, this month, by channel, Meta/Google spend or ROAS) that no scenario covers specifically, non-data requests (writing copy, translating, chit-chat), or data none of the scenarios has. Not for questions about past promotions or sales events in general";
const GENERIC = {
  generic: {
    type: "bool" as const,
    instructions: "Does the message ask about promotions or sales events in general (several of them, or an unspecified one) rather than one named or dated event?",
    criteria: { true: "Talks about promotions or sales events in general, or asks which one, without identifying a single event", false: "Names or dates a single event, or is not about promotions or sales events" },
  },
};
const genericRead = (r: ClassifierResult, base: OntologyPick | null): OntologyPick | null => {
  const g = r.answers.generic;
  if (base?.kind === "one" || g?.type !== "bool" || g.probability < 0.6) return base;
  const a = r.answers.ontology;
  const many = a?.type === "choice" ? Object.entries(a.probabilities).filter(([k, p]) => k !== NO_ONTOLOGY && p >= 0.05).sort((x, y) => y[1] - x[1]).map(([k]) => k) : [];
  return many.length >= 2 ? { kind: "ask", slugs: many } : null;
};

// WP16 之前线上的写法（对照用）
const OLD_INSTR =
  "A marketing analytics assistant has several saved business scenarios (each a fixed dataset, often for one past promotion). Which scenario's data does the user's message need? Pick a scenario only when the message names it or clearly implies it (synonyms, its dates, its metrics). If several scenarios fit equally and the user did not say which (e.g. 'our big sales', 'which promotion'), spread the probability across them.";
const OLD_NONE =
  "No specific scenario: everyday questions about current/live advertising data (today, yesterday, last week, this month, by channel, Meta/Google spend or ROAS) that the shared live data answers, non-data requests (writing copy, translating, chit-chat), or data none of the scenarios has";

export const VARIANTS: Record<string, Variant> = {
  /** 线上现在的写法（a 变体已采用） */
  base: { instructions: PICK_INSTRUCTIONS, none: NONE_CRITERION },
  old: { instructions: OLD_INSTR, none: OLD_NONE, read: (r) => readOntologyPick(r, { pick: 0.8, margin: 0.1, ask: 0.1 }) },
  a: { instructions: A_INSTR, none: A_NONE },
  b: { instructions: A_INSTR, none: A_NONE, extra: GENERIC, read: genericRead },
  bold: { instructions: OLD_INSTR, none: OLD_NONE, extra: GENERIC, read: genericRead },
};

const parse = (d: OntologyPick | null) => (!d ? null : d.kind === "none" ? "none" : d.kind === "one" ? `one:${d.slug}` : `ask:${d.slugs.join(",")}`);

export async function runVariant(name: string, v: Variant, items: { lang: string; spec: string; gold: string; text: string }[], cands: PickCandidate[], key: string) {
  const criteria: Record<string, string> = {};
  for (const c of cands) criteria[c.slug] = candidateLine(c);
  criteria[NO_ONTOLOGY] = v.none;
  const rows: Record<string, unknown>[] = [];
  let i = 0;
  let usd = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (i < items.length) {
        const it = items[i++];
        const ctx: ClassifierContext = { state: { message: it.text.slice(0, 500) }, questions: { ontology: { type: "choice", instructions: v.instructions, criteria }, ...(v.extra ?? {}) } };
        const { r, ms, usd: u } = await jevCall(ctx, "typesafe/jev-1.14", key);
        usd += u;
        const base = r.stopReason === "stop" ? readOntologyPick(r, PICK_THRESHOLDS) : null;
        const d = v.read ? v.read(r, base) : base;
        const a = r.stopReason === "stop" ? r.answers : {};
        const probs = a.ontology?.type === "choice" ? Object.fromEntries(Object.entries(a.ontology.probabilities).filter(([, p]) => p >= 0.03).sort((x, y) => y[1] - x[1]).map(([k, p]) => [k, +p.toFixed(3)])) : {};
        const extra = Object.fromEntries(Object.entries(a).filter(([k]) => k !== "ontology").map(([k, x]) => [k, x.type === "bool" ? +x.probability.toFixed(3) : x.type === "choice" ? x.choice : x.score]));
        rows.push({ ...it, pred: parse(d), ok: pickCorrect(d, it.gold), wrong: pickWrong(d, it.gold), ms: Math.round(ms), probs, extra });
      }
    }),
  );
  writeFileSync(join(RESULTS, `pick-variants.${name}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const line: string[] = [];
  let minAcc = 100;
  let wrongOver = 0;
  for (const lang of LANGS) {
    const rs = rows.filter((r) => r.lang === lang);
    if (!rs.length) continue;
    const acc = (100 * rs.filter((r) => r.ok).length) / rs.length;
    const w = rs.filter((r) => r.wrong).length;
    minAcc = Math.min(minAcc, acc);
    if (w > 2) wrongOver++;
    line.push(`${lang} ${acc.toFixed(1)}/w${w}/u${rs.filter((r) => r.pred === null).length}`);
  }
  const all = (100 * rows.filter((r) => r.ok).length) / rows.length;
  console.log(`${name}: all ${all.toFixed(1)} min ${minAcc.toFixed(1)} langsWrong>2 ${wrongOver} usd ${usd.toFixed(3)}\n  ${line.join(" | ")}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("要在环境变量 OPENROUTER_API_KEY 里放评估用的 OpenRouter Key（用 with-backup-key.ts 跑）");
  const flag = (k: string) => {
    const i = process.argv.indexOf(k);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const langs = (flag("--langs")?.split(",") ?? [...LANGS]).filter(isLang);
  const names = flag("--variants")?.split(",") ?? Object.keys(VARIANTS);
  const specs = new Map(loadSpecs().map((s) => [s.id, s]));
  const items = langs.flatMap((lang) => loadTexts(lang).filter(usable).map((t) => ({ t, s: specs.get(t.spec)! })).filter(({ s }) => s?.kind === "pick").map(({ t, s }) => ({ lang: t.lang, spec: s.id, gold: s.gold, text: t.text })));
  const cands = pickCandidatesFor(flag("--cand") !== "orig");
  for (const n of names) await runVariant(n, VARIANTS[n], items, cands, key);
}
