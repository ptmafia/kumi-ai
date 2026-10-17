// a. 本体选择：Jev（choice）对比关键词（rankCatalog + relevantScenarios，R9 的 keywordOntologyPick）。
// v1 = server/engine/durable/classifier.ts 现成的 ontologyPickContext；v2 = 每个候选多写指标 / 类型叫法与时间段，说明里讲清「公共实时数据不算场景」。
import "./env.ts";
import type { ClassifierContext } from "@earendil-works/pi-ai";
import { ontologyPickContext, readOntologyPick, keywordOntologyPick, NO_ONTOLOGY, type OntologyPick } from "../../../../server/engine/durable/classifier.ts";
import { catalog, SCENARIOS, CASES_A } from "./data-a-ontology.ts";
import { collect, costStats, fmtPct, writeJson, type Raw } from "./collect.ts";

const entries = catalog();
const cases = CASES_A.map(([text, label, src], i) => ({ id: `a${String(i).padStart(3, "0")}`, text, label, src }));

function contextV2(message: string): ClassifierContext {
  const criteria: Record<string, string> = {};
  for (const s of SCENARIOS) criteria[s.slug] = `${s.title}: ${s.description} Covers: ${[...new Set([...s.triggers, ...s.words])].slice(0, 12).join(", ")}`;
  criteria[NO_ONTOLOGY] =
    "No specific scenario: everyday questions about current/live advertising data (today, yesterday, last week, this month, by channel, Meta/Google spend or ROAS) that the shared live data answers, non-data requests (writing copy, translating, chit-chat), or data none of the scenarios has";
  return {
    state: { message: message.slice(0, 500) },
    questions: {
      ontology: {
        type: "choice",
        instructions:
          "A marketing analytics assistant has several saved business scenarios (each a fixed dataset, often for one past promotion). Which scenario's data does the user's message need? Pick a scenario only when the message names it or clearly implies it (synonyms, its dates, its metrics). If several scenarios fit equally and the user did not say which (e.g. 'our big sales', 'which promotion'), spread the probability across them.",
        criteria,
      },
    },
  };
}

const candidates = SCENARIOS.map((s) => ({ slug: s.slug, title: s.title, description: s.description, triggers: s.triggers }));
const variants: Record<string, (m: string) => ClassifierContext> = { v1: (m) => ontologyPickContext(m, candidates), v2: contextV2 };

// ---------------------------------------------------------------- 判分

type Alt = { kind: "one"; slug: string } | { kind: "ask"; slugs: string[] } | { kind: "none" };
const alts = (label: string): Alt[] =>
  label.split("|").map((a) => (a === "none" ? { kind: "none" } : a.startsWith("one:") ? { kind: "one", slug: a.slice(4) } : { kind: "ask", slugs: a.slice(4).split(",") }));
function matches(d: OntologyPick, a: Alt): boolean {
  if (d.kind !== a.kind) return false;
  if (a.kind === "one") return (d as { slug: string }).slug === a.slug;
  if (a.kind === "ask") {
    const got = (d as { slugs: string[] }).slugs;
    return a.slugs.every((s) => got.includes(s)) && got.length - a.slugs.length <= 1;
  }
  return true;
}
const correct = (d: OntologyPick, label: string) => alts(label).some((a) => matches(d, a));
const wrongPick = (d: OntologyPick, label: string) => d.kind === "one" && !alts(label).some((a) => a.kind === "one" && a.slug === d.slug);
const show = (d: OntologyPick | null) => (!d ? "—" : d.kind === "one" ? `one:${d.slug}` : d.kind === "ask" ? `ask:${d.slugs.join(",")}` : "none");

type Th = { pick: number; margin: number; ask: number };
function score(raws: Map<string, Raw>, th: Th, fallback: boolean) {
  let ok = 0, wrong = 0, abstain = 0;
  const rows = cases.map((c) => {
    const r = raws.get(c.id);
    const res = r ? ({ stopReason: "stop", answers: r.answers } as never) : null;
    let d = readOntologyPick(res, th);
    const jevOnly = d;
    if (!d) abstain++;
    if (!d && fallback) d = keywordOntologyPick(entries, c.text);
    const good = !!d && correct(d, c.label);
    if (good) ok++;
    if (d && wrongPick(d, c.label)) wrong++;
    return { ...c, jev: show(jevOnly), decided: show(d), good };
  });
  return { acc: ok / cases.length, ok, wrong, abstain, rows };
}

const kw = cases.map((c) => {
  const d = keywordOntologyPick(entries, c.text);
  return { ...c, kw: show(d), good: correct(d, c.label), wrong: wrongPick(d, c.label) };
});
const kwAcc = kw.filter((x) => x.good).length / cases.length;
const kwWrong = kw.filter((x) => x.wrong).length;
const sub = (src: string) => kw.filter((x) => (src === "real" ? x.src.startsWith("real") : !x.src.startsWith("real")));

const summary: Record<string, unknown> = {
  n: cases.length,
  real: cases.filter((c) => c.src.startsWith("real")).length,
  keyword: { acc: fmtPct(kwAcc), wrong: kwWrong, accReal: fmtPct(sub("real").filter((x) => x.good).length / sub("real").length) },
};
const grid: Th[] = [];
for (const pick of [0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) for (const margin of [0.1, 0.2, 0.3, 0.4]) for (const ask of [0.1, 0.15, 0.2, 0.3]) grid.push({ pick, margin, ask });

for (const [v, ctxOf] of Object.entries(variants)) {
  const raws = await collect(`a-${v}`, cases.map((c) => ({ id: c.id, ctx: ctxOf(c.text) })));
  const def = { pick: 0.7, margin: 0.3, ask: 0.2 };
  const dJ = score(raws, def, false), dF = score(raws, def, true);
  // 选阈值：先保证选错不多于关键词，再取准确率最高（同一组数据上选的，偏乐观——见 README）
  const best = grid.map((th) => ({ th, s: score(raws, th, true) })).filter((x) => x.s.wrong <= kwWrong).sort((a, b) => b.s.acc - a.s.acc || a.s.wrong - b.s.wrong)[0];
  const bestJ = score(raws, best.th, false);
  const realIds = new Set(cases.filter((c) => c.src.startsWith("real")).map((c) => c.id));
  const accReal = (s: ReturnType<typeof score>) => fmtPct(s.rows.filter((r) => realIds.has(r.id) && r.good).length / realIds.size);
  summary[v] = {
    cost: costStats([...raws.values()]),
    default: { th: def, jevOnly: { acc: fmtPct(dJ.acc), wrong: dJ.wrong, abstain: dJ.abstain }, withKeywordFallback: { acc: fmtPct(dF.acc), wrong: dF.wrong, accReal: accReal(dF) } },
    tuned: { th: best.th, jevOnly: { acc: fmtPct(bestJ.acc), wrong: bestJ.wrong, abstain: bestJ.abstain }, withKeywordFallback: { acc: fmtPct(best.s.acc), wrong: best.s.wrong, accReal: accReal(best.s) } },
  };
  writeJson(`result-a-${v}.json`, best.s.rows.map((r) => ({ ...r, kw: kw.find((k) => k.id === r.id)!.kw, top3: Object.entries((raws.get(r.id)?.answers.ontology as { probabilities?: Record<string, number> })?.probabilities ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, p]) => `${k}:${p.toFixed(2)}`).join(" ") })));
}
writeJson("summary-a.json", summary);
console.log(JSON.stringify(summary, null, 1));
process.exit(0);
