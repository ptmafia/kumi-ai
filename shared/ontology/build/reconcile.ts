/**
 * 对账的比较部分（计划 M2-3；设计 §3.2「花费 ±1%，订单数 ±2%，收入写明差异来源」）：本体路径算出的合计 vs 平台原生合计。
 * 纯函数；取数在 server/ontology/build/reconcile.ts。
 */
import { msg } from "../../i18n/index.ts";
import type { BuildNote } from "./profile.ts";

/** 默认容差：花费 ±1%，订单数 ±2%（设计 §3.2）；其他 ±1% */
export const RECONCILE_TOLERANCE = { spend: 0.01, orders: 0.02, default: 0.01 } as const;

export type TotalsComparison = {
  ours: number | null;
  theirs: number | null;
  /** ours − theirs */
  diff: number | null;
  /** (ours − theirs) ÷ |theirs|；平台是 0 时为 null */
  diffPct: number | null;
  tolerance: number;
  within: boolean;
  /** 一句话结论 + 差异来源提示（时区、币种、截断） */
  notes: BuildNote[];
};

const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * 比较两个合计。context 给差异来源提示用：两边的币种 / 时区不同、本体这边被截断。
 */
export function compareTotals(
  ours: number | null | undefined,
  theirs: number | null | undefined,
  tolerance: number,
  context: { title?: string; source?: string; currencies?: { ours?: string; theirs?: string }; timezones?: { ours?: string; theirs?: string }; truncated?: boolean } = {},
): TotalsComparison {
  const o = ours ?? null;
  const t = theirs ?? null;
  const notes: BuildNote[] = [];
  const title = context.title ?? msg("build::合计");
  const source = context.source ?? msg("build::平台");
  if (o === null || t === null) {
    notes.push({ message: msg("{title}：{side}没有数字，没法对账"), params: { title, side: o === null ? msg("build::本体") : source } });
    return { ours: o, theirs: t, diff: null, diffPct: null, tolerance, within: false, notes };
  }
  const diff = r6(o - t);
  const diffPct = t === 0 ? (o === 0 ? 0 : null) : r6((o - t) / Math.abs(t));
  const within = diffPct !== null && Math.abs(diffPct) <= tolerance + 1e-9;
  if (within) notes.push({ message: msg("{title}：本体 {ours}，{source} {theirs}，差 {pct}，在 ±{tol} 以内"), params: { title, ours: o, source, theirs: t, pct: pct(Math.abs(diffPct!)), tol: pct(tolerance) } });
  else
    notes.push(
      diffPct === null
        ? { message: msg("{title}：本体 {ours}，{source}是 0，对不上"), params: { title, ours: o, source } }
        : { message: msg("{title}：本体 {ours}，{source} {theirs}，差 {pct}，超过 ±{tol}"), params: { title, ours: o, source, theirs: t, pct: pct(Math.abs(diffPct)), tol: pct(tolerance) } },
    );
  const { currencies: cur, timezones: tz } = context;
  if (cur?.ours && cur.theirs && cur.ours !== cur.theirs) notes.push({ message: msg("两边币种不同（本体 {ours}，{source} {theirs}），金额要先换算再比"), params: { ours: cur.ours, theirs: cur.theirs, source } });
  if (tz?.ours && tz.theirs && tz.ours !== tz.theirs) notes.push({ message: msg("本体按 {ours} 切日期，{source}账户按 {theirs}，首尾两天的数字会有出入"), params: { ours: tz.ours, theirs: tz.theirs, source } });
  if (context.truncated) notes.push({ message: msg("本体这边的数据被截断了（超过单次查询上限），合计偏小：缩短日期范围再对一次") });
  if (!within && notes.length === 1) notes.push({ message: msg("差异不是时区或币种造成的：检查口径（测试单、退款、取消单）和映射") });
  return { ours: o, theirs: t, diff, diffPct, tolerance, within, notes };
}
