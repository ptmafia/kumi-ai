// Kumi 用的模型低于推荐水平时、关键环节的一句提示（server/engine/model-hint.ts 发 run_notice，data.model 是这个形状；
// 界面 src/features/conversation/ModelNoticeLine.tsx 按当前语言出字）
/** metric_change 改本体 / 口径；table 分析上传的表格；multi_hop 跨层级 / 跨数据源的维度 */
export type ModelMoment = "metric_change" | "table" | "multi_hop";
/** current：现在用的（Kumi 模型写模型名，自带 Key 的写连接名）；recommended：推荐的模型名 */
export type ModelNotice = { moment: ModelMoment; current: string; recommended: string };

const MOMENTS: readonly ModelMoment[] = ["metric_change", "table", "multi_hop"];
/** run_notice 的 data.model → ModelNotice；不是这个形状返回 null */
export function parseModelNotice(v: unknown): ModelNotice | null {
  const x = v as Partial<ModelNotice> | null | undefined;
  if (!x || typeof x !== "object" || !MOMENTS.includes(x.moment as ModelMoment) || typeof x.current !== "string" || typeof x.recommended !== "string") return null;
  return { moment: x.moment as ModelMoment, current: x.current.slice(0, 120), recommended: x.recommended.slice(0, 80) };
}
