// 服务端游标分页列表的纯逻辑（全部会话、评估任务等；资产库有自己的一份 library.ts）：合并下一页、底部说明。
// 请求与状态在 usePagedList.ts（要 import @/api，不能在 node 测试里加载）。
import { t } from "@/lib/i18n";

/** 追加下一页时去掉已经有的（翻页期间有条目更新、排序变了，同一条可能出现在两页） */
export function mergePage<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const seen = new Set(prev.map((i) => i.id));
  return [...prev, ...next.filter((i) => !seen.has(i.id))];
}

/** 底部说明：还有下一页时「已显示 n / 共 m 项」，取完了「共 m 项」；不知道总数或列表为空时不写（空状态另有说明） */
export function pageFooter(shown: number, total: number | null, hasMore: boolean): string | null {
  if (total === null || shown === 0) return null;
  return hasMore ? t("已显示 {shown} / 共 {total} 项", { shown, total }) : t("共 {total} 项", { total });
}
