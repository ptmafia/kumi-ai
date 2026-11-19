import { useEffect } from "react";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import type { FormDef } from "../../../../shared/forms/form.ts";
import { replaceRoute } from "@/app/useRoute";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/lib/i18n";
import { DataSection } from "./DataSection";
import { EventsSection } from "./EventsSection";
import { PublishStatus } from "./PublishStatus";
import { RulesSection } from "./RulesSection";
import { ShareSection } from "./ShareSection";
import { ShopifySection } from "./ShopifySection";
import { VersionsSection } from "./VersionsSection";

export const PUBLISH_SECTIONS = ["share", "rules", "data", "shopify", "versions"] as const;
export type PublishSection = (typeof PUBLISH_SECTIONS)[number];
const LABEL: Record<PublishSection, () => string> = {
  share: () => t("分享"),
  rules: () => t("收集规则"),
  data: () => t("答卷去哪"),
  shopify: () => t("推送到 Shopify"),
  versions: () => t("版本"),
};

/**
 * 表单的发布面（设计 §7「发布」、§14、§15，静态稿 04）：顶部是发布状态与发布 / 暂停；下面按分区——
 * 分享（链接与二维码、预览链接、放到网站上、自定义事件）、收集规则、答卷去哪（本体、转发、提交接口）、推送到 Shopify、版本。
 * 分区在地址里（#/forms/:id/publish/:section），设置改了立即生效、不进版本。
 */
export function PublishPage(p: { record: FormRecord; def: FormDef; canEdit: boolean; section?: string; flush: () => Promise<void>; refresh: () => Promise<void>; onRecord: (r: FormRecord) => void; onDraftReplaced: () => Promise<void> }) {
  const section: PublishSection = (PUBLISH_SECTIONS as readonly string[]).includes(p.section ?? "") ? (p.section as PublishSection) : "share";
  const { record, def, canEdit, onRecord } = p;
  // 进来时先把编辑器里没存的改动存掉、重新取一次记录：「有没有没发布的修改」「答卷数」以服务端为准
  const { flush, refresh } = p;
  useEffect(() => {
    void flush()
      .catch(() => {})
      .then(refresh)
      .catch(() => {});
  }, [record.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-form-publish-page={section}>
      <div className="mx-auto flex w-full max-w-[1040px] min-w-0 flex-col gap-4 px-6 pt-5 pb-16">
        <PublishStatus record={record} def={def} canEdit={canEdit} flush={p.flush} onChanged={p.refresh} />
        <Tabs value={section} onValueChange={(v) => replaceRoute({ name: "formEdit", id: record.id, tab: "publish", ...(v === "share" ? {} : { section: v }) })}>
          <TabsList aria-label={t("发布设置")}>
            {PUBLISH_SECTIONS.map((s) => (
              <TabsTrigger key={s} value={s} data-publish-section={s}>
                {LABEL[s]()}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {section === "share" && (
          <>
            <ShareSection record={record} canEdit={canEdit} />
            <EventsSection record={record} def={def} canEdit={canEdit} onRecord={onRecord} />
          </>
        )}
        {section === "rules" && <RulesSection record={record} canEdit={canEdit} onRecord={onRecord} />}
        {section === "data" && <DataSection record={record} def={def} canEdit={canEdit} onRecord={onRecord} />}
        {section === "shopify" && <ShopifySection record={record} def={def} canEdit={canEdit} onRecord={onRecord} />}
        {section === "versions" && (
          <VersionsSection
            record={record}
            canEdit={canEdit}
            onRolledBack={async () => {
              await p.onDraftReplaced();
              await p.refresh();
            }}
          />
        )}
      </div>
    </div>
  );
}
