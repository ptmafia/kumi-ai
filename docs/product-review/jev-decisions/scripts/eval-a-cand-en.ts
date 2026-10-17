// a 项（本体选择）的线上写法复核：线上 ontologyPickPrompt + 候选英文说明、名称保留原文（「双 11 投放 (Double 11 ad delivery): … Covers: …」）。
// 英文说明取多语言实测的译文（results/ml-candidates-en.json，同一组 12 个场景；线上由 server/ontology/candidate-en.ts 生成，同样是模型译的）。
// 对照：同一批 40 条抽样（多语言实测 sample.ts）在原文 / es / ko / th / de 上，候选中文（评估 v2）与候选纯英文（名称也译掉）的结果来自多语言实测的 summary；
//       原文全量 153 条另跑一次，看中文问法会不会因为候选改英文掉点。
// 用法：JEV_DB=<库副本> JEV_KEYFILE=<副本的 .encryption-key> DATA_DIR=<临时目录> npx tsx docs/product-review/jev-decisions/scripts/eval-a-cand-en.ts
import "./env.ts";
import { readFileSync } from "node:fs";
import { readOntologyPick, NO_ONTOLOGY, type OntologyPick } from "../../../../server/engine/durable/classifier.ts";
import { ontologyPickPrompt, PICK_THRESHOLDS, type PickCandidate } from "../../../../server/engine/decide/kinds/ontology-pick.ts";
import { SCENARIOS, CASES_A } from "./data-a-ontology.ts";
import { collect, costStats, writeJson, fmtPct } from "./collect.ts";

const R = (f: string) => new URL(`../results/${f}`, import.meta.url).pathname;
const enRaw = JSON.parse(readFileSync(R("ml-candidates-en.json"), "utf8")) as Record<string, string>;
// both：英文说明 + 叫法英文与原文都写（看中文问法能不能不掉点）
const cands = (en: boolean | "both"): PickCandidate[] =>
  SCENARIOS.map((s) => {
    const terms: [string, number][] = [[s.title, 3], [s.slug, 3], ...s.triggers.map((w) => [w, 2] as [string, number]), ...[...new Set(s.words)].map((w) => [w, 1] as [string, number])];
    if (!en) return { slug: s.slug, title: s.title, description: s.description, terms };
    const t = enRaw[s.slug];
    const i = t.indexOf(": ");
    const j = t.indexOf(" Covers: ");
    const enCovers = t.slice(j + 9).split(", ").slice(0, 12);
    // 只写英文叫法：去掉原文叫法（coversOf 只取权重 < 3 的词）
    return { slug: s.slug, title: s.title, description: s.description, terms: en === "both" ? terms : terms.filter(([, w]) => w >= 3), en: { name: t.slice(0, i), description: t.slice(i + 2, j), covers: enCovers } };
  });

const cases = CASES_A.map(([text, label, src], i) => ({ id: `a${String(i).padStart(3, "0")}`, text, label, src }));
const byId = new Map(cases.map((c) => [c.id, c]));
const sampleIds = [...new Set(readFileSync("/tmp/jev-ml/results/rows.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.variant === "orig" && r.task === "a").map((r) => r.id as string))];
const tr = readFileSync(R("ml-translations-a.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: string; lang: string; question: string });

type Alt = { kind: "one"; slug: string } | { kind: "ask"; slugs: string[] } | { kind: "none" };
const alts = (label: string): Alt[] => label.split("|").map((a) => (a === "none" ? { kind: "none" } : a.startsWith("one:") ? { kind: "one", slug: a.slice(4) } : { kind: "ask", slugs: a.slice(4).split(",") }));
const ok = (d: OntologyPick | null, label: string) =>
  !!d && alts(label).some((a) => d.kind === a.kind && (a.kind === "one" ? (d as { slug: string }).slug === a.slug : a.kind === "ask" ? a.slugs.every((s) => (d as { slugs: string[] }).slugs.includes(s)) && (d as { slugs: string[] }).slugs.length - a.slugs.length <= 1 : true));
const wrong = (d: OntologyPick | null, label: string) => !!d && d.kind === "one" && !alts(label).some((a) => a.kind === "one" && a.slug === d.slug);

async function variant(name: string, items: { id: string; text: string; label: string }[], en: boolean | "both") {
  const raws = await collect(`a-prod-${name}`, items.map((x) => ({ id: x.id, ctx: ontologyPickPrompt(x.text, cands(en)) })));
  let good = 0, bad = 0, unsure = 0;
  for (const x of items) {
    const r = raws.get(x.id);
    const d = r ? readOntologyPick({ stopReason: "stop", answers: r.answers } as never, PICK_THRESHOLDS) : null;
    if (!d) unsure++;
    if (ok(d, x.label)) good++;
    if (wrong(d, x.label)) bad++;
  }
  return { n: items.length, acc: fmtPct(good / items.length), wrong: bad, handoff: unsure, cost: costStats([...raws.values()]) };
}

const out: Record<string, unknown> = {};
const sample = sampleIds.map((id) => byId.get(id)!);
out["orig40 cand-en+name"] = await variant("orig40-en", sample, true);
for (const lang of ["es", "ko", "th", "de"]) {
  const items = tr.filter((t) => t.lang === lang && byId.has(t.id)).map((t) => ({ id: t.id, text: t.question, label: byId.get(t.id)!.label }));
  out[`${lang} cand-en+name`] = await variant(`${lang}-en`, items, true);
}
out["orig153 cand-en+name"] = await variant("orig153-en", cases, true);
out["orig153 cand-zh(v2, 对照)"] = await variant("orig153-zh", cases, false);
out["orig153 cand-en+name+原文叫法"] = await variant("orig153-both", cases, "both");
out["orig40 cand-en+name+原文叫法"] = await variant("orig40-both", sample, "both");
for (const lang of ["es", "ko", "th", "de"]) {
  const items = tr.filter((t) => t.lang === lang && byId.has(t.id)).map((t) => ({ id: t.id, text: t.question, label: byId.get(t.id)!.label }));
  out[`${lang} cand-en+name+原文叫法`] = await variant(`${lang}-both`, items, "both");
}
void NO_ONTOLOGY;
writeJson("summary-a-cand-en.json", out);
console.log(JSON.stringify(out, (k, v) => (k === "cost" ? { p50: v.p50, p95: v.p95, tokensAvg: v.tokensAvg, creditsPerCall: v.creditsPerCall } : v), 1));
process.exit(0);
