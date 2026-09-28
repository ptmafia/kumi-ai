import * as React from "react";
import { cn } from "@/lib/utils";

export function ButtonGroup({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<"div"> & { orientation?: "horizontal" | "vertical" }) {
  return (
    <div
      role="group"
      data-slot="button-group"
      data-orientation={orientation}
      className={cn(
        "flex w-fit items-stretch [&>*]:focus-visible:relative [&>*]:focus-visible:z-10",
        orientation === "horizontal"
          ? "[&>*:not(:first-child)]:rounded-l-none [&>*:not(:last-child)]:rounded-r-none [&>*:not(:first-child)]:border-l-ink-inverse/25"
          : "flex-col [&>*:not(:first-child)]:rounded-t-none [&>*:not(:last-child)]:rounded-b-none",
        className,
      )}
      {...props}
    />
  );
}
export function ButtonGroupSeparator({ className, ...props }: React.ComponentProps<"div">) {
  return <div aria-hidden data-slot="button-group-separator" className={cn("w-px self-stretch bg-ink-inverse/25", className)} {...props} />;
}
