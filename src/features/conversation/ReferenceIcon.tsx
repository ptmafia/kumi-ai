import { t } from "@/lib/i18n";
import { AssetTypeIcon } from "@/features/assets/assetIcon";
import type { ReferenceKind } from "./references";

/** 引用的叫法；图标与资产库同一套（src/features/assets/assetIcon.ts），文件按 MIME / 扩展名细分 */
export const REFERENCE_KIND_LABEL: Record<ReferenceKind, string> = { page: t("页面"), file: t("kind::文件"), message: t("消息"), table: t("数据表"), folder: t("目录") };

export function ReferenceIcon({ kind, name = "", mimeType, className }: { kind: ReferenceKind; name?: string; mimeType?: string; className?: string }) {
  return <AssetTypeIcon item={{ kind, name, mimeType }} className={className} />;
}
