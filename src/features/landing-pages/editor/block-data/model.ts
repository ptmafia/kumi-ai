/**
 * 编辑器「区块数据」层的纯函数（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 15；设计 2026-11-22-ptengine-native-design.md §3.2）：
 * 数字格式、相对深浅（颜色只是辅助，数字始终在）、每块的读屏文案、层的状态优先级、画布上改过哪几块。
 * 数据来自 GET /landing-pages/:id/block-metrics（shared/landing-pages/block-metrics.ts）；这里不碰 DOM 以外的任何状态，测试见 tests/landing-pages-editor-data.test.ts。
 */
import type { BlockDevice, BlockMetricValues, BlockMetricsBlock, BlockMetricsResult, BlockRangeKind } from "../../../../../shared/landing-pages/block-metrics.ts";
import { t } from "@/lib/i18n";

// ── 查询 ─────────────────────────────────

export type DataRange = { kind: BlockRangeKind; from?: string; to?: string };
/** version：看以前的某一版（null = 线上这一版）；看以前的版本时 range 只能是 since_version（服务端口径） */
export type DataQuery = { device: BlockDevice; range: DataRange; version: number | null; goal: string | null };

export const queryString = (q: DataQuery, fresh = false): string => {
  const p = new URLSearchParams({ device: q.device });
  if (q.version !== null) p.set("version", String(q.version));
  else {
    p.set("range", q.range.kind);
    if (q.range.kind === "custom" && q.range.from && q.range.to) {
      p.set("from", q.range.from);
      p.set("to", q.range.to);
    }
  }
  if (q.goal) p.set("goal", q.goal);
  if (fresh) p.set("fresh", "1");
  return p.toString();
};

/** 编辑器的焦点帧 → 取数的设备 */
export const deviceOfFrame = (focus: "pc" | "mobile"): BlockDevice => (focus === "mobile" ? "phone" : "pc");

// ── 数字 ─────────────────────────────────

/** 比率（0–1）→「62%」；不到 10% 留一位小数（转化率常在这一档），去掉多余的 .0 */
export function fmtPct(rate: number): string {
  const v = rate * 100;
  const s = v < 10 ? (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "") : String(Math.round(v));
  return `${s}%`;
}

/** 秒 →「8 秒」「3.4 秒」「1 分 5 秒」 */
export function fmtSec(sec: number): string {
  if (sec < 10) return t("{n} 秒", { n: (Math.round(sec * 10) / 10).toFixed(1).replace(/\.0$/, "") });
  if (sec < 60) return t("{n} 秒", { n: Math.round(sec) });
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s ? t("{m} 分 {s} 秒", { m, s }) : t("{m} 分钟", { m });
}

/** 「11-20」：档案时区的日期（YYYY-MM-DD）只取月-日，跨年时带年 */
export function fmtDay(day: string, today = new Date().toISOString().slice(0, 10)): string {
  return day.slice(0, 4) === today.slice(0, 4) ? day.slice(5) : day;
}

// ── 指标 ─────────────────────────────────

export type MetricKey = "impressionRate" | "avgStaySec" | "exitRate" | "conversionRate";
export const METRIC_KEYS: readonly MetricKey[] = ["impressionRate", "avgStaySec", "exitRate", "conversionRate"];
export const metricLabel = (k: MetricKey): string => (k === "impressionRate" ? t("曝光率") : k === "avgStaySec" ? t("平均停留") : k === "exitRate" ? t("流失率") : t("转化率"));
export const fmtMetric = (k: MetricKey, m: BlockMetricValues): string | null => {
  const v = m[k];
  if (v === null || v === undefined) return null;
  return k === "avgStaySec" ? fmtSec(v) : fmtPct(v);
};
/** 越高越好（曝光、停留、转化）还是越高越糟（流失） */
const higherIsBetter = (k: MetricKey) => k !== "exitRate";

/**
 * 和全页平均比：比率按百分点、停留按秒；差得不多（不到 1 个点 / 1 秒）算持平。
 * tone：good / bad / neutral（只是辅助着色，文字本身说清了高低）。
 */
export function compareToAverage(k: MetricKey, m: BlockMetricValues, avg: BlockMetricValues | null): { text: string; tone: "good" | "bad" | "neutral" } | null {
  const v = m[k];
  const a = avg?.[k];
  if (v === null || v === undefined || a === null || a === undefined) return null;
  if (k === "avgStaySec") {
    const d = Math.round(v - a);
    if (Math.abs(v - a) < 1) return { text: t("与全页平均持平"), tone: "neutral" };
    return { text: d > 0 ? t("比全页平均长 {n} 秒", { n: d }) : t("比全页平均短 {n} 秒", { n: -d }), tone: d > 0 ? "good" : "bad" };
  }
  const pts = (v - a) * 100;
  if (Math.abs(pts) < 1) return { text: t("与全页平均持平"), tone: "neutral" };
  const n = Math.abs(pts) < 10 ? Math.round(Math.abs(pts) * 10) / 10 : Math.round(Math.abs(pts));
  const up = pts > 0;
  return { text: up ? t("比全页平均高 {n} 个点", { n }) : t("比全页平均低 {n} 个点", { n }), tone: up === higherIsBetter(k) ? "good" : "bad" };
}

