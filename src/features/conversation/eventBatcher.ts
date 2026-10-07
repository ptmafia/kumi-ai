/**
 * text_delta 按动画帧合并（F6）：模型每吐一个 token 就派发一次会让整个会话每秒重渲染几十次。
 * 同一帧里连续的 text_delta 合并成一个（文本按顺序拼接，id / createdAt 取最后一个，游标照样前进）；
 * 任何其他事件（含 run_finished）到达时先把攒着的 delta 同步派发掉，再派发它——事件顺序不变。
 * 不依赖 React 与浏览器：schedule 由调用方注入（浏览器里是 requestAnimationFrame）。
 */
import type { RunEvent } from "./runState";

export type FrameScheduler = (cb: () => void) => () => void;

export const animationFrame: FrameScheduler = (cb) => {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(cb);
    return () => cancelAnimationFrame(id);
  }
  const t = setTimeout(cb, 16);
  return () => clearTimeout(t);
};

export function createDeltaBatcher(dispatch: (e: RunEvent) => void, schedule: FrameScheduler = animationFrame) {
  let pending: RunEvent | null = null;
  let cancel: (() => void) | null = null;

  const flush = () => {
    cancel?.();
    cancel = null;
    if (!pending) return;
    const e = pending;
    pending = null;
    dispatch(e);
  };

  return {
    push(e: RunEvent) {
      if (e.type !== "text_delta") {
        flush();
        dispatch(e);
        return;
      }
      pending = pending ? { ...e, data: { ...e.data, delta: (pending.data?.delta ?? "") + (e.data?.delta ?? "") } } : e;
      if (!cancel)
        cancel = schedule(() => {
          cancel = null;
          flush();
        });
    },
    flush,
    /** 订阅过期：丢弃攒着的、取消排着的帧 */
    dispose() {
      cancel?.();
      cancel = null;
      pending = null;
    },
  };
}
