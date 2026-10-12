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
