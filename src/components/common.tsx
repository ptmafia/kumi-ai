import {
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { Loader2, Plus, Inbox, Info, AlertTriangle } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { toast } from "sonner";
export { Button };
export function Field({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {help && <span className="field-help">{help}</span>}
    </label>
  );
}
export function Pick({
  value,
  onChange,
  options,
  label,
  disabled = false,
  ...triggerProps
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  /** Required, not defaulted: this becomes the trigger's aria-label, and a
      shared default (the old "选择") made every dropdown on a screen read
      identically to a screen reader. Callers must say what the control is. */
  label: string;
  disabled?: boolean;
} & Omit<
  ComponentPropsWithoutRef<typeof SelectTrigger>,
  "value" | "children" | "className" | "disabled" | "onChange"
>) {
  return (
    <Select
      value={value || "__none"}
      onValueChange={onChange}
      disabled={disabled}
    >
      {/* Extra props (aria-disabled, onPointerDownCapture/onClickCapture/
          onKeyDownCapture for the viewer read-only guard, id, …) land on the
          trigger itself — the role="combobox" element — not on a wrapping
          <div>. A screen reader focuses the combobox, so that's where
          aria-disabled has to live for it to be announced. */}
      <SelectTrigger className="w-full" aria-label={label} {...triggerProps}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent position="popper">
        {options.map((o) => (
          <SelectItem value={o.value || "__none"} key={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className={wide ? "modal-wide" : ""}
        closeLabel="关闭"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {description || "配置完成后保存到当前工作空间。"}
          </DialogDescription>
        </DialogHeader>
        <div className="dialog-scroll">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
export function Empty({
  title,
  description,
  children,
  compact = false,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={"empty " + (compact ? "compact" : "")}>
      <Inbox size={30} />
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {children}
    </div>
  );
}
export function Notice({
  children,
  variant = "default",
}: {
  children: ReactNode;
  /** Was a `warning` boolean. It rendered a `.amber` class that a prior
      round's CSS cleanup already deleted (dead — the prop compiled but had
      zero visual effect, see task-9a-report.md). The library's Alert has
      only two real variants, "default" and "destructive" — there's no
      warning/amber variant to route it to, so callers that genuinely need
      an error/warning look use "destructive" (a real library variant,
      verified to render), and callers that were passing `warning` for a
      merely cautionary (non-error) note now render as "default". */
  variant?: "default" | "destructive";
}) {
  return (
    <Alert variant={variant} className="notice">
      {variant === "destructive" ? (
        <AlertTriangle size={16} />
      ) : (
        <Info size={16} />
      )}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
export function Submit({
  busy,
  label = "保存",
  onClick,
  disabled = false,
}: {
  busy: boolean;
  label?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type={onClick ? "button" : "submit"}
      disabled={busy || disabled}
      onClick={onClick}
    >
      {busy ? <Loader2 size={16} className="spin" /> : null}
      {label}
    </Button>
  );
}
export function Confirm({
  open,
  title,
  description,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(v) => !v && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={buttonVariants({ variant: "destructive" })}
            onClick={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "处理中…" : "确认删除"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
export const time = (value: number) =>
  new Date(value).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export function PageTitle({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <div className="actions">{children}</div>
    </div>
  );
}
