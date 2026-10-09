import { FileCode, FileText, Folder, MessageSquareText, Table2 } from "lucide-react";
import { t } from "@/lib/i18n";
import type { ReferenceKind } from "./references";

/** 引用的类型图标（与资产库一致）与叫法 */
export const REFERENCE_ICON: Record<ReferenceKind, typeof Folder> = { page: FileCode, file: FileText, message: MessageSquareText, table: Table2, folder: Folder };
export const REFERENCE_KIND_LABEL: Record<ReferenceKind, string> = { page: t("页面"), file: t("kind::文件"), message: t("消息"), table: t("数据表"), folder: t("目录") };

export function ReferenceIcon({ kind, className }: { kind: ReferenceKind; className?: string }) {
  const Icon = REFERENCE_ICON[kind] ?? FileText;
  return <Icon className={className} aria-hidden />;
}
