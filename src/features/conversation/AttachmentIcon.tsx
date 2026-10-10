import { createElement } from "react";
import type { LucideProps } from "lucide-react";
import { FILE_ICON, fileIconKind } from "@/features/assets/assetIcon";

/** 附件类型图标：与资产库的文件图标同一套（src/features/assets/assetIcon.ts），按 MIME 与扩展名细分 */
export function AttachmentIcon({ name, mimeType, ...props }: { name: string; mimeType: string } & LucideProps) {
  return createElement(FILE_ICON[fileIconKind(name, mimeType)], { "aria-hidden": true, ...props });
}
