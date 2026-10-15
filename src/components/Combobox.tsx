import { useEffect, useId, useMemo, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { controlClass } from "@/components/ui/control";
import { isImeComposing } from "@/lib/ime";
import { t } from "@/lib/i18n";
import { usePinyin } from "@/lib/search";
import { cn } from "@/lib/utils";
import { searchItems } from "../../shared/match.ts";

/**
 * 共用的单选搜索下拉（docs/ui-lists.md「单选」）：Agent、成员、目录、动作这类可能很多的单选都用它，不再用平铺的 Select / DropdownMenu。
 * - 超过 8 项出现搜索框，打开即聚焦，输入即搜（shared/match.ts：名称、拼音、描述、关键词）；
 * - 不搜索时按分组显示（组标题）；搜索时取消分组，按得分平铺；
 * - 每项可有第二行描述（一行截断，悬停看全文）、行首头像、名称后的标签、右侧附注；
 * - 键盘：↑↓ 移动（跳过组标题）、Home / End、PageUp / PageDown 一次 10 项、Enter 选中并关闭、
 *   Esc 有关键词时先清空、再按一次关闭；输入法组字期间不响应；高亮项始终滚到可视区；
 * - 限高 min(480px, 可用高度)，内部滚动；没有结果时写清楚并给「清空搜索」。
 */
export type ComboOption = {
  value: string;
  label: string;
  /** 第二行（一行截断，悬停看全文） */
  description?: string;
  /** 也能搜到的文字（邮箱、所有者、路径）——不显示 */
  keywords?: (string | undefined | null)[];
  /** 属于哪个分组（groups 里的 key）；不填的放在最前、没有组标题 */
  group?: string;
  leading?: ReactNode;
  /** 名称后的小标签（草稿、新） */
  tags?: ReactNode;
  /** 行尾的附注（角色等） */
  aside?: ReactNode;
  /** 整行的悬停提示（不填时用名称 + 描述） */
  title?: string;
  disabled?: boolean;
};
export type ComboGroup = { key: string; title: string };
export type ComboRow = { kind: "group"; key: string; title: string } | { kind: "option"; option: ComboOption; index: number };

export const COMBO_SEARCH_THRESHOLD = 8;

/** 要显示的行：不搜索时按 groups 的顺序分组（没有分组的在最前，没有标题）；搜索时按得分平铺 */
export function comboRows(options: ComboOption[], query: string, groups: ComboGroup[] = []): { rows: ComboRow[]; items: ComboOption[] } {
  const rows: ComboRow[] = [];
  const items: ComboOption[] = [];
  const push = (o: ComboOption) => {
    rows.push({ kind: "option", option: o, index: items.length });
    items.push(o);
  };
  if (query.trim()) {
    for (const o of searchItems(options, query, (o) => ({ name: o.label, description: o.description, keywords: o.keywords }))) push(o);
    return { rows, items };
  }
  const known = new Set(groups.map((g) => g.key));
  for (const o of options) if (!o.group || !known.has(o.group)) push(o);
  for (const g of groups) {
    const inGroup = options.filter((o) => o.group === g.key);
    if (!inGroup.length) continue;
    rows.push({ kind: "group", key: g.key, title: g.title });
    inGroup.forEach(push);
  }
  return { rows, items };
}

/** 键盘移动高亮：返回新位置，不是导航键时 null；跳过不可选的项 */
export function moveActive(current: number, key: string, items: { disabled?: boolean }[]): number | null {
  const n = items.length;
  if (!n) return null;
  const ok = (i: number) => !items[i]?.disabled;
  // 从 from 起朝 step 方向找第一个可选的；找不到就停在原处
  const scan = (from: number, step: 1 | -1) => {
    for (let i = from; i >= 0 && i < n; i += step) if (ok(i)) return i;
    return current;
  };
  switch (key) {
    case "ArrowDown":
      return current < 0 ? scan(0, 1) : scan(current + 1, 1);
    case "ArrowUp":
      return current < 0 ? scan(n - 1, -1) : scan(current - 1, -1);
    case "Home":
      return scan(0, 1);
    case "End":
      return scan(n - 1, -1);
    case "PageDown":
      return scan(Math.min(n - 1, Math.max(0, current) + 10), -1);
    case "PageUp":
      return scan(Math.max(0, current - 10), 1);
  }
  return null;
}

export function ComboboxPanel({
  options,
  groups,
  value,
  onSelect,
  label,
  searchPlaceholder,
  query,
  onQuery,
  searchable = options.length > COMBO_SEARCH_THRESHOLD,
  emptyText,
  emptyAction,
  footer,
  listClassName,
}: {
  options: ComboOption[];
  groups?: ComboGroup[];
  value?: string;
  onSelect: (value: string) => void;
  /** 列表的可读名 */
  label: string;
  searchPlaceholder?: string;
  query: string;
  onQuery: (q: string) => void;
  searchable?: boolean;
  /** 搜索没有结果时的说明（默认「没有匹配『q』的项」） */
  emptyText?: (q: string) => ReactNode;
  /** 没有结果时的额外出路（「去 Agent 页新建 ↗」） */
  emptyAction?: ReactNode;
  footer?: ReactNode;
  listClassName?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optId = (i: number) => `${id}-opt-${i}`;
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 拼音库加载完重算一次
  const { rows, items } = useMemo(() => comboRows(options, query, groups), [options, query, groups, pinyin]);
  const selectedIndex = items.findIndex((o) => o.value === value);
  const [active, setActive] = useState(() => (selectedIndex >= 0 ? selectedIndex : moveActive(-1, "ArrowDown", items) ?? -1));
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Esc 有关键词时先清空：在 window 的捕获阶段处理，赶在弹层 / 对话框（document 捕获阶段）关闭之前
  useEffect(() => {
    if (!query) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || isImeComposing(e) || document.activeElement !== inputRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      onQuery("");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [query, onQuery]);

  // 关键词变了：高亮回到第一项（不搜索时回到当前选中的项）
  const lastQuery = useRef(query);
  useEffect(() => {
    if (lastQuery.current === query) return;
    lastQuery.current = query;
    setActive(query.trim() || selectedIndex < 0 ? moveActive(-1, "ArrowDown", items) ?? -1 : selectedIndex);
  }, [query, items, selectedIndex]);

  useEffect(() => {
    if (active < 0) return;
    const el = typeof document !== "undefined" ? document.getElementById(optId(active)) : null;
    el?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optId 只依赖 useId
  }, [active]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (isImeComposing(e)) return;
    const next = moveActive(active, e.key, items);
    if (next !== null) {
      e.preventDefault();
      setActive(next);
      return;
    }
    if (e.key === "Enter") {
      const o = items[active];
      e.preventDefault();
      if (o && !o.disabled) onSelect(o.value);
    }
  };

  const activeId = active >= 0 && active < items.length ? optId(active) : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {searchable && (
        <div className="relative border-b border-divider p-2">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-4.5 size-4 -translate-y-1/2 text-ink-4" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            aria-label={t("搜索 · {name}", { name: label })}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder={searchPlaceholder ?? t("搜索")}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={onKeyDown}
            className={cn(controlClass, "h-8 pr-8 pl-8")}
          />
          {query && (
            <button
              type="button"
              aria-label={t("清空搜索")}
              onClick={() => onQuery("")}
              className="hit-area absolute top-1/2 right-3.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:bg-hover"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={label}
        tabIndex={searchable ? -1 : 0}
        aria-activedescendant={searchable ? undefined : activeId}
        onKeyDown={searchable ? undefined : onKeyDown}
        className={cn("min-h-0 flex-1 overflow-y-auto p-1 outline-none", listClassName)}
      >
        {!items.length ? (
          <div className="px-3 py-5 text-center">
            <p className="m-0 text-ui text-ink-2">{emptyText ? emptyText(query.trim()) : t("没有匹配「{q}」的项", { q: query.trim() })}</p>
            {query.trim() && (
              <button type="button" onClick={() => onQuery("")} className="relative hit-area mt-1 text-caption text-accent-ink hover:underline">
                {t("清空搜索")}
              </button>
            )}
            {emptyAction && <div className="mt-1 text-caption">{emptyAction}</div>}
          </div>
        ) : (
          rows.map((r) =>
            r.kind === "group" ? (
              <div key={"g:" + r.key} role="presentation" className="px-2 pt-2.5 pb-1 text-micro text-ink-3 first:pt-1">
                {r.title}
              </div>
            ) : (
              <div
                key={r.option.value}
                id={optId(r.index)}
                role="option"
                aria-selected={r.option.value === value}
                aria-disabled={r.option.disabled || undefined}
                data-active={r.index === active || undefined}
                title={r.option.title ?? (r.option.description ? `${r.option.label}\n${r.option.description}` : r.option.label)}
                onMouseMove={() => r.index !== active && !r.option.disabled && setActive(r.index)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => !r.option.disabled && onSelect(r.option.value)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-ui select-none data-[active]:bg-hover",
                  r.option.disabled && "opacity-50",
                )}
              >
                {r.option.leading}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-ink">{r.option.label}</span>
                    {r.option.tags}
                  </span>
                  {r.option.description && <span className="truncate text-caption text-ink-3">{r.option.description}</span>}
                </span>
                {r.option.aside}
                <Check aria-hidden className={cn("size-4 shrink-0 text-ink", r.option.value === value ? "visible" : "invisible")} />
              </div>
            ),
          )
        )}
      </div>
      {footer && <div className="flex items-center gap-2 border-t border-divider px-3 py-2 text-caption text-ink-3">{footer}</div>}
    </div>
  );
}

type PanelProps = Omit<Parameters<typeof ComboboxPanel>[0], "query" | "onQuery" | "onSelect">;

/**
 * 单选搜索下拉。默认触发器长得像下拉选择（role=combobox）；也可以传 trigger 换成自己的样子（首页的 Agent 胶囊）。
 * 多余的 props（id、aria-*、只读守卫的捕获处理函数）落在触发器上。
 */
export function Combobox({
  value,
  onChange,
  placeholder,
  trigger,
  side = "bottom",
  align = "start",
  contentClassName,
  disabled,
  open: openProp,
  onOpenChange,
  onCloseAutoFocus,
  defaultQuery = "",
  ...rest
}: PanelProps & {
  onChange: (value: string) => void;
  /** 还没选时触发器上的文字（不填用 label） */
  placeholder?: string;
  trigger?: ReactElement;
  side?: "top" | "bottom";
  align?: "start" | "end" | "center";
  contentClassName?: string;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (e: Event) => void;
  /** 测试与截图用：打开时就带着的关键词 */
  defaultQuery?: string;
} & Omit<ComponentPropsWithoutRef<"button">, "value" | "onChange" | "children" | "disabled">) {
  const { options, groups, label, searchPlaceholder, searchable, emptyText, emptyAction, footer, listClassName, ...triggerProps } = rest;
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const [query, setQuery] = useState(defaultQuery);
  const setOpen = (o: boolean) => {
    if (openProp === undefined) setOpenState(o);
    onOpenChange?.(o);
    if (!o) setQuery("");
  };
  const selected = options.find((o) => o.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger ?? (
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-haspopup="listbox"
            data-combobox="search"
            aria-label={label}
            title={selected?.label}
            disabled={disabled}
            {...triggerProps}
            className={cn(controlClass, "flex h-8 items-center justify-between gap-2 px-2.5 text-left", !selected && "text-ink-4")}
          >
            <span className="truncate">{selected?.label ?? placeholder ?? label}</span>
            <ChevronDown className="size-4 shrink-0 text-ink-3" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        className={cn("flex max-h-[min(480px,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) min-w-72 flex-col overflow-hidden p-0", contentClassName)}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <ComboboxPanel
          options={options}
          groups={groups}
          value={value}
          label={label}
          searchPlaceholder={searchPlaceholder}
          searchable={searchable}
          emptyText={emptyText}
          emptyAction={emptyAction}
          footer={footer}
          listClassName={listClassName}
          query={query}
          onQuery={setQuery}
          onSelect={(v) => {
            setOpen(false);
            if (v !== value) onChange(v);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
