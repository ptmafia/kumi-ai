// 回答里声明的下一步按钮（WP6 · 乔布斯评审 P1-7「正文提到的下一步要有按钮」）：模型在回答最后单独一行写 {{next:用户会怎么问}}，
// 界面收成回答下面的按钮（最多 3 个，点了就是用户说这句话）；按钮由结构声明，不从正文措辞里猜。
// 给人看的文字（shared/human-text.ts → tool-markup）一律去掉这些记号：流式正文、MCP、自动化结果、子 Agent 交回的结论都看不到它。纯函数。

/** 一个下一步记号：{{next:…}}（大小写、冒号两侧空格容忍；不跨行，最长 200 字） */
// i18n-ignore：结构（记号语法，不是自然语言；没命中就当普通文字）
export const NEXT_TOKEN_SOURCE = String.raw`\{\{\s*next\s*:([^{}\n]{0,200})\}\}`;
export const NEXT_MAX = 3;

/** 回答原文里声明的下一步（按出现顺序去重，最多 3 个；空的不算） */
export function nextLabels(text: string): string[] {
  const out: string[] = [];
  for (const m of String(text ?? "").matchAll(new RegExp(NEXT_TOKEN_SOURCE, "gi"))) {
    const label = m[1].replace(/\s+/g, " ").trim();
    if (label && !out.includes(label)) out.push(label);
  }
  return out.slice(0, NEXT_MAX);
}
