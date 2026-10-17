// c. 快速通道资格：c1 单指标问数识别（对照 recognizeFastQuestion），c2 记忆里是否定义了这句话里的说法（对照 memoryDefinitions）。
import "./env.ts";
import type { ClassifierContext } from "@earendil-works/pi-ai";
import { recognizeFastQuestion } from "../../../../shared/fast-answer.ts";
import { memoryDefinitions } from "../../../../server/engine/intent-hints.ts";
import { FAST_CATALOG } from "./data-b-routing.ts";
import { CASES_C1, C2_DEMO, C2_SMALL, DEMO_MEMORIES } from "./data-c-fast.ts";
import { collect, costStats, fmtPct, writeJson } from "./collect.ts";

function binary(rows: { label: boolean; pred: boolean }[]) {
  const tp = rows.filter((r) => r.pred && r.label).length, fp = rows.filter((r) => r.pred && !r.label).length;
  const fn = rows.filter((r) => !r.pred && r.label).length, tn = rows.filter((r) => !r.pred && !r.label).length;
  return { acc: fmtPct((tp + tn) / rows.length), precision: fmtPct(tp / (tp + fp || 1)), recall: fmtPct(tp / (tp + fn || 1)), fp, fn };
}

// ---------------------------------------------------------------- c1
const METRICS = ["spend", "clicks", "ctr", "roas", "orders", "cpa", "conversion_value", "other"];
const PERIODS = ["today", "yesterday", "this_week", "last_week", "this_month", "last_month", "last_n_days", "other"];
const c1 = CASES_C1.map(([text, label, src], i) => ({ id: `c1_${String(i).padStart(3, "0")}`, text, label, src }));
const c1ctx = (message: string): ClassifierContext => ({
  state: { message: message.slice(0, 500) },
  questions: {
    single: {
      type: "bool",
      instructions:
        "Is this message only asking for the value of ONE metric over ONE common period (today, yesterday, this/last week, this/last month, last N days), optionally for one channel, with nothing else requested — no breakdown, comparison, judgement, explanation, second metric, unit conversion or follow-up task?",
      criteria: { true: "A single-metric single-period lookup and nothing more", false: "Anything more, or not a metric lookup" },
    },
    metric: { type: "choice", instructions: "Which metric does the message ask about?", criteria: { spend: "Ad spend / cost", clicks: "Clicks", ctr: "Click-through rate", roas: "ROAS / return on ad spend", orders: "Number of orders", cpa: "Cost per acquisition", conversion_value: "Conversion value / revenue attributed", other: "Another metric or none" } },
    period: { type: "choice", instructions: "Which period does the message ask about?", criteria: { today: "Today", yesterday: "Yesterday", this_week: "This week", last_week: "Last week", this_month: "This month", last_month: "Last month", last_n_days: "The last N days", other: "Another period, several periods or none" } },
  },
});
const c1raw = await collect("c1", c1.map((c) => ({ id: c.id, ctx: c1ctx(c.text) })));
type C1A = { single: { probability: number }; metric: { choice: string }; period: { choice: string } };
const a1 = (id: string) => c1raw.get(id)!.answers as unknown as C1A;
const rec = (t: string) => recognizeFastQuestion(t, FAST_CATALOG);
const c1sum: Record<string, unknown> = {
  n: c1.length,
  real: c1.filter((c) => c.src.startsWith("real")).length,
  positives: c1.filter((c) => c.label).length,
  cost: costStats([...c1raw.values()]),
  recognizer: binary(c1.map((c) => ({ label: c.label, pred: rec(c.text).ok }))),
};
for (const t of [0.5, 0.7, 0.8, 0.9]) {
  c1sum[`jev>=${t}`] = binary(c1.map((c) => ({ label: c.label, pred: a1(c.id).single.probability >= t })));
  c1sum[`recognizer AND jev>=${t} (veto)`] = binary(c1.map((c) => ({ label: c.label, pred: rec(c.text).ok && a1(c.id).single.probability >= t })));
  c1sum[`recognizer OR jev>=${t} (extend)`] = binary(c1.map((c) => ({ label: c.label, pred: rec(c.text).ok || a1(c.id).single.probability >= t })));
}
// 槽位：正例上 Jev 选的指标 / 期间对不对（对照识别器认出的那一个；识别器没认出的按人工期望）
const EXPECT_PERIOD = (t: string) => (/今天|今日|today/i.test(t) ? "today" : /昨天|昨日|yesterday/i.test(t) ? "yesterday" : /上周|先週|last week/i.test(t) ? "last_week" : /本周|这周|this week/i.test(t) ? "this_week" : /上个?月|先月|last month/i.test(t) ? "last_month" : /本月|这个月|今月|this month/i.test(t) ? "this_month" : /最近|直近|last \d+|七天/i.test(t) ? "last_n_days" : "other");
const pos = c1.filter((c) => c.label);
c1sum.slotsOnPositives = { n: pos.length, periodCorrect: fmtPct(pos.filter((c) => a1(c.id).period.choice === EXPECT_PERIOD(c.text)).length / pos.length) };
writeJson("summary-c1.json", c1sum);
writeJson("result-c1.json", c1.map((c) => ({ ...c, recognizer: rec(c.text).ok ? "ok" : (rec(c.text) as { reason: string }).reason, pJev: +a1(c.id).single.probability.toFixed(2), metric: a1(c.id).metric.choice, period: a1(c.id).period.choice })));

