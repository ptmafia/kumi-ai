/** 系统设置了「减少动态效果」（prefers-reduced-motion: reduce） */
export const prefersReducedMotion = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * 脚本里滚动用的 behavior（门槛 M09）：CSS 的 scroll-behavior 管不到 scrollIntoView / scrollTo 里写的 behavior，
 * 减少动态时直接跳到位，否则平滑滚动。
 */
export const scrollMotion = (): ScrollBehavior => (prefersReducedMotion() ? "auto" : "smooth");
