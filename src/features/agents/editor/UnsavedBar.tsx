import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";

/**
 * 未保存更改浮条（spec §9.4、mockup 06 选项 B）：左栏底部居中的墨色浮条，属于浮层，用 shadow-pop（裁定 M2-16）。
 * 放在左栏里，不挡右栏调试对话的输入框。
 */
export function UnsavedBar({
  note,
  primaryLabel,
  saving,
  onDiscard,
  onSave,
}: {
  note: string | null;
  primaryLabel: string;
  saving: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return (
    <div
      role="status"
      data-sticky-actions
      aria-label={t("未保存的更改")}
      aria-live="polite"
      className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-ink py-1.5 pr-1.5 pl-4 text-ui text-ink-inverse shadow-pop"
    >
      <span className="whitespace-nowrap">{note ? t("有未保存的更改 · {note}", { note }) : t("有未保存的更改")}</span>
      <Button size="sm" variant="ghost" className="text-ink-inverse hover:bg-ink-inverse/10 hover:text-ink-inverse" disabled={saving} onClick={onDiscard}>
        {t("放弃")}
      </Button>
      <Button size="sm" variant="secondary" disabled={saving} onClick={onSave}>
        {saving && <Spinner aria-hidden />}
        {saving ? t("保存中…") : primaryLabel}
      </Button>
    </div>
  );
}
