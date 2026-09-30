import * as React from "react";
import { cn } from "@/lib/utils";
import { controlClass } from "./control";

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(controlClass, "min-h-16 resize-y px-2.5 py-2", className)}
      {...props}
    />
  );
}
