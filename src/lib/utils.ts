import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * tokens.css 自定义了字阶（text-micro … text-display）与阴影（shadow-focus / focus-err / composer / pop）。
 * tailwind-merge 默认不认识这些名字：会把 text-ui 当成文字颜色，和 text-ink-inverse 互相覆盖（主按钮因此变成黑底黑字），
 * 也会把 shadow-pop 当成阴影颜色，不与 shadow-sm 覆盖。这里把它们登记进对应的主题刻度。
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["micro", "caption", "ui", "body", "heading", "title-sm", "title", "display"],
      shadow: ["focus", "focus-err", "composer", "pop"],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
