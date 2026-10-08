// 界面里用共用匹配函数（shared/match.ts）：关键词里出现英文字母时按需加载拼音库，加载完自动重算一次。
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { loadPinyin, onPinyinReady, pinyinReady, searchItems, wantsPinyin, type MatchFields } from "../../shared/match.ts";

export { matchScore, searchItems, normalize, compareNames, type MatchFields } from "../../shared/match.ts";

/** 拼音库是否已加载（加载完成时让组件重新渲染）；query 里有英文字母时顺手开始加载 */
export function usePinyin(query: string): boolean {
  const ready = useSyncExternalStore(onPinyinReady, pinyinReady, pinyinReady);
  useEffect(() => {
    if (!ready && wantsPinyin(query)) void loadPinyin();
  }, [ready, query]);
  return ready;
}

/** 过滤并按得分排序（关键词为空时原样返回）。fields 每次渲染都可以是新函数，不影响缓存 */
export function useSearch<T>(items: readonly T[], query: string, fields: (item: T) => MatchFields): T[] {
  const ready = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => searchItems(items, query, fields), [items, query, ready]);
}
