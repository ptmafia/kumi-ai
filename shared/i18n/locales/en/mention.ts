// 英文：会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md §7）。
const dict: Record<string, string> = {
  "audit::请其他 Agent 回答": "Asked another agent",
  "你没有使用这个 Agent 的权限，或它已被删除": "You don't have access to this agent, or it was deleted",
  "「{name}」还是草稿，发布后才能请它回答": "{name} is a draft. Publish it to ask it here",
  "这个会话里不能请其他 Agent 回答": "You can't ask another agent in this conversation",
  "当前运行结束后再请其他 Agent 回答": "Wait for the current run to finish to ask another agent",
  "「{name}」不能在会话里点名回答": "{name} can't be asked in a conversation",
  "picker-filter::Agent": "Agent",
  "请其他 Agent 回答": "Ask another agent",
  "「{name}」已删除或你看不到": "{name} was deleted, or you can't see it",
  "改回由「{name}」回答": "Switch back to {name}",
  "你没有使用「{name}」的权限，或它已被删除": "You don't have access to {name}, or it was deleted",
  "改由「{name}」回答": "Ask {name} instead",
  "这条按「{name}」的设置：{mode}": "This message uses {name}'s setting: {mode}",
  // 2026-10-09 方案 A：点名放进输入框开头、页头「与 X」、首页「开始新会话 · 和 X 聊」
  "请它来回答": "Ask an agent to answer",
  "这条由 {name} 回答": "This message goes to {name}",
  "改回{name}": "Back to {name}",
  "这条由「{name}」回答": "This message goes to {name}",
  "已改回由「{name}」回答": "Switched back to {name}",
  "给 {name} 发消息": "Message {name}",
  "与 {name}": "with {name}",
  "这个会话的 Agent · 建好后不能更换": "This conversation's agent · can't be changed after the conversation starts",
  "这个会话的 Agent：{name}，查看详情": "This conversation's agent: {name}. Show details",
  "开始新会话 · 和 {agent} 聊": "New conversation · chat with {agent}",
};
export default dict;
