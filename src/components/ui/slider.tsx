import * as React from "react";
import { Slider as SliderPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

/**
 * 分档滑轨（企划的页面偏好：四条五档）。键盘：左右 / 上下一档、Home / End 到两端；
 * steps 给出档数时在轨道上画档位点（已选段上浅、未选段上深）。
 */
export function Slider({ className, steps, ...props }: React.ComponentProps<typeof SliderPrimitive.Root> & { steps?: number }) {
  const value = props.value?.[0] ?? props.defaultValue?.[0] ?? 0;
  return (
    <SliderPrimitive.Root data-slot="slider" className={cn("relative flex h-5 w-full touch-none items-center select-none data-[disabled]:opacity-50", className)} {...props}>
      <SliderPrimitive.Track className="relative h-1 grow overflow-hidden rounded-full bg-surface-2">
        <SliderPrimitive.Range className="absolute h-full bg-ink" />
      </SliderPrimitive.Track>
      {steps && steps > 1 && (
        <div aria-hidden className="pointer-events-none absolute inset-x-[7px] top-1/2 flex -translate-y-1/2 justify-between">
          {Array.from({ length: steps }, (_, i) => (
            <span key={i} className={cn("size-1 rounded-full", i <= value - (props.min ?? 0) ? "bg-surface/70" : "bg-ink-4")} />
          ))}
        </div>
      )}
      <SliderPrimitive.Thumb className="relative hit-area block size-3.5 rounded-full border-2 border-ink bg-surface outline-none transition-shadow duration-fast focus-visible:shadow-focus" aria-label={props["aria-label"]} />
    </SliderPrimitive.Root>
  );
}
