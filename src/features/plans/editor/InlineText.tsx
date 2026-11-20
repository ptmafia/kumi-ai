import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { BookOpenCheck, PencilLine, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { PlanAct } from "../../../../shared/plans/schema.ts";
import { usePlanEditor } from "./context";

/**
 * 定稿里的一段文字（设计 §5.3「行内编辑」，照 Ptengine text-toolbar）：
 *   点一下选中，上方浮出工具条（改字 / AI 改写 / 查证来源）；双击或回车直接改字；改字时回车存、Shift+回车换行、Esc 放弃；离开输入框也会存。
 *   每次存都是一笔可撤回的修订（顶栏「撤回」或 ⌘Z）。readOnly（只读者、候选里的内容）时只显示文字。
 */
export function InlineText({
  path,
  value,
  act = "messaging",
  label,
  scopeTitle,
  readOnly,
  className,
  placeholder,
  rewritable = true,
}: {
  path: string;
  value: string;
  act?: PlanAct;
  label: string;
  scopeTitle?: string;
  readOnly?: boolean;
  className?: string;
  placeholder?: string;
  /** 能不能交给 AI 改写 / 查证（名字类字段不行） */
  rewritable?: boolean;
}) {
  const ed = usePlanEditor();
  const key = `${act}:${path}`;
  const selected = ed.selected === key;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  // 点到别处：取消选中
  useEffect(() => {
    if (!selected || editing) return;
    const off = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) ed.select(null);
    };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [selected, editing, ed]);

  const editable = ed.editable && !readOnly;
  if (!editable)
    return <div className={cn("whitespace-pre-wrap break-words", !value && "text-ink-4", className)}>{value || placeholder || "—"}</div>;

  const commit = async () => {
    setEditing(false);
    const next = draft.trim();
    if (next === value.trim()) return;
    const ok = await ed.saveText(path, next);
    if (!ok) setDraft(value);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setDraft(value);
      setEditing(false);
      requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("[data-inline-text]")?.focus());
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void commit();
    }
  };
  const target = { act, path, text: value, label, ...(scopeTitle ? { scopeTitle } : {}) };

  return (
    <div ref={box} className="relative" data-inline-field={path}>
      {editing ? (
        <Textarea
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          onBlur={() => void commit()}
          aria-label={t("改「{label}」", { label })}
          rows={Math.min(8, Math.max(1, Math.ceil(draft.length / 40)))}
          className={cn("min-h-0 resize-y py-1 text-[length:inherit] leading-[inherit]", className)}
        />
      ) : (
        <div
          role="button"
          tabIndex={0}
          aria-label={t("{label}：{value}（回车改字）", { label, value: value || t("空") })}
          aria-pressed={selected}
          data-inline-text
          onClick={() => ed.select(key)}
          onDoubleClick={() => (ed.select(key), setEditing(true))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              ed.select(key);
              setEditing(true);
            } else if (e.key === "Escape" && selected) {
              e.stopPropagation();
              ed.select(null);
            }
          }}
          className={cn(
            "relative hit-area -mx-1 cursor-text whitespace-pre-wrap break-words rounded-xs px-1 outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus",
            selected && "bg-accent-soft",
            !value && "text-ink-4",
            className,
          )}
        >
          {value || placeholder || t("（空，回车写）")}
        </div>
      )}
      {selected && !editing && (
        <div role="toolbar" aria-label={t("文字操作")} className="absolute bottom-full left-0 z-20 mb-1 flex items-center gap-0.5 rounded-md border border-border-soft bg-surface p-0.5 shadow-pop" data-inline-toolbar>
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
            <PencilLine />
            {t("改字")}
          </Button>
          {rewritable && value && (
            <>
              <Button variant="ghost" size="sm" onClick={() => (ed.select(null), ed.openRewrite(target))} data-inline-rewrite>
                <Sparkles />
                {t("AI 改写")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => (ed.select(null), ed.openSource(target))} data-inline-source>
                <BookOpenCheck />
                {t("查证来源")}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
