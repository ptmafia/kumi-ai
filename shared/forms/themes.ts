/**
 * 表单外观的预设强调色（编辑器「外观」页一键换色；填写端的颜色由表单自己的主题决定，与 Kumi 界面外观无关）。
 * 色值放在 shared/：src/ 里不写色值（tests/design-lint.test.ts 规则 1）。第一个是 defaultTheme 的默认绿。
 */
export const ACCENT_PRESETS: readonly string[] = ["#25AC00", "#1F6FEB", "#4361EE", "#7C3AED", "#DB2777", "#E5484D", "#F76B15", "#0F766E", "#111827"];

/** #RRGGBB */
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** 开始页 / 结束页文字块的颜色选项：null = 默认文字色，accent = 跟随强调色，其余是固定色 */
export const TEXT_SWATCHES: ReadonlyArray<string | null> = [null, "accent", "#101C1F", "#6B7280", "#FFFFFF"];
