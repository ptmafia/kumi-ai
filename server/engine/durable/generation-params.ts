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
//     本轮回答并以 unanswered / model_error 干净结束运行。收尾轮（wrapUp）不过闸、照常记账（旧 loop-guard 语义），只放一次：
//     之后的请求（例如收尾回答后又续了一轮）照常过闸。
//   - 计量记在请求开始时的 meter 名下（快照）：运行收尾（登记删掉）后才返回的后台压缩照样记，记在原发起人与原 runId 名下；
//     幂等键见 meterKeyFor（崩溃恢复后重发的同一个请求只扣一次）。
//   - 过闸前先等这个会话在途的计量写完（扣减落库后才知道 out）。
import { createHash } from "node:crypto";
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
  /**
   * 代答（单指标问数的快速通道，server/engine/fast-answer.ts）：看这次请求的上下文，返回要直接给出的工具调用时不发请求、
   * 以这条只含工具调用的回答结束本次生成（没有用量、不过积分闸、不计量）；返回 null 照常发请求。
   */
  prefill?: (context: unknown) => PrefillReply | null;
  /** 计量：不登记就不计（运行外的调用继续走 meteredStream） */
  meter?: SessionMeter;
  /** 拒绝文案的语言（积分闸的 402 文案按它翻译） */
  locale?: Locale;
};

/** 代答的内容：一组工具调用，或一段收尾的话（先接后答：停在人要填令牌那一步时的说明，server/engine/connect-first.ts） */
export type PrefillReply = { id: string; name: string; arguments: Record<string, unknown> }[] | { text: string };