// ---------------------------------------------------------------- c2
const c2 = [
  ...C2_DEMO.map(([q, label, src], i) => ({ id: `c2d_${String(i).padStart(3, "0")}`, memories: DEMO_MEMORIES, q, label, src, set: "demo" })),
  ...C2_SMALL.map(([memories, q, label, src], i) => ({ id: `c2s_${String(i).padStart(3, "0")}`, memories, q, label, src, set: "small" })),
];
const c2ctx = (memories: string[], q: string): ClassifierContext => ({
  state: { savedNotes: memories, question: q },
  questions: {
    defines: {
      type: "bool",
      instructions:
        "The assistant keeps notes about the user. Does any saved note give a custom meaning, scope, filter or formula for a word or metric that appears in the question — something the answer must follow instead of the standard definition (e.g. 'new customer means first order within 90 days', 'spend excludes TikTok')? Notes that only state preferences, formats, units, workflows, facts or past results do not count, and neither does a note that merely says a metric has its standard meaning.",
      criteria: { true: "A note redefines or scopes a term used in the question", false: "No note changes what a term in the question means" },
    },
  },
});
const c2raw = await collect("c2", c2.map((c) => ({ id: c.id, ctx: c2ctx(c.memories, c.q) })));
const p2 = (id: string) => (c2raw.get(id)!.answers.defines as { probability: number }).probability;
const kw2 = (c: (typeof c2)[number]) => memoryDefinitions(c.memories, c.q).length > 0;
const c2sum: Record<string, unknown> = {
  n: c2.length,
  real: c2.filter((c) => c.src.startsWith("real")).length,
  positives: c2.filter((c) => c.label).length,
  costDemo: costStats(c2.filter((c) => c.set === "demo").map((c) => c2raw.get(c.id)!)),
  costSmall: costStats(c2.filter((c) => c.set === "small").map((c) => c2raw.get(c.id)!)),
  memoryDefinitions: binary(c2.map((c) => ({ label: c.label, pred: kw2(c) }))),
  memoryDefinitions_demo: binary(c2.filter((c) => c.set === "demo").map((c) => ({ label: c.label, pred: kw2(c) }))),
  memoryDefinitions_small: binary(c2.filter((c) => c.set === "small").map((c) => ({ label: c.label, pred: kw2(c) }))),
};
for (const t of [0.3, 0.5, 0.7, 0.9]) {
  c2sum[`jev>=${t}`] = binary(c2.map((c) => ({ label: c.label, pred: p2(c.id) >= t })));
  c2sum[`jev>=${t}_demo`] = binary(c2.filter((c) => c.set === "demo").map((c) => ({ label: c.label, pred: p2(c.id) >= t })));
  c2sum[`jev>=${t}_small`] = binary(c2.filter((c) => c.set === "small").map((c) => ({ label: c.label, pred: p2(c.id) >= t })));
  c2sum[`regex OR jev>=${t}`] = binary(c2.map((c) => ({ label: c.label, pred: kw2(c) || p2(c.id) >= t })));
}
writeJson("summary-c2.json", c2sum);
writeJson("result-c2.json", c2.map((c) => ({ id: c.id, set: c.set, memories: c.set === "demo" ? "(demo-memories.json)" : c.memories, q: c.q, label: c.label, src: c.src, regex: kw2(c), pJev: +p2(c.id).toFixed(2) })));
console.log(JSON.stringify({ c1: c1sum, c2: c2sum }, null, 1));
process.exit(0);
