/**
 * 在途保护（F9）：同一个操作（按 key 区分）还没返回时再触发，直接跳过，不重复发请求。
 * 用在插话、停止、取消排队这类连点会重复生效的操作上。不依赖 React。
 */
export type GuardResult<T> = { skipped: true } | { skipped: false; value: T };

export function createInflightGuard() {
  const busy = new Set<string>();
  return {
    busy: (key: string) => busy.has(key),
    async run<T>(key: string, fn: () => Promise<T>): Promise<GuardResult<T>> {
      if (busy.has(key)) return { skipped: true };
      busy.add(key);
      try {
        return { skipped: false, value: await fn() };
      } finally {
        busy.delete(key);
      }
    },
  };
}
