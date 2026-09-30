import * as React from "react";
import { cn } from "@/lib/utils";
import { controlClass } from "./control";

export function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        controlClass,
        "h-8 px-2.5 file:border-0 file:bg-transparent file:text-ui file:font-medium",
        className,
      )}
      {...props}
    />
  );
}
