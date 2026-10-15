import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/SearchInput";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { usePinyin } from "@/lib/search";
import { searchItems } from "../../shared/match.ts";

/**
 * 共用的多选列表（「绑定到 Agent」「让 Agent 用它」、Agent 编辑页的能力与子 Agent 勾选）。条目多了也不乱：
 * - 超过 8 个显示搜索框（共用匹配函数 shared/match.ts：名称、拼音、描述；不区分大小写、全角半角、平假名片假名）；
 * - 已选的排在最前（按打开时的勾选状态排一次，勾选时不跳行）；标题旁写「已选 n / 共 m」；
 * - 列表有最大高度、超出滚动；搜索没有结果时给说明；
 * - 键盘：上下键（Home / End）在勾选框之间移动，空格勾选；
 * - 不可选的条目保留原因（disabled + reason），只读用 checkboxProps 传 readOnlyGuard。
 */
export type ChoiceItem = {
  id: string;
  label: string;
  checked: boolean;
  /** 搜索时也匹配的文字（描述等） */
  searchText?: string;
  disabled?: boolean;
  /** 不可选（或别的状态）的原因：写在行尾，也是悬停提示 */
  reason?: string;
  /** 只在悬停时显示的说明（例如达到上限：每行都写一遍太吵） */
  tooltip?: string;
  /** 行首（头像、图标） */
  leading?: ReactNode;
  /** 名字后的标签 */
  tags?: ReactNode;
  description?: ReactNode;
  /** 名字下面的补充提示 */
  hint?: ReactNode;
  /** 属于哪个分组（groups 里的 key）；不填在最前面、没有分组标题 */
  group?: string;
  /** 行尾的控件（例如 MCP 工具的确认方式）：按钮类控件点了不会勾选 / 取消这一行 */
  trailing?: ReactNode;
};

export const SEARCH_THRESHOLD = 8;

/** 要显示的条目：按查询过滤并按得分排序（名称 > 拼音 > searchText），已选（pinned：打开时勾着的）排最前；不搜索时其余保持原顺序 */
export function visibleChoices(items: ChoiceItem[], query: string, pinned: Set<string>): ChoiceItem[] {
  const hit = searchItems(items, query, (it) => ({ name: it.label, description: it.searchText }));
  return [...hit.filter((it) => pinned.has(it.id)), ...hit.filter((it) => !pinned.has(it.id))];
}

/** 「全选 / 全不选」作用的条目：当前列出的（搜索结果），跳过不可选的；全选只取还没勾的，全不选只取勾着的 */
export function bulkTargets(shown: ChoiceItem[], next: boolean): string[] {
  return shown.filter((it) => !it.disabled && it.checked !== next).map((it) => it.id);
}

