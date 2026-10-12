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
};
export default dict;
