import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/** 在非安全上下文里 navigator.clipboard 不存在，返回 false，不抛错。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** labelClassName：给按钮文字的类名（如窄处只留图标时 sr-only），图标不受影响 */
export function CopyButton({ text, label = t("复制"), className, labelClassName }: { text: string; label?: string; className?: string; labelClassName?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={className}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } else toast.error(t("复制失败：浏览器没有开放剪贴板权限，请手动选中文本后复制"));
      }}
    >
      {done ? <Check /> : <Copy />}
      {labelClassName ? <span className={labelClassName}>{done ? t("已复制") : label}</span> : done ? t("已复制") : label}
    </Button>
  );
}
