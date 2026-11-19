import type { Bootstrap } from "../../../shared/types";
import { canEdit } from "@/app/permissions";
import { t } from "@/lib/i18n";
import { ModuleListPage } from "@/features/modules/ModuleListPage";
import { loadLandingRows } from "./api";

/** 落地页列表（#/landing-pages）：模块列表骨架 + 落地页的行（状态、线上第几版、近 7 天打开 / 提交），点一行进编辑器 */
export function LandingPagesListPage({ data }: { data: Bootstrap }) {
  return (
    <ModuleListPage
      module="landing_page"
      load={loadLandingRows}
      canCreate={canEdit(data.workspace.role)}
      newRoute={{ name: "landingPageNew" }}
      rowRoute={(id: string) => ({ name: "landingPageEdit", id })}
      emptyDescription={t("投放用的活动页从这里开始：说一句推什么、给谁看，或者贴一份 Figma 设计稿，Kumi 逐块生成；发布后打开、点击、提交按天记下，写进本体。")}
    />
  );
}
