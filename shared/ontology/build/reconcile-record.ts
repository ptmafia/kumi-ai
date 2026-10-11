/**
 * 记在草稿 build.reconcile 里的对账结果（计划 M2-4 reconcile_totals；M2-6 的发布门槛与检查卡读它）。
 * 对账要调平台，发布检查在事务里不能调网络，所以发布时只读这里记下的最近一次结果。前后端共用、纯函数。
 */
import { msg, translate, type Locale } from "../../i18n/index.ts";

export type StoredReconcileItem = {
  measure: string;
  title: string;
  platform: string;
  /** 本体算出的合计 / 平台后台的合计 */
  ontology?: number;
  platformTotal?: number;
  /** 相对差异（0.003 = 0.3%）；平台合计是 0 时为 null */
  diffPct?: number | null;
  within?: boolean;
  tolerance?: number;
  /** 差异来源提示（时区、币种、截断） */
  notes?: string[];
  /** 这一项算不了的原因 */
  error?: string;
};

export type StoredReconcile = {
  at: number;
  /** 对账时草稿的定义哈希（之后改过定义，结果可能过时） */
  draftHash: string;
  period: { from: string; to: string };
  allWithin: boolean;
  results: StoredReconcileItem[];
};

export function storedReconcileOf(build: unknown): StoredReconcile | null {
  const r = build && typeof build === "object" ? (build as Record<string, unknown>).reconcile : null;
  if (!r || typeof r !== "object") return null;
  const o = r as StoredReconcile;
  if (typeof o.at !== "number" || !Array.isArray(o.results) || !o.period) return null;
  return o;
}

/** 超出容差的项（算不了的不算超出） */
export const reconcileOutOfTolerance = (r: StoredReconcile): StoredReconcileItem[] => r.results.filter((x) => x.within === false);

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(Math.abs(v) * 1000) / 10}%`);

export const RECONCILE_OK = msg("和平台对账：{n} 项都在容差内（{items}）");
export const RECONCILE_OUT = msg("和平台对账：{items} 超出容差");
export const RECONCILE_NONE = msg("和平台对账：没有能对的项");
export const RECONCILE_ITEM = msg("{title}（{platform}）差 {pct}");

export function reconcileItemText(x: StoredReconcileItem, locale: Locale = "zh"): string {
  return translate(locale, RECONCILE_ITEM, { title: x.title, platform: x.platform, pct: pct(x.diffPct) });
}

/** 一句话：「和平台对账：2 项都在容差内（花费（Meta）差 0.3%、……）」 */
export function reconcileLine(r: StoredReconcile, locale: Locale = "zh"): string {
  const done = r.results.filter((x) => x.within !== undefined);
  const out = reconcileOutOfTolerance(r);
  if (!done.length) return translate(locale, RECONCILE_NONE);
  const join = (xs: StoredReconcileItem[]) => xs.map((x) => reconcileItemText(x, locale)).join(translate(locale, "、"));
  return out.length ? translate(locale, RECONCILE_OUT, { items: join(out) }) : translate(locale, RECONCILE_OK, { n: done.length, items: join(done) });
}
