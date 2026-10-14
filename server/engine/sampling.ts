// 新一代模型不接受的请求参数：能力判定与自愈层（走查 11 X1）。
//
// 三类参数，新一代 Anthropic 模型发了就 400：
//   - 采样参数 temperature / top_p / top_k：Sonnet 5.5 对非默认温度回「claude-sonnet-5-5 does not support non-default
//     temperature」，Opus 4.7+、Sonnet 5、Fable / Mythos 干脆移除了这几个参数。Opus 4.6 / Sonnet 4.6 / Haiku 4.5 仍接受。
//   - 关闭思考 thinking: {type: "disabled"}：Opus 5.5、Sonnet 5.5、Fable / Mythos 全系拒绝（思考关不掉，只能不带
//     thinking 字段、让模型按自己的默认走）。pi-ai 在连接开了「支持推理」、思考等级关闭时会发它。
//   - 强制指定工具 tool_choice any / tool（OpenAI 兼容是 required / function）：Opus 5.5、Sonnet 5.5、Fable / Mythos 5.1+
//     拒绝。起草（server/engine/agent-draft.ts）会强制指定提交工具；none / auto 不受影响（收尾轮的 none 照发）。
//
// 两层处理，所有调模型的地方（Agent 运行、原搭建 Agent、起草、标题、评判、评估、自动规则分析、连接测试）都经过：
//   1. 能力表：按模型 id 判定（rejectsSamplingParams / forbidsDisabledThinking / forbidsForcedToolChoice）；
//      withSamplingGuard() 对表内模型在请求发出前改 model / options，并在 onPayload 最后一步把请求体里对应的字段
//      删掉（before_payload 钩子写进去的也一并去掉）。modelFor() 另把采样一列写进 compat.supportsTemperature。
//   2. 兜底：能力表没覆盖到的模型（中转站改名、新模型），首个事件就是某一类的 400 时，去掉这类参数自动重试一次并记
//      warn 日志；同一个模型记住结论，之后的请求直接不带。每一类最多重试一次，重试仍失败就把错误原样交给调用方。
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

/** Claude 模型的系列与版本号（claude-opus-5-5 → opus 5.5）；不是 Claude 新命名的返回 null */
function claudeVersion(modelId: string): { family: string; v: number } | null {
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:-(\d{1,2}))?(?=$|[-@:])/.exec(canonicalId(modelId));
  if (!m) return null;
  return { family: m[1], v: Number(m[2]) + (m[3] === undefined ? 0 : Number(m[3]) / 10) };
}

/**
 * 能力表·采样参数：这个模型拒绝自定义 temperature / top_p / top_k 吗（以官方模型说明与真实 400 为准，2026-10）：
 * Fable / Mythos 全系、Opus 4.7+、Sonnet 5+ 拒绝；其余（Opus 4.6、Sonnet 4.6、Haiku 4.5、更早的 Claude、非 Anthropic）接受。
 */
export function rejectsSamplingParams(modelId: string): boolean {
  const c = claudeVersion(modelId);
  if (!c) return false;
  if (c.family === "fable" || c.family === "mythos") return true;
  if (c.family === "opus") return c.v >= 4.7;
  if (c.family === "sonnet") return c.v >= 5;
  return false;
}

/** 能力表·关闭思考：拒绝 thinking {type:"disabled"} 的模型——Fable / Mythos 全系、Opus 5.5+、Sonnet 5.5+（Opus 5 在默认档位接受） */
export function forbidsDisabledThinking(modelId: string): boolean {
  const c = claudeVersion(modelId);
  if (!c) return false;
  if (c.family === "fable" || c.family === "mythos") return true;
  if (c.family === "opus" || c.family === "sonnet") return c.v >= 5.5;
  return false;
}

