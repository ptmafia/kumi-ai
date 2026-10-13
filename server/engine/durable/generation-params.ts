// provider 层的生成参数、积分闸与计量：before_payload 钩子与运行内计量（events.ts usage 分支）在 pi-durable 下的替代。
//
// 旧 harness 用 before_payload 钩子按 model.api 改写请求体（server/engine/generation.ts）。pi-durable 没有这个钩子，
// ConversationStreamOptions 也没有 temperature / maxTokens（settings.stream 是全局的，不按会话）。但 pi-ai 1.x 的
// StreamOptions 本身就有 temperature、maxTokens、toolChoice、onPayload，各 API 实现自己负责落到请求体里的正确字段
// （openai-completions 的 max_tokens / max_completion_tokens、anthropic 的 thinking 与 temperature 互斥等），
// 所以只在 Kumi 自己构造 Provider 的那层闭包（server/engine/models.ts、catalog.ts、billing/kumi-provider.ts）包一层，
// 按会话把参数并进 options。
//
// 叠法（外 → 内）：withGenerationParams → withSamplingGuard → withMandatoryReasoningRetry → 带 safeFetch 的 API 实现。
//   - 参数先并进来，再由采样守卫按能力表去掉模型不接受的（新 Claude 不接受温度、不能关 thinking、不能强制 tool_choice）；
//   - 计量在最外层看最终结果：采样守卫 / 强制推理重试在里面吃掉的那次 400 不单独计费（与 meteredStream 口径一致：
//     用量全 0 不记，模型名取 model.id）；pi-ai / pi-durable 自己的重试会重新调 provider，每次尝试各记一次。
//
// 「按会话」靠 options.sessionId：pi-durable 每个 conversation 有持久的 pi.provider 文档（UUIDv7），每次请求作为
// sessionId 传下来，跨重启、重试、压缩不变。运行开始时读出它，set(sessionId, …) 登记这个 Agent 的生成参数与计量信息；
// 恢复时重新登记。没登记的会话完全不受影响（只有 Kumi 模型的积分闸照样生效，见下）。
//
// 积分（pi-durable 的钩子抛错会被吞掉，beforeRequest 拦不住请求，所以放在 provider 层）：
//   - 闸只对 Kumi 模型（managed）：每次运行（meter.runId）的第一次请求前问一次 gate（canStart：套餐档位、暂停、逾期、余额）；
//     同一运行后面的请求不再问——运行中途余额过 0 不打断，靠透支额度把这一轮做完（与旧运行时一致）。没登记 runId 的每次都问。
//   - 计量的扣减报告透支用光（out）后：清掉本运行的「已通过」，并回调 meter.onOut（运行层据此登记收尾轮 wrapUp）；
//     下一次请求重新过闸，余额不足就 deny——不发请求，直接以一条 stopReason error 的消息结束，pi-durable 把它记成
//     本轮回答并以 unanswered / model_error 干净结束运行。收尾轮（wrapUp）不过闸，照常记账（旧 loop-guard 语义）。
//   - 过闸前先等这个会话在途的计量写完（扣减落库后才知道 out）。
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { UsageSource } from "../../../shared/billing/types.ts";
import type { Locale } from "../../../shared/i18n/index.ts";
import { log } from "../../log.ts";

/** 记在谁名下（运行开始时登记；与 server/billing/meter.ts 的 RunMeter 相比少了 provider / 模型——那两个取自请求的 model） */
export type SessionMeter = {
  workspaceId: string;
  userId: string;
  source: UsageSource;
  sourceRef?: string | null;
  runId?: string | null;
  agentId?: string | null;
  /** 透支用光（扣减报告 out）时回调：运行层据此进收尾轮（patch wrapUp）或停 */
  onOut?: () => void;
  /** 每记一行用量后回调（运行层累计 runs.credits / cost） */
  onMetered?: (r: MeterResult) => void;
};

