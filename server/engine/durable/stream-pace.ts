// 流式输出的提交节奏（性能报告 2026-10-13 §3.3「首字晚约 160ms」）。
//
// pi-durable 把部分输出（live.generation）按 progress.partialIntervalMs 合并提交，第一段也要等满一个间隔。Kumi 要的是
// 「第一段文字立即提交，之后按 SESSION_PROGRESS_MS（缺省 250ms）合批」：partialIntervalMs 设成 0（settings.ts），在交给
// Harness 的 Models 上包一层节拍器——模型的第一个带内容的事件立即放行，之后的事件攒起来、每个间隔成批放行一次，
// done / error 到了把攒着的连同它一起立即放行。成批放行的事件在同一串微任务里被 Harness 读完，0ms 的合并定时器在它们
// 之后才触发，所以每批只有一次提交。事件一个不丢、顺序不变，只是中间的部分输出最多晚一个间隔（与原来的合并提交相同）。
import type { Models } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

type Ev = { type: string; partial?: { content?: unknown[] } };

/** 包一条事件流：第一个带内容的事件立即放行，之后每 intervalMs 成批放行；结束事件立即放行 */
export function paceStream<S>(inner: S, intervalMs: number, now: () => number = () => performance.now()): S {
  const src = inner as unknown as AssistantMessageEventStream & AsyncIterable<Ev>;
  if (intervalMs <= 0 || typeof (src as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !== "function") return inner;
  const out = new AssistantMessageEventStream();
  // 结果与原流一致（含没有结束事件、靠 end(result) 给结果的情况）
  if (typeof src.result === "function") (out as { result: () => Promise<unknown> }).result = () => src.result();
  let held: Ev[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paced = false;
  let lastRelease = 0;
  const release = () => {
    clearTimeout(timer);
    timer = undefined;
    lastRelease = now();
    const batch = held;
    held = [];
    for (const e of batch) out.push(e as never);
  };
  void (async () => {
    try {
      for await (const ev of src) {
        if (ev.type === "done" || ev.type === "error") {
          release();
          out.push(ev as never);
          continue;
        }
        if (!paced) {
          out.push(ev as never);
          if (ev.partial?.content?.length) {
            paced = true;
            lastRelease = now();
          }
          continue;
        }
        held.push(ev);
        timer ??= setTimeout(release, Math.max(0, lastRelease + intervalMs - now()));
      }
    } catch {
      /* 事件流本身不抛错（错误是 error 事件）；万一抛了，收尾照常 */
    } finally {
      release();
      out.end();
    }
  })();
  return out as unknown as S;
}

/** 给 Harness 用的 Models：streamSimple 的事件流按 paceStream 放行，其余原样 */
export function pacedModels<M extends Models>(models: M, intervalMs: number): M {
  if (intervalMs <= 0) return models;
  return new Proxy(models, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (prop === "streamSimple" && typeof v === "function")
        return (...args: unknown[]) => paceStream((v as (...a: unknown[]) => unknown).apply(target, args), intervalMs);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
