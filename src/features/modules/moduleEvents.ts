/**
 * 编辑层的「改好了一笔」事件（运行事件 module_edited，server/modules/tools.ts）在前端的小总线：
 * 会话的事件流（useRunStream）收到新鲜的 module_edited 就发到这里，打开着的编辑器（AiPanel 的 onEdited）按资产 id 认领，
 * 落地页应用同一组 op、表单直接换成新草稿（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4）。
 * 回放到的旧事件不发（runEventEffect 只放新鲜的）：编辑器打开时本来就读的是最新草稿。
 */
import type { ModuleEditedEvent } from "@/features/conversation/runEvents";

export type { ModuleEditedEvent };

const listeners = new Set<(e: ModuleEditedEvent) => void>();

export function emitModuleEdited(e: ModuleEditedEvent): void {
  for (const fn of [...listeners]) {
    try {
      fn(e);
    } catch (err) {
      console.error(err);
    }
  }
}

/** 订阅某一份资产的改动；返回取消订阅（可以直接当 useEffect 的清理函数） */
export function onModuleEdited(assetId: string, fn: (e: ModuleEditedEvent) => void): () => void {
  const f = (e: ModuleEditedEvent) => {
    if (e.assetId === assetId) fn(e);
  };
  listeners.add(f);
  return () => void listeners.delete(f);
}
