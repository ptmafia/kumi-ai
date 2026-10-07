// deepeval（官方 TypeScript SDK）在服务端进程内运行（docs/superpowers/specs/2026-10-07-agent-eval-design.md §2）：
// 评判模型直接用工作空间的模型连接；没有模型连接时评估不可用（引导去添加模型）。deepeval 的遥测、读 .env、写缓存全部关掉。
import { join } from "node:path";
import { dataDir, fail, now, resource, resourceSecret, type Context } from "../store";
import { modelFor, streamFor, streamOptionsFor } from "../runtime";
import { safeFetch } from "../network";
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

/** 用模型连接补全（与会话标题生成同一套调用方式；超时、私网保护照旧） */
export async function providerCompleter(ctx: Context, providerId: string, modelId: string): Promise<Completer> {
  const provider = (await resource({ ...ctx, trusted: true }, providerId, "provider")) as Resource;
  const apiKey = await resourceSecret({ ...ctx, trusted: true }, provider.id);
  if (!apiKey && provider.data.protocol !== "builtin") fail(400, "评判用的模型连接没有 API Key");
  const model = modelFor(provider, modelId || "", 4096);
  return async (prompt, jsonSchema) => {
    const text = jsonSchema ? `${prompt}\n\nJSON schema of the reply:\n${JSON.stringify(jsonSchema)}` : prompt;
    const result = await streamFor(provider)(
      model as any,
      { systemPrompt: JUDGE_SYSTEM, messages: [{ role: "user", content: text, timestamp: now() }] },
      { apiKey, maxTokens: 4096, signal: AbortSignal.timeout(120_000), fetch: safeFetch as typeof fetch, ...streamOptionsFor(provider, {}), maxRetries: 2 },
    ).result();
    if (["error", "aborted"].includes(result.stopReason)) throw new Error(result.errorMessage || "评判模型调用失败");
    return result.content
      .filter((c: { type: string }) => c.type === "text")
      .map((c: { type: string; text?: string }) => c.text ?? "")
      .join("");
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
  class StudioJudge extends base.DeepEvalBaseLLM {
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
  return new StudioJudge();
}
