// 英文：会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md §7）。
const dict: Record<string, string> = {
  "audit::请其他 Agent 回答": "Asked another agent",
  "你没有使用这个 Agent 的权限，或它已被删除": "You don't have access to this agent, or it was deleted",
  "「{name}」还是草稿，发布后才能请它回答": "{name} is a draft. Publish it to ask it here",
  "这个会话里不能请其他 Agent 回答": "You can't ask another agent in this conversation",
  "当前运行结束后再请其他 Agent 回答": "Wait for the current run to finish to ask another agent",
  "「{name}」不能在会话里点名回答": "{name} can't be asked in a conversation",
};
export default dict;
