// 会话列表的预览（最后一次提问，稳定性反馈 M6）：去掉消息末尾给模型的 JSON 块（卡片动作、附件、引用、应用来源、评审结论、点名），
// 只留用户看得到的那句话；再去行内 Markdown 与调用标记（shared/human-text.ts），压成一行。旧数据（块已被压成一行）同样认。
import { splitUserContent } from "./references.ts";
import { plainHumanText } from "./human-text.ts";

const BLOCKS = /\s*<(card_action|attachments|references|app_message|review_result)>[\s\S]*$/;

export function sessionPreview(text: string | null | undefined, max = 200): string {
  const raw = splitUserContent(String(text ?? "")).text.replace(BLOCKS, "");
  return Array.from(plainHumanText(raw).replace(/\s+/g, " ").trim()).slice(0, max).join("");
}
