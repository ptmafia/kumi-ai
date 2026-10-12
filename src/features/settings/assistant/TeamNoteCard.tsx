import { Settings2 } from "lucide-react";
import type { Bootstrap } from "../../../../shared/types";
import { assistantSettingsOf } from "../../../../shared/assistant.ts";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { SETTINGS_ENTRY, SETTINGS_LABEL } from "../nav";

/** bootstrap 里的团队说明（所有角色都读得到） */
export const teamNoteOf = (data: Pick<Bootstrap, "settings">): string => assistantSettingsOf({ assistant: (data.settings as { assistant?: unknown }).assistant })?.teamNote.trim() ?? "";

/**
 * 会话页头 Kumi 小卡片里的「团队说明」（计划 S1-5）：所有人只读可见；能改的人（所有者、编辑者）多一个「修改」，
 * 去「工作空间设置 → Kumi 助手」。成员看不到那个设置分区，靠这里知道 Kumi 每次都会读哪些团队约定。
 */
export function TeamNoteCard({ data }: { data: Pick<Bootstrap, "settings" | "assistant"> }) {
  const note = teamNoteOf(data);
  const canEdit = !!data.assistant?.canEdit;
  return (
    <div data-team-note className="flex flex-col gap-1 border-t border-divider pt-2">
      <p className="m-0 text-caption font-medium text-ink-2">{t("团队说明")}</p>
      {note ? (
        <p className="m-0 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-caption text-ink-2">{note}</p>
      ) : (
        <p className="m-0 text-caption text-ink-3">
          {canEdit ? t("还没有团队说明。写下团队是谁、常用口径和回答习惯，Kumi 每次回答前都会先读。") : t("还没有团队说明。所有者或编辑者可以在「{path}」里写。", { path: `${SETTINGS_ENTRY} → ${SETTINGS_LABEL.assistant}` })}
        </p>
      )}
      {note && !canEdit && <p className="m-0 text-micro text-ink-3">{t("Kumi 每次回答前都会先读这段话。由所有者或编辑者维护。")}</p>}
      {canEdit && (
        <Button variant="secondary" size="sm" className="mt-1 self-start" onClick={() => go({ name: "settings", tab: "assistant" })}>
          <Settings2 />
          {note ? t("修改团队说明") : t("写团队说明")}
        </Button>
      )}
    </div>
  );
}