export type MeterResult = { eventId?: string; credits: number; out: boolean; costMicros?: number };
/** 计量写入（工作空间 Models 接 server/billing/meter.ts 的 meterModelUsage） */
export type MeterSink = (m: {
  meter: SessionMeter;
  providerId: string | null;
  model: string | null;
  managed: boolean;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  at: number;
  /** 幂等键（meterKeyFor）：<runId>:<会话轨道>:g|cmp:<记录里已定上下文的哈希>（同一请求重放得到同一个键，server/billing/meter.ts 只记一次） */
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

type SessionState = {
  params: GenerationParams;
  passedRun?: string;
  /** 收尾轮的「不过积分闸」已经用掉（只放一次；wrapUp 撤掉或换了运行后重新给） */
  wrapUpSpent?: boolean;
};

/** sessionId → 生成参数的进程内登记表；每份工作空间 Models 一份（server/engine/models.ts 的 workspaceModels）。 */
export class GenerationParamsRegistry {
  private readonly bySession = new Map<string, SessionState>();
  /** 在途计量按会话排队；与登记分开放：登记删了（运行收尾）之后才返回的请求（后台压缩）照样记完 */
  private readonly pendingBy = new Map<string, Promise<void>>();
  constructor(readonly hooks: { meter?: MeterSink; gate?: CreditGate } = {}) {}

  /** 整体登记（运行开始 / 恢复时）。换了 meter.runId 就重新过一次积分闸 */
  set(sessionId: string, params: GenerationParams): void {
    const cur = this.bySession.get(sessionId);
    const sameRun = cur?.params.meter?.runId === params.meter?.runId;
    this.bySession.set(sessionId, { params, passedRun: cur?.passedRun, wrapUpSpent: params.wrapUp && sameRun ? cur?.wrapUpSpent : false });
  }
  /** 改几项（收尾轮 wrapUp、deny 等），其余不变 */
  patch(sessionId: string, patch: Partial<GenerationParams>): void {
    this.set(sessionId, { ...(this.bySession.get(sessionId)?.params ?? {}), ...patch });
  }
  get(sessionId: string): GenerationParams | undefined {
    return this.bySession.get(sessionId)?.params;
  }
  /** 会话关闭 / 运行收尾时清掉（在途计量照样写完，记在请求开始时的 meter 名下） */
  delete(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
  readonly lookup: GenerationParamsLookup = (sessionId) => (sessionId ? this.bySession.get(sessionId)?.params : undefined);

  /** 这个会话在途的计量写完（过闸前等；测试也用） */
  async settled(sessionId: string | undefined): Promise<void> {
    if (!sessionId) return;
    for (;;) {
      const p = this.pendingBy.get(sessionId);
      if (!p) return;
      await p;
    }
  }
  /** 全部会话的计量写完 */
  async idle(): Promise<void> {
    await Promise.all([...this.pendingBy.keys()].map((s) => this.settled(s)));
  }

  /** @internal provider 层用：这次请求要不要过闸 */
  needsGate(sessionId: string | undefined, managed: boolean): boolean {
    if (!managed || !this.hooks.gate) return false;
    const st = sessionId ? this.bySession.get(sessionId) : undefined;
    // 收尾轮只放一次：用掉之后（例如收尾回答后又被续了一轮）照常过闸
    if (st?.params.wrapUp && !st.wrapUpSpent) {
      st.wrapUpSpent = true;
      return false;
    }
    const run = st?.params.meter?.runId;
    return !(run && st?.passedRun === run);
  }
  /** @internal 过闸通过：记下本运行已通过 */
  passed(sessionId: string | undefined): void {
    const st = sessionId ? this.bySession.get(sessionId) : undefined;
    if (st?.params.meter?.runId) st.passedRun = st.params.meter.runId;
  }
  /**
   * @internal 记一次用量（结果拿到后）；同一会话按顺序写。meter 是请求开始时的快照：积分累计（onMetered）回给发起这次请求的运行；
   * out 时清掉当前登记的「已通过」（下一次请求重新过闸）并回调当前运行的 onOut（余额是工作空间的，谁在跑谁进收尾轮）。
   */
  track(sessionId: string, meter: SessionMeter, work: () => Promise<MeterResult | undefined>): void {
    const next: Promise<void> = (this.pendingBy.get(sessionId) ?? Promise.resolve())
      .then(work)
      .then((r) => {
        if (!r) return;
        meter.onMetered?.(r);
        if (r.out) {
          const cur = this.bySession.get(sessionId);
          if (cur) cur.passedRun = undefined;
          cur?.params.meter?.onOut?.();
        }
      })
      .catch((e) => log.warn("计量写入失败", { sessionId, err: e }))
      .finally(() => {
        if (this.pendingBy.get(sessionId) === next) this.pendingBy.delete(sessionId);
      });
    this.pendingBy.set(sessionId, next);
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
  return (model, rawContext, options) => {
    const context = withoutHiddenInSummary(rawContext);
    const sid = options?.sessionId;
    const m = model as ModelLike;
    const first = lookup(sid);
    if (first?.deny) return deniedStream(m, first.deny) as R;
    const pre = first?.prefill ? first.prefill(context) : null;
    if (pre && !Array.isArray(pre) && pre.text) return prefilledTextStream(m, pre.text) as R;
    if (Array.isArray(pre) && pre.length) return prefilledStream(m, pre) as R;
    const call = (params: GenerationParams | undefined) => {
      const s = fn(model, context, mergeGenerationParams(options, params));
      if (registry && sid && params?.meter) meterStream(registry, sid, params.meter, s as unknown as AssistantMessageEventStream, m, managed, context);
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

/** 压缩请求的系统提示词开头（pi-durable harness/compaction.js 的 SUMMARIZATION_SYSTEM_PROMPT） */
const SUMMARIZATION_SYSTEM = "You are a context summarization assistant.";
/** 压缩摘要条目在上下文里的开头（pi-durable harness/compaction.js 的 SUMMARY_PREFIX） */
const SUMMARY_PREFIX = "The conversation history before this point was compacted";

type Msg = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean };
const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "";

/**
 * 按人给的隐藏块（server/engine/durable/hidden-owner.ts：参考聊天记录、资产提示、本体提示、界面状态）的标签。
 * 与各处的 *_START / *_END 常量同名（tests/security-review.test.ts 核对）
 */
export const HIDDEN_BLOCK_TAGS = ["chat_history", "asset_hints", "ontology_hint", "ui_context"] as const;
const HIDDEN_BLOCK_RE = new RegExp(`\\n*<(${HIDDEN_BLOCK_TAGS.join("|")})>[\\s\\S]*?</\\1>`, "g");

/**
 * 压缩请求里去掉隐藏块（安全复审 F）：隐藏块按发起人给（他的往期对话摘要、他看得到的资产…），请求前按这次的发起人过滤；
 * 但压缩把一段记录整体写成一条摘要，之后谁接着聊都带着它——共享会话里换人发消息时，前一个人的隐藏块会被写进别人也看得到的摘要。
 * 所以摘要的原文里一律不带隐藏块（它们本来就是一次性的参考，主人之后的轮次会按需重新附上）。不是压缩请求原样返回
 */
export function withoutHiddenInSummary<C>(context: C): C {
  const messages = (context as { messages?: Msg[] } | null)?.messages;
  if (!Array.isArray(messages) || !messages.some((m) => m?.role === "system" && textOf(m.content).startsWith(SUMMARIZATION_SYSTEM))) return context;
  const strip = (t: string) => t.replace(HIDDEN_BLOCK_RE, "");
  const next = messages.map((m) => {
    if (m?.role !== "user") return m;
    if (typeof m.content === "string") return { ...m, content: strip(m.content) };
    if (!Array.isArray(m.content)) return m;
    return { ...m, content: m.content.map((b: { type?: string; text?: string }) => (b?.type === "text" && typeof b.text === "string" ? { ...b, text: strip(b.text) } : b)) };
  });
  return { ...(context as object), messages: next } as C;
}
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

/**
 * 计费幂等键：<runId>:<会话轨道>:g:<哈希>（生成请求）或 <runId>:<会话轨道>:cmp:<哈希>（压缩请求）。
 *
 * pi-durable 不把任务号 / 第几次尝试传给 provider（harness/generation.js、compaction.js 只给 sessionId），所以按请求内容算，
 * 而且只算「记录里已经定下来的部分」——崩溃恢复后重放同一个请求时这部分逐字相同，逐次请求加的东西不进哈希：
 *   - 系统消息（kumi-prompt 的 beforeRequest 在最前面加回复语言规则与今天的日期，跨零点重放会变）不算；
 *   - 时间戳不算（逐次加的消息带 Date.now()）；
 *   - 最后一条助手消息 / 工具结果之后的用户消息不算（本轮输入加了回复语言提醒、界面状态尾巴、运行保护提醒，都是逐次加的；
 *     本轮输入本身由 runId 区分——一次运行里每个生成请求之前都至少多了一条新的助手消息）；
 *   - 工具结果只算 toolCallId 与是否出错（最后一条工具结果的正文会被追加提醒）；
 *   - 压缩摘要条目（用户消息）总算上，压缩前后条数相同也不撞。
 * 压缩请求恒为 [system, user]：哈希取 user 的正文（被摘要范围的逐字转写，范围不同正文就不同），加 cmp: 前缀与生成请求分开。
 */
export function meterKeyFor(runId: string, sid: string, context: unknown): string | undefined {
  const messages = (context as { messages?: Msg[] } | null)?.messages;
  if (!Array.isArray(messages)) return undefined;
  if (messages.some((m) => m?.role === "system" && textOf(m.content).startsWith(SUMMARIZATION_SYSTEM)))
    return `${runId}:${sid}:cmp:${hash(messages.filter((m) => m?.role !== "system").map((m) => textOf(m.content)))}`;
  let cut = -1;
  messages.forEach((m, i) => {
    if (m?.role === "assistant" || m?.role === "toolResult") cut = i;
  });
  const parts: unknown[] = [];
  messages.forEach((m, i) => {
    if (!m || m.role === "system") return;
    if (m.role === "assistant") parts.push(["a", m.content]);
    else if (m.role === "toolResult") parts.push(["t", m.toolCallId ?? "", !!m.isError]);
    else if (i < cut) parts.push(["u", m.content]);
    else if (textOf(m.content).startsWith(SUMMARY_PREFIX)) parts.push(["s", textOf(m.content)]);
  });
  return `${runId}:${sid}:g:${hash(parts)}`;
}

/** 正常完成的响应才发幂等键：出错 / 中止结束的（带了部分用量）之后的重试是另一次真实请求，各自计 */
const KEYED_STOPS = new Set(["stop", "toolUse", "length"]);

/** 拿到最终消息后记一行用量（与 meteredStream 同口径：全 0 不记；模型名取 model.id）。meter 是请求开始时的快照 */
function meterStream(registry: GenerationParamsRegistry, sid: string, meter: SessionMeter, stream: AssistantMessageEventStream, model: ModelLike, managed: boolean, context: unknown) {
  const sink = registry.hooks.meter;
  if (!sink || typeof stream?.result !== "function") return;
  const result = stream.result();
  const key = meter.runId ? meterKeyFor(meter.runId, sid, context) : undefined;
  registry.track(sid, meter, async () => {
    const msg: AssistantMessage | undefined = await result.catch(() => undefined);
    const u = msg?.usage;
    if (!u || !(u.input || u.output || u.cacheRead || u.cacheWrite)) return undefined;
    const meterKey = key && KEYED_STOPS.has(String(msg?.stopReason)) ? key : undefined;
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

/** 代答：不发请求，直接给出一条只含这些工具调用的回答（stopReason toolUse、没有用量），与真实模型的流同一组事件 */
function prefilledStream(model: ModelLike, calls: { id: string; name: string; arguments: Record<string, unknown> }[]) {
  const stream = new AssistantMessageEventStream();
  const m: AssistantMessage = {
    ...errorMessage(model, ""),
    content: calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.arguments as never })),
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
  delete (m as { errorMessage?: string }).errorMessage;
  queueMicrotask(() => {
    stream.push({ type: "start", partial: structuredClone({ ...m, content: [] }) });
    m.content.forEach((block, i) => {
      stream.push({ type: "toolcall_start", contentIndex: i, partial: structuredClone({ ...m, content: m.content.slice(0, i + 1) }) });
      stream.push({ type: "toolcall_end", contentIndex: i, toolCall: block as never, partial: structuredClone({ ...m, content: m.content.slice(0, i + 1) }) });
    });
    stream.push({ type: "done", reason: "toolUse", message: m });
    stream.end(m);
  });
  return stream;
}

/** 代答一段话（stopReason stop、没有用量）：和真实模型的流同一组事件，本轮回答就是这段话 */
function prefilledTextStream(model: ModelLike, text: string) {
  const stream = new AssistantMessageEventStream();
  const m: AssistantMessage = { ...errorMessage(model, ""), content: [{ type: "text" as const, text }], stopReason: "stop", timestamp: Date.now() };
  delete (m as { errorMessage?: string }).errorMessage;
  queueMicrotask(() => {
    const empty = structuredClone({ ...m, content: [] });
    stream.push({ type: "start", partial: empty });
    stream.push({ type: "text_start", contentIndex: 0, partial: structuredClone({ ...m, content: [{ type: "text" as const, text: "" }] }) });
    stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: structuredClone(m) });
    stream.push({ type: "text_end", contentIndex: 0, content: text, partial: structuredClone(m) });
    stream.push({ type: "done", reason: "stop", message: m });
    stream.end(m);
  });
  return stream;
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
