import {
  Children,
  cloneElement,
  isValidElement,
  useId,
  useState,
  type ComponentPropsWithoutRef,
  type ReactElement,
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
import {
  Field as UiField,
  FieldLabel,
  FieldDescription,
} from "@/components/ui/field";
import { toast } from "sonner";
export { Button };
// B4 fix: this used to be a bare <label className="field"><span
// className="field-label">…, and Task 4 deleted the CSS for
// .field-label/.field-help along with the rest of style.css's observed-only
// rules, with nothing added back — so the label and its own help text
// rendered identically (16px/400/black), giving the label zero visual
// priority over 34 call sites. Settings.tsx had already solved this for
// itself with a local wrapper over the library's Field/FieldLabel/
// FieldDescription (14px/500/rgb(16,28,31,.9), verified in task-7-report);
// this replaces the broken common.tsx implementation with that same
// approach instead of hand-writing the CSS back, so the whole app shares
// one form-field implementation. `className="field"` is kept on the
// wrapper only for its layout rules (display/flex-direction/gap — no
// appearance) and so the existing `.field textarea.prompt` descendant
// selector (AgentEditor's system-prompt textarea) keeps matching.
export function Field({
  label,
  help,
  htmlFor,
  children,
}: {
  label: string;
  help?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  // The label↔control link is <label for> === control id; the old bare
  // <label> wrapper got it implicitly, the library FieldLabel doesn't, and
  // only 5 of 34 call sites passed htmlFor. So when the single child is a
  // control (a component, or input/textarea/select) we give it an id —
  // keeping one it already has — instead of touching every call site.
  // Containers (the color swatches, checkbox lists) get neither id nor for:
  // a for pointing at a <div> would be a dangling association.
  const autoId = useId();
  let control = children;
  let target = htmlFor;
  if (!target && Children.count(children) === 1 && isValidElement(children)) {
    const { type } = children;
    const props = children.props as { id?: string };
    if (typeof type !== "string" || /^(input|textarea|select)$/.test(type)) {
      target = props.id ?? autoId;
      if (!props.id)
        control = cloneElement(children as ReactElement<{ id?: string }>, {
          id: autoId,
        });
    }
  }
  return (
    <UiField className="field">
      <FieldLabel htmlFor={target}>{label}</FieldLabel>
      {control}
      {help && <FieldDescription>{help}</FieldDescription>}
    </UiField>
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
// B9: this used to be two near-identical implementations — this one (5
// call sites: Resources ×3, Conversations, AgentEditor) and Settings.tsx's
// local `DestructiveConfirm` (3 call sites), differing only by
// `errorPrefix`/`confirmLabel`. Merged into the one with more capability;
// both optional so the 5 existing bare callers (title has no object name,
// generic "确认删除" label, raw error message) keep compiling and behaving
// the same until updated. The riskiest of the 5 — AgentEditor's delete
// Agent, which cascades to deleting all of that Agent's memories and
// sessions and cannot be undone — previously showed "删除这个 Agent？"
// with no name, so a workspace with several Agents couldn't tell which one
// was about to be deleted; that call site (and the other 4) now pass the
// object's name into `title`, matching what Settings already did.
export function Confirm({
  open,
  title,
  description,
  errorPrefix = "",
  confirmLabel = "确认删除",
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  errorPrefix?: string;
  confirmLabel?: string;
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
                toast.error(errorPrefix + (e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "处理中…" : confirmLabel}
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
