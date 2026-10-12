/**
 * 确认卡依据里的预览数字是不是这个指标自己的（走查 12 建议：「获得积分合计」的预览栏贴的是兑换率的预览——
 * 模型把同一句「9 月：整体 45.4%（普通 67.9%…）」抄给了一批里的四个指标；数字在本会话的试算结果里都找得到，「未核对」标不出来）。
 *
 * 按指标名把本会话的试算结果分开（preview_metric / compute_metric 的结果带 metric 名）：
 * 同一句预览写在这批的几个指标上，其中一个指标的试算结果对得上，其余的自己没有试算、或自己的试算结果里找不到这些数，就是抄错了。
 * 只认「同一句预览抄给了这批里别的指标」（数字碰巧相同的不算，例如订单金额和获得积分都是 11,882；选项用临时名字试算的也不算）。纯函数。
 */
import { shownNumbers, unbackedNumbers } from "./number-provenance.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const tail = (n: string) => n.slice(n.lastIndexOf(".") + 1);

export type ForeignPreview = { index: number; name: string; from: string };

/** 一条试算结果算的是哪个指标（preview_metric 的 metric 是名字；compute_metric 的是 { name }） */
export function resultMetricName(v: unknown): string | null {
  if (!isObj(v)) return null;
  const m = v.metric;
  if (typeof m === "string" && m) return m;
  if (isObj(m) && typeof m.name === "string" && m.name) return m.name;
  return null;
}

/**
 * changes 里预览贴错的指标（下标、指标名、数字其实来自哪个指标）。byMetric：本会话按指标名（去掉作用域前缀）分开的试算数字。
 */
export function foreignPreviews(changes: unknown[], byMetric: Map<string, number[]>): ForeignPreview[] {
  // 这批里每个指标写的预览（按去掉作用域前缀的名字）
  const previewOf = new Map<string, Set<string>>();
  for (const c of changes) {
    if (!isObj(c) || c.kind !== "metric" || typeof c.name !== "string" || !isObj(c.evidence) || typeof c.evidence.preview !== "string") continue;
    const k = tail(c.name);
    previewOf.set(k, (previewOf.get(k) ?? new Set()).add(c.evidence.preview));
  }
  const out: ForeignPreview[] = [];
  changes.forEach((c, index) => {
    if (!isObj(c) || c.kind !== "metric" || c.op === "remove" || typeof c.name !== "string" || !isObj(c.evidence) || typeof c.evidence.preview !== "string") return;
    const text = c.evidence.preview;
    if (!shownNumbers(text).length) return;
    const me = tail(c.name);
    const own = byMetric.get(me);
    if (own && !unbackedNumbers([text], own).length) return;
    for (const [other, nums] of byMetric) {
      if (other === me || !(previewOf.get(other) ?? new Set()).has(text)) continue;
      if (!unbackedNumbers([text], nums).length) {
        out.push({ index, name: c.name, from: other });
        return;
      }
    }
  });
  return out;
}
