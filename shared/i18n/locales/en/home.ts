// 英文：home 模块的译文（键 = 简体中文源文案；同一句在不同位置意思不同时用「语境::原文」区分）。
const dict: Record<string, string> = {
  "选择 Agent": "Choose an agent",
  "选择负责这次任务的 Agent": "Choose the agent for this task",
  "当前": "Current",
  "上午好": "Good morning",
  "下午好": "Good afternoon",
  "晚上好": "Good evening",
  "新建会话失败：{message}": "Couldn't start a conversation: {message}",
  "先创建一个 Agent": "Create an agent first",
  "Agent 决定了由谁来完成对话：它的职责、能用的技能和工具。": "An agent defines who handles the conversation: its role and the skills and tools it can use.",
  "新建 Agent": "New agent",
  "这个工作空间还没有 Agent": "This workspace has no agents yet",
  "请联系工作空间所有者创建。": "Ask the workspace owner to create one.",
  "{greeting}，{name}": "{greeting}, {name}",
  "选一个 Agent，告诉它你想完成什么。": "Pick an agent and tell it what you want to get done.",
  "今天想让 Agent 帮你做什么？": "What can the agent help you with today?",
  "你是查看者，无法发起会话": "You're a viewer and can't start conversations",
  "可用 {skills} 个技能、{tools} 个工具": "Skills: {skills} · Tools: {tools}",
  "{name}的开场问题": "{name}'s conversation starter",
  "演示模式 · 未连接真实模型。": "Demo mode · not connected to a real model.",
  "去添加模型": "Add a model",
};
export default dict;
