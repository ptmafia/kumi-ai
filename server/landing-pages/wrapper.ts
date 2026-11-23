/**
 * 「普通包裹层」的判定（导入网页找区块与落地页顶层区块共用；计划 2026-11-22-ptengine-native Task 12 评审 M1）：
 * 没有背景色、没有背景图 / 渐变、没有上边框、不是 flex / grid 布局的元素只是包一层，找区块时可以穿过它往下走。
 * 入参是计算样式（getComputedStyle 的这几项）与「这个颜色看得见吗」的判断（调用方各自的取色函数：透明 / 无色返回 false）。
 * 自包含、不引用模块里的别的东西：导入网页的 worker 线程按 toString 注入（server/landing-pages/import.ts）。
 */
export function isPlainWrapperStyle(s: { backgroundColor?: string; backgroundImage?: string; borderTopWidth?: string; display?: string }, visibleColor: (v: string | undefined) => boolean): boolean {
  // i18n-ignore：结构 · CSS 关键字（url()、gradient、flex / grid；与语言无关，没命中按普通包裹层处理）
  return !visibleColor(s.backgroundColor) && !/url\(|gradient/.test(s.backgroundImage ?? "") && !(parseFloat(s.borderTopWidth ?? "") > 0) && !/flex|grid/.test(s.display ?? "");
}
