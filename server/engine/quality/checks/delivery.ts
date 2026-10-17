// 质量把关第 1 组：调用没有真正发出（结构）。工具调用标记被写成了文字（markup），或生成了调用却没送回来（swallowed）→ 请模型重发。
// 不需要有人回答，Solo / API 也补；不受「能不能再补一轮」限制之外的条件。
//
// 第七轮真实模型走查（deepseek-flash via OpenRouter）：首页上传 CSV 后，模型读完附件连续 3 次说「下面用一张 KPI 卡片…」就结束了，
// 没有 show_card。只读核对用户数据：这几条回复各计费 836–875 个输出 tokens，送回来的却只有 2–40 个字、没有 tool_calls、
// finish_reason 是 stop；开了推理的那次，推理原文写到「Let me build card.」就断了。同一份数据里 159 条正常的纯文字回复都是
// 每个字 ≤0.89 个 token，只有这几条是 7–418 倍——模型生成了工具调用，服务商（OpenRouter 后面的上游）没有把它送回来。
import { hasToolMarkup } from "../../../../shared/tool-markup.ts";
import { TOOL_REMINDERS } from "../../../../shared/run-guard.ts";
import type { Msg, QualityCheck } from "../types.ts";
import { NOTE_LANG } from "./lang.ts";

/** 送回的内容（文字 + 没有单独计数时的推理原文）每个字最多按 2 个 token 算，再留 150 的余量；超过这么多就是有东西没送回来 */
const SWALLOWED_SLACK = 150;
const SWALLOWED_PER_CHAR = 2;

/** 这条助手消息是不是「生成了工具调用却没送回来」：没有工具调用、正常结束、输出 tokens 远多于送回的内容 */
export function swallowedToolCall(m: Msg | undefined): boolean {
  if (m?.role !== "assistant" || (m.stopReason && m.stopReason !== "stop") || !Array.isArray(m.content)) return false;
  const blocks = m.content as { type?: string; text?: string; thinking?: string }[];
  if (blocks.some((b) => b?.type === "toolCall")) return false;
  const out = m.usage?.output ?? 0;
  if (!out) return false;
  const reasoning = m.usage?.reasoning ?? 0;
  const text = blocks.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("").trim().length;
  // 推理没有单独计数时，推理原文也算在送回的内容里（不知道它占了多少 token，按字数宽松地算）
  const thinking = reasoning > 0 ? 0 : blocks.filter((b) => b?.type === "thinking").map((b) => b.thinking ?? "").join("").length;
  return out - reasoning >= SWALLOWED_SLACK + SWALLOWED_PER_CHAR * (text + thinking);
}

/** 把工具调用标记当文字写了出来（DeepSeek 类模型，3008 走查 2026-10-14）：没有真正调用，请它用工具调用重发一次（正文里的标记界面不显示） */
export const markupCheck: QualityCheck = {
  id: "markup",
  severity: "resend",
  via: "structure",
  needsWrapUp: false,
  run: (x) => (hasToolMarkup(x.text) ? { kind: "markup", content: TOOL_REMINDERS.markup[NOTE_LANG] } : null),
};

export const swallowedCheck: QualityCheck = {
  id: "swallowed",
  severity: "resend",
  via: "structure",
  needsWrapUp: false,
  run: (x) => (swallowedToolCall(x.last) ? { kind: "swallowed", content: TOOL_REMINDERS.swallowed[NOTE_LANG] } : null),
};
