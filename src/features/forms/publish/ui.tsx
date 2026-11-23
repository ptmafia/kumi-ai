import { useId, useMemo, type ReactNode } from "react";
import { Download } from "lucide-react";
import qrcode from "qrcode-generator";
import { CopyButton } from "@/components/CopyButton";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** 发布面的一块：标题、一句说明、右上角的操作 */
export function Section({ title, description, actions, children, className, id }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={cn("flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4", className)}>
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-ui font-medium text-ink">{title}</h3>
          {description && <p className="m-0 mt-0.5 text-caption text-ink-3">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** 一行设置：左边名字与说明，右边控件 */
export function SettingRow({ label, hint, htmlFor, children }: { label: ReactNode; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-divider pt-3 first:border-t-0 first:pt-0">
      <div className="min-w-[12rem] flex-1">
        <Label htmlFor={htmlFor} className="text-ui text-ink">
          {label}
        </Label>
        {hint && <div className="m-0 mt-0.5 text-caption text-ink-3">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

export function SwitchRow({ label, hint, checked, onChange, disabled }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <SettingRow label={label} hint={hint} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </SettingRow>
  );
}

export const Hint = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cn("m-0 text-caption text-ink-3", className)}>{children}</p>;

/** 可复制的代码 */
export function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <div className="relative min-w-0 rounded-md border border-border-soft bg-surface-2">
      <pre aria-label={label} className="m-0 max-h-72 overflow-auto p-3 pr-20 font-mono text-caption whitespace-pre text-ink">
        {code}
      </pre>
      <div className="absolute top-1.5 right-1.5">
        <CopyButton text={code} label={t("复制代码")} />
      </div>
    </div>
  );
}

/** 只读的一行地址 + 复制 */
export function CopyField({ value, label, mono = true }: { value: string; label: string; mono?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-md border border-border-soft bg-surface-2 pl-3">
      <span aria-label={label} className={cn("min-w-0 flex-1 truncate py-1.5 text-caption text-ink", mono && "font-mono")} title={value}>
        {value}
      </span>
      <CopyButton text={value} label={t("复制")} labelClassName="sr-only" className="shrink-0" />
    </div>
  );
}

/**
 * 真实可扫的二维码：qrcode-generator 画成白底黑块的图片（暗色外观下也不反色，扫码器在深色底上认不准）。
 * 下载是 SVG（可无损放大印刷）。
 */
export function QrCode({ text, size = 128, name, alt }: { text: string; size?: number; name: string; alt?: string }) {
  const { img, svg } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const cell = Math.max(2, Math.floor(size / (qr.getModuleCount() + 4)));
    return { img: qr.createDataURL(cell, cell * 2), svg: qr.createSvgTag({ cellSize: 8, margin: 16, scalable: true }) };
  }, [text, size]);
  const download = () => {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name || "form"}-qr.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      <img src={img} alt={alt ?? t("填写页的二维码")} width={size} height={size} className="rounded-md border border-border-soft bg-paper" style={{ imageRendering: "pixelated" }} />
      <Button variant="ghost" size="sm" onClick={download}>
        <Download />
        {t("下载二维码")}
      </Button>
    </div>
  );
}
