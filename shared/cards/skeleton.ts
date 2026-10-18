// 卡片骨架（feat/card-speed，OpenUI 调研第 2 项）：show_card 的参数还在流式生成（或已经生成、还在核对）时，界面先显示的那部分——
// 类型、标题、副标题、列名 / 系列名 / 指标名、行名（表格的文字列、图表横轴里直接写的文字）。
// 数字一个都不带：数字要等 resolveCard 核对通过才显示（被退回的卡片不会先露出数字再撤回）。服务端（事件 card_partial）与
// 界面（还在跑的 show_card 步骤）都用这一个函数，骨架在两处一样。输入是任意形状（流式的部分参数），认不出的部分丢掉。纯函数。
import { SHOW_CARD_TYPES } from "./types.ts";

export type SkeletonColumn = { key: string; label: string; type: string };
export type CardSkeleton = {
  type: string;
  title: string;
  subtitle?: string;
  /** 表格的列；图表的横轴与系列 */
  columns?: SkeletonColumn[];
  x?: SkeletonColumn;
  series?: { key: string; label: string }[];
  kind?: string;
  /** 已经写出来的行：只有文字格（表格的文字 / 日期 / 链接列直接写的文字、图表横轴直接写的文字），数字位不带 */
  rows?: Record<string, string>[];
  /** 行是整行引用（{ $ref, map }）：行数要核对后才知道 */
  rowsRef?: true;
  /** 指标卡的指标名、变更对比的行名 */
  items?: { label: string }[];
};

const MAX_ROWS = 60;
const TEXT_TYPES = new Set(["text", "date", "link"]);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 200): string | undefined => (typeof v === "string" && v.trim() ? v.slice(0, max) : undefined);

function columnsOf(v: unknown, max: number): SkeletonColumn[] {
  if (!Array.isArray(v)) return [];
  const out: SkeletonColumn[] = [];
  for (const c of v.slice(0, max)) {
    const key = isObj(c) ? str(c.key, 80) : undefined;
    if (!key || !isObj(c)) continue;
    out.push({ key, label: str(c.label, 120) ?? "", type: str(c.type, 20) ?? "text" });
  }
  return out;
}

function rowsOf(v: unknown, textKeys: Set<string>): Record<string, string>[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, MAX_ROWS).map((r) => {
    const out: Record<string, string> = {};
    if (isObj(r)) for (const k of textKeys) if (typeof r[k] === "string") out[k] = (r[k] as string).slice(0, 200);
    return out;
  });
}

/** 部分参数 → 骨架；还没有类型或标题时 null（不显示） */
export function cardSkeleton(args: unknown): CardSkeleton | null {
  if (!isObj(args)) return null;
  const type = str(args.type, 20);
  const title = str(args.title, 80);
  if (!type || !title || !(SHOW_CARD_TYPES as readonly string[]).includes(type)) return null;
  const out: CardSkeleton = { type, title };
  const subtitle = str(args.subtitle, 160);
  if (subtitle) out.subtitle = subtitle;
  const d = isObj(args.data) ? args.data : {};
  if (type === "table") {
    const columns = columnsOf(d.columns, 12);
    if (columns.length) out.columns = columns;
    if (isObj(d.rows)) out.rowsRef = true;
    else if (Array.isArray(d.rows)) out.rows = rowsOf(d.rows, new Set(columns.filter((c) => TEXT_TYPES.has(c.type)).map((c) => c.key)));
  } else if (type === "chart") {
    const kind = str(d.kind, 20);
    if (kind) out.kind = kind;
    const x = isObj(d.x) && str(d.x.key, 80) ? { key: str(d.x.key, 80)!, label: str(d.x.label, 120) ?? "", type: str(d.x.type, 20) ?? "category" } : undefined;
    if (x) out.x = x;
    const series = columnsOf(d.series, 8).map(({ key, label }) => ({ key, label }));
    if (series.length) out.series = series;
    if (isObj(d.rows)) out.rowsRef = true;
    else if (Array.isArray(d.rows)) out.rows = rowsOf(d.rows, new Set(x ? [x.key] : []));
  } else if (type === "kpi" || type === "diff") {
    const list = type === "kpi" ? d.items : d.rows;
    if (Array.isArray(list)) out.items = list.slice(0, 30).map((i) => ({ label: (isObj(i) && str(i.label, 120)) || "" }));
  }
  return out;
}

/** 骨架有没有变（只按结构与文字比；事件只在变了时发） */
export const skeletonKey = (s: CardSkeleton | null): string => (s ? JSON.stringify(s) : "");

/** 收到的骨架（事件里的）再过一遍：换回参数的形状交给 cardSkeleton，只留骨架认得的文字 */
export function parseSkeleton(v: unknown): CardSkeleton | null {
  return isObj(v) ? cardSkeleton(skeletonArgs(v as CardSkeleton)) : null;
}

/** 骨架 → show_card 参数的形状（界面把还没落库的卡片当成一个在跑的 show_card 步骤，参数就是它） */
export function skeletonArgs(v: CardSkeleton): Record<string, unknown> {
  const rows = v.rowsRef ? { $ref: "" } : v.rows;
  const data =
    v.type === "kpi" ? { items: v.items } : v.type === "diff" ? { rows: v.items } : v.type === "chart" ? { kind: v.kind, x: v.x, series: v.series, rows } : { columns: v.columns, rows };
  return { type: v.type, title: v.title, ...(v.subtitle ? { subtitle: v.subtitle } : {}), data };
}
