// 采样参数（temperature / top_p / top_k）的能力判定与自愈层（走查 11 X1）。
//
// 新一代 Anthropic 模型不接受自定义采样参数：Sonnet 5.5 对非默认温度回 400
// 「claude-sonnet-5-5 does not support non-default temperature」，Opus 4.7+、Sonnet 5、Fable / Mythos 系列
// 干脆移除了这几个参数（发了就 400）。Opus 4.6 / Sonnet 4.6 / Haiku 4.5 及更早的模型仍接受。
//
// 两层处理，所有调模型的地方（Agent 运行、构建助手、起草、标题、评判、评估、自动规则分析、连接测试）都经过：
//   1. 能力表：rejectsSamplingParams() 按模型 id 判定；modelFor() 把结果写进 compat.supportsTemperature，
//      withSamplingGuard() 对这类模型在请求发出前去掉 options 里的采样参数，并在 onPayload 最后一步
//      把请求体里的 temperature / top_p / top_k 删掉（before_payload 钩子写进去的也一并去掉）。
//   2. 兜底：能力表没覆盖到的模型（中转站改名、新模型），上游第一次回「不支持采样参数」的 400 时，
//      去掉这些参数自动重试一次并记 warn 日志；同一个模型记住结论，之后的请求直接不带，不再每次先挨一个 400。
//      只重试一次：重试仍失败就把重试的错误原样交给调用方。
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { log } from "../log";

export const SAMPLING_KEYS = ["temperature", "top_p", "top_k"] as const;

/** 模型 id 规范化：去掉路由前缀（anthropic/、us.anthropic.、~）、版本号里的点换成连字符 */
function canonicalId(modelId: string): string {
  let id = String(modelId || "").toLowerCase().trim().replace(/^~/, "");
  id = id.slice(id.lastIndexOf("/") + 1);
  id = id.replace(/^(?:[a-z]{2,6}\.)?anthropic\./, "");
  return id.replace(/\./g, "-");
}

/**
 * 能力表：这个模型拒绝自定义采样参数吗。规则（以官方模型说明与真实 400 为准，2026-10）：
 *   - Fable / Mythos 全系：移除；
 *   - Opus 4.7 及以上（4.7、4.8、5、5.5…）：移除；
 *   - Sonnet 5 及以上（5、5.5…）：移除 / 只接受默认值；
 *   - 其余（Opus 4.6、Sonnet 4.6、Haiku 4.5、更早的 Claude、非 Anthropic 模型）：接受。
 */
export function rejectsSamplingParams(modelId: string): boolean {
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:-(\d{1,2}))?(?=$|[-@:])/.exec(canonicalId(modelId));
  if (!m) return false;
  const family = m[1];
  const major = Number(m[2]);
  const minor = m[3] === undefined ? 0 : Number(m[3]);
  if (family === "fable" || family === "mythos") return true;
  if (family === "opus") return major > 4 || (major === 4 && minor >= 7);
  if (family === "sonnet") return major >= 5;
  return false;
}

/** 上游错误是「这个模型不支持（非默认的）采样参数」吗 */
export function isSamplingParamError(message: string | undefined): boolean {
  if (!message) return false;
  return (
    /\b(?:temperature|top_p|top_k|topP|topK|sampling)\b/i.test(message) &&
    /not support|unsupported|non-default|only the default|not allowed|deprecated|not available|invalid|cannot|can't/i.test(message)
  );
}

/** 去掉请求体里的采样参数（不是对象就原样返回） */
export function stripSamplingParams<T>(payload: T): T {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const p = payload as Record<string, unknown>;
  if (!SAMPLING_KEYS.some((k) => k in p)) return payload;
  const out: Record<string, unknown> = { ...p };
  for (const k of SAMPLING_KEYS) delete out[k];
  return out as T;
}

/** 上游回过「不支持采样参数」的模型（provider + baseUrl + 模型 id）：进程内记住，之后直接不带 */
const learned = new Set<string>();
const keyOf = (model: any) => `${model?.provider ?? ""}|${model?.baseUrl ?? ""}|${model?.id ?? ""}`;
export function _resetLearnedSamplingForTests() {
  learned.clear();
}

/** 这次请求该不该带采样参数：模型自己声明不支持、能力表、或之前学到过 */
export function modelRejectsSampling(model: any): boolean {
  return model?.compat?.supportsTemperature === false || rejectsSamplingParams(model?.id) || learned.has(keyOf(model));
}

/** 不带采样参数的这一份 model / options：compat 标上不支持，options 去掉 temperature 等，onPayload 最后再删一遍请求体 */
function withoutSampling(model: any, options: any): [any, any] {
  const patchedModel = { ...model, compat: { ...(model?.compat ?? {}), supportsTemperature: false } };
  const { temperature: _t, topP: _p, topK: _k, ...rest } = options ?? {};
  const original = options?.onPayload;
  rest.onPayload = async (payload: unknown, m: unknown) => {
    const next = original ? await original(payload, m) : undefined;
    return stripSamplingParams(next === undefined ? payload : next);
  };
  return [patchedModel, rest];
}

function errorMessageFor(model: any, e: unknown) {
  return {
    role: "assistant",
    content: [],
    api: model?.api,
    provider: model?.provider,
    model: model?.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    errorMessage: e instanceof Error ? e.message : String(e),
    timestamp: Date.now(),
  };
}

type StreamImpl = (model: any, context: any, options?: any) => any;
/**
 * 包在 provider 的 stream / streamSimple 外面（server/engine/models.ts、catalog.ts、runtime.ts 的 streamFor）：
 * 能力表里的模型直接不带采样参数；其他模型第一次请求若在吐出任何事件前就回「不支持采样参数」的错误，记住并去掉参数重试一次。
 */
export function withSamplingGuard<F extends StreamImpl>(impl: F): F {
  return ((model: any, context: any, options?: any) => {
    if (modelRejectsSampling(model)) {
      const [m, o] = withoutSampling(model, options);
      return impl(m, context, o);
    }
    // 同步抛出（缺 apiKey 等）原样抛给调用方
    const first = impl(model, context, options);
    const out = new AssistantMessageEventStream();
    void (async () => {
      let forwarded = 0;
      let rejected: any;
      try {
        for await (const event of first) {
          if (forwarded === 0 && event?.type === "error" && isSamplingParamError(event.error?.errorMessage)) {
            rejected = event;
            break;
          }
          forwarded++;
          out.push(event);
        }
      } catch (e) {
        out.push({ type: "error", reason: "error", error: errorMessageFor(model, e) } as any);
        out.end();
        return;
      }
      if (rejected) {
        learned.add(keyOf(model));
        log.warn("模型不接受自定义采样参数，去掉 temperature / top_p / top_k 后重试一次", {
          provider: model?.provider,
          model: model?.id,
          upstream: String(rejected.error?.errorMessage ?? "").slice(0, 300),
        });
        const [m, o] = withoutSampling(model, options);
        let terminal = false;
        try {
          for await (const event of impl(m, context, o)) {
            terminal ||= event.type === "done" || event.type === "error";
            out.push(event);
          }
        } catch {
          // 重试起不来：下面把第一次的错误交出去
        }
        if (!terminal) out.push(rejected);
      }
      out.end();
    })();
    return out;
  }) as F;
}
