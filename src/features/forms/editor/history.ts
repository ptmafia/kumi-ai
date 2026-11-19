/**
 * 编辑器自己的撤销栈（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4「撤销」）：⌘Z 撤的是编辑器的历史，
 * 包括 AI 应用的那一步；撤完照常自动保存。存整份快照（表单不大），纯函数，React 接线在 useFormEditor。
 * 同一处连续输入（同一个 key，间隔不到 COALESCE_MS）并成一步，免得一个字一步。
 */
export type History<T> = { past: T[]; future: T[]; lastKey: string | null; lastAt: number };

const LIMIT = 100;
const COALESCE_MS = 1200;

export const initialHistory = <T>(): History<T> => ({ past: [], future: [], lastKey: null, lastAt: 0 });

/** 记下改动之前的样子（before）；key 相同且挨得近时不再多记一步 */
export function historyPush<T>(h: History<T>, before: T, o: { key?: string; at: number }): History<T> {
  const key = o.key ?? null;
  if (key && key === h.lastKey && o.at - h.lastAt < COALESCE_MS && h.past.length) return { ...h, future: [], lastAt: o.at };
  return { past: [...h.past, before].slice(-LIMIT), future: [], lastKey: key, lastAt: o.at };
}

/** 撤销：current 是现在的样子；没有可撤的返回 null */
export function historyUndo<T>(h: History<T>, current: T): { history: History<T>; value: T } | null {
  const prev = h.past[h.past.length - 1];
  if (prev === undefined) return null;
  return { history: { past: h.past.slice(0, -1), future: [current, ...h.future], lastKey: null, lastAt: 0 }, value: prev };
}

export function historyRedo<T>(h: History<T>, current: T): { history: History<T>; value: T } | null {
  const next = h.future[0];
  if (next === undefined) return null;
  return { history: { past: [...h.past, current], future: h.future.slice(1), lastKey: null, lastAt: 0 }, value: next };
}
