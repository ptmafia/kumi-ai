// deepeval（官方 TypeScript SDK）在服务端进程内运行（docs/superpowers/specs/2026-10-07-agent-eval-design.md §2）：
// 评判模型直接用工作空间的模型连接；没有模型连接时评估不可用（引导去添加模型）。deepeval 的遥测、读 .env、写缓存全部关掉。
import { join } from "node:path";
import { dataDir, fail, now, resource, resourceSecret, type Context } from "../store";
import { modelFor, streamOptionsFor } from "../runtime";
import { meteredStream, type MeterInput } from "../billing/meter.ts";
import { canStartWithProvider } from "../billing/credits.ts";
import { llmFetch } from "../network";
import { msg, translate } from "../../shared/i18n/index.ts";
import type { Resource } from "../../shared/types";

// 必须在第一次 import deepeval 之前设置：它在模块加载时读取这些开关
process.env.DEEPEVAL_TELEMETRY_OPT_OUT = "YES";
process.env.DEEPEVAL_DISABLE_DOTENV = "1";
process.env.DEEPEVAL_CACHE_FOLDER ??= join(dataDir, "deepeval");
process.env.ERROR_REPORTING = "NO";

type DeepEval = {
  base: typeof import("deepeval/models");
  metrics: typeof import("deepeval/metrics");
  testCase: typeof import("deepeval/test-case");
};
let loaded: Promise<DeepEval> | undefined;
/** 按需加载（不评估就不加载这个较大的依赖） */
export function deepeval(): Promise<DeepEval> {
  loaded ??= Promise.all([import("deepeval/models"), import("deepeval/metrics"), import("deepeval/test-case")]).then(([base, metrics, testCase]) => ({ base, metrics, testCase }));
  return loaded;
}

/** zod 4 schema（deepeval 自带的那份 zod）→ JSON Schema */
type ZodLike = { parse(v: unknown): unknown; toJSONSchema?: () => unknown };
const jsonSchemaOf = (schema: ZodLike): unknown => (typeof schema.toJSONSchema === "function" ? schema.toJSONSchema() : {});

/** 模型回复里取出 JSON：去掉代码块围栏；否则取第一个 { 到最后一个 } */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced ? fenced[1] : text;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("回复里没有 JSON");
    return JSON.parse(body.slice(start, end + 1));
  }
}

/** 按 JSON Schema 生成确定的合法结果：只给测试用的假评判模型（产品里没有模型连接时评估不可用，引导去添加模型） */
export function demoValue(schema: any, root: any = schema): unknown {
  if (!schema || typeof schema !== "object") return null;
  if (schema.$ref) return demoValue(resolveRef(root, schema.$ref), root);
  for (const k of ["anyOf", "oneOf"]) if (Array.isArray(schema[k])) return demoValue(schema[k].find((o: any) => o?.type !== "null") ?? schema[k][0], root);
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  switch (schema.type) {
    case "object":
      return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, demoValue(v, root)]));
    case "array":
      return [];
    case "string":
      return "yes";
    case "integer":
    case "number":
      return typeof schema.maximum === "number" ? schema.maximum : 1;
    case "boolean":
      return true;
    default:
      return null;
  }
}
function resolveRef(root: any, ref: string): any {
  const name = ref.split("/").pop()!;
  return root?.$defs?.[name] ?? root?.definitions?.[name];
}


/** 一次补全：返回文本 */
export type Completer = (prompt: string, jsonSchema: unknown | undefined) => Promise<string>;

const JUDGE_SYSTEM =
  "You are a strict, fair evaluator used by an LLM evaluation framework. Follow the instructions in the user message exactly. " +
  "When a JSON schema is given, reply with ONLY one JSON object that validates against it — no prose, no code fences.";

/**
 * 评判调用的时限与重试（2026-10-10 修：此前走 safeFetch 的非流式模式，整次请求 60 秒总时限，
 * 思考型评判模型（如 gemini-2.5-flash）流式输出超过 60 秒就被拦腰截断，只留下一句「aborted」）：
 *   - 出站走 llmFetch：只限连接（LLM_CONNECT_TIMEOUT_MS）与流式空闲（LLM_IDLE_TIMEOUT_MS），没有总时限；
 *   - 每次调用的总时限 EVAL_JUDGE_TIMEOUT_MS（默认 180 秒），到时报「评判超时（N 秒）」，不重试；
 *   - 回复达到最大输出长度报「评判模型的回复被截断（超过 N tokens 上限）」，不重试（同样的提示词还会截断）；
 *   - 连接中断、5xx、429 等临时错误自己重试 JUDGE_RETRIES 次，仍失败报「评判模型调用重试 N 次仍失败：原因」；
 *     4xx（Key 无效、模型不存在、请求被拒）原样报错，不重试。
 */
