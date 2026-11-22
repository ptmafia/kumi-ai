/**
 * 区块数据建议卡上的文字（纯函数，tests/landing-pages-block-ai.test.ts 测）：证据一行、改动一处、数据来源一行、「让 AI 改这块」带上的话。
 * 数字照服务端从区块数据里取的写（shared/landing-pages/block-suggestions.ts），格式与数据层同一套（model.ts fmtPct / fmtSec）。
 */
import type { BlockSuggestionsDetails, SuggestionChange, SuggestionEvidence } from "../../../../../shared/landing-pages/block-suggestions.ts";
import type { BlockMetricValues } from "../../../../../shared/landing-pages/block-metrics.ts";
import { t } from "@/lib/i18n";
import { fmtDay, fmtPct, fmtSec, metricLabel, type MetricKey } from "./model";

const isSec = (m: string) => m === "avgStaySec" || m === "avgDurationSec";
export const evidenceMetricLabel = (m: SuggestionEvidence["metric"]): string =>
  m === "bounceRate" ? t("跳出率") : m === "avgDurationSec" ? t("平均停留") : m === "exitRate" ? t("流失率") : metricLabel(m as MetricKey);
const fmt = (m: string, v: number) => (isSec(m) ? fmtSec(v) : fmtPct(v));

/** 「第 4 块「中段 CTA」流失率 24%」/「整页跳出率 42%」 */
export function evidenceHead(e: SuggestionEvidence): string {
  const metric = evidenceMetricLabel(e.metric);
  return e.block ? t("第 {n} 块「{name}」{metric} {value}", { n: e.block.n, name: e.block.name, metric, value: fmt(e.metric, e.value) }) : t("整页{metric} {value}", { metric, value: fmt(e.metric, e.value) });
}
/** 对比那半句：「全页平均 12%」/「第 2 版 18%」；不比为 null */
export function evidenceCompare(e: SuggestionEvidence): string | null {
  if (!e.compare) return null;
  const v = fmt(e.metric, e.compare.value);
  return e.compare.against === "page" ? t("全页平均 {value}", { value: v }) : t("第 {v} 版 {value}", { v: e.compare.version ?? "", value: v });
}
/** 证据整句（读屏、修订标签同口径） */
export const evidenceLine = (e: SuggestionEvidence): string => {
  const c = evidenceCompare(e);
  return c ? t("{head}，{compare}", { head: evidenceHead(e), compare: c }) : evidenceHead(e);
};

/** 改动里的一处：「改文案「…」」「新增「用户之声」」「移动「FAQ」」 */
export function changeLine(c: SuggestionChange): string {
  const where = c.block ? t("「{name}」", { name: c.block }) : "";
  switch (c.kind) {
    case "text":
      return where ? t("{where}的文案", { where }) : t("一处文案");
    case "style":
      return where ? t("{where}的样式", { where }) : t("一处样式");
    case "insert":
      return where ? t("新增{where}", { where }) : t("新增一块内容");
    case "delete":
      return where ? t("删掉{where}里的一处", { where }) : t("删掉一处");
    case "move":
      return where ? t("移动{where}", { where }) : t("移动一处");
    default:
      return where ? t("重写{where}", { where }) : t("重写一处");
  }
}
/** 改动摘要一行：「改 2 处：「中段 CTA」的文案；移动「用户之声」」（同一句只写一次） */
export function changesSummary(changes: SuggestionChange[]): string {
  const lines = [...new Set(changes.map(changeLine))];
  const shown = lines.slice(0, 3).join(t("；"));
  return t("改 {n} 处：{list}", { n: changes.length, list: lines.length > 3 ? t("{list} 等", { list: shown }) : shown });
}

/** 数据来源一行：「手机 · 第 3 版上线以来（11-21 起）」/「按页面内容（还没有区块数据）」 */
export function sourceLine(d: Pick<BlockSuggestionsDetails, "device" | "range" | "version" | "level">): string {
  if (d.level === "none") return t("按页面内容（还没有区块数据）");
  const device = d.device === "phone" ? t("手机") : "PC";
  const r = d.range;
  const range = !r
    ? ""
    : r.kind === "since_version"
      ? d.version
        ? t("第 {v} 版上线以来（{day} 起）", { v: d.version, day: fmtDay(r.from) })
        : t("这一版上线以来")
      : r.kind === "7d"
        ? t("最近 7 天")
        : r.kind === "30d"
          ? t("最近 30 天")
          : `${fmtDay(r.from)} – ${fmtDay(r.to)}`;
  const level = d.level === "page" ? t("整页数据") : "";
  return [device, range, level].filter(Boolean).join(" · ");
}

/** 发给 AI 的设备与范围（与数据层当前的一致）：「手机 · 这一版上线以来」 */
export function scopeText(device: "pc" | "phone", range: { kind: string; from?: string; to?: string }): string {
  const d = device === "phone" ? t("手机") : "PC";
  const r = range.kind === "7d" ? t("最近 7 天") : range.kind === "30d" ? t("最近 30 天") : range.kind === "custom" && range.from && range.to ? `${range.from} – ${range.to}` : t("这一版上线以来");
  return `${d} · ${r}`;
}

/** 芯片「根据区块数据给建议」发出去的话（带上数据层的设备与范围，模型照着取数） */
export const suggestAllText = (scope: string): string => t("根据区块数据给建议（{scope}）", { scope });

/** 「让 AI 改这块」发出去的话：块、它的数字与全页平均（模型再用工具取一遍，数字以工具为准） */
export function fixBlockText(b: { n: number; name: string; metrics: BlockMetricValues | null }, avg: BlockMetricValues | null, scope: string): string {
  const parts: string[] = [];
  const m = b.metrics;
  if (m) {
    const keys: MetricKey[] = ["impressionRate", "avgStaySec", "exitRate", ...(m.conversionRate !== null ? (["conversionRate"] as MetricKey[]) : [])];
    for (const k of keys) {
      const v = m[k];
      if (v === null || v === undefined) continue;
      const a = avg?.[k];
      const val = k === "avgStaySec" ? fmtSec(v) : fmtPct(v);
      parts.push(a === null || a === undefined ? t("{metric} {value}", { metric: metricLabel(k), value: val }) : t("{metric} {value}（全页平均 {avg}）", { metric: metricLabel(k), value: val, avg: k === "avgStaySec" ? fmtSec(a) : fmtPct(a) }));
    }
  }
  return parts.length
    ? t("根据区块数据给第 {n} 块「{name}」出改进建议：{data}（{scope}）", { n: b.n, name: b.name, data: parts.join(t("，")), scope })
    : t("根据区块数据给第 {n} 块「{name}」出改进建议（{scope}）", { n: b.n, name: b.name, scope });
}
