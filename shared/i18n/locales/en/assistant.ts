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
  // Workspace settings → Kumi assistant (src/features/settings/assistant, server/engine/kumi.ts; plan S1-5)
  "团队说明最多 4000 字": "Team instructions can be at most 4,000 characters",
  "这个模型连接不存在，请重新选择": "This model connection doesn't exist. Choose another one.",
  "Kumi 助手的设置刚被别人改过，刷新页面后再改": "Someone else just changed the Kumi assistant settings. Refresh the page and try again.",
  "你是{role}：可以修改 Kumi 助手，查看模型连接、用量和数据与存储，其他设置只有工作空间所有者可以管理。":
    "Your role is {role}: you can change the Kumi assistant and view model connections, usage, and data & storage. Only the workspace owner can manage other settings.",
  "已保存，下一次对话起生效": "Saved. Takes effect from the next message.",
  "工作空间里每个人默认都和 Kumi 对话。这里的设置对整个工作空间生效。": "Everyone in the workspace talks to Kumi by default. These settings apply to the whole workspace.",
  "逐个设置": "Customize",
  "Kumi 使用「{name}」": "Kumi uses “{name}”",
  "团队说明": "Team instructions",
  "Kumi 每次回答前都会读这段话：团队是谁、常用口径、回答习惯。相当于团队的自定义指令。":
    "Kumi reads this before every answer: who the team is, the definitions you use, how you like answers. Think of it as your team's custom instructions.",
  "例如：我们是 DTC 护肤品牌的增长团队，主要渠道是 Meta、抖音、小红书。说 ROAS 时默认用平台口径；金额用人民币、保留整数。先给结论，再给数据。":
    "For example: We're the growth team of a DTC skincare brand; our main channels are Meta, TikTok and Instagram. ROAS means platform-reported ROAS unless stated otherwise; amounts in USD, rounded to whole numbers. Lead with the conclusion, then the data.",
  "超出 {n} 字，请删减": "{n} characters over the limit. Please shorten it.",
  "Kumi 默认用它回答。选「工作空间默认」时跟着「工作空间设置 → 模型连接」里的默认模型走。":
    'Kumi answers with this model. "Workspace default" follows the default model in "Workspace settings → Model connections".',
  "可用的连接与技能": "Available connections and skills",
  "默认全开。关掉后 Kumi 不再使用它，专用 Agent 不受影响。每个人仍然只能用到自己有权限的内容。":
    "All on by default. Turn one off and Kumi stops using it; specialized agents aren't affected. People can still only use what they have access to.",
  "记下每个人的偏好，只对本人生效": "Remembers each person's preferences, only for them",
  "记下每个人的偏好，只对本人生效 · 只有所有者可以改": "Remembers each person's preferences, only for them · Only the owner can change this",
  "写操作": "Changes",
  "Kumi 的写操作每次都要你确认": "Kumi asks you before every change",
  "改数据、发消息、改本体这类操作，Kumi 每次都先停下来问你。这一项不能关。":
    "Before changing data, sending messages or editing an ontology, Kumi always stops and asks you first. This can't be turned off.",
  "还没有团队说明。写下团队是谁、常用口径和回答习惯，Kumi 每次回答前都会先读。":
    "No team instructions yet. Write down who the team is, the definitions you use and how you like answers; Kumi reads them before every answer.",
  "还没有团队说明。所有者或编辑者可以在「{path}」里写。": 'No team instructions yet. Owners and editors can add them in "{path}".',
  "Kumi 每次回答前都会先读这段话。由所有者或编辑者维护。": "Kumi reads this before every answer. Maintained by owners and editors.",
  "修改团队说明": "Edit team instructions",
  "写团队说明": "Write team instructions",
  "跟随工作空间默认模型": "Follow the workspace default model",
  "还没有": "None yet",
  "{n} 个全部关闭": "All {n} off",
  "{n} 个全部开启 · {names}": "All {n} on · {names}",
  "{n} 个里开启 {on} 个 · {names}": "{on} of {n} on · {names}",
};
export default dict;
