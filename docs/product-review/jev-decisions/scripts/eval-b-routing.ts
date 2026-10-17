// b. 智能路由：fast / normal / deep。对照「现在」（recognizeFastQuestion 认出 → 快速通道，其余一律 effort none）与一个关键词规则。
// Jev 同一次请求问两题：route（三选一）与 deep（bool：要不要多想）。实际接法只让 Jev 决定「要不要升档」，快速通道仍由确定规则认。
import "./env.ts";
import type { ClassifierContext } from "@earendil-works/pi-ai";
import { recognizeFastQuestion } from "../../../../shared/fast-answer.ts";
import { CASES_B, HOLDOUT_B, FAST_CATALOG } from "./data-b-routing.ts";
import { collect, costStats, fmtPct, writeJson } from "./collect.ts";


const main = CASES_B.map(([text, label, src], i) => ({ id: `b${String(i).padStart(3, "0")}`, text, label, src }));
const holdout = HOLDOUT_B.map(([text, label, src], i) => ({ id: `bh${String(i).padStart(3, "0")}`, text, label, src }));
const all = [...main, ...holdout];

const ctxOf = (message: string): ClassifierContext => ({
  state: { message: message.slice(0, 500) },
  questions: {
    route: {
      type: "choice",
      instructions:
        "A marketing analytics assistant must decide how much thinking this request needs before it starts working. It can query ad, shop and web data, make tables and charts, write copy, and change campaigns after the user confirms.",
      criteria: {
        fast: "A plain lookup of one metric for one common period (today, yesterday, last week, this month, last N days), optionally for one channel; nothing else is asked",
        normal: "A routine request done in a few straightforward steps: a table, breakdown, ranking or trend; one scenario lookup; a definition; short copywriting or translation; a single campaign change",
        deep: "Needs planning and judgement: open-ended diagnosis (why, what to watch, how are we doing overall), comparing periods or items and drawing conclusions about which are higher or lower, totals on incomplete data, comparing sources for value, plans/briefs/schedules, building a model, app or integration workflow, or bulk changes chosen by a condition",
      },
    },
    deep: {
      type: "bool",
      instructions: "Would a careful analyst need to plan several steps and reason about the results before answering this request well?",
      criteria: { true: "Needs multi-step planning and judgement", false: "Routine; can be done directly" },
    },
  },
});

const DEEP_RULE = /为什么|原因|怎么回事|要注意|怎么样|咋样|如何|表现|复盘|方案|brief|排一下|建议|该加|该停|合不合适|怎么分配|问题出在|对比.*(说说|点评|哪几天|差别|差多少|告诉我)|哪几天|全部暂停|都暂停|都停|搭|建一|做个看板|表单|\bwhy\b|review|比べて/i;
const current = (t: string) => (recognizeFastQuestion(t, FAST_CATALOG).ok ? "fast" : "normal");
const rule = (t: string) => (current(t) === "fast" ? "fast" : DEEP_RULE.test(t) ? "deep" : "normal");

const raws = await collect("b", all.map((c) => ({ id: c.id, ctx: ctxOf(c.text) })));
type Ans = { route: { choice: string; probabilities: Record<string, number> }; deep: { probability: number } };
const ans = (id: string) => raws.get(id)!.answers as unknown as Ans;

function evaluate(cases: typeof main, decide: (c: (typeof main)[number]) => string) {
  const conf: Record<string, Record<string, number>> = {};
  let ok = 0, deepTp = 0, deepFp = 0, deepFn = 0, harmful = 0;
  for (const c of cases) {
    const d = decide(c);
    (conf[c.label] ??= {})[d] = (conf[c.label][d] ?? 0) + 1;
    if (d === c.label) ok++;
    if (d === "deep" && c.label === "deep") deepTp++;
    if (d === "deep" && c.label !== "deep") deepFp++;
    if (d !== "deep" && c.label === "deep") deepFn++;
    // 有害的错：该多想的被送进快速通道
    if (c.label === "deep" && d === "fast") harmful++;
  }
  return { acc: fmtPct(ok / cases.length), deepPrecision: fmtPct(deepTp / (deepTp + deepFp || 1)), deepRecall: fmtPct(deepTp / (deepTp + deepFn || 1)), deepFalseAlarms: deepFp, harmful, confusion: conf };
}

function suite(cases: typeof main) {
  const out: Record<string, unknown> = {
    n: cases.length,
    real: cases.filter((c) => c.src.startsWith("real")).length,
    labels: Object.fromEntries(["fast", "normal", "deep"].map((l) => [l, cases.filter((c) => c.label === l).length])),
    current_fastRules_noDeep: evaluate(cases, (c) => current(c.text)),
    keywordRule: evaluate(cases, (c) => rule(c.text)),
    jev_route3way: evaluate(cases, (c) => ans(c.id).route.choice),
  };
  // 实际接法：快速通道仍由规则认；其余按 Jev 的 deep 概率决定升不升档
  for (const t of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) {
    out[`rulesFast+jevRoute_deep>=${t}`] = evaluate(cases, (c) => (current(c.text) === "fast" ? "fast" : (ans(c.id).route.probabilities.deep ?? 0) >= t ? "deep" : "normal"));
    out[`rulesFast+jevBool>=${t}`] = evaluate(cases, (c) => (current(c.text) === "fast" ? "fast" : ans(c.id).deep.probability >= t ? "deep" : "normal"));
  }
  return out;
}
const summary = { cost: costStats([...raws.values()]), main: suite(main), holdout: suite(holdout) };
writeJson("summary-b.json", summary);
writeJson(
  "result-b.json",
  all.map((c) => ({ ...c, current: current(c.text), rule: rule(c.text), jev: ans(c.id).route.choice, pDeep: +(ans(c.id).route.probabilities.deep ?? 0).toFixed(2), pFast: +(ans(c.id).route.probabilities.fast ?? 0).toFixed(2), boolDeep: +ans(c.id).deep.probability.toFixed(2) })),
);
console.log(JSON.stringify(summary, null, 1));
process.exit(0);
