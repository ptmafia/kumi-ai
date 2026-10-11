// 可见范围的钩子（P1 设计 §2.2.2「为以后的按负责人 / 代理商限定可见范围留位置」；计划 N2）。
// 所有读对象的入口都经过它：已存对象的查询 / 计数 / 聚合 / 导出 / 指标的已存扫描（objects.ts 的 storedTarget 与 queryObjects 一族）、
// 实时查询（live.ts 的 fetchLive，指标的实时取数也走它）。应用读本体（N8）同样走这两个入口。
// P1 恒返回 null（本体设置 access 只有 { mode: "all" }）；P2 按 access 策略返回 where 条件（例如 { owner: "me" }），
// 调用方用 scopedWhere 合并进自己的条件。
import type { Context } from "../store";

export type ScopeWhere = Record<string, unknown>;

/** 测试打桩用：替换实现、数调用次数 */
export const scopeHook: { impl: (ctx: Context, type: string) => ScopeWhere | null; calls: { type: string; via: string }[] | null } = {
  impl: () => null,
  calls: null,
};

/** 这个人看这个类型时要额外加的条件；null = 不限（P1 恒为 null） */
export function scopeFilter(ctx: Context, type: string, via = "query"): ScopeWhere | null {
  scopeHook.calls?.push({ type, via });
  return scopeHook.impl(ctx, type);
}

/** 把可见范围合并进 where（同名条件以可见范围为准：范围更严） */
export function scopedWhere(ctx: Context, type: string, where: unknown, via: string): unknown {
  const s = scopeFilter(ctx, type, via);
  if (!s) return where;
  const base = where && typeof where === "object" && !Array.isArray(where) ? (where as Record<string, unknown>) : {};
  return { ...base, ...s };
}