/** 这块最该看的一项：流失率明显高于全页平均（≥ 1.5 倍且至少 5%）时是它，否则停留明显短（不到平均一半）时是停留，都没有则 null */
export function notableMetric(m: BlockMetricValues, avg: BlockMetricValues | null): MetricKey | null {
  if (!avg) return null;
  if (m.exitRate >= 0.05 && m.exitRate >= avg.exitRate * 1.5) return "exitRate";
  if (avg.avgStaySec > 0 && m.avgStaySec < avg.avgStaySec * 0.5) return "avgStaySec";
  return null;
}

// ── 相对深浅 ─────────────────────────────────

/** 深浅分 5 档（单一色相由浅到深；颜色只是辅助，数字始终显示） */
export const SHADE_STEPS = 5;
/** 第 step 档的颜色：数据色 1 与底色按比例混合（tokens 里的变量，暗色模式跟着变） */
export const shadeColor = (step: number): string => `color-mix(in oklab, var(--color-data-1) ${Math.round(((step + 1) / SHADE_STEPS) * 100)}%, var(--color-surface-2))`;

/** 按曝光率在有数据的区块里的相对位置给档位（0 最浅 … 4 最深）；只有一个值或全都一样时都给最深一档 */
export function shadeSteps(values: (number | null)[]): (number | null)[] {
  const nums = values.filter((v): v is number => v !== null);
  if (!nums.length) return values.map(() => null);
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return values.map((v) => (v === null ? null : max === min ? SHADE_STEPS - 1 : Math.min(SHADE_STEPS - 1, Math.floor(((v - min) / (max - min)) * SHADE_STEPS))));
}

// ── 每块的视图 ─────────────────────────────────

/**
 * 画布上一块的数据状态：
 *   ok / low_sample（曝光不到 100，数字仅供参考）/ new_block（这一版新加，还没有数据）/ no_data（这段时间没人看到）/
 *   not_tracked（这个设备上没进区块配置：这个宽度下不显示）/ draft_only（草稿里新加、还没发布）/ absent（在看的那一版没有这块）。
 */
export type BarKind = "ok" | "low_sample" | "new_block" | "no_data" | "not_tracked" | "draft_only" | "absent";

export type BarView = {
  id: string;
  /** 画布上从上往下第几块（1 起） */
  index: number;
  name: string;
  kind: BarKind;
  metrics: BlockMetricValues | null;
  previous: BlockMetricValues | null;
  /** 0–4，null = 没有数字可比 */
  shade: number | null;
  /** 画布上改过（与线上那一版的这块不一样）：数字是线上版的 */
  changed: boolean;
  notable: MetricKey | null;
};

/**
 * 把取到的区块数据对到画布上的块（canvas：按画布从上往下的块 id 与名字）。
 * viewingOld：在看以前的某一版——画布上有、那一版没有的块是 absent；否则是 draft_only（还没发布）。
 */
export function barViews(canvas: { id: string; name: string }[], result: Pick<BlockMetricsResult, "blocks" | "average">, opts: { changed: ReadonlySet<string>; viewingOld: boolean }): BarView[] {
  const byId = new Map<string, BlockMetricsBlock>(result.blocks.map((b) => [b.id, b]));
  const rows = canvas.map((c, i) => {
    const b = byId.get(c.id);
    const kind: BarKind = !b
      ? opts.viewingOld
        ? "absent"
        : "draft_only"
      : b.status === "ok"
        ? "ok"
        : b.status === "low_sample"
          ? "low_sample"
          : b.status === "not_tracked"
            ? "not_tracked"
            : b.isNew
              ? "new_block"
              : "no_data";
    const metrics = b && (kind === "ok" || kind === "low_sample") ? b.metrics : null;
    return { c, i, b, kind, metrics };
  });
  const shades = shadeSteps(rows.map((r) => r.metrics?.impressionRate ?? null));
  return rows.map((r, k) => ({
    id: r.c.id,
    index: r.i + 1,
    name: r.b?.name || r.c.name,
    kind: r.kind,
    metrics: r.metrics,
    previous: r.b?.previous ?? null,
    shade: shades[k] ?? null,
    changed: !!r.b && opts.changed.has(r.c.id),
    notable: r.metrics && r.kind === "ok" ? notableMetric(r.metrics, result.average) : null,
  }));
}

