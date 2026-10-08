/**
 * 会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md §3.1）：点名块的生成、解析、剥离。前后端共用的纯函数。
 *
 * 被点名回答的用户消息开头有一个点名块（服务端写，模型看得到「这一条由谁回答」，前端剥掉后显示成「@ Y」小标记）：
 *   <mention agent="品牌审核" id="ag_…">这一条由「品牌审核」回答。</mention>\n\n用户原文…
 * 技能命令的消息里点名块在补充要求的开头（harness 把补充要求放在 </skill> 之后）。
 * 用户自己打的同名标签在发送时先被 scrubMentions 去掉，所以消息里出现的点名块都是服务端写的。
 * 剥离顺序：先附件块、再引用块与卡片动作块、最后点名块（shared/references.ts 的 splitUserContent）。
 */

export type MentionRef = { id: string; name: string };

const attr = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const unattr = (s: string) => s.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** 一个完整的点名块（不含后面的空行） */
export function mentionBlock(agent: MentionRef): string {
  const name = attr(agent.name);
  return `<mention agent="${name}" id="${attr(agent.id)}">这一条由「${name}」回答。</mention>`;
}

// 块后面是空行，或者块就在末尾（技能命令没有补充要求时，补充要求只有点名块）
const BLOCK_RE = /<mention agent="([^"]*)" id="([A-Za-z0-9_-]{1,64})">[^<]*<\/mention>(?:\n\n|$)/;

/** 去掉文本里所有像点名块的东西（用户自己打的）：完整的块与零散的开闭标签 */
export function scrubMentions(text: string): string {
  return text.replace(/<mention\b[^>]*>[^<]*<\/mention>\n*/g, "").replace(/<\/?mention\b[^>]*>/g, "");
}

/** 把点名块放到正文开头（先清掉用户文本里伪造的） */
export function withMention(text: string, agent: MentionRef): string {
  return `${mentionBlock(agent)}\n\n${scrubMentions(text)}`;
}

/** 剥掉点名块，返回用户原文与被点名的 Agent（没有点名块时原样返回） */
export function stripMentionBlock(text: string): { text: string; mention?: MentionRef } {
  const m = BLOCK_RE.exec(text);
  if (!m) return { text };
  return { text: text.slice(0, m.index) + text.slice(m.index + m[0].length), mention: { id: m[2], name: unattr(m[1]) } };
}

/** 消息里点名的 Agent（不剥） */
export const mentionOf = (text: string): MentionRef | undefined => stripMentionBlock(text).mention;