export type GenerationParams = {
  /** null / undefined = 不设，用模型默认值 */
  temperature?: number | null;
  /** ≤0 / undefined = 不设，用模型目录的 maxTokens */
  maxTokens?: number;
  /** 强制 / 禁用工具（收尾轮的 none 由 wrapUp 给出）；能力表里不接受强制指定的模型由采样守卫去掉 */
  toolChoice?: unknown;
  /** 仍需改写请求体时的出口（例如 Anthropic 历史里有工具块但本轮无工具时补占位工具） */
  onPayload?: (payload: unknown, model: unknown) => unknown;
  /** Agent 的轮数上限：provider 层不用，登记在这里给运行层（afterTools 计数、到了 patch wrapUp）读 */
  maxTurns?: number;
  /** 收尾轮：toolChoice 默认 none、不过积分闸（照常记账）。只放一次由运行层保证 */
  wrapUp?: boolean;
  /**
   * 不发请求、直接以这条错误结束本次生成（手动拦截）。错误文字不能命中 pi-ai 的可重试模式
   * （utils/retry.js RETRYABLE_PROVIDER_ERROR_PATTERN：429 / 500 / overloaded / rate limit …），否则会被当成临时错误重试。
   */
  deny?: string;
  /** 计量：不登记就不计（运行外的调用继续走 meteredStream） */
  meter?: SessionMeter;
  /** 拒绝文案的语言（积分闸的 402 文案按它翻译） */
  locale?: Locale;
};

export type MeterResult = { eventId?: string; credits: number; out: boolean; costMicros?: number };
/** 计量写入（工作空间 Models 接 server/billing/meter.ts 的 meterModelUsage） */
export type MeterSink = (m: {
  meter: SessionMeter;
  providerId: string | null;
  model: string | null;
  managed: boolean;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  at: number;
  /** 幂等键：<runId>:<会话轨道>:<请求时上下文的消息数>（同一轮重放得到同一个键，server/billing/meter.ts 只记一次） */
  meterKey?: string;
}) => Promise<MeterResult>;
/** 积分闸：返回拒绝文案（不许发）或 undefined（放行）；抛错按拒绝处理（文案取错误信息） */
export type CreditGate = (q: { model: string; providerId: string; locale?: Locale }) => Promise<string | undefined>;

type StreamOptionsLike = {
  sessionId?: string;
  temperature?: number;
  maxTokens?: number;
  toolChoice?: unknown;
  onPayload?: (payload: unknown, model: any) => unknown;
};

export type GenerationParamsLookup = (sessionId: string | undefined) => GenerationParams | undefined;

type SessionState = { params: GenerationParams; passedRun?: string; pending?: Promise<void> };

/** sessionId → 生成参数的进程内登记表；每份工作空间 Models 一份（server/engine/models.ts 的 workspaceModels）。 */
export class GenerationParamsRegistry {
  private readonly bySession = new Map<string, SessionState>();
  constructor(readonly hooks: { meter?: MeterSink; gate?: CreditGate } = {}) {}

