// 应用界面发到会话的消息（交互卡片 §5.6）：kumi.sendMessage 以用户身份发一条消息，消息上标「来自「应用名」」。
// 消息 = 用户在界面上点出来的那句话 + <app_message> JSON 块（来源：应用、步骤）。前后端共用：服务端生成，前端显示时剥掉块、显示来源标签。
const BLOCK_START = "\n\n<app_message>\n";
const BLOCK_END = "\n</app_message>";

export type AppMessageSource = { appRef: string; name: string; stepId: string };

export function buildAppMessage(text: string, source: AppMessageSource): string {
  return `${text}${BLOCK_START}${JSON.stringify(source)}${BLOCK_END}`;
}

/** 从用户消息正文里剥掉来源块 */
export function stripAppMessageBlock(text: string): { text: string; source?: AppMessageSource } {
  const i = text.lastIndexOf(BLOCK_START);
  if (i < 0 || !text.trimEnd().endsWith(BLOCK_END.trim())) return { text };
  try {
    const source = JSON.parse(text.slice(i + BLOCK_START.length, text.trimEnd().length - BLOCK_END.trim().length).trim()) as AppMessageSource;
    return { text: text.slice(0, i), source };
  } catch {
    return { text };
  }
}
