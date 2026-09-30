import * as React from "react";
import { cn } from "@/lib/utils";
import { Label } from "./label";

export function Field({ className, ...props }: React.ComponentProps<"div">) {
  return <div role="group" data-slot="field" className={cn("flex flex-col gap-1.5", className)} {...props} />;
}
export function FieldLabel(props: React.ComponentProps<typeof Label>) {
  return <Label data-slot="field-label" {...props} />;
}
export function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="field-description" className={cn("m-0 text-caption text-ink-3", className)} {...props} />;
}
export function FieldError({ className, ...props }: React.ComponentProps<"p">) {
  return <p role="alert" data-slot="field-error" className={cn("m-0 text-caption text-err-fg", className)} {...props} />;
}