/** 没有数字时一句话说明（数据条上与读屏共用） */
export function barNote(kind: BarKind, version?: number | null): string | null {
  switch (kind) {
    case "low_sample":
      return t("曝光少于 100 次，数字仅供参考");
    case "new_block":
      return t("这一版新加，还没有数据");
    case "no_data":
      return t("这段时间没人看到这块");
    case "not_tracked":
      return t("这个设备上不显示这块");
    case "draft_only":
      return t("还没发布，没有数据");
    case "absent":
      return version ? t("第 {v} 版没有这块", { v: version }) : t("那一版没有这块");
    default:
      return null;
  }
}

/** 数据条显示哪几项：高度够放全部就全给；不够时曝光率 + 最该看的一项（没有就流失率）；只放得下一行时给最该看的那一项（没有就曝光率）。其余悬停 / 聚焦展开 */
export function visibleMetrics(v: BarView, heightPx: number, hasConversion: boolean): MetricKey[] {
  const all = METRIC_KEYS.filter((k) => k !== "conversionRate" || (hasConversion && v.metrics?.conversionRate !== null && v.metrics?.conversionRate !== undefined));
  if (heightPx >= 18 * all.length + 26) return all;
  if (heightPx >= 18 * 2 + 10) return ["impressionRate", v.notable ?? "exitRate"];
  return [v.notable ?? "impressionRate"];
}

/** 读屏：「区块 3（中段 CTA）· 曝光率 62%，平均停留 8 秒，流失率 21%」；没有数字的块读说明；画布上改过的加一句 */
export function blockAriaLabel(v: BarView, version?: number | null): string {
  const head = v.name ? t("区块 {n}（{name}）", { n: v.index, name: v.name }) : t("区块 {n}", { n: v.index });
  const parts: string[] = [];
  if (v.metrics) {
    for (const k of METRIC_KEYS) {
      const s = fmtMetric(k, v.metrics);
      if (s) parts.push(`${metricLabel(k)} ${s}`);
    }
  }
  const body = parts.join(t("，"));
  const notes = [barNote(v.kind, version), v.notable ? (v.notable === "exitRate" ? t("流失率明显高于全页平均") : t("停留明显短于全页平均")) : null, v.changed ? t("画布上改过，数字是线上版的") : null].filter(Boolean);
  return [`${head} · ${body || notes.shift() || ""}`, ...notes].join(t("。"));
}

// ── 层的状态 ─────────────────────────────────

/**
 * 数据层此刻显示什么（按优先级取第一个成立的）：
 *   loading（还没有这组参数的结果）→ error（取数失败，给重试）→ not_ready（分析状态取不到数：没发布 / Kumi 地址 / … 与发布页同一句话与按钮）→
 *   page（只有整页数据：区块配置没就绪或对不上，说明原因）→ blocks（区块级）。
 * notices：叠在上面的提示（不改变主状态）——看以前的版本、草稿已改未发布、样本不足、时间跨了版本、采集中。
 * 草稿改过不会盖掉「未就绪」：先要能取到数，草稿提示才有意义。
 */
export type LayerMode = "loading" | "error" | "not_ready" | "page" | "blocks";
export type LayerNotice = "viewing_old" | "draft_changed" | "insufficient" | "spans_versions" | "collecting";

export function layerMode(input: { result: BlockMetricsResult | null; loading: boolean; error: unknown }): LayerMode {
  if (input.loading || (!input.result && !input.error)) return "loading";
  if (input.error || !input.result) return "error";
  if (input.result.level === "none") return "not_ready";
  return input.result.level === "page" ? "page" : "blocks";
}

export function layerNotices(result: BlockMetricsResult, o: { viewingOld: boolean; draftChanged: boolean }): LayerNotice[] {
  if (result.level === "none") return [];
  const out: LayerNotice[] = [];
  if (o.viewingOld) out.push("viewing_old");
  else if (o.draftChanged) out.push("draft_changed");
  if (result.state.state === "collecting") out.push("collecting");
  if (result.insufficient) out.push("insufficient");
  if (!o.viewingOld && result.range?.spansVersions) out.push("spans_versions");
  return out;
}

// ── 画布上改过哪几块 ─────────────────────────────────

/**
 * 草稿与线上那一版按块比：同一个 data-pt-id 的元素序列化后不一样就算改过；草稿里没有的块不算（画布上看不到）。
 * removed：线上有、草稿里删掉的块数（算进「N 处未发布的改动」）。用同一个解析器解析两份源，序列化差异不会误报。
 */
export function changedBlocks(draft: Document, live: Document, ids: readonly string[]): { changed: Set<string>; removed: number } {
  const changed = new Set<string>();
  let removed = 0;
  const sel = (id: string) => `[data-pt-id="${id.replace(/["\\]/g, "\\$&")}"]`;
  for (const id of ids) {
    const a = draft.querySelector(sel(id));
    const b = live.querySelector(sel(id));
    if (!a && b) removed += 1;
    else if (a && b && a.outerHTML !== b.outerHTML) changed.add(id);
  }
  return { changed, removed };
}
