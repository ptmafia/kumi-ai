/**
 * 同步确认卡（sync_data 的预览，组件 ontology_sync；S 按需同步，设计 §6）的数据：前后端共用。
 * items：要同步的类型（already = 已经在同步、这次不重复）；from / months：回填起点；estimate：按最近 7 天推算的条数、容量（limit 为 null = 不限）、用时；
 * kind：事件（每小时更新最近 3 天、每天重对最近 35 天）/ 有时间的实体与没时间的实体（每天整体更新）。
 */
import type { SyncKind } from "./sync.ts";

export type SyncCardItem = { type: string; title: string; platforms: string[]; kind: SyncKind; already: boolean };
export type SyncCardData = {
  /** 算不了的那个指标（标题） */
  metric?: string;
  items: SyncCardItem[];
  from: string;
  months: number;
  estimate: { rows: number | null; used: number; limit: number | null; percent: number | null; over: boolean; minutes: number | null };
  /** 用到的平台（显示名）：卡上写「用你的 X 连接取数」 */
  platforms: string[];
};
