import { useState, type KeyboardEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { LIMITS } from "./model";

/**
 * 开场问题芯片（新建页摘要卡与编辑页「基本」共用，spec 2026-10-09-agent-create §2.2）：点一下改字、× 删除、「+ 添加」；最多 4 条，
 * 满了不再给「添加」并写明上限。readOnly（查看者）只显示芯片。id 给编辑页保存校验定位。
 */
export function StarterChips({ id, starters, onChange, error, emptyHint, readOnly }: { id?: string; starters: string[]; onChange: (s: string[]) => void; error?: string; emptyHint?: string; readOnly?: boolean }) {
  const [editing, setEditing] = useState<number | null>(null);
  const commit = (i: number, v: string) => {
    const next = starters.map((s, j) => (j === i ? v.trim() : s)).filter(Boolean);
    onChange(next);
    setEditing(null);
  };
  const onKey = (i: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit(i, e.currentTarget.value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!starters[i]) onChange(starters.filter((_, j) => j !== i));
      setEditing(null);
    }
  };
  const full = starters.length >= LIMITS.starters;
  return (
    <div id={id} tabIndex={id ? -1 : undefined} className="flex flex-col gap-1.5 outline-none">
      <div className="flex flex-wrap items-center gap-1.5" data-starter-chips>
        {starters.map((s, i) =>
          readOnly ? (
            <span key={i} className="inline-flex h-7 max-w-full min-w-0 items-center rounded-full border border-border-strong bg-surface px-2.5 text-caption text-ink-2">
              <span className="min-w-0 truncate">{s}</span>
            </span>
          ) : editing === i ? (
            <Input
              key={i}
              autoFocus
              defaultValue={s}
              maxLength={LIMITS.starter}
              aria-label={t("开场问题 {n}", { n: i + 1 })}
              className="h-7 w-64 max-w-full"
              onKeyDown={onKey(i)}
              onBlur={(e) => commit(i, e.target.value)}
            />
          ) : (
            <span key={i} className="inline-flex h-7 max-w-full min-w-0 items-center rounded-full border border-border-strong bg-surface text-caption text-ink-2">
              <button type="button" title={t("点一下修改")} onClick={() => setEditing(i)} className="relative hit-area flex min-w-0 rounded-full py-1 pr-1 pl-2.5 text-left outline-none focus-visible:shadow-focus">
                <span className="min-w-0 truncate">{s}</span>
              </button>
              <button
                type="button"
                aria-label={t("删除开场问题 {n}", { n: i + 1 })}
                onClick={() => onChange(starters.filter((_, j) => j !== i))}
                className="relative hit-area inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-hover focus-visible:shadow-focus"
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ),
        )}
        {!readOnly && !full && editing === null && (
          <Button
            variant="secondary"
            size="sm"
            className="h-7 rounded-full border-dashed"
            onClick={() => {
              onChange([...starters, ""]);
              setEditing(starters.length);
            }}
          >
            <Plus />
            {t("添加")}
          </Button>
        )}
        {!readOnly && full && editing === null && <span className="text-caption text-ink-3">{t("最多 {n} 条", { n: LIMITS.starters })}</span>}
      </div>
      {readOnly && !starters.length && <p className="m-0 text-caption text-ink-3">{t("没有配置开场问题。")}</p>}
      {!readOnly && !starters.length && editing === null && emptyHint && <p className="m-0 text-caption text-ink-3">{emptyHint}</p>}
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}
