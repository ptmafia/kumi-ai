// 范例评估集（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §7）：评估页「新建评估集 → 从范例导入」用。
// 用例放在 golden/*.json（打包进服务端）；名称与说明是中文源文案，界面按语言显示。
import { msg } from "../../shared/i18n/index.ts";
import interactiveUi from "./golden/interactive-ui.json" with { type: "json" };

export type GoldenCase = { input: string; expectedUi?: string[]; expectedOutput?: string; tags?: string[] };
export type GoldenSet = { id: string; name: string; description: string; cases: GoldenCase[] };

export const GOLDEN_SETS: GoldenSet[] = [
  {
    id: "interactive-ui",
    name: msg("交互界面范例"),
    description: msg("该出卡片、提问、预览确认，还是只回文字：直接点名、间接描述、反例三类，配合「界面选择」「卡片数字有出处」「写明假设」三个指标"),
    cases: interactiveUi.cases,
  },
];

export const goldenSet = (id: string): GoldenSet | undefined => GOLDEN_SETS.find((g) => g.id === id);
