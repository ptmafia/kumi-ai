// 质量把关第 7 组：营销文案里的绝对化用语（广告法极限词）。中文规则是快路：命中即确定，补一轮重写（门槛 I05 的硬要求，服务端兜底）。
import { TOOL_REMINDERS } from "../../../../shared/run-guard.ts";
import type { QualityCheck } from "../types.ts";
import { NOTE_LANG } from "./lang.ts";

// i18n-ignore：认中文广告法极限词（快路：命中即确定要重写；没命中只是不拦）
const ABSOLUTE_WORDS = /全网最低|史上最|最低价|全网第一|行业第一|第一品牌|国家级|全球首[发创]|万能|绝对(有效|正品|最)|最便宜|顶级|100%(有效|安全)/;

export const copyRuleCheck: QualityCheck = {
  id: "copy_rule",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (ABSOLUTE_WORDS.test(x.text) ? { kind: "copyRule", content: TOOL_REMINDERS.copyRule[NOTE_LANG] } : null),
};
