// 提交时那一次意图判断（ontology_pick + intent 合问）的时延对照（计划 WP16：稳定性里 600ms 预算线上约四成超时）。
// 同一句话、同一请求体，交替走两条路：plain = pi-ai 自带 fetch；server = 线上的 llmFetch + 意图判断长连接池（intentAgent，server/engine/intent-classifier.ts）。
// 每次之间随机停 1–6 秒（像两条消息之间），看 P50 / P90 / 超过 600ms 的比例。Key 用 with-backup-key.ts 进程内解出。
// 用法：DATA_DIR=<3008 库只读副本> npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/bench-pick-latency.ts [--n 40]
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { ontologyPickPrompt } from "../../engine/decide/kinds/ontology-pick.ts";
import { intentPrompt } from "../../engine/decide/kinds/intent.ts";
import { groupRequests } from "../../engine/decide/request.ts";
import { intentAgent, intentModel } from "../../engine/intent-classifier.ts";
import { llmFetch } from "../../network.ts";
import { pickCandidatesFor } from "./run-decide.ts";

const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error("要在环境变量 OPENROUTER_API_KEY 里放评估用的 OpenRouter Key（用 with-backup-key.ts 跑）");
const i = process.argv.indexOf("--n");
const n = i >= 0 ? Number(process.argv[i + 1]) : 40;
const text = "연중 세일 때 Meta 광고비는 얼마였어?";
const [g] = groupRequests([{ kind: "ontology_pick", ctx: ontologyPickPrompt(text, pickCandidatesFor(true)) }, { kind: "intent", ctx: intentPrompt(text) }], { merge: true });
const ctx: ClassifierContext = g.ctx;
const { classify } = await import("@earendil-works/pi-ai/api/typesafe-system-one");
const model = { ...intentModel(), api: "typesafe-system-one" } as never;
const server = ((u: string, init: RequestInit) => llmFetch(u, { ...(init as object), agent: intentAgent })) as typeof fetch;
const ms: Record<string, number[]> = { plain: [], server: [] };
for (let k = 0; k < n; k++) {
  for (const way of k % 2 ? (["server", "plain"] as const) : (["plain", "server"] as const)) {
    const t0 = performance.now();
    const r = (await classify(model, ctx, { apiKey: key, maxRetries: 0, timeoutMs: 10000, ...(way === "server" ? { fetch: server } : {}) } as never)) as ClassifierResult;
    if (r.stopReason === "stop") ms[way].push(performance.now() - t0);
    await new Promise((x) => setTimeout(x, 1000 + Math.random() * 5000));
  }
}
const q = (xs: number[], p: number) => Math.round([...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))] ?? NaN);
for (const [way, xs] of Object.entries(ms)) console.log(`${way}: n=${xs.length} p50 ${q(xs, 0.5)} p75 ${q(xs, 0.75)} p90 ${q(xs, 0.9)} max ${q(xs, 1)} >600ms ${xs.filter((x) => x > 600).length}`);
