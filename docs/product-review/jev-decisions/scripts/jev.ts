// Jev 决策评估的公共部分：取 key（进程内解密，不打印 / 不落盘）、调用、计时、成本。
// 运行前提：JEV_DB 指向 3008 库的只读副本（sqlite3 .backup 出来的）；JEV_KEYFILE 指向 3008 的 data/.encryption-key（只读）。
// 只做评估，不接入运行路径。
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import type { ClassifierContext, ClassifierModel, ClassifierApi, ClassifierResult } from "@earendil-works/pi-ai";
import { classify } from "@earendil-works/pi-ai/api/typesafe-system-one";
import { usdToCredits } from "../../../../server/engine/durable/classifier.ts";

export const DB_PATH = process.env.JEV_DB || "/tmp/jev-eval/kumi.sqlite";

let apiKey: string | undefined;
/** 用服务端自己的 decrypt（server/store.ts）解出 openrouter 连接的 key；只留在内存里 */
export async function openrouterKey(): Promise<string> {
  if (apiKey) return apiKey;
  const keyFile = process.env.JEV_KEYFILE || "/Users/nathan/Downloads/pi-agent-studio-local/data/.encryption-key";
  process.env.KUMI_ENCRYPTION_KEY = readFileSync(keyFile).toString("base64");
  process.env.DATA_DIR = process.env.DATA_DIR || "/tmp/jev-eval";
  const { decrypt } = await import("../../../../server/store.ts");
  delete process.env.KUMI_ENCRYPTION_KEY;
  const db = new Database(DB_PATH, { readonly: true });
  const rows = db.prepare("select id, config, secret from asset_providers where secret is not null").all() as { id: string; config: string; secret: string }[];
  db.close();
  for (const r of rows) {
    const c = JSON.parse(r.config);
    if (c.protocol !== "openrouter" || c.model !== "~deepseek/deepseek-flash-latest") continue;
    try {
      const k = decrypt(r.secret);
      if (k) return (apiKey = k);
    } catch {
      /* 换过主密钥的旧连接：跳过 */
    }
  }
  throw new Error("no decryptable openrouter connection");
}

export const JEV_ID = process.env.JEV_MODEL || "~typesafe/jev-latest";
export const JEV_PRICE_IN = 0.042; // 美元 / 百万输入 tokens（pi-ai 目录价；输出免费）

export function jevModel(id = JEV_ID): ClassifierModel<ClassifierApi> {
  return {
    type: "classifier",
    id,
    name: id,
    api: "typesafe-system-one",
    provider: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    input: ["text"],
    cost: { input: JEV_PRICE_IN, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32000,
  } as unknown as ClassifierModel<ClassifierApi>;
}

export type Call = { result: ClassifierResult; ms: number; servedModel?: string; inputTokens: number; usd: number; credits: number };

/** 调一次；记录服务端实际回的 model 字段（不记录请求头） */
export async function jev(context: ClassifierContext, o: { model?: string; timeoutMs?: number } = {}): Promise<Call> {
  const key = await openrouterKey();
  let servedModel: string | undefined;
  const fetchSpy: typeof fetch = async (url, init) => {
    const res = await fetch(url, init);
    try {
      const body = await res.clone().json();
      servedModel = body?.model;
    } catch {}
    return res;
  };
  const t0 = performance.now();
  const result = await classify(jevModel(o.model), context, { apiKey: key, maxRetries: 0, timeoutMs: o.timeoutMs ?? 10000, fetch: fetchSpy });
  const ms = performance.now() - t0;
  const inputTokens = result.usage?.input ?? 0;
  const usd = result.usage?.cost.total ?? 0;
  if (result.errorMessage) result.errorMessage = result.errorMessage.replaceAll(key, "***");
  return { result, ms, servedModel, inputTokens, usd, credits: usdToCredits(usd) };
}

/** 并发池 */
export async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/** 撞 429 / 额度 / 5xx 时等约 1 分钟再试（最多 5 次）；延迟只记最后一次成功的那次 */
export async function jevRetry(context: ClassifierContext, o: { model?: string } = {}): Promise<Call> {
  for (let attempt = 0; ; attempt++) {
    const c = await jev(context, o);
    const err = c.result.errorMessage || "";
    if (c.result.stopReason === "stop" || attempt >= 5 || !/429|rate|quota|credit|402|5\d\d|timed out/i.test(err)) return c;
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

export const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