/** 键盘移动焦点：返回新位置，不是导航键时 null */
export function moveFocusIndex(current: number, key: string, count: number): number | null {
  if (!count) return null;
  if (key === "ArrowDown") return Math.min(count - 1, current + 1);
  if (key === "ArrowUp") return Math.max(0, current - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export function ChoiceList({
  items,
  onToggle,
  label,
  title,
  aside,
  groups = [],
  checkboxProps,
  className,
  defaultQuery = "",
  onSetMany,
}: {
  items: ChoiceItem[];
  onToggle: (id: string, next: boolean) => void;
  /** 列表的可读名（aria-label） */
  label: string;
  /** 标题（不填时只在列表上方写「已选 n / 共 m」） */
  title?: ReactNode;
  /** 标题行右侧的东西（上限说明、「管理 ↗」） */
  aside?: ReactNode;
  groups?: { key: string; title: string }[];
  /** 每个勾选框都加的属性（只读时的 readOnlyGuard） */
  checkboxProps?: Record<string, unknown>;
  className?: string;
  /** 测试与截图用：打开时就带着的查询 */
  defaultQuery?: string;
  /** 给了就在标题行显示「全选 / 全不选」，作用于当前列出的条目（有搜索时就是搜索结果）；只读时不要给 */
  onSetMany?: (ids: string[], next: boolean) => void;
}) {
  const [query, setQuery] = useState(defaultQuery);
  const [pinned] = useState(() => new Set(items.filter((it) => it.checked).map((it) => it.id)));
  const listRef = useRef<HTMLDivElement>(null);
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => visibleChoices(items, query, pinned), [items, query, pinned, pinyin]);
  const searchable = items.length > SEARCH_THRESHOLD;
  const selected = items.filter((it) => it.checked).length;
  const sections = [{ key: "", title: "" }, ...groups].map((g) => ({ ...g, items: shown.filter((it) => (it.group ?? "") === g.key) })).filter((g) => g.items.length);

  // 捕获阶段处理方向键：只读的勾选框会在自己的捕获阶段拦下按键，这里先处理，键盘用户照样能在列表里移动
  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    const boxes = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="checkbox"]:not([disabled])') ?? []);
    // 焦点在行尾控件（下拉框等）上时不接管：方向键归那个控件
    const current = boxes.indexOf(document.activeElement as HTMLElement);
    if (current < 0) return;
    const next = moveFocusIndex(current, e.key, boxes.length);
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    boxes[next]?.focus();
  };

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex flex-wrap items-center gap-2">
        {title}
        <span className="text-micro tabular-nums text-ink-3">{t("已选 {n} / 共 {total}", { n: selected, total: items.length })}</span>
        {onSetMany && (
          <span className="flex items-center gap-2" data-bulk-select>
            <Button variant="link" size="sm" className="text-caption" disabled={!bulkTargets(shown, true).length} title={query.trim() ? t("勾选搜索结果里的全部项") : undefined} onClick={() => onSetMany(bulkTargets(shown, true), true)}>
              {t("全选")}
            </Button>
            <Button variant="link" size="sm" className="text-caption" disabled={!bulkTargets(shown, false).length} title={query.trim() ? t("取消勾选搜索结果里的全部项") : undefined} onClick={() => onSetMany(bulkTargets(shown, false), false)}>
              {t("全不选")}
            </Button>
          </span>
        )}
        {aside}
      </div>
      {searchable && <SearchInput value={query} onChange={setQuery} placeholder={t("按名称、拼音或描述搜索")} aria-label={t("搜索 · {name}", { name: label })} />}
      <div
        ref={listRef}
        role="group"
        aria-label={label}
        onKeyDownCapture={onKeyDownCapture}
        className="max-h-80 overflow-y-auto rounded-lg border border-border-soft bg-surface px-3"
      >
        {!shown.length ? (
          <div className="py-4 text-center">
            <p className="m-0 text-ui text-ink-2">{t("没有匹配「{q}」的项", { q: query.trim() })}</p>
            <p className="m-0 mt-0.5 text-caption text-ink-3">{t("换个关键词，或者清空搜索查看全部。")}</p>
          </div>
        ) : (
          sections.map((sec) => (
            <div key={sec.key || "_"} role={sec.title ? "group" : undefined} aria-label={sec.title || undefined}>
              {sec.title && <p className="m-0 border-b border-divider pt-3 pb-1.5 text-micro text-ink-3">{sec.title}</p>}
              {sec.items.map((it) => (
                <label
                  key={it.id}
                  title={it.tooltip ?? (it.disabled ? it.reason : undefined)}
                  className={cn("flex items-start gap-3 border-b border-divider py-2.5 last:border-0", it.disabled ? "cursor-not-allowed" : "cursor-pointer")}
                >
                  <Checkbox className="mt-0.5" checked={it.checked} disabled={it.disabled} aria-label={it.label} onCheckedChange={(v) => onToggle(it.id, !!v)} {...checkboxProps} />
                  {it.leading}
                  <span className="min-w-0 flex-1">
                    <span className={cn("flex flex-wrap items-center gap-1.5 text-ui font-medium [overflow-wrap:anywhere]", it.disabled && !it.checked ? "text-ink-3" : "text-ink")}>
                      {it.label}
                      {it.tags}
                    </span>
                    {it.description && (
                      <span className="mt-0.5 line-clamp-2 text-caption text-ink-3" title={typeof it.description === "string" ? it.description : it.searchText}>
                        {it.description}
                      </span>
                    )}
                    {it.hint}
                  </span>
                  {it.reason && <span className="shrink-0 pt-0.5 text-caption text-ink-3">{it.reason}</span>}
                  {it.trailing && <span className="shrink-0">{it.trailing}</span>}
                </label>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
