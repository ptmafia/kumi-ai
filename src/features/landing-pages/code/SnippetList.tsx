import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { AlertCircle, Code2, GripVertical, Lock, Tag, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { displayName, identityOf, moveItem, snippetIssue, typeLabel, type CodeSnippet } from "./model";

/**
 * 代码标签列表（文件夹「代码标签设置」与编辑器「代码」分区共用）：一行 = 一条标签——类型、名字（点开编辑）、标识（GTM 容器 ID / 注入位置）、开关、删除。
 * 顺序有语义（同一位置里靠前的先执行）：拖把手，或键盘——把手上空格拿起、上下方向键移动、空格放下、Esc 取消；Alt + 上下直接挪一格。
 * 没填好的条目在「标识」那一格换成「待补全」记号（用户不用挨个点开找红字）。由系统管理的条目只读（锁），不能拖、改、删。
 * compact：编辑器左栏的窄列，名字下面一行写类型与标识。
 */
export function SnippetList({
  entries,
  canEdit,
  compact = false,
  onOpen,
  onToggle,
  onDelete,
  onMove,
}: {
  entries: CodeSnippet[];
  canEdit: boolean;
  compact?: boolean;
  onOpen: (id: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => void;
  onMove: (from: number, to: number) => void;
}) {
  const [dragging, setDraggingState] = useState<number | null>(null);
  // dragover 在 dragstart 之后立刻连发，读 state 会是旧值：同时记在 ref 里
  const dragRef = useRef<number | null>(null);
  const setDragging = (v: number | null) => {
    dragRef.current = v;
    setDraggingState(v);
  };
  const [over, setOver] = useState<number | null>(null);
  const [grab, setGrab] = useState<{ id: string; order: string[] } | null>(null);
  const [announce, setAnnounce] = useState("");
  const handles = useRef(new Map<string, HTMLDivElement>());
  const focusId = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId.current) return;
    handles.current.get(focusId.current)?.focus();
    focusId.current = null;
  });
  const shown = useMemo(() => (grab ? grab.order.map((id) => entries.find((e) => e.id === id)!).filter(Boolean) : entries), [grab, entries]);
  const issues = useMemo(() => new Map(entries.map((e) => [e.id, snippetIssue(e)])), [entries]);

  const move = (from: number, to: number) => {
    if (from === to) return;
    focusId.current = entries[from]?.id ?? null;
    onMove(from, to);
  };
  const onHandleKey = (e: KeyboardEvent<HTMLDivElement>, i: number, s: CodeSnippet) => {
    const name = displayName(s);
    if (!grab) {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        setGrab({ id: s.id, order: entries.map((x) => x.id) });
        setAnnounce(t("已拿起「{name}」（第 {n} 条）。用上下方向键移动，空格放下，Esc 取消。", { name, n: i + 1 }));
      } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        move(i, e.key === "ArrowUp" ? Math.max(0, i - 1) : Math.min(entries.length - 1, i + 1));
      }
      return;
    }
    const at = grab.order.indexOf(grab.id);
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const to = e.key === "ArrowUp" ? Math.max(0, at - 1) : Math.min(grab.order.length - 1, at + 1);
      focusId.current = grab.id;
      setGrab({ ...grab, order: moveItem(grab.order, at, to) });
      setAnnounce(t("「{name}」移到第 {n} 条", { name, n: to + 1 }));
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      const from = entries.findIndex((x) => x.id === grab.id);
      setGrab(null);
      setAnnounce(t("已放下「{name}」，在第 {n} 条", { name, n: at + 1 }));
      move(from, at);
    } else if (e.key === "Escape") {
      // 只取消这次移动，不关掉所在的对话框
      e.preventDefault();
      e.stopPropagation();
      setGrab(null);
      setAnnounce(t("已取消移动"));
    }
  };
  const onDragOver = (e: DragEvent<HTMLLIElement>, i: number) => {
    if (dragRef.current === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = e.currentTarget.getBoundingClientRect();
    setOver(e.clientY < r.top + r.height / 2 ? i : i + 1);
  };
  const onDrop = (e: DragEvent<HTMLLIElement>, i: number) => {
    e.preventDefault();
    const from = dragRef.current;
    const r = e.currentTarget.getBoundingClientRect();
    const at = e.clientY < r.top + r.height / 2 ? i : i + 1;
    if (from !== null) move(from, Math.max(0, Math.min(entries.length - 1, at > from ? at - 1 : at)));
    setDragging(null);
    setOver(null);
  };
  const sortable = canEdit && entries.length > 1;

  return (
    <>
      <p role="status" aria-live="assertive" className="sr-only">
        {announce}
      </p>
      <ol className="m-0 flex list-none flex-col p-0" data-code-list onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}>
        {shown.map((s, i) => {
          const name = displayName(s);
          const issue = issues.get(s.id);
          const locked = !!s.managed;
          const Icon = s.type === "gtm" ? Tag : Code2;
          return (
            <li key={s.id} className="relative" onDragOver={(e) => onDragOver(e, i)} onDrop={(e) => onDrop(e, i)} data-code-row={s.id}>
              {over === i && dragging !== null && dragging !== i && dragging !== i - 1 && <span aria-hidden className="absolute inset-x-0 top-0 z-10 h-0.5 rounded-full bg-ink" />}
              {over === i + 1 && i === shown.length - 1 && dragging !== null && dragging !== i && <span aria-hidden className="absolute inset-x-0 bottom-0 z-10 h-0.5 rounded-full bg-ink" />}
              <div className={cn("group/code flex min-h-10 items-center gap-2 border-b border-divider px-1.5 py-1.5", grab?.id === s.id && "rounded-md bg-hover shadow-pop", dragging === i && "opacity-50")}>
                {sortable &&
                  (locked ? (
                    <span className="flex size-6 shrink-0 items-center justify-center text-ink-4" title={t("由系统管理")}>
                      <Lock aria-hidden className="size-3.5" />
                    </span>
                  ) : (
                    // 原生拖拽在 <button> 上起不来（Chrome 不从表单控件开始拖），把手用可聚焦的 div + role=button
                    <div
                      role="button"
                      tabIndex={0}
                      ref={(el) => {
                        if (el) handles.current.set(s.id, el);
                        else handles.current.delete(s.id);
                      }}
                      aria-label={t("调整「{name}」的顺序：空格拿起，方向键移动", { name })}
                      aria-pressed={grab?.id === s.id}
                      draggable
                      onDragStart={(e) => {
                        setDragging(i);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", s.id);
                        const row = e.currentTarget.closest("li");
                        if (row) e.dataTransfer.setDragImage(row, 16, 16);
                      }}
                      onDragEnd={() => (setDragging(null), setOver(null))}
                      onKeyDown={(e) => onHandleKey(e, i, s)}
                      onBlur={() => grab?.id === s.id && (setGrab(null), setAnnounce(t("已取消移动")))}
                      className="relative hit-area flex size-6 shrink-0 cursor-grab items-center justify-center rounded-xs text-ink-4 outline-none hover:bg-hover hover:text-ink-2 focus-visible:shadow-focus active:cursor-grabbing"
                      data-code-handle
                    >
                      <GripVertical className="size-4" />
                    </div>
                  ))}
                {!compact && (
                  <span className="flex w-24 shrink-0 items-center gap-1.5 text-caption text-ink-2">
                    <Icon aria-hidden className="size-3.5 shrink-0 text-ink-3" />
                    {typeLabel(s)}
                  </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  {/* 名字是一个真按钮：纯键盘用户靠它进编辑（整行点击只是给鼠标的便利） */}
                  <button
                    type="button"
                    onClick={() => onOpen(s.id)}
                    className={cn("relative hit-area flex min-w-0 rounded-xs text-left text-ui font-medium text-ink outline-none hover:underline focus-visible:shadow-focus", !s.enabled && "text-ink-3")}
                    aria-label={canEdit && !locked ? t("编辑「{name}」", { name }) : t("查看「{name}」", { name })}
                    data-code-open
                  >
                    <span className="min-w-0 truncate">{name}</span>
                  </button>
                  {compact && (
                    <span className="flex min-w-0 items-center gap-1 text-micro text-ink-3">
                      <Icon aria-hidden className="size-3 shrink-0" />
                      <span className="truncate">{issue ? <span className="text-err-fg">{t("待补全")}</span> : `${typeLabel(s)} · ${identityOf(s)}`}</span>
                    </span>
                  )}
                </div>
                {!compact &&
                  (issue ? (
                    <span className="flex w-32 shrink-0 items-center gap-1 text-caption text-err-fg">
                      <AlertCircle aria-hidden className="size-3.5 shrink-0" />
                      {t("待补全")}
                    </span>
                  ) : (
                    <span className={cn("w-32 shrink-0 truncate text-caption text-ink-3", s.type === "gtm" && "font-mono")} title={identityOf(s)}>
                      {identityOf(s)}
                    </span>
                  ))}
                {/* 开关是状态（常显）：关着的哪条一眼看得出 */}
                <Switch checked={s.enabled} disabled={!canEdit || locked} onCheckedChange={(v) => onToggle(s.id, v)} aria-label={t("启用「{name}」", { name })} data-code-toggle />
                {canEdit && !locked ? (
                  // 删除：低频、破坏性，悬停或聚焦时才显出来（用透明度而不是隐藏：键盘仍然聚焦得到）
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-ink-3 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 hover:text-err-fg"
                    onClick={() => onDelete(s.id)}
                    aria-label={t("删除「{name}」", { name })}
                    data-code-delete
                  >
                    <Trash2 />
                  </Button>
                ) : (
                  canEdit && <span aria-hidden className="size-7 shrink-0" />
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}
