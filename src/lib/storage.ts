/**
 * 安全的 localStorage：无痕模式、存储被禁用（SecurityError）、配额已满、Node 测试环境（没有 localStorage）
 * 都不抛错——读不到就当没有，写不进去就算了。src 里碰 localStorage 一律走这里。
 */
const store = (): Storage | null => {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
};

export function readStorage(key: string): string | null {
  try {
    return store()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    store()?.setItem(key, value);
  } catch {
    // 写不进去就算了
  }
}

export function removeStorage(key: string): void {
  try {
    store()?.removeItem(key);
  } catch {
    // 同上
  }
}
