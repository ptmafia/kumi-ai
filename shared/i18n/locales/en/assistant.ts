// English: the main assistant Kumi (Kumi assistant settings, build mode, sources line, agents tab; key = Simplified Chinese source).
// Terms follow docs/superpowers/specs/2026-10-12-single-assistant-design.md §8: Kumi, Agent, Scope, Team instructions, build mode.
const dict: Record<string, string> = {
  // Settings tab and search (src/features/settings/nav.ts, src/app/search.ts)
  "Kumi 助手": "Kumi assistant",
  "search::Kumi 助手 团队说明 自定义指令 默认模型": "kumi assistant team instructions custom instructions default model",
  // Connections → Agents tab (src/features/connections/model.ts)
  "Agent：有固定范围、权限和指令的专用 Agent，用于自动规则、应用和团队流程。":
    "Agents: specialized agents with a fixed scope, permissions and instructions, used for automation rules, apps and team workflows.",
  "search::Agent 专用 自动规则 应用": "agent specialized automation rule app",
  // Connections → Agents tab list (src/features/connections/agents)
  "让 Kumi 新建": "Ask Kumi to create",
  "帮我新建一个 Agent，用来": "Help me create an agent to ",
  "Agent 会在你建自动规则、做应用，或在对话里让 Kumi 存成 Agent 时自动生成。":
    "Agents are created automatically when you set up an automation rule, build an app, or ask Kumi to save a conversation as an agent.",
  "你是成员：可以在对话里 @ 已发布的 Agent、查看配置；编辑、复制和删除需要所有者或编辑者权限。":
    "You're a member: you can @ published agents in conversations and view their settings. Editing, copying and deleting require owner or editor permissions.",
  "你是查看者：可以查看 Agent 的配置；编辑、复制和删除需要所有者或编辑者权限。":
    "You're a viewer: you can view agent settings. Editing, copying and deleting require owner or editor permissions.",
  "来自自动规则": "From an automation rule",
  "来自应用：{name}": "From app: {name}",
  "来自应用": "From an app",
  "从对话存成 · {name} {date}": "Saved from a conversation · {name} {date}",
  "从对话存成 · {date}": "Saved from a conversation · {date}",
  "从旧版迁移": "Migrated",
  "本体 {name}": "ontology {name}",
  "资产 {name}": "asset {name}",
  "资产 {n} 个": "assets ({n})",
  "只用{items}": "Only {items}",
  // Audit (shared/audit.ts)
  "audit::修改 Kumi 助手设置": "Changed Kumi assistant settings",
  "audit::开始搭建": "Started building",
  "audit::结束搭建": "Finished building",
  "audit::自动生成 Agent": "Generated an agent",
  // Server errors (server/engine/kumi.ts, server/assets/repo.ts, server/api.ts, server/store.ts)
  "Kumi 是工作空间自带的助手，在「工作空间设置 → Kumi 助手」里调整": 'Kumi is built into the workspace. Adjust it in "Workspace settings → Kumi assistant"',
  "这个 API Key 没有勾选 Kumi": "This API key doesn't include Kumi",
  "Kumi 的写操作每次都要确认，不能用全自动": "Kumi always asks before making changes, so it can't run fully automatically",
  "Kumi 不能当子 Agent": "Kumi can't be used as a sub-agent",
};
export default dict;
