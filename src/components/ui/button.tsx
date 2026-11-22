import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

// 实心按钮禁用时不再整体降透明度（白字落在半透明深色上只有 ~2.9:1，日文设计评审 #8）：
// 换成浅底 + ink-2 文字，一眼看得出不可用，文字对比度够正文标准（selected 上浅色 5.3:1、深色 6.9:1；ink-3 只有 4.1:1）。
// 变成禁用时不做颜色过渡：从深底白字渐变到浅底深字的中途两者几乎同色，文字会短暂看不见（批次 4b 评审 I4）
const FILLED_DISABLED = "disabled:bg-selected disabled:text-ink-2 disabled:opacity-100 disabled:transition-none";
const INK = `bg-ink text-ink-inverse hover:bg-ink/90 ${FILLED_DISABLED}`;
const DANGER = `bg-err-fg text-ink-inverse hover:bg-err-fg/90 ${FILLED_DISABLED}`;

// relative hit-area：视觉尺寸不变，命中区至少 32×32、触屏 40×40（src/styles/base.css 的 hit-area，界面扫描 I7）。
// 调用方写 absolute / sticky 会盖掉 relative（twMerge 同组后者生效），伪元素照样以按钮为基准
export const buttonVariants = cva(
  "relative hit-area inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-medium outline-none transition-colors duration-fast focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-60 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary: INK,
        secondary: "border-border-strong bg-surface text-ink hover:bg-hover",
        ghost: "text-ink-2 hover:bg-hover hover:text-ink",
        danger: DANGER,
        "danger-soft": "bg-err-bg text-err-fg hover:bg-err-bg/80",
        link: "h-auto border-0 px-0 text-accent-ink underline underline-offset-4 hover:text-accent-ink/80",
      },
      size: {
        default: "h-8 px-3.5 text-ui",
        sm: "h-7 rounded-md px-2.5 text-caption",
        lg: "h-9 px-4 text-ui",
        icon: "size-8",
        "icon-sm": "size-7 rounded-md",
        "icon-lg": "size-9",
      },
    },
    // 尺寸类排在 variant 后面，会盖掉 link 自己的 h-auto px-0（所有链接都配 size="sm"，文字被推开 10px）；compound 排在最后，把它们放回来
    compoundVariants: [{ variant: "link", className: "h-auto px-0" }],
    defaultVariants: { variant: "primary", size: "default" },
  },
);

/**
 * 默认 type="button"：表单里的按钮只有写明 type="submit" 才提交（原生 <button> 默认是 submit，
 * 表单里随手放的「取消」「显示密码」「重试」会被点击或回车误触发提交）。asChild 时由子元素自己决定，
 * 不往 <a> 等元素上塞 type。全仓约束见 scripts/lint-form-buttons.mjs（npm run lint）。
 */
export function Button({
  className,
  variant,
  size,
  asChild = false,
  type,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      type={asChild ? type : (type ?? "button")}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
