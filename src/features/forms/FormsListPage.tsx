import type { Bootstrap } from "../../../shared/types";
import { canEdit } from "@/app/permissions";
import { t } from "@/lib/i18n";
import { ModuleListPage } from "@/features/modules/ModuleListPage";
import { loadFormRows } from "@/features/modules/moduleLists";

/** 表单列表（#/forms）：模块列表骨架 + 表单的行（题数、答卷数、状态），点一行进编辑器 */
export function FormsListPage({ data }: { data: Bootstrap }) {
  return (
    <ModuleListPage
      module="form"
      load={loadFormRows}
      canCreate={canEdit(data.workspace.role)}
      newRoute={{ name: "formNew" }}
      rowRoute={(id: string) => ({ name: "formEdit", id })}
      emptyDescription={t("问卷、报名、线索收集都从这里开始：说一句要收集什么，Kumi 出题给你确认，答卷直接进本体。")}
    />
  );
}
