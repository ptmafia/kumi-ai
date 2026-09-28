import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const INK = "bg-ink text-ink-inverse hover:bg-ink/90";
const DANGER = "bg-err-fg text-ink-inverse hover:bg-err-fg/90";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-medium outline-none transition-colors duration-120 focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary: INK,
        secondary: "border-border-strong bg-surface text-ink hover:bg-hover",
        ghost: "text-ink-2 hover:bg-hover hover:text-ink",
        danger: DANGER,
        "danger-soft": "bg-err-bg text-err-fg hover:bg-err-bg/80",
        accent: "bg-accent-ink text-ink-inverse hover:bg-accent-ink/90",
        link: "h-auto border-0 px-0 text-accent-ink underline underline-offset-4 hover:text-accent-ink/80",
        // 旧词汇：旧页面仍在用，M3 迁移完成后删除
        default: INK,
        tertiary: "bg-selected text-ink hover:bg-selected/80",
        brand: "bg-accent-ink text-ink-inverse hover:bg-accent-ink/90",
        destructive: DANGER,
        "ghost-destructive": "text-err-fg hover:bg-err-bg",
        "secondary-destructive": "border-border-strong bg-surface text-err-fg hover:bg-err-bg",
      },
      size: {
        default: "h-8 px-3.5 text-ui",
        sm: "h-7 rounded-sm px-2.5 text-caption",
        lg: "h-9 px-4 text-ui",
        icon: "size-8",
        "icon-sm": "size-7 rounded-sm",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: { variant: "primary", size: "default" },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
