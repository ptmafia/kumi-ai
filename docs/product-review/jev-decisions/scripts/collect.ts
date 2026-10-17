// 跑一组请求并把原始答案缓存到 data/raw-<task>.jsonl（重新判分、调阈值不必再调用）；--fresh 重跑。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { jevRetry, pool, pct } from "./jev.ts";

export type Raw = { id: string; h?: string; ms: number; tokens: number; usd: number; credits: number; served?: string; stop: string; err?: string; answers: ClassifierResult["answers"] };

const dataPath = (task: string) => new URL(`../results/raw-${task}.jsonl`, import.meta.url).pathname;

export async function collect(task: string, items: { id: string; ctx: ClassifierContext }[], o: { concurrency?: number } = {}): Promise<Map<string, Raw>> {
  const path = dataPath(task);
  const cached = new Map<string, Raw>();
  if (existsSync(path) && !process.argv.includes("--fresh"))
    for (const l of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
      const r = JSON.parse(l) as Raw;
      if (r.stop === "stop") cached.set(r.id, r);
    }
  // 请求内容变了（改了标注集或提示）就重跑那一条
  const digest = (c: ClassifierContext) => createHash("sha256").update(JSON.stringify(c)).digest("hex").slice(0, 16);
  for (const x of items) if (cached.has(x.id) && cached.get(x.id)!.h !== digest(x.ctx)) cached.delete(x.id);
  const todo = items.filter((x) => !cached.has(x.id));
  if (todo.length) {
    // 先热身一次（建连不算进延迟）
    await jevRetry(todo[0].ctx);
    await pool(todo, o.concurrency ?? 3, async (x) => {
      const c = await jevRetry(x.ctx);
      cached.set(x.id, { id: x.id, h: digest(x.ctx), ms: Math.round(c.ms), tokens: c.inputTokens, usd: c.usd, credits: c.credits, served: c.servedModel, stop: c.result.stopReason, ...(c.result.errorMessage ? { err: c.result.errorMessage.slice(0, 300) } : {}), answers: c.result.answers });
    });
    writeFileSync(path, items.map((x) => cached.get(x.id)).filter(Boolean).map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  // 请求体也留一份（稳定性复测 stability.ts 用；不含任何凭据）
  writeFileSync(path.replace("/raw-", "/ctx-"), items.map((x) => JSON.stringify({ id: x.id, ctx: x.ctx })).join("\n") + "\n");
  return cached;
}

export function costStats(raws: Raw[]) {
  const ok = raws.filter((r) => r.stop === "stop");
  const ms = ok.map((r) => r.ms);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  return {
    n: raws.length,
    errors: raws.length - ok.length,
    served: [...new Set(ok.map((r) => r.served))].join(","),
    p50: pct(ms, 50),
    p95: pct(ms, 95),
    max: Math.max(...ms),
    within300: ok.length ? ok.filter((r) => r.ms < 300).length / ok.length : 0,
    tokensAvg: Math.round(avg(ok.map((r) => r.tokens))),
    usdPerCall: avg(ok.map((r) => r.usd)),
    creditsPerCall: avg(ok.map((r) => r.credits)),
  };
}

export const fmtPct = (x: number) => `${(x * 100).toFixed(1)}%`;
export function writeJson(name: string, v: unknown) {
  writeFileSync(new URL(`../results/${name}`, import.meta.url).pathname, JSON.stringify(v, null, 1) + "\n");
}
