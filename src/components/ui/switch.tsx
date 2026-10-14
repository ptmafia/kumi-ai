import * as React from "react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer relative hit-area inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border border-transparent bg-border-strong outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-ink",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-3.5 translate-x-px rounded-full bg-surface transition-transform duration-fast ease-standard data-[state=checked]:translate-x-[13px]" />
    </SwitchPrimitive.Root>
  );
}
