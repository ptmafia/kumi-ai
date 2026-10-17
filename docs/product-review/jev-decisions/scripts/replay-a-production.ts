// a 项的接入复核（不调用 Jev）：用评估缓存的 Jev 答案（results/raw-a-v2.jsonl），按**接入后的线上逻辑**（server/ontology/ontology-pick.ts）重放 153 条：
//   1. 线上 ontologyPickPrompt 对评估目录给出的请求，与评估 v2 的请求逐字节相同（按请求摘要比）——缓存的答案就是线上会拿到的答案；
//   2. 对比几种「什么时候不问」的门：名称说中（sceneNamed，接入用的）/ 得分 ≥ 3（R9 原文）/ 总是问；
//   3. 关键词一侧按线上的 candidateScenes（泛指「大促」时补上同类场景）算，与评估里的 keywordOntologyPick 各报一次。
// 用法：npx tsx docs/product-review/jev-decisions/scripts/replay-a-production.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { rankCatalog, relevantScenarios } from "../../../../server/ontology/summary.ts";
import { withZhTerms } from "../../../../shared/ontology/term-dictionary.ts";
import { candidateScenes } from "../../../../server/ontology/scene-ask.ts";
import { readOntologyPick, keywordOntologyPick, type OntologyPick } from "../../../../server/engine/durable/classifier.ts";
import { ontologyPickPrompt, pickCandidates, relevantFromPick, shouldPick, PICK_THRESHOLDS } from "../../../../server/ontology/ontology-pick.ts";
import { catalog, CASES_A } from "./data-a-ontology.ts";

const entries0 = catalog();
const cases = CASES_A.map(([text, label, src], i) => ({ id: `a${String(i).padStart(3, "0")}`, text, label, src }));
const raws = new Map<string, { h: string; answers: any }>();
for (const l of readFileSync(new URL("../results/raw-a-v2.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(l);
  raws.set(r.id, r);
}
const digest = (c: unknown) => createHash("sha256").update(JSON.stringify(c)).digest("hex").slice(0, 16);

type Alt = { kind: "one"; slug: string } | { kind: "ask"; slugs: string[] } | { kind: "none" };
const alts = (label: string): Alt[] => label.split("|").map((a) => (a === "none" ? { kind: "none" } : a.startsWith("one:") ? { kind: "one", slug: a.slice(4) } : { kind: "ask", slugs: a.slice(4).split(",") }));
const matches = (d: OntologyPick, a: Alt) =>
  d.kind === a.kind && (a.kind === "one" ? (d as { slug: string }).slug === a.slug : a.kind === "ask" ? a.slugs.every((s) => (d as { slugs: string[] }).slugs.includes(s)) && (d as { slugs: string[] }).slugs.length - a.slugs.length <= 1 : true);
const correct = (d: OntologyPick, label: string) => alts(label).some((a) => matches(d, a));
const wrongPick = (d: OntologyPick, label: string) => d.kind === "one" && !alts(label).some((a) => a.kind === "one" && a.slug === d.slug);
const asPick = (rel: { slug: string }[]): OntologyPick => (!rel.length ? { kind: "none" } : rel.length === 1 ? { kind: "one", slug: rel[0].slug } : { kind: "ask", slugs: rel.map((e) => e.slug) });

// 1. 请求逐字节相同（候选按评估的目录顺序时）
let same = 0;
for (const c of cases) if (digest(ontologyPickPrompt(c.text, entries0)) === raws.get(c.id)?.h) same++;

type Gate = "named" | "score3" | "always";
// 拿不准时：handoff = 交给主模型（线上现行，不计对错、单列条数）；keyword = 退回关键词（早先的做法，对照用）
function run(gate: Gate, expand: boolean, unsure: "handoff" | "keyword" = "handoff") {
  let ok = 0, wrong = 0, asked = 0, applied = 0, handoff = 0;
  const realIds = cases.filter((c) => c.src.startsWith("real"));
  let okReal = 0;
  for (const c of cases) {
    const entries = rankCatalog(entries0, { userText: withZhTerms(c.text) });
    const relevant = relevantScenarios(entries);
    const cat = { entries, relevant, scopes: new Map(), pick: undefined as { applied?: boolean } | undefined };
    const named = shouldPick(relevant, c.text);
    const ask = gate === "always" || (gate === "named" ? named : !(relevant.length === 1 && relevant[0].score >= 3));
    if (ask) {
      asked++;
      const r = raws.get(c.id)!;
      const d = readOntologyPick({ stopReason: "stop", answers: r.answers } as never, PICK_THRESHOLDS);
      const next = relevantFromPick(d, pickCandidates(entries));
      if (next) {
        cat.relevant = next;
        cat.pick = { applied: true };
        applied++;
      } else if (unsure === "handoff") {
        handoff++;
        continue;
      }
    }
    const finalRel = expand ? candidateScenes({ ontologyCatalog: cat as never, userText: c.text }) : cat.relevant;
    const d = asPick(finalRel);
    const good = correct(d, c.label);
    if (good) ok++;
    if (good && c.src.startsWith("real")) okReal++;
    if (wrongPick(d, c.label)) wrong++;
    // --list：列出接入配置（名称说中才不问 + candidateScenes）答错的
    if (!good && gate === "named" && expand && process.argv.includes("--list"))
      console.error(`${c.id} ${c.src.startsWith("real") ? "真实" : "补写"} 「${c.text}」 标注 ${c.label} → ${d.kind === "one" ? `one:${d.slug}` : d.kind === "ask" ? `ask:${d.slugs.join(",")}` : "none"}${!ask ? "（没问 Jev）" : cat.pick ? "（Jev）" : "（Jev 拿不准，关键词）"}${wrongPick(d, c.label) ? " 选错" : ""}`);
  }
  return { acc: +(ok / cases.length * 100).toFixed(1), accReal: +(okReal / realIds.length * 100).toFixed(1), wrong, asked, applied, handoff, accOfDecided: +(ok / (cases.length - handoff) * 100).toFixed(1) };
}

const kwEval = cases.map((c) => keywordOntologyPick(entries0, c.text));
const summary = {
  n: cases.length,
  promptIdenticalToEvalV2: `${same}/${cases.length}`,
  keywordEval: { acc: +(kwEval.filter((d, i) => correct(d, cases[i].label)).length / cases.length * 100).toFixed(1), wrong: kwEval.filter((d, i) => wrongPick(d, cases[i].label)).length },
  keywordProduction: (() => {
    let ok = 0, wrong = 0;
    for (const c of cases) {
      const entries = rankCatalog(entries0, { userText: withZhTerms(c.text) });
      const d = asPick(candidateScenes({ ontologyCatalog: { entries, relevant: relevantScenarios(entries), scopes: new Map() } as never, userText: c.text }));
      if (correct(d, c.label)) ok++;
      if (wrongPick(d, c.label)) wrong++;
    }
    return { acc: +(ok / cases.length * 100).toFixed(1), wrong };
  })(),
  jev: {
    "gate=named（接入用，拿不准交给主模型）": { relevantOnly: run("named", false), withCandidateScenes: run("named", true) },
    "gate=named，拿不准退回关键词（早先的做法）": { withCandidateScenes: run("named", true, "keyword") },
    "gate=score>=3": { relevantOnly: run("score3", false), withCandidateScenes: run("score3", true) },
    "gate=always": { relevantOnly: run("always", false), withCandidateScenes: run("always", true) },
  },
};
console.log(JSON.stringify(summary, null, 1));
