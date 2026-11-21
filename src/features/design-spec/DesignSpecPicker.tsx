import { useEffect, useState } from "react";
import { Palette } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { listDesignSpecs, usableSpec, type DesignSpecOption } from "./api";

/** 选择器的值：规范 id；"none" = 不用；null = 用默认（工作空间最近的一套） */
export type SpecChoice = string | "none" | null;

/** 一套规范的配色条（选择器里一眼认出是哪套） */
export function SpecColorBar({ colors, className }: { colors: string[]; className?: string }) {
  if (!colors.length) return <Palette aria-hidden className={cn("size-4 text-ink-3", className)} />;
  return (
    <span aria-hidden className={cn("inline-flex h-3.5 w-12 shrink-0 overflow-hidden rounded-xs border border-border-soft", className)}>
      {colors.slice(0, 6).map((c, i) => (
        <span key={`${i}-${c}`} className="h-full flex-1" style={{ background: c }} />
      ))}
    </span>
  );
}

/** 读能选的规范与默认那套（新建落地页、编辑器套用、表单外观、企划新建共用） */
export function useDesignSpecOptions(enabled = true): { specs: DesignSpecOption[] | null; latestId: string | null; error: string } {
  const [state, setState] = useState<{ specs: DesignSpecOption[] | null; latestId: string | null; error: string }>({ specs: null, latestId: null, error: "" });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    listDesignSpecs().then(
      (r) => live && setState({ specs: r.specs.filter(usableSpec), latestId: r.latestId, error: "" }),
      (e) => live && setState({ specs: [], latestId: null, error: (e as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return state;
}

/**
 * 选一套设计规范（设计 2026-11-19 §4「用在哪」；新建落地页、编辑器「套用设计规范」、表单外观、企划新建共用）。
 * 可选项、带默认：value 为 null 时显示默认那套（工作空间最近的一套，写明「最近的一套」）；allowNone 时多一项「不用设计规范」。
 * 没有能用的规范时不渲染（调用方据此不显示这一行，原流程不变）。
 */
export function DesignSpecPicker({
  value,
  onChange,
  specs,
  latestId,
  allowNone = false,
  disabled,
  id,
  className,
  "aria-label": ariaLabel,
}: {
  value: SpecChoice;
  onChange: (v: SpecChoice) => void;
  specs: DesignSpecOption[];
  latestId: string | null;
  allowNone?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
}) {
  if (!specs.length) return null;
  const effective = value ?? (latestId && specs.some((s) => s.id === latestId) ? latestId : specs[0]!.id);
  return (
    <Select value={effective} onValueChange={(v) => onChange(v === "none" ? "none" : v)} disabled={disabled}>
      <SelectTrigger id={id} className={cn("min-w-0", className)} aria-label={ariaLabel ?? t("设计规范")} data-design-spec-picker>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {specs.map((s) => (
          <SelectItem key={s.id} value={s.id} hint={s.id === latestId ? t("最近的一套") : undefined} data-design-spec-option={s.id}>
            <span className="flex min-w-0 items-center gap-2">
              <SpecColorBar colors={s.colors} />
              <span className="truncate">{s.name}</span>
            </span>
          </SelectItem>
        ))}
        {allowNone && (
          <>
            <SelectSeparator />
            <SelectItem value="none" data-design-spec-option="none">
              {t("不用设计规范")}
            </SelectItem>
          </>
        )}
      </SelectContent>
    </Select>
  );
}
