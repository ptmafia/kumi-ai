import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

/**
 * 强制推理端点的自愈层。
 *
 * OpenRouter 上一部分模型（qwen3.8-max 等）不允许关掉推理。而 pi-ai 对
 * provider="openrouter" 走 thinkingFormat "openrouter" 分支：Agent 把档位设成
 * "off"（streamOptionsFor 因此不传 reasoning）时，它会主动补一个
 * `reasoning: {effort:"none"}` 进请求体（openai-completions.js:687-696），于是这
 * 类端点必定 400：
 *   "Reasoning is mandatory for this endpoint and cannot be disabled."
 *
 * 这个约束在请求发出前无从判别——OpenRouter 的 /models 不暴露它，模型 id 也没有
 * 可靠特征——所以只能拿首个请求的失败当探针：一旦确认踩中，就把 model 的
 * thinkingLevelMap.off 标成 null（pi-ai 里 null 的语义就是"该档位不支持"，见
 * types.d.ts:725），让它彻底不发 reasoning 字段，再静默重跑一次。
 *
 * 只在"还没吐出任何事件"时重跑：已经有内容落地再重来会把同一段话说两遍。
 *
 * 搬迁说明（Task 17 D 阶段）：这几个符号原先定义在 server/runtime.ts（旧运行时）
 * 里，但唯一的生产消费方是 server/engine/models.ts（新运行时 Harness 用的
 * Models/Provider 编译层）——依赖方向是反的。旧运行时下一步会被大量删除代码
 * （被 AgentHarness 取代的部分），为了不让这几个仍在被依赖的符号被一并删掉，
 * 搬到 server/engine/ 下。server/runtime.ts 自己的 streamFor() 仍然从这里
 * import withMandatoryReasoningRetry 复用同一份实现，是否保留 streamFor 本身
 * 留给"删除旧运行时"那一步判断。
 */
const MANDATORY_REASONING = /reasoning is mandatory/i;
export function isMandatoryReasoningError(event: {
  type: string;
  error?: { errorMessage?: string };
}) {
  return (
    event.type === "error" &&
    typeof event.error?.errorMessage === "string" &&
    MANDATORY_REASONING.test(event.error.errorMessage)
  );
}
function errorMessageFor(model: any, e: unknown) {
  return {
    role: "assistant",
    content: [],
    api: model?.api,
    provider: model?.provider,
    model: model?.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage: e instanceof Error ? e.message : String(e),
    timestamp: Date.now(),
  };
}
type StreamImpl = (model: any, context: any, options?: any) => any;
export function withMandatoryReasoningRetry<F extends StreamImpl>(impl: F): F {
  return ((model: any, context: any, options?: any) => {
    // 首次调用必须留在同步路径上：impl 的同步抛出（缺 apiKey 等）要原样抛给调用
    // 方，不能被下面的 async IIFE 吞成一个未处理的 rejection + 永远挂住的流。
    const first = impl(model, context, options);
    // 档位本来就要求推理时，这条错误不可能是 effort:"none" 引起的，重跑只会以同
    // 样的理由再失败一次。stream() 用 reasoningEffort，streamSimple() 用 reasoning；
    // Harness 那条路径也归到 reasoning——pi-agent-core 的
    // harness/execution/assistant.js:14 把 thinkingLevel 展开成
    // `...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel })`，档位关闭时
    // 该字段要么缺席要么是 undefined，两种都落进下面的重试分支，正是需要它的场景。
    //
    // ⚠️ 这里判的是真值（options?.reasoning）而不是存在性（"reasoning" in
    // options）。streamOptionsFor() 在档位关闭时是整个字段不给，调用方（旧运行时
    // 的 streamFn）拿到的 options 里没有这个 key；但 Harness 侧传下来的是
    // `{ reasoning: undefined }`——字段存在、值为 undefined。现在这条判断用的是
    // 真值测试，两种形状都能正确落进"需要重试"的分支。如果有人把它改成
    // `"reasoning" in options` 这类存在性判断，Harness 路径会因为 key 存在（哪怕
    // 值是 undefined）而误判成"档位已要求推理"，静默退化成永不重试——而旧路径
    // （key 干脆不存在）反而还正常，这种"一条路径坏、另一条路径看起来没事"的
    // 不对称性是这条警告要防的。
    if (options?.reasoning || options?.reasoningEffort) return first;
    const out = new AssistantMessageEventStream();
    void (async () => {
      let forwarded = 0;
      let mandatory: any;
      try {
        for await (const event of first) {
          if (forwarded === 0 && isMandatoryReasoningError(event)) {
            mandatory = event;
            break;
          }
          forwarded++;
          out.push(event);
        }
      } catch (e) {
        // 底层流迭代抛错（理论上 provider 都会收成 error 事件，但不能指望）：不能让它
        // 变成未处理的 rejection 顶掉进程，也不能让 out 永远不结束——收成一条 error 事件。
        out.push({ type: "error", reason: "error", error: errorMessageFor(model, e) } as any);
        out.end();
        return;
      }
      if (mandatory) {
        const patched = {
          ...model,
          thinkingLevelMap: { ...model.thinkingLevelMap, off: null },
        };
        let terminal = false;
        try {
          for await (const event of impl(patched, context, options)) {
            terminal ||= event.type === "done" || event.type === "error";
            out.push(event);
          }
        } catch {
          // 重试本身起不来（同步抛出）也走下面的兜底，不要用"重试失败"掩盖真实原因。
        }
        // 吞掉第一条 error 是这层包装独有的行为，终止事件的责任因此落在它身上：
        // 重试若抛了、或者空着结束，out.end() 不带 result 会让 result() 的 promise
        // 永远不 resolve——调用方挂死，且没有任何报错。包装之前原始 error 是直达
        // 调用方的，所以这是包装自己引入的退化，必须由它自己兜住。
        if (!terminal) out.push(mandatory);
      }
      out.end();
    })();
    return out;
  }) as F;
}
