import { useEffect, useRef, useState } from "react";
import { AtSign, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { ReferenceIcon } from "./ReferenceIcon";
import type { ReferenceKind, ReferenceRef } from "./references";

/** GET /sessions/:id/references 的一项 */
export type ScopeItem = { id: string; kind: ReferenceKind; name: string; available: boolean; addedAt: number };

/**
 * 页头的「本会话引用」：用户在这个会话里 @ 过的资产（引用范围），Agent 之后的轮次也能读取。
 * 点开列表：能打开资产、能从范围里移除（之后的轮次不再能读，已经写进会话的内容不变）。没有引用时不显示。
 */
export function ReferenceScopeButton({
  items,
  onOpen,
  onRemove,
  defaultOpen = false,
}: {
  items: ScopeItem[];
  onOpen: (r: ReferenceRef) => void;
  /** 能编辑会话时给 */
  onRemove?: (id: string) => void;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      // 点的元素已经被重新渲染掉（不在文档里了）不算点在外面
      const target = e.target as Node;
      if (target.isConnected && !root.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (!items.length) return null;
  return (
    <div ref={root} className="relative shrink-0">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-label={t("本会话引用（{n}）", { n: items.length })}
        title={t("本会话引用的资产：Agent 之后的轮次也能读取")}
        onClick={() => setOpen((o) => !o)}
        className="whitespace-nowrap"
      >
        <AtSign />
        <span className="tabular-nums">{items.length}</span>
      </Button>
      {open && (
        <div role="dialog" aria-label={t("本会话引用")} className="absolute top-full right-0 z-40 mt-1 w-80 max-w-[90vw] rounded-lg border border-border-strong bg-surface p-2 shadow-pop">
          <p className="m-0 px-1.5 pt-0.5 text-ui font-medium text-ink">{t("本会话引用")}</p>
          <p className="m-0 px-1.5 pb-1.5 text-caption text-ink-3">
            {onRemove ? t("Agent 之后的轮次也能读取这些内容。移除后之后的轮次不再能读取，已经写进会话的内容不变。") : t("Agent 之后的轮次也能读取这些内容。")}
          </p>
          <ul className="m-0 flex max-h-72 list-none flex-col overflow-y-auto p-0">
            {items.map((r) => (
              <li key={r.id} className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!r.available}
                  title={r.available ? r.name : t("已删除或你没有查看权限")}
                  onClick={() => {
                    setOpen(false);
                    onOpen(r);
                  }}
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-ui outline-none focus-visible:shadow-focus",
                    r.available ? "text-ink-2 hover:bg-surface-2 hover:text-ink" : "cursor-not-allowed text-ink-4",
                  )}
                >
                  <ReferenceIcon kind={r.kind} name={r.name} className="size-4 shrink-0" />
                  <span className={cn("min-w-0 truncate", !r.available && "line-through")}>{r.name}</span>
                  {!r.available && <span className="shrink-0 text-micro">{t("不可用")}</span>}
                </button>
                {onRemove && (
                  <button
                    type="button"
                    aria-label={t("从引用范围移除 {name}", { name: r.name })}
                    title={t("从引用范围移除")}
                    onClick={() => onRemove(r.id)}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-ink-3 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
