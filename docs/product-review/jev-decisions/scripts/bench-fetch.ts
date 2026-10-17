// 接入后的延迟拆解：同一个本体选择请求（线上 ontologyPickPrompt，3 个真实场景），交替用两种出站各调 N 次（串行）：
//   global：Node 自带 fetch（评估时的做法，连接复用）；llm：服务端的 llmFetch（safeFetch，线上接入用的出站，每次校验 DNS / 私网）。
//   BENCH_GAP_MS：两次调用之间空闲多久（线上两条消息之间通常远超 Node 默认 5 秒的空闲连接保留，量冷连接用 6000）；
//   BENCH_AGENT=keepalive：llmFetch 用意图判断专用的长连接（intentAgent）。
// 用法：JEV_DB=<库副本> JEV_KEYFILE=<副本的 .encryption-key> npx tsx docs/product-review/jev-decisions/scripts/bench-fetch.ts [N]
import "./env.ts";
import { classify } from "@earendil-works/pi-ai/api/typesafe-system-one";
import { openrouterKey, jevModel, pct } from "./jev.ts";
import { ontologyPickPrompt } from "../../../../server/ontology/ontology-pick.ts";
import { llmFetch } from "../../../../server/network.ts";

const N = Number(process.argv[2] || 15);
const cands = [
  { slug: "double11", title: "双 11 投放", description: "2025 年双 11 大促（11/1–11/11）的广告投放复盘。", terms: [["双 11", 2], ["大促", 2], ["花费", 1], ["ROAS", 1]] as [string, number][] },
  { slug: "promo618", title: "618 投放", description: "2026 年 618 大促的广告投放复盘。", terms: [["618", 2], ["年中大促", 2], ["花费", 1]] as [string, number][] },
  { slug: "points", title: "会员积分", description: "会员积分的获得与兑换、各等级会员的订单金额。", terms: [["积分兑换量", 2], ["会员", 1]] as [string, number][] },
];
const ctx = ontologyPickPrompt("去年光棍节前后的投放花了多少", cands);
const key = await openrouterKey();
const model = jevModel(process.env.JEV_MODEL || "typesafe/jev-1.14");
const out: Record<string, number[]> = { global: [], llm: [] };
const gap = Number(process.env.BENCH_GAP_MS || 0);
const agent = process.env.BENCH_AGENT === "keepalive" ? (await import("../../../../server/engine/intent-classifier.ts")).intentAgent : undefined;
const llm = ((u: string, init: RequestInit) => llmFetch(u, { ...(init as object), ...(agent ? { agent } : {}) } as never)) as typeof fetch;
for (let i = 0; i < N; i++)
  for (const [name, f] of [["global", fetch], ["llm", llm]] as const) {
    if (gap) await new Promise((r) => setTimeout(r, gap));
    const t0 = performance.now();
    const r = await classify(model, ctx, { apiKey: key, maxRetries: 0, timeoutMs: 5000, fetch: f });
    const ms = performance.now() - t0;
    if (r.stopReason === "stop") out[name].push(ms);
    else console.error(name, "失败", (r.errorMessage ?? "").split(key).join("***").slice(0, 200));
  }
for (const [k, xs] of Object.entries(out)) console.log(k, JSON.stringify({ n: xs.length, p50: Math.round(pct(xs, 50)), p95: Math.round(pct(xs, 95)), min: Math.round(Math.min(...xs)), max: Math.round(Math.max(...xs)) }));
process.exit(0);