/** 能力表·强制指定工具：拒绝 tool_choice any / tool 的模型——Fable / Mythos 5.1+、Opus 5.5+、Sonnet 5.5+ */
export function forbidsForcedToolChoice(modelId: string): boolean {
  const c = claudeVersion(modelId);
  if (!c) return false;
  if (c.family === "fable" || c.family === "mythos") return c.v >= 5.1;
  if (c.family === "opus" || c.family === "sonnet") return c.v >= 5.5;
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
/** 上游错误是「不能关闭思考」吗（thinking + disabled） */
export function isDisabledThinkingError(message: string | undefined): boolean {
  return !!message && /\bthinking\b/i.test(message) && /\bdisabled\b/i.test(message);
}
/** 上游错误是「不接受强制指定工具」吗 */
export function isForcedToolChoiceError(message: string | undefined): boolean {
  return !!message && /tool_choice|tool choice/i.test(message) && /not support|unsupported|not allowed|invalid|cannot|can't/i.test(message);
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

/** 强制指定工具的 tool_choice（Anthropic any / tool，OpenAI 兼容 required / function）；none / auto 不算 */
function isForcedToolChoice(choice: unknown): boolean {
  if (choice === "required" || choice === "any") return true;
  if (choice && typeof choice === "object") return ["any", "tool", "function"].includes(String((choice as { type?: unknown }).type));
  return false;
}

type Rule = {
  name: "sampling" | "thinking" | "toolChoice";
  label: string;
  inTable: (model: any) => boolean;
  isError: (message: string | undefined) => boolean;
  model: (model: any) => any;
  options: (options: Record<string, unknown>) => Record<string, unknown>;
  payload: (payload: Record<string, unknown>) => Record<string, unknown>;
};

const RULES: Rule[] = [
  {
    name: "sampling",
    label: "temperature / top_p / top_k",
    inTable: (m) => m?.compat?.supportsTemperature === false || rejectsSamplingParams(m?.id),
    isError: isSamplingParamError,
    model: (m) => ({ ...m, compat: { ...(m?.compat ?? {}), supportsTemperature: false } }),
    options: ({ temperature: _t, topP: _p, topK: _k, ...rest }) => rest,
    payload: (p) => stripSamplingParams(p),
  },
  {
    name: "thinking",
    label: 'thinking {type:"disabled"}',
    inTable: (m) => forbidsDisabledThinking(m?.id),
    isError: isDisabledThinkingError,
    // pi-ai 里 thinkingLevelMap.off = null 表示「不能关」，思考关闭时就不发 thinking 字段（anthropic-messages.js）
    model: (m) => ({ ...m, thinkingLevelMap: { ...(m?.thinkingLevelMap ?? {}), off: null } }),
    options: (o) => o,
    payload: (p) => {
      if ((p.thinking as { type?: unknown } | undefined)?.type !== "disabled") return p;
      const { thinking: _t, ...rest } = p;
      return rest;
    },
  },
  {
    name: "toolChoice",
    label: "tool_choice any / tool",
    inTable: (m) => forbidsForcedToolChoice(m?.id),
    isError: isForcedToolChoiceError,
    model: (m) => m,
    // 去掉强制 = 默认 auto：模型自己决定调不调（起草的调用方会再提示它调用提交工具）
    options: (o) => {
      if (!isForcedToolChoice(o.toolChoice)) return o;
      const { toolChoice: _c, ...rest } = o;
      return rest;
    },
    payload: (p) => {
      if (!isForcedToolChoice(p.tool_choice)) return p;
      const { tool_choice: _c, ...rest } = p;
      return rest;
    },
  },
];

/** 上游回过某一类 400 的模型（规则名 + provider + baseUrl + 模型 id）：进程内记住，之后直接不带 */
const learned = new Set<string>();
const keyOf = (rule: Rule, model: any) => `${rule.name}|${model?.provider ?? ""}|${model?.baseUrl ?? ""}|${model?.id ?? ""}`;
export function _resetLearnedSamplingForTests() {
  learned.clear();
}

/** 这次请求该不该带采样参数：模型自己声明不支持、能力表、或之前学到过 */
export function modelRejectsSampling(model: any): boolean {
  return RULES[0].inTable(model) || learned.has(keyOf(RULES[0], model));
}
const activeRules = (model: any): Rule[] => RULES.filter((r) => r.inTable(model) || learned.has(keyOf(r, model)));

/** 按生效的规则改 model / options，onPayload 最后一步再删一遍请求体 */
function applyRules(rules: Rule[], model: any, options: any): [any, any] {
  if (!rules.length) return [model, options];
  let m = model;
  let o: Record<string, unknown> = { ...(options ?? {}) };
  for (const r of rules) {
    m = r.model(m);
    o = r.options(o);
  }
  const original = options?.onPayload;
  o.onPayload = async (payload: unknown, pm: unknown) => {
    const next = original ? await original(payload, pm) : undefined;
    let out = next === undefined ? payload : next;
    if (out && typeof out === "object" && !Array.isArray(out)) for (const r of rules) out = r.payload(out as Record<string, unknown>);
    return out;
  };
  return [m, o];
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
 * 能力表里的模型直接不带这些参数；首个事件就是某一类的 400 时，记住、去掉这一类重试（每类一次）。
 */
export function withSamplingGuard<F extends StreamImpl>(impl: F): F {
  return ((model: any, context: any, options?: any) => {
    const rules = activeRules(model);
    const [m0, o0] = applyRules(rules, model, options);
    // 同步抛出（缺 apiKey 等）原样抛给调用方
    const first = impl(m0, context, o0);
    const out = new AssistantMessageEventStream();
    void (async () => {
      let current = first;
      const applied = [...rules];
      let pending: any;
      for (;;) {
        let forwarded = 0;
        let rejected: { event: any; rule: Rule } | undefined;
        let terminal = false;
        try {
          for await (const event of current) {
            if (forwarded === 0 && event?.type === "error") {
              const rule = RULES.find((r) => !applied.includes(r) && r.isError(event.error?.errorMessage));
              if (rule) {
                rejected = { event, rule };
                break;
              }
            }
            forwarded++;
            terminal ||= event?.type === "done" || event?.type === "error";
            out.push(event);
          }
        } catch (e) {
          if (!terminal) out.push({ type: "error", reason: "error", error: errorMessageFor(model, e) } as any);
          break;
        }
        if (!rejected) {
          // 重试空着结束（没有终止事件）：把上一次的错误交出去，免得 result() 永远不落定
          if (!terminal && pending) out.push(pending);
          break;
        }
        pending = rejected.event;
        applied.push(rejected.rule);
        learned.add(keyOf(rejected.rule, model));
        log.warn("模型不接受这类请求参数，去掉后重试一次", {
          param: rejected.rule.label,
          provider: model?.provider,
          model: model?.id,
          upstream: String(rejected.event.error?.errorMessage ?? "").slice(0, 300),
        });
        const [m, o] = applyRules(applied, model, options);
        try {
          current = impl(m, context, o);
        } catch {
          // 重试起不来：把第一次的错误交出去
          out.push(pending);
          break;
        }
      }
      out.end();
    })();
    return out;
  }) as F;
}
