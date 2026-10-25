// 回填完以后 Kumi 在原对话里接着回答（S 按需同步，server/ontology/sync.ts）：这条消息以提问人的身份发出（模型照常读到整段话），
// 末尾带一个 <sync_done> JSON 块标明它不是人打的字。前端显示时剥掉块，把这条消息画成居中的系统提示（「订单、每日广告花费已同步完 · Kumi 按完整数据接着回答」），
// 不画成用户气泡。前后端共用。
const BLOCK_START = "\n\n<sync_done>\n";
const BLOCK_END = "\n</sync_done>";

/** types：同步完的类型显示名；question：原来的问题（这次运行「用户说的原话」按它算：口径判断、兜底标题、会话标题） */
export type SyncDoneInfo = { types: string[]; question?: string };

export function buildSyncDoneMessage(text: string, info: SyncDoneInfo): string {
  return `${text}${BLOCK_START}${JSON.stringify(info)}${BLOCK_END}`;
}

/** 从用户消息正文里剥掉同步完成块 */
export function stripSyncDoneBlock(text: string): { text: string; info?: SyncDoneInfo } {
  const i = text.lastIndexOf(BLOCK_START);
  if (i < 0 || !text.trimEnd().endsWith(BLOCK_END.trim())) return { text };
  try {
    const info = JSON.parse(text.slice(i + BLOCK_START.length, text.trimEnd().length - BLOCK_END.trim().length).trim()) as SyncDoneInfo;
    if (!Array.isArray(info.types)) return { text };
    return { text: text.slice(0, i), info: { types: info.types.map(String).slice(0, 10), ...(typeof info.question === "string" && info.question.trim() ? { question: info.question.slice(0, 2000) } : {}) } };
  } catch {
    return { text };
  }
}
