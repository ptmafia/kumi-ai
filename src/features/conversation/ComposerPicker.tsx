import { useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { CornerDownRight, Search } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/**
 * 输入框的弹出选择列表：`@` 引用资产与 `/` 使用技能或模板共用这一套外观与键盘（docs/superpowers/specs/2026-10-08-composer-design.md §2）。
 * - 在输入框里打 @ 或 / 唤起（inline）：查询词就是符号后面的字，不显示搜索框，键盘事件由输入框转交（PickerHandle）；
 * - 从「+」菜单打开：自带搜索框，打开即聚焦；
 * - 键盘：↑↓ 换项、Enter / Tab 选中、Esc 关闭（资产另有 → 进目录、← 回上一级）；
 * - 放在输入框上方还是下方、最高多少由输入框按可用空间算好（pickerPlacement），列表在内部滚动。
 */
export type PickerAction = "up" | "down" | "pick" | "enter" | "back" | "close";

/** 键盘 → 动作：↑↓ 换项、Enter / Tab 选中、→ 进目录（当前项是目录时）、← 回上一级（在目录里时）、Esc 关闭 */
export function pickerKeyAction(key: string, o: { activeIsFolder?: boolean; inFolder?: boolean } = {}): PickerAction | null {
  if (key === "ArrowDown") return "down";
  if (key === "ArrowUp") return "up";
  if (key === "Enter" || key === "Tab") return "pick";
  if (key === "ArrowRight") return o.activeIsFolder ? "enter" : null;
  if (key === "ArrowLeft") return o.inFolder ? "back" : null;
  if (key === "Escape") return "close";
  return null;
}

/** 输入框把键盘事件交给打开着的选择列表：处理了返回 true（调用方 preventDefault） */
export type PickerHandle = { key: (key: string) => boolean };

/** 高亮项循环移动 */
export const stepActive = (i: number, dir: 1 | -1, n: number) => (n ? (i + dir + n) % n : 0);

export const PICKER_ROW = "flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left outline-none";

export function PickerFrame({
  title,
  label,
  inline,
  query,
  searchPlaceholder,
  searchLabel,
  onQuery,
  onKey,
  searchRef,
  listId,
  activeId,
  toolbar,
  footer,
  maxHeight,
  children,
  ...data
}: {
  /** 标题（inline 时显示在顶上：「引用资产」「使用技能或模板」） */
  title: string;
  /** 列表的可读名 */
  label: string;
  inline: boolean;
  query: string;
  searchPlaceholder?: string;
  searchLabel?: string;
  onQuery?: (q: string) => void;
  onKey?: (e: KeyboardEvent<HTMLInputElement>) => void;
  searchRef?: Ref<HTMLInputElement>;
  listId: string;
  activeId?: string;
  toolbar?: ReactNode;
  footer: ReactNode;
  maxHeight?: number;
  children: ReactNode;
} & Record<`data-${string}`, string | boolean | undefined>) {
  // 从「+」菜单打开时：菜单关闭时会把焦点还给触发按钮，等它还完再把焦点放进搜索框（只用 autoFocus 会被抢走）
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (inline) return;
    const id = setTimeout(() => input.current?.focus(), 0);
    return () => clearTimeout(id);
  }, [inline]);
  const setInput = (el: HTMLInputElement | null) => {
    input.current = el;
    if (typeof searchRef === "function") searchRef(el);
    else if (searchRef) (searchRef as { current: HTMLInputElement | null }).current = el;
  };
  return (
    <div className="flex max-h-[min(420px,60vh)] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface shadow-pop" style={maxHeight ? { maxHeight } : undefined} {...data}>
      {inline ? (
        <div className="flex min-w-0 items-center gap-2 border-b border-divider px-3 py-2 text-caption text-ink-3">
          <span className="shrink-0 font-medium text-ink-2">{title}</span>
          <span className="min-w-0 truncate">{query ? t("搜索「{q}」", { q: query }) : t("继续输入名字搜索")}</span>
        </div>
      ) : (
        <div className="flex items-center gap-2 border-b border-divider px-3 py-2">
          <Search className="size-4 shrink-0 text-ink-3" aria-hidden />
          <input
            ref={setInput}
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-label={searchLabel ?? title}
            placeholder={searchPlaceholder}
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => onQuery?.(e.target.value)}
            onKeyDown={onKey}
            className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-4"
          />
        </div>
      )}
      {toolbar}
      <ul id={listId} role="listbox" aria-label={label} className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-1.5">
        {children}
      </ul>
      <p className="m-0 truncate border-t border-divider px-3 py-1.5 text-micro text-ink-3">{footer}</p>
    </div>
  );
}

/** 列表里的分组标题 */
export function PickerGroup({ title, first }: { title: ReactNode; first?: boolean }) {
  return <li role="presentation" className={cn("px-2.5 pb-0.5 text-micro font-medium text-ink-3", first ? "pt-1" : "pt-2")}>{title}</li>;
}

/** 行尾写明选了会怎样：@ 选择器里 Agent 是「点名」、资产是「引用」（方案 A，两组一眼分开） */
export type PickerRowAction = "mention" | "reference";

/** 列表里的一项：图标、名字（一行截断）、第二行说明、名字后的小标签、行尾的动作说明、行尾附加按钮 */
export function PickerOption({
  id,
  active,
  icon,
  label,
  mono,
  meta,
  badge,
  title,
  trailing,
  action,
  onPick,
  onHover,
}: {
  id: string;
  active: boolean;
  icon: ReactNode;
  label: string;
  mono?: boolean;
  meta?: string;
  badge?: ReactNode;
  title?: string;
  trailing?: ReactNode;
  action?: PickerRowAction;
  onPick: () => void;
  onHover: () => void;
}) {
  return (
    <li className="flex items-center gap-1">
      <div
        role="option"
        id={id}
        aria-selected={active}
        title={title ?? (meta ? `${label}\n${meta}` : label)}
        onMouseDown={(e) => {
          e.preventDefault();
          onPick();
        }}
        onMouseEnter={onHover}
        className={cn(PICKER_ROW, active ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2")}
      >
        {icon}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn("truncate text-ui", mono && "font-mono")}>{label}</span>
            {badge}
          </span>
          {meta && <span className="block truncate text-micro text-ink-3">{meta}</span>}
        </span>
        {action && (
          <span data-picker-action={action} className="inline-flex shrink-0 items-center gap-0.5 text-micro text-ink-3">
            {action === "mention" && <CornerDownRight className="size-3" aria-hidden />}
            {action === "mention" ? t("提及") : t("引用")}
          </span>
        )}
      </div>
      {trailing}
    </li>
  );
}

/** 名字后的小标签（「已引用」「本次临时使用」） */
export function PickerBadge({ children, tone = "accent" }: { children: ReactNode; tone?: "accent" | "neutral" }) {
  return <span className={cn("shrink-0 rounded-xs px-1.5 py-0.5 text-micro", tone === "accent" ? "bg-accent-soft text-accent-ink" : "bg-surface-2 text-ink-3")}>{children}</span>;
}

export function PickerLoading() {
  return (
    <li className="flex items-center justify-center py-4">
      <Spinner />
    </li>
  );
}

export function PickerNote({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return <li className={cn("px-2.5 py-4 text-center text-caption", tone === "error" ? "text-err-fg" : "text-ink-3")}>{children}</li>;
}
