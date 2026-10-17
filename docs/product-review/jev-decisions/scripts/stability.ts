// 同一请求重复调用的稳定性：每项取前 40 条，再各调 2 次，看推荐阈值下的决定翻转率与概率的最大差。
// 另记串行（并发 1）下的延迟，排除并发排队的影响。
import "./env.ts";
import type { ClassifierContext } from "@earendil-works/pi-ai";
import { readFileSync } from "node:fs";
import { jevRetry, pct } from "./jev.ts";
import { writeJson, fmtPct } from "./collect.ts";

type Raw = { id: string; answers: Record<string, { probability?: number; probabilities?: Record<string, number>; choice?: string }> };
const load = (task: string) => new Map(readFileSync(new URL(`../results/raw-${task}.jsonl`, import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => [JSON.parse(l).id, JSON.parse(l) as Raw]));

// 重建请求要用各自脚本的 ctx：这里直接从 eval 脚本导不出来（它们有顶层副作用），所以由各 eval 脚本把请求体写进 results/ctx-<task>.jsonl
const tasks: { task: string; score: (r: Raw["answers"]) => number; th: number }[] = [
  { task: "a-v2", score: (a) => Math.max(...Object.values(a.ontology.probabilities ?? {})), th: 0.8 },
  { task: "b", score: (a) => a.route.probabilities?.deep ?? 0, th: 0.6 },
  { task: "d2", score: (a) => a.problem.probability ?? 0, th: 0.5 },
  { task: "d4", score: (a) => a.problem.probability ?? 0, th: 0.5 },
  { task: "e", score: (a) => a.risky.probability ?? 0, th: 0.2 },
];
const out: Record<string, unknown> = {};
const serialMs: number[] = [];
for (const t of tasks) {
  const ctxs = readFileSync(new URL(`../results/ctx-${t.task}.jsonl`, import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: string; ctx: ClassifierContext }).slice(0, 40);
  const base = load(t.task);
  let flips = 0, maxDiff = 0, choiceFlips = 0;
  for (const x of ctxs) {
    const s0 = t.score(base.get(x.id)!.answers);
    const c0 = Object.values(base.get(x.id)!.answers)[0]?.choice;
    for (let k = 0; k < 2; k++) {
      const c = await jevRetry(x.ctx);
      serialMs.push(c.ms);
      const s = t.score(c.result.answers as never);
      maxDiff = Math.max(maxDiff, Math.abs(s - s0));
      if (s >= t.th !== s0 >= t.th) flips++;
      const ch = (Object.values(c.result.answers)[0] as { choice?: string })?.choice;
      if (c0 && ch !== c0) choiceFlips++;
    }
  }
  out[t.task] = { n: ctxs.length, repeats: 2, threshold: t.th, decisionFlipRate: fmtPct(flips / (ctxs.length * 2)), choiceFlipRate: fmtPct(choiceFlips / (ctxs.length * 2)), maxProbDiff: +maxDiff.toFixed(3) };
}
out.serialLatency = { n: serialMs.length, p50: Math.round(pct(serialMs, 50)), p95: Math.round(pct(serialMs, 95)), under300: fmtPct(serialMs.filter((m) => m < 300).length / serialMs.length) };
writeJson("summary-stability.json", out);
console.log(JSON.stringify(out, null, 1));
process.exit(0);
