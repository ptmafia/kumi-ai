/**
 * 编辑器要的库组件目录（onLibraryComponentsNeeded）的排队规则：
 * 编辑器在打开的过程中（会话还没交到宿主手里）就会报「要这些组件」——那时没法交付，之前直接丢掉了这次请求，
 * 编辑器之后不会再问，库组件（含 Kumi 表单）就一直没有目录：画布里是空壳，预览导出因 COMPONENT_UNKNOWN 失败。
 * 这里把会话就位前的请求记下来，就位后一次补上；同一份会话里已经问过的不重复问。
 */
export function createLibraryRequests() {
  const asked = new Set<string>();
  const waiting = new Set<string>();
  return {
    /** 编辑器要 ids：会话还没就位（ready = false）就先记着，返回空；就位了返回这次要去取的（去掉问过的） */
    want(ids: string[], ready: boolean): string[] {
      if (!ready) {
        for (const x of ids) if (!asked.has(x)) waiting.add(x);
        return [];
      }
      const todo = [...new Set(ids)].filter((x) => !asked.has(x));
      for (const x of todo) {
        asked.add(x);
        waiting.delete(x);
      }
      return todo;
    },
    /** 会话就位：把之前记下的交出来（再走一遍 want） */
    takeWaiting(): string[] {
      const out = [...waiting];
      waiting.clear();
      return out;
    },
    /** 取失败：允许再问 */
    forget(ids: string[]): void {
      for (const x of ids) asked.delete(x);
    },
    /** 换了文档 / 会话：全部重来 */
    reset(): void {
      asked.clear();
      waiting.clear();
    },
  };
}

/** 预览导出失败的原因：core 抛的是结构化对象（{ code, … }），不一定是 Error，不能只读 message（读成 undefined 时预览一直转圈） */
export function exportErrorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  const o = e as { message?: unknown; code?: unknown } | null;
  if (o && typeof o.message === "string" && o.message) return o.message;
  if (o && typeof o.code === "string" && o.code) return o.code;
  return String(e ?? "unknown");
}