  /** 整体登记（运行开始 / 恢复时）。换了 meter.runId 就重新过一次积分闸 */
  set(sessionId: string, params: GenerationParams): void {
    const cur = this.bySession.get(sessionId);
    this.bySession.set(sessionId, { params, pending: cur?.pending, passedRun: cur?.passedRun });
  }
  /** 改几项（收尾轮 wrapUp、deny 等），其余不变 */
  patch(sessionId: string, patch: Partial<GenerationParams>): void {
    this.set(sessionId, { ...(this.bySession.get(sessionId)?.params ?? {}), ...patch });
  }
  get(sessionId: string): GenerationParams | undefined {
    return this.bySession.get(sessionId)?.params;
  }
  /** 会话关闭时清掉（在途计量照样写完） */
  delete(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
  readonly lookup: GenerationParamsLookup = (sessionId) => (sessionId ? this.bySession.get(sessionId)?.params : undefined);

  /** 这个会话在途的计量写完（过闸前等；测试也用） */
  async settled(sessionId: string | undefined): Promise<void> {
    if (!sessionId) return;
    for (;;) {
      const p = this.bySession.get(sessionId)?.pending;
      if (!p) return;
      await p;
    }
  }
  /** 全部会话的计量写完 */
  async idle(): Promise<void> {
    await Promise.all([...this.bySession.keys()].map((s) => this.settled(s)));
  }

  /** @internal provider 层用：这次请求要不要过闸 */
  needsGate(sessionId: string | undefined, managed: boolean): boolean {
    if (!managed || !this.hooks.gate) return false;
    const st = sessionId ? this.bySession.get(sessionId) : undefined;
    if (st?.params.wrapUp) return false;
    const run = st?.params.meter?.runId;
    return !(run && st?.passedRun === run);
  }
  /** @internal 过闸通过：记下本运行已通过 */
  passed(sessionId: string | undefined): void {
    const st = sessionId ? this.bySession.get(sessionId) : undefined;
    if (st?.params.meter?.runId) st.passedRun = st.params.meter.runId;
  }
  /** @internal 记一次用量（结果拿到后）；out 时清掉「已通过」并回调 onOut。同一会话按顺序写 */
  track(sessionId: string, work: () => Promise<MeterResult | undefined>): void {
    const st = this.bySession.get(sessionId);
    if (!st) return;
    const next: Promise<void> = (st.pending ?? Promise.resolve())
      .then(work)
      .then((r) => {
        if (!r) return;
        const cur = this.bySession.get(sessionId);
        cur?.params.meter?.onMetered?.(r);
        if (r.out) {
          if (cur) cur.passedRun = undefined;
          cur?.params.meter?.onOut?.();
        }
      })
      .catch((e) => log.warn("计量写入失败", { sessionId, err: e }))
      .finally(() => {
        const cur = this.bySession.get(sessionId);
        if (cur?.pending === next) cur.pending = undefined;
      });
    st.pending = next;
  }
}

/** 把查到的参数并进 options；调用方显式给的 options 字段优先（例如压缩请求自己算好的 maxTokens）。 */
export function mergeGenerationParams<O extends StreamOptionsLike>(options: O | undefined, params: GenerationParams | undefined): O | undefined {
  if (!params) return options;
  const out: StreamOptionsLike = { ...(options ?? {}) };
  if (out.temperature === undefined && typeof params.temperature === "number") out.temperature = params.temperature;
  if (out.maxTokens === undefined && typeof params.maxTokens === "number" && params.maxTokens > 0) out.maxTokens = params.maxTokens;
  const toolChoice = params.toolChoice ?? (params.wrapUp ? "none" : undefined);
  if (out.toolChoice === undefined && toolChoice !== undefined) out.toolChoice = toolChoice;
  if (params.onPayload) {
    const inner = out.onPayload;
    const extra = params.onPayload;
    out.onPayload = async (payload, model) => {
      const first = inner ? ((await inner(payload, model)) ?? payload) : payload;
      return (await extra(first, model)) ?? first;
    };
  }
  return out as O;
}

type ModelLike = { api?: string; provider?: string; id?: string };
/** provider 层附加信息：managed = Kumi 模型（过积分闸、记积分） */
export type ProviderLayer = { managed?: boolean };

/**
 * 包一层 provider 的 stream / streamSimple（包在 withSamplingGuard 外面）。
 * 第二个参数给登记表时启用积分闸与计量；只给 lookup 时只并参数与 deny（原型用法）。
 */
export function withGenerationParams<M, C, O extends StreamOptionsLike, R>(
  fn: (model: M, context: C, options?: O) => R,
  source: GenerationParamsLookup | GenerationParamsRegistry,
  layer: ProviderLayer = {},
): (model: M, context: C, options?: O) => R {
  const registry = source instanceof GenerationParamsRegistry ? source : undefined;
  const lookup = registry ? registry.lookup : (source as GenerationParamsLookup);
  const managed = !!layer.managed;
  return (model, context, options) => {
    const sid = options?.sessionId;
    const m = model as ModelLike;
    const first = lookup(sid);
    if (first?.deny) return deniedStream(m, first.deny) as R;
    const call = (params: GenerationParams | undefined) => {
      const s = fn(model, context, mergeGenerationParams(options, params));
      if (registry && sid && params?.meter) meterStream(registry, sid, s as unknown as AssistantMessageEventStream, m, managed, contextSize(context));
      return s;
    };
    // 不是 Kumi 模型（或没有闸）：同步直通，行为与没包时一样（同步抛错照样抛给调用方）
    if (!registry || !managed || !registry.hooks.gate) return call(first);
    const out = new AssistantMessageEventStream();
    void (async () => {
      try {
        // 等这个会话在途的扣减落库（才知道上一次是不是透支用光）
        await registry.settled(sid);
        const params = lookup(sid);
        if (params?.deny) return pushDenied(out, m, params.deny);
        if (registry.needsGate(sid, managed)) {
          let reason: string | undefined;
          try {
            reason = await registry.hooks.gate!({ model: String(m.id ?? ""), providerId: String(m.provider ?? ""), locale: params?.locale });
          } catch (e) {
            reason = e instanceof Error ? e.message : String(e);
          }
          if (reason) return pushDenied(out, m, reason);
          registry.passed(sid);
        }
        const inner = call(params) as unknown as AssistantMessageEventStream;
        let terminal = false;
        for await (const ev of inner) {
          terminal ||= ev.type === "done" || ev.type === "error";
          out.push(ev);
        }
        if (!terminal) pushDenied(out, m, "模型请求没有返回结束事件");
      } catch (e) {
        pushDenied(out, m, e instanceof Error ? e.message : String(e));
      } finally {
        out.end();
      }
    })();
    return out as unknown as R;
  };
}

/** 三个 provider 构造处（models.ts / catalog.ts / kumi-provider.ts）用：有登记表就包一层，没有（旧 harness 的 createKumiModels）原样返回 */
export function withProviderLayer<F extends (model: any, context: any, options?: any) => any>(registry: GenerationParamsRegistry | undefined, fn: F, layer?: ProviderLayer): F {
  return registry ? (withGenerationParams(fn, registry, layer) as F) : fn;
}

/** 拿到最终消息后记一行用量（与 meteredStream 同口径：全 0 不记；模型名取 model.id） */
/** 请求时上下文里的消息数：同一会话轨道同一次运行里每个请求都不同；崩溃恢复后重放同一轮时相同（计费幂等键的序号） */
function contextSize(context: unknown): number | undefined {
  const n = (context as { messages?: unknown[] } | null)?.messages?.length;
  return typeof n === "number" ? n : undefined;
}

function meterStream(registry: GenerationParamsRegistry, sid: string, stream: AssistantMessageEventStream, model: ModelLike, managed: boolean, seq?: number) {
  const sink = registry.hooks.meter;
  if (!sink || typeof stream?.result !== "function") return;
  const result = stream.result();
  registry.track(sid, async () => {
    const msg: AssistantMessage | undefined = await result.catch(() => undefined);
    const u = msg?.usage;
    if (!u || !(u.input || u.output || u.cacheRead || u.cacheWrite)) return undefined;
    const meter = registry.get(sid)?.meter;
    if (!meter) return undefined;
    // 出错结束的响应（带了部分用量）不进幂等：之后的重试是另一次真实请求，各自计
    const meterKey = meter.runId && seq !== undefined && msg?.stopReason !== "error" ? `${meter.runId}:${sid}:${seq}` : undefined;
    return sink({
      ...(meterKey ? { meterKey } : {}),
      meter,
      providerId: model.provider ?? null,
      model: model.id || null,
      managed,
      usage: { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite },
      at: Date.now(),
    });
  });
}

function errorMessage(model: ModelLike, reason: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: (model.api ?? "") as AssistantMessage["api"],
    provider: model.provider ?? "",
    model: model.id ?? "",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    errorMessage: reason,
    timestamp: Date.now(),
  };
}

function pushDenied(out: AssistantMessageEventStream, model: ModelLike, reason: string) {
  out.push({ type: "error", reason: "error", error: errorMessage(model, reason) });
}

/** 不发请求的错误结束：stopReason error、没有用量，pi-durable 把它记成本轮回答并以 model_error 结束运行。 */
function deniedStream(model: ModelLike, reason: string) {
  const stream = new AssistantMessageEventStream();
  queueMicrotask(() => {
    pushDenied(stream, model, reason);
    stream.end();
  });
  return stream;
}
