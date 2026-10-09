/**
 * 长期记忆（memoryEnabled）与「允许保存记忆」（memoryWrite）的联动——保存记忆要有长期记忆。
 * 新建页「调整」弹层（createModel.ts）、编辑页「高级 · 权限」与「能力」（AdvancedTab / CapabilitiesTab）、
 * 编辑器保存（model.ts）、服务端保存（store.ts validateResource）共用这一处，不各写一遍：
 * - 打开允许保存记忆 → 一并打开长期记忆（不灰掉让人去找长期记忆在哪）
 * - 关掉允许保存记忆 → 不动长期记忆
 * - 关掉长期记忆 → 允许保存记忆跟着关
 * - 保存时（含经 API 直接保存）：没开长期记忆，允许保存记忆一律存成关
 */
export type MemoryFlags = { memoryEnabled: boolean; memoryWrite: boolean };

export function setMemoryWrite<T extends MemoryFlags>(f: T, on: boolean): T {
  return on ? { ...f, memoryEnabled: true, memoryWrite: true } : { ...f, memoryWrite: false };
}

export function setMemoryEnabled<T extends MemoryFlags>(f: T, on: boolean): T {
  return on ? { ...f, memoryEnabled: true } : { ...f, memoryEnabled: false, memoryWrite: false };
}

export function clampMemory<T extends MemoryFlags>(f: T): T {
  return f.memoryWrite && !f.memoryEnabled ? { ...f, memoryWrite: false } : f;
}

/** 只取这两个字段（编辑器 form.update 只改这两项，不拿渲染时的整份草稿覆盖别的字段） */
export const memoryFlags = (f: MemoryFlags): MemoryFlags => ({ memoryEnabled: f.memoryEnabled, memoryWrite: f.memoryWrite });
