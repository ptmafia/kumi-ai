/**
 * 「能做应用」（appCreator）与「能运行代码、处理文件（沙箱）」（sandboxTools）的联动——做应用要在沙箱里写代码、构建。
 * 开关按结果命名，依赖由系统处理（2026-10-09 用户裁定：用户看不出开沙箱和做应用有什么关系）：
 * - 打开能做应用 → 一并打开沙箱（不让人去找沙箱在哪）
 * - 关掉能做应用 → 不动沙箱
 * - 关掉沙箱 → 能做应用跟着关（沙箱开关旁写「「能做应用」需要它」）
 * - 保存时（含经 API 直接保存）：沙箱没开，能做应用一律存成关
 * 编辑页「高级 · 权限」与「能力 · 内置技能」、新建页「调整」（createModel.ts）、编辑器保存（model.ts）、
 * 服务端保存（store.ts validateResource）共用这一处，与 shared/agent-memory.ts 同一个写法。
 */
export type AppFlags = { sandboxTools: boolean; appCreator: boolean };

export function setAppCreator<T extends AppFlags>(f: T, on: boolean): T {
  return on ? { ...f, sandboxTools: true, appCreator: true } : { ...f, appCreator: false };
}

export function setSandboxTools<T extends AppFlags>(f: T, on: boolean): T {
  return on ? { ...f, sandboxTools: true } : { ...f, sandboxTools: false, appCreator: false };
}

export function clampApp<T extends Partial<AppFlags>>(f: T): T {
  return f.appCreator === true && f.sandboxTools !== true ? { ...f, appCreator: false } : f;
}

/** 只取这两个字段（编辑器 form.update 只改这两项） */
export const appFlags = (f: Partial<AppFlags>): AppFlags => ({ sandboxTools: f.sandboxTools === true, appCreator: f.appCreator === true });
