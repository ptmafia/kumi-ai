import { useState } from "react";
import { Images } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { isImageAssetUrl } from "../../../shared/images.ts";
import { ImagePicker } from "./ImagePicker";
import { Thumb } from "./ImageTile";

/**
 * 图片地址输入框 + 「选图」按钮（表单图片题选项、开始 / 结束页的图）：原来直接贴 https 地址的用法一步不变；
 * 旁边多一个按钮打开统一选图器（上传、资产库、贴地址），选中后填入图片资产地址。资产库里的图在左边显示小缩略图。
 */
export function ImageUrlInput({
  id,
  value,
  onChange,
  disabled,
  invalid,
  className,
  "aria-label": ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const asset = isImageAssetUrl(value);
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5", className)}>
      {asset && <Thumb src={value} alt="" className="size-7 shrink-0 rounded-xs border border-border-soft" />}
      <Input id={id} aria-label={ariaLabel} className="h-7 min-w-0 flex-1 text-caption" placeholder="https://" value={value} disabled={disabled} aria-invalid={invalid || undefined} onChange={(e) => onChange(e.target.value.trim())} />
      <Button type="button" variant="secondary" size="icon-sm" disabled={disabled} onClick={() => setOpen(true)} aria-label={t("从资产库选图或上传")} title={t("从资产库选图或上传")} data-image-url-pick>
        <Images />
      </Button>
      <ImagePicker open={open} onClose={() => setOpen(false)} onPick={(img) => onChange(img.url)} />
    </div>
  );
}
