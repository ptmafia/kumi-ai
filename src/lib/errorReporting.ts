/**
 * 前端错误上报的唯一入口（F3）：错误边界与全局 error / unhandledrejection 都走 reportError。
 * 现在只写 console；以后接上报服务时用 setErrorReporter 换掉实现即可，调用方不用改。
 */
export type ErrorContext = { source: string } & Record<string, unknown>;
export type ErrorReporter = (error: Error, ctx: ErrorContext) => void;

const consoleReporter: ErrorReporter = (error, ctx) => console.error(`[${ctx.source}]`, error, ctx);
let reporter: ErrorReporter = consoleReporter;

/** 换掉上报实现；返回恢复原实现的函数 */
export function setErrorReporter(next: ErrorReporter): () => void {
  const prev = reporter;
  reporter = next;
  return () => void (reporter = prev);
}

const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(typeof e === "string" ? e : JSON.stringify(e) ?? String(e)));

export function reportError(error: unknown, ctx: ErrorContext): void {
  try {
    reporter(toError(error), ctx);
  } catch {
    // 上报自己出错不能再抛
  }
}

/** 挂上全局 error / unhandledrejection 监听（main.tsx 调一次）；返回卸载函数 */
export function installGlobalErrorHandlers(target: EventTarget = globalThis as unknown as EventTarget): () => void {
  const onError = (e: Event) => {
    const ev = e as ErrorEvent;
    reportError(ev.error ?? ev.message, { source: "window.error" });
  };
  const onRejection = (e: Event) => reportError((e as PromiseRejectionEvent).reason, { source: "unhandledrejection" });
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