export const JUDGE_MAX_TOKENS = 4096;
export const JUDGE_RETRIES = 2;
export const judgeTimeoutMs = (): number => {
  const v = Number(process.env.EVAL_JUDGE_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : 180_000;
};
const retryBackoffMs = (): number => {
  const v = Number(process.env.EVAL_JUDGE_RETRY_BACKOFF_MS);
  return Number.isFinite(v) && v >= 0 ? v : 2000;
};
export const JUDGE_TIMEOUT_ERROR = msg("评判超时（{seconds} 秒）");
export const JUDGE_TRUNCATED_ERROR = msg("评判模型的回复被截断（超过 {tokens} tokens 上限）");
export const JUDGE_RETRIES_ERROR = msg("评判模型调用重试 {n} 次仍失败：{error}");
export const JUDGE_CONNECTION_LOST = msg("连接中断");
export const JUDGE_CALL_FAILED = msg("评判模型调用失败");

/** 上游原始报错 → 是否值得重试、展示用的原因（连接被掐断时 Node 只给一句 aborted / terminated） */
function classify(message: string): { retry: boolean; reason: string } {
  const text = message.trim() || JUDGE_CALL_FAILED;
  if (/^(aborted|terminated|socket hang up|other side closed)$|^Connection error\.?$|ECONNRESET|EPIPE|premature close|Stream ended without finish_reason/i.test(text))
    return { retry: true, reason: JUDGE_CONNECTION_LOST };
  const status = /^(\d{3})\b/.exec(text)?.[1];
  if (status) return { retry: status === "408" || status === "409" || status === "429" || status.startsWith("5"), reason: text };
  // 连不上、没收到响应头（连接时限）、流式空闲超时：临时问题，重试
  return { retry: true, reason: text };
}

/** 用模型连接补全（与会话标题生成同一套调用方式；私网保护照旧） */
/** meter：评判的计量（计费 B2）——source = eval，sourceRef = 评估任务 id；不给时记在 ctx 的人名下、没有 sourceRef */
export async function providerCompleter(ctx: Context, providerId: string, modelId: string, meter?: Omit<MeterInput, "usage" | "providerId" | "model" | "managed">): Promise<Completer> {
  const provider = (await resource({ ...ctx, trusted: true }, providerId, "provider")) as Resource;
  const apiKey = await resourceSecret({ ...ctx, trusted: true }, provider.id);
  if (!apiKey && provider.data.protocol !== "builtin" && provider.data.protocol !== "kumi") fail(400, "评判用的模型连接没有 API Key");
  // 积分（计费 B3）：评判用 Kumi 模型且积分用完 → 402 credits_exhausted（评估任务记「积分已用完」并跳过剩下的用例，evals/service.ts）
  await canStartWithProvider(ctx, provider, modelId);
  const model = modelFor(provider, modelId || "", JUDGE_MAX_TOKENS);
  const once = async (text: string) => {
    const timeoutMs = judgeTimeoutMs();
    const signal = AbortSignal.timeout(timeoutMs);
    const result = await meteredStream(provider, meter ?? { workspaceId: ctx.workspaceId, userId: ctx.userId, source: "eval" })(
      model as any,
      { systemPrompt: JUDGE_SYSTEM, messages: [{ role: "user", content: text, timestamp: now() }] },
      // 重试由下面自己做（SDK 只重试拿到响应头之前的错误，流到一半断开不管），SDK 不再叠加重试
      { apiKey, maxTokens: JUDGE_MAX_TOKENS, signal, fetch: llmFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 0 },
    ).result();
    if (signal.aborted) return { error: translate("zh", JUDGE_TIMEOUT_ERROR, { seconds: Math.round(timeoutMs / 1000) }), retry: false };
    if (result.stopReason === "error" || result.stopReason === "aborted") return { error: result.errorMessage || "", retry: true };
    if (result.stopReason === "length") return { error: translate("zh", JUDGE_TRUNCATED_ERROR, { tokens: JUDGE_MAX_TOKENS }), retry: false };
    return {
      text: result.content
        .filter((c: { type: string }) => c.type === "text")
        .map((c: { type: string; text?: string }) => c.text ?? "")
        .join(""),
    };
  };
  return async (prompt, jsonSchema) => {
    const text = jsonSchema ? `${prompt}\n\nJSON schema of the reply:\n${JSON.stringify(jsonSchema)}` : prompt;
    for (let attempt = 0; ; attempt++) {
      const r = await once(text);
      if (r.text !== undefined) return r.text;
      if (!r.retry) throw new Error(r.error);
      const { retry, reason } = classify(r.error!);
      if (!retry) throw new Error(reason);
      if (attempt >= JUDGE_RETRIES) throw new Error(translate("zh", JUDGE_RETRIES_ERROR, { n: JUDGE_RETRIES, error: reason }));
      await new Promise((res) => setTimeout(res, retryBackoffMs() * (attempt + 1)));
    }
  };
}

/** 测试用的假评判：按 schema 生成合法结果 */
export const fakeCompleter: Completer = async (_prompt, jsonSchema) => (jsonSchema ? JSON.stringify(demoValue(jsonSchema)) : "ok");

/**
 * deepeval 的评判模型：generate(prompt, schema) → { output, cost }。schema 给了就要求 JSON 并校验，不合格带错误再要一次。
 * calls 记调用次数（结果里展示，也便于排查费用）。
 */
export async function makeJudge(complete: Completer, name: string) {
  const { base } = await deepeval();
  class KumiJudge extends base.DeepEvalBaseLLM {
    calls = 0;
    constructor() {
      super(name);
    }
    getModelName() {
      return name;
    }
    async generate<T = string>(prompt: string, schema?: ZodLike): Promise<{ output: T; cost: number | null }> {
      this.calls++;
      if (!schema) return { output: (await complete(prompt, undefined)) as T, cost: null };
      const js = jsonSchemaOf(schema);
      const text = await complete(prompt, js);
      try {
        return { output: schema.parse(extractJson(text)) as T, cost: null };
      } catch (e) {
        this.calls++;
        const retry = await complete(`${prompt}\n\nYour previous reply could not be used (${String((e as Error).message).slice(0, 300)}). Reply with ONLY one JSON object that matches the schema.`, js);
        try {
          return { output: schema.parse(extractJson(retry)) as T, cost: null };
        } catch (e2) {
          throw new Error(`评判模型的回复不是要求的 JSON：${String((e2 as Error).message).slice(0, 300)}`);
        }
      }
    }
  }
  return new KumiJudge();
}
